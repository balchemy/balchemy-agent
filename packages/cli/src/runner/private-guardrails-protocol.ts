/** A2 guardrails (plan A2 sections 2.1, 2.2 and 2.7; T4): the owner-local IPC of the five wallet-signed limits (channel
 * `private_guardrails`, the owner's 0600 socket only; Hub, the SDK and the backend never reach it), plus the closed shapes the store,
 * the authority seal (schema v2) and the socket gate share.
 *
 * Actions: `status` (read); `request` (opens a runner-signed guardrails challenge for exactly these limits at the next version, after
 * the recovery read of the highest stored record; neutral when every limit is equal to or tighter than the sealed signed one, else the
 * trading-wallet passphrase is the proof); `poll` (the owner's wallet signature, verified by the runner against its pinned owner wallet,
 * is the proof); `tighten` (passphrase-free, except a stop-loss tightening while a position or trade is open); `relax_within_signed`
 * (passphrase); `settle_unaccounted` and `rebuild_usage` (passphrase; T5: they rewrite the spend ledger's guardrail usage block under a
 * verified sealed latch and answer its summary); `stop_preview` (read, T7: what a candidate stop-loss guardrail does to each open position
 * at the exit worker's last valuation). `status` also carries the usage block under the sealed latch (T7). A passphrase is never stored or
 * echoed. Strict closed shapes both ways. */
import { runnerGuardrailsFields, type RunnerGuardrailsLimits } from "@balchemyai/agent-sdk";
import { isId, MAX_FRAME_BYTES } from "./protocol.js";
import { isSolanaAddress } from "./solana-base58.js";
import { isTradingWalletPassphrase } from "./private-trading-keystore-protocol.js";
import { PRIVATE_AUTHORITY_ERRORS, PRIVATE_GUARDRAILS_ERRORS, PRIVATE_SOCKET_PROOF_ERRORS } from "./private-socket-proof.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** Placeholder binding fields: only the limits are checked by the SDK's closed guardrails parser here (never signed or sent). */
const LIMITS_ONLY = { localProfileId: "profile", tradingWalletAddress: "11111111111111111111111111111111", walletBindingId: "00000000-0000-4000-8000-000000000000", version: 1 };

function invalid(): never { throw new Error("Invalid private guardrails request or response"); }
function exact(value: unknown, keys: readonly string[], optional: readonly string[] = []): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid();
  const fields = Object.getOwnPropertyDescriptors(value);
  if (!keys.every((key) => Object.hasOwn(fields, key))
    || Reflect.ownKeys(value).some((key) => typeof key !== "string" || ![...keys, ...optional].includes(key))
    || Object.values(fields).some((field) => !("value" in field) || !field.enumerable)) invalid();
}
function iso(value: unknown): value is string {
  return typeof value === "string" && ISO.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

/** Closed limits (the SDK's signed-field rules: bounds and nesting), canonical key order. Throws on anything else. */
export function parsePrivateGuardrailsLimits(value: unknown): RunnerGuardrailsLimits {
  try { return structuredClone(runnerGuardrailsFields({ ...LIMITS_ONLY, limits: value }).limits) as RunnerGuardrailsLimits; } catch { return invalid(); }
}
/** Per field the tighter of two limit sets (an amount under none, the lower amount or count, the shallower stop-loss). */
export function privateGuardrailsTighter(a: RunnerGuardrailsLimits, b: RunnerGuardrailsLimits): RunnerGuardrailsLimits {
  type Cap = RunnerGuardrailsLimits["bankroll"];
  const cap = (x: Cap, y: Cap): Cap => x.kind === "none" ? structuredClone(y) : y.kind === "none" ? structuredClone(x)
    : BigInt(x.lamports) <= BigInt(y.lamports) ? structuredClone(x) : structuredClone(y);
  const trades = a.maxOpenTrades.kind === "none" ? structuredClone(b.maxOpenTrades) : b.maxOpenTrades.kind === "none" ? structuredClone(a.maxOpenTrades)
    : a.maxOpenTrades.count <= b.maxOpenTrades.count ? structuredClone(a.maxOpenTrades) : structuredClone(b.maxOpenTrades);
  return { bankroll: cap(a.bankroll, b.bankroll), maxTrade: cap(a.maxTrade, b.maxTrade), maxOpenExposure: cap(a.maxOpenExposure, b.maxOpenExposure),
    maxOpenTrades: trades, maxStopLossBps: Math.min(a.maxStopLossBps, b.maxStopLossBps), daily: cap(a.daily, b.daily) };
}

/** The guardrails part of the authority watermark (seal schema v2): the latch, the verified signed record it names (version, approval
 * id, trading-wallet binding) and its limits, and the owner's local values (equal to or tighter than the signed ones; the effective
 * limit of each field is the tighter of the two). */
export interface PrivateGuardrailsSealed {
  latched: true; version: number; approvalId: string; walletBindingId: string; signed: RunnerGuardrailsLimits; local: RunnerGuardrailsLimits;
}
export function parsePrivateGuardrailsSealed(value: unknown): PrivateGuardrailsSealed {
  exact(value, ["latched", "version", "approvalId", "walletBindingId", "signed", "local"]);
  if (value.latched !== true || typeof value.version !== "number" || !Number.isSafeInteger(value.version) || value.version < 1
    || typeof value.approvalId !== "string" || !UUID.test(value.approvalId) || typeof value.walletBindingId !== "string"
    || !UUID.test(value.walletBindingId)) invalid();
  return { latched: true, version: value.version, approvalId: value.approvalId, walletBindingId: value.walletBindingId,
    signed: parsePrivateGuardrailsLimits(value.signed), local: parsePrivateGuardrailsLimits(value.local) };
}
/** The effective limits of a sealed or current guardrails record. */
export function privateGuardrailsEffective(value: Pick<PrivateGuardrailsSealed, "signed" | "local">): RunnerGuardrailsLimits {
  return privateGuardrailsTighter(value.signed, value.local);
}

export interface PrivateGuardrailsBinding {
  channel: "private_guardrails"; version: 1; id: string; localProfileId: string; instanceId: string; agentId: string;
}
export type PrivateGuardrailsRequest = PrivateGuardrailsBinding & ({ action: "status" }
  | { action: "request"; limits: RunnerGuardrailsLimits; passphrase?: string }
  | { action: "poll"; challengeId: string }
  | { action: "tighten"; limits: RunnerGuardrailsLimits; passphrase?: string }
  | { action: "relax_within_signed"; limits: RunnerGuardrailsLimits; passphrase?: string }
  | { action: "settle_unaccounted"; reservationId: string; passphrase?: string }
  | { action: "rebuild_usage"; passphrase?: string }
  | { action: "stop_preview"; maxStopLossBps: number });

/** `legacy`: no guardrails record was ever verified here (first_enable caps, today's behaviour); `guardrails`: a verified record, or the
 * latch in the seal, governs. `check`: this daemon run's recovery read (null: not read yet). */
export interface PrivateGuardrailsStatus {
  enabled: boolean; mode: "legacy" | "guardrails"; check: "none" | "found" | "unavailable" | null;
  signed: { version: number; approvalId: string; approvedAt: string; limits: RunnerGuardrailsLimits } | null;
  effective: RunnerGuardrailsLimits | null;
  /** A2 T7: the usage block under the sealed latch (the panel's "In trades 2 of 3 SOL"); null: no sealed latch, or the block cannot be
   * read or checked now (never shown as 0). */
  usage: PrivateGuardrailsStatusUsage | null;
}
/** A2 T7: one open usage entry no open position carries (what `settle_unaccounted` may close as a loss). */
export interface PrivateGuardrailsUnaccounted { reservationId: string; mint: string | null; openLamports: string }
export interface PrivateGuardrailsStatusUsage extends PrivateGuardrailsUsage {
  /** At most PRIVATE_GUARDRAILS_UNACCOUNTED_MAX entries; `unaccountedMore` counts the rest. */
  unaccounted: PrivateGuardrailsUnaccounted[]; unaccountedMore: number;
}
export const PRIVATE_GUARDRAILS_UNACCOUNTED_MAX = 16;
/** A2 T7 `stop_preview` (read only, plan sections 2.5, 2.7, M8): per open position, what a stop-loss guardrail of `nextStopBps` does at the
 * exit worker's LAST complete valuation (process memory; no new price is read). `unknown`: no valuation yet, one for other units or one
 * older than PRIVATE_GUARDRAILS_PREVIEW_MAX_AGE_MS: it may sell. It never feeds the socket gate's class. */
export interface PrivateGuardrailsStopPreviewItem {
  /** The stop the exit applies now; null (Delivery 3a-1 reader): the position has no automatic stop-loss and no sealed guardrail caps it. */
  tokenMint: string; costLamports: string; stopBps: number | null; nextStopBps: number; outcome: "sells" | "keeps" | "unknown";
  valueLamports: string | null; observedAt: number | null;
}
export const PRIVATE_GUARDRAILS_PREVIEW_MAX = 48;
export const PRIVATE_GUARDRAILS_PREVIEW_MAX_AGE_MS = 5 * 60_000;
export interface PrivateGuardrailsLink {
  challengeId: string; checkCode: string; expiresAt: string; frontendOrigin: string; path: string; version: number; limits: RunnerGuardrailsLimits;
}
/** A2 T5: the guardrail usage summary after `settle_unaccounted` or `rebuild_usage` (the spend ledger's PrivateSpendUsageView). */
export interface PrivateGuardrailsUsage {
  state: "ready" | "broken"; openLamports: string; openTrades: number; netLossLamports: string; exhausted: boolean; entries: number;
}
export type PrivateGuardrailsData = { kind: "status"; status: PrivateGuardrailsStatus } | { kind: "link"; link: PrivateGuardrailsLink }
  /** D2 F3/F5: `sealed` (an approved poll only): the verified sealed latch now holds the record. False: stored on this computer, not sealed
   * (a challenge this daemon run did not open through the gate, no seal record yet, or the seal failed); the seal card installs it. */
  | { kind: "poll"; state: "pending" | "approved" | "expired"; sealed?: boolean }
  /** Re-verify D2 N4: `effective` is what is in force after the re-seal (the sealed latch's values while one verifies); `sealed` (a current
   * runner always sends it): the verified latch now holds exactly the saved values. False: saved on this computer, not sealed (not in force).
   * A2 security F4 `inForceKnown` (a current runner always sends it): false when no sealed latch verifies now (a locked wallet, an invalid or
   * missing seal), so `effective` is only the saved values and the receipt must not show them as in force. */
  | { kind: "applied"; effective: RunnerGuardrailsLimits; sealed?: boolean; inForceKnown?: boolean }
  | { kind: "usage"; usage: PrivateGuardrailsUsage }
  | { kind: "stop_preview"; items: PrivateGuardrailsStopPreviewItem[]; more: number };
/** `guardrails_unavailable`: this build ships the guardrails switched off (PRIVATE_GUARDRAILS_ENABLED); `not_signed`: no verified record;
 * `above_signed`: a value looser than the signed one (raising it needs a new wallet signature); `not_tightening`: a tighten frame with a
 * looser value; `version_not_increasing`: the record is not newer than the sealed one; `usage_unavailable`: no verified usage block (or
 * its tag cannot be computed now); `usage_entry_missing`: no such open usage entry; `usage_entry_tracked`: the entry is an open position
 * or a buy still in flight. The rest are the owner-approval transport's and the gate's closed codes. */
export const PRIVATE_GUARDRAILS_CHANNEL_ERRORS = ["invalid_request", "profile_conflict", "instance_conflict", "unknown_agent", "closing",
  "state_unavailable", "write_outcome_unknown", "guardrails_unavailable", "not_signed", "above_signed", "not_tightening", "version_not_increasing",
  "usage_unavailable", "usage_entry_missing", "usage_entry_tracked", "approval_unavailable", "approval_mismatch", "approval_superseded",
  "owner_approval_unverifiable", "lease_unavailable",
  "wallet_missing", ...PRIVATE_SOCKET_PROOF_ERRORS, ...PRIVATE_AUTHORITY_ERRORS, ...PRIVATE_GUARDRAILS_ERRORS] as const;
export type PrivateGuardrailsChannelError = typeof PRIVATE_GUARDRAILS_CHANNEL_ERRORS[number];
export type PrivateGuardrailsResponse = PrivateGuardrailsBinding & ({ ok: true; data: PrivateGuardrailsData } | { ok: false; error: PrivateGuardrailsChannelError });
/** A2 security G1 item 3 (display only, outside every digest): why this daemon run's recovery read of the newest signed guardrails did not
 * count, shown next to verified guardrails (the version sealed on this computer then applies). `unanswered`: no answer (a network or
 * Balchemy problem); `unverified`: Balchemy answered, but its evidence did not verify on this computer (`approval_mismatch`). */
export const PRIVATE_GUARDRAILS_SERVER_CHECKS = ["unanswered", "unverified"] as const;
export type PrivateGuardrailsServerCheck = typeof PRIVATE_GUARDRAILS_SERVER_CHECKS[number];

const BINDING = ["channel", "version", "id", "localProfileId", "instanceId", "agentId"];
function binding(value: Record<string, unknown>): void {
  if (value.channel !== "private_guardrails" || value.version !== 1 || ![value.id, value.localProfileId, value.instanceId, value.agentId].every(isId)) invalid();
}
function bounded(value: unknown): void { try { if (Buffer.byteLength(JSON.stringify(value), "utf8") > MAX_FRAME_BYTES) invalid(); } catch { invalid(); } }
function passphrase(value: Record<string, unknown>): void { if (Object.hasOwn(value, "passphrase") && !isTradingWalletPassphrase(value.passphrase)) invalid(); }
/** A stop-loss guardrail in bps (the signed field's bounds, K1 a). */
function stopBps(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value >= 100 && value <= 9900; }
const AMOUNT = /^(?:0|[1-9][0-9]{0,19})$/;
function amountText(item: unknown): item is string { return typeof item === "string" && AMOUNT.test(item); }
function count(item: unknown, max: number): item is number { return typeof item === "number" && Number.isSafeInteger(item) && item >= 0 && item <= max; }
function usageFields(u: unknown): PrivateGuardrailsUsage {
  exact(u, ["state", "openLamports", "openTrades", "netLossLamports", "exhausted", "entries"], ["unaccounted", "unaccountedMore"]);
  if ((u.state !== "ready" && u.state !== "broken") || !amountText(u.openLamports) || !amountText(u.netLossLamports) || typeof u.exhausted !== "boolean"
    || !count(u.openTrades, 1024) || !count(u.entries, 1024)) invalid();
  return { state: u.state, openLamports: u.openLamports, openTrades: u.openTrades, netLossLamports: u.netLossLamports, exhausted: u.exhausted,
    entries: u.entries };
}
function statusUsage(u: unknown): PrivateGuardrailsStatusUsage | null {
  if (u === null) return null;
  exact(u, ["state", "openLamports", "openTrades", "netLossLamports", "exhausted", "entries", "unaccounted", "unaccountedMore"]);
  const base = usageFields(u);
  if (!Array.isArray(u.unaccounted) || u.unaccounted.length > PRIVATE_GUARDRAILS_UNACCOUNTED_MAX || !count(u.unaccountedMore, 1024)) invalid();
  const unaccounted = u.unaccounted.map((item: unknown): PrivateGuardrailsUnaccounted => {
    exact(item, ["reservationId", "mint", "openLamports"]);
    if (!isId(item.reservationId) || (item.mint !== null && (typeof item.mint !== "string" || !isSolanaAddress(item.mint))) || !amountText(item.openLamports)) invalid();
    return { reservationId: item.reservationId as string, mint: item.mint as string | null, openLamports: item.openLamports };
  });
  return { ...base, unaccounted, unaccountedMore: u.unaccountedMore };
}
function previewItem(item: unknown): PrivateGuardrailsStopPreviewItem {
  exact(item, ["tokenMint", "costLamports", "stopBps", "nextStopBps", "outcome", "valueLamports", "observedAt"]);
  const bps = (value: unknown): boolean => typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 10_000;
  const valued = item.valueLamports !== null && item.observedAt !== null;
  if (typeof item.tokenMint !== "string" || !isSolanaAddress(item.tokenMint) || !amountText(item.costLamports) || !(item.stopBps === null || bps(item.stopBps)) || !stopBps(item.nextStopBps)
    || (item.outcome !== "sells" && item.outcome !== "keeps" && item.outcome !== "unknown")
    || (item.valueLamports !== null && !amountText(item.valueLamports))
    || (item.observedAt !== null && !(typeof item.observedAt === "number" && Number.isSafeInteger(item.observedAt) && item.observedAt >= 0))
    || ((item.valueLamports === null) !== (item.observedAt === null)) || (item.outcome !== "unknown" && !valued)) invalid();
  return { tokenMint: item.tokenMint, costLamports: item.costLamports, stopBps: item.stopBps as number | null, nextStopBps: item.nextStopBps,
    outcome: item.outcome, valueLamports: item.valueLamports as string | null, observedAt: item.observedAt as number | null };
}

export function parsePrivateGuardrailsRequest(value: unknown): PrivateGuardrailsRequest {
  exact(value, [...BINDING, "action"], ["limits", "challengeId", "reservationId", "passphrase", "maxStopLossBps"]); binding(value);
  const head = { channel: "private_guardrails" as const, version: 1 as const, id: value.id as string, localProfileId: value.localProfileId as string,
    instanceId: value.instanceId as string, agentId: value.agentId as string };
  const proof = (): { passphrase?: string } => (Object.hasOwn(value, "passphrase") ? { passphrase: value.passphrase as string } : {});
  let parsed: PrivateGuardrailsRequest;
  if (value.action === "status") { exact(value, [...BINDING, "action"]); parsed = { ...head, action: "status" }; }
  else if (value.action === "request" || value.action === "tighten" || value.action === "relax_within_signed") {
    exact(value, [...BINDING, "action", "limits"], ["passphrase"]); passphrase(value);
    parsed = { ...head, action: value.action, limits: parsePrivateGuardrailsLimits(value.limits), ...proof() };
  } else if (value.action === "poll") {
    exact(value, [...BINDING, "action", "challengeId"]);
    if (typeof value.challengeId !== "string" || !UUID.test(value.challengeId)) invalid();
    parsed = { ...head, action: "poll", challengeId: value.challengeId };
  } else if (value.action === "settle_unaccounted") {
    exact(value, [...BINDING, "action", "reservationId"], ["passphrase"]); passphrase(value);
    if (!isId(value.reservationId)) invalid();
    parsed = { ...head, action: "settle_unaccounted", reservationId: value.reservationId as string, ...proof() };
  } else if (value.action === "rebuild_usage") {
    exact(value, [...BINDING, "action"], ["passphrase"]); passphrase(value);
    parsed = { ...head, action: "rebuild_usage", ...proof() };
  } else if (value.action === "stop_preview") {
    exact(value, [...BINDING, "action", "maxStopLossBps"]);
    if (!stopBps(value.maxStopLossBps)) invalid();
    parsed = { ...head, action: "stop_preview", maxStopLossBps: value.maxStopLossBps };
  } else return invalid();
  bounded(parsed);
  return Object.freeze(parsed);
}

function signedView(value: unknown): PrivateGuardrailsStatus["signed"] {
  if (value === null) return null;
  exact(value, ["version", "approvalId", "approvedAt", "limits"]);
  if (typeof value.version !== "number" || !Number.isSafeInteger(value.version) || value.version < 1 || typeof value.approvalId !== "string"
    || !UUID.test(value.approvalId) || !iso(value.approvedAt)) invalid();
  return { version: value.version, approvalId: value.approvalId, approvedAt: value.approvedAt, limits: parsePrivateGuardrailsLimits(value.limits) };
}
function data(value: unknown): PrivateGuardrailsData {
  exact(value, ["kind"], ["status", "link", "state", "sealed", "effective", "usage", "items", "more", "inForceKnown"]);
  if (value.kind === "usage") {
    exact(value, ["kind", "usage"]);
    exact(value.usage, ["state", "openLamports", "openTrades", "netLossLamports", "exhausted", "entries"]);
    return { kind: "usage", usage: usageFields(value.usage) };
  }
  if (value.kind === "stop_preview") {
    exact(value, ["kind", "items", "more"]);
    if (!Array.isArray(value.items) || value.items.length > PRIVATE_GUARDRAILS_PREVIEW_MAX || !count(value.more, 1024)) invalid();
    return { kind: "stop_preview", items: value.items.map(previewItem), more: value.more };
  }
  if (value.kind === "status") {
    exact(value, ["kind", "status"]);
    const s = value.status;
    exact(s, ["enabled", "mode", "check", "signed", "effective", "usage"]);
    if (typeof s.enabled !== "boolean" || (s.mode !== "legacy" && s.mode !== "guardrails")
      || (s.check !== null && s.check !== "none" && s.check !== "found" && s.check !== "unavailable")) invalid();
    return { kind: "status", status: { enabled: s.enabled, mode: s.mode, check: s.check as PrivateGuardrailsStatus["check"], signed: signedView(s.signed),
      effective: s.effective === null ? null : parsePrivateGuardrailsLimits(s.effective), usage: statusUsage(s.usage) } };
  }
  if (value.kind === "link") {
    exact(value, ["kind", "link"]);
    const l = value.link;
    exact(l, ["challengeId", "checkCode", "expiresAt", "frontendOrigin", "path", "version", "limits"]);
    if (typeof l.challengeId !== "string" || !UUID.test(l.challengeId) || typeof l.checkCode !== "string" || !/^[0-9A-F]{6}$/.test(l.checkCode)
      || !iso(l.expiresAt) || typeof l.frontendOrigin !== "string" || typeof l.path !== "string" || !l.path.startsWith("/hub/local-agents/")
      || typeof l.version !== "number" || !Number.isSafeInteger(l.version) || l.version < 1) invalid();
    return { kind: "link", link: { challengeId: l.challengeId, checkCode: l.checkCode, expiresAt: l.expiresAt, frontendOrigin: l.frontendOrigin,
      path: l.path, version: l.version, limits: parsePrivateGuardrailsLimits(l.limits) } };
  }
  if (value.kind === "poll") {
    exact(value, ["kind", "state"], ["sealed"]);
    if (value.state !== "pending" && value.state !== "approved" && value.state !== "expired") invalid();
    if (Object.hasOwn(value, "sealed") && (value.state !== "approved" || typeof value.sealed !== "boolean")) invalid();
    return { kind: "poll", state: value.state, ...(typeof value.sealed === "boolean" ? { sealed: value.sealed } : {}) };
  }
  if (value.kind === "applied") {
    exact(value, ["kind", "effective"], ["sealed", "inForceKnown"]);
    if ((Object.hasOwn(value, "sealed") && typeof value.sealed !== "boolean") || (Object.hasOwn(value, "inForceKnown") && typeof value.inForceKnown !== "boolean")) invalid();
    // A sealed receipt always knows what is in force (the latch it sealed).
    if (value.sealed === true && value.inForceKnown === false) invalid();
    return { kind: "applied", effective: parsePrivateGuardrailsLimits(value.effective), ...(typeof value.sealed === "boolean" ? { sealed: value.sealed } : {}),
      ...(typeof value.inForceKnown === "boolean" ? { inForceKnown: value.inForceKnown } : {}) };
  }
  return invalid();
}
export function parsePrivateGuardrailsResponse(value: unknown): PrivateGuardrailsResponse {
  exact(value, [...BINDING, "ok"], ["data", "error"]); binding(value);
  const head = { channel: "private_guardrails" as const, version: 1 as const, id: value.id as string, localProfileId: value.localProfileId as string,
    instanceId: value.instanceId as string, agentId: value.agentId as string };
  let parsed: PrivateGuardrailsResponse;
  if (value.ok === true) { exact(value, [...BINDING, "ok", "data"]); parsed = { ...head, ok: true, data: data(value.data) }; }
  else if (value.ok === false) {
    exact(value, [...BINDING, "ok", "error"]);
    if (!(PRIVATE_GUARDRAILS_CHANNEL_ERRORS as readonly unknown[]).includes(value.error)) invalid();
    parsed = { ...head, ok: false, error: value.error as PrivateGuardrailsChannelError };
  } else return invalid();
  bounded(parsed);
  return Object.freeze(parsed);
}
function responseBinding(request: PrivateGuardrailsBinding): PrivateGuardrailsBinding {
  return { channel: "private_guardrails", version: 1, id: request.id, localProfileId: request.localProfileId, instanceId: request.instanceId, agentId: request.agentId };
}
export function privateGuardrailsSuccess(request: PrivateGuardrailsBinding, value: PrivateGuardrailsData): PrivateGuardrailsResponse {
  return parsePrivateGuardrailsResponse({ ...responseBinding(request), ok: true, data: structuredClone(value) });
}
export function privateGuardrailsFailure(request: PrivateGuardrailsBinding, error: PrivateGuardrailsChannelError): PrivateGuardrailsResponse {
  return parsePrivateGuardrailsResponse({ ...responseBinding(request), ok: false, error });
}
