/** A2a authority watermark (amendments section C): the owner-sealed upper bound of every stored value whose socket frame is raising.
 *
 * The probe (a2a-store-probe.spec.ts) showed that a same-user process can rewrite the spend caps, the sizing checkpoint, the rule
 * snapshot and the approval setting on disk with only public code and plain hashes, and the runner adopts them after a restart. This
 * record seals the owner's values with a purpose-fixed tag of the trading wallet's unlocked key (private-trading-keystore.ts
 * authorityTag, purpose `authority_watermark`). Current values must be equal to or tighter than the sealed ones, decided by the SAME
 * comparators as the socket gate (private-socket-proof.ts); equality where no order exists. Rules: the same head, or a head that is an
 * approval-on child of the sealed head. The RPC endpoint is sealed only as a keyed tag of its URL (never the URL); the host is kept
 * for display. The cap basis (how a percentage was fixed) is sealed for display only: the classifier treats a same-amount cap with
 * another basis as tightening, so the comparison does too.
 *
 * Fields are public; "sealed" means an HMAC tag, not encryption. Verifying needs an unlocked wallet (`wallet_locked` otherwise). A
 * deleted record is `unsealed`, indistinguishable from an agent never sealed (documented residual). This store never decides when
 * to seal: the daemon seals inside a proven raising change, on a tightening write while unlocked, and never to looser values by
 * itself (`onlyIfTighter`). One snapshot per agent, `authority-seal-<sha256(agentId)>.json` + `.initialized`, created only by a seal
 * (A2 security F2: plus the anti-rollback mark `authority-mark-*`, only once a guardrails latch was seen). */
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { RUNNER_LAUNCHPAD_ID } from "@balchemyai/agent-sdk";
import { OwnedJsonSnapshot } from "./owned-json-snapshot.js";
import { isId, isRecord, isTimestamp } from "./protocol.js";
import { addRunnerAgent } from "./agent-roster.js";
import { parsePrivateCapBasis, parsePrivateCapSetting, type PrivateCapBasis, type PrivateCapSetting } from "./private-spend-cap.js";
import { parsePrivateKernelCap, PRIVATE_KERNEL_LIMIT_KEYS, type PrivateKernelLimits } from "./private-kernel-limits.js";
import { parsePrivateSolAmount } from "./private-sizing.js";
import { isPrivateSolanaRpcHost, parsePrivateSolanaRpcEndpoint } from "./private-solana-rpc.js";
import { autonomyRaise, budgetRaise, capsRaise, guardrailsLooserFields, launchpadRaise, priceRaise, PRIVATE_AUTHORITY_FIELDS,
  PRIVATE_AUTHORITY_SEAL_FIELDS, ruleConfirmRaise, sizingRaise, type PrivateAuthoritySealField, type SocketProofModelPrice,
  type SocketProofRuleProposal } from "./private-socket-proof.js";
import { parsePrivateGuardrailsSealed, privateGuardrailsEffective, type PrivateGuardrailsSealed } from "./private-guardrails-protocol.js";
import type { PrivateAuthorityTagPurpose } from "./private-trading-keystore.js";
import type { TradingWalletStatus } from "./private-trading-keystore-protocol.js";

export const PRIVATE_AUTHORITY_SEAL_SUITE = "hkdf-sha256+hmac-sha256/v1" as const;
const RECORD_TUPLE = "balchemy.authority-watermark.record.v1";
/** A2 seal schema v2 (plan A2 section 2.7, H2): the v1 fields plus the guardrails latch, under its own record tuple. Written only once a
 * verified guardrails record is sealed; until then every record stays v1, byte for byte. */
const RECORD_TUPLE_V2 = "balchemy.authority-watermark.record.v2";
const RPC_URL_TUPLE = "balchemy.authority-watermark.rpc-url.v1";
/** A2 security F2: the persisted anti-rollback mark (its own keystore purpose `authority_mark`, so no seal tag can stand in for it). */
const MARK_TUPLE = "balchemy.authority-watermark.mark.v1";
const MAX_RECORD_BYTES = 32 * 1024;
const MAX_MARK_BYTES = 4 * 1024;
const MAX_LAUNCHPADS = 64;
const REVISION_ID = /^brr_[a-f0-9]{64}$/;
const TAG = /^[0-9a-f]{64}$/;
const MODEL_TEXT = /^[!-~]{1,200}$/;

/** The keystore primitive both A2a stores depend on (PrivateTradingKeystore satisfies it); injected, never constructed here. */
export interface PrivateAuthorityKeystore {
  status(agentId: string): TradingWalletStatus;
  authorityTag(agentId: string, purpose: PrivateAuthorityTagPurpose, fields: readonly string[]): string;
  verifyAuthorityTag(agentId: string, purpose: PrivateAuthorityTagPurpose, fields: readonly string[], tag: string): boolean;
}
export function privateAuthoritySealFiles(agentId: string): { snapshotFile: string; markerFile: string } {
  const stem = `authority-seal-${createHash("sha256").update(agentId, "utf8").digest("hex")}`;
  return { snapshotFile: `${stem}.json`, markerFile: `${stem}.initialized` };
}
/** A2 security F2: the anti-rollback mark of one agent, `authority-mark-<sha256(agentId)>.json` + `.initialized`. Created only once a seal
 * with a guardrails latch was verified or written (a legacy agent never has one). */
export function privateAuthorityMarkFiles(agentId: string): { snapshotFile: string; markerFile: string } {
  const stem = `authority-mark-${createHash("sha256").update(agentId, "utf8").digest("hex")}`;
  return { snapshotFile: `${stem}.json`, markerFile: `${stem}.initialized` };
}

export type PrivateApprovalMode = "approval_required" | "automatic_within_limits";
/** Stage K (D-20261202-02): the spend limits' optional `openTotal` and `dailyLoss` ride inside the caps, present only when set (a seal
 * without them is written and tagged byte for byte as before); capsRaise compares them. */
export interface PrivateAuthorityCaps extends PrivateKernelLimits {
  perTrade: PrivateCapSetting; daily: PrivateCapSetting; perTradeBasis: PrivateCapBasis | null; dailyBasis: PrivateCapBasis | null;
}
/** The current values the daemon reads from its stores (T2 wiring). `rules.headProposal` is the STORED proposal kind that produced the
 * head and `rules.parentRevisionId` its parent (null for revision 1 or no rules); the RPC URL is used only to compute its keyed tag. */
export interface PrivateAuthorityCurrent {
  caps: PrivateAuthorityCaps;
  sizing: { amountSol: string; slippageBps: number } | null;
  rules: { revisionId: string | null; approvalMode: PrivateApprovalMode | null; parentRevisionId: string | null; headProposal: SocketProofRuleProposal | null };
  rpc: { url: string } | null;
  model: { provider: string; model: string } | null;
  budget: { dailyLimitMicroUsd: number };
  modelPrice: SocketProofModelPrice | null;
  autonomy: { dailyCallLimit: number };
  launchpads: { ids: readonly string[] };
  /** A2 guardrails (private-guardrails.ts `current`): absent while no guardrails record exists (legacy: a v1 seal, unchanged); null while a
   * guardrails file exists but its record cannot be read or no longer verifies against the pinned owner wallet and active binding. */
  guardrails?: PrivateGuardrailsSealed | null;
}
/** What the seal card shows (RPC host only) and what `authorityDigest` commits to. Keys equal PRIVATE_AUTHORITY_FIELDS, plus `guardrails`
 * only when the current values carry it (so a legacy view and its digest are unchanged). */
export interface PrivateAuthorityView {
  caps: PrivateAuthorityCaps;
  sizing: { amountSol: string; amountBaseUnits: string; slippageBps: number } | null;
  rules: { revisionId: string | null; approvalMode: PrivateApprovalMode | null };
  rpc: { host: string } | null;
  model: { provider: string; model: string } | null;
  budget: { dailyLimitMicroUsd: number };
  modelPrice: SocketProofModelPrice | null;
  autonomy: { dailyCallLimit: number };
  launchpads: { ids: string[] };
  guardrails?: PrivateGuardrailsSealed | null;
}
/** The sealed values: the view plus the keyed RPC URL tag. A v2 record always carries a (non-null) `guardrails`; a v1 record never (a
 * null here, as a view may carry, is treated as no latch and never written). */
export type PrivateAuthoritySealedValues = Omit<PrivateAuthorityView, "rpc" | "guardrails"> & { rpc: { host: string; urlTag: string } | null;
  guardrails?: PrivateGuardrailsSealed | null };
interface SealRecord {
  schemaVersion: 1 | 2; suite: typeof PRIVATE_AUTHORITY_SEAL_SUITE; localProfileId: string; agentId: string; sealedAt: number;
  values: PrivateAuthoritySealedValues; mac: string;
}
/** A2 security F2: the newest seal with a guardrails latch seen (its time and tag) and that seal's effective stop-loss guardrail (null
 * after a seal written without a latch). */
interface PrivateAuthorityMark { sealedAt: number; sealMac: string; maxStopLossBps: number | null }
interface MarkRecord extends PrivateAuthorityMark { schemaVersion: 1; localProfileId: string; agentId: string; mac: string }
/** The keystore tuple of one mark (purpose `authority_mark`; the keystore adds profile, agent and wallet address). */
function markFields(mark: PrivateAuthorityMark): string[] {
  return [MARK_TUPLE, PRIVATE_AUTHORITY_SEAL_SUITE, String(mark.sealedAt), mark.sealMac, mark.maxStopLossBps === null ? "none" : String(mark.maxStopLossBps)];
}
export type PrivateAuthoritySealState = "unsealed" | "sealed_locked" | "sealed" | "looser" | "invalid" | "held";
export interface PrivateAuthoritySealStatus {
  state: PrivateAuthoritySealState; current: PrivateAuthorityView; currentDigest: string; looser: PrivateAuthoritySealField[]; sealedAt: number | null;
  /** Review K-2: the verified sealed spend limits, present only when `looser` names `caps` (the seal card shows sealed against current). */
  sealedCaps?: PrivateAuthorityCaps;
}
/** `guardrails_unsealed` (A2 latch, plan section 2.2): a verified guardrails record was sealed and the current one is now missing,
 * unreadable or unverifiable (or a guardrails file exists that cannot be read); `guardrails_check_unavailable`: the recovery read of
 * this daemon run did not answer (the daemon adds it; this store never does). */
export type PrivateAuthorityCheck = { ok: true; sealedAt: number }
  | { ok: false; code: "authority_unsealed"; reason: "missing" | "invalid" | "looser"; looser: PrivateAuthoritySealField[] }
  | { ok: false; code: "wallet_locked" | "wallet_missing" | "state_unavailable" | "guardrails_unsealed" | "guardrails_check_unavailable" };
/** `authority_mark_held` (A2 security G1 item 5): the agent's anti-rollback mark file is held (a partial pair, a foreign marker, an unreadable
 * or replaced file), so no seal can be written until the owner moves both mark files away by hand; nothing was written or deleted. */
export type PrivateAuthoritySealErrorCode = "invalid_request" | "unknown_agent" | "closing" | "state_unavailable" | "write_outcome_unknown"
  | "wallet_locked" | "wallet_missing" | "shown_mismatch" | "authority_unsealed" | "guardrails_unsealed" | "authority_mark_held";
export class PrivateAuthoritySealError extends Error {
  constructor(readonly code: PrivateAuthoritySealErrorCode) { super(`Authority seal ${code}`); this.name = "PrivateAuthoritySealError"; }
}
function fail(code: PrivateAuthoritySealErrorCode): never { throw new PrivateAuthoritySealError(code); }
/** Maps a keystore refusal (wallet_locked, wallet_missing, anything else) to a closed code. */
export function privateAuthorityKeystoreCode(error: unknown): "wallet_locked" | "wallet_missing" | "state_unavailable" {
  const code = isRecord(error) ? error.code : undefined;
  return code === "wallet_locked" || code === "wallet_missing" ? code : "state_unavailable";
}

/** Sorted-key JSON: one encoding per value, whatever order the keys were built in. */
export function privateAuthorityCanonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(privateAuthorityCanonical).join(",")}]`;
  if (isRecord(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${privateAuthorityCanonical(value[key])}`).join(",")}}`;
  const encoded = JSON.stringify(value);
  if (encoded === undefined) fail("invalid_request");
  return encoded;
}
/** The digest the seal frame echoes: sha256 over the canonical view, hex. */
export function privateAuthorityViewDigest(view: PrivateAuthorityView): string {
  return createHash("sha256").update(privateAuthorityCanonical(["balchemy.authority-watermark.view.v1", view]), "utf8").digest("hex");
}

function exact(value: unknown, keys: readonly string[]): asserts value is Record<string, unknown> {
  if (!isRecord(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail("invalid_request");
  const fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(fields, key))
    || Object.values(fields).some((field) => !("value" in field) || !field.enumerable)) fail("invalid_request");
}
function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) fail("invalid_request");
  return value;
}
function guarded<T>(read: () => T): T { try { return read(); } catch { return fail("invalid_request"); } }
function caps(value: unknown): PrivateAuthorityCaps {
  const kernelKeys = isRecord(value) ? PRIVATE_KERNEL_LIMIT_KEYS.filter((key) => Object.hasOwn(value, key)) : [];
  exact(value, ["perTrade", "daily", "perTradeBasis", "dailyBasis", ...kernelKeys]);
  const { perTrade, daily, perTradeBasis, dailyBasis, openTotal, dailyLoss } = value;
  return guarded(() => ({ perTrade: parsePrivateCapSetting(perTrade, { allowUnset: true }), daily: parsePrivateCapSetting(daily, { allowUnset: true }),
    perTradeBasis: parsePrivateCapBasis(perTradeBasis), dailyBasis: parsePrivateCapBasis(dailyBasis),
    ...(kernelKeys.includes("openTotal") ? { openTotal: parsePrivateKernelCap(openTotal) } : {}),
    ...(kernelKeys.includes("dailyLoss") ? { dailyLoss: parsePrivateKernelCap(dailyLoss) } : {}) }));
}
/** Closed parser of sealed spend limits (the owner-pin status carries them when they are looser, review K-2). */
export function parsePrivateAuthorityCaps(value: unknown): PrivateAuthorityCaps { return caps(value); }
/** Any host the RPC endpoint parser derives (private-solana-rpc.ts), so every accepted endpoint can be sealed and shown. */
function host(value: unknown): string {
  if (!isPrivateSolanaRpcHost(value)) fail("invalid_request");
  return value;
}
function revisionId(value: unknown): string | null {
  if (value !== null && (typeof value !== "string" || !REVISION_ID.test(value))) fail("invalid_request");
  return value;
}
function approvalMode(value: unknown): PrivateApprovalMode | null {
  if (value !== null && value !== "approval_required" && value !== "automatic_within_limits") fail("invalid_request");
  return value;
}
function model(value: unknown): { provider: string; model: string } | null {
  if (value === null) return null;
  exact(value, ["provider", "model"]);
  if (typeof value.provider !== "string" || !/^[a-z][a-z0-9_-]{0,31}$/.test(value.provider) || typeof value.model !== "string" || !MODEL_TEXT.test(value.model)) fail("invalid_request");
  return { provider: value.provider, model: value.model };
}
function price(value: unknown): SocketProofModelPrice | null {
  if (value === null) return null;
  exact(value, ["provider", "model", "inputMicroUsdPerMillion", "outputMicroUsdPerMillion"]);
  const named = model({ provider: value.provider, model: value.model });
  if (!named) return fail("invalid_request");
  return { ...named, inputMicroUsdPerMillion: count(value.inputMicroUsdPerMillion), outputMicroUsdPerMillion: count(value.outputMicroUsdPerMillion) };
}
function launchpads(value: unknown): { ids: string[] } {
  exact(value, ["ids"]);
  const ids = value.ids;
  if (!Array.isArray(ids) || ids.length > MAX_LAUNCHPADS) fail("invalid_request");
  const list: string[] = [];
  for (const item of ids as unknown[]) {
    if (typeof item !== "string" || !RUNNER_LAUNCHPAD_ID.test(item) || (list.length > 0 && list[list.length - 1]! >= item)) fail("invalid_request");
    list.push(item);
  }
  return { ids: list };
}
function sizingView(value: unknown): PrivateAuthorityView["sizing"] {
  if (value === null) return null;
  exact(value, ["amountSol", "amountBaseUnits", "slippageBps"]);
  const amountSol = value.amountSol;
  const amount = guarded(() => parsePrivateSolAmount(amountSol));
  if (amount.amountSol !== value.amountSol || amount.amountBaseUnits !== value.amountBaseUnits) fail("invalid_request");
  const slippageBps = count(value.slippageBps);
  if (slippageBps < 1 || slippageBps > 10_000) fail("invalid_request");
  return { amountSol: amount.amountSol, amountBaseUnits: amount.amountBaseUnits, slippageBps };
}
/** The nine v1 fields, or those plus `guardrails` when the value carries that key (A2). */
function authorityKeys(value: unknown): readonly string[] {
  return isRecord(value) && Object.hasOwn(value, "guardrails") ? PRIVATE_AUTHORITY_SEAL_FIELDS : PRIVATE_AUTHORITY_FIELDS;
}
/** A current or view guardrails value: null (present but unreadable) or a closed sealed shape. */
function guardrailsValue(value: unknown): PrivateGuardrailsSealed | null {
  return value === null ? null : guarded(() => parsePrivateGuardrailsSealed(value));
}
/** Strict closed check of the daemon-supplied current values. */
export function parsePrivateAuthorityCurrent(value: unknown): PrivateAuthorityCurrent {
  exact(value, authorityKeys(value));
  let sizing: PrivateAuthorityCurrent["sizing"] = null;
  const rawSizing = value.sizing;
  if (rawSizing !== null) {
    exact(rawSizing, ["amountSol", "slippageBps"]);
    const amountSol = rawSizing.amountSol;
    const amount = guarded(() => parsePrivateSolAmount(amountSol));
    const view = sizingView({ amountSol: amount.amountSol, amountBaseUnits: amount.amountBaseUnits, slippageBps: rawSizing.slippageBps });
    sizing = view ? { amountSol: view.amountSol, slippageBps: view.slippageBps } : null;
  }
  const rules = value.rules;
  exact(rules, ["revisionId", "approvalMode", "parentRevisionId", "headProposal"]);
  let headProposal: SocketProofRuleProposal | null = null;
  const head = rules.headProposal;
  if (head !== null) {
    if (!isRecord(head)) fail("invalid_request");
    if (head.kind === "approval") {
      exact(head, ["kind", "setting"]);
      if (head.setting !== "on" && head.setting !== "off") fail("invalid_request");
      headProposal = { kind: "approval", setting: head.setting };
    } else {
      exact(head, ["kind"]);
      if (head.kind !== "edit" && head.kind !== "rollback") fail("invalid_request");
      headProposal = { kind: head.kind };
    }
  }
  let rpc: PrivateAuthorityCurrent["rpc"] = null;
  const rawRpc = value.rpc;
  if (rawRpc !== null) {
    exact(rawRpc, ["url"]);
    const url = rawRpc.url;
    rpc = { url: guarded(() => parsePrivateSolanaRpcEndpoint(url)).url };
  }
  const budget = value.budget; const autonomy = value.autonomy;
  exact(budget, ["dailyLimitMicroUsd"]); exact(autonomy, ["dailyCallLimit"]);
  return { caps: caps(value.caps), sizing,
    rules: { revisionId: revisionId(rules.revisionId), approvalMode: approvalMode(rules.approvalMode), parentRevisionId: revisionId(rules.parentRevisionId), headProposal },
    rpc, model: model(value.model), budget: { dailyLimitMicroUsd: count(budget.dailyLimitMicroUsd) }, modelPrice: price(value.modelPrice),
    autonomy: { dailyCallLimit: count(autonomy.dailyCallLimit) }, launchpads: launchpads(value.launchpads),
    ...(Object.hasOwn(value, "guardrails") ? { guardrails: guardrailsValue(value.guardrails) } : {}) };
}
/** The display view of current values (RPC host only). */
export function privateAuthorityView(current: PrivateAuthorityCurrent): PrivateAuthorityView {
  const sizing = current.sizing ? parsePrivateSolAmount(current.sizing.amountSol) : null;
  return { caps: structuredClone(current.caps),
    sizing: sizing && current.sizing ? { amountSol: sizing.amountSol, amountBaseUnits: sizing.amountBaseUnits, slippageBps: current.sizing.slippageBps } : null,
    rules: { revisionId: current.rules.revisionId, approvalMode: current.rules.approvalMode },
    rpc: current.rpc ? { host: parsePrivateSolanaRpcEndpoint(current.rpc.url).host } : null,
    model: current.model ? { ...current.model } : null, budget: { ...current.budget }, modelPrice: current.modelPrice ? { ...current.modelPrice } : null,
    autonomy: { ...current.autonomy }, launchpads: { ids: [...current.launchpads.ids] },
    ...(current.guardrails !== undefined ? { guardrails: structuredClone(current.guardrails) } : {}) };
}
/** Closed parser of a view (the owner-pin channel reply carries one). */
/** The common fields of a view and of sealed values (everything but `rpc`). */
function viewFields(value: Record<string, unknown>): Omit<PrivateAuthorityView, "rpc" | "guardrails"> {
  const rules = value.rules; const budget = value.budget; const autonomy = value.autonomy;
  exact(rules, ["revisionId", "approvalMode"]); exact(budget, ["dailyLimitMicroUsd"]); exact(autonomy, ["dailyCallLimit"]);
  return { caps: caps(value.caps), sizing: sizingView(value.sizing),
    rules: { revisionId: revisionId(rules.revisionId), approvalMode: approvalMode(rules.approvalMode) },
    model: model(value.model), budget: { dailyLimitMicroUsd: count(budget.dailyLimitMicroUsd) }, modelPrice: price(value.modelPrice),
    autonomy: { dailyCallLimit: count(autonomy.dailyCallLimit) }, launchpads: launchpads(value.launchpads) };
}
/** Closed parser of a view (the owner-pin channel reply carries one). */
export function parsePrivateAuthorityView(value: unknown): PrivateAuthorityView {
  exact(value, authorityKeys(value));
  let rpc: PrivateAuthorityView["rpc"] = null;
  const raw = value.rpc;
  if (raw !== null) { exact(raw, ["host"]); rpc = { host: host(raw.host) }; }
  return { ...viewFields(value), rpc, ...(Object.hasOwn(value, "guardrails") ? { guardrails: guardrailsValue(value.guardrails) } : {}) };
}
/** v1: exactly the nine fields; v2: those plus a non-null `guardrails`. */
function sealedValues(value: unknown, schemaVersion: 1 | 2): PrivateAuthoritySealedValues {
  exact(value, schemaVersion === 2 ? PRIVATE_AUTHORITY_SEAL_FIELDS : PRIVATE_AUTHORITY_FIELDS);
  let rpc: PrivateAuthoritySealedValues["rpc"] = null;
  const raw = value.rpc;
  if (raw !== null) {
    exact(raw, ["host", "urlTag"]);
    if (typeof raw.urlTag !== "string" || !TAG.test(raw.urlTag)) fail("invalid_request");
    rpc = { host: host(raw.host), urlTag: raw.urlTag };
  }
  const sealedGuardrails = schemaVersion === 2 ? guardrailsValue(value.guardrails) : undefined;
  if (sealedGuardrails === null) fail("invalid_request");
  return { ...viewFields(value), rpc, ...(sealedGuardrails ? { guardrails: sealedGuardrails } : {}) };
}

/** A2 latch (plan section 2.2): the guardrails state cannot be compared at all. A sealed latch whose current record is missing, unreadable
 * or unverifiable, or a guardrails file that exists but cannot be read (null) even without a sealed latch (fail closed). */
export function privateGuardrailsLatchBroken(sealed: Pick<PrivateAuthoritySealedValues, "guardrails">, current: Pick<PrivateAuthorityCurrent, "guardrails">): boolean {
  return current.guardrails === null || (!!sealed.guardrails && current.guardrails === undefined);
}
/** A2: the current guardrails are looser than the sealed ones: a record not sealed yet (the first one, or any other record than the sealed
 * one: an older version put back, a newer one not re-sealed), or local values looser than the sealed local values. Equal or tighter local
 * values under the same record are covered. */
function guardrailsLooser(sealed: PrivateGuardrailsSealed | null | undefined, current: PrivateGuardrailsSealed | null | undefined): boolean {
  if (current === undefined || current === null) return false;
  if (!sealed) return true;
  if (!privateGuardrailsSameRecord(sealed, current)) return true;
  return guardrailsLooserFields(sealed.local, current.local).length > 0;
}
/** A2: the same signed record (version, approval, trading-wallet binding and signed limits); the local values may differ. */
export function privateGuardrailsSameRecord(a: PrivateGuardrailsSealed, b: PrivateGuardrailsSealed): boolean {
  return a.version === b.version && a.approvalId === b.approvalId && a.walletBindingId === b.walletBindingId
    && privateAuthorityCanonical(a.signed) === privateAuthorityCanonical(b.signed);
}

/** The looser fields of `current` against `sealed`, with the socket gate's comparators. `currentRpcTag` is the keyed tag of the current
 * RPC URL (null when there is none). Empty: covered. */
export function comparePrivateAuthority(sealed: PrivateAuthoritySealedValues, current: PrivateAuthorityCurrent, currentRpcTag: string | null): PrivateAuthoritySealField[] {
  const looser: PrivateAuthoritySealField[] = [];
  const same = (left: unknown, right: unknown): boolean => privateAuthorityCanonical(left) === privateAuthorityCanonical(right);
  if (capsRaise(sealed.caps, current.caps)) looser.push("caps");
  // A first sizing is raising; removing it only refuses (sizing_missing).
  if (current.sizing && (!sealed.sizing || sizingRaise({ amountSol: sealed.sizing.amountSol, slippageBps: sealed.sizing.slippageBps }, current.sizing))) looser.push("sizing");
  const rules = current.rules;
  const sameHead = rules.revisionId === sealed.rules.revisionId && rules.approvalMode === sealed.rules.approvalMode;
  const approvalOnChild = sealed.rules.revisionId !== null && rules.parentRevisionId === sealed.rules.revisionId && rules.headProposal !== null
    && !ruleConfirmRaise(rules.headProposal) && rules.approvalMode === "approval_required";
  if (!sameHead && !approvalOnChild) looser.push("rules");
  if (!(sealed.rpc === null ? currentRpcTag === null : currentRpcTag === sealed.rpc.urlTag)) looser.push("rpc");
  if (!same(sealed.model, current.model)) looser.push("model");
  if (budgetRaise(sealed.budget.dailyLimitMicroUsd, current.budget.dailyLimitMicroUsd)) looser.push("budget");
  if (!(sealed.modelPrice === null ? current.modelPrice === null : current.modelPrice !== null && !priceRaise(sealed.modelPrice, current.modelPrice))) looser.push("modelPrice");
  if (autonomyRaise(sealed.autonomy.dailyCallLimit, current.autonomy.dailyCallLimit)) looser.push("autonomy");
  if (!privateLaunchpadsBoundByBankroll(sealed, current) && launchpadRaise(sealed.launchpads.ids, current.launchpads.ids)) looser.push("launchpads");
  if (guardrailsLooser(sealed.guardrails, current.guardrails)) looser.push("guardrails");
  return looser;
}

/** A2 T8, K3 = a (owner decision of 24 Nov 2026): in guardrails mode with a SIGNED bankroll amount the launchpad sources are not compared,
 * so a launchpad change made in the Hub no longer opens a second seal card (the loss stays bounded by the signed bankroll). Both the
 * tag-verified sealed latch and the current record must carry a signed amount: a signed `none` bankroll, a legacy (v1) seal, or a missing
 * or unreadable current record keep today's comparison. Only this comparison changes: the owner socket's local `set` keeps its proof (the
 * socket table and its mirror baseline are unchanged) and execution provenance (private-launchpads.ts `admitted`) is unchanged. */
export function privateLaunchpadsBoundByBankroll(sealed: Pick<PrivateAuthoritySealedValues, "guardrails">, current: Pick<PrivateAuthorityCurrent, "guardrails">): boolean {
  return !!sealed.guardrails && sealed.guardrails.signed.bankroll.kind === "lamports"
    && !!current.guardrails && current.guardrails.signed.bankroll.kind === "lamports";
}
/** The launchpad ids a daemon re-seal writes (daemon.ts resealAuthority; never the owner's seal step): the current ids that are sealed
 * already or that the proven frame named. Under K3 = a the comparison no longer sees a launchpad the Hub added, so without this a re-seal
 * after an unrelated change would seal it by the way and it would stay covered once a later signature makes the bankroll `none`. Where the
 * field is compared (legacy, or a signed `none` bankroll) the re-seal paths only run with current ids that are sealed or proven, so the
 * result is the current list unchanged. */
export function privateLaunchpadsToReseal(current: readonly string[], sealed: readonly string[], proven: readonly string[]): string[] {
  return current.filter((id) => sealed.includes(id) || proven.includes(id));
}

/** The re-seal after a proven launchpad set (daemon.ts resealAuthority): the mirror read afterwards may already come from a later,
 * proof-free refresh, so the field is re-sealed only when every current id is one the proven frame named (equal or a subset). */
export function privateLaunchpadsWithinProven(current: readonly string[], proven: readonly string[]): boolean { return !launchpadRaise(proven, current); }

/** Lazy per-agent records over OwnedJsonSnapshot (the pattern of private-solana-rpc-settings.ts): a read never creates a file; only
 * `write` does. The snapshot holds the raw JSON and every read decodes it, so an undecodable (tampered) record reads as
 * `state_unavailable` yet can still be REPLACED by an explicit write (the owner's proven seal step). A partial, foreign, moved or
 * replaced-under-us record is held until restart; a record whose two files are both gone reads as absent again. Shared by the owner
 * pin (private-owner-pin.ts) and this store. */
export interface PrivateAgentRecordOptions<T> {
  directory: string; localProfileId: string; agentIds: string[]; kind: string; maximumBytes: number;
  files(agentId: string): { snapshotFile: string; markerFile: string };
  decode(value: unknown, agentId: string): T;
  assertAvailable(): void;
}
type RecordSlot = { kind: "held" } | { kind: "open"; storage: OwnedJsonSnapshot<unknown> };
export class PrivateAgentRecords<T> {
  readonly #options: PrivateAgentRecordOptions<T>;
  readonly #directory: string;
  readonly #slots = new Map<string, RecordSlot>();
  #closed = false;
  constructor(options: PrivateAgentRecordOptions<T>) {
    if (!isRecord(options) || !isId(options.localProfileId) || !Array.isArray(options.agentIds) || options.agentIds.length < 1 || options.agentIds.length > 64
      || options.agentIds.some((id) => !isId(id)) || new Set(options.agentIds).size !== options.agentIds.length || typeof options.decode !== "function"
      || typeof options.assertAvailable !== "function" || typeof options.directory !== "string" || !path.isAbsolute(options.directory)) fail("invalid_request");
    this.#options = options; this.#directory = path.resolve(options.directory);
  }
  addAgent(agentId: string): void { addRunnerAgent(this.#options.agentIds, agentId); }
  /** Closed precondition of every call: open, a known agent and the daemon's writer capability. */
  available(agentId: string): void {
    if (this.#closed) fail("closing");
    if (!isId(agentId) || !this.#options.agentIds.includes(agentId)) fail("unknown_agent");
    try { this.#options.assertAvailable(); } catch { fail("state_unavailable"); }
  }
  /** Either file of this agent exists on disk (never opens or creates one). */
  present(agentId: string): boolean {
    const files = this.#options.files(agentId);
    const exists = (name: string): boolean => {
      try { fs.lstatSync(path.join(this.#directory, name)); return true; }
      catch (error: unknown) { if (isRecord(error) && error.code === "ENOENT") return false; throw error; }
    };
    try { return exists(files.markerFile) || exists(files.snapshotFile); } catch { return fail("state_unavailable"); }
  }
  /** undefined: no record. Throws `state_unavailable` for a held, partial or undecodable record. */
  read(agentId: string): T | undefined {
    this.available(agentId);
    if (!this.present(agentId)) { this.#drop(agentId); return undefined; }
    const slot = this.#slots.get(agentId) ?? this.#open(agentId, null);
    if (slot.kind === "held") return fail("state_unavailable");
    let raw: unknown;
    try { raw = slot.storage.read(); } catch { this.#hold(agentId); return fail("state_unavailable"); }
    try { return this.#options.decode(raw, agentId); } catch { return fail("state_unavailable"); }
  }
  /** Creates or replaces the record (also an undecodable one). A held record refuses `state_unavailable` before any write; a failure
   * from the write on is `write_outcome_unknown`. */
  write(agentId: string, next: T): void {
    this.available(agentId);
    const present = this.present(agentId);
    if (!present) this.#drop(agentId);
    let slot = this.#slots.get(agentId);
    if (present && !slot) slot = this.#open(agentId, null);
    if (slot?.kind === "held") fail("state_unavailable");
    try {
      if (slot) slot.storage.commit(next);
      else if (this.#open(agentId, next).kind !== "open") throw new Error("not written");
    } catch { this.#hold(agentId); fail("write_outcome_unknown"); }
  }
  /** A2 security G1 item 5: a `write` of this agent's record would refuse before writing (a partial pair, a foreign marker, an unreadable,
   * moved or replaced file; also an existence check that fails). Read only: never creates, replaces or deletes a file. Throws like
   * `available`. */
  held(agentId: string): boolean {
    this.available(agentId);
    let present: boolean;
    try { present = this.present(agentId); } catch { return true; }
    if (!present) return false;
    const slot = this.#slots.get(agentId) ?? this.#open(agentId, null);
    if (slot.kind === "held") return true;
    try { slot.storage.read(); return false; } catch { this.#hold(agentId); return true; }
  }
  close(): void {
    this.#closed = true;
    for (const slot of this.#slots.values()) if (slot.kind === "open") { try { slot.storage.close(); } catch { /* Closed regardless. */ } }
    this.#slots.clear();
  }
  /** `initial` null opens an existing record only: the snapshot's decode refuses null before anything is written. */
  #open(agentId: string, initial: T | null): RecordSlot {
    let storage: OwnedJsonSnapshot<unknown> | undefined;
    try {
      storage = new OwnedJsonSnapshot<unknown>({ directory: this.#directory, ...this.#options.files(agentId),
        marker: { schemaVersion: 1, localProfileId: this.#options.localProfileId, agentId, kind: this.#options.kind },
        maximumBytes: this.#options.maximumBytes, initial, assertAvailable: this.#options.assertAvailable,
        decode: (value: unknown): unknown => { if (value === null || !isRecord(value)) throw new Error("absent"); return value; } });
      const slot: RecordSlot = { kind: "open", storage };
      this.#slots.set(agentId, slot);
      return slot;
    } catch {
      try { storage?.close(); } catch { /* Preserve files; no detail leaves this boundary. */ }
      return this.#hold(agentId);
    }
  }
  #hold(agentId: string): RecordSlot {
    const current = this.#slots.get(agentId);
    if (current?.kind === "open") { try { current.storage.close(); } catch { /* Held regardless. */ } }
    const held: RecordSlot = { kind: "held" }; this.#slots.set(agentId, held); return held;
  }
  #drop(agentId: string): void {
    const current = this.#slots.get(agentId);
    if (current?.kind === "open") { try { current.storage.close(); } catch { /* Dropped regardless. */ } }
    this.#slots.delete(agentId);
  }
}

export interface PrivateAuthoritySealsOptions {
  directory: string; localProfileId: string; agentIds: readonly string[];
  /** Existing daemon writer capability; this store never creates a second lock. */
  assertAvailable(): void;
  keystore: PrivateAuthorityKeystore;
  now?(): number;
}
export class PrivateAuthoritySeals {
  readonly #options: PrivateAuthoritySealsOptions;
  readonly #records: PrivateAgentRecords<SealRecord>;
  /** A2 re-verify D2 N2 (anti-rollback, memory only: one store per daemon run): per agent, the `sealedAt` of the newest seal with a
   * guardrails latch this run verified or wrote, and that seal's effective stop-loss guardrail (null after this run itself sealed a record
   * without a latch). Once set, a record older than it does not verify (an earlier validly tagged seal put back: every reader fails closed,
   * new buys are held and the owner's seal step re-seals), and `stopMark` keeps the stop for exits while no newer seal verifies. Set from
   * this store's own write (replaced, so a wall clock stepping back never holds a seal this run wrote); raised by a verified read. A legacy
   * agent (no latch ever seen) has none, so its behaviour is unchanged. A2 security F2: the mark is also persisted (`authority-mark-*`,
   * keystore purpose `authority_mark`, written BEFORE the seal it names, so a crash between the two fails closed) and loaded once per run
   * at the first tag check, so a restart no longer lets an earlier validly tagged seal back in, and a removed seal keeps the marked stop on
   * exits. A seal with the mark's `sealedAt` verifies only when it is that very seal (its tag). A mark file that does not decode or verify
   * (`broken`) fails closed: no seal verifies until the owner's seal step writes a new mark.
   * A2 security G1: a seal with a guardrails latch (schema v2) verifies ONLY under a mark (every flag-on build writes the mark before such a
   * seal), so deleting the mark no longer lets that seal, or an older one put back, re-create the mark from itself: new buys are held until
   * the owner's seal step. With the mark absent or broken, `stopMark` applies the stop of the seal on disk whose keystore tag verifies, and the
   * owner's seal step never seals a guardrails record older than that seal's latch. Two same-user cases still change the exit stop (new buys
   * are held in both): (a) the mark damaged or deleted and an older validly tagged v2 seal put back: that older seal's stop applies (the seal
   * does not verify without its mark, so entries hold); (b) the mark damaged or deleted and the seal removed or replaced by a v1 seal: no
   * sealed stop cap is known, so each open position keeps its own stop-loss (entries hold on the guardrails file, which the seal does not
   * cover, or, with that file removed too, until Balchemy's recovery read answers and stores the signed record again).
   * Residual (not caught on this computer): a process that puts back the mark file TOGETHER with an earlier seal (and the guardrails file of
   * that time) is not caught here, as all three are the same user's files. The daemon anchors only the signed VERSION to Balchemy
   * (`noteGuardrailsReported`, fed by the recovery read before arming, an entries resume and the seal step): a pair whose latch is older than
   * the newest signed version Balchemy reports holds new buys. A put-back pair of the SAME signed version that only undoes a local tightening
   * (bankroll, open trades, open SOL, per trade, daily, stop-loss lowered on this computer) cannot be told apart by Balchemy, which never
   * sees local values; the arm card shows the bankroll, open trades and open SOL in force so the owner can see it. Without an answer from
   * Balchemy the version on this computer applies (the arm card says the check did not answer). */
  readonly #marks = new Map<string, PrivateAuthorityMark | "broken">();
  /** A2 security G1 item 3 (memory only, this daemon run): the newest signed guardrails version (per trading-wallet binding) a recovery read
   * verified (`noteGuardrailsReported`). Entries (`verify`) and every seal write refuse a latch below it of the same binding. */
  readonly #reported = new Map<string, { walletBindingId: string; version: number }>();
  /** Agents whose persisted mark this run already loaded (or found absent); never set by a read the keystore refused (a locked wallet). */
  readonly #markLoaded = new Set<string>();
  readonly #markRecords: PrivateAgentRecords<MarkRecord>;
  constructor(options: PrivateAuthoritySealsOptions) {
    if (!isRecord(options) || typeof options.keystore !== "object" || options.keystore === null || typeof options.keystore.authorityTag !== "function"
      || typeof options.keystore.verifyAuthorityTag !== "function" || typeof options.keystore.status !== "function"
      || (options.now !== undefined && typeof options.now !== "function")) fail("invalid_request");
    this.#options = options;
    this.#records = new PrivateAgentRecords<SealRecord>({ directory: options.directory, localProfileId: options.localProfileId,
      agentIds: [...options.agentIds], kind: "authority_seal", maximumBytes: MAX_RECORD_BYTES, files: privateAuthoritySealFiles,
      assertAvailable: options.assertAvailable, decode: (value, agentId) => this.#decode(value, agentId) });
    this.#markRecords = new PrivateAgentRecords<MarkRecord>({ directory: options.directory, localProfileId: options.localProfileId,
      agentIds: [...options.agentIds], kind: "authority_mark", maximumBytes: MAX_MARK_BYTES, files: privateAuthorityMarkFiles,
      assertAvailable: options.assertAvailable, decode: (value, agentId) => this.#decodeMark(value, agentId) });
  }
  addAgent(agentId: string): void { this.#records.addAgent(agentId); this.#markRecords.addAgent(agentId); }
  /** True when a record (or a partial one) exists on disk: the no-wallet bootstrap exception must not apply then. */
  exists(agentId: string): boolean { this.#records.available(agentId); return this.#records.present(agentId); }

  /** What the seal card shows: the current values, their digest, and how they stand against the seal. Never writes. */
  status(agentId: string, input: PrivateAuthorityCurrent): PrivateAuthoritySealStatus {
    const current = parsePrivateAuthorityCurrent(input);
    const view = privateAuthorityView(current);
    const base = { current: view, currentDigest: privateAuthorityViewDigest(view) };
    let record: SealRecord | undefined;
    try { record = this.#records.read(agentId); }
    catch (error: unknown) {
      if (error instanceof PrivateAuthoritySealError && error.code !== "state_unavailable") throw error;
      return { ...base, state: "invalid", looser: [], sealedAt: null };
    }
    if (!record) return { ...base, state: "unsealed", looser: [], sealedAt: null };
    const wallet = this.#wallet(agentId);
    if (wallet === "held") return { ...base, state: "held", looser: [], sealedAt: record.sealedAt };
    if (wallet !== "unlocked") return { ...base, state: wallet === "locked" ? "sealed_locked" : "invalid", looser: [], sealedAt: record.sealedAt };
    let checked: PrivateAuthoritySealField[] | null;
    try { checked = this.#verify(agentId, record, current); }
    catch (error: unknown) { return { ...base, state: privateAuthorityKeystoreCode(error) === "wallet_locked" ? "sealed_locked" : "held", looser: [], sealedAt: record.sealedAt }; }
    if (checked === null) return { ...base, state: "invalid", looser: [], sealedAt: record.sealedAt };
    // A2 latch: a broken guardrails state is shown as the guardrails field (the seal step refuses it: only a new signature repairs it).
    if (privateGuardrailsLatchBroken(record.values, current) && !checked.includes("guardrails")) checked = [...checked, "guardrails"];
    return { ...base, state: checked.length ? "looser" : "sealed", looser: checked, sealedAt: record.sealedAt,
      ...(checked.includes("caps") ? { sealedCaps: structuredClone(record.values.caps) } : {}) };
  }
  /** The authority read used at arm, entries resume and the entry choke point: covered, or the closed reason it is not. Throws only
   * `closing` or `unknown_agent` (and `invalid_request` for malformed current values). */
  verify(agentId: string, input: PrivateAuthorityCurrent): PrivateAuthorityCheck {
    const current = parsePrivateAuthorityCurrent(input);
    this.#records.available(agentId);
    let present: boolean;
    try { present = this.#records.present(agentId); } catch { return { ok: false, code: "state_unavailable" }; }
    if (!present) return { ok: false, code: "authority_unsealed", reason: "missing", looser: [] };
    const wallet = this.#wallet(agentId);
    if (wallet === "locked" || wallet === "absent") return { ok: false, code: wallet === "locked" ? "wallet_locked" : "wallet_missing" };
    if (wallet === "held") return { ok: false, code: "state_unavailable" };
    let record: SealRecord | undefined;
    try { record = this.#records.read(agentId); } catch { return { ok: false, code: "authority_unsealed", reason: "invalid", looser: [] }; }
    if (!record) return { ok: false, code: "authority_unsealed", reason: "missing", looser: [] };
    let looser: PrivateAuthoritySealField[] | null;
    try { looser = this.#verify(agentId, record, current); } catch (error: unknown) { return { ok: false, code: privateAuthorityKeystoreCode(error) }; }
    if (looser === null) return { ok: false, code: "authority_unsealed", reason: "invalid", looser: [] };
    // A2 latch: once sealed, a missing, unreadable or unverifiable guardrails record never falls back to the legacy mode.
    if (privateGuardrailsLatchBroken(record.values, current)) return { ok: false, code: "guardrails_unsealed" };
    // A2 security G1 item 3: a sealed latch (or none) below the newest signed version Balchemy reported this run is not covered (an older
    // seal, mark and guardrails file put back together); the seal card's own recovery read stores and shows the newer record.
    if (this.#belowReported(agentId, record.values.guardrails) && !looser.includes("guardrails")) looser = [...looser, "guardrails"];
    return looser.length ? { ok: false, code: "authority_unsealed", reason: "looser", looser } : { ok: true, sealedAt: record.sealedAt };
  }
  /** Seals `current` (an unlocked wallet is required). `shownDigest`: the digest the card showed; any difference refuses
   * `shown_mismatch`. `onlyIfTighter`: re-seal after a tightening write only, refusing `authority_unsealed` when no valid seal exists or
   * `current` is looser than it (never an automatic seal to looser values). A2: current guardrails write a v2 record; a valid sealed latch
   * is never dropped or moved to an older record (`guardrails_unsealed`), and an unreadable guardrails state is never sealed.
   * `provenLaunchpadIds` (A2 T8): a daemon re-seal after a proven frame (the ids that frame named; [] for another field). A re-seal (this
   * or `onlyIfTighter`) needs a valid record (`authority_unsealed`, never a first seal) and writes only the launchpad ids
   * `privateLaunchpadsToReseal` keeps; the owner's seal step (neither option) seals the current ids it showed.
   * A2 D2 F1: a re-seal writes the sealed guardrails value VERBATIM (an untagged edit of the guardrails file is never sealed by the way of
   * another channel's change). Only `guardrailsFrame` (the owner socket's tighten or relax_within_signed, after the gate classified it) seals
   * `current.guardrails`, and only as a new local value of the SAME sealed record (else `authority_unsealed`: a record is latched only by
   * the owner's seal step or the verified fourth path). */
  seal(agentId: string, input: PrivateAuthorityCurrent, options: { shownDigest?: string; onlyIfTighter?: boolean; provenLaunchpadIds?: readonly string[];
    guardrailsFrame?: boolean } = {}): PrivateAuthoritySealStatus {
    const current = parsePrivateAuthorityCurrent(input);
    const view = privateAuthorityView(current);
    if (options.shownDigest !== undefined && options.shownDigest !== privateAuthorityViewDigest(view)) fail("shown_mismatch");
    this.#records.available(agentId);
    const wallet = this.#wallet(agentId);
    if (wallet !== "unlocked") fail(wallet === "locked" ? "wallet_locked" : wallet === "absent" ? "wallet_missing" : "state_unavailable");
    if (current.guardrails === null) fail("guardrails_unsealed");
    // A2 security G1: the floor is the verified latch, or (mark absent or broken) the latch of the seal on disk whose tag verifies, so a
    // deleted mark never lets the seal step drop the latch of the seal on disk or move it to an older record.
    const latch = this.#validLatch(agentId) ?? this.#diskLatch(agentId);
    // Versions are per trading-wallet binding: a record of another binding (a re-bind) is not older than this latch.
    if (latch && (!current.guardrails || (current.guardrails.walletBindingId === latch.walletBindingId && current.guardrails.version < latch.version))) {
      fail("guardrails_unsealed");
    }
    if (options.onlyIfTighter) {
      const check = this.verify(agentId, current);
      if (!check.ok) fail(check.code === "guardrails_check_unavailable" ? "state_unavailable" : check.code);
    }
    let launchpadIds = view.launchpads.ids;
    let guardrails = current.guardrails ?? undefined;
    if (options.onlyIfTighter || options.provenLaunchpadIds !== undefined || options.guardrailsFrame) {
      const record = this.#validRecord(agentId);
      if (!record) fail("authority_unsealed");
      launchpadIds = privateLaunchpadsToReseal(launchpadIds, record.values.launchpads.ids, options.provenLaunchpadIds ?? []);
      const sealed = record.values.guardrails;
      if (options.guardrailsFrame && (!sealed || !guardrails || !privateGuardrailsSameRecord(sealed, guardrails))) fail("authority_unsealed");
      if (!options.guardrailsFrame) guardrails = sealed ?? undefined;
    }
    // A2 security G1 item 3: never seal a latch (or none) below the newest signed version Balchemy reported this run.
    if (this.#belowReported(agentId, guardrails)) fail("guardrails_unsealed");
    const urlTag = (() => { try { return this.#rpcTag(agentId, current); } catch (error: unknown) { return fail(privateAuthorityKeystoreCode(error)); } })();
    const { guardrails: _guardrails, ...plain } = view;
    void _guardrails;
    return this.#write(agentId, current, { ...plain, launchpads: { ids: launchpadIds }, rpc: view.rpc && urlTag !== null ? { host: view.rpc.host, urlTag } : null,
      ...(guardrails ? { guardrails: structuredClone(guardrails) } : {}) });
  }
  /** A2 fourth re-seal path (plan section 2.7, M9): a guardrails record the caller verified against the pinned owner wallet re-seals ONLY
   * the guardrails field. Every other sealed value is kept verbatim from the existing record, whose tag must verify (no first seal here:
   * `authority_unsealed` without a valid record). Never to an older record than the sealed latch (`guardrails_unsealed`). `current` is
   * only used for the returned status. */
  sealGuardrails(agentId: string, guardrails: PrivateGuardrailsSealed, input: PrivateAuthorityCurrent): PrivateAuthoritySealStatus {
    const current = parsePrivateAuthorityCurrent(input);
    const next = guarded(() => parsePrivateGuardrailsSealed(guardrails));
    this.#records.available(agentId);
    const wallet = this.#wallet(agentId);
    if (wallet !== "unlocked") fail(wallet === "locked" ? "wallet_locked" : wallet === "absent" ? "wallet_missing" : "state_unavailable");
    const record = this.#validRecord(agentId);
    if (!record) fail("authority_unsealed");
    const sealed = record.values.guardrails;
    if (sealed && next.walletBindingId === sealed.walletBindingId && next.version < sealed.version) fail("guardrails_unsealed");
    if (this.#belowReported(agentId, next)) fail("guardrails_unsealed");
    return this.#write(agentId, current, { ...structuredClone(record.values), guardrails: next });
  }
  /** A2: the sealed guardrails latch of a record whose tag verifies (null: no record, or a v1 record). Throws `wallet_locked`,
   * `wallet_missing` or `state_unavailable` when it cannot be verified (a held, partial or tampered record included): callers classify
   * that as raising. */
  sealedGuardrails(agentId: string): PrivateGuardrailsSealed | null {
    this.#records.available(agentId);
    const wallet = this.#wallet(agentId);
    if (wallet !== "unlocked") fail(wallet === "locked" ? "wallet_locked" : wallet === "absent" ? "wallet_missing" : "state_unavailable");
    let record: SealRecord | undefined;
    try { record = this.#records.read(agentId); } catch { return fail("state_unavailable"); }
    if (!record) return null;
    let verified: boolean;
    try { verified = this.#tagged(agentId, record); }
    catch (error: unknown) { return fail(privateAuthorityKeystoreCode(error)); }
    if (!verified) fail("state_unavailable");
    return record.values.guardrails ? structuredClone(record.values.guardrails) : null;
  }
  /** Re-verify D2 N2: the stop-loss guardrail of the newest latch verified or written (see #marks; F2: also by an earlier run, once the
   * persisted mark loads, which needs the unlocked wallet), or null (none, or the newest seal written has no latch). A2 security G1: with the
   * mark absent or broken, the stop of the seal on disk whose keystore tag verifies (that seal need not verify for entries; nothing is
   * written). That is the seal on disk now: an older v2 seal put back gives its older stop, and a removed or v1 seal gives null (each open
   * position keeps its own stop-loss); see #marks. `latchRecorded`: the caller's `latchRecorded` read just before; `false` (no v2 seal on
   * disk) skips the second read of the seal. Never throws. Exits apply it while no newer seal verifies. */
  stopMark(agentId: string, hint: { latchRecorded?: boolean } = {}): number | null {
    try { this.#loadMark(agentId); } catch { /* A locked wallet or a closing store: this run's memory mark only. */ }
    const mark = this.#marks.get(agentId);
    if (mark && mark !== "broken") return mark.maxStopLossBps;
    // A legacy (v1), absent or unreadable seal has no latch: #diskLatch would read the same file again to find none.
    if (hint.latchRecorded === false) return null;
    try {
      const latch = this.#diskLatch(agentId);
      return latch ? privateGuardrailsEffective(latch).maxStopLossBps : null;
    } catch { return null; }
  }
  /** Re-verify D2 N2: a seal with a guardrails latch was verified or written for this agent (this run's memory mark, or F2: a persisted mark
   * file, read without its tag: a hint that fails closed; G1: or a schema-v2 seal on disk, so a deleted mark never reads as "no latch").
   * Never throws (an unreadable directory reads as seen). */
  latchSeen(agentId: string): boolean {
    if (this.#marks.has(agentId)) return true;
    try { if (this.#markRecords.present(agentId)) return true; } catch { return true; }
    return this.latchRecorded(agentId);
  }
  /** A2 security G1 item 3: the daemon's recovery read verified this signed guardrails record as the newest Balchemy holds for the active
   * binding (memory only; raised, never lowered, within a binding). */
  noteGuardrailsReported(agentId: string, record: Pick<PrivateGuardrailsSealed, "walletBindingId" | "version">): void {
    this.#records.available(agentId);
    const known = this.#reported.get(agentId);
    if (known && known.walletBindingId === record.walletBindingId && known.version >= record.version) return;
    this.#reported.set(agentId, { walletBindingId: record.walletBindingId, version: record.version });
  }
  /** A2 security G1 item 5: the anti-rollback mark file of this agent is held, so every seal write refuses (`authority_mark_held`) until the
   * owner moves both mark files away by hand. Read only (nothing is deleted). Never throws (a closing store reads as not held). */
  markHeld(agentId: string): boolean {
    try { return this.#markRecords.held(agentId); } catch { return false; }
  }
  /** A2 mode hint, no tag check (never throws): the stored record decodes as schema v2 with a latch. Only used to decide which channel
   * applies (legacy first_enable frames refuse `guardrails_active`); entries are decided by `verify`, which checks the tag. */
  latchRecorded(agentId: string): boolean {
    try { return this.#records.read(agentId)?.values.guardrails !== undefined; } catch { return false; }
  }
  close(): void { this.#records.close(); this.#markRecords.close(); }

  #write(agentId: string, current: PrivateAuthorityCurrent, values: PrivateAuthoritySealedValues): PrivateAuthoritySealStatus {
    const now = (this.#options.now ?? Date.now)();
    if (!isTimestamp(now)) fail("state_unavailable");
    const schemaVersion: 1 | 2 = values.guardrails ? 2 : 1;
    if (!values.guardrails && Object.hasOwn(values, "guardrails")) fail("invalid_request");
    // A2 security G1 item 5: a held mark file (present, so a latch counts as seen and the mark must be written) refuses before anything is
    // written; the owner moves it away by hand (never deleted here).
    if (this.#markRecords.held(agentId)) fail("authority_mark_held");
    let mac: string;
    try { mac = this.#options.keystore.authorityTag(agentId, "authority_watermark", recordFields(schemaVersion, now, values)); }
    catch (error: unknown) { return fail(privateAuthorityKeystoreCode(error)); }
    const record: SealRecord = { schemaVersion, suite: PRIVATE_AUTHORITY_SEAL_SUITE, localProfileId: this.#options.localProfileId, agentId,
      sealedAt: now, values, mac };
    // Re-verify D2 N2: this run's own seal is the newest (replaced, never raised: a wall clock stepping back keeps it valid). F2: the mark is
    // persisted BEFORE the seal (a crash or a failed seal write leaves the older seal failing closed until the owner's seal step).
    this.#loadMark(agentId);
    if (values.guardrails || this.latchSeen(agentId)) {
      const mark: PrivateAuthorityMark = { sealedAt: now, sealMac: mac,
        maxStopLossBps: values.guardrails ? privateGuardrailsEffective(values.guardrails).maxStopLossBps : null };
      this.#marks.set(agentId, mark);
      this.#persistMark(agentId, mark);
    }
    this.#records.write(agentId, record);
    const written = this.#records.read(agentId);
    if (!written || written.mac !== mac || written.sealedAt !== now) fail("write_outcome_unknown");
    return this.status(agentId, current);
  }
  /** The tag check of every reader (re-verify D2 N2): the tag verifies AND the record is not older than the mark (F2: nor another seal with
   * the mark's `sealedAt`); a verified latch newer than the mark raises it (and persists it). A2 security G1: a seal with a guardrails latch
   * and no mark never verifies (no flag-on build writes one without its mark first), so a deleted mark is never re-created from a seal; a
   * legacy (v1) seal without a mark is unchanged. Throws a keystore refusal. */
  #tagged(agentId: string, record: SealRecord): boolean {
    if (!this.#tagOnly(agentId, record)) return false;
    this.#loadMark(agentId);
    const mark = this.#marks.get(agentId);
    if (mark === "broken") return false;
    const latch = record.values.guardrails;
    if (!mark) return !latch;
    if (record.sealedAt < mark.sealedAt || (record.sealedAt === mark.sealedAt && record.mac !== mark.sealMac)) return false;
    if (latch && record.sealedAt > mark.sealedAt) {
      const next: PrivateAuthorityMark = { sealedAt: record.sealedAt, sealMac: record.mac, maxStopLossBps: privateGuardrailsEffective(latch).maxStopLossBps };
      this.#marks.set(agentId, next);
      // A failed write keeps the memory mark for this run; the file keeps the older mark (never newer than a seal that verified).
      try { this.#persistMark(agentId, next); } catch { /* Fail-safe for this run; the next seal write retries. */ }
    }
    return true;
  }
  /** F2: loads the persisted mark once per run. Absent: none. A file that does not decode or whose tag does not verify: `broken` (fail closed).
   * Throws a keystore refusal (a locked wallet: nothing is cached, the next call tries again) and the store's `closing`/`unknown_agent`. */
  #loadMark(agentId: string): void {
    if (this.#markLoaded.has(agentId)) return;
    this.#markRecords.available(agentId);
    let stored: MarkRecord | undefined;
    try { stored = this.#markRecords.read(agentId); }
    catch { this.#marks.set(agentId, "broken"); this.#markLoaded.add(agentId); return; }
    if (stored) {
      let valid: boolean;
      try { valid = this.#options.keystore.verifyAuthorityTag(agentId, "authority_mark", markFields(stored), stored.mac); }
      catch (error: unknown) { return fail(privateAuthorityKeystoreCode(error)); }
      this.#marks.set(agentId, valid ? { sealedAt: stored.sealedAt, sealMac: stored.sealMac, maxStopLossBps: stored.maxStopLossBps } : "broken");
    }
    this.#markLoaded.add(agentId);
  }
  /** F2: writes the mark file (tagged under its own purpose). Throws a keystore refusal or `write_outcome_unknown`/`state_unavailable`. */
  #persistMark(agentId: string, mark: PrivateAuthorityMark): void {
    const body = { schemaVersion: 1 as const, localProfileId: this.#options.localProfileId, agentId, sealedAt: mark.sealedAt, sealMac: mark.sealMac,
      maxStopLossBps: mark.maxStopLossBps };
    let mac: string;
    try { mac = this.#options.keystore.authorityTag(agentId, "authority_mark", markFields(body)); }
    catch (error: unknown) { return fail(privateAuthorityKeystoreCode(error)); }
    this.#markRecords.write(agentId, { ...body, mac });
  }
  #decodeMark(value: unknown, agentId: string): MarkRecord {
    exact(value, ["schemaVersion", "localProfileId", "agentId", "sealedAt", "sealMac", "maxStopLossBps", "mac"]);
    const stop = value.maxStopLossBps;
    if (value.schemaVersion !== 1 || value.localProfileId !== this.#options.localProfileId || value.agentId !== agentId || !isTimestamp(value.sealedAt)
      || typeof value.sealMac !== "string" || !TAG.test(value.sealMac) || typeof value.mac !== "string" || !TAG.test(value.mac)
      || (stop !== null && (typeof stop !== "number" || !Number.isSafeInteger(stop) || stop < 1 || stop > 10_000))) fail("invalid_request");
    return { schemaVersion: 1, localProfileId: this.#options.localProfileId, agentId, sealedAt: value.sealedAt, sealMac: value.sealMac,
      maxStopLossBps: stop as number | null, mac: value.mac };
  }
  /** The stored record when its tag verifies, else undefined (absent, unreadable or tampered). Throws only a keystore refusal. */
  #validRecord(agentId: string): SealRecord | undefined {
    let record: SealRecord | undefined;
    try { record = this.#records.read(agentId); } catch { return undefined; }
    if (!record) return undefined;
    try { return this.#tagged(agentId, record) ? record : undefined; }
    catch (error: unknown) { return fail(privateAuthorityKeystoreCode(error)); }
  }
  #validLatch(agentId: string): PrivateGuardrailsSealed | undefined { return this.#validRecord(agentId)?.values.guardrails ?? undefined; }
  /** The record's keystore tag alone (no mark check). Throws a keystore refusal. */
  #tagOnly(agentId: string, record: SealRecord): boolean {
    return this.#options.keystore.verifyAuthorityTag(agentId, "authority_watermark", recordFields(record.schemaVersion, record.sealedAt, record.values), record.mac);
  }
  /** A2 security G1: the latch of the seal on disk whose keystore tag verifies, whatever the mark says (undefined: no such seal, a v1 seal, an
   * unreadable or tampered one). Only a floor or an exit stop: it never verifies the seal for entries and never writes or raises the mark.
   * Throws a keystore refusal. */
  #diskLatch(agentId: string): PrivateGuardrailsSealed | undefined {
    let record: SealRecord | undefined;
    try { record = this.#records.read(agentId); } catch { return undefined; }
    if (!record?.values.guardrails) return undefined;
    let verified: boolean;
    try { verified = this.#tagOnly(agentId, record); } catch (error: unknown) { return fail(privateAuthorityKeystoreCode(error)); }
    return verified ? record.values.guardrails : undefined;
  }
  /** A2 security G1 item 3: `latch` (none included) is below the newest signed version Balchemy reported this run for its binding. */
  #belowReported(agentId: string, latch: PrivateGuardrailsSealed | null | undefined): boolean {
    const reported = this.#reported.get(agentId);
    if (!reported) return false;
    if (!latch) return true;
    return latch.walletBindingId === reported.walletBindingId && latch.version < reported.version;
  }

  #wallet(agentId: string): "unlocked" | "locked" | "absent" | "held" {
    let status: TradingWalletStatus;
    try { status = this.#options.keystore.status(agentId); } catch { return "held"; }
    return status.state === "unlocked" ? "unlocked" : status.state === "locked" ? "locked" : status.state === "absent" ? "absent" : "held";
  }
  #rpcTag(agentId: string, current: PrivateAuthorityCurrent): string | null {
    return current.rpc ? this.#options.keystore.authorityTag(agentId, "authority_watermark", [RPC_URL_TUPLE, current.rpc.url]) : null;
  }
  /** null: the tag does not verify (tampered, foreign or another wallet). Otherwise the looser fields. Throws a keystore refusal. */
  #verify(agentId: string, record: SealRecord, current: PrivateAuthorityCurrent): PrivateAuthoritySealField[] | null {
    if (!this.#tagged(agentId, record)) return null;
    return comparePrivateAuthority(record.values, current, this.#rpcTag(agentId, current));
  }
  #decode(value: unknown, agentId: string): SealRecord {
    exact(value, ["schemaVersion", "suite", "localProfileId", "agentId", "sealedAt", "values", "mac"]);
    // A2: the reader takes both schema versions (v1 has no guardrails, v2 always has the latch).
    if ((value.schemaVersion !== 1 && value.schemaVersion !== 2) || value.suite !== PRIVATE_AUTHORITY_SEAL_SUITE || value.localProfileId !== this.#options.localProfileId
      || value.agentId !== agentId || !isTimestamp(value.sealedAt) || typeof value.mac !== "string" || !TAG.test(value.mac)) fail("invalid_request");
    const schemaVersion = value.schemaVersion;
    return { schemaVersion, suite: PRIVATE_AUTHORITY_SEAL_SUITE, localProfileId: this.#options.localProfileId, agentId, sealedAt: value.sealedAt,
      values: sealedValues(value.values, schemaVersion), mac: value.mac };
  }
}
/** The keystore tuple of one record: a fixed kind (per schema version), the suite, the time and the canonical values (the keystore adds
 * purpose, profile, agent and wallet address). A v1 tuple is unchanged. */
function recordFields(schemaVersion: 1 | 2, sealedAt: number, values: PrivateAuthoritySealedValues): string[] {
  return [schemaVersion === 2 ? RECORD_TUPLE_V2 : RECORD_TUPLE, PRIVATE_AUTHORITY_SEAL_SUITE, String(sealedAt), privateAuthorityCanonical(values)];
}
