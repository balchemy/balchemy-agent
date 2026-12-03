/** Cockpit UX T6 (design of 26 Nov 2026, screen 5a): the numbers of an agent's strategy draft compared with what the owner typed. The model
 * must not bring money numbers of its own: a number the owner did not type is marked `!` and needs a typed `keep` before the unchanged
 * typed CONFIRM, and a buy amount the owner did not type is never taken from a draft (the draft is refused; the buy size stays the owner's).
 * Code only; nothing here reads or sends anything. */

import { BEHAVIOR_RULE_NUMBERS_UNCHECKED, behaviorRuleForeignNumbers, behaviorRuleOwnerTypedAmount, behaviorRuleOwnerTypedWithUnit,
  behaviorRuleWrittenNumbers, type BehaviorRuleWrittenNumber } from "@balchemyai/agent-rules";

/* Agent language layer L3 (design 2.3): the owner-number scanners moved to @balchemyai/agent-rules (behavior-rule-readings.ts), so the
 * runner's reading validator and this cockpit read numbers with one implementation. This file keeps its exported names as a re-export shim,
 * so its callers and its pinned tests stay unchanged. Review F1 (compatibility digits read after NFKD, unreadable digits always need the
 * keep), review F4 (an amount is the owner's only written right before its unit) and the D-20261129-06/-17 unit rule hold there unchanged. */

/** One number as written in a text ("10k", "$10,000", "0,05", "15%") with its value in plain decimal form ("10000", "0.05", "15"). */
export type DraftNumber = BehaviorRuleWrittenNumber;
/** Every number written in a text, in order (compatibility digits read as the compiler reads them). */
export const draftNumbers: (text: string) => DraftNumber[] = behaviorRuleWrittenNumbers;
/** Review F1: the marker of a draft whose text could not be read or checked (it always needs the keep); the same frozen object as the
 * shared module's marker. */
export const DRAFT_UNCHECKED: DraftNumber = BEHAVIOR_RULE_NUMBERS_UNCHECKED;
/** The numbers of the draft the owner did not type, each once, in draft order. A draft number is the owner's when the owner wrote the same
 * token, or when every value the compiler may read it as is a value the owner wrote. Fails closed: a draft whose text cannot be read is one
 * unchecked item, and every run of digits that are still not ASCII after NFKD is foreign. */
export const draftForeignNumbers: (ownerText: string, draftText: string | undefined) => DraftNumber[] = behaviorRuleForeignNumbers;
/** Whether the owner's own text holds this amount written next to its unit ("0.05 SOL", "0,05 sol"): review F4. */
export const ownerTypedAmount: (ownerText: string, amount: string, unit?: "SOL" | "ETH") => boolean = behaviorRuleOwnerTypedAmount;
/** Delivery 3a-2 (D-20261129-06, D-20261129-17): whether the owner's own text holds this number written with its unit (percent, minutes or
 * hours; a bare "m" or "h" is never one). Fails closed: a value that is not one plain decimal is never the owner's. */
export const ownerTypedWithUnit: (ownerText: string, value: string, unit: "percent" | "minutes" | "hours") => boolean = behaviorRuleOwnerTypedWithUnit;

/** The typed answer that keeps a draft with numbers the owner did not type (compared exactly; any other answer cancels). */
export const DRAFT_KEEP_ANSWER = "keep";
export const DRAFT_LABEL = "Agent's draft (check it before you keep it):";
/** The `!` lines under a draft, one per number the owner did not type. */
export function draftForeignLines(numbers: readonly DraftNumber[]): string[] {
  return numbers.map((item) => (item === DRAFT_UNCHECKED || item.value === DRAFT_UNCHECKED.value
    ? "  ! The draft's text could not be read, so its numbers could not be checked against yours."
    : `  ! ${item.text} is the agent's number. You did not type it.`));
}
export const DRAFT_KEEP_TEXT = `The numbers marked ! come from the agent, not from you. Type ${DRAFT_KEEP_ANSWER} to use this draft anyway; any other answer cancels and saves nothing.`;
/** Review F4: said in the review, before the command's own CONFIRM instruction, so the owner knows the keep comes first. */
export const DRAFT_KEEP_FIRST_TEXT = `The numbers marked ! come from the agent, not from you. You will be asked to type ${DRAFT_KEEP_ANSWER} first, then the confirmation.`;
/** The refusal of a draft that sets a buy amount the owner did not type. */
export function draftAmountRefusal(amountSol: string): string {
  return `The agent's draft sets a buy amount of ${amountSol} SOL, which you did not type. A buy amount is never taken from a draft, so nothing was saved. `
    + "Tell the agent the amount yourself, or leave it out of the strategy and set the buy size in Settings.";
}
/** Review F4: the refusal of a draft whose DCA amount or DCA total the owner did not type (with its unit). */
export function draftDcaRefusal(amount: string, unit: string): string {
  return `The agent's draft sets a DCA amount of ${amount} ${unit}, which you did not type. An amount is never taken from a draft, so nothing was saved. `
    + "Tell the agent the amount yourself, or leave DCA out of the strategy.";
}
