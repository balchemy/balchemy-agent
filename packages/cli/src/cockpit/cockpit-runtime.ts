/** Production wiring of the cockpit: every step and card is the existing owner command function with its own prompts,
 * reviews and typed confirmations, exactly as `balchemy runner <command>` runs it. This module adds no mutation of its own.
 * Phase 2: the model step uses the runner's model operations (private-brain-ui.ts) and the setup card saves each value through its
 * existing command after the one summary confirmation (cockpit-setup.ts), answering that command's typed phrase for that value only.
 * A1 one screen: every command here writes into, and asks through, the one cockpit screen (cockpit-terminal.tsx): its `write`, its
 * `createPrompt` and its `guardSignals` are the in-screen card's (card-host.ts), and the waits stop on the card's Esc instead of SIGINT.
 * The commands, their checks and their typed phrases are unchanged; only where their text is drawn changed. */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as path from "node:path";
import { requestRunner, RunnerTransportError } from "../runner/client.js";
import { SOCKET_FILE } from "../runner/daemon.js";
import type { RunnerAgentState } from "../runner/protocol.js";
import { stopLocalAgent } from "../runner/lifecycle.js";
import type { PrivatePositionView } from "../runner/private-position-protocol.js";
import type { BehaviorRuleRevision, BehaviorRules } from "@balchemyai/agent-rules";
import { renderTerminalQrPlain } from "../tui/terminal-qr.js";
import { CARD_OWNER_TEXT, ownerTextLine, ownerTextQr } from "../runner/owner-text.js";
import { aboveCeiling, cockpitSystemLanguage, cockpitUnbreakableSummary, lowerLimitsAnswer, lowerSlippageAccepts, type CockpitAgentRow,
  type CockpitCommandDeps } from "./cockpit-commands.js";
import { cockpitMode, runCockpitResume, type CockpitEntriesResumeOutcome } from "./cockpit-resume.js";
import { offerCockpitExitRebind, readCockpitExitBaseline, type CockpitExitRebindDeps } from "./cockpit-exit-rebind.js";
import { parsePrivateExitRebindRequest, privateExitRebindBinding, PrivateExitRebindTransportError,
  requestPrivateExitRebind } from "../runner/private-exit-rebind-protocol.js";
import { readSetupRulesReview, setupDirectiveAmount, setupGuardedProposalReview, setupProposalReview, setupProposalText, setupRulesSummary,
  type SetupCompiledView, type SetupGuardedReviewContext } from "./cockpit-setup.js";
import { DRAFT_KEEP_ANSWER, DRAFT_KEEP_FIRST_TEXT, DRAFT_KEEP_TEXT, DRAFT_UNCHECKED, draftAmountRefusal, draftDcaRefusal, draftForeignLines, draftForeignNumbers,
  ownerTypedAmount, type DraftNumber } from "./cockpit-draft.js";
import { RunnerLifecycleError } from "../runner/metadata.js";
import { exchangeWithSocketProof, sessionProofSecret, socketProofSession, socketProofUnlock, type SocketProofSecret } from "../runner/private-socket-proof-client.js";
import { formatPrivateOwnerPinResult, readPrivateOwnerPinNeed, readPrivateOwnerPinSealed, runPrivateOwnerPinSeal } from "../runner/private-owner-pin-ui.js";
import { privateRuleExitSnapshot } from "../runner/private-arming.js";
import { CARD_DETAILS, type CardPrompt, type CardScope, type WaitKeys } from "../tui/cockpit/card-host.js";
import { privateStatedMaxPositions } from "../runner/private-typed-rules.js";
import { cockpitExecutionNotes } from "./cockpit-panel.js";
import type { CockpitFeed } from "./cockpit-feed.js";
import { openBrowser } from "../browser.js";
import type { CliFlags } from "../cli-options.js";
import { TerminalError } from "../errors.js";
import type { CockpitMemory, CockpitRevisions, CockpitSide } from "../tui/cockpit/CockpitScreen.js";
import { createCockpitTerminal, type CockpitTerminal } from "../tui/cockpit/cockpit-terminal.js";
import { startLocalRunnerChat } from "../tui/LocalRunnerChat.js";
import { formatRunnerShutdownWarning, inspectLocalRunner, readRunnerShutdownExposure, readRunnerVersion, registerLocalAgent,
  runnerShutdownExposed, shutdownLocalRunner, startLocalRunner, type RunnerStatus } from "../runner/lifecycle.js";
import { closeCockpitRunner, listCockpitSetAside, probeCockpitRepair, runCockpitBringBack, runCockpitRepair, runCockpitSetAside } from "./cockpit-repair.js";
import { cockpitKeepAwakeLine, readRunnerKeepAwake } from "../runner/private-keep-awake.js";
import { runPrivatePositionCommand } from "../runner/private-position-ui.js";
import { PACKAGE_VERSION } from "../package-version.js";
import { knownRunnerAgents, runnerNotRunningError } from "../runner/not-running.js";
import { PAIRING_CONTINUE_PHRASE, isPairingConfirmation, pairingApprovalDetails, pairingConfirmationPhrase, runAutoPairing, runPairingCommand, type AutoPairingCard,
  type AutoPairingCodeCache, type AutoPairingEvent } from "../runner/pairing-workflow.js";
import { formatPrivateArmResult, formatPrivateSpendLimitsResult, lamportsToSol, parsePrivateCapArgument, privateSpendCapErrorText, runPrivateArmCommand,
  runPrivateSpendLimitsCommand } from "../runner/private-arming-ui.js";
import { parsePrivateArmingRequest, privateArmingBinding, PrivateArmingTransportError, requestPrivateArming,
  type PrivateSpendLimitsView } from "../runner/private-arming-protocol.js";
import { samePrivateCap } from "../runner/private-spend-cap.js";
import { privateModelFailureLine } from "../runner/private-brain-ui.js";
import { approvePrivateChatPlanRow, readPrivateAdhocOutcomes, readPrivateBrainTarget, readPrivateEngineStatus, requestPrivateBrain,
  type PrivateBrainTarget } from "../runner/private-brain-client.js";
import { parsePrivateBrainRequest, type PrivateBrainInterpret, type PrivateBrainResponse } from "../runner/private-brain-protocol.js";
import { operationConfirmationText, privateRuleApproval, runPrivateRuleCommand, type RuleCommandResult, type RulePrompt } from "../runner/private-rule-commands.js";
import { formatPrivateSizingResult, parsePrivateSizingArguments, runPrivateSizingCommand, type PrivateSizingReviewFacts } from "../runner/private-sizing-ui.js";
import type { PrivateLimitsReviewFacts } from "../runner/private-arming-ui.js";
import { privateBalchemyConnectionReason, runPrivateSolanaRpcCommand } from "../runner/private-solana-rpc-ui.js";
import { formatPrivateTradingWalletResult, runPrivateTradingWalletCommand, tradingBindingRefusalText, type PrivateTradingWalletCommandResult,
  type WalletPrompt } from "../runner/private-trading-keystore-ui.js";
import { confirmPrivateChatPlan, privateBrainBinding, readPrivateChatPlan, readPrivateSavedModel, readPrivateModelStatus, runPrivateModelOperation,
  type PrivateBrainTransport, type PrivateModelOperation } from "../runner/private-brain-ui.js";
import { PRIVATE_ADHOC_BUYS_ENABLED, PRIVATE_CHAT_PLANS_ENABLED, type PrivateChatPlanRecord } from "../runner/private-chat-plans.js";
import { PRIVATE_KERNEL_LIMITS_ENABLED, PRIVATE_KERNEL_LIMITS_OFF_TEXT, PRIVATE_KERNEL_SEAL_HELD_TEXT, privateKernelLimitsRemoveText } from "../runner/private-kernel-limits.js";
import { fetchProviderModels, fetchPublicOpenRouterModels, ModelCatalogError } from "../runner/private-model-catalog.js";
import { formatPrivateModelBudgetResult, privateModelBudgetConfirmation, runPrivateModelBudgetCommand, savePrivateModelPrice,
  type PrivateModelBudgetCommandResult } from "../runner/private-model-budget-ui.js";
import { formatPrivateModelUsd } from "../runner/private-model-prices.js";
import { PRIVATE_BRAIN_PROVIDER_LABELS } from "../runner/private-brain-providers.js";
import { runPrivateLaunchpadCommand } from "../runner/private-launchpad-ui.js";
import { privateRuleStateCause, privateRuleStopLossRefusal, PRIVATE_RULE_JUDGMENT_DISARM_TEXT, PRIVATE_RULE_JUDGMENT_POSITIONS_OPEN_TEXT,
  PRIVATE_RULE_JUDGMENT_GUARDRAILS_OPEN_TEXT, PRIVATE_RULE_JUDGMENT_STOP_REQUIRED_TEXT } from "../runner/private-rule-commands.js";
import { PRIVATE_JUDGMENT_ENTRIES_ENABLED, PRIVATE_JUDGMENT_EXECUTION_ENABLED, PRIVATE_JUDGMENT_READINGS_ENABLED, PRIVATE_MODEL_EXITS_ENABLED,
  privateJudgmentRevision } from "../runner/private-judgment.js";
import { privateReviewSetupCapacity } from "../runner/private-position-review.js";
import { setupJudgmentView, setupReadingsBind, setupReadingsFilterProposals, setupReadingsKey, setupSavedReadings, SETUP_JUDGMENT_UNBREAKABLE_TITLE } from "./cockpit-judgment.js";
import { privateSetupRpcDone } from "../runner/private-setup-context.js";
import { isPrivateRuleJudgmentContext, type RuleCommitReceipt, type RuleProposal } from "../runner/private-rule-store.js";
import { COCKPIT_ARM_JUDGMENT_WATCH_ONLY, COCKPIT_STARTED_TEXT, cockpitApprovalOffCardText, cockpitArmReview, cockpitArmRow } from "./cockpit-arm.js";
import { PRIVATE_ADHOC_APPROVAL_HEADS } from "../runner/private-adhoc-arming.js";
import { runDirectiveCoach, runSetupCard, setupJudgmentRuleLines, setupProofCache, setupProofReason, type SetupApplyResult, type SetupBatch, type SetupCardDeps,
  type SetupProofCache, type SetupSavedState } from "./cockpit-setup.js";
import { privateSetupRequest, requestPrivateSetup, type PrivateCeilingRefusal, type PrivateSetupCeilingView, type PrivateSetupLinkView,
  type PrivateSetupView } from "../runner/private-setup-protocol.js";
import { readSetupChecklist, SETUP_CHAT_STEP, SETUP_DEFAULTS, type SetupStateReaders, type SetupStepState } from "../runner/setup-state.js";
import { createSetupStateReaders } from "../runner/setup-state-readers.js";
import { cardMeta, nextSetupStepLine, nextStepCard, readFirstSetupOpen, readFirstSetupState, readSetupProgress, setupProgressDone, type CockpitCard, type SetupProgress } from "./cockpit-cards.js";
import { createCockpitFeed } from "./cockpit-feed.js";
import { cockpitBuyTrading } from "./cockpit-plan-approval.js";
import { runPrivateSignalCommand } from "../runner/private-signal-ui.js";
import { runPrivateSubmissionCommand } from "../runner/private-submission-ui.js";
import type { CockpitDeps, CockpitIo, CockpitModelResult } from "./cockpit-flow.js";
import { emptySetupDraft, SETUP_FAILURE_CHOICES, SETUP_FAILURE_KEPT, SETUP_PAUSED_ROW, setupDraftAfter, setupDraftChange, setupDraftRetry, setupDraftRun, setupPausedView,
  type SetupDraft, type SetupDraftRun } from "./cockpit-setup-draft.js";
import { setupDraftMode } from "./cockpit-chat.js";
import { choose } from "./cockpit-choose.js";
import { CLEAR_SCREEN } from "../runner/private-trading-keystore-ui.js";
import { runSetupKernelQuestions, setupKernelArgs, SETUP_JUDGMENT_LIMIT_QUESTIONS, SETUP_LIMIT_QUESTIONS } from "./cockpit-setup.js";
export { cockpitLimitDefault } from "./cockpit-setup.js";
import { formatPrivateGuardrailsResult, formatPrivateGuardrailsStatus, privateGuardrailsStatusPlan, readPrivateGuardrailsPlan, readPrivateGuardrailsReviewContext,
  readPrivateGuardrailsStatus, runPrivateGuardrailsCommand, runPrivateGuardrailsSignature } from "../runner/private-guardrails-ui.js";
import type { PrivateGuardrailsStatus } from "../runner/private-guardrails-protocol.js";
import { privateGuardrailDirection, privateGuardrailInput, PRIVATE_GUARDRAIL_FIELDS } from "../runner/private-guardrails-text.js";
import { COCKPIT_LIMITS_REVIEW_UNREADABLE } from "./cockpit-limits-text.js";
import type { RunnerGuardrailsLimits } from "@balchemyai/agent-sdk";
import { runGuardrailsForm, runGuardrailsSetupCard } from "./cockpit-setup.js";

type Flags = Pick<CliFlags, "json" | "ci" | "yes" | "force" | "dryRun" | "quiet">;
const FLAGS: Flags = Object.freeze({ json: false, ci: false, yes: false, force: false, dryRun: false, quiet: false });
const silent = (): void => {};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const OPENING = "I finished the first setup steps here. Please guide me through the rest, one step at a time.";
/** K2 waits: the automatic link (each pass 2 s, up to 2 minutes, then the flow asks to retry) and the ceiling page (3 s, 30 minutes). */
const LINK_POLL_MS = 2_000;
const LINK_WAIT_MS = 2 * 60_000;
const CEILING_POLL_MS = 3_000;
const CEILING_WAIT_MS = 30 * 60_000;
const short = (address: string): string => `${address.slice(0, 4)}…${address.slice(-4)}`;
/** A lamport amount as a bare SOL number ("0.25"), the form the limit prompts accept. */
const sol = (value: string): string => lamportsToSol(value).replace(/ SOL$/, "");
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
    const stop = (): void => { clearTimeout(timer); resolve(); };
    signal.addEventListener("abort", stop, { once: true });
  });
}

/** K5b: the panel's mode word (defined with the /resume card, cockpit-resume.ts). */
export { cockpitMode };
/** K5b: the typed phrase of the /resume card. */
export function cockpitResumePhrase(agentId: string): string { return `RESUME ${agentId}`; }
/** Delivery 3b T11 (display only): the setup card's "can check about N open AI positions" figure as the cockpit reads it from the runner: the
 * model status (a ready model only: its provider and model), then the AI budget status (its captured model price, and today's daily limit
 * unless the card is about to save another), priced by privateReviewSetupCapacity, the brain's own O2 figure. Undefined (the card leaves the
 * line out) when the model is not ready or the status is not readable, or the budget command answers anything but a status; a throw
 * propagates (the card leaves the line out as well). */
export async function cockpitReviewCapacity(read: { status(): Promise<PrivateBrainResponse>; budget(): Promise<PrivateModelBudgetCommandResult> },
  input: { exactSource: string; rules: BehaviorRules; dailyLimitMicroUsd?: number }, nowMs: number): Promise<number | undefined> {
  const status = await read.status();
  if (!status.ok || status.model?.state !== "ready") return undefined;
  const budget = await read.budget();
  if (budget.kind !== "status") return undefined;
  return privateReviewSetupCapacity({ provider: status.model.provider, model: status.model.model,
    ...(budget.status.modelPrice ? { captured: budget.status.modelPrice } : {}),
    dailyLimitMicroUsd: input.dailyLimitMicroUsd ?? budget.status.policy.dailyLimitMicroUsd,
    revision: { source: { exactSource: input.exactSource }, rules: input.rules }, nowMs });
}

/** Owner-facing line of one automatic-link state (undefined: the flow's own wallet step takes over). */
export function cockpitLinkText(view: PrivateSetupLinkView): string | undefined {
  switch (view.state) {
    case "linked": return `Trading wallet linked to your Hub account: ${short(view.address)}.\n`;
    case "waiting_lease": return "Linking your trading wallet... waiting for the runner to report to Balchemy (Esc stops waiting).\n";
    case "linking": return "Linking your trading wallet...\n";
    case "retrying": return `Linking your trading wallet... trying again: ${tradingBindingRefusalText(view.reason)}\n`;
    case "unavailable": return "The link state could not be read right now; trying again...\n";
    case "refused": return `The trading wallet was not linked: ${tradingBindingRefusalText(view.reason)}\n`;
    case "off": case "unpaired": case "no_wallet": case "locked": return undefined;
  }
}
const CEILING_REFUSAL_TEXT: Record<PrivateCeilingRefusal, string> = {
  stale: "The trading wallet link changed since this request (re-pair this agent, then approve the ceiling again).",
  unverifiable: "This runner cannot check a wallet approval for this pairing (only a Solana pairing can approve a ceiling). Nothing trades until you arm; arming explains what is needed.",
  unsupported: "This Balchemy site does not offer the signed ceiling step yet. Arming asks for your wallet approval instead.",
  mismatch: "Balchemy's answer did not match what this runner asked for, so nothing was opened or stored. Arming asks for your wallet approval instead.",
  timed_out: "No signed ceiling arrived from the page in 30 minutes. You can approve it later when you arm.",
  too_many_open: "Balchemy refused a new request: too many requests are still open (or it is busy). Wait for older requests to expire (10 minutes), then choose Ask for a new request on the page.",
  request_failed: "Balchemy did not open the request. Choose Ask for a new request on the page to try again.",
  state_unavailable: "The local approval state could not be read. Nothing was changed; check balchemy runner status.",
};
/** Owner-facing text of one ceiling state. The check code is the runner's LOCAL one; the page shows Balchemy's and they must match. */
export function cockpitCeilingText(view: PrivateSetupCeilingView): string {
  switch (view.state) {
    case "idle": case "not_ready": return "Waiting for the trading wallet link...\n";
    case "waiting": return "Go back to the browser page. It asks for two amounts: the most this agent may ever spend on one buy, and in one day (SOL). "
      + "Then sign them with your Hub wallet. Waiting for the page...\n";
    case "retrying": return `Balchemy is ${view.reason === "rate_limited" ? "busy" : "not reachable right now"}; trying again...\n`;
    case "requesting": return `Opening the request for up to ${sol(view.perTradeLamports)} SOL per buy, ${sol(view.dailyLamports)} SOL per day...\n`;
    // T9 state E: what the page shows, the check code the page must show too, and what Esc means (said by the card's own hint).
    case "challenge": return [`Go back to the browser page. It shows up to ${sol(view.perTradeLamports)} SOL per buy and ${sol(view.dailyLamports)} SOL per day; `
      + "change them there if you want, then sign with your Hub wallet.",
      `The page must show this same check code: ${view.checkCode}. Sign only if it does. The request expires at ${new Date(view.expiresAt).toLocaleTimeString()}.`,
      "→ Waiting for your signature… (Esc: do this later; the agent cannot be armed without it)", ""].join("\n");
    case "expired": return "The request expired before it was signed. Choose Ask for a new request on the page; waiting...\n";
    case "approved": return view.perTradeLamports && view.dailyLamports
      ? `Ceiling signed: up to ${sol(view.perTradeLamports)} SOL per buy, ${sol(view.dailyLamports)} SOL per day. Nothing trades until you arm.\n`
      : "A wallet approval is already stored for this trading wallet. Nothing trades until you arm.\n";
    case "refused": return `${CEILING_REFUSAL_TEXT[view.reason]}\n`;
  }
}

/** Ink unrefs stdin when its screen ends (raw mode off). After another full-screen program (the model fallback) stdin is
 * referenced again, or the process could exit while the cockpit waits for the owner. */
export function restoreStdin(): void { if (typeof process.stdin.ref === "function") process.stdin.ref(); }

/** A prompt that answers only the exact typed phrase a command shows for the value the setup summary covered (cockpit-setup.ts). Its hidden
 * field answers nothing: the socket proof of these saves comes from the command's `proofSecret` (the setup batch's one prompt, or none). */
function answeringPrompt(answer: (label: string) => string | null): WalletPrompt {
  let closed = false;
  return { get closed() { return closed; }, line: async (label) => (closed ? null : answer(label)), secret: async () => null, close: () => { closed = true; } };
}
function answeringRulePrompt(source: string | null, accept: (phrase: string) => boolean): RulePrompt {
  let closed = false;
  return { get closed() { return closed; }, source: async () => (closed ? null : source), confirm: async (phrase) => !closed && accept(phrase),
    close: () => { closed = true; } };
}
const OPERATION_PHRASE = /^CONFIRM [0-9a-f]{8}$/;
/** A2 D2 F2: a rule card in guardrails mode whose guardrails cannot be read now (its review could not show what runs). */
const GUARDED_REVIEW_UNREADABLE = COCKPIT_LIMITS_REVIEW_UNREADABLE;

/** The public single-purpose pairing proof onto the clipboard (stdin of the platform tool, never an argument; no shell). */
async function copyToClipboard(text: string): Promise<boolean> {
  const tools: Array<[string, string[]]> = process.platform === "darwin" ? [["pbcopy", []]] : process.platform === "win32" ? [["clip", []]]
    : [["wl-copy", []], ["xclip", ["-selection", "clipboard"]], ["xsel", ["--clipboard", "--input"]]];
  for (const [command, args] of tools) {
    const ok = await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (value: boolean) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
      const child = spawn(command, args, { shell: false, stdio: ["pipe", "ignore", "ignore"] });
      const timer = setTimeout(() => { child.kill(); finish(false); }, 3000);
      child.on("error", () => finish(false)); child.on("exit", (code) => finish(code === 0));
      child.stdin.on("error", () => finish(false)); child.stdin.end(text);
    });
    if (ok) return true;
  }
  return false;
}

/** T9 state B (design screen 4): the pairing request the page made, in the card. What to compare (the Hub wallet and the site) stays on
 * screen; the technical lines (the local and server agent, the owner account, the Runner ID, the expiry) are in the card's details block
 * (Tab). The typed phrase and its comparison are the runner's own (isAutoPairingConfirmation), unchanged. */
export function cockpitPairingCardText(card: AutoPairingCard): string {
  return ["This step asks for: a typed phrase.", "", "The page asks to link this agent to:", `  Your Hub wallet   ${card.walletAddress}`,
    `  Site              ${card.site}`, "", "If that is not your wallet or not this site, press Esc.",
    "If your page shows an error instead of a code, another sign-in opened your link first: type nothing and press Esc.",
    "This links your identity only; it grants no trading.",
    `${CARD_DETAILS}Local agent: ${card.localAgentId}`, `${CARD_DETAILS}Owner account: ${card.ownerId}`, `${CARD_DETAILS}Server agent: ${card.agentId}`,
    `${CARD_DETAILS}Wallet network: ${card.walletChain}`, `${CARD_DETAILS}Runner ID: ${card.runnerFingerprint.match(/.{1,8}/g)?.join(" ")}`,
    `${CARD_DETAILS}Expires: ${card.expiresAt}`, "", "Type PAIR and the 8-character code shown on the page.", ""].join("\n");
}
/** Review F1: the card of a pairing request an earlier wait of this device signed (relayed again, or its receipt adopted, only after the
 * typed LINK). The word and its comparison are the runner's own (isPairingContinueConfirmation). */
export function cockpitEarlierPairingText(card: AutoPairingCard): string {
  return ["This step asks for: a typed word.", "", "This device signed a pairing request for this agent in an earlier wait. It links this agent to:",
    `  Your Hub wallet   ${card.walletAddress}`, `  Site              ${card.site}`, "",
    `Type ${PAIRING_CONTINUE_PHRASE} only if that is your wallet and this site.`,
    "If it is not, press Esc: this device sends nothing more for it and links nothing. Do not pair this local agent again; pair a new local agent instead.",
    "This links your identity only; it grants no trading.",
    `${CARD_DETAILS}Local agent: ${card.localAgentId}`, `${CARD_DETAILS}Owner account: ${card.ownerId}`, `${CARD_DETAILS}Server agent: ${card.agentId}`,
    `${CARD_DETAILS}Wallet network: ${card.walletChain}`, `${CARD_DETAILS}Runner ID: ${card.runnerFingerprint.match(/.{1,8}/g)?.join(" ")}`,
    "", `Type ${PAIRING_CONTINUE_PHRASE} to continue this pairing.`, ""].join("\n");
}
/** Review F1: the line after a stopped pairing wait. With a request still open the page can finish it; nothing is linked here without LINK. */
export function pairingStopText(result: { state: "cancelled" | "timed_out"; requestOpen?: true }): string {
  if (result.requestOpen) {
    return `${result.state === "cancelled" ? "Pairing stopped here" : "The wait ended"}, but the page can still finish the open request until it expires. `
      + `If it does, this device shows that wallet again and links nothing unless you type ${PAIRING_CONTINUE_PHRASE}.\n`;
  }
  return result.state === "cancelled" ? "Pairing stopped. Nothing was linked.\n" : "The page did not finish in time. Nothing was linked.\n";
}
/** T9: the countdown of a pairing request in the card's title rule, from the request's own expiry; undefined before one is known. */
export function pairingCountdown(expiresAt: number | undefined, now: number): string | undefined {
  if (expiresAt === undefined || !Number.isFinite(expiresAt)) return undefined;
  const left = Math.max(0, Math.floor((expiresAt - now) / 1000));
  return left === 0 ? "request expired" : `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left`;
}
/** Owner-facing text of one one-step pairing event. The response code is public (derived from the runner's response) and
 * is what the owner types on the Hub page before signing. */
export function autoPairingProgressText(event: AutoPairingEvent, again = false): string {
  switch (event.type) {
    // F4/F5: the link stands on its own line (the card draws a bare link unindented, unwrapped when it fits). On a retry it is the same
    // link and the browser is not opened a second time.
    case "link": return (again ? "Use the pairing page you already opened; it was not opened again. It is the same link as before:\n"
      : "The pairing page should open in your browser. If it did not, open this link (the same link every time for this agent):\n")
      + `${event.url}\n`
      + `Runner ID: ${event.runnerFingerprint.match(/.{1,8}/g)?.join(" ")} (the page must show this same Runner ID).\n`;
    case "browser_failed": return "The browser did not open. Open the link above yourself.\n";
    // T9 state A: one thing to do, then the wait.
    case "waiting_for_page": return "On the page: sign in with your own wallet, then press \"Start pairing\".\n→ Waiting for the page… (Esc stops)\n";
    case "code_mismatch": return `That code does not match your Hub page. ${event.attemptsLeft} ${event.attemptsLeft === 1 ? "try" : "tries"} left.\n`;
    case "challenge_expired": return "That request ran out of time. Nothing was linked. Start again on the page; the same browser tab keeps working.\n";
    // T9 state C.
    // Finding 31: the code to type on the page stands alone on its own line (the `type` role); the accepted code is a confirmed result.
    case "response_sent": return `${ownerTextLine("ok", "Code accepted.")}\nGo back to the browser page and type this Terminal code under "Terminal code":\n`
      + `${ownerTextLine("type", event.responseCode)}\nThen approve the signature in your wallet there.\n→ Waiting for the page…\n`;
    case "waiting_for_wallet": return "→ Waiting for your wallet signature on the page…\n";
    case "retrying": return event.reason === "unclear" ? "Balchemy did not answer clearly; still waiting...\n"
      : `Balchemy is ${event.reason === "rate_limited" ? "busy" : "not reachable right now"}; trying again...\n`;
    // Delivery 2 B.7 (flow v2): the code typed on the page; it is shown only here (never in the link or the QR).
    case "code": return "On the page: sign in with your own wallet, choose it, and type this code under \"Terminal code\":\n"
      + `${ownerTextLine("type", event.code)}\nThe code works for 10 minutes; a new one appears here if it runs out. Then press "Start pairing".\n`
      + "→ Waiting for the page… (Esc stops)\n";
    case "code_expired": return "That code ran out of time. A new code follows; nothing was linked.\n";
    case "approved_by_code": return `${ownerTextLine("ok", "The page used the code from this terminal.")}\nIt asks to link this agent to:\n`
      + `  Your Hub wallet   ${event.card.walletAddress}\n  Site              ${event.card.site}\n`
      + "If that is not your wallet or not this site, do not sign on the page and press Esc.\n"
      // Review F1: the signature already went to the page, so Esc withdraws nothing there; this device asks before it links anything.
      + `Esc only stops this wait: the page can still finish this request until it expires. If it does, this device shows that wallet again and links nothing unless you type ${PAIRING_CONTINUE_PHRASE}.\n`
      + "This links your identity only; it grants no trading.\n";
  }
}

/** The /directive change card's rule prompt: the coach's text replaces only the typed rule lines; the typed CONFIRM is the card's own.
 * F20 (canary of 26 Nov 2026): the card's hidden field also answers the runner's proof_required after the typed CONFIRM (the same prompt
 * `runner rules ... edit` asks), instead of the change failing for want of a passphrase that was never asked. */
export function directiveCardPrompt(real: CardPrompt, own: string, write: (text: string) => Promise<void>): RulePrompt {
  return { get closed() { return real.closed; }, source: async () => (real.closed ? null : own),
    confirm: (phrase, alternates, options) => real.confirm(phrase, alternates, options),
    secret: async (label) => { await write("Saving these rules needs your trading wallet passphrase (it is not stored).\n"); return real.secret(label); },
    close: () => real.close() };
}

/** T6: the rule prompt of a chat draft's review: when the draft holds numbers the owner did not type (marked ! in the review), the typed
 * keep (exact) comes first; then the command's own typed CONFIRM, unchanged. Any other answer cancels and nothing is saved. */
export function draftKeepPrompt(real: CardPrompt, foreign: () => readonly DraftNumber[], write: (text: string) => Promise<void>): RulePrompt {
  return { get closed() { return real.closed; }, source: () => real.source(),
    confirm: async (phrase, alternates, options) => {
      if (foreign().length) {
        await write(`${DRAFT_KEEP_TEXT} The confirmation comes after it.\n`);
        if (await real.line(DRAFT_KEEP_ANSWER) !== DRAFT_KEEP_ANSWER || real.closed) return false;
        // Review F4: the command's CONFIRM instruction was written above the keep; it is repeated for the field that follows.
        await write(`Kept. ${options?.trimEdges ? operationConfirmationText(phrase, "to store this revision") : `Type exactly ${phrase} to store this revision; any other answer cancels.`}\n`
          + `${ownerTextLine("type", phrase)}\n`);
      }
      return real.confirm(phrase, alternates, options);
    },
    secret: (label) => real.secret(label), close: () => real.close() };
}

/** T6: what the owner typed in this agent's chat in this run (the latest 20 messages), the only text a draft's numbers may come from. Review
 * F4: a slash command's line (/limit 0.1 0.5) is a command given to the cockpit, not text a draft's numbers may come from. */
export function cockpitOwnerText(entries: readonly { who: string; text: string }[]): string {
  return entries.filter((entry) => entry.who === "you" && !entry.text.trimStart().startsWith("/")).slice(-20).map((entry) => entry.text).join("\n");
}

/** Review F3: a setup save's thrown error, worded by code (a passphrase refusal in plain words); any other command error is not known to be
 * unsaved, so the card reads back. Delivery 3a-1 (M9): the runner refused switching to AI mode while the agent is armed or a trade is open
 * (nothing was saved); Delivery 3 review F1: matched through the command's own cause builder. Undefined: not a command error (rethrown). */
export function setupSaveErrorResult(error: unknown, agentId: string): SetupApplyResult | undefined {
  if (!(error instanceof TerminalError)) return undefined;
  if (error.cause === privateRuleStateCause("positions_open")) return { ok: false, text: PRIVATE_RULE_JUDGMENT_POSITIONS_OPEN_TEXT };
  if (error.cause === privateRuleStateCause("judgment_stop_required")) return { ok: false, text: PRIVATE_RULE_JUDGMENT_STOP_REQUIRED_TEXT };
  if (error.cause === privateRuleStateCause("judgment_disarm_required")) return { ok: false, text: PRIVATE_RULE_JUDGMENT_DISARM_TEXT };
  // D-20261129-29 (N1): an AI-mode strategy in guardrails mode while a position or trade is open (nothing was saved).
  if (error.cause === privateRuleStateCause("judgment_guardrails_open")) return { ok: false, text: PRIVATE_RULE_JUDGMENT_GUARDRAILS_OPEN_TEXT };
  const reason = setupProofReason(error.cause, agentId);
  return reason ? { ok: false, text: reason } : { ok: false, text: "", unknown: true };
}

/** T6 (review F3): the chat draft review's wiring, used by the rules_review card. `beforeConfirm`: a buy amount or a DCA amount the owner
 * did not type next to its unit refuses the draft (an amount is never taken from a draft); otherwise the stop-loss check (legacy mode).
 * `review`: the plain or guarded review with each number the owner did not type marked `!` and the keep announced before the CONFIRM.
 * `prompt`: the typed keep (exact) before the command's own CONFIRM. Until a review has read the draft, the draft counts as unchecked
 * (review F1: fail closed). */
/** Delivery 3a-1 (design 2.7.2): in AI mode the owner's own bytes are the strategy, so a chat-drafted strategy is never confirmed for a
 * judgment proposal or onto a judgment head (keyed on the judgment marker, whatever this build's seam). */
export const COCKPIT_DRAFT_JUDGMENT_REFUSAL = "Type your strategy yourself in /strategy; the AI never writes it for you. Nothing was confirmed.";
export function chatDraftReview(input: { owner: string; guarded: boolean; context: SetupGuardedReviewContext | undefined;
  stopLoss: (proposal: RuleProposal) => string | undefined }): {
  beforeConfirm(proposal: RuleProposal): string | undefined;
  review(proposal: RuleProposal, parent: BehaviorRuleRevision | null): string;
  prompt(real: CardPrompt, write: (text: string) => Promise<void>): RulePrompt;
} {
  let foreign: readonly DraftNumber[] = [DRAFT_UNCHECKED];
  // Read by the review (the command shows it before the confirmation check): a draft onto a judgment head is refused too.
  let judgmentParent = false;
  return {
    beforeConfirm(proposal) {
      if (judgmentParent || isPrivateRuleJudgmentContext(proposal.context) || proposal.compilation.rules.judgment !== undefined) return COCKPIT_DRAFT_JUDGMENT_REFUSAL;
      const amount = setupDirectiveAmount(proposal.compilation);
      if (amount !== undefined && !ownerTypedAmount(input.owner, amount)) return draftAmountRefusal(amount);
      const dca = proposal.compilation.rules.dca;
      if (dca) for (const value of [dca.amount, dca.maxTotal]) if (!ownerTypedAmount(input.owner, value, dca.unit)) return draftDcaRefusal(value, dca.unit);
      return input.guarded ? undefined : input.stopLoss(proposal);
    },
    review(proposal, parent) {
      judgmentParent = privateJudgmentRevision(parent);
      foreign = draftForeignNumbers(input.owner, setupProposalText(proposal));
      const keep = foreign.length ? `  ${DRAFT_KEEP_FIRST_TEXT}\n` : "";
      return input.context ? `${setupGuardedProposalReview(input.context)(proposal, parent)}${draftForeignLines(foreign).map((line) => `${line}\n`).join("")}${keep}`
        : `${setupProposalReview(proposal, parent, { foreign })}${keep}`;
    },
    prompt: (real, write) => draftKeepPrompt(real, () => foreign, write),
  };
}

/** T13 version change (review F2): the old runner's shutdown, then the fresh start of these agents (not armed, not resumed). Only a
 * shutdown the runner rejected is `not_closed` (it keeps running); a shutdown whose outcome is unknown (acknowledged but not finished in
 * time, an unreadable state, a lost reply, any other failure) is `close_unknown`, and nothing is started. */
export async function replaceRunnerWith(lifecycle: { shutdown(): Promise<RunnerStatus>; start(agents: string[]): Promise<RunnerStatus> },
  agents: string[]): Promise<"replaced" | "not_closed" | "close_unknown" | "not_started"> {
  try { if ((await lifecycle.shutdown()).process !== "stopped") return "close_unknown"; }
  catch (error: unknown) { return error instanceof RunnerLifecycleError && error.code === "control_rejected" ? "not_closed" : "close_unknown"; }
  try {
    const state = await lifecycle.start(agents);
    return state.process === "running" && agents.every((id) => state.agents.some((agent) => agent.agentId === id && !agent.armed)) ? "replaced" : "not_started";
  } catch { return "not_started"; }
}

/** T9 (review F3): the link step's wait as the card shows it. The request's own expiry counts down in the card's title rule once a request
 * is known (the card with the typed PAIR); an expired request clears the countdown, and a renewed request starts it again from its own
 * expiry. `link`: the latest pairing link (for the `o` and `c` keys). The typed PAIR comparison stays the runner's own. */
export function autoPairingWait(input: { progress(text: string | undefined): void; write(text: string): Promise<void>; ask(question: string): Promise<string | null>;
  seen(url: string): boolean; now(): number }): { confirm(card: AutoPairingCard): Promise<string | null>; confirmEarlier(card: AutoPairingCard): Promise<string | null>;
  onProgress(event: AutoPairingEvent): Promise<void>; tick(): void; link(): string | undefined } {
  let link: string | undefined; let expiry: number | undefined;
  const tick = (): void => { input.progress(pairingCountdown(expiry, input.now())); };
  return {
    tick, link: () => link,
    async confirm(card) { expiry = Date.parse(card.expiresAt); tick(); await input.write(cockpitPairingCardText(card)); return input.ask("PAIR + page code › "); },
    // F1: no countdown here (the request may already be finished on the page); the typed LINK goes back to the runner unchanged.
    async confirmEarlier(card) { expiry = undefined; tick(); await input.write(cockpitEarlierPairingText(card)); return input.ask(`${PAIRING_CONTINUE_PHRASE} › `); },
    async onProgress(event) {
      if (event.type === "link") link = event.url;
      if (event.type === "challenge_expired") { expiry = undefined; tick(); }
      // Flow v2: the request the page made from this terminal's code counts down like a typed one.
      if (event.type === "approved_by_code") { expiry = Date.parse(event.card.expiresAt); tick(); }
      await input.write(autoPairingProgressText(event, event.type === "link" && input.seen(event.url)));
    },
  };
}

/** F5: one browser tab per pairing link in this cockpit session. A retry of the step (Enter) prints the same link instead of opening it
 * again, so the owner never has to choose between two tabs of one request. */
export function pairingLinkOpener(open: (url: string) => void): { seen(url: string): boolean; open(url: string): void } {
  const links = new Set<string>();
  return { seen: (url) => links.has(url), open: (url) => { if (links.has(url)) return; links.add(url); open(url); } };
}

/** T9: the pairing wait's keys. `o` opens the current link again (deliberately, unlike Enter); `c` copies it with the platform clipboard
 * tool and says plainly when that is not possible. Before the link is known both keys do nothing. */
export function pairingLinkKeys(link: () => string | undefined, open: (url: string) => void, copy: (text: string) => Promise<boolean>,
  write: (text: string) => void): WaitKeys {
  return { hint: "o open the link again · c copy the link", keys: {
    o: () => { const url = link(); if (url) { open(url); write("Opened the link again in your browser.\n"); } },
    c: () => {
      const url = link(); if (!url) return;
      void copy(url).then((ok) => write(ok ? "Link copied. Paste it into your browser.\n"
        : "This terminal cannot copy here. Select the link above and copy it.\n"), () => write("This terminal cannot copy here. Select the link above and copy it.\n"));
    },
  } };
}

/** `seams.judgmentEntries` (Delivery 3a-1, a spec seam only): the judgment entries switch the setup card's mode choice and the switch to AI
 * mode follow; production PRIVATE_JUDGMENT_ENTRIES_ENABLED. `seams.judgmentExecution` (Delivery 3a-2, a spec seam only): the
 * judgment execution switch the AI-mode texts and the setup card's START ending follow; production
 * PRIVATE_JUDGMENT_EXECUTION_ENABLED. `seams.judgmentReadings` (agent language layer L4, a spec seam only): the readings switch the setup card's interpret call and
 * its readings follow, only together with the entries switch; production PRIVATE_JUDGMENT_READINGS_ENABLED. `seams.chatPlans` (agent
 * language layer L5, a spec seam only): the chat plan card reads and runs plans; production PRIVATE_CHAT_PLANS_ENABLED. `seams.adhocBuys`
 * (0.13.0 card stage R3-6, a spec seam only): with chat plans, the plan card asks the typed YES and passphrase of a one-off buy row and reads
 * its outcome; production PRIVATE_ADHOC_BUYS_ENABLED.
 * `seams.kernelLimits` (D-20261202-04, a spec seam only): the most in open trades and the daily loss stop may be set; production
 * PRIVATE_KERNEL_LIMITS_ENABLED. `seams.modelExits` (Delivery 3b T11, a spec seam only): with the execution switch, the setup card
 * shows the AI SELLS blocks; production PRIVATE_MODEL_EXITS_ENABLED. Never read from a file, env or IPC. */
export function createCockpitDeps(directory: string, frontendOrigin: string, terminal: CockpitTerminal = createCockpitTerminal(),
  seams: { judgmentEntries?: boolean; judgmentExecution?: boolean; judgmentReadings?: boolean; chatPlans?: boolean; kernelLimits?: boolean; modelExits?: boolean;
    adhocBuys?: boolean;
    /** L4 spec seam: the brain transport of the interpret call (production requestPrivateBrain). */
    brainTransport?: PrivateBrainTransport } = {}): CockpitDeps {
  const judgmentEntries = seams.judgmentEntries ?? PRIVATE_JUDGMENT_ENTRIES_ENABLED;
  const judgmentExecution = seams.judgmentExecution ?? PRIVATE_JUDGMENT_EXECUTION_ENABLED;
  const judgmentReadings = judgmentEntries && (seams.judgmentReadings ?? PRIVATE_JUDGMENT_READINGS_ENABLED);
  const brainTransport = seams.brainTransport ?? requestPrivateBrain;
  const chatPlans = seams.chatPlans ?? PRIVATE_CHAT_PLANS_ENABLED;
  const adhocBuys = chatPlans && (seams.adhocBuys ?? PRIVATE_ADHOC_BUYS_ENABLED);
  const kernelLimits = seams.kernelLimits ?? PRIVATE_KERNEL_LIMITS_ENABLED;
  const modelExits = seams.modelExits ?? PRIVATE_MODEL_EXITS_ENABLED;
  const readers: SetupStateReaders = createSetupStateReaders(directory);
  const target = (agentId: string): PrivateBrainTarget => {
    try { return readPrivateBrainTarget(directory, agentId); }
    catch { throw runnerNotRunningError(agentId, knownRunnerAgents(directory), "Agent unavailable"); }
  };
  // A1: one screen. Text goes into the open card (or becomes a Balchemy row); prompts are the open card's input line; a command's
  // signal cleanup runs on the card's Esc (Ink holds raw mode, so Ctrl+C never arrives as SIGINT here).
  const io = terminal.io, host = terminal.host;
  const write = (text: string): Promise<void> => io.write(text);
  // Finding 31: the commands mark the lines to type or copy, warnings and results for the card (owner-text.ts).
  const command = { flags: FLAGS, directory, interactive: true, write, createPrompt: () => host.prompt(), guardSignals: host.guardSignals, ownerText: CARD_OWNER_TEXT,
    kernelLimits };
  /** K5 (owner decision of 27 Nov 2026; security consult A.1): the passphrase this cockpit process verified in this run, in its memory only
   * (never on disk, in a log, a row or a message). The flow feeds it each passphrase the runner accepted and wipes it on an agent switch, a
   * runner restart and the cockpit's end; it is also wiped after 15 minutes without use. It is offered only by the proof sites below, each
   * after the owner's own typed phrase or keypress handled by code (never a model reply); a refusal drops it and the owner is asked once.
   * The card prompts (`command.createPrompt`, `io.secret`) never carry it: showing the secret key again (/backup) always asks fresh. */
  const session = socketProofSession();
  const proof = (ask: (label: string) => Promise<string | null>): SocketProofSecret => sessionProofSecret(session, ask);
  /** The open card's hidden prompt, session-aware: for the proof sites only. */
  const sessionSecret = (): SocketProofSecret => proof((label) => io.secret(label));
  /** Esc was pressed on the open card (its command is finishing). */
  const escaped = (): boolean => host.snapshot().card?.closing === true;
  /** The row of a command that stopped before its change: Esc, or a typed phrase that was not the command's own. */
  const notConfirmed = (): string => (escaped() ? "Closed. Nothing was changed." : "Not confirmed. Nothing was changed.");
  const opened = new Set<string>();
  /** Delivery 2 B.7 (decision D10): per agent, the pairing code this cockpit run showed (memory only, never written), so a retried link step
   * shows the same unexpired code and does not spend one of the link's hourly codes. The intent is permanent per agent until it is paired;
   * a code the server no longer holds is answered `missing` and replaced. */
  const pairingCodes = new Map<string, { code: string; expiresAt: string }>();
  const pairingCodeCache = (agentId: string): AutoPairingCodeCache => ({ get: () => pairingCodes.get(agentId),
    set: (value) => { pairingCodes.set(agentId, { ...value }); }, clear: () => { pairingCodes.delete(agentId); } });
  /** T8: per agent, the setup batch whose save stopped part way (memory only, never written): the setup card reopens its summary with it
   * (what is saved, what is left, a new typed CONFIRM), and while it holds an unsaved item the setup card stays the next card. */
  const pendingSetup = new Map<string, SetupBatch>();
  /** 0.13.0 U1 (spec 1.6, 1.7): per agent, the setup card's draft (memory only, never a secret, never written): the answers typed before the
   * confirmation, kept while the card is paused (Ctrl+E), left with Esc, or stopped by a recoverable failure; dropped once the summary is
   * answered or the process ends. */
  const setupDrafts = new Map<string, SetupDraft>();
  /** 0.13.0 U3: the setup card's draft run while it is open, so the chat's setup line can name the mode the owner chose (memory only). */
  const liveSetupRuns = new Map<string, SetupDraftRun>();
  /** L4, U1 (spec 1.7, A-13): per agent, the setup interpret answers by exact strategy text; only an answer is kept, a failure is asked again. */
  const interpretAnswers = new Map<string, Map<string, Promise<PrivateBrainInterpret | undefined>>>();
  const pairingLinks = pairingLinkOpener(openBrowser);
  // The conversation survives leaving the screen for a card and coming back.
  const memories = new Map<string, CockpitMemory>();
  const memory = (agentId: string): CockpitMemory => { let value = memories.get(agentId); if (!value) { value = { entries: [], seen: new Set() }; memories.set(agentId, value); } return value; };
  /** T6: what the owner typed in this agent's chat in this run (the latest 20 messages), the only text a draft's numbers may come from. */
  const ownerTyped = (agentId: string): string => cockpitOwnerText(memory(agentId).entries);
  const feeds = new Map<string, CockpitFeed>();
  const feed = (agentId: string): CockpitFeed => {
    let read = feeds.get(agentId);
    if (!read) {
      let total: number | undefined;
      read = createCockpitFeed({
        decisions: async () => { const result = await runPrivateSignalCommand({ action: "list", args: [agentId], directory, flags: FLAGS });
          return result.kind === "list" ? result.page.items : []; },
        trades: async () => { const result = await runPrivateSubmissionCommand({ args: [agentId], directory, flags: FLAGS });
          total = result.kind === "list" ? result.total : undefined;
          return result.kind === "list" ? result.attempts : []; },
        positions: async () => (await positionsOf(agentId)) ?? [],
        sources: async () => {
          const result = await runPrivateLaunchpadCommand({ args: [agentId], directory, flags: FLAGS });
          return result.kind === "status" ? new Map(result.view.launchpads.map((item) => [item.id, item.name])) : undefined;
        },
        tradeTotal: () => total,
        research: async () => (await readPrivateEngineStatus(directory, agentId))?.research,
      });
      feeds.set(agentId, read);
    }
    return read;
  };
  /** Positions (open and recently closed) when the exit worker's readback is available; undefined otherwise. */
  const positionsOf = async (agentId: string): Promise<readonly PrivatePositionView[] | undefined> => {
    try {
      const result = await runPrivatePositionCommand({ args: [agentId], directory, flags: FLAGS });
      return result.kind === "list" && result.exits === "available" ? result.positions : undefined;
    } catch { return undefined; }
  };
  const budgetOf = async (agentId: string): Promise<{ limitMicroUsd: number; spentMicroUsd: number } | undefined> => {
    try {
      const result = await runPrivateModelBudgetCommand({ ...command, interactive: false, write: silent, args: [agentId] });
      return result.kind === "status" ? { limitMicroUsd: result.status.policy.dailyLimitMicroUsd, spentMicroUsd: result.status.spentMicroUsd } : undefined;
    } catch { return undefined; }
  };
  /** A2 T7: the guardrails status (read only); undefined when it cannot be read (an older runner, a closed socket). */
  const guardrailsOf = async (agentId: string): Promise<PrivateGuardrailsStatus | undefined> => {
    try { return await readPrivateGuardrailsStatus(target(agentId)); } catch { return undefined; }
  };
  /** A2 T7: `setup` (switched on, nothing signed, no confirmed rules yet: this setup signs them), `signed` (guardrails mode), or `off` (today's
   * flow: switched off, unreadable, or a legacy agent that already has rules; it can still sign later with /limit). Never throws. */
  const guardrailsMode = async (agentId: string): Promise<"setup" | "signed" | "off"> => {
    const status = await guardrailsOf(agentId);
    // Switched off (the shipped build): today's flow exactly, whatever the guardrails file holds.
    if (!status?.enabled) return "off";
    if (status.mode === "guardrails") return "signed";
    if (status.signed) return "off";
    try { return await readers.rules(agentId) === "present" ? "off" : "setup"; } catch { return "off"; }
  };
  /** A2 T7 (plan section 2.8 step 3c, M9): the signature step in the open card: the request for exactly `limits` (with the seal card's
   * passphrase when given; otherwise the proof prompt once), the link and the LOCAL check code, the typed SET LIMITS, then the poll. */
  const signGuardrails = async (agentId: string, limits: RunnerGuardrailsLimits, known?: string, openPage = false): Promise<boolean> => {
    let pinned: PrivateBrainTarget;
    try { pinned = target(agentId); } catch { await write("The runner could not be reached. Nothing was requested.\n"); return false; }
    // In the flow's Hub visit the pairing page is already open and shows this request (T3), so no second tab is opened; the printed link
    // stays the fallback. From the setup card (no page open) the browser opens it.
    const result = await runPrivateGuardrailsSignature({ target: pinned, secret: sessionSecret(), ...(known !== undefined ? { known } : {}), ownerText: CARD_OWNER_TEXT,
      write, line: (label) => io.ask(label), ...(openPage ? { openUrl: openBrowser } : {}), sleep: (ms) => pause(ms, new AbortController().signal),
      // Re-verify D2 N3: a newer signed record Balchemy holds opens the seal card in this card first.
      seal: (id) => sealWith(id, { ...(known !== undefined ? { known } : {}) }) }, limits);
    await write(formatPrivateGuardrailsResult(result, agentId));
    return result.kind === "signed";
  };
  /** A2 T7: the guardrails card (/limit in guardrails mode): the current guardrails and usage, the five values with the current ones as
   * defaults, then the owner command: tighten (at once; the M8 list and the passphrase for a stop-loss with a position open), or raise (back
   * within the signed values with the passphrase; above them a new wallet signature and the typed SET LIMITS). */
  const guardrailsCard = async (agentId: string): Promise<string> => {
    const status = await guardrailsOf(agentId);
    if (!status) return "The signed limits could not be read right now. Nothing was changed.";
    // What the confirmed plan does under the effective guardrails (the effective buy size and stop-loss, both numbers on each row).
    await write(formatPrivateGuardrailsStatus(status, agentId, await privateGuardrailsStatusPlan(status, agentId, (id) => readPrivateGuardrailsPlan(directory, id, target))));
    if (!status.enabled) return "Nothing was changed.";
    const current = status.effective ?? status.signed?.limits;
    const next = await runGuardrailsForm(io, current);
    if (!next) return notConfirmed();
    const changed = PRIVATE_GUARDRAIL_FIELDS.filter(({ field }) => !current || privateGuardrailDirection(current, next, field) !== "same");
    if (!changed.length) return "Those are your current signed limits. Nothing was changed.";
    const action = !current || PRIVATE_GUARDRAIL_FIELDS.some(({ field }) => privateGuardrailDirection(current, next, field) === "raises") ? "raise" : "tighten";
    const args = [agentId, action, ...changed.flatMap(({ field, flag }) => [flag, privateGuardrailInput(next, field)])];
    try {
      const result = await runPrivateGuardrailsCommand({ args, directory, interactive: true, write, resolveTarget: target, createPrompt: () => host.prompt(), ownerText: CARD_OWNER_TEXT,
        proofSecret: sessionSecret(), openUrl: openBrowser, sleep: (ms) => pause(ms, new AbortController().signal),
        plan: (id) => readPrivateGuardrailsPlan(directory, id, target), seal: (id) => sealWith(id) });
      return formatPrivateGuardrailsResult(result, agentId).trim();
    } catch (error: unknown) { return error instanceof TerminalError ? `${error.title}: ${error.cause}` : "The signed limits were not changed."; }
  };
  const agentState = async (agentId: string): Promise<RunnerStatus["agents"][number] | undefined> => {
    try { return (await inspectLocalRunner(directory, agentId)).agents.find((agent) => agent.agentId === agentId); } catch { return undefined; }
  };
  const side = async (agentId: string): Promise<CockpitSide> => {
    const [checklist, state, wallet, keepAwake, positions, budget, guardrails, revisions] = await Promise.all([readSetupChecklist(agentId, readers),
      agentState(agentId),
      runPrivateTradingWalletCommand({ ...command, interactive: false, write: silent, args: [agentId, "status"] }).catch(() => undefined),
      readRunnerKeepAwake(directory).catch(() => null), positionsOf(agentId), budgetOf(agentId), guardrailsOf(agentId), revisionsOf(agentId)]);
    const armed = state?.armed === true;
    // U5 (spec 7.2): a setup hold that lasts stays under Notices while it lasts, beside the execution notes.
    const notes = [...feed(agentId).holds(), ...cockpitExecutionNotes(state?.executionStatus)];
    const counters = feed(agentId).counters();
    // U4 (spec 7.2): the sources' last 10 minutes, the same counter as their watch lines.
    const sources = feed(agentId).sources();
    const address = wallet?.kind === "status" && (wallet.wallet.state === "locked" || wallet.wallet.state === "unlocked") ? wallet.wallet.address : undefined;
    // Review F2: a kept setup batch counts only while the agent is not armed (an armed agent's first setup is not open).
    const pending = pendingSetup.has(agentId) && !armed;
    const card = await nextStepCard(agentId, readers, armed, pending);
    const readOpen = await readFirstSetupState(agentId, readers);
    const setupOpen = pending ? true : readOpen;
    // Balance: one read-only read, only once Balchemy's connection (or the owner's own) is ready (a public endpoint is refused).
    let balanceSol: string | undefined;
    // U5: a read that failed is unknown (the pane leaves its Connection row out), never "not ready".
    const connection = address ? await readers.rpc(agentId).then(privateSetupRpcDone, () => undefined) : undefined;
    const connected = connection === true;
    // Conformance review 17 (spec 7.1): why the connection is not ready, read only then (closed status text).
    const connectionReason = connection === false ? await connectionReasonOf(agentId) : undefined;
    if (address && connected) {
      try {
        const request = parsePrivateArmingRequest({ ...privateArmingBinding(target(agentId)), action: "wallet_balance" });
        const response = await requestPrivateArming(target(agentId).socketPath, request);
        if (response.ok && response.data.kind === "wallet_balance" && response.data.walletAddress === address) balanceSol = lamportsToSol(response.data.lamports);
      } catch { balanceSol = undefined; }
    }
    return { checklist, armed, ...(card ? { nextCard: card } : {}), ...(address ? { walletAddress: address } : {}), ...(balanceSol !== undefined ? { balanceSol } : {}),
      keepAwake: cockpitKeepAwakeLine(keepAwake), ...(state ? { mode: cockpitMode(state) } : {}), ...(positions ? { positions } : {}),
      ...(budget ? { budget } : {}), ...(counters ? { counters } : {}), ...(sources.length ? { sources } : {}), ...(notes.length ? { notes } : {}),
      ...(guardrails?.mode === "guardrails" && guardrails.effective ? { guardrails: { limits: guardrails.effective, usage: guardrails.usage } } : {}),
      revisions, ...(setupOpen !== undefined ? { setupOpen } : {}), ...(connection !== undefined ? { connection } : {}),
      ...(connectionReason ? { connectionReason } : {}) };
  };
  /** Conformance review 17 (spec 2.11, 7.1): the one reason line of a Balchemy connection that is not ready, from the runner's read-only RPC
   * status (undefined when it is ready or cannot be read). */
  const connectionReasonOf = async (agentId: string): Promise<string | undefined> => {
    try {
      const result = await runPrivateSolanaRpcCommand({ ...command, write: silent, interactive: false, args: [agentId, "status"] });
      return result.kind === "status" ? privateBalchemyConnectionReason(result) : undefined;
    } catch { return undefined; }
  };
  /** F18/F21: the saved rules head, limits and sizing revisions, read-only (a field is absent when it cannot be read now). */
  const revisionsOf = async (agentId: string): Promise<CockpitRevisions> => {
    const [sizing, limits] = await Promise.all([
      runPrivateSizingCommand({ ...command, interactive: false, write: silent, args: [agentId] }).catch(() => undefined),
      runPrivateSpendLimitsCommand({ ...command, interactive: false, write: silent, args: [agentId, "limits"] }).catch(() => undefined)]);
    return { ...(sizing?.kind === "status" ? { rules: sizing.status.currentRuleRevisionId ?? "none", sizing: String(sizing.status.policy?.revision ?? 0) } : {}),
      ...(limits?.kind === "status" ? { limits: String(limits.limits.revision) } : {}) };
  };
  /** K5b: one owner control on the daemon's socket (pause or resume), with its reply checked like the Hub bridge checks it. */
  const control = async (agentId: string, action: "pause" | "resume", before: RunnerAgentState): Promise<"applied" | "unknown" | "refused"> => {
    const id = randomUUID();
    try {
      const result = await requestRunner(path.join(directory, SOCKET_FILE), { version: 1, id, action, agentId, expectedVersion: before.version });
      if (result.error === "state_unavailable") return "unknown";
      if (!result.ok || !result.state) return "refused";
      const state = result.state;
      if (state.agentId !== agentId) return "unknown";
      if (action === "pause") {
        return (before.mode === "live_armed" ? state.mode === "live_armed" && state.armed && state.entries === "paused" : state.mode === "paused")
          ? "applied" : "unknown";
      }
      return state.mode === "shadow" && state.lifecycle === "idle" && !state.armed ? "applied" : "unknown";
    } catch (error: unknown) { return error instanceof RunnerTransportError && error.code === "connection_unavailable" ? "refused" : "unknown"; }
  };
  /** The owner-local entries resume of an armed agent at the version the card read (private-arming.ts). A lost reply is unknown and never
   * resent (requestPrivateArming); a validated reply is exactly the released state. */
  const resumeEntries = async (agentId: string, before: RunnerAgentState): Promise<CockpitEntriesResumeOutcome> => {
    let resolved: PrivateBrainTarget;
    try { resolved = target(agentId); } catch { return { kind: "refused", code: "state_unavailable" }; }
    const pinned = resolved;
    // A2a: sent without the proof first; on proof_required the card asks the trading wallet passphrase (after the typed RESUME) and the
    // same resume is sent again with a fresh frame id. A lost reply is never resent.
    const build = (passphrase?: string) => parsePrivateArmingRequest({ ...privateArmingBinding(pinned), action: "entries_resume",
      expectedVersion: before.version, ...(passphrase !== undefined ? { passphrase } : {}) });
    const first = build();
    try {
      const outcome = await exchangeWithSocketProof({ build: (passphrase) => (passphrase === undefined ? first : build(passphrase)),
        send: (request) => requestPrivateArming(pinned.socketPath, request), error: (reply) => (reply.ok ? undefined : reply.error),
        secret: sessionSecret(), unlock: socketProofUnlock(pinned) });
      if (outcome.kind === "cancelled") return { kind: "refused", code: "proof_required" };
      if (outcome.kind === "unlock_unknown") return { kind: "refused", code: "wallet_locked" };
      if (outcome.kind === "refused") return { kind: "refused", code: outcome.code };
      const response = outcome.response;
      if (!response.ok) return { kind: "refused", code: response.error };
      if (response.data.kind !== "entries_resumed") return { kind: "unknown" };
      const serverCheck = response.data.serverCheck;
      return { kind: "resumed", state: response.data.state, ...(serverCheck ? { serverCheck } : {}) };
    } catch (error: unknown) {
      return error instanceof PrivateArmingTransportError && error.code === "connection_unavailable" ? { kind: "refused", code: "state_unavailable" } : { kind: "unknown" };
    }
  };
  /** Owner decision of 21 Nov 2026: the "apply the new exit rules to open positions too?" card after a confirmed rule save
   * (cockpit-exit-rebind.ts). Preview is read-only; the apply runs only after the typed APPLY <agent>, and a lost reply is never resent.
   * `secret` (review F2): the apply's proof prompt. The session-aware one after an owner-opened rule card (rules_edit, approval_off, the
   * setup card); a plain fresh prompt after a chat-drafted one (rules_review), whose exits are never applied with the session's passphrase. */
  const exitRebindDeps = (agentId: string, secret: SocketProofSecret = sessionSecret()): CockpitExitRebindDeps => ({ io, agentId,
    async preview() {
      try {
        const pinned = target(agentId);
        const response = await requestPrivateExitRebind(pinned.socketPath, parsePrivateExitRebindRequest({ ...privateExitRebindBinding(pinned), action: "preview" }));
        if (!response.ok) return { kind: "refused", code: response.error };
        return response.data.kind === "preview" ? { kind: "ok", preview: response.data.preview } : { kind: "unavailable" };
      } catch { return { kind: "unavailable" }; }
    },
    async apply(input) {
      let resolved: PrivateBrainTarget;
      try { resolved = target(agentId); } catch { return { kind: "refused", code: "state_unavailable" }; }
      const pinned = resolved;
      // A2a: applying new exits to open positions is raising: the passphrase is asked only on proof_required, after the typed APPLY.
      const build = (passphrase?: string) => parsePrivateExitRebindRequest({ ...privateExitRebindBinding(pinned), action: "apply", ...input,
        ...(passphrase !== undefined ? { passphrase } : {}) });
      const first = build();
      try {
        const outcome = await exchangeWithSocketProof({ build: (passphrase) => (passphrase === undefined ? first : build(passphrase)),
          send: (request) => requestPrivateExitRebind(pinned.socketPath, request), error: (reply) => (reply.ok ? undefined : reply.error),
          secret, unlock: socketProofUnlock(pinned) });
        if (outcome.kind === "cancelled") return { kind: "refused", code: "proof_required" };
        if (outcome.kind === "unlock_unknown") return { kind: "refused", code: "wallet_locked" };
        if (outcome.kind === "refused") return { kind: "refused", code: outcome.code };
        const response = outcome.response;
        if (!response.ok) return { kind: "refused", code: response.error };
        return response.data.kind === "apply" ? { kind: "ok", result: response.data.result } : { kind: "unknown" };
      } catch (error: unknown) {
        return error instanceof PrivateExitRebindTransportError && error.code === "connection_unavailable" ? { kind: "refused", code: "state_unavailable" } : { kind: "unknown" };
      }
    } });
  /** After a rule command: the exit re-bind card only when it confirmed a revision that changed the head's exit rules (`baseline`: read before). */
  const afterRules = async (agentId: string, result: { kind: string }, baseline: string | null, secret?: SocketProofSecret): Promise<void> => {
    if (result.kind !== "confirmed") return;
    await offerCockpitExitRebind(exitRebindDeps(agentId, secret), baseline);
  };
  const exitBaseline = (agentId: string): Promise<string | null> => readCockpitExitBaseline(exitRebindDeps(agentId));
  /** A command run inside the chat screen with its prompt answered by code only for a value the cockpit classified as lower. */
  const lowered = async (run: () => Promise<string>): Promise<string> => {
    try { return await run(); }
    catch (error: unknown) { if (error instanceof TerminalError) return `${error.title}: ${error.cause} ${error.fix}`; return "That change could not be confirmed. Read it again before another change."; }
  };
  const commands = (agentId: string): CockpitCommandDeps => ({
    agentId, kernelLimits,
    async status() {
      const [state, open, budget] = await Promise.all([agentState(agentId), positionsOf(agentId), budgetOf(agentId)]);
      const checklist = await readSetupChecklist(agentId, readers).catch((): SetupStepState[] => []);
      return [`Runner: ${state ? "running" : "not readable"}. ${agentId}: ${state ? cockpitMode(state) : "unknown"}.`,
        `Setup: ${checklist.filter((item) => item === "done").length} of ${checklist.length || "?"} steps done.`,
        `Open positions: ${open ? open.filter((item) => item.state !== "closed").length : "not readable"}.`,
        ...cockpitExecutionNotes(state?.executionStatus).map((line) => `${line}.`),
        ...(budget ? [`AI budget used today: ${formatPrivateModelUsd(budget.spentMicroUsd)} of ${formatPrivateModelUsd(budget.limitMicroUsd)}.`] : [])];
    },
    async runtime() {
      const state = await agentState(agentId);
      if (!state) return undefined;
      const open = await positionsOf(agentId);
      return { mode: cockpitMode(state), openPositions: open ? open.filter((item) => item.state !== "closed").length : null };
    },
    positions: () => positionsOf(agentId),
    checks: () => feed(agentId).checks(),
    budget: () => budgetOf(agentId),
    lowerBudget: (usd) => lowered(async () => {
      // Non-interactive: the command applies a lower limit and refuses a raise (a limit that changed since the read stays safe).
      // A2a: a lowered path asks no passphrase; if the runner sees a raise, the plain proof text says the card is needed.
      const result = await runPrivateModelBudgetCommand({ ...command, interactive: false, write: silent, args: [agentId, "--daily-usd", usd], proofSecret: null });
      return formatPrivateModelBudgetResult(result, agentId).trim();
    }),
    async limits() {
      try { const result = await runPrivateSpendLimitsCommand({ ...command, interactive: false, write: silent, args: [agentId, "limits"] }); return result.kind === "status" ? result.limits : undefined; }
      catch { return undefined; }
    },
    async ceiling() { return setupCard(agentId).ceiling(); },
    async guardrails() {
      const status = await guardrailsOf(agentId);
      return status?.enabled && status.mode === "guardrails" && status.effective ? { limits: status.effective, usage: status.usage } : undefined;
    },
    lowerLimits: (perTrade, daily, revision) => lowered(async () => {
      let review: PrivateLimitsReviewFacts | undefined;
      const result = await runPrivateSpendLimitsCommand({ ...command, write: silent, onReview: (facts) => { review = facts; },
        args: [agentId, "limits", "--per-trade", perTrade, "--daily", daily],
        // SET LIMITS is answered only for the revision the cockpit compared against; anything else cancels. The chat screen owns the
        // terminal, so the command installs no signal handlers of its own here.
        guardSignals: () => () => {}, proofSecret: null,
        createPrompt: () => answeringPrompt((label) => lowerLimitsAnswer(agentId, revision, review, label)) });
      return formatPrivateSpendLimitsResult(result).trim();
    }),
    async sizing() {
      try {
        const result = await runPrivateSizingCommand({ ...command, interactive: false, write: silent, args: [agentId] });
        return result.kind === "status" && result.status.policy
          ? { amountSol: result.status.policy.amountSol, slippageBps: result.status.policy.slippageBps, revision: result.status.policy.revision } : undefined;
      } catch { return undefined; }
    },
    lowerSlippage: (amountSol, slippageBps, revision) => lowered(async () => {
      let review: PrivateSizingReviewFacts | undefined;
      // A2a: every slippage change is raising for the runner, a lower one too: the stop-loss and take-profit sells reuse the entry
      // slippage, so a lower value can leave an exit unfilled. The typed CONFIRM is still answered only for the compared revision and
      // value; the trading-wallet passphrase is asked like a raise, in a secret card opened only when the runner asks for the proof.
      let scope: CardScope | undefined;
      // K5: the passphrase this run verified answers first (the owner's Enter in the settings chose this value); the card opens only to ask.
      const secret = proof(async (label) => {
        scope ??= host.open({ kind: "CONFIRM", title: "Change the price tolerance", secret: true });
        await write("Stop-loss and take-profit sells use this price tolerance too, so changing it needs your trading wallet passphrase (it is not stored).\n");
        const prompt = host.prompt();
        try { return await prompt.secret(label); } finally { prompt.close(); }
      });
      try {
        const result = await runPrivateSizingCommand({ ...command, write: silent, onReview: (facts) => { review = facts; },
          args: [agentId, "--amount-sol", amountSol, "--slippage-bps", String(slippageBps)],
          proofSecret: secret, createPrompt: () => answeringRulePrompt(null, (phrase) => lowerSlippageAccepts(revision, slippageBps, review, phrase)) });
        return formatPrivateSizingResult(result, agentId).trim();
      } finally { scope?.close(""); }
    }),
    async pause() {
      const state = await agentState(agentId);
      if (!state) return "The agent's state could not be read. Nothing was changed.";
      if (state.lifecycle === "stopped") return `${agentId} is stopped; nothing to pause. /resume returns it to NOT ARMED (it cannot trade).`;
      if (state.mode === "paused" || state.entries === "paused") return `${agentId} is already paused. Exits keep running while it is armed.`;
      const outcome = await control(agentId, "pause", state);
      if (outcome === "unknown") return "The pause outcome is unknown. Check /status before another change; nothing was retried.";
      if (outcome === "refused") return "The runner refused the pause (the state changed). Check /status and try again.";
      return state.mode === "live_armed" ? `Paused ${agentId}: no new buys. It stays armed, so stop-loss and take-profit exits keep running. /resume turns new buys back on.`
        : `Paused ${agentId}. It was not armed, so it could not trade anyway.`;
    },
    async stop() {
      try {
        await stopLocalAgent(directory, agentId);
        return `Stopped ${agentId}: no new buys and no exits. /resume returns it to NOT ARMED (it cannot trade); arming again needs /arm.`;
      } catch (error: unknown) {
        if (error instanceof RunnerTransportError && error.code === "outcome_unknown") return "The stop outcome is unknown. Check /status before another change; nothing was retried.";
        return "The runner did not confirm the stop. Check /status.";
      }
    },
    async directive() {
      try {
        const result = await runPrivateRuleCommand({ ...quiet, interactive: false, args: [agentId, "solana", "show"] });
        const revision = result.kind === "show" ? result.revision as { source?: { kind?: string; exactSource?: unknown }; rules?: BehaviorRules;
          compiled?: SetupCompiledView } | null : undefined;
        if (!revision) return ["No confirmed strategy yet. The setup card or /strategy change sets one."];
        const source = revision.source?.kind === "natural_language" && typeof revision.source.exactSource === "string" ? revision.source.exactSource : undefined;
        // The owner's stated max positions of the validated revision (unknown: no line about it).
        const maxPositions = privateStatedMaxPositions(revision as BehaviorRuleRevision);
        // A1: the plain warning when the confirmed directive holds every buy in this version (it names new pairs or a launchpad).
        return [...(source ? [`Strategy: ${source}`] : ["Confirmed rules (structured):"]),
          ...(revision.rules ? setupRulesSummary(revision.rules, maxPositions, revision.compiled ?? {}).map((line) => `  ${line}`) : [])];
      } catch { return ["The strategy could not be read right now."]; }
    },
    async launchpads() {
      try { const result = await runPrivateLaunchpadCommand({ args: [agentId], directory, flags: FLAGS }); return result.kind === "status" ? result.view : undefined; }
      catch { return undefined; }
    },
    async setLaunchpads(ids) {
      // A2a: adding a source is raising. Only when the runner asks for the proof does a secret card open for the passphrase (removing
      // sources asks nothing); the card is closed with no row of its own (the overlay shows the result).
      let scope: CardScope | undefined;
      // K5: the passphrase this run verified answers first (the owner's own selection in the sources overlay); the card opens only to ask.
      const secret = proof(async (label) => {
        scope ??= host.open({ kind: "CONFIRM", title: "Add sources", secret: true });
        await write("Adding a source needs your trading wallet passphrase (it is not stored).\n");
        const prompt = host.prompt();
        try { return await prompt.secret(label); } finally { prompt.close(); }
      });
      try {
        const result = await runPrivateLaunchpadCommand({ args: [agentId, "--launchpads", ids.length ? ids.join(",") : "none"], directory, flags: FLAGS, proofSecret: secret });
        return result.kind === "set" ? `Sources saved: ${result.view.subscribedIds.length ? result.view.subscribedIds.join(", ") : "no launchpad"}.`
          : "The launchpad sources were not saved.";
      } catch (error: unknown) { return error instanceof TerminalError ? `${error.title}: ${error.cause}` : "The launchpad sources were not saved."; }
      finally { scope?.close(""); }
    },
    async agents() {
      let running: RunnerAgentState[] = [];
      try { running = (await inspectLocalRunner(directory)).agents; } catch { running = []; }
      const rows: CockpitAgentRow[] = running.map((agent) => ({ agentId: agent.agentId, mode: cockpitMode(agent), current: agent.agentId === agentId }));
      for (const known of knownRunnerAgents(directory)) if (!rows.some((row) => row.agentId === known)) rows.push({ agentId: known, mode: "not in the runner", current: known === agentId });
      return rows;
    },
  });
  /** One read of the daemon's setup workers (`watch` also keeps the ceiling worker polling); undefined when it cannot be read. */
  const setupView = async (agentId: string, action: "status" | "watch"): Promise<PrivateSetupView | undefined> => {
    try {
      const pinned = target(agentId);
      const response = await requestPrivateSetup(pinned.socketPath, privateSetupRequest(pinned, action));
      if (response.ok) return response.setup;
      // A runner without the setup workers: the link falls back to the manual bind and the ceiling step does not apply.
      return response.error === "setup_unavailable" ? { link: { state: "off" }, ceiling: { state: "idle" } } : undefined;
    } catch { return undefined; }
  };
  const answerWithDefault = async (question: string, fallback: string, check: (value: string) => boolean, help: string): Promise<string | null> => {
    for (;;) {
      const answer = await io.ask(`${question} [Enter = ${fallback}]: `);
      if (answer === null) return null;
      const value = answer.trim() || fallback;
      if (check(value)) return value;
      await io.write(`${help}\n`);
    }
  };
  /** Owner decision of 26 Nov 2026 (cockpit UX S3): a money value with no pre-filled answer; an empty answer asks again. */
  const answerRequired = async (question: string, check: (value: string) => boolean, help: string): Promise<string | null> => {
    for (;;) {
      const answer = await io.ask(`${question}: `);
      if (answer === null) return null;
      const value = answer.trim();
      if (value && check(value)) return value;
      await io.write(`${help}\n`);
    }
  };
  const stopLossCheck = (proposal: RuleProposal): string | undefined => privateRuleStopLossRefusal(proposal.compilation);
  const failure = (text: string): SetupApplyResult => ({ ok: false, text });
  /** Review F3: a save whose outcome is not known (a lost reply); the card reads the saved state back before wording it. */
  const unknownSave: SetupApplyResult = { ok: false, text: "", unknown: true };
  /** One save of the setup card: the command's own output is kept off the screen (the summary showed the values); a thrown command error
   * is worded by setupSaveErrorResult. */
  const saving = async (agentId: string, run: () => Promise<SetupApplyResult>): Promise<SetupApplyResult> => {
    try { return await run(); }
    catch (error: unknown) {
      const result = setupSaveErrorResult(error, agentId);
      if (result) return result;
      throw error;
    }
  };
  const quiet = { ...command, write: silent };
  /** A2a seal step (runner/private-owner-pin-ui.ts) inside the open card: the whole Hub wallet address, the settings, Enter (finding 30)
   * and the passphrase. `known`: the passphrase this arm card already holds (decision 1); otherwise (K5) the passphrase this run verified,
   * offered after the owner's Enter; only if the runner refuses it is the hidden prompt asked. True when sealed. */
  const sealWith = async (agentId: string, options: { known?: string; reason?: string; capture?: (passphrase: string) => void } = {}): Promise<boolean> => {
    let pinned: PrivateBrainTarget;
    try { pinned = target(agentId); } catch { await write("The runner could not be reached for the seal. Nothing was sealed.\n"); return false; }
    const sealTarget = pinned;
    const real = host.prompt();
    // A2 T7: in the guardrails setup the passphrase the seal card's own hidden prompt took is handed to the flow (memory only) so the
    // first guardrails request is sent with it; it is never written, shown or stored.
    const capture = options.capture;
    const prompt: typeof real = capture ? { get closed() { return real.closed; }, line: (label) => real.line(label), source: () => real.source(),
      confirm: (phrase, alternates, options) => real.confirm(phrase, alternates, options),
      secret: async (label) => { const value = await real.secret(label); if (value !== null) capture(value); return value; }, close: () => real.close() } : real;
    try {
      const result = await runPrivateOwnerPinSeal({ target: sealTarget, write, prompt, describeRules: (id, revisionId, guardrails) => readSetupRulesReview(directory, id, revisionId, undefined, guardrails),
        proofSecret: proof((label) => prompt.secret(label)), kernelLimits,
        ...(options.known !== undefined ? { known: options.known } : {}), ...(options.reason ? { reason: options.reason } : {}) });
      await write(formatPrivateOwnerPinResult(result));
      return result.kind === "sealed";
    } finally { prompt.close(); }
  };
  const ARM_SEAL_REASON = "Before arming: your Hub wallet or your settings are not sealed on this computer (or a setting is now looser than your seal).";
  const START_SEAL_REASON = "Before starting: your Hub wallet or your settings are not sealed on this computer (or a setting is now looser than your seal).";
  const armSeal = (agentId: string) => (known?: string): Promise<boolean> => sealWith(agentId, { ...(known !== undefined ? { known } : {}), reason: ARM_SEAL_REASON });
  /** T8: what the runner reports as saved for each item of the setup batch (read-only; a failed read is `unknown`, never "not saved"). */
  const savedSetup = async (agentId: string): Promise<SetupSavedState> => {
    const read = async <T,>(run: () => Promise<T>): Promise<T | "unknown"> => { try { return await run(); } catch { return "unknown"; } };
    const revision = await read(async () => {
      const result = await runPrivateRuleCommand({ ...quiet, interactive: false, args: [agentId, "solana", "show"] });
      if (result.kind !== "show") throw new Error("rules unreadable");
      return result.revision as BehaviorRuleRevision | null;
    });
    const rules: SetupSavedState["rules"] = revision === "unknown" ? "unknown" : revision === null ? "empty" : (() => {
      const text = revision.source.kind === "natural_language" && typeof revision.source.exactSource === "string" ? revision.source.exactSource : undefined;
      const amount = revision.compiled?.amountInstruction;
      // Delivery 2 A.5: the confirmed revision and the exit arming binds from it (the one derivation, private-arming.ts).
      const exit = privateRuleExitSnapshot(revision.rules);
      // Delivery 3a-1: a judgment revision (its marker) keeps its START card view; its rule lines say what the AI judges instead of "Skipped".
      const judgment = setupJudgmentView(revision);
      return { ...(text !== undefined ? { text: text.replace(/\s+/g, " ").trim() } : {}),
        lines: judgment ? setupJudgmentRuleLines(revision.rules, privateStatedMaxPositions(revision), revision.compiled)
          : setupRulesSummary(revision.rules, privateStatedMaxPositions(revision), revision.compiled ?? {}),
        ...(judgment ? { judgment } : {}),
        // L4: the head's confirmed readings (compiler 1.7.0), so the setup card counts a readings batch as saved only on exactly these.
        ...(revision.rules.judgment?.readings?.length ? { readings: setupReadingsKey(revision.rules.judgment.readings) } : {}),
        // Review R1 I4: the START card shows a saved 1.7.0 head from its confirmed readings, never from the word readers.
        ...((view) => (view ? { readingsView: view } : {}))(setupSavedReadings(revision)),
        ...(amount?.state === "exact" && amount.unit === "SOL" ? { directiveAmountSol: amount.decimal } : {}),
        // Stage K (TK2): the stated max open positions, for the START card's UNBREAKABLE LIMITS block.
        ...((stated) => (typeof stated === "number" ? { maxPositions: stated } : {}))(privateStatedMaxPositions(revision)),
        revisionId: revision.revisionId, ...(exit ? { exit: { stopLossBps: exit.stopLossBps, takeProfitLevels: exit.takeProfitLevels.length } } : {}) };
    })();
    const approval: SetupSavedState["approval"] = revision === "unknown" ? "unknown" : revision === null ? "required"
      : privateRuleApproval(revision.compiled, revision.rules) === "automatic_within_limits" ? "automatic" : "required";
    const limits = await read(async (): Promise<Exclude<SetupSavedState["limits"], "unknown">> => {
      if (await guardrailsMode(agentId) === "signed") return "guardrails";
      const result = await runPrivateSpendLimitsCommand({ ...quiet, interactive: false, args: [agentId, "limits"] });
      if (result.kind !== "status") throw new Error("limits unreadable");
      const { perTrade, daily, openTotal, dailyLoss } = result.limits;
      // Stage K: the kernel limits only when set (the card shows and keeps them).
      return perTrade.kind === "unset" || daily.kind === "unset" ? "unset"
        : { perTrade, daily, ...(openTotal ? { openTotal } : {}), ...(dailyLoss ? { dailyLoss } : {}) };
    });
    const sizing = await read(async (): Promise<Exclude<SetupSavedState["sizing"], "unknown">> => {
      const result = await runPrivateSizingCommand({ ...quiet, interactive: false, args: [agentId] });
      if (result.kind !== "status") throw new Error("sizing unreadable");
      const policy = result.status.policy;
      return policy ? { amountSol: policy.amountSol, slippageBps: String(policy.slippageBps) } : "missing";
    });
    const sources = await read(async (): Promise<Exclude<SetupSavedState["sources"], "unknown">> => {
      const result = await runPrivateLaunchpadCommand({ args: [agentId], directory, flags: FLAGS });
      if (result.kind !== "status") throw new Error("sources unreadable");
      return result.view.revision > 0 ? { ids: [...result.view.subscribedIds] } : "unset";
    });
    // Stage K (TK2): the AI daily cost now (the AI-mode card shows it, and a typed new value is the START budget save).
    const budget = await read(async (): Promise<{ limitMicroUsd: number }> => {
      const result = await runPrivateModelBudgetCommand({ ...quiet, interactive: false, args: [agentId] });
      if (result.kind !== "status") throw new Error("budget unreadable");
      return { limitMicroUsd: result.status.policy.dailyLimitMicroUsd };
    });
    return { rules, approval, limits, sizing, sources, budget };
  };
  /** Delivery 3a-1: the confirmed Solana head as the AI-mode cards need it (read-only): whether it is a judgment revision (its marker), and,
   * for a legacy head held only on parts the runner does not understand, its exact text (the switch to AI mode starts from it). Undefined:
   * it cannot be read. */
  const ruleHeadMode = async (agentId: string): Promise<{ judgment: boolean; unknownOnly?: string; text?: string } | undefined> => {
    try {
      const result = await runPrivateRuleCommand({ ...quiet, interactive: false, args: [agentId, "solana", "show"] });
      if (result.kind !== "show") return undefined;
      const revision = result.revision as BehaviorRuleRevision | null;
      if (!revision) return { judgment: false };
      const text = revision.source.kind === "natural_language" && typeof revision.source.exactSource === "string" ? revision.source.exactSource : undefined;
      if (privateJudgmentRevision(revision)) return { judgment: true, ...(text !== undefined ? { text } : {}) };
      return text !== undefined && revision.compilationStatus !== "compiled" && revision.diagnostics.length > 0
        && revision.diagnostics.every((item) => item.code === "UNKNOWN_CLAUSE") ? { judgment: false, unknownOnly: text } : { judgment: false };
    } catch { return undefined; }
  };
  /** Delivery 3a-1 (M9): the offer to switch a strategy held on parts the runner does not understand to AI mode (only under the judgment
   * entries seam). It goes through the setup card's summary and START, never silently; an armed agent is told first and nothing is asked. */
  const judgmentSwitchOffer = async (agentId: string): Promise<"switch" | "skip" | "left" | "armed"> => {
    if (!judgmentEntries) return "skip";
    const head = await ruleHeadMode(agentId);
    if (!head?.unknownOnly) return "skip";
    await write("Your saved strategy holds every buy: parts of it are not understood by the program. AI mode can judge those parts instead "
      + `(not guaranteed; ${judgmentExecution ? "it buys with real SOL inside your limits" : "in this version it only watches and buys nothing"}).\n`);
    const armed = (await agentState(agentId))?.armed;
    if (armed === undefined) { await write("The agent's state cannot be read right now, so the switch is not offered. Nothing was changed.\n"); return "armed"; }
    // D-20261129-30 (review A F-2): an armed agent is never switched, also under the execution seam (disarm first, then START).
    if (armed) { await write(`${judgmentExecution ? PRIVATE_RULE_JUDGMENT_DISARM_TEXT : PRIVATE_RULE_JUDGMENT_POSITIONS_OPEN_TEXT}\n`); return "armed"; }
    const answer = await io.ask("Type AI to switch through the summary and START, or press Enter to write a new strategy");
    if (answer === null) return "left";
    return answer.trim().toUpperCase() === "AI" ? "switch" : "skip";
  };
  /** Agent language layer L4 (design 2.1, 2.7 "Model budget", 2.10): the setup card's interpret call through the brain client (the L3
   * `setup_interpret` action, one metered call per text: a card asks for the same text once) and T6's filter seam fed from the same result,
   * bound to the owner's text by code. A refusal is a result; no answer (a transport failure or an error reply) is undefined. */
  const setupReadingsDeps = (agentId: string): Pick<SetupCardDeps, "interpretSetup" | "proposeFilters"> => {
    let asked = interpretAnswers.get(agentId);
    if (!asked) { asked = new Map(); interpretAnswers.set(agentId, asked); }
    const answers = asked;
    const interpretSetup = (text: string): Promise<PrivateBrainInterpret | undefined> => {
      const known = answers.get(text);
      if (known) return known;
      const work = (async () => {
        try {
          const pinned = target(agentId);
          const response = await brainTransport(pinned.socketPath, parsePrivateBrainRequest({ ...privateBrainBinding(pinned), action: "setup_interpret", text }));
          return response.ok && response.interpret ? response.interpret : undefined;
        } catch { return undefined; }
      })().then((answer) => { if (!answer) answers.delete(text); return answer; });
      answers.set(text, work);
      return work;
    };
    return { interpretSetup, async proposeFilters(directive) {
      const interpret = await interpretSetup(directive);
      const bound = interpret ? setupReadingsBind(directive, interpret) : undefined;
      return bound?.ok ? setupReadingsFilterProposals(bound.read.readings) : undefined;
    } };
  };
  /** `batch` (decision 1): the setup card's ONE hidden prompt for its batch of saves after the typed CONFIRM <agent>, asked only when the
   * runner first answers proof_required and reused for the rest of that batch; dropped when a save does not succeed (review F1), before
   * arming and when the card ends. */
  /** 0.13.0 U1 (spec 1.6, 1.7): the setup card with its draft. Esc on a question asks the question before it again (its earlier answer in
   * the input); Esc at the first question and Ctrl+E pause the card (the chat takes the input; Ctrl+E resumes at the same question). A
   * recoverable failure before the summary keeps the card open with numbered choices; it is never offered once the summary was answered
   * (a save may have started: the card's own read-back and the kept batch handle that, unchanged). */
  const draftedSetupCard = async (agentId: string, saved: { confirmed?: boolean; row?: string }, batch: SetupProofCache, pending: SetupBatch | undefined):
    Promise<Awaited<ReturnType<typeof runSetupCard>> | { kind: "paused" }> => {
    let draft = setupDrafts.get(agentId) ?? emptySetupDraft();
    setupDrafts.delete(agentId);
    for (;;) {
      const run = setupDraftRun(io, draft);
      liveSetupRuns.set(agentId, run);
      let outcome: Awaited<ReturnType<typeof runSetupCard>>;
      try { outcome = await runSetupCard(setupCard(agentId, saved, batch, pending, run.io)); }
      finally { if (liveSetupRuns.get(agentId) === run) liveSetupRuns.delete(agentId); }
      await run.flush();
      const next = setupDraftAfter(draft, run);
      const signal = run.signal();
      if (next && signal) {
        if (signal.kind === "back" && signal.index > 0) { draft = next; await io.write(CLEAR_SCREEN); continue; }
        setupDrafts.set(agentId, next);
        return { kind: "paused" };
      }
      const kept = run.entries();
      // A summary answered with anything but its phrase saved nothing (no batch): the answers before it are kept for the next opening (the
      // summary itself is never answered by the draft).
      if (outcome.kind === "left" && !outcome.batch && run.confirmReached() && kept.length) {
        setupDrafts.set(agentId, { ...setupDraftRetry(run), question: kept[kept.length - 1]!.label });
      }
      if (outcome.kind !== "left" || outcome.batch || run.confirmReached()) return outcome;
      // A card left before the summary (Esc on a command's prompt, the card closed) keeps its answers for the next opening.
      if (run.closed() || !io.question) {
        if (kept.length) setupDrafts.set(agentId, { ...setupDraftRetry(run), question: kept[kept.length - 1]!.label });
        return outcome;
      }
      // Spec 1.7: a recoverable failure before the summary. Every step it repeats only reads or asks (nothing was saved or sent).
      // U5 (spec 1.7, 1.9): the retry block opens with the error mark (the step's own failure text is above it).
      await io.write(`${ownerTextLine("err", "This step did not finish.")}\n${SETUP_FAILURE_KEPT}\n`);
      const picked = await choose(io, "What now?", SETUP_FAILURE_CHOICES);
      if (picked?.kind === "chosen" && picked.index === 0) { draft = setupDraftRetry(run); await io.write(CLEAR_SCREEN); continue; }
      if (picked?.kind === "back" || (picked?.kind === "chosen" && picked.index === 1)) { draft = setupDraftChange(run); await io.write(CLEAR_SCREEN); continue; }
      if (kept.length || picked?.kind === "pause" || picked?.kind === "chosen") {
        setupDrafts.set(agentId, { ...setupDraftRetry(run), question: kept.length ? kept[kept.length - 1]!.label : "Try again" });
      }
      return picked?.kind === "pause" || picked?.kind === "chosen" ? { kind: "paused" } : outcome;
    }
  };
  const setupCard = (agentId: string, track?: { confirmed?: boolean; row?: string }, batch?: SetupProofCache, pending?: SetupBatch,
    cardIo: CockpitIo = io): SetupCardDeps => {
    const proofSecret: SocketProofSecret | null = batch ? batch.secret : null;
    return {
    io: cardIo, agentId, ...(pending ? { pending } : {}), ...(batch ? { forgetProof: () => batch.forget() } : {}),
    // Delivery 3a-1: the mode choice only while the judgment entries switch (or its seam) is on. Delivery 3a-2: the execution value, always
    // passed, so a seam set off is off whatever the production switch.
    ...(judgmentEntries ? { judgment: true } : {}), judgmentExecution,
    // D-20261202-04: the two kernel limit questions only while the kernel limits may be set.
    kernelLimits,
    // Delivery 3b T11: the AI SELLS blocks only while model exits are on (with execution); the value is always passed, like the execution one.
    modelExits,
    // Delivery 3b T11 (display only, called only while AI sells are on): the runner's own O2 figure from the model status, the captured
    // price and the daily limit (the one the card is about to save, else today's); anything unreadable leaves the line out.
    async reviewCapacity(input) {
      return cockpitReviewCapacity({ status: () => readPrivateModelStatus(target(agentId)),
        budget: () => runPrivateModelBudgetCommand({ ...quiet, interactive: false, args: [agentId] }) }, input, Date.now());
    },
    // L4: the interpret call and the filters it proposes (T6's seam), only under the readings switch or seam (off: neither is present,
    // so the card never sends setup_interpret).
    ...(judgmentReadings ? setupReadingsDeps(agentId) : {}),
    // Delivery 2 A.2 (review F4): more than one agent in the running daemon: the phrase names the agent (START <agent>). A daemon that
    // cannot be read throws, and the card counts that as more than one.
    async multipleAgents() {
      const status = await inspectLocalRunner(directory);
      if (status.process !== "running") throw new Error("runner not running");
      return status.agents.length > 1;
    },
    saved: () => savedSetup(agentId),
    async ceiling() {
      const ceiling = (await setupView(agentId, "status"))?.ceiling;
      return ceiling?.state === "approved" && ceiling.perTradeLamports && ceiling.dailyLamports
        ? { perTradeLamports: ceiling.perTradeLamports, dailyLamports: ceiling.dailyLamports } : undefined;
    },
    async launchpads() {
      try { const result = await runPrivateLaunchpadCommand({ args: [agentId], directory, flags: FLAGS }); return result.kind === "status" ? result.view : undefined; }
      catch { return undefined; }
    },
    async walletAddress() {
      try {
        const result = await runPrivateTradingWalletCommand({ ...quiet, interactive: false, args: [agentId, "status"] });
        return result.kind === "status" && result.wallet.state === "unlocked" && result.wallet.addressVerified ? result.wallet.address : undefined;
      } catch { return undefined; }
    },
    async balance() {
      try {
        const request = parsePrivateArmingRequest({ ...privateArmingBinding(target(agentId)), action: "wallet_balance" });
        const response = await requestPrivateArming(target(agentId).socketPath, request);
        return response.ok && response.data.kind === "wallet_balance" ? BigInt(response.data.lamports) : undefined;
      } catch { return undefined; }
    },
    async quoteLimits(perTrade, daily) {
      const unread = { ok: false as const, text: "The percentage could not be fixed into SOL right now (the runner gave no validated answer)." };
      try {
        const request = parsePrivateArmingRequest({ ...privateArmingBinding(target(agentId)), action: "limits_quote",
          perTrade: parsePrivateCapArgument(perTrade), daily: parsePrivateCapArgument(daily) });
        const response = await requestPrivateArming(target(agentId).socketPath, request);
        if (!response.ok) return { ok: false, text: privateSpendCapErrorText(response.error) };
        return response.data.kind === "limits_quote" ? { ok: true, quote: response.data.quote } : unread;
      } catch { return unread; }
    },
    // The funding wait stops on the card's Esc (in the one screen; not SIGINT); the setup card then continues to its summary.
    interrupt(keys) { return host.interruptible(keys); },
    // Finding 29: the funding wait's balance goes to the card's title, so the QR code stays the last body block.
    progress: (text) => host.progress(text),
    sleep: (ms, signal) => pause(ms, signal),
    async facts() {
      const facts: { model?: string; budget?: string } = {};
      try {
        const status = await readPrivateModelStatus(target(agentId));
        if (status.ok && status.model?.state === "ready") facts.model = `${PRIVATE_BRAIN_PROVIDER_LABELS[status.model.provider]} / ${status.model.model}`;
      } catch { /* Not shown. */ }
      try {
        const budget = await runPrivateModelBudgetCommand({ ...quiet, interactive: false, args: [agentId] });
        if (budget.kind === "status") facts.budget = formatPrivateModelUsd(budget.status.policy.dailyLimitMicroUsd);
      } catch { /* Not shown. */ }
      return facts;
    },
    apply: {
      rules: (text, compiled, options) => saving(agentId, async () => {
        // The typed CONFIRM is answered only for exactly the compiled rules the summary showed (same rules and compiled digests).
        // A2 T7 (K1 a): under signed guardrails a directive naming no stop-loss is saved (the guardrail supplies it).
        // Review F3: each refusal is worded here in plain words (the command's own text names rules and commands).
        let blocked: string | undefined;
        const block = (reason: string): string => { blocked = reason; return reason; };
        // Delivery 3a-1: an AI-mode batch proposes the judgment tier (the summary showed that compilation; the digests below bind it).
        // L4: the confirmed readings the summary showed are proposed with it (compiler 1.7.0; the digests below bind that compile).
        const result = await runPrivateRuleCommand({ ...quiet, args: [agentId, "solana", "edit"], proofSecret, ...(options?.judgment ? { mode: "judgment" as const } : {}),
          ...(options?.judgment && options.readings?.length ? { readings: options.readings } : {}),
          beforeConfirm: (proposal) => (options?.stopLossOptional || stopLossCheck(proposal) === undefined ? undefined : block("the strategy has no stop loss."))
          ?? (proposal.compilation.status === "compiled" && proposal.compilation.diagnostics.length === 0 ? undefined : block("part of the strategy would never run."))
          ?? (proposal.compilation.rulesDigest === compiled.rulesDigest && proposal.compilation.compiledDigest === compiled.compiledDigest ? undefined
            : block("the runner understood the strategy differently from the summary. Open the setup card again.")),
          createPrompt: () => answeringRulePrompt(text, (phrase) => OPERATION_PHRASE.test(phrase)) });
        const receipt = result.receipt as RuleCommitReceipt | undefined;
        if (result.kind === "confirmed" && track) track.confirmed = true;
        if (result.kind === "confirmed" && receipt?.state === "compiled") return { ok: true, text: "The rules are confirmed." };
        if (result.kind === "outcome_unknown") return unknownSave;
        return failure(blocked ?? (result.kind === "confirmed" ? "the runner kept the strategy in a form that cannot buy. Change it with /strategy."
          : result.kind === "cancelled" ? "it was not confirmed." : "the runner did not save the strategy."));
      }),
      approvalOff: () => saving(agentId, async () => {
        const result = await runPrivateRuleCommand({ ...quiet, args: [agentId, "solana", "approval", "off"], proofSecret,
          createPrompt: () => answeringRulePrompt(null, (phrase) => phrase === `APPROVAL OFF ${agentId}`) });
        if (result.kind === "confirmed" || result.kind === "approval_unchanged") return { ok: true, text: "The agent trades automatically within your limits once armed." };
        return result.kind === "outcome_unknown" ? unknownSave : failure("the runner did not turn on trading by itself.");
      }),
      limits: (perTrade, daily, fixed, kernel) => saving(agentId, async () => {
        // SET LIMITS is answered only when the command fixes both caps to exactly the SOL amounts the summary showed. Stage K (D-20261202-02):
        // only the kernel limits the summary changed are sent; an omitted one keeps the stored value.
        const result = await runPrivateSpendLimitsCommand({ ...quiet, args: [agentId, "limits", "--per-trade", perTrade, "--daily", daily,
          ...setupKernelArgs(kernel)], proofSecret,
          acceptQuote: (quote) => samePrivateCap(quote.perTrade, fixed.perTrade) && samePrivateCap(quote.daily, fixed.daily),
          createPrompt: () => answeringPrompt((label) => (label === "limits> " ? `SET LIMITS ${agentId}` : null)) });
        // Review K-2b: saved, but the seal still holds a kernel limit this save did not set (the arm step then opens the seal card).
        if (result.kind === "updated" && result.kernelSealHeld) return { ok: true, text: `Limits saved. ${PRIVATE_KERNEL_SEAL_HELD_TEXT.replace(/<agent>/g, agentId)}` };
        if (result.kind === "updated" || (result.kind === "cancelled" && result.reason === "unchanged")) return { ok: true, text: "Limits saved." };
        if (result.kind === "outcome_unknown") return unknownSave;
        return failure(result.kind === "cancelled" && result.reason === "quote_changed"
          ? "a percentage now fixes a different SOL amount than the summary showed (the wallet balance changed)."
          : result.kind === "cancelled" ? "it was not confirmed." : "the runner did not save the limits.");
      }),
      sizing: (amountSol, slippageBps) => saving(agentId, async () => {
        const result = await runPrivateSizingCommand({ ...quiet, args: [agentId, "--amount-sol", amountSol, "--slippage-bps", slippageBps], proofSecret,
          createPrompt: () => answeringRulePrompt(null, (phrase) => OPERATION_PHRASE.test(phrase)) });
        if (result.kind === "update") return { ok: true, text: "Buy size saved." };
        return result.kind === "outcome_unknown" ? unknownSave : failure(result.kind === "cancelled" ? "it was not confirmed." : "the runner did not save the buy size.");
      }),
      // Stage K (TK2, plan 12.2 item 8): the AI daily cost the summary showed, through the budget command (its BUDGET phrase answered only for
      // this agent; a raise asks the batch's passphrase on proof_required, sealed ["budget"] by the daemon).
      budget: (usd) => saving(agentId, async () => {
        const result = await runPrivateModelBudgetCommand({ ...quiet, args: [agentId, "--daily-usd", usd], proofSecret, guardSignals: () => () => {},
          createPrompt: () => answeringPrompt((label) => (label === "approval> " ? privateModelBudgetConfirmation(agentId) : null)) });
        if (result.kind === "update") return { ok: true, text: "AI budget saved." };
        return result.kind === "outcome_unknown" ? unknownSave : failure(result.kind === "cancelled" ? "it was not confirmed." : "the runner did not save the AI budget.");
      }),
      sources: (launchpadIds) => saving(agentId, async () => {
        const result = await runPrivateLaunchpadCommand({ args: [agentId, "--launchpads", launchpadIds.length ? launchpadIds.join(",") : "none"], directory, flags: FLAGS,
          proofSecret });
        return result.kind === "set" ? { ok: true, text: "Launchpad sources saved." } : failure("the runner did not save the sources.");
      }),
    },
    async armed() { return (await agentState(agentId))?.armed; },
    /** Conformance review 17 (UX spec 2.11): why Balchemy's connection is not ready, for the funding wait (read-only). */
    connectionReason: () => connectionReasonOf(agentId),
    /** Delivery 2 A.2: the connection the START card shows, in privateStartRpcKey's words: `balchemy` while a Balchemy grant is held
     * (state ready), else undefined ("not ready yet"). Read-only. D-20261129-20: a stored endpoint is named only from an older (version 1)
     * runner's reply, which still uses it; a version 2 reply (`gateway`) never reads it, so neither does this. */
    async rpcHost() {
      try {
        const result = await runPrivateSolanaRpcCommand({ ...quiet, interactive: false, args: [agentId, "status"] });
        if (result.kind !== "status") return undefined;
        const endpoint = result.status.endpoint;
        if (!result.gateway && endpoint?.class === "owner_configured") return endpoint.host;
        return result.gateway?.state === "ready" || result.provided?.state === "ready" ? "balchemy" : undefined;
      } catch { return undefined; }
    },
    /** Delivery 2 A.3/A.6, reached only after the owner's typed START on the setup card (an owner-opened card; no chat reply opens it).
     * Decision D8, alternative taken: the daemon re-seals after each proven save, but the daemon-level spec that would reach a precheck
     * after the five saves (a live runtime lease, a bound wallet, an owner approval and the launchpad save through Hub) was not built, so the
     * seal is not assumed: when the pin and the settings do not both verify as sealed now, today's seal card opens inline (its F3 rule asks
     * the passphrase fresh for looser settings) before the precheck. Then the one arm command's START path: the batch's cached passphrase,
     * else the session's, else one hidden prompt. */
    async start(shown) {
      let sealed: boolean | undefined;
      try { sealed = await readPrivateOwnerPinSealed(target(agentId)); } catch { sealed = undefined; }
      if (sealed !== true && !await sealWith(agentId, { reason: START_SEAL_REASON })) {
        return { kind: "start_held", agentId, reason: { kind: "refused", code: "authority_unsealed" } };
      }
      const cached = batch?.peek();
      const result = await runPrivateArmCommand({ ...command, args: [agentId], proofSession: session,
        start: { shown, ...(cached !== undefined ? { passphrase: cached } : {}), forget: () => batch?.forget() } });
      if (result.kind !== "start_held") {
        const row = armRow(result);
        // Conformance review 19 (UX spec 2.12): an agent armed to buy gets the code-built "What you will see now" block in the conversation.
        if (track) track.row = result.kind === "armed" && !result.exitsOnly ? `${row}\n${COCKPIT_STARTED_TEXT}` : row;
        await write(row);
      }
      return result;
    },
    async arm() {
      // The batch passphrase answers the saves only; arming keeps its own review and typed ARM. K5: after that typed ARM the passphrase
      // this run verified answers the arm frame (a refused one is dropped and asked once).
      batch?.forget();
      const result = await runPrivateArmCommand({ ...command, args: [agentId], sealAuthority: armSeal(agentId), armReview: cockpitArmReview, proofSession: session });
      const row = await armRowOf(agentId, result);
      if (track) track.row = row;
      await write(row);
    },
    };
  };
  const modelOperation = async (agentId: string, operation: PrivateModelOperation): Promise<CockpitModelResult> => {
    // A2a: a model change may need the trading-wallet proof: this model card's passphrase first (one passphrase by default), then one
    // hidden prompt for the wallet's own (decision 1: reuse inside one model card).
    try { return await runPrivateModelOperation(target(agentId), operation, undefined, { known: operation.passphrase, secret: sessionSecret() }); }
    catch (error: unknown) { if (error instanceof TerminalError) return { kind: "failed", text: `${error.cause} ${error.fix}` }; throw error; }
  };
  /** A1: the Balchemy row of each command result (code-built). A typed phrase that was not the command's own closes the card with
   * "Not confirmed. Nothing was changed."; Esc closes it with "Closed. Nothing was changed."; other outcomes keep the command's text. */
  const walletRow = (result: PrivateTradingWalletCommandResult): string => result.kind === "cancelled"
    && ["input_closed", "backup_not_confirmed", "import_not_confirmed", "recovery_not_confirmed"].includes(result.reason) ? notConfirmed()
    : formatPrivateTradingWalletResult(result).trim();
  const limitsRow = (result: Awaited<ReturnType<typeof runPrivateSpendLimitsCommand>>): string => result.kind === "cancelled"
    && (result.reason === "input_closed" || result.reason === "limits_not_confirmed") ? notConfirmed() : formatPrivateSpendLimitsResult(result).trim();
  /** T11: the arm card's result row in plain words (cockpit-arm.ts); rare outcomes keep the command's own text. */
  function armRow(result: Awaited<ReturnType<typeof runPrivateArmCommand>>): string {
    return cockpitArmRow(result, formatPrivateArmResult);
  }
  /** Delivery 3a-1: a judgment head is never armable while the execution switch is off; its refusal says so instead of "change it with
   * /strategy". With the switch on (Delivery 3a-2) the arm row is today's. */
  const armRowOf = async (agentId: string, result: Awaited<ReturnType<typeof runPrivateArmCommand>>): Promise<string> =>
    !judgmentExecution && result.kind === "refused" && result.code === "rules_not_executable" && (await ruleHeadMode(agentId))?.judgment === true
      ? `Not armed: ${COCKPIT_ARM_JUDGMENT_WATCH_ONLY}` : armRow(result);
  /** Rule results without the raw JSON the CLI command prints (the cockpit shows code-built sentences only). */
  const ruleRow = (result: RuleCommandResult): string => {
    if (result.kind === "confirmed") return "Rules confirmed.";
    if (result.kind === "cancelled") return notConfirmed();
    if (result.kind === "approval_unchanged") return result.setting === "off" ? "Trade approval is already off for the confirmed rules. Nothing was proposed."
      : "Trade approval already applies to the confirmed rules. Nothing was proposed.";
    if (result.kind === "outcome_unknown") return "The confirmation outcome is unknown. It was not resent; check /strategy before another change.";
    return typeof result.reason === "string" ? result.reason : "The rules were not confirmed. Nothing was changed.";
  };
  /** A display-only card stays open until the owner closes it (Enter or Esc). */
  const hold = async (): Promise<void> => { await io.ask("done"); };
  /** One card from the chat: opened on the one screen at once (no gap where keys reach the chat), closed with its result row. */
  const runCard = async (agentId: string, card: CockpitCard): Promise<void> => {
    const scope = host.open(cardMeta(card));
    // F13: the setup facts before the card (read while it is already on screen) and after it decide whether a step was saved.
    const before = await progressOf(agentId);
    let result: string | undefined = "";
    try { result = await cardBody(agentId, card); }
    finally { scope.close(result); }
    const after = await progressOf(agentId);
    if (!before || !after || setupProgressDone(after) <= setupProgressDone(before)) return;
    const next = nextSetupStepLine(after);
    if (next) await write(`${next}\n`);
  };
  const progressOf = (agentId: string): Promise<SetupProgress | undefined> => readSetupProgress(agentId, readers, async () => {
    const result = await runPrivateLaunchpadCommand({ args: [agentId], directory, flags: FLAGS });
    return result.kind === "status" ? result.view.subscribedIds.length : undefined;
  });
  /** K5: the session-aware proof prompt for a card the owner opened and filled in (a slash command, Settings or a setup step), used only
   * after the command's own typed phrase. A card a chat reply can open (limits_review, rules_review, a chat-proposed sizing) keeps the
   * command's own fresh prompt: a model-drafted change is never proven with the session's passphrase. */
  const ownerProof = { proofSecret: sessionSecret() };
  /** Delivery 3a-1 (M9): the switch to AI mode: the setup card with the saved text in the judgment tier, its summary and START (which saves
   * only). Its own passphrase batch, like the setup card; the exit re-bind offer follows a confirmed save (silent for a judgment head). */
  const judgmentSwitchCard = async (agentId: string, edit = false): Promise<string> => {
    const head = await ruleHeadMode(agentId);
    const text = edit ? head?.text : head?.unknownOnly;
    if (text === undefined) return "The saved strategy could not be read again. Nothing was changed.";
    // D-20261129-30 (review A F-2): an armed agent is refused before any question (the card refuses it again at the confirmation).
    const armed = (await agentState(agentId))?.armed;
    if (armed === undefined) return "The agent's state cannot be read right now. Nothing was changed.";
    if (armed) return judgmentExecution ? PRIVATE_RULE_JUDGMENT_DISARM_TEXT : `${PRIVATE_RULE_JUDGMENT_POSITIONS_OPEN_TEXT} Nothing was changed.`;
    const saved: { confirmed?: boolean; row?: string } = {};
    const batch = setupProofCache(sessionSecret());
    let outcome: Awaited<ReturnType<typeof runSetupCard>>;
    // No exit re-bind offer follows: the switch is refused while a position is open, and a judgment head is not re-bound in 3a-1.
    // `edit` (/strategy of an AI-mode head): the same card with the saved AI-mode text, so the strategy stays in AI mode (D-20261129-07,
    // D-20261129-03, D-20261129-01 and D-20261129-14 apply as on a first setup) and never goes through the rules-only coach.
    try { outcome = await runSetupCard({ ...setupCard(agentId, saved, batch), judgmentSwitch: text, ...(edit ? { judgmentEdit: true as const } : {}) }); } finally { batch.forget(); }
    return outcome.kind === "left" ? outcome.reason : outcome.kind === "partial"
      ? `${edit ? "Change of the AI-mode strategy" : "Switch to AI mode"} partly saved (${outcome.saved.length ? outcome.saved.join(", ") : "nothing"}); ${outcome.failed} was not saved.`
      : outcome.kind === "armed_step" ? saved.row ?? (edit ? "AI-mode strategy saved." : "Switched to AI mode.")
        : `${edit ? "AI-mode strategy saved" : "Switched to AI mode"}. It only watches in this version: nothing is armed or bought.`;
  };
  const cardBody = async (agentId: string, card: CockpitCard): Promise<string | undefined> => {
    switch (card.kind) {
      case "wallet_unlock": return walletRow(await runPrivateTradingWalletCommand({ ...command, args: [agentId, "unlock"] }));
      case "guardrails": return guardrailsCard(agentId);
      case "limits_set": {
        // A2 T7 (M10): in guardrails mode the legacy limits are not used (their frame refuses guardrails_active): the guardrails card instead.
        if (await guardrailsMode(agentId) === "signed") return guardrailsCard(agentId);
        // Delivery 3a-1 (plan section 3 row 4): an AI-mode strategy (its marker) is sized from the per-buy limit, so `none` is not offered.
        // Read only under the judgment entries seam (production reads nothing more; a flag-off build never buys for a judgment head).
        const judgmentHead = judgmentEntries && (await ruleHeadMode(agentId))?.judgment === true;
        const cap = (value: string) => { try { const parsed = parsePrivateCapArgument(value); return !(judgmentHead && parsed.kind === "none"); } catch { return false; } };
        // Delivery 3a-2 (plan 2.2 T6): a judgment head's most per buy is never below its saved per-buy amount ("Each buy"); a percentage is
        // fixed into SOL by the limits command and checked by the plan's per-buy hold.
        const each = judgmentHead ? await (async () => {
          try {
            const result = await runPrivateSizingCommand({ ...quiet, interactive: false, args: [agentId] });
            const amount = result.kind === "status" ? result.status.policy?.amountSol : undefined;
            const parsed = amount === undefined ? undefined : parsePrivateCapArgument(amount);
            return amount !== undefined && parsed?.kind === "lamports" ? { sol: amount, lamports: BigInt(parsed.lamports) } : undefined;
          } catch { return undefined; }
        })() : undefined;
        const belowEach = (value: string): boolean => {
          if (!each) return false;
          try { const parsed = parsePrivateCapArgument(value); return parsed.kind === "lamports" && BigInt(parsed.lamports) < each.lamports; } catch { return false; }
        };
        const belowEachText = each ? `Max per buy cannot be below your buy size (${each.sol} SOL).` : "";
        const help = judgmentHead ? "Use a SOL amount up to 10 with at most 9 decimals (0.1) or a percentage from 1% to 100% (5%). AI mode needs both limits, so none is not offered."
          : "Use a SOL amount up to 10 with at most 9 decimals (0.1), a percentage from 1% to 100% (5%), or none.";
        // K2: defaults at or below the signed spend ceiling, so arming needs no second browser visit.
        const ceiling = (await setupView(agentId, "status"))?.ceiling;
        const signed = ceiling?.state === "approved" && ceiling.perTradeLamports && ceiling.dailyLamports ? ceiling : undefined;
        // K5b: values typed with /limit or in the settings (a raise): the command reviews them and the owner types SET LIMITS.
        if (card.perTrade !== undefined && card.daily !== undefined) {
          if (judgmentHead && (!cap(card.perTrade) || !cap(card.daily))) return `${help} Nothing was changed.`;
          if (belowEach(card.perTrade)) return `${belowEachText} Nothing was changed.`;
          const over = signed?.perTradeLamports && signed.dailyLamports
            ? aboveCeiling({ perTradeLamports: signed.perTradeLamports, dailyLamports: signed.dailyLamports }, card.perTrade, card.daily) : [];
          if (over.length) await write(`Above your signed ceiling (${over.join(", ")}): arming then needs a new wallet signature in the browser. `
            + "Until you arm again, the agent keeps trading only within the ceiling you signed.\n");
          return limitsRow(await runPrivateSpendLimitsCommand({ ...command, args: [agentId, "limits", "--per-trade", card.perTrade, "--daily", card.daily], ...ownerProof }));
        }
        if (signed?.perTradeLamports && signed.dailyLamports) {
          await write(`Your signed ceiling: up to ${sol(signed.perTradeLamports)} SOL per buy, ${sol(signed.dailyLamports)} SOL per day. `
            + `Limits at or below it need no new browser signature. A higher limit${judgmentHead ? "" : " (or none)"} needs a new wallet signature in the browser when you arm.\n`);
        }
        // The per-trade and per-day questions stay (owner decision for A1); S3: no pre-filled value.
        const questions = judgmentHead ? SETUP_JUDGMENT_LIMIT_QUESTIONS : SETUP_LIMIT_QUESTIONS;
        let perTrade: string | null;
        for (;;) {
          perTrade = await answerRequired(questions.perTrade, cap, help);
          if (perTrade === null || !belowEach(perTrade)) break;
          await write(`${belowEachText}\n`);
        }
        if (perTrade === null) return notConfirmed();
        const daily = await answerRequired(questions.daily, cap, help);
        if (daily === null) return notConfirmed();
        return limitsRow(await runPrivateSpendLimitsCommand({ ...command, args: [agentId, "limits", "--per-trade", perTrade, "--daily", daily], ...ownerProof }));
      }
      case "limits_review": return limitsRow(await runPrivateSpendLimitsCommand({ ...command, args: [agentId, "limits", "review", card.proposalId] }));
      case "kernel_limits": {
        // Stage K (TK2; D-20261128-06, D-20261202-01, D-20261202-02): every unbreakable limit as saved, then the most in open trades and the
        // daily loss stop asked over the saved values (Enter keeps). Only the changed ones are sent; the per-buy and daily caps are kept as
        // they are. The limits command keeps its review and typed SET LIMITS; raising or removing one needs the passphrase (capsRaise; the
        // session's, K5), lowering or adding one does not. In guardrails mode the signed guardrails are the limits. D-20261202-04: while the
        // kernel limits cannot be set, the card shows the saved values and asks nothing.
        if (await guardrailsMode(agentId) === "signed") return guardrailsCard(agentId);
        let current: PrivateSpendLimitsView | undefined;
        try { const result = await runPrivateSpendLimitsCommand({ ...quiet, interactive: false, args: [agentId, "limits"] }); current = result.kind === "status" ? result.limits : undefined; }
        catch { current = undefined; }
        if (!current) return "The limits could not be read right now. Nothing was changed.";
        if (current.revision === 0) return "Set Max per buy and Max per day first (the setup card, or /limits <per-buy> <per-day>). Nothing was changed.";
        const budget = await budgetOf(agentId);
        await write([`${SETUP_JUDGMENT_UNBREAKABLE_TITLE}:`, `  ${cockpitUnbreakableSummary(current)}`,
          `  AI budget: ${budget ? formatPrivateModelUsd(budget.limitMicroUsd) : "not readable right now"} per day (change it with /budget)`,
          "  Your stop-loss and Max coins at once are part of your strategy (/strategy).",
          `  Max per buy and Max per day: /limits.${kernelLimits ? " Below: the Max in open trades and the daily loss stop." : ""}`, ""].join("\n"));
        // Handoff block 8h: a limit still stored with the switch off (a rollback) is removed with the CLI flags the text names.
        if (!kernelLimits) return [PRIVATE_KERNEL_LIMITS_OFF_TEXT, privateKernelLimitsRemoveText(agentId, current)].filter((line) => line !== null).join(" ");
        const kernel = await runSetupKernelQuestions(io, { ...(current.openTotal ? { openTotal: current.openTotal } : {}),
          ...(current.dailyLoss ? { dailyLoss: current.dailyLoss } : {}), ...(current.perTrade.kind === "lamports" ? { perTradeLamports: current.perTrade.lamports } : {}) });
        if (kernel === undefined) return notConfirmed();
        const args = setupKernelArgs(kernel);
        if (!args.length) return "Your limits are unchanged. Nothing was changed.";
        return limitsRow(await runPrivateSpendLimitsCommand({ ...command, args: [agentId, "limits", ...args], ...ownerProof }));
      }
      case "rules_edit": {
        // A1: no starter preset (the old one named "new pairs", which holds every buy); the owner writes the directive with the coach.
        // Cockpit only: a rule text without its own stop-loss is refused before the CONFIRM (PRIVATE_RULE_STOP_LOSS_REQUIRED).
        // A2 T7 (K1 a): under signed guardrails a directive naming no stop-loss takes the guardrail's (no question, no refusal).
        const guarded = await guardrailsMode(agentId) === "signed";
        // A2 D2 F2: under the guardrails the review shows what runs under them (read before the card: the review itself is synchronous).
        const read = guarded ? await readPrivateGuardrailsReviewContext(directory, agentId, target) : undefined;
        if (guarded && (!read || read === "unreadable")) return GUARDED_REVIEW_UNREADABLE;
        const context = read === "unreadable" ? undefined : read;
        // Delivery 3a-1 (M9): a strategy held only on parts the runner does not understand is offered the switch to AI mode (seam only),
        // through the setup card's summary and START.
        if (!guarded) {
          const offer = await judgmentSwitchOffer(agentId);
          if (offer === "left") return notConfirmed();
          if (offer === "armed") return "Nothing was changed.";
          if (offer === "switch") return judgmentSwitchCard(agentId);
          // An AI-mode head stays in AI mode: /strategy runs the AI-mode card with the saved text, never the rules-only coach (which would save a
          // rules-only head and end AI mode without saying so). A head that cannot be read changes nothing.
          if (judgmentEntries) {
            const head = await ruleHeadMode(agentId);
            if (head === undefined) return "The saved strategy cannot be read right now. Nothing was changed.";
            if (head.judgment) return judgmentSwitchCard(agentId, true);
          }
        }
        const own = await runDirectiveCoach(io, guarded ? "guardrail" : "ask");
        if (own === undefined) return undefined;
        // The coach's text replaces only the typed rule lines; compilation, review and the typed CONFIRM are unchanged.
        const createPrompt = (): RulePrompt => directiveCardPrompt(host.prompt(), own, write);
        const baseline = await exitBaseline(agentId);
        // A1: the plain review replaces the command's raw JSON preview (review: setupProposalReview); the typed CONFIRM is unchanged.
        const result = await runPrivateRuleCommand({ ...command, args: [agentId, "solana", "edit"], createPrompt, beforeConfirm: guarded ? () => undefined : stopLossCheck,
          // K5: the session's passphrase first; asked (with the card's F20 line) only when it is missing or refused.
          proofSecret: proof(async (label) => { await write("Saving these rules needs your trading wallet passphrase (it is not stored).\n"); return io.secret(label); }),
          review: context ? setupGuardedProposalReview(context) : setupProposalReview });
        const row = ruleRow(result);
        await afterRules(agentId, result, baseline); return row;
      }
      case "rules_review": {
        // Owner decision of 19 Nov 2026: a chat-drafted rule text without its own stop-loss is refused before the CONFIRM.
        const baseline = await exitBaseline(agentId);
        const guarded = await guardrailsMode(agentId) === "signed";
        const read = guarded ? await readPrivateGuardrailsReviewContext(directory, agentId, target) : undefined;
        if (guarded && (!read || read === "unreadable")) return GUARDED_REVIEW_UNREADABLE;
        const context = read === "unreadable" ? undefined : read;
        // T6: the proposal is the agent's draft. Its numbers are compared with what the owner typed in this chat: a buy amount the owner did
        // not type refuses the draft (a buy amount is never taken from a draft), any other such number is marked ! and needs the typed keep
        // before the unchanged CONFIRM.
        const draft = chatDraftReview({ owner: ownerTyped(agentId), guarded, context, stopLoss: stopLossCheck });
        const result = await runPrivateRuleCommand({ ...command, args: [agentId, "solana", "review", card.proposalId], beforeConfirm: draft.beforeConfirm,
          review: draft.review, createPrompt: () => draft.prompt(host.prompt(), write) });
        const row = ruleRow(result);
        // Review F2: the re-bind of a chat-drafted change asks its passphrase fresh (a plain prompt: no session is read or kept).
        await afterRules(agentId, result, baseline, (label) => io.secret(label)); return row;
      }
      case "setup": {
        // The setup card may confirm rules; the exit re-bind card follows it then (silent without an open position that would change).
        const baseline = await exitBaseline(agentId);
        const saved: { confirmed?: boolean; row?: string } = {};
        // K5: the batch's one prompt offers the passphrase this run verified first (only after the typed CONFIRM <agent>).
        const batch = setupProofCache(sessionSecret());
        const pending = pendingSetup.get(agentId);
        let outcome: Awaited<ReturnType<typeof runSetupCard>> | { kind: "paused" };
        try {
          // A2 T7 (plan section 2.8): switched on, a new agent signs its five guardrails first (if the flow's signature did not finish), and
          // its setup card then has no spend-limit or stop-loss question. Otherwise today's setup card, unchanged.
          let mode = await guardrailsMode(agentId);
          if (mode === "setup") {
            const limits = await runGuardrailsForm(io);
            if (!limits) return notConfirmed();
            if (!await signGuardrails(agentId, limits, undefined, true)) return "The limits are not signed yet. Nothing else was changed; open the setup card again after signing.";
            mode = await guardrailsMode(agentId);
          }
          const status = mode === "signed" ? await guardrailsOf(agentId) : undefined;
          if (mode === "signed" && !status?.effective) {
            return "Your signed limits cannot be read on this computer, so setup cannot continue. Sign them again: /limits. Nothing was changed.";
          }
          outcome = status?.effective ? await runGuardrailsSetupCard(setupCard(agentId, saved, batch, pending), { limits: status.effective, approvedAt: status.signed?.approvedAt ?? null })
            : await draftedSetupCard(agentId, saved, batch, pending);
        } finally { batch.forget(); }
        // U1: a paused card keeps its draft and the batch it was given; Ctrl+E opens it again at the same question.
        if (outcome.kind === "paused") return SETUP_PAUSED_ROW;
        // T8: a batch with something left is kept (memory only) so the next setup card reopens the same summary; otherwise it is dropped.
        if ((outcome.kind === "left" || outcome.kind === "partial") && outcome.batch) pendingSetup.set(agentId, outcome.batch); else pendingSetup.delete(agentId);
        // Delivery 3a-1: no re-bind offer after an AI-mode save (a judgment head is never re-bound). Delivery 3a-2: under the execution seam
        // an AI-mode START ends as armed_step, so the head is read (only under the entries seam; production reads nothing more).
        if (saved.confirmed && outcome.kind !== "watch_only" && !(judgmentEntries && (await ruleHeadMode(agentId))?.judgment === true)) {
          await offerCockpitExitRebind(exitRebindDeps(agentId), baseline);
        }
        // A secret card records no line by itself: its result row is explicit.
        return outcome.kind === "left" ? outcome.reason : outcome.kind === "partial"
          ? `Setup partly saved (${outcome.saved.length ? outcome.saved.join(", ") : "nothing"}); ${outcome.failed} was not saved. Ctrl+E finishes it.`
          : outcome.kind === "watch_only" ? "Setup saved. AI mode only watches in this version: nothing is armed or bought."
            : saved.row ?? "Setup saved.";
      }
      case "approval_off": {
        // Conformance review 5 and 7 (D-20261204-03, option B): what approval means now, in the words of the feed notice.
        await write(cockpitApprovalOffCardText(PRIVATE_ADHOC_APPROVAL_HEADS));
        const baseline = await exitBaseline(agentId);
        const result = await runPrivateRuleCommand({ ...command, args: [agentId, "solana", "approval", "off"], review: setupProposalReview, ...ownerProof });
        const row = ruleRow(result);
        await afterRules(agentId, result, baseline); return row;
      }
      case "sizing": {
        const sizing = (amount: string, bps: string) => { try { parsePrivateSizingArguments([agentId, "--amount-sol", amount, "--slippage-bps", bps]); return true; } catch { return false; } };
        // S3, review F-03: while the first setup is open a number from the chat is never shown or used as the Enter answer; the owner's
        // own value (Settings) still is. After setup a chat proposal is the value under review, as before.
        const proposed = card.amountSol && (card.owner || !await readFirstSetupOpen(agentId, readers)) ? card.amountSol : undefined;
        // Conformance review 15 (glossary 10): Price tolerance in percent on screen; the value typed below stays in hundredths of a percent.
        const tolerance = `${(card.slippageBps ?? 100) / 100}%`;
        if (proposed) await write(card.owner ? `Your new value: ${proposed} SOL per buy, price tolerance ${tolerance} (higher). Press Enter to keep each, then type the confirmation.\n`
          : `Suggested by your agent in the chat: ${proposed} SOL per buy, price tolerance ${tolerance}. Check it before you confirm.\n`);
        // S3: the value under review (a chat proposal after setup, or the owner's own) is the Enter answer; without one nothing is pre-filled.
        const amount = proposed ? await answerWithDefault("SOL per buy", proposed, (value) => sizing(value, "100"),
          "Use a SOL amount with at most 9 decimals, such as 0.05.")
          : await answerRequired("Buy size in SOL", (value) => sizing(value, "100"), "Type the SOL one buy may use, with at most 9 decimals, such as 0.05.");
        if (amount === null) return notConfirmed();
        // A1 (owner decision): slippage defaults to 1% and is asked only when a value was proposed (Settings keeps the change).
        let bps: string | null = SETUP_DEFAULTS.slippageBps;
        if (card.owner || (proposed && card.slippageBps !== undefined)) {
          bps = await answerWithDefault("Price tolerance (100 = 1%)", String(card.slippageBps ?? SETUP_DEFAULTS.slippageBps), (value) => sizing(amount, value),
            "Use a whole number within the allowed range, such as 100 for 1%.");
        } else await write("Price tolerance: 1% (change it later in Settings).\n");
        if (bps === null) return notConfirmed();
        const result = await runPrivateSizingCommand({ ...command, args: [agentId, "--amount-sol", amount, "--slippage-bps", bps], ...(card.owner || !proposed ? ownerProof : {}) });
        return result.kind === "cancelled" ? notConfirmed() : formatPrivateSizingResult(result, agentId).trim();
      }
      case "arm": return armRowOf(agentId, await runPrivateArmCommand({ ...command, args: [agentId], sealAuthority: armSeal(agentId), armReview: cockpitArmReview, proofSession: session }));
      case "budget": {
        await write("Raising the AI budget lets the agent spend more of your AI provider credit per UTC day. It grants no trading permission.\n");
        const result = await runPrivateModelBudgetCommand({ ...command, args: [agentId, "--daily-usd", card.usd], ...ownerProof });
        return result.kind === "cancelled" ? notConfirmed() : formatPrivateModelBudgetResult(result, agentId).trim();
      }
      case "model": {
        // The flow runs the model step itself (cockpit-flow.ts); this card never reaches here from the chat.
        await write("Use /model in the chat to keep or change the AI model.\n"); await hold(); return "Nothing was changed.";
      }
      case "wallet": {
        const address = await setupCard(agentId).walletAddress();
        if (!address) {
          await write("The trading wallet address is not verified in this runner session yet (unlock the wallet first), so it is not shown.\n");
          await hold(); return "The trading wallet address is not verified yet, so it was not shown.";
        }
        // Finding 29: the address alone on its own line (to copy), the balance, then the QR code as the last body block.
        await write(`Trading wallet (Solana only):\n${ownerTextLine("type", address)}\n`);
        const lamports = await setupCard(agentId).balance();
        await write(lamports === undefined ? "Balance: not readable right now.\n" : `Balance: ${lamportsToSol(lamports.toString())}\n`);
        await write("Fund it only with what the agent may use.\n");
        try { await write(ownerTextQr(renderTerminalQrPlain(address))); } catch { /* The text address above is complete. */ }
        await hold(); return `Trading wallet (Solana only): ${address}`;
      }
      case "backup":
        // K6: the existing wallet command's reveal: its own hidden prompt (never a passphrase this run holds), Enter, then the card is cleared.
        return walletRow(await runPrivateTradingWalletCommand({ ...command, args: [agentId, "reveal"] }));
      case "resume": {
        // K5b: a stopped or paused agent returns to shadow mode (the runner's resume control); an armed agent whose new buys are paused
        // gets them back through the owner-local entries resume, which never disarms it and never stops its exits (cockpit-resume.ts).
        // A2a: an unsealed Hub wallet or settings opens the seal step in this card; the resume is then sent once more.
        return runCockpitResume({ io, agentId, phrase: cockpitResumePhrase(agentId), readState: () => agentState(agentId),
          resumeShadow: (before) => control(agentId, "resume", before), resumeEntries: (before) => resumeEntries(agentId, before),
          seal: () => sealWith(agentId, { reason: "New buys stay paused until your Hub wallet and your settings are sealed on this computer." }) });
      }
    }
  };
  return {
    io, readers,
    known: () => knownRunnerAgents(directory),
    // T15: the reply language asked on the first screen is this run's /lang setting of the new agent (memory only, as /lang).
    language: {
      initial: () => cockpitSystemLanguage(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale),
      set: (agentId, language) => { memory(agentId).language = language; },
    },
    async versions() { return { cli: PACKAGE_VERSION, runner: await readRunnerVersion(directory) }; },
    // L5: the chat plan card's two requests, only under the chat plan seam (absent in production: the card sends nothing).
    ...(chatPlans ? { chatPlans: {
      read: async (agentId: string, planId: string) => {
        try { return await readPrivateChatPlan(target(agentId), planId, brainTransport); }
        catch { return { kind: "failed" as const, text: "The local runner could not be reached. Nothing was done." }; }
      },
      confirm: async (agentId: string, planId: string, planDigest: string) => {
        try { return await confirmPrivateChatPlan(target(agentId), planId, planDigest, brainTransport); }
        catch { return { kind: "failed" as const, text: "The local runner could not be reached. Nothing was done." }; }
      },
      // R3-6: the one-off buy row's yes and its outcome, only while one-off buys are on (absent: the card asks no yes and sends nothing).
      // The passphrase is the owner's fresh hidden answer on the card, sent once in the plan_approve frame and never kept.
      ...(adhocBuys ? { approval: {
        approve: (agentId: string, record: PrivateChatPlanRecord, rowIndex: number, typed: string, walletPassphrase: string) =>
          approvePrivateChatPlanRow(directory, agentId, { record, rowIndex, typed, walletPassphrase }),
        outcomes: (agentId: string, planId: string) => readPrivateAdhocOutcomes(directory, agentId, planId),
        // Conformance review 8: the confirmed strategy's mode and the agent's state, read before the YES (read-only).
        readiness: async (agentId: string) => {
          const [head, state] = await Promise.all([ruleHeadMode(agentId), agentState(agentId)]);
          return { headAi: head?.judgment, trading: cockpitBuyTrading(state) };
        },
        // Security review finding 4: Esc while the yes is sent or its outcome is read stops only the card's wait.
        interrupt: () => host.interruptible(),
      } } : {}),
    } } : {}),
    async start(agentId) {
      try {
        const state = await startLocalRunner(directory, [agentId]);
        const started = state.agents.find((agent) => agent.agentId === agentId);
        return state.process === "running" && !!started && started.mode === "shadow" && !started.armed && started.execution === "unavailable";
      } catch { return false; }
    },
    // T13 version change: the flow confirmed it under today's shutdown rules (Enter with nothing exposed, else the typed SHUTDOWN). The
    // existing shutdown, then the agents the old runner had, started again not armed (a stopped agent stays stopped).
    replaceRunner: (agents) => replaceRunnerWith({ shutdown: () => shutdownLocalRunner(directory),
      start: (ids) => startLocalRunner(directory, ids, { resume: false }) }, agents),
    // Owner decision of 19 Nov 2026: the agent is added to the running runner; nothing else is restarted or disarmed.
    async register(agentId) {
      try {
        const state = await registerLocalAgent(directory, agentId);
        const added = state.agents.find((agent) => agent.agentId === agentId);
        return state.process === "running" && !!added && added.execution === "unavailable";
      } catch { return false; }
    },
    // The one exception to the one screen (kept as the owner decided): a runner without encrypted storage uses LocalRunnerChat's own
    // screen, so the cockpit screen is unmounted for it and comes back afterwards.
    async runModel(agentId, mode) { await terminal.suspend(async () => { try { await startLocalRunnerChat(target(agentId), mode); } finally { restoreStdin(); } }); },
    models: {
      lastFailure: async (agentId) => privateModelFailureLine((await readPrivateEngineStatus(directory, agentId))?.model),
      async check(provider, apiKey) {
        try { return { kind: "ok", models: await fetchProviderModels(provider, apiKey) }; }
        catch (error: unknown) { return error instanceof ModelCatalogError && error.code === "unauthorized" ? { kind: "rejected" } : { kind: "unavailable" }; }
      },
      async publicModels() { try { return await fetchPublicOpenRouterModels(); } catch { return undefined; } },
      async saved(agentId) { try { return await readPrivateSavedModel(target(agentId)); } catch { return undefined; } },
      save: (agentId, input) => modelOperation(agentId, { action: "save", ...input }),
      reselect: (agentId, model, passphrase) => modelOperation(agentId, { action: "reselect", model, passphrase }),
      unlock: (agentId, passphrase) => modelOperation(agentId, { action: "unlock", passphrase }),
      async price(agentId, choice, passphrase) {
        if (!choice.price) return false;
        try {
          return !!await savePrivateModelPrice(target(agentId), { provider: "openrouter", model: choice.id, ...choice.price }, undefined,
            { ...(passphrase !== undefined ? { known: passphrase } : {}), secret: sessionSecret() });
        } catch { return false; }
      },
    },
    budget: {
      async read(agentId) {
        try {
          const result = await runPrivateModelBudgetCommand({ ...command, interactive: false, write: silent, args: [agentId] });
          return result.kind === "status" ? { limit: formatPrivateModelUsd(result.status.policy.dailyLimitMicroUsd), set: result.status.policy.revision > 0 } : undefined;
        } catch { return undefined; }
      },
      async set(agentId, usd) {
        const result = await runPrivateModelBudgetCommand({ ...command, args: [agentId, "--daily-usd", usd] });
        await write(result.kind === "cancelled" ? `${notConfirmed()}\n` : formatPrivateModelBudgetResult(result, agentId));
      },
    },
    async runPairing(agentId) {
      if (await readers.pairing(agentId) === "paired") return;
      {
        // One-step pairing: the runner finds the page's request itself; the owner types the page's code here (PAIR + 8) and
        // this side's code on the page. It also resumes an earlier approval: it relays again and renews an expired request.
        // Esc on the card stops waiting here. In flow v2 the runner signs the page's request made from this terminal's code with nothing
        // typed, so a stop withdraws nothing on the page until that request expires (review F1): the runner relays an earlier wait's approval
        // again, or adopts its receipt, only after the owner's typed LINK on the card that shows its wallet.
        // T9: while it waits, `o` opens the link again on purpose (Enter never does) and `c` copies it.
        const wait = autoPairingWait({ progress: (text) => host.progress(text), write: write, ask: (question) => io.ask(question),
          seen: (url) => pairingLinks.seen(url), now: () => Date.now() });
        const stop = host.interruptible(pairingLinkKeys(wait.link, openBrowser, copyToClipboard, (text) => { void io.write(text); }));
        const ticker = setInterval(wait.tick, 1000);
        ticker.unref();
        let result;
        try {
          result = await runAutoPairing({ directory, frontendOrigin, agentId, openUrl: (url) => pairingLinks.open(url), signal: stop.signal,
            confirm: wait.confirm, confirmEarlier: wait.confirmEarlier, onProgress: wait.onProgress, codeCache: pairingCodeCache(agentId) });
        } finally { clearInterval(ticker); host.progress(undefined); stop.release(); }
        if (result.state === "paired") { await io.write("Linked to your Hub account (identity only; no trading).\n"); return; }
        if (result.state === "cancelled" || result.state === "timed_out") { await io.write(pairingStopText(result)); return; }
        if (result.state === "declined") {
          await io.write(`Not linked. This device did not continue that pairing request. If that wallet is not yours, never type ${PAIRING_CONTINUE_PHRASE} for it: pair a new local agent instead.\n`);
          return;
        }
        if (result.state === "code_limit") { await io.write("Too many codes for this link in the last hour. Try again later; nothing was linked.\n"); return; }
        await io.write("This Balchemy site does not offer one-step pairing yet, so the step-by-step flow follows.\n");
      }
      // The step-by-step Hub flow (Challenge ID and runner answer), chained in one session.
      const pair = (args: string[], approve: Parameters<typeof runPairingCommand>[0]["approve"] = async () => false) =>
        runPairingCommand({ directory, frontendOrigin, args, dryRun: false, approve,
          confirmEarlier: async (card) => { await io.write(cockpitEarlierPairingText(card)); return io.ask(`${PAIRING_CONTINUE_PHRASE} › `); } });
      const confirm = async (): Promise<boolean> => {
        for (;;) {
          const answer = await io.ask("Press Enter after you confirmed on the pairing page (or type later to stop): ");
          if (answer === null || answer.trim().toLowerCase() === "later") return false;
          try {
            const done = await pair([agentId, "confirm"]);
            if (done.state === "paired") return true;
            if (done.state === "cancelled") { await io.write("Not linked. Type LINK only for your own wallet; a pairing you did not check is never linked.\n"); return false; }
          }
          catch (error: unknown) { if (!(error instanceof TerminalError)) throw error; }
          await io.write("Balchemy has not confirmed it yet. Finish on the page, then press Enter again.\n");
        }
      };
      // Only a site without the one-step relay reaches the step-by-step flow.
      if (await readers.pairing(agentId) === "awaiting_confirmation") {
        await io.write("You already approved a pairing here. Finish it on the pairing page in your browser (paste the runner's answer and confirm).\n"
          + `If that request expired, start a new one: balchemy runner pair ${agentId}\n`);
        await confirm(); return;
      }
      const start = await pair([agentId]);
      if (start.state === "paired") return;
      if (start.state !== "awaiting_browser") return;
      const again = pairingLinks.seen(start.url);
      pairingLinks.open(start.url);
      await io.write((again ? "Use the pairing page you already opened; it was not opened again. It is the same link as before:\n"
        : "The pairing page should open in your browser. If it did not, open this link:\n") + `${start.url}\n`
        + `Runner ID: ${start.runnerFingerprint.match(/.{1,8}/g)?.join(" ")} (the page must show this same Runner ID).\n`
        + "Sign in, choose your verified wallet and continue; the page then shows a Challenge ID.\n");
      let challengeId = "";
      for (;;) {
        const answer = await io.ask("Paste the Challenge ID here: ");
        if (answer === null) return;
        challengeId = answer.trim().toLowerCase();
        if (UUID.test(challengeId)) break;
        await io.write("That does not look like a Challenge ID (1b2c3d4e-....). Paste it again.\n");
      }
      const approved = await pair([agentId, challengeId], async (preview) => {
        await io.write(`${pairingApprovalDetails(preview)}\n${ownerTextLine("type", pairingConfirmationPhrase(preview.challengeId))}\n`);
        const answer = await io.ask("> ");
        return answer !== null && isPairingConfirmation(answer, preview.challengeId);
      });
      if (approved.state !== "awaiting_wallet") { await io.write("Pairing not approved. Nothing was linked.\n"); return; }
      const proof = JSON.stringify(approved.proof);
      await io.write(await copyToClipboard(proof)
        ? `The runner's answer is copied to your clipboard: paste it into "Runner response" on the page (Cmd+V or Ctrl+V), load it and confirm there.\n`
        : `Copy this runner answer into "Runner response" on the page, load it and confirm there:\n${proof}\n`);
      await confirm();
    },
    // Runs inside the secret "Trading wallet" step card: a new key is shown in it and cleared by the command; the card's text is discarded.
    // K5: each passphrase the runner accepted in the flow (model key, wallet unlock) is the session's; wiped on a switch, restart and the end.
    passphrases: { remember: (value) => session.remember(value), forget: () => session.forget() },
    async runWallet(agentId, action, passphrase) {
      const result = await runPrivateTradingWalletCommand({ ...command, args: [agentId, action], ...(passphrase !== undefined ? { passphrase } : {}) });
      await write(`${walletRow(result)}\n`);
    },
    async unlockWallet(agentId, passphrase) {
      try {
        const result = await runPrivateTradingWalletCommand({ ...command, write: silent, args: [agentId, "unlock"], passphrase });
        return result.kind === "unlocked" ? "unlocked" : result.kind === "cancelled" && result.reason === "shared_passphrase_rejected" ? "rejected"
          : result.kind === "cancelled" && result.reason === "unlock_throttled" ? "throttled" : "unknown";
      } catch { return "unknown"; }
    },
    // K2: the runner links the unlocked wallet by itself after pairing; this only shows the progress. A runner without the setup
    // worker (never the same version) falls back to the manual bind command, which no longer asks for a typed phrase.
    async waitForLink(agentId) {
      const stop = host.interruptible();
      try {
        const deadline = Date.now() + LINK_WAIT_MS;
        let shown = "";
        while (Date.now() < deadline && !stop.signal.aborted) {
          const setup = await setupView(agentId, "status");
          if (setup?.link.state === "off") {
            const result = await runPrivateTradingWalletCommand({ ...command, args: [agentId, "bind"] }); await write(`${walletRow(result)}\n`); return;
          }
          const link = setup?.link ?? { state: "unavailable" as const };
          const text = cockpitLinkText(link);
          if (text === undefined) return;
          if (link.state === "refused") {
            throw new TerminalError({ code: "RUNTIME_ERROR", title: "Trading wallet not linked", cause: tradingBindingRefusalText(link.reason),
              fix: `Read balchemy runner wallet ${agentId} status. The manual fallback is balchemy runner wallet ${agentId} bind.`, exitCode: 1 });
          }
          if (text !== shown) { shown = text; await io.write(text); }
          if (link.state === "linked") return;
          await pause(LINK_POLL_MS, stop.signal);
        }
      } finally { stop.release(); }
    },
    // K2: the spend ceiling on the same Hub page. Esc skips it (arming then asks for a wallet approval as before).
    async ceiling(agentId, fresh) {
      const first = await setupView(agentId, "status");
      if (!first || first.link.state === "off") return;
      const initial = first.ceiling;
      if (initial.state === "approved") { if (fresh) await io.write(cockpitCeilingText(initial)); return; }
      if (!fresh && initial.state !== "challenge" && initial.state !== "requesting" && initial.state !== "waiting" && initial.state !== "expired") return;
      // A WAITING card while the page is open; its result row says what was signed or skipped.
      const card = host.open({ kind: "WAITING", title: "Signed ceiling" });
      await io.write("\nStep: your signed ceiling. On the same Hub page, enter the most one trade and one day may spend (SOL), then sign it with your "
        + "wallet. It is a maximum: limits you set later at or below it need no second signature. Esc skips this step (arming asks for it then).\n");
      const stop = host.interruptible();
      try {
        const deadline = Date.now() + CEILING_WAIT_MS;
        let shown = "";
        while (Date.now() < deadline && !stop.signal.aborted) {
          const view = (await setupView(agentId, "watch"))?.ceiling ?? { state: "retrying" as const, reason: "network" as const };
          const text = cockpitCeilingText(view);
          if (text !== shown) { shown = text; await io.write(text); }
          if (view.state === "approved") return;
          if (view.state === "refused" && view.reason !== "too_many_open" && view.reason !== "request_failed") return;
          await pause(CEILING_POLL_MS, stop.signal);
        }
        await io.write(stop.signal.aborted ? "Signed ceiling skipped. Nothing was signed; arming asks for your wallet approval.\n"
          : `${CEILING_REFUSAL_TEXT.timed_out}\n`);
      } finally { stop.release(); card.close(); }
    },
    async openChat(agentId, checklist) {
      // The chat opens on the same screen at once (kept mounted while it is already shown); wallet, balance and the next card arrive
      // with its first refresh.
      const initial: CockpitSide = { checklist };
      // Review F-03: while the first setup is open (rules, spend limits or buy size missing) the "guide me" opening is never sent.
      const unfinished = checklist.slice(SETUP_CHAT_STEP).some((state) => state !== "done") && !await readFirstSetupOpen(agentId, readers);
      // Cockpit UX T4: while the first setup is open the code runs the one guided path: the setup card opens by itself (once per agent in
      // this run; after Esc it waits as the chip), the model gets no "guide me" opening (it would propose numbers and open cards ahead of
      // the setup card). 0.13.0 U3 (spec 2.8): the screen asks the agent once to explain each of steps 6 to 10 as it opens (never gating the card).
      const first = opened.has(agentId) ? undefined
        : await nextStepCard(agentId, readers, false, pendingSetup.has(agentId) && (await agentState(agentId))?.armed !== true);
      const autoCard = first?.kind === "setup" ? first : undefined;
      const opening = opened.has(agentId) || autoCard ? undefined : unfinished ? OPENING : undefined;
      opened.add(agentId);
      return terminal.chat({ target: target(agentId), initial, readSide: () => side(agentId), readFeed: feed(agentId), memory: memory(agentId),
        commands: commands(agentId), ...(opening ? { opening } : {}), ...(autoCard ? { autoCard } : {}),
        setupPaused: () => setupPausedView(setupDrafts.get(agentId)),
        setupMode: () => setupDraftMode(liveSetupRuns.get(agentId)?.entries() ?? setupDrafts.get(agentId)?.entries ?? []) });
    },
    runCard,
    // T13 R1: a read-only probe first (review F-02), then the existing recovery, unchanged (it keeps every data file and refuses while a
    // runner still answers or holds the folder).
    repairProbe: () => probeCockpitRepair(directory),
    recover: () => runCockpitRepair(directory),
    // Owner report of 4 Dec 2026: the way out of a forgotten passphrase. The flow asks every confirmation first (the typed SET ASIDE, and
    // the typed SHUTDOWN when anything is exposed); the folder is moved by one rename under the runner's own locks and never deleted.
    wayOut: {
      close: () => closeCockpitRunner(() => shutdownLocalRunner(directory)),
      setAside: () => runCockpitSetAside(directory),
      setAsideFolders: () => listCockpitSetAside(directory),
      bringBack: (name) => runCockpitBringBack(directory, name),
    },
    close: (message) => terminal.close(message),
    // Phase 1: the shutdown warning and the one-step resume (read-only reads; the arm command keeps its own review and confirmation).
    async shutdownWarning() {
      // Audit M4: unreadable runner metadata never hides the warning here (the read throws what shutdown itself would).
      let exposure: Awaited<ReturnType<typeof readRunnerShutdownExposure>>;
      try { exposure = await readRunnerShutdownExposure(directory); }
      catch { exposure = { armed: [], positions: [], unreadable: [], runner: "unreadable" }; }
      return runnerShutdownExposed(exposure) ? formatRunnerShutdownWarning(exposure) : null;
    },
    async openPositions(agentId) {
      try {
        const result = await runPrivatePositionCommand({ args: [agentId], directory, flags: FLAGS });
        if (result.kind !== "list" || result.exits !== "available") return null;
        return result.positions.filter((item) => item.state !== "closed").length;
      } catch { return null; }
    },
    async resume(agentId, passphrase) {
      // Phase 2: the one passphrase already typed in this run answers the arm command's first hidden prompt (the unlock, reused for the
      // arm as in Phase 1). The review and the typed ARM <agent> stay in the open card.
      let given = passphrase;
      const createPrompt = (): WalletPrompt => {
        let real: WalletPrompt | undefined; let closed = false;
        const open = (): WalletPrompt => (real ??= host.prompt());
        return { get closed() { return closed || (real?.closed ?? false); }, line: (label) => open().line(label),
          secret: async (label) => { if (given !== undefined) { const value = given; given = undefined; return value; } return open().secret(label); },
          close: () => { closed = true; real?.close(); } };
      };
      const result = await runPrivateArmCommand({ ...command, args: [agentId], createPrompt, sealAuthority: armSeal(agentId), armReview: cockpitArmReview, proofSession: session });
      await write(`${armRow(result)}\n`);
    },
    // A2a seal step of the flow (between pairing and the wallet link and the ceiling).
    ownerPin: {
      async need(agentId) { try { return await readPrivateOwnerPinNeed(target(agentId)); } catch { return "unavailable"; } },
      async seal(agentId, capture) { await sealWith(agentId, capture ? { capture } : {}); },
    },
    // A2 T7 (plan section 2.8): the guardrails steps of the flow (absent from older runners: `off`).
    guardrails: {
      mode: (agentId) => guardrailsMode(agentId),
      form: () => runGuardrailsForm(io),
      sign: (agentId, limits, known) => signGuardrails(agentId, limits, known),
    },
  };
}
