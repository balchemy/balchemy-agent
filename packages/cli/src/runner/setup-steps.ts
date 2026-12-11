/** Cockpit UX T2 (design of 26 Nov 2026, section 2.1): the one canonical list of the first-setup steps the owner sees, per mode (legacy 7,
 * guardrails 8: Safety limits before the Hub visit), and the one "first setup is open" predicate both processes use: the cockpit (which
 * card opens next, whether a chat proposal may open a card) and the runner (whether the chat guide may propose numbers). Read-only. */

export type SetupFlowStepId = "name" | "model" | "wallet" | "limits" | "link" | "strategy" | "fund" | "arm";
export type SetupFlowMode = "legacy" | "guardrails";
export interface SetupFlowStep { id: SetupFlowStepId; title: string }

const NAME: SetupFlowStep = { id: "name", title: "Name" };
const MODEL: SetupFlowStep = { id: "model", title: "AI model" };
const WALLET: SetupFlowStep = { id: "wallet", title: "Trading wallet" };
const LIMITS: SetupFlowStep = { id: "limits", title: "Signed limits" };
const LINK: SetupFlowStep = { id: "link", title: "Link to your Hub account" };
const STRATEGY: SetupFlowStep = { id: "strategy", title: "Strategy" };
const FUND: SetupFlowStep = { id: "fund", title: "Fund the trading wallet" };
const ARM: SetupFlowStep = { id: "arm", title: "Arm" };

export const SETUP_FLOW_STEPS: Readonly<Record<SetupFlowMode, readonly SetupFlowStep[]>> = Object.freeze({
  legacy: Object.freeze([NAME, MODEL, WALLET, LINK, STRATEGY, FUND, ARM]),
  guardrails: Object.freeze([NAME, MODEL, WALLET, LIMITS, LINK, STRATEGY, FUND, ARM]),
});

/** 0.13.0 U1 (UX spec 2.1): the ten steps the owner sees, always ten in both modes (a part that exists in one mode only is a question inside
 * a step). A display table over the stored step ids: `SetupFlowStepId` and `SETUP_FLOW_STEPS` do not change. The guardrails variant keeps its
 * own list. Read-only data. */
export interface SetupDisplayStep { step: number; title: string; stored: SetupFlowStepId }
export const SETUP_DISPLAY_STEPS: readonly SetupDisplayStep[] = Object.freeze([
  { step: 1, title: "Name", stored: "name" }, { step: 2, title: "AI model", stored: "model" }, { step: 3, title: "AI budget", stored: "model" },
  { step: 4, title: "Trading wallet", stored: "wallet" }, { step: 5, title: "Hub link", stored: "link" }, { step: 6, title: "Strategy", stored: "strategy" },
  { step: 7, title: "Limits", stored: "strategy" }, { step: 8, title: "Sources and buy size", stored: "strategy" }, { step: 9, title: "Fund", stored: "fund" },
  { step: 10, title: "Confirm and start", stored: "arm" },
].map((item) => Object.freeze(item as SetupDisplayStep)));
/** The first shown step of a stored step (`limits`, guardrails only, has none). */
export function setupDisplayStepOf(id: SetupFlowStepId): number | undefined {
  return SETUP_DISPLAY_STEPS.find((item) => item.stored === id)?.step;
}

/** The facts the step list is judged by (code-read; `unknown` is never done). */
export interface SetupFlowFacts {
  named: boolean;
  model: boolean | "unknown";
  wallet: boolean | "unknown";
  /** Guardrails mode only: the five limits are signed. */
  limits?: boolean | "unknown";
  linked: boolean | "unknown";
  rules: "empty" | "present" | "unknown";
  funded: boolean | "unknown";
  armed: boolean | "unknown";
}
function done(step: SetupFlowStepId, facts: SetupFlowFacts): boolean {
  switch (step) {
    case "name": return facts.named;
    case "model": return facts.model === true;
    case "wallet": return facts.wallet === true;
    case "limits": return facts.limits === true;
    case "link": return facts.linked === true;
    case "strategy": return facts.rules === "present";
    case "fund": return facts.funded === true;
    case "arm": return facts.armed === true;
  }
}
/** The first step that is not done (in list order), or undefined when every step is done. */
export function nextSetupFlowStep(mode: SetupFlowMode, facts: SetupFlowFacts): SetupFlowStep | undefined {
  return SETUP_FLOW_STEPS[mode].find((step) => !done(step.id, facts));
}
export type SetupFlowState = "done" | "todo" | "unknown";
export interface SetupFlowRow extends SetupFlowStep { state: SetupFlowState }
function stateOf(step: SetupFlowStepId, facts: SetupFlowFacts): SetupFlowState {
  if (done(step, facts)) return "done";
  const value = { name: facts.named, model: facts.model, wallet: facts.wallet, limits: facts.limits, link: facts.linked, strategy: facts.rules,
    fund: facts.funded, arm: facts.armed }[step];
  return value === "unknown" || value === undefined ? "unknown" : "todo";
}
/** T2: every step of a mode's list with its state, in order (the panel checklist, the welcome-back screen and the guide read this). */
export function setupFlowRows(mode: SetupFlowMode, facts: SetupFlowFacts): SetupFlowRow[] {
  return SETUP_FLOW_STEPS[mode].map((step) => ({ ...step, state: stateOf(step.id, facts) }));
}
/** "N of M" of one step in its mode's list (the card title counter), or undefined when the step is not in that list. */
export function setupFlowPosition(mode: SetupFlowMode, id: SetupFlowStepId): string | undefined {
  const steps = SETUP_FLOW_STEPS[mode];
  const index = steps.findIndex((step) => step.id === id);
  return index < 0 ? undefined : `${index + 1} of ${steps.length}`;
}

/** The one setup card (strategy through the batch confirm, then arming) is the next card while no rules are confirmed. An unreadable rules
 * state counts as open. */
export function setupCardOpen(rules: "empty" | "present" | "unknown" | boolean): boolean {
  return rules !== "present" && rules !== true;
}

/** Cockpit UX T7/T8: the money settings the setup card's one summary saves after ONE typed CONFIRM <agent>, in save order (sizing records
 * the rule revision it was set against). `label`: the word the summary and the save progress show. Guardrails mode has no `limits` item
 * (the signed guardrails are the limits). Sources are saved last and are not part of the open predicate (an unreadable catalog leaves
 * them out of the batch, and an older agent may never have saved them); the cockpit keeps an unsaved sources item of its own batch open.
 * Stage K (TK2, plan 12.2 item 8): `budget`, the AI budget, is an item only of an AI-mode batch in which the owner typed a new value
 * (its existing budget save, sealed `["budget"]`); it is not part of the open predicate. */
export type SetupBatchItemId = "rules" | "approval" | "limits" | "sizing" | "budget" | "sources";
export interface SetupBatchItem { id: SetupBatchItemId; label: string }
export const SETUP_BATCH_ITEMS: readonly SetupBatchItem[] = Object.freeze([
  { id: "rules", label: "strategy" }, { id: "approval", label: "trading by itself" }, { id: "limits", label: "limits" },
  { id: "sizing", label: "buy size" }, { id: "budget", label: "AI budget" }, { id: "sources", label: "sources" },
]);

/** Review F-03 (27 Nov 2026), T8: the facts "first setup is open" is judged by. Absent or unknown counts as not saved. */
export interface FirstSetupFacts {
  rules: "empty" | "present" | "unknown" | boolean;
  limits?: "set" | "unset" | "unknown";
  sizing?: "set" | "missing" | "unknown";
}
/** T8: the first setup is open until the setup card has saved its batch (an unreadable fact counts as open): the rules, the spend limits and
 * the buy size. Trading by itself is saved between the rules and the limits, so a batch that stopped after the rules still leaves this
 * open; it is not part of the predicate because every later rule edit returns it to "asks first" (private-rule-store.ts), and a finished
 * agent must not fall back into the first setup for that (its own approval card covers it). While it is open the setup card is the next
 * card (a batch save that stopped part way reopens the same summary with what is already saved and what is left, and a new typed CONFIRM),
 * no chat proposal opens a card or saves a proposal, the mode word is SETUP, and the guide does not propose numbers. */
export function firstSetupOpen(facts: FirstSetupFacts): boolean {
  return setupCardOpen(facts.rules) || facts.limits !== "set" || facts.sizing !== "set";
}
