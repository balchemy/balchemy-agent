/** Immutable local buy parameters. Research and a resolved amount never authorize execution.
 *
 * Delivery 3a-1 plan v2 (a judgment head, High 1, M10): version 1 stays byte-identical; the parser dispatches on `version`. A v2 plan
 * records the owner's spend caps read at build (`spendCaps`) and the execution switch at build (`judgment.executing`), so its outcome is
 * recomputed only from stored fields and never from a live switch. Its amount is an exact SOL amount from the owner's text, else the
 * size the owner's strategy sets, of a base. Owner correction of 28 Nov 2026: that size is 10000 (the base itself) unless the decision
 * quotes the owner's own sizing words; the builder checks that the quote occurs in a judged statement and states that size, and records the
 * quote and the verdict (`judgment.sizeQuote`, `judgment.sizeQuoteFound`), so a parse recomputes the outcome without the revision; a quote not
 * found holds `size_unquoted`.
 * Delivery 3a-2 (plan 2.1, 2.2; size is never delegated, 13.2): the builder writes `judgment.amountBase: "per_buy"`, and the base is then the
 * setup per-buy amount (the sizing policy's amountSol); a quoted share or multiple (PRIVATE_JUDGMENT_SIZE_BPS_V2) is floor(base x size /
 * 10000). A stored 3a-1 plan has no `amountBase`; its base is the recorded per-trade cap, recomputed exactly as 3a-1 did. A buy above the
 * recorded per-trade cap (the most per buy) holds `native_cap_exceeded` and is never lowered. `judgment.executing` is the execution switch
 * passed at build (PrivateJudgmentCapabilities.execution; production: PRIVATE_JUDGMENT_EXECUTION_ENABLED), so with every switch off every v2 plan still ends held
 * (`judgment_not_executing` at best).
 *
 * Agent language layer L3 plan v3 (design 2.5; D-20261129-24, D-20261129-27, D-20261128-01, D-20261128-02): a compiler 1.7.0 head with the
 * owner's confirmed readings, decided by decision v3. `judgment.sizeRuleId` (the decision's cited condition size, or null), `baseRuleId` (the
 * confirmed `always` size code applied instead, or null), `sizeBps` (the size code resolved from those readings at build: the cited size, else
 * the always size, else 10000) and `readingsDigest` replace `sizeQuote` and `sizeQuoteFound`; the builder never calls privateJudgmentQuoteFound.
 * The outcome is recomputed only from stored fields: a buy above the recorded per-trade cap holds `native_cap_exceeded`, never lowered. The
 * parser has no revision, so it checks the ids' shape, their pairing with the stored decision and the size closed sets, not their presence in
 * the revision (the decision parser and the builder checked that). Plan v1 and v2 bytes replay unchanged. */
import { createHash } from "node:crypto";
import { BEHAVIOR_RULE_EXECUTABLE_COMPILER_VERSIONS, BEHAVIOR_RULE_READING_SIZE_BPS, BEHAVIOR_RULE_READINGS_COMPILER_VERSION, deriveBehaviorRuleExecutionPolicy, toBehaviorRuleExecutionBinding,
  type BehaviorRuleExecutionFeature, type BehaviorRuleRevision, type BehaviorRuleExitSnapshot, type DeterministicBehaviorRuleAmountInstruction } from "@balchemyai/agent-rules";
import { isId, isTimestamp, parseAgentState, RUNNER_AGENT_MODES, type RunnerAgentMode, type RunnerAgentState } from "./protocol.js";
import { assetRef, type ResearchAssetRef } from "./private-research-evidence.js";
import { privateSignalAdmissionDigest } from "./private-autonomy.js";
import { parsePrivateSolAmount, parsePrivateBuyAmountPolicy, type PrivateBuyAmountPolicy } from "./private-sizing.js";
import type { PrivateSignalReceiptInput, PrivateSignalStart } from "./private-signal-job.js";
import type { PrivateOuterDecision, PrivateOuterPrefilterBinding } from "./private-outer-decision.js";
import type { RuleHead } from "./private-rule-store.js";
import { privateRuleExecutionOptions } from "./private-typed-rules.js";
import { isPrivateJudgmentSizeBpsV2, privateJudgmentAmountLamports, privateJudgmentLamportsSol, privateJudgmentQuoteFound } from "./private-judgment.js";
import { isPrivateReadingRuleId, privateReadingsBuySize, privateReadingsDigest, privateRevisionReadings } from "./private-readings.js";

export const MAX_PRIVATE_SIGNAL_PLAN_BYTES = 4096;
export const PRIVATE_SIGNAL_PLAN_UNAVAILABLE_GATES = ["price", "balance", "spending_ceiling", "global_fee", "pretrade",
  "slippage_policy", "positions", "trade_rate", "approval", "live_permission", "signer", "submission", "reconciliation"] as const;
export const PRIVATE_SIGNAL_PLAN_REASONS = ["decision_hold", "decision_skip", "position_authority_missing", "runtime_disallowed",
  "rules_unavailable", "compiler_unsupported", "amount_instruction_unsupported", "amount_unit_unsupported", "amount_invalid",
  "setup_policy_missing", "native_cap_exceeded", "evidence_stale", "snapshot_unrepresentable",
  // Delivery 3a-1 (plan v2 only): a judgment plan while execution is off, and a judgment buy without two lamport caps.
  "judgment_not_executing", "caps_required",
  // Owner correction of 28 Nov 2026 (plan v2 only): a size quote that does not occur in the saved strategy.
  "size_unquoted"] as const;
export type PrivateSignalPlanReason = typeof PRIVATE_SIGNAL_PLAN_REASONS[number];
export class PrivateSignalPlanError extends Error {
  constructor(readonly code: "invalid_context" | "invalid_plan" | "runtime_conflict" | "revision_conflict" | "policy_conflict") {
    super("Private signal plan " + code); this.name = "PrivateSignalPlanError";
  }
}
export interface PrivateSignalPlanContext {
  /** These records are validated by the signal job codec before historical parsing. */
  receipt: PrivateSignalReceiptInput; start: PrivateSignalStart; decision: PrivateOuterDecision;
  admission: PrivateOuterPrefilterBinding; jobId: string;
}
export interface PrivateSignalPlanInput extends PrivateSignalPlanContext {
  runtime: RunnerAgentState; rules: { head: RuleHead; revision: BehaviorRuleRevision | null };
  policy: PrivateBuyAmountPolicy | null; nowMs: number;
  /** Plan v2 only: the owner's caps read at build (null when either cap is not `lamports`). */
  spendCaps?: PrivateSignalPlanSpendCaps | null;
  /** Delivery 3a-1 test seam (PrivateJudgmentCapabilities.entries): declares `judgment.v1` for the execution policy of a judgment head. */
  judgmentEntries?: boolean;
  /** Data track DW test seam (PrivateBrainService `dataFeatures`): extra execution features for the execution policy. Absent in production. */
  dataFeatures?: readonly BehaviorRuleExecutionFeature[];
  /** Delivery 3a-2 seam (PrivateJudgmentCapabilities.execution; production: PRIVATE_JUDGMENT_EXECUTION_ENABLED): recorded as `judgment.executing` of a plan v2.
   * Ignored for plan v1. */
  judgmentExecution?: boolean;
}
/** Plan v2: the owner's per-trade and daily caps (lamports) of one spend-limits revision. */
export interface PrivateSignalPlanSpendCaps { revision: number; perTradeLamports: string; dailyLamports: string }
export interface PrivateSignalPlanRisk {
  maxTradeNativeBaseUnits: string | null; maxTradeUsd: number | null; maxPositionPct: number;
  maxConcurrentPositions: number; maxTradesPerHour: number | null; dailyDrawdownPausePct: number | null;
  confirmBeforeTrade: boolean; requireApprovalAboveUsd: number | null; requireApprovalForNewTokens: boolean;
  /** Compiler 1.3.0 limits (max_trades_per_day.v1, max_buys_per_token.v1), present only when the rules set them, so every earlier
   * plan keeps its exact bytes and digest. Recorded for readback; the build choke point enforces them from the live ledgers. */
  maxTradesPerDay?: number; maxBuysPerToken?: number;
}
const RISK_KEYS = ["maxTradeNativeBaseUnits", "maxTradeUsd", "maxPositionPct", "maxConcurrentPositions", "maxTradesPerHour", "dailyDrawdownPausePct",
  "confirmBeforeTrade", "requireApprovalAboveUsd", "requireApprovalForNewTokens"] as const;
const OPTIONAL_RISK_KEYS = ["maxTradesPerDay", "maxBuysPerToken"] as const;
/** L3 plan v3's judgment record (see the header). `sizeBps` is null for a hold or a skip. */
export interface PrivateSignalPlanJudgmentV3 { executing: boolean; sizeRuleId: `rd_${string}` | null; baseRuleId: `rd_${string}` | null;
  sizeBps: number | null; readingsDigest: `sha256:${string}`; amountBase: "per_buy" }
/** The judgment record of a plan v2 or v3 (one shape per version; the parser checks exactly the keys of its version). Plan v2: `sizeQuote`,
 * `sizeQuoteFound` and (3a-2) `amountBase`. Plan v3: the PrivateSignalPlanJudgmentV3 keys. */
export interface PrivateSignalPlanJudgment {
  executing: boolean;
  sizeQuote?: string | null; sizeQuoteFound?: boolean; amountBase?: "per_buy";
  sizeRuleId?: `rd_${string}` | null; baseRuleId?: `rd_${string}` | null; sizeBps?: number | null; readingsDigest?: `sha256:${string}`;
}
export interface PrivateSignalPlan {
  version: 1 | 2 | 3; planId: string; jobId: string;
  scope: { localProfileId: string; agentId: string; instanceId: string };
  eventId: string; eventDigest: string; receiptDigest: string; admissionDigest: string; runtimeVersion: number;
  runtime: Pick<RunnerAgentState, "mode" | "lifecycle">; snapshot: "complete" | "bounded_hold";
  asset: ResearchAssetRef; assessedAt: number;
  state: "resolved" | "held" | "not_applicable"; reason: PrivateSignalPlanReason | null;
  /** `model` (plan v2 only): the `sizeBps` size of the base the owner's strategy sets (10000 without sizing words); the base is the setup
   * per-buy amount with `judgment.amountBase: "per_buy"`, else (a 3a-1 plan) `spendCaps.perTradeLamports`. */
  amount: { amountSol: string; amountBaseUnits: string; source: "rule" | "setup_default" | "model"; statementIndex: number | null;
    sizeBps?: number } | null;
  slippageBps: number | null; policy: PrivateBuyAmountPolicy | null;
  rule: { revisionId: string; compilerVersion: string; sourceDigest: string; rulesDigest: string; compiledDigest: string;
    executionPolicyDigest: string } | null;
  amountInstruction: DeterministicBehaviorRuleAmountInstruction | null;
  risks: PrivateSignalPlanRisk | null; exit: BehaviorRuleExitSnapshot | null;
  evidence: PrivateOuterPrefilterBinding["evidence"];
  unavailableGates: readonly typeof PRIVATE_SIGNAL_PLAN_UNAVAILABLE_GATES[number][];
  execution: "unavailable"; armed: false; digest: `sha256:${string}`;
  /** Plan v2 only. */
  spendCaps?: PrivateSignalPlanSpendCaps | null;
  /** Plan v2 only: the execution switch recorded at build (3a-1 always wrote false; 3a-2 writes the execution seam), the decision's size
   * quote (null for a hold, a skip or a buy without one), whether the builder found it in the saved strategy (false without a quote), and
   * (3a-2 builder, always) `amountBase: "per_buy"`; absent in a 3a-1 plan, whose base is the per-trade cap. */
  judgment?: PrivateSignalPlanJudgment;
}

function fail(code: PrivateSignalPlanError["code"] = "invalid_plan"): never { throw new PrivateSignalPlanError(code); }
function exact(value: unknown, keys: readonly string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail();
  const fields = Object.getOwnPropertyDescriptors(value);
  if (!keys.every((key) => Object.hasOwn(fields, key)) || Reflect.ownKeys(value).length !== keys.length
    || Reflect.ownKeys(value).some((key) => typeof key !== "string" || !keys.includes(key))
    || Object.values(fields).some((field) => !("value" in field) || !field.enumerable)) fail();
}
/** Reject executable/accessor values before traversing a historical JSON snapshot. */
function json(value: unknown, depth = 0, seen = new Set<object>()): void {
  if (depth > 12) fail();
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number") { if (!Number.isFinite(value)) fail(); return; }
  if (typeof value === "string") { if (value.length > MAX_PRIVATE_SIGNAL_PLAN_BYTES) fail(); return; }
  if (!value || typeof value !== "object" || seen.has(value)) fail(); seen.add(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype || value.length > 64
      || Reflect.ownKeys(value).length !== value.length + 1) fail();
    for (let i = 0; i < value.length; i++) {
      const field = descriptors[String(i)]; if (!field || !("value" in field) || !field.enumerable) fail();
      json(field.value, depth + 1, seen);
    }
  } else {
    if (![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Reflect.ownKeys(value).length > 40) fail();
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string") fail(); const field = descriptors[key]!;
      if (!("value" in field) || !field.enumerable) fail(); json(field.value, depth + 1, seen);
    }
  }
  seen.delete(value);
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + canonical((value as Record<string, unknown>)[key])).join(",") + "}";
  const result = JSON.stringify(value); if (result === undefined) fail(); return result;
}
function freeze<T>(value: T): T { if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
function hash(domain: string, value: unknown): `sha256:${string}` {
  return ("sha256:" + createHash("sha256").update(canonical([domain, value])).digest("hex")) as `sha256:${string}`;
}
function finite(value: unknown, minimum = 0): value is number { return typeof value === "number" && Number.isFinite(value) && value >= minimum; }
function positive(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value > 0; }
function nullableNumber(value: unknown): boolean { return value === null || finite(value); }
function digest(value: unknown): value is string { return typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value); }
function context(input: PrivateSignalPlanContext) {
  const { receipt, start, admission, decision, jobId } = input;
  if (![receipt.localProfileId, receipt.agentId, receipt.instanceId].every(isId) || !/^signal_[0-9a-f]{64}$/.test(jobId)
    || (start.planVersion !== 1 && start.planVersion !== 2 && start.planVersion !== 3) || !(start.sizingPolicyDigest === null || digest(start.sizingPolicyDigest))
    || (start.planVersion === 2) !== (decision.version === 2) || (start.planVersion === 3) !== (decision.version === 3)
    || !positive(start.runtimeVersion) || start.ruleRevisionId !== admission.revisionId || start.runtimeVersion !== admission.runtimeVersion
    || admission.signalId !== receipt.signal.eventId || admission.source.platform !== receipt.signal.platform
    || admission.source.sourceId !== receipt.signal.sourceId || admission.chain !== receipt.signal.chain
    || admission.assetId !== receipt.signal.assetId || !["buy", "sell", "hold", "skip"].includes(decision.action)) fail("invalid_context");
  const asset = assetRef(receipt.signal.chain, receipt.signal.assetId);
  if (asset.chain !== "solana" || asset.refId !== admission.refId || asset.refId !== decision.refId) fail("invalid_context");
  return { scope: { localProfileId: receipt.localProfileId, agentId: receipt.agentId, instanceId: receipt.instanceId }, asset,
    planId: "plan_" + hash("balchemy.private-signal-plan-id.v1", [receipt.localProfileId, receipt.agentId, jobId]).slice(7),
    receiptDigest: hash("balchemy.private-signal-plan-receipt.v1", receipt),
    admissionDigest: privateSignalAdmissionDigest(admission) };
}
function cap(value: number | null): string | null {
  if (value === null) return null;
  const match = String(value).match(/^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/); if (!match || !finite(value)) fail("invalid_context");
  const digits = BigInt(match[1]! + (match[2] ?? "")); const scale = 9 + Number(match[3] ?? 0) - (match[2]?.length ?? 0);
  return (scale >= 0 ? digits * 10n ** BigInt(scale) : digits / 10n ** BigInt(-scale)).toString();
}
function instruction(value: unknown): DeterministicBehaviorRuleAmountInstruction | null {
  if (value === null) return null;
  json(value); if (!value || typeof value !== "object") fail(); const v = value as Record<string, unknown>;
  if (v.schemaVersion !== "balchemy.behavior-rule-amount-instruction.v1") fail();
  if (v.state === "absent") exact(v, ["schemaVersion", "state"]);
  else if (v.state === "unsupported") {
    exact(v, ["schemaVersion", "state", "reason"]);
    if (!["ambiguous", "unsupported_expression", "invalid_decimal", "chain_conflict"].includes(String(v.reason))) fail();
  } else if (v.state === "exact") {
    exact(v, ["schemaVersion", "state", "action", "decimal", "unit", "statementIndex"]);
    if (v.action !== "buy" || typeof v.decimal !== "string" || v.decimal.length > 100
      || !/^(0|[1-9][0-9]*)(?:\.[0-9]*[1-9])?$/.test(v.decimal) || !/[1-9]/.test(v.decimal)
      || !["SOL", "ETH", "USD", "USDC"].includes(String(v.unit))
      || !Number.isSafeInteger(v.statementIndex) || Number(v.statementIndex) < 0) fail();
  } else fail();
  return structuredClone(v) as unknown as DeterministicBehaviorRuleAmountInstruction;
}
function amountFrom(instruction: DeterministicBehaviorRuleAmountInstruction | null, policy: PrivateBuyAmountPolicy | null): PrivateSignalPlan["amount"] {
  try {
    if (instruction?.state === "exact" && instruction.unit === "SOL") return { ...parsePrivateSolAmount(instruction.decimal), source: "rule", statementIndex: instruction.statementIndex };
    if (instruction?.state === "absent" && policy) return { ...parsePrivateSolAmount(policy.amountSol), source: "setup_default", statementIndex: null };
  } catch { /* Explicit unrepresentable amount stays held; never fall back. */ }
  return null;
}
/** A v2 buy of any size but 10000 (a share or a multiple) whose size quote was not found (privateJudgmentQuoteFound). A 10000 buy is the
 * base whatever it quotes, so its quote is recorded, never required. A buy above the most per buy is held by the cap check, never lowered. */
function quoteMissing(decision: PrivateOuterDecision, sizeQuoteFound: boolean): boolean {
  return decision.version === 2 && decision.action === "buy" && (decision.sizeBps ?? 10000) !== 10000 && !sizeQuoteFound;
}
/** Plan v2 amount precedence (O1): an exact SOL amount in the owner's text, else the strategy's size of the base (10000 without a quote; any
 * other size's quote must have been found). The base is the setup per-buy amount with `amountBase: "per_buy"` (3a-2), else the recorded
 * per-trade cap (a 3a-1 plan). Null when neither applies, the quote was not found, there is no base, or the size is below one lamport or above
 * u64 (held, never clamped or substituted). */
function amountFromV2(instruction: DeterministicBehaviorRuleAmountInstruction | null, spendCaps: PrivateSignalPlanSpendCaps | null,
  policy: PrivateBuyAmountPolicy | null, amountBase: "per_buy" | undefined, decision: PrivateOuterDecision, sizeQuoteFound: boolean): PrivateSignalPlan["amount"] {
  try {
    if (instruction?.state === "exact" && instruction.unit === "SOL") return { ...parsePrivateSolAmount(instruction.decimal), source: "rule", statementIndex: instruction.statementIndex };
    if (instruction?.state === "absent" && spendCaps && decision.version === 2 && decision.action === "buy" && decision.sizeBps !== undefined
      && !quoteMissing(decision, sizeQuoteFound)) {
      const base = amountBase === "per_buy" ? policy ? parsePrivateSolAmount(policy.amountSol).amountBaseUnits : null : spendCaps.perTradeLamports;
      if (base === null) return null;
      const lamports = privateJudgmentAmountLamports(base, decision.sizeBps);
      const amount = parsePrivateSolAmount(privateJudgmentLamportsSol(lamports));
      if (amount.amountBaseUnits !== lamports) return null;
      return { ...amount, source: "model", statementIndex: null, sizeBps: decision.sizeBps };
    }
  } catch { /* Explicit unrepresentable amount stays held; never fall back. */ }
  return null;
}
/** L3 plan v3 amount precedence (design 2.5): an exact SOL amount in the owner's text, else the size code resolved from the confirmed readings
 * (`sizeBps`, recorded) of the setup per-buy amount. Null when neither applies, there is no base, or the size is below one lamport or above
 * u64 (held, never clamped or substituted). */
function amountFromV3(instruction: DeterministicBehaviorRuleAmountInstruction | null, spendCaps: PrivateSignalPlanSpendCaps | null,
  policy: PrivateBuyAmountPolicy | null, decision: PrivateOuterDecision, sizeBps: number | null): PrivateSignalPlan["amount"] {
  try {
    if (instruction?.state === "exact" && instruction.unit === "SOL") return { ...parsePrivateSolAmount(instruction.decimal), source: "rule", statementIndex: instruction.statementIndex };
    if (instruction?.state === "absent" && spendCaps && decision.version === 3 && decision.action === "buy" && sizeBps !== null && policy) {
      const lamports = privateJudgmentAmountLamports(parsePrivateSolAmount(policy.amountSol).amountBaseUnits, sizeBps);
      const amount = parsePrivateSolAmount(privateJudgmentLamportsSol(lamports));
      if (amount.amountBaseUnits !== lamports) return null;
      return { ...amount, source: "model", statementIndex: null, sizeBps };
    }
  } catch { /* Explicit unrepresentable amount stays held; never fall back. */ }
  return null;
}
function outcome(plan: Omit<PrivateSignalPlan, "digest" | "state" | "reason">, decision: PrivateOuterDecision): Pick<PrivateSignalPlan, "state" | "reason"> {
  if (plan.runtime.mode === "paused" || plan.runtime.lifecycle !== "idle") return { state: "held", reason: "runtime_disallowed" };
  if (decision.action === "hold" || decision.action === "skip") return { state: "not_applicable", reason: decision.action === "hold" ? "decision_hold" : "decision_skip" };
  if (decision.action === "sell") return { state: "held", reason: "position_authority_missing" };
  if (plan.version === 2) return outcomeV2(plan, decision);
  if (plan.version === 3) return outcomeV3(plan);
  if (plan.amountInstruction?.state === "unsupported") return { state: "held", reason: "amount_instruction_unsupported" };
  if (plan.amountInstruction?.state === "exact" && plan.amountInstruction.unit !== "SOL") return { state: "held", reason: "amount_unit_unsupported" };
  if (plan.snapshot === "bounded_hold") return { state: "held", reason: "snapshot_unrepresentable" };
  if (!plan.rule) return { state: "held", reason: plan.amountInstruction ? "rules_unavailable" : "compiler_unsupported" };
  if (!plan.policy) return { state: "held", reason: "setup_policy_missing" };
  if (!plan.amount) return { state: "held", reason: "amount_invalid" };
  if (plan.risks?.maxTradeNativeBaseUnits !== null && plan.risks?.maxTradeNativeBaseUnits !== undefined
    && BigInt(plan.amount.amountBaseUnits) > BigInt(plan.risks.maxTradeNativeBaseUnits)) return { state: "held", reason: "native_cap_exceeded" };
  if (!plan.evidence.length || plan.evidence.some((item) => !Number.isFinite(Date.parse(item.staleAt)) || plan.assessedAt >= Date.parse(item.staleAt)))
    return { state: "held", reason: "evidence_stale" };
  return { state: "resolved", reason: null };
}
/** Plan v2 after the runtime, hold, skip and sell checks: the bounded snapshot first (review F3: its fallback drops the caps, so it never
 * reads as caps_required), the caps, then the rule and policy checks, an unfound size quote on the strategy-share path (an exact rule
 * amount still wins), the amount, the cap against the recorded per-trade cap (never risks.maxTradeNativeBaseUnits), the evidence, and last
 * the recorded execution switch. */
function outcomeV2(plan: Omit<PrivateSignalPlan, "digest" | "state" | "reason">, decision: PrivateOuterDecision): Pick<PrivateSignalPlan, "state" | "reason"> {
  if (plan.snapshot === "bounded_hold") return { state: "held", reason: "snapshot_unrepresentable" };
  if (!plan.spendCaps) return { state: "held", reason: "caps_required" };
  if (plan.amountInstruction?.state === "unsupported") return { state: "held", reason: "amount_instruction_unsupported" };
  if (plan.amountInstruction?.state === "exact" && plan.amountInstruction.unit !== "SOL") return { state: "held", reason: "amount_unit_unsupported" };
  if (!plan.rule) return { state: "held", reason: plan.amountInstruction ? "rules_unavailable" : "compiler_unsupported" };
  if (!plan.policy) return { state: "held", reason: "setup_policy_missing" };
  if (plan.amountInstruction?.state === "absent" && quoteMissing(decision, plan.judgment?.sizeQuoteFound === true)) return { state: "held", reason: "size_unquoted" };
  if (!plan.amount) return { state: "held", reason: "amount_invalid" };
  if (BigInt(plan.amount.amountBaseUnits) > BigInt(plan.spendCaps.perTradeLamports)) return { state: "held", reason: "native_cap_exceeded" };
  if (!plan.evidence.length || plan.evidence.some((item) => !Number.isFinite(Date.parse(item.staleAt)) || plan.assessedAt >= Date.parse(item.staleAt)))
    return { state: "held", reason: "evidence_stale" };
  if (plan.judgment?.executing !== true) return { state: "held", reason: "judgment_not_executing" };
  return { state: "resolved", reason: null };
}
/** L3 plan v3 after the runtime, hold, skip and sell checks: as plan v2 without the quote check (a v3 size is never quoted): the bounded
 * snapshot, the caps, the rule and policy checks, the amount, the recorded per-trade cap (never lowered, D-20261128-02), the evidence and last
 * the recorded execution switch. */
function outcomeV3(plan: Omit<PrivateSignalPlan, "digest" | "state" | "reason">): Pick<PrivateSignalPlan, "state" | "reason"> {
  if (plan.snapshot === "bounded_hold") return { state: "held", reason: "snapshot_unrepresentable" };
  if (!plan.spendCaps) return { state: "held", reason: "caps_required" };
  if (plan.amountInstruction?.state === "unsupported") return { state: "held", reason: "amount_instruction_unsupported" };
  if (plan.amountInstruction?.state === "exact" && plan.amountInstruction.unit !== "SOL") return { state: "held", reason: "amount_unit_unsupported" };
  if (!plan.rule) return { state: "held", reason: plan.amountInstruction ? "rules_unavailable" : "compiler_unsupported" };
  if (!plan.policy) return { state: "held", reason: "setup_policy_missing" };
  if (!plan.amount) return { state: "held", reason: "amount_invalid" };
  if (BigInt(plan.amount.amountBaseUnits) > BigInt(plan.spendCaps.perTradeLamports)) return { state: "held", reason: "native_cap_exceeded" };
  if (!plan.evidence.length || plan.evidence.some((item) => !Number.isFinite(Date.parse(item.staleAt)) || plan.assessedAt >= Date.parse(item.staleAt)))
    return { state: "held", reason: "evidence_stale" };
  if (plan.judgment?.executing !== true) return { state: "held", reason: "judgment_not_executing" };
  return { state: "resolved", reason: null };
}
const LAMPORTS = /^(?:0|[1-9][0-9]{0,19})$/;
function spendCapsOf(value: unknown, start: PrivateSignalStart): PrivateSignalPlanSpendCaps | null {
  if (value === null) return null;
  exact(value, ["revision", "perTradeLamports", "dailyLamports"]);
  if (value.revision !== start.spendLimitsRevision || !positive(value.revision)
    || typeof value.perTradeLamports !== "string" || !LAMPORTS.test(value.perTradeLamports) || BigInt(value.perTradeLamports) <= 0n
    || typeof value.dailyLamports !== "string" || !LAMPORTS.test(value.dailyLamports) || BigInt(value.dailyLamports) <= 0n
    || BigInt(value.perTradeLamports) >= 1n << 64n || BigInt(value.dailyLamports) >= 1n << 64n) fail();
  return { revision: value.revision as number, perTradeLamports: value.perTradeLamports, dailyLamports: value.dailyLamports };
}
export function buildPrivateSignalPlan(input: PrivateSignalPlanInput): PrivateSignalPlan {
  const bound = context(input); const runtime = parseAgentState(input.runtime);
  if (runtime.agentId !== input.receipt.agentId || runtime.version !== input.start.runtimeVersion) fail("runtime_conflict");
  if (!isTimestamp(input.nowMs) || !Number.isFinite(new Date(input.nowMs).getTime())) fail("invalid_context");
  const { head, revision } = input.rules;
  if (head.localProfileId !== bound.scope.localProfileId || head.agentId !== bound.scope.agentId || head.chain !== "solana"
    || head.revisionId !== input.start.ruleRevisionId || !revision || revision.revisionId !== head.revisionId
    || revision.revision !== head.revision || revision.chain !== "solana"
    || revision.source.sourceDigest !== input.admission.sourceDigest || revision.rulesDigest !== input.admission.rulesDigest
    || revision.compiledDigest !== input.admission.compiledDigest) fail("revision_conflict");
  const policy = input.policy === null ? null : parsePrivateBuyAmountPolicy(input.policy, { localProfileId: bound.scope.localProfileId, agentId: bound.scope.agentId });
  if ((policy?.digest ?? null) !== input.start.sizingPolicyDigest) fail("policy_conflict");
  if (policy && policy.updatedAt > input.nowMs) fail("invalid_context");
  // 1.2.0 only adds the explicit approval record; 1.1.0 plans keep working (their approval stays required).
  const supported = BEHAVIOR_RULE_EXECUTABLE_COMPILER_VERSIONS.includes(revision.compilerVersion) && revision.compiled.amountInstruction !== undefined;
  const amountInstruction = supported ? instruction(revision.compiled.amountInstruction) : null;
  const executionPolicy = supported && head.state === "compiled"
    ? deriveBehaviorRuleExecutionPolicy(revision, privateRuleExecutionOptions(input.judgmentEntries === true, input.dataFeatures)) : null;
  const binding = executionPolicy ? toBehaviorRuleExecutionBinding(executionPolicy) : null;
  const v2 = input.start.planVersion === 2;
  const v3 = input.start.planVersion === 3;
  const judged = v2 || v3;
  const spendCaps = judged ? input.spendCaps ?? null : null;
  if (!judged && input.spendCaps !== undefined) fail("invalid_context");
  if (spendCaps && spendCapsOf(spendCaps, input.start) === null) fail("invalid_context");
  // Owner correction of 28 Nov 2026: the decision's size quote and whether it occurs in the saved strategy, recorded for the parse (v2 only).
  const sizeQuote = input.decision.version === 2 && input.decision.action === "buy" ? input.decision.sizeQuote ?? null : null;
  const sizeQuoteFound = sizeQuote !== null && input.decision.version === 2 && input.decision.sizeBps !== undefined
    && privateJudgmentQuoteFound(revision, sizeQuote, input.decision.sizeBps);
  // L3 plan v3: the size code resolves from the revision's own confirmed readings (design 2.5): a cited id must be a confirmed condition size
  // of this revision; null is the confirmed always size, else 10000. Anything else refuses the build; it never picks a size.
  let judgmentV3: PrivateSignalPlanJudgmentV3 | undefined;
  if (v3) {
    const readings = privateRevisionReadings(revision);
    const decision = input.decision;
    if (!readings || revision.compilerVersion !== BEHAVIOR_RULE_READINGS_COMPILER_VERSION) fail("revision_conflict");
    if (decision.version !== 3) fail("invalid_context");
    const buy = decision.action === "buy";
    const cited = buy ? decision.sizeRuleId ?? null : null;
    const size = buy ? privateReadingsBuySize(revision, cited) : null;
    if (buy && size === null) fail("invalid_context");
    judgmentV3 = { executing: input.judgmentExecution === true, sizeRuleId: cited, baseRuleId: size?.baseRuleId ?? null, sizeBps: size?.sizeBps ?? null,
      readingsDigest: privateReadingsDigest(readings), amountBase: "per_buy" };
  }
  const amount = v3 ? amountFromV3(amountInstruction, spendCaps, policy, input.decision, judgmentV3?.sizeBps ?? null)
    : v2 ? amountFromV2(amountInstruction, spendCaps, policy, "per_buy", input.decision, sizeQuoteFound) : amountFrom(amountInstruction, policy);
  const base: Omit<PrivateSignalPlan, "digest" | "state" | "reason"> = {
    version: v3 ? 3 : v2 ? 2 : 1, planId: bound.planId, jobId: input.jobId, scope: bound.scope, asset: bound.asset,
    eventId: input.receipt.signal.eventId, eventDigest: input.receipt.signal.eventDigest, receiptDigest: bound.receiptDigest, admissionDigest: bound.admissionDigest,
    runtimeVersion: runtime.version, runtime: { mode: runtime.mode, lifecycle: runtime.lifecycle }, snapshot: "complete", assessedAt: input.nowMs, amount, slippageBps: policy?.slippageBps ?? null, policy,
    rule: binding ? { revisionId: binding.revisionId, compilerVersion: binding.compilerVersion, sourceDigest: binding.sourceDigest,
      rulesDigest: binding.rulesDigest, compiledDigest: binding.compiledDigest, executionPolicyDigest: binding.executionPolicyDigest } : null,
    amountInstruction, risks: executionPolicy && binding ? { maxTradeNativeBaseUnits: cap(executionPolicy.sizing.maxTradeNative),
      maxTradeUsd: executionPolicy.sizing.maxTradeUsd, maxPositionPct: executionPolicy.sizing.maxPositionPct,
      maxConcurrentPositions: executionPolicy.sizing.maxConcurrentPositions, maxTradesPerHour: executionPolicy.sizing.maxTradesPerHour,
      dailyDrawdownPausePct: revision.rules.risk.dailyDrawdownPausePct ?? null, ...executionPolicy.approval,
      ...(executionPolicy.sizing.maxTradesPerDay === undefined ? {} : { maxTradesPerDay: executionPolicy.sizing.maxTradesPerDay }),
      ...(executionPolicy.sizing.maxBuysPerToken === undefined ? {} : { maxBuysPerToken: executionPolicy.sizing.maxBuysPerToken }) } : null,
    exit: binding?.exitSnapshot ?? null, evidence: structuredClone(input.admission.evidence),
    unavailableGates: [...PRIVATE_SIGNAL_PLAN_UNAVAILABLE_GATES], execution: "unavailable", armed: false,
    // Delivery 3a-2: executing only under the execution switch or seam; the base is always the setup per-buy amount.
    ...(v2 ? { spendCaps, judgment: { executing: input.judgmentExecution === true, sizeQuote, sizeQuoteFound, amountBase: "per_buy" as const } } : {}),
    // L3: the execution switch or seam recorded as for v2 (with every switch off no 1.7.0 head reaches the builder at all).
    ...(v3 && judgmentV3 ? { spendCaps, judgment: judgmentV3 } : {}),
  };
  let body = { ...base, ...outcome(base, input.decision) };
  if (Buffer.byteLength(JSON.stringify({ ...body, digest: `sha256:${"0".repeat(64)}` }), "utf8") > MAX_PRIVATE_SIGNAL_PLAN_BYTES) {
    const bounded = { ...base, snapshot: "bounded_hold" as const, amount: null, amountInstruction: null, risks: null, exit: null,
      ...(judged ? { spendCaps: null } : {}) };
    body = { ...bounded, ...outcome(bounded, input.decision) };
  }
  return parsePrivateSignalPlan({ ...body, digest: hash("balchemy.private-signal-plan.v1", body) }, input);
}
export function parsePrivateSignalPlan(value: unknown, input: PrivateSignalPlanContext): PrivateSignalPlan {
  const bound = context(input);
  json(value);
  const v2 = input.start.planVersion === 2;
  const v3 = input.start.planVersion === 3;
  const judged = v2 || v3;
  exact(value, ["version", "planId", "jobId", "scope", "eventId", "eventDigest", "receiptDigest", "admissionDigest", "runtimeVersion", "runtime", "snapshot", "asset", "assessedAt",
    "state", "reason", "amount", "slippageBps", "policy", "rule", "amountInstruction", "risks", "exit", "evidence", "unavailableGates", "execution", "armed", "digest",
    ...(judged ? ["spendCaps", "judgment"] : [])]);
  if (value.version !== (v3 ? 3 : v2 ? 2 : 1) || value.planId !== bound.planId || value.jobId !== input.jobId || canonical(value.scope) !== canonical(bound.scope)
    || canonical(value.asset) !== canonical(bound.asset) || value.eventId !== input.receipt.signal.eventId || value.eventDigest !== input.receipt.signal.eventDigest
    || value.receiptDigest !== bound.receiptDigest || value.admissionDigest !== bound.admissionDigest || value.runtimeVersion !== input.start.runtimeVersion
    || !isTimestamp(value.assessedAt) || !Number.isFinite(new Date(value.assessedAt).getTime())
    || value.execution !== "unavailable" || value.armed !== false
    || canonical(value.unavailableGates) !== canonical(PRIVATE_SIGNAL_PLAN_UNAVAILABLE_GATES)
    || canonical(value.evidence) !== canonical(input.admission.evidence)) fail();
  exact(value.runtime, ["mode", "lifecycle"]);
  // Historical plans carry shadow/paused; plans decided after S8a may carry a live mode. Neither authorizes execution.
  if (!RUNNER_AGENT_MODES.includes(value.runtime.mode as RunnerAgentMode) || !["idle", "stopped"].includes(String(value.runtime.lifecycle))
    || !["complete", "bounded_hold"].includes(String(value.snapshot))) fail();
  const policy = value.policy === null ? null : parsePrivateBuyAmountPolicy(value.policy, { localProfileId: bound.scope.localProfileId, agentId: bound.scope.agentId });
  if ((policy?.digest ?? null) !== input.start.sizingPolicyDigest || value.slippageBps !== (policy?.slippageBps ?? null)
    || policy && policy.updatedAt > value.assessedAt) fail();
  const amountInstruction = instruction(value.amountInstruction);
  // Plan v2: the recorded caps and execution switch (true parses: 3a-2 writes it; the outcome, not a live switch, decides).
  const spendCaps = judged ? spendCapsOf(value.spendCaps, input.start) : null;
  let sizeQuoteFound = false; let amountBase: "per_buy" | undefined;
  if (v2) {
    // Delivery 3a-2: the optional `amountBase` (only "per_buy"); a 3a-1 plan has none and keeps its per-trade-cap base.
    const based = !!value.judgment && typeof value.judgment === "object" && Object.hasOwn(value.judgment, "amountBase");
    exact(value.judgment, ["executing", "sizeQuote", "sizeQuoteFound", ...(based ? ["amountBase"] : [])]);
    const expectedQuote = input.decision.version === 2 && input.decision.action === "buy" ? input.decision.sizeQuote ?? null : null;
    if (typeof value.judgment.executing !== "boolean" || value.judgment.sizeQuote !== expectedQuote || typeof value.judgment.sizeQuoteFound !== "boolean"
      || (expectedQuote === null && value.judgment.sizeQuoteFound !== false) || (based && value.judgment.amountBase !== "per_buy")) fail();
    sizeQuoteFound = value.judgment.sizeQuoteFound === true;
    amountBase = based ? "per_buy" : undefined;
  }
  // L3 plan v3: the judgment record, checked against the stored decision and the closed size sets (see the header).
  let sizeBpsV3: number | null = null;
  if (v3) {
    exact(value.judgment, ["executing", "sizeRuleId", "baseRuleId", "sizeBps", "readingsDigest", "amountBase"]);
    const judgment = value.judgment;
    const buy = input.decision.version === 3 && input.decision.action === "buy";
    const expectedRule = input.decision.version === 3 && buy ? input.decision.sizeRuleId ?? null : null;
    const reading = (size: unknown): boolean => (BEHAVIOR_RULE_READING_SIZE_BPS as readonly unknown[]).includes(size);
    if (typeof judgment.executing !== "boolean" || judgment.sizeRuleId !== expectedRule || judgment.amountBase !== "per_buy"
      || !digest(judgment.readingsDigest) || (judgment.baseRuleId !== null && !isPrivateReadingRuleId(judgment.baseRuleId))
      || (buy ? !(judgment.sizeRuleId !== null ? judgment.baseRuleId === null && reading(judgment.sizeBps)
        : judgment.baseRuleId !== null ? reading(judgment.sizeBps) : judgment.sizeBps === 10000)
        : judgment.sizeBps !== null || judgment.baseRuleId !== null)) fail();
    sizeBpsV3 = judgment.sizeBps as number | null;
  }
  if (judged && value.amount !== null) {
    const model = value.amount && typeof value.amount === "object" && (value.amount as Record<string, unknown>).source === "model";
    exact(value.amount, ["amountSol", "amountBaseUnits", "source", "statementIndex", ...(model ? ["sizeBps"] : [])]);
    const amount = parsePrivateSolAmount(value.amount.amountSol);
    if (amount.amountSol !== value.amount.amountSol || amount.amountBaseUnits !== value.amount.amountBaseUnits
      || (value.amount.source !== "rule" && value.amount.source !== "model") || (model && !isPrivateJudgmentSizeBpsV2(value.amount.sizeBps))
      || (v3 && model && value.amount.sizeBps !== sizeBpsV3)) fail();
  } else if (value.amount !== null) {
    exact(value.amount, ["amountSol", "amountBaseUnits", "source", "statementIndex"]);
    const amount = parsePrivateSolAmount(value.amount.amountSol);
    if (amount.amountSol !== value.amount.amountSol || amount.amountBaseUnits !== value.amount.amountBaseUnits) fail();
    if (value.amount.source === "rule") {
      if (amountInstruction?.state !== "exact" || amountInstruction.unit !== "SOL" || amountInstruction.decimal !== amount.amountSol
        || value.amount.statementIndex !== amountInstruction.statementIndex) fail();
    } else if (value.amount.source !== "setup_default" || amountInstruction?.state !== "absent" || !policy
      || amount.amountSol !== policy.amountSol || value.amount.statementIndex !== null) fail();
  }
  if (value.snapshot === "bounded_hold") {
    if (value.amount !== null || value.amountInstruction !== null || value.risks !== null || value.exit !== null || spendCaps !== null) fail();
  } else if (canonical(value.amount) !== canonical(v3 ? amountFromV3(amountInstruction, spendCaps, policy, input.decision, sizeBpsV3)
    : v2 ? amountFromV2(amountInstruction, spendCaps, policy, amountBase, input.decision, sizeQuoteFound)
      : amountFrom(amountInstruction, policy))) fail();
  if (value.rule !== null) {
    exact(value.rule, ["revisionId", "compilerVersion", "sourceDigest", "rulesDigest", "compiledDigest", "executionPolicyDigest"]);
    if (value.rule.revisionId !== input.admission.revisionId || value.rule.sourceDigest !== input.admission.sourceDigest
      || value.rule.rulesDigest !== input.admission.rulesDigest || value.rule.compiledDigest !== input.admission.compiledDigest
      || typeof value.rule.compilerVersion !== "string" || !BEHAVIOR_RULE_EXECUTABLE_COMPILER_VERSIONS.includes(value.rule.compilerVersion) || !digest(value.rule.executionPolicyDigest) || value.snapshot === "complete" && !amountInstruction
      // L3: a plan v3 binds a compiler 1.7.0 revision only.
      || (v3 && value.rule.compilerVersion !== BEHAVIOR_RULE_READINGS_COMPILER_VERSION)) fail();
  }
  if (value.snapshot === "complete" && ((value.rule === null) !== (value.risks === null) || (value.rule === null) !== (value.exit === null))) fail();
  if (value.risks !== null) {
    const present = value.risks && typeof value.risks === "object" ? OPTIONAL_RISK_KEYS.filter((key) => Object.hasOwn(value.risks as object, key)) : [];
    exact(value.risks, [...RISK_KEYS, ...present]);
    const risk = value.risks;
    if (present.some((key) => !positive(risk[key]))) fail();
    if (risk.maxTradeNativeBaseUnits !== null && (typeof risk.maxTradeNativeBaseUnits !== "string" || !/^(0|[1-9][0-9]{0,319})$/.test(risk.maxTradeNativeBaseUnits))) fail();
    if (![risk.maxTradeUsd, risk.maxTradesPerHour, risk.dailyDrawdownPausePct, risk.requireApprovalAboveUsd].every(nullableNumber)
      || !finite(risk.maxPositionPct, Number.EPSILON) || risk.maxPositionPct > 100 || !positive(risk.maxConcurrentPositions)
      || risk.maxTradesPerHour !== null && !positive(risk.maxTradesPerHour)
      || risk.dailyDrawdownPausePct !== null && !finite(risk.dailyDrawdownPausePct, Number.EPSILON)
      || typeof risk.confirmBeforeTrade !== "boolean" || typeof risk.requireApprovalForNewTokens !== "boolean") fail();
    if (!value.exit || typeof value.exit !== "object") fail();
    exact(value.exit, ["stopLossBps", "takeProfitLevels", ...("trailingActivateBps" in (value.exit as object) ? ["trailingActivateBps"] : []),
      ...("trailingStopBps" in (value.exit as object) ? ["trailingStopBps"] : [])]);
    const exit = value.exit;
    if (!positive(exit.stopLossBps) || exit.stopLossBps > 10000 || !Array.isArray(exit.takeProfitLevels) || exit.takeProfitLevels.length > 16) fail();
    let previous = 0; let total = 0;
    for (const level of exit.takeProfitLevels) { exact(level, ["triggerBps", "sellBps"]);
      if (!positive(level.triggerBps) || level.triggerBps > 100000 || level.triggerBps <= previous || !positive(level.sellBps) || level.sellBps > 10000) fail();
      previous = level.triggerBps; total += level.sellBps; if (total > 10000) fail(); }
    if ((exit.trailingActivateBps === undefined) !== (exit.trailingStopBps === undefined)
      || exit.trailingActivateBps !== undefined && (!positive(exit.trailingActivateBps) || !positive(exit.trailingStopBps) || Number(exit.trailingStopBps) > 10000
        || Number(exit.trailingActivateBps) > 100000 || Number(exit.trailingStopBps) >= Number(exit.trailingActivateBps))) fail();
  }
  if (!["resolved", "held", "not_applicable"].includes(String(value.state))
    || value.reason !== null && !PRIVATE_SIGNAL_PLAN_REASONS.includes(value.reason as PrivateSignalPlanReason)) fail();
  const { digest: supplied, ...body } = value;
  if (!digest(supplied) || supplied !== hash("balchemy.private-signal-plan.v1", body)) fail();
  const expected = outcome(body as unknown as Omit<PrivateSignalPlan, "digest" | "state" | "reason">, input.decision);
  if (value.state !== expected.state || value.reason !== expected.reason) fail();
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > MAX_PRIVATE_SIGNAL_PLAN_BYTES) fail();
  return freeze(structuredClone(value) as unknown as PrivateSignalPlan);
}
