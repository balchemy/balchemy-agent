import { randomUUID } from "node:crypto";
import { requestPrivateBrain, type PrivateBrainTarget } from "./private-brain-client.js";
import { isId } from "./protocol.js";
import { privateSecretKind, privateSecretRefusal } from "./private-secret-guard.js";
import type { PrivateBrainProvider } from "./private-brain-providers.js";
import { exchangeWithSocketProof, socketProofText, socketProofUnlock, type SocketProofSecret } from "./private-socket-proof-client.js";
import type { PrivateTradingWalletTransport } from "./private-trading-keystore-client.js";
import { isPrivateBrainText, parsePrivateBrainRequest, type PrivateBrainBinding, type PrivateBrainChatCreateRequest, type PrivateBrainErrorCode,
  type PrivateBrainJob, type PrivateBrainModelState, type PrivateBrainVaultState, type PrivateBrainRequest, type PrivateBrainResponse } from "./private-brain-protocol.js";
import { PRIVATE_CHAT_PLAN_REFUSAL_TEXT, privateChatPlanView, type PrivateChatPlanView } from "./private-chat-plans.js";
import type { PrivateBrainEngineStatus } from "./private-brain-protocol.js";
import { privateProviderFailureText } from "./private-provider-failure.js";

export type PrivateBrainTransport = (socketPath: string, input: PrivateBrainRequest) => Promise<PrivateBrainResponse>;
export const PRIVATE_CHAT_POLL_MS = 1000;
/** 0.13.0: 90 reads of a running job (about 90 s), so the 30 s chat call bound, its one corrective retry and a research call fit before
 * polling pauses. Reads while the job is still queued are not counted here (PRIVATE_CHAT_QUEUED_POLL_LIMIT). */
export const PRIVATE_CHAT_POLL_LIMIT = 90;
/** 0.13.0 U3 (D-20261205-04, B1): a chat waits queued behind at most the signal check running now; these reads (about 150 s) cover that
 * check, so with the running reads above the worst case of about 240 s is read to its end before polling pauses. */
export const PRIVATE_CHAT_QUEUED_POLL_LIMIT = 150;
export const PRIVATE_CHAT_BOUNDARY = "Rule drafts: review and confirm in runner rules. Trading and arming unavailable.";
export function privateBrainBinding(target: PrivateBrainTarget): PrivateBrainBinding {
  return { channel: "private_brain", version: 1, id: randomUUID(), localProfileId: target.localProfileId,
    instanceId: target.instanceId, agentId: target.agentId };
}
export function privateBrainErrorMessage(code: PrivateBrainErrorCode): string {
  const messages: Record<PrivateBrainErrorCode, string> = {
    model_locked: "Model locked. Use runner model for a temporary configuration or runner model-unlock for saved credentials. Restart always requires explicit configuration or unlock.",
    vault_locked: "Saved credentials could not be unlocked. Check the passphrase; the encrypted record was not replaced.",
    vault_missing: "No encrypted model is saved for this agent. Use runner model-save to save one explicitly.",
    revision_conflict: "Model selection changed. Reopen runner model to inspect the current revision before changing it.",
    job_not_found: "This job was not found in the current local profile. Keep its ID; no replacement job was submitted.",
    job_conflict: "This job ID already belongs to a different request. Read the existing result; do not reuse it for new text.",
    journal_full: "Active local job capacity is full. Nothing was removed and no new job was accepted.",
    busy: "The local assistant is busy. This request was not accepted.",
    invalid_request: "The local assistant rejected this request. Check the command and input limits.",
    unknown_agent: "This agent is not registered with the local runner. Inspect runner status first.",
    instance_conflict: "The daemon changed. Detach and reconnect; no request was transferred to another instance.",
    profile_conflict: "The local profile changed. Detach and inspect the runner before continuing.",
    state_unavailable: "Local state could not be confirmed. Keep the job ID and read its result before submitting anything else.",
    provider_unavailable: "The selected model provider is unavailable. No complete reply was produced.",
    research_unavailable: "Required public research is unavailable. No usable research result is implied.",
    invalid_result: "The assistant could not produce a valid complete reply.",
    cancelled: "The job was cancelled.", interrupted: "The job was interrupted. Restarting the daemon does not resume it automatically.",
    closing: "The daemon is closing. Keep the job ID and reconnect after inspecting runner status.",
    proof_required: "Changing the model needs your trading wallet passphrase. Nothing was changed.",
    passphrase_rejected: "Wrong trading wallet passphrase. The model was not changed.",
    wallet_locked: "The trading wallet is locked, so the model change cannot be confirmed. Unlock the wallet first; nothing was changed.",
    proof_throttled: "Too many wrong passphrases in a row. Nothing was changed. Wait a few minutes, then try again.",
  };
  return messages[code];
}
export function privateModelSummary(model: PrivateBrainModelState): string {
  return model.state === "locked" ? `Model locked · revision ${model.revision}`
    : `Model configured: ${model.provider} / ${model.model} · revision ${model.revision} · ${model.source === "vault" ? `saved revision ${model.vaultRevision}` : "temporary"} · provider checked per request`;
}
/** 0.13.0: the model status line of the last failed model call (its local label's owner sentence), or undefined when the last call answered. */
export function privateModelFailureLine(model: PrivateBrainEngineStatus["model"] | undefined): string | undefined {
  if (!model || model.lastFailure === null || model.at === null) return undefined;
  return `Last AI call failed at ${new Date(model.at).toISOString().slice(11, 16)} UTC: ${privateProviderFailureText(model.lastFailure)}`;
}
export function privateVaultSummary(vault: PrivateBrainVaultState): string {
  return vault.saved === "unavailable" ? "Encrypted storage unavailable. Existing records are preserved."
    : vault.saved ? `Encrypted model saved: ${vault.provider} / ${vault.model} · revision ${vault.revision}` : "Encrypted model: none saved";
}
export async function readPrivateModelStatus(target: PrivateBrainTarget, transport = requestPrivateBrain): Promise<PrivateBrainResponse> {
  return transport(target.socketPath, { ...privateBrainBinding(target), action: "model_status" });
}
/** Phase 2 cockpit model step: the saved provider and model, readable without the passphrase (undefined when none or unreadable). */
export async function readPrivateSavedModel(target: PrivateBrainTarget, transport = requestPrivateBrain): Promise<{ provider: PrivateBrainProvider; model: string } | undefined> {
  try {
    const response = await readPrivateModelStatus(target, transport);
    return response.ok && response.vault && response.vault.saved === true ? { provider: response.vault.provider, model: response.vault.model } : undefined;
  } catch { return undefined; }
}
export type PrivateModelOperation = { action: "save"; provider: PrivateBrainProvider; model: string; apiKey: string; passphrase: string }
  | { action: "reselect"; model: string; passphrase: string } | { action: "unlock"; passphrase: string };
export type PrivateModelOperationResult = { kind: "ok" } | { kind: "wrong_passphrase" } | { kind: "failed"; text: string };
/** A2a socket proof of a model change (save, reselect): `known` is the passphrase this model card already holds (the model key's; one
 * passphrase by default), tried as the trading-wallet proof first; `secret` asks the wallet's own once when it is rejected or none is
 * held. A model unlock never carries the wallet proof. */
export interface PrivateModelOperationProof { known?: string; secret?: SocketProofSecret | null; walletTransport?: PrivateTradingWalletTransport }
/** Phase 2 cockpit model step: one credential operation against the current revisions (read first). A lost answer is reported as unknown
 * and never resent. A wrong passphrase changes nothing. A2a: a validated `proof_required` or `wallet_locked` answer (nothing changed) is
 * answered once with the trading-wallet proof, with a fresh frame id. */
export async function runPrivateModelOperation(target: PrivateBrainTarget, operation: PrivateModelOperation,
  transport = requestPrivateBrain, proof: PrivateModelOperationProof = {}): Promise<PrivateModelOperationResult> {
  const failed = (text: string): PrivateModelOperationResult => ({ kind: "failed", text });
  let status: PrivateBrainResponse;
  try { status = await readPrivateModelStatus(target, transport); } catch { return failed("The local runner did not answer. Nothing was changed."); }
  if (!status.ok) return failed(privateBrainErrorMessage(status.error));
  if (!status.model || !status.vault) return failed("The model state could not be confirmed. Nothing was changed.");
  const vault = status.vault;
  if (vault.saved === "unavailable") return failed("Encrypted storage is unavailable on this runner. Nothing was changed.");
  if (operation.action !== "save" && vault.saved !== true) return failed(privateBrainErrorMessage("vault_missing"));
  const model = status.model;
  // A fresh frame id per frame; the trading-wallet proof (`walletPassphrase`) only when the daemon asked for it.
  const build = (walletPassphrase?: string): PrivateBrainRequest => {
    const binding = privateBrainBinding(target);
    const proven = walletPassphrase !== undefined ? { walletPassphrase } : {};
    return operation.action === "save"
      ? { ...binding, action: "model_save", expectedRevision: model.revision, expectedVaultRevision: vault.revision, provider: operation.provider,
        model: operation.model, apiKey: operation.apiKey, passphrase: operation.passphrase, ...proven }
      : operation.action === "reselect"
        ? { ...binding, action: "model_reselect", expectedRevision: model.revision, expectedVaultRevision: vault.revision, model: operation.model,
          passphrase: operation.passphrase, ...proven }
        : { ...binding, action: "model_unlock", expectedRevision: model.revision, expectedVaultRevision: vault.revision, passphrase: operation.passphrase };
  };
  let response: PrivateBrainResponse;
  try {
    const outcome = await exchangeWithSocketProof({ build, send: (request) => transport(target.socketPath, request),
      error: (reply) => (reply.ok ? undefined : reply.error), secret: operation.action === "unlock" ? null : proof.secret ?? null,
      ...(operation.action !== "unlock" && proof.known !== undefined ? { known: proof.known } : {}),
      ...(operation.action !== "unlock" ? { unlock: socketProofUnlock(target, proof.walletTransport) } : {}) });
    if (outcome.kind === "cancelled") return failed("The trading wallet passphrase was not entered. Nothing was changed.");
    if (outcome.kind !== "response") return failed(socketProofText(outcome, target.agentId));
    response = outcome.response;
  } catch { return failed("No answer from the local runner: the change may or may not be saved. Nothing was resent; read balchemy runner model-status first."); }
  if (response.ok) return { kind: "ok" };
  if (response.error === "vault_locked") return { kind: "wrong_passphrase" };
  return failed(privateBrainErrorMessage(response.error));
}
/** Agent language layer L5: one chat plan as the cockpit card shows it (the view re-derived from the record the runner sent), a plan refusal
 * (its fixed text; nothing was done), or no usable answer: `failed` (the runner answered with an error, so nothing was started) or `lost`
 * (review R2 finding 7: no answer, or one that could not be matched to the plan, so a RUN may or may not have started; the card reads the
 * plan back). */
export type PrivateChatPlanClientResult = { kind: "plan"; view: PrivateChatPlanView } | { kind: "refused"; text: string } | { kind: "failed"; text: string }
  | { kind: "lost"; text: string };
async function chatPlanExchange(target: PrivateBrainTarget, request: PrivateBrainRequest, transport: PrivateBrainTransport, nowMs: () => number,
  lost: string, unmatched: string): Promise<PrivateChatPlanClientResult> {
  let response: PrivateBrainResponse;
  try { response = await transport(target.socketPath, request); } catch { return { kind: "lost", text: lost }; }
  if (!response.ok) return { kind: "failed", text: privateBrainErrorMessage(response.error) };
  if (!response.plan) return { kind: "lost", text: unmatched };
  if (response.plan.state === "refused") return { kind: "refused", text: PRIVATE_CHAT_PLAN_REFUSAL_TEXT[response.plan.code] };
  const view = privateChatPlanView(response.plan.record, nowMs());
  return view && view.record.planId === (request.action === "plan_read" || request.action === "plan_confirm" ? request.planId : "")
    ? { kind: "plan", view } : { kind: "lost", text: unmatched };
}
/** L5: reads one stored chat plan (read only). */
export function readPrivateChatPlan(target: PrivateBrainTarget, planId: string, transport: PrivateBrainTransport = requestPrivateBrain,
  nowMs: () => number = Date.now): Promise<PrivateChatPlanClientResult> {
  let request: PrivateBrainRequest;
  try { request = parsePrivateBrainRequest({ ...privateBrainBinding(target), action: "plan_read", planId }); }
  catch { return Promise.resolve({ kind: "failed", text: "This plan cannot be read. Nothing was done." }); }
  return chatPlanExchange(target, request, transport, nowMs, "The local runner did not answer, so the plan could not be read. Nothing was done.",
    "The runner's answer could not be matched to this plan. Nothing was done.");
}
/** L5: the owner's typed RUN of a plan's read-only steps, bound to the plan digest the card showed. A lost answer is never resent: the card
 * reads the plan back. */
export function confirmPrivateChatPlan(target: PrivateBrainTarget, planId: string, planDigest: string, transport: PrivateBrainTransport = requestPrivateBrain,
  nowMs: () => number = Date.now): Promise<PrivateChatPlanClientResult> {
  let request: PrivateBrainRequest;
  try { request = parsePrivateBrainRequest({ ...privateBrainBinding(target), action: "plan_confirm", planId, planDigest }); }
  catch { return Promise.resolve({ kind: "failed", text: "This plan cannot be run. Nothing was done." }); }
  return chatPlanExchange(target, request, transport, nowMs,
    "No answer from the local runner: the plan may or may not have started. It was not sent again; the card reads it back.",
    "The runner's answer could not be matched to this plan: it may or may not have started. It was not sent again; the card reads it back.");
}
export function privateResultLines(job: PrivateBrainJob): string[] {
  return [`Job ${job.jobId}`, `State: ${job.state}`, ...(job.state === "completed" ? [job.reply!]
    : job.state === "failed" ? [privateBrainErrorMessage(job.error!)]
      : job.state === "cancelled" || job.state === "interrupted" ? [privateBrainErrorMessage(job.state)] : ["The daemon is still working. Reading or closing this terminal does not cancel the job."])];
}
export async function readPrivateResult(target: PrivateBrainTarget, jobId: string, transport = requestPrivateBrain): Promise<PrivateBrainResponse> {
  if (!isId(jobId)) throw new Error("Invalid local job ID");
  return transport(target.socketPath, { ...privateBrainBinding(target), action: "chat_read", jobId });
}
export interface PrivateChatView {
  phase: "loading" | "ready" | "pending" | "unknown" | "waiting" | "blocked";
  model?: PrivateBrainModelState;
  vault?: PrivateBrainVaultState;
  job?: PrivateBrainJob;
  jobId?: string;
  notice: string;
  retryAllowed: boolean;
  replies: readonly { jobId: string; text: string }[];
}
interface ChatDependencies {
  transport?: PrivateBrainTransport;
  schedule?: (callback: () => void, milliseconds: number) => ReturnType<typeof setTimeout>;
  unschedule?: (timer: ReturnType<typeof setTimeout>) => void;
  /** F15 (the cockpit only): a job that FAILED with invalid_result is sent once more as a new job with the same text (the runner meters it
   * against the same daily AI budget), saying so; a second failure is shown. Never on an unknown outcome or any other failure. */
  retryInvalidOnce?: boolean;
}
/** 0.13.0 U3 (runner B1): a new chat message the runner did not take because another message of the agent is still being answered. */
export const PRIVATE_CHAT_BUSY_TEXT = "Your agent is still answering another message, so this one was not sent. Send it again when that reply arrives.";
export const PRIVATE_CHAT_RETRYING_TEXT = "Your agent's reply was not valid; trying once more…";
export const PRIVATE_CHAT_RETRY_FAILED_TEXT = "Your agent could not produce a valid reply, also after one more try. Nothing was changed. Send the message again, or say it differently.";
/** Ephemeral attachment only: no files, model keys, cancellation or new-job recovery. */
export class PrivateChatSession {
  private readonly target: PrivateBrainTarget;
  private readonly transport: PrivateBrainTransport;
  private readonly schedule: NonNullable<ChatDependencies["schedule"]>;
  private readonly unschedule: NonNullable<ChatDependencies["unschedule"]>;
  private listeners = new Set<() => void>();
  private view: PrivateChatView = { phase: "loading", notice: "Connecting to the local assistant…", retryAllowed: false, replies: [] };
  private intent?: Readonly<PrivateBrainChatCreateRequest>;
  private timer?: ReturnType<typeof setTimeout>;
  private disposed = false;
  private busy = false;
  private reads = 0;
  /** U3: how many of `reads` saw the job still queued. */
  private queuedReads = 0;
  /** U3: the intent is being sent for the first time (a fresh job ID nothing else has sent), so a busy answer means it was not taken. */
  private fresh = false;
  private readonly retryInvalidOnce: boolean;
  /** F15: the owner's message of the current job and whether its one automatic retry was already used. */
  private asked?: { text: string; retried: boolean };
  constructor(target: PrivateBrainTarget, deps: ChatDependencies = {}) {
    this.target = Object.freeze({ ...target }); this.transport = deps.transport ?? requestPrivateBrain;
    this.schedule = deps.schedule ?? setTimeout; this.unschedule = deps.unschedule ?? clearTimeout;
    this.retryInvalidOnce = deps.retryInvalidOnce === true;
  }
  snapshot = (): PrivateChatView => this.view;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  private update(change: Partial<PrivateChatView>): void {
    if (this.disposed) return;
    this.view = { ...this.view, ...change }; for (const listener of this.listeners) listener();
  }
  async connect(): Promise<void> {
    if (this.disposed || this.busy) return;
    this.busy = true;
    try {
      const response = await this.transport(this.target.socketPath, { ...privateBrainBinding(this.target), action: "model_status" });
      if (!response.ok) this.update({ phase: "blocked", notice: privateBrainErrorMessage(response.error) });
      else if (response.model) this.update({ model: response.model, vault: response.vault, phase: response.model.state === "ready" ? "ready" : "blocked",
        notice: response.model.state === "ready" ? "Enter a message to start a private job." : privateBrainErrorMessage("model_locked") });
    } catch { this.update({ phase: "blocked", notice: "Local runner unavailable. Inspect runner status; this connection did not start a daemon." }); }
    finally { this.busy = false; }
  }
  async submit(text: string): Promise<void> {
    if (this.disposed || this.busy || this.view.phase !== "ready") return;
    if (!isPrivateBrainText(text)) { this.update({ notice: "Use non-empty text within 8 KiB (JSON UTF-8), without terminal control characters." }); return; }
    // Checked here first (the runner refuses it too): a secret never leaves this process, and the chat stays ready.
    const secret = privateSecretKind(text);
    if (secret) { this.update({ notice: privateSecretRefusal(secret) }); return; }
    this.asked = { text, retried: false };
    this.intent = Object.freeze({ ...privateBrainBinding(this.target), action: "chat_create", jobId: randomUUID(), text });
    this.reads = 0; this.queuedReads = 0; this.fresh = true;
    this.update({ phase: "pending", job: undefined, jobId: this.intent.jobId, notice: "Submitting this job…", retryAllowed: false });
    await this.sendIntent();
  }
  /** F15: one more job (a new job ID) for the same message after a terminal invalid_result. Scheduled, because it starts from inside a read. */
  private retryInvalid(text: string): void {
    this.intent = Object.freeze({ ...privateBrainBinding(this.target), action: "chat_create", jobId: randomUUID(), text });
    this.reads = 0; this.queuedReads = 0; this.fresh = true;
    this.update({ phase: "pending", job: undefined, jobId: this.intent.jobId, notice: PRIVATE_CHAT_RETRYING_TEXT, retryAllowed: false });
    if (this.timer) this.unschedule(this.timer);
    this.timer = this.schedule(() => { this.timer = undefined; void this.sendIntent(); }, 0);
  }
  private async sendIntent(): Promise<void> {
    if (this.disposed || this.busy || !this.intent) return;
    this.busy = true;
    const fresh = this.fresh; this.fresh = false;
    try { this.accept(await this.transport(this.target.socketPath, this.intent), fresh); }
    catch {
      this.update({ phase: "unknown", notice: "Acknowledgement lost. Checking this same job ID…", retryAllowed: false });
      this.busy = false;
      if (!this.disposed) await this.check();
    } finally { this.busy = false; }
  }
  private accept(response: PrivateBrainResponse, fresh = false): void {
    if (this.disposed) return;
    if (!response.ok) {
      // 0.13.0 U3 (runner B1): busy to the first send of a fresh job ID means another message of this agent is still being answered and
      // this one was not taken; nothing is pending for it, so the chat is ready for the next send at once (never blocked until /check or
      // /retry). A busy read, or a busy to a resend (the same job may be preparing), keeps the earlier handling.
      if (response.error === "busy" && fresh) {
        this.intent = undefined; this.asked = undefined;
        this.update({ phase: "ready", job: undefined, jobId: undefined, notice: PRIVATE_CHAT_BUSY_TEXT, retryAllowed: false }); return;
      }
      const canRetry = response.error === "job_not_found" && Boolean(this.intent);
      this.update({ phase: canRetry || response.error === "state_unavailable" ? "unknown" : "blocked", notice: privateBrainErrorMessage(response.error), retryAllowed: canRetry }); return;
    }
    const job = response.job;
    if (!job || job.jobId !== this.view.jobId) {
      this.update({ phase: "unknown", notice: "The job response could not be matched. Keep its ID and check again.", retryAllowed: false }); return;
    }
    if (job.state === "queued" || job.state === "running") {
      this.update({ phase: "pending", job, notice: `Job ${job.state}. Closing the terminal only detaches.`, retryAllowed: false });
      if (job.state === "queued" && this.reads > this.queuedReads) this.queuedReads++;
      if (this.reads - this.queuedReads >= PRIVATE_CHAT_POLL_LIMIT || this.queuedReads >= PRIVATE_CHAT_QUEUED_POLL_LIMIT) {
        this.update({ phase: "waiting", notice: `Polling paused after ${PRIVATE_CHAT_POLL_LIMIT} reads. Use /check to read this job again.` });
      } else {
        if (this.timer) this.unschedule(this.timer);
        this.timer = this.schedule(() => { this.timer = undefined; void this.check(true); }, PRIVATE_CHAT_POLL_MS);
      }
      return;
    }
    this.intent = undefined;
    const asked = this.asked;
    const invalid = job.state === "failed" && job.error === "invalid_result" && this.retryInvalidOnce && asked !== undefined;
    if (invalid && !asked.retried) {
      // F15: the first invalid reply is not shown as a failure; the same message goes once more (the daily AI budget meters it).
      asked.retried = true;
      this.retryInvalid(asked.text);
      return;
    }
    const reply = { jobId: job.jobId, text: privateResultLines(job).slice(1).join("\n") };
    const replies = this.view.replies.some((item) => item.jobId === job.jobId)
      ? this.view.replies.map((item) => item.jobId === job.jobId ? reply : item) : [...this.view.replies, reply];
    this.update({ phase: "ready", job, retryAllowed: false,
      notice: job.state === "completed" ? "Reply complete. Enter another message or /exit to detach." : invalid ? PRIVATE_CHAT_RETRY_FAILED_TEXT
        : privateBrainErrorMessage(job.state === "failed" ? job.error! : job.state),
      replies });
  }
  async check(automatic = false): Promise<void> {
    if (this.disposed || this.busy || !this.view.jobId) return;
    if (this.timer) { this.unschedule(this.timer); this.timer = undefined; }
    if (!automatic) { this.reads = 0; this.queuedReads = 0; }
    this.reads++; this.busy = true;
    try { this.accept(await readPrivateResult(this.target, this.view.jobId, this.transport)); }
    catch { this.update({ phase: "unknown", notice: "The local result is unavailable. Keep the job ID; /check only reads it. No replacement job was submitted.", retryAllowed: false }); }
    finally { this.busy = false; }
  }
  async retrySame(): Promise<void> {
    if (!this.view.retryAllowed || !this.intent || this.disposed || this.busy) return;
    this.update({ phase: "pending", notice: "Resubmitting the exact same job ID and text…", retryAllowed: false });
    await this.sendIntent();
  }
  detach(): void {
    this.disposed = true; if (this.timer) this.unschedule(this.timer); this.timer = undefined;
    this.intent = undefined; this.listeners.clear();
  }
}
