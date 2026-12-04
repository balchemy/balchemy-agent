/** Delivery 3a-1, AI judgment mode (plan TESLIMAT3 section 2.2). Pure, no I/O, and a leaf module (agent-rules imports only), so every
 * runner file may import it without an initialisation cycle.
 *
 * The judgment pipeline sits behind the compile-time switches below. A judgment head (a rule revision whose `rules.judgment` marker is
 * present, compiler 1.5.0) is armable, executable or buyable only with the execution switch on: with the entries switch on and the
 * execution switch off, the runner asks the model with decision v2 and records a plan v2 that is always held as `judgment_not_executing`. */
import { BEHAVIOR_RULE_JUDGMENT_SELL_BPS, BEHAVIOR_RULE_JUDGMENT_SIZE_BPS, behaviorRuleJudgmentDelegations, isBehaviorRuleJudgmentBuySizeQuote,
  isBehaviorRuleJudgmentDelegationQuote, isTypedEntryCondition, type BehaviorRuleJudgmentDelegationSpan, type BehaviorRuleJudgmentStatement,
  type BehaviorRuleRevision } from "@balchemyai/agent-rules";

/** The production value is this constant (D-20261202-09). Off, no judgment rule revision can be proposed and no signal is decided with
 * decision v2. Besides this constant only a daemon or constructor test seam (PrivateJudgmentCapabilities) sets it; never an env var, file
 * or IPC. Read tolerance does not depend on it: a build with it off still opens every record a build with it on wrote. */
export const PRIVATE_JUDGMENT_ENTRIES_ENABLED = true;
/** The production value is this constant, flipped only in the owner-authorised release of D-20261202-09 (after 3b was delivered and
 * verified). Off, every judgment plan ends held (`judgment_not_executing` at best). Besides this constant only a daemon or constructor test
 * seam sets it; never an env var, file or IPC. */
export const PRIVATE_JUDGMENT_EXECUTION_ENABLED = true;

/** Delivery 3b; the production value is this constant. With it on, a review may propose an AI sell of an AI-mode position, only on the
 * owner's own sell sentence (privateJudgmentSellBps). Flipped only together with the two switches above, in one owner-authorised release
 * (D-20261202-09); besides this constant only a daemon or constructor test seam sets it; never an env var, file or IPC. */
export const PRIVATE_MODEL_EXITS_ENABLED = true;

/** Agent language layer L3 (D-20261129-23, D-20261129-24, D-20261129-27); the production value is this constant. With it on (and the
 * entries switch), the runner declares `readings.v1`, so a compiler 1.7.0 head (confirmed readings) is decided with decision v3 and plan v3,
 * and the setup interpret call (`setup_interpret`) may run. Off, a 1.7.0 head is not executable here (rules_invalid before any model call)
 * and the interpret action is refused before any model or budget is touched. Flipped only in the owner-authorised release step
 * (D-20261202-09); besides this constant only a daemon or constructor test seam sets it; never an env var, file or IPC. */
export const PRIVATE_JUDGMENT_READINGS_ENABLED = true;

/** `modelExits` and `readings` are optional, so a seam written before 3b or the language layer reads as those switches off. */
export interface PrivateJudgmentCapabilities { entries: boolean; execution: boolean; modelExits?: boolean; readings?: boolean }
export const PRIVATE_JUDGMENT_CAPABILITIES: Readonly<PrivateJudgmentCapabilities> = Object.freeze({
  entries: PRIVATE_JUDGMENT_ENTRIES_ENABLED, execution: PRIVATE_JUDGMENT_EXECUTION_ENABLED, modelExits: PRIVATE_MODEL_EXITS_ENABLED,
  readings: PRIVATE_JUDGMENT_READINGS_ENABLED });
/** L3: whether a capability set lets a 1.7.0 head be decided (readings.v1 declared): the readings switch together with the entries switch. */
export function privateJudgmentReadingsOn(capabilities: Readonly<PrivateJudgmentCapabilities>): boolean {
  return capabilities.entries === true && capabilities.readings === true;
}

/** The buy shares a decision v2 may name, in basis points of the owner's per-trade cap: code-offered values, never a free decimal (no dust,
 * no decimal parsing, nothing above the cap by construction). Owner correction of 28 Nov 2026: the AI takes no sizing initiative. Without
 * sizing words in the owner's strategy every buy is 10000 (the per-buy amount); a smaller share needs a verbatim quote of those words
 * from a judged statement that states that share (privateJudgmentQuoteFound), else the plan holds `size_unquoted`. */
export const PRIVATE_JUDGMENT_SIZE_BPS = Object.freeze([2500, 5000, 7500, 10000] as const);
export type PrivateJudgmentSizeBps = typeof PRIVATE_JUDGMENT_SIZE_BPS[number];
export function isPrivateJudgmentSizeBps(value: unknown): value is PrivateJudgmentSizeBps {
  return typeof value === "number" && (PRIVATE_JUDGMENT_SIZE_BPS as readonly number[]).includes(value);
}
/** Delivery 3a-2 (plan 2.1, owner decision of 28 Nov 2026): the buy sizes a decision may name, in basis points of the setup per-buy amount:
 * a quarter, half or three quarters, the per-buy amount itself, twice or three times it. Every value but 10000 needs the owner's own sizing
 * words, quoted and verified by code (privateJudgmentQuoteFound). A buy above the per-buy maximum or the daily limit is held, never lowered.
 * The 3a-1 list above stays as its pinned value until its consumers move here. Agent language layer L3 (design 2.3): the list moved to
 * @balchemyai/agent-rules (BEHAVIOR_RULE_JUDGMENT_SIZE_BPS, the same frozen values) and is re-exported here under its runner name. */
export const PRIVATE_JUDGMENT_SIZE_BPS_V2 = BEHAVIOR_RULE_JUDGMENT_SIZE_BPS;
export type PrivateJudgmentSizeBpsV2 = typeof PRIVATE_JUDGMENT_SIZE_BPS_V2[number];
export function isPrivateJudgmentSizeBpsV2(value: unknown): value is PrivateJudgmentSizeBpsV2 {
  return typeof value === "number" && (PRIVATE_JUDGMENT_SIZE_BPS_V2 as readonly number[]).includes(value);
}

/** Agent language layer L3: true for a plan or a decision of AI judgment mode, version 2 (Delivery 3a) or version 3 (confirmed readings,
 * compiler 1.7.0). Every judgment consumer (the execution gate, the build, the exit worker, the decision report) tests this, never
 * `version === 2` alone, so a plan or decision v3 is never mistaken for a legacy one. */
export function isPrivateJudgmentVersion(record: { readonly version?: number | undefined }): boolean { return record.version === 2 || record.version === 3; }

/** True for a judgment head: the revision carries the compiler 1.5.0 judgment marker (also with no judged statement). */
export function privateJudgmentRevision(revision: Pick<BehaviorRuleRevision, "rules"> | null | undefined): boolean {
  return revision !== null && revision !== undefined && revision.rules.judgment !== undefined;
}

const U64_MAX = (1n << 64n) - 1n;
/** floor(base x bps / 10000) in lamports, as a decimal string. The base is the amount the caller sizes from (3a-1: the per-trade cap;
 * 3a-2: the setup per-buy amount). Throws below 1 lamport, above u64 (a multiple of a large base), on a base that is not a u64 decimal, or
 * on a size that is not offered (PRIVATE_JUDGMENT_SIZE_BPS_V2). */
export function privateJudgmentAmountLamports(baseLamports: string, sizeBps: number): string {
  if (typeof baseLamports !== "string" || !/^(?:0|[1-9][0-9]{0,19})$/.test(baseLamports) || !isPrivateJudgmentSizeBpsV2(sizeBps))
    throw new Error("Invalid judgment amount input");
  const base = BigInt(baseLamports);
  if (base > U64_MAX) throw new Error("Invalid judgment amount input");
  const amount = base * BigInt(sizeBps) / 10_000n;
  if (amount < 1n) throw new Error("Judgment amount below one lamport");
  if (amount > U64_MAX) throw new Error("Judgment amount above u64");
  return amount.toString();
}
/** Lamports as the canonical SOL decimal of parsePrivateSolAmount (no trailing zeros, at most 9 decimals). */
export function privateJudgmentLamportsSol(lamports: string): string {
  const value = BigInt(lamports);
  const whole = value / 1_000_000_000n; const fraction = (value % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

/** The strategy items no runner fact can decide. Legacy holds a signal on each of them; a judgment head leaves them to the model, which
 * reads the owner's text. Closed list, canonical order. */
export const PRIVATE_JUDGMENT_FACTLESS_ITEMS = Object.freeze(["strategy_entry", "strategy_target", "strategy_sources", "untyped_condition",
  "signals_min_required"] as const);
export type PrivateJudgmentFactlessItem = typeof PRIVATE_JUDGMENT_FACTLESS_ITEMS[number];
/** The untyped entry-condition fields the runner has a fact for (the prefilter's per-report facts). */
export const PRIVATE_UNTYPED_FACT_FIELDS: readonly string[] = Object.freeze(["chain", "risk_verdict", "risk.verdict"]);
/** Exactly the prefilter checks that hold a legacy signal for a missing fact source (private-outer-decision.ts): a strategy entry, a
 * target or sources, an untyped condition on a field without a fact, and a minimum signal count. The prefilter, the START-card builder
 * and the hold notes all use this one function. */
export function privateJudgmentFactlessItems(revision: Pick<BehaviorRuleRevision, "rules" | "compiled">): PrivateJudgmentFactlessItem[] {
  const strategy = revision.compiled.executionStrategy;
  const found = new Set<PrivateJudgmentFactlessItem>();
  if (strategy?.entry && Object.keys(strategy.entry).length) found.add("strategy_entry");
  if (strategy?.target) found.add("strategy_target");
  if (strategy?.sources?.length) found.add("strategy_sources");
  if (revision.rules.entry.conditions.some((condition) => !isTypedEntryCondition(condition) && !PRIVATE_UNTYPED_FACT_FIELDS.includes(condition.field)))
    found.add("untyped_condition");
  if (revision.rules.entry.signals.minRequired > 0) found.add("signals_min_required");
  return PRIVATE_JUDGMENT_FACTLESS_ITEMS.filter((item) => found.has(item));
}

/** Delivery 3a-1 (M9, blocking fix): a judgment head cannot be armed in 3a-1, not even for exits only, and a restart disarms. The first
 * AI-mode revision after a legacy (or empty) head is therefore refused with `positions_open` while the agent is armed, has a position that
 * is not closed, an unfinished buy or sell, an open reservation or an unsettled DCA add. A confirm that does not switch to AI mode (legacy,
 * or judgment to legacy) is never refused here. `switches` throwing leaves the decision to the store's own confirm refusal (null); any
 * other read that fails refuses with `state_unavailable`. With the execution switch on (`ownerStop`), see the comments below; in guardrails
 * mode a judgment strategy change is refused with `judgment_guardrails_open` while anything is open (D-20261129-29, N1). */
export function privateJudgmentSwitchRefusal(readers: {
  switches(): boolean; armed(): boolean; exposure(): number; dcaUnsettled(): boolean;
  /** Delivery 3a-2 (T5d, D-20261129-07): present only while the judgment execution switch is on (see the next comment). */
  ownerStop?(): boolean;
  /** Review F1: with `ownerStop`, whether the proposal is an AI judgment head at all (an AI to AI edit or a judgment rollback included);
   * when absent the switch reader decides. */
  judgmentHead?(): boolean;
  /** D-20261129-30 (review A F-2): with `ownerStop`, whether the proposal changes the strategy (an edit or a rollback; false for an approval
   * setting). Absent: every judgment head counts as a strategy change. */
  strategyChange?(): boolean;
  /** D-20261129-29 (N1): with `ownerStop`, whether the agent is in guardrails mode (an unreadable mode reads as guardrails mode in the daemon).
   * Absent: legacy mode. */
  guardrailsMode?(): boolean;
}): "positions_open" | "judgment_stop_required" | "judgment_disarm_required" | "judgment_guardrails_open" | "state_unavailable" | null {
  let switches: boolean;
  try { switches = readers.ownerStop && readers.judgmentHead ? readers.judgmentHead() : readers.switches(); } catch { return null; }
  if (switches !== true) return null;
  // Delivery 3a-2 (T5d, D-20261129-07): with execution on a judgment head can be armed, so armed state alone no longer refuses. But a head
  // without the owner's typed worst-case stop can never be armed (private-arming.ts), so an open legacy position (or unsettled trade, DCA add
  // or reservation) would lose its automatic exits after a disarm or restart (the M9 hazard): refused until nothing is open. Unreadable: refused.
  // Review F1: this applies to every confirm of a judgment head, not only the legacy to AI switch: an AI to AI edit or a rollback onto a
  // judgment revision without the stop would otherwise remove the owner stop from positions the agent already holds.
  if (readers.ownerStop) {
    try {
      // D-20261129-30 (review A F-2): an AI-mode strategy change of an armed agent is refused (disarm first, then START): the batch saves its
      // lines one at a time, so new AI buys could resume between them under limits and a buy size the START card never showed. An approval
      // setting on a judgment head is not a strategy change (approval on must stay possible while armed).
      const strategyChange = readers.strategyChange ? readers.strategyChange() : true;
      if (strategyChange && readers.armed()) return "judgment_disarm_required";
      // D-20261129-29 (N1): in guardrails mode a judgment head never buys and arms for exits only, so it is not confirmed onto open positions
      // or trades at all (whatever its stop): they keep the strategy they opened under. An approval setting stays possible (approval on must
      // stay possible; it changes no exit).
      const guarded = strategyChange && readers.guardrailsMode?.() === true;
      if (!guarded && readers.ownerStop()) return null;
      const exposure = readers.exposure();
      if (!Number.isSafeInteger(exposure) || exposure < 0) return "state_unavailable";
      if (!(exposure > 0 || readers.dcaUnsettled())) return null;
      return guarded ? "judgment_guardrails_open" : "judgment_stop_required";
    } catch { return "state_unavailable"; }
  }
  try {
    if (readers.armed()) return "positions_open";
    const exposure = readers.exposure();
    if (!Number.isSafeInteger(exposure) || exposure < 0) return "state_unavailable";
    if (exposure > 0 || readers.dcaUnsettled()) return "positions_open";
  } catch { return "state_unavailable"; }
  return null;
}

/** The `armed` reader of privateJudgmentSwitchRefusal over the daemon's runtime state (Delivery 3 review F1): armed while live_armed (also
 * with new entries paused) or while the state says armed. A state that cannot be read throws, so the switch is refused state_unavailable. */
export function privateJudgmentArmed(state: { mode: string; armed: boolean } | undefined): boolean {
  if (!state) throw new Error("state unavailable");
  return state.mode === "live_armed" || state.armed;
}

/** M7: the model's reason (and its size quote) as display text. Removes C0/C1 controls (except the whitespace ones) and DEL, the bidi
 * controls (U+061C, U+200E, U+200F, U+202A-202E, U+2066-2069), the soft hyphen U+00AD, the invisible characters (U+180E, U+200B-200D,
 * U+2060-2064, U+206A-206F, U+FEFF), the variation selectors (U+FE00-FE0F) and the tag characters (U+E0000-E007F); turns every other
 * whitespace (tab, line feed, VT, FF, CR, U+0085, U+00A0, U+2028, U+2029 and the Unicode spaces) into one space between words, and
 * trims. Idempotent: s(s(x)) === s(x). */
export function sanitizePrivateDecisionReason(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000e-\u001f\u007f-\u0084\u0086-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufe00-\ufe0f\ufeff\u{e0000}-\u{e007f}]/gu, "")
    .replace(/[\s\u0085\u00a0]+/gu, " ")
    .trim();
}

/** Audit F3: the characters stored decision v2 text (a reason or a size quote) may never hold, frozen for every release: C0 and C1
 * controls (also tab and line feed) and DEL, the bidi controls (U+061C, U+200E, U+200F, U+202A-202E, U+2066-2069), the zero-width
 * characters (U+200B-200D, U+2060, U+FEFF), the line and paragraph separators and the tag characters (U+E0000-E007F). Deliberately not
 * the sanitiser's class: the sanitiser may change between releases, this predicate may not. */
const STORED_TEXT_FORBIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/u;
/** Audit F3: true for stored decision v2 text that is a well-formed string of 1..maxBytes UTF-8 bytes without a forbidden character
 * (STORED_TEXT_FORBIDDEN). Stored records are read with this fixed check, never by equality with the current sanitiser, so a later
 * sanitiser (stricter or looser) never makes a stored record unreadable; the current sanitiser applies only when the text is shown. */
export function isPrivateStoredDecisionText(value: unknown, maxBytes: number): value is string {
  if (typeof value !== "string" || !value || Buffer.from(value, "utf8").toString("utf8") !== value) return false;
  return Buffer.byteLength(value, "utf8") <= maxBytes && !STORED_TEXT_FORBIDDEN.test(value);
}
/** Audit F4: stored decision text as display text: the current sanitiser, then straight double and single quotes become typographic
 * ones, so model text can never close the quote marks the cockpit puts around it. */
export function privateDecisionDisplayText(text: string): string {
  return sanitizePrivateDecisionReason(text).replace(/"/g, "\u201d").replace(/'/g, "\u2019");
}

/** The most UTF-8 bytes of a decision v2 size quote after sanitising. */
export const MAX_PRIVATE_DECISION_SIZE_QUOTE_BYTES = 160;
function quoteForm(text: string): string { return sanitizePrivateDecisionReason(text).toLowerCase(); }
const WORD_CHAR = /[\p{L}\p{N}]/u;

/** Delivery 3a-2 (plan section 10): true only when the model's size quote is the owner's own words for a buy of `sizeBps`, read with the one
 * closed grammar of @balchemyai/agent-rules (isBehaviorRuleJudgmentBuySizeQuote; compiler 1.5.0 accepts exactly the same clauses):
 * - `sizeBps` is offered (PRIVATE_JUDGMENT_SIZE_BPS_V2) and is not 10000 (the per-buy amount needs no quote);
 * - one judged statement (the owner-typed text only: never the exact source, so never the code-appended stop clause nor a compiled clause)
 *   is, as a whole, a buy-size clause of exactly that share or multiple: a quarter, half, three quarters, twice or three times the per-buy
 *   amount, next to a buy or size word, with only an on/when/if condition and no comparative, other base, unit, negation, time or sell word;
 * - the quote occurs in that statement on word boundaries (both sides sanitised, whitespace collapsed, case-insensitive) and covers the
 *   share or multiple with its buy or size word. A quote never spans two statements. */
export function privateJudgmentQuoteFound(revision: Pick<BehaviorRuleRevision, "rules">, quote: string, sizeBps: number): boolean {
  if (!isPrivateJudgmentSizeBpsV2(sizeBps) || sizeBps === 10000) return false;
  const wanted = sanitizePrivateDecisionReason(quote);
  if (!wanted) return false;
  return (revision.rules.judgment?.statements ?? []).some((statement) => typeof statement.exact === "string"
    && isBehaviorRuleJudgmentBuySizeQuote(sanitizePrivateDecisionReason(statement.exact), wanted, sizeBps));
}

/** Delivery 3b (plan 2.2, T4): the closed sell words of an owner sell sentence (sanitised, lower case), on word boundaries. Bare "dump",
 * "close", "cut" and "exit" are not on it; Turkish "sat" counts only as a whole word (never "satın", which buys). */
export const PRIVATE_JUDGMENT_SELL_WORD = /(?<![\p{L}\p{N}])(?:sell|sells|selling|take profits?|get out|exit (?:(?:the|my) )?position|close (?:(?:the|my) )?position|satış|sat|pozisyondan çık)(?![\p{L}\p{N}])/u;
/** A buy word: such a statement is never a sell sentence ("buy the dump", "buy when whales exit"). */
const SELL_STATEMENT_BUY_WORD = /(?<![\p{L}\p{N}])(?:buy|buys|ape|enter|entry|al|alım|alış)(?![\p{L}\p{N}])/u;
/** A negation: "don't sell half before 2x" or "never sell in tranches" is never a sell sentence. */
const SELL_STATEMENT_NEGATION = /(?<![\p{L}\p{N}])(?:not|never|no|dont|without|unless|değil\p{L}*|asla|hiç\p{L}*|satma\p{L}*)(?![\p{L}\p{N}])|n['\u2019]t(?![\p{L}\p{N}])/u;
/** Delivery 3 (plan 12.1, D-11.1): the exit delegations of a judgment head, read with the one closed list of @balchemyai/agent-rules
 * (behaviorRuleJudgmentDelegations) over the judged statements (the owner-typed text only), each sanitised first. `exits` are the phrases
 * that hand the stop-loss, take-profit or sell decisions to the AI ("manage the sell yourself", "stoploss ve diğer tp noktalarını
 * belirle"); `refused` the phrases a number, a negation or a following word refused. Size is never delegated (plan 13.2). Pure. */
export function privateJudgmentDelegations(revision: Pick<BehaviorRuleRevision, "rules">): {
  exits: readonly BehaviorRuleJudgmentDelegationSpan[]; refused: readonly BehaviorRuleJudgmentDelegationSpan[];
} {
  return behaviorRuleJudgmentDelegations((revision.rules.judgment?.statements ?? [])
    .filter((statement) => typeof statement.exact === "string")
    .map((statement) => ({ statementIndex: statement.statementIndex, exact: sanitizePrivateDecisionReason(statement.exact) })));
}
/** The sell fractions an AI sell may name under an exit delegation, in basis points of the remaining units (plan 12.1 a). Agent language
 * layer L3: moved to @balchemyai/agent-rules (BEHAVIOR_RULE_JUDGMENT_SELL_BPS, the same frozen values) and re-exported here. */
export const PRIVATE_JUDGMENT_DELEGATED_SELL_BPS = BEHAVIOR_RULE_JUDGMENT_SELL_BPS;
/** Delivery 3b (plan 12.1 a): true only when an AI sell of `sellBps` is the AI's own choice under the owner's exit delegation: `sellBps` is
 * 2500, 5000 or 10000 of what remains, and `quote` is the owner's delegating words, found by code in one judged statement on token
 * boundaries covering the phrase (isBehaviorRuleJudgmentDelegationQuote). A quote of an owner sell sentence is not one (its fraction is
 * derived by code, privateJudgmentSellBps). Pure. */
export function privateJudgmentDelegatedSell(revision: Pick<BehaviorRuleRevision, "rules">, quote: string, sellBps: number): boolean {
  if (!(PRIVATE_JUDGMENT_DELEGATED_SELL_BPS as readonly number[]).includes(sellBps) || typeof quote !== "string") return false;
  const wanted = sanitizePrivateDecisionReason(quote);
  if (!wanted) return false;
  return (revision.rules.judgment?.statements ?? []).some((statement) => typeof statement.exact === "string"
    && isBehaviorRuleJudgmentDelegationQuote(sanitizePrivateDecisionReason(statement.exact), wanted));
}

/** Delivery 3b: the judged statements that are owner sell sentences: a sell word, no buy word and no negation. A statement holding an exit
 * delegation phrase, accepted or refused ("manage the sell yourself", "set the stop-loss and take profit yourself"), is never one: it hands
 * the sell to the AI or delegates nothing, and must never read as "sell everything" (plan 12.0 trap). Pure. */
export function privateJudgmentSellStatements(revision: Pick<BehaviorRuleRevision, "rules">): readonly BehaviorRuleJudgmentStatement[] {
  const delegations = privateJudgmentDelegations(revision);
  const delegating = new Set([...delegations.exits, ...delegations.refused].map((span) => span.statementIndex));
  return (revision.rules.judgment?.statements ?? []).filter((statement) => {
    if (typeof statement.exact !== "string" || delegating.has(statement.statementIndex)) return false;
    const text = quoteForm(statement.exact);
    return PRIVATE_JUDGMENT_SELL_WORD.test(text) && !SELL_STATEMENT_BUY_WORD.test(text) && !SELL_STATEMENT_NEGATION.test(text);
  });
}
/** The sell share expressions code reads (sanitised, lower case), each with the fraction it states in basis points, or null for a share
 * that is not offered (three quarters, M3). Longest first; no letter, digit, point, slash or percent sign may touch either end. */
const SELL_SHARE = /(?<![\p{L}\p{N}./%])(three[ -]quarters?|3\/4|75 ?(?:%|percent)|dörtte üç(?:ü|ünü)?|(?:(?:a|one) )?quarter|1\/4|25 ?(?:%|percent)|in tranches|in parts|gradually|bit by bit|kademeli|parça parça|çeyre(?:k|ği|ğini)|dörtte bir(?:i|ini)?|yüzde 25|%25|(?:(?:a|one) )?half|1\/2|50 ?(?:%|percent)|yarı(?:sı|sını|m)?|yüzde 50|%50|all|everything|the rest|hepsi(?:ni)?|tamamı(?:nı)?|tümü(?:nü)?|kalanı(?:nı)?)(?![\p{L}\p{N}/%]|\.\d)/gu;
/** Any other number, percent, fraction or share word: the statement then states no fraction code offers. */
const SELL_OTHER_AMOUNT = /\p{N}|%|(?<![\p{L}\p{N}])(?:halves|quarters|thirds?|double|twice|times|percent|yüzde|buçuk\p{L}*)(?![\p{L}\p{N}])/u;
function sellShareBps(expression: string): number | null {
  if (/^(?:three|3\/4|75|dörtte üç)/u.test(expression)) return null;
  if (/quarter|^1\/4|^25|tranches|parts|gradually|bit by bit|kademeli|parça|çeyre|dörtte bir|yüzde 25|%25/u.test(expression)) return 2500;
  if (/half|^1\/2|^50|yarı|yüzde 50|%50/u.test(expression)) return 5000;
  return 10000;
}
/** Delivery 3b: the fraction of the remaining units an AI sell may sell, in basis points, derived by code from the owner's own sell
 * sentence the model quotes; null when the quote is not found or the sentence states no offered fraction. The quote (sanitised, lower case)
 * must hold a sell word and occur verbatim on word boundaries in one sell statement (privateJudgmentSellStatements). That statement holds at
 * most one share expression and no other number or share; the quote must cover it. A quarter, 25% or a gradual sell ("in tranches", "in
 * parts", "gradually", "bit by bit", "kademeli", "parça parça") is 2500; half or 50% is 5000; all, everything, the rest or no share word
 * is 10000; three quarters is not offered (null). Pure. */
export function privateJudgmentSellBps(revision: Pick<BehaviorRuleRevision, "rules">, quote: string): number | null {
  const wanted = quoteForm(quote);
  if (!wanted || !PRIVATE_JUDGMENT_SELL_WORD.test(wanted)) return null;
  for (const statement of privateJudgmentSellStatements(revision)) {
    const text = quoteForm(statement.exact);
    const shares = [...text.matchAll(SELL_SHARE)];
    if (shares.length > 1) continue;
    const share = shares[0];
    const start = share?.index ?? 0; const stop = share ? start + share[0].length : 0;
    const rest = share ? `${text.slice(0, start)} ${text.slice(stop)}` : text;
    if (SELL_OTHER_AMOUNT.test(rest)) continue;
    const bps = share ? sellShareBps(share[1]!) : 10000;
    if (bps === null) continue;
    for (let at = text.indexOf(wanted); at !== -1; at = text.indexOf(wanted, at + 1)) {
      const end = at + wanted.length;
      if ((WORD_CHAR.test(wanted[0]!) && WORD_CHAR.test(text[at - 1] ?? "")) || (WORD_CHAR.test(wanted[wanted.length - 1]!) && WORD_CHAR.test(text[end] ?? "")))
        continue;
      if (!share || (at <= start && end >= stop)) return bps;
    }
  }
  return null;
}
