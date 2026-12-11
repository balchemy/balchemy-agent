/** K1b runner enforcement of the typed rule grammar (agent-rules compiler 1.3.0, owner decision of 19 Nov 2026; the token safety fields
 * of compiler 1.4.0, data phase 0b). Pure: the callers supply facts and ledgers, and every unknown fact refuses (fail closed). Nothing
 * here grants execution authority.
 *
 * Features this runner enforces and therefore declares (`supportedFeatures`; a revision using any other typed feature is not
 * executable here and holds):
 * - entry_filters.v1: typed entry conditions, evaluated by the shared engine (preCheckEntryRules) over facts keyed by
 *   entryConditionFactKey, before the model is asked (private-outer-decision.ts). Facts: liquidity_usd, market_cap_usd,
 *   volume_1h_usd and volume_24h_usd from the exact research report's candidate (when Balchemy reported them), and
 *   top<N>_holders_pct for N <= 20 from two RPC sources in agreement (private-holder-share.ts). Data phase 0a (PLAN-VERI-FAZ0 §2):
 *   buy_tax_pct and sell_tax_pct from the caller's RPC fact records (private-token-facts.ts), each used only while fresh (its TTL, no
 *   future timestamp); token_age_minutes only for a
 *   launchpad signal of an allow-listed source (PRIVATE_LAUNCH_AGE_SOURCE_IDS: its observedAt is the token's creation), recomputed at
 *   every evaluation and again at the build choke point (privateEntryAgeRefusal). Data phase 0c (PLAN-VERI-FAZ0 §5.3): holder_count
 *   and any other age come from the exact reports' token facts (privateResearchHolderCount, privateResearchAgeMinutes), which exist only
 *   when the request asked for them (PRIVATE_RESEARCH_TOKEN_FACTS_ENABLED, shipped false); without them they are unknown, so such a
 *   filter holds every buy. The build choke point and the signature decide the age again from the same bound reports' facts (an
 *   allow-listed launchpad signal still decides it alone; audit finding 4 of phase 0c). A fact may be a
 *   [low, high] range (two sources a slot apart, or a lower bound): a condition decides only when both ends give the same outcome,
 *   otherwise it is unknown.
 * - entry_filters.v2 (data phase 0b, compiler 1.4.0): the token safety fields, from the same RPC fact records at the prefilter.
 *   mint_authority_revoked and freeze_authority_revoked are flags (1 revoked, 0 active; a revoked authority never goes stale, an active
 *   one after 60 s); bonding_curve_pct is the pump.fun curve's progress (30 s TTL; two sources a slot apart give a range; any other token
 *   is unknown, so a curve filter holds its buy) and is decided again at the build choke point on a fresh read (privateEntryCurveRefusal)
 *   and once more just before the signature on a read made after the build exchange (privateSignEntryCurveRefusal); a record that went
 *   stale between judgements is re-read once (privateEntryCurveStale), never used stale.
 *   Declared only once that choke-point re-check and its specs passed; a revision using these fields needs v1 and v2.
 * - avoid.v1: never-buy mints, symbols (the report's symbol) and creators, at the prefilter and again at the build choke point. The
 *   creator is the pump.fun curve's creator read from chain, accepted only on the ed25519 curve (a wallet) and for 60 s
 *   (privateEntryCreator, owner decision T0-3); any other token, a zero or off-curve (PDA) creator or a failed read is unknown, so a
 *   creator list holds the buy. Data phase 0c, at the prefilter and the DCA add: a report's launch signer is the primary creator and the
 *   curve creator its cross-check (privateResearchEntryCreator), and at the build choke point over the decision's own bound reports.
 * - max_buys_per_token.v1: the buys of the token in the CURRENT holding (open or held positions of the mint plus buy attempts that
 *   have no position yet and are not proven not landed), at the build choke point. When every position of the mint is closed the
 *   count starts again, like the DCA cap.
 * - max_trades_per_day.v1: buy and sell attempts the runner signed in the last 24 hours (every journal attempt except one proven not
 *   landed), at the build choke point; exits are never limited. A journal that evicted an attempt of the last day answers unknown.
 * - dca.v1 (K1b, 19 Nov 2026): DCA adds of a held token (private-dca.ts, private-dca-store.ts, private-dca-worker.ts,
 *   private-dca-build.ts), declared once its runner proofs passed. PRIVATE_DCA_ENABLED is derived from this list, so the two never
 *   diverge; without dca.v1 a revision with `dca` has no execution policy here and holds. */
import { BehaviorRuleEngine, coachBehaviorRuleCompilation, DEFAULT_BEHAVIOR_RULES, entryConditionFactKey, isTypedEntryCondition,
  type BehaviorRuleCompilation, type BehaviorRuleExecutionFeature, type BehaviorRuleExecutionOptions, type BehaviorRuleRevision,
  type BehaviorRules, type TypedEntryCondition } from "@balchemyai/agent-rules";
import type { PrivateResearchMarketFacts, PrivateResearchTokenFacts } from "./private-research-evidence.js";
import type { PrivateHolderShares } from "./private-holder-share.js";
import { PRIVATE_ENTRY_FACT_FUTURE_SKEW_MS, privateEntryFactAge, privateHolderWalletsCountOfKey, type PrivateEntryCreatorFact,
  type PrivateEntryFactRecord } from "./private-token-facts.js";
import type { PrivatePosition } from "./private-positions.js";
import { PRIVATE_SUBMISSION_DAY_MS, type PrivateSubmissionAttempt } from "./private-submission-journal.js";
import { PRIVATE_JUDGMENT_CAPABILITIES, privateJudgmentReadingsOn,
  type PrivateJudgmentCapabilities } from "./private-judgment.js";

export const PRIVATE_RULE_SUPPORTED_FEATURES: readonly BehaviorRuleExecutionFeature[] = Object.freeze([
  "entry_filters.v1", "entry_filters.v2", "avoid.v1", "max_buys_per_token.v1", "max_trades_per_day.v1", "dca.v1"]);
/** Delivery 3a-1: the options with `judgment.v1` declared exactly when `judgmentEntries` is true. Only the prefilter and the plan builder
 * take the test seam; every executing caller takes PRIVATE_RULE_LIVE_EXECUTION_OPTIONS (the execution switch), so a judgment head is
 * never armable or executable in 3a-1. A judgment head met by a build without the feature (a downgrade) fails closed as rules_invalid before any AI budget is spent. */
export function privateRuleExecutionOptions(judgmentEntries: boolean, dataFeatures: readonly BehaviorRuleExecutionFeature[] = []): BehaviorRuleExecutionOptions {
  const base: readonly BehaviorRuleExecutionFeature[] = judgmentEntries
    ? Object.freeze([...PRIVATE_RULE_SUPPORTED_FEATURES, "judgment.v1" as const]) : PRIVATE_RULE_SUPPORTED_FEATURES;
  // `dataFeatures`: the data track DW test seam (review F3, the brain service's `dataFeatures` option, never set by the host) and
  // `readings.v1` (privateRuleLiveExecutionOptions, the brain's v3 decision path). Empty, the options are the base list itself.
  return Object.freeze({ supportedFeatures: dataFeatures.length === 0 ? base : Object.freeze([...base, ...dataFeatures.filter((item) => !base.includes(item))]) });
}
const READINGS_FEATURES: readonly BehaviorRuleExecutionFeature[] = Object.freeze(["readings.v1"]);
/** Flip blocker of D0-06 (a): the options of every executing path for a capability set. `judgment.v1` with the execution switch, and
 * `readings.v1` only with the execution switch together with the readings switch (privateJudgmentReadingsOn: readings with entries, as
 * the brain's decision path declares it), so a compiler 1.7.0 head is armable and executable exactly when it can also be decided. Every
 * switch off: privateRuleExecutionOptions(false), the same bytes as before. */
export function privateRuleLiveExecutionOptions(capabilities: Readonly<PrivateJudgmentCapabilities>): BehaviorRuleExecutionOptions {
  const execution = capabilities.execution === true;
  return privateRuleExecutionOptions(execution, execution && privateJudgmentReadingsOn(capabilities) ? READINGS_FEATURES : []);
}
/** The options of the descriptive intent preview for a capability set: `judgment.v1` with the entries switch, and `readings.v1` with the
 * entries switch together with the readings switch (privateJudgmentReadingsOn, as the brain's decision path declares it), so the preview
 * of a compiler 1.7.0 head derives a policy exactly when the head can be decided. Every switch off: privateRuleExecutionOptions(false). */
export function privateRuleIntentPreviewOptions(capabilities: Readonly<PrivateJudgmentCapabilities>): BehaviorRuleExecutionOptions {
  return privateRuleExecutionOptions(capabilities.entries === true, privateJudgmentReadingsOn(capabilities) ? READINGS_FEATURES : []);
}
/** The entries-switch options of one non-executing reader only: the descriptive intent preview (with every switch off the
 * bytes are unchanged). The setup guide's approval flag, the authority watermark's approval mode and every executing path take
 * PRIVATE_RULE_LIVE_EXECUTION_OPTIONS below. */
export const PRIVATE_RULE_EXECUTION_OPTIONS: BehaviorRuleExecutionOptions = privateRuleIntentPreviewOptions(PRIVATE_JUDGMENT_CAPABILITIES);
/** Delivery 3a-1 (audit F1): the options of every executing path (arming, DCA adds, the exit re-bind and the live entry facts). Derived
 * from the execution switch, never from the entries switch, so a watch-only build (entries on, execution off) still derives no execution
 * policy for a judgment head: it is never armed, never re-bound onto, and its live facts read not executable (rules_unavailable).
 * The readings switch adds `readings.v1` with it (privateRuleLiveExecutionOptions). */
export const PRIVATE_RULE_LIVE_EXECUTION_OPTIONS: BehaviorRuleExecutionOptions = privateRuleLiveExecutionOptions(PRIVATE_JUDGMENT_CAPABILITIES);
/** K1b DCA: true exactly when this runner declares dca.v1 (it executes DCA adds); the cockpit reads this instead of its own copy. */
export const PRIVATE_DCA_ENABLED: boolean = PRIVATE_RULE_SUPPORTED_FEATURES.includes("dca.v1");

/** A fact known only within bounds: two sources a slot apart, or a lower bound (finite ends, low <= high). */
export interface PrivateEntryFactRange { readonly low: number; readonly high: number }
/** Typed entry facts keyed by entryConditionFactKey; null (or absent) is unknown and never passes a filter. */
export type PrivateEntryFacts = Readonly<Record<string, number | null | PrivateEntryFactRange>>;
const MARKET_FIELDS: Readonly<Record<string, keyof PrivateResearchMarketFacts>> = Object.freeze({
  liquidity_usd: "liquidityUsd", market_cap_usd: "marketCapUsd", volume_1h_usd: "volumeUsd1h", volume_24h_usd: "volumeUsd24h" });
/** The fact keys a runner RPC record may fill (data phase 0a): only these, never a market or holder-share key. */
export const PRIVATE_RPC_ENTRY_FACT_KEYS: readonly string[] = Object.freeze(["mint_authority_revoked", "freeze_authority_revoked",
  "buy_tax_pct", "sell_tax_pct", "bonding_curve_pct"]);
/** The RPC facts that may be a range (a continuous value two sources read a slot apart). Data track DF1: the holder wallets' SOL keys
 * (`top<N>_holders_avg_sol`) are range-capable too, through privateHolderWalletsCountOfKey. */
const RANGE_FACT_KEYS: readonly string[] = Object.freeze(["bonding_curve_pct"]);
function rangeCapable(key: string): boolean { return RANGE_FACT_KEYS.includes(key) || privateHolderWalletsCountOfKey(key) !== undefined; }
/** Data track DF1: whether `key` is a holder-wallets fact key (`top<N>_holders_avg_sol`, N in 1..15). A wallet record is read by the
 * caller (private-holder-wallets.ts), only when this key is the sole missing fact (privateTypedEntryDeferred). */
export function isPrivateHolderWalletsFactKey(key: string): boolean { return privateHolderWalletsCountOfKey(key) !== undefined; }
/** Data track DW: `rpc_gateway_only` is the gateway's single answer without the witness (holder wallets, version 2; labelled not
 * independently verified). It is usable for the wallet keys ONLY and never satisfies a witnessed fact (the curve, tax, authority, creator). */
const RPC_FACT_SOURCES: readonly string[] = Object.freeze(["rpc_dual", "rpc_gateway_witness", "rpc_gateway_only", "rpc_owner"]);
const GATEWAY_ONLY_SOURCE = "rpc_gateway_only";
function rpcSourceUsable(source: string, key: string | null): boolean {
  return RPC_FACT_SOURCES.includes(source) && (source !== GATEWAY_ONLY_SOURCE || (key !== null && privateHolderWalletsCountOfKey(key) !== undefined));
}
const MINUTE_MS = 60_000;
const engine = new BehaviorRuleEngine();

export function privateTypedEntryConditions(rules: BehaviorRules): TypedEntryCondition[] {
  return (rules.entry?.conditions ?? []).filter(isTypedEntryCondition);
}
/** Data track DF1: the N of every holder-wallets SOL filter (the wallet read is made only when a rule needs it), ascending. A clause with
 * no N is 10 in the grammar, so topHolderCount is always set by a compiled rule; an unset or invalid one is left out (that key stays
 * unknown). */
export function privateHolderWalletsCounts(rules: BehaviorRules): number[] {
  return [...new Set(privateTypedEntryConditions(rules).filter((item) => item.field === "top_holders_avg_sol")
    .map((item) => item.topHolderCount ?? 0).filter((count) => privateHolderWalletsCountOfKey(`top${count}_holders_avg_sol`) !== undefined))].sort((a, b) => a - b);
}
/** The N of every top_holders_pct filter (the RPC read is made only when a rule needs it). */
export function privateTopHolderCounts(rules: BehaviorRules): number[] {
  return [...new Set(privateTypedEntryConditions(rules).filter((item) => item.field === "top_holders_pct")
    .map((item) => item.topHolderCount ?? 0))].sort((a, b) => a - b);
}
function isRange(value: unknown): value is PrivateEntryFactRange {
  if (!value || typeof value !== "object") return false;
  const { low, high } = value as { low?: unknown; high?: unknown };
  return typeof low === "number" && typeof high === "number" && Number.isFinite(low) && Number.isFinite(high) && low <= high;
}
/** The one usable value of an RPC fact key at `nowMs`: exactly one record of the key, from an RPC source, fresh by its TTL
 * (privateEntryFactAge: never stale once a revoked authority, 60 s for tax and an active authority, 30 s for the curve; no future
 * timestamp) and carrying a value or (curve only) a range; anything else, a second record of the key included, is unknown. */
function recordFact(records: readonly PrivateEntryFactRecord[], key: string, nowMs: number): number | PrivateEntryFactRange | null {
  const found = records.filter((item) => item.key === key);
  if (found.length !== 1) return null;
  const record = found[0]!;
  if (!rpcSourceUsable(record.source, key) || record.unknown !== undefined || privateEntryFactAge(record, nowMs) !== "fresh") return null;
  if (typeof record.value === "number") return Number.isFinite(record.value) && record.range === undefined ? record.value : null;
  if (record.value !== null || !rangeCapable(key) || !isRange(record.range)) return null;
  return record.range.low === record.range.high ? record.range.low : Object.freeze({ low: record.range.low, high: record.range.high });
}
/** The runner's own facts besides the reports and holder shares (data phase 0a). Absent: those facts are unknown. */
export interface PrivateEntryFactInputs {
  /** The evaluation's clock (ms); every record's TTL and the launchpad age are measured against it. */
  readonly nowMs: number;
  /** RPC fact records (private-token-facts.ts privateTokenFacts), read once per job and re-checked for freshness here. */
  readonly records?: readonly PrivateEntryFactRecord[];
  /** A launchpad signal's observedAt (the launch's block time, PLAN-VERI-FAZ0 P2); set only from privateLaunchObservedAtMs (an
   * allow-listed launchpad source). */
  readonly launchpadObservedAtMs?: number;
  /** Data phase 0c: the token facts of each exact report (ExactAssetEvidence.tokenFacts; undefined for a report without them), in the
   * reports' order. They fill holder_count and, when no launchpad origin is set, token_age_minutes (privateResearchAgeMinutes). */
  readonly research?: readonly (PrivateResearchTokenFacts | undefined)[];
}
/** The grammar's token age ceiling (10 years in minutes): the finite upper end of a DexScreener lower bound (§2.4). */
export const PRIVATE_TOKEN_AGE_MAX_MINUTES = 5_256_000;
/** A DexScreener pair this much older than the launch event is a conflict (relaunch or wrong match, §2.5). */
export const PRIVATE_RESEARCH_AGE_CONFLICT_MS = 120_000;
/** Whether any report carries the backend's age conflict marker (`conflicts: ["launch_age"]`, audit finding 8 of phase 0c). */
function researchAgeConflict(research: readonly (PrivateResearchTokenFacts | undefined)[] | undefined): boolean {
  return (research ?? []).some((item) => item?.conflicts?.includes("launch_age") === true);
}
type Agreed = { readonly kind: "none" } | { readonly kind: "value"; readonly value: number } | { readonly kind: "conflict" };
/** The one time (ms) the reports that carry it agree on: none, one value, or a conflict (two different values or an unparsable one). */
function agreedTime(values: readonly (string | undefined)[]): Agreed {
  const times = new Set<number>();
  for (const item of values) {
    if (item === undefined) continue;
    const time = Date.parse(item);
    if (!Number.isFinite(time)) return { kind: "conflict" };
    times.add(time);
  }
  if (times.size === 0) return { kind: "none" };
  return times.size === 1 ? { kind: "value", value: [...times][0]! } : { kind: "conflict" };
}
/** Data phase 0c token age from the reports (§1, §2.4, §2.5): the launch event's time (exact, floor((now - launchedAt) / 60 s)), else the
 * earliest DexScreener pair (a lower bound: [floor((now - earliestAt) / 60 s), 10 years], which can prove "older than" and never
 * "younger than"). Unknown when the reports disagree, a time is in the future, or the pair is more than 120 s older than the launch. */
export function privateResearchAgeMinutes(research: readonly (PrivateResearchTokenFacts | undefined)[] | undefined, nowMs: number):
  number | PrivateEntryFactRange | null {
  if (!research?.length || !Number.isFinite(nowMs) || researchAgeConflict(research)) return null;
  const launch = agreedTime(research.map((item) => item?.launch?.launchedAt));
  const pair = agreedTime(research.map((item) => item?.pairCreated?.earliestAt));
  if (launch.kind === "conflict" || pair.kind === "conflict") return null;
  if (launch.kind === "value") {
    if (pair.kind === "value" && pair.value < launch.value - PRIVATE_RESEARCH_AGE_CONFLICT_MS) return null;
    return launch.value > nowMs ? null : Math.floor((nowMs - launch.value) / MINUTE_MS);
  }
  if (pair.kind !== "value" || pair.value > nowMs) return null;
  const low = Math.floor((nowMs - pair.value) / MINUTE_MS);
  return low > PRIVATE_TOKEN_AGE_MAX_MINUTES ? null : Object.freeze({ low, high: PRIVATE_TOKEN_AGE_MAX_MINUTES });
}
/** Data phase 0c holder_count (Jupiter Tokens v2 via Balchemy, §2.3): every report that carries it must agree and be fresh at `nowMs`
 * (its own observedAt + 300 s, no more than 30 s ahead of the clock); otherwise, or with none, unknown. */
export function privateResearchHolderCount(research: readonly (PrivateResearchTokenFacts | undefined)[] | undefined, nowMs: number): number | null {
  const present = (research ?? []).map((item) => item?.holderCount).filter((item): item is NonNullable<PrivateResearchTokenFacts["holderCount"]> => item !== undefined);
  if (present.length === 0 || new Set(present.map((item) => item.value)).size !== 1) return null;
  const fresh = present.every((item) => privateEntryFactAge({ key: "holder_count", value: item.value, observedAtMs: Date.parse(item.observedAt) }, nowMs) === "fresh");
  return fresh && Number.isSafeInteger(present[0]!.value) ? present[0]!.value : null;
}
/** The launchpad signal sources whose observedAt is the token's creation (the launch's block time): pump.fun only today, whose live
 * decoder emits LaunchObserved for create and create_v2 alone. The id is the catalog sourceId of launchpad "pumpfun" (backend
 * local-agent-launchpad-catalog.ts launchpadSourceId: `src_` + the first 24 hex of SHA256(JSON(["balchemy.local-agent.launchpad.source.v1",
 * "pumpfun"]))). A launchpad added to the catalog stays out of this list until its observedAt is proven to be the creation: its age is
 * unknown (an age rule holds). */
export const PRIVATE_LAUNCH_AGE_SOURCE_IDS: readonly string[] = Object.freeze(["src_f48169c051566b62aef021a5"]);
/** A signal's origin as its receipt carries it (the prefilter's signal source, the job's receipt signal). */
export interface PrivateSignalOrigin { readonly platform: string; readonly sourceId: string; readonly observedAt: string }
/** The launch time (ms) a token age is counted from: the observedAt of a launchpad signal from an allow-listed source, else undefined
 * (the age is unknown). */
export function privateLaunchObservedAtMs(signal: PrivateSignalOrigin | undefined): number | undefined {
  if (!signal || signal.platform !== "launchpad" || !PRIVATE_LAUNCH_AGE_SOURCE_IDS.includes(signal.sourceId)) return undefined;
  const observedAt = Date.parse(signal.observedAt);
  return Number.isFinite(observedAt) ? observedAt : undefined;
}
/** One fact object for every typed key the rules use. Market numbers come from each exact report that carried them; two reports
 * that disagree make the fact unknown. Holder shares come from the caller's two-source read. Token facts come from the caller's RPC
 * records (PrivateEntryFactInputs), the token age of a launchpad signal is floor((now - observedAt) / 60 s). Unsupported fields stay
 * unknown. */
export function privateEntryFacts(rules: BehaviorRules, markets: readonly (PrivateResearchMarketFacts | undefined)[],
  holders: PrivateHolderShares, inputs?: PrivateEntryFactInputs): PrivateEntryFacts {
  const facts: Record<string, number | null | PrivateEntryFactRange> = {};
  for (const condition of privateTypedEntryConditions(rules)) {
    const key = entryConditionFactKey(condition);
    if (Object.hasOwn(facts, key)) continue;
    const market = MARKET_FIELDS[condition.field];
    if (market) {
      const values = [...new Set(markets.map((item) => item?.[market]).filter((item): item is number => typeof item === "number" && Number.isFinite(item)))];
      facts[key] = values.length === 1 ? values[0]! : null;
    } else if (condition.field === "top_holders_pct") {
      const value = holders[key]; facts[key] = typeof value === "number" && Number.isFinite(value) ? value : null;
    } else if (key === "token_age_minutes") {
      // An allow-listed launchpad signal's own launch time decides; only without it do the reports' facts (data phase 0c).
      facts[key] = inputs?.launchpadObservedAtMs !== undefined ? launchpadAgeMinutes(inputs) : privateResearchAgeMinutes(inputs?.research, inputs?.nowMs ?? Number.NaN);
    } else if (key === "holder_count") {
      facts[key] = privateResearchHolderCount(inputs?.research, inputs?.nowMs ?? Number.NaN);
    } else if (inputs && (PRIVATE_RPC_ENTRY_FACT_KEYS.includes(key) || isPrivateHolderWalletsFactKey(key))) {
      facts[key] = recordFact(inputs.records ?? [], key, inputs.nowMs);
    } else facts[key] = null;
  }
  return Object.freeze(facts);
}
function launchpadAgeMinutes(inputs: PrivateEntryFactInputs | undefined): number | null {
  const observedAt = inputs?.launchpadObservedAtMs; const nowMs = inputs?.nowMs;
  if (typeof observedAt !== "number" || typeof nowMs !== "number" || !Number.isFinite(observedAt) || !Number.isFinite(nowMs) || observedAt > nowMs) return null;
  return Math.floor((nowMs - observedAt) / MINUTE_MS);
}
/** The typed facts merged into one legacy fact record (chain, risk verdict); unknown facts and ranges are left out (the engine reads
 * absent as unknown). */
export function privateWithEntryFacts(fact: Record<string, unknown>, facts: PrivateEntryFacts): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...fact };
  for (const [key, value] of Object.entries(facts)) if (typeof value === "number" && Number.isFinite(value)) merged[key] = value;
  return merged;
}
export type PrivateTypedEntryOutcome = "pass" | "unknown" | "fail";
/** One typed filter against one fact: an exact number as the shared engine evaluates it; a range at both ends, deciding only when
 * the two outcomes agree (otherwise unknown); anything else unknown. */
function typedConditionOutcome(condition: TypedEntryCondition, value: number | null | PrivateEntryFactRange | undefined): PrivateTypedEntryOutcome {
  if (typeof value === "number" || value === null || value === undefined) return engine.evaluateTypedEntryCondition(condition, value);
  if (!isRange(value)) return "unknown";
  const low = engine.evaluateTypedEntryCondition(condition, value.low);
  return low === engine.evaluateTypedEntryCondition(condition, value.high) ? low : "unknown";
}
/** Typed filters only, against one fact record: unknown before fail, as the engine reports them. */
export function privateTypedEntryOutcome(rules: BehaviorRules, facts: PrivateEntryFacts): PrivateTypedEntryOutcome {
  const outcomes = privateTypedEntryConditions(rules).map((condition) => typedConditionOutcome(condition, facts[entryConditionFactKey(condition)]));
  return outcomes.includes("unknown") ? "unknown" : outcomes.includes("fail") ? "fail" : "pass";
}
/** 0.13.0 pre-research check (D-20261205-01 (2)): true only when a typed filter definitely fails on `facts`; an unknown fact never counts
 * (privateTypedEntryOutcome ranks unknown above fail, so it cannot answer this). It may only hold a signal, never pass one. */
export function privateTypedEntryFails(rules: BehaviorRules, facts: PrivateEntryFacts): boolean {
  return privateTypedEntryConditions(rules).some((condition) => typedConditionOutcome(condition, facts[entryConditionFactKey(condition)]) === "fail");
}
/** Data track DF1 cost guard: true only when the typed filters did not settle the buy and only the `deferredKeys` facts (the wallet keys)
 * are missing: no typed condition fails, at least one is unknown, and every unknown condition's key is in `deferredKeys`. A token that
 * already fails another filter, or whose other fact is unknown, never earns the extra wallet read. Pure; the caller reads once and
 * evaluates again (privateTypedEntryOutcome). Today's outcome lets unknown outrank fail, so it cannot answer this. */
export function privateTypedEntryDeferred(rules: BehaviorRules, facts: PrivateEntryFacts, deferredKeys: readonly string[]): boolean {
  let unknown = false;
  for (const condition of privateTypedEntryConditions(rules)) {
    const key = entryConditionFactKey(condition);
    const result = typedConditionOutcome(condition, facts[key]);
    if (result === "fail") return false;
    if (result === "unknown") { if (!deferredKeys.includes(key)) return false; unknown = true; }
  }
  return unknown;
}
/** The rules with their typed conditions removed: the legacy re-check after privateTypedEntryOutcome passed (PLAN-VERI-FAZ0 P16). The
 * typed filters are already decided there, a range included, so the engine's legacy check (which reads only exact numbers) must not
 * judge them a second time. With exact numbers the result is the old one (spec-proved). */
export function privateUntypedEntryRules(rules: BehaviorRules): BehaviorRules {
  return { ...rules, entry: { ...rules.entry, conditions: rules.entry.conditions.filter((condition) => !isTypedEntryCondition(condition)) } };
}

/** How long a chain-read creator may be used (an interim floor pending the owner's T0-3 choice: the curve creator can be changed by
 * set_creator and pump-fees, so it is not fixed for a job). */
export const PRIVATE_ENTRY_CREATOR_TTL_MS = 60_000;
/** The creator fact a never-buy creator list is checked against, or null (unknown, the list holds the buy). Accepted only from an
 * RPC read of the pump.fun curve, without an unknown reason, fresh (60 s, no future timestamp beyond the skew) and ON the ed25519
 * curve: T0-3 found the curve's creator is the fee recipient, and an off-curve one (holder-rewards or fee-sharing PDA) is not the
 * launcher. This only ever holds more buys than any of the T0-3 options (a, b, c) would. */
export function privateEntryCreator(fact: PrivateEntryCreatorFact | undefined, nowMs: number): string | null {
  if (!fact || fact.unknown !== undefined || typeof fact.value !== "string" || fact.onCurve !== true || !rpcSourceUsable(fact.source, null)) return null;
  if (!Number.isFinite(fact.observedAtMs) || !Number.isFinite(nowMs) || fact.observedAtMs - nowMs > PRIVATE_ENTRY_FACT_FUTURE_SKEW_MS
    || nowMs - fact.observedAtMs > PRIVATE_ENTRY_CREATOR_TTL_MS) return null;
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(fact.value) && fact.value !== "11111111111111111111111111111111" ? fact.value : null;
}
/** Data phase 0c creator (owner decision T0-3, D4, §2.5): the launch event's signer from the reports' token facts is the primary source
 * (a wallet on the ed25519 curve, checked when the report was read; immutable, so no TTL beyond the report's own freshness); the chain-read
 * curve creator is the cross-check. Two reports naming different signers, a launch age conflict (the pair more than 120 s older than the
 * launch, which voids the launch) or a usable curve creator (privateEntryCreator: a fresh wallet) that differs from the signer is unknown.
 * An off-curve, stale or unread curve creator does not veto the signer. Without a launch signer this is privateEntryCreator (phase 0a),
 * except when a report carries the backend's age conflict marker (it dropped the launch and its signer): unknown, the same result as a
 * conflict the runner detects itself (audit finding 8). */
export function privateResearchEntryCreator(research: readonly (PrivateResearchTokenFacts | undefined)[] | undefined,
  curve: PrivateEntryCreatorFact | undefined, nowMs: number): string | null {
  if (researchAgeConflict(research)) return null;
  const chain = privateEntryCreator(curve, nowMs);
  const signers = new Set((research ?? []).map((item) => item?.launch?.creator).filter((item): item is string => typeof item === "string"));
  if (signers.size === 0) return chain;
  if (signers.size > 1) return null;
  const launch = agreedTime((research ?? []).map((item) => item?.launch?.launchedAt));
  const pair = agreedTime((research ?? []).map((item) => item?.pairCreated?.earliestAt));
  if (launch.kind !== "value" || pair.kind === "conflict" || (pair.kind === "value" && pair.value < launch.value - PRIVATE_RESEARCH_AGE_CONFLICT_MS)) return null;
  const signer = [...signers][0]!;
  return chain === null || chain === signer ? signer : null;
}
/** Data phase 0c: whether the candidate report should ask for token facts (`includeTokenFacts`) for these rules: a holder_count filter, a
 * token age filter without an allow-listed launchpad origin (privateLaunchObservedAtMs; a DCA add has none) or a never-buy creator list.
 * The caller sends the key only while PRIVATE_RESEARCH_TOKEN_FACTS_ENABLED (shipped false) or its test seam is on. */
export function privateResearchTokenFactsWanted(rules: BehaviorRules, signal: PrivateSignalOrigin | undefined): boolean {
  const keys = new Set(privateTypedEntryConditions(rules).map((condition) => entryConditionFactKey(condition)));
  return keys.has("holder_count") || (keys.has("token_age_minutes") && privateLaunchObservedAtMs(signal) === undefined)
    || (rules.avoid?.creators.length ?? 0) > 0;
}
/** Data phase 0c (audit finding 3): whether the rules have a holder_count filter (the DCA refresh keeps that fact fresh). */
export function privateResearchHolderCountWanted(rules: BehaviorRules): boolean {
  return privateTypedEntryConditions(rules).some((condition) => entryConditionFactKey(condition) === "holder_count");
}

export interface PrivateAvoidFacts { mint: string; symbol: string | null; creator: string | null }
export type PrivateAvoidOutcome = "pass" | "listed" | "unknown";
/** The never-buy lists: a listed mint, symbol or creator refuses; a configured list kind whose fact is missing is unknown. */
export function privateAvoidOutcome(rules: BehaviorRules, facts: PrivateAvoidFacts): PrivateAvoidOutcome {
  const avoid = rules.avoid;
  if (!avoid) return "pass";
  const result = engine.preCheckAvoid(rules, facts);
  if (result.allowed) return "pass";
  // Both refuse; the distinction only names the reason (the engine's fixed missing-fact texts).
  return /^Token (mint|symbol|creator) fact is (missing|unknown)$/.test(result.reason ?? "") ? "unknown" : "listed";
}

/** Buys of `mint` in the current holding: open or held positions of the mint, plus buy attempts of it that opened no position yet
 * and are not proven not landed (a completed, pending, disputed or owner-closed attempt counts). Null when no position ledger exists. */
export function privateTokenBuyCount(positions: readonly PrivatePosition[] | null, attempts: readonly PrivateSubmissionAttempt[], mint: string): number | null {
  if (!positions) return null;
  const opened = new Set(positions.map((item) => item.entry.reservationId));
  const holding = positions.filter((item) => item.tokenMint === mint && item.state !== "closed").length;
  const pending = attempts.filter((item) => item.swap.direction === "buy" && item.swap.outputMint === mint && !opened.has(item.reservationId)
    && item.state !== "failed_onchain" && item.state !== "expired_not_landed").length;
  return holding + pending;
}
/** The owner's "max N positions at a time" (risk.maxConcurrentPositions, only when the owner's rules state it: privateStatedMaxPositions),
 * enforced at the shared entry gate of every new buy (signal buys and DCA adds): the distinct mints the agent holds or is buying. A
 * mint counts once it has a non-closed position (open or held) or a buy attempt that opened no position yet and is not settled
 * without one: proven not landed (failed_onchain, expired_not_landed) or closed out by the owner (closed_by_owner never opens a
 * position). `outside` lists buy reservations that never become a managed
 * position (evicted closed positions, pre-enable buys, buys the owner took off management): they never count. */
export function privateHeldMints(positions: readonly PrivatePosition[], attempts: readonly PrivateSubmissionAttempt[], outside: ReadonlySet<string>): ReadonlySet<string> {
  const mints = new Set(positions.filter((item) => item.state !== "closed").map((item) => item.tokenMint));
  const opened = new Set(positions.map((item) => item.entry.reservationId));
  for (const item of attempts) {
    if (item.swap.direction !== "buy" || opened.has(item.reservationId) || outside.has(item.reservationId)) continue;
    if (item.state === "failed_onchain" || item.state === "expired_not_landed" || item.state === "closed_by_owner") continue;
    mints.add(item.swap.outputMint);
  }
  return mints;
}
/** The owner's max positions of one revision: N when the owner's rules state "max N positions at a time", `"none"` when they never
 * state one (no limit, owner decision of 21 Nov 2026). */
export type PrivateMaxPositions = number | "none";
/** Whether the owner's rules of `revision` state a max positions at a time, without recompiling or changing it. The compiled rules always
 * carry risk.maxConcurrentPositions (the agent-rules default of 3 when no clause set it), so the value alone cannot tell. The rule coach
 * replays the revision's own compiler version over its exact statements and lists `max_positions` as missing exactly when no accepted
 * clause stated it (the same "State how many positions may be open" hint the owner saw before confirming). Unstated also needs the
 * untouched default of the runner's trusted baseline (a natural-language source onto the default rules); anything else keeps the
 * compiled N. A structured source states every field (the coach counts it stated). Null when it cannot be told (the gate refuses
 * `max_positions_unknown`, fail closed). */
export function privateStatedMaxPositions(revision: BehaviorRuleRevision): PrivateMaxPositions | null {
  try {
    return privateCompilationMaxPositions({ compilerVersion: revision.compilerVersion, status: revision.compilationStatus, chain: revision.chain,
      source: revision.source, rules: revision.rules, rulesDigest: revision.rulesDigest, compiled: revision.compiled,
      compiledDigest: revision.compiledDigest, diagnostics: revision.diagnostics });
  } catch { return null; }
}
/** privateStatedMaxPositions of a compilation not yet confirmed (the setup card's summary of what the rules will do). */
export function privateCompilationMaxPositions(compilation: BehaviorRuleCompilation): PrivateMaxPositions | null {
  try {
    const max = compilation.rules.risk.maxConcurrentPositions;
    if (typeof max !== "number" || !Number.isSafeInteger(max) || max < 1) return null;
    if (!coachBehaviorRuleCompilation(compilation).missing.includes("max_positions")) return max;
    if (compilation.source.kind !== "natural_language") return max;
    const base = compilation.source.compilationContext.baseRules.risk.maxConcurrentPositions;
    return base === DEFAULT_BEHAVIOR_RULES.risk?.maxConcurrentPositions && max === base ? "none" : max;
  } catch { return null; }
}
/** A buy of a mint not already held is refused once `max` mints are held (`max_positions:<N>`, so the owner text can say "max N positions
 * reached"); a buy of a held mint (a DCA add, a second signal buy of the same token) never adds to the count. `"none"` (the owner's rules
 * never stated a limit) passes without reading the held mints. Unknown held mints (null, undefined or a throw of `readHeld`) or an
 * unknown limit refuse (`max_positions_unknown`, fail closed). */
export function privateMaxPositionsRefusal(readHeld: () => ReadonlySet<string> | null | undefined, mint: string,
  max: PrivateMaxPositions | null | undefined): string | null {
  if (max === "none") return null;
  if (typeof max !== "number" || !Number.isSafeInteger(max) || max < 1) return "max_positions_unknown";
  let held: ReadonlySet<string> | null | undefined;
  try { held = readHeld(); } catch { held = undefined; }
  if (!held) return "max_positions_unknown";
  return held.has(mint) || held.size < max ? null : `max_positions:${max}`;
}
/** The never-buy lists of one buy (signal buy at the build choke point, DCA add on its evidence): a listed mint, symbol or creator
 * refuses `rule_avoid_listed`; a missing fact refuses and names it (`rule_fact_unknown:symbol` when a symbol list exists and no single
 * symbol is known, else `rule_fact_unknown:creator`). */
export function privateAvoidRefusal(rules: BehaviorRules, facts: PrivateAvoidFacts): "rule_avoid_listed" | "rule_fact_unknown:symbol" | "rule_fact_unknown:creator" | null {
  const avoid = privateAvoidOutcome(rules, facts);
  if (avoid === "listed") return "rule_avoid_listed";
  if (avoid === "unknown") return (rules.avoid?.symbols.length ?? 0) > 0 && !facts.symbol ? "rule_fact_unknown:symbol" : "rule_fact_unknown:creator";
  return null;
}
/** Attempts signed in the rolling 24 hours before `nowMs` (buys and sells; only one proven not landed is left out), or null when the
 * journal evicted an attempt of that window (the count would be short). */
export function privateDailyTradeCount(attempts: readonly PrivateSubmissionAttempt[], evictedRecentAt: number | null, nowMs: number): number | null {
  if (!Number.isFinite(nowMs)) return null;
  const since = nowMs - PRIVATE_SUBMISSION_DAY_MS;
  if (evictedRecentAt !== null && evictedRecentAt > since) return null;
  return attempts.filter((item) => item.createdAt > since && item.createdAt <= nowMs && item.state !== "expired_not_landed").length;
}

/** The build choke point's re-check of the token age (the prefilter decided it when the decision started; the buy may be signed minutes
 * later, inside the 300 s signal window): every token_age_minutes filter against floor((now - observedAt) / 60 s) of an allow-listed
 * launchpad signal (privateLaunchObservedAtMs). Unknown (any other signal, a missing, invalid or future observedAt) refuses
 * `rule_fact_unknown:token_age`, a failed filter `rule_entry_failed:token_age`; no age filter is null. The age and the bonding curve
 * progress (privateEntryCurveRefusal) are decided again at the choke point (audit F1, data phase 0b); the other typed facts are decided
 * once, at the prefilter. Data phase 0c (audit finding 4): without an allow-listed launchpad origin the age comes from `research`, the
 * token facts of the decision's own bound reports (privateResearchAgeMinutes, the prefilter's rule), so a buy the prefilter passed on a
 * report's launch or pair time is decided on the same facts here; absent or unknown facts refuse as before. */
export function privateEntryAgeRefusal(rules: BehaviorRules, signal: PrivateSignalOrigin | undefined, nowMs: number,
  research?: readonly (PrivateResearchTokenFacts | undefined)[]): "rule_fact_unknown:token_age" | "rule_entry_failed:token_age" | null {
  const conditions = privateTypedEntryConditions(rules).filter((condition) => entryConditionFactKey(condition) === "token_age_minutes");
  if (conditions.length === 0) return null;
  const observedAt = privateLaunchObservedAtMs(signal);
  const age = observedAt !== undefined ? launchpadAgeMinutes({ nowMs, launchpadObservedAtMs: observedAt }) : privateResearchAgeMinutes(research, nowMs);
  const outcomes = conditions.map((condition) => typedConditionOutcome(condition, age));
  return outcomes.includes("unknown") ? "rule_fact_unknown:token_age" : outcomes.includes("fail") ? "rule_entry_failed:token_age" : null;
}
/** Data phase 0b: the build choke point's re-check of the bonding curve progress (it moves with every trade, so the prefilter's read is
 * not enough). `records` are the choke point's own fresh curve read (readPrivateEntryCurve, made once per build before the first check);
 * every bonding_curve_pct filter is evaluated against them at `nowMs` exactly as at the prefilter: one RPC record, its 30 s TTL counted
 * from the read (no future timestamp), a [low, high] range deciding only when both ends agree. Unknown (no read, a failed read, a token
 * that is not on a pump.fun curve, sources that differ, a range across the bound, a stale record) refuses `rule_fact_unknown:bonding_curve`,
 * a failed filter `rule_entry_failed:bonding_curve`; no curve filter is null. Audit F1 of phase 0b: the curve is decided once more
 * immediately before the signature, on a read made after the build exchange and the preflight (privateSignEntryCurveRefusal: the signal
 * buy's last-moment callback and the DCA add's expiry), so the value a buy is signed on is never older than its 30 s TTL. The mint and freeze
 * authorities and the token's tax stay prefilter-only facts: a revoked authority is permanent, and an active authority or a transfer fee
 * that changes between the prefilter and the build is an accepted residual (their 60 s TTL bounds the prefilter's own use). */
export function privateEntryCurveRefusal(rules: BehaviorRules, records: readonly PrivateEntryFactRecord[] | undefined, nowMs: number):
  "rule_fact_unknown:bonding_curve" | "rule_entry_failed:bonding_curve" | null {
  const conditions = privateTypedEntryConditions(rules).filter((condition) => entryConditionFactKey(condition) === "bonding_curve_pct");
  if (conditions.length === 0) return null;
  const value = Number.isFinite(nowMs) ? recordFact(records ?? [], "bonding_curve_pct", nowMs) : null;
  const outcomes = conditions.map((condition) => typedConditionOutcome(condition, value));
  return outcomes.includes("unknown") ? "rule_fact_unknown:bonding_curve" : outcomes.includes("fail") ? "rule_entry_failed:bonding_curve" : null;
}
/** Review L4 of the phase 0b curve fix: the re-read decision looks this far ahead of its own clock, so a record that turns 30 s old between
 * the decision and the judgement a few ms later (another clock read) is re-read instead of held as unknown. The judgement's TTL stays 30 s. */
export const PRIVATE_ENTRY_CURVE_REREAD_MARGIN_MS = 2_000;
/** Audit F2 of phase 0b: whether the one curve record of `records` was usable when read (an RPC source, a value or a range, no unknown
 * reason) and is now past its 30 s TTL less PRIVATE_ENTRY_CURVE_REREAD_MARGIN_MS (older than 28 s). Only then does a later judgement
 * re-read the curve (once, fresh, with the same reader) instead of holding the buy as unknown; a stale value is never used. No curve
 * record, two of them, a failed read or a future one: false (no re-read; the judgement decides them as before). */
export function privateEntryCurveStale(records: readonly PrivateEntryFactRecord[] | undefined, nowMs: number): boolean {
  const found = (records ?? []).filter((item) => item.key === "bonding_curve_pct");
  if (found.length !== 1 || !Number.isFinite(nowMs)) return false;
  const record = found[0]!;
  if (!rpcSourceUsable(record.source, record.key) || record.unknown !== undefined || (typeof record.value !== "number" && !isRange(record.range))) return false;
  if (privateEntryFactAge(record, nowMs) === "future") return false;
  return privateEntryFactAge(record, nowMs + PRIVATE_ENTRY_CURVE_REREAD_MARGIN_MS) === "stale";
}
/** `records` with every curve record replaced by the curve records of a fresh read (`curve`; none when the read gave none, so the curve
 * is unknown). The other facts are kept as read. */
export function privateWithFreshCurve(records: readonly PrivateEntryFactRecord[], curve: readonly PrivateEntryFactRecord[] | undefined):
  readonly PrivateEntryFactRecord[] {
  return Object.freeze([...records.filter((item) => item.key !== "bonding_curve_pct"), ...(curve ?? []).filter((item) => item.key === "bonding_curve_pct")]);
}
/** Audit F1 of phase 0b: the bonding curve once more in the last-moment callback, immediately before the one signature of a signal buy
 * (private-execution-intents.ts), beside privateSignEntryAgeRefusal. `curve` is the worker's own read made after the build exchange and
 * the preflight (the last await before the signature); absent (no read, a failed or cancelled read) is unknown. The confirmed revision
 * must be the one the plan names (else `rules_changed`); then privateEntryCurveRefusal at `nowMs`: a stale (> 30 s) or unknown curve
 * refuses `rule_fact_unknown:bonding_curve`, a failing one `rule_entry_failed:bonding_curve`; no curve filter is null. Synchronous. */
export function privateSignEntryCurveRefusal(confirmed: { head: { revisionId: string | null }; revision: { revisionId: string; rules: BehaviorRules } | null },
  planRevisionId: string | null | undefined, curve: readonly PrivateEntryFactRecord[] | undefined, nowMs: number): string | null {
  const { head, revision } = confirmed;
  if (!revision || typeof planRevisionId !== "string" || head.revisionId !== planRevisionId || revision.revisionId !== head.revisionId) return "rules_changed";
  return privateEntryCurveRefusal(revision.rules, curve, nowMs);
}
/** Follow-up L1: the token age once more in the submission's last-moment callback, immediately before the one signature of a signal
 * buy (private-execution-intents.ts; never exits, sells or DCA adds). After the build's last check come the build exchange (20 s),
 * the preflight reads and the hand-off to signing, so "age at most N minutes" alone could sign a token up to ~N+2 minutes old. The
 * confirmed revision must be the one the plan names (`planRevisionId`), else `rules_changed`; then privateEntryAgeRefusal over the
 * receipt's signal at `nowMs` (the worker's clock): unknown or failed refuses exactly as at the build, no age filter is null.
 * `research` (data phase 0c): the bound reports' token facts read at the build; the launch time never changes, so the age is counted
 * again from it at `nowMs` without another read. Synchronous: one rules read by the caller, no ledger, journal or network. */
export function privateSignEntryAgeRefusal(confirmed: { head: { revisionId: string | null }; revision: { revisionId: string; rules: BehaviorRules } | null },
  planRevisionId: string | null | undefined, signal: PrivateSignalOrigin, nowMs: number,
  research?: readonly (PrivateResearchTokenFacts | undefined)[]): string | null {
  const { head, revision } = confirmed;
  if (!revision || typeof planRevisionId !== "string" || head.revisionId !== planRevisionId || revision.revisionId !== head.revisionId) return "rules_changed";
  return privateEntryAgeRefusal(revision.rules, { platform: signal.platform, sourceId: signal.sourceId, observedAt: signal.observedAt }, nowMs, research);
}
/** Whether the build choke point has any typed rule of a signal buy to check (never-buy lists, a token age or bonding curve filter,
 * per-token buys, the daily trade count); the daemon's checkEntry reads no ledger without one. */
export function privateBuildEntryRulesApply(rules: BehaviorRules): boolean {
  return Boolean(rules.avoid) || rules.risk.maxBuysPerToken !== undefined || rules.risk.maxTradesPerDay !== undefined
    || privateTypedEntryConditions(rules).some((condition) => ["token_age_minutes", "bonding_curve_pct"].includes(entryConditionFactKey(condition)));
}

export const PRIVATE_ENTRY_RULE_REFUSALS = ["rule_avoid_listed", "rule_fact_unknown", "rule_entry_failed", "rule_token_buy_limit",
  "rule_daily_trade_limit"] as const;
export type PrivateEntryRuleRefusal = typeof PRIVATE_ENTRY_RULE_REFUSALS[number];
export interface PrivateEntryLimitFacts { avoid: PrivateAvoidFacts; buysOfToken: number | null; tradesInLastDay: number | null }
/** The build choke point's typed-rule check of one buy (exits never pass through here). */
export function privateEntryRuleRefusal(rules: BehaviorRules, facts: PrivateEntryLimitFacts): PrivateEntryRuleRefusal | null {
  const avoid = privateAvoidOutcome(rules, facts.avoid);
  if (avoid === "listed") return "rule_avoid_listed";
  if (avoid === "unknown") return "rule_fact_unknown";
  if (rules.risk.maxBuysPerToken !== undefined) {
    if (facts.buysOfToken === null) return "rule_fact_unknown";
    if (!engine.preCheckTokenBuyCount(rules, facts.buysOfToken).allowed) return "rule_token_buy_limit";
  }
  if (rules.risk.maxTradesPerDay !== undefined) {
    if (facts.tradesInLastDay === null) return "rule_fact_unknown";
    if (!engine.preCheckDailyTradeRate(rules, facts.tradesInLastDay).allowed) return "rule_daily_trade_limit";
  }
  return null;
}
/** The build choke point's typed rules of one signal buy (the daemon's checkEntry): the never-buy lists with the symbol the decision's own
 * reports carry (`symbol`, null when unknown) and the creator (`creator`, privateResearchEntryCreator over the bound reports' token facts
 * and a fresh curve read; absent or null is unknown), the token age at `nowMs` (privateEntryAgeRefusal over the job's receipt `signal`
 * and the bound reports' token facts `research`; absent is unknown), the bonding curve
 * progress at `nowMs` (privateEntryCurveRefusal over the choke point's own curve read `curve`; absent is unknown), the per-token buy
 * limit over the current holding and the rolling 24-hour trade count. */
export function privateBuildEntryRefusal(rules: BehaviorRules, facts: { mint: string; symbol: string | null; creator?: string | null;
  signal?: PrivateSignalOrigin; research?: readonly (PrivateResearchTokenFacts | undefined)[]; curve?: readonly PrivateEntryFactRecord[]; positions: readonly PrivatePosition[] | null;
  attempts: readonly PrivateSubmissionAttempt[]; evictedRecentAt: number | null; nowMs: number }): string | null {
  const avoid = { mint: facts.mint, symbol: facts.symbol, creator: facts.creator ?? null };
  const listed = privateAvoidRefusal(rules, avoid);
  if (listed) return listed;
  const age = privateEntryAgeRefusal(rules, facts.signal, facts.nowMs, facts.research);
  if (age) return age;
  const curve = privateEntryCurveRefusal(rules, facts.curve, facts.nowMs);
  if (curve) return curve;
  return privateEntryRuleRefusal(rules, { avoid,
    buysOfToken: rules.risk.maxBuysPerToken === undefined ? 0 : privateTokenBuyCount(facts.positions, facts.attempts, facts.mint),
    tradesInLastDay: rules.risk.maxTradesPerDay === undefined ? 0 : privateDailyTradeCount(facts.attempts, facts.evictedRecentAt, facts.nowMs) });
}
/** The facts a rule refusal may name (`rule_fact_unknown:<fact>`, `rule_entry_failed:<fact>`); any other suffix is never shown. */
const ENTRY_RULE_FACTS = ["symbol", "creator", "token_age", "bonding_curve"] as const;
type PrivateEntryRuleFact = typeof ENTRY_RULE_FACTS[number];
/** Owner text of each refusal (the decision's execution outcome: `runner decisions`, `runner status` and the cockpit feed; a refusal
 * before the signature records no trade, so `runner trades` never shows one). `fact` names the fact of a suffixed code. */
export function privateEntryRuleRefusalText(reason: PrivateEntryRuleRefusal, fact?: PrivateEntryRuleFact): string {
  switch (reason) {
    case "rule_avoid_listed": return "Not bought: the token is on your never-buy list.";
    case "rule_fact_unknown":
      if (fact === "symbol") return "Not bought: the token's symbol could not be confirmed, so your never-buy list holds the buy.";
      if (fact === "creator") return "Not bought: the token's creator could not be confirmed on chain (known only for pump.fun tokens whose curve names a wallet), so your never-buy list holds the buy.";
      if (fact === "token_age") return "Not bought: the token's age is unknown (known only for pump.fun launches), so your token age rule holds the buy.";
      if (fact === "bonding_curve") return "Not bought: the bonding curve progress is unknown (known only for pump.fun tokens), so your curve rule holds the buy.";
      return "Not bought: a fact one of your rules needs is unknown (for example your recent trades could not be counted), so the rule holds the buy.";
    case "rule_entry_failed":
      if (fact === "token_age") return "Not bought: the token's age did not meet your token age rule just before the buy.";
      if (fact === "bonding_curve") return "Not bought: the bonding curve progress no longer meets your rule.";
      return "Not bought: the token no longer passed one of your entry rules just before the buy (for example it became older than your token age limit).";
    case "rule_token_buy_limit": return "Not bought: your per-token buy limit is reached for this holding.";
    case "rule_daily_trade_limit": return "Not bought: your trades-per-day limit is reached for the last 24 hours.";
  }
}
/** Follow-up I2: the owner text of a recorded buy outcome carrying a typed-rule refusal, from the build choke point
 * (`build:local:<code>`) or the last-moment check before the signature (`submit:<code>`); a bare code too. Closed codes and facts only:
 * an unlisted fact suffix gets the code's general text and is never echoed; null for every other reason. */
export function privateEntryRuleReasonText(reason: string | null | undefined): string | null {
  const match = /^(?:build:local:|submit:)?(rule_[a-z_]+)(?::([a-z_]+))?$/.exec(reason ?? "");
  if (!match || !(PRIVATE_ENTRY_RULE_REFUSALS as readonly string[]).includes(match[1]!)) return null;
  const code = match[1] as PrivateEntryRuleRefusal; const fact = match[2];
  return fact !== undefined && (ENTRY_RULE_FACTS as readonly string[]).includes(fact) ? privateEntryRuleRefusalText(code, fact as PrivateEntryRuleFact)
    : privateEntryRuleRefusalText(code);
}
