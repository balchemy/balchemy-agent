/** The cockpit's setup card (Phase 2, owner-approved order of 19 Nov 2026; A1 wording of 22 Nov 2026): the owner's own directive (three
 * example directives are shown only as inspiration; the deterministic rule coach checks it and asks for a stop-loss only when the text
 * names none), signal sources, spend limits at or below the signed ceiling, the buy size (asked only when the directive gives no amount;
 * slippage is not asked, its default is 1% and Settings > Advanced changes it), funding (address, terminal QR code, a minimum, and a wait
 * until the balance is visible), then ONE plain review of everything the agent will do with ONE typed `CONFIRM <agent>`, and only then the
 * existing arm command (its own review, typed ARM <agent> and passphrase).
 *
 * Nothing is saved before that one confirmation. After it, each value is saved through its existing owner command, unchanged, with
 * that command's own typed phrase answered for exactly the value shown in the summary (the summary covers them; owner decision). A
 * value the summary did not show is never saved here: the rules save is bound to the digests of the compiled rules the summary showed,
 * and a percentage spend limit is fixed into SOL from the wallet balance BEFORE the summary (which shows the SOL amount; the buy size is
 * checked against it) and saved only when the command fixes it to exactly that amount again. This card exists only for the first setup (no confirmed rules yet); every later
 * risk-raising change keeps its own card and typed confirmation. A failed save stops the rest and says what was and was not saved.
 *
 * Delivery 2 A (K7, owner decision): the legacy card's one typed phrase is `START` (`START <agent>` with more than one agent): it saves the
 * batch AND starts live trading. After the saves the card reads everything back, the runner's precheck is compared field by field with
 * what this summary showed (private-arming-ui.ts privateStartSummaryDifferences), and only an exact match with no hold arms, through the
 * one arm command (`deps.start`). Anything else says "Saved, not started" and opens today's arm card (its review and typed ARM <agent>).
 * The guardrails card keeps its CONFIRM <agent>; with nothing to save, or an agent already armed, today's arm card runs as before. */
import { BehaviorRuleCompilerService, coachBehaviorRuleCompilation, isTypedEntryCondition, type BehaviorRuleCoachReport, type BehaviorRuleCompilation,
  type BehaviorRuleRevision, type BehaviorRules, type DeterministicBehaviorRuleAmountInstruction, type TypedEntryCondition } from "@balchemyai/agent-rules";
import { choiceLines, choiceNoDefault, choiceNotListed, choicePrompt, readChoice } from "./cockpit-choose.js";
import { isRuleSource } from "../runner/private-rule-protocol.js";
import { privateRuleDefaultContext, privateRuleJudgmentContext, privateRuleReadingsContext, type PrivateRuleMode, type RuleProposal } from "../runner/private-rule-store.js";
import { DRAFT_LABEL, draftForeignLines, type DraftNumber } from "./cockpit-draft.js";
import { privateRuleApproval, privateRuleDiff, PRIVATE_RULE_JUDGMENT_DISARM_TEXT, PRIVATE_RULE_JUDGMENT_POSITIONS_OPEN_TEXT, PRIVATE_RULE_REVIEW_UNDESCRIBED,
  runPrivateRuleCommand } from "../runner/private-rule-commands.js";
import { PRIVATE_JUDGMENT_CAPABILITIES, privateJudgmentFactlessItems } from "../runner/private-judgment.js";
import { privateReviewSellRules } from "../runner/private-position-review.js";
import { PRIVATE_JUDGMENT_LIMIT_CONFLICT_TEXT, privateJudgmentLimitPhrases, type PrivateJudgmentLimitPhrase } from "../runner/private-judgment-unseen.js";
import { judgmentHoldNotes, judgmentReadingsBlock, judgmentSellBlocks, judgmentSizeNotes, judgmentStartBlocks, SETUP_LIFT_REFUSAL_TEXT, SETUP_READINGS_NEEDS_DATA_CHOICE, SETUP_READINGS_NEEDS_DATA_CHOICES,
  SETUP_READINGS_NONE, SETUP_READINGS_TITLE, setupReadingSells, SETUP_READINGS_UNAVAILABLE, SETUP_TRIPWIRE_CHOICE, SETUP_TRIPWIRE_CHOICES, setupJudgmentSizing,
  setupJudgmentUnseenLine, setupJudgmentView, setupLiftSentence, setupReadingLines, setupReadingsBind, setupReadingsFilterProposals, setupReadingsKey,
  setupReadingsOverrides, setupTripwireQuestionLines, SETUP_READING_WORDS_TEXT, SETUP_READINGS_SIZE_HELD, SETUP_READINGS_SIZE_REST_HELD, setupReadingsHeldSentences,
  type SetupFilterProposal, type SetupJudgmentView, type SetupReading, type SetupReadingsRead } from "./cockpit-judgment.js";
import { BEHAVIOR_RULE_READING_CONFLICT_TEXT, type BehaviorRuleReadingOverride } from "@balchemyai/agent-rules";
import type { PrivateBrainInterpret } from "../runner/private-brain-protocol.js";
import type { PrivateBrainTarget } from "../runner/private-brain-client.js";
import { lamportsToSol, parsePrivateCapArgument, PRIVATE_KERNEL_OPEN_TOTAL_BELOW_TEXT, PRIVATE_START_MAX_FEE_BPS, type PrivateArmResult,
  type PrivateStartShown } from "../runner/private-arming-ui.js";
import { privateRuleExitSnapshot } from "../runner/private-arming.js";
import { cockpitStartHeldText, cockpitStartingLines } from "./cockpit-arm.js";
import type { PrivateSpendCapQuote } from "../runner/private-arming-protocol.js";
import { formatPrivateCap, type PrivateCapChoice, type PrivateCapRequest } from "../runner/private-spend-cap.js";
import { parsePrivateSizingArguments } from "../runner/private-sizing-ui.js";
import { PRIVATE_SPEND_CAP_MAX_LAMPORTS, samePrivateCap } from "../runner/private-spend-cap.js";
import { PRIVATE_DCA_ENABLED, privateCompilationMaxPositions, privateStatedMaxPositions, privateTypedEntryConditions,
  type PrivateMaxPositions } from "../runner/private-typed-rules.js";
import type { PrivateLaunchpadView } from "../runner/private-launchpads.js";
import { privateTopHoldersLabel } from "../runner/private-holder-share.js";
import { PRIVATE_TOKEN_FACTS_NOTE } from "../runner/private-token-facts-read.js";
import { PRIVATE_BALCHEMY_RPC_GATEWAY_ENABLED } from "../runner/private-balchemy-gateway.js";
import { SETUP_DEFAULTS } from "../runner/setup-state.js";
import { PRIVATE_KERNEL_DAY_LOSS_WORDS, PRIVATE_KERNEL_LIMITS_ENABLED, PRIVATE_KERNEL_SESSION_PROOF_WORDS, type PrivateKernelCap,
  type PrivateKernelLimits } from "../runner/private-kernel-limits.js";
import { parsePrivateModelBudgetUsd } from "../runner/private-model-budget-ui.js";
import { formatPrivateModelUsd } from "../runner/private-model-prices.js";
import { SETUP_BATCH_ITEMS, type SetupBatchItemId } from "../runner/setup-steps.js";
import { renderTerminalQrPlain } from "../tui/terminal-qr.js";
import { ownerTextLine, ownerTextQr } from "../runner/owner-text.js";
import type { CockpitIo } from "./cockpit-flow.js";
import { socketProofText, SOCKET_PROOF_REFUSALS, type SocketProofRefusal, type SocketProofSecret } from "../runner/private-socket-proof-client.js";
import type { RunnerGuardrailsLimits } from "@balchemyai/agent-sdk";
import { privateEffectiveAmountLamports, privateStopLossSource, type PrivateStopLossSource } from "../runner/private-effective-plan.js";
import { parsePrivateGuardrailValue, privateGuardrailInput, privateGuardrailsPlanFacts, privateGuardrailsPlanRows,
  privateGuardrailsProblem, privateGuardrailsSuggestions, type PrivateGuardrailField } from "../runner/private-guardrails-text.js";
import { COCKPIT_LIMIT_FIELDS, COCKPIT_LIMITS_OVERRIDE, COCKPIT_LIMITS_UNDESCRIBED, cockpitLimitsLines, cockpitLimitsSummary,
  cockpitLimitsWords } from "./cockpit-limits-text.js";

// The example directives live with the runner (setup-examples.ts) so the chat guide can offer them too (canary finding 19).
import { SETUP_EXAMPLE_DIRECTIVES, SETUP_EXAMPLE_DIRECTIVES_AI, SETUP_EXAMPLE_JUDGED_PHRASE } from "../runner/setup-examples.js";
import { guideBlock } from "./cockpit-guide.js";
import { setupModeChoices, SETUP_STEP_GUIDE } from "../runner/setup-guide.js";
import { privateReadingsSetupInput } from "../runner/private-readings.js";
export { SETUP_EXAMPLE_DIRECTIVES, SETUP_EXAMPLE_DIRECTIVES_AI };
/** Room for fees, the token account rent and the priority fee on top of one buy (owner suggestion: about 0.02 SOL). */
export const SETUP_FUNDING_MARGIN_LAMPORTS = 20_000_000n;
const FUNDING_POLL_MS = 5_000;
/** Conformance review 17 (UX spec 2.11): the funding wait's line while the balance cannot be read, with the reason Balchemy's connection gives
 * when it is known (deps.connectionReason), and that SOL already sent is not lost. */
export function setupBalanceUnreadableLine(reason: string | undefined): string {
  return ownerTextLine("warn", `The balance cannot be read right now${reason ? ` (${reason})` : ""}. SOL you already sent is on the chain and shows up `
    + "when the balance can be read.");
}
/** Conformance review N2: the same facts while the wait runs in a card with a title slot. Nothing may be written after the QR code then
 * (finding 29), so the first read happens before it and this line stands above the code; it names the moment it was read, because the title
 * keeps the balance current afterwards. */
export function setupBalanceUnreadableStartLine(reason: string | undefined): string {
  return ownerTextLine("warn", `When this wait began, the balance could not be read${reason ? ` (${reason})` : ""}. SOL you already sent is on the `
    + "chain; the balance shows in this card's title once it can be read.");
}
/** The stop-loss an empty Enter took at the rules-only stop question before 0.13.0. Since 0.13.0 U2 (UX spec 2.8, decision 5) the owner
 * types the percent; this value is kept only to recognise that older program-added clause in a saved strategy. */
const STOP_LOSS_SUGGESTION = "15";
/** Review A F-4: the stop clause a version before 0.13.0 appended to a directive on Enter at the stop question (directiveStep), at the very
 * end of the text. Such a saved clause cannot be told apart from one the owner typed, so in AI mode it is never taken as the owner's own stop
 * (a stop the owner typed since 0.13.0 at that question is appended the same way, and is asked again too). */
const PROGRAM_STOP_SUFFIX = new RegExp(`\\s*;\\s*stop loss at ${STOP_LOSS_SUGGESTION}%\\s*$`);
/** The text without a trailing program-suggested stop clause (`; stop loss at 15%`), or undefined when it has none or nothing else is left. */
export function setupWithoutProgramStop(text: string): string | undefined {
  if (!PROGRAM_STOP_SUFFIX.test(text)) return undefined;
  const rest = text.replace(PROGRAM_STOP_SUFFIX, "").trim();
  return rest.length ? rest : undefined;
}
export const SETUP_PROGRAM_STOP_TEXT = `Your saved strategy ends with "stop loss at ${STOP_LOSS_SUGGESTION}%", which may be the stop the program added at the `
  + "stop question rather than your own words, so it is not taken as your own stop-loss. It is asked below.";

/** F16: the two spend-limit questions. Each one plus " [Enter = X]" for any default (at most 10 SOL with 9 decimals) stays a labelled
 * input line (card-host FIELD_LABEL_MAX), never a bare "answer ›". */
export const SETUP_LIMIT_QUESTIONS = {
  perTrade: "Max per buy (SOL, % or none)",
  daily: "Max per day (SOL, % or none)",
} as const;
/** Delivery 3a-1 (AI mode): the same questions without `none` (an AI buy is sized from the per-buy limit, so both limits are required). */
export const SETUP_JUDGMENT_LIMIT_QUESTIONS = {
  perTrade: "Max per buy (SOL or %)",
  daily: "Max per day (SOL or %)",
} as const;
/** AI mode: an empty answer or `none`. */
export const SETUP_JUDGMENT_MONEY_REQUIRED = "AI mode needs a per-buy and a daily limit, so none is not offered. Type a SOL amount (0.1) or a percentage (5%). "
  + "There is no default: it is your choice.\n";
/** Owner decision of 26 Nov 2026 (cockpit UX S3): money values are never pre-filled in setup; an empty answer gets this line and asks again. */
export const SETUP_MONEY_REQUIRED = "Type a SOL amount (0.1), a percentage (5%), or none. There is no default: it is your choice.\n";
/** S3: the buy-size question of the setup card (no default; the unit is in the label). */
export const SETUP_BUY_SIZE_QUESTION = "Buy size in SOL: ";
/** Delivery 3a-2 (plan 2.1, 12.2): AI mode's per-buy amount, asked after the limits (required, no default, at or below the most per buy). */
export const SETUP_JUDGMENT_EACH_BUY_QUESTION = "Buy size (SOL): ";
/** Plan 12.2 (D-20261128-06): the fixed program text of the unbreakable-limits step (never model text; the model never phrases or suggests
 * a number). */
export const SETUP_JUDGMENT_LIMITS_INTRO = "Limits are numbers only you set. The program enforces them on every buy and sell. Your AI model can never set, "
  + "change or loosen them.";
/** D-20261128-06, D-20261129-07: the worst-case loss per coin is the safety-net stop; in AI mode it is typed (the compiler's default never
 * counts), so there is no Enter default. */
export const SETUP_JUDGMENT_STOP_TEXT = "Stop-loss: the program sells a coin that falls this far, even when your AI model cannot run (your AI model may "
  + "sell earlier). Type a percent from 1 to 99. There is no default: it is your choice.";
export const SETUP_JUDGMENT_STOP_QUESTION = "Stop-loss, percent (1 to 99)";
/** 0.13.0 U2 (UX spec 2.8, decision 5): the rules-only stop-loss question, asked only when the strategy names none (no Enter default). */
export const SETUP_STOP_QUESTION = SETUP_JUDGMENT_STOP_QUESTION;
export const SETUP_STOP_REQUIRED = "Type a percent from 1 to 99, such as 15. There is no default: it is your choice.";
/** The offered max open positions (D-20261128-09: "max N trades" is coins held at once). 0.13.0 U2: no Enter default; `none` is typed. */
export const SETUP_JUDGMENT_MAX_POSITIONS_QUESTION = "Max coins at once (1 to 50, or none)";
/** Stage K (TK2; plan 12.2 items 6-8, D-20261128-06, D-20261128-10): the offered kernel limits, one question each. 0.13.0 U2: `none` is typed
 * for no such limit (an empty Enter only keeps a saved value or the owner's own strategy number); no Balchemy value is prefilled
 * (D-20261126-03), only the owner's own strategy number (D-20261129-14). The labels match none of the per-buy and per-day questions. */
export const SETUP_JUDGMENT_OPEN_TOTAL_QUESTION = "Max in open trades (SOL)";
export const SETUP_JUDGMENT_DAILY_LOSS_QUESTION = "Daily loss stop (SOL)";
export const SETUP_JUDGMENT_AI_COST_QUESTION = "AI budget (USD a day)";
export const SETUP_JUDGMENT_OPEN_TOTAL_TEXT = "Optional: the most SOL all your open trades together may hold (what they cost, plus a buy not opened yet). "
  + "A buy that would go above it is not made. At least Max per buy, at most 10 SOL.";
export const SETUP_JUDGMENT_DAILY_LOSS_TEXT = "Optional: the daily loss stop. Once today's realised losses from sells, after today's earlier realised "
  + "profits, reach it (a later profit does not reopen it; coins you still hold do not count), no new buys until 00:00 UTC. Sells keep running. "
  + "At most 10 SOL.";
/** The saved value of an offered kernel limit (Enter keeps it; `none` removes it, which needs the passphrase: K5's session one in the cockpit). */
export function setupKernelSavedText(sol: string): string {
  return `Saved now: ${sol}. Press Enter to keep it, type another amount, or none to remove it (removing it ${PRIVATE_KERNEL_SESSION_PROOF_WORDS}).`;
}
/** D-20261202-04: a most in open trades written in the strategy while this version cannot set one. */
export function setupKernelUnenforcedText(words: string, sol: string): string {
  return `Your strategy says "${words}" (${sol} SOL in open trades). This version cannot set the Max in open trades yet, so the program does `
    + "not enforce it; the AI reads it as part of your strategy.";
}
/** Plan 12.2 item 8: the AI budget question (a change of the strategy only; the first setup asks it once, in step 3) shows the current value;
 * a typed new one is saved with START (the budget save). */
export function setupAiCostText(current: string): string {
  return `The AI budget: the most your AI model may cost per day (the day resets at 00:00 UTC), billed by your provider. Now ${current}. Press Enter to keep it, `
    + "or type a new amount in USD (0.10 to 1000).";
}
export const SETUP_AI_COST_UNREAD = "The AI budget could not be read right now, so it stays as it is (change it later with /budget).";
/** 0.13.0 U2 (UX spec 2.1): the first setup asks the AI budget once, in step 3; the limits step shows it as a fact. */
export function setupAiBudgetFact(current: string): string { return `AI budget: ${current} a day (set in step 3; change it with /budget).`; }
export const SETUP_KERNEL_AMOUNT_HELP = "Use a SOL amount above 0 and up to 10 with at most 9 decimals (0.4), or none for no such limit.";
/** 0.13.0 U2 (A-5): an empty answer where no value is kept. */
export const SETUP_KERNEL_REQUIRED = "Type a SOL amount such as 0.4, or none. Nothing is chosen for you here.";
export const SETUP_AI_COST_HELP = "Use a dollar amount from 0.10 to 1000 with at most two decimals (5), or Enter to keep it.";
/** D-20261129-03: the choice on the unseen-condition card. */
export const SETUP_JUDGMENT_UNSEEN_CHOICE = choicePrompt("Parts the program cannot see", 2);
/** A cockpit default limit at or below the signed ceiling (both in lamports), as SOL text (kept for callers outside setup). */
export function cockpitLimitDefault(fallbackSol: string, ceilingLamports: string | null | undefined): string {
  if (!ceilingLamports) return fallbackSol;
  const fallback = parsePrivateCapArgument(fallbackSol);
  if (fallback.kind !== "lamports") return fallbackSol;
  return BigInt(fallback.lamports) <= BigInt(ceilingLamports) ? fallbackSol : lamportsToSol(ceilingLamports).replace(/ SOL$/, "");
}
/** The minimum funding for one buy of `amountLamports` plus fees, in lamports. */
export function setupFundingMinimum(amountLamports: bigint): bigint { return amountLamports + SETUP_FUNDING_MARGIN_LAMPORTS; }
function solText(lamports: bigint): string { return lamportsToSol(lamports.toString()); }
/** Slippage in bps as a percent ("100" -> "1%"). */
function slippagePercent(bps: string): string { return `${(Number(bps) / 100).toFixed(2).replace(/\.?0+$/, "")}%`; }
/** One limit of the summary: no limit, an amount, or a fixed percentage with the balance it was fixed from. */
function limitSummary(cap: PrivateCapChoice, basis: PrivateSpendCapQuote["perTradeBasis"]): string {
  if (cap.kind === "none") return "no limit";
  const amount = lamportsToSol(cap.lamports);
  return basis ? `${amount} (${(basis.percentBps / 100).toFixed(2).replace(/\.?0+$/, "")}% of ${lamportsToSol(basis.balanceLamports)}, fixed now)` : amount;
}
/** The lamports of one buy size, or undefined when the runner would refuse the amount or the slippage. */
function sizingLamports(agentId: string, amountSol: string, slippageBps: string): bigint | undefined {
  try {
    const parsed = parsePrivateSizingArguments([agentId, "--amount-sol", amountSol, "--slippage-bps", slippageBps]);
    return parsed.action === "update" ? BigInt(parsed.amountBaseUnits) : undefined;
  } catch { return undefined; }
}

/** The deterministic coach of one directive (no model): the local compile with the same baseline the runner uses, and its checklist. */
export interface SetupRuleReview { compilation: BehaviorRuleCompilation; coach: BehaviorRuleCoachReport; stopLossStated: boolean; understood: boolean }
/** `mode` "judgment" (Delivery 3a-1): the dry compile of a judgment edit proposal (privateRuleJudgmentContext, compiler 1.5.0); absent: legacy.
 * L4 (design 2.4, D-20261129-27): `readings` (with "judgment" only, non-empty): the owner's confirmed readings as the trusted override
 * (privateRuleReadingsContext, compiler 1.7.0), exactly as the START save proposes them. */
export function reviewSetupRules(text: string, mode?: PrivateRuleMode, readings?: readonly BehaviorRuleReadingOverride[]): SetupRuleReview | undefined {
  if (!isRuleSource(text)) return undefined;
  try {
    const context = mode === "judgment" && readings?.length ? privateRuleReadingsContext("on", readings)
      : mode === "judgment" ? privateRuleJudgmentContext("on") : privateRuleDefaultContext();
    const compilation = new BehaviorRuleCompilerService().compileNaturalLanguage(text, context.baseRules, "solana", context.trustedOverrides);
    const coach = coachBehaviorRuleCompilation(compilation);
    return { compilation, coach, stopLossStated: coach.stopLoss.source === "owner_clause" || coach.stopLoss.source === "structured",
      understood: compilation.status === "compiled" && compilation.diagnostics.length === 0 };
  } catch { return undefined; }
}
function typed(condition: unknown): condition is TypedEntryCondition {
  return typeof condition === "object" && condition !== null && "field" in condition && "operator" in condition
    && typeof (condition as { value?: unknown }).value === "number";
}
const FIELD_TEXT: Readonly<Record<string, string>> = { liquidity_usd: "liquidity (USD)", market_cap_usd: "market cap (USD)", volume_1h_usd: "1h volume (USD)",
  volume_24h_usd: "24h volume (USD)", token_age_minutes: "token age (minutes)", holder_count: "holders",
  // A4a version 2: the holder share comes from Balchemy's gateway alone, so its name carries the label (PLAN-A4A §4.5).
  top_holders_pct: privateTopHoldersLabel(PRIVATE_BALCHEMY_RPC_GATEWAY_ENABLED),
  buy_tax_pct: "buy tax (%)", sell_tax_pct: "sell tax (%)", bonding_curve_pct: "bonding curve progress (%)" };
/** The filter fields whose facts the runner reads on chain itself (the summary then adds PRIVATE_TOKEN_FACTS_NOTE). */
const TOKEN_FACT_FIELDS: readonly string[] = ["buy_tax_pct", "sell_tax_pct", "mint_authority_revoked", "freeze_authority_revoked", "bonding_curve_pct"];
/** Data phase 0b: a flag filter (unit `flag`, always `>= 1`: the compiler accepts nothing else) reads as words. */
const FLAG_TEXT: Readonly<Record<string, string>> = { mint_authority_revoked: "the mint authority is revoked",
  freeze_authority_revoked: "the freeze authority is revoked" };
function filterText(filter: TypedEntryCondition): string {
  if (filter.unit === "flag" && filter.operator === ">=" && filter.value === 1) return `Buy only if ${FLAG_TEXT[filter.field] ?? `${filter.field} is set`}`;
  return `Buy only if ${FIELD_TEXT[filter.field] ?? filter.field} ${filter.operator} ${filter.value}${filter.topHolderCount ? ` (top ${filter.topHolderCount})` : ""}`;
}
/** The compiled strategy fields that decide whether the runner holds every signal (private-outer-decision.ts). */
export interface SetupStrategyView { target?: unknown; sources?: readonly unknown[]; entry?: object }
/** The compiled artifacts the hold notes read (a compilation's or a confirmed revision's `compiled`). */
export interface SetupCompiledView { executionStrategy?: SetupStrategyView | null; amountInstruction?: DeterministicBehaviorRuleAmountInstruction }
/** What makes the runner hold EVERY buy in this version, in plain words (code-built; mirrors the static holds of
 * evaluatePrivateOuterPrefilter, private-outer-decision.ts: a strategy target, sources or entry numbers; an untyped condition; a required
 * signal count; and private-signal-plan.ts: an unsupported or non-SOL directive amount). Empty when none applies. */
export function setupRulesHoldNotes(rules: BehaviorRules, compiled?: SetupCompiledView): string[] {
  const strategy = compiled?.executionStrategy; const amount = compiled?.amountInstruction;
  const notes: string[] = [];
  if (strategy?.target || strategy?.sources?.length) {
    notes.push("Skipped: no buy at all, because in this version a strategy that names new pairs or a token source (such as pump.fun) needs "
      + "launch facts the runner cannot read yet. Remove that part to let the agent buy; sources are chosen separately.");
  } else if (strategy?.entry && Object.keys(strategy.entry).length) {
    notes.push("Skipped: no buy at all, because part of this strategy asks for launch facts the runner cannot read yet.");
  }
  if (rules.entry.conditions.some((condition) => !isTypedEntryCondition(condition) && !["chain", "risk_verdict", "risk.verdict"].includes(condition.field))) {
    notes.push("Skipped: no buy at all, because a buy condition in this strategy needs a fact the runner cannot read yet.");
  }
  if (rules.entry.signals.minRequired > 0) notes.push("Skipped: no buy at all, because this strategy waits for confirmations the runner cannot count yet.");
  if (amount?.state === "unsupported") notes.push("Skipped: no buy at all, because the buy amount in this strategy is unclear or not supported. Give one amount in SOL.");
  else if (amount?.state === "exact" && amount.unit !== "SOL") notes.push(`Skipped: no buy at all, because this strategy buys in ${amount.unit}; only SOL amounts can buy.`);
  return notes;
}
/** The exact SOL amount of one buy the directive states (`buy 0.05 SOL`), or undefined when it states none (or one that cannot buy). */
export function setupDirectiveAmount(compilation: BehaviorRuleCompilation): string | undefined {
  const amount = compilation.compiled.amountInstruction;
  return amount?.state === "exact" && amount.unit === "SOL" ? amount.decimal : undefined;
}
/** Plain lines of what compiled rules do, one per rule, for the summary and the review (code-built from the compiled rules, never model
 * text). `maxPositions` is the owner's stated max positions (privateCompilationMaxPositions / privateStatedMaxPositions): the compiled
 * default is never shown as a limit the owner did not state. `compiled` (the compiled artifacts) adds the plain warning when the
 * directive makes the runner hold every buy. */
export function setupRulesSummary(rules: BehaviorRules, maxPositions: PrivateMaxPositions | null, compiled?: SetupCompiledView): string[] {
  const lines = [`Stop-loss: sell when a position is down ${Math.abs(rules.risk.stopLossPct)}%`];
  for (const level of rules.exit.tpLevels) lines.push(`Take profit: sell ${level.sellPct}% of the position at +${level.targetPct}%`);
  if (rules.exit.trailing) lines.push(`Trailing stop: once up ${rules.exit.trailing.activateAtPct}%, sell if it falls ${rules.exit.trailing.stopAtPct}% from its high`);
  if (typeof maxPositions === "number") lines.push(`At most ${maxPositions} open position${maxPositions === 1 ? "" : "s"}`);
  else if (maxPositions === "none") lines.push("Open positions: no limit (your strategy states none)");
  const filters = rules.entry.conditions.filter(typed);
  for (const filter of filters) lines.push(filterText(filter));
  if (rules.avoid) {
    const count = rules.avoid.mints.length + rules.avoid.symbols.length + rules.avoid.creators.length;
    if (count) lines.push(`Never buy: ${[...rules.avoid.symbols.map((symbol) => `$${symbol}`), ...rules.avoid.mints, ...rules.avoid.creators.map((creator) => `creator ${creator}`)].join(", ")}`);
  }
  // Data phase 0a/0b: tax, the authorities, the curve progress and the creator are read on chain by the runner (pump.fun curves only for
  // the curve and the creator); the note says where from and what holds.
  if (filters.some((filter) => TOKEN_FACT_FIELDS.includes(filter.field)) || (rules.avoid?.creators.length ?? 0) > 0) {
    lines.push(`  Note: ${PRIVATE_TOKEN_FACTS_NOTE}`);
  }
  if (rules.risk.maxBuysPerToken !== undefined) lines.push(`At most ${rules.risk.maxBuysPerToken} buy${rules.risk.maxBuysPerToken === 1 ? "" : "s"} per token`);
  if (rules.risk.maxTradesPerDay !== undefined) lines.push(`At most ${rules.risk.maxTradesPerDay} trades per day`);
  if (rules.dca) lines.push(`DCA: ${rules.dca.amount} ${rules.dca.unit} per add, up to ${rules.dca.maxTotal} ${rules.dca.unit} in total${PRIVATE_DCA_ENABLED ? "" : " (not used: DCA buying is not available yet)"}`);
  // Delivery 3a-1: the owner's statements the AI judges (a judgment strategy only; the exact text, never model text).
  for (const statement of rules.judgment?.statements ?? []) lines.push(`AI judges (not guaranteed): "${statement.exact.replace(/\s+/g, " ").trim()}"`);
  if (compiled !== undefined) lines.push(...setupRulesHoldNotes(rules, compiled));
  return lines;
}
/** Delivery 3a-1: the code-built rule lines of a judgment strategy for the START card: the rules (setupRulesSummary, with each judged
 * statement) and the holds that still apply in AI mode (an amount that cannot buy, DCA); the factless items are in the START card's AI JUDGES
 * block instead of "Skipped" notes. */
export function setupJudgmentRuleLines(rules: BehaviorRules, maxPositions: PrivateMaxPositions | null, compiled: BehaviorRuleCompilation["compiled"]): string[] {
  return [...setupRulesSummary(rules, maxPositions), ...judgmentHoldNotes(rules, compiled).filter((note) => !note.startsWith("The AI judges this part"))];
}
/** One part the runner did not understand, in the owner's own words (an unknown clause's compiler message says nothing more). */
function diagnosticText(item: BehaviorRuleCompilation["diagnostics"][number]): string {
  if (!item.statement) return item.message;
  return item.code === "UNKNOWN_CLAUSE" ? `"${item.statement}"` : `"${item.statement}": ${item.message}`;
}
/** The full plain review of one compiled directive: every rule line, the directive's own buy amount, each part the runner did not
 * understand (held, never executed) and every reason it would hold every buy. */
export function setupRulesReview(compilation: BehaviorRuleCompilation): string[] {
  const amount = setupDirectiveAmount(compilation);
  return [...setupRulesSummary(compilation.rules, privateCompilationMaxPositions(compilation)),
    ...(amount ? [`Buy: ${amount} SOL per buy (your strategy)`] : []),
    ...compilation.diagnostics.map((item) => `Not understood (it never runs): ${diagnosticText(item)}`),
    ...setupRulesHoldNotes(compilation.rules, compilation.compiled)];
}
/** Rule paths the review describes (setupRulesSummary, the approval line), or that carry no trading behaviour. Every other changed path
 * is named on a line of its own, so nothing the confirmation stores disappears from the review (and, owner decision of 23 Nov 2026, such a
 * line blocks the confirmation: private-rule-commands.ts PRIVATE_RULE_REVIEW_UNDESCRIBED). */
const DESCRIBED_PATHS = ["risk.stopLossPct", "risk.maxConcurrentPositions", "exit.tpLevels", "exit.trailing", "entry.conditions", "entry.signals", "avoid",
  "risk.maxBuysPerToken", "risk.maxTradesPerDay", "dca", "personality.confirmBeforeTrade", "risk.requireApprovalAboveUsd", "risk.requireApprovalForNewTokens",
  "version", "customRules", "examples", "personality.explainTrades", "personality.language", "personality.tone",
  // Delivery 3a-1: the judgment marker is described by setupRulesSummary (each judged statement) and the START card.
  "judgment"];
const APPROVAL_WORDS = { automatic_within_limits: "automatic within your limits, no question before each buy",
  approval_required: "asks before each trade (arming refuses while this applies)" } as const;
/** A1: the cockpit's review of one rule proposal, replacing the raw JSON preview and field diff (private-rule-commands.ts keeps those for
 * the CLI command; `--json` reads them). Built by code from the proposal the command validated (the typed confirmation stays bound to its
 * digest), never from a local recompile and never from model text. */
/** The one path list of the review line, the confirmation block and the setup card: every rule path that differs from the baseline and
 * that the plain review has no sentence for. */
export function setupUndescribedPaths(baseRules: BehaviorRules, rules: BehaviorRules): string[] {
  return privateRuleDiff(baseRules, rules).map((item) => item.path)
    .filter((path) => !DESCRIBED_PATHS.some((described) => path === described || path.startsWith(`${described}.`)));
}
/** T6: the strategy text of a proposal (the owner's own for /directive change, the agent's for a chat draft), or undefined. */
export function setupProposalText(proposal: RuleProposal): string | undefined {
  const source = proposal.compilation.source;
  return "exactSource" in source && typeof source.exactSource === "string" ? source.exactSource : undefined;
}
/** `draft` (T6): the proposal is the agent's draft from the chat: its text is labelled as the agent's, and each number the owner did not type
 * is marked `!` under it (the card then asks the typed keep before the CONFIRM). */
export function setupProposalReview(proposal: RuleProposal, parent: BehaviorRuleRevision | null, draft?: { foreign: readonly DraftNumber[] }): string {
  const { compilation } = proposal;
  const before = parent ? privateRuleApproval(parent.compiled, parent.rules) : "approval_required";
  const after = privateRuleApproval(compilation.compiled, compilation.rules);
  const lines = ["What these rules do (built by the runner from the checked rules; not written by the AI model):"];
  const exact = setupProposalText(proposal);
  if (proposal.input.kind !== "approval" && exact !== undefined) {
    lines.push(draft ? `  ${DRAFT_LABEL} ${exact.replace(/\s+/g, " ").trim()}` : `  Your strategy: ${exact.replace(/\s+/g, " ").trim()}`);
    if (draft) lines.push(...draftForeignLines(draft.foreign));
  }
  lines.push(...setupRulesReview(compilation).map((line) => `  ${line}`),
    `  Trading: ${before === after ? APPROVAL_WORDS[after] : `${APPROVAL_WORDS[before]} -> ${APPROVAL_WORDS[after]}`}`);
  for (const path of setupUndescribedPaths(proposal.context.baseRules, compilation.rules)) lines.push(`  ${PRIVATE_RULE_REVIEW_UNDESCRIBED}${path}`);
  if (compilation.status !== "compiled") lines.push("  If you save it, nothing buys: the parts not understood never run.");
  return `${lines.join("\n")}\n`;
}

/** A2 D2 F2: what compiled rules do under the guardrails, as marked lines (one derivation for the guardrails setup card, /directive change,
 * a chat-drafted rule review and the seal card): `✓` runs as written (the plain Stop-loss and Buy lines are left out when a `!` row
 * replaces them, so the review never contradicts itself), `·` a held or note line, `!` what a guardrail changes with both numbers (T6's
 * derivation, privateGuardrailsPlanRows), and `blocked`: the `×` rows this version cannot describe (each blocks the confirmation).
 * `directiveBuyLine`: also a `✓ Buys` line for the directive's own amount (the setup card states it in the directive line instead). */
export function setupGuardedRuleLines(input: { rules: BehaviorRules; compiled?: SetupCompiledView; maxPositions: PrivateMaxPositions | null;
  directiveAmountSol: string | undefined; sizingAmountSol: string | undefined; stopLossSource: PrivateStopLossSource | null; directiveBuyLine: boolean },
  limits: RunnerGuardrailsLimits, planRows: typeof privateGuardrailsPlanRows = privateGuardrailsPlanRows): { lines: string[]; blocked: string[] } {
  const rows = planRows(privateGuardrailsPlanFacts({ rules: input.rules, directiveAmountSol: input.directiveAmountSol, sizingAmountSol: input.sizingAmountSol,
    stopLossSource: input.stopLossSource, maxPositions: input.maxPositions }), limits);
  const changed = (prefix: string): boolean => rows.some((row) => row.mark === "!" && row.text.startsWith(prefix));
  // A `!` open-trades row (both numbers) also replaces the plain open-positions line, so "no limit" never stands next to "At most 3".
  const ruleLines = setupRulesSummary(input.rules, input.maxPositions, input.compiled).filter((line) => !(changed("Stop-loss") && line.startsWith("Stop-loss:"))
    && !(changed("At most") && /^(?:Open positions:|At most \d+ open position)/.test(line)))
    .map((line) => line.trimStart()).map((line) => `${/^(?:Skipped|Note):/.test(line) ? "·" : "✓"} ${line}`);
  const own = input.directiveAmountSol !== undefined;
  const amount = input.directiveAmountSol ?? input.sizingAmountSol;
  const buy = amount === undefined || changed("Buys") || (own && !input.directiveBuyLine) ? []
    : [`✓ Buys ${amount} SOL per buy (${own ? "your strategy" : "your buy size"})`];
  // T3: the runner's row sentences in the cockpit's words (cockpit-limits-text.ts); the numbers and the order are the runner's.
  return { lines: [...ruleLines, ...buy, ...rows.filter((row) => row.mark === "!").flatMap((row) => [`! ${cockpitLimitsWords(row.text)}`,
    ...(row.detail ? [`    ${cockpitLimitsWords(row.detail)}`] : [])])],
    blocked: rows.filter((row) => row.mark === "×").map((row) => cockpitLimitsWords(row.text)) };
}
/** The coach's stop-loss source of a compilation (null: it cannot be told; the tighter value then applies). */
function setupStopLossSource(compilation: BehaviorRuleCompilation): PrivateStopLossSource | null {
  try {
    const source = coachBehaviorRuleCompilation(compilation).stopLoss.source;
    return source === "owner_clause" || source === "structured" || source === "base_default" ? source : null;
  } catch { return null; }
}
/** A2 D2 F2: the guardrails a rule review applies: the effective limits now in force and the stored buy size (used when the directive names
 * no amount). */
export interface SetupGuardedReviewContext { limits: RunnerGuardrailsLimits; sizingAmountSol: string | undefined }
/** A2 D2 F2 (plan sections 2.4, 2.9): setupProposalReview in guardrails mode, for /directive change and a chat-drafted rule review: the same
 * plain review with T6's `!` rows (the buy size and stop-loss that actually run, both numbers) instead of the compiled values, and each `×`
 * row, which blocks the confirmation (private-rule-commands.ts). Code-built from the validated proposal; never model text. */
export function setupGuardedProposalReview(context: SetupGuardedReviewContext, planRows: typeof privateGuardrailsPlanRows = privateGuardrailsPlanRows):
  (proposal: RuleProposal, parent: BehaviorRuleRevision | null) => string {
  return (proposal, parent) => {
    const { compilation } = proposal;
    const before = parent ? privateRuleApproval(parent.compiled, parent.rules) : "approval_required";
    const after = privateRuleApproval(compilation.compiled, compilation.rules);
    const lines = ["What your strategy does under your signed limits (built by the program from the checked strategy; not written by the AI model):",
      "  ✓ runs as written   ! changed by a signed limit   × cannot run here"];
    const exact = "exactSource" in compilation.source && typeof compilation.source.exactSource === "string" ? compilation.source.exactSource : undefined;
    if (proposal.input.kind !== "approval" && exact !== undefined) lines.push(`  Your strategy: ${exact.replace(/\s+/g, " ").trim()}`);
    const guarded = setupGuardedRuleLines({ rules: compilation.rules, compiled: compilation.compiled, maxPositions: privateCompilationMaxPositions(compilation),
      directiveAmountSol: setupDirectiveAmount(compilation), sizingAmountSol: context.sizingAmountSol, stopLossSource: setupStopLossSource(compilation),
      directiveBuyLine: true }, context.limits, planRows);
    lines.push(...guarded.lines.map((line) => `  ${line}`),
      ...compilation.diagnostics.map((item) => `  Not understood (it never runs): ${diagnosticText(item)}`),
      `  Trading: ${before === after ? APPROVAL_WORDS[after] : `${APPROVAL_WORDS[before]} -> ${APPROVAL_WORDS[after]}`}`,
      `  ${COCKPIT_LIMITS_OVERRIDE}`);
    for (const path of setupUndescribedPaths(proposal.context.baseRules, compilation.rules)) lines.push(`  ${PRIVATE_RULE_REVIEW_UNDESCRIBED}${path}`);
    lines.push(...guarded.blocked.map((line) => `  ${line}`));
    if (compilation.status !== "compiled") lines.push("  If you save it, nothing buys: the parts not understood never run.");
    return `${lines.join("\n")}\n`;
  };
}

/** A2a seal card: the plain review of the confirmed Solana rules revision `revisionId` (code-built from the validated revision, like
 * setupProposalReview; never a revision id, never model text). Undefined when it cannot be read or the head is another revision.
 * `guardrails` (A2 D2 F2): the guardrails the card seals: the review then shows what runs under them (`!` rows, `×` rows that block). */
export async function readSetupRulesReview(directory: string, agentId: string, revisionId: string,
  resolveTarget?: (agentId: string) => PrivateBrainTarget, guardrails?: SetupGuardedReviewContext): Promise<string[] | undefined> {
  try {
    const result = await runPrivateRuleCommand({ args: [agentId, "solana", "show"], directory, interactive: false, write: () => {},
      flags: { json: false, ci: false, yes: false, force: false, dryRun: false, quiet: false },
      ...(resolveTarget ? { resolveTarget: (id: string, chain: "solana" | "base") => ({ ...resolveTarget(id), chain }) } : {}) });
    const revision = result.kind === "show" ? result.revision as BehaviorRuleRevision | null : null;
    if (!revision || revision.revisionId !== revisionId) return undefined;
    const exact = revision.source.kind === "natural_language" && typeof revision.source.exactSource === "string" ? revision.source.exactSource : undefined;
    const undescribed = setupUndescribedPaths(privateRuleDefaultContext().baseRules, revision.rules).map((path) => `${PRIVATE_RULE_REVIEW_UNDESCRIBED}${path}`);
    if (guardrails) {
      const amount = revision.compiled?.amountInstruction;
      const guarded = setupGuardedRuleLines({ rules: revision.rules, compiled: revision.compiled ?? {}, maxPositions: privateStatedMaxPositions(revision),
        directiveAmountSol: amount?.state === "exact" && amount.unit === "SOL" ? amount.decimal : undefined, sizingAmountSol: guardrails.sizingAmountSol,
        stopLossSource: privateStopLossSource(revision), directiveBuyLine: true }, guardrails.limits);
      return [...(exact !== undefined ? [`Your strategy: ${exact.replace(/\s+/g, " ").trim()}`] : []), "✓ runs as written   ! changed by a signed limit   × cannot run here",
        ...guarded.lines, ...undescribed, ...guarded.blocked];
    }
    return [...(exact !== undefined ? [`Your strategy: ${exact.replace(/\s+/g, " ").trim()}`] : []),
      ...setupRulesSummary(revision.rules, privateStatedMaxPositions(revision), revision.compiled ?? {}), ...undescribed];
  } catch { return undefined; }
}

/** The directive step of the setup card and of /directive change: the examples (inspiration only; a number copies one in), the owner's
 * own text, the stop-loss question only when the text names none, and each part the runner would hold. `left`: Esc (or Enter where it
 * leaves); `unfinished`: still not usable after eight rounds. */
type DirectiveStep = { kind: "ok"; text: string; review: SetupRuleReview } | { kind: "left" } | { kind: "unfinished" };
/** `stopLoss`: `ask` (legacy: the runner buys only with an owner stop-loss) or `guardrail` (A2 K1 a: the signed deepest stop-loss applies to
 * a directive naming none, so no stop-loss question is asked). */
/** `judgment` (Delivery 3a-1, AI mode): the text is compiled in the judgment tier, the parts no fact can decide are judged by the AI (not
 * held), DCA is refused and the stop-loss question stays (mandatory until 3c). `initial`: the owner's saved text to start from (the switch to
 * AI mode), reviewed without being typed again. */
/** L4: `readings` (the readings seam): the limits and the conditions the program cannot see come from the AI's checked readings, so the word
 * readers' limit conflict and unseen question are not asked here (they are tripwire questions on the readings, D-20261129-24); `rewritten`:
 * `initial` is the owner's rewritten text (not a saved strategy), and the AI-mode intro is not written again. */
async function directiveStep(io: CockpitIo, ask: (question: string) => Promise<string | undefined>, stopLoss: "ask" | "guardrail" = "ask",
  options: { judgment?: boolean; initial?: string; readings?: boolean; rewritten?: boolean } = {}): Promise<DirectiveStep> {
  const judgment = options.judgment === true;
  // 0.13.0 U2 (UX spec 2.8): the examples differ per mode; AI mode's each have one part your AI model judges (setup-examples.ts).
  const examples: readonly { title: string; text: string; measures?: string }[] = judgment ? SETUP_EXAMPLE_DIRECTIVES_AI : SETUP_EXAMPLE_DIRECTIVES;
  if (judgment && !options.rewritten) {
    await io.write("AI mode: your own words are the strategy. The program enforces what it can measure (your limits, stop-loss, take-profit, filters); "
      + "your AI model judges the rest, without a guarantee. Your AI model never writes the strategy for you.\n");
  }
  if (options.initial !== undefined) await io.write(`${options.rewritten ? "Your strategy" : "Your saved strategy"}: ${options.initial.replace(/\s+/g, " ").trim()}\n`);
  // Finding 26 (27 Nov 2026): the owner's own words come first; the examples follow as inspiration only.
  if (options.initial === undefined) await io.write([guideBlock("strategy.text", { index: 2, noExample: true, facts: [judgment
    ? "Your AI model judges the sentences the program cannot measure, inside your limits."
    : "A part the program cannot measure is listed and must be changed or removed."] }).trimEnd(), "",
    `EXAMPLES (type 1, 2 or 3 to put one in the input, then edit it)`, "The numbers are placeholders, not advice. Change every one to your own.",
    ...examples.flatMap((item, index) => [`  ${index + 1}  ${item.title}`, `       ${item.text}`,
      `       program measures: ${item.measures ?? "all of it"}`, ...(judgment ? [`       AI judges: "${SETUP_EXAMPLE_JUDGED_PHRASE}"`] : [])]), ""].join("\n"));
  const typedText = async (question: string): Promise<string | undefined> => {
    for (;;) {
      const answer = await ask(question);
      if (answer === undefined) return undefined;
      // Finding 32: a bare number selects only an example that exists; any other bare number asks again (never becomes strategy text).
      const number = /^[0-9]{1,3}$/.test(answer) ? Number(answer) : undefined;
      if (number !== undefined && (number < 1 || number > examples.length)) {
        await io.write(`There is no example ${answer}. Type a strategy, or a number from 1 to ${examples.length} for an example.\n`);
        continue;
      }
      const example = number !== undefined ? examples[number - 1] : undefined;
      if (example && io.edit) {
        // A1 (owner decision of 23 Nov 2026): the example opens in the input to be edited; Enter keeps it as it is.
        await io.write(`Example ${answer} is in the input: change any part, then press Enter (Ctrl+U clears it).\n`);
        const edited = await io.edit(question, example.text);
        if (edited === null) return undefined;
        if (edited.trim()) return edited.trim();
        await io.write(`Type a strategy, or a number from 1 to ${examples.length} for an example.\n`);
        continue;
      }
      if (example) { await io.write(`Example ${answer} copied: ${example.text}\n`); return example.text; }
      if (answer) return answer;
      await io.write(`Type a strategy, or a number from 1 to ${examples.length} for an example.\n`);
    }
  };
  let text = options.initial ?? await typedText("strategy");
  for (let round = 0; round < 8; round++) {
    if (text === undefined) return { kind: "left" };
    const review = reviewSetupRules(text, judgment ? "judgment" : undefined);
    if (!review) { await io.write("That text cannot be used (too long, or with control characters).\n"); text = await typedText("strategy"); continue; }
    for (const item of review.compilation.diagnostics) await io.write(`Not understood (it would never run): ${diagnosticText(item)}\n`);
    for (const note of judgment ? judgmentHoldNotes(review.compilation.rules, review.compilation.compiled)
      : setupRulesHoldNotes(review.compilation.rules, review.compilation.compiled)) await io.write(`${note}\n`);
    // Owner decision of 23 Nov 2026: a rule the plain review cannot describe blocks the confirmation, so it is asked again here.
    const undescribed = setupUndescribedPaths(privateRuleDefaultContext().baseRules, review.compilation.rules);
    for (const path of undescribed) await io.write(`${PRIVATE_RULE_REVIEW_UNDESCRIBED}${path} (it cannot be confirmed here)\n`);
    // M2: a judgment strategy with DCA cannot be confirmed (its note above says so).
    if (!review.understood || undescribed.length || (judgment && review.compilation.rules.dca !== undefined)) {
      await io.write("Type the whole strategy again with those parts changed or left out (Enter leaves without saving).\n");
      const again = await ask("strategy");
      if (!again) return { kind: "left" };
      text = again; continue;
    }
    if (judgment && !options.readings) {
      // D-20261129-01: limits written in the strategy are lifted into the limits step; only an unreadable or conflicting one is asked again.
      const limits = privateJudgmentLimitPhrases(review.compilation);
      if (limits.state === "conflict") {
        await io.write(`${PRIVATE_JUDGMENT_LIMIT_CONFLICT_TEXT[limits.code]} ("${limits.words}")\n`
          + "Type the whole strategy again with that part changed (Enter leaves without saving).\n");
        const again = await ask("strategy");
        if (!again) return { kind: "left" };
        text = again; continue;
      }
      // D-20261129-03: every condition the program cannot see is named; the owner removes it or keeps it and waits (buys that depend on it
      // hold). A condition in a sell sentence holds no buy and is only listed.
      const unseen = setupJudgmentView(review.compilation)?.unseen ?? [];
      if (unseen.length) {
        await io.write(["", "THE PROGRAM CANNOT SEE these parts of your strategy. The AI cannot check them and never uses other data instead.",
          ...unseen.map((item) => `  ${setupJudgmentUnseenLine(item, false)}`),
          ""].join("\n"));
        if (unseen.some((item) => !item.sell)) {
          // 0.13.0 U1: the one numbered-choice form (cockpit-choose.ts); no Enter default.
          await io.write([...choiceLines([{ label: "Remove them", effect: "You take those parts out of your strategy; the rest is checked again." },
            { label: "Keep them and wait", effect: "Every buy waits until the program has this data." }]), ""].join("\n"));
          let choice: string | undefined;
          for (;;) {
            choice = await ask(SETUP_JUDGMENT_UNSEEN_CHOICE);
            if (choice === undefined) break;
            const index = readChoice(choice, 2);
            if (index !== undefined) { choice = String(index + 1); break; }
            await io.write(`${choice.trim() === "" ? choiceNoDefault(2) : "Type 1 to remove them or 2 to keep them and wait."}\n`);
          }
          if (choice === undefined) return { kind: "left" };
          if (choice === "1") {
            // The program never rewrites the owner's words: the owner takes the parts out, and the text is checked again.
            let edited: string | null | undefined;
            if (io.edit) {
              await io.write("Your strategy is in the input: take those parts out, then press Enter (Esc leaves without saving).\n");
              edited = await io.edit("strategy", text);
            } else {
              await io.write("Type the whole strategy again without those parts (Enter leaves without saving).\n");
              edited = await ask("strategy");
            }
            if (!edited?.trim()) return { kind: "left" };
            text = edited.trim(); continue;
          }
        }
      }
    }
    // Delivery 3a-2 (D-20261129-07): in AI mode the worst-case loss stop is asked in the limits step, never here.
    if (!review.stopLossStated && stopLoss === "ask" && !judgment) {
      // A1: asked only when the directive names none (the runner refuses rules without one, stop_loss_missing). 0.13.0 U2 (decision 5): the
      // owner types the percent; an empty Enter asks again.
      await io.write(guideBlock("strategy.stop"));
      for (;;) {
        const answer = await ask(SETUP_STOP_QUESTION);
        if (answer === undefined) return { kind: "left" };
        const percent = answer.replace(/%$/, "");
        if (/^(?:[1-9]\d?)(?:\.\d{1,2})?$/.test(percent)) { text = `${text}; stop loss at ${percent}%`; break; }
        await io.write(`${SETUP_STOP_REQUIRED}\n`);
      }
      continue;
    }
    // T6 (screen 5a): what the program read from the text, code-built from the compiled rules (never model text; the hold notes are above).
    // The one summary at the end shows it again before the typed CONFIRM, where CHANGE answers the questions again. In guardrails mode the
    // guardrails card shows what runs under the signed limits instead (a compiled default stop-loss does not run there).
    if (stopLoss === "ask") {
      // AI mode: a stop-loss the owner did not write (the compiler's default) is not shown; the limits step asks for it.
      await io.write(["", "What the program understood:",
        ...setupRulesSummary(review.compilation.rules, privateCompilationMaxPositions(review.compilation))
          .filter((line) => !(judgment && !review.stopLossStated && line.startsWith("Stop-loss:"))).map((line) => `  ✓ ${line}`), ""].join("\n"));
    }
    return { kind: "ok", text, review };
  }
  return { kind: "unfinished" };
}
const UNFINISHED = "The strategy was not finished. Nothing was saved.";

/** K5b, the rules card (/directive change): the same directive step as the setup card. Returns the reviewed text, or undefined when the
 * owner left; nothing is saved here (the rules command then shows its plain review and asks its typed CONFIRM). */
export async function runDirectiveCoach(io: CockpitIo, stopLoss: "ask" | "guardrail" = "ask"): Promise<string | undefined> {
  const ask = async (question: string): Promise<string | undefined> => { const answer = await io.ask(question); return answer === null ? undefined : answer.trim(); };
  const step = await directiveStep(io, ask, stopLoss);
  if (step.kind === "unfinished") await io.write(`${UNFINISHED}\n`);
  return step.kind === "ok" ? step.text : undefined;
}

/** Review F1: the setup card's ONE hidden passphrase for its batch of saves, asked only when the runner first asks for the proof and reused
 * for the rest of that batch. `forget` drops it: the card calls it whenever a save does not succeed (a mistyped passphrase is never sent
 * again without a new prompt), and the cockpit before arming and when the card ends. Memory only; never written or shown. */
export interface SetupProofCache { readonly secret: SocketProofSecret; forget(): void; held(): boolean;
  /** Delivery 2 A.3: the cached value (memory only), read for the arm frame only after the owner's typed START. */
  peek(): string | undefined }
export function setupProofCache(ask: SocketProofSecret): SetupProofCache {
  let value: string | undefined;
  const secret = async (label: string): Promise<string | null> => {
    if (value !== undefined) return value;
    const typed = await ask(label);
    if (typed !== null) value = typed;
    return typed;
  };
  return {
    // K5: the cockpit session of `ask` (if any) is kept, so each save of the batch offers the passphrase this run verified first.
    secret: ask.session ? Object.assign(secret, { session: ask.session }) : secret,
    forget: () => { value = undefined; },
    held: () => value !== undefined,
    peek: () => value,
  };
}

/** Review F3: a save that did not succeed is `refused` (the runner did not save it; `text` is one code-built plain reason, never command
 * text) or, with `unknown`, its outcome is not known (a lost reply: it may be saved). The card reads the saved state back before it
 * words either. */
export type SetupApplyResult = { ok: true; text: string } | { ok: false; text: string; unknown?: true };
/** Review F3: the plain reason of each passphrase refusal that ends a setup save (nothing was saved; no command names). */
const PROOF_REASON: Readonly<Record<SocketProofRefusal | "unlock_unknown", string>> = Object.freeze({
  passphrase_rejected: "the trading wallet passphrase was not accepted. Confirm again to type it again.",
  proof_throttled: "too many wrong passphrases in a row. Wait a few minutes, then confirm again.",
  proof_required: "the runner asked for your trading wallet passphrase, and none was given.",
  wallet_locked: "the trading wallet is locked. Unlock it (Ctrl+E), then confirm again.",
  unlock_unknown: "the trading wallet unlock could not be confirmed, so it was not sent.",
});
/** The plain reason of a passphrase refusal, told by the command error's own text (socketProofText), or undefined for any other error. */
export function setupProofReason(cause: string, agentId: string): string | undefined {
  if (cause === socketProofText({ kind: "unlock_unknown" }, agentId)) return PROOF_REASON.unlock_unknown;
  const code = SOCKET_PROOF_REFUSALS.find((item) => cause === socketProofText({ kind: "refused", code: item }, agentId));
  return code ? PROOF_REASON[code] : undefined;
}
/** The compiled rules the summary showed: the save refuses rules the runner compiles to anything else. */
export interface SetupCompiledRules { rulesDigest: string; compiledDigest: string }
/** Each save runs the existing owner command with its typed phrase answered for exactly this value (production: cockpit-runtime.ts). */
export interface SetupApply {
  /** `options.stopLossOptional` (A2 guardrails mode, K1 a): a directive naming no stop-loss is saved (the signed guardrail supplies it).
   * `options.judgment` (Delivery 3a-1): the proposal asks for the AI judgment tier (the summary showed that compilation). */
  rules(text: string, compiled: SetupCompiledRules, options?: { stopLossOptional?: boolean; judgment?: true;
    /** L4 (D-20261129-27): the owner's confirmed readings the summary showed (compiler 1.7.0); the digests above bind that compile. */
    readings?: BehaviorRuleReadingOverride[] }): Promise<SetupApplyResult>;
  approvalOff(): Promise<SetupApplyResult>;
  /** `fixed`: the SOL amounts the summary showed (a percentage already fixed); any other amount at save time is refused. `kernel` (stage K):
   * the kernel limits the summary showed changed (absent keys keep the stored value, D-20261202-02); absent: none changed. */
  limits(perTrade: string, daily: string, fixed: PrivateSpendCapQuote, kernel?: SetupKernelLimits): Promise<SetupApplyResult>;
  sizing(amountSol: string, slippageBps: string): Promise<SetupApplyResult>;
  sources(launchpadIds: readonly string[]): Promise<SetupApplyResult>;
  /** Stage K (TK2, plan 12.2 item 8): the AI daily cost the summary showed, through the existing budget save. Absent: this card cannot save it. */
  budget?(usd: string): Promise<SetupApplyResult>;
}
/** Stage K (TK2; D-20261202-02): a kernel limit a batch saves: `none` clears the stored one, an amount sets it; a key the batch does not hold
 * keeps the stored value. */
export type SetupKernelChoice = { kind: "none" } | { kind: "lamports"; lamports: string };
export interface SetupKernelLimits { openTotal?: SetupKernelChoice; dailyLoss?: SetupKernelChoice }
/** Stage K: the limits command's arguments of the kernel limits a batch changed (`--open-total` / `--daily-loss`, SOL or none); none: []. */
export function setupKernelArgs(kernel: SetupKernelLimits | undefined): string[] {
  const value = (choice: SetupKernelChoice): string => (choice.kind === "none" ? "none" : lamportsToSol(choice.lamports).replace(/ SOL$/, ""));
  return [...(kernel?.openTotal ? ["--open-total", value(kernel.openTotal)] : []), ...(kernel?.dailyLoss ? ["--daily-loss", value(kernel.dailyLoss)] : [])];
}
/** Stage K (review K-2): the kernel limits a summary shows and START compares (the saved ones after this batch's changes); none in guardrails
 * mode (D-20261202-01) or when neither is set. */
function shownKernelLimits(batch: SetupBatch, saved: SetupSavedState): PrivateKernelLimits | undefined {
  if (batch.mode === "guardrails" || typeof saved.limits !== "object") return undefined;
  const openTotal = kernelAfter(saved.limits.openTotal, batch.limits?.kernel?.openTotal);
  const dailyLoss = kernelAfter(saved.limits.dailyLoss, batch.limits?.kernel?.dailyLoss);
  return openTotal || dailyLoss ? { ...(openTotal ? { openTotal } : {}), ...(dailyLoss ? { dailyLoss } : {}) } : undefined;
}
/** The kernel limit stored after a save of `choice` over `stored` (absent: kept). */
function kernelAfter(stored: PrivateKernelCap | undefined, choice: SetupKernelChoice | undefined): PrivateKernelCap | undefined {
  if (choice === undefined) return stored;
  return choice.kind === "none" ? undefined : { kind: "lamports", lamports: choice.lamports };
}
export interface SetupCardDeps {
  io: CockpitIo;
  agentId: string;
  /** The signed spend ceiling (lamports), when one is approved. */
  ceiling(): Promise<{ perTradeLamports: string; dailyLamports: string } | undefined>;
  /** The launchpad catalog with this agent's subscription; undefined when it cannot be read. */
  launchpads(): Promise<PrivateLaunchpadView | undefined>;
  /** The trading wallet address, only once an unlock in this daemon run verified it (a funding target is never unverified). */
  walletAddress(): Promise<string | undefined>;
  /** The wallet's balance in lamports; undefined when it cannot be read. */
  balance(): Promise<bigint | undefined>;
  /** Conformance review 17 (UX spec 2.11): why Balchemy's connection is not ready (one closed line), or undefined; optional. */
  connectionReason?(): Promise<string | undefined>;
  /** The limits command's read-only quote: each percentage fixed into SOL from the wallet balance on the owner's RPC (nothing saved). */
  quoteLimits(perTrade: string, daily: string): Promise<{ ok: true; quote: PrivateSpendCapQuote } | { ok: false; text: string }>;
  /** Esc while waiting for funds: the signal aborts; `release` stops listening. */
  interrupt(keys?: { readonly keys: Readonly<Record<string, () => void>>; readonly hint: string }): { signal: AbortSignal; release(): void };
  /** Finding 29: the funding wait's balance in the card's title progress slot (undefined clears it); absent: written as a line. */
  progress?(text: string | undefined): void;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  /** One line each for the model and the daily AI budget (read-only), for the summary. */
  facts(): Promise<{ model?: string; budget?: string }>;
  /** T8: what the runner reports as saved now (read back by code before the summary and after a save stopped; never what the card
   * remembers sending). */
  saved(): Promise<SetupSavedState>;
  /** T8: the batch of an earlier run of this card whose save stopped part way (memory only); the card reopens its summary with it. */
  pending?: SetupBatch;
  /** Review F1: drops the batch's cached passphrase (SetupProofCache.forget); called whenever a save does not succeed. */
  forgetProof?(): void;
  /** Review F3: whether the agent is armed now (undefined: it cannot be read). Absent: not armed (a setup card before the first arm). */
  armed?(): Promise<boolean | undefined>;
  apply: SetupApply;
  /** The existing arm command (its own review, typed ARM <agent> and passphrase). */
  arm(): Promise<void>;
  /** Delivery 2 A.2: the connection as the START card shows it (private-arming-ui.ts privateStartRpcKey words; read-only); undefined:
   * not ready yet. */
  rpcHost?(): Promise<string | undefined>;
  /** Delivery 2 A.2: whether the running daemon has more than one agent, so the phrase is `START <agent>` (review F4). A read that
   * fails is an unreadable count and counts as more than one (the phrase then names the agent); absent: one agent. */
  multipleAgents?(): Promise<boolean>;
  /** Delivery 2 A.6: the START path of the one arm command (production: cockpit-runtime.ts), called only after the owner typed START and
   * every save was read back. It writes its own result row except for `start_held`, which this card words before today's arm card.
   * Absent (a card without START, such as a spec of the CONFIRM wording): the legacy card keeps its typed CONFIRM and `arm()`. */
  start?(shown: PrivateStartShown): Promise<PrivateArmResult>;
  /** Delivery 3a-1 test seam (the judgment entries switch; production private-judgment.ts PRIVATE_JUDGMENT_ENTRIES_ENABLED, false): the fresh card offers
   * the mode choice (AI mode: the owner's AI model judges inside the hard limits the code enforces; or Rules only). Never read from a file,
   * env or IPC. */
  judgment?: boolean;
  /** Delivery 3a-1 (M9): the owner chose to switch this saved strategy (held on parts the runner does not understand) to AI mode: the
   * card reviews it in the judgment tier and goes through the summary and START, never silently. */
  judgmentSwitch?: string;
  /** The saved strategy is already an AI-mode one and the owner is changing it (/strategy): the same card as the switch, with its own words. */
  judgmentEdit?: true;
  /** Delivery 3a-2 test seam (the judgment execution switch; production PRIVATE_JUDGMENT_CAPABILITIES.execution, false): an AI-mode card shows
   * REAL BUYS and Delivery 2's START ending (START saves and starts) instead of WATCH ONLY. Never read from a file, env or IPC. */
  judgmentExecution?: boolean;
  /** D-20261202-04 test seam (production PRIVATE_KERNEL_LIMITS_ENABLED, false): the AI-mode card asks the most in open trades and the daily
   * loss stop. Off, neither is asked and a batch never changes them. Never read from a file, env or IPC. */
  kernelLimits?: boolean;
  /** Delivery 3a-2 (D-20261129-06, D-20261129-17): the model's typed entry filter proposals for the owner's directive, as closed data
   * (undefined or a throw: none). Code builds each sentence from the owner's numbers, checks it by a compile and asks the owner before it is
   * added. Absent (production today: no setup path reaches the model yet): no filter is lifted. */
  proposeFilters?(directive: string): Promise<readonly SetupFilterProposal[] | undefined>;
  /** Agent language layer L4 seam (the readings switch with the entries switch; production PRIVATE_JUDGMENT_READINGS_ENABLED, false): one
   * setup interpret call over the owner's directive (L3 `setup_interpret`, the metered adapter; undefined: no answer). Present, an AI-mode
   * card shows the readings beside the owner's words, asks every tripwire question, and START compiles with the readings override.
   * Absent (production today): the card is byte for byte as before. */
  interpretSetup?(directive: string): Promise<PrivateBrainInterpret | undefined>;
  /** Delivery 3b T11 test seam (the model exits switch; production PRIVATE_JUDGMENT_CAPABILITIES.modelExits, PRIVATE_MODEL_EXITS_ENABLED,
   * false): together with the execution switch, an AI-mode card shows the AI SELLS blocks, says no AI sell happens while the AI is down, and
   * words each confirmed sell reading as it sells. Off (or execution off): the card is byte for byte as before. Never read from a file, env
   * or IPC. */
  modelExits?: boolean;
  /** Delivery 3b T11 (display only): how many open AI positions the review keep of the AI daily cost can check (privateReviewSetupCapacity)
   * for the strategy being saved; `dailyLimitMicroUsd` a daily cost this card is about to save. Called only while AI sells are on; undefined
   * or a throw: the line is left out. */
  reviewCapacity?(input: { exactSource: string; rules: BehaviorRules; dailyLimitMicroUsd?: number }): Promise<number | undefined>;
}
/** `batch` (T8): a batch with something still to save, for the cockpit to keep in memory and hand back as `pending`. `watch_only`
 * (Delivery 3a-1): an AI-mode batch was saved; nothing was started or armed (AI mode only watches in this version). */
export type SetupCardResult = { kind: "armed_step" } | { kind: "watch_only" } | { kind: "left"; reason: string; batch?: SetupBatch }
  | { kind: "partial"; saved: string[]; failed: string; batch: SetupBatch };

/** T8: the saved state of each batch item as the runner reports it. `unknown`: the read failed (never counted as saved or as "to save"
 * on a resume: a save whose outcome cannot be read is not sent again). */
export interface SetupSavedState {
  /** Delivery 2 A.5: `revisionId` (the confirmed revision) and `exit` (privateRuleExitSnapshot of it); absent when they cannot be read. */
  rules: "empty" | "unknown" | { text?: string; lines: string[]; directiveAmountSol?: string; revisionId?: string;
    exit?: { stopLossBps: number; takeProfitLevels: number };
    /** Delivery 3a-1: present for a judgment revision (its marker), with what the START card shows of it. */
    judgment?: SetupJudgmentView;
    /** L4: setupReadingsKey of the head's confirmed readings (compiler 1.7.0); absent for every other head. */
    readings?: string;
    /** Review R1 I4: what the START card shows of a saved 1.7.0 head's confirmed readings (setupSavedReadings); absent for every other head. */
    readingsView?: { readings: readonly SetupReading[]; absent: SetupReadingsRead["absent"] };
    /** Stage K (TK2, display only): the head's stated max open positions; absent: none stated. */
    maxPositions?: number };
  approval: "automatic" | "required" | "unknown";
  /** `guardrails`: the signed guardrails are the limits (guardrails mode has no limits item). Stage K: `openTotal` and `dailyLoss` only when set. */
  limits: "unset" | "unknown" | "guardrails" | ({ perTrade: PrivateCapChoice; daily: PrivateCapChoice } & PrivateKernelLimits);
  sizing: "missing" | "unknown" | { amountSol: string; slippageBps: string };
  /** `unset`: the sources were never saved (revision 0). */
  sources: "unset" | "unknown" | { ids: string[] };
  /** Stage K (TK2): the AI daily cost now (micro-USD); absent or `unknown`: it cannot be read (the card then does not ask it). */
  budget?: "unknown" | { limitMicroUsd: number };
}
/** T7/T8: one setup batch: the values the summary shows and each save sends, kept in memory only while a save stopped part way. A
 * value that is absent is not part of the batch (its item is shown from the saved state, or not at all). */
export interface SetupBatch {
  mode: "legacy" | "guardrails";
  /** Delivery 3a-1: an AI-mode batch (judgment tier): its summary shows the START card blocks, no `none` limit, no buy size, and START
   * saves only (nothing is started or armed). Absent: legacy, unchanged. */
  judgment?: true;
  /** `lines`: the code-built "what the agent will do" lines the summary showed (never model text). `exit` (Delivery 2 A.5): the stop-loss
   * and take-profit count the same compilation gives arming (privateRuleExitSnapshot); absent when it has no executable exit. */
  rules?: { text: string; compiled: SetupCompiledRules; lines: string[]; exit?: { stopLossBps: number; takeProfitLevels: number };
    /** Delivery 3a-1: the judgment view of an AI-mode batch's compilation. */
    judgment?: SetupJudgmentView;
    /** Delivery 3a-2 (display only): the owner's own directive and the sentences the program appended to it from the owner's answers (the
     * stop, max positions, lifted filters); `text` is the whole source that is saved and bound by the digests. */
    own?: string; added?: string[];
    /** L4 (design 2.4, 2.6): the confirmed readings the START compile carries (`overrides`, canonical) and what the card shows of them. */
    readings?: { overrides: BehaviorRuleReadingOverride[]; shown: readonly SetupReading[]; absent: SetupReadingsRead["absent"] };
    /** Stage K (TK2, display only): the max open positions the saved text states; absent: none. */
    maxPositions?: number;
    /** Delivery 3b T11 (display only): the open AI positions the AI daily cost can check (deps.reviewCapacity), read while AI sells are on;
     * absent: not read or not readable (the line is left out). */
    reviewCapacity?: number };
  /** `fixed`: the SOL amounts the summary showed (a percentage already fixed into SOL). `kernel` (stage K): the kernel limits the owner
   * changed (absent keys keep the stored value). */
  limits?: { perTrade: string; daily: string; fixed: PrivateSpendCapQuote; kernel?: SetupKernelLimits };
  /** Stage K (TK2): a new AI daily cost the owner typed (absent: it stays as it is). */
  budget?: { usd: string; microUsd: number };
  /** `fromStrategy`: the strategy states the amount (no question was asked). */
  sizing?: { amountSol: string; slippageBps: string; fromStrategy: boolean };
  /** The launchpads by id and name; absent: the catalog could not be read, so the sources stay as they are. */
  sources?: { ids: string[]; names: string[] };
  /** Guardrails mode: the review lines under the signed guardrails and the guardrails summary line (display only). */
  guarded?: { lines: string[]; summary: string };
}
type ItemState = "saved" | "to_save" | "absent" | "unknown";

class Leave extends Error { constructor(readonly reason: string, readonly batch?: SetupBatch) { super(reason); } }

/** T7: a long review shown from its first line, its one typed answer asked only once the last line was on screen (the card host); a
 * plain io writes the text and asks. */
async function reviewThenAsk(io: CockpitIo, text: string, question: string): Promise<string | null> {
  // 0.13.0 U1: the summary is step 10 of the shown list (setup-steps.ts SETUP_DISPLAY_STEPS).
  io.step?.(10);
  if (io.review) return io.review(text, question);
  await io.write(text);
  return io.ask(question);
}
const LEFT_BEFORE_CONFIRM = "Setup left before the confirmation. Nothing was saved.";
/** Review F2: the second answer of a summary shown again: drop the kept values and ask the questions for what is left (nothing is sent). */
export const SETUP_CHANGE_ANSWER = "CHANGE";
const CHANGE_RESTART = "\nSetup: the questions for what is left, again. Nothing was sent.\n";
/** The same card deps without the kept batch (CHANGE dropped it). */
function withoutPending(deps: SetupCardDeps): SetupCardDeps { const next = { ...deps }; delete next.pending; return next; }
const NOT_READABLE = "Some saved settings cannot be read right now, so setup cannot continue safely. Nothing more was sent; open the setup card again in a moment.";
/** Two SOL amounts as the runner stores them (0.05 and 0.050 are the same buy). */
function sameSol(left: string, right: string): boolean {
  try { const a = parsePrivateCapArgument(left), b = parsePrivateCapArgument(right); return a.kind === "lamports" && b.kind === "lamports" && a.lamports === b.lamports; }
  catch { return false; }
}
function sameIds(left: readonly string[], right: readonly string[]): boolean { return [...left].sort().join(",") === [...right].sort().join(","); }
/** Each batch item's state: saved when the runner reports it as the batch has it (or, with no batch value, as saved at all). */
function batchStates(batch: SetupBatch, saved: SetupSavedState): Record<SetupBatchItemId, ItemState> {
  const of = (present: boolean, matches: boolean | undefined, unknown: boolean, inBatch: boolean): ItemState =>
    unknown ? "unknown" : present && matches !== false ? "saved" : inBatch ? "to_save" : "absent";
  const limits = saved.limits;
  // Delivery 3a-1: an AI-mode batch's strategy is saved only once the head is a judgment revision of the same text (a switch from a legacy
  // head saves it), and a new strategy revision needs its approval setting saved again after it. Legacy batches are unchanged.
  // L4: a batch with confirmed readings is saved only once the head carries exactly those readings (and one without them only on a head
  // without readings), so a same-text head of another compile never hides the readings save.
  const rules = of(typeof saved.rules === "object", batch.judgment && batch.rules && typeof saved.rules === "object"
    ? saved.rules.judgment !== undefined && saved.rules.text === batch.rules.text.replace(/\s+/g, " ").trim()
      && (batch.rules.readings === undefined ? saved.rules.readings === undefined : saved.rules.readings === setupReadingsKey(batch.rules.readings.overrides))
    : undefined,
  saved.rules === "unknown", batch.rules !== undefined);
  return {
    rules,
    approval: saved.approval === "unknown" ? "unknown" : batch.judgment && rules === "to_save" ? "to_save" : saved.approval === "automatic" ? "saved" : "to_save",
    // Stage K (D-20261202-02): a kernel limit the batch changed is saved only once the runner reports it as the batch has it.
    limits: batch.mode === "guardrails" ? "absent" : of(typeof limits === "object" || limits === "guardrails",
      typeof limits === "object" && batch.limits ? samePrivateCap(limits.perTrade, batch.limits.fixed.perTrade) && samePrivateCap(limits.daily, batch.limits.fixed.daily)
        && (["openTotal", "dailyLoss"] as const).every((key) => {
          const choice = batch.limits?.kernel?.[key];
          return choice === undefined || kernelAfter(limits[key], choice)?.lamports === limits[key]?.lamports;
        }) : undefined,
      limits === "unknown", batch.limits !== undefined),
    sizing: of(typeof saved.sizing === "object", typeof saved.sizing === "object" && batch.sizing
      ? sameSol(saved.sizing.amountSol, batch.sizing.amountSol) && saved.sizing.slippageBps === batch.sizing.slippageBps : undefined,
    saved.sizing === "unknown", batch.sizing !== undefined),
    // Stage K (TK2): only a batch with a new AI daily cost has this item (never `unknown` or `saved` otherwise, so no other card changes).
    budget: batch.budget === undefined ? "absent" : saved.budget === "unknown" ? "unknown"
      : saved.budget?.limitMicroUsd === batch.budget.microUsd ? "saved" : "to_save",
    // An unreadable source state is sent again (setting the same launchpads is harmless); without a batch value it is not shown.
    sources: batch.sources === undefined ? "absent" : typeof saved.sources === "object" && sameIds(saved.sources.ids, batch.sources.ids) ? "saved" : "to_save",
  };
}
/** Facts the summary shows that this card does not save. */
interface SummaryExtras { ceiling?: { perTradeLamports: string; dailyLamports: string }; facts: { model?: string; budget?: string };
  address?: string; balance?: bigint;
  /** Delivery 3a-2: an AI-mode card under the execution switch (REAL BUYS; START saves and starts). */
  executing?: true;
  /** Delivery 3b T11: AI sells are on (the model exits switch with the execution switch): the AI SELLS blocks are shown. */
  sells?: true;
  /** The agent is armed now (legacy card only: it stays armed while the changes are saved). An AI-mode card is refused while armed
   * (D-20261129-30). */
  armed?: true }
/** The ending block of a legacy summary for an armed agent (CONFIRM only): it is not switched off, so the old "nothing trades until you arm"
 * sentence would be false. D-20261129-30 (review A F-2): each line is its own change (runner/private-change-entries.ts), so new buys can
 * resume after one line is saved, before the rest, under what is saved so far; the text says so. */
function armedEndingLines(): string[] {
  return ["THIS AGENT IS ALREADY ARMED", "    It stays armed while this is saved. The lines are saved one at a time: new buys pause while each one is "
    + "saved and can start again after it, before the rest is saved, under what is saved so far and only while the arming checks pass. If a "
    + "save stops part way, new buys may already be running under the lines saved before it (the cockpit shows PAUSED while they are paused). "
    + "Exits keep running.", ""];
}
/** T7 (design 5f): the one summary of the batch, code-built from the compiled rules and the typed values (never model text). On a resume
 * each item says `✓ already saved` or `to save`. */
function batchSummary(agentId: string, batch: SetupBatch, saved: SetupSavedState, states: Record<SetupBatchItemId, ItemState>, extras: SummaryExtras,
  change = false, start?: SetupStart): string {
  const resumed = SETUP_BATCH_ITEMS.some((item) => states[item.id] === "saved");
  const mark = (id: SetupBatchItemId): string => (!resumed ? "" : states[id] === "saved" ? "   ✓ already saved" : states[id] === "to_save" ? "   to save" : "");
  const rules = typeof saved.rules === "object" && states.rules === "saved" ? { text: saved.rules.text, lines: saved.rules.lines } : batch.rules;
  const savedLimits = typeof saved.limits === "object" ? saved.limits : undefined;
  const perTrade = states.limits === "saved" && savedLimits ? limitSummary(savedLimits.perTrade, null) : batch.limits ? limitSummary(batch.limits.fixed.perTrade, batch.limits.fixed.perTradeBasis) : undefined;
  const daily = states.limits === "saved" && savedLimits ? limitSummary(savedLimits.daily, null) : batch.limits ? limitSummary(batch.limits.fixed.daily, batch.limits.fixed.dailyBasis) : undefined;
  const sizing = states.sizing === "saved" && typeof saved.sizing === "object" ? { ...saved.sizing, fromStrategy: false } : batch.sizing;
  const row = (label: string, value: string, note = ""): string => `    ${label.padEnd(20)} ${value}${note}`;
  const hub = ", plus the Telegram and Discord sources on your Hub page";
  const sources = batch.sources ? `${batch.sources.names.length ? batch.sources.names.join(", ") : "no source"}${hub}`
    : typeof saved.sources === "object" ? `${saved.sources.ids.length ? saved.sources.ids.join(", ") : "no source"} (saved earlier)${hub}`
      : `as they are now (the list could not be read)${hub}`;
  if (batch.judgment) {
    // Delivery 3a-1 (plan section 2.4): the AI-mode START card. Its blocks are code-built (cockpit-judgment.ts); START saves only.
    const savedRules = typeof saved.rules === "object" && states.rules === "saved" ? saved.rules : undefined;
    // L4: a batch with readings shows its own view (the unseen conditions come from its needs-data readings, never the word readers).
    const view = (batch.rules?.readings ? batch.rules.judgment : savedRules ? savedRules.judgment : batch.rules?.judgment) ?? { statements: [], factless: [] };
    const phrase = start?.phrase ?? `CONFIRM ${agentId}`;
    const executing = extras.executing === true;
    const again = change ? ` Type ${SETUP_CHANGE_ANSWER} to answer the questions for what is left again (nothing is sent).` : "";
    // Delivery 3a-2 (plan 2.2 T6): the buys a multiple in the owner's words asks for above the most per buy are named (skipped, never lowered).
    const eachLamports = sizing && !sizing.fromStrategy ? sizingLamports(agentId, sizing.amountSol, sizing.slippageBps) : undefined;
    const perTradeChoice = states.limits === "saved" && savedLimits ? savedLimits.perTrade : batch.limits?.fixed.perTrade;
    const maxLamports = perTradeChoice?.kind === "lamports" ? BigInt(perTradeChoice.lamports) : undefined;
    // L4: with readings, a size above the most per buy is named on its reading line (the word reader only checked the text, D-20261129-24).
    // Review R1 I4: a saved 1.7.0 head shown without a rules item (a restart) uses its confirmed readings, never the word readers.
    const shownReadings = batch.rules?.readings ? { readings: batch.rules.readings.shown, absent: batch.rules.readings.absent }
      : batch.rules === undefined ? savedRules?.readingsView : undefined;
    const sizeNotes = eachLamports === undefined || shownReadings ? [] : judgmentSizeNotes(view, eachLamports, maxLamports);
    const stopBps = batch.rules?.exit?.stopLossBps ?? (batch.rules === undefined ? savedRules?.exit?.stopLossBps : undefined);
    const stopPct = stopBps !== undefined ? (stopBps / 100).toFixed(2).replace(/\.?0+$/, "") : undefined;
    // Delivery 3b T11: AI sells on (model exits with execution): each confirmed sell reading says how it sells, and the AI SELLS blocks follow.
    const sellsOn = executing && extras.sells === true;
    // Review R1 N4: a saved head's readings defer to this card's limit and stop rows (they may be asked again) and say their marks are not kept.
    const readingsBlock = shownReadings ? [...judgmentReadingsBlock({ readings: shownReadings.readings, absent: shownReadings.absent,
      ...(batch.rules?.readings ? {} : { stage: "saved" as const }),
      ...(eachLamports !== undefined ? { perBuy: eachLamports, perBuySol: sizing!.amountSol } : sizing ? { perBuySol: sizing.amountSol } : {}),
      ...(maxLamports !== undefined ? { max: maxLamports } : {}),
      ...(stopPct !== undefined ? { stopPct } : {}), ...(sellsOn ? { sellsOn: true } : {}) })] : [];
    // D-20261202-08: a head without confirmed readings (1.5.0, 1.6.0) says no AI sell happens and shows no delegated-exit line.
    const sells = sellsOn ? judgmentSellBlocks({ readings: shownReadings?.readings, ...(stopPct !== undefined ? { stopPct } : {}),
      ...(batch.rules?.reviewCapacity !== undefined ? { capacity: batch.rules.reviewCapacity } : {}) }) : undefined;
    // The owner's own words and the sentences the program appended stay apart while the batch holds both; a saved head read back alone (a
    // restart) cannot be split, so its line says so.
    const collapse = (text: string | undefined): string | undefined => text?.replace(/\s+/g, " ").trim();
    const split = batch.rules?.own !== undefined && (!savedRules || collapse(savedRules.text) === collapse(batch.rules.text)) ? batch.rules : undefined;
    const shownRules: { text: string | undefined; added?: string[]; saved: boolean } = split ? { text: split.own, ...(split.added ? { added: split.added } : {}), saved: false }
      : { text: savedRules ? rules?.text : batch.rules?.own ?? rules?.text, saved: savedRules !== undefined };
    // Execution switch on (D-20261128-06 limits above): START saves and starts as the legacy card does (an armed agent never reaches this
    // card, D-20261129-30); without the start command CONFIRM and today's arm card. Off: START saves only (unchanged).
    // Stage K (TK2, plan 12.2): every kernel value in one block, code-built from the batch and the runner's saved state (a kept value is the
    // saved one, never "no limit").
    const kernelNow = (key: "openTotal" | "dailyLoss"): PrivateKernelCap | undefined => kernelAfter(savedLimits?.[key], batch.limits?.kernel?.[key]);
    const openTotal = kernelNow("openTotal"), dailyLoss = kernelNow("dailyLoss");
    const maxPositions = batch.rules ? batch.rules.maxPositions : savedRules?.maxPositions;
    const unbreakable = [
      ...(stopBps !== undefined ? [`Stop-loss: ${(stopBps / 100).toFixed(2).replace(/\.?0+$/, "")}% (the program sells a coin that falls this far, even when the AI cannot run)`] : []),
      `Max coins at once: ${maxPositions !== undefined ? String(maxPositions) : "no limit"}`,
      `Max in open trades: ${openTotal ? lamportsToSol(openTotal.lamports) : "no limit"}`,
      `Daily loss stop: ${dailyLoss ? `${lamportsToSol(dailyLoss.lamports)} (${PRIVATE_KERNEL_DAY_LOSS_WORDS}; sells keep running)` : "no limit"}`,
      `AI budget: ${batch.budget ? formatPrivateModelUsd(batch.budget.microUsd) : extras.facts.budget ?? "as it is now (not readable right now)"} a day`
        + `${extras.facts.model ? ` (${extras.facts.model})` : ""}, billed by your provider${mark("budget")}`];
    const ending = executing && start ? [...cockpitStartingLines(start.rpcHost), "",
      `Type ${phrase} to save ${resumed ? "the rest" : "all of this"} and start live trading.${again} Any other answer saves nothing and starts nothing.`]
      : executing ? ["NOT IN THIS CONFIRMATION",
        "    Arming. Nothing trades until you arm it in the last step (its own review, typed ARM and your passphrase).", "",
        `Type exactly ${phrase} to save ${resumed ? "the rest" : "all of this"}.${again} Any other answer saves nothing.`]
        : [`Type ${phrase} to save ${resumed ? "the rest" : "all of this"}. AI mode only watches in this version: ${phrase} arms nothing and buys nothing.`
          + `${again} Any other answer saves nothing.`];
    return ["", `Confirm what ${agentId} will do`,
      "This step asks for: a typed phrase · your passphrase (at most once, only if the runner asks for it).",
      resumed ? "Lines marked ✓ already saved stay as they are; only the lines marked to save are sent." : "Nothing below is saved yet.", "",
      ...judgmentStartBlocks({ text: shownRules.text, view, capsRow: perTrade && daily ? `Max per buy ${perTrade} · Max per day ${daily} (the day resets at 00:00 UTC)` : undefined,
        codeLines: rules?.lines ?? [], sources, marks: { rules: mark("rules"), limits: mark("limits"), sources: mark("sources") },
        ...(shownRules.added?.length ? { added: shownRules.added } : {}), ...(executing ? { executing: true } : {}),
        ...(shownRules.saved && batch.rules === undefined ? { savedAlone: true } : {}), unseen: batch.rules !== undefined ? true : "saved",
        ...(readingsBlock.length ? { readings: readingsBlock } : {}), unbreakable, ...(sells ? { sells } : {}) }), "",
      "MONEY",
      ...(sizing ? [sizing.fromStrategy ? row("Buy size", `${sizing.amountSol} SOL`, ` (from your strategy)${mark("sizing")}`)
        : row("Buy size", setupJudgmentSizing(`${sizing.amountSol} SOL`), mark("sizing"))] : []),
      ...sizeNotes.map((note) => `    ${note}`),
      row("Price tolerance", slippagePercent(sizing?.slippageBps ?? SETUP_DEFAULTS.slippageBps), " (change later in Settings)"),
      ...(extras.ceiling ? [row("Signed ceiling", `${lamportsToSol(extras.ceiling.perTradeLamports)} per buy · ${lamportsToSol(extras.ceiling.dailyLamports)} per day`)] : []),
      ...(extras.address ? [row("Trading wallet", `${extras.address}${extras.balance === undefined ? "" : ` · ${solText(extras.balance)}`}`)] : []), "",
      `HOW IT DECIDES${mark("approval")}`, `    By itself inside these limits, without asking you before each trade.${executing ? "" : " In this version it only watches."}`, "",
      ...ending, ownerTextLine("type", phrase), ""].join("\n");
  }
  return ["", `Confirm what ${agentId} will do`,
    "This step asks for: a typed phrase · your passphrase (at most once, only if the runner asks for it).",
    resumed ? "Lines marked ✓ already saved stay as they are; only the lines marked to save are sent." : "Nothing below is saved yet.", "",
    `STRATEGY (your words)${mark("rules")}`, ...(rules?.text !== undefined ? [`    ${rules.text}`] : ["    (saved earlier)"]), "",
    "WHAT THE AGENT WILL DO (written by the program, not by the AI model)",
    ...(batch.guarded && states.rules !== "saved" ? batch.guarded.lines : rules?.lines ?? []).map((line) => `    ${line}`), "",
    "MONEY",
    ...(sizing ? [row("Buy size", `${sizing.amountSol} SOL`, `${sizing.fromStrategy ? " (from your strategy)" : ""}${mark("sizing")}`)] : []),
    ...(batch.mode === "guardrails" ? (batch.guarded ? [row("Signed limits", batch.guarded.summary)] : [])
      : [...(perTrade ? [row("Max per buy", perTrade, mark("limits"))] : []), ...(daily ? [row("Max per day", daily, " (the day resets at 00:00 UTC)")] : []),
        // Stage K (review K-2): a saved most in open trades or daily loss stop is shown (START compares it with the runner's check).
        ...((kernel) => [...(kernel?.openTotal ? [row("Max in open trades", lamportsToSol(kernel.openTotal.lamports))] : []),
          ...(kernel?.dailyLoss ? [row("Daily loss stop", `${lamportsToSol(kernel.dailyLoss.lamports)} (${PRIVATE_KERNEL_DAY_LOSS_WORDS}; sells keep running)`)] : [])])(
          shownKernelLimits(batch, saved))]),
    row("Price tolerance", slippagePercent(sizing?.slippageBps ?? SETUP_DEFAULTS.slippageBps), " (change later in Settings)"),
    ...(extras.ceiling ? [row("Signed ceiling", `${lamportsToSol(extras.ceiling.perTradeLamports)} per buy · ${lamportsToSol(extras.ceiling.dailyLamports)} per day`)] : []),
    ...(extras.facts.budget ? [row("AI budget", `${extras.facts.budget} a day${extras.facts.model ? ` (${extras.facts.model})` : ""}, billed by your provider`)] : []),
    ...(extras.address ? [row("Trading wallet", `${extras.address}${extras.balance === undefined ? "" : ` · ${solText(extras.balance)}`}`)] : []), "",
    `HOW IT TRADES${mark("approval")}`, "    By itself, inside these limits. It does not ask you before each trade. Every safety check still applies.", "",
    `LOOKS FOR TOKENS ON${mark("sources")}`, `    ${sources}`, "",
    ...(start ? [...cockpitStartingLines(start.rpcHost), "",
      `Type ${start.phrase} to save ${resumed ? "the rest" : "all of this"} and start live trading.${change ? ` Type ${SETUP_CHANGE_ANSWER} to answer the questions for what is left again (nothing is sent).` : ""} `
        + "Any other answer saves nothing and starts nothing.", ownerTextLine("type", start.phrase), ""]
      : [...(extras.armed ? armedEndingLines() : ["NOT IN THIS CONFIRMATION",
        "    Arming. Nothing trades until you arm it in the last step (its own review, typed ARM and your passphrase).", ""]),
        `Type exactly CONFIRM ${agentId} to save ${resumed ? "the rest" : "all of this"}.${change ? ` Type ${SETUP_CHANGE_ANSWER} to answer the questions for what is left again (nothing is sent).` : ""} `
          + "Any other answer saves nothing.", ownerTextLine("type", `CONFIRM ${agentId}`), ""])].join("\n");
}
/** Delivery 2 A.2: the START card's phrase and connection row (legacy card with `deps.start` only). `judgment` (Delivery 3a-1): an AI-mode
 * card's START, which saves only (no connection row, nothing is started). */
interface SetupStart { phrase: string; rpcHost: string | undefined; judgment?: true }
/** `START`, or `START <agent>` when the runner has more than one agent. */
export function setupStartPhrase(agentId: string, multipleAgents: boolean): string { return multipleAgents ? `START ${agentId}` : "START"; }
/** The typed START: compared after trim and with inner whitespace collapsed to one space. The word START is case-insensitive; the agent
 * part of `START <agent>` is compared exactly (agent IDs are case-sensitive). An empty answer (Enter) is never START. */
export function isSetupStartAnswer(answer: string | null, phrase: string): boolean {
  if (answer === null) return false;
  const typed = answer.trim().replace(/\s+/g, " ");
  if (typed === "") return false;
  const space = phrase.indexOf(" ");
  if (space < 0) return typed.toUpperCase() === phrase.toUpperCase();
  return typed.slice(0, space).toUpperCase() === phrase.slice(0, space).toUpperCase() && typed.slice(space) === phrase.slice(space);
}
/** What the summary the owner typed START on showed (its item states and the saved state it read). */
interface SetupShownAt { states: Record<SetupBatchItemId, ItemState>; saved: SetupSavedState }
/** T7/T8: the one typed CONFIRM <agent> for the batch, then each item still to save through its own command, in order. A save that
 * stops offers the same summary again (what is saved, what is left, a new typed CONFIRM) in this card; Esc keeps the batch for later.
 * True when every item of the batch is saved. */
async function confirmSetupBatch(deps: SetupCardDeps, batch: SetupBatch, first: SetupSavedState, extras: SummaryExtras, resumed: boolean,
  start?: SetupStart): Promise<true | "change" | SetupCardResult | { started: SetupShownAt }> {
  const { io, agentId } = deps;
  const phrase = start ? start.phrase : `CONFIRM ${agentId}`;
  let saved = first;
  // Review F2: a summary shown again (a kept batch, or after a stopped save) can be dropped with CHANGE, and a percentage limit still to save
  // is fixed into SOL again from the balance now, so the save reproduces the SOL amount the summary shows.
  let again = resumed;
  const save = (id: SetupBatchItemId): Promise<SetupApplyResult> => {
    switch (id) {
      case "rules": return deps.apply.rules(batch.rules!.text, batch.rules!.compiled, batch.mode === "guardrails" ? { stopLossOptional: true }
        : batch.judgment ? { judgment: true, ...(batch.rules!.readings ? { readings: batch.rules!.readings.overrides } : {}) } : undefined);
      case "approval": return deps.apply.approvalOff();
      case "limits": return batch.limits!.kernel ? deps.apply.limits(batch.limits!.perTrade, batch.limits!.daily, batch.limits!.fixed, batch.limits!.kernel)
        : deps.apply.limits(batch.limits!.perTrade, batch.limits!.daily, batch.limits!.fixed);
      case "sizing": return deps.apply.sizing(batch.sizing!.amountSol, batch.sizing!.slippageBps);
      case "budget": return deps.apply.budget ? deps.apply.budget(batch.budget!.usd) : Promise.resolve({ ok: false, text: "this card cannot save the AI budget." });
      case "sources": return deps.apply.sources(batch.sources!.ids);
    }
  };
  for (;;) {
    const states = batchStates(batch, saved);
    if (SETUP_BATCH_ITEMS.some((item) => states[item.id] === "unknown")) throw new Leave(NOT_READABLE, batch);
    const todo = SETUP_BATCH_ITEMS.filter((item) => states[item.id] === "to_save");
    const done = SETUP_BATCH_ITEMS.filter((item) => states[item.id] === "saved").map((item) => item.label);
    if (!todo.length) return true;
    if (again && batch.limits && states.limits === "to_save" && [batch.limits.perTrade, batch.limits.daily].some((value) => parsePrivateCapArgument(value).kind === "percent")) {
      batch.limits.fixed = await fixLimits(io, deps, batch.limits.perTrade, batch.limits.daily, batch);
      const perTrade = batch.limits.fixed.perTrade;
      const size = batch.sizing && states.sizing === "to_save" ? sizingLamports(agentId, batch.sizing.amountSol, batch.sizing.slippageBps) : undefined;
      if (perTrade.kind === "lamports" && size !== undefined && size > BigInt(perTrade.lamports)) {
        await io.write(`A buy of ${batch.sizing!.amountSol} SOL is above that Max per buy now. Nothing was sent; answer the questions for what is left again.\n`);
        deps.forgetProof?.();
        return "change";
      }
      // Stage K: the most in open trades the save would keep or set is never below the per-buy limit fixed now (the ledger refuses it).
      const openTotal = kernelAfter(typeof saved.limits === "object" ? saved.limits.openTotal : undefined, batch.limits.kernel?.openTotal);
      if (perTrade.kind === "lamports" && openTotal && BigInt(openTotal.lamports) < BigInt(perTrade.lamports)) {
        await io.write(`${PRIVATE_KERNEL_OPEN_TOTAL_BELOW_TEXT} Nothing was sent; answer the questions for what is left again.\n`);
        deps.forgetProof?.();
        return "change";
      }
    }
    const answer = await reviewThenAsk(io, batchSummary(agentId, batch, saved, states, extras, again, start), phrase);
    if (again && answer?.trim().toUpperCase() === SETUP_CHANGE_ANSWER) {
      deps.forgetProof?.();
      return "change";
    }
    if (start ? !isSetupStartAnswer(answer, phrase) : answer !== phrase) {
      deps.forgetProof?.();
      const reason = done.length ? "Not confirmed. Nothing more was saved." : "Not confirmed. Nothing was saved.";
      await io.write(`${reason}\n`);
      return { kind: "left", reason, ...(done.length ? { batch } : {}) };
    }
    let stopped = false;
    for (const item of todo) {
      let result: SetupApplyResult;
      // A save that throws is not known to be unsaved: the read-back below decides.
      try { result = await save(item.id); } catch { result = { ok: false, text: "", unknown: true }; }
      if (result.ok) { await io.write(`${ownerTextLine("ok", `Saved       ${item.label}`)}\n`); done.push(item.label); continue; }
      // Review F3: read back what the runner now reports before wording anything (a lost reply may have saved it after all).
      if (result.unknown) await io.write(`· ${item.label}: not confirmed yet; checking what the runner saved.\n`);
      let now: SetupSavedState | undefined;
      try { now = await deps.saved(); } catch { now = undefined; }
      const after = now ? batchStates(batch, now) : undefined;
      if (now) saved = now;
      // A refusal is the runner's own answer (nothing saved); only an unknown outcome is decided by the read-back.
      if (result.unknown && after?.[item.id] === "saved") { await io.write(`${ownerTextLine("ok", `Saved       ${item.label} (checked)`)}\n`); done.push(item.label); continue; }
      // Review F1: a save that did not succeed drops the cached passphrase (it may be the reason), so the next typed CONFIRM asks again.
      deps.forgetProof?.();
      if (!after || SETUP_BATCH_ITEMS.some((other) => after[other.id] === "unknown")) throw new Leave(NOT_READABLE, batch);
      let armed: boolean | undefined = false;
      if (deps.armed) { try { armed = await deps.armed(); } catch { armed = undefined; } }
      // U5 (spec 1.9): the card draws the role marks (✓, ×); no hand-written mark.
      await io.write(`${ownerTextLine("err", `Not saved   ${item.label}: ${result.unknown || !result.text ? "the runner did not confirm it, and it is not saved now." : result.text}`)}\n`
        + `The rest was not sent.${armed === false ? " Nothing is trading." : ""}\n`);
      // 0.13.0 U2 (spec 2.12): numbered; Enter shows what is left (a read of the summary: nothing is sent again by itself).
      await io.write(`\n${choiceLines(SETUP_RETRY_CHOICES).join("\n")}\n\n`);
      let later = false;
      for (;;) {
        const retry = await io.ask(SETUP_RETRY_QUESTION);
        if (retry === null) { later = true; break; }
        const index = readChoice(retry, 2, 0);
        if (index !== undefined) { later = index === 1; break; }
        await io.write(`${choiceNotListed(2)}\n`);
      }
      if (later) return { kind: "partial", saved: done, failed: item.label, batch };
      stopped = true; break;
    }
    if (!stopped) return start ? { started: { states, saved } } : true;
    again = true;
  }
}

/** 0.13.0 U2 (spec 2.12): the choices after a save that stopped part way (the summary of what is left, or later from the chat). */
export const SETUP_RETRY_QUESTION = choicePrompt("What now?", 2, 0);
export const SETUP_RETRY_CHOICES = Object.freeze([
  { label: "Show what is left", effect: "The summary of the unsaved parts, with the phrase to type again." },
  { label: "Later", effect: "Back to the chat. Ctrl+E opens this again." }]);
/** Delivery 2 A.3/A.4: what the START summary showed, as the arm command compares it. A string: the plain reason it cannot be built from
 * what was shown and read back (START then falls back to today's arm card). */
function startShown(agentId: string, batch: SetupBatch, at: SetupShownAt, now: SetupSavedState, extras: SummaryExtras,
  rpcHost: string | undefined): PrivateStartShown | string {
  const shownLimits = at.states.limits === "saved" && typeof at.saved.limits === "object"
    ? { perTrade: at.saved.limits.perTrade, daily: at.saved.limits.daily, perTradeBasis: null, dailyBasis: null }
    : batch.limits ? { perTrade: batch.limits.fixed.perTrade, daily: batch.limits.fixed.daily, perTradeBasis: batch.limits.fixed.perTradeBasis,
      dailyBasis: batch.limits.fixed.dailyBasis } : undefined;
  const sizing = at.states.sizing === "saved" && typeof at.saved.sizing === "object" ? at.saved.sizing : batch.sizing;
  const exit = (at.states.rules === "saved" || !batch.rules) && typeof at.saved.rules === "object" ? at.saved.rules.exit : batch.rules?.exit;
  const revisionId = typeof now.rules === "object" ? now.rules.revisionId : undefined;
  if (!shownLimits) return "the limits could not be compared with the runner's check";
  if (!sizing || !/^[0-9]+$/.test(sizing.slippageBps)) return "the buy size could not be compared with the runner's check";
  if (!exit) return "the stop loss of the strategy could not be compared with the runner's check";
  if (!revisionId) return "the saved strategy could not be read back";
  const kernel = shownKernelLimits(batch, at.saved);
  return { agentId, walletAddress: extras.address, ...shownLimits, sizingAmountSol: sizing.amountSol, sizingSlippageBps: Number(sizing.slippageBps),
    stopLossBps: exit.stopLossBps, takeProfitLevels: exit.takeProfitLevels, rulesRevisionId: revisionId, rpcHost, maxFeeBps: PRIVATE_START_MAX_FEE_BPS,
    ...(kernel ? { kernel } : {}) };
}
/** The per-agent, per-second limit of the sources read, plus a margin. */
const SOURCES_RETRY_MS = 1_100;
/** Delivery 2 A.3 after the typed START and the saves: read everything back by code, then the one arm command's START path. Anything that
 * does not start writes "Saved, not started: <reason>." and runs today's arm card (its seal, Hub approval, review and typed ARM <agent>);
 * an unknown arm outcome (and an exits-only reply) writes its row and never falls back. */
async function startAfterSaves(deps: SetupCardDeps, batch: SetupBatch, at: SetupShownAt, extras: SummaryExtras, rpcHost: string | undefined): Promise<void> {
  const { io, agentId } = deps;
  let now: SetupSavedState;
  try { now = await deps.saved(); } catch { throw new Leave(NOT_READABLE); }
  const after = batchStates(batch, now);
  // The sources are not part of the runner's check (no row compares them; the settings seal covers them) and their read is a runner-signed
  // Balchemy query limited to one per agent per second, so right after their save it may not answer. Review F5: that read is tried once
  // more after the limit; a read that stays unanswered never holds START (their own save already answered), but one that reads back
  // different from what the card showed does. Every other item must read back as saved.
  const gated = SETUP_BATCH_ITEMS.filter((item) => item.id !== "sources");
  if (gated.some((item) => after[item.id] === "unknown")) throw new Leave(NOT_READABLE);
  const notSaved = gated.some((item) => after[item.id] === "to_save");
  const shownSources = batch.sources?.ids ?? (typeof at.saved.sources === "object" ? at.saved.sources.ids : undefined);
  let sourcesNow = now.sources;
  if (sourcesNow === "unknown" && shownSources !== undefined) {
    try { await deps.sleep(SOURCES_RETRY_MS, new AbortController().signal); sourcesNow = (await deps.saved()).sources; } catch { sourcesNow = "unknown"; }
  }
  const sourcesDiffer = shownSources !== undefined && (sourcesNow === "unset" ? shownSources.length > 0
    : typeof sourcesNow === "object" && !sameIds(sourcesNow.ids, shownSources));
  const shown = notSaved ? "a saved setting does not read back as the summary showed it"
    : sourcesDiffer ? "the sources read back differently from the summary"
      : startShown(agentId, batch, at, now, extras, rpcHost);
  if (typeof shown === "string") { await io.write(`Saved, not started: ${shown}.\n`); await deps.arm(); return; }
  await io.write("\nEverything is saved. Starting live trading.\n");
  const result = await deps.start!(shown);
  if (result.kind !== "start_held") return;
  await io.write(`Saved, not started: ${cockpitStartHeldText(result)}.\n`);
  await deps.arm();
}

/** 0.13.0 U2 (spec 1.2): a question's place in its step, for the `Question y of n` line. */
type QuestionPlace = { index?: number; count?: number };
/** The signal-source step of both setup cards: the live launchpads by number (undefined: the catalog could not be read; sources unchanged). */
/** 0.13.0 U1: the sources question (no Enter default). */
export const SETUP_SOURCES_QUESTION = "Sources by number, comma separated, or none: ";
async function sourcesStep(io: CockpitIo, ask: (question: string) => Promise<string>, deps: Pick<SetupCardDeps, "launchpads">,
  place: QuestionPlace = {}): Promise<SetupBatch["sources"]> {
  io.step?.(8);
  let launchpadIds: SetupBatch["sources"];
  const catalog = await deps.launchpads();
  if (!catalog) await io.write("\nThe list of sources could not be read right now; they stay as they are. Nothing was changed; choose them later with /sources.\n");
  else {
    const live = catalog.launchpads.filter((item) => item.status === "live");
    // A1: launchpads that are not live yet are hidden (unfinished options are not shown). 0.13.0 U2 (spec 2.10): the guide's text, then the
    // sources as numbered choices (multi-select: numbers separated by commas, or none).
    await io.write(guideBlock("sources.pick", { ...place, happensWithChoices: true, choices: live.map((item) => ({ label: item.name,
      effect: `New tokens from ${item.name}.${item.subscribed ? " On now." : ""}` })) }));
    const current = live.flatMap((item, index) => (item.subscribed ? [index + 1] : []));
    // 0.13.0 U1 (spec 1.3, A-5): the sources have no Enter default; an empty answer asks again (what is on now is marked [x]).
    for (;;) {
      const answer = await ask(SETUP_SOURCES_QUESTION);
      if (answer === "") { await io.write(`Type numbers from 1 to ${live.length} separated by commas, or none. Nothing is chosen for you here.\n`); continue; }
      if (answer.toLowerCase() === "none") { launchpadIds = { ids: [], names: [] }; break; }
      const picks = answer.split(",").map((value) => Number(value.trim()));
      if (picks.length && picks.every((value) => Number.isInteger(value) && value >= 1 && value <= live.length)) {
        const chosen = live.filter((_item, index) => picks.includes(index + 1));
        launchpadIds = { ids: chosen.map((item) => item.id).sort(), names: chosen.map((item) => item.name) }; break;
      }
      await io.write(`Type numbers from 1 to ${live.length} separated by commas, or none.\n`);
    }
  }
  return launchpadIds;
}

/** 0.13.0 U2 (spec 2.9): the facts above the first limit: what limits are, the signed ceiling and the AI budget (asked in step 3). */
function limitsIntro(ceiling: SummaryExtras["ceiling"], judgment: boolean, budget: string | undefined): string {
  const row = (label: string, value: string): string => `  ${label.padEnd(16)} ${value}`;
  return ["", SETUP_JUDGMENT_LIMITS_INTRO, "",
    row("Signed ceiling", ceiling ? `up to ${lamportsToSol(ceiling.perTradeLamports)} per buy · ${lamportsToSol(ceiling.dailyLamports)} per day `
      + `(a limit above it${judgment ? "" : ", or none,"} asks for a new wallet signature before the agent can start)`
      : "not signed yet (starting asks for your wallet approval)"),
    ...(budget ? [row("AI budget", `${budget} a day (set in step 3; change it with /budget)`)] : []), ""].join("\n") + "\n";
}
/** The spend-limit questions (legacy): the signed ceiling, the per-buy and per-day limits (no pre-filled value, S3), and the checks
 * against each other and the strategy's own buy amount. */
async function limitsStep(io: CockpitIo, ask: (question: string) => Promise<string>, ceiling: SummaryExtras["ceiling"],
  strategyAmount: { sol: string; lamports: bigint } | undefined, judgment = false,
  /** Delivery 3a-2 (D-20261129-14): the per-buy limit the owner wrote in the strategy, offered for confirmation (Enter keeps it, unless it
   * was written in words: then only a typed value keeps it, review R1 I3). */
  prefill?: SetupPrefill<string>,
  /** L4 (design 2.2 `limit`): the daily limit the owner wrote, from a checked reading (as `prefill`). */
  dailyPrefill?: SetupPrefill<string>,
  /** 0.13.0 U2: the step's question count (`Question 1 of n`), and the AI budget shown as a fact (asked once, in step 3). */
  shown: { count?: number; budget?: string; intro?: boolean } = {}): Promise<{ perTrade: string; daily: string }> {
  io.step?.(7);
  if (shown.intro !== false) await io.write(limitsIntro(ceiling, judgment, shown.budget));
  // Owner decision of 26 Nov 2026 (cockpit UX S3): no pre-filled money value; the owner types each limit (or none). An empty answer asks again.
  // Delivery 3a-1: in AI mode `none` is not offered (plan section 3 row 4).
  const cap = async (question: string, given?: SetupPrefill<string>): Promise<string> => {
    // Review R1 I3 (D-20261129-27): a value written in words is never kept by Enter; the owner types it.
    const fallback = given && !given.inWords ? given.value : undefined;
    for (;;) {
      const typed = await ask(`${question}${fallback !== undefined ? ` [Enter = ${fallback}]` : given ? ` [type ${given.value} to keep it]` : ""}: `);
      if (!typed && given?.inWords) { await io.write(SETUP_READINGS_TYPE_WORDS_TEXT); continue; }
      const value = typed || fallback;
      if (!value) { await io.write(judgment ? SETUP_JUDGMENT_MONEY_REQUIRED : SETUP_MONEY_REQUIRED); continue; }
      try {
        const parsed = parsePrivateCapArgument(value);
        if (judgment && parsed.kind === "none") { await io.write(SETUP_JUDGMENT_MONEY_REQUIRED); continue; }
        if (parsed.kind !== "lamports" || BigInt(parsed.lamports) <= PRIVATE_SPEND_CAP_MAX_LAMPORTS) return value;
      } catch { /* Shown below. */ }
      await io.write(judgment ? "Use a SOL amount up to 10 with at most 9 decimals (0.1) or a percentage from 1% to 100% (5%). The most this version allows is 10 SOL.\n"
        : "Use a SOL amount up to 10 with at most 9 decimals (0.1), a percentage from 1% to 100% (5%), or none. The most this version allows is 10 SOL.\n");
    }
  };
  const questions = judgment ? SETUP_JUDGMENT_LIMIT_QUESTIONS : SETUP_LIMIT_QUESTIONS;
  const offer = (given: SetupPrefill<string>, unit: string): string => (given.inWords
    ? `${SETUP_READING_WORDS_TEXT}. From your strategy: "${given.words}" (${given.value} ${unit}). Type ${given.value} to keep it, or type another limit.\n`
    : `From your strategy: "${given.words}" (${given.value} ${unit}). Press Enter to keep it, or type another limit.\n`);
  const place = (index: number): QuestionPlace => ({ index, ...(shown.count !== undefined ? { count: shown.count } : {}) });
  let first = true;
  for (;;) {
    if (first) await io.write(guideBlock("limits.per_buy", place(1)) + (judgment ? "" : "none sets no limit of your own here.\n"));
    if (prefill) await io.write(offer(prefill, "SOL per buy"));
    const perTrade = await cap(questions.perTrade, prefill);
    if (first) await io.write(guideBlock("limits.per_day", place(2)));
    if (dailyPrefill) await io.write(offer(dailyPrefill, "SOL per day"));
    const daily = await cap(questions.daily, dailyPrefill);
    first = false;
    const one = parsePrivateCapArgument(perTrade), day = parsePrivateCapArgument(daily);
    if (one.kind === "lamports" && day.kind === "lamports" && BigInt(one.lamports) > BigInt(day.lamports)) {
      await io.write(`Max per buy (${lamportsToSol(one.lamports)}) cannot be above Max per day (${lamportsToSol(day.lamports)}). Type both again.\n`); continue;
    }
    if (strategyAmount !== undefined && one.kind === "lamports" && strategyAmount.lamports > BigInt(one.lamports)) {
      await io.write(`Your strategy buys ${strategyAmount.sol} SOL, above a Max per buy of ${lamportsToSol(one.lamports)}. Set a Max per buy of at least `
        + `${strategyAmount.sol} SOL, or leave and change the amount in your strategy.\n`); continue;
    }
    return { perTrade, daily };
  }
}
/** The buy-size question (S3: no default), checked against a per-buy limit in SOL when there is one. */
async function buySizeStep(io: CockpitIo, ask: (question: string) => Promise<string>, agentId: string, slippageBps: string,
  limitLamports: bigint | undefined, limitText: string, question = SETUP_BUY_SIZE_QUESTION): Promise<{ amountSol: string; lamports: bigint }> {
  io.step?.(8);
  for (;;) {
    const amountSol = await ask(question);
    if (!amountSol) { await io.write("Type the SOL one buy may use, such as 0.05. There is no default.\n"); continue; }
    const lamports = sizingLamports(agentId, amountSol, slippageBps);
    if (lamports === undefined) { await io.write("Use a SOL amount with at most 9 decimals, such as 0.05.\n"); continue; }
    if (limitLamports !== undefined && lamports > limitLamports) {
      await io.write(`A buy of ${amountSol} SOL is above your Max per buy of ${limitText}. Choose a smaller size.\n`); continue;
    }
    return { amountSol, lamports };
  }
}
/** A percentage limit fixed into SOL from the wallet balance now (the summary shows the SOL amount the save must reproduce exactly). */
async function fixLimits(io: CockpitIo, deps: Pick<SetupCardDeps, "quoteLimits">, perTrade: string, daily: string, resume?: SetupBatch): Promise<PrivateSpendCapQuote> {
  const perTradeCap = parsePrivateCapArgument(perTrade), dailyCap = parsePrivateCapArgument(daily);
  const choice = (cap: PrivateCapRequest): PrivateCapChoice => (cap.kind === "percent" ? { kind: "none" } : cap);
  if (perTradeCap.kind !== "percent" && dailyCap.kind !== "percent") return { perTrade: choice(perTradeCap), daily: choice(dailyCap), perTradeBasis: null, dailyBasis: null };
  const quoted = await deps.quoteLimits(perTrade, daily);
  if (!quoted.ok) {
    // Review F2: on a summary shown again the kept batch stays (what is saved is saved; nothing more was sent).
    if (resume) throw new Leave(`${quoted.text} A percentage limit is fixed into SOL from the wallet balance before the summary, and that was not possible now. `
      + `Nothing more was sent; open the setup card again in a moment, or type ${SETUP_CHANGE_ANSWER} there to use SOL amounts.`, resume);
    throw new Leave(`${quoted.text} A percentage limit is fixed into SOL from the wallet balance before the summary, and that was not possible now, `
      + "so nothing was saved. Open the setup card again with SOL amounts (or none), or once the funded wallet's balance can be read.");
  }
  await io.write(`\nYour percentage limits, fixed into SOL from the wallet balance now: ${formatPrivateCap(quoted.quote.perTrade, quoted.quote.perTradeBasis)} per buy, `
    + `${formatPrivateCap(quoted.quote.daily, quoted.quote.dailyBasis)} per day. They do not follow the balance later.\n`);
  return quoted.quote;
}
/** The funding wait (legacy, before the summary): the verified address, a QR code, a minimum, Esc skips. The balance last read. */
async function fundingStep(io: CockpitIo, deps: SetupCardDeps, address: string | undefined, amountSol: string, amountLamports: bigint): Promise<bigint | undefined> {
  const minimum = setupFundingMinimum(amountLamports);
  if (!address) { await io.write("\nThe trading wallet address is not verified in this runner session yet (unlock it first), so no funding address is shown.\n"); return undefined; }
  return fundingWait(io, deps, address, minimum, `Send at least ${solText(minimum)}: one buy of ${amountSol} SOL plus about ${solText(SETUP_FUNDING_MARGIN_LAMPORTS)} for fees. `
    + "Fund it only with what the agent may use.");
}
/** Finding 29 (27 Nov 2026): the funding text, the address alone on its own line (to copy), and the QR code as the LAST body block, so
 * nothing written during the wait pushes it out of the card. The balance poll goes to the card's title (`progress`); a card without it
 * (a plain io) writes it as a line. "Funds received." ends the wait. Esc skips it. The balance last read. */
async function fundingWait(io: CockpitIo, deps: SetupCardDeps, address: string, minimum: bigint, send: string): Promise<bigint | undefined> {
  io.step?.(9);
  // 0.13.0 U2 (spec 2.11): the guide's text, the address alone on its own line, the amount, and the wait's numbered choice (1 skips; Esc
  // still stops the wait too). The QR code stays the last block.
  await io.write([guideBlock("fund.wait", { choices: [] }).trimEnd(), "", "Send SOL on the Solana network to this address:", ownerTextLine("type", address),
    send, "", ...choiceLines([FUNDING_SKIP]), "", "Waiting for the balance. Type 1 to skip for now.", ""].join("\n"));
  // Conformance review N2: the first read comes before the QR code, so with the title slot an unreadable balance says why (and that sent SOL
  // is on the chain) while the wait runs, above the code; nothing is written after the code until the wait ends (finding 29).
  const reasonOf = async (): Promise<string | undefined> => (deps.connectionReason ? await deps.connectionReason().catch(() => undefined) : undefined);
  type FundingRead = { balance: bigint | undefined; reason: string | undefined };
  // The wait ends on Esc (the card's own stop) or on 1 (skip); either wakes the poll at once.
  const skip = new AbortController();
  const keys = { keys: { "1": () => { skip.abort(); } }, hint: "1 skip for now" };
  // UX recheck M1: the first read (before the QR code) runs under its own short wait with the same 1 and Esc, released before the code is
  // written, so a key during it skips the wait (never kept for a later question, never closing the card). The read is not abortable: the
  // wait stops waiting for it, and its late answer is dropped. The code's own wait starts after the code (the card host ties it to the code).
  const early = deps.interrupt(keys);
  const earlyEnded = (): boolean => early.signal.aborted || skip.signal.aborted;
  const stopped = new Promise<undefined>((resolve) => {
    if (earlyEnded()) { resolve(undefined); return; }
    early.signal.addEventListener("abort", () => { resolve(undefined); }, { once: true });
    skip.signal.addEventListener("abort", () => { resolve(undefined); }, { once: true });
  });
  let first: FundingRead | undefined;
  try {
    const read = <T>(work: Promise<T>): Promise<T | undefined> => { work.catch(() => undefined); return Promise.race([work, stopped]); };
    const firstBalance = earlyEnded() ? undefined : await read(deps.balance());
    if (!earlyEnded()) {
      first = { balance: firstBalance, reason: undefined };
      if (first.balance === undefined) first.reason = await read(reasonOf());
    }
  } finally { early.release(); }
  if (earlyEnded() || !first) {
    // Skipped before the code was written: no QR code, the card goes on.
    await io.write(`${ownerTextLine("warn", "Funding wait skipped. The agent cannot buy until the wallet holds enough SOL.")}\n`);
    return first?.balance;
  }
  const started = deps.progress && first.balance === undefined ? setupBalanceUnreadableLine(first.reason) : undefined;
  if (deps.progress && first.balance === undefined) await io.write(`${setupBalanceUnreadableStartLine(first.reason)}\n`);
  // Review F1: the code is marked, so the card host ties its dedicated view to this wait (it ends with the next line written after it).
  try { await io.write(ownerTextQr(renderTerminalQrPlain(address))); } catch { /* The text address above is complete. */ }
  let balance: bigint | undefined;
  const stop = deps.interrupt(keys);
  const wake = new AbortController();
  const ended = (): boolean => stop.signal.aborted || skip.signal.aborted;
  stop.signal.addEventListener("abort", () => { wake.abort(); }, { once: true });
  skip.signal.addEventListener("abort", () => { wake.abort(); }, { once: true });
  if (stop.signal.aborted || skip.signal.aborted) wake.abort();
  // Release review a M1: each poll read (the balance and the reason) is raced against 1 or Esc as the first read is, so a key ends the wait
  // at once; a read lost to the key is dropped (its late answer never shows), and the balance last read stays the one returned.
  const woken = new Promise<undefined>((resolve) => {
    if (wake.signal.aborted) { resolve(undefined); return; }
    wake.signal.addEventListener("abort", () => { resolve(undefined); }, { once: true });
  });
  const poll = <T>(work: Promise<T>): Promise<T | undefined> => { work.catch(() => undefined); return Promise.race([work, woken]); };
  let funded = false;
  try {
    let shown = ""; let unreadable: string | undefined;
    while (!ended()) {
      // The first round uses the read made before the QR code (one read per round, as before).
      const read: FundingRead = first ?? { balance: await poll(deps.balance()), reason: undefined };
      if (!first && read.balance === undefined && !ended()) read.reason = await poll(reasonOf());
      // A poll read that 1 or Esc ended gives nothing: the wait ends with the balance and the reason last shown.
      const lost = !first && read.balance === undefined && ended();
      first = undefined;
      if (lost) break;
      balance = read.balance;
      // Conformance review 17 (spec 2.11): an unreadable balance says why (Balchemy's connection) and that sent SOL is not lost.
      unreadable = balance === undefined ? setupBalanceUnreadableLine(read.reason) : undefined;
      if (deps.progress) deps.progress(balance === undefined ? "balance not readable" : `Balance ${solText(balance)}`);
      else {
        const line = unreadable ?? `Balance: ${solText(balance!)}`;
        if (line !== shown) { shown = line; await io.write(`${line}\n`); }
      }
      if (balance !== undefined && balance >= minimum) {
        funded = true; await io.write(`${ownerTextLine("ok", `Funds received: ${solText(balance)}.`)}\n`); break;
      }
      if (ended()) break;
      await deps.sleep(FUNDING_POLL_MS, wake.signal);
    }
    // Finding 29: with the title slot nothing is written after the QR code while the wait runs, so a reason that differs from the one shown
    // above the code (N2) follows once it ended. M1: a funded wait never says it was skipped (a key pressed as the funds arrived).
    if (!funded && ended() && deps.progress && unreadable && unreadable !== started) await io.write(`${unreadable}\n`);
    if (!funded && ended()) await io.write(`${ownerTextLine("warn", "Funding wait skipped. The agent cannot buy until the wallet holds enough SOL.")}\n`);
  } finally { stop.release(); deps.progress?.(undefined); }
  return balance;
}

/** 0.13.0 U2: the funding wait's one numbered choice (a wait key, so nothing is typed into a field while the balance is read). */
const FUNDING_SKIP = Object.freeze({ label: "Skip for now", effect: "You can finish setup, but the agent cannot buy until the wallet has enough SOL." });
/** The saved state the card starts from; a strategy that cannot be read stops the card (fresh or resume cannot be told apart). */
async function startState(deps: SetupCardDeps, pending: SetupBatch | undefined): Promise<SetupSavedState> {
  let saved: SetupSavedState;
  try { saved = await deps.saved(); } catch { throw new Leave(NOT_READABLE, pending); }
  if (saved.rules === "unknown") throw new Leave(NOT_READABLE, pending);
  return saved;
}

/** Delivery 3a-1: the mode choice of a fresh setup card under the judgment entries seam (AI mode: the owner's AI model judges inside the hard
 * limits the code enforces; or Rules only). */
async function modeStep(io: CockpitIo, ask: (question: string) => Promise<string>, executing: boolean): Promise<"judgment" | "rules"> {
  // 0.13.0 U1: the one numbered-choice form (cockpit-choose.ts); the mode has no Enter default (spec 1.3). U2 (spec 2.8): drawn from its guide
  // entry, with an example of each mode (the AI-mode effect follows the execution switch or its seam).
  await io.write(guideBlock("strategy.mode", { index: 1, choices: setupModeChoices(executing) }));
  for (;;) {
    const answer = await ask(SETUP_MODE_QUESTION);
    const index = readChoice(answer, 2);
    if (index === 0) return "judgment";
    if (index === 1) return "rules";
    await io.write(`${answer.trim() === "" ? choiceNoDefault(2) : "Type 1 for AI mode or 2 for Rules only."}\n`);
  }
}
/** 0.13.0 U1: the mode question (no Enter default). */
export const SETUP_MODE_QUESTION = choicePrompt("mode", 2);
/** Delivery 3a-2 (plan 2.1, 12.2): what the program appends to the owner's directive from the owner's own answers: the lifted filters
 * (D-20261129-06), the worst-case loss stop (D-20261129-07) and the max open positions (D-20261128-09). */
interface JudgmentAdditions { filters: { sentence: string; condition: TypedEntryCondition }[]; stopPct?: string; maxPositions?: number }
function additionSentences(added: JudgmentAdditions): string[] {
  return [...added.filters.map((item) => item.sentence), ...(added.stopPct !== undefined ? [`stop loss at ${added.stopPct}%`] : []),
    ...(added.maxPositions !== undefined ? [`max ${added.maxPositions} positions at a time`] : [])];
}
function conditionKey(condition: TypedEntryCondition): string {
  return JSON.stringify([condition.field, condition.operator, condition.value, condition.unit, condition.topHolderCount ?? null, condition.windowMinutes ?? null]);
}
const judgedExact = (rules: BehaviorRules): string => JSON.stringify((rules.judgment?.statements ?? []).map((item) => item.exact));
/** The only rule paths an appended sentence may change: the typed filters, the stop and the max open positions. */
const ROUND_TRIP_PATHS: readonly string[] = ["entry.conditions", "risk.stopLossPct", "risk.maxConcurrentPositions"];
/** The directive with `sentences` appended, compiled in the judgment tier, only when it compiles to exactly the directive's own rules plus the
 * appended ones: in 1.5.0 an unmatched clause becomes judged text without a diagnostic, so a clean compile alone proves nothing. Checked: no
 * diagnostic, the same judged statements, the same amount, no DCA, the directive's typed filters followed by exactly `expect.filters`, and
 * (with `exits`) the stop and the max open positions as typed (or as the directive states them). Undefined otherwise. */
function judgmentRoundTrip(own: string, given: SetupRuleReview, sentences: readonly string[],
  expect: { filters: readonly TypedEntryCondition[]; exits: boolean; stopPct?: string; maxPositions?: number },
  /** L4: the confirmed readings both compiles carry (compiler 1.7.0), so the base and the result are compared under the same override. */
  readings?: readonly BehaviorRuleReadingOverride[]): SetupRuleReview | undefined {
  const base = readings ? reviewSetupRules(own, "judgment", readings) : given;
  if (!base || (readings && !base.understood)) return undefined;
  if (!sentences.length) return base;
  const review = reviewSetupRules([own, ...sentences].join("; "), "judgment", readings);
  if (!review?.understood || review.compilation.rules.dca !== undefined) return undefined;
  if (judgedExact(review.compilation.rules) !== judgedExact(base.compilation.rules)) return undefined;
  // L4: the same confirmed readings on the same statements (their rule ids bind the whole source, so only the ids may differ).
  const readingsOf = (item: SetupRuleReview): string => setupReadingsKey(item.compilation.rules.judgment?.readings ?? []);
  if (readings && readingsOf(review) !== readingsOf(base)) return undefined;
  // Nothing else of the rules changes (take-profit, avoid, the per-token and per-day counts, approval), and the strategy-level facts and the
  // factless items the AI judges stay as they were.
  if (privateRuleDiff(base.compilation.rules, review.compilation.rules).some((item) => !(readings && item.path === "judgment.readings")
    && !ROUND_TRIP_PATHS.some((path) => item.path === path
    || item.path.startsWith(`${path}.`) || item.path.startsWith(`${path}[`)))) return undefined;
  if (JSON.stringify(review.compilation.compiled.executionStrategy ?? null) !== JSON.stringify(base.compilation.compiled.executionStrategy ?? null)) return undefined;
  if (JSON.stringify(privateJudgmentFactlessItems(review.compilation)) !== JSON.stringify(privateJudgmentFactlessItems(base.compilation))) return undefined;
  if (JSON.stringify(review.compilation.compiled.amountInstruction ?? null) !== JSON.stringify(base.compilation.compiled.amountInstruction ?? null)) return undefined;
  if (JSON.stringify(privateTypedEntryConditions(review.compilation.rules).map(conditionKey))
    !== JSON.stringify([...privateTypedEntryConditions(base.compilation.rules), ...expect.filters].map(conditionKey))) return undefined;
  if (!expect.exits) return review;
  const stop = expect.stopPct ?? (base.stopLossStated ? String(Math.abs(base.compilation.rules.risk.stopLossPct)) : undefined);
  if (stop === undefined || !review.stopLossStated || Math.abs(review.compilation.rules.risk.stopLossPct) !== Number(stop)) return undefined;
  const max = expect.maxPositions ?? privateCompilationMaxPositions(base.compilation);
  return privateCompilationMaxPositions(review.compilation) === max ? review : undefined;
}
/** The most filter proposals one setup card looks at. */
const SETUP_LIFT_MAX = 12;
/** D-20261129-06, D-20261129-17: the model's typed filter proposals (the deps seam; closed data only), each built by code from the owner's
 * numbers (setupLiftSentence), checked by a round trip and added only on the owner's typed yes. The verbatim directive stays the judged text. */
async function liftFiltersStep(deps: SetupCardDeps, ask: (question: string) => Promise<string>, own: string, review: SetupRuleReview,
  /** L4: the readings the round trips compile with (compiler 1.7.0); absent: as before. */
  readings?: readonly BehaviorRuleReadingOverride[]): Promise<JudgmentAdditions["filters"]> {
  if (!deps.proposeFilters) return [];
  let proposals: readonly SetupFilterProposal[] | undefined;
  try { proposals = await deps.proposeFilters(own); } catch { proposals = undefined; }
  if (!Array.isArray(proposals) || !proposals.length) return [];
  const { io } = deps;
  // 0.13.0 U2: the step's guide text once; each proposal below shows its own two choices.
  await io.write(guideBlock("strategy.filters", { choices: [] }));
  const accepted: JudgmentAdditions["filters"] = []; const seen = new Set<string>();
  for (const proposal of proposals.slice(0, SETUP_LIFT_MAX)) {
    const built = setupLiftSentence(own, proposal);
    if (!built.ok) { await io.write(`A suggested filter is not used: ${SETUP_LIFT_REFUSAL_TEXT[built.code]}.\n`); continue; }
    if (seen.has(built.sentence)) continue;
    seen.add(built.sentence);
    // A filter the directive already types as a rule is not added again (it would show twice under CODE ENFORCES).
    const typed = privateTypedEntryConditions(review.compilation.rules).map(conditionKey);
    if (typed.includes(conditionKey(built.condition))) continue;
    const next = [...accepted, { sentence: built.sentence, condition: built.condition }];
    const checked = judgmentRoundTrip(own, review, next.map((item) => item.sentence), { filters: next.map((item) => item.condition), exits: false }, readings);
    if (!checked) { await io.write(`A suggested filter is not used: ${SETUP_LIFT_REFUSAL_TEXT.not_compiled}.\n`); continue; }
    // D-20261129-14.1: the owner reads their own words next to the code-built sentence and answers a question; the program does not claim it
    // is the same thing.
    await io.write(`You wrote: "${built.clause}". The program could read that as the rule: "${built.sentence}". Does that say the same thing?\n`);
    // Review A F-5: words that do not say which way the limit goes are named, so the owner checks the direction before the answer.
    if (!built.directionStated) await io.write(`${SETUP_LIFT_DIRECTION_TEXT}\n`);
    // 0.13.0 U2 (spec 2.8, A-4): numbered, no default; 1 is today's typed yes, 2 leaves it to the AI model as an empty answer did.
    await io.write(`\n${choiceLines(SETUP_STEP_GUIDE["strategy.filters"].choices!).join("\n")}\n\n`);
    for (;;) {
      const answer = await ask(SETUP_LIFT_QUESTION);
      const index = readChoice(answer, 2);
      if (index === 0) { accepted.push(next[next.length - 1]!); break; }
      if (index === 1) break;
      await io.write(`${answer.trim() === "" ? choiceNoDefault(2) : choiceNotListed(2)}\n`);
    }
  }
  return accepted;
}
/** Review A F-5: shown when the owner's words name no direction for a lifted limit (or both). */
export const SETUP_LIFT_DIRECTION_TEXT = "Your words there do not say whether this is a lowest or a highest value, so check the direction (at least, "
  + "at most, above or below) before you answer.";
/** 0.13.0 U2: one lifted filter: 1 makes it a program rule, 2 leaves it to the owner's AI model (no default). */
export const SETUP_LIFT_QUESTION = choicePrompt("Program rule or AI judgment?", 2);
/** D-20261128-06, D-20261129-07: the worst-case loss per coin: listed when the strategy states it, otherwise typed (no default). The percent
 * to append, or undefined when the strategy states it. */
/** L4 (design 2.2 `limit` stop_loss_pct, `code_exit` stop_loss): `prefill` is the stop the owner wrote, from a checked reading (Enter keeps
 * it; the same 1 to 99 rule applies). */
async function judgmentStopStep(io: CockpitIo, ask: (question: string) => Promise<string>, review: SetupRuleReview,
  prefill?: SetupPrefill<string>, place?: QuestionPlace): Promise<string | undefined> {
  if (review.stopLossStated) {
    await io.write(`Stop-loss: ${Math.abs(review.compilation.rules.risk.stopLossPct)}%, from your strategy. The program sells a coin that `
      + "falls this far, even when your AI model cannot run.\n");
    return undefined;
  }
  await io.write(guideBlock("limits.stop_loss", place ?? {}));
  const offered = prefill && /^(?:[1-9]\d?)(?:\.\d{1,2})?$/.test(prefill.value) ? prefill.value : undefined;
  // Review R1 I3 (D-20261129-27): a stop written in words carries the mark, and only a typed value keeps it.
  const words = offered !== undefined && prefill?.inWords === true;
  const fallback = words ? undefined : offered;
  if (prefill && offered) {
    await io.write(words ? `${SETUP_READING_WORDS_TEXT}. From your strategy: "${prefill.words}" (${offered}%). Type ${offered} to keep it, or type another percent.\n`
      : `From your strategy: "${prefill.words}" (${offered}%). Press Enter to keep it, or type another percent.\n`);
  }
  for (;;) {
    const typed = (await ask(`${SETUP_JUDGMENT_STOP_QUESTION}${fallback ? ` [Enter = ${fallback}]` : words ? ` [type ${offered} to keep it]` : ""}`)).replace(/%$/, "");
    if (typed === "" && words) { await io.write(SETUP_READINGS_TYPE_WORDS_TEXT); continue; }
    const answer = typed === "" && fallback ? fallback : typed;
    if (/^(?:[1-9]\d?)(?:\.\d{1,2})?$/.test(answer)) return answer;
    await io.write("Use a percent from 1 to 99, such as 15. There is no default: it is your choice.\n");
  }
}
/** D-20261128-06 (offered), D-20261128-09: the most coins held at once: listed when the strategy states it as a rule; otherwise one question,
 * prefilled from the owner's own words (D-20261129-14) or Enter for no such limit. The count to append, or undefined. */
async function judgmentMaxPositionsStep(io: CockpitIo, ask: (question: string) => Promise<string>, review: SetupRuleReview,
  prefill: SetupPrefill<number> | undefined, place?: QuestionPlace): Promise<number | undefined> {
  const stated = privateCompilationMaxPositions(review.compilation);
  if (typeof stated === "number") { await io.write(`Max coins at once: ${stated}, from your strategy.\n`); return undefined; }
  // Review R1 I3 (D-20261129-27): a count written in words carries the mark, and only a typed value keeps it.
  const words = prefill?.inWords === true;
  await io.write(guideBlock("limits.max_coins", place ?? {}));
  if (prefill) {
    await io.write(words ? `${SETUP_READING_WORDS_TEXT}. From your strategy: "${prefill.words}" (at most ${prefill.value} coins at once). `
      + `Type ${prefill.value} to keep it, type another number, or none for no such limit.\n`
      : `From your strategy: "${prefill.words}" (at most ${prefill.value} coins at once). Press Enter to keep it, type another `
      + "number, or none for no such limit.\n");
  }
  // 0.13.0 U2 (spec 2.9, A-5): Enter no longer means no limit; the owner types none. Only the owner's own number is kept by Enter.
  const hint = words ? ` [type ${prefill!.value} to keep it]` : prefill ? ` [Enter = ${prefill.value}]` : "";
  for (;;) {
    const answer = (await ask(`${SETUP_JUDGMENT_MAX_POSITIONS_QUESTION}${hint}`)).toLowerCase();
    if (answer === "" && words) { await io.write(SETUP_READINGS_TYPE_WORDS_TEXT); continue; }
    if (answer === "" && !prefill) { await io.write("Type a whole number from 1 to 50, or none. Nothing is chosen for you here.\n"); continue; }
    if (answer === "") return prefill?.value;
    if (answer === "none") return undefined;
    if (/^[1-9][0-9]?$/.test(answer) && Number(answer) <= 50) return Number(answer);
    await io.write("Use a whole number from 1 to 50, or none.\n");
  }
}
/** Stage K (TK2; plan 12.2 items 6-7, D-20261128-06, D-20261202-02): one offered kernel limit, SOL only. Enter is no such limit, keeps the
 * saved value, or (D-20261129-14) keeps the number the owner wrote in the strategy, unless it was written in words (then only a typed value
 * keeps it, review R1 I3); with both a saved value and a strategy number, Enter keeps the saved value and the strategy number is used only
 * when typed (review K-5); `none` removes a saved one. `min` (the most in open trades): the per-buy limit in SOL, when known now. The change
 * to save (undefined: the saved value, or none, stays as it is). */
async function kernelLimitStep(io: CockpitIo, ask: (question: string) => Promise<string>, input: { question: string; text: string;
  stored: PrivateKernelCap | undefined; prefill?: SetupPrefill<string>; min?: bigint; reason?: string;
  /** 0.13.0 U2: the setup card's guide block, written instead of `text`. */
  block?: string }): Promise<SetupKernelChoice | undefined> {
  const { stored, prefill } = input;
  const words = prefill?.inWords === true;
  if (input.block !== undefined) {
    await io.write(`${input.reason ? `\n${input.reason}\n` : ""}${input.block}${stored ? `${setupKernelSavedText(lamportsToSol(stored.lamports))}\n` : ""}`);
  } else await io.write(`${input.reason ? `${input.reason}\n` : ""}${input.text}${stored ? ` ${setupKernelSavedText(lamportsToSol(stored.lamports))}` : ""}\n`);
  if (prefill) {
    const from = `${words ? `${SETUP_READING_WORDS_TEXT}. ` : ""}From your strategy: "${prefill.words}" (${prefill.value} SOL).`;
    await io.write(stored ? `${from} Type ${prefill.value} to use it instead of the saved value; Enter keeps the saved value.\n`
      : words ? `${from} Type ${prefill.value} to keep it, type another amount, or none for no such limit.\n`
        : `${from} Press Enter to keep it, type another amount, or none for no such limit.\n`);
  }
  const fallback = prefill && !words && !stored ? prefill.value : undefined;
  // 0.13.0 U2 (A-5): Enter keeps a saved value or the owner's own number; it never means "no limit" (the owner types none).
  const hint = stored ? ` [Enter = keep ${lamportsToSol(stored.lamports)}]` : prefill ? (words ? ` [type ${prefill.value} to keep it]` : ` [Enter = ${prefill.value}]`)
    : "";
  for (;;) {
    const typed = (await ask(`${input.question}${hint}`)).toLowerCase();
    if (typed === "" && words && !stored) { await io.write(SETUP_READINGS_TYPE_WORDS_TEXT); continue; }
    const value = typed || fallback;
    if (value === undefined && !stored) { await io.write(`${SETUP_KERNEL_REQUIRED}\n`); continue; }
    if (value === undefined) {
      // Enter keeps the saved value: below the per-buy limit it cannot be kept (the ledger refuses that pair).
      if (stored && input.min !== undefined && BigInt(stored.lamports) < input.min) {
        await io.write(`${PRIVATE_KERNEL_OPEN_TOTAL_BELOW_TEXT} Type at least ${lamportsToSol(input.min.toString())}, or none.\n`); continue;
      }
      return undefined;
    }
    if (value === "none") return stored ? { kind: "none" } : undefined;
    let lamports: bigint | undefined;
    try { const parsed = parsePrivateCapArgument(value); lamports = parsed.kind === "lamports" ? BigInt(parsed.lamports) : undefined; } catch { lamports = undefined; }
    if (lamports === undefined || lamports <= 0n || lamports > PRIVATE_SPEND_CAP_MAX_LAMPORTS) { await io.write(`${SETUP_KERNEL_AMOUNT_HELP}\n`); continue; }
    if (input.min !== undefined && lamports < input.min) {
      await io.write(`${PRIVATE_KERNEL_OPEN_TOTAL_BELOW_TEXT} Type at least ${lamportsToSol(input.min.toString())}, or none.\n`); continue;
    }
    return stored?.lamports === lamports.toString() ? undefined : { kind: "lamports", lamports: lamports.toString() };
  }
}
/** Stage K (TK2, Settings): the two offered kernel limits asked as in the setup card, over the saved limits (Enter keeps each; `none` removes
 * one). The changes to send (absent keys keep the stored value), or undefined when the owner left (Esc). */
export async function runSetupKernelQuestions(io: CockpitIo, stored: PrivateKernelLimits & { perTradeLamports?: string }): Promise<SetupKernelLimits | undefined> {
  const left = new Error("left");
  const ask = async (question: string): Promise<string> => { const answer = await io.ask(question); if (answer === null) throw left; return answer.trim(); };
  try {
    const openTotal = await kernelLimitStep(io, ask, { question: SETUP_JUDGMENT_OPEN_TOTAL_QUESTION, text: SETUP_JUDGMENT_OPEN_TOTAL_TEXT, stored: stored.openTotal,
      ...(stored.perTradeLamports !== undefined ? { min: BigInt(stored.perTradeLamports) } : {}) });
    const dailyLoss = await kernelLimitStep(io, ask, { question: SETUP_JUDGMENT_DAILY_LOSS_QUESTION, text: SETUP_JUDGMENT_DAILY_LOSS_TEXT, stored: stored.dailyLoss });
    return { ...(openTotal ? { openTotal } : {}), ...(dailyLoss ? { dailyLoss } : {}) };
  } catch (error: unknown) { if (error === left) return undefined; throw error; }
}
/** Stage K (TK2; plan 12.2 item 8): the AI daily cost, shown as it is now; a typed new value is saved with START (undefined: unchanged). It
 * is not asked when the current value cannot be read. */
async function aiCostStep(io: CockpitIo, ask: (question: string) => Promise<string>, current: SetupSavedState["budget"]): Promise<SetupBatch["budget"]> {
  if (current === undefined || current === "unknown") { await io.write(`${SETUP_AI_COST_UNREAD}\n`); return undefined; }
  const now = formatPrivateModelUsd(current.limitMicroUsd);
  await io.write(`${setupAiCostText(now)}\n`);
  for (;;) {
    const typed = (await ask(`${SETUP_JUDGMENT_AI_COST_QUESTION} [Enter = keep ${now}]`)).replace(/^\$/, "");
    if (typed === "") return undefined;
    const microUsd = parsePrivateModelBudgetUsd(typed);
    if (microUsd === undefined) { await io.write(`${SETUP_AI_COST_HELP}\n`); continue; }
    return microUsd === current.limitMicroUsd ? undefined : { usd: typed, microUsd };
  }
}
/** L4: the fixed text when the strategy does not compile with the AI's checked readings (the START compile would refuse it too). */
export const SETUP_READINGS_COMPILE = "The program could not check your strategy together with the AI's reading of it, so nothing was saved. Rewrite the "
  + "strategy, then open the setup card again.";
/** L4 (D-20261129-27): said before the limits when one the owner wrote came from words, not digits. Review R1 I3: Enter never keeps such a
 * value; the owner types the number. */
export const SETUP_READINGS_LIMIT_WORDS_TEXT = "! A limit below that comes from your strategy was written in words: check its number and type it yourself "
  + "to keep it (Enter does not keep it).";
/** Review R1 I3: the answer when Enter was pressed on a value written in words. */
export const SETUP_READINGS_TYPE_WORDS_TEXT = "That number was written in words: type it to keep it, or type another value.\n";
/** A limit or stop the owner wrote, offered for confirmation; `inWords` (review R1 I3, D-20261129-27): it was written in words, so only a
 * typed value keeps it. */
type SetupPrefill<T> = PrivateJudgmentLimitPhrase<T> & { readonly inWords?: boolean };
/** Review R1 N2 (second round): the readings START keeps (a take-profit is never kept; a filter you said no to, or a limit or stop you changed,
 * is not) do not compile on their own. The validator counts each number only for the reading that wrote it, so this is not expected; it is
 * checked right after the limits so a refusal is named there, never as the generic text at the end. */
export const SETUP_READINGS_KEPT_TEXT = "The readings you kept do not check on their own: one of them depends on a part of your strategy that is "
  + "not saved (a take-profit, a filter you said no to, or a limit or stop you changed). Nothing was saved; write that part in its own "
  + "sentence, then open the setup card again.";
/** L4: the line that asks for a rewrite (a conflict, an unclear sentence, a tripwire answer 2 or a removed needs-data part). */
export const SETUP_READINGS_REWRITE = "Rewrite your strategy with that part changed, then press Enter (Esc leaves without saving). The AI reads it again.";
/** Agent language layer L4 (design 2.2, 2.3, 2.6; D-20261129-23, -24, -27): one interpret call over the owner's own words, bound to
 * them by code; the checked readings beside the owner's words; then every question that keeps START closed: a conflict and an unclear
 * sentence ask for a rewrite (never resolved by picking one); a tripwire question is answered (the AI's reading, which the owner then
 * confirms with START, or a rewrite: a word reader's value never becomes a reading); a condition the program cannot see is removed (a
 * rewrite) or kept. A refusal or no answer saves nothing and never falls back to the word readers. Nothing is saved here. */
async function readingsStep(deps: SetupCardDeps, ask: (question: string) => Promise<string>, own: string, review: SetupRuleReview):
  Promise<{ own: string; review: SetupRuleReview; read: SetupReadingsRead }> {
  const { io } = deps;
  for (let round = 0; round < 8; round++) {
    let interpret: PrivateBrainInterpret | undefined;
    try { interpret = await deps.interpretSetup!(own); } catch { interpret = undefined; }
    if (!interpret) throw new Leave(SETUP_READINGS_UNAVAILABLE);
    const bound = setupReadingsBind(own, interpret);
    if (!bound.ok) throw new Leave(bound.text);
    const { read } = bound;
    await io.write(["", SETUP_READINGS_TITLE, ...judgmentReadingsBlock({ readings: read.readings, absent: read.absent, stage: "early",
      ...(setupAiSellsOn(deps) ? { sellsOn: true } : {}) }).slice(1).map((line) => line.replace(/^ {4}/, "  ")),
      ""].join("\n"));
    let rewrite = false;
    for (const conflict of read.conflicts) { await io.write(`${BEHAVIOR_RULE_READING_CONFLICT_TEXT[conflict.code]}\n`); rewrite = true; }
    for (const item of read.readings.filter((entry) => entry.reading.kind === "unclear")) {
      await io.write([...setupReadingLines(item, undefined, undefined, "early").map((line) => `  ${line}`), ""].join("\n")); rewrite = true;
    }
    for (const question of rewrite ? [] : read.questions) {
      await io.write(["", ...setupTripwireQuestionLines(question, read.statements, read.wordIds).map((line) => `  ${line}`), ""].join("\n"));
      await io.write(`\n${choiceLines(SETUP_TRIPWIRE_CHOICES).join("\n")}\n\n`);
      let choice: string;
      for (;;) { choice = await ask(SETUP_TRIPWIRE_CHOICE); if (choice === "1" || choice === "2") break; await io.write(`${choice.trim() === "" ? choiceNoDefault(2) : "Type 1 or 2."}\n`); }
      if (choice === "2") { rewrite = true; break; }
    }
    // D-20261129-03: a condition the program cannot see in a buy sentence is removed or kept (one in an AI sell sentence holds no buy).
    const sells = setupReadingSells(read.readings);
    const unseen = rewrite ? [] : read.readings.filter((entry) => entry.reading.kind === "needs_data" && !sells.has(entry.statementIndex));
    if (unseen.length) {
      await io.write(["", "THE PROGRAM CANNOT SEE these parts of your strategy. The AI cannot check them and never uses other data instead.",
        ...unseen.flatMap((item) => setupReadingLines(item, undefined, sells, "early").map((line) => `  ${line}`)), ""].join("\n"));
      await io.write(`\n${choiceLines(SETUP_READINGS_NEEDS_DATA_CHOICES).join("\n")}\n\n`);
      let choice: string;
      for (;;) { choice = await ask(SETUP_READINGS_NEEDS_DATA_CHOICE); if (choice === "1" || choice === "2") break; await io.write(`${choice.trim() === "" ? choiceNoDefault(2) : "Type 1 or 2."}\n`); }
      if (choice === "1") rewrite = true;
    }
    if (!rewrite) {
      if (!read.readings.some((item) => item.override !== undefined)) throw new Leave(SETUP_READINGS_NONE);
      // Review R1 M2: a sentence the 1.7.0 compile would hold (it looks like a buy size, and no size or "no rule" reading covers it) is
      // named with the reason and rewritten here, never a bare refusal later.
      const held = setupReadingsHeldSentences(own, read.readings);
      if (!held.length) return { own, review, read };
      await io.write(["", ...held.flatMap((item) => [`  "${item.sentence}"`, `    ${item.rest ? SETUP_READINGS_SIZE_REST_HELD : SETUP_READINGS_SIZE_HELD}`]), ""].join("\n"));
      rewrite = true;
    }
    // The program never rewrites the owner's words: the owner changes them, and the text is checked and read again.
    await io.write(`${SETUP_READINGS_REWRITE}\n`);
    const edited = io.edit ? await io.edit("strategy", own) : await io.ask("strategy");
    if (!edited?.trim()) throw new Leave(LEFT_BEFORE_CONFIRM);
    const again = await directiveStep(io, async (question) => (await io.ask(question))?.trim(), "ask",
      { judgment: true, initial: edited.trim(), readings: true, rewritten: true });
    if (again.kind === "left") throw new Leave(LEFT_BEFORE_CONFIRM);
    if (again.kind === "unfinished") throw new Leave(`${UNFINISHED} Open the setup card again.`);
    own = again.text; review = again.review;
  }
  throw new Leave(`${UNFINISHED} Open the setup card again.`);
}
/** 0.12.1: said when every part of the strategy is a rule the program checks itself (no statement the daemon's interpret call would read,
 * privateReadingsSetupInput, the same split the daemon refuses as text_unreadable): the text is never sent to be read. */
export const SETUP_READINGS_NOTHING_JUDGED = "Every part of this strategy is a rule the program checks itself, so in AI mode your model has nothing to judge.";
export const SETUP_READINGS_NOTHING_JUDGED_ADD = "  1  Add a part for your model to judge, for example: buy only when buyers keep coming in.";
export const SETUP_READINGS_NOTHING_JUDGED_RULES = "  2  Rules only: the program runs this strategy exactly as written.";
/** 0.12.1 (option a): before the interpret call, a strategy with no part for the owner's model to judge is never sent to the daemon; the
 * owner adds such a part (the text is checked again) or, on a fresh card (`rulesAllowed`), goes on in rules only with the same text. A text
 * the split cannot read is left to the daemon's own refusal. */
async function nothingJudgedStep(deps: SetupCardDeps, ask: (question: string) => Promise<string>, own: string, review: SetupRuleReview,
  rulesAllowed: boolean): Promise<{ kind: "ai"; own: string; review: SetupRuleReview } | { kind: "rules"; text: string }> {
  const { io } = deps;
  for (let round = 0; round < 8; round++) {
    if (privateReadingsSetupInput(own)?.judged.length !== 0) return { kind: "ai", own, review };
    await io.write(["", SETUP_READINGS_NOTHING_JUDGED, SETUP_READINGS_NOTHING_JUDGED_ADD, ...(rulesAllowed ? [SETUP_READINGS_NOTHING_JUDGED_RULES] : []), ""].join("\n"));
    let choice: string;
    const count = rulesAllowed ? 2 : 1;
    for (;;) {
      choice = await ask(choicePrompt("What now?", count));
      if (choice === "1" || (rulesAllowed && choice === "2")) break;
      await io.write(rulesAllowed ? `${choice.trim() === "" ? choiceNoDefault(2) : "Type 1 or 2."}\n` : "Type 1, or press Esc to leave without saving.\n");
    }
    if (choice === "2") return { kind: "rules", text: own };
    await io.write("Add that part to your strategy, then press Enter (Esc leaves without saving).\n");
    const edited = io.edit ? await io.edit("strategy", own) : await io.ask("strategy");
    if (!edited?.trim()) throw new Leave(LEFT_BEFORE_CONFIRM);
    const again = await directiveStep(io, async (question) => (await io.ask(question))?.trim(), "ask",
      { judgment: true, initial: edited.trim(), readings: true, rewritten: true });
    if (again.kind === "left") throw new Leave(LEFT_BEFORE_CONFIRM);
    if (again.kind === "unfinished") throw new Leave(`${UNFINISHED} Open the setup card again.`);
    own = again.text; review = again.review;
  }
  throw new Leave(`${UNFINISHED} Open the setup card again.`);
}
/** L4: a limit the owner wrote, from a checked reading, as the limits step's prefill (the owner's words; Enter keeps the value). */
function readingLimit(read: SetupReadingsRead | undefined, limit: "per_buy_max" | "daily" | "open_total" | "max_positions" | "stop_loss_pct"):
  SetupPrefill<string> | undefined {
  const found = read?.readings.find((item) => item.reading.kind === "limit" && item.reading.value.limit === limit);
  if (!found || found.reading.kind !== "limit") return undefined;
  // Review R1 I3: a value written in words is marked, and only a typed value keeps it.
  return { statementIndex: found.statementIndex, words: found.quote, value: found.reading.value.number, ...(found.words ? { inWords: true } : {}) };
}
/** L4: the readings START confirms (design 2.2 "Enforced by"): a filter only when its code filter was added or typed; a limit and a stop only
 * when the owner kept the value; a take-profit the grammar did not read is not stored (no compiled exit enforces it in this version). */
function keptReading(item: SetupReading, own: string, filterKeys: ReadonlySet<string>, kept: { perTrade: string; daily: string; stopPct?: string;
  maxPositions?: number; openTotalLamports?: string }): boolean {
  const reading = item.reading;
  switch (reading.kind) {
    case "filter": {
      const built = setupLiftSentence(own, setupReadingsFilterProposals([item])[0]!);
      return built.ok && filterKeys.has(conditionKey(built.condition));
    }
    case "limit": {
      const { limit, number } = reading.value;
      if (limit === "per_buy_max") return sameSol(number, kept.perTrade);
      if (limit === "daily") return sameSol(number, kept.daily);
      if (limit === "max_positions") return kept.maxPositions !== undefined && Number(number) === kept.maxPositions;
      if (limit === "stop_loss_pct") return kept.stopPct !== undefined && Number(number) === Number(kept.stopPct);
      // Stage K (TK2): the most in open trades is kept only when the owner kept that number in the limits step.
      if (limit === "open_total") {
        if (kept.openTotalLamports === undefined) return false;
        try { const parsed = parsePrivateCapArgument(number); return parsed.kind === "lamports" && parsed.lamports === kept.openTotalLamports; } catch { return false; }
      }
      return true;
    }
    case "code_exit": return reading.value.exit === "stop_loss" && kept.stopPct !== undefined && Number(reading.value.pct) === Number(kept.stopPct);
    default: return true;
  }
}
/** Delivery 3a-2 (plan 2.1, 12.2; D-20261128-06): the AI-mode questions of a fresh card or a switch: the strategy (the owner's own bytes,
 * compiled in the judgment tier; a condition the program cannot see is named and the owner chooses), filters the program can check (only
 * from the owner's numbers), the unbreakable limits (most per buy and per day without `none`, the worst-case loss stop, the max open
 * positions; limits the owner wrote in the strategy come prefilled), the sources, each buy (asked unless the strategy states the amount, at or
 * below the most per buy), the funding wait, and the percentage limits fixed into SOL. Nothing is saved here. */
/** Stage K (TK2): `saved` is the runner's saved state the card started from (the saved kernel limits and the AI daily cost are shown, and
 * Enter keeps them). */
async function judgmentSetup(deps: SetupCardDeps, ask: (question: string) => Promise<string>, ceiling: SummaryExtras["ceiling"], slippageBps: string,
  saved: SetupSavedState): Promise<{ batch: SetupBatch; address: string | undefined; balance: bigint | undefined } | { rules: string }> {
  const { io, agentId } = deps;
  // D-20261129-30 (review A F-2): under the execution switch an armed agent is refused before any question (disarm first, then START); the
  // confirmation refuses it again (confirmJudgmentBatch).
  if (deps.judgmentExecution ?? PRIVATE_JUDGMENT_CAPABILITIES.execution) {
    let armed: boolean | undefined = false;
    if (deps.armed) { try { armed = await deps.armed(); } catch { armed = undefined; } }
    if (armed === undefined) throw new Leave(NOT_READABLE);
    if (armed) throw new Leave(PRIVATE_RULE_JUDGMENT_DISARM_TEXT);
  }
  await io.write(deps.judgmentEdit ? "\nChange the AI-mode strategy: your saved strategy is below, and the questions that follow are asked again. Nothing is saved until the one confirmation at the end.\n\nStep: your strategy.\n"
    : deps.judgmentSwitch !== undefined
      ? "\nSwitch to AI mode: your saved strategy is checked again in AI mode. Nothing is saved until the one confirmation at the end.\n\nStep: your strategy.\n"
      : "\nSetup: what the agent will do. Nothing is saved until the one confirmation at the end.\n\nStep: your strategy.\n");
  const directive = await directiveStep(io, async (question) => (await io.ask(question))?.trim(), "ask",
    { judgment: true, ...(deps.judgmentSwitch !== undefined ? { initial: deps.judgmentSwitch } : {}), ...(deps.interpretSetup ? { readings: true } : {}) });
  if (directive.kind === "left") throw new Leave(LEFT_BEFORE_CONFIRM);
  if (directive.kind === "unfinished") throw new Leave(`${UNFINISHED} Open the setup card again.`);
  let { text: own, review } = directive;
  // Review A F-4: a saved strategy (a switch or an AI-mode edit) that ends with the stop the program appends on Enter is not taken as the
  // owner's own worst-case loss: that clause is taken off and the stop is asked again below (D-20261129-07).
  const withoutStop = deps.judgmentSwitch !== undefined ? setupWithoutProgramStop(own) : undefined;
  if (withoutStop !== undefined) {
    const again = reviewSetupRules(withoutStop, "judgment");
    if (!again) throw new Leave("Your saved strategy could not be checked again without its stop loss. Nothing was saved; open the setup card again.");
    await io.write(`${SETUP_PROGRAM_STOP_TEXT}\n`);
    own = withoutStop; review = again;
  }
  // L4 (design 2.1-2.6): under the readings seam the AI reads the owner's final words once; code binds and checks the readings, the owner
  // answers every question, and the rest of the card compiles with the readings override (compiler 1.7.0), as START saves it.
  let read: SetupReadingsRead | undefined;
  if (deps.interpretSetup) {
    // 0.12.1: nothing for the owner's model to judge is never sent; rules only is offered on a fresh card (not a switch or an AI-mode edit).
    const judged = await nothingJudgedStep(deps, ask, own, review, deps.judgmentSwitch === undefined && deps.judgmentEdit !== true);
    if (judged.kind === "rules") return { rules: judged.text };
    ({ own, review } = judged);
    const step = await readingsStep(deps, ask, own, review);
    own = step.own; read = step.read;
    const withReadings = reviewSetupRules(own, "judgment", setupReadingsOverrides(read.readings));
    if (!withReadings?.understood) throw new Leave(SETUP_READINGS_COMPILE);
    review = withReadings;
  }
  const allReadings = read ? setupReadingsOverrides(read.readings) : undefined;
  const directiveAmount = setupDirectiveAmount(review.compilation);
  const directiveLamports = directiveAmount === undefined ? undefined : sizingLamports(agentId, directiveAmount, slippageBps);
  if (directiveAmount !== undefined && directiveLamports === undefined) {
    throw new Leave(`The buy amount in your strategy (${directiveAmount} SOL) cannot be used as a buy size. Nothing was saved; change the amount and open the setup card again.`);
  }
  const filters = await liftFiltersStep(deps, ask, own, review, allReadings);
  // L4 (design 2.6 "What leaves the tripwire role"): with readings, the limits come prefilled from the checked `limit` readings; the word
  // reader only asked its tripwire questions.
  const phrases = read ? undefined : privateJudgmentLimitPhrases(review.compilation);
  const fromReadings = read ? { perBuySol: readingLimit(read, "per_buy_max"), dailySol: readingLimit(read, "daily"), openTotalSol: readingLimit(read, "open_total"),
    maxPositions: ((phrase) => (phrase && /^[1-9][0-9]?$/.test(phrase.value) && Number(phrase.value) <= 50 ? { ...phrase, value: Number(phrase.value) } : undefined))(readingLimit(read, "max_positions")),
    stop: readingLimit(read, "stop_loss_pct") ?? ((item) => (item && item.reading.kind === "code_exit" && item.reading.value.exit === "stop_loss"
      ? { statementIndex: item.statementIndex, words: item.quote, value: item.reading.value.pct, ...(item.words ? { inWords: true } : {}) } : undefined))(read.readings.find((entry) =>
      entry.reading.kind === "code_exit" && entry.reading.value.exit === "stop_loss")) } : undefined;
  const written = fromReadings ?? (phrases?.state === "found" ? phrases : undefined);
  io.step?.(7);
  // 0.13.0 U2 (spec 2.1, 2.9): the AI budget is asked once, in step 3; the first setup shows it here as a fact. A change of a saved strategy
  // (a switch or an AI-mode edit) still offers it below, with Enter keeping it.
  const firstSetup = deps.judgmentSwitch === undefined && deps.judgmentEdit !== true;
  const budgetNow = typeof saved.budget === "object" ? formatPrivateModelUsd(saved.budget.limitMicroUsd) : undefined;
  await io.write(limitsIntro(ceiling, true, budgetNow));
  // D-20261129-27, review R1 I3: a limit or stop written in words is proved only by the owner typing the value shown (Enter does not keep it).
  if (read?.readings.some((item) => (item.reading.kind === "limit" || (item.reading.kind === "code_exit" && item.reading.value.exit === "stop_loss"))
    && item.words)) await io.write(`${SETUP_READINGS_LIMIT_WORDS_TEXT}\n`);
  const kernelOn = deps.kernelLimits ?? PRIVATE_KERNEL_LIMITS_ENABLED;
  // The step's questions in this mode: the two caps, the stop-loss and the max coins unless the strategy states them, the two kernel limits.
  const stopAsked = !review.stopLossStated;
  const maxAsked = typeof privateCompilationMaxPositions(review.compilation) !== "number";
  const count = 2 + (stopAsked ? 1 : 0) + (maxAsked ? 1 : 0) + (kernelOn ? 2 : 0);
  let index = 2;
  const next = (asked: boolean): QuestionPlace => (asked ? { index: ++index, count } : {});
  const limits = await limitsStep(io, ask, ceiling, directiveAmount !== undefined && directiveLamports !== undefined ? { sol: directiveAmount, lamports: directiveLamports } : undefined,
    true, written?.perBuySol, fromReadings?.dailySol, { count, intro: false });
  const stopPct = await judgmentStopStep(io, ask, review, fromReadings?.stop, next(stopAsked));
  const maxPositions = await judgmentMaxPositionsStep(io, ask, review, written?.maxPositions, next(maxAsked));
  // Stage K (TK2; plan 12.2 items 6-8): the most in open trades (prefilled from the owner's own strategy words, D-20261129-14), the daily
  // loss stop (asked only) and the AI daily cost. A percentage per-buy limit is fixed into SOL after funding and checked again there.
  const savedLimits = typeof saved.limits === "object" ? saved.limits : undefined;
  const perTradeAsked = parsePrivateCapArgument(limits.perTrade);
  const openTotalPlace = next(kernelOn);
  const openTotalStep = (min: bigint | undefined, reason?: string) => kernelLimitStep(io, ask, { question: SETUP_JUDGMENT_OPEN_TOTAL_QUESTION,
    text: SETUP_JUDGMENT_OPEN_TOTAL_TEXT, stored: savedLimits?.openTotal, ...(written?.openTotalSol ? { prefill: written.openTotalSol } : {}),
    ...(min !== undefined ? { min } : {}), ...(reason ? { reason } : {}), block: guideBlock("limits.open_total", reason ? { noExample: true } : openTotalPlace) });
  // D-20261202-04: while the kernel limits cannot be set, neither is asked (the batch keeps whatever is stored), and a most in open trades
  // the owner wrote is named as not enforced (its reading is not kept below).
  if (!kernelOn && written?.openTotalSol) await io.write(`${setupKernelUnenforcedText(written.openTotalSol.words, written.openTotalSol.value)}\n`);
  let openTotal = kernelOn ? await openTotalStep(perTradeAsked.kind === "lamports" ? BigInt(perTradeAsked.lamports) : undefined) : undefined;
  const dailyLoss = kernelOn ? await kernelLimitStep(io, ask, { question: SETUP_JUDGMENT_DAILY_LOSS_QUESTION, text: SETUP_JUDGMENT_DAILY_LOSS_TEXT,
    stored: savedLimits?.dailyLoss, block: guideBlock("limits.daily_loss", next(true)) }) : undefined;
  const budget = firstSetup ? undefined : await aiCostStep(io, ask, saved.budget);
  // L4: the readings START confirms, and the one compile that binds them (the batch digests below come from it). Review R1 N2 (second
  // round): every answer that decides which readings are kept is in, so that exact subset is compiled here, before the sources and the buy
  // size, and a refusal is named instead of the generic text at the end.
  const keptStop = stopPct ?? (review.stopLossStated ? String(Math.abs(review.compilation.rules.risk.stopLossPct)) : undefined);
  const statedMax = privateCompilationMaxPositions(review.compilation);
  const keptMax = maxPositions ?? (typeof statedMax === "number" ? statedMax : undefined);
  const filterKeys = new Set([...privateTypedEntryConditions(review.compilation.rules), ...filters.map((item) => item.condition)].map(conditionKey));
  const shownReadings = read ? read.readings.filter((item) => item.override !== undefined && keptReading(item, own, filterKeys,
    { perTrade: limits.perTrade, daily: limits.daily, ...(keptStop !== undefined ? { stopPct: keptStop } : {}),
      ...(keptMax !== undefined ? { maxPositions: keptMax } : {}),
      ...((kept) => (kept ? { openTotalLamports: kept.lamports } : {}))(kernelAfter(savedLimits?.openTotal, openTotal)) })) : undefined;
  const finalReadings = shownReadings ? setupReadingsOverrides(shownReadings) : undefined;
  if (finalReadings && !finalReadings.length) throw new Leave(SETUP_READINGS_NONE);
  if (finalReadings && !reviewSetupRules(own, "judgment", finalReadings)?.understood) throw new Leave(SETUP_READINGS_KEPT_TEXT);
  const sources = await sourcesStep(io, ask, deps, directiveAmount === undefined ? { index: 1, count: 2 } : {});
  const perTradeCap = parsePrivateCapArgument(limits.perTrade);
  let each: { amountSol: string; lamports: bigint } | undefined;
  if (directiveAmount !== undefined) {
    await io.write(`\nBuy size: ${directiveAmount} SOL, from your strategy. Price tolerance ${slippagePercent(slippageBps)} (change it later in Settings).\n`);
  } else {
    // Plan 2.1: required, no default, parsed by code from the owner's answer; the AI never picks a size.
    await io.write(guideBlock("sources.buy_size", { index: 2, count: 2, facts: [`AI mode: one buy is ${setupJudgmentSizing("this amount")}.`] }));
    each = await buySizeStep(io, ask, agentId, slippageBps, perTradeCap.kind === "lamports" ? BigInt(perTradeCap.lamports) : undefined,
      perTradeCap.kind === "lamports" ? lamportsToSol(perTradeCap.lamports) : "", SETUP_JUDGMENT_EACH_BUY_QUESTION);
  }
  const added = additionSentences({ filters, ...(stopPct !== undefined ? { stopPct } : {}), ...(maxPositions !== undefined ? { maxPositions } : {}) });
  const final = judgmentRoundTrip(own, review, added, { filters: filters.map((item) => item.condition), exits: true,
    ...(stopPct !== undefined ? { stopPct } : {}), ...(maxPositions !== undefined ? { maxPositions } : {}) }, finalReadings);
  if (!final) throw new Leave("The program could not add your answers to the strategy exactly as typed, so nothing was saved. Open the setup card again.");
  const text = added.length ? [own, ...added].join("; ") : own;
  // The funding minimum: one buy of the most it may use plus fees (a multiple may buy up to the most per buy). A percentage per-buy limit is
  // fixed into SOL only after funding, so until then the minimum covers one buy of the per-buy amount.
  const largest = directiveLamports ?? (perTradeCap.kind === "lamports" ? BigInt(perTradeCap.lamports) : each?.lamports);
  const address = await deps.walletAddress();
  let balance: bigint | undefined;
  if (!address) await io.write("\nThe trading wallet address is not verified in this runner session yet (unlock it first), so no funding address is shown.\n");
  else {
    const minimum = setupFundingMinimum(largest ?? 0n);
    balance = await fundingWait(io, deps, address, minimum, largest !== undefined
      ? `Send at least ${solText(minimum)}: one buy of at most ${solText(largest)} plus about ${solText(SETUP_FUNDING_MARGIN_LAMPORTS)} for fees. Fund it only with what the agent may use.`
      : `Send what the agent may use: your Max per buy is a share of the balance, plus about ${solText(SETUP_FUNDING_MARGIN_LAMPORTS)} for fees.`);
  }
  const fixed = await fixLimits(io, deps, limits.perTrade, limits.daily);
  if (fixed.perTrade.kind === "lamports" && directiveLamports !== undefined && directiveLamports > BigInt(fixed.perTrade.lamports)) {
    throw new Leave(`Your strategy buys ${directiveAmount} SOL, above that Max per buy. Nothing was saved; open the setup card again with a larger `
      + "Max per buy, or change the amount in your strategy.");
  }
  if (each && fixed.perTrade.kind === "lamports" && each.lamports > BigInt(fixed.perTrade.lamports)) {
    await io.write(`Each buy of ${each.amountSol} SOL is above that Max per buy. Choose a smaller amount (a smaller buy needs no more funding).\n`);
    each = await buySizeStep(io, ask, agentId, slippageBps, BigInt(fixed.perTrade.lamports), lamportsToSol(fixed.perTrade.lamports), SETUP_JUDGMENT_EACH_BUY_QUESTION);
  }
  // Stage K: the most in open trades is never below the per-buy limit fixed now (the ledger refuses that pair); it is asked again.
  const keptOpen = kernelAfter(savedLimits?.openTotal, openTotal);
  if (kernelOn && fixed.perTrade.kind === "lamports" && keptOpen && BigInt(keptOpen.lamports) < BigInt(fixed.perTrade.lamports)) {
    openTotal = await openTotalStep(BigInt(fixed.perTrade.lamports), `${PRIVATE_KERNEL_OPEN_TOTAL_BELOW_TEXT} Your Max per buy is now ${lamportsToSol(fixed.perTrade.lamports)}.`);
    // A kept open-total reading was confirmed for the number now replaced: the readings START would save no longer match it.
    if (shownReadings?.some((item) => item.reading.kind === "limit" && item.reading.value.limit === "open_total")) {
      throw new Leave("Your Max in open trades changed after the AI's reading of your strategy was checked. Nothing was saved; open the setup card again.");
    }
  }
  const kernel: SetupKernelLimits = { ...(openTotal ? { openTotal } : {}), ...(dailyLoss ? { dailyLoss } : {}) };
  const amountSol = directiveAmount ?? each!.amountSol;
  const exit = privateRuleExitSnapshot(final.compilation.rules);
  const view = setupJudgmentView(final.compilation);
  // Delivery 3b T11 (display only): the open AI positions the AI daily cost can check, for a strategy with a sell rule a review may cite, read
  // only while AI sells are on (off: nothing is asked of the runner).
  let reviewCapacity: number | undefined;
  if (setupAiSellsOn(deps) && deps.reviewCapacity && privateReviewSellRules(final.compilation).length > 0) {
    try {
      reviewCapacity = await deps.reviewCapacity({ exactSource: text, rules: final.compilation.rules, ...(budget ? { dailyLimitMicroUsd: budget.microUsd } : {}) });
    } catch { reviewCapacity = undefined; }
    if (reviewCapacity !== undefined && (!Number.isSafeInteger(reviewCapacity) || reviewCapacity < 0)) reviewCapacity = undefined;
  }
  const batch: SetupBatch = { mode: "legacy", judgment: true,
    rules: { text, compiled: { rulesDigest: final.compilation.rulesDigest, compiledDigest: final.compilation.compiledDigest },
      lines: setupJudgmentRuleLines(final.compilation.rules, privateCompilationMaxPositions(final.compilation), final.compilation.compiled),
      ...(exit ? { exit: { stopLossBps: exit.stopLossBps, takeProfitLevels: exit.takeProfitLevels.length } } : {}),
      // L4: with readings, the conditions the program cannot see are the needs-data readings (in the readings block), never the word reader.
      judgment: view ? (read ? { statements: view.statements, factless: view.factless } : view) : { statements: [], factless: [] },
      ...(added.length ? { own, added } : {}),
      ...(read && finalReadings && shownReadings ? { readings: { overrides: finalReadings, shown: shownReadings, absent: read.absent } } : {}),
      ...((stated) => (typeof stated === "number" ? { maxPositions: stated } : {}))(privateCompilationMaxPositions(final.compilation)),
      ...(reviewCapacity !== undefined ? { reviewCapacity } : {}) },
    limits: { ...limits, fixed, ...(kernel.openTotal || kernel.dailyLoss ? { kernel } : {}) },
    sizing: { amountSol, slippageBps, fromStrategy: directiveAmount !== undefined }, ...(sources ? { sources } : {}), ...(budget ? { budget } : {}) };
  return { batch, address, balance };
}
/** Delivery 3a-1: the AI-mode START card (Delivery 2's typed START) and its saves. With the execution switch off, START saves only: it never
 * calls the start or arm command (a judgment head is not armable then), and an armed agent is refused before anything is asked (M9: switching
 * to AI mode while armed would leave open positions without automatic sells after a restart). Delivery 3a-2: with the execution switch on,
 * the card ends as the legacy card does (START saves and starts). D-20261129-30 (review A F-2): an armed agent is refused there too (disarm
 * first, then START), so AI buys never resume between the saves under numbers the card did not show. */
/** Delivery 3b T11: AI sells are on for this card: the model exits switch (or its seam) together with the execution switch (or its seam). */
function setupAiSellsOn(deps: Pick<SetupCardDeps, "modelExits" | "judgmentExecution">): boolean {
  return (deps.judgmentExecution ?? PRIVATE_JUDGMENT_CAPABILITIES.execution) === true && (deps.modelExits ?? PRIVATE_JUDGMENT_CAPABILITIES.modelExits) === true;
}
async function confirmJudgmentBatch(deps: SetupCardDeps, batch: SetupBatch, saved: SetupSavedState, extras: SummaryExtras): Promise<SetupCardResult> {
  const { io, agentId, pending } = deps;
  const executing = deps.judgmentExecution ?? PRIVATE_JUDGMENT_CAPABILITIES.execution;
  let armed: boolean | undefined = false;
  if (deps.armed) { try { armed = await deps.armed(); } catch { armed = undefined; } }
  if (armed === undefined) throw new Leave(NOT_READABLE, pending);
  if (armed) throw new Leave(executing ? PRIVATE_RULE_JUDGMENT_DISARM_TEXT : `${PRIVATE_RULE_JUDGMENT_POSITIONS_OPEN_TEXT} Nothing was saved.`, pending);
  const phrase = setupStartPhrase(agentId, deps.multipleAgents ? await deps.multipleAgents().catch(() => true) : false);
  if (executing) {
    const shown: SummaryExtras = { ...extras, executing: true, ...(setupAiSellsOn(deps) ? { sells: true as const } : {}) };
    const start: SetupStart | undefined = deps.start
      ? { phrase, rpcHost: deps.rpcHost ? await deps.rpcHost().catch(() => undefined) : undefined, judgment: true } : undefined;
    const outcome = await confirmSetupBatch(deps, batch, saved, shown, pending !== undefined, start);
    if (outcome === "change") { await io.write(CHANGE_RESTART); return await runSetupCard(withoutPending(deps)); }
    if (typeof outcome === "object" && "started" in outcome) {
      await startAfterSaves(deps, batch, outcome.started, shown, start?.rpcHost);
      return { kind: "armed_step" };
    }
    if (outcome !== true) return outcome;
    await io.write("\nEverything is saved. Last step: arm live trading.\n");
    await deps.arm();
    return { kind: "armed_step" };
  }
  const outcome = await confirmSetupBatch(deps, batch, saved, extras, pending !== undefined, { phrase, rpcHost: undefined, judgment: true });
  if (outcome === "change") { await io.write(CHANGE_RESTART); return await runSetupCard(withoutPending(deps)); }
  if (outcome !== true && !("started" in outcome)) return outcome;
  await io.write("\nEverything is saved. AI mode only watches in this version: its decisions appear in your feed, and nothing is armed or bought.\n");
  return { kind: "watch_only" };
}
export async function runSetupCard(deps: SetupCardDeps): Promise<SetupCardResult> {
  const { io, agentId, pending } = deps;
  const ask = async (question: string): Promise<string> => {
    const answer = await io.ask(question);
    if (answer === null) throw new Leave(LEFT_BEFORE_CONFIRM, pending);
    return answer.trim();
  };
  try {
    // 0.13.0 U1: the setup card starts at step 6 of the shown list (each later step names its own).
    io.step?.(6);
    const saved = await startState(deps, pending);
    const slippageBps = SETUP_DEFAULTS.slippageBps;
    const ceiling = await deps.ceiling();
    let batch: SetupBatch;
    let address: string | undefined; let balance: bigint | undefined;
    // Delivery 3a-1: the AI-mode card (the mode choice only under the judgment entries seam, or the owner's switch to AI mode). 0.12.1: a
    // strategy with nothing for the owner's model to judge may go on in rules only, with the same text (`rulesText`).
    let judged: Awaited<ReturnType<typeof judgmentSetup>> | undefined;
    // Asked only where the chain below reaches it (no kept batch, no saved strategy unless this is the switch).
    const resumed = pending !== undefined || (typeof saved.rules === "object" && deps.judgmentSwitch === undefined);
    if (!resumed && (deps.judgmentSwitch !== undefined || (deps.judgment === true
      && await modeStep(io, ask, deps.judgmentExecution ?? PRIVATE_JUDGMENT_CAPABILITIES.execution) === "judgment"))) {
      judged = await judgmentSetup(deps, ask, ceiling, slippageBps, saved);
    }
    const rulesText = judged && "rules" in judged ? judged.rules : undefined;
    if (pending) {
      // T8: the batch of an earlier run of this card whose save stopped: the same summary, what is saved and what is left.
      batch = pending;
      await io.write("\nSetup: finishing what was not saved last time. The summary shows what is already saved and what is left.\n");
      // Delivery 2 A.2: the address and balance in every branch (no funding wait here), so the START card can show and compare them.
      address = await deps.walletAddress();
      balance = address ? await deps.balance() : undefined;
    } else if (typeof saved.rules === "object" && deps.judgmentSwitch === undefined) {
      // T8 after a restart: the strategy is saved but the rest of the batch is not (the values of the earlier run are gone). Only the
      // missing values are asked; what is saved is shown as the runner reports it.
      // Delivery 3a-1: a saved judgment strategy (its marker, whatever this build's seam) keeps the AI-mode card: no `none` limit (a saved
      // `none` is asked again). Delivery 3a-2 (plan 2.1): its per-buy amount is asked as "Each buy", at or below the most per buy.
      const judgmentHead = saved.rules.judgment !== undefined;
      batch = { mode: "legacy", ...(judgmentHead ? { judgment: true as const } : {}) };
      await io.write("\nSetup: your strategy is saved; a few settings are not. Only those are asked, then one confirmation.\n");
      const strategyAmount = saved.rules.directiveAmountSol;
      const strategyLamports = strategyAmount === undefined ? undefined : sizingLamports(agentId, strategyAmount, slippageBps);
      // 0.13.0 U2 (spec 2.1): the same order in both modes: Limits (step 7), then Sources and buy size (step 8). The save order is unchanged.
      if (saved.limits === "unset" || (judgmentHead && typeof saved.limits === "object" && (saved.limits.perTrade.kind !== "lamports" || saved.limits.daily.kind !== "lamports"))) {
        const limits = await limitsStep(io, ask, ceiling, strategyAmount !== undefined && strategyLamports !== undefined ? { sol: strategyAmount, lamports: strategyLamports } : undefined,
          judgmentHead, undefined, undefined, { count: 2, ...(typeof saved.budget === "object" ? { budget: formatPrivateModelUsd(saved.budget.limitMicroUsd) } : {}) });
        batch.limits = { ...limits, fixed: await fixLimits(io, deps, limits.perTrade, limits.daily) };
      }
      if (saved.sources === "unset") batch.sources = await sourcesStep(io, ask, deps);
      if (saved.sizing === "missing") {
        const limit = batch.limits?.fixed.perTrade ?? (typeof saved.limits === "object" ? saved.limits.perTrade : undefined);
        if (strategyAmount !== undefined && strategyLamports !== undefined) {
          if (limit?.kind === "lamports" && strategyLamports > BigInt(limit.lamports)) {
            throw new Leave(`Your strategy buys ${strategyAmount} SOL, above your Max per buy. Nothing more was saved; change the amount with /strategy, or the limit in Settings.`);
          }
          batch.sizing = { amountSol: strategyAmount, slippageBps, fromStrategy: true };
        } else if (judgmentHead) {
          io.step?.(8);
          await io.write(guideBlock("sources.buy_size", { facts: [`AI mode: one buy is ${setupJudgmentSizing("this amount")}.`] }));
          const size = await buySizeStep(io, ask, agentId, slippageBps, limit?.kind === "lamports" ? BigInt(limit.lamports) : undefined,
            limit?.kind === "lamports" ? lamportsToSol(limit.lamports) : "", SETUP_JUDGMENT_EACH_BUY_QUESTION);
          batch.sizing = { amountSol: size.amountSol, slippageBps, fromStrategy: false };
        } else {
          io.step?.(8);
          await io.write(guideBlock("sources.buy_size"));
          const size = await buySizeStep(io, ask, agentId, slippageBps, limit?.kind === "lamports" ? BigInt(limit.lamports) : undefined,
            limit?.kind === "lamports" ? lamportsToSol(limit.lamports) : "");
          batch.sizing = { amountSol: size.amountSol, slippageBps, fromStrategy: false };
        }
      }
      address = await deps.walletAddress();
      balance = address ? await deps.balance() : undefined;
    } else if (judged && !("rules" in judged)) {
      ({ batch, address, balance } = judged);
    } else {
      // 1. The owner's strategy (examples only as inspiration; the stop-loss question only when it names none). 0.12.1: from AI mode with
      // nothing to judge, the owner's same text is checked again in rules only.
      await io.write(rulesText !== undefined ? "\nRules only: the program runs your strategy as written. Nothing is saved until the one confirmation at the end.\n\nStep: your strategy.\n"
        : "\nSetup: what the agent will do. Nothing is saved until the one confirmation at the end.\n\nStep: your strategy.\n");
      const directive = await directiveStep(io, async (question) => (await io.ask(question))?.trim(), "ask",
        rulesText !== undefined ? { initial: rulesText, rewritten: true } : {});
      if (directive.kind === "left") throw new Leave(LEFT_BEFORE_CONFIRM);
      if (directive.kind === "unfinished") throw new Leave(`${UNFINISHED} Open the setup card again.`);
      const { text, review } = directive;
      const directiveAmount = setupDirectiveAmount(review.compilation);
      const directiveLamports = directiveAmount === undefined ? undefined : sizingLamports(agentId, directiveAmount, slippageBps);
      if (directiveAmount !== undefined && directiveLamports === undefined) {
        throw new Leave(`The buy amount in your strategy (${directiveAmount} SOL) cannot be used as a buy size. Nothing was saved; change the amount and open the setup card again.`);
      }
      // 0.13.0 U2 (spec 2.1): the same order as AI mode. 2. Spend limits (S3: typed by the owner; step 7), then 3. signal sources (Telegram
      // and Discord sources stay on the Hub page: there is no runner path for them) and 4. the buy size (the strategy's own amount when it
      // states one; step 8). The save order of the confirmation is unchanged.
      const limits = await limitsStep(io, ask, ceiling, directiveAmount !== undefined && directiveLamports !== undefined ? { sol: directiveAmount, lamports: directiveLamports } : undefined,
        false, undefined, undefined, { count: 2, ...(typeof saved.budget === "object" ? { budget: formatPrivateModelUsd(saved.budget.limitMicroUsd) } : {}) });
      const sources = await sourcesStep(io, ask, deps, directiveAmount === undefined ? { index: 1, count: 2 } : {});
      const perTradeCap = parsePrivateCapArgument(limits.perTrade);
      let amountSol = directiveAmount ?? ""; let amountLamports = directiveLamports ?? 0n;
      if (directiveAmount !== undefined) {
        await io.write(`\nBuy size: ${directiveAmount} SOL per buy, from your strategy. Price tolerance ${slippagePercent(slippageBps)} (change it later in Settings).\n`);
      } else {
        await io.write(guideBlock("sources.buy_size", { index: 2, count: 2 }));
        ({ amountSol, lamports: amountLamports } = await buySizeStep(io, ask, agentId, slippageBps, perTradeCap.kind === "lamports" ? BigInt(perTradeCap.lamports) : undefined,
          perTradeCap.kind === "lamports" ? lamportsToSol(perTradeCap.lamports) : ""));
      }
      // 5. Funding (before the summary while a percentage limit is fixed from the balance).
      address = await deps.walletAddress();
      balance = await fundingStep(io, deps, address, amountSol, amountLamports);
      // 6. A percentage limit is fixed into SOL now, from the wallet balance after funding.
      const fixed = await fixLimits(io, deps, limits.perTrade, limits.daily);
      if (fixed.perTrade.kind === "lamports" && amountLamports > BigInt(fixed.perTrade.lamports)) {
        if (directiveAmount !== undefined) {
          throw new Leave(`Your strategy buys ${directiveAmount} SOL, above that Max per buy. Nothing was saved; open the setup card again with a larger `
            + "Max per buy, or change the amount in your strategy.");
        }
        await io.write(`A buy of ${amountSol} SOL is above that Max per buy. Choose a smaller size (a smaller buy needs no more funding).\n`);
        ({ amountSol } = await buySizeStep(io, ask, agentId, slippageBps, BigInt(fixed.perTrade.lamports), lamportsToSol(fixed.perTrade.lamports)));
      }
      // Delivery 2 A.5: the exit arming will bind, from the same compilation the summary shows (one derivation, private-arming.ts).
      const exit = privateRuleExitSnapshot(review.compilation.rules);
      batch = { mode: "legacy",
        rules: { text, compiled: { rulesDigest: review.compilation.rulesDigest, compiledDigest: review.compilation.compiledDigest },
          lines: setupRulesSummary(review.compilation.rules, privateCompilationMaxPositions(review.compilation), review.compilation.compiled),
          ...(exit ? { exit: { stopLossBps: exit.stopLossBps, takeProfitLevels: exit.takeProfitLevels.length } } : {}) },
        limits: { ...limits, fixed }, sizing: { amountSol, slippageBps, fromStrategy: directiveAmount !== undefined }, ...(sources ? { sources } : {}) };
    }
    if (batch.judgment) return await confirmJudgmentBatch(deps, batch, saved, { ...(ceiling ? { ceiling } : {}), facts: await deps.facts(),
      ...(address ? { address } : {}), ...(balance !== undefined ? { balance } : {}) });
    // 7. One summary of everything, one typed START (Delivery 2 A; CONFIRM <agent> without `deps.start`), code-built, no JSON; then the
    // saves in order; 8. START compares and arms, or today's arm card. An agent already armed keeps CONFIRM and today's arm card.
    let armedNow: boolean | undefined = false;
    if (deps.start && deps.armed) { try { armedNow = await deps.armed(); } catch { armedNow = undefined; } }
    const start: SetupStart | undefined = deps.start && armedNow === false
      ? { phrase: setupStartPhrase(agentId, deps.multipleAgents ? await deps.multipleAgents().catch(() => true) : false), rpcHost: deps.rpcHost ? await deps.rpcHost().catch(() => undefined) : undefined } : undefined;
    const extras: SummaryExtras = { ...(ceiling ? { ceiling } : {}), facts: await deps.facts(), ...(address ? { address } : {}), ...(balance !== undefined ? { balance } : {}),
      ...(armedNow === true ? { armed: true as const } : {}) };
    const outcome = await confirmSetupBatch(deps, batch, saved, extras, pending !== undefined, start);
    // Review F2: CHANGE drops the kept values; the questions for what is still to save are asked again (nothing was sent).
    if (outcome === "change") { await io.write(CHANGE_RESTART); return await runSetupCard(withoutPending(deps)); }
    if (typeof outcome === "object" && "started" in outcome) {
      await startAfterSaves(deps, batch, outcome.started, extras, start?.rpcHost);
      return { kind: "armed_step" };
    }
    if (outcome !== true) return outcome;
    await io.write("\nEverything is saved. Last step: arm live trading.\n");
    await deps.arm();
    return { kind: "armed_step" };
  } catch (error: unknown) {
    if (error instanceof Leave) { await io.write(`${error.reason}\n`); return { kind: "left", reason: error.reason, ...(error.batch ? { batch: error.batch } : {}) }; }
    throw error;
  }
}

/** A2 T7: the verified guardrails the guardrails setup card reads (the effective limits and when the record was signed). */
export interface SetupGuardrails { limits: RunnerGuardrailsLimits; approvedAt: string | null }
/** A2 T7, plan section 2.8 steps 4-8 (guardrails mode; the five limits were signed in the Hub visit before this card): the directive with
 * no stop-loss question (K1 a), the signal sources, the buy size only when the directive states none, ONE review card (`✓` the rules, `!`
 * what a guardrail changes with both numbers, `×` what this version cannot describe, which blocks the CONFIRM; section 2.9), the guardrails
 * with the override sentence, the typed CONFIRM <agent>, the saves (no spend limits: the guardrails are the limits), then the funding with a
 * minimum from the effective buy and last the arm command. Nothing is saved before the CONFIRM. */
export async function runGuardrailsSetupCard(deps: SetupCardDeps, guardrails: SetupGuardrails,
  /** The review rows (T6's derivation); a spec seam only, so a `×` row can be shown to block the confirmation. */
  planRows: typeof privateGuardrailsPlanRows = privateGuardrailsPlanRows): Promise<SetupCardResult> {
  const { io, agentId, pending } = deps; const limits = guardrails.limits;
  const ask = async (question: string): Promise<string> => {
    const answer = await io.ask(question);
    if (answer === null) throw new Leave(LEFT_BEFORE_CONFIRM, pending);
    return answer.trim();
  };
  const slippageBps = SETUP_DEFAULTS.slippageBps;
  const askSize = async (): Promise<{ amountSol: string; lamports: bigint }> => {
    await io.write(`\nStep: buy size. Your strategy names no amount: how much SOL the agent spends on one buy. Price tolerance is ${slippagePercent(slippageBps)} (change it later in Settings).\n`);
    return buySizeStep(io, ask, agentId, slippageBps, undefined, "");
  };
  try {
    const saved = await startState(deps, pending);
    const guardedSummary = `${cockpitLimitsSummary(limits)}${guardrails.approvedAt ? ` (signed ${guardrails.approvedAt.slice(0, 10)})` : ""}`;
    let batch: SetupBatch;
    if (pending) {
      batch = pending;
      await io.write("\nSetup: finishing what was not saved last time. The summary shows what is already saved and what is left.\n");
    } else if (typeof saved.rules === "object") {
      // T8 after a restart: only the missing values are asked; the saved strategy is shown as the runner reports it.
      batch = { mode: "guardrails", guarded: { lines: [], summary: guardedSummary } };
      await io.write("\nSetup: your strategy is saved; a few settings are not. Only those are asked, then one confirmation.\n");
      if (saved.sources === "unset") batch.sources = await sourcesStep(io, ask, deps);
      if (saved.sizing === "missing") {
        const amount = saved.rules.directiveAmountSol;
        batch.sizing = amount !== undefined && sizingLamports(agentId, amount, slippageBps) !== undefined ? { amountSol: amount, slippageBps, fromStrategy: true }
          : { amountSol: (await askSize()).amountSol, slippageBps, fromStrategy: false };
      }
    } else {
      await io.write(`\nSetup: what the agent will do. ${COCKPIT_LIMITS_OVERRIDE} Nothing is saved until the one confirmation at the end.\n\nStep: your strategy.\n`);
      const directive = await directiveStep(io, async (question) => (await io.ask(question))?.trim(), "guardrail");
      if (directive.kind === "left") throw new Leave(LEFT_BEFORE_CONFIRM);
      if (directive.kind === "unfinished") throw new Leave(`${UNFINISHED} Open the setup card again.`);
      const { text, review } = directive;
      const directiveAmount = setupDirectiveAmount(review.compilation);
      const sources = await sourcesStep(io, ask, deps);
      // The buy size: asked only when the strategy states none (the guardrail lowers a larger one; the review shows both numbers).
      let amountSol = directiveAmount ?? "";
      if (directiveAmount !== undefined && sizingLamports(agentId, directiveAmount, slippageBps) === undefined) {
        throw new Leave(`The buy amount in your strategy (${directiveAmount} SOL) cannot be used as a buy size. Nothing was saved; change the amount and open the setup card again.`);
      }
      if (directiveAmount === undefined) ({ amountSol } = await askSize());
      // The one review (code-built from the compiled rules and T6's effective plan; never model text).
      // D2 F2/F5: the one derivation every guardrails review uses (a `!` row replaces the plain Stop-loss and Buys lines, never both).
      const guarded = setupGuardedRuleLines({ rules: review.compilation.rules, compiled: review.compilation.compiled,
        maxPositions: privateCompilationMaxPositions(review.compilation), directiveAmountSol: directiveAmount, sizingAmountSol: amountSol,
        stopLossSource: review.coach.stopLoss.source, directiveBuyLine: false }, limits, planRows);
      const undescribed = [...setupUndescribedPaths(privateRuleDefaultContext().baseRules, review.compilation.rules).map((path) => `${COCKPIT_LIMITS_UNDESCRIBED}${path}`),
        ...guarded.blocked];
      const lines = ["✓ runs as written   ! changed by a signed limit   × cannot run here", ...guarded.lines, ...undescribed, COCKPIT_LIMITS_OVERRIDE];
      if (undescribed.length) {
        // Plan section 2.9: a line the card cannot describe blocks the confirmation.
        await io.write(["", `What ${agentId} would do under your signed limits`, ...lines.map((line) => `    ${line}`), ""].join("\n"));
        const reason = "Not ready to save: the review has a line this version cannot describe (marked ×). Change the strategy and open the setup card again. Nothing was saved.";
        await io.write(`${reason}\n`); return { kind: "left", reason };
      }
      batch = { mode: "guardrails", rules: { text, compiled: { rulesDigest: review.compilation.rulesDigest, compiledDigest: review.compilation.compiledDigest }, lines },
        guarded: { lines, summary: guardedSummary }, sizing: { amountSol, slippageBps, fromStrategy: directiveAmount !== undefined }, ...(sources ? { sources } : {}) };
    }
    const outcome = await confirmSetupBatch(deps, batch, saved, { facts: await deps.facts() }, pending !== undefined);
    if (outcome === "change") { await io.write(CHANGE_RESTART); return await runGuardrailsSetupCard(withoutPending(deps), guardrails, planRows); }
    // Delivery 2 A.1: no START here (never passed), so a saved batch is `true`.
    if (outcome !== true) return "started" in outcome ? { kind: "left", reason: NOT_READABLE } : outcome;
    // Funding after the confirmation (KOKPIT-SPEC step 8): the minimum is one EFFECTIVE buy plus fees.
    const amountSol = batch.sizing?.amountSol ?? (typeof saved.sizing === "object" ? saved.sizing.amountSol : undefined);
    const amountLamports = amountSol === undefined ? undefined : sizingLamports(agentId, amountSol, slippageBps);
    const effective = privateEffectiveAmountLamports(amountLamports ?? 0n, limits);
    const minimum = setupFundingMinimum(effective);
    const address = await deps.walletAddress();
    if (!address) await io.write("\nThe trading wallet address is not verified in this runner session yet (unlock it first), so no funding address is shown.\n");
    else {
      await fundingWait(io, deps, address, minimum, `The plan buys ${solText(effective)} at a time, so send at least ${solText(minimum)} (one buy plus about `
        + `${solText(SETUP_FUNDING_MARGIN_LAMPORTS)} for fees).${limits.bankroll.kind === "lamports" ? ` Your total budget is ${lamportsToSol(limits.bankroll.lamports)}: `
        + "anything above it stays unused." : ""}`);
    }
    await io.write("\nEverything is saved. Last step: arm live trading.\n");
    await deps.arm();
    return { kind: "armed_step" };
  } catch (error: unknown) {
    if (error instanceof Leave) { await io.write(`${error.reason}\n`); return { kind: "left", reason: error.reason, ...(error.batch ? { batch: error.batch } : {}) }; }
    throw error;
  }
}

/** A2 T7, plan section 2.8 step 2: the five guardrails in one form, top to bottom (the daily limit is Settings > Advanced: no limit here).
 * After the bankroll the other four show a suggestion (decision 5) and Enter takes it. Undefined: the owner left (Esc); nothing is sent. */
export async function runGuardrailsForm(io: CockpitIo, initial?: RunnerGuardrailsLimits): Promise<RunnerGuardrailsLimits | undefined> {
  // T3 (screen 3b): the cockpit's words; the values, their order and their checks are the runner's.
  await io.write([COCKPIT_LIMITS_OVERRIDE, "Five signed limits that apply to everything this agent does. If a strategy ever asks for more than a limit, the limit wins.",
    "Example: a strategy that says \"stop loss 60%\" runs with your deepest stop loss instead. You sign these numbers with your own wallet in the next step.",
    "Type a number, or none for no limit.", ""].join("\n"));
  const fields = COCKPIT_LIMIT_FIELDS.filter((item) => item.field !== "daily");
  for (;;) {
    let values: RunnerGuardrailsLimits | undefined = initial ? structuredClone(initial) : undefined;
    const typed: Partial<Record<PrivateGuardrailField, unknown>> = {};
    for (const [index, { field, label }] of fields.entries()) {
      const suggestion = values ? privateGuardrailInput(values, field) : undefined;
      for (;;) {
        const answer = await io.ask(`${index + 1} of ${fields.length} · ${label}${suggestion !== undefined ? ` [Enter = ${suggestion}]` : ""}: `);
        if (answer === null) return undefined;
        const text = answer.trim() || suggestion || "";
        const value = text ? parsePrivateGuardrailValue(field, text) : undefined;
        if (value !== undefined) {
          typed[field] = value;
          if (field === "bankroll" && !initial) values = privateGuardrailsSuggestions(value as RunnerGuardrailsLimits["bankroll"]);
          break;
        }
        await io.write(field === "maxStopLossBps" ? "Use a percent from 1 to 99, such as 30.\n" : field === "maxOpenTrades" ? "Use a whole number from 1 to 64, or none.\n"
          : "Use a SOL amount with at most 9 decimals (such as 5), or none.\n");
      }
    }
    const limits = { ...(values ?? {}), ...typed, daily: values?.daily ?? { kind: "none" } } as RunnerGuardrailsLimits;
    const runnerProblem = privateGuardrailsProblem(limits);
    const problem = runnerProblem === undefined ? undefined : cockpitLimitsWords(runnerProblem);
    if (!problem) {
      await io.write(["Your signed limits:", ...cockpitLimitsLines(limits), ""].join("\n"));
      return limits;
    }
    await io.write(`${problem} Enter them again.\n`);
    initial = limits;
  }
}
