/** 0.13.0 card stage (review R3-6; D-20261203-09 (1), D-20261204-03, D-20261205-03, D-20261205-04): the plan card's step for one one-off buy row.
 * It shows the facts of the buy (coin, SOL amount, the owner's caps) and anything that stops it BEFORE asking for the owner's typed YES, then
 * takes the trading-wallet passphrase on a hidden prompt and sends `plan_approve` once (approvePrivateChatPlanRow); afterwards it reads the
 * row's outcome back (readPrivateAdhocOutcomes) until it lands or ends. Everything here is card-side text: no plan note, row line or note text
 * changes, so the plan and approval digests are untouched. It runs only when the cockpit holds the approve and outcome requests, which the
 * runtime wires only while PRIVATE_CHAT_PLANS_ENABLED and PRIVATE_ADHOC_BUYS_ENABLED (or their spec seams) are on. Esc, a word that is not YES
 * (asked again until Esc or the end of the 2 minutes) or an empty passphrase sends nothing; Esc after the passphrase was sent only says it
 * cannot take the yes back. A lost answer is never resent: the card reads the outcome instead. */
import type { BehaviorRuleReadingBody } from "@balchemyai/agent-rules";
import { PrivateBrainTransportError, privateChatPlanApproveFields } from "../runner/private-brain-client.js";
import type { PrivateAdhocRowOutcome, PrivateBrainAdhocOutcomes, PrivateBrainResponse } from "../runner/private-brain-protocol.js";
import { privateBrainErrorMessage } from "../runner/private-brain-ui.js";
import { privateAdhocReasonText } from "../runner/private-adhoc-worker.js";
import { PRIVATE_CHAT_PLAN_AMOUNT_RULE_TEXT, PRIVATE_CHAT_PLAN_APPROVAL_TTL_MS, PRIVATE_CHAT_PLAN_APPROVAL_WORD, PRIVATE_CHAT_PLAN_APPROVED_TEXT,
  PRIVATE_CHAT_PLAN_REFUSAL_TEXT, privateChatPlanAmountFixText, privateChatPlanApprovalRefusal, privateChatPlanApprovedOutcome, privateChatPlanBuyLamports, type PrivateChatPlanBuyLimit, type PrivateChatPlanRecord,
  type PrivateChatPlanRefusal, type PrivateChatPlanView } from "../runner/private-chat-plans.js";
import { isTradingWalletPassphrase } from "../runner/private-trading-keystore-protocol.js";
import { privateLamportsToSol } from "../runner/private-spend-cap.js";
import type { RunnerAgentState } from "../runner/protocol.js";

/** What the step needs besides the card's prompts (production: cockpit-runtime.ts over the runner's local socket). */
export interface CockpitPlanApprovalDeps {
  /** One plan_approve of one shown row (approvePrivateChatPlanRow). Throws PrivateBrainTransportError (`outcome_unknown` once sent). */
  approve(agentId: string, record: PrivateChatPlanRecord, rowIndex: number, typed: string, walletPassphrase: string): Promise<PrivateBrainResponse>;
  /** The plan's approved one-off buy rows and their outcomes (readPrivateAdhocOutcomes); undefined when they cannot be read. */
  outcomes(agentId: string, planId: string): Promise<PrivateBrainAdhocOutcomes | undefined>;
  /** This computer's clock (production Date.now). */
  now?(): number;
  /** Waits between two outcome reads (production: a timer). */
  wait?(milliseconds: number): Promise<void>;
  /** Conformance review 8: what the runner reports now, read before the YES (production: the confirmed strategy's mode and the agent's state).
   * Absent: not read here (the runner still refuses a Rules-only strategy, and a yes on an agent that cannot buy ends unused). */
  readiness?(agentId: string): Promise<CockpitBuyReadiness>;
  /** Security review finding 4: a wait inside the open card that Esc stops by itself (production: the card host's interruptible wait), held
   * while the yes is sent and while its outcome is read. Absent: Esc is read only at the prompts. */
  interrupt?(): { signal: AbortSignal; release(): void };
}
/** Conformance review 8: the two facts read before the YES. `headAi`: the confirmed strategy is in AI mode (undefined: it could not be read).
 * `trading`: whether the agent can make a one-off buy now, by the one-off buy worker's own test (armed, running and new buys on); undefined
 * when its state could not be read. */
export interface CockpitBuyReadiness {
  readonly headAi: boolean | undefined;
  readonly trading: "ready" | "not_armed" | "paused" | "paused_unarmed" | "stopped" | undefined;
}
/** The worker's test (private-adhoc-worker.ts: live_armed, armed, idle and new buys on) as a readiness value. Conformance review N7: a paused
 * agent that is not armed (mode paused, running) is told to /resume first, as /arm refuses it (cockpit-arm.ts agent_paused). Pure. */
export function cockpitBuyTrading(state: Pick<RunnerAgentState, "mode" | "armed" | "lifecycle" | "entries"> | undefined): CockpitBuyReadiness["trading"] {
  if (!state) return undefined;
  if (state.lifecycle !== "idle") return "stopped";
  if (state.mode === "paused") return "paused_unarmed";
  if (state.mode !== "live_armed" || state.armed !== true) return "not_armed";
  return state.entries === "enabled" ? "ready" : "paused";
}
/** The minimal prompts the step uses (the flow's CockpitIo has them all). */
export interface CockpitPlanApprovalIo {
  write(text: string): Promise<void>;
  ask(question: string): Promise<string | null>;
  secret(question: string): Promise<string | null>;
}

/** How often, and how many times, the card reads a buy's outcome before it stops waiting (the buy goes on in the runner). */
const OUTCOME_POLL_MS = 2000;
const OUTCOME_POLL_LIMIT = 90;
/** At most this many passphrases per row (each wrong one is counted by the runner's own wrong-passphrase throttle). */
const PASSPHRASE_TRIES = 3;

/** The texts shown BEFORE the yes when the row cannot take one (the daemon would refuse it with the same code, so no yes is asked and nothing
 * is sent). `row_amount_unclear` and `row_coin_words` are the owner answers of D-20261205-03 (1) and (2). */
export const COCKPIT_BUY_PRE_YES_TEXT: Readonly<Partial<Record<PrivateChatPlanRefusal, string>>> = Object.freeze({
  // D-20261205-06: only one SOL amount written with digits, and no sizing word in the message, takes the yes. The step shows
  // cockpitBuyPreYesText instead, which names the cause (conformance review N3, N4); this is its form without a plan.
  row_amount_unclear: `This buy cannot be approved and nothing is bought. ${PRIVATE_CHAT_PLAN_AMOUNT_RULE_TEXT} Leave out words like half or `
    + "twice and any other number. Then send your message again.",
  row_coin_words: "This buy's coin was read from your words outside the buy itself. It cannot be approved and nothing is bought. Write the "
    + "coin's name inside the buy (only a few well-known names such as BONK, WIF and JUP are looked up) or paste its full address (CA), then "
    + "send your message again.",
  row_not_approvable: "This step cannot be approved: only a one-off buy of this plan's own coin takes your yes. Nothing is bought.",
  row_mismatch: "This step cannot be approved as shown. Nothing is bought.",
  plan_no_strategy: "No confirmed strategy could be read when this plan was made, so this buy cannot be approved and nothing is bought. Send "
    + "your message again once your strategy is confirmed.",
  plan_blocked: "Parts of your message could not be read clearly, so this buy cannot be approved and nothing is bought. Send it again in "
    + "clearer words.",
  row_filters: "A one-off buy that must also pass your strategy's filters is not available, so this buy cannot be approved and nothing is "
    + "bought. Send your message again without the filters.",
  row_unavailable: "This step's own text says it is not available in this version, so it cannot be approved and nothing is bought.",
  // Conformance review N3 (D-20261205-06): only a SOL amount written with digits reaches this check, so the amount itself cannot be bought.
  row_amount_unknown: "This buy's SOL amount cannot be bought as written (it is 0, has more than 9 digits after the point, or is too large), "
    + `so it cannot be approved and nothing is bought. ${PRIVATE_CHAT_PLAN_AMOUNT_RULE_TEXT} Then send your message again.`,
  row_slippage_high: "This buy's price tolerance is above what a buy may use, so it cannot be approved and nothing is bought. Lower your "
    + "price tolerance in Settings, then send your message again.",
  approval_expired: "The 2 minutes for a yes on this buy have ended (they start when the plan is made), so no yes is asked and nothing is "
    + "bought. Send your message again for a new plan.",
  // Conformance review 8: read before the YES (the runner refuses the same yes with row_head_not_ai).
  row_head_not_ai: "A one-off buy from chat is made only while your strategy is in AI mode. Your strategy is Rules only, so this buy cannot be "
    + "approved and nothing is bought. To use one-off buys, change it with /strategy change, then send your message again.",
});
/** Conformance review N3 and N4: the text shown before the yes for a refusal of this row; for `row_amount_unclear` it names what to write and
 * what in the owner's message stops the buy ('Write one amount in SOL with digits (a point, never a comma, for a fraction), like 0.5 SOL.
 * Remove "2x".'). Pure. */
export function cockpitBuyPreYesText(view: PrivateChatPlanView, code: PrivateChatPlanRefusal): string {
  if (code === "row_amount_unclear") {
    return `This buy cannot be approved and nothing is bought. ${privateChatPlanAmountFixText(view)} Then send your message again.`;
  }
  return COCKPIT_BUY_PRE_YES_TEXT[code] ?? PRIVATE_CHAT_PLAN_REFUSAL_TEXT[code];
}
/** Conformance review 8: why no yes is asked when the agent cannot make a one-off buy now (read before the YES; nothing is sent). */
export const COCKPIT_BUY_STATE_TEXT = Object.freeze({
  not_armed: "Your agent is not armed, so it cannot trade: this buy cannot be approved and nothing is bought. Arm it with /arm, then send your "
    + "message again.",
  paused: "Your agent's new buys are paused, so this buy cannot be approved and nothing is bought. Turn them back on with /resume, then send "
    + "your message again.",
  paused_unarmed: "Your agent is paused and not armed, so it cannot trade: this buy cannot be approved and nothing is bought. /resume returns it "
    + "to not armed; then arm it with /arm and send your message again.",
  stopped: "Your agent is stopped, so nothing runs: this buy cannot be approved and nothing is bought. Start it again with /resume (and arm it "
    + "with /arm if it is not armed), then send your message again.",
  unreadable: "Your agent's state or its strategy could not be read just now, so no yes is asked and nothing is bought. Send your message "
    + "again in a moment.",
} as const);
/** Conformance review 9: a word other than YES asks again (until Esc or the end of the 2 minutes); nothing was sent. */
export const COCKPIT_BUY_RETYPE_TEXT = `Not typed exactly, so nothing was sent. Type ${PRIVATE_CHAT_PLAN_APPROVAL_WORD}, or press Esc to leave it.`;
/** Conformance review 9: the 2 minutes ended before the owner's answer, so nothing was sent. */
export const COCKPIT_BUY_LATE_TEXT = "The 2 minutes for a yes on this buy ended before your answer, so nothing was sent and nothing is bought. Send "
  + "your message again for a new plan.";
/** Security review finding 4: the YES prompt says until when Esc leaves the buy. */
export const COCKPIT_BUY_YES_PROMPT = `Type ${PRIVATE_CHAT_PLAN_APPROVAL_WORD} to approve this one buy, or press Esc to leave it (nothing is bought). `
  + "Esc leaves it only until your passphrase is sent.";
/** Security review finding 4: Esc after the yes was sent with the passphrase cannot take it back. */
export const COCKPIT_BUY_ESC_SENT_TEXT = "Esc cannot take back a yes that was already sent with your passphrase. If the runner recorded it, only "
  + "/pause (no new buys) or /stop stops this buy before it is sent.";
/** The owner text when the runner refuses the passphrase proof of a yes (privateBrainErrorMessage speaks of the model). */
export const COCKPIT_BUY_PROOF_TEXT = Object.freeze({
  passphrase_rejected: "Wrong trading wallet passphrase. Your yes was not recorded and nothing is bought.",
  wallet_locked: "The trading wallet is locked, so your yes cannot be proven. Unlock it, then send your message again. Nothing is bought.",
  proof_throttled: "Too many wrong passphrases in a row. Your yes was not recorded and nothing is bought. Wait a few minutes, then send your "
    + "message again.",
  proof_required: "Your yes needs your trading wallet passphrase. It was not recorded and nothing is bought.",
  busy: "The runner is busy with another passphrase check. Your yes was not recorded and nothing is bought. Try again in a moment.",
  cancelled: "The passphrase check was cancelled. Your yes was not recorded and nothing is bought.",
} as const);
export const COCKPIT_BUY_NOT_SENT_TEXT = "Buy not approved. Nothing was sent and nothing is bought.";
export const COCKPIT_BUY_UNREACHABLE_TEXT = "The local runner could not be reached, so your yes was not sent. Nothing is bought.";
export const COCKPIT_BUY_LOST_TEXT = "No answer from the local runner: your yes may or may not be recorded. It was not sent again; the card "
  + "reads the buy's outcome instead.";
export const COCKPIT_BUY_UNREADABLE_TEXT = "The outcome of this buy cannot be read yet.";
export const COCKPIT_BUY_STILL_TEXT = "The buy goes on in your runner. Open this plan again later (Ctrl+E) to see its outcome; nothing is sent twice.";
/** No row for the step after the 2 minutes: the runner answered, and it writes a buy's record before anything is reserved or sent. */
export const COCKPIT_BUY_NOT_STARTED_TEXT = "No buy was started for this step on this runner, so nothing was bought. Send your message again for a new "
  + "plan if you still want it.";
/** No row for the step after the 2 minutes, and the outcome could not be read at the last try. */
export const COCKPIT_BUY_NO_READ_TEXT = "The outcome of this buy could not be read, and nothing was sent again. Check your trading wallet and the "
  + "status pane before you ask for the same buy again.";
/** How long after the 2 minutes the card keeps reading a row that has not appeared yet. */
const NOT_STARTED_MARGIN_MS = 15_000;

/** The owner text of each row outcome state (private-brain-protocol.ts PRIVATE_ADHOC_ROW_OUTCOME_STATES). */
export const COCKPIT_BUY_OUTCOME_TEXT: Readonly<Record<PrivateAdhocRowOutcome["state"], string>> = Object.freeze({
  waiting: "Waiting: your yes is recorded; the runner takes it at its next check.",
  running: "Building: the runner is building and checking this buy.",
  submitted: "Sent: the buy is signed and sent; waiting for it to land.",
  opened: "Settled: the buy landed and opened its position, under your stop-loss and your strategy.",
  not_landed: "Ended: the buy did not land, so nothing was bought.",
  refused: "Ended: the buy was not made.",
  held: "Checking: the outcome of this buy is not known yet. The runner checks it again and never sends it twice.",
  ended: "Ended: your yes ended before a buy was made, so nothing was bought.",
});
/** States after which nothing more happens to the row. */
const FINAL_STATES: ReadonlySet<PrivateAdhocRowOutcome["state"]> = new Set(["opened", "not_landed", "refused", "ended"]);
/** Plain sentences for the shared gate and journal reasons a one-off buy records (the worker's own codes and the approval refusals read
 * through privateAdhocReasonText). Neutral about what follows: the state line says whether it waits or ended. */
const COCKPIT_BUY_REASON_TEXT: Readonly<Record<string, string>> = Object.freeze({
  runtime_disallowed: "The agent is not armed, or its new buys are paused; a one-off buy is made only while it is armed.",
  keystore_locked: "The trading wallet is locked.",
  wallet_missing: "This agent has no trading wallet.",
  arm_unconfirmed: "Balchemy has not confirmed the arm yet.",
  rate_limited: "The one-buy-per-30-seconds guard applies.",
  intent_running: "Another buy is running.",
  evidence_missing: "No fresh research for this coin could be read.",
  evidence_stale: "The research went out of date before signing.",
  interrupted: "The runner stopped before the buy was sent; it is never sent again.",
  held_released: "Its reserved amount was released.",
  build_outcome_unknown: "The runner got no clear answer while building it.",
  submit_outcome_unknown: "The runner got no clear answer while sending it.",
  recovered: "Read back from the runner's journal after a restart.",
  reconciled: "Read back from the runner's journal.",
  failed_onchain: "The transaction failed on Solana.",
  expired_not_landed: "It expired before it landed.",
  closed_by_owner: "You closed it.",
  state_unavailable: "The runner's records could not be read just now.",
});
function reasonText(reason: string): string {
  if (Object.hasOwn(COCKPIT_BUY_REASON_TEXT, reason)) return COCKPIT_BUY_REASON_TEXT[reason]!;
  const text = privateAdhocReasonText(reason);
  return /[.!]$/.test(text) ? text : `Reason: ${text}.`;
}
/** One outcome line (state and, when the runner names one, its reason). */
export function cockpitBuyOutcomeLine(outcome: PrivateAdhocRowOutcome): string {
  const reason = outcome.reason === null || outcome.state === "opened" ? "" : ` ${reasonText(outcome.reason)}`;
  return `${COCKPIT_BUY_OUTCOME_TEXT[outcome.state]}${reason}`;
}

function limitText(limit: PrivateChatPlanBuyLimit | undefined): string {
  if (!limit || limit.kind === "unknown") return "could not be read when the plan was made";
  return limit.kind === "lamports" ? privateLamportsToSol(limit.lamports) : limit.kind === "none" ? "no limit" : "not set (no buy until you set it)";
}
/** The facts shown before the yes: the coin (its well-known name or the address from the owner's message), the SOL amount and the owner's limits
 * (Max per buy, Max per day) as the plan kept them. Plain words only (the cockpit glossary: no "caps", "slippage", "submitted" or "held"). */
export function cockpitBuyFactLines(view: PrivateChatPlanView, rowIndex: number): string[] {
  const step = view.steps[rowIndex]!;
  const coin = view.coin === null ? "not found (paste the coin's full address)"
    : view.coin.source === "known_list" ? `${view.coin.ticker}, address ${view.coin.mint} (from the program's list of well-known coins)`
      : `address ${view.coin.mint} (from your message)`;
  const reading = view.record.readings[Number(step.stepId.slice(1)) - 1];
  const size = reading?.kind === "adhoc_buy" ? (reading.value as Extract<BehaviorRuleReadingBody, { kind: "adhoc_buy" }>["value"]).size : undefined;
  const lamports = size === undefined ? null : privateChatPlanBuyLamports(size, view.record.buyBasis);
  const basis = view.record.buyBasis;
  return [`ONE-OFF BUY · step ${rowIndex + 1}`,
    `    Coin      ${coin}`,
    `    Amount    ${lamports === null ? "no SOL amount could be shown" : privateLamportsToSol(lamports)}`,
    `    Limits    Max per buy ${limitText(basis?.perTrade)} · Max per day ${limitText(basis?.daily)}, as read when the plan was made.`,
    "              Both are checked again before it buys, with the ceiling you signed on Hub; a buy above Max per buy is not made (it is "
      + "never lowered)."];
}

/** The buy rows of a plan that the step covers: one-off buy rows of a plan made while one-off buys are on (the rows that say what the yes does). */
export function cockpitBuyRows(view: PrivateChatPlanView): number[] {
  if (view.record.oneOffBuys !== true) return [];
  return view.steps.flatMap((step, index) => (step.kind === "adhoc_buy" ? [index] : []));
}

/** Reads the buy's outcome until it lands or ends, writing each change once. Returns the last line. While no row for the step has appeared,
 * the card reads until the 2 minutes of the yes (plus a margin) are over: the runner lists a taken or waiting yes, and writes a buy's record
 * before anything is reserved or sent, so a runner that answers with no row by then started no buy for this step (a yes it held only in
 * memory ends with a restart). */
/** Security review finding 4: waits `milliseconds`, or less when `signal` aborts (Esc on the card). */
async function pause(wait: (milliseconds: number) => Promise<void>, milliseconds: number, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) { await wait(milliseconds); return; }
  if (signal.aborted) return;
  let onAbort = (): void => {};
  const aborted = new Promise<void>((resolve) => { onAbort = () => { resolve(); }; signal.addEventListener("abort", onAbort, { once: true }); });
  try { await Promise.race([wait(milliseconds), aborted]); } finally { signal.removeEventListener("abort", onAbort); }
}
/** Security review finding 4: `escaped` (Esc was pressed after the yes was sent, `before`, or while the outcome is read) ends the reading at
 * once with COCKPIT_BUY_STILL_TEXT, never with "no buy was started": the yes may still be taken. */
async function followOutcome(io: CockpitPlanApprovalIo, deps: CockpitPlanApprovalDeps, agentId: string, record: PrivateChatPlanRecord,
  stepId: string, before = false): Promise<{ text: string; escaped: boolean }> {
  const wait = deps.wait ?? ((milliseconds: number) => new Promise<void>((resolve) => { setTimeout(resolve, milliseconds); }));
  const now = deps.now ?? Date.now;
  const deadline = record.createdAt + PRIVATE_CHAT_PLAN_APPROVAL_TTL_MS + NOT_STARTED_MARGIN_MS;
  let last = ""; let seen = false; let readable = false; let escaped = before;
  const stop = deps.interrupt?.();
  // A function call, not a property read: TypeScript would otherwise keep the first check's narrowing across the wait.
  const aborted = (): boolean => stop?.signal.aborted === true;
  try {
    for (let read = 0; read < OUTCOME_POLL_LIMIT; read++) {
      let outcomes: PrivateBrainAdhocOutcomes | undefined;
      try { outcomes = await deps.outcomes(agentId, record.planId); } catch { outcomes = undefined; }
      readable = outcomes !== undefined;
      const row = outcomes?.rows.find((item) => item.stepId === stepId);
      if (row) seen = true;
      // No answer, or no row yet for this step, is never "nothing was bought" while the yes may still be taken: only not readable yet.
      const line = row ? cockpitBuyOutcomeLine(row) : COCKPIT_BUY_UNREADABLE_TEXT;
      if (line !== last) { await io.write(`${line}\n`); last = line; }
      if (row && FINAL_STATES.has(row.state)) return { text: line, escaped };
      if (escaped || aborted()) { escaped = true; break; }
      if (!seen && now() >= deadline) break;
      await pause(wait, OUTCOME_POLL_MS, stop?.signal);
      if (aborted()) { escaped = true; break; }
    }
  } finally { stop?.release(); }
  if (escaped && !before) await io.write(`${COCKPIT_BUY_ESC_SENT_TEXT}\n`);
  const end = seen || escaped ? COCKPIT_BUY_STILL_TEXT : readable ? COCKPIT_BUY_NOT_STARTED_TEXT : COCKPIT_BUY_NO_READ_TEXT;
  await io.write(`${end}\n`);
  return { text: seen ? `${last} ${end}` : end, escaped };
}

/** One buy row's step. Returns the card's result line for it; `stop` when the owner pressed Esc (the card closes, nothing more is asked). */
export async function runCockpitBuyRow(io: CockpitPlanApprovalIo, deps: CockpitPlanApprovalDeps, agentId: string, view: PrivateChatPlanView,
  rowIndex: number): Promise<{ text: string; stop?: true }> {
  const record = view.record;
  const step = view.steps[rowIndex]!;
  const now = deps.now ?? Date.now;
  const expiry = record.createdAt + PRIVATE_CHAT_PLAN_APPROVAL_TTL_MS;
  const shown = async (text: string): Promise<{ text: string }> => { await io.write(`${text}\n`); return { text }; };
  // Security review finding 4: after Esc once the yes was sent, the result names what Esc could not do, and the card closes.
  const outcome = (followed: { text: string; escaped: boolean }): { text: string; stop?: true } =>
    (followed.escaped ? { text: `${COCKPIT_BUY_ESC_SENT_TEXT} ${followed.text}`, stop: true } : { text: followed.text });
  await io.write(`\n${cockpitBuyFactLines(view, rowIndex).join("\n")}\n`);
  // A yes already recorded on this row is never asked again: its outcome is shown.
  if (record.approvals?.some((item) => item.stepId === step.stepId)) {
    await io.write("Your yes for this buy is already recorded.\n");
    return outcome(await followOutcome(io, deps, agentId, record, step.stepId));
  }
  // Conformance review 8: the strategy's mode and the agent's state are read first, so a Rules-only strategy or an agent that cannot buy now
  // is told why before any yes (nothing is asked or sent). A read that fails asks nothing either.
  let readiness: CockpitBuyReadiness | undefined;
  if (deps.readiness) {
    try { readiness = await deps.readiness(agentId); } catch { readiness = { headAi: undefined, trading: undefined }; }
    if (readiness.headAi === undefined) return shown(COCKPIT_BUY_STATE_TEXT.unreadable);
  }
  // The daemon's own pure checks (with the strategy's mode as read; without the reader an AI-mode head is assumed and the runner checks it),
  // then the 2-minute window.
  const refusal = privateChatPlanApprovalRefusal(view, rowIndex, step.stepId, null, readiness?.headAi ?? true);
  const fields = privateChatPlanApproveFields(record, rowIndex, null, now());
  const blocked = refusal ?? ("refused" in fields ? fields.refused : undefined);
  if (blocked !== undefined) return shown(cockpitBuyPreYesText(view, blocked));
  const trading = readiness?.trading;
  if (readiness !== undefined && trading !== "ready") return shown(COCKPIT_BUY_STATE_TEXT[trading ?? "unreadable"]);
  const until = new Date(expiry).toISOString().slice(11, 19);
  await io.write(`Your yes counts only until ${until} UTC (2 minutes after the plan was made); no answer means no buy.\n`);
  // Conformance review 9: a word other than YES asks again until Esc or the end of the 2 minutes; the window is checked after every answer.
  let typed = await io.ask(COCKPIT_BUY_YES_PROMPT);
  for (;;) {
    if (typed === null) return { text: COCKPIT_BUY_NOT_SENT_TEXT, stop: true };
    if (now() >= expiry) return shown(COCKPIT_BUY_LATE_TEXT);
    if (typed.trim() === PRIVATE_CHAT_PLAN_APPROVAL_WORD) break;
    await io.write(`${COCKPIT_BUY_RETYPE_TEXT}\n`);
    typed = await io.ask(COCKPIT_BUY_YES_PROMPT);
  }
  for (let attempt = 1; attempt <= PASSPHRASE_TRIES; attempt++) {
    const passphrase = await io.secret("Trading wallet passphrase (your yes counts only with it)");
    if (passphrase === null || passphrase === "") return { text: COCKPIT_BUY_NOT_SENT_TEXT, stop: true };
    if (!isTradingWalletPassphrase(passphrase)) {
      await io.write(`${COCKPIT_BUY_PROOF_TEXT.passphrase_rejected}\n`);
      continue;
    }
    // Security review finding 4: once the frame is sent, Esc cannot take the yes back; it is told so (and the card then closes).
    const stop = deps.interrupt?.();
    let escaped = false;
    const onEsc = (): void => { if (!escaped) { escaped = true; void io.write(`${COCKPIT_BUY_ESC_SENT_TEXT}\n`); } };
    stop?.signal.addEventListener("abort", onEsc, { once: true });
    if (stop?.signal.aborted === true) onEsc();
    const ended = (text: string): { text: string; stop?: true } => (escaped ? { text: `${COCKPIT_BUY_ESC_SENT_TEXT} ${text}`, stop: true } : { text });
    let response: PrivateBrainResponse | "lost" | "unreachable";
    try { response = await deps.approve(agentId, record, rowIndex, PRIVATE_CHAT_PLAN_APPROVAL_WORD, passphrase); }
    catch (error: unknown) { response = error instanceof PrivateBrainTransportError && error.code === "outcome_unknown" ? "lost" : "unreachable"; }
    finally { stop?.signal.removeEventListener("abort", onEsc); stop?.release(); }
    if (response === "lost") {
      await io.write(`${COCKPIT_BUY_LOST_TEXT}\n`);
      return outcome(await followOutcome(io, deps, agentId, record, step.stepId, escaped));
    }
    if (response === "unreachable") {
      await io.write(`${COCKPIT_BUY_UNREACHABLE_TEXT}\n`);
      return ended(COCKPIT_BUY_UNREACHABLE_TEXT);
    }
    if (!response.ok) {
      const proof = Object.hasOwn(COCKPIT_BUY_PROOF_TEXT, response.error)
        ? COCKPIT_BUY_PROOF_TEXT[response.error as keyof typeof COCKPIT_BUY_PROOF_TEXT] : undefined;
      if (!escaped && response.error === "passphrase_rejected" && attempt < PASSPHRASE_TRIES && now() < expiry) {
        await io.write(`${proof}\n`);
        continue;
      }
      const text = proof ?? `${privateBrainErrorMessage(response.error)} Your yes was not recorded and nothing is bought.`;
      await io.write(`${text}\n`);
      return ended(text);
    }
    const answer = "plan" in response ? response.plan : undefined;
    if (!answer) {
      await io.write(`${COCKPIT_BUY_LOST_TEXT}\n`);
      return outcome(await followOutcome(io, deps, agentId, record, step.stepId, escaped));
    }
    if (answer.state === "refused") {
      const text = PRIVATE_CHAT_PLAN_REFUSAL_TEXT[answer.code];
      await io.write(`${text}\n`);
      return ended(text);
    }
    await io.write(`${PRIVATE_CHAT_PLAN_APPROVED_TEXT[privateChatPlanApprovedOutcome(answer.record, step.stepId)]}\n`);
    return outcome(await followOutcome(io, deps, agentId, record, step.stepId, escaped));
  }
  return { text: COCKPIT_BUY_PROOF_TEXT.passphrase_rejected };
}
