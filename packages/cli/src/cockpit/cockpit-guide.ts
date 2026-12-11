/** 0.13.0 U2 (UX spec 1.2, 3.1): one setup question drawn from its guide entry (runner/setup-guide.ts), always with the same headings in the
 * same order: `Question y of n · <label>` (when asked), `WHAT THIS IS`, then `YOUR CHOICES` (numbered options with their effects) or
 * `WHAT HAPPENS` (a typed value), then `EXAMPLE`. A heading with nothing under it is left out. The "More about this step" lines are the
 * card's details block (card-host CARD_DETAILS): hidden until `?` on an empty line or Tab shows them. Text only; nothing is asked here. */
import { CARD_DETAILS } from "../tui/cockpit/card-host.js";
import { SETUP_STEP_GUIDE, setupGuideText, type SetupGuideChoice, type SetupQuestionId } from "../runner/setup-guide.js";
import { choiceLines } from "./cockpit-choose.js";

export const GUIDE_MORE_HEADING = "MORE ABOUT THIS STEP";
export interface GuideBlockOptions {
  /** The question's place in its step: `Question 2 of 6` (`count` above 1), or `Question 2` when the count depends on later answers. */
  index?: number; count?: number;
  /** Draw `YOUR CHOICES` from these (default: the entry's own choices); the caller then asks with choicePrompt. */
  choices?: readonly SetupGuideChoice[];
  /** Lines added under `WHAT HAPPENS` (facts only the caller knows: a ceiling, a current value). */
  facts?: readonly string[];
  /** Leave out the example (a re-asked question shows it once). */
  noExample?: true;
  /** A multi-select (the sources): what happens is shown under the choices too (the costs and where other sources are added). */
  happensWithChoices?: true;
}
/** The question's block as card text (starts and ends with a blank line). */
export function guideBlock(id: SetupQuestionId, options: GuideBlockOptions = {}): string {
  const entry = SETUP_STEP_GUIDE[id];
  const lines: string[] = [""];
  if (options.index !== undefined) {
    lines.push(options.count !== undefined && options.count > 1 ? `Question ${options.index} of ${options.count} · ${entry.question}`
      : `Question ${options.index} · ${entry.question}`, "");
  }
  lines.push("WHAT THIS IS", entry.purpose);
  const choices = options.choices ?? entry.choices;
  const happens = [...(entry.happens ?? []), ...(options.facts ?? [])];
  if (choices?.length) {
    lines.push("", ...choiceLines(choices));
    if (options.happensWithChoices && happens.length) lines.push("", ...happens.map((line) => `· ${line}`));
  } else if (happens.length) lines.push("", "WHAT HAPPENS", ...happens.map((line) => (happens.length > 1 ? `· ${line}` : line)));
  if (entry.example && !options.noExample) {
    lines.push("", `EXAMPLE${entry.example.label ? ` (${entry.example.label})` : ""}`, ...entry.example.lines.map((line) => `  ${line}`));
  }
  return [...lines, ...guideMoreLines(id), ""].join("\n") + "\n";
}
/** The "More about this step" lines (details-marked: shown only after `?` or Tab). */
export function guideMoreLines(id: SetupQuestionId): string[] {
  const entry = SETUP_STEP_GUIDE[id];
  return [`${CARD_DETAILS}${GUIDE_MORE_HEADING} · ${entry.title} · ${entry.question}`, ...entry.more.map((line) => `${CARD_DETAILS}  ${line}`),
    `${CARD_DETAILS}  ${entry.proceed}`];
}
/** The code-built reply in the chat (a paused setup card, or no model call possible): the step explanation from the guide. */
export function guideReply(id: SetupQuestionId): string { return setupGuideText(id); }
/** The guide entry of a setup card question, from the label its input line shows (a paused card's chip names it); undefined for a label that
 * is not a setup question (a typed phrase, a "what now" choice). Label forms: cockpit-setup.ts and cockpit-judgment.ts. */
const QUESTION_LABELS: ReadonlyArray<readonly [RegExp, SetupQuestionId]> = [[/^mode \[/, "strategy.mode"], [/^strategy$/, "strategy.text"],
  [/^Stop-loss, percent/, "limits.stop_loss"], [/^Max per buy/, "limits.per_buy"], [/^Max per day/, "limits.per_day"], [/^Max coins at once/, "limits.max_coins"],
  [/^Max in open trades/, "limits.open_total"], [/^Daily loss stop/, "limits.daily_loss"], [/^Sources by number/, "sources.pick"],
  [/^(?:Buy size|Each buy)/, "sources.buy_size"], [/^Program rule or AI judgment/, "strategy.filters"],
  [/^(?:Is the reading right|Remove it or keep it)/, "strategy.readings"]];
/** `step`: the setup card's step (its io.step), when known. Conformance review 21: the stop-loss question has one label in both modes; asked
 * in step 6 it is the Rules-only strategy's missing stop-loss (strategy.stop), in step 7 the AI-mode limit (limits.stop_loss). */
export function guideIdForQuestion(label: string, step?: number): SetupQuestionId | undefined {
  const id = QUESTION_LABELS.find(([pattern]) => pattern.test(label.trim()))?.[1];
  return id === "limits.stop_loss" && step === 6 ? "strategy.stop" : id;
}
