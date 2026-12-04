/** S5c pure exit-trigger evaluation: no IO, no clock, no keys, integer arithmetic only. The runner evaluates the position's
 * private exit snapshot (copied from the plan that opened it) against a fresh, complete sell assessment of ALL remaining units;
 * Balchemy never re-evaluates a trigger (rules stay local), it only binds the exit to the assessment the runner names.
 *
 * Every comparison uses the value normalised to the position's ORIGINAL size, so a partial take-profit never moves the
 * stop-loss, the ladder or the trailing reference:
 *   norm = floor(valueLamports * originalUnits / remainingUnits)   (lamports for the whole original position at today's price)
 * against cost = the lamports the entries spent (their gross input, the buy platform fee included).
 *
 * Priority within one evaluation (one decision per pass):
 * 1. stop-loss:     norm * 10000 <= cost * (10000 - stopLossBps)                      -> sell every remaining unit
 * 2. trailing stop: armed once norm * 10000 >= cost * (10000 + trailingActivateBps); the high-water mark is the highest norm
 *                   seen while armed (the caller persists it); fires when norm * 10000 <= highWater * (10000 - trailingStopBps)
 *                                                                                      -> sell every remaining unit
 * 3. take-profit:   the lowest unfired level i with norm * 10000 >= cost * (10000 + triggerBps_i)
 *                   -> sell floor(originalUnits * sellBps_i / 10000) units (at least 1), capped by what remains; the level that
 *                      completes 10000 bps of the ladder sells everything that remains (no dust).
 * A valuation that is not complete, not for exactly the remaining units, older than PRIVATE_EXIT_VALUATION_MAX_AGE_MS or observed
 * more than PRIVATE_EXIT_VALUATION_MAX_SKEW_MS in the local future (the SDK's own server-timestamp bound; inside it the age counts
 * as 0) is a HOLD: a stale or missing price never fabricates a trigger. Malformed input throws (fail closed).
 * The value is the quote's net of the platform fee; the network fee (a fixed per-transaction cost) is deliberately not modelled
 * here: scaled to the original size it would let a fee alone fire a stop-loss on a small remainder. Recorded proceeds are net of
 * it (private-position-facts.ts), so readback never overstates a sale.
 *
 * Item 6 (recheckPrivatePartialExit): a partial take-profit sells against a SECOND assessment of exactly its units; that
 * assessment must, normalised the same way, still yield exactly the same decision (same trigger, level and units) or the exit is
 * aborted with an explicit reason. L6 (privateExitHeadroomBps): how far, in bps, the last valuation was from the nearest
 * DOWNSIDE trigger (stop-loss, armed trailing stop); the worker values positions near one more often.
 *
 * Delivery 3a-1 tolerant readers (plan TESLIMAT3 section 2.3, M5/B3): a position read from the ledger may carry a null stop-loss (the 3c
 * optional emergency stop); every writer (opening a position, a re-bind, a DCA add) still requires the writable shape
 * (privateExitSnapshotValid: a stop 1..10000). A null stop is never replaced by a sentinel (a stop of 0 would sell at the first loss): the
 * evaluation skips the stop-loss rule, the trailing stop and the ladder work as before, and nothing is ever fabricated.
 *
 * Delivery 3b T9 (D-20261127-17, D-20261202-06, D-20261202-07): `model_exit`, the AI sell, is a writable trigger (the backend and SDK accept
 * it since T7/T8). evaluatePrivateExit never returns it: only the exit worker builds a `model_exit` decision, from a review's proposal, and
 * only on a valuation that gave `none` (code exits always win). recheckPrivateModelExit re-checks a partial AI sell against the second
 * assessment of exactly its units: still `none` and still inside the drift bound. The proposal shape, its checks and the closed codes the
 * worker reports (each with its owner text, PRIVATE_MODEL_EXIT_TEXT) live here, a leaf module the reviewer and the positions screen import.
 * Only starting a new AI sell depends on PRIVATE_MODEL_EXITS_ENABLED; reading and finishing one never does. */

export const PRIVATE_EXIT_VALUATION_MAX_AGE_MS = 15_000;
export const PRIVATE_EXIT_VALUATION_MAX_SKEW_MS = 5_000;
export const PRIVATE_EXIT_TRIGGERS = ["stop_loss", "take_profit", "trailing_stop", "model_exit"] as const;
export type PrivateExitTrigger = typeof PRIVATE_EXIT_TRIGGERS[number];
/** The triggers a recorded exit may carry when it is READ. Since T9 the same list as the writers' (kept for its readers). */
export const PRIVATE_EXIT_TRIGGERS_READABLE = Object.freeze([...PRIVATE_EXIT_TRIGGERS] as const);
export type PrivateExitTriggerReadable = typeof PRIVATE_EXIT_TRIGGERS_READABLE[number];
/** The triggers evaluatePrivateExit decides (code exits). `model_exit` is never one of them. */
export type PrivateExitCodeTrigger = Exclude<PrivateExitTrigger, "model_exit">;
export function isPrivateExitTrigger(value: unknown): value is PrivateExitTrigger {
  return (PRIVATE_EXIT_TRIGGERS as readonly unknown[]).includes(value);
}
export const PRIVATE_EXIT_HOLD_REASONS = ["position_closed", "valuation_unavailable", "valuation_stale"] as const;
export type PrivateExitHoldReason = typeof PRIVATE_EXIT_HOLD_REASONS[number];
export const PRIVATE_EXIT_MAX_TAKE_PROFIT_LEVELS = 16;

/** An exit snapshot as a position carries it after it is read: bps relative to the entry cost; `stopLossBps` null means no automatic
 * stop-loss (a record a later version may write; never a sentinel). */
export interface PrivateExitSnapshot {
  readonly stopLossBps: number | null;
  readonly takeProfitLevels: ReadonlyArray<{ readonly triggerBps: number; readonly sellBps: number }>;
  readonly trailingActivateBps?: number;
  readonly trailingStopBps?: number;
}
/** The plan's exit snapshot (agent-rules BehaviorRuleExitSnapshot) as every writer needs it: a stop-loss of 1..10000 bps. */
export interface PrivateExitSnapshotWritable extends PrivateExitSnapshot { readonly stopLossBps: number }
/** Position facts the evaluation needs. trailingArmed is true exactly when highWaterLamports is set. */
export interface PrivateExitPositionFacts {
  readonly costLamports: string; readonly originalUnits: string; readonly remainingUnits: string;
  /** Indices of fired take-profit levels; always a prefix of the ladder (levels fire lowest first). */
  readonly takeProfitFired: readonly number[];
  readonly trailingArmed: boolean; readonly highWaterLamports: string | null;
}
/** One sell assessment of `units` token units: net expected proceeds (quote.outAmount - quote.platformFeeLamports). */
export interface PrivateExitValuation { readonly complete: boolean; readonly units: string; readonly valueLamports: string; readonly observedAtMs: number }
export interface PrivateExitTrailing { readonly trailingArmed: boolean; readonly highWaterLamports: string | null }
export type PrivateExitDecision =
  | { readonly action: "hold"; readonly reason: PrivateExitHoldReason }
  | { readonly action: "none"; readonly trailing: PrivateExitTrailing }
  | { readonly action: "sell"; readonly trigger: PrivateExitTrigger; readonly units: string; readonly level: number | null;
      readonly trailing: PrivateExitTrailing };

export type PrivateExitRecheck = { readonly ok: true }
  | { readonly ok: false; readonly reason: "valuation_unavailable" | "valuation_stale" | "trigger_not_met" | "trigger_changed" };

export class PrivateExitTriggerError extends Error {
  constructor() { super("Invalid private exit trigger input"); this.name = "PrivateExitTriggerError"; }
}
function fail(): never { throw new PrivateExitTriggerError(); }
const U64 = /^(?:0|[1-9][0-9]{0,19})$/;
const U64_MAX = (1n << 64n) - 1n;
const TEN = 10_000n;
function u64(value: unknown, minimum = 0n): bigint {
  if (typeof value !== "string" || !U64.test(value)) fail();
  const result = BigInt(value); if (result < minimum || result > U64_MAX) fail(); return result;
}
function bps(value: unknown, maximum: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > maximum) fail(); return value;
}

function snapshotValid(snapshot: unknown, nullStop: boolean): boolean {
  try {
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return false;
    const s = snapshot as Record<string, unknown>;
    const keys = Object.keys(s).sort().join(",");
    const trailing = s.trailingActivateBps !== undefined || s.trailingStopBps !== undefined;
    if (keys !== (trailing ? "stopLossBps,takeProfitLevels,trailingActivateBps,trailingStopBps" : "stopLossBps,takeProfitLevels")) return false;
    // The key is always present: a null stop is `stopLossBps: null`, never an absent key.
    if (!(nullStop && s.stopLossBps === null)) bps(s.stopLossBps, 10_000);
    const levels = s.takeProfitLevels;
    if (!Array.isArray(levels) || levels.length > PRIVATE_EXIT_MAX_TAKE_PROFIT_LEVELS) return false;
    let previous = 0; let total = 0;
    for (const level of levels as unknown[]) {
      if (!level || typeof level !== "object" || Object.keys(level).sort().join(",") !== "sellBps,triggerBps") return false;
      const l = level as Record<string, unknown>;
      const trigger = bps(l.triggerBps, 100_000); const sell = bps(l.sellBps, 10_000);
      if (trigger <= previous) return false;
      previous = trigger; total += sell;
    }
    if (total > 10_000) return false;
    if (trailing && bps(s.trailingStopBps, 10_000) >= bps(s.trailingActivateBps, 100_000)) return false;
    return true;
  } catch { return false; }
}
/** The plan parser's exit rules (private-signal-plan.ts), the shape every WRITER requires: stop-loss 1..10000; <= 16 levels with strictly
 * increasing triggers 1..100000 and sells 1..10000 totalling <= 10000; the trailing pair together, stop 1..10000 below activate 1..100000. */
export function privateExitSnapshotValid(snapshot: unknown): snapshot is PrivateExitSnapshotWritable { return snapshotValid(snapshot, false); }
/** Delivery 3a-1: the same rules for a snapshot READ from a position, where the stop-loss may also be exactly null (no automatic stop). */
export function privateExitSnapshotReadable(snapshot: unknown): snapshot is PrivateExitSnapshot { return snapshotValid(snapshot, true); }

export function evaluatePrivateExit(snapshot: PrivateExitSnapshot, position: PrivateExitPositionFacts, valuation: PrivateExitValuation,
  nowMs: number): PrivateExitDecision {
  if (!privateExitSnapshotReadable(snapshot)) fail();
  const cost = u64(position.costLamports, 1n); const original = u64(position.originalUnits, 1n); const remaining = u64(position.remainingUnits);
  if (remaining > original) fail();
  const levels = snapshot.takeProfitLevels;
  const fired = position.takeProfitFired;
  if (!Array.isArray(fired) || fired.length > levels.length || fired.some((index, at) => index !== at)) fail();
  const highWater = position.highWaterLamports === null ? null : u64(position.highWaterLamports, 1n);
  if (typeof position.trailingArmed !== "boolean" || position.trailingArmed !== (highWater !== null)
    || (position.trailingArmed && snapshot.trailingActivateBps === undefined)) fail();
  if (remaining === 0n) return Object.freeze({ action: "hold", reason: "position_closed" });
  if (typeof valuation !== "object" || valuation === null || typeof valuation.complete !== "boolean") fail();
  if (!valuation.complete || u64(valuation.units, 1n) !== remaining) return Object.freeze({ action: "hold", reason: "valuation_unavailable" });
  if (!Number.isSafeInteger(nowMs) || !Number.isSafeInteger(valuation.observedAtMs) || valuation.observedAtMs > nowMs + PRIVATE_EXIT_VALUATION_MAX_SKEW_MS
    || Math.max(0, nowMs - valuation.observedAtMs) > PRIVATE_EXIT_VALUATION_MAX_AGE_MS) return Object.freeze({ action: "hold", reason: "valuation_stale" });
  const norm = u64(valuation.valueLamports) * original / remaining;

  let armed = position.trailingArmed; let water = highWater;
  if (snapshot.trailingActivateBps !== undefined && !armed && norm * TEN >= cost * (TEN + BigInt(snapshot.trailingActivateBps))) { armed = true; water = norm; }
  if (armed && water !== null && norm > water) water = norm;
  const trailing: PrivateExitTrailing = Object.freeze({ trailingArmed: armed, highWaterLamports: water === null ? null : water.toString() });
  const sell = (trigger: PrivateExitCodeTrigger, units: bigint, level: number | null): PrivateExitDecision =>
    Object.freeze({ action: "sell", trigger, units: units.toString(), level, trailing });

  // A null stop (no automatic stop-loss) skips this rule; it is never read as 0.
  if (snapshot.stopLossBps !== null && norm * TEN <= cost * (TEN - BigInt(snapshot.stopLossBps))) return sell("stop_loss", remaining, null);
  if (snapshot.trailingStopBps !== undefined && armed && water !== null && norm * TEN <= water * (TEN - BigInt(snapshot.trailingStopBps))) {
    return sell("trailing_stop", remaining, null);
  }
  const next = fired.length;
  const level = levels[next];
  if (level && norm * TEN >= cost * (TEN + BigInt(level.triggerBps))) {
    const firedBps = levels.slice(0, next + 1).reduce((total, item) => total + item.sellBps, 0);
    let units = original * BigInt(level.sellBps) / TEN;
    if (units < 1n) units = 1n;
    if (firedBps >= 10_000 || units > remaining) units = remaining;
    return sell("take_profit", units, next);
  }
  return Object.freeze({ action: "none", trailing });
}

/** Item 6: re-checks a partial sell decision against the second assessment of exactly `decision.units`. Its value is scaled to
 * all remaining units (floor(value * remaining / units), never rounding up) and evaluated exactly like the first valuation with
 * the trailing state that valuation produced; anything but the very same sell (trigger, level, units) refuses: a price that
 * fell back below the level (`trigger_not_met`), a stop-loss or trailing stop that would now fire instead (`trigger_changed`),
 * or incomplete, mismatched or stale evidence. Malformed input throws (fail closed). */
export function recheckPrivatePartialExit(snapshot: PrivateExitSnapshot, position: PrivateExitPositionFacts,
  decision: Extract<PrivateExitDecision, { action: "sell" }>, valuation: PrivateExitValuation, nowMs: number): PrivateExitRecheck {
  const refuse = (reason: Extract<PrivateExitRecheck, { ok: false }>["reason"]): PrivateExitRecheck => Object.freeze({ ok: false as const, reason });
  const remaining = u64(position.remainingUnits, 1n); const units = u64(decision.units, 1n);
  // A code decision only: an AI sell is re-checked by recheckPrivateModelExit.
  if (decision.trigger === "model_exit" || units > remaining || typeof decision.trailing !== "object" || decision.trailing === null) fail();
  if (typeof valuation !== "object" || valuation === null || typeof valuation.complete !== "boolean") fail();
  if (!valuation.complete || u64(valuation.units, 1n) !== units) return refuse("valuation_unavailable");
  const scaled = u64(valuation.valueLamports) * remaining / units;
  if (scaled > U64_MAX) return refuse("valuation_unavailable");
  const again = evaluatePrivateExit(snapshot, { costLamports: position.costLamports, originalUnits: position.originalUnits,
    remainingUnits: position.remainingUnits, takeProfitFired: position.takeProfitFired, trailingArmed: decision.trailing.trailingArmed,
    highWaterLamports: decision.trailing.highWaterLamports }, { complete: true, units: position.remainingUnits, valueLamports: scaled.toString(),
    observedAtMs: valuation.observedAtMs }, nowMs);
  if (again.action === "hold") return refuse(again.reason === "valuation_stale" ? "valuation_stale" : "valuation_unavailable");
  if (again.action === "none") return refuse("trigger_not_met");
  if (again.trigger !== decision.trigger || again.level !== decision.level || again.units !== decision.units) return refuse("trigger_changed");
  return Object.freeze({ ok: true as const });
}

/** T9: the AI sell shares a proposal may carry (D-20261127-16: 25, 50 or 100 % of what remains). */
export const PRIVATE_MODEL_EXIT_SELL_BPS = [2500, 5000, 10000] as const;
export type PrivateModelExitSellBps = typeof PRIVATE_MODEL_EXIT_SELL_BPS[number];
/** D-20261202-07: a confirmed rule id, two lowercase letters, `_`, 24 hex (`rd_` readings today; a later `cx_` id needs no edit here). The
 * worker checks only this shape and never decides on the id. */
export const PRIVATE_MODEL_EXIT_RULE_ID = /^[a-z]{2}_[0-9a-f]{24}$/;
/** A proposal older than this (by its own valuation time, and by the worker's receipt on the monotonic clock) is dropped. */
export const PRIVATE_MODEL_EXIT_PROPOSAL_MAX_AGE_MS = 180_000;
/** The value normalised to the original size may move at most this far (bps of the seen value) from the reviewed one. */
export const PRIVATE_MODEL_EXIT_DRIFT_BPS = 1500;
/** A refused AI sell pauses AI sells of that position for this long (process-local; code exits never pause). */
export const PRIVATE_MODEL_EXIT_PAUSE_MS = 3_600_000;
/** D-20261127-16: AI sell attempts per position (counted durably in the position ledger) and, approximately, per mint. */
export const PRIVATE_MODEL_EXIT_MAX_ATTEMPTS = 4;
export const PRIVATE_MODEL_EXIT_MAX_MINT_ATTEMPTS = 8;
/** D-20261202-07: what a review hands the exit worker (memory only, never stored or reported off the runner). `seenNormLamports` is the
 * reviewed valuation normalised to the original size (privateExitNormLamports), `seenAtMs` that valuation's wall-clock time. */
export interface PrivateModelExitProposal {
  readonly positionId: string; readonly sellBps: PrivateModelExitSellBps; readonly remainingUnitsSeen: string; readonly seenNormLamports: string;
  readonly seenAtMs: number; readonly exitRuleId: string;
}
const PROPOSAL_KEYS = "exitRuleId,positionId,remainingUnitsSeen,seenAtMs,seenNormLamports,sellBps";
const POSITION_ID = /^pos:[0-9a-f]{32}$/;
/** The closed proposal parser: exactly the six keys (plain data, no accessors), a position id, a share of 2500, 5000 or 10000, canonical
 * unit and lamport text, a positive safe-integer time and a rule id of the shape above. Anything else is null (never repaired). */
export function privateModelExitProposal(value: unknown): PrivateModelExitProposal | null {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return null;
    const fields = Object.getOwnPropertyDescriptors(value);
    if (Reflect.ownKeys(value).length !== 6 || Object.keys(fields).sort().join(",") !== PROPOSAL_KEYS
      || Object.values(fields).some((field) => !("value" in field) || !field.enumerable)) return null;
    const v = value as Record<string, unknown>;
    if (typeof v.positionId !== "string" || !POSITION_ID.test(v.positionId) || !(PRIVATE_MODEL_EXIT_SELL_BPS as readonly unknown[]).includes(v.sellBps)
      || typeof v.seenAtMs !== "number" || !Number.isSafeInteger(v.seenAtMs) || v.seenAtMs <= 0
      || typeof v.exitRuleId !== "string" || !PRIVATE_MODEL_EXIT_RULE_ID.test(v.exitRuleId)) return null;
    u64(v.remainingUnitsSeen, 1n); u64(v.seenNormLamports);
    return Object.freeze({ positionId: v.positionId, sellBps: v.sellBps as PrivateModelExitSellBps, remainingUnitsSeen: v.remainingUnitsSeen as string,
      seenNormLamports: v.seenNormLamports as string, seenAtMs: v.seenAtMs, exitRuleId: v.exitRuleId });
  } catch { return null; }
}
/** The units an AI sell of `sellBps` sells: floor(remaining x sellBps / 10000), at least 1; 10000 sells everything. */
export function privateModelExitUnits(remainingUnits: string, sellBps: PrivateModelExitSellBps): string {
  const remaining = u64(remainingUnits, 1n);
  if (!(PRIVATE_MODEL_EXIT_SELL_BPS as readonly number[]).includes(sellBps)) fail();
  if (sellBps === 10_000) return remaining.toString();
  const units = remaining * BigInt(sellBps) / TEN;
  return (units < 1n ? 1n : units).toString();
}
/** A valuation of all remaining units normalised to the position's original size, exactly as the evaluation compares it. */
export function privateExitNormLamports(position: Pick<PrivateExitPositionFacts, "originalUnits" | "remainingUnits">, valueLamports: string): string {
  const original = u64(position.originalUnits, 1n); const remaining = u64(position.remainingUnits, 1n);
  if (remaining > original) fail();
  return (u64(valueLamports) * original / remaining).toString();
}
/** True when `normLamports` is more than PRIVATE_MODEL_EXIT_DRIFT_BPS of `seenNormLamports` away from it (either way). */
export function privateModelExitDrifted(normLamports: string, seenNormLamports: string): boolean {
  const norm = u64(normLamports); const seen = u64(seenNormLamports);
  const gap = norm > seen ? norm - seen : seen - norm;
  return gap * TEN > seen * BigInt(PRIVATE_MODEL_EXIT_DRIFT_BPS);
}
export type PrivateModelExitRecheck = { readonly ok: true }
  | { readonly ok: false; readonly reason: "valuation_unavailable" | "valuation_stale" | "trigger_changed" | "drifted" };
/** T9: re-checks a partial AI sell against the second assessment of exactly `decision.units`, scaled to all remaining units as
 * recheckPrivatePartialExit does (floor, never rounding up) and evaluated with the trailing state the first valuation produced. The AI sell
 * stands only while that evaluation still gives `none` and the normalised value is still inside PRIVATE_MODEL_EXIT_DRIFT_BPS of the reviewed
 * one: a code trigger now (`trigger_changed`: the next pass decides it as a code exit), a drift, or incomplete, mismatched or stale evidence
 * refuses. Malformed input throws (fail closed). */
export function recheckPrivateModelExit(snapshot: PrivateExitSnapshot, position: PrivateExitPositionFacts,
  decision: Extract<PrivateExitDecision, { action: "sell" }>, valuation: PrivateExitValuation, nowMs: number, seenNormLamports: string): PrivateModelExitRecheck {
  const refuse = (reason: Extract<PrivateModelExitRecheck, { ok: false }>["reason"]): PrivateModelExitRecheck => Object.freeze({ ok: false as const, reason });
  const remaining = u64(position.remainingUnits, 1n); const units = u64(decision.units, 1n); u64(seenNormLamports);
  if (decision.trigger !== "model_exit" || decision.level !== null || units > remaining || typeof decision.trailing !== "object"
    || decision.trailing === null) fail();
  if (typeof valuation !== "object" || valuation === null || typeof valuation.complete !== "boolean") fail();
  if (!valuation.complete || u64(valuation.units, 1n) !== units) return refuse("valuation_unavailable");
  const scaled = u64(valuation.valueLamports) * remaining / units;
  if (scaled > U64_MAX) return refuse("valuation_unavailable");
  const again = evaluatePrivateExit(snapshot, { costLamports: position.costLamports, originalUnits: position.originalUnits,
    remainingUnits: position.remainingUnits, takeProfitFired: position.takeProfitFired, trailingArmed: decision.trailing.trailingArmed,
    highWaterLamports: decision.trailing.highWaterLamports }, { complete: true, units: position.remainingUnits, valueLamports: scaled.toString(),
    observedAtMs: valuation.observedAtMs }, nowMs);
  if (again.action === "hold") return refuse(again.reason === "valuation_stale" ? "valuation_stale" : "valuation_unavailable");
  if (again.action === "sell") return refuse("trigger_changed");
  if (privateModelExitDrifted(privateExitNormLamports(position, scaled.toString()), seenNormLamports)) return refuse("drifted");
  return Object.freeze({ ok: true as const });
}

/** D-20261202-07: the closed codes of AI sells, each with its owner text (PRIVATE_MODEL_EXIT_TEXT). Process-local status only: never stored
 * and never reported off the runner. propose() refusals: */
export const PRIVATE_MODEL_EXIT_REFUSALS = ["model_exits_off", "proposal_invalid", "position_not_reviewable"] as const;
/** Proposal drops (the proposal is consumed and nothing is sold), and the ledger refusal `model_exit_limit` (PRIVATE_POSITION_ERRORS). */
export const PRIVATE_MODEL_EXIT_DROPS = ["review_drifted", "review_expired", "review_changed", "code_exit_won", "ai_sells_paused", "price_unavailable",
  "sell_refused", "model_exit_limit", "reviews_held", "agent_changed",
  // Review I1: the standing chat exit the AI sell cited was withdrawn, or is no longer bound to the position (or could not be read).
  "chat_exit_gone"] as const;
/** The proposal reached the exit build and submission (the sell's own outcome is the position's, as for any exit). */
export const PRIVATE_MODEL_EXIT_STARTED = "sell_started";
export type PrivateModelExitRefusal = typeof PRIVATE_MODEL_EXIT_REFUSALS[number];
export type PrivateModelExitDrop = typeof PRIVATE_MODEL_EXIT_DROPS[number];
export type PrivateModelExitCode = PrivateModelExitRefusal | PrivateModelExitDrop | typeof PRIVATE_MODEL_EXIT_STARTED;
export const PRIVATE_MODEL_EXIT_TEXT: Readonly<Record<PrivateModelExitCode, string>> = Object.freeze({
  model_exits_off: "AI sells are not on in this version: only your stop-loss and take-profit sell.",
  proposal_invalid: "The AI check's sell was not in the allowed form (a quarter, half or all of what is left, citing your own sell rule), so nothing was sold.",
  position_not_reviewable: "This position cannot have an AI sell: it is not an open AI-bought position with nothing else pending.",
  review_drifted: "The price moved too far since the AI check, so its sell was dropped.",
  review_expired: "The AI check is older than 3 minutes, so its sell was dropped.",
  review_changed: "The position changed since the AI check, so its sell was dropped.",
  code_exit_won: "Your stop-loss or take-profit applies now, so it sells instead.",
  ai_sells_paused: "An AI sell of this position could not be made, so AI sells of it pause for 60 minutes. Your stop-loss and take-profit still act.",
  price_unavailable: "There was no fresh price for the part to sell, so the AI sell was dropped.",
  sell_refused: "The AI sell could not be made, so AI sells of this position pause for 60 minutes. Your stop-loss and take-profit still act.",
  model_exit_limit: "No AI sell is left for this position: at most 4 per position and 8 per coin, and room is always kept for your stop-loss and take-profit.",
  reviews_held: "AI checks are held for this agent now (exits only, or held for your settings), so the AI sell was dropped. Your stop-loss and take-profit act.",
  agent_changed: "The agent was disarmed, re-armed, paused or stopped since the AI check, had no RPC to trade through, or its state could not be read, so the AI sell was dropped.",
  chat_exit_gone: "The AI sell cited your chat exit, but you withdrew it or it was no longer set for this position (or could not be read), so the sell was dropped.",
  sell_started: "An AI sell started, on your own sell rule.",
} satisfies Record<PrivateModelExitCode, string>);

/** Review B recheck N1 (D-20261202-08): whether position reviews, and the AI sells they propose, may go on for an agent now. `allowed`:
 * live_armed, armed and idle (owner-paused entries included) and not held; `held`: the same, but arming holds reviews (the exits-only form of
 * D-20261129-29 or entries held for unsealed owner settings), where the stop-loss and take-profit still act, so only `held` records
 * `reviews_held` and its text; `stopped`: anything else (disarmed, stopped, not idle, or the state is unknown), recorded `agent_changed`, whose
 * text promises nothing about exits (a disarmed or stopped agent sells nothing at all). `held()` is read only for an armed, idle agent; a
 * throw from it propagates (the caller reads `stopped`). */
export type PrivateReviewAllowance = "allowed" | "held" | "stopped";
export function privateReviewAllowance(state: { readonly mode: string; readonly armed: boolean; readonly lifecycle: string } | undefined,
  held: () => boolean): PrivateReviewAllowance {
  if (state?.mode !== "live_armed" || state.armed !== true || state.lifecycle !== "idle") return "stopped";
  return held() ? "held" : "allowed";
}
/** The AI sell code of an allowance that is not `allowed` (N1). */
export function privateReviewAllowanceCode(allowance: Exclude<PrivateReviewAllowance, "allowed">): "reviews_held" | "agent_changed" {
  return allowance === "held" ? "reviews_held" : "agent_changed";
}

/** L6: the smallest distance, in bps, between one valuation and a DOWNSIDE trigger of the position, measured like the evaluation
 * (norm against cost; the trailing stop against the high-water mark): the stop-loss, and the trailing stop while armed. Upside
 * triggers (an unfired ladder level, the trailing activation) are deliberately ignored: a take-profit valued late costs nothing,
 * a stop valued late can cost the position. 0 at or past a trigger; capped at 1_000_000. Pass the trailing state the evaluation
 * of this valuation produced. Malformed input throws. */
export function privateExitHeadroomBps(snapshot: PrivateExitSnapshot, position: PrivateExitPositionFacts, valueLamports: string): number {
  if (!privateExitSnapshotReadable(snapshot)) fail();
  const cost = u64(position.costLamports, 1n); const original = u64(position.originalUnits, 1n); const remaining = u64(position.remainingUnits, 1n);
  if (remaining > original || !Array.isArray(position.takeProfitFired)) fail();
  const norm = u64(valueLamports) * original / remaining;
  const ratio = norm * TEN / cost;
  // A null stop has no stop-loss distance; with no armed trailing stop either, nothing downside is near (the cap).
  const gaps: bigint[] = snapshot.stopLossBps === null ? [] : [ratio - (TEN - BigInt(snapshot.stopLossBps))];
  if (snapshot.trailingStopBps !== undefined && position.trailingArmed) {
    const water = u64(position.highWaterLamports, 1n);
    gaps.push(norm * TEN / water - (TEN - BigInt(snapshot.trailingStopBps)));
  }
  if (!gaps.length) return 1_000_000;
  const least = gaps.reduce((low, gap) => (gap < low ? gap : low));
  return least <= 0n ? 0 : least >= 1_000_000n ? 1_000_000 : Number(least);
}
