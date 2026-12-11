/** Read-only setup state of one local agent: the eight setup steps in the owner-approved order (Phase 2, 19 Nov 2026), and whether each
 * one is done. The chat cockpit (owner decision of 16 Nov 2026) uses it as its setup checklist and to choose the next step.
 * Nothing here changes anything. "Done" for every step is not "ready to arm": the arming precheck stays the final word
 * (stop-loss, executable rules, the owner's wallet approval, open trades). */
import type { PrivateSetupRpc } from "./private-setup-context.js";
import { SETUP_DISPLAY_STEPS, setupFlowRows, type SetupFlowFacts, type SetupFlowMode, type SetupFlowRow, type SetupFlowState } from "./setup-steps.js";

export type SetupWalletState = "absent" | "held" | "locked" | "unlocked" | "unavailable";
export type SetupBindingState = "bound" | "unbound" | "revoked" | "held" | "unavailable";
/** Read-only state readers; production wiring is setup-state-readers.ts, tests inject fakes. */
export interface SetupStateReaders {
  inspect(agentId: string): Promise<{ process: "running" | "stopped"; agents: readonly string[] }>;
  pairing(agentId: string): Promise<"paired" | "awaiting_confirmation" | "unpaired">;
  model(agentId: string): Promise<{ ready: boolean; saved: boolean | "unavailable" }>;
  wallet(agentId: string): Promise<{ wallet: SetupWalletState; binding: SetupBindingState }>;
  /** Owner decision of 17 Nov 2026: Balchemy provides the connection (`balchemy`, or `waiting` while it is set up); the owner's own
   * endpoint (`own`) is optional. */
  rpc(agentId: string): Promise<PrivateSetupRpc>;
  limits(agentId: string): Promise<"unset" | "set">;
  rules(agentId: string): Promise<"empty" | "present">;
  /** Whether the confirmed rules let the agent trade automatically within the caps (arming refuses otherwise). */
  rulesApproval(agentId: string): Promise<"automatic" | "required">;
  sizing(agentId: string): Promise<"missing" | "set">;
  /** Phase 2: whether the owner set the daily AI budget (the default $5 counts as set once confirmed in setup). Optional: without it the
   * budget row is unknown. */
  budget?(agentId: string): Promise<"default" | "set">;
}

/** Cockpit UX T2: the eight facts below are what the code READS; the owner's step list is setup-steps.ts SETUP_FLOW_STEPS (legacy 7,
 * guardrails 8), derived from these facts by setupFlowFacts. Every screen that names setup steps (the panel checklist, the welcome-back
 * screen, the step cards' "Setup · N of M" and the guide's position) reads that list, never this one. */
/** Phase 2 order (owner decision of 19 Nov 2026): the model and its daily budget, then the trading wallet BEFORE the one Hub visit (so the
 * Hub page never waits for it), then what the agent does. The Solana connection is Balchemy's and is no setup step (an own RPC is an
 * advanced setting only). Rules come before the buy size (sizing records the rule revision it was set against). */
const SETUP_READ_STEPS = [
  { id: "runner", title: "Start the runner" }, { id: "model", title: "Connect an AI model" }, { id: "budget", title: "AI budget" },
  { id: "wallet", title: "Trading wallet" }, { id: "link", title: "Link it to your Hub account" }, { id: "rules", title: "Trading rules" },
  { id: "limits", title: "Spend limits" }, { id: "sizing", title: "Buy size" },
] as const;
/** The id of one read fact; every reader of the checklist names a fact by this id, never by a bare position. */
export type SetupReadId = typeof SETUP_READ_STEPS[number]["id"];
const SETUP_READ_IDS: readonly SetupReadId[] = SETUP_READ_STEPS.map((step) => step.id);
export const SETUP_STEPS: readonly string[] = SETUP_READ_STEPS.map((step) => step.title);
/** The position of a read fact in the array readSetupChecklist returns (the one place that maps an id to a position). */
export function setupReadIndex(id: SetupReadId): number { return SETUP_READ_IDS.indexOf(id); }
/** Index of the first step the chat and its cards cover (rules, limits, buy size). */
export const SETUP_CHAT_STEP = setupReadIndex("rules");
const TOTAL = SETUP_STEPS.length;
/** Owner-approved suggestions (16 Nov 2026). Each is only a default answer; the unchanged typed confirmation of its
 * command still follows. Slippage is not asked in setup (A1, owner decision of 22 Nov 2026): 100 bps (1%) applies and Settings >
 * Advanced changes it. The suggested starter rules are gone (A1): they named "new pairs", which holds every buy; the setup card shows
 * example directives instead (cockpit-setup.ts SETUP_EXAMPLE_DIRECTIVES). */
export const SETUP_DEFAULTS = Object.freeze({
  perTrade: "0.1", daily: "0.5", amountSol: "0.05", slippageBps: "100",
});
export type SetupStepState = "done" | "todo" | "unknown";

/** The state of every step, in order. A reader that fails gives `unknown`; while the runner is not running every later
 * step is `unknown`. */
export async function readSetupChecklist(agentId: string, readers: SetupStateReaders): Promise<SetupStepState[]> {
  const read = async (check: () => Promise<boolean>): Promise<SetupStepState> => {
    try { return await check() ? "done" : "todo"; } catch { return "unknown"; }
  };
  const runner = await read(async () => { const state = await readers.inspect(agentId); return state.process === "running" && state.agents.includes(agentId); });
  const budget = readers.budget;
  const facts: Record<SetupReadId, SetupStepState> = runner !== "done"
    ? { runner, model: "unknown", budget: "unknown", wallet: "unknown", link: "unknown", rules: "unknown", limits: "unknown", sizing: "unknown" }
    : {
      runner,
      model: await read(async () => (await readers.model(agentId)).ready),
      budget: budget ? await read(async () => await budget(agentId) === "set") : "unknown",
      wallet: await read(async () => (await readers.wallet(agentId)).wallet === "unlocked"),
      link: await read(async () => await readers.pairing(agentId) === "paired" && (await readers.wallet(agentId)).binding === "bound"),
      rules: await read(async () => await readers.rules(agentId) === "present" && await readers.rulesApproval(agentId) === "automatic"),
      limits: await read(async () => await readers.limits(agentId) === "set"),
      sizing: await read(async () => await readers.sizing(agentId) === "set"),
    };
  return SETUP_READ_IDS.map((id) => facts[id]);
}

export function formatSetupChecklist(agentId: string, states: readonly SetupStepState[]): string {
  const mark = { done: "✓", todo: "·", unknown: "?" } as const;
  return [`Setup checklist for ${agentId} (the ${TOTAL} setup steps; arming re-checks everything itself):`,
    ...SETUP_STEPS.map((title, index) => `  ${mark[states[index] ?? "unknown"]} ${index + 1}. ${title}`), ""].join("\n");
}

/** T2: the facts of the owner's step list from the eight read facts above, plus what only the caller knows: whether the trading wallet
 * holds SOL (`funded`), whether the agent is armed, and in guardrails mode whether the five limits are signed. The model step includes its
 * daily AI budget (screen 2); the strategy step is the setup card's batch (rules with trading by itself, spend limits, buy size). A missing
 * or unknown fact is unknown, never done. */
export function setupFlowFacts(checklist: readonly SetupStepState[], extra: { funded?: boolean | "unknown"; armed?: boolean | "unknown";
  limits?: boolean | "unknown" } = {}): SetupFlowFacts {
  const at = (id: SetupReadId): SetupStepState => checklist[setupReadIndex(id)] ?? "unknown";
  const all = (...states: SetupStepState[]): boolean | "unknown" => (states.every((item) => item === "done") ? true : states.includes("todo") ? false : "unknown");
  const strategy = all(at("rules"), at("limits"), at("sizing"));
  return {
    named: true, model: all(at("model"), at("budget") === "unknown" ? at("model") : at("budget")), wallet: all(at("wallet")), linked: all(at("link")),
    rules: strategy === true ? "present" : strategy === false ? "empty" : "unknown",
    funded: extra.funded ?? "unknown", armed: extra.armed ?? "unknown", ...(extra.limits !== undefined ? { limits: extra.limits } : {}),
  };
}
/** T2: the owner's step list with states, from the eight read facts (see setupFlowFacts). */
export function setupFlowChecklist(mode: SetupFlowMode, checklist: readonly SetupStepState[], extra: Parameters<typeof setupFlowFacts>[1] = {}): SetupFlowRow[] {
  return setupFlowRows(mode, setupFlowFacts(checklist, extra));
}
/** One of the ten shown steps with its state (setupDisplayChecklist). */
export interface SetupDisplayRow { step: number; title: string; state: SetupFlowState }
/** 0.13.0 conformance review 6 (UX spec 2.1, 7.1): the ten shown steps (setup-steps.ts SETUP_DISPLAY_STEPS) with their states, for the
 * status pane and the welcome-back line, so both count the same steps as the card's "Step x of 10". `cardStep`: the step the setup card
 * showed last (its io.step); every step before it is done, as the card's own "Done:" row says (its answers may be typed, not saved yet).
 * Without it, and for the steps from it on, each state comes from the read facts: step 2 from the model read and step 3 from the AI budget
 * read (the model read when there is no budget reader), steps 6 to 8 from the one stored strategy step (the setup card's saved batch), the
 * rest from their stored step. An unknown fact stays unknown, never done. Legacy (not guardrails) mode only. */
export function setupDisplayChecklist(checklist: readonly SetupStepState[], extra: Parameters<typeof setupFlowFacts>[1] = {},
  cardStep?: number): SetupDisplayRow[] {
  const stored = setupFlowChecklist("legacy", checklist, extra);
  const at = (id: SetupReadId): SetupStepState => checklist[setupReadIndex(id)] ?? "unknown";
  return SETUP_DISPLAY_STEPS.map((item) => {
    const read: SetupFlowState = item.step === 2 ? at("model") : item.step === 3 ? (at("budget") === "unknown" ? at("model") : at("budget"))
      : stored.find((row) => row.id === item.stored)?.state ?? "unknown";
    return { step: item.step, title: item.title, state: cardStep !== undefined && item.step < cardStep ? "done" : read };
  });
}
