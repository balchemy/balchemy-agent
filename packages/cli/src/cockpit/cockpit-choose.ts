/** 0.13.0 U1 (UX spec 1.3): the one numbered-choice widget. Each option is a number, a short label and a one-line effect (what happens,
 * not what the option is called); the number is the answer. A default exists only when the prompt shows `Enter = n`: without one, an
 * empty Enter changes nothing and asks again. An answer that is not a listed number shows one line and asks again; it never leaves.
 * Order rule (callers): the option that continues or keeps comes first; the one that rewrites, skips or leaves comes last.
 * Built on `write` and `question` (or `ask` for a plain io), so it runs in a card and in a plain spec harness alike. */
import type { CockpitIo } from "./cockpit-flow.js";

export interface ChoiceOption { label: string; effect: string }
/** `chosen`: the 0-based option. `back`/`pause`: Esc or Ctrl+E on a setup question (`io.question`). Null: the card closed. */
export type ChoiceResult = { kind: "chosen"; index: number } | { kind: "back"; typed: string } | { kind: "pause"; typed: string } | null;

export const CHOICES_HEADING = "YOUR CHOICES";
/** The label column: the longest label plus two spaces, at most 28 columns. */
const LABEL_MAX = 28;
export function choiceLines(options: readonly ChoiceOption[]): string[] {
  const column = Math.min(LABEL_MAX, Math.max(...options.map((option) => Array.from(option.label).length)) + 2);
  // A label longer than the column keeps two spaces before its effect (never run together).
  return [CHOICES_HEADING, ...options.map((option, index) => `  ${String(index + 1).padStart(String(options.length).length)}  `
    + `${option.label.padEnd(Math.max(column, Array.from(option.label).length + 2))}${option.effect}`.trimEnd())];
}
/** The prompt: `[1-3]`, or `[1-3, Enter = 1]` when a default exists (`[1]` for one option). */
export function choicePrompt(label: string, count: number, defaultIndex?: number): string {
  return `${label} [${count === 1 ? "1" : `1-${count}`}${defaultIndex !== undefined ? `, Enter = ${defaultIndex + 1}` : ""}]`;
}
export function choiceNoDefault(count: number): string { return `Type a number from 1 to ${count}. Nothing is chosen for you here.`; }
export function choiceNotListed(count: number): string { return `Type a number from 1 to ${count}.`; }
/** The answer as an option index; undefined: not a listed number (an empty answer is the default only when one exists). */
export function readChoice(answer: string, count: number, defaultIndex?: number): number | undefined {
  const typed = answer.trim();
  if (typed === "") return defaultIndex;
  if (!/^\d{1,3}$/.test(typed)) return undefined;
  const index = Number(typed) - 1;
  return index >= 0 && index < count ? index : undefined;
}

/** Writes the choices once, then asks until a listed number (or the default) is typed. */
export async function choose(io: CockpitIo, label: string, options: readonly ChoiceOption[], defaultIndex?: number): Promise<ChoiceResult> {
  await io.write(`\n${choiceLines(options).join("\n")}\n\n`);
  const prompt = choicePrompt(label, options.length, defaultIndex);
  for (;;) {
    let answer: string;
    if (io.question) {
      const reply = await io.question(prompt);
      if (reply === null) return null;
      if (reply.kind !== "answer") return reply;
      answer = reply.text;
    } else {
      const typed = await io.ask(prompt);
      if (typed === null) return null;
      answer = typed;
    }
    const index = readChoice(answer, options.length, defaultIndex);
    if (index !== undefined) return { kind: "chosen", index };
    await io.write(`${answer.trim() === "" ? choiceNoDefault(options.length) : choiceNotListed(options.length)}\n`);
  }
}
