/** 0.13.0 U3 (UX spec 2.8, 3.2, 3.5; runner B1): the cockpit's chat plumbing for the first setup and its notice row.
 * - The setup line (runner/setup-guide.ts) goes first in a chat message while the first setup is open, naming the step the card is at and the
 *   mode chosen on it; the runner removes it before the job is stored and gives the model that step's guide entry. Draft answers never go.
 * - The notice row maps the chat session's states to owner words (the session's own texts stay, the line chat shares them). Text only. */
import { SETUP_EXPLAIN_REQUEST, setupLineText, setupStepFirstQuestion, type SetupModeWord, type SetupQuestionId } from "../runner/setup-guide.js";
import { privateBrainErrorMessage, type PrivateChatView } from "../runner/private-brain-ui.js";
import type { SetupDraftEntry } from "./cockpit-setup-draft.js";

/** The steps whose opening the agent explains once (steps 1 to 5 run before the chat exists). */
export const COCKPIT_EXPLAINED_STEPS: readonly number[] = Object.freeze([6, 7, 8, 9, 10]);
/** The chat message with the setup line first (and the reply-language note after it, when one is set). */
export function cockpitSetupMessage(id: SetupQuestionId, mode: SetupModeWord, languageNote: string, text: string): string {
  return `${setupLineText({ id, mode })}\n${languageNote}${text}`;
}
/** U3 (spec 2.8): the code-built opening request of a step, or undefined for a step the agent does not open. */
export function cockpitOpeningMessage(step: number, mode: SetupModeWord, languageNote: string): string | undefined {
  const id = COCKPIT_EXPLAINED_STEPS.includes(step) ? setupStepFirstQuestion(step) : undefined;
  return id ? cockpitSetupMessage(id, mode, languageNote, SETUP_EXPLAIN_REQUEST) : undefined;
}
/** The mode the owner answered on the card, in answer order: the mode question (cockpit-setup.ts SETUP_MODE_QUESTION, `mode [1-2]`: 1 AI
 * mode, 2 Rules only), and a later "nothing to judge" choice 2 (Rules only, cockpit-setup.ts SETUP_READINGS_NOTHING_JUDGED_RULES), which
 * switches an AI-mode strategy to Rules only; `mode not chosen` before any of them. */
export function setupDraftMode(entries: readonly SetupDraftEntry[]): SetupModeWord {
  let mode: SetupModeWord = "mode not chosen";
  for (const entry of entries) {
    const answer = entry.answer.trim();
    if (/^mode \[/.test(entry.label.trim())) mode = answer === "1" ? "AI mode" : answer === "2" ? "Rules only" : mode;
    else if (answer === "2" && /^What now\? \[/.test(entry.label.trim()) && entry.context.includes(NOTHING_JUDGED_RULES)) mode = "Rules only";
  }
  return mode;
}
/** The card's "nothing to judge" Rules only line (cockpit-setup.ts SETUP_READINGS_NOTHING_JUDGED_RULES, without its indent). */
const NOTHING_JUDGED_RULES = "Rules only: the program runs this strategy exactly as written.";

/** U3 (B1, D-20261205-04): the owner's chat waits behind at most the signal check running now. */
export const COCKPIT_CHAT_QUEUED_TEXT = "Waiting behind one AI check; your message goes next.";
export const COCKPIT_CHAT_THINKING_TEXT = "Your agent is thinking…";
/** Conformance review 20 (UX spec 3.5, A-21): /check is hidden, so the waiting row names none; the cockpit reads the reply again by itself
 * (CockpitScreen, COCKPIT_CHAT_RECHECK_MS). */
export const COCKPIT_CHAT_WAITING_TEXT = "Still waiting for your agent. It is checked again by itself; nothing is sent twice.";
/** Conformance review residual 20: the session's unknown phase (a reply that could not be read or matched) is read again by itself in the
 * cockpit too (CockpitScreen), so its notice names no hidden command. */
export const COCKPIT_CHAT_UNKNOWN_TEXT = "Your agent's last reply could not be read just now. It is read again by itself; nothing is sent twice.";
/** Residual 20: the runner has no record of the last message (job not found); nothing resends it. Leaving and starting balchemy again opens
 * a new chat (the runner keeps running). UX recheck S1: the notice row shows two wrapped rows (CockpitScreen), so this fits two rows of the
 * main column from 60 columns, and its next step comes first, so even the 40-column floor shows it whole. */
export const COCKPIT_CHAT_NOT_FOUND_TEXT = "To chat again, leave with Ctrl+Q and start balchemy again: your runner has no record of your last message.";
/** The phases in which the cockpit reads the same job again by itself (a read only; nothing is sent). */
export function cockpitChatRereads(view: Pick<PrivateChatView, "phase" | "jobId">): boolean {
  return (view.phase === "waiting" || view.phase === "unknown") && view.jobId !== undefined;
}
/** How long the cockpit waits in the session's waiting phase before it reads the same job again (a read only; nothing is sent). */
export const COCKPIT_CHAT_RECHECK_MS = 15_000;
/** Conformance review 19 (UX spec 2.8): the code-built line (label Balchemy, no model call) the first time step 6 opens on the setup card. */
export const COCKPIT_SETUP_REST_TEXT = "Steps 1 to 5 are done. Five steps are left: Strategy, Limits, Sources and buy size, Fund, Confirm and start. "
  + "Each one is a card with one question at a time. To ask your agent anything, press Ctrl+E, type your question, and Ctrl+E brings you back. "
  + "Nothing is saved until you type the confirmation in step 10.";
export const COCKPIT_MODEL_LOCKED_TEXT = "Your AI model is locked. Press Ctrl+E to unlock it.";
/** The notice row of the chat (spec 3.5 table): `explaining` is the step whose opening request is being answered. */
export function cockpitChatNotice(view: PrivateChatView, explaining?: number): string {
  if (view.phase === "pending" && view.job?.state === "queued") return COCKPIT_CHAT_QUEUED_TEXT;
  if (view.phase === "pending" && view.job?.state === "running") return explaining !== undefined ? `Your agent is explaining step ${explaining}…` : COCKPIT_CHAT_THINKING_TEXT;
  if (view.phase === "waiting") return COCKPIT_CHAT_WAITING_TEXT;
  if (view.phase === "unknown") return view.retryAllowed ? COCKPIT_CHAT_NOT_FOUND_TEXT : COCKPIT_CHAT_UNKNOWN_TEXT;
  if (view.phase === "blocked" && view.model?.state === "locked" && view.notice === privateBrainErrorMessage("model_locked")) return COCKPIT_MODEL_LOCKED_TEXT;
  // The reply itself is the signal that it is complete.
  if (view.phase === "ready" && view.job?.state === "completed") return "";
  return view.notice;
}
/** Why a typed message was not sent (it stays on the prompt). */
export function cockpitChatRefusal(view: PrivateChatView): string {
  if (view.phase === "pending") return "Your agent is still answering. Wait for the reply, then send again.";
  if (view.phase === "blocked") return cockpitChatNotice(view);
  if (view.phase === "loading") return "Your agent is still connecting. Send again in a moment.";
  // Residual 20 (spec 3.5, A-21): no hidden command; the cockpit reads the same job again by itself.
  if (view.phase === "unknown" && view.retryAllowed) return COCKPIT_CHAT_NOT_FOUND_TEXT;
  return "Your agent's last reply is not confirmed yet. It is read again by itself; send your message again once it shows.";
}
