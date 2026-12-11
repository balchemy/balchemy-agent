/** Owner-local language decision boundary. Passing admits a model call, never a trade. */
import { createHash } from "node:crypto";
import { BEHAVIOR_RULE_EXECUTION_FEATURES, BehaviorRuleEngine, isBehaviorRuleRevisionExecutable, isTypedEntryCondition, validateBehaviorRules,
  type BehaviorRuleExecutionFeature, type BehaviorRuleRevision } from "@balchemyai/agent-rules";
import { isId, isRunnerEntriesState, isRunnerModeState, runnerAgentStateKeys, type RunnerAgentState } from "./protocol.js";
import type { RuleHead } from "./private-rule-store.js";
import { assetRef, type ResearchAssetRef } from "./private-research-evidence.js";
import { validateWorkingSetRecord, type WorkingSetRecord, type WorkingSetSelection } from "./private-working-set.js";
import { PRIVATE_RPC_ENTRY_FACT_KEYS, isPrivateHolderWalletsFactKey, privateAvoidOutcome, privateEntryFacts, privateHolderWalletsCounts, privateLaunchObservedAtMs,
  privateResearchEntryCreator, privateRuleExecutionOptions, privateTypedEntryDeferred, privateTypedEntryOutcome, privateUntypedEntryRules, privateWithEntryFacts } from "./private-typed-rules.js";
import { isPrivateStoredDecisionText, MAX_PRIVATE_DECISION_SIZE_QUOTE_BYTES, PRIVATE_UNTYPED_FACT_FIELDS, privateJudgmentFactlessItems,
  privateJudgmentRevision, privateJudgmentSellStatements, sanitizePrivateDecisionReason } from "./private-judgment.js";
import { privateJudgmentUnseen } from "./private-judgment-unseen.js";
import { privateReadingsUnseen, privateRevisionReadings } from "./private-readings.js";
import type { PrivateHolderShares } from "./private-holder-share.js";
import { privateHolderWalletsKey, type PrivateEntryCreatorFact, type PrivateEntryFactRecord, type PrivateFactSource, type PrivateFactUnknown } from "./private-token-facts.js";
import type { ExactAssetEvidence, PrivateResearchMarketFacts, PrivateResearchTokenFacts } from "./private-research-evidence.js";

export const MAX_PRIVATE_OUTER_DECISION_BYTES = 1024;
/** Delivery 3a-1 decision v2 (AI judgment mode): raw output limit and the reason's limit after decoding and sanitising. */
export const MAX_PRIVATE_OUTER_DECISION_V2_BYTES = 2048;
export const MAX_PRIVATE_DECISION_REASON_BYTES = 280;
export type PrivateOuterAction = "buy" | "sell" | "hold" | "skip";
/** Decision v1 (legacy): exactly two members, unchanged bytes. */
export interface PrivateOuterDecisionV1 { readonly version?: undefined; readonly action: PrivateOuterAction; readonly refId: string }
/** Decision v2 (judgment heads only): buy with one offered `sizeBps` and its `sizeQuote`, or hold/skip; always a sanitised reason. `sell`
 * is not a v2 action. Owner correction of 28 Nov 2026: `sizeQuote` is null (then `sizeBps` is 10000, the per-buy amount) or the owner's
 * own sizing words, sanitised; the plan builder checks them against the saved strategy. It grants no execution authority. */
export interface PrivateOuterDecisionV2 {
  readonly version: 2; readonly action: "buy" | "hold" | "skip"; readonly refId: string; readonly sizeBps?: number;
  /** Buy only (present exactly when `sizeBps` is). */
  readonly sizeQuote?: string | null; readonly reason: string;
}
/** Agent language layer L3, decision v3 (compiler 1.7.0 heads with confirmed readings only; design 2.5, D-20261129-27, D-20261128-01): buy
 * cites at most one confirmed rule id (`sizeRuleId`: a confirmed `size` reading of this revision that holds under a condition, or null for
 * the base size code applies), or hold/skip; always a sanitised reason. There is no share, quote or amount member: the AI never sizes. It
 * grants no execution authority. */
export interface PrivateOuterDecisionV3 {
  readonly version: 3; readonly action: "buy" | "hold" | "skip"; readonly refId: string;
  /** Buy only (always present for a buy). */
  readonly sizeRuleId?: `rd_${string}` | null; readonly reason: string;
}
export type PrivateOuterDecision = PrivateOuterDecisionV1 | PrivateOuterDecisionV2 | PrivateOuterDecisionV3;
/** L3: a decision of AI judgment mode (v2 or v3): every judgment consumer tests this, never `version === 2` alone. */
export function isPrivateJudgmentDecision(decision: PrivateOuterDecision): decision is PrivateOuterDecisionV2 | PrivateOuterDecisionV3 {
  return decision.version === 2 || decision.version === 3;
}
export interface PrivateOuterScope { localProfileId: string; agentId: string; conversationId: string }
export interface PrivateOuterSignalContent {
  signalId: string; chain: "solana" | "base"; assetId: string; refId: string; observedAt: string;
  source: { platform: "telegram" | "discord" | "onchain" | "launchpad"; sourceId: string };
}
export interface PrivateOuterSignal extends PrivateOuterSignalContent { digest: `sha256:${string}` }
/** Any runner mode (shadow, paused, live_unarmed, live_armed). A decision never adds execution capability. */
export type PrivateOuterRuntimeState = Omit<RunnerAgentState, "mode"> & { mode: RunnerAgentState["mode"] | "live_unarmed" };
export interface PrivateOuterPrefilterInput {
  scope: PrivateOuterScope; signal: PrivateOuterSignal; runtime: PrivateOuterRuntimeState;
  expectedRuntimeVersion: number; rules: { head: RuleHead; revision: BehaviorRuleRevision | null };
  expectedRevisionId: `brr_${string}` | null; selection: WorkingSetSelection;
  nowMs: number; maximumSignalAgeMs: number;
  /** K1 top-N holder shares (private-holder-share.ts), read once by the caller before the first evaluation and passed unchanged to
   * every re-evaluation. Absent: every top_holders_pct fact is unknown (such a filter holds). Market facts come from the reports. */
  holderShares?: PrivateHolderShares;
  /** Data phase 0a token facts (private-token-facts.ts privateTokenFacts records), read once by the caller like the holder shares;
   * each is re-checked for freshness at every evaluation. Absent: those facts are unknown (such a filter holds). */
  entryFacts?: readonly PrivateEntryFactRecord[];
  /** The pump.fun curve creator read with the same facts (privateTokenFacts `creator`); privateEntryCreator decides whether a
   * never-buy creator list may use it. Absent: the creator is unknown (a creator list holds). */
  entryCreator?: PrivateEntryCreatorFact;
  /** Delivery 3a-1 test seam (PrivateJudgmentCapabilities.entries): true declares `judgment.v1`, so a judgment head may reach the model.
   * Absent (production): a judgment head is not executable here and holds rules_invalid. */
  judgmentEntries?: boolean;
  /** Data track DW test seam (PrivateBrainService `dataFeatures`): extra execution features declared for this evaluation only, so the wallet
   * read site can be exercised before `holder_wallets.v1` is declared. Absent (production): none. */
  dataFeatures?: readonly BehaviorRuleExecutionFeature[];
}
export type PrivateOuterHoldReason = "scope_mismatch" | "runtime_changed" | "runtime_disallowed"
  | "signal_future" | "signal_stale" | "rules_changed" | "rules_missing" | "rules_held" | "rules_invalid"
  | "evidence_unresolved" | "evidence_missing" | "evidence_held" | "evidence_mismatch"
  | "entry_facts_missing" | "entry_signals_missing" | "entry_rule_failed" | "strategy_facts_missing"
  // Delivery 3 (plan 12.3, 13.3): a judgment head's kept strategy names a condition the runner has no data for.
  | "condition_unseen";
export interface PrivateOuterEvidenceBinding {
  readonly kind: "candidate_report" | "risk_report"; readonly sequence: number; readonly snapshotDigest: string;
  readonly serverEvidenceId: string; readonly staleAt: string;
}
export interface PrivateOuterPrefilterBinding {
  readonly signalId: string; readonly signalDigest: `sha256:${string}`; readonly source: Readonly<PrivateOuterSignalContent["source"]>;
  readonly chain: "solana" | "base"; readonly assetId: string; readonly refId: string; readonly runtimeVersion: number;
  readonly revisionId: `brr_${string}`; readonly sourceDigest: string; readonly rulesDigest: string; readonly compiledDigest: string;
  readonly evidence: readonly PrivateOuterEvidenceBinding[];
}
export type PrivateOuterPrefilterResult =
  | Readonly<{ state: "passed"; reasons: readonly []; binding: PrivateOuterPrefilterBinding }>
  /** `deferredOnly` (data track DW, VERI-IZI-PLAN §2 cost guard): an `entry_facts_missing` hold whose ONLY missing facts are the holder wallets'
   * SOL (no typed filter fails, no other fact, avoid check or legacy check holds): the caller may read the wallets once and evaluate again.
   * Not a hold reason and not a stored shape. */
  | Readonly<{ state: "held"; reasons: readonly PrivateOuterHoldReason[]; binding: null; deferredOnly?: true }>;
export class PrivateOuterDecisionError extends Error {
  constructor(readonly code: "invalid_output" | "ref_mismatch" | "invalid_context") {
    super(`Private outer decision ${code}`); this.name = "PrivateOuterDecisionError";
  }
}
function fail(code: PrivateOuterDecisionError["code"] = "invalid_context"): never { throw new PrivateOuterDecisionError(code); }
function exact(value: unknown, required: readonly string[], optional: readonly string[] = []): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) fail();
  const fields = Object.getOwnPropertyDescriptors(value);
  if (!required.every((key) => Object.hasOwn(fields, key))
    || Reflect.ownKeys(value).some((key) => typeof key !== "string" || ![...required, ...optional].includes(key))
    || Object.values(fields).some((field) => !("value" in field) || !field.enumerable)) fail();
}
function integer(value: unknown, minimum = 0): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum; }
function timestamp(value: unknown): value is string {
  return typeof value === "string" && value.length === 24 && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
function revisionId(value: unknown): value is `brr_${string}` { return typeof value === "string" && /^brr_[a-f0-9]{64}$/.test(value); }
function freeze<T>(value: T): T {
  if (value && typeof value === "object") { for (const child of Object.values(value)) freeze(child); Object.freeze(value); }
  return value;
}
function scope(value: PrivateOuterScope): PrivateOuterScope {
  exact(value, ["localProfileId", "agentId", "conversationId"]);
  if (!isId(value.localProfileId) || !isId(value.agentId) || !isId(value.conversationId)) fail();
  return { localProfileId: value.localProfileId, agentId: value.agentId, conversationId: value.conversationId };
}
function reference(value: unknown): ResearchAssetRef {
  if (typeof value !== "string" || value.length > 80) fail();
  const parts = value.split(":");
  if (parts.length !== 3 || parts[0] !== "asset" || (parts[1] !== "solana" && parts[1] !== "base")) fail();
  try { const asset = assetRef(parts[1], parts[2]!); if (asset.refId !== value) fail(); return asset; }
  catch { return fail(); }
}
function signalContent(value: PrivateOuterSignalContent): PrivateOuterSignalContent {
  exact(value, ["signalId", "chain", "assetId", "refId", "observedAt", "source"]);
  exact(value.source, ["platform", "sourceId"]);
  const asset = reference(value.refId);
  if (!isId(value.signalId) || value.chain !== asset.chain || value.assetId !== asset.assetId || !timestamp(value.observedAt)
    || !["telegram", "discord", "onchain", "launchpad"].includes(String(value.source.platform))
    || typeof value.source.sourceId !== "string" || !/^[!-~]{1,160}$/.test(value.source.sourceId)) fail();
  return { signalId: value.signalId, chain: asset.chain, assetId: asset.assetId, refId: asset.refId, observedAt: value.observedAt,
    source: { platform: value.source.platform as PrivateOuterSignalContent["source"]["platform"], sourceId: value.source.sourceId } };
}
/** Local content binding, not authentication of a producer or a server signature. */
export function privateOuterSignalDigest(target: PrivateOuterScope, signal: PrivateOuterSignalContent): `sha256:${string}` {
  const local = scope(target); const content = signalContent(signal);
  return `sha256:${createHash("sha256").update(JSON.stringify(["balchemy.private-outer-signal.v1", local, content]), "utf8").digest("hex")}`;
}

// Exactly two string-valued JSON members. Decoded key comparison rejects duplicate
// keys, including escaped aliases; JSON.parse alone would silently keep the last.
const JSON_STRING = String.raw`"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"`;
const SPACE = "[ \\t\\r\\n]*";
const DECISION_OBJECT = new RegExp(`^${SPACE}\\{${SPACE}(${JSON_STRING})${SPACE}:${SPACE}(${JSON_STRING})${SPACE},${SPACE}(${JSON_STRING})${SPACE}:${SPACE}(${JSON_STRING})${SPACE}\\}${SPACE}$`);
export function parsePrivateOuterDecision(text: string, expectedRefId: string): PrivateOuterDecision {
  const expected = reference(expectedRefId);
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > MAX_PRIVATE_OUTER_DECISION_BYTES
    || Buffer.from(text, "utf8").toString("utf8") !== text) fail("invalid_output");
  const match = DECISION_OBJECT.exec(text); if (!match) fail("invalid_output");
  const first: unknown = JSON.parse(match[1]!); const second: unknown = JSON.parse(match[3]!);
  if (first === second || !["action", "refId"].includes(String(first)) || !["action", "refId"].includes(String(second))) fail("invalid_output");
  const action: unknown = JSON.parse(match[first === "action" ? 2 : 4]!);
  const refId: unknown = JSON.parse(match[first === "refId" ? 2 : 4]!);
  if (action !== "buy" && action !== "sell" && action !== "hold" && action !== "skip") fail("invalid_output");
  let actual: ResearchAssetRef;
  try { actual = reference(refId); } catch { return fail("invalid_output"); }
  if (actual.refId !== expected.refId) fail("ref_mismatch");
  return Object.freeze({ action, refId: actual.refId });
}

/** One JSON member: a string key and a string value, or (checked after decoding) an integer of 4 or 5 digits (sizeBps only) or null
 * (sizeQuote only). */
const DECISION_V2_MEMBER = new RegExp(`${SPACE}(${JSON_STRING})${SPACE}:${SPACE}(${JSON_STRING}|[1-9][0-9]{3,4}|null)${SPACE}`, "y");
const DECISION_V2_KEYS = ["action", "refId", "sizeBps", "sizeQuote", "reason"];
/** Delivery 3a-1 decision v2 parser (v1 above stays byte-identical). One JSON object with 5 or 3 members: buy `{action, refId, sizeBps,
 * sizeQuote, reason}` with `sizeBps` one of `sizeOptions`, or hold/skip `{action, refId, reason}`. Duplicate keys are detected after
 * decoding (escaped aliases included). The reason is decoded, must be well-formed UTF-16, is sanitised (sanitizePrivateDecisionReason)
 * and must then be non-empty and at most 280 UTF-8 bytes; it is never truncated. Owner correction of 28 Nov 2026: `sizeQuote` is required
 * for a buy; null requires `sizeBps` 10000; a string is decoded and sanitised like the reason and must then be non-empty and at most 160
 * UTF-8 bytes. Whether the quote occurs in the saved strategy is the plan's check (`size_unquoted`), not the parser's. */
export function parsePrivateOuterDecisionV2(text: string, expectedRefId: string, sizeOptions: readonly number[]): PrivateOuterDecisionV2 {
  return parseDecisionV2(text, expectedRefId, sizeOptions, (raw, maxBytes) => {
    const clean = sanitizePrivateDecisionReason(raw);
    if (!clean || Buffer.byteLength(clean, "utf8") > maxBytes) fail("invalid_output");
    return clean;
  });
}
/** Audit F3: the same grammar for a STORED decision v2 (the job re-parse). The reason and the quote are kept verbatim and checked with the
 * fixed stored-text predicate (isPrivateStoredDecisionText), never re-sanitised, so a record written under an older or newer sanitiser
 * still reads. Every structural check (members, action, refId, offered share, null only with 10000) is unchanged. */
export function parseStoredPrivateOuterDecisionV2(text: string, expectedRefId: string, sizeOptions: readonly number[]): PrivateOuterDecisionV2 {
  return parseDecisionV2(text, expectedRefId, sizeOptions, (raw, maxBytes) => {
    if (!isPrivateStoredDecisionText(raw, maxBytes)) fail("invalid_output");
    return raw;
  });
}
function parseDecisionV2(text: string, expectedRefId: string, sizeOptions: readonly number[],
  readText: (raw: string, maxBytes: number) => string): PrivateOuterDecisionV2 {
  const expected = reference(expectedRefId);
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > MAX_PRIVATE_OUTER_DECISION_V2_BYTES
    || Buffer.from(text, "utf8").toString("utf8") !== text) fail("invalid_output");
  const open = /^[ \t\r\n]*\{/.exec(text); if (!open) fail("invalid_output");
  let index = open[0].length; const members = new Map<string, { raw: string; kind: "string" | "number" | "null" }>();
  for (;;) {
    DECISION_V2_MEMBER.lastIndex = index;
    const match = DECISION_V2_MEMBER.exec(text); if (!match) fail("invalid_output");
    const key: unknown = JSON.parse(match[1]!);
    if (typeof key !== "string" || !DECISION_V2_KEYS.includes(key) || members.has(key)) fail("invalid_output");
    members.set(key, { raw: match[2]!, kind: match[2]!.startsWith('"') ? "string" : match[2] === "null" ? "null" : "number" });
    index = DECISION_V2_MEMBER.lastIndex;
    if (text[index] === ",") { index += 1; continue; }
    if (text[index] === "}") { index += 1; break; }
    fail("invalid_output");
  }
  if (!/^[ \t\r\n]*$/.test(text.slice(index)) || (members.size !== 3 && members.size !== 5)) fail("invalid_output");
  const string = (key: string): unknown => { const member = members.get(key); if (!member || member.kind !== "string") fail("invalid_output"); return JSON.parse(member.raw); };
  const action = string("action"); const refId = string("refId"); const rawReason = string("reason");
  if (action !== "buy" && action !== "hold" && action !== "skip") fail("invalid_output");
  let sizeBps: number | undefined; let sizeQuote: string | null | undefined;
  if (action === "buy") {
    const member = members.get("sizeBps"); const quote = members.get("sizeQuote");
    if (!member || member.kind !== "number" || !quote || quote.kind === "number" || members.size !== 5) fail("invalid_output");
    sizeBps = Number(member.raw);
    if (!Number.isSafeInteger(sizeBps) || !sizeOptions.includes(sizeBps)) fail("invalid_output");
    if (quote.kind === "null") { sizeQuote = null; if (sizeBps !== 10000) fail("invalid_output"); }
    else {
      const rawQuote: unknown = JSON.parse(quote.raw);
      if (typeof rawQuote !== "string" || Buffer.from(rawQuote, "utf8").toString("utf8") !== rawQuote) fail("invalid_output");
      sizeQuote = readText(rawQuote, MAX_PRIVATE_DECISION_SIZE_QUOTE_BYTES);
    }
  } else if (members.has("sizeBps") || members.has("sizeQuote") || members.size !== 3) fail("invalid_output");
  if (typeof rawReason !== "string" || Buffer.from(rawReason, "utf8").toString("utf8") !== rawReason) fail("invalid_output");
  const reason = readText(rawReason, MAX_PRIVATE_DECISION_REASON_BYTES);
  let actual: ResearchAssetRef;
  try { actual = reference(refId); } catch { return fail("invalid_output"); }
  if (actual.refId !== expected.refId) fail("ref_mismatch");
  return Object.freeze({ version: 2 as const, action, refId: actual.refId, ...(sizeBps === undefined ? {} : { sizeBps, sizeQuote: sizeQuote ?? null }), reason });
}

/** One decision v3 member: a string key and a string value, or (sizeRuleId only, checked after decoding) null. */
const DECISION_V3_MEMBER = new RegExp(`${SPACE}(${JSON_STRING})${SPACE}:${SPACE}(${JSON_STRING}|null)${SPACE}`, "y");
const DECISION_V3_KEYS = ["action", "refId", "sizeRuleId", "reason"];
const READING_RULE_ID = /^rd_[0-9a-f]{24}$/;
/** L3 decision v3 parser (design 2.5; v1 and v2 above stay byte-identical). One JSON object with 4 or 3 members: buy `{action, refId,
 * sizeRuleId, reason}` or hold/skip `{action, refId, reason}`; duplicate keys are detected after decoding (escaped aliases included), as v2.
 * `sizeRuleId` is null or one id of `sizeRuleIds` (the revision's confirmed condition sizes, privateReadingsSizeRuleIds); any other id, an
 * `always` size's id, another revision's id or another kind's id is `invalid_output`, never a fallback. The reason is decoded, sanitised and
 * bounded exactly as v2. */
export function parsePrivateOuterDecisionV3(text: string, expectedRefId: string, sizeRuleIds: readonly string[]): PrivateOuterDecisionV3 {
  return parseDecisionV3(text, expectedRefId, sizeRuleIds, (raw, maxBytes) => {
    const clean = sanitizePrivateDecisionReason(raw);
    if (!clean || Buffer.byteLength(clean, "utf8") > maxBytes) fail("invalid_output");
    return clean;
  });
}
/** L3: the same grammar for a STORED decision v3 (the job re-parse, which has no revision): the reason is read verbatim with the fixed
 * stored-text predicate (audit F3), and `sizeRuleId` is checked for its shape only. Membership was checked when the decision was made, and the
 * plan v3 beside it records the size it resolved; a stored record cannot be re-checked against the revision here. */
export function parseStoredPrivateOuterDecisionV3(text: string, expectedRefId: string): PrivateOuterDecisionV3 {
  return parseDecisionV3(text, expectedRefId, null, (raw, maxBytes) => {
    if (!isPrivateStoredDecisionText(raw, maxBytes)) fail("invalid_output");
    return raw;
  });
}
function parseDecisionV3(text: string, expectedRefId: string, sizeRuleIds: readonly string[] | null,
  readText: (raw: string, maxBytes: number) => string): PrivateOuterDecisionV3 {
  const expected = reference(expectedRefId);
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > MAX_PRIVATE_OUTER_DECISION_V2_BYTES
    || Buffer.from(text, "utf8").toString("utf8") !== text) fail("invalid_output");
  const open = /^[ \t\r\n]*\{/.exec(text); if (!open) fail("invalid_output");
  let index = open[0].length; const members = new Map<string, { raw: string; kind: "string" | "null" }>();
  for (;;) {
    DECISION_V3_MEMBER.lastIndex = index;
    const match = DECISION_V3_MEMBER.exec(text); if (!match) fail("invalid_output");
    const key: unknown = JSON.parse(match[1]!);
    if (typeof key !== "string" || !DECISION_V3_KEYS.includes(key) || members.has(key)) fail("invalid_output");
    members.set(key, { raw: match[2]!, kind: match[2] === "null" ? "null" : "string" });
    index = DECISION_V3_MEMBER.lastIndex;
    if (text[index] === ",") { index += 1; continue; }
    if (text[index] === "}") { index += 1; break; }
    fail("invalid_output");
  }
  if (!/^[ \t\r\n]*$/.test(text.slice(index)) || (members.size !== 3 && members.size !== 4)) fail("invalid_output");
  const string = (key: string): unknown => { const member = members.get(key); if (!member || member.kind !== "string") fail("invalid_output"); return JSON.parse(member.raw); };
  const action = string("action"); const refId = string("refId"); const rawReason = string("reason");
  if (action !== "buy" && action !== "hold" && action !== "skip") fail("invalid_output");
  let sizeRuleId: `rd_${string}` | null | undefined;
  if (action === "buy") {
    const member = members.get("sizeRuleId");
    if (!member || members.size !== 4) fail("invalid_output");
    if (member.kind === "null") sizeRuleId = null;
    else {
      const id: unknown = JSON.parse(member.raw);
      if (typeof id !== "string" || !READING_RULE_ID.test(id) || (sizeRuleIds !== null && !sizeRuleIds.includes(id))) fail("invalid_output");
      sizeRuleId = id as `rd_${string}`;
    }
  } else if (members.has("sizeRuleId") || members.size !== 3) fail("invalid_output");
  if (typeof rawReason !== "string" || Buffer.from(rawReason, "utf8").toString("utf8") !== rawReason) fail("invalid_output");
  const reason = readText(rawReason, MAX_PRIVATE_DECISION_REASON_BYTES);
  let actual: ResearchAssetRef;
  try { actual = reference(refId); } catch { return fail("invalid_output"); }
  if (actual.refId !== expected.refId) fail("ref_mismatch");
  return Object.freeze({ version: 3 as const, action, refId: actual.refId, ...(sizeRuleId === undefined ? {} : { sizeRuleId }), reason });
}

/** Closed holder-share record: `top<N>_holders_pct` keys, finite numbers or null only. */
function holderSharesOf(value: unknown): PrivateHolderShares {
  if (value === undefined) return Object.freeze({});
  if (!value || typeof value !== "object") fail();
  exact(value, Object.keys(value));
  const facts: Record<string, number | null> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!/^top[1-9][0-9]{0,3}_holders_pct$/.test(key) || (item !== null && (typeof item !== "number" || !Number.isFinite(item)))) fail();
    facts[key] = item as number | null;
  }
  return Object.freeze(facts);
}
const RPC_FACT_SOURCES: readonly PrivateFactSource[] = ["rpc_dual", "rpc_gateway_witness", "rpc_gateway_only", "rpc_owner"];
const FACT_UNKNOWNS: readonly PrivateFactUnknown[] = ["not_needed", "unsupported_token", "read_failed", "sources_differ", "stale", "future",
  "conflict", "malformed"];
// The 0a keys plus up to 15 holder-wallet keys (top1..top15).
const MAX_ENTRY_FACT_RECORDS = 32;
function finite(value: unknown): value is number { return typeof value === "number" && Number.isFinite(value); }
function factMeta(value: Record<string, unknown>): void {
  if (!RPC_FACT_SOURCES.includes(value.source as PrivateFactSource) || !integer(value.observedAtMs)
    || typeof value.method !== "string" || !/^[!-~]{1,160}$/.test(value.method)
    || (value.slot !== undefined && (typeof value.slot !== "string" || !/^(?:0|[1-9][0-9]{0,19})$/.test(value.slot)))
    || (value.unknown !== undefined && !FACT_UNKNOWNS.includes(value.unknown as PrivateFactUnknown))) fail();
}
/** Closed RPC fact records: only the 0a keys (never a market or holder-share key), an RPC source, and exactly one of a finite value,
 * a finite [low, high] range (no unknown reason) or a null value with its unknown reason. Copies, frozen. */
function entryFactsOf(value: unknown): readonly PrivateEntryFactRecord[] {
  if (value === undefined) return Object.freeze([]);
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > MAX_ENTRY_FACT_RECORDS) fail();
  const list: readonly unknown[] = value;
  const fields: Record<string, PropertyDescriptor | undefined> = Object.getOwnPropertyDescriptors(list);
  if (Reflect.ownKeys(list).length !== list.length + 1
    || Array.from({ length: list.length }, (_, index) => fields[String(index)]).some((field) => !field || !("value" in field) || !field.enumerable)) fail();
  return Object.freeze(list.map((item): PrivateEntryFactRecord => {
    exact(item, ["key", "value", "source", "observedAtMs", "method"], ["range", "slot", "unknown"]);
    factMeta(item);
    if (typeof item.key !== "string" || !(PRIVATE_RPC_ENTRY_FACT_KEYS.includes(item.key) || isPrivateHolderWalletsFactKey(item.key))) fail();
    // `rpc_gateway_only` (single source, not independently verified) is a holder-wallets source only (data track DW).
    if (item.source === "rpc_gateway_only" && !isPrivateHolderWalletsFactKey(item.key)) fail();
    let range: { low: number; high: number } | undefined;
    if (item.range !== undefined) {
      exact(item.range, ["low", "high"]);
      if (!finite(item.range.low) || !finite(item.range.high) || item.range.low > item.range.high) fail();
      range = { low: item.range.low, high: item.range.high };
    }
    if (item.value !== null && !finite(item.value)) fail();
    const shape = item.value !== null ? range === undefined && item.unknown === undefined : (range === undefined) !== (item.unknown === undefined);
    if (!shape) fail();
    return freeze({ key: item.key, value: item.value as number | null, ...(range ? { range } : {}), source: item.source as PrivateFactSource,
      observedAtMs: item.observedAtMs as number, ...(item.slot === undefined ? {} : { slot: item.slot as string }), method: item.method as string,
      ...(item.unknown === undefined ? {} : { unknown: item.unknown as PrivateFactUnknown }) });
  }));
}
/** The closed curve-creator fact: a base58 pubkey with its curve side and no unknown reason, or a null value with its reason. */
function entryCreatorOf(value: unknown): PrivateEntryCreatorFact | undefined {
  if (value === undefined) return undefined;
  exact(value, ["value", "onCurve", "source", "observedAtMs", "method"], ["slot", "unknown"]);
  factMeta(value);
  if (value.source === "rpc_gateway_only") fail();
  if (typeof value.onCurve !== "boolean") fail();
  if (value.value === null ? value.unknown === undefined
    : typeof value.value !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value.value) || value.unknown !== undefined) fail();
  return freeze({ value: value.value as string | null, onCurve: value.onCurve, source: value.source as PrivateFactSource,
    observedAtMs: value.observedAtMs as number, ...(value.slot === undefined ? {} : { slot: value.slot as string }), method: value.method as string,
    ...(value.unknown === undefined ? {} : { unknown: value.unknown as PrivateFactUnknown }) });
}
function held(reason: PrivateOuterHoldReason, deferredOnly?: true): PrivateOuterPrefilterResult {
  return freeze<PrivateOuterPrefilterResult>({ state: "held", reasons: [reason], binding: null, ...(deferredOnly ? { deferredOnly } : {}) });
}
/** The caller supplies authoritative current state and a current selection. It
 * owns signal replay/cooldown admission and must recheck these bindings after
 * every asynchronous boundary. A passed result is only permission to ask the
 * model for a recommendation; amount, approval and execution gates are separate. */
export function evaluatePrivateOuterPrefilter(input: PrivateOuterPrefilterInput): PrivateOuterPrefilterResult {
  exact(input, ["scope", "signal", "runtime", "expectedRuntimeVersion", "rules", "expectedRevisionId", "selection", "nowMs", "maximumSignalAgeMs"],
    ["holderShares", "entryFacts", "entryCreator", "judgmentEntries", "dataFeatures"]);
  if (input.judgmentEntries !== undefined && typeof input.judgmentEntries !== "boolean") fail();
  if (input.dataFeatures !== undefined && (!Array.isArray(input.dataFeatures)
    || input.dataFeatures.some((item) => !(BEHAVIOR_RULE_EXECUTION_FEATURES as readonly unknown[]).includes(item)))) fail();
  const holderShares = holderSharesOf(input.holderShares);
  const entryRecords = entryFactsOf(input.entryFacts); const entryCreator = entryCreatorOf(input.entryCreator);
  const target = scope(input.scope);
  if (!integer(input.nowMs) || input.nowMs > 8_640_000_000_000_000 || !integer(input.maximumSignalAgeMs, 1)
    || !integer(input.expectedRuntimeVersion, 1) || (input.expectedRevisionId !== null && !revisionId(input.expectedRevisionId))) fail();
  exact(input.signal, ["signalId", "chain", "assetId", "refId", "observedAt", "source", "digest"]);
  const { digest, ...content } = input.signal; const signal = signalContent(content);
  if (digest !== privateOuterSignalDigest(target, signal)) fail();
  const runtime = input.runtime;
  exact(runtime, runnerAgentStateKeys(runtime));
  if (!isId(runtime.agentId) || !integer(runtime.version, 1) || !integer(runtime.updatedAt)
    || !isRunnerModeState(runtime.mode, runtime.lifecycle, runtime.armed) || !isRunnerEntriesState(runtime.mode, runtime.entries)
    || runtime.execution !== "unavailable") fail();
  if (runtime.agentId !== target.agentId) return held("scope_mismatch");
  if (runtime.version !== input.expectedRuntimeVersion) return held("runtime_changed");
  // Owner pause of an armed agent: no new entry decision starts (protective exits are not decided here).
  if (runtime.mode === "paused" || runtime.lifecycle !== "idle" || runtime.entries === "paused") return held("runtime_disallowed");
  const age = input.nowMs - Date.parse(signal.observedAt);
  if (age < 0) return held("signal_future");
  if (age >= input.maximumSignalAgeMs) return held("signal_stale");
  exact(input.rules, ["head", "revision"]);
  const { head, revision } = input.rules;
  exact(head, ["localProfileId", "agentId", "chain", "revision", "revisionId", "state"], ["compilerVersion", "diagnosticCount"]);
  if (!isId(head.localProfileId) || !isId(head.agentId) || !["solana", "base"].includes(head.chain)
    || !integer(head.revision) || !["empty", "compiled", "held_requires_review"].includes(head.state)
    || (head.revisionId !== null && !revisionId(head.revisionId))) fail();
  if (head.localProfileId !== target.localProfileId || head.agentId !== target.agentId || head.chain !== signal.chain) return held("scope_mismatch");
  if (head.revisionId !== input.expectedRevisionId) return held("rules_changed");
  if (head.state === "empty" || !revision) return held("rules_missing");
  if (head.state !== "compiled") return held("rules_held");
  if (revision.revisionId !== head.revisionId || revision.revision !== head.revision || revision.chain !== signal.chain
    || !isBehaviorRuleRevisionExecutable(revision, privateRuleExecutionOptions(input.judgmentEntries === true, input.dataFeatures)) || !validateBehaviorRules(revision.rules).valid
    || (head.compilerVersion !== undefined && head.compilerVersion !== revision.compilerVersion)
    || (head.diagnosticCount !== undefined && head.diagnosticCount !== revision.diagnostics.length)) return held("rules_invalid");
  const selection = input.selection;
  if (!selection || selection.executionAuthority !== "not_authorized_by_report") fail();
  if (selection.kind === "unresolved") return held("evidence_unresolved");
  if (selection.kind !== "resolved" || !Array.isArray(selection.assets) || selection.assets.length !== 1) return held("evidence_mismatch");
  const selected = selection.assets[0]!;
  if (!selected?.asset || selected.asset.chain !== signal.chain || selected.asset.assetId !== signal.assetId || selected.asset.refId !== signal.refId)
    return held("evidence_mismatch");
  const evidence: PrivateOuterEvidenceBinding[] = []; const facts: Array<Record<string, unknown>> = []; const symbols = new Set<string | null>();
  const markets: (PrivateResearchMarketFacts | undefined)[] = []; const research: (PrivateResearchTokenFacts | undefined)[] = [];
  for (const key of ["candidateReport", "riskReport"] as const) {
    const supplied = selected[key]; if (!supplied) continue;
    let record: WorkingSetRecord;
    try { record = validateWorkingSetRecord(supplied, { localProfileId: target.localProfileId, localAgentId: target.agentId, conversationId: target.conversationId }, input.nowMs); }
    catch { return held("evidence_mismatch"); }
    if (record.evidence.kind !== "report") return held("evidence_held");
    const report = record.evidence.report; const assessment = record.assessment;
    if (report.kind === "market_brief" || report.kind !== (key === "candidateReport" ? "candidate_report" : "risk_report")
      || report.asset.refId !== signal.refId || report.asset.chain !== signal.chain || report.asset.assetId !== signal.assetId) return held("evidence_mismatch");
    if (assessment?.state !== "usable_research" || !assessment.staleAt || !report.serverEvidenceId) return held("evidence_held");
    evidence.push({ kind: report.kind, sequence: record.sequence, snapshotDigest: record.evidence.snapshot.snapshotDigest,
      serverEvidenceId: report.serverEvidenceId, staleAt: assessment.staleAt });
    const verdict = report.risk.reportedVerdict.trim().toLowerCase();
    facts.push({ chain: report.asset.chain, risk_verdict: verdict, "risk.verdict": verdict });
    symbols.add(report.symbol); markets.push(report.market); research.push(report.tokenFacts);
  }
  if (!evidence.length) return held("evidence_missing");
  const strategy = revision.compiled.executionStrategy;
  if (strategy?.chain && strategy.chain !== signal.chain) return held("rules_invalid");
  const shape = privateRuleShapeHold(revision);
  if (shape) return held(shape);
  const judgment = privateJudgmentRevision(revision);
  // Token facts are used only while fresh at this evaluation; the token age only of an allow-listed launchpad signal (its observedAt is
  // the token's creation, privateLaunchObservedAtMs); the build choke point decides the age again (privateEntryAgeRefusal).
  const launchObservedAtMs = privateLaunchObservedAtMs({ platform: signal.source.platform, sourceId: signal.source.sourceId, observedAt: signal.observedAt });
  // Data phase 0c: the reports' token facts (only a flagged request carries them) fill holder_count and a non-launchpad age.
  const entryFacts = privateEntryFacts(revision.rules, markets, holderShares, { nowMs: input.nowMs, records: entryRecords,
    ...(launchObservedAtMs === undefined ? {} : { launchpadObservedAtMs: launchObservedAtMs }), research });
  const typedOutcome = privateTypedEntryOutcome(revision.rules, entryFacts);
  // avoid.v1: the signal's mint, the reports' symbol (two different reported symbols are unknown) and the creator: a report's launch
  // signer cross-checked against the curve creator, else the curve creator when privateEntryCreator accepts it (otherwise unknown).
  const symbol = symbols.size === 1 ? [...symbols][0] ?? null : null;
  const avoid = privateAvoidOutcome(revision.rules, { mint: signal.assetId, symbol, creator: privateResearchEntryCreator(research, entryCreator, input.nowMs) });
  const engine = new BehaviorRuleEngine();
  // A favorable report cannot mask a contradictory current report of the same asset. Only the untyped conditions are checked again
  // (P16): the typed ones were decided above, ranges included, and the engine reads only exact numbers.
  const untyped = privateUntypedEntryRules(revision.rules);
  // A judgment head re-checks only the untyped conditions whose field has a fact, and no signal minimum (both judged by the model), so a
  // fact-less untyped condition can never fail or pass on a missing fact.
  const legacy = judgment ? { ...untyped, entry: { ...untyped.entry, conditions: untyped.entry.conditions.filter((condition) =>
    PRIVATE_UNTYPED_FACT_FIELDS.includes(condition.field)), signals: { ...untyped.entry.signals, minRequired: 0 } } } : untyped;
  const legacyHolds = (): boolean => facts.some((fact) => !engine.preCheckEntryRules(legacy, [privateWithEntryFacts(fact, entryFacts)]).allowed);
  if (typedOutcome === "unknown") {
    // Data track DW cost guard (VERI-IZI-PLAN §2): the wallets' SOL is the only thing missing, and nothing else already holds the buy.
    const wallets = privateHolderWalletsCounts(revision.rules).map(privateHolderWalletsKey);
    return held("entry_facts_missing", wallets.length > 0 && privateTypedEntryDeferred(revision.rules, entryFacts, wallets)
      && avoid === "pass" && !legacyHolds() ? true : undefined);
  }
  if (typedOutcome === "fail") return held("entry_rule_failed");
  if (avoid === "unknown") return held("entry_facts_missing");
  if (avoid === "listed") return held("entry_rule_failed");
  if (legacyHolds()) return held("entry_rule_failed");
  return freeze<PrivateOuterPrefilterResult>({ state: "passed", reasons: [], binding: { signalId: signal.signalId, signalDigest: digest, source: { ...signal.source },
    chain: signal.chain, assetId: signal.assetId, refId: signal.refId, runtimeVersion: runtime.version,
    revisionId: revision.revisionId, sourceDigest: revision.source.sourceDigest, rulesDigest: revision.rulesDigest,
    compiledDigest: revision.compiledDigest, evidence } });
}

/** The holds a revision's own shape decides, before any fact is read (moved verbatim from evaluatePrivateOuterPrefilter, which still runs
 * them at the same point; 0.13.0 also runs them before a launchpad signal's research): null when none holds. */
export function privateRuleShapeHold(revision: BehaviorRuleRevision): PrivateOuterHoldReason | null {
  const strategy = revision.compiled.executionStrategy;
  // Delivery 3a-1: a judgment head leaves exactly the fact-less items to the model, which reads the owner's text (O1; sources named in
  // the text are not obeyed, the setup source choice is). DCA is off in AI mode (M2, defence in depth). The chain check above, the typed
  // filters, avoid and the buy limits stay code (K9).
  const judgment = privateJudgmentRevision(revision);
  if (judgment && revision.rules.dca !== undefined) return "rules_invalid";
  // Delivery 3 (plan 12.3, 13.3): a condition the runner has no data for (privateJudgmentUnseen) in a statement the owner kept holds the whole
  // strategy, so the AI never substitutes other data for it. An owner sell sentence (privateJudgmentSellStatements) conditions a sell, not a
  // buy, so it holds no buy; the sell review skips it (3b).
  // L3 (design 2.10, D-20261129-03, D-20261129-24): for a compiler 1.7.0 head the kept conditions are the owner's confirmed needs_data
  // readings (privateReadingsUnseen), in any language; the T4b word reader was only the setup tripwire and is not consulted here.
  const readings = judgment ? privateRevisionReadings(revision) : null;
  if (readings) {
    if (privateReadingsUnseen(readings).length > 0) return "condition_unseen";
  } else if (judgment) {
    const sells = new Set(privateJudgmentSellStatements(revision).map((statement) => statement.statementIndex));
    if (privateJudgmentUnseen(revision).some((item) => !sells.has(item.statementIndex))) return "condition_unseen";
  }
  const factless = judgment ? new Set(privateJudgmentFactlessItems(revision)) : new Set<string>();
  if (!factless.has("strategy_entry") && strategy?.entry && Object.keys(strategy.entry).length) return "entry_facts_missing";
  if ((!factless.has("strategy_target") && strategy?.target) || (!factless.has("strategy_sources") && strategy?.sources?.length))
    return "strategy_facts_missing";
  // A legacy (untyped) condition on any other field has no fact source: discovery labels, source status and model output cannot
  // fill it. Typed filters (compiler 1.3.0, entry_filters.v1) read only the caller's typed facts; an unknown one holds.
  if (!factless.has("untyped_condition") && revision.rules.entry.conditions.some((condition) => !isTypedEntryCondition(condition)
    && !PRIVATE_UNTYPED_FACT_FIELDS.includes(condition.field))) return "entry_facts_missing";
  if (!factless.has("signals_min_required") && revision.rules.entry.signals.minRequired > 0) return "entry_signals_missing";
  return null;
}

/** The never-buy symbol fact of a completed decision at the build choke point: the symbol the decision's OWN bound reports carry (the
 * prefilter's rule: two different reported symbols are unknown). Every binding must be found in `selection` (the asset's current
 * working-set reports) by kind, sequence and snapshot digest; a missing, replaced or unreadable report is unknown (null), which a symbol
 * list refuses. Read-only; never execution authority. */
export function privateBoundReportSymbol(selection: WorkingSetSelection, scope: PrivateOuterScope, bindings: readonly Pick<PrivateOuterEvidenceBinding,
  "kind" | "sequence" | "snapshotDigest">[], nowMs: number): string | null {
  const reports = boundReports(selection, scope, bindings, nowMs);
  if (!reports) return null;
  const symbols = new Set<string | null>(reports.map((report) => report.symbol));
  if (symbols.size !== 1) return null;
  const symbol = [...symbols][0];
  return typeof symbol === "string" && symbol.trim() ? symbol : null;
}
/** Data phase 0c (audit finding 4): the token facts of a completed decision's OWN bound reports at the build choke point, in the reports'
 * order (undefined for a report without them), found exactly as privateBoundReportSymbol finds them. A missing, replaced or unreadable
 * report is unknown (undefined): the build then decides the age and the creator without report facts, as before phase 0c. */
export function privateBoundReportTokenFacts(selection: WorkingSetSelection, scope: PrivateOuterScope, bindings: readonly Pick<PrivateOuterEvidenceBinding,
  "kind" | "sequence" | "snapshotDigest">[], nowMs: number): readonly (PrivateResearchTokenFacts | undefined)[] | undefined {
  const reports = boundReports(selection, scope, bindings, nowMs);
  return reports ? Object.freeze(reports.map((report) => report.tokenFacts)) : undefined;
}
/** Every bound report of the one selected asset, each found by kind, sequence and snapshot digest; null when any is missing or unreadable. */
function boundReports(selection: WorkingSetSelection, scope: PrivateOuterScope, bindings: readonly Pick<PrivateOuterEvidenceBinding,
  "kind" | "sequence" | "snapshotDigest">[], nowMs: number): ExactAssetEvidence[] | null {
  if (selection.kind !== "resolved" || selection.assets.length !== 1 || bindings.length === 0) return null;
  const selected = selection.assets[0]!;
  const reports: ExactAssetEvidence[] = [];
  for (const key of ["candidateReport", "riskReport"] as const) {
    const supplied = selected[key]; if (!supplied) continue;
    let record: WorkingSetRecord;
    try { record = validateWorkingSetRecord(supplied, { localProfileId: scope.localProfileId, localAgentId: scope.agentId, conversationId: scope.conversationId }, nowMs); }
    catch { return null; }
    if (record.evidence.kind !== "report") return null;
    const report = record.evidence.report; const digest = record.evidence.snapshot.snapshotDigest;
    if (report.kind === "market_brief") return null;
    if (!bindings.some((item) => item.kind === report.kind && item.sequence === record.sequence && item.snapshotDigest === digest)) return null;
    reports.push(report);
  }
  return reports.length === bindings.length ? reports : null;
}
