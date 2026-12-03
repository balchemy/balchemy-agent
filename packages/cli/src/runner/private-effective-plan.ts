/** A2 T6 (plan A2 sections 2.4-2.6): the effective plan, a derived layer over the owner's confirmed rules and the wallet-signed guardrails.
 *
 * The compiled rules, the resolved signal plans and the DCA add records are never rewritten (the rule store replays the compiler on every
 * open, and every plan digest stays exactly the one the owner's evidence names). Instead every reader of a buy amount or a stop-loss
 * derives the effective value here, at the moment it applies it:
 * - buy amount: min(the plan's amount, the effective `maxTrade`). A lower amount is a new buy fact (the saved assessment was for the plan's
 *   amount), so the builders re-assess the effective facts (`privateEffectiveBuyPlan`; same plan digest, the lower amount).
 * - stop-loss, when the owner wrote one (`owner_clause`, `structured`): min(written, `maxStopLossBps`); when the owner never chose one
 *   (`base_default`: the compiler's 15 percent floor) or the compiled value is not usable: `maxStopLossBps`; when the source cannot be told
 *   (a coach replay failed or the revision is not the one read): min(compiled, `maxStopLossBps`), the tighter one.
 * - an open position: min(its exit snapshot's stop, the current `maxStopLossBps`) at every evaluation (`privateCappedExit`), so a tightened
 *   guardrail sells at the new value. An unreadable guardrails store never stops an exit: the snapshot alone then applies.
 * With no guardrails (legacy mode, `null`) every function here returns its input unchanged, so a legacy agent is byte for byte as before.
 * Pure: no I/O, no clock. */
import { coachBehaviorRuleCompilation, type BehaviorRuleExitSnapshot, type BehaviorRuleRevision, type BehaviorRules } from "@balchemyai/agent-rules";
import type { RunnerGuardrailsLimits } from "@balchemyai/agent-sdk";
import type { PrivateBuyPlanFacts } from "./private-signal-job.js";
import { parsePrivateSolAmount } from "./private-sizing.js";
import type { PrivateCapChoice } from "./private-spend-cap.js";

/** Where the compiled stop-loss came from (the rule coach's report). */
export type PrivateStopLossSource = "owner_clause" | "structured" | "base_default";

/** The verified guardrails an entry applies: the sealed latch's record version and its effective limits (the tighter of the signed and the
 * owner's local values), plus the SIGNED daily limit (Balchemy's gate requires a signed daily amount for a DCA add; a local tightening
 * cannot supply one). */
export interface PrivateEffectiveGuardrails { version: number; limits: RunnerGuardrailsLimits; signedDaily: RunnerGuardrailsLimits["daily"] }
/** What an entry reads per agent: `legacy` (no guardrails record ever governed: today's caps), `guardrails` (the sealed latch verifies),
 * or `refused` with the latch's own code (a latch whose record or block cannot be verified, or a recovery read not answered yet). */
export type PrivateGuardrailsEntryState = { mode: "legacy" } | { mode: "guardrails"; guardrails: PrivateEffectiveGuardrails }
  | { mode: "refused"; code: "guardrails_unsealed" | "guardrails_check_unavailable" };
/** The stop-loss guardrail an exit applies (the SEALED effective value only: an untagged local file edit can never start a sell), with the
 * stop-loss source of the revision the caller named (null: unknown or not asked). Null as a whole: no guardrails or unreadable (the exit
 * snapshot alone applies). */
export interface PrivateGuardrailStop { maxStopLossBps: number; source: PrivateStopLossSource | null }

/** The revision's stop-loss source, by replaying the rule coach over the revision's own compiler version and statements (the
 * privateStatedMaxPositions pattern). Null when it cannot be told (a replay that throws, an unknown answer): the caller takes the tighter. */
export function privateStopLossSource(revision: BehaviorRuleRevision): PrivateStopLossSource | null {
  try {
    const source = coachBehaviorRuleCompilation({ compilerVersion: revision.compilerVersion, status: revision.compilationStatus, chain: revision.chain,
      source: revision.source, rules: revision.rules, rulesDigest: revision.rulesDigest, compiled: revision.compiled,
      compiledDigest: revision.compiledDigest, diagnostics: revision.diagnostics }).stopLoss.source;
    return source === "owner_clause" || source === "structured" || source === "base_default" ? source : null;
  } catch { return null; }
}

function bps(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 10_000; }

/** Plan section 2.4 table: the stop-loss a new position (or a re-bound one) gets under `maxStopLossBps`. */
export function privateEffectiveStopLossBps(compiledBps: number | null, source: PrivateStopLossSource | null, maxStopLossBps: number): number {
  if (!bps(maxStopLossBps)) throw new Error("Invalid stop-loss guardrail");
  if (source === "base_default" || !bps(compiledBps)) return maxStopLossBps;
  return Math.min(compiledBps, maxStopLossBps);
}
/** The exit snapshot with only its stop-loss replaced (key order kept, so privateExitSnapshotValid still reads it). */
export function privateExitWithStopLoss<T extends { stopLossBps: number }>(exit: T, stopLossBps: number): T {
  return { ...structuredClone(exit), stopLossBps };
}
/** The exit a new position opens with, a DCA add records or a re-bind writes: the section 2.4 rule over the compiled exit. Unchanged
 * without a stop guardrail. */
export function privateEffectiveExit<T extends { stopLossBps: number }>(exit: T, stop: PrivateGuardrailStop | null): T {
  if (!stop) return exit;
  return privateExitWithStopLoss(exit, privateEffectiveStopLossBps(exit.stopLossBps, stop.source, stop.maxStopLossBps));
}
/** Plan section 2.5: the exit an open position is evaluated with: min(its snapshot's stop, the current guardrail). Unchanged (the same
 * object) without a guardrail or when the snapshot is already tighter. Delivery 3a-1 (a position read with no automatic stop-loss, null):
 * with a guardrail the guardrail's stop applies (the signed deepest stop); without one the null stays null (nothing is fabricated).
 * The writers above (privateEffectiveExit, privateExitWithStopLoss) stay number-only. */
export function privateCappedExit<T extends { stopLossBps: number | null }>(exit: T, maxStopLossBps: number | null): T {
  if (maxStopLossBps === null || !bps(maxStopLossBps)) return exit;
  // Checked first: `null <= max` is true in JavaScript and would keep a null stop under a guardrail.
  if (exit.stopLossBps === null) return { ...structuredClone(exit), stopLossBps: maxStopLossBps };
  if (exit.stopLossBps <= maxStopLossBps) return exit;
  return { ...structuredClone(exit), stopLossBps: maxStopLossBps };
}

/** The effective buy amount: min(planned, the effective maxTrade); `planned` without guardrails or with maxTrade `none`. */
export function privateEffectiveAmountLamports(planned: bigint, limits: RunnerGuardrailsLimits | null): bigint {
  if (!limits || limits.maxTrade.kind === "none") return planned;
  const cap = BigInt(limits.maxTrade.lamports);
  return planned < cap ? planned : cap;
}
/** Lamports as the plan's canonical SOL decimal (the inverse of parsePrivateSolAmount). */
export function privateLamportsSol(lamports: bigint): string {
  const whole = lamports / 1_000_000_000n; const fraction = (lamports % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}
/** The buy facts a builder assesses, reserves and validates: the plan's own facts (the same object) unless the effective amount is lower,
 * then the same facts and plan digest with that amount. Only resolved plans with an amount reach here. */
export function privateEffectiveBuyPlan(plan: PrivateBuyPlanFacts, limits: RunnerGuardrailsLimits | null): PrivateBuyPlanFacts {
  if (!plan.amount) return plan;
  const planned = BigInt(plan.amount.amountBaseUnits);
  const effective = privateEffectiveAmountLamports(planned, limits);
  if (effective === planned) return plan;
  const amount = parsePrivateSolAmount(privateLamportsSol(effective));
  if (amount.amountBaseUnits !== effective.toString()) throw new Error("Unrepresentable effective amount");
  return { state: plan.state, asset: structuredClone(plan.asset), amount: { amountSol: amount.amountSol, amountBaseUnits: amount.amountBaseUnits,
    source: plan.amount.source, statementIndex: plan.amount.statementIndex }, slippageBps: plan.slippageBps, digest: plan.digest };
}
/** The rules a DCA add is decided on: the same rules with the add's amount lowered to the effective maxTrade (the same object without
 * guardrails, without a SOL DCA rule, or when the amount already fits; an amount that does not parse is left for the decision to refuse). */
export function privateEffectiveDcaRules(rules: BehaviorRules, limits: RunnerGuardrailsLimits | null): BehaviorRules {
  const dca = rules.dca;
  if (!limits || !dca || dca.unit !== "SOL") return rules;
  let planned: bigint;
  try { planned = BigInt(parsePrivateSolAmount(dca.amount).amountBaseUnits); } catch { return rules; }
  const effective = privateEffectiveAmountLamports(planned, limits);
  if (effective === planned || effective <= 0n) return rules;
  return { ...rules, dca: { ...dca, amount: privateLamportsSol(effective) } };
}
/** A guardrail amount limit as the spend-cap shape the arming summary and the build's dailyCap use (the same closed shape). */
export function privateGuardrailCap(cap: RunnerGuardrailsLimits["maxTrade"]): PrivateCapChoice {
  return cap.kind === "none" ? { kind: "none" } : { kind: "lamports", lamports: cap.lamports };
}

/** The effective plan of one revision under the guardrails (plan section 2.4): its exit with the effective stop-loss, the stop-loss's source
 * and the buy amount rule. Without guardrails the exit is the compiled one and every amount stays the plan's. */
export interface PrivateEffectivePlan {
  exit: BehaviorRuleExitSnapshot; stopLossSource: PrivateStopLossSource | null; guardrailsVersion: number | null;
  amountLamports(planned: bigint): bigint;
}
export function privateEffectivePlan(input: { revision: BehaviorRuleRevision | null; exit: BehaviorRuleExitSnapshot },
  guardrails: PrivateEffectiveGuardrails | null): PrivateEffectivePlan {
  if (!guardrails) return { exit: input.exit, stopLossSource: null, guardrailsVersion: null, amountLamports: (planned) => planned };
  const source = input.revision ? privateStopLossSource(input.revision) : null;
  const limits = structuredClone(guardrails.limits);
  return { exit: privateEffectiveExit(input.exit, { maxStopLossBps: limits.maxStopLossBps, source }), stopLossSource: source,
    guardrailsVersion: guardrails.version, amountLamports: (planned) => privateEffectiveAmountLamports(planned, limits) };
}
