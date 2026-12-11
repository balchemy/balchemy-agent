/** Cockpit cards: the only way a change starts from the cockpit. A card names one existing owner command; opening it runs
 * that command with its own review and its unchanged typed confirmation (SET LIMITS, CONFIRM, APPROVAL OFF, ARM, the
 * passphrases). A card never saves anything by itself, and its values are only defaults the command shows for review.
 * The next-step card comes from the setup state read by code; a chat-proposal card comes from a code-built reply line,
 * never from model text (see private-setup-card.ts).
 * Phase 2 (owner-approved order of 19 Nov 2026): the first setup's remaining steps are ONE card, `setup` (cockpit-setup.ts): strategy,
 * signal sources, limits, buy size and funding, then one summary with one typed CONFIRM, then the arm command. It is offered only
 * while no rules are confirmed; afterwards each change keeps its own card and typed confirmation. There is no own-RPC card
 * (D-20261129-20: Balchemy provides the connection and there is no own-RPC option). */
import { parseSetupCard } from "../runner/private-setup-card.js";
import { PRIVATE_CHAT_PLAN_APPROVAL_WORD, PRIVATE_CHAT_PLAN_BLOCKER_TEXT, PRIVATE_CHAT_PLAN_NOTE_TEXT, PRIVATE_CHAT_PLAN_STATUS_TEXT, PRIVATE_CHAT_PLAN_UNAVAILABLE_NOTES, PRIVATE_CHAT_PLAN_WORK_STATE_TEXT, privateChatPlanConflictText,
  privateChatPlanAmountFixText, privateChatPlanApprovalRefusal, type PrivateChatPlanNote, type PrivateChatPlanRefusal, type PrivateChatPlanView } from "../runner/private-chat-plans.js";
import type { SetupStateReaders } from "../runner/setup-state.js";
import { firstSetupOpen } from "../runner/setup-steps.js";

export type CockpitCard =
  | { kind: "wallet_unlock" }
  | { kind: "setup" }
  /** `perTrade`/`daily`: values typed with /limit or in the settings (a raise); the command reviews them and asks SET LIMITS. */
  | { kind: "limits_set"; perTrade?: string; daily?: string }
  | { kind: "limits_review"; proposalId: string }
  /** Stage K (TK2; D-20261128-06, D-20261202-02): every unbreakable limit shown, and the most in open trades and the daily loss stop changed
   * (Settings, /limit open or /limit loss). Only the owner opens it (never a chat reply: parseSetupCard does not know it); the limits command
   * keeps its review and typed SET LIMITS, and raising or removing one asks the passphrase. */
  | { kind: "kernel_limits" }
  | { kind: "rules_edit" }
  | { kind: "rules_review"; proposalId: string }
  | { kind: "approval_off" }
  /** `owner`: values the owner typed in the cockpit (settings), not a chat suggestion. */
  | { kind: "sizing"; amountSol?: string; slippageBps?: number; owner?: true }
  | { kind: "arm" }
  /** K5b: a raise of the daily AI budget (the budget command asks BUDGET <agent>). */
  | { kind: "budget"; usd: string }
  /** K5b: resume (typed RESUME <agent>): new buys of an armed agent whose buys are paused (it stays armed), or a paused or stopped agent into
   * shadow mode (arming stays its own card). */
  | { kind: "resume" }
  /** K5b: keep or change the AI model (the cockpit's model step). */
  | { kind: "model" }
  /** K5b: the trading wallet address with its QR code and balance, shown outside the chat screen. */
  | { kind: "wallet" }
  /** K6 (owner decision of 27 Nov 2026): the trading wallet's secret key shown again (/backup only: the passphrase typed fresh, then Enter;
   * the card is cleared after). Never from a chat reply (parseSetupCard does not know it). */
  | { kind: "backup" }
  /** A2 T7: the five wallet-signed guardrails (/limit in guardrails mode): tighten at once, raise with the passphrase or a new signature. */
  | { kind: "guardrails" }
  /** Agent language layer L5 (design 2.7): a plan the runner built from the owner's chat message (only from a code-built reply line). The
   * card reads it from the runner, shows each step beside the owner's words, and runs only its read-only steps after a typed RUN. While one-off
   * buys are on (R3-6), each buy row takes its own typed YES with the trading-wallet passphrase on the card (cockpit-plan-approval.ts). */
  | { kind: "chat_plan"; planId: string };

export function cardLabel(card: CockpitCard): string {
  switch (card.kind) {
    case "wallet_unlock": return "Unlock the trading wallet";
    case "setup": return "Finish setup: strategy, sources, limits, buy size and funding, then one confirmation and arm";
    case "limits_set": return card.perTrade || card.daily
      ? `Review new limits: ${card.perTrade ?? "unchanged"} per buy, ${card.daily ?? "unchanged"} per day (typed SET LIMITS)`
      : "Set Max per buy and Max per day";
    case "limits_review": return `Review the proposed limits (${card.proposalId.slice(0, 8)})`;
    case "kernel_limits": return "Your limits: Max in open trades and Daily loss stop (typed SET LIMITS)";
    // Conformance review 15 (glossary 4): the strategy, never "directive" or "trading rules".
    case "rules_edit": return "Write your strategy";
    case "rules_review": return `Review the proposed strategy (${card.proposalId.replace(/^chat-rule-/, "").slice(0, 8)})`;
    case "approval_off": return "Allow automatic trading within your limits";
    case "sizing": return card.amountSol ? `Review the buy size: ${card.amountSol} SOL, price tolerance ${((card.slippageBps ?? 100) / 100).toFixed(2).replace(/\.?0+$/, "")}%` : "Set the buy size";
    case "arm": return "Arm live trading (checks, wallet approval, ARM and passphrase)";
    case "budget": return `Raise the AI budget to $${card.usd} (typed BUDGET confirmation)`;
    case "resume": return "Resume new buys (armed) or return to NOT ARMED (typed RESUME confirmation)";
    case "model": return "Keep or change the AI model";
    case "wallet": return "Show the trading wallet address, QR code and balance";
    case "backup": return "Show the trading wallet's secret key again (your passphrase)";
    case "guardrails": return "Change your signed limits (lower: at once; higher: passphrase or a new wallet signature and SET LIMITS)";
    // R3-6: a one-off buy row asks its own typed YES and passphrase on the card (only while one-off buys are on); RUN never buys.
    case "chat_plan": return "Review the plan read from your message (typed RUN starts only reports and one summary; a buy needs its own YES)";
  }
}

/** A1 (one screen): the kind word in a card's title rule. The word carries the meaning without colour (KOKPIT-SPEC §6.5). */
export type CockpitCardKind = "SETUP" | "REVIEW" | "WAITING" | "STATUS" | "SETTINGS" | "HELP" | "CONFIRM" | "ARM" | "APPROVE" | "BACK UP"
  | "TRANSFER OUT" | "STOP";
export type CockpitCardTone = "control" | "caution" | "danger";
export const COCKPIT_CARD_TONE: Readonly<Record<CockpitCardKind, CockpitCardTone>> = Object.freeze({
  SETUP: "control", REVIEW: "control", WAITING: "control", STATUS: "control", SETTINGS: "control", HELP: "control",
  CONFIRM: "caution", ARM: "caution", APPROVE: "caution", "BACK UP": "caution", "TRANSFER OUT": "danger", STOP: "danger",
});
/** What an in-screen card shows in its title rule. `secret`: the card shows or takes a secret (a wallet key, a passphrase, an API key):
 * it is modal, never enters the conversation, model memory, copy mode or export, and its text is discarded when it closes. */
/** `step` (0.13.0 U1): the first setup's shown step (1 to 10, setup-steps.ts SETUP_DISPLAY_STEPS); the title rule then reads `Step x of 10`
 * with the done and next steps under it, instead of `progress`. */
export interface CockpitCardMeta { kind: CockpitCardKind; title: string; progress?: string; secret?: boolean; step?: number }

/** The in-screen card of each cockpit card (code-built; the typed confirmations inside are the commands' own, unchanged).
 * A2a: every card whose command may now ask the trading-wallet passphrase (the socket proof, asked only when the runner answers
 * proof_required, after the typed phrase) is a secret card from the start, so it is modal and nothing in it reaches the rows, model memory,
 * copy mode or export. The setup card asks it at most once for its one batch of saves; /resume may also open the seal step inline. */
export function cardMeta(card: CockpitCard): CockpitCardMeta {
  switch (card.kind) {
    case "wallet_unlock": return { kind: "SETUP", title: "Unlock the trading wallet", secret: true };
    case "setup": return { kind: "SETUP", title: "Finish setup", secret: true };
    case "limits_set": return card.perTrade || card.daily ? { kind: "CONFIRM", title: "Raise the limits", secret: true } : { kind: "SETUP", title: "Limits", secret: true };
    case "limits_review": return { kind: "REVIEW", title: "Proposed limits", secret: true };
    case "kernel_limits": return { kind: "SETTINGS", title: "Your limits", secret: true };
    case "rules_edit": return { kind: "SETUP", title: "Your strategy", secret: true };
    case "rules_review": return { kind: "REVIEW", title: "Proposed strategy", secret: true };
    case "approval_off": return { kind: "CONFIRM", title: "Trade automatically within your limits", secret: true };
    case "sizing": return card.owner ? { kind: "CONFIRM", title: "Raise the price tolerance", secret: true } : { kind: "SETUP", title: "Buy size", secret: true };
    case "arm": return { kind: "ARM", title: "Arm live trading", secret: true };
    case "budget": return { kind: "CONFIRM", title: "Raise the AI budget", secret: true };
    case "resume": return { kind: "CONFIRM", title: "Resume", secret: true };
    case "model": return { kind: "SETTINGS", title: "AI model", secret: true };
    case "wallet": return { kind: "STATUS", title: "Trading wallet" };
    case "backup": return { kind: "BACK UP", title: "Your trading wallet's secret key", secret: true };
    case "guardrails": return { kind: "CONFIRM", title: "Your signed limits", secret: true };
    case "chat_plan": return { kind: "REVIEW", title: "Your plan" };
  }
}

/** The card for the first unfinished step after the deterministic part, from code-read state only. Undefined while a
 * reader fails (nothing is guessed). When every setup step is done, the card is arm, unless the agent is already armed.
 * T8: while the first setup is open (setup-steps.ts firstSetupOpen) the next card is always the one setup card, also after a batch save that
 * stopped part way (it reopens its summary with what is saved and what is left); the per-setting cards (approval_off, limits_set, sizing)
 * are never part of the first setup, they stay for later changes from Settings and commands. `pending`: the cockpit holds an unsaved item of
 * its own setup batch (the sources, which no reader can tell apart from "never chosen"). */
export async function nextStepCard(agentId: string, readers: SetupStateReaders, armed: boolean, pending = false): Promise<CockpitCard | undefined> {
  try {
    const wallet = await readers.wallet(agentId);
    if (wallet.wallet === "locked") return { kind: "wallet_unlock" };
    // Review F2: a kept batch with only the sources left is not an open first setup once the agent is armed (/signals chooses them).
    if ((pending && !armed) || firstSetupOpen(await readFirstSetupFacts(agentId, readers))) return { kind: "setup" };
    // After the first setup: a later rule edit returns trading to "asks first" (arming refuses it), so its own card comes back.
    if (await readers.rulesApproval(agentId) !== "automatic") return { kind: "approval_off" };
    return armed ? undefined : { kind: "arm" };
  } catch { return undefined; }
}
/** The facts of firstSetupOpen, read by code (throws when a reader fails). */
async function readFirstSetupFacts(agentId: string, readers: Pick<SetupStateReaders, "rules" | "limits" | "sizing">) {
  const [rules, limits, sizing] = await Promise.all([readers.rules(agentId), readers.limits(agentId), readers.sizing(agentId)]);
  return { rules, limits, sizing };
}

/** Review F-03, T8: whether the first setup is still open for this agent (the setup card's batch all saved closes it), from the same code
 * readers as the next card; undefined when a reader fails (the screen then keeps what it knew). */
export async function readFirstSetupState(agentId: string, readers: Pick<SetupStateReaders, "rules" | "limits" | "sizing">): Promise<boolean | undefined> {
  try { return firstSetupOpen(await readFirstSetupFacts(agentId, readers)); } catch { return undefined; }
}
/** The same, where a failed read must count as open (no chat number is used, no "guide me" opening is sent). */
export async function readFirstSetupOpen(agentId: string, readers: Pick<SetupStateReaders, "rules" | "limits" | "sizing">): Promise<boolean> {
  return (await readFirstSetupState(agentId, readers)) ?? true;
}

/** F13 (canary of 26 Nov 2026): the setup facts the next-step line is chosen from, read by code. `sources`: the subscribed launchpads
 * (absent: unreadable). */
export interface SetupProgress { rules: "empty" | "present"; approval: "automatic" | "required"; limits: "unset" | "set"; sizing: "missing" | "set"; sources?: number }
export async function readSetupProgress(agentId: string, readers: SetupStateReaders, sources: () => Promise<number | undefined>): Promise<SetupProgress | undefined> {
  try {
    const rules = await readers.rules(agentId);
    const count = await sources().catch(() => undefined);
    return { rules, approval: rules === "present" ? await readers.rulesApproval(agentId) : "required", limits: await readers.limits(agentId),
      sizing: await readers.sizing(agentId), ...(count !== undefined ? { sources: count } : {}) };
  } catch { return undefined; }
}
/** How many of the chat's setup steps are done (a step saved anywhere raises it). */
export function setupProgressDone(progress: SetupProgress): number {
  return [progress.rules === "present", progress.approval === "automatic", (progress.sources ?? 0) > 0, progress.limits === "set", progress.sizing === "set"]
    .filter(Boolean).length;
}
/** The one line naming the next open step (strategy, signal sources, limits, buy size), code-built; undefined when none is open. */
export function nextSetupStepLine(progress: SetupProgress): string | undefined {
  // Review F-03: while the first setup is open the values are typed into cards (the chat proposes none), so each line points at the card.
  if (progress.rules !== "present") return "Next step: your strategy. Press Ctrl+E to open the setup card and type what to buy and when to sell.";
  // T8: a batch save that stopped part way is finished in the same setup card (what is saved, what is left, one new typed CONFIRM).
  if (progress.limits !== "set" || progress.sizing !== "set") {
    return "Next step: finish setup. Press Ctrl+E: the setup card shows what is already saved and what is left, then one confirmation.";
  }
  if (progress.approval !== "automatic") return "Next step: let the agent trade by itself within your limits (Ctrl+E opens that card).";
  if (progress.sources === 0) return "Next step: sources. Choose where the agent looks for new tokens with /sources (Telegram and Discord sources are added on your Hub page).";
  return undefined;
}

/** The typed word that runs a chat plan's "now" steps. */
export const CHAT_PLAN_RUN_WORD = "RUN";
/** Conformance review N1: why a buy row of a plan made while one-off buys are on (the rows cockpitBuyRows lists, cockpit-plan-approval.ts)
 * takes no yes, by the runner's own pure check (privateChatPlanApprovalRefusal) as the card is drawn; undefined when it takes one. The
 * strategy's mode is read only before the YES, so it is taken as AI mode here (a Rules-only strategy is told then). Any other row: undefined. */
function chatPlanBuyRefusal(view: PrivateChatPlanView, index: number): PrivateChatPlanRefusal | undefined {
  const step = view.steps[index]!;
  if (step.kind !== "adhoc_buy" || view.record.oneOffBuys !== true || step.notes.some((note) => PRIVATE_CHAT_PLAN_UNAVAILABLE_NOTES.includes(note))) return undefined;
  return privateChatPlanApprovalRefusal(view, index, step.stepId, null, true);
}
/** The card asks a yes on a buy row only when it can take one (conformance review N1). */
function chatPlanHasBuyRows(view: PrivateChatPlanView): boolean {
  return view.record.oneOffBuys === true && view.steps.some((step, index) => step.kind === "adhoc_buy"
    && !step.notes.some((note) => PRIVATE_CHAT_PLAN_UNAVAILABLE_NOTES.includes(note)) && chatPlanBuyRefusal(view, index) === undefined);
}
/** Conformance review 22: the bracketed label of one row (card text only; the stored status code, bound by both digests, is unchanged). The
 * coin row asks no yes of its own (each buy row asks one), and a row whose own notes say it trades nothing (a sell from chat, a buy of a plan
 * made without one-off buys) never takes a yes, so neither says "needs your yes". Conformance review N1: neither does a buy row the runner's
 * check refuses. */
function chatPlanRowLabel(step: PrivateChatPlanView["steps"][number], refused: boolean): string {
  if (step.kind === "coin") return step.status === "needs_yes" ? "coin" : PRIVATE_CHAT_PLAN_STATUS_TEXT[step.status];
  if (step.status === "needs_yes" && step.notes.some((note) => PRIVATE_CHAT_PLAN_UNAVAILABLE_NOTES.includes(note))) return PRIVATE_CHAT_PLAN_STATUS_TEXT.not_available;
  if (refused) return CHAT_PLAN_BUY_REFUSED_LABEL;
  return PRIVATE_CHAT_PLAN_STATUS_TEXT[step.status];
}
/** Conformance review N1: the label of a buy row that takes no yes as written. */
export const CHAT_PLAN_BUY_REFUSED_LABEL = "cannot be approved";
/** Conformance review N1: the notes a refused buy row does not show (they say what a yes does; the notes themselves, bound by both digests,
 * are unchanged). */
const CHAT_PLAN_YES_NOTES: readonly PrivateChatPlanNote[] = Object.freeze(["buy_yes", "buy_share_base"]);
/** Conformance review N1, N3 and N4: the line a refused buy row shows instead; for an amount it names what to write and what stops it. UX
 * recheck M2: "as it stands", since a cause may be a setting (the price tolerance) or the plan (no confirmed strategy), not the words. */
export function chatPlanBuyRefusedLine(view: PrivateChatPlanView, refusal: PrivateChatPlanRefusal): string {
  return `No yes is taken on this buy as it stands, and nothing is bought.${refusal === "row_amount_unclear" ? ` ${privateChatPlanAmountFixText(view)}` : ""}`;
}
/** Conformance review 3: the end of a card with buy rows and nothing else to run. */
export const CHAT_PLAN_BUYS_ONLY_TEXT = `No report to run. Each buy below needs your own ${PRIVATE_CHAT_PLAN_APPROVAL_WORD} and your passphrase within 2 minutes.`;
/** L5: the plan card's body (code-built): one row per step with its status, the owner's own words in quotes and the fixed code line, then its
 * notes; then why RUN is not offered, or what RUN does. Model text never appears here (the summary is shown apart, labelled). */
export function chatPlanCardText(view: PrivateChatPlanView): string {
  // D-20261130-05: a conditional exit shows the owner's condition words and sell words apart, each labelled.
  const words = (step: PrivateChatPlanView["steps"][number]): string => (step.condition === undefined ? `"${step.quote}"`
    : `condition "${step.condition}", sell "${step.quote}"`);
  // D-20261130-06: a trading row lists every number it uses with its role, beside the owner's own digits or a words check.
  const numbers = (step: PrivateChatPlanView["steps"][number]): string[] => (step.numbers === undefined ? []
    : step.numbers.length === 0 ? ["   Numbers: none written; this step uses no number of yours."]
      : step.numbers.map((number) => `   - ${number.line}: ${number.written === null ? "written in words, check it" : `your "${number.written}"`}`));
  const rows = view.steps.map((step, index) => {
    // Conformance review N1: a buy row the runner's check refuses shows no yes label and no text saying what its yes does.
    const refusal = chatPlanBuyRefusal(view, index);
    const notes = refusal === undefined ? step.notes : step.notes.filter((note) => !CHAT_PLAN_YES_NOTES.includes(note));
    return [`${index + 1}. [${chatPlanRowLabel(step, refusal !== undefined)}] ${words(step)}`,
      `   ${step.line}`, ...numbers(step), ...notes.map((note) => `   ${PRIVATE_CHAT_PLAN_NOTE_TEXT[note]}`),
      ...(refusal !== undefined ? [`   ${chatPlanBuyRefusedLine(view, refusal)}`] : []),
      ...(step.state !== "not_run" ? [`   Now: ${PRIVATE_CHAT_PLAN_WORK_STATE_TEXT[step.state]}.`] : [])].join("\n");
  });
  const unused = view.unused.length === 0 ? []
    : [`Numbers in your message that no step uses: ${view.unused.map((text) => `"${text}"`).join(", ")}. Check that nothing is missing.`];
  const conflicts = [...new Set(view.conflicts)].map((code) => privateChatPlanConflictText(code));
  const end = view.confirmable
    ? `Type ${CHAT_PLAN_RUN_WORD} to start only the steps marked "now": ${view.reports.map((report) => `the ${report} report`).join(" and ")} for this coin, `
      + `then one summary. Nothing is bought, sold or reserved. This plan expires at ${new Date(view.record.expiresAt).toISOString().slice(11, 16)} UTC.`
    // Conformance review 3: a plan whose only blocker is that it has no report, and which has buy rows (each asked below), never says that
    // nothing can run right above a buy's approval (card text only: blockers are not in either digest).
    : view.blockers.length === 1 && view.blockers[0] === "nothing_now" && chatPlanHasBuyRows(view) ? CHAT_PLAN_BUYS_ONLY_TEXT
      : view.blockers.map((blocker) => PRIVATE_CHAT_PLAN_BLOCKER_TEXT[blocker]).join(" ");
  return ["Your plan, read from your message. Each step shows your own words and what the program would do.", ...rows, ...unused, ...conflicts, end]
    .join("\n");
}

/** Closed validation of a card that arrived from a reply line; anything else is dropped. */
export function parseCockpitCard(value: unknown): CockpitCard | undefined { return parseSetupCard(value); }
