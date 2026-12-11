/** 0.13.0 U1 (UX spec 1.6, 1.7): the setup card's draft, memory only. The setup steps are linear code (cockpit-setup.ts), so the card is
 * resumed by replaying the owner's own answers in order instead of rewriting the steps:
 * - Every visible answer of a setup question (`ask`, `edit`) is kept with its question label and the text the card wrote right before it.
 * - A later run of the card answers those questions by itself while the label and the text before it are exactly the same; the first
 *   difference (a balance, a reading, a changed earlier answer) ends the replay and the card asks again from there, its input filled with
 *   the earlier answer. A typed safety word (keep, yes, CHANGE, START, CONFIRM, ARM, ...) is never answered by itself and never prefilled.
 * - Never kept: a secret, the summary's typed phrase (`review`), and anything after the summary was answered (the saves). From then on the
 *   io passes everything through unchanged.
 * - Esc on a question ends the run with `back` (the question before it), Ctrl+E with `pause` (the chat takes the input); the card's own
 *   leave text is not shown then, because nothing left. Nothing here saves, sends or reads anything. */
import type { CockpitIo, StepReply } from "./cockpit-flow.js";
import type { ChoiceOption } from "./cockpit-choose.js";

export interface SetupDraftEntry { label: string; context: string; answer: string }
export interface SetupDraft {
  /** The answers in question order (after an Esc back, the later ones stay for the prefill only). */
  entries: SetupDraftEntry[];
  /** How many of `entries` the next run answers by itself; the question after them is asked. */
  replay: number;
  /** The input of that asked question starts with this (what was typed when the card paused, or the earlier answer after Esc). */
  typed?: string;
  /** The question the card paused at, as its label reads (the chat's chip names it). */
  question?: string;
}
/** What the chat shows of a paused setup card: the question it waits at and how many answers are kept (not saved). */
/** `typed` (U5, spec 7.1): the kept answers that are numbers, `none` or number lists, by their question's fixed name (never a secret, never a
 * strategy text or a typed phrase). */
export interface SetupPausedView { question: string; answers: number; typed?: readonly { label: string; value: string }[] }
export type SetupDraftSignal = { kind: "back" | "pause"; typed: string; index: number; label: string };

/** Typed safety words: never answered by the replay and never put in an input by itself. */
const SAFETY_WORDS = /^(?:keep|yes|y|no|n|change|start(?:\s.*)?|confirm(?:\s.*)?|arm(?:\s.*)?|set limits|budget|resume|run|shutdown|set aside)$/i;
export function setupDraftReplayable(answer: string): boolean { return !SAFETY_WORDS.test(answer.trim()); }
export function emptySetupDraft(): SetupDraft { return { entries: [], replay: 0 }; }

export interface SetupDraftRun {
  /** The io the setup card runs with. */
  readonly io: CockpitIo;
  /** Esc or Ctrl+E ended the run (the card left; nothing was saved). */
  signal(): SetupDraftSignal | undefined;
  /** The summary was answered: the saves may have started, so nothing is repeated by itself and "Try again" is never offered. */
  confirmReached(): boolean;
  /** A prompt was closed (null: the card closed, or Esc on a command's prompt). */
  closed(): boolean;
  /** The answers of this run, in order. */
  entries(): SetupDraftEntry[];
  /** Shows what the card wrote after the last replayed answer (a failure's reason) when the run ended inside the replay. */
  flush(): Promise<void>;
}

export function setupDraftRun(base: CockpitIo, draft: SetupDraft): SetupDraftRun {
  const log: SetupDraftEntry[] = [];
  let replaying = draft.replay > 0;
  /** The text written since the last question (the question's own explanation). */
  let context = "";
  let signal: SetupDraftSignal | undefined;
  let confirm = false, closed = false;
  const stepped = base.question !== undefined;
  /** Ends the replay: the question being asked shows the text written right before it. */
  const live = async (written: string): Promise<void> => { if (!replaying) return; replaying = false; if (written) await base.write(written); };
  const ended = (reply: StepReply | null, label: string): string | null => {
    if (reply === null) { closed = true; return null; }
    if (reply.kind === "answer") return reply.text;
    signal = { kind: reply.kind, typed: reply.typed, index: log.length, label };
    return null;
  };
  const answer = async (label: string, initial: string | undefined): Promise<string | null> => {
    if (signal) return null;
    if (confirm) return initial !== undefined && base.edit ? base.edit(label, initial) : base.ask(label);
    const written = context; context = "";
    const index = log.length;
    const prior = draft.entries[index];
    if (replaying && index < draft.replay && prior && prior.label === label && prior.context === written && setupDraftReplayable(prior.answer)) {
      log.push(prior);
      // The last replayed answer: from here on the card draws as it goes (a wait or a reading before the next question is shown).
      if (log.length >= draft.replay) replaying = false;
      return prior.answer;
    }
    await live(written);
    let text: string | null;
    if (stepped) {
      const kept = index === draft.replay && draft.typed !== undefined ? draft.typed
        : prior && prior.label === label && setupDraftReplayable(prior.answer) ? prior.answer : undefined;
      const start = kept ?? initial;
      text = ended(await base.question!(label, start !== undefined && start !== "" ? { initial: start } : {}), label);
    } else {
      text = initial !== undefined && base.edit ? await base.edit(label, initial) : await base.ask(label);
      if (text === null) closed = true;
    }
    if (text !== null) log.push({ label, context: written, answer: text });
    return text;
  };
  const io: CockpitIo = {
    write: async (text) => {
      if (signal) return;
      if (confirm) { await base.write(text); return; }
      context += text;
      if (!replaying) await base.write(text);
    },
    ask: (question) => answer(question, undefined),
    secret: async (question) => {
      if (signal) return null;
      const written = context; context = "";
      if (!confirm) await live(written);
      const text = await base.secret(question);
      if (text === null) closed = true;
      return text;
    },
    edit: (question, initial) => answer(question, initial),
    review: async (text, question) => {
      if (signal) return null;
      const written = context; context = "";
      await live(written);
      if (confirm || !stepped) {
        confirm = true;
        const typed = base.review ? await base.review(text, question) : (await base.write(text), await base.ask(question));
        if (typed === null) closed = true;
        return typed;
      }
      const typed = ended(await base.question!(question, { review: text }), question);
      if (typed !== null || !signal) confirm = true;
      return typed;
    },
    ...(base.agent ? { agent: (agentId: string) => base.agent!(agentId) } : {}),
    ...(base.step ? { step: (step: number) => { if (!signal) base.step!(step); } } : {}),
    ...(base.card ? { card: (meta: Parameters<NonNullable<CockpitIo["card"]>>[0]) => base.card!(meta) } : {}),
  };
  const flush = async (): Promise<void> => { const written = context; context = ""; if (!signal) await live(written); };
  return { io, signal: () => signal, confirmReached: () => confirm, closed: () => closed, entries: () => [...log], flush };
}

/** The draft after a run that ended with Esc or Ctrl+E (null: Esc at the first question, which pauses the card instead). */
export function setupDraftAfter(draft: SetupDraft, run: SetupDraftRun): SetupDraft | undefined {
  const signal = run.signal();
  if (!signal) return undefined;
  const log = run.entries();
  if (signal.kind === "back" && signal.index > 0) {
    // Back one question: it is asked again with its earlier answer in the input; the later answers stay for the prefill.
    const previous = log[signal.index - 1]!;
    return { entries: [...log, ...draft.entries.slice(log.length)], replay: signal.index - 1,
      ...(setupDraftReplayable(previous.answer) ? { typed: previous.answer } : {}) };
  }
  // Pause (Ctrl+E, or Esc at the first question): the card resumes at the same question with what was typed.
  return { entries: [...log, ...draft.entries.slice(log.length)], replay: signal.index, typed: signal.typed, question: signal.label };
}
/** The draft that answers every kept answer again ("Try again" after a recoverable failure). */
export function setupDraftRetry(run: SetupDraftRun): SetupDraft {
  const log = run.entries();
  return { entries: log, replay: log.length };
}
/** The draft that goes back to the last answered question ("Change my answer"). */
export function setupDraftChange(run: SetupDraftRun): SetupDraft {
  const log = run.entries();
  const last = log[log.length - 1];
  return last ? { entries: log, replay: log.length - 1, ...(setupDraftReplayable(last.answer) ? { typed: last.answer } : {}) } : { entries: [], replay: 0 };
}
/** U5: the questions whose answers the pane lists (limits, buy size, sources by number), by the fixed name each question starts with; a
 * choice such as "What now?" is never listed. The row is named by that fixed name (never the unit or the [Enter = ...] hint). */
const TYPED_LABELS = /^(Max per buy|Max per day|Max in open trades|Max coins at once|Daily loss stop|Stop-loss(?=, percent)|Buy size|Sources(?= by number))\b/;
/** The chip of a paused setup card. Its label is the card's own question, cut to its first line. */
export function setupPausedView(draft: SetupDraft | undefined): SetupPausedView | undefined {
  if (!draft || draft.question === undefined) return undefined;
  const answers = Math.min(draft.replay, draft.entries.length);
  const label = (text: string): string => text.replace(/[\s:>]+$/, "").split("\n")[0]!.trim();
  // A question asked again (a refused answer) keeps only its last answer, in the place it was first asked.
  const rows = new Map<string, string>();
  for (const entry of draft.entries.slice(0, answers)) {
    const name = TYPED_LABELS.exec(label(entry.label))?.[1];
    if (name && setupLooksLikeAnswer(entry.answer)) rows.set(name, entry.answer.trim().slice(0, 24));
  }
  const typed = [...rows].map(([name, value]) => ({ label: name, value }));
  return { question: label(draft.question), answers, ...(typed.length ? { typed } : {}) };
}
/** One chip row: `▸ Setup paused at "Max per day" · 1 answer kept, not saved · Ctrl+E returns`. */
export function setupPausedChip(view: SetupPausedView): string {
  const kept = view.answers === 0 ? "no answer kept yet" : `${view.answers} answer${view.answers === 1 ? "" : "s"} kept, not saved`;
  return `Setup paused at "${view.question}" · ${kept} · Ctrl+E returns`;
}
/** A chat message that is only a value for the paused question: answered by code, never sent to the model (spec 1.6, A-37). */
export const SETUP_ANSWER_IN_CHAT = "That looks like an answer for the card. Press Ctrl+E and type it there. Nothing was saved.";
export function setupLooksLikeAnswer(text: string): boolean {
  return /^(?:\$?\d+(?:[.,]\d+)?\s*(?:%|sol|usd)?|none|\d+(?:\s*,\s*\d+)+)$/i.test(text.trim());
}
/** The result row of a paused setup card (the chip names the question). */
export const SETUP_PAUSED_ROW = "Setup paused. Your answers are kept, not saved. Ctrl+E returns to the card.";
/** Spec 1.7: under a recoverable failure's own sentence. */
export const SETUP_FAILURE_KEPT = "Your answers are kept. Nothing was saved or sent.";
export const SETUP_FAILURE_CHOICES: readonly ChoiceOption[] = Object.freeze([
  { label: "Try again", effect: "Run this step again with your answers." },
  { label: "Change my answer", effect: "Back to the last question, with your answer in the input." },
  { label: "Ask my agent", effect: "Go to the chat. Ctrl+E brings you back here." },
]);
