/** The agent narrates its work in the cockpit chat: each new decision, each trade state change and each exit sale becomes one plain
 * English line. The lines are built by code from the runner's own read-only journals (never model text), so a token name or a signal
 * cannot write into them; asset IDs are shortened, launchpad names come only from the runner's catalog readback, and only closed
 * state words are shown. Reading changes nothing.
 * K5b: a held decision names its reason in plain words. The signal summary carries closed reason codes only, not the measured values
 * (such as a holder share against the limit), so the values themselves are not shown. An exit sale names its trigger (seen while the
 * exit was pending) and its realized result in SOL.
 * A1: every line carries its record mark (KOKPIT-SPEC §3), chosen from the closed state and reason codes, never from text:
 * `check` a routine check that bought nothing, `submit` sent with the outcome not known yet, `done` a confirmed buy or sale only,
 * `held` held, paused or waiting for the owner, `failed` failed or blocked, `unknown` an outcome being reconciled or not known.
 * "Submitted" is never `done`. No line names a CLI command.
 * Delivery 3a-1 (AI judgment mode, watch only): the one exception to "never model text" is the AI's own reason of a decision v2, shown
 * sanitised again here, with straight quotes made typographic so it cannot close its quote marks (privateDecisionDisplayText, audit F4),
 * and always labelled "the AI's reason (not checked)"; it never decides a mark, a
 * line id or the rolling summary's reason. Owner correction of 28 Nov 2026: the AI follows the owner's strategy and never chooses a size;
 * the buy size is named from the code-derived `size` (the per-buy amount, a share quoted from the strategy, or the strategy's amount), and
 * a quote is shown only when the plan found it in the saved strategy. */
import type { PrivateSignalSummary } from "../runner/private-signal-protocol.js";
import type { PrivateSubmissionState, PrivateSubmissionView } from "../runner/private-submission-journal.js";
import type { CockpitRecordMark } from "../tui/cockpit/theme.js";
import type { PrivatePositionView } from "../runner/private-position-protocol.js";
import { privateLamportsToSol } from "../runner/private-spend-cap.js";
import { privateEntryRuleReasonText } from "../runner/private-typed-rules.js";
import type { CockpitFeedLine } from "../tui/cockpit/CockpitScreen.js";
import { formatSignedSol, type CockpitCounters } from "./cockpit-panel.js";
import { privateDecisionDisplayText } from "../runner/private-judgment.js";
import { privateKernelReasonText } from "../runner/private-kernel-limits.js";
import { PRIVATE_READING_SIZE_TEXT } from "../runner/private-readings.js";

function short(value: string): string { return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value) ? `${value.slice(0, 4)}…${value.slice(-4)}` : "(token)"; }
function word(value: string | null | undefined): string { return typeof value === "string" && /^[a-z0-9_]{1,64}$/.test(value) ? value.replace(/_/g, " ") : "unknown"; }

/** Plain words for the closed hold and failure codes; any other closed code is shown as its words. */
const REASON_TEXT: Readonly<Record<string, string>> = Object.freeze({
  entry_rule_failed: "it failed one of your entry rules", entry_facts_missing: "facts your entry rules need were missing",
  entry_signals_missing: "your rules need more signals", strategy_facts_missing: "facts your strategy needs were missing",
  rules_missing: "no confirmed rules", rules_held: "your rules are held for review", rules_invalid: "your rules are invalid", rules_changed: "your rules changed",
  runtime_disallowed: "the agent may not trade right now", runtime_changed: "the agent's mode changed", signal_stale: "the signal was too old",
  signal_future: "the signal time was in the future", evidence_missing: "no research evidence", evidence_unresolved: "the research did not finish",
  evidence_held: "the research is held", evidence_mismatch: "the research did not match the signal", model_locked: "the AI model is locked",
  model_budget_exhausted: "today's AI budget is used up", daily_call_limit: "today's AI call limit is reached", token_cooldown: "this token was checked recently",
  launchpad_unavailable: "that launchpad is not selected or not live", source_stale: "the source is out of date", sizing_policy_changed: "the buy size changed",
  spend_limits_changed: "your spend limits changed",
  // Owner correction of 28 Nov 2026 (a plan reason of AI mode, narrated by narrateJudgment).
  size_unquoted: "the AI asked for a different buy size, but the words it quoted are not in your strategy or do not state that size",
  // Delivery 3a-2 (plan v2 reason): the buy is held above the owner's most per buy, never lowered.
  native_cap_exceeded: "the buy your strategy asks for is above your most per buy",
  // Delivery 3 (plan 12.3, 13.3): the hold carries a closed code only, so the topic is named on the strategy card, not here.
  condition_unseen: "your strategy needs data the program cannot see; no buy until you change that part",
  // Stage K (plan 12.2): the brain's hold once the owner's daily loss stop is reached (exits keep running).
  daily_loss_stop: "today's realised losses from sells, after today's earlier realised profits, reached your daily loss stop; no new buys today",
  // Delivery 3b T10: the three review holds of a new AI buy (plan 3.2).
  review_capacity: "AI positions are at what your AI budget can check",
  reviews_unavailable: "AI position checks are not running, so no new AI buy",
  review_budget_reserved: "the rest of today's AI budget is kept for checking your AI positions",
  // R3 recheck N2: the standing chat exits cannot be checked (unlock the trading wallet; or withdraw them all, the recover).
  chat_exits_locked: "your trading wallet is locked, so your chat exits cannot be checked; unlock it",
  chat_exits_unverified: "a stored chat exit failed its check, so no new AI buy until you withdraw all chat exits (balchemy runner chat-exits <agent> withdraw all)",
  // D-20261203-16 (B1): a head that asks for the owner's approval before a trade holds its signals before any model call.
  approval_before_trade: "your strategy asks for your approval before each trade, so this signal waits without an AI call",
});
/** Holds that are a routine "no buy" for this token (its own facts or rules); every other hold is the owner's or the agent's state. */
const ROUTINE_HOLDS: ReadonlySet<string> = new Set(["entry_rule_failed", "entry_facts_missing", "entry_signals_missing", "token_cooldown",
  "signal_stale", "signal_future"]);
function reasonText(reason: string | null | undefined): string {
  return typeof reason === "string" && Object.hasOwn(REASON_TEXT, reason) ? REASON_TEXT[reason]! : word(reason);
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
  if (cap === "per_trade_cap_exceeded") return " Not bought: above your most per buy.";
  return ` Trade: ${word(outcome.trade ?? outcome.state)}.`;
}
/** The size a quoted share or multiple of the per-buy amount is named by, in words ("50% of", "twice", "three times"): a multiple is never printed as "200%". */
function sizeWords(sizeBps: number | undefined): string {
  if (sizeBps === 20000) return "twice your per-buy amount";
  if (sizeBps === 30000) return "three times your per-buy amount";
  if (typeof sizeBps === "number" && Number.isSafeInteger(sizeBps) && sizeBps > 10000) return "a multiple of your per-buy amount";
  return typeof sizeBps === "number" && Number.isSafeInteger(sizeBps) ? `${sizeBps / 100}% of your per-buy amount` : "a share of your per-buy amount";
}
/** Review R1 I5: a confirmed reading's size in the readings' fixed words ("half your per-buy amount"). */
function readingSizeWords(sizeBps: number | undefined): string {
  return typeof sizeBps === "number" && Object.hasOwn(PRIVATE_READING_SIZE_TEXT, sizeBps)
    ? PRIVATE_READING_SIZE_TEXT[sizeBps as keyof typeof PRIVATE_READING_SIZE_TEXT] : sizeWords(sizeBps);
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
  const decided = item.action !== "buy" ? `AI: no buy (${item.action === "hold" ? "the AI decided to hold" : "the AI skipped it"})${watch}`
    : size === "unquoted" ? `AI: no buy (${REASON_TEXT.size_unquoted})${watch}, nothing bought`
      : item.judgment.planReason === "native_cap_exceeded" ? `AI: no buy (${REASON_TEXT.native_cap_exceeded})${watch}, nothing bought`
        : size === "rule" ? `AI: buy the amount your strategy sets${watch ? `${watch}, nothing bought` : ""}`
          // Review R1 I5: a decision v3 sized by the owner's confirmed reading (code applied it; the AI never sized), named in fixed words.
          : size === "reading" ? `AI: buy ${readingSizeWords(item.judgment.sizeBps)}, per your confirmed reading${item.judgment.sizeWhen === "condition"
            ? " (the AI judged its condition holds)" : ""}${watch ? `${watch}, nothing bought` : ""}`
          : size === "share" && quote ? `AI: buy ${sizeWords(item.judgment.sizeBps)}, per your strategy: '${quote}'${watch ? `${watch}, nothing bought` : ""}`
            : size === "per_buy" ? `AI: buy your per-buy amount${watch ? `${watch}, nothing bought` : ""}` : `AI: buy${watch ? `${watch}, nothing bought` : ""}`;
  // Only an executing buy that the plan did not hold has an execution outcome to name.
  const outcome = executing && item.action === "buy" && !held && item.executionOutcome ? outcomeText(item.executionOutcome) : "";
  const text = `Checked ${asset} from ${source}: ${decided}.${outcome} The AI's reason (not checked): "${reason || "none given"}"`;
  const maxPositions = outcome !== "" && /^max_positions:/.test(item.executionOutcome?.reason ?? "");
  const idTail = executing && item.action === "buy" && !held ? `:${item.executionOutcome?.trade ?? item.executionOutcome?.state ?? ""}` : "";
  return { id: `decision:${item.jobId}:${item.state}:judgment${idTail}`, text, mark: held || maxPositions ? "held" : "check",
    ...(item.action !== "buy" ? { noBuy: "the AI decided not to buy" } : {}) };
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
  const mark: CockpitRecordMark = item.state === "failed" ? "failed"
    : item.state === "held" ? (typeof item.reason === "string" && ROUTINE_HOLDS.has(item.reason) ? "check" : "held")
      : held ? "held" : "check";
  // Cockpit UX S5 A: a routine "checked, no buy" line carries its plain reason, so the feed folds it into one rolling summary line.
  const noBuy = mark === "check" ? item.state === "held" ? reasonText(item.reason)
    : item.action === "hold" ? "the agent decided to hold" : item.action !== "buy" && item.action !== "sell" ? "the agent skipped it" : undefined : undefined;
  return { id: `decision:${item.jobId}:${item.state}:${item.executionOutcome?.trade ?? item.executionOutcome?.state ?? ""}`, text, mark,
    ...(noBuy !== undefined && !item.executionOutcome ? { noBuy } : {}) };
}
/** S5 A: the rolling summary of routine checks since the last buy, sale or notice (code-built from closed reasons only). */
export function checksSummaryText(count: number, reasons: ReadonlyMap<string, number>): string {
  let top = ""; let most = 0;
  for (const [reason, seen] of reasons) if (seen > most) { most = seen; top = reason; }
  return `Checked ${count} token${count === 1 ? "" : "s"}, no buy.${top ? ` Most often: ${top}.` : ""} /checks shows each one.`;
}
/** How many routine check lines /checks keeps (the newest). */
export const COCKPIT_CHECKS_KEPT = 100;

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
}
/** `checks()` (S5 A): the routine check lines folded into the rolling summary, newest last (at most COCKPIT_CHECKS_KEPT). */
export type CockpitFeed = (() => Promise<CockpitFeedLine[]>) & { counters(): CockpitCounters | undefined; checks(): readonly string[] };

/** New lines since the cockpit opened. The first read only takes a baseline, so old history is not replayed. */
export function createCockpitFeed(read: CockpitFeedReaders): CockpitFeed {
  const seen = new Set<string>();
  let baseline = false;
  let counters: CockpitCounters | undefined;
  /** S5 A: the routine check lines kept for /checks, and the open rolling summary (closed by any other line). */
  const checks: string[] = [];
  let group: { id: string; count: number; reasons: Map<string, number> } | undefined;
  const positions = new Map<string, { view: PrivatePositionView; trigger?: string }>();
  let names: ReadonlyMap<string, string> | undefined;
  let sourcesRead = false;
  const feed = async (): Promise<CockpitFeedLine[]> => {
    const lines: CockpitFeedLine[] = [];
    let ok = true;
    // One catalog read per agent in this cockpit run, not awaited (it can wait on Balchemy); until it lands a launchpad is named generically.
    if (read.sources && !sourcesRead) { sourcesRead = true; void read.sources().then((value) => { names = value; }, () => undefined); }
    const decisions = await read.decisions().catch(() => { ok = false; return [] as readonly PrivateSignalSummary[]; });
    const trades = await read.trades().catch(() => { ok = false; return [] as readonly PrivateSubmissionView[]; });
    const views = read.positions ? await read.positions().catch(() => undefined) : undefined;
    if (ok) {
      counters = { signals: decisions.reduce((max, item) => Math.max(max, item.ordinal), 0),
        decisions: decisions.filter((item) => item.state === "completed" || item.state === "held" || item.state === "failed").length,
        trades: read.tradeTotal?.() ?? trades.length };
    }
    // The baseline is taken only from a complete read, so a failed first read never makes the next one replay history.
    if (!ok && !baseline) return lines;
    const exits: CockpitFeedLine[] = [];
    for (const view of views ?? []) {
      const known = positions.get(view.positionId);
      const line = known ? narrateExit(known.view, view, known.trigger) : undefined;
      if (line) exits.push(line);
      // The trigger is remembered only until its sale is narrated, so a later exit never borrows an older trigger.
      const trigger = view.pendingExit ? view.pendingExit.trigger : line ? undefined : known?.trigger;
      positions.set(view.positionId, { view, ...(trigger ? { trigger } : {}) });
    }
    for (const line of [...[...decisions].reverse().map((item) => narrateDecision(item, names)), ...[...trades].reverse().map(narrateTrade), ...exits]) {
      if (!line || seen.has(line.id)) continue;
      seen.add(line.id);
      if (!baseline) continue;
      // S5 A: routine "checked, no buy" lines fold into one summary line updated in place; any other line closes the group.
      if (line.noBuy !== undefined) {
        checks.push(line.text); if (checks.length > COCKPIT_CHECKS_KEPT) checks.shift();
        group ??= { id: `checks:${line.id}`, count: 0, reasons: new Map() };
        group.count += 1; group.reasons.set(line.noBuy, (group.reasons.get(line.noBuy) ?? 0) + 1);
        const summary: CockpitFeedLine = { id: group.id, text: checksSummaryText(group.count, group.reasons), mark: "check", update: true };
        const at = lines.findIndex((item) => item.id === group!.id);
        if (at >= 0) lines[at] = summary; else lines.push(summary);
        continue;
      }
      group = undefined;
      lines.push(line);
    }
    baseline = true;
    return lines;
  };
  return Object.assign(feed, { counters: () => counters, checks: (): readonly string[] => [...checks] });
}
