/** A2 T7: `balchemy runner guardrails <agent> [status|tighten|raise|settle|rebuild]`, the owner's command for the five wallet-signed
 * guardrails (plan A2 sections 2.2, 2.3 and 2.7), and the signature step the cockpit's setup shares with it.
 *
 * - status: the signed and effective limits and the usage block (read only).
 * - tighten: lower any limits at once (passphrase-free), except a stop-loss tightening while a position is open: its card first lists what
 *   the new stop-loss sells at the last valuation, then the passphrase is asked (M8). The receipt says what the plan now does.
 * - raise: back up to the signed values with the passphrase (`relax_within_signed`); above them a NEW wallet signature: the card shows
 *   before -> after, what the plan then does (R4) and the K2 sentence, the runner opens the request (the passphrase when it is looser or the
 *   first one), the owner signs in the browser, then types SET LIMITS <agent>; only then is the signature fetched (`poll`, M9).
 * - settle <reservation-id>: close an open usage entry no position carries as a loss (typed SETTLE <agent>, passphrase).
 * - rebuild: rebuild a missing or damaged usage block, the bankroll counted as used up (typed REBUILD <agent>, passphrase).
 * A changing frame whose reply is lost is never sent again. Every line is code-built; nothing here signs a transaction or moves funds. */
import type { BehaviorRuleRevision } from "@balchemyai/agent-rules";
import type { RunnerGuardrailsLimits } from "@balchemyai/agent-sdk";
import { TerminalError } from "../errors.js";
import type { OwnerTextStyle } from "./owner-text.js";
import { isId } from "./protocol.js";
import { knownRunnerAgents, runnerNotRunningError } from "./not-running.js";
import { readPrivateBrainTarget, type PrivateBrainTarget } from "./private-brain-client.js";
import { parsePrivateGuardrailsRequest, type PrivateGuardrailsChannelError, type PrivateGuardrailsLink, type PrivateGuardrailsRequest,
  type PrivateGuardrailsResponse, type PrivateGuardrailsStatus, type PrivateGuardrailsStopPreviewItem, type PrivateGuardrailsUsage } from "./private-guardrails-protocol.js";
import { privateGuardrailsBinding, PrivateGuardrailsTransportError, requestPrivateGuardrails, type PrivateGuardrailsClient } from "./private-guardrails-client.js";
import { exchangeWithSocketProof, socketProofText, socketProofUnlock, type SocketProofSecret, type SocketProofStop } from "./private-socket-proof-client.js";
import type { PrivateTradingWalletTransport } from "./private-trading-keystore-client.js";
import type { WalletPrompt } from "./private-trading-keystore-ui.js";
import { parsePrivateGuardrailValue, privateGuardrailDirection, privateGuardrailPercent, privateGuardrailsChangeRows, privateGuardrailsLines,
  privateGuardrailsPlanChange, privateGuardrailsPlanRows, privateGuardrailsProblem, privateGuardrailsResetText, privateGuardrailsRevisionPlan, privateGuardrailsUsageLines, PRIVATE_GUARDRAIL_FIELDS,
  PRIVATE_GUARDRAILS_OVERRIDE, type PrivateGuardrailField, type PrivateGuardrailsPlanFacts, type PrivateGuardrailsPlanRow } from "./private-guardrails-text.js";
import { privateLamportsToSol } from "./private-spend-cap.js";
import { PRIVATE_GUARDRAILS_ENABLED } from "./private-guardrails.js";

export type GuardrailsCommand = { agentId: string; action: "status" }
  | { agentId: string; action: "tighten" | "raise"; changes: Partial<RunnerGuardrailsLimits> }
  | { agentId: string; action: "settle"; reservationId: string }
  | { agentId: string; action: "rebuild" };
export type PrivateGuardrailsCommandResult =
  /** `plan`: what the confirmed plan does under the effective guardrails (T6's derivation), only in guardrails mode with a readable plan. */
  | { kind: "status"; status: PrivateGuardrailsStatus; plan?: PrivateGuardrailsPlanRow[] }
  /** `sealed` false (re-verify D2 N4): saved on this computer but not sealed, so not in force (`effective` is what is in force). Absent: an
   * older runner (the receipt as before). `inForceKnown` false (A2 security F4): no sealed latch verifies now, so `effective` is only the
   * saved values and the receipt says the values in force could not be read. */
  | { kind: "applied"; action: "tighten" | "relax"; effective: RunnerGuardrailsLimits; plan: string[]; sealed?: boolean; inForceKnown?: boolean }
  /** `sealed` (D2 F5): the runner's poll answer said the sealed latch holds the record; false: stored here, not sealed yet. */
  | { kind: "signed"; version: number; effective: RunnerGuardrailsLimits | null; sealed: boolean }
  | { kind: "pending"; link: PrivateGuardrailsLink; reason: "not_confirmed" | "expired" | "not_signed_yet" }
  | { kind: "usage"; usage: PrivateGuardrailsUsage }
  | { kind: "cancelled"; reason: string }
  | { kind: "refused"; code: PrivateGuardrailsChannelError; text: string }
  | { kind: "outcome_unknown"; text: string };

const COMMAND_TITLE = "Invalid guardrails command";
function invalid(cause = "Use runner guardrails <agent> [status | tighten | raise | settle <reservation-id> | rebuild]."): never {
  throw new TerminalError({ code: "RUNTIME_ERROR", title: COMMAND_TITLE, cause,
    fix: "tighten and raise take --bankroll SOL|none, --per-trade SOL|none, --open-sol SOL|none, --open-trades N|none, --stop-loss PERCENT, --daily SOL|none.",
    exitCode: 2 });
}
export function parsePrivateGuardrailsArguments(args: string[]): GuardrailsCommand {
  const [agentId, action = "status", ...rest] = args;
  if (!isId(agentId)) invalid();
  if (action === "status") { if (rest.length) invalid(); return Object.freeze({ agentId, action }); }
  if (action === "rebuild") { if (rest.length) invalid(); return Object.freeze({ agentId, action }); }
  if (action === "settle") {
    if (rest.length !== 1 || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(rest[0]!)) invalid("Use runner guardrails <agent> settle <reservation-id> (shown by runner guardrails <agent> status).");
    return Object.freeze({ agentId, action, reservationId: rest[0]! });
  }
  if (action !== "tighten" && action !== "raise") invalid();
  if (!rest.length || rest.length % 2 !== 0) invalid("Name at least one limit to change, each flag with its value.");
  const changes: Partial<Record<PrivateGuardrailField, unknown>> = {};
  for (let index = 0; index < rest.length; index += 2) {
    const entry = PRIVATE_GUARDRAIL_FIELDS.find((item) => item.flag === rest[index]);
    if (!entry || Object.hasOwn(changes, entry.field)) invalid();
    const value = parsePrivateGuardrailValue(entry.field, rest[index + 1]!);
    if (value === undefined) invalid(`${rest[index]} ${rest[index + 1]} is not a value this limit takes.`);
    changes[entry.field] = value;
  }
  return Object.freeze({ agentId, action, changes: changes as Partial<RunnerGuardrailsLimits> });
}

export const PRIVATE_GUARDRAILS_ERROR_TEXT: Readonly<Partial<Record<PrivateGuardrailsChannelError, string>>> = Object.freeze({
  guardrails_unavailable: "This version ships the signed guardrails switched off, so nothing was changed. Your spend limits work as before.",
  not_signed: "No signed guardrails are sealed on this computer yet. Sign them first (raise opens the request). Nothing was changed.",
  above_signed: "A value is looser than the one you signed: that needs a new wallet signature (runner guardrails <agent> raise). Nothing was changed.",
  not_tightening: "A value is looser than the current one, so this is not a tightening (use raise). Nothing was changed.",
  version_not_increasing: "Balchemy holds a newer signed version than this request. Read the status, then try again. Nothing was changed.",
  usage_unavailable: "The usage counter cannot be read or written right now (unlock the trading wallet, then try again). Nothing was changed.",
  usage_entry_missing: "No open usage entry has that reservation id. Read the status for the list. Nothing was changed.",
  usage_entry_tracked: "That entry is an open position or a buy still in flight: it settles through its own exit. Nothing was changed.",
  owner_approval_unverifiable: "This runner cannot check a wallet signature of this pairing (only a Solana pairing signs guardrails). Nothing was changed.",
  approval_unavailable: "Balchemy could not be reached for the signed guardrails right now. Nothing was changed; try again shortly.",
  approval_mismatch: "Balchemy's answer did not match what this runner asked for, so nothing was stored.",
  approval_superseded: "A newer request replaced this one. Read the status, then open a new request.",
  lease_unavailable: "The runner has not reported to Balchemy yet. Wait a moment, then try again. Nothing was changed.",
  wallet_missing: "There is no trading wallet linked for this agent yet. Nothing was changed.",
  // A2 security F7: raise cannot open a request while the seal of your Hub wallet is lost; the seal card repairs that first.
  guardrails_unsealed: "Your signed guardrails are missing, damaged or not sealed on this computer. Run the seal card first (balchemy runner owner-pin <agent>; "
    + "it also seals your Hub wallet again if that seal was lost); if they still do not verify, sign them again (raise). New buys stay paused until then.",
  guardrails_check_unavailable: "Balchemy could not be asked for your signed guardrails yet; new buys wait until it answers.",
  // Re-verify D2 N3: the request found a newer signed record that is not sealed here.
  authority_unsealed: "Balchemy holds a newer signed version of your guardrails than the one sealed on this computer. Seal it first: "
    + "balchemy runner owner-pin <agent> shows its values, then asks your passphrase. Then run raise again. Nothing was requested.",
  state_unavailable: "The guardrails state could not be read right now. Nothing was changed; check balchemy runner status.",
});
export function privateGuardrailsErrorText(code: PrivateGuardrailsChannelError, agentId: string): string {
  return (PRIVATE_GUARDRAILS_ERROR_TEXT[code] ?? `The runner refused this change (${code.replace(/_/g, " ")}). Nothing was changed.`).replace(/<agent>/g, agentId);
}

/** The pieces the CLI command and the cockpit share (one owner socket, one validated exchange). */
export interface PrivateGuardrailsDeps {
  target: PrivateBrainTarget;
  transport?: PrivateGuardrailsClient;
  walletTransport?: PrivateTradingWalletTransport;
  /** The hidden prompt of the socket proof (null: none; proof_required then ends with its plain text). */
  secret: SocketProofSecret | null;
  /** A passphrase this card already holds (the cockpit's seal card, decision 1); tried before any prompt. */
  known?: string;
}
type Outcome = { kind: "response"; response: PrivateGuardrailsResponse } | { kind: "stop"; stop: SocketProofStop } | { kind: "cancelled" }
  | { kind: "unknown" } | { kind: "unreachable" };
/** One owner change through the socket proof (asked only on proof_required). A lost reply of a changing frame is `unknown`, never resent. */
export async function exchangePrivateGuardrails(deps: PrivateGuardrailsDeps, build: (passphrase?: string) => PrivateGuardrailsRequest): Promise<Outcome> {
  const send = deps.transport ?? requestPrivateGuardrails;
  try {
    const outcome = await exchangeWithSocketProof({ build: (passphrase) => build(passphrase), send: (request) => send(deps.target.socketPath, request),
      error: (reply) => (reply.ok ? undefined : reply.error), secret: deps.secret, ...(deps.known !== undefined ? { known: deps.known } : {}),
      unlock: socketProofUnlock(deps.target, deps.walletTransport) });
    if (outcome.kind === "response") return outcome;
    if (outcome.kind === "cancelled") return { kind: "cancelled" };
    return { kind: "stop", stop: outcome };
  } catch (error: unknown) {
    return error instanceof PrivateGuardrailsTransportError && error.code === "connection_unavailable" ? { kind: "unreachable" } : { kind: "unknown" };
  }
}
const frame = (target: PrivateBrainTarget, body: Record<string, unknown>, passphrase?: string): PrivateGuardrailsRequest =>
  parsePrivateGuardrailsRequest({ ...privateGuardrailsBinding(target), ...body, ...(passphrase !== undefined ? { passphrase } : {}) });
/** The status (read only); undefined when it cannot be read. */
export async function readPrivateGuardrailsStatus(target: PrivateBrainTarget, transport: PrivateGuardrailsClient = requestPrivateGuardrails): Promise<PrivateGuardrailsStatus | undefined> {
  try {
    const response = await transport(target.socketPath, frame(target, { action: "status" }));
    return response.ok && response.data.kind === "status" ? response.data.status : undefined;
  } catch { return undefined; }
}
/** The stop-loss preview (read only); undefined when it cannot be read. */
export async function readPrivateGuardrailsStopPreview(target: PrivateBrainTarget, maxStopLossBps: number, transport: PrivateGuardrailsClient = requestPrivateGuardrails):
  Promise<{ items: PrivateGuardrailsStopPreviewItem[]; more: number } | undefined> {
  try {
    const response = await transport(target.socketPath, frame(target, { action: "stop_preview", maxStopLossBps }));
    return response.ok && response.data.kind === "stop_preview" ? { items: response.data.items, more: response.data.more } : undefined;
  } catch { return undefined; }
}
/** The M8 list (both cards): what a stop-loss of `next` sells at the last valuation. A position with no recent price "may sell". */
export function privateGuardrailsStopPreviewLines(preview: { items: PrivateGuardrailsStopPreviewItem[]; more: number } | undefined, clock: (ms: number) => string
  = (ms) => new Date(ms).toISOString().slice(11, 16)): string[] {
  if (!preview) return ["Open positions: the list could not be read right now, so any of them may sell at once with the new stop-loss."];
  if (!preview.items.length) return ["No open position: the new stop-loss sells nothing now."];
  const mint = (value: string): string => `${value.slice(0, 4)}…${value.slice(-4)}`;
  const lines = ["Open positions at their last price (the new stop-loss applies to them too):", ...preview.items.map((item) => {
    // Delivery 3a-1: a position with no automatic stop-loss (null) reads "none".
    const current = item.stopBps === null ? "none" : privateGuardrailPercent(item.stopBps);
    const change = item.nextStopBps === item.stopBps ? `stop-loss ${current} (unchanged)`
      : `stop-loss ${current} -> ${privateGuardrailPercent(item.nextStopBps)}`;
    const valued = item.valueLamports !== null && item.observedAt !== null ? `, worth ${privateLamportsToSol(item.valueLamports)} at ${clock(item.observedAt)}` : "";
    const verdict = item.outcome === "sells" ? "SELLS at once" : item.outcome === "keeps" ? "keeps (above the new stop-loss)" : "MAY SELL at once (no recent price)";
    return `  ${mint(item.tokenMint)}  cost ${privateLamportsToSol(item.costLamports)}${valued}; ${change}: ${verdict}`;
  }), ...(preview.more ? [`  +${preview.more} more open positions (each may sell at once)`] : [])];
  return lines;
}

/** What the confirmed plan does under the effective guardrails (status only): the review's rows, both numbers on each `!` row (T6's derivation),
 * or that it runs as written. Undefined outside guardrails mode or when the plan cannot be read. */
export async function privateGuardrailsStatusPlan(status: PrivateGuardrailsStatus, agentId: string,
  plan: ((agentId: string) => Promise<PrivateGuardrailsPlanFacts | undefined>) | undefined, rows: typeof privateGuardrailsPlanRows = privateGuardrailsPlanRows):
  Promise<PrivateGuardrailsPlanRow[] | undefined> {
  if (status.mode !== "guardrails" || !status.effective || !plan) return undefined;
  const facts = await plan(agentId).catch(() => undefined);
  return facts ? rows(facts, status.effective) : undefined;
}
function statusPlanLines(rows: PrivateGuardrailsPlanRow[] | undefined): string[] {
  if (!rows) return [];
  if (!rows.length) return ["Your plan: runs as written (every value is inside your guardrails)."];
  return ["Your plan under these guardrails:", ...rows.flatMap((row) => row.mark === "!" ? [`  ! ${row.text}`, ...(row.detail ? [`      ${row.detail}`] : [])] : [`  ${row.text}`])];
}

/** The status as owner lines (the CLI's status and the cockpit's Guardrails card); `plan`: privateGuardrailsStatusPlan. */
export function formatPrivateGuardrailsStatus(status: PrivateGuardrailsStatus, agentId: string, plan?: PrivateGuardrailsPlanRow[]): string {
  if (!status.enabled && status.mode === "legacy") return `${agentId} uses its spend limits as before: this version ships the signed guardrails switched off.\n`;
  if (status.mode === "legacy") return [`${agentId} has no signed guardrails yet (its spend limits work as before).`,
    `Sign them: balchemy runner guardrails ${agentId} raise --bankroll SOL --per-trade SOL --open-sol SOL --open-trades N --stop-loss PERCENT`, ""].join("\n");
  const lines = [PRIVATE_GUARDRAILS_OVERRIDE];
  if (status.signed) lines.push(`Signed: version ${status.signed.version}, ${status.signed.approvedAt.slice(0, 10)}`);
  else lines.push("Signed: not readable on this computer (new buys stay paused until you sign again)");
  if (status.effective) lines.push("Effective now:", ...privateGuardrailsLines(status.effective), "Usage:",
    ...privateGuardrailsUsageLines(status.effective, status.usage).map((row) => `  ${row.full ? "! " : ""}${row.text}${row.full ? " (new buys wait)" : ""}`),
    ...statusPlanLines(plan));
  if (status.check === "unavailable") lines.push("Balchemy could not be asked for your signed guardrails yet; new buys wait until it answers.");
  for (const item of status.usage?.unaccounted ?? []) {
    lines.push(`Not matched to a position: ${privateLamportsToSol(item.openLamports)} (reservation ${item.reservationId}). `
      + `If its tokens are gone, close it as a loss: balchemy runner guardrails ${agentId} settle ${item.reservationId}`);
  }
  if (status.usage?.unaccountedMore) lines.push(`+${status.usage.unaccountedMore} more not matched to a position.`);
  return `${lines.join("\n")}\n`;
}

/** The signature step (the cockpit's setup and `raise` above the signed values): the request (its proof when looser or first), the K2
 * sentence from the status read AFTER it, the link and check code, the typed SET LIMITS <agent> after signing, and only then the poll.
 * Nothing is polled before the typed phrase. Re-verify D2 N3: a newer record Balchemy holds that is not sealed here refuses the request
 * (`authority_unsealed`, nothing is created); with `seal` the seal card opens for it (it shows those values and seals them with the
 * passphrase) and the request is sent once more. */
export interface PrivateGuardrailsSignDeps extends PrivateGuardrailsDeps {
  write(text: string): void | Promise<void>;
  /** Cockpit only (finding 31): marks the typed phrase's own line for the card (owner-text.ts); absent on the plain terminal. */
  ownerText?: OwnerTextStyle;
  /** The typed phrase, asked after the owner signed in the browser; null: closed. */
  line(label: string): Promise<string | null>;
  openUrl?(url: string): void;
  sleep?(ms: number): Promise<void>;
  /** Poll rounds after SET LIMITS (3 s apart). */
  pollRounds?: number;
  /** The seal card (owner-pin) for this agent; true when it sealed. Absent: the refusal text names the command. */
  seal?(agentId: string): Promise<boolean>;
}
/** Re-verify D2 N3: shown before the seal card opens for a recovered record. */
export const PRIVATE_GUARDRAILS_RECOVERED_SEAL_REASON = "Balchemy holds a newer signed version of your guardrails than the one sealed on this computer. "
  + "Seal it first (the card shows its values); then this request is sent again.";
export async function runPrivateGuardrailsSignature(deps: PrivateGuardrailsSignDeps, limits: RunnerGuardrailsLimits): Promise<PrivateGuardrailsCommandResult> {
  const { target } = deps; const agentId = target.agentId;
  const build = (passphrase?: string): PrivateGuardrailsRequest => frame(target, { action: "request", limits }, passphrase);
  let outcome = await exchangePrivateGuardrails(deps, build);
  if (deps.seal && outcome.kind === "response" && !outcome.response.ok && outcome.response.error === "authority_unsealed") {
    await deps.write(`${PRIVATE_GUARDRAILS_RECOVERED_SEAL_REASON}\n`);
    if (!(await deps.seal(agentId))) return { kind: "cancelled", reason: "The newer signed version was not sealed, so no request was sent. Nothing was changed." };
    // Once only: a second refusal is shown as it is.
    outcome = await exchangePrivateGuardrails(deps, build);
  }
  const ended = endOf(outcome, agentId);
  if (ended) return ended;
  const response = (outcome as { response: PrivateGuardrailsResponse }).response;
  if (!response.ok) return { kind: "refused", code: response.error, text: privateGuardrailsErrorText(response.error, agentId) };
  if (response.data.kind !== "link") return { kind: "outcome_unknown", text: "The runner's answer was not a request link. Nothing was polled; read the status." };
  const link = response.data.link;
  const after = await readPrivateGuardrailsStatus(target, deps.transport);
  const url = `${link.frontendOrigin}${link.path}`;
  await deps.write([`Version ${link.version} to sign:`, ...privateGuardrailsLines(link.limits),
    after ? privateGuardrailsResetText(after.signed?.limits ?? null, link.limits) : "If this bankroll differs from the one you signed before, the profit and loss counted so far start again from 0. Open trades still count.",
    `Sign it in your browser: ${url}`, `Check code ${link.checkCode}: it must match the page. Sign only if it does. The request expires at ${link.expiresAt.slice(11, 16)} UTC.`, ""].join("\n"));
  try { deps.openUrl?.(url); } catch { /* The link above is complete. */ }
  const phrase = `SET LIMITS ${agentId}`;
  if (deps.ownerText) await deps.write(`${deps.ownerText.line("type", phrase)}\n`);
  const typed = await deps.line(`After you signed in the browser, type ${phrase} (any other answer stops here): `);
  if (typed === null || typed.trim() !== phrase) return { kind: "pending", link, reason: "not_confirmed" };
  const rounds = Math.max(1, deps.pollRounds ?? 20);
  for (let round = 0; round < rounds; round++) {
    // A poll is safe to send again (the same approval is accepted again); a lost reply only means another round.
    let reply: PrivateGuardrailsResponse | undefined;
    try { reply = await (deps.transport ?? requestPrivateGuardrails)(target.socketPath, frame(target, { action: "poll", challengeId: link.challengeId })); }
    catch { reply = undefined; }
    if (reply?.ok && reply.data.kind === "poll") {
      if (reply.data.state === "approved") {
        const status = await readPrivateGuardrailsStatus(target, deps.transport);
        return { kind: "signed", version: link.version, effective: status?.effective ?? null, sealed: reply.data.sealed === true };
      }
      if (reply.data.state === "expired") return { kind: "pending", link, reason: "expired" };
    } else if (reply && !reply.ok && reply.error !== "approval_unavailable" && reply.error !== "lease_unavailable") {
      return { kind: "refused", code: reply.error, text: privateGuardrailsErrorText(reply.error, agentId) };
    }
    await (deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))))(3_000);
  }
  return { kind: "pending", link, reason: "not_signed_yet" };
}
/** Re-verify D2 N4: the receipt of a tighten or relax. Not sealed: no plan line (nothing in force changed). */
function appliedResult(action: "tighten" | "relax", data: { effective: RunnerGuardrailsLimits; sealed?: boolean; inForceKnown?: boolean },
  plan: PrivateGuardrailsPlanFacts | undefined, before: RunnerGuardrailsLimits | null): PrivateGuardrailsCommandResult {
  return { kind: "applied", action, effective: data.effective, plan: plan && data.sealed !== false ? privateGuardrailsPlanChange(plan, before, data.effective, "now") : [],
    ...(data.sealed !== undefined ? { sealed: data.sealed } : {}), ...(data.inForceKnown !== undefined ? { inForceKnown: data.inForceKnown } : {}) };
}
function endOf(outcome: Outcome, agentId: string): PrivateGuardrailsCommandResult | undefined {
  if (outcome.kind === "response") return undefined;
  if (outcome.kind === "cancelled") return { kind: "cancelled", reason: "Closed. Nothing was changed." };
  if (outcome.kind === "stop") return { kind: "cancelled", reason: socketProofText(outcome.stop, agentId) };
  if (outcome.kind === "unreachable") return { kind: "refused", code: "state_unavailable", text: "The runner could not be reached. Nothing was changed; check balchemy runner status." };
  return { kind: "outcome_unknown", text: "The runner did not answer, so the outcome is unknown. It was not sent again; read the status before another change." };
}

export interface PrivateGuardrailsCommandOptions {
  args: string[]; directory: string; interactive: boolean;
  write(text: string): void | Promise<void>;
  /** Cockpit only (finding 31): marks the typed phrase's own line for the card (owner-text.ts); absent on the plain terminal. */
  ownerText?: OwnerTextStyle;
  resolveTarget?(agentId: string): PrivateBrainTarget;
  transport?: PrivateGuardrailsClient;
  walletTransport?: PrivateTradingWalletTransport;
  /** Typed phrases (and, without `proofSecret`, the hidden passphrase). The CLI: the terminal prompt. */
  createPrompt?(): WalletPrompt;
  proofSecret?: SocketProofSecret | null;
  known?: string;
  openUrl?(url: string): void;
  sleep?(ms: number): Promise<void>;
  pollRounds?: number;
  /** The plan facts for the receipt and the raise card (R4); undefined: no plan line. */
  plan?(agentId: string): Promise<PrivateGuardrailsPlanFacts | undefined>;
  /** The plan rows (T6's derivation); a spec seam only, so a `×` row can be shown to block the change. */
  planRows?: typeof privateGuardrailsPlanRows;
  /** Re-verify D2 N3: the seal card for a newer signed record found by a raise's request; `prompt` opens this command's prompt (a caller
   * with its own card prompt ignores it). True when it sealed. */
  seal?(agentId: string, prompt: () => Promise<WalletPrompt>): Promise<boolean>;
}
export async function runPrivateGuardrailsCommand(options: PrivateGuardrailsCommandOptions): Promise<PrivateGuardrailsCommandResult> {
  const command = parsePrivateGuardrailsArguments(options.args);
  const agentId = command.agentId;
  let target: PrivateBrainTarget;
  try { target = options.resolveTarget ? options.resolveTarget(agentId) : readPrivateBrainTarget(options.directory, agentId); }
  catch { throw runnerNotRunningError(agentId, knownRunnerAgents(options.directory), "Guardrails unavailable"); }
  const status = await readPrivateGuardrailsStatus(target, options.transport);
  if (!status) return { kind: "refused", code: "state_unavailable", text: privateGuardrailsErrorText("state_unavailable", agentId) };
  if (command.action === "status") {
    const plan = await privateGuardrailsStatusPlan(status, agentId, options.plan, options.planRows);
    return { kind: "status", status, ...(plan ? { plan } : {}) };
  }
  if (!status.enabled) return { kind: "refused", code: "guardrails_unavailable", text: privateGuardrailsErrorText("guardrails_unavailable", agentId) };
  if (!options.interactive) return { kind: "cancelled", reason: "This change asks for a typed confirmation, so it runs only in an interactive terminal. Nothing was changed." };
  let prompt: WalletPrompt | undefined;
  const open = async (): Promise<WalletPrompt> => {
    if (prompt) return prompt;
    if (options.createPrompt) return (prompt = options.createPrompt());
    const { createWalletPrompt } = await import("./private-trading-keystore-ui.js");
    return (prompt = createWalletPrompt());
  };
  const secret: SocketProofSecret | null = options.proofSecret !== undefined ? options.proofSecret : async (label) => (await open()).secret(label);
  const deps: PrivateGuardrailsDeps = { target, secret, ...(options.transport ? { transport: options.transport } : {}),
    ...(options.walletTransport ? { walletTransport: options.walletTransport } : {}), ...(options.known !== undefined ? { known: options.known } : {}) };
  const write = async (text: string): Promise<void> => { await options.write(text); };
  try {
    if (command.action === "settle" || command.action === "rebuild") {
      const phrase = `${command.action === "settle" ? "SETTLE" : "REBUILD"} ${agentId}`;
      await write(command.action === "settle"
        ? "This closes that usage entry as a loss: its whole open cost counts against your bankroll. Use it only when its tokens are gone.\n"
        : "This rebuilds the usage counter from every open position and pending buy at full cost and counts your bankroll as used up until you sign a new bankroll.\n");
      const typed = await (await open()).line(`Type ${phrase} to continue (any other answer changes nothing): `);
      if (typed === null || typed.trim() !== phrase) return { kind: "cancelled", reason: "Not confirmed. Nothing was changed." };
      const outcome = await exchangePrivateGuardrails(deps, (passphrase) => frame(target, command.action === "settle"
        ? { action: "settle_unaccounted", reservationId: command.reservationId } : { action: "rebuild_usage" }, passphrase));
      const ended = endOf(outcome, agentId); if (ended) return ended;
      const response = (outcome as { response: PrivateGuardrailsResponse }).response;
      if (!response.ok) return { kind: "refused", code: response.error, text: privateGuardrailsErrorText(response.error, agentId) };
      return response.data.kind === "usage" ? { kind: "usage", usage: response.data.usage } : { kind: "outcome_unknown", text: "Unexpected answer; read the status." };
    }
    const base = status.effective;
    const signed = status.signed?.limits ?? null;
    if (command.action === "tighten" && !base) return { kind: "refused", code: "not_signed", text: privateGuardrailsErrorText("not_signed", agentId) };
    const reference = base ?? signed;
    const next = { ...(reference ?? {}), ...command.changes } as RunnerGuardrailsLimits;
    const missing = PRIVATE_GUARDRAIL_FIELDS.filter(({ field }) => !Object.hasOwn(next, field) && field !== "daily").map(({ flag }) => flag);
    if (!reference && !Object.hasOwn(next, "daily")) next.daily = { kind: "none" };
    if (missing.length) return { kind: "cancelled", reason: `Nothing is signed yet, so every limit is needed: ${missing.join(", ")}. Nothing was changed.` };
    const problem = privateGuardrailsProblem(next);
    if (problem) return { kind: "cancelled", reason: `${problem} Nothing was changed.` };
    const plan = options.plan ? await options.plan(agentId).catch(() => undefined) : undefined;
    // Plan section 2.9: a change of what the plan does that this version cannot describe blocks the change (and the signature request).
    const undescribed = plan ? (options.planRows ?? privateGuardrailsPlanRows)(plan, next).filter((row) => row.mark === "×") : [];
    if (undescribed.length) {
      return { kind: "cancelled", reason: `${undescribed.map((row) => row.text).join("\n")}\nThis change cannot be described here, so nothing was sent. Nothing was changed.` };
    }
    if (command.action === "tighten") {
      const current = base!;
      if (PRIVATE_GUARDRAIL_FIELDS.some(({ field }) => privateGuardrailDirection(current, next, field) === "raises")) {
        return { kind: "cancelled", reason: "A value is looser than the current one: that is a raise (runner guardrails <agent> raise). Nothing was changed.".replace("<agent>", agentId) };
      }
      await write(["Tighten your guardrails (new buys follow at once):", ...privateGuardrailsChangeRows(current, next), ""].join("\n"));
      if (next.maxStopLossBps < current.maxStopLossBps) {
        // M8: a tighter stop-loss can sell open positions at once: they are listed before the passphrase is asked (always read: the
        // daemon's gate also counts buys in flight, so the list explains a passphrase prompt even when no position is open yet).
        await write(`${privateGuardrailsStopPreviewLines(await readPrivateGuardrailsStopPreview(target, next.maxStopLossBps, options.transport)).join("\n")}\n`
          + "While a position or a buy is open, a tighter stop-loss needs your trading wallet passphrase.\n");
      }
      const outcome = await exchangePrivateGuardrails(deps, (passphrase) => frame(target, { action: "tighten", limits: next }, passphrase));
      const ended = endOf(outcome, agentId); if (ended) return ended;
      const response = (outcome as { response: PrivateGuardrailsResponse }).response;
      if (!response.ok) return { kind: "refused", code: response.error, text: privateGuardrailsErrorText(response.error, agentId) };
      if (response.data.kind !== "applied") return { kind: "outcome_unknown", text: "Unexpected answer; read the status." };
      return appliedResult("tighten", response.data, plan, current);
    }
    // raise: within the signed values a passphrase is enough; above them (or nothing signed yet) a new wallet signature.
    const withinSigned = signed !== null && !PRIVATE_GUARDRAIL_FIELDS.some(({ field }) => privateGuardrailDirection(signed, next, field) === "raises");
    const before = base ?? signed;
    await write([withinSigned ? "Raise your guardrails back toward what you signed:" : "Raise a guardrail: this needs a new wallet signature in the browser, then a typed SET LIMITS.",
      ...(before ? privateGuardrailsChangeRows(before, next) : privateGuardrailsLines(next)),
      ...(plan ? privateGuardrailsPlanChange(plan, before, next, "then") : []), ""].join("\n"));
    if (withinSigned) {
      const outcome = await exchangePrivateGuardrails(deps, (passphrase) => frame(target, { action: "relax_within_signed", limits: next }, passphrase));
      const ended = endOf(outcome, agentId); if (ended) return ended;
      const response = (outcome as { response: PrivateGuardrailsResponse }).response;
      if (!response.ok) return { kind: "refused", code: response.error, text: privateGuardrailsErrorText(response.error, agentId) };
      if (response.data.kind !== "applied") return { kind: "outcome_unknown", text: "Unexpected answer; read the status." };
      return appliedResult("relax", response.data, plan, before);
    }
    // M8 (plan section 2.8): a first signature, or one with a tighter stop-loss, lists what the new stop-loss sells at the last valuation
    // before anything is sent (the open positions follow the signed guardrail at once).
    if (!before || next.maxStopLossBps < before.maxStopLossBps) {
      await write(`${privateGuardrailsStopPreviewLines(await readPrivateGuardrailsStopPreview(target, next.maxStopLossBps, options.transport)).join("\n")}\n`);
    }
    const line = async (label: string): Promise<string | null> => (await open()).line(label);
    const seal = options.seal;
    return await runPrivateGuardrailsSignature({ ...deps, write, line, ...(options.openUrl ? { openUrl: options.openUrl } : {}),
      ...(options.ownerText ? { ownerText: options.ownerText } : {}),
      ...(seal ? { seal: (id: string) => seal(id, open) } : {}),
      ...(options.sleep ? { sleep: options.sleep } : {}), ...(options.pollRounds !== undefined ? { pollRounds: options.pollRounds } : {}) }, next);
  } finally { prompt?.close(); }
}

/** A2 D2 F2: what a rule review applies in guardrails mode: the effective guardrails the status reports (the sealed latch's while one
 * verifies) and the stored buy size. Undefined outside guardrails mode, switched off, or when the status cannot be read (read only; never
 * throws), so a legacy review is byte for byte unchanged. Re-verify D2 N6: `unreadable` when the status says guardrails mode (switched on)
 * but has no effective limits (a broken latch or record): the review then refuses its confirmation. A2 security F6: with this build's
 * guardrails switched on (`enabled`, the compiled constant), a status that cannot be read is `unreadable` too (the review cannot tell a
 * legacy agent from a guarded one, so it never confirms on the compiled values alone); switched off it stays undefined, as before. */
export async function readPrivateGuardrailsReviewContext(directory: string, agentId: string, resolveTarget?: (agentId: string) => PrivateBrainTarget,
  transport?: PrivateGuardrailsClient, enabled: boolean = PRIVATE_GUARDRAILS_ENABLED):
  Promise<{ limits: RunnerGuardrailsLimits; sizingAmountSol: string | undefined } | "unreadable" | undefined> {
  try {
    const target = resolveTarget ? resolveTarget(agentId) : readPrivateBrainTarget(directory, agentId);
    const status = await readPrivateGuardrailsStatus(target, transport);
    if (!status) return enabled ? "unreadable" : undefined;
    if (!status.enabled || status.mode !== "guardrails") return undefined;
    const limits = status.effective;
    if (!limits) return "unreadable";
    const { runPrivateSizingCommand } = await import("./private-sizing-ui.js");
    const sizing = await runPrivateSizingCommand({ args: [agentId], directory, interactive: false, write: () => {},
      flags: { json: false, ci: false, yes: false, force: false, dryRun: false, quiet: false }, ...(resolveTarget ? { resolveTarget } : {}) })
      .catch(() => undefined);
    return { limits, sizingAmountSol: sizing?.kind === "status" ? sizing.status.policy?.amountSol : undefined };
  } catch { return enabled ? "unreadable" : undefined; }
}

/** The plan facts of the confirmed Solana revision and the buy size (read only; undefined when either cannot be read): the receipt's and the
 * raise card's plan lines. */
export async function readPrivateGuardrailsPlan(directory: string, agentId: string, resolveTarget?: (agentId: string) => PrivateBrainTarget):
  Promise<PrivateGuardrailsPlanFacts | undefined> {
  try {
    const [{ runPrivateRuleCommand }, { runPrivateSizingCommand }] = await Promise.all([import("./private-rule-commands.js"), import("./private-sizing-ui.js")]);
    const flags = { json: false, ci: false, yes: false, force: false, dryRun: false, quiet: false };
    const rules = await runPrivateRuleCommand({ args: [agentId, "solana", "show"], directory, interactive: false, write: () => {}, flags,
      ...(resolveTarget ? { resolveTarget: (id: string, chain: "solana" | "base") => ({ ...resolveTarget(id), chain }) } : {}) });
    const revision = rules.kind === "show" ? rules.revision as BehaviorRuleRevision | null : null;
    if (!revision) return undefined;
    const sizing = await runPrivateSizingCommand({ args: [agentId], directory, interactive: false, write: () => {}, flags,
      ...(resolveTarget ? { resolveTarget } : {}) });
    return privateGuardrailsRevisionPlan(revision, sizing.kind === "status" ? sizing.status.policy?.amountSol : undefined);
  } catch { return undefined; }
}

export function formatPrivateGuardrailsResult(result: PrivateGuardrailsCommandResult, agentId: string): string {
  switch (result.kind) {
    case "status": return formatPrivateGuardrailsStatus(result.status, agentId, result.plan);
    case "applied": return result.sealed === false
      ? [`Guardrails saved on this computer, but not sealed, so the change is not in force yet.`,
        `Seal them with balchemy runner owner-pin ${agentId} (the cockpit's arm and /resume cards open the same seal step): the card shows the values, then asks your passphrase.`,
        ...(result.inForceKnown === false
          ? ["In force now: could not be read on this computer (no seal of your guardrails verifies right now: the trading wallet is locked, or the seal "
            + "is missing or damaged). New buys stay paused until you seal."]
          : ["In force now:", ...privateGuardrailsLines(result.effective)]), ""].join("\n")
      : [`Guardrails ${result.action === "tighten" ? "tightened" : "raised back toward what you signed"}. Effective now:`,
        ...privateGuardrailsLines(result.effective), ...result.plan, ""].join("\n");
    case "signed": return (result.sealed ? [`Guardrails version ${result.version} signed, checked against your Hub wallet and sealed on this computer.`,
      ...(result.effective ? privateGuardrailsLines(result.effective) : [])]
      : [`Guardrails version ${result.version} signed and checked against your Hub wallet. It is stored on this computer but not sealed yet, so new buys stay paused.`,
        `Seal it with balchemy runner owner-pin ${agentId} (the cockpit's arm and /resume cards open the same seal step): the card shows the values, then asks your passphrase.`])
      .concat("").join("\n");
    case "pending": return result.reason === "expired" ? "The request expired before it was signed. Nothing was changed; run raise again for a new request.\n"
      : result.reason === "not_confirmed" ? `Not confirmed. Nothing was fetched or changed here. If you signed in the browser, run raise again: the runner reads the signed version first.\n`
      : "The signature has not arrived yet. Nothing was changed here; run raise again after signing (the runner reads the signed version first).\n";
    case "usage": return [`Usage counter ${result.usage.state === "ready" ? "updated" : "damaged"}: ${privateLamportsToSol(result.usage.openLamports)} in ${result.usage.openTrades} open trade${result.usage.openTrades === 1 ? "" : "s"}, `
      + `${privateLamportsToSol(result.usage.netLossLamports)} counted as lost${result.usage.exhausted ? "; the bankroll counts as used up until you sign a new bankroll" : ""}.`, ""].join("\n");
    case "cancelled": return `${result.reason}\n`;
    case "refused": case "outcome_unknown": return `${result.text}\n`;
  }
}
