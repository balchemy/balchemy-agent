/** The agent narrates its work in the cockpit chat: each new decision, each trade state change and each exit sale becomes one plain
 * English line. The lines are built by code from the runner's own read-only journals (never model text), so a token name or a signal
 * cannot write into them; asset IDs are shortened, launchpad names come only from the runner's catalog readback, and only closed
 * state words are shown. Reading changes nothing.
 * K5b: a held decision names its reason in plain words. The signal summary carries closed reason codes only, not the measured values
 * (such as a holder share against the limit), so the values themselves are not shown. An exit sale names its trigger (seen while the
 * exit was pending) and its realized result in SOL.
 * A1: every line carries its record mark (KOKPIT-SPEC §3), chosen from the closed state and reason codes, never from text:
 * `check` a routine check that bought nothing, `submit` sent with the outcome not known yet, `done` a confirmed buy or sale (and, U4, the
 * closing line of a setup hold),
 * `held` held, paused or waiting for the owner, `failed` failed or blocked, `unknown` an outcome being reconciled or not known.
 * "Submitted" is never `done`. No line names a CLI command.
 * Delivery 3a-1 (AI judgment mode, watch only): the one exception to "never model text" is the AI's own reason of a decision v2, shown
 * sanitised again here, with straight quotes made typographic so it cannot close its quote marks (privateDecisionDisplayText, audit F4),
 * and always labelled "the AI's reason (not checked)"; it never decides a mark, a
 * line id or the watch line's class (U4: an AI "no" is counted as "your AI model said no"). Owner correction of 28 Nov 2026: the AI follows the owner's strategy and never chooses a size;
 * the buy size is named from the code-derived `size` (the per-buy amount, a share quoted from the strategy, or the strategy's amount), and
 * a quote is shown only when the plan found it in the saved strategy. */
import type { PrivateSignalSummary } from "../runner/private-signal-protocol.js";
import type { PrivateSubmissionState, PrivateSubmissionView } from "../runner/private-submission-journal.js";
import type { CockpitRecordMark } from "../tui/cockpit/theme.js";
import type { PrivatePositionView } from "../runner/private-position-protocol.js";
import { privateLamportsToSol } from "../runner/private-spend-cap.js";
import { privateEntryRuleReasonText } from "../runner/private-typed-rules.js";
import type { CockpitFeedLine } from "../tui/cockpit/CockpitScreen.js";
import { formatSignedSol, type CockpitCounters, type CockpitSourceCount } from "./cockpit-panel.js";
import { privateDecisionDisplayText } from "../runner/private-judgment.js";
import { privateKernelReasonText } from "../runner/private-kernel-limits.js";
import { PRIVATE_READING_SIZE_TEXT } from "../runner/private-readings.js";
import type { PrivateBrainEngineStatus } from "../runner/private-brain-protocol.js";
import { PRIVATE_CHAT_KEEP_BPS } from "../runner/private-model-budget.js";
import { PRIVATE_ADHOC_APPROVAL_HEADS } from "../runner/private-adhoc-arming.js";

function short(value: string): string { return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value) ? `${value.slice(0, 4)}…${value.slice(-4)}` : "(token)"; }
function word(value: string | null | undefined): string { return typeof value === "string" && /^[a-z0-9_]{1,64}$/.test(value) ? value.replace(/_/g, " ") : "unknown"; }

/** Plain words for the closed hold and failure codes; any other closed code is shown as its words. U4: the closed codes are unchanged; only
 * the words follow the glossary (spec section 4). */
const REASON_TEXT = Object.freeze({
  entry_rule_failed: "it failed one of your entry rules", entry_facts_missing: "facts your entry rules need were missing",
  entry_signals_missing: "your strategy waits for more confirmations", strategy_facts_missing: "facts your strategy needs were missing",
  rules_missing: "no confirmed strategy", rules_held: "your strategy is held for review", rules_invalid: "your strategy is invalid", rules_changed: "your strategy changed",
  runtime_disallowed: "the agent may not trade right now", runtime_changed: "the agent's mode changed", signal_stale: "the signal was too old",
  signal_future: "the signal time was in the future", evidence_missing: "no research evidence", evidence_unresolved: "the research did not finish",
  evidence_held: "the research is held",
  // 0.13.0: a research call that could not run (Balchemy's research limit, pacing or a busy service); folded into the watch line.
  research_unavailable: "the research could not run (Balchemy's research limit, or it was busy)", evidence_mismatch: "the research did not match the signal", model_locked: "the AI model is locked",
  // 0.13.0 U4 (D-20261205-04 (2)): a signal decision is refused this code once it would reach into the share kept for the owner's chat (or
  // the whole budget is used, which also uses the signal share), so the signal hold names the signal share and the chat keep.
  model_budget_exhausted: `the signal share of today's AI budget is used; ${PRIVATE_CHAT_KEEP_BPS / 100}% is kept for your chat`,
  daily_call_limit: "today's AI call limit is reached", token_cooldown: "this token was checked recently",
  launchpad_unavailable: "that launchpad is not selected or not live", source_stale: "the source is out of date", sizing_policy_changed: "the buy size changed",
  spend_limits_changed: "your limits changed",
  // Owner correction of 28 Nov 2026 (a plan reason of AI mode, narrated by narrateJudgment).
  size_unquoted: "the AI asked for a different buy size, but the words it quoted are not in your strategy or do not state that size",
  // Delivery 3a-2 (plan v2 reason): the buy is held above the owner's Max per buy, never lowered.
  native_cap_exceeded: "the buy your strategy asks for is above your Max per buy",
  // Delivery 3 (plan 12.3, 13.3): the hold carries a closed code only, so the topic is named on the strategy card, not here.
  condition_unseen: "your strategy needs data the program cannot see; no buy until you change that part",
  // Stage K (plan 12.2): the brain's hold once the owner's daily loss stop is reached (exits keep running).
  daily_loss_stop: "today's realised losses from sells, after today's earlier realised profits, reached your daily loss stop; no new buys today",
  // Delivery 3b T10: the three review holds of a new AI buy (plan 3.2).
  review_capacity: "AI positions are at what your AI budget can check",
  reviews_unavailable: "AI position checks are not running, so no new AI buy",
  review_budget_reserved: "the rest of today's AI budget is kept for checking your AI positions",
  // R3 recheck N2: the standing chat exits cannot be checked. Chat exits are off in this version, so these are not expected (spec 5.4).
  chat_exits_locked: "a sell asked in the chat was not carried out",
  chat_exits_unverified: "a sell asked in the chat was not carried out",
  // D-20261203-16 (B1): a head that asks for the owner's approval before a trade holds its signals before any model call.
  approval_before_trade: "your strategy asks for your approval before each trade, so this new token from your sources is held as approval before trade, without an AI check",
} as const);
type ReasonCode = keyof typeof REASON_TEXT;
/** Holds that are a routine "no buy" for this token (its own facts or rules); every other hold is the owner's or the agent's state. */
const ROUTINE_HOLDS: ReadonlySet<string> = new Set(["entry_rule_failed", "entry_facts_missing", "entry_signals_missing", "token_cooldown",
  "signal_stale", "signal_future"]);
function reasonText(reason: string | null | undefined): string {
  return typeof reason === "string" && Object.hasOwn(REASON_TEXT, reason) ? REASON_TEXT[reason as ReasonCode] : word(reason);
}

/** 0.13.0 U4 (UX spec 5.2): the outcome classes of a checked token that was not bought (a display grouping; the codes do not change). */
export const COCKPIT_OUTCOME_CLASS_TEXT = Object.freeze({
  strategy: "did not match your strategy", research: "not researched (Balchemy research limit or delay)", stale: "too old or seen before",
  ai_no: "your AI model said no", setup: "held by your setup",
  // 0.13.0 U5: a check that failed for any other reason (the first of each reason within an hour still gets its own line).
  failed: "the check could not finish",
} as const);
export type CockpitOutcomeClass = keyof typeof COCKPIT_OUTCOME_CLASS_TEXT;
/** A-27: every code of REASON_TEXT in exactly one class (the compiler checks the record is complete). `setup`: a hold about the owner's own
 * setup (spec 5.4), shown once as a notice and counted. */
export const COCKPIT_REASON_CLASS: Readonly<Record<ReasonCode, CockpitOutcomeClass>> = Object.freeze({
  entry_rule_failed: "strategy", entry_facts_missing: "strategy", entry_signals_missing: "strategy", strategy_facts_missing: "strategy", condition_unseen: "strategy",
  evidence_missing: "research", evidence_unresolved: "research", evidence_held: "research", evidence_mismatch: "research", launchpad_unavailable: "research",
  source_stale: "research", research_unavailable: "research",
  signal_stale: "stale", signal_future: "stale", token_cooldown: "stale",
  rules_missing: "setup", rules_held: "setup", rules_invalid: "setup", rules_changed: "setup", runtime_disallowed: "setup", runtime_changed: "setup",
  model_locked: "setup", model_budget_exhausted: "setup", daily_call_limit: "setup", sizing_policy_changed: "setup", spend_limits_changed: "setup",
  size_unquoted: "setup", native_cap_exceeded: "setup", daily_loss_stop: "setup", review_capacity: "setup", reviews_unavailable: "setup",
  review_budget_reserved: "setup", chat_exits_locked: "setup", chat_exits_unverified: "setup", approval_before_trade: "setup",
});
/** U4 (spec 5.4): the one notice of a setup hold the owner can act on (shown when it begins, not again within an hour). A code without a
 * notice (a change during one check) is only counted. */
const SETUP_NOTICE: Readonly<Partial<Record<ReasonCode, string>>> = Object.freeze({
  model_budget_exhausted: `The signal share of today's AI budget is used; ${PRIVATE_CHAT_KEEP_BPS / 100}% is kept for your chat. No AI checks of new tokens `
    + "until 00:00 UTC. Stop-loss and take-profit keep running. Raise it: /budget.",
  daily_call_limit: "Today's AI call limit is reached. No AI checks of new tokens until 00:00 UTC. Stop-loss and take-profit keep running.",
  review_budget_reserved: "The rest of today's AI budget is kept for your AI model's checks on positions and sell parts of your strategy, so new tokens "
    + "are not judged until 00:00 UTC.",
  model_locked: "Your AI model is locked. Press Ctrl+E to unlock it.",
  daily_loss_stop: "Daily loss stop reached. No buys until 00:00 UTC. Sells keep running.",
  review_capacity: "New AI buys are waiting: your positions need their AI checks first.",
  reviews_unavailable: "New AI buys are waiting: your positions need their AI checks first.",
  runtime_disallowed: "The agent may not trade right now, so new tokens are held. /status shows its state.",
  rules_missing: `Your strategy is not active: ${REASON_TEXT.rules_missing}. Open it: /strategy.`,
  rules_held: `Your strategy is not active: ${REASON_TEXT.rules_held}. Open it: /strategy.`,
  rules_invalid: `Your strategy is not active: ${REASON_TEXT.rules_invalid}. Open it: /strategy.`,
  native_cap_exceeded: "A buy your strategy asks for is above your Max per buy, so it is held, never lowered. Change it: /limits or /strategy.",
  spend_limits_changed: "Your limits changed while tokens were checked, so those were held. /limits shows them.",
  sizing_policy_changed: "Your buy size changed while tokens were checked, so those were held. /status shows it.",
  size_unquoted: `New tokens are held: ${REASON_TEXT.size_unquoted}. Change it: /strategy.`,
  chat_exits_locked: "A sell asked in the chat was not carried out.",
  chat_exits_unverified: "A sell asked in the chat was not carried out.",
  // D-20261204-03 (option B): only written while both one-off buy switches are on; the sentence about approved buys is shown only then.
  // Conformance review 7: the feed does not know the mode, so the words hold for both (a Rules-only head takes no one-off buy, and its
  // signals are held too); the way out is the card that turns approval off, which Ctrl+E opens while approval applies (cockpit-cards.ts
  // nextStepCard approval_off), not /strategy: a later rule edit returns approval to "asks first" (setup-steps.ts firstSetupOpen).
  approval_before_trade: "Your strategy asks for your approval before each trade, so new tokens are held as approval before trade, without an AI check."
    + (PRIVATE_ADHOC_APPROVAL_HEADS ? " In AI mode only the one-off buys you approve on their row in the chat trade, with their exits." : "")
    + " To let the agent buy by itself, press Ctrl+E for the card that allows automatic trading within your limits.",
});
/** U4 (spec 5.4): the closing line of a hold raised before the model call, written when a later check used the AI model again (which proves
 * the hold ended). The review holds may hold a buy the model already chose, so a later check proves nothing for them: no closing line. */
const SETUP_CLOSING: Readonly<Partial<Record<ReasonCode, string>>> = Object.freeze({
  model_budget_exhausted: "AI checks resumed.", daily_call_limit: "AI checks resumed.", review_budget_reserved: "AI checks of new tokens resumed.",
  model_locked: "AI model unlocked. AI checks resumed.",
  // Conformance review 7: an approval head holds every signal before the model call, so a later AI check proves approval no longer applies.
  approval_before_trade: "Your strategy no longer asks before each trade. AI checks resumed.",
});
/** U4: a finished decision that is counted, not narrated: its class (undefined: it gets its own line, spec 5.3). */
export function cockpitOutcomeClass(item: PrivateSignalSummary): CockpitOutcomeClass | undefined {
  if (item.state === "held") return typeof item.reason === "string" && Object.hasOwn(COCKPIT_REASON_CLASS, item.reason) ? COCKPIT_REASON_CLASS[item.reason as ReasonCode] : "setup";
  // U5: every other failure is counted too, so one failing reason cannot write a line per token; its first line is shown (per reason).
  if (item.state === "failed") return item.reason === "research_unavailable" ? "research" : "failed";
  if (item.state !== "completed" || item.action === "buy" || item.action === "sell") return undefined;
  return item.judgment !== undefined ? "ai_no" : "strategy";
}
/** A launchpad name from the runner's catalog readback (letters, digits, spaces, dots and hyphens only), else a generic word. */
function sourceText(item: PrivateSignalSummary, names?: ReadonlyMap<string, string>): string {
  if (item.platform === "telegram") return "Telegram";
  if (item.platform === "discord") return "Discord";
  const name = names?.get(item.sourceId);
  return name && /^[A-Za-z0-9][A-Za-z0-9 .-]{0,31}$/.test(name) ? name : "a launchpad";
}

/** The decision's execution outcome; the owner's max positions is named in plain words ("max 3 positions reached"), as is a refusal by
 * the owner's typed rules at the build or just before the signature (follow-up I2: build:local:rule_*, submit:rule_*) and (3a-2) by the
 * owner's per-buy or daily limit at the reservation. */
function outcomeText(outcome: NonNullable<PrivateSignalSummary["executionOutcome"]>): string {
  const limit = /^max_positions:([1-9][0-9]{0,3})$/.exec(outcome.reason ?? "");
  if (limit) return ` Not bought: max ${limit[1]} positions reached.`;
  // Stage K (plan 12.2): the owner's most in open trades or daily loss stop (entry gate or sign time; nothing was reserved or signed).
  const kernel = outcome.state === "refused" ? privateKernelReasonText(outcome.reason) : null;
  if (kernel) return ` ${kernel}`;
  // Only a refusal (nothing reserved) is narrated as "Not bought"; a held outcome keeps saying held (its spend may still be reserved).
  const rule = outcome.state === "refused" ? privateEntryRuleReasonText(outcome.reason) : null;
  if (rule) return ` ${rule}`;
  // Delivery 3a-2: the spend ledger's refusal at the reservation (build:local:<code>, nothing reserved or sent) names the limit; never lowered.
  const cap = outcome.state === "refused" ? /^build:local:(daily_cap_exceeded|per_trade_cap_exceeded)$/.exec(outcome.reason ?? "")?.[1] : undefined;
  if (cap === "daily_cap_exceeded") return " Not bought: today's limit has too little left for this buy.";
  if (cap === "per_trade_cap_exceeded") return " Not bought: above your Max per buy.";
  return ` Trade: ${word(outcome.trade ?? outcome.state)}.`;
}
/** The size a quoted share or multiple of the per-buy amount is named by, in words ("50% of", "twice", "three times"): a multiple is never printed as "200%". */
function sizeWords(sizeBps: number | undefined): string {
  if (sizeBps === 20000) return "twice your buy size";
  if (sizeBps === 30000) return "three times your buy size";
  if (typeof sizeBps === "number" && Number.isSafeInteger(sizeBps) && sizeBps > 10000) return "a multiple of your buy size";
  return typeof sizeBps === "number" && Number.isSafeInteger(sizeBps) ? `${sizeBps / 100}% of your buy size` : "a share of your buy size";
}
/** Review R1 I5: a confirmed reading's size in the readings' fixed words, shown as "half your buy size". */
function readingSizeWords(sizeBps: number | undefined): string {
  // U5 (glossary 8): the runner's fixed words say "per-buy amount"; the feed shows them as "buy size" (the runner constant is unchanged).
  return typeof sizeBps === "number" && Object.hasOwn(PRIVATE_READING_SIZE_TEXT, sizeBps)
    ? PRIVATE_READING_SIZE_TEXT[sizeBps as keyof typeof PRIVATE_READING_SIZE_TEXT].replace(/per-buy amount/g, "buy size") : sizeWords(sizeBps);
}
/** Delivery 3a-1: a completed decision v2 (AI judgment mode). The size follows the owner's strategy (code-derived `size`); the
 * reason is the AI's own words, sanitised again and labelled as not checked. Without the execution switch (`judgment.executing` absent) it is
 * watch only: nothing was bought, so it is never "decided to buy" and its mark is `check`. Delivery 3a-2 (T5c): an executing plan says no
 * "watch only" and names the execution outcome of a buy (outcomeText); a buy the plan held above the most per buy names that limit
 * (`planReason`); a buy held because its size quote is not in the strategy, or above the most per buy, is `held`. A multiple is named in words
 * ("twice your per-buy amount"). A hold or skip folds into the rolling summary under a code-built reason (never the AI's). */
function narrateJudgment(item: PrivateSignalSummary & { judgment: NonNullable<PrivateSignalSummary["judgment"]> }, asset: string, source: string): CockpitFeedLine {
  const reason = privateDecisionDisplayText(item.judgment.reason);
  const quote = typeof item.judgment.sizeQuote === "string" ? privateDecisionDisplayText(item.judgment.sizeQuote) : "";
  const size = item.judgment.size;
  const executing = item.judgment.executing === true;
  const watch = executing ? "" : " · watch only";
  const held = item.action === "buy" && (size === "unquoted" || item.judgment.planReason === "native_cap_exceeded");
  // Item 7 (D-20261205-05 (1)): the owner's AI model judges inside the program's limits; it never "decides" on its own.
  const decided = item.action !== "buy" ? `AI: no buy (${item.action === "hold" ? "your AI model judged it a hold" : "your AI model judged it a skip"})${watch}`
    : size === "unquoted" ? `AI: no buy (${REASON_TEXT.size_unquoted})${watch}, nothing bought`
      : item.judgment.planReason === "native_cap_exceeded" ? `AI: no buy (${REASON_TEXT.native_cap_exceeded})${watch}, nothing bought`
        : size === "rule" ? `AI: buy the amount your strategy sets${watch ? `${watch}, nothing bought` : ""}`
          // Review R1 I5: a decision v3 sized by the owner's confirmed reading (code applied it; the AI never sized), named in fixed words.
          : size === "reading" ? `AI: buy ${readingSizeWords(item.judgment.sizeBps)}, per your confirmed reading${item.judgment.sizeWhen === "condition"
            ? " (the AI judged its condition holds)" : ""}${watch ? `${watch}, nothing bought` : ""}`
          : size === "share" && quote ? `AI: buy ${sizeWords(item.judgment.sizeBps)}, per your strategy: '${quote}'${watch ? `${watch}, nothing bought` : ""}`
            : size === "per_buy" ? `AI: buy at your buy size${watch ? `${watch}, nothing bought` : ""}` : `AI: buy${watch ? `${watch}, nothing bought` : ""}`;
  // Only an executing buy that the plan did not hold has an execution outcome to name.
  const outcome = executing && item.action === "buy" && !held && item.executionOutcome ? outcomeText(item.executionOutcome) : "";
  const text = `Checked ${asset} from ${source}: ${decided}.${outcome} The AI's reason (not checked): "${reason || "none given"}"`;
  const maxPositions = outcome !== "" && /^max_positions:/.test(item.executionOutcome?.reason ?? "");
  const idTail = executing && item.action === "buy" && !held ? `:${item.executionOutcome?.trade ?? item.executionOutcome?.state ?? ""}` : "";
  return { id: `decision:${item.jobId}:${item.state}:judgment${idTail}`, text, mark: held || maxPositions ? "held" : "check",
    ...(item.action !== "buy" ? { noBuy: "your AI model judged it no buy" } : {}) };
}
/** Only finished decisions are narrated; a running one is not news yet. */
export function narrateDecision(item: PrivateSignalSummary, names?: ReadonlyMap<string, string>): CockpitFeedLine | undefined {
  if (item.state !== "completed" && item.state !== "held" && item.state !== "failed") return undefined;
  const source = sourceText(item, names);
  const asset = short(item.assetId);
  const judgment = item.judgment;
  if (item.state === "completed" && judgment !== undefined) return narrateJudgment({ ...item, judgment }, asset, source);
  const text = item.state === "completed"
    ? `Checked ${asset} from ${source}: ${item.action === "buy" ? "decided to buy" : item.action === "sell" ? "decided to sell"
      : item.action === "hold" ? "no buy (the agent decided to hold)" : "no buy (the agent skipped it)"}.`
      + (item.executionOutcome ? outcomeText(item.executionOutcome) : "")
    : item.state === "held" ? `Checked ${asset} from ${source}: no buy (${reasonText(item.reason)}).`
      : `Could not finish checking ${asset} from ${source} (${reasonText(item.reason)}).`;
  const held = item.state === "completed" && /^max_positions:/.test(item.executionOutcome?.reason ?? "");
  // 0.13.0 (D-20261205-01 (2)): research that did not run or finish is a routine "no buy" for this token, folded into the summary line
  // (/checks still lists each one); a research budget block is shown once as its own status line (researchStatusLine).
  const researchFold = (item.state === "failed" && item.reason === "research_unavailable") || (item.state === "held" && item.reason === "evidence_unresolved");
  const mark: CockpitRecordMark = researchFold ? "check" : item.state === "failed" ? "failed"
    : item.state === "held" ? (typeof item.reason === "string" && ROUTINE_HOLDS.has(item.reason) ? "check" : "held")
      : held ? "held" : "check";
  // Cockpit UX S5 A: a routine "checked, no buy" line carries its plain reason, so the feed folds it into one rolling summary line.
  const noBuy = mark === "check" ? item.state === "held" || item.state === "failed" ? reasonText(item.reason)
    : item.action === "hold" ? "the agent decided to hold" : item.action !== "buy" && item.action !== "sell" ? "the agent skipped it" : undefined : undefined;
  return { id: `decision:${item.jobId}:${item.state}:${item.executionOutcome?.trade ?? item.executionOutcome?.state ?? ""}`, text, mark,
    ...(noBuy !== undefined && !item.executionOutcome ? { noBuy } : {}) };
}
/** 0.13.0: the one status line while Balchemy's research budget blocks launchpad signals (code-built from the daemon's in-memory status). */
export function researchStatusLine(status: PrivateBrainEngineStatus["research"] | undefined): CockpitFeedLine | undefined {
  if (!status || status.state !== "budget_blocked" || status.until === null) return undefined;
  const clock = (ms: number): string => `${new Date(ms).toISOString().slice(11, 16)} UTC`;
  const since = status.since ?? status.until;
  return { id: `research:${since}`, mark: "held", update: true,
    text: `Research limit reached (Balchemy's research budget for your account). ${status.skipped} token${status.skipped === 1 ? "" : "s"} skipped `
      + `since ${clock(since)}; research resumes about ${clock(status.until)}. Your rules and limits are unchanged.` };
}
/** How many routine check lines /checks keeps (the newest). */
export const COCKPIT_CHECKS_KEPT = 100;
/** U4 (spec 5.2): the watch window, the shortest gap between two watch lines of one source, the update spacing, and the notice repeat gap. */
export const COCKPIT_WATCH_WINDOW_MS = 10 * 60_000;
export const COCKPIT_WATCH_UPDATE_MS = 15_000;
export const COCKPIT_NOTICE_REPEAT_MS = 60 * 60_000;

/** A feed time, in UTC like the research status line (the feed never guesses the local zone). */
function clockText(ms: number): string { return `${new Date(ms).toISOString().slice(11, 16)} UTC`; }
/** The most common class (a tie keeps the first seen), or undefined when nothing was counted. */
function mostCommon(classes: ReadonlyMap<CockpitOutcomeClass, number>): CockpitOutcomeClass | undefined {
  let top: CockpitOutcomeClass | undefined; let most = 0;
  for (const [cls, seen] of classes) if (seen > most) { most = seen; top = cls; }
  return top;
}
function reasonPart(top: CockpitOutcomeClass | undefined): string {
  if (!top) return "";
  // Spec 5.5: the research limit is named when it is the most common reason.
  return ` · most common reason: ${top === "research" ? "not researched (Balchemy researches about 30 tokens an hour)" : COCKPIT_OUTCOME_CLASS_TEXT[top]}`;
}
/** U4 (spec 5.2): the open watch line of one source: `pump.fun · last 10 min: 63 checked · 0 bought · most common reason: …` (`since HH:MM:`
 * until the cockpit has watched for 10 minutes); `first` adds the /checks pointer once per session. */
export function watchLineText(name: string, window: string, checked: number, bought: number, top: CockpitOutcomeClass | undefined, first: boolean): string {
  if (checked === 0 && bought === 0) return `${name} · ${window}: no new tokens`;
  return `${name} · ${window}: ${checked} checked · ${bought} bought${reasonPart(top)}${first ? " · /checks lists each token" : ""}`;
}
/** U5 (spec 5.6): an open watch line that does not fit one row of `room` columns is shortened in this order: the /checks pointer, then the
 * most common reason, then the shortest form `pump.fun · 10 min: 63 checked · 0 bought`. Counts and times are never cut; a line that still
 * does not fit wraps as any other. A closed line can only lose its reason (it has no pointer and keeps its times); other text is unchanged. */
export function watchLineFit(text: string, room: number, width: (text: string) => number): string {
  if (width(text) <= room) return text;
  const pointer = text.replace(/ · \/checks lists each token$/, "");
  if (width(pointer) <= room) return pointer;
  const reason = pointer.replace(/ · most common reason: .*$/, "");
  if (width(reason) <= room) return reason;
  return reason.replace(/ · (?:last 10 min|since \d{2}:\d{2} UTC): /, " · 10 min: ");
}
/** U4 (spec 5.2): the closed form a watch line keeps as history once another line follows it. */
export function watchClosedText(name: string, start: number, end: number, checked: number, bought: number, top: CockpitOutcomeClass | undefined): string {
  return `${clockText(start).slice(0, 5)}–${clockText(end)} · ${name}: ${checked} checked · ${bought} bought${reasonPart(top)}`;
}

/** The record mark of a trade state: only `completed` is a confirmed outcome; `closed_by_owner` is evidence of nothing (unknown). */
const TRADE_MARK: Readonly<Record<PrivateSubmissionState, CockpitRecordMark>> = Object.freeze({
  signed: "submit", submitted_known: "submit", submitted_unknown: "submit", facts_pending: "unknown", disputed: "unknown",
  completed: "done", failed_onchain: "failed", expired_not_landed: "failed", closed_by_owner: "unknown",
});
function tradeMark(state: string): CockpitRecordMark {
  return Object.hasOwn(TRADE_MARK, state) ? TRADE_MARK[state as PrivateSubmissionState] : "unknown";
}

/** A trade state change. A completed sell is narrated by its position (trigger and result), not here. */
export function narrateTrade(view: PrivateSubmissionView): CockpitFeedLine | undefined {
  const state = word(view.state);
  let text: string;
  if (view.direction === "buy") {
    let sol = "? SOL";
    try { sol = privateLamportsToSol(view.grossInLamports); } catch { sol = "? SOL"; }
    text = view.state === "completed" ? `Bought ${short(view.outputMint)} for ${sol}.` : `Buy of ${short(view.outputMint)} for ${sol}: ${state}.`;
  } else {
    if (view.state === "completed") return undefined;
    text = `Sell of ${short(view.inputMint)}: ${state}.`;
  }
  // No command name here (A1): the hold is named; reviewing it is outside the cockpit for now.
  if (view.securityHold) text += " Held for your review; nothing more is sent for it.";
  return { id: `trade:${view.attemptKey}:${view.state}`, text, mark: view.securityHold ? "held" : tradeMark(view.state) };
}

const TRIGGER_TEXT: Readonly<Record<string, string>> = Object.freeze({ stop_loss: "Stop-loss", take_profit: "Take-profit", trailing_stop: "Trailing stop" });
/** One exit sale between two reads of a position: its trigger (remembered while it was pending) and the realized result of the sold part. */
export function narrateExit(before: PrivatePositionView, after: PrivatePositionView, trigger: string | undefined): CockpitFeedLine | undefined {
  if (after.positionId !== before.positionId || after.exits <= before.exits) return undefined;
  const sold = BigInt(before.remainingUnits) - BigInt(after.remainingUnits);
  const label = trigger && Object.hasOwn(TRIGGER_TEXT, trigger) ? TRIGGER_TEXT[trigger]! : "An exit";
  const token = short(after.tokenMint);
  let result: string;
  let mark: CockpitRecordMark = "unknown";
  if (sold <= 0n) result = "nothing was sold";
  else if (!after.proceedsComplete) result = "the result is still being confirmed";
  else {
    mark = "done";
    const original = BigInt(after.originalUnits);
    const cost = original > 0n ? BigInt(after.costLamports) * sold / original : 0n;
    result = formatSignedSol(BigInt(after.proceedsLamports) - BigInt(before.proceedsLamports) - cost);
  }
  return { id: `exit:${after.positionId}:${after.exits}`, text: `${label} sold ${token}${after.state === "closed" ? "" : " (part)"}: ${result}.`, mark };
}

export interface CockpitFeedReaders {
  decisions(): Promise<readonly PrivateSignalSummary[]>;
  trades(): Promise<readonly PrivateSubmissionView[]>;
  /** K5b: open and recently closed positions, for exit narration (optional: without it, exits are narrated by their trade line only). */
  positions?(): Promise<readonly PrivatePositionView[]>;
  /** K5b: launchpad id to name, from the runner's catalog readback. */
  sources?(): Promise<ReadonlyMap<string, string> | undefined>;
  /** K5b: the trade journal's total count (the readback holds only the newest attempts). */
  tradeTotal?(): number | undefined;
  /** 0.13.0: the daemon's research status (undefined when it cannot be read). */
  research?(): Promise<PrivateBrainEngineStatus["research"] | undefined>;
  /** U4: the clock (tests); Date.now otherwise. */
  now?(): number;
}
/** `checks()` (S5 A): the routine check lines counted in the watch lines, newest last (at most COCKPIT_CHECKS_KEPT). `sources()` (U4): the
 * per-source counts of the last 10 minutes. `(tail)`: the id of the conversation's last row when it is a feed row, else null (unknown:
 * undefined); a watch line that is no longer the last row is closed. */
export type CockpitFeed = ((tail?: string | null) => Promise<CockpitFeedLine[]>) & { counters(): CockpitCounters | undefined; checks(): readonly string[];
  sources(): CockpitSourceCount[]; holds(): string[] };

interface WatchState {
  name: string;
  ring: Array<{ at: number; cls?: CockpitOutcomeClass; bought?: true }>;
  line?: { id: string; start: number; checked: number; bought: number; classes: Map<CockpitOutcomeClass, number>;
    /** What the row shows now (the closed form uses only what was shown). */
    shown?: { end: number; checked: number; bought: number; top: CockpitOutcomeClass | undefined }; emittedAt: number; text: string };
  closedAt?: number;
  /** A buy happened since the last line closed: the next check may start a new line at once. */
  afterBuy: boolean;
}

/** New lines since the cockpit opened. The first read only takes a baseline, so old history is not replayed.
 * U4 (UX spec 5): a token that was checked and not bought never gets its own line; it is counted per source in one rolling watch line (its
 * own 10-minute counter, updated at most every 15 seconds while it is the last row, closed as history when anything follows it; a new one
 * starts no sooner than 10 minutes later unless a buy happened: at most 6 per source per hour plus one per buy). A hold about the owner's own
 * setup is one notice when it begins (not again within an hour) and, for a model hold, one closing line when a check used the model again.
 * Buys, sells, exits and AI buy decisions keep their own lines; a failed check keeps its own line once per reason an hour (U5), then is counted. */
export function createCockpitFeed(read: CockpitFeedReaders): CockpitFeed {
  const clock = read.now ?? Date.now;
  const started = clock();
  const seen = new Set<string>();
  let baseline = false;
  let counters: CockpitCounters | undefined;
  const checks: string[] = [];
  const watches = new Map<string, WatchState>();
  let firstWatch = true;
  let firstId = "";
  let seq = 0;
  const notices = new Map<string, number>();
  const activeHolds = new Set<ReasonCode>();
  /** U5: when each lasting hold was last seen (a hold not seen again within the watch window leaves the pane's Notices). */
  const holdSeen = new Map<ReasonCode, number>();
  const positions = new Map<string, { view: PrivatePositionView; trigger?: string }>();
  let names: ReadonlyMap<string, string> | undefined;
  let sourcesReadAt: number | undefined;
  let lastGoodRead = started;
  let researchShown = "";
  let researchId = "";
  const windowText = (now: number): string => (now - started >= COCKPIT_WATCH_WINDOW_MS ? "last 10 min" : `since ${clockText(started)}`);
  const prune = (watch: WatchState, now: number): void => { while (watch.ring.length && now - watch.ring[0]!.at > COCKPIT_WATCH_WINDOW_MS) watch.ring.shift(); };
  const ringCounts = (watch: WatchState): { checked: number; bought: number; top: CockpitOutcomeClass | undefined } => {
    const classes = new Map<CockpitOutcomeClass, number>(); let bought = 0;
    for (const item of watch.ring) { if (item.bought) bought += 1; else if (item.cls) classes.set(item.cls, (classes.get(item.cls) ?? 0) + 1); }
    let checked = 0; for (const value of classes.values()) checked += value;
    return { checked, bought, top: mostCommon(classes) };
  };
  const put = (lines: CockpitFeedLine[], line: CockpitFeedLine): void => {
    const at = line.update ? lines.findIndex((item) => item.id === line.id) : -1;
    if (at >= 0) lines[at] = line; else lines.push(line);
  };
  /** Closes every open watch line (its closed form, from what it showed) before another line is written. */
  const closeAll = (lines: CockpitFeedLine[], now: number): void => {
    for (const watch of watches.values()) {
      const line = watch.line;
      if (!line) continue;
      watch.line = undefined; watch.closedAt = now; watch.afterBuy = false;
      // What the row showed; a line opened in this same read (not shown yet) closes with its own counts.
      const shown = line.shown ?? { end: now, checked: line.checked, bought: line.bought, top: mostCommon(line.classes) };
      put(lines, { id: line.id, mark: "check", update: true, text: watchClosedText(watch.name, line.start, shown.end, shown.checked, shown.bought, shown.top) });
    }
  };
  const emitWatch = (lines: CockpitFeedLine[], watch: WatchState, now: number, force: boolean): void => {
    const line = watch.line;
    if (!line) return;
    prune(watch, now);
    const counts = ringCounts(watch);
    const text = watchLineText(watch.name, windowText(now), counts.checked, counts.bought, counts.top, line.id === firstId);
    if (text === line.text || (!force && now - line.emittedAt < COCKPIT_WATCH_UPDATE_MS)) return;
    line.text = text; line.emittedAt = now;
    line.shown = { end: now, checked: line.checked, bought: line.bought, top: mostCommon(line.classes) };
    put(lines, { id: line.id, text, mark: "check", update: true });
  };
  const feed = async (tail?: string | null): Promise<CockpitFeedLine[]> => {
    const lines: CockpitFeedLine[] = [];
    const now = clock();
    let ok = true;
    // The catalog is read once, and again (at most once a minute) while a launchpad's name is missing; until it lands a launchpad is named generically.
    const missing = (item: PrivateSignalSummary): boolean => item.platform !== "telegram" && item.platform !== "discord" && !names?.has(item.sourceId);
    const readNames = (): void => { if (!read.sources) return; sourcesReadAt = now; void read.sources().then((value) => { if (value) names = value; }, () => undefined); };
    if (sourcesReadAt === undefined) readNames();
    const decisions = await read.decisions().catch(() => { ok = false; return [] as readonly PrivateSignalSummary[]; });
    const trades = await read.trades().catch(() => { ok = false; return [] as readonly PrivateSubmissionView[]; });
    const views = read.positions ? await read.positions().catch(() => undefined) : undefined;
    if (ok) {
      lastGoodRead = now;
      counters = { signals: decisions.reduce((max, item) => Math.max(max, item.ordinal), 0),
        decisions: decisions.filter((item) => item.state === "completed" || item.state === "held" || item.state === "failed").length,
        trades: read.tradeTotal?.() ?? trades.length };
      if (sourcesReadAt !== undefined && now - sourcesReadAt >= 60_000 && decisions.some(missing)) readNames();
    }
    // The baseline is taken only from a complete read, so a failed first read never makes the next one replay history.
    if (!ok && !baseline) return lines;
    // A watch line that is no longer the conversation's last row is closed (as history) before anything new is written.
    // Several sources' watch lines may follow each other; any other row after them closes them all.
    if (tail !== undefined && ![...watches.values()].some((watch) => watch.line !== undefined && watch.line.id === tail)) closeAll(lines, now);
    if (!ok) {
      // Spec 5.2 (A-30): unknown is never shown as 0.
      for (const watch of watches.values()) {
        if (!watch.line) continue;
        const text = `${watch.name} · no reading since ${clockText(lastGoodRead)} (the runner's records could not be read)`;
        if (text !== watch.line.text) { watch.line.text = text; put(lines, { id: watch.line.id, text, mark: "check", update: true }); }
      }
      return lines;
    }
    const exits: CockpitFeedLine[] = [];
    for (const view of views ?? []) {
      const known = positions.get(view.positionId);
      const line = known ? narrateExit(known.view, view, known.trigger) : undefined;
      if (line) exits.push(line);
      // The trigger is remembered only until its sale is narrated, so a later exit never borrows an older trigger.
      const trigger = view.pendingExit ? view.pendingExit.trigger : line ? undefined : known?.trigger;
      positions.set(view.positionId, { view, ...(trigger ? { trigger } : {}) });
    }
    const own = (line: CockpitFeedLine): void => { closeAll(lines, now); lines.push(line); };
    for (const item of [...decisions].reverse()) {
      const line = narrateDecision(item, names);
      if (!line || seen.has(line.id)) continue;
      seen.add(line.id);
      if (!baseline) continue;
      const reason = typeof item.reason === "string" && Object.hasOwn(COCKPIT_REASON_CLASS, item.reason) ? item.reason as ReasonCode : undefined;
      // A check that used the AI model again ends the model holds (one closing line each).
      if (item.state === "completed" && item.judgment !== undefined) {
        for (const code of [...activeHolds]) {
          const closing = SETUP_CLOSING[code];
          if (!closing) continue;
          activeHolds.delete(code); own({ id: `hold-end:${code}:${line.id}`, text: closing, mark: "done" });
        }
      }
      const cls = cockpitOutcomeClass(item);
      const key = `${item.platform}:${item.sourceId}`;
      let watch = watches.get(key);
      if (!watch) { watch = { name: sourceText(item, names), ring: [], afterBuy: false }; watches.set(key, watch); }
      if (watch.name === "a launchpad") watch.name = sourceText(item, names);
      if (cls === undefined) {
        own(line);
        // A buy lets this source's next watch line start at once (after the line the buy closed).
        if (item.state === "completed" && item.action === "buy") { watch.ring.push({ at: now, bought: true }); watch.afterBuy = true; }
        continue;
      }
      checks.push(line.text); if (checks.length > COCKPIT_CHECKS_KEPT) checks.shift();
      watch.ring.push({ at: now, cls });
      // U5 (per-reason dedupe): a failed check of a reason not shown within the hour keeps its own line (mark failed); the rest are counted.
      if (cls === "failed") {
        const key = `failed:${typeof item.reason === "string" && /^[a-z0-9_:]{1,64}$/.test(item.reason) ? item.reason : "unknown"}`;
        const last = notices.get(key);
        if (last === undefined || now - last >= COCKPIT_NOTICE_REPEAT_MS) {
          notices.set(key, now);
          own({ ...line, text: `${line.text} Other checks that fail this way are counted in the watch line.` });
          continue;
        }
      }
      // Spec 5.4: a setup hold the owner can act on is one notice when it begins, not again within an hour.
      const notice = cls === "setup" && reason ? SETUP_NOTICE[reason] : undefined;
      if (notice && reason) {
        const last = notices.get(reason);
        if (!activeHolds.has(reason) && (last === undefined || now - last >= COCKPIT_NOTICE_REPEAT_MS)) {
          notices.set(reason, now); own({ id: `hold:${reason}:${line.id}`, text: notice, mark: "held" });
        }
        // Only a hold with a closing line stays active (no repeat while it lasts); the others may repeat after an hour.
        if (SETUP_CLOSING[reason]) { activeHolds.add(reason); holdSeen.set(reason, now); }
      }
      if (!watch.line) {
        const allowed = watch.closedAt === undefined || watch.afterBuy || now - watch.closedAt >= COCKPIT_WATCH_WINDOW_MS;
        if (!allowed) continue;
        const id = `watch:${key}:${seq += 1}`;
        if (firstWatch) { firstWatch = false; firstId = id; }
        watch.line = { id, start: now, checked: 0, bought: 0, classes: new Map(), emittedAt: 0, text: "" };
      }
      watch.line.checked += 1; watch.line.classes.set(cls, (watch.line.classes.get(cls) ?? 0) + 1);
    }
    for (const line of [...[...trades].reverse().map(narrateTrade), ...exits]) {
      if (!line || seen.has(line.id)) continue;
      seen.add(line.id);
      if (baseline) own(line);
    }
    // 0.13.0: the research budget status, shown again only when its text changes.
    const research = researchStatusLine(read.research ? await read.research().catch(() => undefined) : undefined);
    // A new block is its own line (it closes the watch lines); a changed count updates that line in place.
    if (research && baseline && research.text !== researchShown) { if (research.id === researchId) put(lines, research); else own(research); }
    researchShown = research?.text ?? ""; researchId = research?.id ?? "";
    // The open watch lines: a new one at once, an open one at most every 15 seconds (only while it is the last row).
    if (baseline) for (const watch of watches.values()) if (watch.line) emitWatch(lines, watch, now, watch.line.emittedAt === 0);
    baseline = true;
    return lines;
  };
  const sources = (): CockpitSourceCount[] => {
    const now = clock();
    return [...watches.values()].map((watch) => { prune(watch, now); const counts = ringCounts(watch);
      return { name: watch.name, checked: counts.checked, bought: counts.bought, readable: now - lastGoodRead < 60_000 }; });
  };
  // U5 (spec 5.4, 7.2): the setup holds that last (the ones with a closing line), for the pane's Notices while they last: a hold leaves when
  // a later AI check ends it, or when no check was held by it within the watch window (it is then not known to last).
  const holds = (): string[] => { const now = clock();
    return [...activeHolds].filter((code) => now - (holdSeen.get(code) ?? 0) <= COCKPIT_WATCH_WINDOW_MS).map((code) => SETUP_NOTICE[code])
      .filter((text): text is string => text !== undefined); };
  return Object.assign(feed, { counters: () => counters, checks: (): readonly string[] => [...checks], sources, holds });
}
