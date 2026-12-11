/** Private local IPC. Credentials never enter the job journal or public status. */
import { exactKeys, isId, isRecord, isTimestamp, MAX_FRAME_BYTES } from "./protocol.js";
import { PRIVATE_PROVIDER_FAILURE_LABELS, type PrivateProviderFailureLabel } from "./private-provider-failure.js";
import type { PrivateModelVaultState } from "./private-model-vault.js";
import { isPrivateBrainModelId, isPrivateBrainProvider, type PrivateBrainProvider } from "./private-brain-providers.js";
import { BEHAVIOR_RULE_READING_REFUSALS, BEHAVIOR_RULE_READING_SCHEMA, parseBehaviorRuleReadings, type BehaviorRuleReading,
  type BehaviorRuleReadingConflict, type BehaviorRuleReadingRefusal } from "@balchemyai/agent-rules";
import { PRIVATE_READINGS_FAILURES, PRIVATE_READINGS_MAX_STATEMENTS, privateReadingsTripwire, type PrivateReadingsFailure, type PrivateReadingsTripwire } from "./private-readings.js";
import { isPrivateChatPlanDigest, isPrivateChatPlanId, parsePrivateChatPlanRecord, PRIVATE_CHAT_PLAN_EXIT_DATA, PRIVATE_CHAT_PLAN_REFUSALS,
  type PrivateChatPlanExitData, type PrivateChatPlanRecord, type PrivateChatPlanRefusal } from "./private-chat-plans.js";

export const MAX_PRIVATE_BRAIN_TEXT_BYTES = 8 * 1024;
export const PRIVATE_BRAIN_ERRORS = [
  "model_locked", "vault_locked", "vault_missing", "revision_conflict", "job_not_found", "job_conflict", "journal_full", "busy",
  "invalid_request", "unknown_agent", "instance_conflict", "profile_conflict", "state_unavailable",
  "provider_unavailable", "research_unavailable", "invalid_result", "cancelled", "interrupted", "closing",
  // A2a socket proof of a model change (private-socket-proof.ts; `busy` and `cancelled` are listed above): the trading-wallet passphrase
  // (`walletPassphrase`) is missing, wrong, cannot be checked while the wallet is locked, or was tried too often.
  "proof_required", "passphrase_rejected", "wallet_locked", "proof_throttled",
] as const;
export type PrivateBrainErrorCode = typeof PRIVATE_BRAIN_ERRORS[number];
export type PrivateBrainJobFailure = "provider_unavailable" | "research_unavailable" | "invalid_result";
export type { PrivateBrainProvider } from "./private-brain-providers.js";
export interface PrivateBrainBinding {
  channel: "private_brain";
  version: 1;
  id: string;
  localProfileId: string;
  instanceId: string;
  agentId: string;
}
export type PrivateBrainChatCreateRequest = PrivateBrainBinding & { action: "chat_create"; jobId: string; text: string };
export type PrivateBrainRequest = PrivateBrainChatCreateRequest
  | (PrivateBrainBinding & { action: "chat_read" | "chat_cancel"; jobId: string })
  | (PrivateBrainBinding & { action: "model_status" })
  /** 0.13.0: the daemon's in-memory engine status for the cockpit (read-only; a runner before 0.13.0 refuses it as invalid_request). */
  | (PrivateBrainBinding & { action: "engine_status" })
  | (PrivateBrainBinding & { action: "model_lock"; expectedRevision: number })
  /** A2a: `walletPassphrase` (optional, configure, save and reselect) is the TRADING-wallet socket proof of a model change; `passphrase`
   * stays the model vault's own. The daemon decides whether the proof is required. */
  | (PrivateBrainBinding & { action: "model_configure"; expectedRevision: number; provider: PrivateBrainProvider; model: string; apiKey: string; walletPassphrase?: string })
  | (PrivateBrainBinding & { action: "model_save"; expectedRevision: number; expectedVaultRevision: number; provider: PrivateBrainProvider; model: string; apiKey: string; passphrase: string; walletPassphrase?: string })
  | (PrivateBrainBinding & { action: "model_unlock"; expectedRevision: number; expectedVaultRevision: number; passphrase: string })
  /** Phase 2: the saved key with another model of the same provider; the key is never entered again (it never leaves the daemon). */
  | (PrivateBrainBinding & { action: "model_reselect"; expectedRevision: number; expectedVaultRevision: number; model: string; passphrase: string; walletPassphrase?: string })
  /** Agent language layer L3 (design 2.1, 2.2, 2.9; D-20261129-24): one setup interpret call over the owner's own strategy text. It runs only
   * under the readings switch (off: refused before any model or budget is touched), on the metered adapter, and stores
   * nothing; the owner confirms the readings on the setup card (L4). */
  | (PrivateBrainBinding & { action: "setup_interpret"; text: string })
  /** Agent language layer L5 (design 2.7; D-20261129-31): read one stored chat plan, or the owner's typed RUN of its read-only steps, bound to
   * the plan digest on screen. Refused before any store, model or budget is touched while PRIVATE_CHAT_PLANS_ENABLED is off. */
  | (PrivateBrainBinding & { action: "plan_read"; planId: string })
  | (PrivateBrainBinding & { action: "plan_confirm"; planId: string; planDigest: string })
  /** D-20261130-02 gate (0), D-20261202-16: the owner's typed yes on one trading row exactly as shown (its approval digest), bound to the plan
   * digest and the row; for a conditional exit with the owner's data choice. A raising one-shot frame: `walletPassphrase` is the trading-wallet
   * socket proof, which only the owner's local socket carries (the daemon verifies and strips it). Unless PRIVATE_CHAT_PLANS_ENABLED and
   * PRIVATE_ADHOC_BUYS_ENABLED are on, the daemon refuses it before the socket gate (no wallet read, no passphrase proof) and the service
   * before any store is touched. */
  | (PrivateBrainBinding & { action: "plan_approve"; planId: string; planDigest: string; rowIndex: number; stepId: string; approvalDigest: string;
    typed: string; exitData: PrivateChatPlanExitData | null; walletPassphrase?: string })
  /** Review R3-9 and R3 recheck N2: the owner withdraws one standing chat exit (`exitId`, a `cx_` id), or every stored one (`all`, the recover
   * of a `chat_exits_unverified` hold). A raising one-shot frame like plan_approve: `walletPassphrase` is the trading-wallet socket proof
   * (the daemon verifies and strips it) and the service writes only with the proven outcome. It only ever removes sell authority, so it is
   * behind the chat exits switch (review I8: the daemon refuses it before any proof while chat exits are off); it writes nothing when
   * nothing is stored. */
  | (PrivateBrainBinding & { action: "chat_exit_withdraw"; exitId: string; walletPassphrase?: string })
  /** Review I3: the owner's read-only list of standing chat exits (no proof; refused by the daemon while chat exits are off). */
  | (PrivateBrainBinding & { action: "chat_exit_list" })
  /** 0.13.0 B3 (R3-6): the per-row outcome of one chat plan's approved one-off buy rows (read-only, no proof, local only; served by the daemon
   * from the one-off buy store and its worker). A runner before 0.13.0 refuses the frame (unknown action); the client then reads nothing. */
  | (PrivateBrainBinding & { action: "adhoc_outcomes"; planId: string });
/** 0.13.0 B3: one approved one-off buy row's outcome for the owner's card (local readback only; never stored or sent to Balchemy): a stored
 * buy record's state (private-adhoc-store.ts PRIVATE_ADHOC_BUY_STATES), or `waiting` (the yes is recorded and not yet bought: pending or
 * taken) or `ended` (the yes ended in this daemon run before any record was written; `reason` says why). */
export const PRIVATE_ADHOC_ROW_OUTCOME_STATES = Object.freeze(["running", "submitted", "opened", "not_landed", "refused", "held", "waiting",
  "ended"] as const);
export type PrivateAdhocRowOutcomeState = typeof PRIVATE_ADHOC_ROW_OUTCOME_STATES[number];
export interface PrivateAdhocRowOutcome {
  readonly stepId: string; readonly state: PrivateAdhocRowOutcomeState; readonly reason: string | null; readonly attemptKey: string | null;
  readonly updatedAt: number | null;
}
/** 0.13.0 B3: the answer of `adhoc_outcomes` (never stored; a closed state per row, PRIVATE_ADHOC_ROW_OUTCOME_STATES). */
export interface PrivateBrainAdhocOutcomes { readonly rows: readonly PrivateAdhocRowOutcome[] }
/** Review R3-9: the closed refusals of a withdrawal (nothing was written). */
export const PRIVATE_CHAT_EXIT_WITHDRAW_REFUSALS = Object.freeze(["exit_not_found", "already_withdrawn", "chat_exits_unverified",
  "wallet_locked", "exits_unavailable"] as const);
export type PrivateChatExitWithdrawRefusal = typeof PRIVATE_CHAT_EXIT_WITHDRAW_REFUSALS[number];
/** Review I3: one standing chat exit as the owner's list shows it: its `cx_` id, the coin, when it applies, the share and when it was set
 * (never the owner's words: 64 of them would not fit one frame). */
export interface PrivateBrainChatExitItem {
  readonly id: string; readonly mint: string; readonly after: "this_buy" | "held_position"; readonly sellBps: 2500 | 5000 | 10000;
  readonly createdAt: number;
}
/** Review R3-9: a withdrawal answer: the ids withdrawn now (empty when nothing was stored), or a closed refusal. Review I3: the list answer
 * (`standing`: at most 64, withdrawn ones left out). */
export type PrivateBrainChatExits = { readonly state: "withdrawn"; readonly ids: readonly string[] }
  | { readonly state: "standing"; readonly exits: readonly PrivateBrainChatExitItem[] }
  | { readonly state: "refused"; readonly code: PrivateChatExitWithdrawRefusal };

export type PrivateBrainModelState = { state: "locked"; revision: number }
  | ({ state: "ready"; revision: number; provider: PrivateBrainProvider; model: string }
    & ({ source: "ephemeral" } | { source: "vault"; vaultRevision: number }));
export type PrivateBrainVaultState = PrivateModelVaultState | { saved: "unavailable" };
export const PRIVATE_BRAIN_JOB_STATES = ["queued", "running", "completed", "failed", "cancelled", "interrupted"] as const;
export type PrivateBrainJobState = typeof PRIVATE_BRAIN_JOB_STATES[number];
export interface PrivateBrainJob {
  jobId: string;
  agentId: string;
  originalInstanceId: string;
  modelRevision: number;
  generation: number;
  state: PrivateBrainJobState;
  createdAt: number;
  updatedAt: number;
  /** Complete reply only, never partial provider output or the private input. */
  reply?: string;
  error?: PrivateBrainJobFailure;
}
/** L3: one validated reading as the interpret result carries it: the reading and `span`, the owner's own original-text slice over its matched
 * tokens (never the model's span bytes). */
export type PrivateBrainReading = BehaviorRuleReading & { readonly span: string };
/** L3: the result of one setup interpret call. `read`: the owner's code-split statements, the judged statement indexes the readings may
 * name, whether the text states an exact buy amount, the validated readings and conflicts, and the tripwire diff; the parser re-derives
 * every derived part from the owner's text with the shared validator, so a forged reading or tripwire never parses. `refused`: a closed
 * refusal of the whole output (after the one corrective retry) or a closed failure; nothing was read. */
export type PrivateBrainInterpret =
  | { readonly state: "read"; readonly statements: readonly string[]; readonly sentences: readonly number[]; readonly exactBuyAmount: boolean;
    readonly readings: readonly PrivateBrainReading[]; readonly conflicts: readonly BehaviorRuleReadingConflict[]; readonly tripwire: PrivateReadingsTripwire }
  | { readonly state: "refused"; readonly code: BehaviorRuleReadingRefusal | PrivateReadingsFailure; readonly readingId: string | null };
/** L5: one chat plan as the runner stores it (re-validated by the reader on both sides), or a closed plan refusal (nothing was done). */
export type PrivateBrainPlan = { readonly state: "plan"; readonly record: PrivateChatPlanRecord }
  | { readonly state: "refused"; readonly code: PrivateChatPlanRefusal };
/** 0.13.0: in-memory status only (never stored). `research`: while Balchemy's research budget blocks launchpad signals (`until`, epoch ms),
 * how many were skipped since `since`. */
export interface PrivateBrainEngineStatus {
  readonly research: { readonly state: "ready" | "budget_blocked"; readonly until: number | null; readonly skipped: number; readonly since: number | null };
  /** The last failed model call's local label and time (private-provider-failure.ts), cleared by the next answer. */
  readonly model: { readonly lastFailure: PrivateProviderFailureLabel | null; readonly at: number | null };
}
export type PrivateBrainResponse = PrivateBrainBinding & (
  { ok: true; job: PrivateBrainJob; model?: never; vault?: never; interpret?: never; plan?: never }
  | { ok: true; model: PrivateBrainModelState; vault: PrivateBrainVaultState; job?: never; interpret?: never; plan?: never }
  | { ok: true; interpret: PrivateBrainInterpret; job?: never; model?: never; vault?: never; plan?: never }
  | { ok: true; plan: PrivateBrainPlan; job?: never; model?: never; vault?: never; interpret?: never }
  | { ok: true; chatExits: PrivateBrainChatExits; job?: never; model?: never; vault?: never; interpret?: never; plan?: never }
  | { ok: true; engine: PrivateBrainEngineStatus; job?: never; model?: never; vault?: never; interpret?: never; plan?: never; chatExits?: never }
  | { ok: true; adhocOutcomes: PrivateBrainAdhocOutcomes; job?: never; model?: never; vault?: never; interpret?: never; plan?: never; chatExits?: never;
    engine?: never }
  | { ok: false; error: PrivateBrainErrorCode }
);

export class PrivateBrainProtocolError extends Error {
  constructor() { super("Invalid private brain message"); this.name = "PrivateBrainProtocolError"; }
}
function invalid(): never { throw new PrivateBrainProtocolError(); }
function revision(value: unknown, minimum = 0): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;
}
export function isPrivateBrainText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
    && !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(value)
    && Buffer.byteLength(JSON.stringify(value), "utf8") <= MAX_PRIVATE_BRAIN_TEXT_BYTES;
}
export function isPrivateModelPassphrase(value: unknown): value is string {
  return typeof value === "string" && Buffer.byteLength(value, "utf8") <= 1024 && [...value].length >= 12
    && !/[\u0000-\u001f\u007f-\u009f]/u.test(value)
    && Buffer.from(value, "utf8").toString("utf8") === value;
}
/** The trading-wallet passphrase policy (private-trading-keystore-protocol.ts isTradingWalletPassphrase), inlined: that module imports
 * this one, so importing it back would be a cycle. Both forms must satisfy the shared policy. */
function walletPassphrase(value: unknown): boolean {
  return isPrivateModelPassphrase(value) && isPrivateModelPassphrase(value.normalize("NFC"));
}
function provider(value: unknown): value is PrivateBrainProvider { return isPrivateBrainProvider(value); }
function model(value: unknown): value is string { return isPrivateBrainModelId(value); }
function binding(value: unknown): asserts value is Record<string, unknown> {
  if (!isRecord(value) || value.channel !== "private_brain" || value.version !== 1 || !isId(value.id)
    || !isId(value.localProfileId) || !isId(value.instanceId) || !isId(value.agentId)) invalid();
}
const BINDING_KEYS = ["channel", "version", "id", "localProfileId", "instanceId", "agentId"];
function boundedFrame(value: unknown): void {
  try { if (Buffer.byteLength(JSON.stringify(value), "utf8") > MAX_FRAME_BYTES) invalid(); }
  catch { invalid(); }
}

export function parsePrivateBrainRequest(value: unknown): PrivateBrainRequest {
  binding(value);
  const keys = [...BINDING_KEYS, "action"];
  switch (value.action) {
    case "chat_create":
      keys.push("jobId", "text");
      if (!isId(value.jobId) || !isPrivateBrainText(value.text)) invalid();
      break;
    case "chat_read": case "chat_cancel":
      keys.push("jobId"); if (!isId(value.jobId)) invalid(); break;
    case "model_status": case "chat_exit_list": case "engine_status": break;
    case "setup_interpret":
      keys.push("text"); if (!isPrivateBrainText(value.text)) invalid(); break;
    case "plan_read": case "adhoc_outcomes":
      keys.push("planId"); if (!isPrivateChatPlanId(value.planId)) invalid(); break;
    case "plan_confirm":
      keys.push("planId", "planDigest"); if (!isPrivateChatPlanId(value.planId) || !isPrivateChatPlanDigest(value.planDigest)) invalid(); break;
    case "plan_approve":
      keys.push("planId", "planDigest", "rowIndex", "stepId", "approvalDigest", "typed", "exitData");
      // `typed` is bounded text only here; the service compares it with the approval word (its own refusal, with owner text).
      if (!isPrivateChatPlanId(value.planId) || !isPrivateChatPlanDigest(value.planDigest) || !Number.isSafeInteger(value.rowIndex)
        || (value.rowIndex as number) < 0 || (value.rowIndex as number) > 12 || typeof value.stepId !== "string" || !/^s(?:[1-9]|1[0-2])$/.test(value.stepId)
        || !isPrivateChatPlanDigest(value.approvalDigest) || typeof value.typed !== "string" || value.typed.length > 32
        || /[\u0000-\u001f\u007f-\u009f]/.test(value.typed)
        || (value.exitData !== null && !(PRIVATE_CHAT_PLAN_EXIT_DATA as readonly unknown[]).includes(value.exitData))) invalid();
      break;
    case "chat_exit_withdraw":
      keys.push("exitId");
      if (typeof value.exitId !== "string" || (value.exitId !== "all" && !/^cx_[0-9a-f]{24}$/.test(value.exitId))) invalid();
      break;
    case "model_lock":
      keys.push("expectedRevision"); if (!revision(value.expectedRevision)) invalid(); break;
    case "model_unlock":
      keys.push("expectedRevision", "expectedVaultRevision", "passphrase");
      if (!revision(value.expectedRevision) || !revision(value.expectedVaultRevision, 1) || !isPrivateModelPassphrase(value.passphrase)) invalid();
      break;
    case "model_reselect":
      keys.push("expectedRevision", "expectedVaultRevision", "model", "passphrase");
      if (!revision(value.expectedRevision) || !revision(value.expectedVaultRevision, 1) || !model(value.model)
        || !isPrivateModelPassphrase(value.passphrase)) invalid();
      break;
    case "model_configure": case "model_save":
      keys.push("expectedRevision", "provider", "model", "apiKey");
      if (!revision(value.expectedRevision) || !provider(value.provider) || !model(value.model)
        || typeof value.apiKey !== "string" || !/^[!-~]{1,4096}$/.test(value.apiKey)) invalid();
      if (value.action === "model_save") {
        keys.push("expectedVaultRevision", "passphrase");
        if (!revision(value.expectedVaultRevision) || !isPrivateModelPassphrase(value.passphrase)) invalid();
      }
      break;
    default: invalid();
  }
  if ((value.action === "model_configure" || value.action === "model_save" || value.action === "model_reselect" || value.action === "plan_approve"
    || value.action === "chat_exit_withdraw") && Object.hasOwn(value, "walletPassphrase")) {
    keys.push("walletPassphrase"); if (!walletPassphrase(value.walletPassphrase)) invalid();
  }
  if (!exactKeys(value, keys)) invalid();
  boundedFrame(value);
  return value as unknown as PrivateBrainRequest;
}

export function parsePrivateBrainModelState(value: unknown): PrivateBrainModelState {
  if (!isRecord(value) || !revision(value.revision)) invalid();
  if (value.state === "locked") {
    if (!exactKeys(value, ["state", "revision"])) invalid();
  } else if (value.state === "ready") {
    const keys = ["state", "revision", "provider", "model", "source"];
    if (value.source === "vault") { keys.push("vaultRevision"); if (!revision(value.vaultRevision, 1)) invalid(); }
    else if (value.source !== "ephemeral") invalid();
    if (!exactKeys(value, keys) || !revision(value.revision, 1)
      || !provider(value.provider) || !model(value.model)) invalid();
  } else invalid();
  return value as unknown as PrivateBrainModelState;
}

export function parsePrivateBrainVaultState(value: unknown): PrivateBrainVaultState {
  if (!isRecord(value)) invalid();
  if (value.saved === "unavailable") {
    if (!exactKeys(value, ["saved"])) invalid();
  } else if (value.saved === false) {
    if (!exactKeys(value, ["saved", "revision"]) || value.revision !== 0) invalid();
  } else if (value.saved === true) {
    if (!exactKeys(value, ["saved", "revision", "provider", "model"]) || !revision(value.revision, 1)
      || !provider(value.provider) || !model(value.model)) invalid();
  } else invalid();
  return value as unknown as PrivateBrainVaultState;
}

export function parsePrivateBrainJob(value: unknown): PrivateBrainJob {
  if (!isRecord(value) || !isId(value.jobId) || !isId(value.agentId) || !isId(value.originalInstanceId)
    || !revision(value.modelRevision, 1) || !revision(value.generation, 1)
    || !PRIVATE_BRAIN_JOB_STATES.includes(value.state as PrivateBrainJobState)
    || !isTimestamp(value.createdAt) || !isTimestamp(value.updatedAt) || value.updatedAt < value.createdAt) invalid();
  const keys = ["jobId", "agentId", "originalInstanceId", "modelRevision", "generation", "state", "createdAt", "updatedAt"];
  if (value.state === "completed") {
    keys.push("reply"); if (!isPrivateBrainText(value.reply)) invalid();
  }
  if (value.state === "failed") {
    keys.push("error");
    if (value.error !== "provider_unavailable" && value.error !== "research_unavailable" && value.error !== "invalid_result") invalid();
  }
  if (!exactKeys(value, keys) || value.generation > 3 || (value.state === "queued" && value.generation !== 1)
    || (value.state === "running" && value.generation !== 2)
    || (value.state !== "queued" && value.state !== "running" && value.generation < 2)
    || ((value.state === "completed" || value.state === "failed") && value.generation !== 3)) invalid();
  return value as unknown as PrivateBrainJob;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
/** L3: the interpret result, re-derived (see PrivateBrainInterpret): the readings are re-validated by the shared validator from the owner's
 * statements and each reading's own owner slice, and the conflicts and the tripwire are recomputed; anything that differs is invalid. */
export function parsePrivateBrainInterpret(value: unknown): PrivateBrainInterpret {
  if (!isRecord(value)) invalid();
  if (value.state === "refused") {
    if (!exactKeys(value, ["state", "code", "readingId"])
      || !([...BEHAVIOR_RULE_READING_REFUSALS, ...PRIVATE_READINGS_FAILURES] as readonly unknown[]).includes(value.code)
      || (value.readingId !== null && (typeof value.readingId !== "string" || !/^r(?:[1-9]|1[0-9]|2[0-4])$/.test(value.readingId)))) invalid();
    return value as unknown as PrivateBrainInterpret;
  }
  if (value.state !== "read" || !exactKeys(value, ["state", "statements", "sentences", "exactBuyAmount", "readings", "conflicts", "tripwire"])
    || !Array.isArray(value.statements) || !Array.isArray(value.sentences) || !Array.isArray(value.readings)
    || typeof value.exactBuyAmount !== "boolean") invalid();
  const statementList: readonly unknown[] = value.statements as unknown[]; const sentenceList: readonly unknown[] = value.sentences as unknown[];
  const readings: readonly unknown[] = value.readings as unknown[];
  if (statementList.length > PRIVATE_READINGS_MAX_STATEMENTS || !statementList.every((item): item is string => typeof item === "string")
    || !sentenceList.every((item): item is number => typeof item === "number" && Number.isSafeInteger(item) && item >= 0 && item < statementList.length)
    || new Set(sentenceList).size !== sentenceList.length) invalid();
  const statements = statementList as string[]; const sentences = sentenceList as number[];
  if (!readings.every((item) => isRecord(item) && typeof item.span === "string")) invalid();
  const output = JSON.stringify({ schema: BEHAVIOR_RULE_READING_SCHEMA, readings: (readings as Record<string, unknown>[]).map((item) => ({ id: item.id,
    sentence: item.sentence, span: item.span, kind: item.kind, value: item.value })) });
  const checked = parseBehaviorRuleReadings(output, { statements, scope: "setup", sentences, exactBuyAmount: value.exactBuyAmount });
  if (!checked.ok || canonicalJson(checked.readings.map((reading) => ({ ...reading, span: statements[reading.sentence]!.slice(reading.sliceStart, reading.sliceEnd) })))
    !== canonicalJson(readings) || canonicalJson(checked.conflicts) !== canonicalJson(value.conflicts)) invalid();
  const tripwire = privateReadingsTripwire(sentences.map((index) => ({ statementIndex: index, exact: statements[index]! })), checked.readings);
  if (canonicalJson(tripwire) !== canonicalJson(value.tripwire)) invalid();
  return Object.freeze({ state: "read", statements: Object.freeze([...statements]), sentences: Object.freeze([...sentences]),
    exactBuyAmount: value.exactBuyAmount, readings: Object.freeze(checked.readings.map((reading) => Object.freeze({ ...reading,
      span: statements[reading.sentence]!.slice(reading.sliceStart, reading.sliceEnd) }))), conflicts: checked.conflicts, tripwire });
}

/** L5: a plan answer. A record must pass the strict reader (re-validated from the owner's text and digest-bound); a refusal is a closed code. */
export function parsePrivateBrainPlan(value: unknown): PrivateBrainPlan {
  if (!isRecord(value)) invalid();
  if (value.state === "refused") {
    if (!exactKeys(value, ["state", "code"]) || !(PRIVATE_CHAT_PLAN_REFUSALS as readonly unknown[]).includes(value.code)) invalid();
    return Object.freeze({ state: "refused", code: value.code as PrivateChatPlanRefusal });
  }
  if (value.state !== "plan" || !exactKeys(value, ["state", "record"])) invalid();
  const record = parsePrivateChatPlanRecord(value.record);
  if (!record) invalid();
  return Object.freeze({ state: "plan", record });
}

/** Review R3-9: a withdrawal answer (distinct `cx_` ids, at most 64; or a closed refusal). */
export function parsePrivateBrainChatExits(value: unknown): PrivateBrainChatExits {
  if (!isRecord(value)) invalid();
  if (value.state === "refused") {
    if (!exactKeys(value, ["state", "code"]) || !(PRIVATE_CHAT_EXIT_WITHDRAW_REFUSALS as readonly unknown[]).includes(value.code)) invalid();
    return Object.freeze({ state: "refused", code: value.code as PrivateChatExitWithdrawRefusal });
  }
  if (value.state === "standing") {
    if (!exactKeys(value, ["state", "exits"]) || !Array.isArray(value.exits) || value.exits.length > 64) invalid();
    const exits = (value.exits as unknown[]).map((item) => {
      if (!isRecord(item) || !exactKeys(item, ["id", "mint", "after", "sellBps", "createdAt"]) || typeof item.id !== "string"
        || !/^cx_[0-9a-f]{24}$/.test(item.id) || typeof item.mint !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(item.mint)
        || (item.after !== "this_buy" && item.after !== "held_position") || ![2500, 5000, 10000].includes(item.sellBps as number)
        || !isTimestamp(item.createdAt)) invalid();
      return Object.freeze({ id: item.id, mint: item.mint, after: item.after, sellBps: item.sellBps as 2500 | 5000 | 10000, createdAt: item.createdAt });
    });
    if (new Set(exits.map((item) => item.id)).size !== exits.length) invalid();
    return Object.freeze({ state: "standing", exits: Object.freeze(exits) });
  }
  if (value.state !== "withdrawn" || !exactKeys(value, ["state", "ids"]) || !Array.isArray(value.ids) || value.ids.length > 64
    || value.ids.some((id) => typeof id !== "string" || !/^cx_[0-9a-f]{24}$/.test(id)) || new Set(value.ids).size !== value.ids.length) invalid();
  return Object.freeze({ state: "withdrawn", ids: Object.freeze([...(value.ids as string[])]) });
}
/** 0.13.0 B3: closed parse of the one-off buy row outcomes: at most 12 rows (one per step), distinct step ids, closed states. */
export function parsePrivateBrainAdhocOutcomes(value: unknown): PrivateBrainAdhocOutcomes {
  if (!isRecord(value) || !exactKeys(value, ["rows"]) || !Array.isArray(value.rows) || value.rows.length > 12) invalid();
  const rows = (value.rows as unknown[]).map((item) => {
    if (!isRecord(item) || !exactKeys(item, ["stepId", "state", "reason", "attemptKey", "updatedAt"]) || typeof item.stepId !== "string"
      || !/^s(?:[1-9]|1[0-2])$/.test(item.stepId) || !(PRIVATE_ADHOC_ROW_OUTCOME_STATES as readonly unknown[]).includes(item.state)
      || (item.reason !== null && (typeof item.reason !== "string" || !/^[a-z0-9_:]{1,96}$/.test(item.reason)))
      || (item.attemptKey !== null && (typeof item.attemptKey !== "string" || !/^att:[0-9a-f]{32}$/.test(item.attemptKey)))
      || (item.updatedAt !== null && !isTimestamp(item.updatedAt))) invalid();
    return Object.freeze({ stepId: item.stepId, state: item.state as PrivateAdhocRowOutcomeState, reason: item.reason as string | null,
      attemptKey: item.attemptKey as string | null, updatedAt: item.updatedAt as number | null });
  });
  if (new Set(rows.map((item) => item.stepId)).size !== rows.length) invalid();
  return Object.freeze({ rows: Object.freeze(rows) });
}
/** Closed parse of the engine status: exact keys, closed states, bounded numbers; `ready` carries no times and no count. */
export function parsePrivateBrainEngineStatus(value: unknown): PrivateBrainEngineStatus {
  if (!isRecord(value) || !exactKeys(value, ["research", "model"])) invalid();
  const model = value.model;
  if (!isRecord(model) || !exactKeys(model, ["lastFailure", "at"])
    || (model.lastFailure === null ? model.at !== null
      : !(PRIVATE_PROVIDER_FAILURE_LABELS as readonly unknown[]).includes(model.lastFailure) || !isTimestamp(model.at))) invalid();
  const research = value.research;
  if (!isRecord(research) || !exactKeys(research, ["state", "until", "skipped", "since"]) || !revision(research.skipped)) invalid();
  if (research.state === "ready") {
    if (research.until !== null || research.since !== null || research.skipped !== 0) invalid();
  } else if (research.state === "budget_blocked") {
    if (!isTimestamp(research.until) || (research.since !== null && !isTimestamp(research.since))) invalid();
  } else invalid();
  return value as unknown as PrivateBrainEngineStatus;
}
export function parsePrivateBrainResponse(value: unknown): PrivateBrainResponse {
  binding(value);
  const keys = [...BINDING_KEYS, "ok"];
  if (value.ok === true) {
    if (Object.hasOwn(value, "interpret")) { keys.push("interpret"); parsePrivateBrainInterpret(value.interpret); }
    else if (Object.hasOwn(value, "plan")) { keys.push("plan"); parsePrivateBrainPlan(value.plan); }
    else if (Object.hasOwn(value, "chatExits")) { keys.push("chatExits"); parsePrivateBrainChatExits(value.chatExits); }
    else if (Object.hasOwn(value, "engine")) { keys.push("engine"); parsePrivateBrainEngineStatus(value.engine); }
    else if (Object.hasOwn(value, "adhocOutcomes")) { keys.push("adhocOutcomes"); parsePrivateBrainAdhocOutcomes(value.adhocOutcomes); }
    else if (Object.hasOwn(value, "job")) {
      keys.push("job");
      const job = parsePrivateBrainJob(value.job);
      if (job.agentId !== value.agentId) invalid();
    } else { keys.push("model", "vault"); parsePrivateBrainModelState(value.model); parsePrivateBrainVaultState(value.vault); }
  } else if (value.ok === false) {
    keys.push("error"); if (!PRIVATE_BRAIN_ERRORS.includes(value.error as PrivateBrainErrorCode)) invalid();
  } else invalid();
  if (!exactKeys(value, keys)) invalid();
  boundedFrame(value);
  return value as unknown as PrivateBrainResponse;
}

function responseBinding(request: PrivateBrainRequest): PrivateBrainBinding {
  return { channel: "private_brain", version: 1, id: request.id, localProfileId: request.localProfileId,
    instanceId: request.instanceId, agentId: request.agentId };
}
export function privateBrainSuccess(request: PrivateBrainRequest, data: { job: PrivateBrainJob } | { model: PrivateBrainModelState; vault: PrivateBrainVaultState }
  | { interpret: PrivateBrainInterpret } | { plan: PrivateBrainPlan } | { chatExits: PrivateBrainChatExits } | { engine: PrivateBrainEngineStatus }
  | { adhocOutcomes: PrivateBrainAdhocOutcomes }): PrivateBrainResponse {
  return parsePrivateBrainResponse({ ...responseBinding(request), ok: true, ...data });
}
export function privateBrainFailure(request: PrivateBrainRequest, error: PrivateBrainErrorCode): PrivateBrainResponse {
  return parsePrivateBrainResponse({ ...responseBinding(request), ok: false, error });
}
