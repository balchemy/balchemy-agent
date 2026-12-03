/** A2 T7 (plan A2 sections 2.2-2.9): the owner-facing text of the five wallet-signed guardrails, built by code only (never model text):
 * the field names and values, the setup form's suggestions, the before -> after rows of a tighten or raise, the K2 reset sentence, the
 * panel's usage line and the review's `!` / `×` rows of what the plan then does.
 *
 * One derivation: every "what runs" sentence (the review's `!` rows, the tighten receipt, the raise card's R4 line) comes from T6's
 * private-effective-plan.ts over the same plan facts, never from a second min() here. Anything the effective plan changes that this module
 * has no sentence for is a `×` row (plan section 2.9: it blocks the confirmation or the signature request). Pure: no I/O, no clock. */
import { coachBehaviorRuleCompilation, type BehaviorRuleCompilation, type BehaviorRuleRevision, type BehaviorRules } from "@balchemyai/agent-rules";
import { runnerGuardrailsFields, type RunnerGuardrailsLimits } from "@balchemyai/agent-sdk";
import { privateEffectiveAmountLamports, privateEffectiveExit, privateStopLossSource, type PrivateStopLossSource } from "./private-effective-plan.js";
import { privateLamportsToSol } from "./private-spend-cap.js";
import { parsePrivateSolAmount } from "./private-sizing.js";
import { privateCompilationMaxPositions, privateStatedMaxPositions, type PrivateMaxPositions } from "./private-typed-rules.js";
import type { PrivateGuardrailsServerCheck } from "./private-guardrails-protocol.js";

export type PrivateGuardrailField = keyof RunnerGuardrailsLimits;
/** The six signed fields in the signed order, with their owner-facing names (KOKPIT-SPEC step 5; the daily one is Settings > Advanced). */
export const PRIVATE_GUARDRAIL_FIELDS: ReadonlyArray<{ field: PrivateGuardrailField; label: string; flag: string }> = Object.freeze([
  { field: "bankroll", label: "Bankroll: the most SOL this agent may use in total", flag: "--bankroll" },
  { field: "maxTrade", label: "Most SOL in one trade", flag: "--per-trade" },
  { field: "maxOpenExposure", label: "Most SOL in open trades at the same time", flag: "--open-sol" },
  { field: "maxOpenTrades", label: "Most open trades at the same time", flag: "--open-trades" },
  { field: "maxStopLossBps", label: "Deepest stop-loss allowed on any position", flag: "--stop-loss" },
  { field: "daily", label: "Most SOL all buys may spend per UTC day", flag: "--daily" },
]);
/** Plan section 2.2 / design section 4.4: shown only in guardrails mode. */
export const PRIVATE_GUARDRAILS_OVERRIDE = "These limits override your directive. A plan can be stricter, never looser.";
/** The section 2.9 row of anything a card cannot name (it blocks the confirmation or the signature request). */
export const PRIVATE_GUARDRAILS_UNDESCRIBED = "× A rule this version cannot describe: ";
/** A2 security G1 item 3: the note of the arm card, the seal result and an entries resume while this run's check of the newest signed
 * guardrails version did not count. `unverified` is said apart from no answer: Balchemy answered, so it is not a network problem. */
export const PRIVATE_GUARDRAILS_SERVER_CHECK_TEXT: Readonly<Record<PrivateGuardrailsServerCheck, string>> = Object.freeze({
  unanswered: "Balchemy did not answer the check for a newer signed version of your guardrails just now, so the version sealed on this computer applies.",
  unverified: "Balchemy answered the check for a newer signed version of your guardrails, but its answer did not verify on this computer "
    + "(the record or its wallet signature did not match), so it was not used and the version sealed on this computer applies. "
    + "This is not a connection problem; if it repeats, check that this agent is still paired with your own Hub wallet.",
});
/** A2 D2 F2 / re-verify N6: a rule review in guardrails mode whose effective guardrails cannot be read refuses (cockpit and CLI). */
export const PRIVATE_GUARDRAILS_REVIEW_UNREADABLE = "Your signed guardrails could not be read right now, so this review cannot show what would run under them. "
  + "Nothing was changed; try again.";
/** The most SOL in one trade a signature can carry (the SDK's bound; the spend cap's 10 SOL). */
export const PRIVATE_GUARDRAILS_MAX_TRADE_LAMPORTS = 10_000_000_000n;

const sol = (lamports: bigint | string): string => privateLamportsToSol(lamports.toString());
export function privateGuardrailPercent(bps: number): string { return `${(bps / 100).toFixed(2).replace(/\.?0+$/, "")}%`; }
/** One field's value as the owner reads it ("5 SOL", "no limit", "3", "30%"). */
export function privateGuardrailValue(limits: RunnerGuardrailsLimits, field: PrivateGuardrailField): string {
  if (field === "maxStopLossBps") return privateGuardrailPercent(limits.maxStopLossBps);
  if (field === "maxOpenTrades") return limits.maxOpenTrades.kind === "none" ? "no limit" : String(limits.maxOpenTrades.count);
  const cap = limits[field];
  return cap.kind === "none" ? "no limit" : sol(cap.lamports);
}
/** The one-line summary (KOKPIT-SPEC review card and arm card). */
export function privateGuardrailsSummary(limits: RunnerGuardrailsLimits): string {
  const cap = (field: "bankroll" | "maxTrade" | "maxOpenExposure" | "daily", none: string, some: (text: string) => string): string =>
    limits[field].kind === "none" ? none : some(privateGuardrailValue(limits, field));
  return [cap("bankroll", "bankroll no limit", (text) => `bankroll ${text}`), cap("maxTrade", "no limit per trade", (text) => `${text} per trade`),
    cap("maxOpenExposure", "no limit in open trades", (text) => `${text} in open trades`),
    limits.maxOpenTrades.kind === "none" ? "no limit on open trades" : `${limits.maxOpenTrades.count} open trade${limits.maxOpenTrades.count === 1 ? "" : "s"}`,
    `stop-loss never deeper than ${privateGuardrailPercent(limits.maxStopLossBps)}`, cap("daily", "per day no limit", (text) => `${text} per day`)].join(" · ");
}
/** The form's rows (label and value), in the signed order. */
export function privateGuardrailsLines(limits: RunnerGuardrailsLimits, indent = "  "): string[] {
  return PRIVATE_GUARDRAIL_FIELDS.map(({ field, label }) => `${indent}${label.padEnd(44)} ${privateGuardrailValue(limits, field)}`);
}

/** Closed limits (the SDK's signed-field rules: bounds, and every pair that is an amount on both sides nests: maxTrade <= maxOpenExposure
 * <= bankroll, maxTrade <= bankroll, maxTrade <= daily; `none` is never compared); throws. */
export function privateGuardrailsChecked(limits: RunnerGuardrailsLimits): RunnerGuardrailsLimits {
  return structuredClone(runnerGuardrailsFields({ localProfileId: "profile", tradingWalletAddress: "11111111111111111111111111111111",
    walletBindingId: "00000000-0000-4000-8000-000000000000", version: 1, limits }).limits) as RunnerGuardrailsLimits;
}
/** Why a set of limits cannot be signed, in plain words; undefined when it can. */
export function privateGuardrailsProblem(limits: RunnerGuardrailsLimits): string | undefined {
  try { privateGuardrailsChecked(limits); return undefined; } catch { /* Explained below. */ }
  const amount = (field: "bankroll" | "maxTrade" | "maxOpenExposure" | "daily"): bigint | null =>
    limits[field].kind === "none" ? null : BigInt((limits[field] as { lamports: string }).lamports);
  const trade = amount("maxTrade"), open = amount("maxOpenExposure"), bank = amount("bankroll"), day = amount("daily");
  if (trade !== null && trade > PRIVATE_GUARDRAILS_MAX_TRADE_LAMPORTS) return "One trade can spend at most 10 SOL.";
  if (trade !== null && open !== null && trade > open) return "The most SOL in one trade cannot be above the most SOL in open trades.";
  if (open !== null && bank !== null && open > bank) return "The most SOL in open trades cannot be above the bankroll.";
  if (trade !== null && bank !== null && trade > bank) return "The most SOL in one trade cannot be above the bankroll.";
  if (trade !== null && day !== null && trade > day) return "The most SOL in one trade cannot be above the daily limit.";
  if (limits.maxOpenTrades.kind === "count" && (limits.maxOpenTrades.count < 1 || limits.maxOpenTrades.count > 64)) return "Open trades: from 1 to 64, or no limit.";
  if (limits.maxStopLossBps < 100 || limits.maxStopLossBps > 9900) return "The deepest stop-loss is a percent from 1 to 99.";
  return "These limits cannot be signed as they are.";
}

/** One typed value: SOL (at most 9 decimals) or `none` for an amount field, a whole number or `none` for open trades, a percent from 1 to 99
 * (at most 2 decimals) for the stop-loss. Undefined when it is not one. */
export function parsePrivateGuardrailValue(field: PrivateGuardrailField, text: string): RunnerGuardrailsLimits[PrivateGuardrailField] | undefined {
  const value = text.trim().toLowerCase().replace(/\s*sol$/, "").replace(/%$/, "");
  if (field === "maxStopLossBps") {
    if (!/^(?:[1-9]\d?)(?:\.\d{1,2})?$/.test(value)) return undefined;
    const [whole, fraction = ""] = value.split(".");
    const bps = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
    return bps >= 100 && bps <= 9900 ? bps : undefined;
  }
  if (value === "none" || value === "no limit") return { kind: "none" };
  if (field === "maxOpenTrades") return /^[1-9]\d?$/.test(value) && Number(value) <= 64 ? { kind: "count", count: Number(value) } : undefined;
  if (!/^(0|[1-9]\d{0,9})(?:\.\d{1,9})?$/.test(value)) return undefined;
  const [whole, fraction = ""] = value.split(".");
  const lamports = BigInt(whole!) * 1_000_000_000n + BigInt(fraction.padEnd(9, "0"));
  return lamports > 0n && lamports <= 18_446_744_073_709_551_615n ? { kind: "lamports", lamports: lamports.toString() } : undefined;
}
/** The typed text of a value, the form's default ("5", "none", "3", "30"). */
export function privateGuardrailInput(limits: RunnerGuardrailsLimits, field: PrivateGuardrailField): string {
  if (field === "maxStopLossBps") return privateGuardrailPercent(limits.maxStopLossBps).replace(/%$/, "");
  if (field === "maxOpenTrades") return limits.maxOpenTrades.kind === "none" ? "none" : String(limits.maxOpenTrades.count);
  const cap = limits[field];
  return cap.kind === "none" ? "none" : sol(cap.lamports).replace(/ SOL$/, "");
}
/** Decision 5 (KOKPIT-SPEC D7): once the bankroll is typed, per trade 20% (at most 10 SOL), in open trades 60% (never below per trade),
 * 3 open trades, stop-loss 30%, per day no limit. A bankroll of `none` suggests no limit for the SOL fields. */
export function privateGuardrailsSuggestions(bankroll: RunnerGuardrailsLimits["bankroll"]): RunnerGuardrailsLimits {
  if (bankroll.kind === "none") return { bankroll, maxTrade: { kind: "lamports", lamports: "1000000000" }, maxOpenExposure: { kind: "none" },
    maxOpenTrades: { kind: "count", count: 3 }, maxStopLossBps: 3000, daily: { kind: "none" } };
  const total = BigInt(bankroll.lamports);
  const round = (value: bigint): bigint => (value >= 1_000_000n ? value - value % 1_000_000n : value);
  let trade = round(total * 20n / 100n); if (trade > PRIVATE_GUARDRAILS_MAX_TRADE_LAMPORTS) trade = PRIVATE_GUARDRAILS_MAX_TRADE_LAMPORTS; if (trade < 1n) trade = 1n;
  let open = round(total * 60n / 100n); if (open < trade) open = trade; if (open > total) open = total;
  return { bankroll: structuredClone(bankroll), maxTrade: { kind: "lamports", lamports: trade.toString() }, maxOpenExposure: { kind: "lamports", lamports: open.toString() },
    maxOpenTrades: { kind: "count", count: 3 }, maxStopLossBps: 3000, daily: { kind: "none" } };
}

/** Per field: looser (more risk), tighter or equal. */
export function privateGuardrailDirection(before: RunnerGuardrailsLimits, after: RunnerGuardrailsLimits, field: PrivateGuardrailField): "raises" | "lowers" | "same" {
  if (field === "maxStopLossBps") return after.maxStopLossBps === before.maxStopLossBps ? "same" : after.maxStopLossBps > before.maxStopLossBps ? "raises" : "lowers";
  if (field === "maxOpenTrades") {
    const a = before.maxOpenTrades, b = after.maxOpenTrades;
    if (a.kind === b.kind && (a.kind === "none" || (b.kind === "count" && a.count === b.count))) return "same";
    if (b.kind === "none") return "raises"; if (a.kind === "none") return "lowers";
    return b.count > (a as { count: number }).count ? "raises" : "lowers";
  }
  const a = before[field], b = after[field];
  if (a.kind === "none" && b.kind === "none") return "same";
  if (b.kind === "none") return "raises"; if (a.kind === "none") return "lowers";
  const x = BigInt(a.lamports), y = BigInt(b.lamports);
  return x === y ? "same" : y > x ? "raises" : "lowers";
}
/** The before -> after rows of a change (KOKPIT-SPEC "Raise a guardrail"): only changed fields, then "Everything else unchanged". */
export function privateGuardrailsChangeRows(before: RunnerGuardrailsLimits, after: RunnerGuardrailsLimits): string[] {
  const rows = PRIVATE_GUARDRAIL_FIELDS.flatMap(({ field, label }) => {
    const direction = privateGuardrailDirection(before, after, field);
    return direction === "same" ? [] : [`  ${label}: ${privateGuardrailValue(before, field)} -> ${privateGuardrailValue(after, field)} (${direction === "raises" ? "raises risk" : "lowers risk"})`];
  });
  return rows.length ? [...rows, ...(rows.length < PRIVATE_GUARDRAIL_FIELDS.length ? ["  Everything else unchanged"] : [])] : ["  Nothing changes."];
}
export function privateGuardrailsRaise(before: RunnerGuardrailsLimits, after: RunnerGuardrailsLimits): boolean {
  return PRIVATE_GUARDRAIL_FIELDS.some(({ field }) => privateGuardrailDirection(before, after, field) === "raises");
}

/** K2 (= a; T5 private-guardrail-usage.ts: a newer signature whose signed bankroll differs resets the realized totals) as the card says it,
 * with the same predicate as the Hub card (approve-flow.tsx guardrailsResetSentence). `signedBefore`: the highest record the runner holds
 * AFTER the request's recovery read (null: nothing signed yet). */
export function privateGuardrailsResetText(signedBefore: RunnerGuardrailsLimits | null, next: RunnerGuardrailsLimits): string {
  const text = (cap: RunnerGuardrailsLimits["bankroll"]): string => (cap.kind === "none" ? "no limit" : sol(cap.lamports));
  if (!signedBefore) return "No guardrails are signed yet for this trading wallet. Profit and loss count against the bankroll from 0.";
  const same = signedBefore.bankroll.kind === next.bankroll.kind
    && (next.bankroll.kind === "none" || (signedBefore.bankroll as { lamports: string }).lamports === next.bankroll.lamports);
  return same ? `The bankroll stays at ${text(signedBefore.bankroll)}, so the profit and loss counted so far keep counting.`
    : `The bankroll changes from ${text(signedBefore.bankroll)} to ${text(next.bankroll)}, so the profit and loss counted so far start again from 0. Open trades still count.`;
}

/** The panel and status lines of the usage block (KOKPIT-SPEC section 5 item 4). A limit reached reads `!` and "new buys wait". Null usage
 * (no sealed latch, or a block that cannot be read now) is "not readable", never 0. */
export interface PrivateGuardrailsUsageFacts { state: "ready" | "broken"; openLamports: string; openTrades: number; netLossLamports: string; exhausted: boolean }
export function privateGuardrailsUsageLines(limits: RunnerGuardrailsLimits, usage: PrivateGuardrailsUsageFacts | null): Array<{ text: string; full: boolean }> {
  if (!usage) return [{ text: "Usage         not readable", full: false }];
  if (usage.state === "broken") return [{ text: "Usage         damaged: new buys wait (rebuild it with your passphrase)", full: true }];
  const open = BigInt(usage.openLamports);
  const exposure = limits.maxOpenExposure;
  const inTrades = exposure.kind === "none" ? `${sol(open)} (no limit)` : `${sol(open).replace(/ SOL$/, "")} of ${sol(exposure.lamports)}`;
  const tradesFull = limits.maxOpenTrades.kind === "count" && usage.openTrades >= limits.maxOpenTrades.count;
  const loss = BigInt(usage.netLossLamports);
  const bankrollFull = usage.exhausted || (limits.bankroll.kind === "lamports" && open + loss >= BigInt(limits.bankroll.lamports));
  return [
    { text: `In trades     ${inTrades}`, full: exposure.kind === "lamports" && open >= BigInt(exposure.lamports) },
    { text: `Open trades   ${usage.openTrades}${limits.maxOpenTrades.kind === "none" ? " (no limit)" : ` of ${limits.maxOpenTrades.count}`}`, full: tradesFull },
    { text: `Per trade     ${privateGuardrailValue(limits, "maxTrade")} max`, full: false },
    { text: `Bankroll      ${privateGuardrailValue(limits, "bankroll")}${usage.exhausted ? " (counted as used up)" : loss > 0n ? `, ${sol(loss)} lost so far` : ""}`, full: bankrollFull },
    { text: `Stop-loss     ${privateGuardrailPercent(limits.maxStopLossBps)} max`, full: false },
  ];
}

/** The plan facts every "what runs" sentence reads (from the compiled rules the review shows, or the confirmed revision). */
export interface PrivateGuardrailsPlanFacts {
  /** The plan's own buy amount (the directive's, else the buy size); null: none yet. */
  amountLamports: bigint | null;
  /** The compiled exit (stop-loss in bps and any other exit field); null: not executable. */
  exit: { stopLossBps: number } & Record<string, unknown> | null;
  stopLossSource: PrivateStopLossSource | null;
  /** The owner's stated max positions (privateStatedMaxPositions); null: unknown. */
  maxPositions: number | "none" | null;
  /** A SOL DCA add amount, when the plan has one. */
  dcaAmountLamports: bigint | null;
}
/** The plan facts of compiled rules: the exit as the rules state it (stop-loss in bps, the take-profit ladder and the trailing stop), the
 * buy amount (the directive's exact SOL amount, else the buy size), the stop-loss source and the owner's stated max positions. */
export function privateGuardrailsPlanFacts(input: { rules: BehaviorRules; directiveAmountSol: string | undefined; sizingAmountSol: string | undefined;
  stopLossSource: PrivateStopLossSource | null; maxPositions: PrivateMaxPositions | null }): PrivateGuardrailsPlanFacts {
  const lamports = (text: string | undefined): bigint | null => {
    if (text === undefined) return null;
    try { return BigInt(parsePrivateSolAmount(text).amountBaseUnits); } catch { return null; }
  };
  const pct = Math.abs(input.rules.risk.stopLossPct);
  const stopLossBps = Number.isFinite(pct) ? Math.round(pct * 100) : 0;
  const dca = input.rules.dca;
  return { amountLamports: lamports(input.directiveAmountSol) ?? lamports(input.sizingAmountSol),
    exit: stopLossBps > 0 && stopLossBps <= 10_000 ? { stopLossBps, tpLevels: structuredClone(input.rules.exit.tpLevels), trailing: structuredClone(input.rules.exit.trailing ?? null) } : null,
    stopLossSource: input.stopLossSource, maxPositions: input.maxPositions, dcaAmountLamports: dca && dca.unit === "SOL" ? lamports(dca.amount) : null };
}
/** The plan facts of a confirmed revision (its own coach replay for the stop-loss source; privateStatedMaxPositions). */
export function privateGuardrailsRevisionPlan(revision: BehaviorRuleRevision, sizingAmountSol: string | undefined): PrivateGuardrailsPlanFacts {
  const amount = revision.compiled?.amountInstruction;
  return privateGuardrailsPlanFacts({ rules: revision.rules, directiveAmountSol: amount?.state === "exact" && amount.unit === "SOL" ? amount.decimal : undefined,
    sizingAmountSol, stopLossSource: privateStopLossSource(revision), maxPositions: privateStatedMaxPositions(revision) });
}

/** A2 D2 F2: the plan facts of a rule proposal's compilation (`runner rules edit` and review under the guardrails): the directive's exact SOL
 * amount, else the stored buy size, the coach's stop-loss source (null when it cannot be told) and the owner's stated max positions. */
export function privateGuardrailsCompilationPlan(compilation: BehaviorRuleCompilation, sizingAmountSol: string | undefined): PrivateGuardrailsPlanFacts {
  const amount = compilation.compiled.amountInstruction;
  let source: PrivateStopLossSource | null = null;
  try {
    const coached = coachBehaviorRuleCompilation(compilation).stopLoss.source;
    source = coached === "owner_clause" || coached === "structured" || coached === "base_default" ? coached : null;
  } catch { source = null; }
  return privateGuardrailsPlanFacts({ rules: compilation.rules, directiveAmountSol: amount?.state === "exact" && amount.unit === "SOL" ? amount.decimal : undefined,
    sizingAmountSol, stopLossSource: source, maxPositions: privateCompilationMaxPositions(compilation) });
}
/** A2 D2 F2: the CLI rule review's guardrails lines (after its own preview): what the rules then do under the guardrails, or that they run as
 * written. A `×` row is printed as it is; the command blocks the confirmation on it. */
export function privateGuardrailsPlanReviewLines(rows: PrivateGuardrailsPlanRow[]): string[] {
  if (!rows.length) return ["Under your signed guardrails: these rules run as written (every value is inside your guardrails)."];
  return ["Under your signed guardrails (built by the runner; a guardrail always wins over the rules):",
    ...rows.flatMap((row) => row.mark === "!" ? [`  ! ${row.text}`, ...(row.detail ? [`      ${row.detail}`] : [])] : [`  ${row.text}`])];
}

export interface PrivateGuardrailsPlanRow { mark: "!" | "×"; text: string; detail?: string }
/** The review's `!` rows: what the plan then does under `limits`, both numbers on each row (KOKPIT-SPEC review rules), through T6's
 * derivation (`derive`, the effective exit; a spec seam only). Any exit field the effective plan changes that has no sentence here is a `×`
 * row. */
export function privateGuardrailsPlanRows(plan: PrivateGuardrailsPlanFacts, limits: RunnerGuardrailsLimits,
  derive: typeof privateEffectiveExit = privateEffectiveExit): PrivateGuardrailsPlanRow[] {
  const rows: PrivateGuardrailsPlanRow[] = [];
  if (plan.amountLamports !== null) {
    const effective = privateEffectiveAmountLamports(plan.amountLamports, limits);
    if (effective !== plan.amountLamports) rows.push({ mark: "!", text: `Buys ${sol(effective)} per trade`,
      detail: `You wrote ${sol(plan.amountLamports)}. Your guardrail is ${privateGuardrailValue(limits, "maxTrade")} per trade.` });
  }
  if (plan.dcaAmountLamports !== null) {
    const effective = privateEffectiveAmountLamports(plan.dcaAmountLamports, limits);
    if (effective !== plan.dcaAmountLamports) rows.push({ mark: "!", text: `DCA adds ${sol(effective)} each`,
      detail: `You wrote ${sol(plan.dcaAmountLamports)}. Your guardrail is ${privateGuardrailValue(limits, "maxTrade")} per trade.` });
  }
  if (plan.exit) {
    const effective = derive(plan.exit, { maxStopLossBps: limits.maxStopLossBps, source: plan.stopLossSource });
    if (plan.stopLossSource === "base_default") rows.push({ mark: "!", text: `Stop-loss at ${privateGuardrailPercent(effective.stopLossBps)}`,
      detail: "Your directive names none, so your maximum stop-loss applies." });
    else if (effective.stopLossBps !== plan.exit.stopLossBps) rows.push({ mark: "!", text: `Stop-loss at ${privateGuardrailPercent(effective.stopLossBps)}`,
      detail: `You wrote ${privateGuardrailPercent(plan.exit.stopLossBps)}. Your guardrail is never deeper than ${privateGuardrailPercent(limits.maxStopLossBps)}.` });
    // Plan section 2.9: a change of the effective plan this version has no sentence for is never hidden.
    for (const key of new Set([...Object.keys(plan.exit), ...Object.keys(effective)])) {
      if (key !== "stopLossBps" && JSON.stringify(plan.exit[key]) !== JSON.stringify((effective as Record<string, unknown>)[key])) {
        rows.push({ mark: "×", text: `${PRIVATE_GUARDRAILS_UNDESCRIBED}exit.${key}` });
      }
    }
  } else rows.push({ mark: "!", text: `Stop-loss at ${privateGuardrailPercent(limits.maxStopLossBps)}`, detail: "Your guardrail's stop-loss applies to every position." });
  const cap = limits.maxOpenTrades;
  if (cap.kind === "count" && (plan.maxPositions === "none" || (typeof plan.maxPositions === "number" && plan.maxPositions > cap.count))) {
    rows.push({ mark: "!", text: `At most ${cap.count} open trade${cap.count === 1 ? "" : "s"}`,
      detail: plan.maxPositions === "none" ? `Your directive states no limit. Your guardrail is ${cap.count}.` : `You wrote ${plan.maxPositions}. Your guardrail is ${cap.count}.` });
  }
  return rows;
}
/** The tighten receipt and the raise card (R4): how the plan's own values move from `before` to `after` ("Plan now buys 0.5 SOL per trade
 * (was 1 SOL)", "Plan then buys 2 SOL per trade, as its directive says"). Empty when the plan does not change. */
export function privateGuardrailsPlanChange(plan: PrivateGuardrailsPlanFacts, before: RunnerGuardrailsLimits | null, after: RunnerGuardrailsLimits, tense: "now" | "then"): string[] {
  const lines: string[] = [];
  if (plan.amountLamports !== null) {
    const was = before ? privateEffectiveAmountLamports(plan.amountLamports, before) : plan.amountLamports;
    const next = privateEffectiveAmountLamports(plan.amountLamports, after);
    if (was !== next) lines.push(next === plan.amountLamports
      ? `Plan ${tense} buys ${sol(next)} per trade, as its directive says (was ${sol(was)}).`
      : `Plan ${tense} buys ${sol(next)} per trade (was ${sol(was)}).`);
  }
  if (plan.exit) {
    const stop = (limits: RunnerGuardrailsLimits): number => privateEffectiveExit(plan.exit!, { maxStopLossBps: limits.maxStopLossBps, source: plan.stopLossSource }).stopLossBps;
    const was = before ? stop(before) : plan.exit.stopLossBps; const next = stop(after);
    if (was !== next) lines.push(`New positions ${tense === "now" ? "now sell" : "then sell"} at a ${privateGuardrailPercent(next)} loss (was ${privateGuardrailPercent(was)}).`);
  }
  return lines;
}
