/** Delivery 3a-1, AI judgment mode in the cockpit (plan TESLIMAT3 section 2.4): pure builders of the START card blocks and the hold notes of
 * a judgment strategy. Code-built text only: the owner's own words (the strategy and its judged statements, byte for byte from the compiled
 * rules) and fixed sentences; never model text. The setup card (cockpit-setup.ts) shows these blocks in Delivery 2's START card only while
 * the judgment entries seam is on, or for a strategy that already carries the judgment marker.
 * Delivery 3a-2 (T6): the blocks follow the execution switch (WATCH ONLY while it is off, REAL BUYS while it is on), name the offered sizes
 * in words, list every condition the program cannot see (D-20261129-03), and build the typed filter sentences lifted from the owner's
 * directive (D-20261129-06, D-20261129-17). */
import { BEHAVIOR_RULE_READING_REFUSAL_TEXT, BEHAVIOR_RULE_READING_STORED_KINDS, type BEHAVIOR_RULE_JUDGMENT_SELL_BPS, behaviorRuleJudgmentBuySize, behaviorRuleReadingQuote,
  behaviorRuleReadingsSizingHolds, compareBehaviorRuleReadingOverrides, normalizeBehaviorRuleReadingOverride, type BehaviorRuleReading,
  type BehaviorRuleReadingBody, type BehaviorRuleReadingConflict, type BehaviorRuleReadingOverride, type BehaviorRuleReadingRefusal,
  type BehaviorRuleRevision, type BehaviorRules, type DeterministicCompiledRuleArtifacts, type TypedEntryCondition } from "@balchemyai/agent-rules";
import { PRIVATE_JUDGMENT_SIZE_BPS_V2, privateDecisionDisplayText, privateJudgmentFactlessItems, privateJudgmentLamportsSol, privateJudgmentRevision,
  privateJudgmentSellStatements, sanitizePrivateDecisionReason, type PrivateJudgmentFactlessItem } from "../runner/private-judgment.js";
import { PRIVATE_READING_WORDS_TEXT, PRIVATE_READINGS_FAILURE_TEXT, PRIVATE_TRIPWIRE_ABSENCE_TEXT, PRIVATE_TRIPWIRE_CONFIRMATION_ONLY_TEXT,
  privateReadingCodeLine, privateReadingsSetupInput, privateRevisionReadings, privateTripwireQuestionText, type PrivateReadingsFailure,
  type PrivateReadingsTripwire, type PrivateTripwireQuestion } from "../runner/private-readings.js";
import type { PrivateBrainInterpret } from "../runner/private-brain-protocol.js";
import { PRIVATE_JUDGMENT_UNSEEN_TOPIC_TEXT, privateJudgmentUnseen, type PrivateJudgmentUnseenTopic } from "../runner/private-judgment-unseen.js";
import { PRIVATE_HOLDER_SHARE_EXACT_MAX } from "../runner/private-holder-share.js";
import { PRIVATE_MODEL_EXIT_MAX_ATTEMPTS } from "../runner/private-exit-triggers.js";
import { PRIVATE_REVIEW_INTERVAL_MS } from "../runner/private-position-review.js";
import { draftForeignNumbers, ownerTypedWithUnit } from "./cockpit-draft.js";

/** One condition of the owner's strategy the program has no data for (privateJudgmentUnseen). `sell`: it sits in an owner sell sentence
 * (privateJudgmentSellStatements, the same predicate as the runner's condition_unseen hold), so it holds no buy; the AI cannot sell on it. */
export interface SetupJudgmentUnseen { topic: PrivateJudgmentUnseenTopic; words: readonly string[]; sell: boolean }
/** What the START card shows of a judgment strategy: the owner's judged statements (exact text, whitespace collapsed), the factless
 * items the AI reads instead of code (privateJudgmentFactlessItems, the one derivation the prefilter uses) and (Delivery 3a-2) the
 * conditions the program cannot see. `unseen` absent: none (an older caller). */
export interface SetupJudgmentView { statements: readonly string[]; factless: readonly PrivateJudgmentFactlessItem[]; unseen?: readonly SetupJudgmentUnseen[] }
/** The judgment view of compiled rules (a dry compile or a confirmed revision), or undefined for a legacy strategy (no judgment marker). */
export function setupJudgmentView(input: { rules: BehaviorRules; compiled: DeterministicCompiledRuleArtifacts }): SetupJudgmentView | undefined {
  if (!privateJudgmentRevision(input)) return undefined;
  const revision = input as Pick<BehaviorRuleRevision, "rules" | "compiled">;
  const statements = (input.rules.judgment?.statements ?? []).map((item) => item.exact.replace(/\s+/g, " ").trim()).filter((text) => text.length > 0);
  // Review R1 I4: a compiler 1.7.0 head (confirmed readings) never shows the word reader's view: its conditions the program cannot see are
  // its confirmed needs_data readings, shown in the readings block (setupSavedReadings), exactly what the runner enforces.
  if (privateRevisionReadings(revision)) return { statements, factless: privateJudgmentFactlessItems(revision) };
  const sells = new Set(privateJudgmentSellStatements(revision).map((statement) => statement.statementIndex));
  const unseen = privateJudgmentUnseen(revision).map((item) => ({ topic: item.topic, words: [...item.words], sell: sells.has(item.statementIndex) }));
  return { statements, factless: privateJudgmentFactlessItems(revision), ...(unseen.length ? { unseen } : {}) };
}

/** Each factless item in plain words (what the AI judges from the owner's text instead of a runner fact). */
export const SETUP_JUDGMENT_FACTLESS_TEXT: Readonly<Record<PrivateJudgmentFactlessItem, string>> = Object.freeze({
  strategy_entry: "the launch facts your strategy names (the runner cannot read them yet)",
  strategy_target: "which new tokens your strategy is after",
  strategy_sources: "the token sources your text names (the sources you choose in setup are the ones used)",
  untyped_condition: "the buy conditions on facts the runner cannot read",
  signals_min_required: "how many confirmations your strategy waits for",
});
/** D-20261128-07, D-20261129-03 (fixed text): what the AI cannot see; it never uses other data instead (K10's substitute data is gone). */
export const SETUP_JUDGMENT_CANNOT_SEE = "Anything the program has no data for, such as X/Twitter, post text or news. The AI never uses other data instead.";
/** The line of one condition of the strategy the program cannot see (the topic's fixed name and the owner's own words): on the START card
 * (`kept` true: the owner chose to keep it on this card; `"saved"`: the strategy was saved earlier, so no choice was made on this card) or
 * on the setup question before the owner chose (`kept` false). */
export function setupJudgmentUnseenLine(item: SetupJudgmentUnseen, kept: boolean | "saved" = true): string {
  return `${PRIVATE_JUDGMENT_UNSEEN_TOPIC_TEXT[item.topic]} ("${item.words.join(" ")}"): `
    + (item.sell ? "it is in a sell sentence, so the AI cannot sell on it." : kept === "saved" ? "it is in your saved strategy, so every buy waits until the program has this data."
      : kept ? "you kept it, so every buy waits until the program has this data."
        : "if you keep it, every buy waits until the program has this data.");
}
/** Plan section 6.1 risk 1: token texts the AI reads are untrusted. */
export const SETUP_JUDGMENT_UNTRUSTED = "Token names and descriptions the AI reads are written by strangers and can try to steer it; the code limits above still apply.";
export const SETUP_JUDGMENT_AI_DOWN = "No AI buy happens; your code stop-loss and take-profit keep running only while this computer is on, the runner runs "
  + "and the wallet is unlocked.";
/** Delivery 3b T11 (plan 3.2): SETUP_JUDGMENT_AI_DOWN while AI sells are on (model exits and execution): no AI sell happens either. */
export const SETUP_JUDGMENT_AI_DOWN_SELLS = "No AI buy happens, and no AI sell happens either; your code stop-loss and take-profit keep running only while "
  + "this computer is on, the runner runs and the wallet is unlocked.";
export const SETUP_JUDGMENT_WATCH_ONLY = "Decisions appear in your feed; nothing is bought.";
/** Delivery 3a-2 (plan 2.2 T6): the block that replaces WATCH ONLY while the execution switch is on. */
export const SETUP_JUDGMENT_REAL_BUYS = "Each buy spends real SOL from your trading wallet inside the limits above.";
/** The words of each offered size (PRIVATE_JUDGMENT_SIZE_BPS_V2), never "200%". */
const SIZE_WORDS: Readonly<Record<number, string>> = Object.freeze({ 2500: "a quarter", 5000: "half", 7500: "three quarters", 10000: "all of it",
  20000: "twice", 30000: "three times" });
/** The code-offered sizes other than the per-buy amount itself, in words: "a quarter, half, three quarters, twice or three times". */
export function setupJudgmentShares(): string {
  const words = PRIVATE_JUDGMENT_SIZE_BPS_V2.filter((bps) => bps !== 10000).map((bps) => SIZE_WORDS[bps]!);
  return `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}`;
}
/** Plan 2.1 (section 10, D-20261129-02): how an AI-mode buy is sized, in words. The AI follows the strategy and never chooses a size: each
 * buy is the per-buy amount, or one of the code-offered sizes of it only where the owner's own words set one; above the most per buy it is
 * skipped, never lowered. */
export function setupJudgmentSizing(each: string): string {
  return `${each}; ${setupJudgmentShares()} it only where your strategy says so; a buy above your Max per buy is skipped`;
}
/** The AI JUDGES block's line when no statement is judged (owner correction of 28 Nov 2026: it never says the AI picks the size). */
export const SETUP_JUDGMENT_ONLY_WHETHER = `Only whether to buy. ${setupJudgmentSizing("Each buy is your buy size")}.`;
/** Plan 2.2 T6: for each recognised multiple in the owner's words, the buy it asks for when that is above the most per buy (it is skipped,
 * never lowered; owner answer of section 10). `perBuy` and `max` in lamports; `max` undefined: not known yet (a percentage), no note. */
export function judgmentSizeNotes(view: Pick<SetupJudgmentView, "statements">, perBuy: bigint, max: bigint | undefined): string[] {
  if (max === undefined) return [];
  return view.statements.flatMap((statement) => {
    // The runtime reads the sanitised text of a statement (dup-session-11): the same here.
    const size = behaviorRuleJudgmentBuySize(sanitizePrivateDecisionReason(statement));
    if (!size || size.bps <= 10000) return [];
    const amount = perBuy * BigInt(size.bps) / 10_000n;
    return amount > max ? [`"${statement}" buys ${privateJudgmentLamportsSol(amount.toString())} SOL; above your Max per buy `
      + `${privateJudgmentLamportsSol(max.toString())} SOL, so those buys are skipped.`] : [];
  });
}

/** Plan section 2.4: the START card blocks of a judgment strategy. `marks` are the setup card's "already saved / to save" marks (empty on
 * a fresh card); `capsRow` the per-buy and per-day limit line; `codeLines` the code-built rule lines (setupRulesSummary without hold notes);
 * `sources` the chosen launchpads in words. `added` (Delivery 3a-2): the sentences the program appended to the owner's words from the
 * owner's own answers (the stop, max positions, lifted filters); `executing`: the execution switch (REAL BUYS instead of WATCH ONLY). */
export function judgmentStartBlocks(input: { text: string | undefined; view: SetupJudgmentView; capsRow: string | undefined; codeLines: readonly string[];
  sources: string; marks?: { rules?: string; limits?: string; sources?: string }; added?: readonly string[]; executing?: boolean;
  /** The text is a saved strategy read back as one piece: the sentences the program added from the owner's answers cannot be told apart. */
  savedAlone?: boolean;
  /** How the unseen lines say the owner's choice: `true` the owner kept them on this card, `"saved"` the strategy was saved earlier (no choice on this card). */
  unseen?: boolean | "saved";
  /** L4: the readings block (judgmentReadingsBlock), shown after CODE ENFORCES; absent: the card as before. */
  readings?: readonly string[];
  /** Stage K (D-20261128-06, plan 12.2): the code-built rows of every kernel limit after the caps row; present, the caps row and these rows
   * form the UNBREAKABLE LIMITS block before CODE ENFORCES (the caps row is then not repeated there). Absent: the card as before. */
  unbreakable?: readonly string[];
  /** Delivery 3b T11: the AI SELLS blocks (judgmentSellBlocks), shown after AI JUDGES only while AI sells are on (model exits and execution);
   * present, IF THE AI IS DOWN also says no AI sell happens. Absent: the card as before. */
  sells?: readonly string[] }): string[] {
  const marks = input.marks ?? {};
  const judged = [...input.view.statements.map((text) => `"${text}"`), ...input.view.factless.map((item) => SETUP_JUDGMENT_FACTLESS_TEXT[item])];
  const caps = input.capsRow !== undefined ? [`    ${input.capsRow}${marks.limits ?? ""}`] : [];
  return [`STRATEGY (your words)${marks.rules ?? ""}`, `    ${input.text ?? "(saved earlier)"}`,
    ...(input.added?.length ? [`    ${SETUP_JUDGMENT_ADDED_LABEL} ${input.added.join("; ")}`] : []),
    ...(input.savedAlone ? [`    ${SETUP_JUDGMENT_SAVED_ALONE}`] : []), "",
    ...(input.unbreakable ? [SETUP_JUDGMENT_UNBREAKABLE_TITLE, ...caps, ...input.unbreakable.map((line) => `    ${line}`), ""] : []),
    "CODE ENFORCES (written by the program, not by the AI model)",
    ...(input.unbreakable ? [] : caps),
    // The AI never writes or reads past these: a code line that is a judged statement is not repeated here (it is in the next block).
    ...input.codeLines.filter((line) => !/^AI judges/.test(line)).map((line) => `    ${line.trimStart()}`),
    `    Looks for tokens on: ${input.sources}${marks.sources ?? ""}`, "",
    ...(input.readings?.length ? [...input.readings, ""] : []),
    "AI JUDGES, NOT GUARANTEED",
    ...(judged.length ? judged.map((line) => `    ${line}`) : [`    ${SETUP_JUDGMENT_ONLY_WHETHER}`]),
    `    ${SETUP_JUDGMENT_UNTRUSTED}`, "",
    ...(input.sells?.length ? [...input.sells, ""] : []),
    "THE AI CANNOT SEE", `    ${SETUP_JUDGMENT_CANNOT_SEE}`, ...(input.view.unseen ?? []).map((item) => `    ${setupJudgmentUnseenLine(item, input.unseen ?? true)}`), "",
    "IF THE AI IS DOWN", `    ${input.sells?.length ? SETUP_JUDGMENT_AI_DOWN_SELLS : SETUP_JUDGMENT_AI_DOWN}`, "",
    ...(input.executing ? ["REAL BUYS", `    ${SETUP_JUDGMENT_REAL_BUYS}`] : ["WATCH ONLY", `    ${SETUP_JUDGMENT_WATCH_ONLY}`])];
}
/** Plan 12.2 (D-20261128-06): the title of the START card's block of the limits only the owner sets. */
export const SETUP_JUDGMENT_UNBREAKABLE_TITLE = "YOUR LIMITS (only you set these; your AI model cannot change them)";
/** The label of the sentences the program appended to the owner's words from the owner's answers. */
export const SETUP_JUDGMENT_ADDED_LABEL = "Added by the program from your answers:";
/** A saved strategy shown as it was saved: it may end in sentences the program added from the owner's answers (the stop, max positions, filters). */
export const SETUP_JUDGMENT_SAVED_ALONE = "(as saved; it can end in sentences the program added from your answers)";

/** The judgment counterpart of setupRulesHoldNotes (cockpit-setup.ts): each factless item is judged by the AI instead of holding every buy;
 * an amount the program cannot read, or one not in SOL, still holds (a misread money number never becomes AI-judged); DCA is off in AI mode. */
export function judgmentHoldNotes(rules: BehaviorRules, compiled: DeterministicCompiledRuleArtifacts): string[] {
  const view = setupJudgmentView({ rules, compiled });
  const notes = (view?.factless ?? []).map((item) => `The AI judges this part: ${SETUP_JUDGMENT_FACTLESS_TEXT[item]}.`);
  const amount = compiled.amountInstruction;
  if (amount?.state === "unsupported") {
    notes.push(`Skipped: no buy at all, because the buy amount in this strategy is unclear or not supported. Say the amount in SOL, or leave the amount `
      + `out and each buy is your buy size. ${SETUP_JUDGMENT_MONEY_HINT}`);
  } else if (amount?.state === "exact" && amount.unit !== "SOL") {
    notes.push(`Skipped: no buy at all, because this strategy buys in ${amount.unit}; only SOL amounts can buy.`);
  }
  if (rules.dca) notes.push(SETUP_JUDGMENT_DCA_OFF);
  return notes;
}
/** M2: a judgment strategy with DCA cannot be confirmed (the runner's proposal validation refuses it). */
export const SETUP_JUDGMENT_DCA_OFF = "DCA is off in AI mode: take the DCA part out of the strategy.";
/** Plan 12.2 (text only): the hint when an AI strategy holds on a money phrase. */
export const SETUP_JUDGMENT_MONEY_HINT = "In AI mode, write money limits (per buy, in total, how many at once) in the limits step, not in the strategy.";

/* ----------------------------------------------------------------------------------------------------------------------------------- *
 * Filter lifting (D-20261129-06, D-20261129-17): a model proposal is closed data only (a field, an operator, a number and a top-N); code
 * builds the canonical English sentence the existing grammar compiles, from numbers the owner typed. cockpit-setup.ts checks the sentence by
 * a round trip through the compiler before it is offered to the owner.
 * ----------------------------------------------------------------------------------------------------------------------------------- */

/** The typed entry facts a lifted filter may name: the facts the runner reads today (private-typed-rules.ts) that the judgment tier compiles.
 * The compiler 1.6.0 data facts are off and stay on the unseen list. */
export const SETUP_LIFT_FIELDS = Object.freeze(["token_age_minutes", "liquidity_usd", "market_cap_usd", "volume_1h_usd", "volume_24h_usd", "holder_count",
  "top_holders_pct", "buy_tax_pct", "sell_tax_pct", "bonding_curve_pct", "mint_authority_revoked", "freeze_authority_revoked"] as const);
export type SetupLiftField = typeof SETUP_LIFT_FIELDS[number];
/** One model proposal of a typed entry filter (closed data; no text of the model reaches the rule source or the card). */
export interface SetupFilterProposal { readonly field: string; readonly operator: string; readonly value: number; readonly topHolderCount?: number }
/** The closed refusal codes of a lifted filter. */
export const SETUP_LIFT_REFUSALS = Object.freeze(["field_unknown", "operator_unsupported", "number_invalid", "number_not_owner", "unit_not_owner",
  "field_not_owner", "not_compiled", "direction_not_owner"] as const);
export type SetupLiftRefusal = typeof SETUP_LIFT_REFUSALS[number];
export const SETUP_LIFT_REFUSAL_TEXT: Readonly<Record<SetupLiftRefusal, string>> = Object.freeze({
  field_unknown: "it names a fact the program does not read",
  operator_unsupported: "the program can only use it as a limit in one direction",
  number_invalid: "its number cannot be used",
  number_not_owner: "its number is not one you typed",
  unit_not_owner: "you did not write its number with that unit",
  field_not_owner: "you did not name that fact in the same part of your strategy",
  not_compiled: "the program could not check it as a rule",
  direction_not_owner: "it limits the other way than your words",
});
const FIELD_PHRASE: Readonly<Record<Exclude<SetupLiftField, "mint_authority_revoked" | "freeze_authority_revoked">, string>> = Object.freeze({
  token_age_minutes: "token age", liquidity_usd: "liquidity", market_cap_usd: "market cap", volume_1h_usd: "hourly volume", volume_24h_usd: "daily volume",
  holder_count: "holder count", top_holders_pct: "top N holders", buy_tax_pct: "buy tax", sell_tax_pct: "sell tax", bonding_curve_pct: "bonding curve progress" });
const OPERATOR_WORDS: Readonly<Record<string, string>> = Object.freeze({ ">=": "at least", "<=": "at most", ">": "above", "<": "below" });
/** Holder concentration and taxes may only be capped (the grammar's cap-only rule). */
const CAP_ONLY: readonly string[] = ["top_holders_pct", "buy_tax_pct", "sell_tax_pct"];
const PERCENT_FIELDS: readonly string[] = ["top_holders_pct", "buy_tax_pct", "sell_tax_pct", "bonding_curve_pct"];
function isLiftField(field: string): field is SetupLiftField { return (SETUP_LIFT_FIELDS as readonly string[]).includes(field); }
/** A plain decimal of a finite, non-negative number (never an exponent form). */
function plainNumber(value: number): string | undefined {
  if (!Number.isFinite(value) || value < 0) return undefined;
  const text = String(value);
  return /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text) ? text : undefined;
}
/** Where the owner's own words name each fact (lower case, Unicode letters): every pattern of a fact must match one clause of the owner's text
 * (a clause ends at ";" or a line end), so a number the owner wrote for one fact is never lifted for another ("24h volume" is not a token
 * age; "market cap under 20k" is checked against the clause it sits in, which the owner reads on the question). */
const W = String.raw`(?<![\p{L}\p{N}])`;
const E = String.raw`(?![\p{L}\p{N}])`;
const named = (alternatives: string): RegExp => new RegExp(`${W}(?:${alternatives})${E}`, "u");
const TAX_WORD = named("tax\\p{L}*|vergi\\p{L}*");
const VOLUME_WORD = named("volume|vol|hacim\\p{L}*");
const FIELD_NAMED: Readonly<Record<SetupLiftField, readonly RegExp[]>> = Object.freeze({
  token_age_minutes: [named("age|old|young\\p{L}*|new|launch\\p{L}*|created|yaş\\p{L}*|genç\\p{L}*|eski|yeni")],
  liquidity_usd: [named("liquidity|liq|likidite\\p{L}*")],
  market_cap_usd: [named("market ?cap|mkt ?cap|mcap|mc|piyasa değeri")],
  volume_1h_usd: [VOLUME_WORD, named("1 ?h|1 hours?|hourly|saatlik|60 ?m(?:in)?")],
  volume_24h_usd: [VOLUME_WORD, named("24 ?h|24 hours?|daily|day|günlük|24 ?saat")],
  holder_count: [named("holders?|holder count|sahip\\p{L}*")],
  top_holders_pct: [named("top|holders?|sahip\\p{L}*")],
  buy_tax_pct: [TAX_WORD, named("buy|alım")],
  sell_tax_pct: [TAX_WORD, named("sell|satış")],
  bonding_curve_pct: [named("bonding|curve|eğri\\p{L}*")],
  mint_authority_revoked: [named("mint\\p{L}*")],
  freeze_authority_revoked: [named("freeze|dondurma\\p{L}*")],
});
/** Review A F-5: the words that say which way a limit goes, phrases before single words (so "en az" is never read as "az" and "no more than"
 * never as "more than"); each match is taken out of the clause before the next pattern is tried. */
const DIRECTION_WORDS: readonly (readonly [RegExp, "below" | "above"])[] = Object.freeze([
  [named("no more than|not more than|at most|up to|en fazla"), "below"],
  [named("no less than|not less than|at least|en az"), "above"],
  [named("less than|fewer than|lower than|smaller than|younger than|newer than"), "below"],
  [named("more than|greater than|higher than|bigger than|larger than|older than"), "above"],
  [/(?:'|\u2019)?[dt][ae]n (?:az|düşük|küçük)(?![\p{L}\p{N}])/u, "below"],
  [/(?:'|\u2019)?[dt][ae]n (?:fazla|çok|yüksek|büyük)(?![\p{L}\p{N}])/u, "above"],
  // "min" after a number is minutes ("10 min"), never a lower limit.
  [new RegExp(`${W}(?<![0-9]\\s*)(?:min|minimum)${E}`, "u"), "above"],
  [named("under|below|less|lower|fewer|max|maximum|beneath|altında|altinda"), "below"],
  [named("over|above|exceeds?|exceeding|üstünde|ustunde|üzerinde|üzeri|üstü"), "above"],
  [/<|≤/u, "below"], [/>|≥/u, "above"],
]);
/** The parts of one clause a direction word belongs to: a clause naming several facts ("top 10 holders under %17 and 20K liquidity") is cut
 * at commas and joining words, so the word next to one fact's number is never read for another's. */
const DIRECTION_SPLIT = new RegExp(`[,&]|${W}(?:and|with|plus|but|ve|ile|ama)${E}`, "u");
/** N2 (review A F-5 follow-up): a negation left in the clause part once its direction words are taken out ("not under 20k", "never below 5k",
 * "never more than", "20k altında değil", "asla"): the direction may be the opposite, so it is unknown (asked, never inferred or refused). The
 * negated phrases DIRECTION_WORDS reads itself ("no more than", "not less than") are taken out first, so they keep their direction. */
const NEGATION_WORDS = named("not|never|no|değil\\p{L}*|asla|hiç\\p{L}*");
const NEGATION_CONTRACTION = /\p{L}n(?:'|’)t(?![\p{L}\p{N}])/u;
/** The direction the owner's own clause states for a limit: `below` or `above` when only one is named, undefined when neither or both are,
 * or when the clause also negates (the owner is then asked; never decided for them). */
export function setupLiftOwnerDirection(clause: string): "below" | "above" | undefined {
  let rest = clause.toLowerCase(); const found = new Set<"below" | "above">();
  for (const [pattern, direction] of DIRECTION_WORDS) {
    if (!pattern.test(rest)) continue;
    found.add(direction);
    rest = rest.replace(new RegExp(pattern.source, `${pattern.flags}g`), " ");
  }
  if (NEGATION_WORDS.test(rest) || NEGATION_CONTRACTION.test(rest)) return undefined;
  return found.size === 1 ? [...found][0] : undefined;
}
/** The first clause of the owner's text that names `field` and, with `numbers`, holds every one of those numbers (whitespace collapsed, at most
 * 160 characters), or undefined. */
export function setupLiftSourceClause(ownerText: string, field: SetupLiftField, numbers?: string): string | undefined {
  const clause = ownerText.split(/[;\n]+/u).map((part) => part.replace(/\s+/gu, " ").trim())
    .find((part) => part.length > 0 && FIELD_NAMED[field].every((pattern) => pattern.test(part.toLowerCase()))
      && (numbers === undefined || draftForeignNumbers(part, numbers).length === 0));
  return clause === undefined ? undefined : clause.slice(0, 160);
}
/** The canonical typed sentence of one proposal and the condition it must compile to, or the refusal. Every number of the sentence must be
 * one the owner typed in `ownerText` (draftForeignNumbers, the number guard of a chat draft); a percentage or a duration must be written by
 * the owner with that unit (ownerTypedWithUnit); a flag needs the owner to name the authority. Pure. */
export function setupLiftSentence(ownerText: string, proposal: SetupFilterProposal):
  { ok: true; sentence: string; condition: TypedEntryCondition; clause: string; directionStated: boolean } | { ok: false; code: SetupLiftRefusal } {
  // A proposal comes from a transport: anything that is not a plain object is refused here, never thrown on.
  if (typeof proposal !== "object" || proposal === null || Array.isArray(proposal)) return { ok: false, code: "field_unknown" };
  const { field, operator } = proposal;
  if (!isLiftField(field)) return { ok: false, code: "field_unknown" };
  if (field === "mint_authority_revoked" || field === "freeze_authority_revoked") {
    if (operator !== ">=" || proposal.value !== 1 || proposal.topHolderCount !== undefined) return { ok: false, code: "operator_unsupported" };
    const clause = setupLiftSourceClause(ownerText, field);
    if (clause === undefined) return { ok: false, code: "unit_not_owner" };
    const sentence = `${field === "mint_authority_revoked" ? "mint" : "freeze"} authority must be revoked`;
    return { ok: true, sentence, condition: { field, operator: ">=", value: 1, unit: "flag" }, clause, directionStated: true };
  }
  if (!Object.hasOwn(OPERATOR_WORDS, operator) || (CAP_ONLY.includes(field) && (operator === ">" || operator === ">="))) return { ok: false, code: "operator_unsupported" };
  const value = plainNumber(proposal.value);
  const top = field === "top_holders_pct" ? proposal.topHolderCount : undefined;
  if (value === undefined || ((field === "holder_count" || field === "token_age_minutes") && !Number.isSafeInteger(proposal.value))
    || (PERCENT_FIELDS.includes(field) && proposal.value > 100)
    || (field === "top_holders_pct" && (top === undefined || !Number.isSafeInteger(top) || top < 1 || top > PRIVATE_HOLDER_SHARE_EXACT_MAX))
    || (field !== "top_holders_pct" && proposal.topHolderCount !== undefined)) return { ok: false, code: "number_invalid" };
  // A token age is written as the owner wrote it: in minutes, or in hours when the owner wrote hours ("2 hours" is 120 minutes).
  const minutes = field === "token_age_minutes" && ownerTypedWithUnit(ownerText, value, "minutes");
  const hours = field === "token_age_minutes" && !minutes && proposal.value % 60 === 0 && ownerTypedWithUnit(ownerText, String(proposal.value / 60), "hours")
    ? String(proposal.value / 60) : undefined;
  const written = hours ?? value;
  if (field === "token_age_minutes" && !minutes && hours === undefined) return { ok: false, code: "unit_not_owner" };
  if (draftForeignNumbers(ownerText, top !== undefined ? `${written} ${top}` : written).length) return { ok: false, code: "number_not_owner" };
  if (PERCENT_FIELDS.includes(field) && !ownerTypedWithUnit(ownerText, value, "percent")) return { ok: false, code: "unit_not_owner" };
  // The fact is named in one clause of the owner's text (a number typed for another fact is never lifted for this one).
  const clause = setupLiftSourceClause(ownerText, field, top !== undefined ? `${written} ${top}` : String(written));
  if (clause === undefined) return { ok: false, code: "field_not_owner" };
  const op = operator as TypedEntryCondition["operator"];
  // Review A F-5: the limit goes the way the owner's clause says ("market cap under 20k" is never "at least 20000"); a clause that names
  // neither way, or both, is asked on the question (`directionStated` false).
  const numbers = top !== undefined ? `${written} ${top}` : String(written);
  const parts = clause.split(DIRECTION_SPLIT).filter((part) => draftForeignNumbers(part, numbers).length === 0);
  // The part that names the fact and holds its numbers; else the first part with the numbers; else the whole clause.
  const segment = parts.find((part) => FIELD_NAMED[field].every((pattern) => pattern.test(part.toLowerCase()))) ?? parts[0] ?? clause;
  const stated = setupLiftOwnerDirection(segment);
  if (stated !== undefined && stated !== (op === "<" || op === "<=" ? "below" : "above")) return { ok: false, code: "direction_not_owner" };
  const words = OPERATOR_WORDS[op]!;
  const phrase = field === "top_holders_pct" ? `top ${top} holders` : FIELD_PHRASE[field];
  const tail = PERCENT_FIELDS.includes(field) ? `${value}%` : field === "token_age_minutes" ? (hours !== undefined ? `${hours} hours` : `${value} minutes`)
    : field === "holder_count" ? value : `${value} usd`;
  const unit = field === "token_age_minutes" ? "minutes" : field === "holder_count" ? "count" : PERCENT_FIELDS.includes(field) ? "pct" : "usd";
  return { ok: true, sentence: `${phrase} ${words} ${tail}`, clause, directionStated: stated !== undefined,
    condition: { field, operator: op, value: proposal.value, unit, ...(top !== undefined ? { topHolderCount: top } : {}) } as TypedEntryCondition };
}

/* ----------------------------------------------------------------------------------------------------------------------------------- *
 * Agent language layer L4 (design m0m1/design/AJAN-DIL-KATMANI-2026-11-29.md sections 2.1-2.8; D-20261129-23, D-20261129-24,
 * D-20261129-27): the setup card's readings. Understanding is the model's (D-23); code verified every span
 * and number against the owner's text (the L1 validator, re-run by the interpret result's parser); the owner confirms each reading with
 * the typed START (D-24). The card shows the owner's own original-text slice beside a code-built line; it never shows model prose, and it
 * never says a reading is enforced by code unless code enforces it. The T4/T4b word readers are only a tripwire (D-24): they add a
 * question, never a value. A number written in words carries the ! marker and is proved only by the owner's confirmation (D-27). The AI
 * never sizes on its own, and a buy above the most per buy is not bought, never lowered (D-20261128-01, D-20261128-02).
 * ----------------------------------------------------------------------------------------------------------------------------------- */

/** One validated reading as the setup card keeps it (memory only): the reading body, its statement, the owner's own words around it
 * (behaviorRuleReadingQuote over the owner's statement, never the model's span bytes), and the marks code set. */
export interface SetupReading {
  readonly reading: BehaviorRuleReadingBody;
  readonly statementIndex: number;
  /** The owner's original-text slice of the reading with a few words of context, display-safe (privateDecisionDisplayText). */
  readonly quote: string;
  /** D-20261129-27: a number or share written in words (no digit in the span); only the owner's confirmation proves it. */
  readonly words: boolean;
  /** Design 2.6: no word reader confirmed this reading (another language, or words the readers do not know). */
  readonly confirmationOnly: boolean;
  /** The trusted override item the START compile carries for this reading (compiler 1.7.0), or undefined for a kind that is never stored. */
  readonly override?: BehaviorRuleReadingOverride;
  /** Review R1 I2 (second round): the matched canonical token range in its statement (the compile re-finds the same one), so the card names
   * a sentence whose rest outside its size readings the 1.7.0 compile would hold. Absent on a saved head (stored readings keep no range). */
  readonly range?: readonly [number, number];
}
/** What the setup card keeps of one interpret result that bound to the owner's text. */
export interface SetupReadingsRead {
  readonly readings: readonly SetupReading[];
  readonly conflicts: readonly BehaviorRuleReadingConflict[];
  readonly questions: readonly PrivateTripwireQuestion[];
  readonly absent: PrivateReadingsTripwire["absent"];
  readonly statements: readonly string[];
  /** Review R1 I3: the ids of the readings whose number or share was written in words, so a tripwire question naming one shows the mark. */
  readonly wordIds: readonly string[];
}
/** The fixed text when the interpret result does not belong to the owner's text as the card reads it (never used). */
export const SETUP_READINGS_NOT_BOUND = "The AI's reading does not match your strategy as the program reads it, so none of it was used. Nothing was saved.";
/** The fixed text when the interpret call gave no answer at all (the runner, the socket or the model could not be reached). */
export const SETUP_READINGS_UNAVAILABLE = "The AI could not read your strategy right now, so nothing was read. Nothing was saved; open the setup card again in a moment.";
/** The fixed text when the AI's reading left nothing the owner can confirm. */
export const SETUP_READINGS_NONE = "The AI's reading of your strategy left no rule to confirm, so it cannot be saved this way. Nothing was saved; add to your "
  + "strategy what each part should do, then open the setup card again.";
/** The owner text of a refused interpret result (a validator refusal of the whole output, or a closed failure). */
export function setupReadingsRefusalText(code: BehaviorRuleReadingRefusal | PrivateReadingsFailure): string {
  return Object.hasOwn(BEHAVIOR_RULE_READING_REFUSAL_TEXT, code) ? BEHAVIOR_RULE_READING_REFUSAL_TEXT[code as BehaviorRuleReadingRefusal]
    : PRIVATE_READINGS_FAILURE_TEXT[code as PrivateReadingsFailure];
}
function canonicalItem(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalItem).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalItem((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
/** The owner's words of one reading: the slice over its matched tokens with up to three original words on each side. */
function readingQuote(statement: string, reading: Pick<BehaviorRuleReading, "tokenStart" | "tokenEnd">): string | undefined {
  const quote = behaviorRuleReadingQuote(statement, reading);
  if (!quote) return undefined;
  const text = `${quote.before}${quote.quoted}${quote.after}`.replace(/\s+/g, " ").trim();
  return text ? privateDecisionDisplayText(text) : undefined;
}
/** The interpret result bound to the owner's text (design 2.3, 2.9): the result's statements, judged indexes and exact-amount flag must be
 * the ones code reads from `own` itself (privateReadingsSetupInput), so a result for another text is never used. Every reading's span is
 * then the owner's own slice (the protocol parser re-validated it from these statements). `ok: false`: the fixed text to show. */
export function setupReadingsBind(own: string, interpret: PrivateBrainInterpret): { ok: true; read: SetupReadingsRead } | { ok: false; text: string } {
  if (interpret.state === "refused") return { ok: false, text: setupReadingsRefusalText(interpret.code) };
  const local = privateReadingsSetupInput(own);
  if (!local || canonicalItem(local.statements) !== canonicalItem(interpret.statements)
    || canonicalItem(local.judged.map((statement) => statement.statementIndex)) !== canonicalItem(interpret.sentences)
    || local.exactBuyAmount !== interpret.exactBuyAmount) return { ok: false, text: SETUP_READINGS_NOT_BOUND };
  const confirmationOnly = new Set(interpret.tripwire.confirmationOnly);
  const readings: SetupReading[] = [];
  for (const reading of interpret.readings) {
    const statement = local.statements[reading.sentence];
    const quote = statement === undefined ? undefined : readingQuote(statement, reading);
    if (quote === undefined) return { ok: false, text: SETUP_READINGS_NOT_BOUND };
    const body = { kind: reading.kind, value: reading.value } as BehaviorRuleReadingBody;
    // The override carries the owner's own slice as its span (the compiler re-checks it against its own statements at START).
    const override = (BEHAVIOR_RULE_READING_STORED_KINDS as readonly string[]).includes(reading.kind)
      ? normalizeBehaviorRuleReadingOverride({ statementIndex: reading.sentence, span: reading.span, kind: reading.kind, value: reading.value }) : undefined;
    readings.push(Object.freeze({ reading: body, statementIndex: reading.sentence, quote, words: reading.wordNumber,
      confirmationOnly: confirmationOnly.has(reading.id), ...(override ? { override } : {}), range: Object.freeze([reading.tokenStart, reading.tokenEnd] as const) }));
  }
  return { ok: true, read: Object.freeze({ readings: Object.freeze(readings), conflicts: interpret.conflicts, questions: interpret.tripwire.questions,
    absent: interpret.tripwire.absent, statements: local.statements,
    wordIds: Object.freeze(interpret.readings.filter((reading) => reading.wordNumber).map((reading) => reading.id)) }) };
}
/** Review R1 I4 (design 2.4, 2.10): the readings block of a saved compiler 1.7.0 head, from its confirmed readings (what the runner
 * enforces), never from the word readers. A stored reading keeps no token range, so its line quotes the owner's whole judged statement;
 * the absence lines follow its stored kinds. Undefined for every other head. */
export function setupSavedReadings(revision: Pick<BehaviorRuleRevision, "rules">):
  { readings: readonly SetupReading[]; absent: PrivateReadingsTripwire["absent"] } | undefined {
  const stored = privateRevisionReadings(revision);
  if (!stored) return undefined;
  const exact = new Map((revision.rules.judgment?.statements ?? []).map((item) => [item.statementIndex, item.exact] as const));
  const readings = stored.map((item): SetupReading => {
    const statement = exact.get(item.statementIndex)?.replace(/\s+/g, " ").trim() ?? "";
    return Object.freeze({ reading: { kind: item.kind, value: item.value } as BehaviorRuleReadingBody, statementIndex: item.statementIndex,
      quote: privateDecisionDisplayText(statement), words: false, confirmationOnly: false });
  });
  return { readings: Object.freeze(readings), absent: Object.freeze({ size: !stored.some((item) => item.kind === "size"),
    sell: !stored.some((item) => item.kind === "exit"), needsData: !stored.some((item) => item.kind === "needs_data") }) };
}
/** Review R1 M2: the fixed text of a judged sentence that a compiler 1.7.0 compile holds because it looks like a buy size and no confirmed
 * size or "no rule" reading covers it (behaviorRuleReadingsSizingHolds); the owner rewrites it. */
export const SETUP_READINGS_SIZE_HELD = "The program reads a buy size or a buy amount in this sentence, but the AI read no size and no \"no rule\" in it, "
  + "so every buy would be held. Rewrite it so it says one buy size (such as \"buy half\"), or move a limit or an amount into the limits step "
  + "(such as \"most coins held at once\" without a buy word).";
/** Review R1 I2 (second round): the fixed text of a sentence with a confirmed size whose rest outside that size reads like another buy size or
 * amount, so the 1.7.0 compile holds it (behaviorRuleReadingsSizingHolds over the size readings' token ranges). Review R1 ND1: that rest may
 * be a buy word left beside "the amount" or "size" when the AI read only the share word, so the text says how to write one size. */
export const SETUP_READINGS_SIZE_REST_HELD = "The AI read one buy size in this sentence, but the rest of it also reads like a buy size or a buy amount, so "
  + "every buy would be held. Put each size in its own sentence (separated by ;), write the size as a buy word and its share only (such as "
  + "\"on weak signals buy half\"), and write the rest as a condition without a buy word.";
/** Review R1 M2: the owner's sentences a 1.7.0 compile with these readings would hold (code-split statements of `own`), in order, each with
 * its reason: `rest` when a size reading covers part of it and the rest still looks like sizing (the same derivation the compile uses). */
export function setupReadingsHeldSentences(own: string, readings: readonly SetupReading[]): { sentence: string; rest: boolean }[] {
  const local = privateReadingsSetupInput(own);
  if (!local) return [];
  const kept = readings.filter((item) => item.override !== undefined);
  const covered = (kind: string): Set<number> => new Set(kept.filter((item) => item.reading.kind === kind).map((item) => item.statementIndex));
  const ranges = new Map<number, (readonly [number, number])[]>();
  for (const item of kept) {
    if (item.reading.kind === "size" && item.range) ranges.set(item.statementIndex, [...(ranges.get(item.statementIndex) ?? []), item.range]);
  }
  const sized = covered("size");
  return behaviorRuleReadingsSizingHolds(local.statements, new Set(local.judged.map((item) => item.statementIndex)), sized, covered("no_rule"), ranges)
    .map((index) => ({ sentence: privateDecisionDisplayText((local.statements[index] ?? "").replace(/\s+/g, " ").trim()), rest: sized.has(index) }));
}
/** The canonical trusted override list of the kept readings (compiler 1.7.0): normalised, in canonical order, each once. */
export function setupReadingsOverrides(readings: readonly SetupReading[]): BehaviorRuleReadingOverride[] {
  const items = readings.flatMap((item) => (item.override ? [item.override] : [])).sort(compareBehaviorRuleReadingOverrides);
  return items.filter((item, index) => index === 0 || compareBehaviorRuleReadingOverrides(items[index - 1]!, item) !== 0);
}
/** The comparison key of a list of readings by statement, kind and value (a stored revision's readings, or the overrides a batch sends):
 * the setup card counts its strategy as saved only when the head carries exactly these readings (a head with the same text and other or
 * no readings is not the confirmed one). */
export function setupReadingsKey(readings: readonly { statementIndex: number; kind: string; value: unknown }[]): string {
  return JSON.stringify(readings.map((item) => canonicalItem({ statementIndex: item.statementIndex, kind: item.kind, value: item.value })).sort());
}
/** T6's seam fed by the readings (design 2.10): each `filter` reading as a closed proposal; code then builds the sentence from the owner's
 * numbers (setupLiftSentence) and asks the owner. */
export function setupReadingsFilterProposals(readings: readonly SetupReading[]): SetupFilterProposal[] {
  return readings.flatMap((item) => (item.reading.kind === "filter" ? [{ field: item.reading.value.field, operator: item.reading.value.operator,
    value: item.reading.value.value, ...(item.reading.value.topHolderCount !== undefined ? { topHolderCount: item.reading.value.topHolderCount } : {}) }] : []));
}
/** D-20261129-27: the mark of a number written in words (the runner's one text). */
export const SETUP_READING_WORDS_TEXT = PRIVATE_READING_WORDS_TEXT;
/** The closed notes the card adds to a reading line, each with its owner text: who acts on the reading. Fixed text; none says code enforces
 * what code does not. */
export const SETUP_READING_NOTES = Object.freeze(["size_always", "size_condition", "limit", "filter", "stop_loss",
  "take_profit", "exit", "needs_data", "needs_data_sell", "filter_asked", "limit_asked", "needs_data_asked", "limit_saved", "stop_loss_saved",
  "exit_on", "exit_delegated", "exit_unseen"] as const);
export type SetupReadingNote = (typeof SETUP_READING_NOTES)[number];
export const SETUP_READING_NOTE_TEXT: Readonly<Record<SetupReadingNote, string>> = Object.freeze({
  size_always: "the program applies this size to every buy",
  size_condition: "your AI model judges when the condition holds, inside the hard limits the program enforces; the program applies only this size",
  limit: "the program enforces the limit you typed in the limits step",
  filter: "enforced in code: it is the filter you said yes to, listed under CODE ENFORCES",
  stop_loss: "the program enforces the worst-case stop you typed in the limits step",
  take_profit: "not a code rule in this version: the program sells at a take-profit only when it is listed under CODE ENFORCES",
  exit: "AI sells are not on in this version: only your stop-loss and take-profit numbers sell",
  needs_data: "you kept it, so every buy waits until the program has this data",
  needs_data_sell: "it is in an AI sell sentence, so it holds no buy; the AI cannot sell on it",
  // The early list (before the owner answered): what is asked below, never what the program will do.
  filter_asked: "asked below: you say whether the program enforces it in code",
  limit_asked: "asked below in the limits step: the program enforces what you type there",
  needs_data_asked: "asked below: remove it, or keep it and every buy waits until the program has this data",
  // Review R1 N4 (second round): a saved head shown after a restart, whose limits may be asked again: the card's own rows are what counts.
  limit_saved: "confirmed when your strategy was saved; the program enforces the limits on this card, which can differ from this number",
  stop_loss_saved: "confirmed when your strategy was saved; the program enforces the worst-case stop on this card, which can differ from this number",
  // Delivery 3b T11: the `exit` note while AI sells are on (model exits and execution); `exit` above stays the note while they are off.
  exit_on: "the program sells this share each time the AI judges at a check that your sentence holds; your stop-loss and take-profit still decide first",
  exit_delegated: "you let the AI sell a quarter, half or all of what is left at a check; your stop-loss and take-profit still decide first",
  exit_unseen: "this sentence cannot sell: it needs data the program does not have",
});
/** Review R1 N4: said under the readings of a saved head (a restart): stored readings keep no marks. */
export const SETUP_READINGS_SAVED_MARKS = "These readings were confirmed when your strategy was saved. The marks shown then (a number written in words, "
  + "or a reading checked by your confirmation only) are not kept with it.";
/** Which notes a line carries: `early` (the list right after the strategy, before the owner answered the questions it leads to), `start`
 * (the START card, after every answer) or `saved` (the START card of a saved head after a restart, review R1 N4). */
export type SetupReadingStage = "early" | "start" | "saved";
/** `exits` (Delivery 3b T11): AI sells are on; `blocked` when this exit reading's statement also needs data the program does not have (the
 * reviewer never offers it, privateReviewSellRules). Absent: AI sells are off (the `exit` note, unchanged). */
function readingNote(reading: BehaviorRuleReadingBody, sell: boolean, stage: SetupReadingStage, exits?: "on" | "blocked"): SetupReadingNote | undefined {
  const early = stage === "early";
  const saved = stage === "saved";
  switch (reading.kind) {
    case "size": return reading.value.when === "always" ? "size_always" : "size_condition";
    // Stage K (TK2): the most in open trades is asked and enforced like the other limits.
    case "limit": return early ? "limit_asked" : saved ? "limit_saved" : "limit";
    case "filter": return early ? "filter_asked" : "filter";
    case "code_exit": return reading.value.exit === "stop_loss" ? (early ? "limit_asked" : saved ? "stop_loss_saved" : "stop_loss") : "take_profit";
    case "exit": return exits === undefined ? "exit" : exits === "blocked" ? "exit_unseen" : reading.value.mode === "delegation" ? "exit_delegated" : "exit_on";
    case "needs_data": return sell ? "needs_data_sell" : early ? "needs_data_asked" : "needs_data";
    default: return undefined;
  }
}
/** One reading line of the card: the owner's own words, then the program's fixed line (privateReadingCodeLine). `perBuy` and `max` (in
 * lamports) fill a size's amount: "= X SOL", and a size above the most per buy says those buys are skipped, never lowered. */
/** `sells`: the statements with an AI sell reading (a needs-data reading there holds no buy, D-20261129-03; design 2.10). */
export function setupReadingSells(readings: readonly SetupReading[]): ReadonlySet<number> {
  return new Set(readings.filter((item) => item.reading.kind === "exit" && item.reading.value.mode === "owner_sell").map((item) => item.statementIndex));
}

/* ----------------------------------------------------------------------------------------------------------------------------------- *
 * Delivery 3b T11 (plan 3.2, 12.1(a), PLAN:875; D-20261202-08): the START card's AI SELLS blocks, shown only while AI sells are on (model
 * exits and execution). Built from the confirmed `exit` readings only (the same set the position reviewer may cite, privateReviewSellRules),
 * never from the word readers. Code-built text; the owner's own words are quoted. The AI only applies the owner's sentences at its checks,
 * inside the code limits; the stop-loss and take-profit always decide first.
 * ----------------------------------------------------------------------------------------------------------------------------------- */

/** The confirmed sell readings a review may cite (`citable`) and those it never offers (`blocked`: the statement also carries a needs-data
 * reading, data the program does not have). The derivation of privateReviewSellRules over the card's readings. */
export function setupJudgmentAiSells(readings: readonly SetupReading[]): { citable: readonly SetupReading[]; blocked: readonly SetupReading[] } {
  const unseen = new Set(readings.filter((item) => item.reading.kind === "needs_data").map((item) => item.statementIndex));
  const exits = readings.filter((item) => item.reading.kind === "exit");
  return { citable: exits.filter((item) => !unseen.has(item.statementIndex)), blocked: exits.filter((item) => unseen.has(item.statementIndex)) };
}
export const SETUP_JUDGMENT_AI_SELLS_TITLE = "AI SELLS (only on your own words)";
export const SETUP_JUDGMENT_DELEGATED_TITLE = "SELLS YOU LEFT TO THE AI (only as you let it)";
/** The code fraction of an owner sell rule: always a share of what is left of the position when it sells. */
export const SETUP_JUDGMENT_SELL_SHARE_TEXT: Readonly<Record<(typeof BEHAVIOR_RULE_JUDGMENT_SELL_BPS)[number], string>> = Object.freeze({
  2500: "a quarter of what is left", 5000: "half of what is left", 10000: "all of what is left" });
/** Plan 3.2's unreadable-share line, as it stands in the 1.7.0 grammar (an owner sell reading always carries its share): a sell sentence the
 * reviewer never offers because it needs data the program does not have (PLAN:875). */
export const SETUP_JUDGMENT_SELL_CANNOT = "this sentence cannot sell: it needs data the program does not have";
export const SETUP_JUDGMENT_AI_SELLS_MAX = `At most ${PRIVATE_MODEL_EXIT_MAX_ATTEMPTS} AI sells per position.`;
export const SETUP_JUDGMENT_CODE_FIRST = "Your stop-loss and take-profit still decide first.";
/** D-20261202-08: a judgment head with no sell rule a review may cite (a 1.5.0 or 1.6.0 head, no confirmed exit reading, or only blocked ones). */
export const SETUP_JUDGMENT_NO_AI_SELL = "No AI sell happens: this strategy has no sell rule you confirmed for the AI, so only your stop-loss and "
  + "take-profit numbers sell.";
const REVIEW_MINUTES = Math.round(PRIVATE_REVIEW_INTERVAL_MS / 60_000);
/** The owner sell rule's line: the owner's words and the code fraction. */
export function setupJudgmentSellLine(quote: string, sellBps: (typeof BEHAVIOR_RULE_JUDGMENT_SELL_BPS)[number]): string {
  return `"${quote}" -> sells ${SETUP_JUDGMENT_SELL_SHARE_TEXT[sellBps]} each time the AI judges at a check that your sentence holds.`;
}
/** O2 (plan 3.1): how many open AI positions the review keep can check; 0 says every new AI buy waits. */
export function setupJudgmentCapacityLine(capacity: number): string {
  return capacity <= 0 ? "Your AI budget is too small to check any open AI position, so no AI buy happens; raise the AI budget."
    : `Your AI budget can check about ${capacity} open AI position${capacity === 1 ? "" : "s"}; while that many are open, a new AI buy waits.`;
}
/** What acts between two checks: the stop-loss (its percentage when known) and any take-profit number the owner wrote. */
function betweenChecks(stopPct: string | undefined): string {
  return `Between checks only your stop-loss${stopPct !== undefined ? ` ${stopPct}%` : ""} (and any take-profit number you wrote) act.`;
}
/** The check cadence line of owner sell rules (no delegation). */
export function setupJudgmentCheckLine(stopPct?: string): string {
  return `The AI checks each AI-bought coin about every ${REVIEW_MINUTES} minutes. ${betweenChecks(stopPct)}`;
}
/** Plan 12.1(a): the START line of an exit delegation, with the owner's own words. */
export function setupJudgmentDelegatedLine(quotes: readonly string[], stopPct?: string): string {
  return `The AI checks each AI-bought coin about every ${REVIEW_MINUTES} minutes and may sell a quarter, half or all of it then, as you let it `
    + `(${quotes.map((quote) => `"${quote}"`).join(", ")}). ${betweenChecks(stopPct)}`;
}
/** The AI SELLS block and, for an exit delegation, the delegated-exit block. `readings` undefined: a head without confirmed readings (no AI
 * sell happens, no delegated-exit line). `capacity` undefined: the figure could not be read (its line is left out). */
export function judgmentSellBlocks(input: { readings: readonly SetupReading[] | undefined; stopPct?: string; capacity?: number }): string[] {
  const { citable, blocked } = setupJudgmentAiSells(input.readings ?? []);
  const cannot = blocked.map((item) => `    "${item.quote}" -> ${SETUP_JUDGMENT_SELL_CANNOT}.`);
  if (!citable.length) return [SETUP_JUDGMENT_AI_SELLS_TITLE, ...cannot, `    ${SETUP_JUDGMENT_NO_AI_SELL}`];
  const owner = citable.flatMap((item) => (item.reading.kind === "exit" && item.reading.value.mode === "owner_sell"
    ? [`    ${setupJudgmentSellLine(item.quote, item.reading.value.sellBps)}`] : []));
  const delegated = citable.filter((item) => item.reading.kind === "exit" && item.reading.value.mode === "delegation").map((item) => item.quote);
  return [SETUP_JUDGMENT_AI_SELLS_TITLE, ...owner, ...cannot, `    ${SETUP_JUDGMENT_AI_SELLS_MAX}`, `    ${SETUP_JUDGMENT_CODE_FIRST}`,
    ...(input.capacity !== undefined ? [`    ${setupJudgmentCapacityLine(input.capacity)}`] : []),
    ...(delegated.length ? ["", SETUP_JUDGMENT_DELEGATED_TITLE, `    ${setupJudgmentDelegatedLine(delegated, input.stopPct)}`]
      : [`    ${setupJudgmentCheckLine(input.stopPct)}`])];
}
/** `sellsOn` (Delivery 3b T11): AI sells are on (model exits and execution), with the statements whose exit readings never sell
 * (setupJudgmentAiSells `blocked`); absent: AI sells are off and the lines are as before. */
export function setupReadingLines(item: SetupReading, money?: { perBuy: bigint; max: bigint | undefined }, sells: ReadonlySet<number> = new Set(),
  stage: SetupReadingStage = "start", sellsOn?: { blocked: ReadonlySet<number> }): string[] {
  const reading = item.reading;
  let line = privateReadingCodeLine(reading);
  const notes: string[] = [];
  if (reading.kind === "size" && money) {
    const amount = money.perBuy * BigInt(reading.value.bps) / 10_000n;
    line = `${line.replace(/\.$/, "")} = ${privateJudgmentLamportsSol(amount.toString())} SOL.`;
    if (money.max !== undefined && amount > money.max) notes.push(`above your Max per buy ${privateJudgmentLamportsSol(money.max.toString())} SOL, so those buys are skipped (never lowered)`);
  }
  const note = readingNote(reading, sells.has(item.statementIndex), stage,
    sellsOn === undefined ? undefined : sellsOn.blocked.has(item.statementIndex) ? "blocked" : "on");
  return [`"${item.quote}"`, `  -> ${line}${note ? ` (${SETUP_READING_NOTE_TEXT[note]})` : ""}`, ...notes.map((text) => `     ${text}`),
    ...(item.words ? [`     ${SETUP_READING_WORDS_TEXT}`] : []), ...(item.confirmationOnly ? [`     ${PRIVATE_TRIPWIRE_CONFIRMATION_ONLY_TEXT}`] : [])];
}
/** The early readings list of the setup card (right after the strategy; the amounts follow on the START card). */
export const SETUP_READINGS_TITLE = "How the program reads your strategy (the AI read it; the program checked your words and numbers; you confirm with START):";
/** The absence lines before the amounts are known (the early list): the START card fills in the per-buy amount and the stop. */
export const SETUP_READINGS_NO_SIZE = "No sizing rule found: every buy is your buy size.";
export const SETUP_READINGS_NO_SELL = "No AI sell rule found: only your stop-loss and take-profit numbers sell.";
/** Design 2.6: the START card's readings block: each reading beside the owner's words, then the absence lines (always printed when nothing
 * of that kind was read) and the line that says these are the owner's check. `perBuySol` the per-buy amount; `stopPct` the worst-case stop. */
export function judgmentReadingsBlock(input: { readings: readonly SetupReading[]; absent: PrivateReadingsTripwire["absent"]; perBuy?: bigint;
  max?: bigint; perBuySol?: string; stopPct?: string; stage?: SetupReadingStage;
  /** Delivery 3b T11: AI sells are on (model exits and execution): an exit reading's note says how it sells, or that it cannot. */
  sellsOn?: boolean }): string[] {
  const money = input.perBuy !== undefined ? { perBuy: input.perBuy, max: input.max } : undefined;
  const sellsOn = input.sellsOn ? { blocked: new Set(setupJudgmentAiSells(input.readings).blocked.map((item) => item.statementIndex)) } : undefined;
  return ["YOUR SENTENCES AS THE PROGRAM READS THEM (the AI read them; the program checked your words and numbers)",
    ...input.readings.flatMap((item) => setupReadingLines(item, money, setupReadingSells(input.readings), input.stage ?? "start", sellsOn).map((line) => `    ${line}`)),
    ...(input.absent.size ? [`    ${input.perBuySol !== undefined ? PRIVATE_TRIPWIRE_ABSENCE_TEXT.size(input.perBuySol) : SETUP_READINGS_NO_SIZE}`] : []),
    ...(input.absent.sell ? [`    ${input.stopPct !== undefined ? PRIVATE_TRIPWIRE_ABSENCE_TEXT.sell(input.stopPct) : SETUP_READINGS_NO_SELL}`] : []),
    ...(input.absent.needsData ? [`    ${PRIVATE_TRIPWIRE_ABSENCE_TEXT.needsData}`] : []),
    ...(input.stage === "saved" ? [`    ${SETUP_READINGS_SAVED_MARKS}`] : []),
    `    ${PRIVATE_TRIPWIRE_ABSENCE_TEXT.check}`];
}
/** Design 2.6: one tripwire question with the owner's own sentence. */
export function setupTripwireQuestionLines(question: PrivateTripwireQuestion, statements: readonly string[], wordIds: readonly string[] = []): string[] {
  const statement = statements[question.statementIndex];
  // Review R1 I3 (D-20261129-27): the AI's reading named here was written in words: the mark says so before the owner picks it.
  const words = question.readingIds.some((id) => wordIds.includes(id));
  return [`"${privateDecisionDisplayText(statement ?? "")}"`, `  ${privateTripwireQuestionText(question)}`, ...(words ? [`  ${SETUP_READING_WORDS_TEXT}`] : [])];
}
/** The owner's choice on a tripwire question: the AI's reading stays (the owner confirms it), or the owner rewrites (a word reader's value
 * never becomes a reading, D-20261129-24). */
/** 0.13.0 U2 (spec 1.3, 2.8): numbered with effects, no default; the meaning and the order of the answers (1, 2) are unchanged. */
export const SETUP_TRIPWIRE_CHOICE = "Is the reading right? [1-2]";
export const SETUP_TRIPWIRE_CHOICES = Object.freeze([
  { label: "The reading is right", effect: "The agent uses it for this sentence." },
  { label: "Rewrite the sentence", effect: "Back to your strategy with your text in the input." }]);
/** The owner's choice on a needs-data reading (D-20261129-03): remove it (rewrite) or keep it and wait. */
export const SETUP_READINGS_NEEDS_DATA_CHOICE = "Remove it or keep it? [1-2]";
export const SETUP_READINGS_NEEDS_DATA_CHOICES = Object.freeze([
  { label: "Remove it", effect: "Back to your strategy with your text in the input." },
  { label: "Keep it and wait", effect: "The sentence stays. It decides nothing until the program can see that data." }]);
