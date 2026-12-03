/** Owner-local readback only. This channel cannot enqueue, retry or execute work. */
import { isId, isTimestamp, MAX_FRAME_BYTES } from "./protocol.js";
import { assetRef } from "./private-research-evidence.js";
import { parsePrivateSignalJob, PRIVATE_SIGNAL_HOLD_REASONS, type PrivateSignalJob, type PrivateSignalJobState,
  type PrivateSignalHoldReason, type PrivateSignalFailure } from "./private-signal-job.js";
import { MAX_PRIVATE_DECISION_REASON_BYTES, type PrivateOuterAction, type PrivateOuterDecisionV2, type PrivateOuterDecisionV3 } from "./private-outer-decision.js";
import type { PrivateSignalPlan } from "./private-signal-plan.js";
import { isPrivateReadingRuleId } from "./private-readings.js";
import { isPrivateJudgmentSizeBpsV2, isPrivateStoredDecisionText, MAX_PRIVATE_DECISION_SIZE_QUOTE_BYTES } from "./private-judgment.js";
import { parsePrivateExecutionOutcomeView, type PrivateExecutionOutcomeView } from "./private-execution-intents.js";

export const PRIVATE_SIGNAL_PAGE_SIZE = 10;
export interface PrivateSignalSummary {
  ordinal: number; jobId: string; agentId: string; state: PrivateSignalJobState;
  createdAt: number; updatedAt: number; platform: "telegram" | "discord" | "launchpad"; sourceId: string;
  chain: "solana"; assetId: string; refId: string; execution: "not_executed";
  action?: PrivateOuterAction; reason?: PrivateSignalHoldReason | PrivateSignalFailure;
  /** S8b: the recorded execution outcome of a completed buy decision (absent when none was recorded). */
  executionOutcome?: PrivateExecutionOutcomeView;
  /** Delivery 3a-1, owner-local only: a completed decision v2 (AI judgment mode, watch only). The sanitised reason is the AI's own words
   * (not checked); a reader shows it through privateDecisionDisplayText. Buy only, all three present: `sizeBps` the decision's share of the per-buy limit; `sizeQuote` the owner's sizing words
   * the plan found in the saved strategy (null when none was found or given); `size` what the plan made of it (owner correction of
   * 28 Nov 2026, code-derived): `per_buy` the per-buy amount, `share` a quoted smaller share, `rule` the exact amount in the strategy,
   * `unquoted` held because the quote is not in the strategy. Delivery 3a-2 (T5c): `sizeBps` is any size of PRIVATE_JUDGMENT_SIZE_BPS_V2 (a share, or
   * 20000 / 30000 for a multiple of the per-buy amount); `executing: true` is present only when the plan recorded the execution switch on
   * (absent means watch only, so a 3a-1 summary keeps its bytes); `planReason: "native_cap_exceeded"` is present only when the plan held the buy
   * above the owner's most per buy. Never reported to Hub. Agent language layer, review R1 I5: a decision v3 (a compiler 1.7.0 head) has a
   * summary too, built only from its plan v3: `sizeQuote` is always null; `size: "reading"` when the plan applied a confirmed size reading,
   * with `sizeRuleId` (that reading's id) and `sizeWhen` (`condition`: the cited condition size, `always`: the head's base size); otherwise
   * `per_buy` or `rule` as for v2. */
  judgment?: { reason: string; sizeBps?: number; sizeQuote?: string | null; size?: PrivateSignalJudgmentSize; executing?: true; planReason?: "native_cap_exceeded";
    sizeRuleId?: `rd_${string}`; sizeWhen?: "always" | "condition" };
}
/** The closed sizes of a judgment summary; each is narrated by the feed and the plan text in fixed owner words. */
export const PRIVATE_SIGNAL_JUDGMENT_SIZES = Object.freeze(["per_buy", "share", "rule", "unquoted", "reading"] as const);
export type PrivateSignalJudgmentSize = typeof PRIVATE_SIGNAL_JUDGMENT_SIZES[number];
export interface PrivateSignalPage { items: PrivateSignalSummary[]; nextBeforeOrdinal: number | null }
export interface PrivateSignalBinding {
  channel: "private_signals"; version: 1; id: string; localProfileId: string; instanceId: string; agentId: string;
}
export type PrivateSignalRequest = PrivateSignalBinding & (
  { action: "list"; beforeOrdinal?: number } | { action: "read"; jobId: string }
);
export const PRIVATE_SIGNAL_READ_ERRORS = ["invalid_request", "profile_conflict", "instance_conflict", "unknown_agent",
  "job_not_found", "state_unavailable", "closing", "busy", "cancelled", "revision_conflict"] as const;
export type PrivateSignalReadError = typeof PRIVATE_SIGNAL_READ_ERRORS[number];
export type PrivateSignalData = { kind: "list"; page: PrivateSignalPage } | { kind: "read"; job: PrivateSignalJob; executionOutcome?: PrivateExecutionOutcomeView };
export type PrivateSignalResponse = PrivateSignalBinding & ({ ok: true; data: PrivateSignalData } | { ok: false; error: PrivateSignalReadError });
const BINDING = ["channel", "version", "id", "localProfileId", "instanceId", "agentId"];
function invalid(): never { throw new Error("Invalid private signal readback"); }
function exact(value: unknown, keys: readonly string[], optional: readonly string[] = []): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid();
  const fields = Object.getOwnPropertyDescriptors(value);
  if (!keys.every((key) => Object.hasOwn(fields, key))
    || Reflect.ownKeys(value).some((key) => typeof key !== "string" || ![...keys, ...optional].includes(key))
    || Object.values(fields).some((field) => !("value" in field) || !field.enumerable)) invalid();
}
function positive(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value > 0; }
function binding(value: Record<string, unknown>): void {
  if (value.channel !== "private_signals" || value.version !== 1
    || ![value.id, value.localProfileId, value.instanceId, value.agentId].every(isId)) invalid();
}
function bounded(value: unknown): void { if (Buffer.byteLength(JSON.stringify(value), "utf8") > MAX_FRAME_BYTES) invalid(); }
function summary(value: unknown, agentId: string): PrivateSignalSummary {
  exact(value, ["ordinal", "jobId", "agentId", "state", "createdAt", "updatedAt", "platform", "sourceId", "chain", "assetId", "refId", "execution"], ["action", "reason", "executionOutcome", "judgment"]);
  if (!positive(value.ordinal) || typeof value.jobId !== "string" || !/^signal_[0-9a-f]{64}$/.test(value.jobId)
    || value.agentId !== agentId || !isTimestamp(value.createdAt) || !isTimestamp(value.updatedAt) || value.updatedAt < value.createdAt
    || typeof value.state !== "string" || !["received", "running", "completed", "held", "failed", "cancelled", "interrupted"].includes(value.state)
    || (value.platform !== "telegram" && value.platform !== "discord" && value.platform !== "launchpad") || typeof value.sourceId !== "string" || !/^src_[0-9a-f]{24}$/.test(value.sourceId)
    || value.chain !== "solana" || typeof value.assetId !== "string" || value.refId !== assetRef("solana", value.assetId).refId
    || value.execution !== "not_executed") invalid();
  if (value.state === "completed") {
    if (typeof value.action !== "string" || !["buy", "sell", "hold", "skip"].includes(value.action)) invalid();
  } else if (Object.hasOwn(value, "action")) invalid();
  if (value.state === "held") { if (!PRIVATE_SIGNAL_HOLD_REASONS.includes(value.reason as PrivateSignalHoldReason)) invalid(); }
  else if (value.state === "failed") { if (typeof value.reason !== "string" || !["provider_unavailable", "research_unavailable", "invalid_result"].includes(value.reason)) invalid(); }
  else if (Object.hasOwn(value, "reason")) invalid();
  // An execution outcome exists only for a completed buy decision.
  if (Object.hasOwn(value, "executionOutcome")) { if (value.action !== "buy") invalid(); parsePrivateExecutionOutcomeView(value.executionOutcome); }
  if (Object.hasOwn(value, "judgment")) {
    if (value.state !== "completed" || value.action === "sell") invalid();
    exact(value.judgment, ["reason"], ["sizeBps", "sizeQuote", "size", "executing", "planReason", "sizeRuleId", "sizeWhen"]); const judgment = value.judgment;
    // Audit F3: stored text is checked with the fixed stored-text predicate, never by equality with today's sanitiser (applied on display).
    if (!isPrivateStoredDecisionText(judgment.reason, MAX_PRIVATE_DECISION_REASON_BYTES)
      || ["sizeBps", "sizeQuote", "size"].some((key) => (value.action === "buy") !== Object.hasOwn(judgment, key))
      || (Object.hasOwn(judgment, "executing") && judgment.executing !== true)
      || (Object.hasOwn(judgment, "planReason") && (value.action !== "buy" || judgment.planReason !== "native_cap_exceeded"))) invalid();
    if (value.action === "buy") {
      const quote = judgment.sizeQuote;
      if (!isPrivateJudgmentSizeBpsV2(judgment.sizeBps) || !PRIVATE_SIGNAL_JUDGMENT_SIZES.includes(judgment.size as PrivateSignalJudgmentSize)
        || (quote !== null && !isPrivateStoredDecisionText(quote, MAX_PRIVATE_DECISION_SIZE_QUOTE_BYTES))
        || (judgment.size === "per_buy" && judgment.sizeBps !== 10000)
        || (judgment.size === "share" && (quote === null || judgment.sizeBps === 10000))
        || (judgment.size === "unquoted" && (quote !== null || judgment.sizeBps === 10000))
        || (judgment.size === "reading" && (quote !== null || judgment.sizeBps === 10000))) invalid();
    }
    // Review R1 I5: a reading size names its confirmed rule id and its `when`, and only a reading size does.
    if ((judgment.size === "reading") !== Object.hasOwn(judgment, "sizeRuleId") || Object.hasOwn(judgment, "sizeRuleId") !== Object.hasOwn(judgment, "sizeWhen")
      || (Object.hasOwn(judgment, "sizeRuleId") && (!isPrivateReadingRuleId(judgment.sizeRuleId)
        || (judgment.sizeWhen !== "always" && judgment.sizeWhen !== "condition")))) invalid();
  }
  return structuredClone(value) as unknown as PrivateSignalSummary;
}
/** The owner-local judgment fields of a completed decision v2, derived from the plan the builder recorded (never from the decision alone):
 * a quote is shown only when the plan found it in the saved strategy. */
function judgmentSummary(decision: PrivateOuterDecisionV2, plan: PrivateSignalPlan | undefined): NonNullable<PrivateSignalSummary["judgment"]> {
  // Delivery 3a-2: the execution switch the plan recorded; absent (watch only) for a 3a-1 plan, so its summary bytes do not change.
  const executing = plan?.judgment?.executing === true ? { executing: true as const } : {};
  if (decision.action !== "buy" || decision.sizeBps === undefined) return { reason: decision.reason, ...executing };
  const found = plan?.judgment?.sizeQuoteFound === true;
  const quote = typeof decision.sizeQuote === "string" ? decision.sizeQuote : null;
  const size: PrivateSignalJudgmentSize = plan?.amount?.source === "rule" ? "rule" : decision.sizeBps !== 10000 && !found ? "unquoted"
    : decision.sizeBps === 10000 ? "per_buy" : "share";
  // Any size other than the per-buy amount (a share or a multiple) is a quoted size; the plan held the buy above the most per buy.
  const capHeld = plan?.state === "held" && plan.reason === "native_cap_exceeded" ? { planReason: "native_cap_exceeded" as const } : {};
  return { reason: decision.reason, sizeBps: decision.sizeBps, sizeQuote: found ? quote : null, size, ...executing, ...capHeld };
}
/** Review R1 I5 (design 2.5, D-20261128-01): the owner-local judgment fields of a completed decision v3, derived only from the plan v3 the
 * builder recorded: the size code applied (the cited condition size, the head's confirmed always size, or the per-buy amount), the
 * execution switch and the cap that held it. A watch-only buy keeps `executing` absent, so the feed never calls it "decided to buy". */
function judgmentSummaryV3(decision: PrivateOuterDecisionV3, plan: PrivateSignalPlan | undefined): NonNullable<PrivateSignalSummary["judgment"]> {
  const executing = plan?.judgment?.executing === true ? { executing: true as const } : {};
  if (decision.action !== "buy") return { reason: decision.reason, ...executing };
  const record = plan?.judgment;
  const cited = record?.sizeRuleId ?? null; const base = record?.baseRuleId ?? null;
  const sizeBps = typeof record?.sizeBps === "number" ? record.sizeBps : 10000;
  const rule = cited ?? base;
  const size: PrivateSignalJudgmentSize = plan?.amount?.source === "rule" ? "rule" : rule !== null && sizeBps !== 10000 ? "reading" : "per_buy";
  const reading = size === "reading" && rule !== null ? { sizeRuleId: rule, sizeWhen: cited !== null ? "condition" as const : "always" as const } : {};
  const capHeld = plan?.state === "held" && plan.reason === "native_cap_exceeded" ? { planReason: "native_cap_exceeded" as const } : {};
  return { reason: decision.reason, sizeBps: size === "per_buy" ? 10000 : sizeBps, sizeQuote: null, size, ...reading, ...executing, ...capHeld };
}
export function summarizePrivateSignalJob(job: PrivateSignalJob, ordinal: number): PrivateSignalSummary {
  const checked = parsePrivateSignalJob(job); const signal = checked.receipt.signal;
  return summary({ ordinal, jobId: checked.jobId, agentId: checked.agentId, state: checked.state,
    createdAt: checked.createdAt, updatedAt: checked.updatedAt, platform: signal.platform, sourceId: signal.sourceId,
    chain: signal.chain, assetId: signal.assetId, refId: `asset:${signal.chain}:${signal.assetId}`, execution: "not_executed",
    ...(checked.result ? { action: checked.result.decision.action } : {}),
    ...(checked.result?.decision.version === 2 ? { judgment: judgmentSummary(checked.result.decision, checked.result.plan) }
      : checked.result?.decision.version === 3 ? { judgment: judgmentSummaryV3(checked.result.decision, checked.result.plan) } : {}),
    ...(checked.reason ? { reason: checked.reason } : {}), ...(checked.error ? { reason: checked.error } : {}) }, checked.agentId);
}
export function parsePrivateSignalPage(value: unknown, agentId: string): PrivateSignalPage {
  if (!isId(agentId)) invalid(); exact(value, ["items", "nextBeforeOrdinal"]);
  if (!Array.isArray(value.items) || Object.getPrototypeOf(value.items) !== Array.prototype || value.items.length > PRIVATE_SIGNAL_PAGE_SIZE
    || Reflect.ownKeys(value.items).length !== value.items.length + 1 || Object.keys(value.items).length !== value.items.length
    || Object.values(Object.getOwnPropertyDescriptors(value.items)).some((field) => !("value" in field))) invalid();
  const items = value.items.map((item: unknown) => summary(item, agentId));
  if (new Set(items.map((item) => item.jobId)).size !== items.length
    || items.some((item, index) => index > 0 && item.ordinal >= items[index - 1]!.ordinal)
    || (value.nextBeforeOrdinal !== null && (!positive(value.nextBeforeOrdinal) || items.length !== PRIVATE_SIGNAL_PAGE_SIZE
      || value.nextBeforeOrdinal !== items.at(-1)!.ordinal))) invalid();
  return { items, nextBeforeOrdinal: value.nextBeforeOrdinal as number | null };
}
export function parsePrivateSignalRequest(value: unknown): PrivateSignalRequest {
  exact(value, [...BINDING, "action"], ["beforeOrdinal", "jobId"]); binding(value);
  if (value.action === "list") {
    if (Object.hasOwn(value, "jobId") || (Object.hasOwn(value, "beforeOrdinal") && !positive(value.beforeOrdinal))) invalid();
  } else if (value.action !== "read" || Object.hasOwn(value, "beforeOrdinal") || typeof value.jobId !== "string" || !/^signal_[0-9a-f]{64}$/.test(value.jobId)) invalid();
  bounded(value); return Object.freeze(structuredClone(value)) as unknown as PrivateSignalRequest;
}
export function parsePrivateSignalResponse(value: unknown): PrivateSignalResponse {
  exact(value, [...BINDING, "ok"], ["data", "error"]); binding(value);
  if (value.ok === true) {
    if (Object.hasOwn(value, "error")) invalid(); exact(value.data, ["kind"], ["page", "job", "executionOutcome"]);
    if (value.data.kind === "list") {
      exact(value.data, ["kind", "page"]); parsePrivateSignalPage(value.data.page, value.agentId as string);
    } else if (value.data.kind === "read") {
      exact(value.data, ["kind", "job"], ["executionOutcome"]); const job = parsePrivateSignalJob(value.data.job);
      if (job.agentId !== value.agentId || job.receipt.localProfileId !== value.localProfileId) invalid();
      if (Object.hasOwn(value.data, "executionOutcome")) {
        if (job.state !== "completed" || job.result?.decision.action !== "buy") invalid();
        parsePrivateExecutionOutcomeView(value.data.executionOutcome);
      }
    } else invalid();
  } else if (value.ok !== false || Object.hasOwn(value, "data") || !PRIVATE_SIGNAL_READ_ERRORS.includes(value.error as PrivateSignalReadError)) invalid();
  bounded(value); return structuredClone(value) as unknown as PrivateSignalResponse;
}
function responseBinding(request: PrivateSignalRequest): PrivateSignalBinding {
  return { channel: "private_signals", version: 1, id: request.id, localProfileId: request.localProfileId, instanceId: request.instanceId, agentId: request.agentId };
}
export function privateSignalSuccess(request: PrivateSignalRequest, data: PrivateSignalData): PrivateSignalResponse {
  return parsePrivateSignalResponse({ ...responseBinding(request), ok: true, data });
}
export function privateSignalFailure(request: PrivateSignalRequest, error: PrivateSignalReadError): PrivateSignalResponse {
  return parsePrivateSignalResponse({ ...responseBinding(request), ok: false, error });
}

/** Pin the transport result to the exact read, not merely the daemon envelope. */
export function validatePrivateSignalReply(request: PrivateSignalRequest, value: unknown): PrivateSignalResponse {
  const response = parsePrivateSignalResponse(value);
  if (response.id !== request.id || response.localProfileId !== request.localProfileId
    || response.instanceId !== request.instanceId || response.agentId !== request.agentId) invalid();
  if (response.ok) {
    if (request.action === "read") {
      if (response.data.kind !== "read" || response.data.job.jobId !== request.jobId) invalid();
    } else if (response.data.kind !== "list" || (request.beforeOrdinal !== undefined
      && response.data.page.items.some((item) => item.ordinal >= request.beforeOrdinal!))) invalid();
  }
  return response;
}
