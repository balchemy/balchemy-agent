/** `balchemy` in a terminal: the cockpit. Phase 2 order (owner-approved, 19 Nov 2026): what you need, the agent name, the runner (it
 * starts by itself in shadow mode, which cannot trade), the AI model (API key checked at once, then the live model list), the daily AI
 * budget, the trading wallet (one passphrase for the model key and the wallet by default), ONE Hub visit (pairing, then the runner links
 * the wallet and asks for the spend ceiling on the same page), then the chat, where the agent talks the owner through the rest and the
 * setup card collects strategy, sources, limits, buy size and funding into one summary with one typed confirmation before arming.
 * The flow re-reads state before each step, so leaving and coming back continues at the first unfinished step. Nothing here arms by
 * itself: arm is the owner's own command with its typed ARM and passphrase. The one passphrase lives only in this process for this run;
 * it is never written or sent anywhere but the local runner.
 * A1 one screen: with an in-screen io (cockpit-terminal.tsx) every step below is a card on the one cockpit screen and a card from the
 * chat runs while the chat stays open; nothing here drops to plain readline or asks "Press Enter to return to the chat". */
import { isRecoveryRequired, TerminalError } from "../errors.js";
import { choiceLines, choiceNoDefault, choiceNotListed, readChoice, type ChoiceOption } from "./cockpit-choose.js";
import { guideBlock } from "./cockpit-guide.js";
import { SETUP_STEP_GUIDE, setupGuideText, type SetupQuestionId } from "../runner/setup-guide.js";
import { PRIVATE_MODEL_RECOMMENDED } from "../runner/private-model-prices.js";
import { isId } from "../runner/protocol.js";
import { RUNNER_SHUTDOWN_PHRASE } from "../runner/commands.js";
import { ownerTextLine } from "../runner/owner-text.js";
import { isTradingWalletPassphrase } from "../runner/private-trading-keystore-protocol.js";
import { isPrivateBrainModelId, PRIVATE_BRAIN_PROVIDER_LABELS, type PrivateBrainProvider } from "../runner/private-brain-providers.js";
import type { ModelChoice } from "../runner/private-model-catalog.js";
import { privateModelListed, privateModelTableChoices } from "../runner/private-model-prices.js";
import { readSetupChecklist, setupDisplayChecklist, setupFlowChecklist, type SetupStateReaders, type SetupStepState } from "../runner/setup-state.js";
import { setupDisplayStepOf, setupFlowPosition, type SetupFlowMode, type SetupFlowStepId } from "../runner/setup-steps.js";
import { cardMeta, CHAT_PLAN_RUN_WORD, chatPlanCardText, type CockpitCard, type CockpitCardMeta } from "./cockpit-cards.js";
import type { PrivateChatPlanClientResult } from "../runner/private-brain-ui.js";
import { PRIVATE_CHAT_PLAN_WORK_STATE_TEXT } from "../runner/private-chat-plans.js";
import { cockpitBuyRows, runCockpitBuyRow, type CockpitPlanApprovalDeps } from "./cockpit-plan-approval.js";
import type { CockpitLanguage } from "./cockpit-commands.js";
import type { RunnerGuardrailsLimits } from "@balchemyai/agent-sdk";

export interface CockpitIo {
  write(text: string): Promise<void>;
  /** One visible answer; null on Esc, Ctrl+C or closed input. */
  ask(question: string): Promise<string | null>;
  /** One hidden answer (nothing is echoed): API keys and passphrases. Null on Esc, Ctrl+C or closed input. */
  secret(question: string): Promise<string | null>;
  /** A1: one visible answer whose input starts filled with `initial` (the owner edits it, Enter submits). Null on Esc. Absent for a
   * plain io: callers then use `ask`. */
  edit?(question: string, initial: string): Promise<string | null>;
  /** T7: a long code-built review (the setup summary) shown from its first line; its one visible answer is taken only once the review's last
   * line was on screen (the card scrolls with PgDn and the arrows). Null on Esc. Absent for a plain io: callers write the text, then ask. */
  review?(text: string, question: string): Promise<string | null>;
  /** A1: the agent the following `Balchemy` rows belong to (each chat shows only its own agent's rows). Absent for a plain io. */
  agent?(agentId: string): void;
  /** A1: opens an in-screen card; what is written and asked until it closes goes into it. `close(result)` records one Balchemy row.
   * Absent for a plain io (tests): the steps then run as before. */
  card?(meta: CockpitCardMeta): { close(result?: string): void };
  /** 0.13.0 U1: one setup question whose Esc goes back one question and whose Ctrl+E switches to the chat (each with what was typed), so
   * the caller keeps its answers. Null: the card closed. Absent for a plain io: callers then use `ask`, `secret`, `edit` or `review`. */
  question?(label: string, options?: StepQuestion): Promise<StepReply | null>;
  /** 0.13.0 U1: the open card is now at this shown setup step (1 to 10); its title rule says `Step x of 10`. Absent for a plain io. */
  step?(step: number): void;
}
/** U1: how a setup question ended: an answer, Esc (`back`: the previous question) or Ctrl+E (`pause`: the chat takes the input). `typed`
 * is what was on the input line (never a hidden field's text). */
export type StepReply = { kind: "answer"; text: string } | { kind: "back"; typed: string } | { kind: "pause"; typed: string };
/** U1: a setup question. `initial`: the input starts filled (an earlier answer). `hidden`: a secret (never kept; Ctrl+E does nothing).
 * `review`: a long code-built text read from its first line before the answer (as `review`). */
export interface StepQuestion { initial?: string; hidden?: boolean; review?: string }
/** K5b: `switch` (the agents overlay or Ctrl+N) opens another registered agent's chat; `new` names, registers and sets up a new one.
 * Neither restarts the runner, so every other agent keeps running exactly as it is (an armed one stays armed). */
/** `restart` (T13 R4): Ctrl+R while the runner is not answering; the flow takes the start path again (repair, start, unlock). */
export type CockpitChatExit = { kind: "quit" } | { kind: "card"; card: CockpitCard } | { kind: "switch"; agentId: string } | { kind: "new" } | { kind: "restart" };
/** The result of one model operation on the runner. */
export type CockpitModelResult = { kind: "ok" } | { kind: "wrong_passphrase" } | { kind: "failed"; text: string };
/** The immediate key check: the provider's model list (OpenRouter: its key check first). */
export type CockpitKeyCheck = { kind: "ok"; models: ModelChoice[] } | { kind: "rejected" } | { kind: "unavailable" };
/** Phase 2 model step: everything but the prompts (production: cockpit-runtime.ts). */
export interface CockpitModelDeps {
  check(provider: PrivateBrainProvider, apiKey: string): Promise<CockpitKeyCheck>;
  /** OpenRouter's public list without a key (changing only the model of a saved OpenRouter key); undefined when unreachable. */
  publicModels(): Promise<ModelChoice[] | undefined>;
  /** The saved provider and model, readable without the passphrase. */
  saved(agentId: string): Promise<{ provider: PrivateBrainProvider; model: string } | undefined>;
  save(agentId: string, input: { provider: PrivateBrainProvider; model: string; apiKey: string; passphrase: string }): Promise<CockpitModelResult>;
  /** Another model of the saved provider with the saved key (the key is not entered again). */
  reselect(agentId: string, model: string, passphrase: string): Promise<CockpitModelResult>;
  unlock(agentId: string, passphrase: string): Promise<CockpitModelResult>;
  /** D2: stores an OpenRouter model's catalog price in the agent's budget record; false when the runner did not confirm it. A2a:
   * `passphrase` is this model card's passphrase, tried first when the runner asks for the trading-wallet proof (decision 1). */
  price(agentId: string, choice: ModelChoice, passphrase?: string): Promise<boolean>;
  /** 0.13.0: the owner sentence of the agent's last failed model call (memory only), undefined when none or unreadable. */
  lastFailure?(agentId: string): Promise<string | undefined>;
}
export interface CockpitBudgetDeps {
  /** The current daily limit as text ("$5.00") and whether the owner has set it. Undefined when unreadable. */
  read(agentId: string): Promise<{ limit: string; set: boolean } | undefined>;
  /** The existing budget command (raising keeps its typed BUDGET confirmation). */
  set(agentId: string, usd: string): Promise<void>;
}
export interface CockpitDeps {
  io: CockpitIo;
  readers: SetupStateReaders;
  /** Agent IDs the runner folder knows (read-only). */
  known(): string[];
  start(agentId: string): Promise<boolean>;
  /** Owner decision of 19 Nov 2026: adds the agent to the RUNNING runner (shadow, unarmed) without a restart, so no other agent is
   * disarmed. True once the runner confirms it is registered. */
  register(agentId: string): Promise<boolean>;
  /** This CLI's version and the running runner's (null when it is too old to say). */
  versions(): Promise<{ cli: string; runner: string | null }>;
  /** The full-screen model setup (kept for a runner without encrypted storage: the key then lives in memory only). */
  runModel(agentId: string, mode: "model" | "model-save" | "model-unlock"): Promise<void>;
  models: CockpitModelDeps;
  /** Optional: without it the budget step is skipped (the runner keeps its default). */
  budget?: CockpitBudgetDeps;
  runPairing(agentId: string): Promise<void>;
  /** `passphrase`: Phase 2 one passphrase (create/import use it instead of asking for a new one). */
  runWallet(agentId: string, action: "create" | "import" | "unlock", passphrase?: string): Promise<void>;
  /** Tries the one passphrase on the locked trading wallet; `rejected` changes nothing (the wallet has its own passphrase); `throttled`
   * (A2a): too many wrong passphrases in a row, nothing was tried. Finding 25: the wallet step also re-asks a mistyped passphrase in
   * place through it (each try goes to the runner, so its wrong-passphrase throttle counts every one). */
  unlockWallet?(agentId: string, passphrase: string): Promise<"unlocked" | "rejected" | "throttled" | "unknown">;
  /** K5 (owner decision of 27 Nov 2026): the passphrase this cockpit process verified in this run, offered to every later proof (the seal,
   * the setup card's saves, arming, raising changes) instead of asking again (private-socket-proof-client.ts SocketProofSession). Memory
   * only, in this process only: never written, logged or sent anywhere but the local runner. The flow feeds it each passphrase the runner
   * accepted, and wipes it on an agent switch, a runner restart and when the cockpit ends. Absent: nothing is kept. */
  passphrases?: { remember(value: string): void; forget(): void };
  /** K2 (owner decision of 19 Nov 2026): the runner links the unlocked trading wallet to Hub by itself after pairing (no typed BIND).
   * Waits for that link, showing its progress; a final refusal throws a TerminalError with the reason. */
  waitForLink(agentId: string): Promise<void>;
  /** A2a seal step (plan B3): after pairing and before the wallet link and the ceiling, the owner seals the Hub wallet (the whole address
   * compared, then Enter; finding 30) and the settings with the wallet passphrase. `need` is read-only; `seal` runs the card (K5: the
   * passphrase this run already verified when it holds one, else its hidden prompt) and writes its result. Absent (tests, an older runner):
   * no seal step. */
  ownerPin?: { need(agentId: string): Promise<"needed" | "sealed" | "unpaired" | "unavailable">;
    /** `capture` (A2 T7 guardrails setup only): receives the passphrase the seal card's own prompt took, so the first guardrails request
     * is sent with it (one passphrase entry for both frames; plan section 2.8 step 3c). It is held in memory until that request and cleared. */
    seal(agentId: string, capture?: (passphrase: string) => void): Promise<void> };
  /** A2 T7 (plan section 2.8): the five wallet-signed guardrails. Absent (tests, an older runner) or `off` (switched off, or a legacy agent
   * that already has rules): today's flow, unchanged. */
  guardrails?: {
    /** `setup`: switched on, nothing signed yet and no confirmed rules (this setup signs them); `signed`: a verified record governs; `off`. */
    mode(agentId: string): Promise<"setup" | "signed" | "off">;
    /** The form (plan section 2.8 step 2); undefined when the owner left. */
    form(agentId: string): Promise<RunnerGuardrailsLimits | undefined>;
    /** The signature step (request, link and check code, typed SET LIMITS, poll). `known`: the seal card's passphrase. True once signed. */
    sign(agentId: string, limits: RunnerGuardrailsLimits, known?: string): Promise<boolean>;
  };
  /** K2: the spend ceiling the owner proposes and signs on the same Hub page (one visit). Shows the amounts and the LOCAL check code
   * until the runner stored the approval, the owner skips, or the step does not apply (Base pairing, an older site). Never gates the
   * flow: arming's own approval stays the fallback. `fresh`: this run paired or linked (otherwise it only shows a request already open). */
  ceiling?(agentId: string, fresh: boolean): Promise<void>;
  /** The chat screen; it returns when the owner leaves or opens a card. */
  openChat(agentId: string, checklist: readonly SetupStepState[]): Promise<CockpitChatExit>;
  /** Runs the existing owner command a card names, with its own review and typed confirmation. */
  runCard(agentId: string, card: CockpitCard): Promise<void>;
  /** Agent language layer L5 (PRIVATE_CHAT_PLANS_ENABLED, off): reads a chat plan and records the owner's typed RUN of its read-only steps.
   * Absent (production, tests, an older runner): a chat plan card only says that plans are not available, and nothing is sent. */
  chatPlans?: CockpitChatPlanDeps;
  /** Phase 1: the shutdown warning (an armed agent or open positions, read without unlocking anything), or null when none applies. */
  shutdownWarning?(): Promise<string | null>;
  /** T13 version change: the existing shutdown of the running (older) runner, then a fresh start of these agents on this version, not armed
   * and without resuming a stopped one. `not_closed`: the old runner rejected the shutdown (it keeps running); `close_unknown`: the
   * shutdown's outcome is not known (it may be closed or still closing), nothing was started; `not_started`: it was shut down, but the new
   * start was not confirmed. Called only after the flow's own confirmation (Enter with nothing exposed, else the typed SHUTDOWN). Absent: the cockpit
   * stops and names the command, as before. */
  replaceRunner?(agents: string[]): Promise<"replaced" | "not_closed" | "close_unknown" | "not_started">;
  /** T15 (design screen 1): the agent's reply language. 0.13.0 U2 (decision 4): it is no longer asked; a new agent is set to `auto` (the
   * language the owner writes in) through `set`, this run's /lang setting of that agent (memory only). `initial` is not read by the flow. */
  language?: { initial(): CockpitLanguage; set(agentId: string, language: CockpitLanguage): void };
  /** Phase 1: this agent's open, exit-pending and held positions (null when unreadable). */
  openPositions?(agentId: string): Promise<number | null>;
  /** Phase 1 one-step resume: the arm command, which lists the open positions, asks the passphrase once for the unlock and the arm,
   * and keeps the review and the typed ARM <agent>. Phase 2: `passphrase` is the one passphrase already typed in this run. */
  resume?(agentId: string, passphrase?: string): Promise<void>;
  /** A1: leaves the one cockpit screen when the flow ends (also after an error); `message` is printed on the normal screen. */
  close?(message?: string): void;
  /** Cockpit UX T13 R1 (owner decision S6 A): the existing recovery of a runner folder a crash or power loss left behind (lifecycle.ts
   * recoverLocalRunner; data files are kept, a runner that still answers is refused). `busy`: a runner or another process holds the folder.
   * Absent: the cockpit stops with the recovery error as before. */
  recover?(): Promise<"recovered" | "not_needed" | "busy" | "failed">;
  /** Review F-02: the read-only probe run before the repair screen (cockpit-repair.ts). Only "quiet" (no runner can be running or starting)
   * lets the screen say that nothing is trading and offer the repair; anything else, a failed probe or no probe at all, shows
   * COCKPIT_REPAIR_MAYBE_RUNNING and changes nothing. */
  repairProbe?(): Promise<"quiet" | "maybe_running">;
  /** OBS1 T4: shows the CLI telemetry notice once per CLI version (its text goes to the screen through `write`) and records that it was
   * shown. Does nothing while the telemetry switch is off, which is how this CLI ships. */
  telemetryNotice?(write: (text: string) => Promise<void>): Promise<unknown>;
  /** Owner report of 4 Dec 2026 (a forgotten passphrase left no way out but moving the data folder by hand): what the "forgot your
   * passphrase" way out may do besides a new agent. Nothing here deletes, opens or changes a key. Absent (tests, an embedding without
   * it): the way out offers only the new agent, and no earlier data is offered back.
   * `close`: the existing shutdown of the running runner, called only after the flow's own confirmation under today's shutdown rules
   * (the typed SHUTDOWN when anything is exposed). `setAside`: moves the whole runner folder to a new folder beside it by one rename
   * (`busy`: a runner or another Balchemy window holds it; `failed`: refused; nothing was moved in either case).
   * `setAsideFolders`: the folders that can be brought back right now, newest first (none while a runner folder exists).
   * `bringBack`: one of them becomes the runner folder again (`occupied`: a runner folder exists now; nothing was moved). */
  wayOut?: {
    close(): Promise<"closed" | "not_closed" | "close_unknown">;
    setAside(): Promise<{ kind: "moved"; folder: CockpitSetAsideFolder } | { kind: "busy" } | { kind: "failed" }>;
    setAsideFolders(): CockpitSetAsideFolder[];
    bringBack(name: string): Promise<"restored" | "occupied" | "failed">;
  };
}
/** One set-aside folder as the cockpit shows it: its name, full path and when it was set aside ("4 Dec 2026, 21:40 UTC"). */
export interface CockpitSetAsideFolder { name: string; path: string; when: string }
export type CockpitResult = { kind: "left"; agentId: string } | { kind: "stopped"; agentId?: string; reason: string };
export interface CockpitChatPlanDeps {
  read(agentId: string, planId: string): Promise<PrivateChatPlanClientResult>;
  confirm(agentId: string, planId: string, planDigest: string): Promise<PrivateChatPlanClientResult>;
  /** Waits between two reads of a running plan (production: one second). */
  wait?(milliseconds: number): Promise<void>;
  /** 0.13.0 card stage (R3-6): the one-off buy row step (cockpit-plan-approval.ts). Present only while one-off buys are on with chat plans
   * (PRIVATE_ADHOC_BUYS_ENABLED and PRIVATE_CHAT_PLANS_ENABLED, or their spec seams); absent, no yes is asked and nothing is sent for a buy row. */
  approval?: CockpitPlanApprovalDeps;
}
export const CHAT_PLAN_UNAVAILABLE_TEXT = "Plans from chat are not available in this version. Nothing was done.";
/** Review R2 fix round N4: the card's text when the plan cannot be read back after RUN. RUN starts only reports and one summary, which buy
 * and sell nothing (a buy row has its own yes, cockpit-plan-approval.ts). */
export const CHAT_PLAN_READ_BACK_LOST_TEXT = "The plan could not be read back, so it may or may not have started; it was not sent again. Its "
  + "reports buy and sell nothing. Open this plan again later (Ctrl+E) to see it.";
export const CHAT_PLAN_READ_BACK_STARTED_TEXT = "The plan started, but it could not be read back just now. Its reports buy and sell nothing. "
  + "Open this plan again later (Ctrl+E) to see them; nothing is run twice.";
/** How often, and how many times, the card reads a running plan back before it stops waiting (the work goes on in the runner). */
const CHAT_PLAN_POLL_MS = 1000;
const CHAT_PLAN_POLL_LIMIT = 120;
/** Agent language layer L5 (design 2.7): the chat plan card. It shows the plan the runner stored (every row code-built beside the owner's own
 * words), and only a typed RUN sends plan_confirm, bound to the plan digest shown; the read-only steps then run in the runner and the card
 * reads them back. A lost answer is never resent. The agent's summary is AI text and is labelled so. Returns the card's result row.
 * 0.13.0 card stage (R3-6): with the one-off buy step wired (`plans.approval`), each buy row of a plan made while one-off buys are on gets its
 * own step first (its 2 minutes run from when the plan was made): the facts, the typed YES and the passphrase, then its outcome. Esc there
 * closes the card without sending anything. RUN never buys or sells. */
export async function runChatPlanCard(io: CockpitIo, plans: CockpitChatPlanDeps | undefined, agentId: string, planId: string): Promise<string> {
  if (!plans) { await io.write(`${CHAT_PLAN_UNAVAILABLE_TEXT}\n`); return CHAT_PLAN_UNAVAILABLE_TEXT; }
  const first = await plans.read(agentId, planId);
  if (first.kind !== "plan") { await io.write(`${first.text}\n`); return first.text; }
  const view = first.view;
  await io.write(`${chatPlanCardText(view)}\n`);
  const bought: string[] = [];
  if (plans.approval) {
    for (const rowIndex of cockpitBuyRows(view)) {
      const row = await runCockpitBuyRow(io, plans.approval, agentId, view, rowIndex);
      bought.push(row.text);
      if (row.stop) return bought.join(" ");
    }
  }
  const withBuys = (text: string): string => [...bought, text].join(" ");
  if (!view.confirmable) {
    // A plan that already ran shows its results; any other blocked plan is display-only.
    if (view.record.run) return withBuys(await chatPlanResults(io, view));
    if (bought.length > 0) return bought.join(" ");
    await io.ask("done");
    return "Plan shown. Nothing was run.";
  }
  const answer = await io.ask(`Type ${CHAT_PLAN_RUN_WORD} to start the steps marked "now", or press Esc to close`);
  if (answer === null || answer.trim() !== CHAT_PLAN_RUN_WORD) return withBuys(bought.length > 0 ? "Reports not run." : "Plan not run. Nothing was done.");
  const confirmed = await plans.confirm(agentId, planId, view.record.planDigest);
  // Review R2 finding 7: a refusal or an error answer started nothing; only a plan answer says it runs, and a lost answer is read back.
  if (confirmed.kind === "refused" || confirmed.kind === "failed") { await io.write(`${confirmed.text}\n`); return withBuys(confirmed.text); }
  await io.write(confirmed.kind === "lost" ? `${confirmed.text}\n` : "Running the reports, then one summary. They buy and sell nothing.\n");
  const wait = plans.wait ?? ((milliseconds: number) => new Promise<void>((resolve) => { setTimeout(resolve, milliseconds); }));
  for (let read = 0; read < CHAT_PLAN_POLL_LIMIT; read++) {
    const current = await plans.read(agentId, planId);
    // Review R2 fix round N4: after RUN a read that fails never says "nothing was done": the plan started (a plan answer) or may have started
    // (a lost answer), and its reports may be running.
    if (current.kind !== "plan") {
      const text = confirmed.kind === "lost" ? CHAT_PLAN_READ_BACK_LOST_TEXT : CHAT_PLAN_READ_BACK_STARTED_TEXT;
      await io.write(`${text}\n`);
      return withBuys(text);
    }
    const run = current.view.record.run;
    if (!run) { await io.write("The plan did not start. Its reports were not run.\n"); return withBuys(bought.length > 0 ? "Reports not run." : "Plan not run. Nothing was done."); }
    const open = [...run.reports.map((item) => item.state), run.summary.state].some((state) => state === "pending" || state === "running");
    if (!open) return withBuys(await chatPlanResults(io, current.view));
    await wait(CHAT_PLAN_POLL_MS);
  }
  const waiting = "The reports are still running in your runner. Open this plan again later (Ctrl+E) to see them; nothing is run twice.";
  await io.write(`${waiting}\n`);
  return withBuys(waiting);
}
async function chatPlanResults(io: CockpitIo, view: Parameters<typeof chatPlanCardText>[0]): Promise<string> {
  const run = view.record.run!;
  const lines = run.reports.map((item) => `${item.report === "candidate" ? "Candidate report" : "Risk report"}: ${PRIVATE_CHAT_PLAN_WORK_STATE_TEXT[item.state]}.`);
  const summaryState = `Summary: ${PRIVATE_CHAT_PLAN_WORK_STATE_TEXT[run.summary.state]}.`;
  const summary = run.summary.state === "done" && run.summary.text !== null
    ? `Your agent's summary (AI text, not a program check):\n${run.summary.text}` : summaryState;
  await io.write(`${[...lines, summary, "The reports bought and sold nothing."].join("\n")}\n`);
  await io.ask("done");
  return `Plan ran: ${lines.join(" ")} ${summaryState} The reports bought and sold nothing.`;
}

/** Step 1 text (KOKPIT-SPEC §4 step 1, A1; 0.13.0 U2, UX spec 2.3): shown on a computer with no agent yet, in the name card, above the
 * name question's guide text. No "Welcome", no separate Enter. */
export const COCKPIT_REQUIREMENTS = "THE 10 STEPS (about 10 minutes)\n"
  + "  1 Name            2 AI model         3 AI budget\n"
  + "  4 Trading wallet  5 Hub link         6 Strategy\n"
  + "  7 Limits          8 Sources and buy size\n"
  + "  9 Fund           10 Confirm and start\n\n"
  + "HAVE READY\n"
  + "  · an API key from OpenAI, Anthropic or OpenRouter\n"
  + "  · your Balchemy account and your Hub wallet (for example Phantom)\n"
  + "  · the SOL this agent may trade with\n"
  + "Ctrl+Q leaves at any step; your progress is kept. Nothing can trade until you start it yourself in step 10.\n";
/** T13 R1 (design of 26 Nov 2026, section 4.4): the repair screen's text, before any chat exists. Shown only after the read-only probe
 * proved that no runner is running or starting (review F-02). */
export const COCKPIT_REPAIR_TEXT = "The runner did not close cleanly last time (a crash or a power loss).\n"
  + "Your wallet, settings and positions are kept. Nothing is trading now.\n";
/** Outside the cockpit's cards a command name may be given: only here, when the repair did not finish. */
export const COCKPIT_REPAIR_FAILED = "Repair did not finish. Nothing else was changed. Run: balchemy runner recover, and send its output to support.";
/** Review F-02: the runner folder needs attention but a runner may still be running or starting there (a held lock, or a control socket
 * that accepts or does not answer), so the screen never says that nothing is trading, and nothing is repaired. A command name is allowed:
 * this screen is outside the cockpit's cards. */
export const COCKPIT_REPAIR_MAYBE_RUNNING = "The runner did not answer just now, and it may still be running (or another Balchemy window is starting it). "
  + "If it is running, it may still be trading. Nothing was changed. Wait a moment and run balchemy again. "
  + "To stop a runner that is still running, run: balchemy runner shutdown";
/** Review F-02: the folder was taken between the probe and the repair (a runner or another Balchemy window holds it). */
export const COCKPIT_REPAIR_BUSY = "A runner that is still running, or another Balchemy window, is using the runner folder right now. Nothing was changed. "
  + "Wait a moment and run balchemy again, or use that window. To stop a runner that is still running, run: balchemy runner shutdown";
/** T13 version change: a failed exposure read counts as exposed (as `balchemy runner shutdown` does), so only the typed phrase closes it. */
export const COCKPIT_VERSION_UNREADABLE = "Its state could not be read just now, so it may be protecting open positions (counted as open).";
export const COCKPIT_VERSION_KEPT = "The old runner keeps running; nothing was changed. Run balchemy again when you want to start the new one.";
/** Outside the cockpit's cards a command name may be given (as on the repair screen). */
export const COCKPIT_VERSION_NOT_CLOSED = "The old runner did not close; it keeps running and nothing else was changed. "
  + "Wait a moment and run balchemy again. To see its state, run: balchemy runner status";
/** Review F2: a shutdown whose outcome is unknown asserts neither state (design principle 6: unknown is never stated as known). */
export const COCKPIT_VERSION_CLOSE_UNKNOWN = "The old runner did not confirm that it closed: it may be closed or still closing, and open positions may not be "
  + "watched right now. Check it with: balchemy runner status. Then run balchemy again.";
export const COCKPIT_VERSION_NOT_STARTED = "The old runner was closed, but the new one did not confirm its start. Nothing is armed, so nothing can trade. "
  + "Run balchemy again to start it.";
const PROVIDERS: readonly PrivateBrainProvider[] = ["openai", "anthropic", "openrouter"];
const KEY_PAGES: Readonly<Record<PrivateBrainProvider, string>> = Object.freeze({
  openai: "platform.openai.com/api-keys", anthropic: "console.anthropic.com/settings/keys", openrouter: "openrouter.ai/keys",
});
const ATTEMPTS = 3;
const LIST_ROWS = 12;
/** Finding 25: the wallet unlock prompt says which passphrase it is (for a wallet made in this cockpit, the one chosen for the AI key). */
const UNLOCK_PROMPT = "Passphrase (hidden; the one you chose for the AI key, unless you set a separate one for the wallet): ";
/** 0.13.0 U2 (spec 2.4, decision 2): what "Recommended" means on the first-setup model list, or why none is marked. */
export const COCKPIT_RECOMMENDED_TEXT = "Recommended marks the model that passed every test of Balchemy's own real-model check. It is not a promise of results.";
export const COCKPIT_NOT_RECOMMENDED_TEXT = "Balchemy has not tested this provider's models yet, so none is marked Recommended.";
const UNLOCK_THROTTLED = "\nToo many wrong passphrases in a row: the trading wallet does not accept another try for a few minutes. Nothing was changed.\n";

/** Owner report of 4 Dec 2026: the way out of a forgotten passphrase. The texts below are card bodies (no command names). */
/** Shown at a setup passphrase prompt: Enter with nothing typed is never sent as a passphrase try; it opens the way out. */
export const COCKPIT_FORGOT_HINT = "Forgot it? Press Enter with nothing typed.\n";
/** What a forgotten passphrase means, before the choices. Nothing on the card recovers a passphrase or money, and it says so. */
export const COCKPIT_FORGOT_TEXT = "A passphrase cannot be recovered or reset. Balchemy never stores it, and only it opens the encrypted keys on this computer: "
  + "the trading wallet's key and the saved AI key of the agent it belongs to.\n\n"
  + "The money in that trading wallet stays on the blockchain. Only the wallet's secret key can move it: the backup you saved when the wallet was made "
  + "(import it into Phantom or Solflare and move the money out), or the encrypted key on this computer together with its passphrase. "
  + "Nothing on this screen recovers the passphrase or the money.\n\n"
  + "While that wallet stays locked, its agent cannot trade, and any open position it holds is not watched: no stop-loss or take-profit runs for it.\n\n"
  + "A new agent needs its own trading wallet, so create a new one for it. The old wallet stays tied to the old agent "
  + "(importing its key into another agent is normally refused).\n";
/** Where the set-aside choice is not offered (a chat was open in this run, so agents may be working). */
export const COCKPIT_FORGOT_ASIDE_LATER = "\nTo set this computer's local data aside instead, leave the cockpit and start it again: its first screen offers it.\n";
export const COCKPIT_SET_ASIDE_PHRASE = "SET ASIDE";
/** The set-aside card's body. `agents`: every agent this computer knows (empty when unreadable: no names are claimed). */
export function cockpitSetAsideText(agents: readonly string[]): string {
  return "This moves all of Balchemy's local data on this computer into a new folder beside it. Nothing is deleted, and nothing in it is opened or changed.\n\n"
    + `It holds everything of every agent here${agents.length ? ` (${agents.join(", ")})` : ""}: each trading wallet's encrypted key, each saved AI key, `
    + "the rules and settings, the record of open positions and the link to your Hub account.\n\n"
    + "Keep that folder. Those encrypted wallet keys exist only there: the money in a wallet can be moved only with the wallet's backed-up secret key, "
    + "or with its encrypted key in that folder together with its passphrase.\n\n"
    + "After the move no agent of this computer runs, and open positions are not watched: no stop-loss or take-profit. "
    + "Balchemy then starts as on a new computer. Its first screen offers to bring this data back, until you set up a new agent there; "
    + "after that the offer returns only once that new data is set aside the same way.\n";
}
/** The first screen of a computer with no local data in place but folders set aside earlier. */
export const COCKPIT_SET_ASIDE_FOUND = "Balchemy's local data was set aside on this computer earlier. It is kept, untouched, in its folder.\n"
  + "You can bring it back now. Once you set up a new agent here, this choice returns only after that new data is set aside the same way.\n";
export const COCKPIT_BRING_BACK_REFUSED = "The earlier data was not brought back: nothing was moved or changed.";
/** After the move (outside the cards, on the normal screen): where the data is now. */
export function cockpitSetAsideDone(folder: CockpitSetAsideFolder, agents: readonly string[]): string {
  return `Moved. Nothing was deleted. The earlier local data${agents.length ? ` (agents: ${agents.join(", ")})` : ""} is now in:\n  ${folder.path}\n`
    + "Keep that folder: it holds the encrypted trading wallet keys.\n"
    + "Run balchemy again: its first screen offers to bring this data back, or to set up a new agent "
    + "(after that, the offer returns only once the new data is set aside the same way).";
}
const SET_ASIDE_DECLINED = "\nNothing was moved or changed.\n";
export const COCKPIT_SET_ASIDE_NOT_CLOSED = "The runner did not close; it keeps running and nothing was moved. Wait a moment and run balchemy again. "
  + "To see its state, run: balchemy runner status";
export const COCKPIT_SET_ASIDE_CLOSE_UNKNOWN = "The runner did not confirm that it closed: it may be closed or still closing, and open positions may not be "
  + "watched right now. Nothing was moved. Check it with: balchemy runner status. Then run balchemy again.";
/** Review finding 4: after this run closed the runner, a busy folder means something took it again (another Balchemy window, or a runner
 * it started), so whether a runner runs now is not known and is not stated. */
const setAsideNotMoved = (closed: boolean, busy: boolean): string => (busy
  ? "A runner that is still running, or another Balchemy window, is using the local data right now. Nothing was moved or deleted."
  : "The local data could not be moved safely. Nothing was moved or deleted.")
  + (!closed ? " Run balchemy again to try once more."
    : busy ? " This run closed the runner before that, so whether a runner is running now is not known, and open positions may not be watched. "
      + "Check it with: balchemy runner status. Then run balchemy again."
      : " The runner was closed, so no agent runs and open positions are not watched: run balchemy again to start it.");
/** Review finding 2: the agent this window had open is not found on this computer any more (its data was set aside, for example from
 * another Balchemy window, or cannot be read right now). Starting a runner now could silently begin a new, empty setup under the old
 * name, so nothing is started. The text states only what was observed: the agent's data was not found. */
export const COCKPIT_DATA_NOT_IN_PLACE = "This agent's local data could not be found on this computer just now: it may have been set aside in another "
  + "Balchemy window. Nothing was started or changed. Leave the cockpit and run balchemy again; its first screen shows what is here.";

class Stop extends Error { constructor(readonly reason: string) { super(reason); } }
/** The owner said the passphrase is forgotten at one of the setup passphrase prompts: the caller opens the way out. */
class Forgot extends Error {}
/** Esc (or Ctrl+C) on a setup step: the setup stops; on a card from the chat only that card closes (the chat stays). */
const LEFT = "You left the cockpit. Run balchemy again to continue where you stopped.";
/** U1 (spec 1.4): Esc in the steps before the chat (they cannot go back to an earlier answer). */
export const COCKPIT_NO_GOING_BACK = "This step cannot go back to an earlier answer. Earlier steps are done and can be changed later in Settings. "
  + "Ctrl+Q leaves; your progress is kept.";
/** U2 (spec 2.13): the runner's start was not confirmed; nothing is started twice by itself. The command is the one way to read its state
 * outside the cockpit (this screen has ended). */
export const COCKPIT_START_UNCONFIRMED = "The runner's start is not confirmed yet. Nothing is started twice by itself. Run balchemy again in a moment; "
  + "to see the runner's state, run: balchemy runner status";
/** U2 (spec 2.6): a wallet (or its link) a write was interrupted in. The command is the one repair path and runs outside this screen. */
export function cockpitWalletRepairText(agentId: string): string {
  return "This trading wallet was interrupted while it was being written and must be repaired first. Nothing is lost. To repair it, leave Balchemy "
    + `and run: balchemy runner wallet ${agentId} recover`;
}
/** U2 (spec 2.5): the AI budget question, asked once in the first setup (no default). */
export const COCKPIT_BUDGET_QUESTION = "AI budget, US dollars a day (0.10 to 1000): ";
export const COCKPIT_BUDGET_REQUIRED = "Type an amount in US dollars from 0.10 to 1000, such as 5. There is no default.";
/** U2 (spec 2.13): the same from the chat's Ctrl+R (the chat comes back afterwards). */
export const COCKPIT_RESTART_UNCONFIRMED = "The runner's start is not confirmed yet. Nothing is started twice by itself. Press Ctrl+R again in a moment, "
  + "or leave and run balchemy again.";
/** U2 (spec 2.2): the question after a step that is not done yet (numbered; Enter tries again). */
export const COCKPIT_NOT_DONE_QUESTION = "What now?";
/** U1 (spec 1.6): Ctrl+E before the chat exists. */
export const COCKPIT_NO_CHAT_YET = "Your agent can answer questions from step 6.";
const closedText = (reason: string): string => (reason === LEFT ? "Closed. Nothing was changed." : reason);

export async function runCockpit(deps: CockpitDeps): Promise<CockpitResult> {
  let message: string | undefined;
  try {
    try { await deps.telemetryNotice?.((text) => deps.io.write(text)); } catch { /* The notice never blocks the cockpit; no marker means nothing is sent. */ }
    const result = await runCockpitSteps(deps);
    if (result.kind === "stopped") message = result.reason;
    return result;
  } finally { deps.passphrases?.forget(); deps.close?.(message); }
}

async function runCockpitSteps(deps: CockpitDeps): Promise<CockpitResult> {
  const { io, readers } = deps;
  /** One step as one in-screen card (a plain io runs it as before). `done`: the Balchemy row that records a finished step. */
  const step = async <T>(meta: CockpitCardMeta, run: () => Promise<T>, done?: () => Promise<string | undefined>): Promise<T> => {
    const scope = io.card?.(meta);
    // A step that throws records nothing itself: its reason is written as the next row by the caller.
    let result: string | undefined = "";
    try {
      const value = await run();
      result = undefined;
      if (scope && done) { try { result = await done(); } catch { result = undefined; } }
      return value;
    } finally { scope?.close(result); }
  };
  let agentId: string | undefined;
  /** T2: the owner's step list of the agent being set up (legacy 7, guardrails 8); each setup step card names its place in it. */
  let flowMode: SetupFlowMode = "legacy";
  // 0.13.0 U1: in the ten-step list (legacy) the card shows `Step x of 10`; `shown` names a step inside a stored one (the AI budget).
  const at = (id: SetupFlowStepId, shown?: number): { progress?: string; step?: number } => {
    const step = flowMode === "legacy" ? shown ?? setupDisplayStepOf(id) : undefined;
    if (step !== undefined) return { step };
    const position = setupFlowPosition(flowMode, id);
    return position ? { progress: `Setup · ${position}` } : {};
  };
  /** Phase 2: the one passphrase typed (and confirmed by the runner) in this run, reused for the wallet. Never stored. */
  let passphrase: string | undefined;
  /** 0.13.0 U1: in the screen (`io.question`), Esc never leaves the first setup: the steps before the chat cannot go back, so Esc says so
   * and asks the same question again (what was typed stays in the input; a hidden field's text is dropped). Ctrl+Q leaves after its own
   * confirmation. Once a chat has been open (a new agent, a switch, the model card, Ctrl+R), Esc cancels as before (null: "Closed. Nothing
   * was changed."), and so does a plain io. */
  let chatOpened = false;
  const stepAnswer = async (question: string, hidden: boolean): Promise<string | null> => {
    if (!io.question || chatOpened) return hidden ? io.secret(question) : io.ask(question);
    let typed = "";
    for (;;) {
      const reply = await io.question(question, { ...(hidden ? { hidden: true } : {}), ...(typed ? { initial: typed } : {}) });
      if (reply === null || reply.kind === "answer") return reply === null ? null : reply.text;
      typed = hidden ? "" : reply.typed;
      await io.write(`${reply.kind === "back" ? COCKPIT_NO_GOING_BACK : COCKPIT_NO_CHAT_YET}\n`);
    }
  };
  const ask = async (question: string): Promise<string> => {
    const answer = await stepAnswer(question, false);
    if (answer === null) throw new Stop(LEFT);
    return answer.trim();
  };
  const secret = async (question: string): Promise<string> => {
    const answer = await stepAnswer(question, true);
    if (answer === null) throw new Stop(LEFT);
    return answer;
  };
  /** `enter` (0.13.0 U1): the option Enter takes; null: none (the AI provider: an empty answer changes nothing and asks again). U2 (spec
   * 1.3): each option is drawn with its one-line effect (cockpit-choose.ts); the prompt keeps its own form (`Which agent? [1-3, Enter = 1]: `). */
  let lastChoice = "";
  /** 0.13.0 U4 (canary): the closed card's row of a step that ends on a choice names the option chosen (`done` of step()); without it the
   * row fell back to the card's last body line, the last option of the list ("I forgot my passphrase" after 1 was chosen). */
  const chosenRow = (title: string) => async (): Promise<string | undefined> => (lastChoice ? `${title}: ${lastChoice}.` : undefined);
  const choose = async (question: string, options: readonly ChoiceOption[], enter: 0 | null = 0): Promise<number> => {
    lastChoice = "";
    for (;;) {
      await io.write(`${choiceLines(options).join("\n")}\n`);
      const answer = await ask(`${question} [1-${options.length}${enter === null ? "" : `, Enter = ${enter + 1}`}]: `);
      const index = readChoice(answer, options.length, enter ?? undefined);
      if (index !== undefined) { lastChoice = options[index]?.label ?? ""; return index; }
      await io.write(`${answer === "" ? choiceNoDefault(options.length) : choiceNotListed(options.length)}\n`);
    }
  };
  /** Runs one step until it is done. A part that made progress (the state changed) continues at once; only an attempt that
   * changed nothing (cancelled or failed) asks what now: 1 try again, 2 more about this step (its guide entry), 3 the way out of a forgotten
   * passphrase (only where the step waits for one). 0.13.0 U2 (spec 2.2, A-4): no letters; leaving is Ctrl+Q, as everywhere. */
  const until = async (done: () => Promise<boolean>, attempt: () => Promise<void>, what: string, snapshot: () => Promise<string> = async () => "",
    forgot = false, guide?: SetupQuestionId): Promise<void> => {
    while (!await done()) {
      const before = await snapshot();
      // A refused step (for example a wallet Balchemy will not pair) shows its reason; the owner can try again or leave.
      try { await attempt(); }
      catch (error: unknown) {
        if (!(error instanceof TerminalError)) throw error;
        await io.write(`\n${error.title}: ${error.cause}\n${error.fix}\n`);
      }
      if (await done()) return;
      if (await snapshot() !== before) continue;
      // Owner report of 4 Dec 2026: a step that waits for a saved passphrase (`forgot`) also names the way out of a forgotten one.
      await io.write(`\n${ownerTextLine("warn", `${what} is not done yet.`)}\n`);
      for (;;) {
        const picked = await choose(COCKPIT_NOT_DONE_QUESTION, [{ label: "Try again", effect: "Runs this step again." },
          { label: "More about this step", effect: "Shows what this step needs." },
          ...(forgot ? [{ label: "I forgot my passphrase", effect: "Shows the safe ways out. Nothing is deleted." }] : [])]);
        if (picked === 2) throw new Forgot();
        if (picked === 0) break;
        await io.write(`\n${guide ? setupGuideText(guide) : `${what} is not done yet. Try it again, or press Ctrl+Q to leave; your progress is kept.`}\n\n`);
      }
    }
  };

  /** A model from a list: a number, or text to search; 0.13.0 U2 (A-25): Enter alone never picks one. Undefined: type an ID instead.
   * `provider`: the first-setup list read with the owner's key (its recommended model is marked; the same-key list marks its own). */
  const pickModel = async (models: readonly ModelChoice[], provider?: PrivateBrainProvider): Promise<ModelChoice | undefined> => {
    const recommended = provider === "anthropic" ? PRIVATE_MODEL_RECOMMENDED.anthropic : undefined;
    let query = "";
    for (;;) {
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      // 0.13.0 U2 (spec 2.4): the recommended model of this provider (when it has one) is listed first and marked; nothing is picked by Enter.
      const ordered = recommended ? [...models.filter((choice) => choice.id === recommended), ...models.filter((choice) => choice.id !== recommended)] : models;
      const matches = ordered.filter((choice) => words.every((word) => `${choice.id} ${choice.label}`.toLowerCase().includes(word)));
      const shown = matches.slice(0, LIST_ROWS);
      if (!shown.length) { await io.write(`No model matches "${query}". The whole list is shown again.\n`); query = ""; continue; }
      await io.write([...choiceLines([...shown.map((choice) => ({ label: `${choice.label}${choice.id === recommended ? "  Recommended" : ""}`,
        effect: choice.hint && choice.hint !== choice.label ? choice.hint : "" })), { label: "Type a model ID", effect: "For a model not in the list." }]),
        ...(matches.length > shown.length ? [`  ... ${matches.length - shown.length} more: type part of a name to search.`] : []),
        ...(provider ? ["", recommended ? COCKPIT_RECOMMENDED_TEXT : COCKPIT_NOT_RECOMMENDED_TEXT] : []), ""].join("\n"));
      const answer = await ask(`Model [1-${shown.length + 1}, or text to search]: `);
      if (answer === "") { await io.write(`Type a number from 1 to ${shown.length + 1}, or part of a name to search. Nothing is chosen for you here.\n`); continue; }
      const index = Number(answer) - 1;
      if (Number.isInteger(index) && index >= 0 && index < shown.length) return shown[index];
      if (index === shown.length) return undefined;
      const exact = models.find((choice) => choice.id === answer);
      if (exact) return exact;
      query = answer;
    }
  };
  const typedModel = async (): Promise<ModelChoice> => {
    for (;;) {
      const value = await ask("Model ID (as on your provider's model page): ");
      if (isPrivateBrainModelId(value)) return { id: value, label: value };
      await io.write("Use a model ID of letters, numbers, dots, underscores, colons or hyphens, optionally vendor/model.\n");
    }
  };
  /** The API key provider. A1 (owner decision): an unfinished option is not shown, so the ChatGPT subscription is not listed until it works. */
  const chooseProvider = async (): Promise<PrivateBrainProvider> => {
    // 0.13.0 U2 (spec 2.4): the guide's text and effects; no Enter default.
    await io.write(guideBlock("model.provider", { index: 1, count: 4, choices: [] }));
    const picked = await choose("Who provides your AI model?", SETUP_STEP_GUIDE["model.provider"].choices!, null);
    return PROVIDERS[picked] ?? "openai";
  };
  /** Provider, key (checked at once; retry on a clear error) and the live model list. Undefined: not finished this attempt. */
  const chooseProviderAndModel = async (): Promise<{ provider: PrivateBrainProvider; apiKey: string; choice: ModelChoice } | undefined> => {
    const provider = await chooseProvider();
    const label = PRIVATE_BRAIN_PROVIDER_LABELS[provider];
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      if (attempt === 1) await io.write(guideBlock("model.key", { index: 2, count: 4 }));
      const apiKey = (await secret(`Paste your ${label} API key (hidden; create one at ${KEY_PAGES[provider]}): `)).trim();
      if (!/^[!-~]{1,4096}$/.test(apiKey)) { await io.write("That is not an API key (printable characters only, no spaces). Paste it again.\n"); continue; }
      await io.write(`Checking the key with ${label}...\n`);
      const checked = await deps.models.check(provider, apiKey);
      if (checked.kind === "rejected") {
        await io.write(`${ownerTextLine("warn", `${label} rejected this key. Check that you copied all of it and that it has not been deleted, then paste it again.`)}\n`); continue;
      }
      if (checked.kind === "unavailable") {
        await io.write(`${ownerTextLine("warn", `${label} could not be reached. Check this computer's internet connection, then paste the key again. Nothing was saved.`)}\n`); continue;
      }
      await io.write(`${ownerTextLine("ok", `${label} accepted the key.`)}\n`);
      if (checked.models.length) await io.write(guideBlock("model.pick", { index: 3, count: 4, choices: [] }));
      const choice = checked.models.length ? await pickModel(checked.models, provider) ?? await typedModel() : await typedModel();
      return { provider, apiKey, choice };
    }
    return undefined;
  };
  /** D2: an OpenRouter model's catalog price goes into the budget record, so the USD budget estimates its calls at that price. */
  const capturePrice = async (id: string, provider: PrivateBrainProvider, choice: ModelChoice, value?: string): Promise<void> => {
    if (provider !== "openrouter" || !choice.price) return;
    await io.write(await deps.models.price(id, choice, value)
      ? "Saved this model's OpenRouter price for your AI budget.\n"
      : "This model's price could not be stored; the AI budget counts its calls at the highest listed price until it is.\n");
  };
  /** A new passphrase typed twice, under the wallet's policy too (NFC-stable), so it can protect both. */
  const newPassphrase = async (): Promise<string | undefined> => {
    await io.write("Choose a passphrase to encrypt the key on this computer: at least 12 characters. You can use the same one for the trading wallet "
      + "next, so one passphrase unlocks both after a restart. A lost passphrase cannot be recovered.\n");
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      const first = await secret("New passphrase (hidden): ");
      if (!isTradingWalletPassphrase(first)) { await io.write("Use at least 12 characters and at most 1024 bytes, without control characters.\n"); continue; }
      const second = await secret("Repeat the passphrase (hidden): ");
      if (second.normalize("NFC") === first.normalize("NFC")) return first;
      await io.write("The two passphrases did not match. Try again.\n");
    }
    return undefined;
  };
  /** K5: a passphrase the runner just accepted (the model key's, or the trading wallet's) is this run's one passphrase. */
  const accepted = (value: string): void => { passphrase = value; deps.passphrases?.remember(value); };
  const report = async (result: CockpitModelResult, value: string): Promise<boolean> => {
    if (result.kind === "ok") { accepted(value); return true; }
    await io.write(result.kind === "wrong_passphrase" ? "Wrong passphrase: it did not open the saved key. Nothing was changed.\n" : `${result.text}\n`);
    return false;
  };
  const currentPassphrase = (purpose: string) => secret(`Passphrase of the saved model key (hidden; ${purpose}): `);

  // Whether this run paired or linked: the ceiling step then waits for the page (otherwise it only shows an open request).
  let fresh = false;
  // T13 R3: the agent was named in this run (no welcome-back line for it).
  let freshAgent = false;
  // T13 R2: this run started the runner (its wallet step may then say "The runner restarted").
  let startedRunner = false;
  try {
    // 0 and 1. What you need (a computer with no agent yet), then the agent: the one this computer knows, or a new name.
    // T13 R1: a runner folder left by a crash or power loss is repaired with one Enter (the existing recovery), then the flow continues.
    // Owner report of 4 Dec 2026: a computer that already has an agent asks which one to continue with, and always offers a new agent
    // and the way out of a forgotten passphrase (chooseAgent).
    const chosen = await chooseAgent(await inspectOrRepair());
    const state = chosen.state;
    agentId = chosen.id;
    const id = agentId;
    io.agent?.(id);
    // The runner starts by itself (shadow mode; it cannot trade).
    if (state.process !== "running") {
      // Review finding 2: a known agent whose data went away since the first card (set aside from another window) is not started anew.
      if (!freshAgent && !(await knownAgents()).includes(id)) throw new Stop(COCKPIT_DATA_NOT_IN_PLACE);
      await io.write(`\nStarting the runner for ${id}: a small background program on this computer that holds ${id}'s trading wallet and AI key. `
        + "It starts not armed, so it cannot trade.\n");
      if (!await deps.start(id)) throw new Stop(COCKPIT_START_UNCONFIRMED);
      startedRunner = true;
    }
    // A runner started by another version lacks the cockpit's runner side (setup guide, balance, card-line filtering), so
    // the cockpit does not use it: the owner restarts it on this version first.
    let versions = await deps.versions();
    // T13 version change (design screen 1): the cockpit closes the old runner itself with today's shutdown rules, then starts this version.
    if (versions.runner !== versions.cli && deps.replaceRunner && deps.shutdownWarning) {
      await replaceOldRunner(deps.replaceRunner, deps.shutdownWarning, versions, [...new Set([...state.agents, id])]);
      startedRunner = true;
      versions = await deps.versions();
    }
    if (versions.runner !== versions.cli) {
      // Phase 1: the restart stops exits; say so first when an agent is armed or positions are open (a failed read says nothing more).
      let warning: string | null = null;
      try { warning = deps.shutdownWarning ? await deps.shutdownWarning() : null; } catch { warning = null; }
      throw new Stop(`The runner was started by balchemy ${versions.runner ?? "an older version"}; this is ${versions.cli}. `
        + "Run balchemy runner shutdown, then balchemy again (unlock the trading wallet again afterwards)."
        + (warning ? `\n${warning}\nbalchemy runner shutdown asks you to type SHUTDOWN first; afterwards balchemy shows the positions and asks your passphrase once to unlock and arm again.` : ""));
    }
    // T13 R3: an agent this computer knew whose first setup is not finished hears where it stands before its next step opens.
    if (!freshAgent) await welcomeBack(id);
    // After the version check: an older runner cannot add agents (prepare adds this one when the running runner lacks it).
    // No chat has been open in this run yet, so the way out of a forgotten passphrase may also offer to set the local data aside.
    let current = await prepareOrWayOut(id, true);
    // 7 to 10. Chat: the agent takes over; the setup card and later cards open the owner's commands and the chat comes back afterwards.
    // K5b: the owner can switch to another agent (or add a new one) from the chat; the runner is never restarted for it.
    for (;;) {
      chatOpened = true;
      const exit = await deps.openChat(current, await readSetupChecklist(current, readers));
      if (exit.kind === "quit") return { kind: "left", agentId: current };
      if (exit.kind === "restart") {
        try { current = await restartRunner(current); agentId = current; }
        catch (error: unknown) {
          // A refused or left step returns to the chat (still OFFLINE until the runner answers); nothing else was changed.
          io.agent?.(current);
          if (error instanceof Stop) await io.write(`\n${closedText(error.reason)}\nBack to ${current}.\n`);
          else if (error instanceof TerminalError) await io.write(`\n${error.title}: ${error.cause}\n${error.fix}\nBack to ${current}.\n`);
          // The runner still does not answer (a transport or lifecycle error): the chat comes back instead of the cockpit ending.
          else await io.write(`\nThe runner still does not answer. Nothing else was changed. Press Ctrl+R again in a moment, or leave and run balchemy again.\nBack to ${current}.\n`);
        }
        continue;
      }
      if (exit.kind === "switch" || exit.kind === "new") {
        let next = exit.kind === "switch" ? exit.agentId : "";
        try {
          if (exit.kind === "new") {
            let chosen = "";
            next = await step({ kind: "SETUP", title: "New agent" }, async () => {
              await io.write("\nA new agent: it is added to the running runner not armed (it cannot trade). Your other agents keep running as they are.\n");
              for (;;) {
                const name = await ask("Name the new agent (or press Enter to go back): ");
                if (!name || isId(name)) { chosen = name; return name; }
                await io.write("Use letters, digits, dots, underscores, colons or hyphens, starting with a letter or digit.\n");
              }
            }, async () => (chosen ? `New agent: ${chosen}.` : "No new agent was added. Nothing was changed."));
            if (!next) continue;
            if (isId(next) && next !== current) replyLanguageAuto(next);
          }
          if (next === current || !isId(next)) continue;
          await io.write(`\nSwitching to ${next}. ${current} keeps running as it is${exit.kind === "new" ? "" : " (its trading state stays as it is)"}.\n`);
          // The next agent's steps write its own rows (they never land in the chat of the agent still on screen).
          io.agent?.(next);
          // Each agent has its own model key and wallet; the passphrase typed for the previous one is not reused.
          passphrase = undefined; deps.passphrases?.forget(); fresh = false;
          next = await prepareOrWayOut(next, false);
          current = next; agentId = next;
        } catch (error: unknown) {
          // Leaving the other agent's steps returns to this agent's chat; a refused step shows its reason. Nothing was changed for `current`.
          io.agent?.(current);
          if (error instanceof Stop) await io.write(`\n${closedText(error.reason)}\nBack to ${current}.\n`);
          else if (error instanceof TerminalError) await io.write(`\n${error.title}: ${error.cause}\n${error.fix}\nBack to ${current}.\n`);
          else throw error;
        }
        continue;
      }
      try {
        if (exit.card.kind === "model") await step(cardMeta(exit.card), () => modelAttempt(current, true), () => modelRow(current));
        else if (exit.card.kind === "chat_plan") {
          // L5: the plan card is the flow's own (no owner command exists for it); its row is the card's result.
          const planId = exit.card.planId; let row = "";
          // R3-6: with the one-off buy step wired the card may take the trading-wallet passphrase, so it is a secret card from the start.
          const meta = deps.chatPlans?.approval ? { ...cardMeta(exit.card), secret: true } : cardMeta(exit.card);
          await step(meta, async () => { row = await runChatPlanCard(io, deps.chatPlans, current, planId); }, async () => row);
        } else await deps.runCard(current, exit.card);
      } catch (error: unknown) {
        // A refused or failed command ends only that card: its message is shown and the chat continues. Nothing was retried.
        if (error instanceof Stop) { await io.write(`\n${closedText(error.reason)}\n`); continue; }
        if (!(error instanceof TerminalError)) throw error;
        await io.write(`\n${error.title}: ${error.cause}\n${error.fix}\n`);
      }
      // A1: the chat is still on screen (the card ran inside it); there is no "Press Enter to return to the chat" any more.
    }
  } catch (error: unknown) {
    if (error instanceof Stop) { await io.write(`\n${error.reason}\n`); return { kind: "stopped", ...(agentId ? { agentId } : {}), reason: error.reason }; }
    // Every setup passphrase prompt runs under prepareOrWayOut; a "forgot" that still reaches here only leaves, changing nothing.
    if (error instanceof Forgot) { await io.write(`\n${LEFT}\n`); return { kind: "stopped", ...(agentId ? { agentId } : {}), reason: LEFT }; }
    throw error;
  }

  type Inspected = Awaited<ReturnType<typeof readers.inspect>>;
  /** The runner's state; a folder a crash or power loss left behind is repaired with one Enter first (T13 R1). */
  async function inspectOrRepair(): Promise<Inspected> {
    try { return await readers.inspect(""); }
    catch (error: unknown) {
      if (!isRecoveryRequired(error) || !deps.recover) throw error;
      return repairRunner(deps.recover, deps.repairProbe);
    }
  }
  /** Every agent this computer knows: the running runner's and the runner folder's (read-only; an unreadable part counts as none). */
  async function knownAgents(): Promise<string[]> {
    let running: readonly string[] = [];
    try { running = (await readers.inspect("")).agents; } catch { running = []; }
    return [...new Set([...running, ...safe(deps.known)])];
  }
  /** Owner report of 4 Dec 2026: the first card. With no agent yet it names one (a computer whose earlier data was set aside may bring
   * it back first). With one or more agents it always asks: continue with one of them, set up a new agent beside them, or the way out
   * of a forgotten passphrase. Enter keeps the first agent. Nothing is started, moved or changed by this card itself. */
  async function chooseAgent(first: Inspected): Promise<{ id: string; state: Inspected }> {
    let state = first;
    for (;;) {
      const known = [...new Set([...state.agents, ...safe(deps.known)])];
      if (known.length === 0) {
        const out = deps.wayOut;
        const folders = out && state.process === "stopped" ? safe(() => out.setAsideFolders()) : [];
        if (out && folders.length) {
          const picked = await step({ kind: "SETUP", title: "Earlier local data" }, async () => {
            await io.write(COCKPIT_SET_ASIDE_FOUND);
            return choose("Set up a new agent, or bring earlier data back?", [{ label: "Set up a new agent", effect: "Starts step 1. The earlier data stays where it is." },
              ...folders.map((folder) => ({ label: `Bring back the data of ${folder.when}`, effect: "Moves the earlier folder back. Nothing is merged or deleted." }))]);
          }, chosenRow("Earlier local data"));
          if (picked > 0) {
            const outcome = await out.bringBack(folders[picked - 1]!.name);
            if (outcome === "restored") await io.write("\nBrought back, exactly as it was. Nothing was deleted or changed in it.\n");
            else await io.write(`\n${COCKPIT_BRING_BACK_REFUSED}\n`);
            state = await inspectOrRepair();
            continue;
          }
        }
        freshAgent = true;
        let named = "main";
        const name = await step({ kind: "SETUP", title: "Name this agent", ...at("name") }, async () => {
          // 0.13.0 U2 (spec 2.3): the guide's text, the ten steps and what to have ready.
          await io.write(guideBlock("name.agent").replace(/\n$/, ""));
          await io.write(`\n${COCKPIT_REQUIREMENTS}`);
          for (;;) {
            const typed = (await ask("Name this agent [Enter = main]: ")) || "main";
            if (isId(typed)) { named = typed; return typed; }
            await io.write("Use letters, digits, dots, underscores, colons or hyphens, starting with a letter or digit.\n");
          }
        }, async () => `Agent name: ${named}.`);
        replyLanguageAuto(name);
        return { id: name, state };
      }
      const picked = await step({ kind: "SETUP", title: "Which agent" }, () => choose("Which agent?", [...known.map((name) => ({ label: `Continue with ${name}`, effect: `Opens ${name} where you left it.` })),
        { label: "Set up a new agent", effect: "A second agent beside the others, with its own AI key, passphrase and trading wallet. Nothing that exists is changed." },
        { label: "I forgot my passphrase", effect: "Shows the safe ways out. Nothing is deleted." }]), chosenRow("Which agent"));
      if (picked < known.length) return { id: known[picked]!, state };
      if (picked > known.length && await wayOut(known, true) === "back") continue;
      const name = await nameNewAgent(known);
      if (!name) continue;
      freshAgent = true;
      replyLanguageAuto(name);
      return { id: name, state };
    }
  }
  /** A new agent beside the ones this computer has: only its name is asked here ("" when the owner goes back). A name that exists is refused. */
  async function nameNewAgent(known: readonly string[]): Promise<string> {
    let named = "";
    return step({ kind: "SETUP", title: "New agent" }, async () => {
      await io.write("\nA new agent beside the ones on this computer. It starts not armed (it cannot trade) and gets its own AI key, passphrase and "
        + "trading wallet. Your other agents and their data stay exactly as they are.\n");
      for (;;) {
        const typed = await ask("Name the new agent (or press Enter to go back): ");
        if (!typed) return "";
        if (known.includes(typed)) { await io.write(`${typed} already exists on this computer. Type another name.\n`); continue; }
        if (isId(typed)) { named = typed; return typed; }
        await io.write("Use letters, digits, dots, underscores, colons or hyphens, starting with a letter or digit.\n");
      }
    }, async () => (named ? `New agent: ${named}.` : "No new agent was added. Nothing was changed."));
  }
  /** Owner report of 4 Dec 2026: the way out of a forgotten passphrase. It says plainly that nothing recovers the passphrase or the money,
   * then offers: back (Enter), a new agent beside the old one (`new`: the caller asks its name), or, only where `aside` allows it (no chat
   * has been open in this run) and the runner calls exist, setting the local data aside. A set-aside that ran ends the cockpit (Stop);
   * one the owner declined comes back as `back`. */
  async function wayOut(agents: readonly string[], aside: boolean): Promise<"back" | "new"> {
    const canAside = aside && deps.wayOut !== undefined;
    const picked = await step({ kind: "SETUP", title: "Forgot your passphrase" }, async () => {
      await io.write(COCKPIT_FORGOT_TEXT + (aside ? "" : COCKPIT_FORGOT_ASIDE_LATER));
      return choose("What do you want to do?", [{ label: "Go back", effect: "Back to the passphrase question. Try again." },
        { label: "Set up a new agent beside it", effect: "The old agent and its data stay as they are. The new one gets its own key, passphrase and wallet." },
        ...(canAside ? [{ label: "Set this computer's local data aside", effect: "Moves Balchemy's local data to a new folder beside it and starts fresh. "
          + `Nothing is deleted. Asks you to type ${COCKPIT_SET_ASIDE_PHRASE}.` }] : [])]);
    }, chosenRow("Forgot your passphrase"));
    if (picked === 0) return "back";
    if (picked === 1) return "new";
    await setAside(agents);
    return "back";
  }
  /** Sets the whole runner folder aside after the owner's typed SET ASIDE. A running runner is closed first under today's shutdown rules:
   * with anything armed or any open position (or a read that failed, counted as exposed) only the typed SHUTDOWN closes it, and the
   * exposure is read again right before the shutdown. Returns only when the owner declined (nothing was changed); every other outcome
   * ends the cockpit with its plain reason. Nothing is deleted on any path. */
  async function setAside(agents: readonly string[]): Promise<void> {
    const out = deps.wayOut;
    if (!out) return;
    const exposure = async (): Promise<string | null> => {
      if (!deps.shutdownWarning) return COCKPIT_VERSION_UNREADABLE;
      try { return await deps.shutdownWarning(); } catch { return COCKPIT_VERSION_UNREADABLE; }
    };
    const typedPhrase = async (phrase: string): Promise<boolean> => {
      const typed = await io.ask(`${phrase} › `);
      if (typed === null) throw new Stop(LEFT);
      return typed === phrase;
    };
    const closeFirst = async (warning: string): Promise<boolean> => {
      await io.write(`\nThe runner is running, and it is working for you right now:\n${warning}\n\n`
        + "Closing it stops watching those positions. After the move these agents are in no runner at all: nothing watches those positions "
        + "until the data is brought back and each agent is armed again.\n\n"
        + `Type exactly ${RUNNER_SHUTDOWN_PHRASE} to close it. Any other answer leaves it running and moves nothing.\n${ownerTextLine("type", RUNNER_SHUTDOWN_PHRASE)}\n`);
      return typedPhrase(RUNNER_SHUTDOWN_PHRASE);
    };
    let running = false;
    const confirmed = await step({ kind: "CONFIRM", title: "Set the local data aside" }, async () => {
      // Whether a runner is running is read once, here: a runner that starts later is never closed (the move then refuses, changing nothing).
      try { running = (await readers.inspect("")).process === "running"; }
      catch { throw new Stop("The runner's state could not be read just now. Nothing was moved or changed. Run balchemy again."); }
      await io.write(cockpitSetAsideText(agents));
      let warning = running ? await exposure() : null;
      if (running && warning === null) await io.write("\nThe runner is running. Nothing is armed and no position is open; it is closed before the move.\n");
      if (warning !== null && !await closeFirst(warning)) return false;
      await io.write(`\nType exactly ${COCKPIT_SET_ASIDE_PHRASE} to move it. Any other answer changes nothing.\n${ownerTextLine("type", COCKPIT_SET_ASIDE_PHRASE)}\n`);
      if (!await typedPhrase(COCKPIT_SET_ASIDE_PHRASE)) return false;
      if (running && warning === null) {
        warning = await exposure();
        if (warning !== null) { await io.write("\nThe runner changed while you answered.\n"); if (!await closeFirst(warning)) return false; }
      }
      return true;
    });
    if (!confirmed) { await io.write(SET_ASIDE_DECLINED); return; }
    if (running) {
      await io.write("\nClosing the runner.\n");
      const closed = await out.close();
      if (closed === "not_closed") throw new Stop(COCKPIT_SET_ASIDE_NOT_CLOSED);
      if (closed === "close_unknown") throw new Stop(COCKPIT_SET_ASIDE_CLOSE_UNKNOWN);
    }
    const moved = await out.setAside();
    if (moved.kind !== "moved") throw new Stop(setAsideNotMoved(running, moved.kind === "busy"));
    throw new Stop(cockpitSetAsideDone(moved.folder, agents));
  }
  /** One agent's setup steps, with the way out: a "forgot" at one of its passphrase prompts opens the way out card, and a new agent
   * chosen there is set up instead (the old agent and its data are not touched). Returns the agent that was prepared. `aside`: whether
   * setting the local data aside may be offered (only before any chat was open in this run). */
  async function prepareOrWayOut(first: string, aside: boolean): Promise<string> {
    let id = first;
    for (;;) {
      try { await prepare(id); return id; }
      catch (error: unknown) {
        if (!(error instanceof Forgot)) throw error;
        const agents = await knownAgents();
        if (await wayOut(agents, aside) === "back") continue;
        const name = await nameNewAgent(agents);
        if (!name) continue;
        replyLanguageAuto(name);
        await io.write(`\nSetting up ${name}. ${id} and its data stay exactly as they are.\n`);
        // The new agent's steps write its own rows; the passphrase typed for the other agent is not reused.
        io.agent?.(name);
        passphrase = undefined; deps.passphrases?.forget(); fresh = false;
        id = name; agentId = name;
      }
    }
  }

  /** T13 R1: the repair screen of an unclean runner folder. Enter runs the existing recovery once; q (or Esc) leaves with nothing changed. */
  async function repairRunner(recover: NonNullable<CockpitDeps["recover"]>, probe: CockpitDeps["repairProbe"]): Promise<Awaited<ReturnType<typeof readers.inspect>>> {
    // Review F-02 (design principle 6: unknown is not zero): "Nothing is trading now" only after the read-only probe proved it.
    let quiet = false;
    try { quiet = probe !== undefined && await probe() === "quiet"; } catch { quiet = false; }
    if (!quiet) throw new Stop(COCKPIT_REPAIR_MAYBE_RUNNING);
    const repair = await step({ kind: "SETUP", title: "Repair the runner" }, async () => {
      await io.write(COCKPIT_REPAIR_TEXT);
      // 0.13.0 U2 (spec 2.13, A-4): numbered; Enter repairs (the existing recovery, which refuses a runner that still answers).
      return await choose("Repair it and start again?", [{ label: "Repair now", effect: "Runs the repair, then starts again. Your wallet, settings and positions are kept." },
        { label: "Leave it", effect: "Balchemy closes. Nothing is changed." }]) === 0;
    });
    if (!repair) throw new Stop("Nothing was changed. Run balchemy again when you want to repair the runner.");
    const outcome = await recover();
    if (outcome === "busy") throw new Stop(COCKPIT_REPAIR_BUSY);
    if (outcome === "failed") throw new Stop(COCKPIT_REPAIR_FAILED);
    try { return await readers.inspect(""); }
    catch (error: unknown) { if (isRecoveryRequired(error)) throw new Stop(COCKPIT_REPAIR_FAILED); throw error; }
  }
  /** T13 R4 (design section 4.4): the runner stopped answering while the cockpit was open. The same path as a fresh start: R1 (the one-Enter
   * repair, only after its read-only probe), a start only when no runner process is running (a slow runner is never started twice), the
   * version check, then R2 (the wallet unlock asks the passphrase again). Nothing arms or resumes beyond R2's existing path. */
  async function restartRunner(id: string): Promise<string> {
    let now: Awaited<ReturnType<typeof readers.inspect>>;
    try { now = await readers.inspect(""); }
    catch (error: unknown) {
      if (!isRecoveryRequired(error) || !deps.recover) throw error;
      now = await repairRunner(deps.recover, deps.repairProbe);
    }
    if (now.process === "running") await io.write("\nThe runner is running; nothing was started again. Its answers come back by themselves.\n");
    else {
      // Review finding 2: "again" must be true. Data set aside from another window while this chat was open is never started anew.
      if (!(await knownAgents()).includes(id)) throw new Stop(COCKPIT_DATA_NOT_IN_PLACE);
      await io.write(`\nStarting the runner for ${id} again. It starts not armed, so it cannot trade.\n`);
      if (!await deps.start(id)) throw new Stop(COCKPIT_RESTART_UNCONFIRMED);
      startedRunner = true;
    }
    const versions = await deps.versions();
    if (versions.runner !== versions.cli) {
      throw new Stop(`The runner was started by balchemy ${versions.runner ?? "an older version"}; this is ${versions.cli}. Leave the cockpit and run balchemy again.`);
    }
    // The passphrase typed before the restart is not reused: the unlock after a restart asks for it again (R2).
    passphrase = undefined; deps.passphrases?.forget(); fresh = false;
    // Owner report of 4 Dec 2026: a forgotten passphrase has its way out here too (a new agent; the chat was open, so no set-aside).
    return prepareOrWayOut(id, false);
  }
  /** T13 R3 (design section 4.4): where an unfinished first setup stands, from the one step list (setup-steps.ts): what is done and the
   * next step. Shown only while the strategy step (the setup card's batch) is not done; a failed read shows nothing. */
  async function welcomeBack(id: string): Promise<void> {
    let checklist: SetupStepState[];
    try { checklist = await readSetupChecklist(id, readers); } catch { return; }
    const mode: SetupFlowMode = deps.guardrails && await deps.guardrails.mode(id).catch((): "off" => "off") === "setup" ? "guardrails" : "legacy";
    const rows = setupFlowChecklist(mode, checklist);
    const stored = rows.find((row) => row.state !== "done");
    if (!stored || rows.find((row) => row.id === "strategy")?.state === "done") return;
    // Conformance review 6 (spec 2.1): the ten shown steps, so "Setup 5 of 10" counts what the card's "Step x of 10" counts; the guardrails
    // variant keeps its own list.
    const shown = mode === "legacy" ? setupDisplayChecklist(checklist) : rows.map((row, index) => ({ step: index + 1, title: row.title, state: row.state }));
    const next = shown.find((row) => row.state !== "done");
    if (!next) return;
    const done = shown.filter((row) => row.state === "done").map((row) => `✓ ${row.title}`);
    await io.write(`\nWelcome back · ${id} · Setup ${next.step} of ${shown.length}\n  Done:  ${done.length ? done.join("  ") : "nothing yet"}\n`
      + `  Next:  ${next.title}\n`);
  }
  /** 0.13.0 U2 (UX spec 2.2, decision 4): the first run no longer asks the reply language; a new agent answers in the language the owner
   * writes in (`auto`). Screens and cards stay in English; /lang and Settings still change it. */
  function replyLanguageAuto(id: string): void { deps.language?.set(id, "auto"); }
  /** T13 version change (design screen 1): the old runner is closed by the existing shutdown path under its own rules: with nothing armed
   * and no open position (read without unlocking anything), Enter closes it; with anything exposed, or a read that failed (counted as
   * exposed, as today), only the typed SHUTDOWN does, and any other answer leaves it running. The exposure is read again right before the
   * shutdown, so an Enter given to a quiet runner never closes one that became exposed meanwhile. */
  async function replaceOldRunner(replace: NonNullable<CockpitDeps["replaceRunner"]>, warn: NonNullable<CockpitDeps["shutdownWarning"]>,
    versions: { cli: string; runner: string | null }, agents: string[]): Promise<void> {
    const exposure = async (): Promise<string | null> => {
      try { return await warn(); } catch { return COCKPIT_VERSION_UNREADABLE; }
    };
    const old = versions.runner ? `an older version (${versions.runner})` : "an older version";
    const confirmed = await step({ kind: "SETUP", title: "Start the new runner" }, async () => {
      let warning = await exposure();
      if (warning === null) {
        await io.write(`A runner from ${old} is still running. This version (${versions.cli}) needs a fresh one. `
          + "Nothing is armed and no position is open.\n");
        // 0.13.0 U2 (spec 2.2, A-4): numbered; Enter starts the new one (nothing is armed and no position is open, read again below).
        if (await choose("Close the old runner and start the new one?", [{ label: "Start the new runner", effect: "The old one is closed first. "
          + "Nothing is armed and no position is open." }, { label: "Not now", effect: "Balchemy closes. The old runner keeps running as it is." }]) !== 0) return false;
        warning = await exposure();
        if (warning === null) return true;
        await io.write("\nThe old runner changed while you answered.\n");
      }
      await io.write(`A runner from ${old} is still running, and it is working for you right now:\n${warning}\n\n`
        + "Closing it stops watching those positions until you unlock and arm again in the new one. You will be asked for your passphrase once.\n\n"
        + `Type exactly ${RUNNER_SHUTDOWN_PHRASE} to close it and start the new one. Any other answer leaves it running.\n${ownerTextLine("type", RUNNER_SHUTDOWN_PHRASE)}\n`);
      const typed = await io.ask(`${RUNNER_SHUTDOWN_PHRASE} › `);
      if (typed === null) throw new Stop(LEFT);
      return typed === RUNNER_SHUTDOWN_PHRASE;
    });
    if (!confirmed) throw new Stop(COCKPIT_VERSION_KEPT);
    await io.write("\nClosing the old runner and starting the new one (not armed, so it cannot trade).\n");
    const outcome = await replace(agents);
    if (outcome === "not_closed") throw new Stop(COCKPIT_VERSION_NOT_CLOSED);
    if (outcome === "close_unknown") throw new Stop(COCKPIT_VERSION_CLOSE_UNKNOWN);
    if (outcome === "not_started") throw new Stop(COCKPIT_VERSION_NOT_STARTED);
  }
  /** Finding 25 (27 Nov 2026): the wallet unlock in the step card. A wrong passphrase asks again right here, with the Caps Lock and keyboard
   * hint, instead of a command and "q to leave". Every try goes to the runner, so its wrong-passphrase throttle (five free, then a growing
   * wait) counts each one and ends the loop; Esc leaves as before. Without the one-try seam (tests, an older runner) the wallet command's own
   * prompt runs, as before. */
  async function unlockInPlace(id: string, label: string): Promise<void> {
    if (!deps.unlockWallet) { await deps.runWallet(id, "unlock"); return; }
    await io.write(COCKPIT_FORGOT_HINT);
    for (;;) {
      const value = await secret(label);
      // Owner report of 4 Dec 2026: Enter with nothing typed is never sent as a passphrase try (it cannot be one); it opens the way out.
      if (value === "") throw new Forgot();
      const tried = await deps.unlockWallet(id, value);
      if (tried === "unlocked") { accepted(value); await io.write("Trading wallet unlocked.\n"); return; }
      if (tried === "throttled") { await io.write(UNLOCK_THROTTLED); return; }
      if (tried === "unknown") { await io.write("\nThe trading wallet unlock could not be confirmed. Nothing else was changed.\n"); return; }
      await io.write(`Wrong passphrase: it did not unlock the trading wallet. Check Caps Lock and keyboard layout, then type it again.\n${COCKPIT_FORGOT_HINT}`);
    }
  }
  /** One agent's deterministic steps; each is skipped when already done. Used for the first agent and for every switch or new agent. */
  async function prepare(id: string): Promise<void> {
    // Owner decision of 19 Nov 2026: a running runner without this agent gets it added (shadow, unarmed); every other agent keeps
    // running as it is (armed ones stay armed). Re-read on every call: a switch happens long after the first read.
    const now = await readers.inspect("");
    if (now.process === "running" && !now.agents.includes(id)) {
      await io.write(`\nAdding ${id} to the running runner (not armed, so it cannot trade). Your other agents keep running as they are.\n`);
      if (!await deps.register(id)) throw new TerminalError({ code: "RUNTIME_ERROR", title: "Agent not added to the running runner",
        cause: `The runner is running with ${now.agents.join(", ") || "no agents"}; ${id} could not be added.`,
        fix: `Check balchemy runner status, then try: balchemy runner add ${id}. Your other agents were not changed.`, exitCode: 2 });
    }
    flowMode = deps.guardrails && await deps.guardrails.mode(id).catch((): "off" => "off") === "setup" ? "guardrails" : "legacy";
    // 2 and 3. AI model: provider and API key (checked at once), then a model from the live list; a saved one is kept or changed.
    const model = await readers.model(id);
    if (!model.ready) {
      // A saved key waits for its passphrase: the "not done yet" question also names the way out of a forgotten one.
      await step({ kind: "SETUP", title: "AI model", secret: true, ...at("model") },
        () => until(async () => (await readers.model(id)).ready, () => modelAttempt(id, false), "Connecting a model", undefined, model.saved === true, "model.provider"), () => modelRow(id));
    }
    await stepsAfterModel(id);
  }
  /** The Balchemy row of a finished model card (code-read; the key never appears). */
  async function modelRow(id: string): Promise<string | undefined> {
    if (!(await readers.model(id)).ready) return "The AI model is not connected. Nothing else was changed.";
    const saved = await deps.models.saved(id);
    return saved ? `AI model ready: ${PRIVATE_BRAIN_PROVIDER_LABELS[saved.provider]} / ${saved.model}.` : "AI model ready.";
  }

  /** One model attempt. `fromChat` (the /model card): a ready model can be kept without the passphrase. */
  async function modelAttempt(id: string, fromChat: boolean): Promise<void> {
    {
      const model = await readers.model(id);
      await io.write(`\n${SETUP_STEP_GUIDE["model.provider"].purpose}\n`);
      if (model.saved === "unavailable") { await deps.runModel(id, "model"); return; }
      if (model.saved === true) {
        const saved = await deps.models.saved(id);
        const label = saved ? `${PRIVATE_BRAIN_PROVIDER_LABELS[saved.provider]} / ${saved.model}` : "a saved model";
        await io.write(`Saved: ${label}.\n`);
        const ready = fromChat && model.ready;
        const failure = await deps.models.lastFailure?.(id).catch(() => undefined);
        if (failure) await io.write(`${failure}\n`);
        const keep = await choose("Keep it or change it?", [{ label: `Keep ${label}`, effect: ready ? "Nothing changes." : "Asks your passphrase." },
          { label: "Change it", effect: "Another model with the same key, or a new provider or key." }]) === 0;
        if (keep && ready) { await io.write("Kept. Nothing was changed.\n"); return; }
        // Owner report of 4 Dec 2026: in setup (not the chat's model card) Enter with nothing typed at the saved key's passphrase prompt
        // (keeping it, or changing the model or key, which needs it too) opens the way out of a forgotten passphrase.
        if (!fromChat) await io.write(COCKPIT_FORGOT_HINT);
        if (keep) {
          for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
            const value = await secret("Passphrase (hidden; with one passphrase it also unlocks the trading wallet): ");
            if (value === "" && !fromChat) throw new Forgot();
            if (await report(await deps.models.unlock(id, value), value)) return;
          }
          return;
        }
        const sameKey = saved ? await choose("What changes?", [{ label: "Change the model", effect: `Same ${PRIVATE_BRAIN_PROVIDER_LABELS[saved.provider]} key, another model.` },
          { label: "Change the provider or the key", effect: "You paste a new key." }]) === 0 : false;
        if (saved && sameKey) {
          // The key never leaves the runner, so its provider's own list cannot be read here. 0.13.0 (D-20261205-01 (4)): OpenAI and
          // Anthropic list the models of this version's price table (recommended first, with prices); OpenRouter reads its public list.
          // An ID that is not on the list is refused (a model the provider does not know fails every call).
          const list = saved.provider === "openrouter" ? await deps.models.publicModels() : privateModelTableChoices(saved.provider);
          if (saved.provider === "openrouter" && !list) await io.write("OpenRouter's model list could not be read right now; type the model ID instead.\n");
          let choice: ModelChoice;
          for (;;) {
            choice = list?.length ? await pickModel(list) ?? await typedModel() : await typedModel();
            if (!list?.length || list.some((item) => item.id === choice.id) || privateModelListed(saved.provider, choice.id)) break;
            await io.write(`${choice.id} is not on the ${PRIVATE_BRAIN_PROVIDER_LABELS[saved.provider]} model list, so it was not saved. Choose a model `
              + "from the list by its number.\n");
          }
          const value = await currentPassphrase("it stays the same");
          if (value === "" && !fromChat) throw new Forgot();
          if (await report(await deps.models.reselect(id, choice.id, value), value)) await capturePrice(id, saved.provider, choice, value);
          return;
        }
        const chosen = await chooseProviderAndModel();
        if (!chosen) return;
        const value = await currentPassphrase("replacing the key needs it; it stays the same");
        if (value === "" && !fromChat) throw new Forgot();
        if (await report(await deps.models.save(id, { provider: chosen.provider, model: chosen.choice.id, apiKey: chosen.apiKey, passphrase: value }), value)) {
          await capturePrice(id, chosen.provider, chosen.choice, value);
        }
        return;
      }
      const chosen = await chooseProviderAndModel();
      if (!chosen) return;
      const value = await newPassphrase();
      if (value === undefined) return;
      await io.write("Encrypting the key on this computer...\n");
      if (await report(await deps.models.save(id, { provider: chosen.provider, model: chosen.choice.id, apiKey: chosen.apiKey, passphrase: value }), value)) {
        await io.write(`Model ready: ${PRIVATE_BRAIN_PROVIDER_LABELS[chosen.provider]} / ${chosen.choice.id}.\n`);
        await capturePrice(id, chosen.provider, chosen.choice, value);
      }
    }
  }

  async function stepsAfterModel(id: string): Promise<void> {
    // 4. Daily AI budget (the existing budget command; raising above the current limit keeps its typed BUDGET confirmation).
    const budget = deps.budget;
    if (budget && (await budget.read(id))?.set === false) {
      // 0.13.0 U2 (spec 2.5): asked once, here (the setup card shows it as a fact); the guide's text says what it does.
      await step({ kind: "SETUP", title: "AI budget", ...at("model", 3) }, () => until(async () => (await budget.read(id))?.set !== false, async () => {
        await io.write(guideBlock("budget.amount"));
        for (;;) {
          // Owner decision of 26 Nov 2026 (cockpit UX S3): no pre-filled budget; an empty answer asks again.
          const value = await ask(COCKPIT_BUDGET_QUESTION);
          if (!value) { await io.write(`${COCKPIT_BUDGET_REQUIRED}\n`); continue; }
          if (/^(0|[1-9][0-9]{0,3})(?:\.[0-9]{1,2})?$/.test(value) && Number(value) >= 0.1 && Number(value) <= 1000) { await budget.set(id, value); return; }
          await io.write(`${COCKPIT_BUDGET_REQUIRED}\n`);
        }
      }, "The AI budget", undefined, false, "budget.amount"), async () => { const read = await budget.read(id); return read?.set ? `AI budget: ${read.limit} a day.` : undefined; });
    }

    // 5. Trading wallet (before the Hub visit, so the Hub page never waits for it): create or import, or unlock after a restart.
    // A secret card: a new wallet's key is shown inside it, and passphrases are typed into it.
    // T13 R2: a wallet that is locked when this step starts is the restart case ("Welcome back"); its passphrase card says so first.
    const restarted = (await readers.wallet(id)).wallet === "locked";
    let welcomed = false;
    if ((await readers.wallet(id)).wallet !== "unlocked") await step({ kind: "SETUP", title: restarted ? "Welcome back" : "Trading wallet", secret: true, ...at("wallet") }, () => until(async () => (await readers.wallet(id)).wallet === "unlocked", async () => {
      const wallet = await readers.wallet(id);
      if (wallet.wallet === "held" || wallet.binding === "held") throw new Stop(cockpitWalletRepairText(id));
      if (wallet.wallet === "unavailable") throw new Stop("The trading wallet's state could not be read right now. Nothing was changed. Run balchemy again in a "
        + "moment; to see the runner's state, run: balchemy runner status");
      if (wallet.wallet === "absent") {
        // 0.13.0 U2 (spec 2.6, A-4): the guide's text and two numbered choices; Enter creates (the one default that sets no money or risk).
        await io.write(guideBlock("wallet.choice", { index: 1, count: 2, choices: [] }));
        const action = await choose("Trading wallet", SETUP_STEP_GUIDE["wallet.choice"].choices!) === 0 ? "create" : "import";
        await io.write("\nUse the same passphrase as in step 2, so one passphrase unlocks the AI model and the wallet after a restart.\n");
        // Finding 25 (27 Nov 2026): setup always uses the one passphrase chosen for the AI key; no "same or separate" question. (A separate
        // one stays possible outside the cockpit: balchemy runner wallet <agent> create asks its own when the model key is set up apart.)
        const shared = passphrase !== undefined && isTradingWalletPassphrase(passphrase) ? passphrase : undefined;
        await deps.runWallet(id, action, shared);
        return;
      }
      if (wallet.wallet !== "locked") return;
      // Phase 1 one-step resume: open positions after a restart have no stop-loss until the agent is armed again, so the arm
      // command runs now (positions first, one passphrase for unlock and arm, the typed ARM <agent> kept).
      let open: number | null = null;
      try { open = deps.openPositions ? await deps.openPositions(id) : null; } catch { open = null; }
      if (restarted && !welcomed) {
        // T13 R2 (design section 4.4): what a restart means, and the open positions read without unlocking anything (unknown is never 0).
        // The restart sentence only when this run started the runner; a wallet found locked in a running runner (locked by hand, or an agent
        // not unlocked since the runner's start) gets the plain fact.
        welcomed = true;
        await io.write(["", "This step asks for: your passphrase.", "",
          startedRunner ? "The runner restarted. After a restart the trading wallet is locked and the agent is never armed until you arm it again."
            : "The trading wallet is locked (it locks after every runner start). The agent cannot be armed while it is locked.",
          `  Open positions   ${open === null ? "not readable" : open === 0 ? "none" : `${open}: not watched while locked`}`, "",
          "Unlock the trading wallet to continue.", ""].join("\n"));
      }
      if (!deps.resume) open = null;
      if (open !== null && open > 0 && deps.resume) {
        // T13 R2: "restarted" only when this run started the runner; otherwise the plain fact.
        await io.write(startedRunner ? `\nThe runner restarted while ${id} holds open positions: their stop-loss and take-profit stay off until you arm it again.\n`
          : `\nThe trading wallet of ${id} is locked while it holds open positions: their stop-loss and take-profit stay off until you arm it again.\n`);
        await deps.resume(id, passphrase);
        if ((await readers.wallet(id)).wallet !== "locked") return;
        await io.write("The trading wallet is still locked. Enter its passphrase to unlock it (arm later with the arm card).\n");
      } else if (passphrase !== undefined && deps.unlockWallet) {
        // Phase 2: the passphrase that just unlocked the model key is tried once on the wallet (no second prompt with one passphrase).
        const tried = await deps.unlockWallet(id, passphrase);
        if (tried === "unlocked") { await io.write("Trading wallet unlocked with the same passphrase.\n"); return; }
        if (tried === "throttled") { await io.write(UNLOCK_THROTTLED); return; }
        await io.write(tried === "rejected" ? "\nThat passphrase did not unlock the trading wallet, so this wallet has a passphrase of its own. Type it below.\n"
          : "\nThe trading wallet unlock could not be confirmed. Type its passphrase to unlock it.\n");
        await unlockInPlace(id, "Trading wallet passphrase (hidden): ");
        return;
      } else await io.write("\nThe trading wallet is locked (it locks after every runner start). Type your passphrase to unlock it.\n");
      await unlockInPlace(id, UNLOCK_PROMPT);
    }, "The trading wallet", async () => JSON.stringify(await readers.wallet(id)), restarted, "wallet.choice"),
    async () => (await readers.wallet(id)).wallet === "unlocked" ? "Trading wallet ready and unlocked." : undefined);

    // A2 T7 (plan section 2.8 step 2): switched on, a new agent types its five guardrails once BEFORE the Hub visit, where it signs them.
    // `off` (and every legacy agent) runs today's steps unchanged.
    const gmode = deps.guardrails ? await deps.guardrails.mode(id).catch((): "off" => "off") : "off";
    const signer = deps.guardrails;
    let limits: RunnerGuardrailsLimits | undefined;
    if (signer && gmode === "setup") {
      limits = await step({ kind: "SETUP", title: "Signed limits", ...at("limits") }, async () => {
        await io.write("\nStep: your limits.\n");
        const typed = await signer.form(id);
        if (!typed) throw new Stop(LEFT);
        return typed;
      }, async () => "Limits typed; you sign them with your Hub wallet in the next step.");
    }
    // 6. ONE Hub visit: pairing (identity only; it grants no trading), then the runner links the wallet and the page asks for the ceiling.
    if (await readers.pairing(id) !== "paired") await step({ kind: "SETUP", title: "Hub link", ...at("link") }, () => until(async () => await readers.pairing(id) === "paired", async () => {
      // 0.13.0 U2 (spec 2.7): part 1 of 4, from its guide entry; the browser flow itself is unchanged.
      await io.write(guideBlock("link.pair", { index: 1, count: 4 }).replace(/^\nQuestion 1 of 4/, "\nPart 1 of 4"));
      fresh = true;
      await deps.runPairing(id);
    }, "Linking to your Hub account", undefined, false, "link.pair"), async () => await readers.pairing(id) === "paired" ? "Linked to your Hub account (identity only; no trading)." : undefined);
    // A2a seal step (between pairing and the wallet link and the ceiling, whose worker trusts only the sealed owner wallet): the whole Hub
    // wallet address to compare, Enter (finding 30), the settings, and the wallet passphrase. K5 (owner decision of 27 Nov 2026): the
    // passphrase this run already verified is offered first (`passphrases`); only if the runner refuses it is it asked once.
    // Existing paired agents get it on their next start (migration). A seal that is only looser than the current settings is not a setup
    // step: arm and /resume open the same card inline.
    const ownerPin = deps.ownerPin;
    // A2 T7 (step 3b/3c): in the guardrails setup the seal card's passphrase is kept in memory for the first guardrails request only.
    let sealPassphrase: string | undefined;
    const capture = gmode === "setup" ? (value: string): void => { sealPassphrase = value; } : undefined;
    try {
    if (ownerPin && await readers.pairing(id) === "paired" && await ownerPin.need(id) === "needed") {
      await step({ kind: "CONFIRM", title: "Confirm your Hub wallet", secret: true, ...at("link") }, () => until(async () => await ownerPin.need(id) !== "needed",
        async () => { await io.write(`\nPart 2 of 4 · Confirm your Hub wallet\n${SETUP_STEP_GUIDE["link.confirm"].purpose}\n`);
          await (capture ? ownerPin.seal(id, capture) : ownerPin.seal(id)); }, "Confirming your Hub wallet", undefined, false, "link.confirm"),
      async () => await ownerPin.need(id) === "sealed" ? "Hub wallet and settings sealed on this computer." : undefined);
    }
    if ((await readers.wallet(id)).binding !== "bound") await step({ kind: "WAITING", title: "Linking the trading wallet", ...at("link") }, () => until(async () => (await readers.wallet(id)).binding === "bound", async () => {
      const wallet = await readers.wallet(id);
      if (wallet.binding === "held") throw new Stop(cockpitWalletRepairText(id));
      if (wallet.binding === "unavailable") throw new Stop("Balchemy could not be reached to check the wallet link. Nothing is wrong on your side and nothing "
        + "was changed. Check this computer's internet connection, then run balchemy again.");
      if (wallet.wallet !== "unlocked") return;
      await io.write("\nPart 3 of 4 · Link the trading wallet\nThe runner is linking this trading wallet to your Hub account, so Balchemy accepts its trades. Nothing to type.\n");
      fresh = true;
      await deps.waitForLink(id);
    }, "Linking the trading wallet", async () => JSON.stringify(await readers.wallet(id)), false, "link.wallet"),
    async () => (await readers.wallet(id)).binding === "bound" ? "Trading wallet linked to your Hub account." : undefined);
    if (signer && gmode === "setup") {
      // A2 T7 (step 3c): the runner opens the request for exactly the typed limits; the same Hub page shows them and the owner signs, then
      // types SET LIMITS here. The spend ceiling step does not apply (the guardrails replace it). An unsigned request never gates the flow:
      // the setup card asks again.
      const typed = limits ?? await signer.form(id);
      if (typed && (await readers.wallet(id)).binding === "bound") {
        let signed = false;
        await step({ kind: "WAITING", title: "Sign your limits", secret: true, ...at("link") }, async () => { signed = await signer.sign(id, typed, sealPassphrase); },
          // D2 F5: whether they are sealed here is the signature result's own line (written in this card); "sealed" is never claimed here.
          async () => (signed ? "Limits signed with your Hub wallet." : "The limits are not signed yet; the setup card asks again."));
      }
      return;
    }
    // K2: the spend ceiling on the same Hub page (skippable; arming asks for an approval otherwise). Its card opens only when it waits.
    if (gmode === "off" && deps.ceiling) await deps.ceiling(id, fresh);
    } finally { sealPassphrase = undefined; }
  }
}
function safe<T>(read: () => T[]): T[] { try { return read(); } catch { return []; } }
