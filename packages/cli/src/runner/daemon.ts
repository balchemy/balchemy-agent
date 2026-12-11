import { RunnerRpcAccessClient, RunnerRpcGatewayAccessClient, type RunnerBrainObservation, type RunnerGuardrailsLimits,
  type RunnerKeystoreObservation } from "@balchemyai/agent-sdk";
import { deriveBehaviorRuleExecutionPolicy, isBehaviorRuleApprovalAutomatic, toBehaviorRuleExecutionBinding } from "@balchemyai/agent-rules";
import { PRIVATE_DCA_ENABLED, privateBuildEntryRefusal, privateBuildEntryRulesApply, privateDailyTradeCount, privateHeldMints, privateTokenBuyCount,
  privateResearchEntryCreator, privateResearchTokenFactsWanted, privateRuleLiveExecutionOptions, privateSignEntryAgeRefusal, privateSignEntryCurveRefusal,
  privateStatedMaxPositions, type PrivateMaxPositions } from "./private-typed-rules.js";
import type { PrivateResearchTokenFacts } from "./private-research-evidence.js";
import { readPrivateHolderShares } from "./private-holder-share.js";
import { privateRuleApproval } from "./private-rule-commands.js";
import { readPrivateEntryCreator, readPrivateEntryCurve, readPrivateTokenFacts } from "./private-token-facts-read.js";
import type { PrivateEntryCreatorFact, PrivateEntryFactRecord } from "./private-token-facts.js";
import { PrivateLaunchpadError, PrivateLaunchpads, privateLaunchpadView } from "./private-launchpads.js";
import { parsePrivateLaunchpadRequest, privateLaunchpadFailure, privateLaunchpadSuccess, PRIVATE_LAUNCHPAD_TIMEOUT_MS,
  type PrivateLaunchpadResponse } from "./private-launchpad-protocol.js";
import type { PrivateSignalJob } from "./private-signal-job.js";
import { privateSetupContext, privateSetupRpcFromStatus, readPrivateSetupFacts } from "./private-setup-context.js";
import { firstSetupOpen } from "./setup-steps.js";
import * as fs from "node:fs";
import * as path from "node:path";
import * as net from "node:net";
import { randomUUID } from "node:crypto";
import { PACKAGE_VERSION } from "../package-version.js";
import { encodeFrame, failure, FrameReader, isId, isRecord, PACKAGE_VERSION_PATTERN, parseLocalRequest, RUNNER_DCA_STATUS_MAX_HOLDS, type RunnerDaemonState, type RunnerExecutionStatus,
  type RunnerRegisterRequest, type RunnerRequest, type RunnerResponse } from "./protocol.js";
import { RunnerStateStore } from "./state.js";
import { RunnerRuntimeBridge } from "./runtime-bridge.js";
import { RunnerControlBridge } from "./control-bridge.js";
import { RunnerSignalsBridge } from "./signals-bridge.js";
import { PrivateDecisionOutbox, RunnerDecisionReportBridge } from "./private-decision-outbox.js";
import { PrivateBrainService } from "./private-brain-service.js";
import { PRIVATE_ADHOC_BUYS_ENABLED, PRIVATE_CHAT_EXITS_ENABLED, PRIVATE_CHAT_PLANS_ENABLED, type PrivateChatPlanApprovalGrant } from "./private-chat-plans.js";
import { parsePrivateBrainRequest, privateBrainFailure, privateBrainSuccess, type PrivateBrainResponse } from "./private-brain-protocol.js";
import { queryPrivateResearchReceipt } from "./private-research.js";
import { PrivateAssessmentPacer, queryPrivateAssessmentReceipt } from "./private-assessment.js";
import { PrivateResearchPacer } from "./private-research-pacer.js";
import { checkConversationRuleDraft, PrivateRuleService } from "./private-rule-service.js";
import { privateRuleStopLossStated } from "./private-rule-store.js";
import { parsePrivateRuleRequest, privateRuleFailure, privateRuleSuccess, type PrivateRuleResponse } from "./private-rule-protocol.js";
import { PrivateIntentService } from "./private-intent-service.js";
import { parsePrivateIntentRequest, privateIntentFailure, type PrivateIntentResponse } from "./private-intent-protocol.js";
import { parsePrivateSignalRequest, privateSignalFailure, privateSignalSuccess, PRIVATE_SIGNAL_READ_ERRORS,
  type PrivateSignalReadError, type PrivateSignalResponse } from "./private-signal-protocol.js";
import { PrivateBrainStoreError } from "./private-brain-store.js";
import { parsePrivateAutonomyRequest, privateAutonomyFailure, type PrivateAutonomyResponse } from "./private-autonomy-protocol.js";
import { parsePrivateModelBudgetRequest, privateModelBudgetFailure, type PrivateModelBudgetResponse } from "./private-model-budget-protocol.js";
import { parsePrivateSizingRequest, privateSizingFailure, privateSizingSuccess, type PrivateSizingResponse } from "./private-sizing-protocol.js";
import { PrivateTradingKeystore } from "./private-trading-keystore.js";
import { parsePrivateTradingWalletRequest, privateTradingWalletFailure, TRADING_WALLET_UNLOCK_TIMEOUT_MS,
  type PrivateTradingWalletResponse } from "./private-trading-keystore-protocol.js";
import { openRunnerRpcGatewayRequestSigner, readPairingAdoption, readPairingOwnerApprovalIdentity, readPairingWallet, signRunnerRpcAccessProof,
  signRunnerRpcGatewayProof, type PairingOwnerApprovalIdentity } from "./pairing-identity.js";
import { PrivateTradingBindings } from "./private-trading-binding.js";
import { parsePrivateTradingBindingRequest, privateTradingBindingFailure, TRADING_BINDING_TIMEOUT_MS,
  type PrivateTradingBindingResponse } from "./private-trading-binding-protocol.js";
import { PrivateSolanaRpcSettings, PrivateSolanaRpcSettingsError } from "./private-solana-rpc-settings.js";
import { parsePrivateSolanaRpcRequest, privateSolanaRpcFailure, privateSolanaRpcSuccess, PRIVATE_SOLANA_RPC_CHANNEL_ERRORS,
  type PrivateSolanaRpcChannelError, type PrivateSolanaRpcResponse } from "./private-solana-rpc-protocol.js";
import { PrivateSolanaRpc } from "./private-solana-rpc.js";
import { PRIVATE_EXIT_WITNESS_DECIDES, PRIVATE_POSITION_OPENING_READ_CLASS, type PrivateRpcReadClass, type PrivateSolanaReader } from "./private-solana-rpc-sources.js";
import { PrivateBalchemyRpcAccess, type PrivateBalchemyRpcAccessOptions } from "./private-balchemy-rpc.js";
import { PrivateBalchemyGatewayAccess, PRIVATE_BALCHEMY_RPC_GATEWAY_ENABLED, PRIVATE_BALCHEMY_RPC_GATEWAY_ORIGIN,
  type PrivateBalchemyGatewayAccessOptions } from "./private-balchemy-gateway.js";
import { PrivateSolanaWitnessRpc, type PrivateSolanaWitnessRpcOptions } from "./private-solana-rpc-witness.js";
import { PrivateVerifiedAccounts } from "./private-solana-verified-accounts.js";
import { privateRpcRouting } from "./private-rpc-routing.js";
import { PrivateSpendLedger, privateSpendKernelNext, type PrivateSpendGuardrailsState, type PrivateSpendUsageHoldings } from "./private-spend-ledger.js";
import { PRIVATE_KERNEL_LIMIT_KEYS, PRIVATE_KERNEL_LIMITS_ENABLED, PrivateKernelDayLossStore, privateKernelEntryRefusal, privateKernelHold,
  privateKernelLimitsSetting, privateKernelReadersOf, type PrivateKernelLimitKey, type PrivateKernelReaders, type PrivateKernelSources } from "./private-kernel-limits.js";
import { privateProceedsEventClass, privateProceedsHandoutClass, privateProceedsReadClass, type PrivateProceedsClass, type PrivateUsageLatch } from "./private-guardrail-usage.js";
import { PrivateSubmissionJournal } from "./private-submission-journal.js";
import { privateBuyAwaitingPosition, PrivateSubmissions, type PrivateSubmissionCloseOut } from "./private-submission.js";
import { parsePrivateSubmissionRequest, privateSubmissionFailure, privateSubmissionSuccess, privateTradeClosePhrase, PRIVATE_TRADE_CLOSE_TIMEOUT_MS,
  type PrivateSubmissionResponse } from "./private-submission-protocol.js";
import { isPrivateSubmissionTerminal, privateSubmissionArmingCounts, privateSubmissionKeptReservations } from "./private-submission-journal.js";
import { PrivateSpendCapProposals } from "./private-spend-cap-proposals.js";
import { PrivateArming, privateArmingSubmissionCounts, privateDisarmForOwnerChange } from "./private-arming.js";
import { parsePrivateKeepAwakeRequest, PrivateKeepAwake, PRIVATE_KEEP_AWAKE_POLL_MS, privateKeepAwakeReply, type PrivateKeepAwakeOptions,
  type PrivateKeepAwakeResponse } from "./private-keep-awake.js";
import { PrivateOwnerApprovals, privateGuardrailsTransport, privateOwnerApprovalTransport, type PrivateGuardrailsTransport } from "./private-owner-approvals.js";
import { PRIVATE_GUARDRAILS_ENABLED, PrivateGuardrails, privateGuardrailsRequestRaises, privateGuardrailsTightenRaises } from "./private-guardrails.js";
import { privateCappedExit, privateEffectiveExit, privateStopLossSource, type PrivateGuardrailsEntryState, type PrivateGuardrailStop,
  type PrivateStopLossSource } from "./private-effective-plan.js";
import { parsePrivateGuardrailsRequest, privateGuardrailsEffective, privateGuardrailsFailure, privateGuardrailsSuccess, privateGuardrailsTighter, PRIVATE_GUARDRAILS_CHANNEL_ERRORS, PRIVATE_GUARDRAILS_PREVIEW_MAX,
  PRIVATE_GUARDRAILS_PREVIEW_MAX_AGE_MS, PRIVATE_GUARDRAILS_UNACCOUNTED_MAX, type PrivateGuardrailsChannelError, type PrivateGuardrailsStatusUsage,
  type PrivateGuardrailsStopPreviewItem, type PrivateGuardrailsRequest, type PrivateGuardrailsResponse,
  type PrivateGuardrailsSealed, type PrivateGuardrailsServerCheck } from "./private-guardrails-protocol.js";
import { PrivateAutoBind } from "./private-auto-bind.js";
import { PrivateCeilingWorker, privateCeilingReadTransport, type PrivateCeilingReadTransport } from "./private-first-enable-ceiling.js";
import { parsePrivateSetupRequest, privateSetupFailure, privateSetupSuccess, type PrivateSetupResponse } from "./private-setup-protocol.js";
import { parsePrivateArmingRequest, privateArmingFailure, privateArmingSuccess, PRIVATE_ARMING_TIMEOUT_MS, type PrivateArmingResponse } from "./private-arming-protocol.js";
import { PrivateChangeHolds, privateRpcSetRefusal, type PrivateChangeEntries, type PrivateChangeHold } from "./private-change-entries.js";
import type { RunnerKernelLock } from "./kernel-lock.js";
import { buildPrivateExecutionCandidate, type PrivateExecutionBuildOutcome } from "./private-execution-build.js";
import { PRIVATE_EXECUTION_CAPABILITIES, privateApprovalRequired, privateDaemonCapabilitySeam, privateExecutionLiveFacts, type PrivateExecutionCapabilities,
  type PrivateExecutionLiveFacts } from "./private-execution-gate.js";
import { PrivateExecutionIntents, PrivateExecutionWorker } from "./private-execution-intents.js";
import { buildPrivateExitCandidate, type PrivateExitBuildOutcome } from "./private-exit-build.js";
import { PrivateExitWorker, queryPrivateSellAssessment, type PrivateExitAdhocHooks, type PrivateExitDcaHooks } from "./private-exit-worker.js";
import { PrivateDcaStore, privateDcaAddUnsettled } from "./private-dca-store.js";
import { PRIVATE_JUDGMENT_CAPABILITIES, privateJudgmentArmed, privateJudgmentReadingsOn, privateJudgmentRevision, privateJudgmentSwitchRefusal,
  type PrivateJudgmentCapabilities } from "./private-judgment.js";
import { PrivateDcaWorker, type PrivateDcaRules } from "./private-dca-worker.js";
import { PrivateAdhocStore } from "./private-adhoc-store.js";
import { PrivateAdhocWorker, privateAdhocPlanFrom, type PrivateAdhocPlan } from "./private-adhoc-worker.js";
import { buildPrivateAdhocCandidate } from "./private-adhoc-build.js";
import { buildPrivateDcaCandidate } from "./private-dca-build.js";
import { PrivatePositionLedger, type PrivatePositionSettledEvent } from "./private-positions.js";
import { PrivatePositionRecovery } from "./private-position-recovery.js";
import { PrivatePositionReviewer, privatePositionReviewsOn, privateReviewFacts } from "./private-position-review.js";
import { privateReviewAllowance, type PrivateReviewAllowance } from "./private-exit-triggers.js";
import { PrivateExitRebind, PrivateExitRebindRefused, type PrivateExitRebindRules } from "./private-exit-rebind.js";
import { parsePrivateExitRebindRequest, privateExitRebindFailure, privateExitRebindSuccess,
  type PrivateExitRebindResponse } from "./private-exit-rebind-protocol.js";
import { readPrivatePositionsWithoutExits } from "./private-position-exits-off.js";
import { parsePrivatePositionRequest, privatePositionFailure, privatePositionSuccess, PRIVATE_POSITION_PROOF_TIMEOUT_MS,
  type PrivatePositionResponse } from "./private-position-protocol.js";
import { autonomyRaise, budgetRaise, capsRaise, classifySocketFrame, kernelCapRaise, launchpadRaise, priceRaise,
  PRIVATE_SOCKET_PROOF_ENFORCED, ruleConfirmRaise, sizingRaise, socketProofEntry, type PrivateAuthoritySealField, type PrivateSocketProofError,
  type SocketProofChannel } from "./private-socket-proof.js";
import { PrivateOwnerPins } from "./private-owner-pin.js";
import { parsePrivateAuthorityCurrent, PrivateAuthoritySeals, privateAuthorityView, privateAuthorityViewDigest, privateGuardrailsSameRecord,
  privateLaunchpadsWithinProven, type PrivateAuthorityCheck, type PrivateAuthorityCurrent } from "./private-authority-seal.js";
import { parsePrivateOwnerPinRequest, privateOwnerPinFailure, privateOwnerPinSuccess, PRIVATE_OWNER_PIN_CHANNEL_ERRORS,
  type PrivateOwnerPinChannelError, type PrivateOwnerPinRequest, type PrivateOwnerPinResponse } from "./private-owner-pin-protocol.js";
import type { TradingWalletStatus } from "./private-trading-keystore-protocol.js";
import type { PrivateBuyAmountPolicy } from "./private-sizing.js";
import type { PrivateModelBudgetStatus } from "./private-model-budget.js";
import type { PrivateAutonomyStatus } from "./private-autonomy.js";
// The telemetry switch module imports nothing; the sender and the crash record (SDK, node:http) are loaded by a dynamic import below,
// and only when the switch is on, so every path that merely imports this file (runner status, doctor) loads none of them.
import { TELEMETRY_DIRECTORY_NAME, telemetryActive } from "../telemetry/telemetry-switch.js";
import type { TelemetrySender, TelemetrySenderOptions } from "../telemetry/telemetry-sender.js";

export const SOCKET_FILE = "control.sock";
/** How often the Balchemy-provided RPC grants are checked for a first fetch or a refresh (each request is itself spaced). */
const BALCHEMY_RPC_PASS_MS = 2_000;
/** K2 setup workers (automatic link, spend ceiling): each pass only starts what is due (each worker spaces its own requests). */
const SETUP_PASS_MS = 1_000;
const CONNECTION_TIMEOUT_MS = 3_000;
const MAX_CONNECTIONS = 32;

export class RunnerDaemonError extends Error {
  constructor(readonly code: "unsupported_platform" | "socket_path_too_long" | "socket_unavailable") {
    super(`Local runner ${code}`);
    this.name = "RunnerDaemonError";
  }
}

export function requireUnixPlatform(platform: NodeJS.Platform = process.platform): void {
  if (platform !== "linux" && platform !== "darwin") throw new RunnerDaemonError("unsupported_platform");
}

/** A2a socket gate (plan section A2): the closed refusals it answers on every gated channel. */
type SocketProofRefusal = PrivateSocketProofError | "state_unavailable" | "closing";
/** One owner-socket frame as the gate sees it. `passphrase`: the frame's socket-proof field only (never arm's or the model vault's own
 * passphrase). `raises`: the comparator of a `compare` entry against the STORED value (a throw counts as raising). */
interface SocketProofFrame {
  channel: SocketProofChannel; action: string; agentId: string; passphrase: string | undefined;
  raises?: () => boolean | Promise<boolean>;
}
/** `gated`: the gate ran (enforced, or a proof field was present); `proven`: the trading-wallet passphrase was verified for this frame. */
interface SocketProofPass { gated: boolean; proven: boolean }
/** A2: a guardrails request that became raising after its recovery read (a newer, tighter record is sealed now) and carried no proof. */
class PrivateGuardrailsSocketRefusal extends Error {
  constructor(readonly code: "proof_required" | "authority_unsealed") { super(`Guardrails ${code}`); this.name = "PrivateGuardrailsSocketRefusal"; }
}
/** A copy of a parsed frame without its socket-proof field: each service re-parses its input, and the passphrase never reaches a store. */
function withoutProof(frame: object, field: "passphrase" | "walletPassphrase"): Record<string, unknown> {
  const { [field]: _proof, ...rest } = frame as Record<string, unknown>;
  void _proof;
  return rest;
}
/** A keystore refusal of the passphrase check, as a closed gate code. */
function proofRefusal(error: unknown): SocketProofRefusal {
  const code = isRecord(error) ? error.code : undefined;
  return code === "unlock_failed" ? "passphrase_rejected" : code === "throttled" ? "proof_throttled" : code === "wallet_locked" ? "wallet_locked"
    : code === "busy" ? "busy" : code === "cancelled" ? "cancelled" : code === "closing" ? "closing" : "state_unavailable";
}

export interface RunnerDaemonHandle {
  readonly socketPath: string;
  readonly instanceId: string;
  readonly closed: Promise<void>;
  /** Closes only this daemon's listener, clients and store lock. Idempotent. */
  close(): Promise<void>;
}

/** No process signals or terminal ownership: the host decides daemon lifetime. */
export async function startRunnerDaemon(options: {
  directory: string;
  ownerId: string;
  agentIds: string[];
  instanceId?: string;
  /** The host owns an inherited writer until its final metadata cleanup. */
  writerLock?: RunnerKernelLock;
  /** Test-only capability seam (see private-execution-gate.ts), for example the exits-off rollback build's `{ exits: false }`:
   * forwarded, only when set, to every service built here that takes the same seam. Production callers (host.ts) never pass it,
   * and nothing at runtime (no env var, file or IPC) can set it; absent, this daemon runs under PRIVATE_EXECUTION_CAPABILITIES. */
  capabilities?: PrivateExecutionCapabilities;
  /** Phase 1 keep-awake: the host passes the real inhibitor spawn (host.ts); tests pass a fake one or nothing. Absent, no inhibitor
   * is ever started (an in-process test daemon never keeps the test machine awake) and `runner status` reads it as not reported. */
  keepAwake?: Pick<PrivateKeepAwakeOptions, "spawn" | "platform" | "exists" | "pid" | "now" | "retryMs">;
  /** Owner decision of 17 Nov 2026: the Balchemy-provided Solana RPC grant (two providers). The host enables it (host.ts); a test passes
   * its own `fetchGrant` (and pin table) or nothing. Absent, no grant is ever requested, so an in-process test daemon never calls a
   * Hub fixture's rpc-access route, and agents without their own RPC have none. */
  balchemyRpc?: { enabled: true } | (Pick<PrivateBalchemyRpcAccessOptions, "fetchGrant" | "hosts" | "now">
    & Partial<Pick<PrivateBalchemyRpcAccessOptions, "readGenesisHash">>)
    /** A4a test-only seam: grant version 2 (the gateway with the witness, PLAN-A4A §4.1; the shipped mode since 0.13.0) with the test's
     * own grant fetch, or the real SDK client when `fetchGrant` is absent (and a loopback gateway endpoint, witness hosts and clock). It
     * can only select version 2; host.ts never passes it, and nothing at runtime (no env var, file or IPC) can set it. */
    | { gateway: Partial<Pick<PrivateBalchemyGatewayAccessOptions, "fetchGrant" | "readGenesisHash" | "now" | "endpoint">>
      & { witness?: PrivateSolanaWitnessRpcOptions } };
  /** K2 one-visit setup (owner decisions of 19 Nov 2026): the automatic trading-wallet link after pairing and the spend-ceiling
   * worker. The host enables them (host.ts); a test passes its own proposal-read transport (and clocks) or nothing. Absent, neither
   * worker exists, so an in-process test daemon never binds or reads a proposal by itself, and `private_setup` answers
   * setup_unavailable. */
  setup?: { enabled: true } | { ceilingTransport: PrivateCeilingReadTransport; now?: () => number; monotonicNow?: () => number };
  /** A2a test-only seam: turns the socket-proof requirement on. Since A2a T4 the shipped PRIVATE_SOCKET_PROOF_ENFORCED is true, so this is
   * redundant; it can only switch the requirement on, never off. Production callers (host.ts) never pass it, and nothing at runtime (no
   * env var, file or IPC) can set it. */
  enforceSocketProof?: true;
  /** A2 guardrails test-only seam (plan A2 section 3): turns PRIVATE_GUARDRAILS_ENABLED on for this daemon, with the test's own guardrails
   * transport (and clocks). It can only switch the guardrails on; host.ts never passes it, and nothing at runtime (no env var, file or IPC)
   * can set it. */
  guardrails?: { transport: PrivateGuardrailsTransport; monotonicNow?: () => number; sleep?: (ms: number, signal: AbortSignal | undefined) => Promise<void> };
  /** OBS1 T4 test-only seams of the CLI telemetry sender (transport, clock, schedule, `enabled`). host.ts never passes it: the shipped
   * switch (PRIVATE_CLI_TELEMETRY_ENABLED) is off, and then the daemon neither reads nor writes a telemetry file and makes no telemetry
   * request. The origin and the state directory are never seams: they come from the paired lease and from the runner directory.
   * `crashRecord: false` keeps a spec from registering the process-level crash monitor. */
  telemetry?: Omit<TelemetrySenderOptions, "rpcCounters" | "origin" | "resolveOrigin" | "homeDir" | "stateDirectory"> & { crashRecord?: false };
  /** Delivery 3a-1 AI judgment test-only seam (private-judgment.ts): `entries` lets a judgment rule revision be proposed and confirmed and
   * decides its signals with decision v2 (always a held, non-executing plan). host.ts never passes it, and nothing at runtime (no env var,
   * file or IPC) can set it; absent, this daemon runs under PRIVATE_JUDGMENT_CAPABILITIES (the production constants). */
  judgment?: PrivateJudgmentCapabilities;
  /** D-20261202-04 test-only seam: PRIVATE_KERNEL_LIMITS_ENABLED for this daemon (true: a `limits_set` may set a kernel limit amount; false:
   * refused, whatever the switch). host.ts never passes it, and nothing at runtime (no env var, file or IPC) can set it. */
  kernelLimits?: boolean;
  /** Agent language layer test-only seams (PRIVATE_CHAT_PLANS_ENABLED, PRIVATE_ADHOC_BUYS_ENABLED): when a test sets one (true or false) it
   * replaces the constant, here and in the brain service, so the owner-socket gate of plan_approve can be exercised in either switch state. host.ts never passes them, and nothing at runtime (no
   * env var, file or IPC) can set them. */
  chatPlans?: boolean;
  adhocBuys?: boolean;
  /** L8 test-only seam (PRIVATE_CHAT_EXITS_ENABLED, off): with `chatPlans` and the model-exits seam, the owner's yes on a standing chat exit
   * is taken. host.ts never passes it, and nothing at runtime (no env var, file or IPC) can set it. */
  chatExits?: true;
}): Promise<RunnerDaemonHandle> {
  requireUnixPlatform();
  const instanceId = options.instanceId ?? randomUUID();
  if (!isId(instanceId)) throw new RunnerDaemonError("socket_unavailable");
  const judgment: Readonly<PrivateJudgmentCapabilities> = options.judgment
    ? Object.freeze({ entries: options.judgment.entries === true, execution: options.judgment.execution === true,
      // Agent language layer L3: the readings seam is carried only when a test set it (absent: off, the production bytes of this object).
      ...(options.judgment.readings === true ? { readings: true } : {}),
      // Delivery 3b T10 (D-20261202-08): the model-exits seam likewise (absent: off). It reaches the exit worker's propose() and constructs
      // the position reviewer; nothing that reads or finishes a recorded AI sell depends on it (D-20261202-06).
      ...(options.judgment.modelExits === true ? { modelExits: true } : {}) }) : PRIVATE_JUDGMENT_CAPABILITIES;
  const reviewsOn = privatePositionReviewsOn(judgment);
  // The test-only seam, spread into each service's options only when a test set one (absent in production). Review A F-8: its
  // `judgmentExecution` is the judgment execution switch itself (a seam that disagrees refuses to start, before any store is opened).
  const capabilitySeam = privateDaemonCapabilitySeam(options.capabilities, judgment.execution === true);
  const store = new RunnerStateStore(options);
  const socketPath = path.join(store.directory, SOCKET_FILE);
  if (Buffer.byteLength(socketPath) > 100) {
    store.close();
    throw new RunnerDaemonError("socket_path_too_long");
  }
  const connections = new Set<net.Socket>();
  // A2a: the socket-proof requirement (private-socket-proof.ts); the test seam can only switch it on.
  const proofEnforced = PRIVATE_SOCKET_PROOF_ENFORCED || options.enforceSocketProof === true;
  let closing = false;
  let closePromise: Promise<void> | undefined;
  let privateBrain: PrivateBrainService | undefined;
  let privateRules: PrivateRuleService | undefined;
  let privateIntents: PrivateIntentService | undefined;
  let tradingKeystore: PrivateTradingKeystore | undefined;
  let tradingKeystoreUnavailable = false;
  let tradingBindings: PrivateTradingBindings | undefined;
  let solanaRpcSettings: PrivateSolanaRpcSettings | undefined;
  let decisionOutbox: PrivateDecisionOutbox | undefined;
  let decisionOutboxUnavailable = false;
  let spendLedger: PrivateSpendLedger | undefined;
  let submissionJournal: PrivateSubmissionJournal | undefined;
  let submissionService: PrivateSubmissions | undefined;
  let armingService: PrivateArming | undefined;
  let ownerApprovalStore: PrivateOwnerApprovals | undefined;
  let executionIntents: PrivateExecutionIntents | undefined;
  let executionWorker: PrivateExecutionWorker | undefined;
  let executionStarted = false;
  // M3.6: every assessment of an agent (arming fee probe, signal decision, build re-assessment) goes through one pacer, so a
  // signal is never refused by Balchemy's one-assessment-per-agent-per-5-s window because the arm probe just used it.
  const assessmentPacer = new PrivateAssessmentPacer();
  // 0.13.0 (D-20261205-01 (2)): one research pacer per daemon: per-agent spacing and retry times, and the user's research budget block.
  const researchPacer = new PrivateResearchPacer();
  // S5c exits: wired only when the exits capability is available (the production capabilities since S5). On the exits-off
  // rollback build (false) no position ledger or exit worker is ever constructed and the submission service is built without
  // positions/retain.
  const exitsAvailable = (options.capabilities ?? PRIVATE_EXECUTION_CAPABILITIES).exits === true;
  /** Delivery 3a-2 (T5b): the options of every executing path (arming, DCA adds, the exit re-bind, the live entry facts, the setup guide's
   * approval flag and the authority watermark's approval mode), from the judgment execution seam, with readings.v1 under the execution and
   * readings seams together (a compiler 1.7.0 head). Production (no seam) equals PRIVATE_RULE_LIVE_EXECUTION_OPTIONS
   * (private-typed-rules.ts); with the execution switch off a judgment head is never armed or executed. */
  const liveOptions = privateRuleLiveExecutionOptions(judgment);
  let positionLedger: PrivatePositionLedger | undefined;
  let exitWorker: PrivateExitWorker | undefined;
  /** Delivery 3b T10: constructed only while model exits are on (reviewsOn). */
  let positionReviewer: PrivatePositionReviewer | undefined;
  let exitStarted = false;
  let positionRecovery: PrivatePositionRecovery | undefined;
  // K1b DCA: constructed only when this build declares dca.v1 (PRIVATE_DCA_ENABLED) and exits are available.
  let dcaStore: PrivateDcaStore | undefined;
  let dcaWorker: PrivateDcaWorker | undefined;
  // Agent language layer L7 (D-20261202-16): the one-off buy records and worker, constructed whenever exits are available (their readers are
  // unconditional, D-20261202-06); only taking an approval reads the switches.
  let adhocStore: PrivateAdhocStore | undefined;
  let adhocWorker: PrivateAdhocWorker | undefined;
  // Stage K (D-20261202-02): the daily loss stop's day record, constructed on the first buy-side read of an agent whose limits carry dailyLoss.
  let kernelDayLossStore: PrivateKernelDayLossStore | undefined;
  // P3-2: per-agent owner-config guard shared by arming and every rules/RPC/sizing/limits change. `busy` counts changes in
  // flight; `generation` moves when each starts and ends, so an arm that overlapped any change refuses.
  const configGuards = new Map<string, { busy: number; generation: number }>();
  const configGuard = (agentId: string): { busy: boolean; generation: number } => {
    const entry = configGuards.get(agentId); return { busy: (entry?.busy ?? 0) > 0, generation: entry?.generation ?? 0 };
  };
  const beginConfig = (agentId: string): (() => void) => {
    const entry = configGuards.get(agentId) ?? { busy: 0, generation: 0 }; configGuards.set(agentId, entry);
    entry.busy += 1; entry.generation += 1; let done = false;
    return () => { if (done) return; done = true; entry.busy -= 1; entry.generation += 1; };
  };
  // Bounded per-decision reports (owner decision of 11 Nov 2026). A store that cannot be constructed disables reports only.
  const reportOutbox = (): PrivateDecisionOutbox | undefined => {
    if (!decisionOutbox && !decisionOutboxUnavailable) {
      try {
        decisionOutbox = new PrivateDecisionOutbox({ directory: store.directory, localProfileId: options.ownerId,
          agentIds: store.agentIds() ?? [], assertAvailable: () => {
            if (closing || !store.isAvailable()) throw new Error("private writer unavailable");
          } });
      } catch { decisionOutboxUnavailable = true; }
    }
    return decisionOutbox;
  };
  // Created on first use; the full URL never leaves this store except to the agent's own RPC client.
  const solanaRpc = (): PrivateSolanaRpcSettings => {
    solanaRpcSettings ??= new PrivateSolanaRpcSettings({ directory: store.directory, localProfileId: options.ownerId,
      agentIds: store.agentIds() ?? [], assertAvailable: () => {
        if (closing || !store.isAvailable()) throw new Error("private writer unavailable");
      } });
    return solanaRpcSettings;
  };
  // Owner decision of 17 Nov 2026: users are never asked for an RPC. Balchemy provides two providers; each agent's grant is fetched
  // once its live lease exists, held in memory only and pinned to the runner's own host table (private-balchemy-rpc.ts).
  // A4a (PLAN-A4A §4.1): with PRIVATE_BALCHEMY_RPC_GATEWAY_ENABLED (on since 0.13.0) or the daemon's own test seam, grant version 2 instead:
  // one gateway token per agent (private-balchemy-gateway.ts), the witness (public Solana nodes asked from this computer, one per daemon)
  // and the verified lookup-table and mint cache (memory only, D3). Off, none of these would exist: no v2 grant and no witness egress.
  const gatewaySeam = options.balchemyRpc && "gateway" in options.balchemyRpc ? options.balchemyRpc.gateway : undefined;
  const gatewayMode = PRIVATE_BALCHEMY_RPC_GATEWAY_ENABLED || gatewaySeam !== undefined;
  const balchemyRpcSeam = options.balchemyRpc && "fetchGrant" in options.balchemyRpc ? options.balchemyRpc : undefined;
  const providerAccess = (): PrivateBalchemyRpcAccess => new PrivateBalchemyRpcAccess({ agentIds: store.agentIds() ?? [], readLease: (agentId) => runtimeBridge.activeLease(agentId),
    ...(balchemyRpcSeam?.hosts ? { hosts: balchemyRpcSeam.hosts } : {}), ...(balchemyRpcSeam?.now ? { now: balchemyRpcSeam.now } : {}),
    // Audit L7: each new source URL must answer Solana mainnet-beta's genesis hash before its grant is adopted.
    readGenesisHash: balchemyRpcSeam?.readGenesisHash ?? ((source, signal) => new PrivateSolanaRpc({ endpoint: source.url, headers: source.headers }).getGenesisHash(signal)),
    fetchGrant: balchemyRpcSeam ? balchemyRpcSeam.fetchGrant : (agentId, lease, signal) => new RunnerRpcAccessClient({ frontendOrigin: lease.frontendOrigin, agentId: lease.agentId,
      bindingDigest: lease.bindingDigest, runnerPublicKey: lease.runnerPublicKey, instanceId: lease.instanceId, apiBaseUrl: `${lease.frontendOrigin}/api`,
      signer: (nonce, expected) => {
        const current = runtimeBridge.activeLease(agentId);
        if (!current || current.agentId !== lease.agentId || current.bindingDigest !== lease.bindingDigest || current.epoch !== expected.epoch) {
          throw new Error("lease changed");
        }
        return signRunnerRpcAccessProof({ directory: store.directory, localProfileId: options.ownerId, agentId },
          { instanceId: lease.instanceId, epoch: expected.epoch, nonce });
      } }).grant(lease.epoch, signal) });
  const gatewayRpc = (): { access: PrivateBalchemyGatewayAccess; witness: PrivateSolanaWitnessRpc; verifiedAccounts: PrivateVerifiedAccounts } => {
    const witness = new PrivateSolanaWitnessRpc(gatewaySeam?.witness ?? {});
    const access = new PrivateBalchemyGatewayAccess({ agentIds: store.agentIds() ?? [], readLease: (agentId) => runtimeBridge.activeLease(agentId),
      ...(gatewaySeam?.now ? { now: gatewaySeam.now } : {}), ...(gatewaySeam?.endpoint ? { endpoint: gatewaySeam.endpoint } : {}),
      witnessStatus: () => witness.status(),
      // The gateway is used only after its getGenesisHash matched Solana mainnet-beta (once per run; the grant is held regardless). A4c
      // (D1 = a): this read carries the grant's proof of possession too.
      readGenesisHash: gatewaySeam?.readGenesisHash ?? ((grant, signal) => new PrivateSolanaRpc({ endpoint: grant.endpoint, headers: grant.headers,
        requestHeaders: grant.requestHeaders }).getGenesisHash(signal)),
      // A4c (D1 = a): each grant's request signer, opened after the full identity checks for this agent's live lease only (the test seam
      // included: it never replaces the identity checks).
      openRequestSigner: (agentId, lease, grant) => {
        const current = runtimeBridge.activeLease(agentId);
        if (!current || current.agentId !== lease.agentId || current.bindingDigest !== lease.bindingDigest || current.instanceId !== lease.instanceId
          || current.epoch !== lease.epoch) {
          throw new Error("lease changed");
        }
        return openRunnerRpcGatewayRequestSigner({ directory: store.directory, localProfileId: options.ownerId, agentId },
          { instanceId: lease.instanceId, epoch: lease.epoch, token: grant.token });
      },
      fetchGrant: gatewaySeam?.fetchGrant ?? ((agentId, lease, signal) => new RunnerRpcGatewayAccessClient({ frontendOrigin: lease.frontendOrigin,
        agentId: lease.agentId, bindingDigest: lease.bindingDigest, runnerPublicKey: lease.runnerPublicKey, instanceId: lease.instanceId,
        apiBaseUrl: `${lease.frontendOrigin}/api`, gatewayOrigin: PRIVATE_BALCHEMY_RPC_GATEWAY_ORIGIN,
        signer: (nonce, expected) => {
          const current = runtimeBridge.activeLease(agentId);
          if (!current || current.agentId !== lease.agentId || current.bindingDigest !== lease.bindingDigest || current.epoch !== expected.epoch) {
            throw new Error("lease changed");
          }
          return signRunnerRpcGatewayProof({ directory: store.directory, localProfileId: options.ownerId, agentId },
            { instanceId: lease.instanceId, epoch: expected.epoch, nonce });
        } }).grant(lease.epoch, signal)) });
    return { access, witness, verifiedAccounts: new PrivateVerifiedAccounts() };
  };
  /** The single RPC factory (private-rpc-routing.ts): every read of every reader goes through it, so the class policy applies everywhere.
   * `effectiveRpc` is the RPC an agent executes on (the one place that decides its class); `rpcReader` the reader of a call site's class
   * (private-solana-rpc-sources.ts): `entry` both sources must agree; `exit` one source may prove a positive result when the other is
   * unavailable (version 2: the witness, D5); `display` the first answer (version 2: the witness only). Version 1 only: an owner endpoint
   * is one source; version 2 never reads it (D-20261129-20). */
  const routingAccess = gatewayMode ? { mode: "v2" as const, ...gatewayRpc() } : { mode: "v1" as const, access: providerAccess() };
  /** The grant holder of this daemon: version 1 (two providers) or version 2 (the gateway); never both. */
  const balchemyRpc = routingAccess.access;
  const { effectiveRpc, rpcReader, resendRpc, settlementRpc: routedSettlementRpc, holderShareReader, releaseRpc, entryFactsReader } = privateRpcRouting({ settings: solanaRpc, balchemy: routingAccess });
  /** A2 T5 (D3 F3): every exit-class or sell settlement reader handed out (a sell's proof read) is bound to the proceeds class of that
   * handout; the sell completed from its proof carries exactly that class to the fold (proofClasses, never a per-agent sample).
   * T5b: an exit-class gateway+witness reader (version 2) is bound `witness` (privateProceedsHandoutClass); every other reader keeps
   * the agent's class. */
  const proofClasses = new WeakMap<object, PrivateProceedsClass>();
  const settlementRpc: typeof routedSettlementRpc = (agentId, readClass, direction) => {
    const reader = routedSettlementRpc(agentId, readClass, direction);
    if (reader && (readClass === "exit" || direction === "sell")) proofClasses.set(reader, privateProceedsHandoutClass(reader, proceedsReadClass(agentId)));
    return reader;
  };
  const proofClass = (reader: object): PrivateProceedsClass | undefined => proofClasses.get(reader);
  // Created on first wallet use, always locked: a new instance holds no key until explicit unlock.
  const tradingWallets = (): PrivateTradingKeystore => {
    if (tradingKeystoreUnavailable) throw new Error("trading keystore unavailable");
    if (!tradingKeystore) {
      try {
        tradingKeystore = new PrivateTradingKeystore({ directory: store.directory, localProfileId: options.ownerId,
          agentIds: store.agentIds() ?? [], assertAvailable: () => {
            if (closing || !store.isAvailable()) throw new Error("private writer unavailable");
          }, readPairingWallet: (agentId) => readPairingWallet({ directory: store.directory, localProfileId: options.ownerId, agentId }),
          // The possession signer compares every bind field with the daemon's own adopted identity and current lease.
          readBindingTarget: (agentId) => {
            const lease = runtimeBridge.activeLease(agentId);
            return lease ? Object.freeze({ frontendOrigin: lease.frontendOrigin, agentId: lease.agentId, bindingDigest: lease.bindingDigest,
              runnerPublicKey: lease.runnerPublicKey, instanceId: lease.instanceId, epoch: lease.epoch }) : undefined;
          } });
      } catch { tradingKeystoreUnavailable = true; throw new Error("trading keystore unavailable"); }
    }
    return tradingKeystore;
  };
  // A2a (plan section B, amendments section C): the sealed owner pin and the authority watermark, both purpose-fixed tags of the trading
  // wallet's unlocked key. Created on first use; a read never creates a file (only the owner's proven seal step writes them).
  let ownerPinStore: PrivateOwnerPins | undefined;
  let authoritySealStore: PrivateAuthoritySeals | undefined;
  const pins = (): PrivateOwnerPins => (ownerPinStore ??= new PrivateOwnerPins({ directory: store.directory, localProfileId: options.ownerId,
    agentIds: store.agentIds() ?? [], assertAvailable: () => { if (closing || !store.isAvailable()) throw new Error("private writer unavailable"); },
    keystore: tradingWallets(),
    // The plaintext pairing record is what a seal pins and what identity() compares against; it is never the authority itself.
    readIdentity: (agentId) => readPairingOwnerApprovalIdentity({ directory: store.directory, localProfileId: options.ownerId, agentId }) }));
  const seals = (): PrivateAuthoritySeals => (authoritySealStore ??= new PrivateAuthoritySeals({ directory: store.directory,
    localProfileId: options.ownerId, agentIds: store.agentIds() ?? [],
    assertAvailable: () => { if (closing || !store.isAvailable()) throw new Error("private writer unavailable"); }, keystore: tradingWallets() }));
  // Created on first binding use; status of a never-bound agent creates no file.
  const bindings = (): PrivateTradingBindings => {
    tradingBindings ??= new PrivateTradingBindings({ directory: store.directory, localProfileId: options.ownerId, instanceId,
      agentIds: store.agentIds() ?? [], assertAvailable: () => {
        if (closing || !store.isAvailable()) throw new Error("private writer unavailable");
      }, keystore: tradingWallets(), readLease: (agentId) => runtimeBridge.activeLease(agentId),
      readPairingWallet: (agentId) => readPairingWallet({ directory: store.directory, localProfileId: options.ownerId, agentId }) });
    return tradingBindings;
  };
  // S4 relay, recovery and readback. The keystore signer is reachable only through PrivateSubmissions.submit, whose one
  // caller is the S8b execution worker (armed agents, every choke-point step), and, only while the exits capability is
  // available, PrivateSubmissions.submitExit from the S5c exit worker; recovery relays stored bytes or nothing.
  const readRuntimeState = (agentId: string) => {
    const result = store.control({ version: 1, id: randomUUID(), action: "status", agentId });
    return result.ok ? result.state : undefined;
  };
  // The one spend ledger (owner caps + reservations) of this daemon writer, shared by limits, arming and submissions.
  // A2 T5 (plan section 2.3): the ledger reads the guardrails latch, the held mints and the usage tag through these hooks, inside its own
  // synchronous section. Not gated on the switch: the latch (T4) is not either, so a latch an earlier switched-on build sealed still governs.
  const ledger = (): PrivateSpendLedger => {
    spendLedger ??= new PrivateSpendLedger({ directory: store.directory, localProfileId: options.ownerId, agentIds: store.agentIds() ?? [],
      assertAvailable: () => { if (closing || !store.isAvailable()) throw new Error("private writer unavailable"); },
      guardrails: { read: (agentId) => spendGuardrailsState(agentId), heldMints: (agentId) => heldMints(agentId),
        tag: (agentId, fields) => tradingWallets().authorityTag(agentId, "guardrail_usage", fields),
        verify: (agentId, fields, tag) => tradingWallets().verifyAuthorityTag(agentId, "guardrail_usage", fields, tag) } });
    return spendLedger;
  };
  // S5c: the owner-local position ledger, only while exits are available (never constructed otherwise). A2 T5: every settled exit and every
  // owner-unmanaged buy reaches the guardrail usage first (folded before the position write; it never stops one).
  const positions = (): PrivatePositionLedger | undefined => {
    if (!exitsAvailable) return undefined;
    positionLedger ??= new PrivatePositionLedger({ directory: store.directory, localProfileId: options.ownerId, agentIds: store.agentIds() ?? [],
      assertAvailable: () => { if (closing || !store.isAvailable()) throw new Error("private writer unavailable"); },
      onSettled: (agentId, event) => usageSettled(agentId, event) });
    return positionLedger;
  };
  const submissions = (): PrivateSubmissions => {
    if (!submissionService) {
      const assertAvailable = (): void => { if (closing || !store.isAvailable()) throw new Error("private writer unavailable"); };
      const agentIds = store.agentIds() ?? [];
      spendLedger = ledger();
      submissionJournal ??= new PrivateSubmissionJournal({ directory: store.directory, localProfileId: options.ownerId, agentIds, assertAvailable });
      const exitPositions = positions();
      submissionService = new PrivateSubmissions({ directory: store.directory, localProfileId: options.ownerId, instanceId, agentIds,
        readLease: (agentId) => runtimeBridge.activeLease(agentId), ledger: spendLedger, journal: submissionJournal,
        readRuntime: readRuntimeState, readFacts: (agentId) => executionFacts(agentId),
        keystore: { sign: (agentId, message) => tradingWallets().sign(agentId, message) },
        // The resend check of a buy (closes its relay once the blockhash is past): with two sources, both and the LOWER height. A4a F2:
        // in version 2 a sell's is exit-class (the attempt's direction; version 1 ignores it).
        readRpc: (agentId, direction) => resendRpc(agentId, direction),
        // Owner decision 26: the owner close-out's expiry proof reads the agent's own RPC with or without the exits capability.
        readCloseRpc: (agentId) => rpcReader(agentId, "exit"),
        // S5c settlement only while exits are available; otherwise these keys are absent and the buy path is unchanged. A4a F2/F8: in
        // version 2 a sell attempt's reads without a named class are exit-class (the attempt's direction; version 1 ignores it).
        ...(exitPositions ? { positions: exitPositions, readSettlementRpc: (agentId: string, readClass?: "entry" | "exit", direction?: "buy" | "sell") =>
          settlementRpc(agentId, readClass, direction),
          // A4a C1 (version 2 only; undefined otherwise): the buy proofs that may free a buy's wallet lock on the witness run alone.
          readReleaseRpc: (agentId: string) => releaseRpc(agentId), proofClass }
          : {}), ...capabilitySeam });
    }
    return submissionService;
  };
  // S8b: the one execution intent store. Final audit S3: an intent whose completed buy has not opened its position yet is kept from
  // eviction (it is that position's only plan provenance); without the exits capability there is no position ledger and eviction is
  // unchanged. A throw (the journal unavailable) retains.
  const intentStore = (): PrivateExecutionIntents => {
    executionIntents ??= new PrivateExecutionIntents({ directory: store.directory, localProfileId: options.ownerId, agentIds: store.agentIds() ?? [],
      assertAvailable: () => { if (closing || !store.isAvailable()) throw new Error("private writer unavailable"); },
      retain: (agentId) => {
        const ledgerPositions = positions();
        if (!ledgerPositions) return () => false;
        submissions(); if (!submissionJournal) throw new Error("journal unavailable");
        const awaiting = new Set(submissionJournal.list(agentId).filter((item) => privateBuyAwaitingPosition(item, ledgerPositions, options.ownerId, agentId))
          .map((item) => item.attemptKey));
        return (intent) => intent.attemptKey !== null && awaiting.has(intent.attemptKey);
      } });
    return executionIntents;
  };
  // K4: the agent's launchpad signal sources (catalog cache and the stored runner-signed subscription).
  let launchpadStore: PrivateLaunchpads | undefined;
  const launchpads = (): PrivateLaunchpads => (launchpadStore ??= new PrivateLaunchpads({ directory: store.directory, localProfileId: options.ownerId,
    instanceId, agentIds: store.agentIds() ?? [], readLease: (agentId) => runtimeBridge.activeLease(agentId),
    assertAvailable: () => { if (closing || !store.isAvailable()) throw new Error("private writer unavailable"); } }));
  /** K4 execution provenance of a launchpad signal (subscribed at its revision under its binding, live in a fresh catalog). */
  const launchpadAdmitted = (agentId: string, receipt: { frontendOrigin: string; bindingDigest: string;
    signal: { platform: string; sourceId: string; sourceRevision: number } }): boolean => {
    try { return launchpads().admitted(agentId, receipt.frontendOrigin, { platform: receipt.signal.platform, sourceId: receipt.signal.sourceId,
      sourceRevision: receipt.signal.sourceRevision, bindingDigest: receipt.bindingDigest }); } catch { return false; }
  };
  /** K1b typed rules at the build choke point (never for exits): never-buy lists, the token age (decided again at each check), per-token
   * buys in the current holding and the rolling 24-hour trade count, from the confirmed revision the plan names; and a launchpad signal's
   * provenance. */
  const checkEntry = (agentId: string, job: PrivateSignalJob, facts: { symbol: string | null; creator?: PrivateEntryCreatorFact;
    curve?: readonly PrivateEntryFactRecord[]; research?: readonly (PrivateResearchTokenFacts | undefined)[] }): string | null => {
    if (job.receipt.signal.platform === "launchpad" && !launchpadAdmitted(agentId, job.receipt)) return "launchpad_unavailable";
    const plan = job.result?.plan;
    const { head, revision } = rules().readConfirmedRevision(agentId, "solana");
    if (!plan || !revision || head.revisionId !== plan.rule?.revisionId || revision.revisionId !== head.revisionId) return "rules_changed";
    const typed = revision.rules;
    if (!privateBuildEntryRulesApply(typed)) return null;
    submissions(); if (!submissionJournal) throw new Error("journal unavailable");
    const attempts = submissionJournal.list(agentId);
    const ledgerPositions = positions();
    const mint = plan.asset.assetId;
    // The symbol the decision's own bound reports carry (entrySymbol); unknown refuses rule_fact_unknown:symbol. The creator is the
    // pump.fun curve's, read on chain once per build (entryCreator) and accepted at each check only while privateEntryCreator accepts it
    // (a wallet, fresh); otherwise a creator list refuses rule_fact_unknown:creator. The token age is counted from the receipt's signal
    // at this check (an allow-listed launchpad only; otherwise an age rule refuses rule_fact_unknown:token_age). Data phase 0b: the curve
    // progress is read on chain at the build (entryCurve; once more before the second check only when that read went stale) and decided
    // at each check while fresh (30 s); otherwise a curve rule refuses rule_fact_unknown:bonding_curve. The execution worker reads it once
    // more after the build for its last-moment decision. Data phase 0c (audit finding 4): the decision's own bound reports' token facts
    // (entryResearch, read once per build) decide the creator as at the prefilter (the launch signer first, the curve creator its
    // cross-check) and a non-launchpad token age; absent facts leave both to the rules above.
    const nowMs = Date.now();
    const { platform, sourceId, observedAt } = job.receipt.signal;
    return privateBuildEntryRefusal(typed, { mint, symbol: facts.symbol, creator: privateResearchEntryCreator(facts.research, facts.creator, nowMs),
      signal: { platform, sourceId, observedAt }, positions: ledgerPositions ? ledgerPositions.positions(agentId) : null, attempts,
      evictedRecentAt: submissionJournal.evictedRecentAt(agentId), ...(facts.curve ? { curve: facts.curve } : {}),
      ...(facts.research ? { research: facts.research } : {}), nowMs });
  };
  /** Follow-up L1: the token age once more just before the one signature of a signal buy (the execution worker's last-moment callback;
   * never exits, sells or DCA adds): the confirmed revision the plan names, the receipt's signal, the worker's clock. One rules read.
   * Data phase 0c: `research` is the token facts the build read (the validated build's entryResearch; the launch time never changes). */
  const checkEntryAge = (agentId: string, job: PrivateSignalJob, nowMs: number, research?: readonly (PrivateResearchTokenFacts | undefined)[]): string | null =>
    privateSignEntryAgeRefusal(rules().readConfirmedRevision(agentId, "solana"), job.result?.plan?.rule?.revisionId, job.receipt.signal, nowMs, research);
  /** Audit F1 of phase 0b: the bonding curve once more in the same last-moment callback, on the worker's own read made after the build
   * (entryCurve, the readEntryCurve hook): the confirmed revision the plan names, the worker's clock. One rules read. */
  const checkEntryCurve = (agentId: string, job: PrivateSignalJob, curve: readonly PrivateEntryFactRecord[] | undefined, nowMs: number): string | null =>
    privateSignEntryCurveRefusal(rules().readConfirmedRevision(agentId, "solana"), job.result?.plan?.rule?.revisionId, curve, nowMs);
  // The owner's max positions at a time: the mints held or being bought. Unknown (no position ledger, no watermark yet, a held journal)
  // refuses every new buy.
  const heldMints = (agentId: string): ReadonlySet<string> | null => {
    const ledgerPositions = positions();
    if (!ledgerPositions) return null;
    const managed = ledgerPositions.managedFrom(agentId);
    if (!managed) return null;
    submissions(); if (!submissionJournal) throw new Error("journal unavailable");
    const outside = new Set([...ledgerPositions.evicted(agentId), ...managed.preEnable, ...(managed.ownerUnmanaged ?? []).map((item) => item.reservationId)]);
    return privateHeldMints(ledgerPositions.positions(agentId), submissionJournal.list(agentId), outside);
  };
  // Stage K kernel limits (D-20261128-06, D-20261202-01, D-20261202-02): outside guardrails mode only (one agent's buys are never under both).
  const kernelDays = (): PrivateKernelDayLossStore => {
    kernelDayLossStore ??= new PrivateKernelDayLossStore({ directory: store.directory, localProfileId: options.ownerId, agentIds: store.agentIds() ?? [],
      assertAvailable: () => { if (closing || !store.isAvailable()) throw new Error("private writer unavailable"); } });
    return kernelDayLossStore;
  };
  /** The kernel decisions' sources (private-kernel-limits.ts privateKernelReadersOf, which the DCA end-to-end spec wires over the same
   * stores); the day is folded on the buy side only, never by an exit. */
  const kernelSources: PrivateKernelSources = {
    limits: (agentId, nowMs) => ledger().status(agentId, nowMs).limits,
    positions: () => positions(),
    attempts: (agentId) => { submissions(); if (!submissionJournal) throw new Error("journal unavailable"); return submissionJournal.list(agentId); },
    days: () => kernelDays(),
  };
  const kernelReaders = (agentId: string, nowMs: number): PrivateKernelReaders => privateKernelReadersOf(kernelSources, agentId, nowMs);
  /** The kernel entry check of one new buy (the shared entry gate and the sign-time callback), only while the entry state is legacy
   * (D-20261202-01: guardrails mode applies its own limits; a refused state is refused by the gate). A throw is state_unavailable to the caller. */
  const kernelEntry = (agentId: string, amountLamports: bigint, nowMs: number): string | null => {
    if (entryGuardrails(agentId).mode !== "legacy") return null;
    return privateKernelEntryRefusal(kernelReaders(agentId, nowMs), amountLamports);
  };
  /** The brain's hold before any model call (plan 12.2); exits never read it. An entry state that cannot be read holds admission_unavailable. */
  const kernelHold = (agentId: string): "daily_loss_stop" | "admission_unavailable" | null => {
    let mode: PrivateGuardrailsEntryState["mode"];
    try { mode = entryGuardrails(agentId).mode; } catch { return "admission_unavailable"; }
    return mode === "legacy" ? privateKernelHold(kernelReaders(agentId, Date.now())) : null;
  };
  // Owner decision of 21 Nov 2026: the max positions limit applies only when the owner's rules state one. Read from the confirmed head,
  // and only for the revision a plan is bound to (any other revision is unknown and refuses).
  const statedMaxPositions = (agentId: string, ruleRevisionId: string): PrivateMaxPositions | null => {
    const { head, revision } = rules().readConfirmedRevision(agentId, "solana");
    if (head.state !== "compiled" || !revision || revision.revisionId !== head.revisionId || revision.revisionId !== ruleRevisionId) return null;
    return privateStatedMaxPositions(revision);
  };
  // Read only when the confirmed rules list never-buy symbols (the brain's working set is not opened otherwise).
  const entrySymbol = async (agentId: string, job: PrivateSignalJob, signal?: AbortSignal): Promise<string | null> => {
    const plan = job.result?.plan;
    const { revision } = rules().readConfirmedRevision(agentId, "solana");
    if (!plan || !revision?.rules.avoid?.symbols.length) return null;
    return brain().entrySymbol(agentId, plan.asset.refId, plan.evidence, signal);
  };
  // Data phase 0c: the bound reports' token facts, read only when the confirmed rules want them (a creator list, a non-launchpad age or
  // holder count: privateResearchTokenFactsWanted) and the runner sends the flag at all (the brain decides; otherwise nothing is read).
  const entryResearch = async (agentId: string, job: PrivateSignalJob, signal?: AbortSignal): Promise<readonly (PrivateResearchTokenFacts | undefined)[] | undefined> => {
    const plan = job.result?.plan;
    const { revision } = rules().readConfirmedRevision(agentId, "solana");
    if (!plan || !revision || !privateResearchTokenFactsWanted(revision.rules, job.receipt.signal)) return undefined;
    return brain().entryResearch(agentId, plan.asset.refId, plan.evidence, signal);
  };
  // Data phase 0a: read only when the confirmed rules list never-buy creators (one entry-class read of the curve, each source apart).
  const entryCreator = async (agentId: string, job: PrivateSignalJob, signal?: AbortSignal): Promise<PrivateEntryCreatorFact | undefined> => {
    const plan = job.result?.plan;
    const { revision } = rules().readConfirmedRevision(agentId, "solana");
    if (!plan || !revision?.rules.avoid?.creators.length) return undefined;
    return readPrivateEntryCreator(entryFactsReader(agentId), revision.rules, plan.asset.assetId, signal);
  };
  // Data phase 0b: read only when the confirmed rules carry a bonding curve filter (the same entry-class reader as the creator).
  const entryCurve = async (agentId: string, job: PrivateSignalJob, signal?: AbortSignal): Promise<readonly PrivateEntryFactRecord[] | undefined> => {
    const plan = job.result?.plan;
    const { revision } = rules().readConfirmedRevision(agentId, "solana");
    if (!plan || !revision) return undefined;
    return readPrivateEntryCurve(entryFactsReader(agentId), revision.rules, plan.asset.assetId, signal);
  };
  let spendCapProposalStore: PrivateSpendCapProposals | undefined;
  const spendCapProposals = (): PrivateSpendCapProposals => (spendCapProposalStore ??= new PrivateSpendCapProposals(store.agentIds() ?? []));
  // S6 moment 3: the owner's wallet approval of this computer, verified locally against the pinned pairing record. A2a (plan section
  // B4): the identity every verify, accept and cover uses is the sealed owner pin's (a missing or broken pin, or a locked wallet, fails
  // closed); the plaintext pairing record is only compared against it.
  const ownerApprovals = (): PrivateOwnerApprovals => (ownerApprovalStore ??= new PrivateOwnerApprovals({ directory: store.directory,
    localProfileId: options.ownerId, agentIds: store.agentIds() ?? [],
    assertAvailable: () => { if (closing || !store.isAvailable()) throw new Error("private writer unavailable"); },
    readIdentity: (agentId) => pins().identity(agentId),
    transport: privateOwnerApprovalTransport({ directory: store.directory, localProfileId: options.ownerId, instanceId,
      readLease: (agentId) => runtimeBridge.activeLease(agentId) }) }));
  // A2 guardrails (plan A2 sections 2.1-2.2, 2.7; T4). Shipped off (PRIVATE_GUARDRAILS_ENABLED); only the test seam switches it on. Off, the
  // store is still read (never written) by the watermark, so a latch sealed by an earlier switched-on build never falls back to legacy.
  const guardrailsEnabled = PRIVATE_GUARDRAILS_ENABLED || options.guardrails !== undefined;
  let guardrailsStore: PrivateGuardrails | undefined;
  /** The agent's ACTIVE trading-wallet binding as the guardrails fields name it (undefined: none). */
  const activeBinding = (agentId: string): { walletBindingId: string; tradingWalletAddress: string } | undefined => {
    const record = bindings().record(agentId);
    return record && record.state === "active" && record.binding.status === "active"
      ? { walletBindingId: record.binding.walletBindingId, tradingWalletAddress: record.binding.walletAddress } : undefined;
  };
  const guardrails = (): PrivateGuardrails => (guardrailsStore ??= new PrivateGuardrails({ directory: store.directory, localProfileId: options.ownerId,
    agentIds: store.agentIds() ?? [], assertAvailable: () => { if (closing || !store.isAvailable()) throw new Error("private writer unavailable"); },
    // The sealed owner pin (A2a): every record is verified against the pinned owner wallet only.
    readIdentity: (agentId) => pins().identity(agentId), readBinding: activeBinding,
    ...(guardrailsEnabled ? { transport: options.guardrails?.transport ?? privateGuardrailsTransport({ directory: store.directory, localProfileId: options.ownerId,
      instanceId, readLease: (agentId) => runtimeBridge.activeLease(agentId) }) } : {}),
    ...(options.guardrails?.monotonicNow ? { monotonicNow: options.guardrails.monotonicNow } : {}),
    ...(options.guardrails?.sleep ? { sleep: options.guardrails.sleep } : {}) }));
  /** This daemon run's recovery read per agent (memory only, like the armed state): `none` (Balchemy holds no guardrails record: legacy),
   * `found` (a verified record, stored) or `unavailable` (no answer, or evidence that does not verify). */
  const guardrailsCheck = new Map<string, "none" | "found" | "unavailable">();
  /** A2 security G1 item 3 (display only, never a gate): why the last `unavailable` recovery read did not count. Read only while
   * guardrailsCheck is `unavailable` (guardrailsServerCheck), so a later `found` or `none` never leaves a stale note. */
  const guardrailsCheckMiss = new Map<string, PrivateGuardrailsServerCheck>();
  /** The note the arm card, the seal result and an entries resume show (switched on only): undefined when this run's check counted. */
  const guardrailsServerCheck = (agentId: string): PrivateGuardrailsServerCheck | undefined =>
    guardrailsEnabled && guardrailsCheck.get(agentId) === "unavailable" ? guardrailsCheckMiss.get(agentId) ?? "unanswered" : undefined;
  /** A2 D2 F3 (plan section 2.7, M9): the guardrails challenges this daemon run opened through the socket gate, per agent (memory only, the
   * newest GATED_CHALLENGES_MAX). Only their approval is sealed by a poll; any other approved challenge is stored and waits for the seal card. */
  const gatedChallenges = new Map<string, string[]>();
  const GATED_CHALLENGES_MAX = 8;
  /** A2 mode (plan section 2.2), never throws: the seal records a latch, a guardrails record (or an unreadable guardrails file) exists, or this
   * run's recovery read found one. Decides only which channel applies and that first_enable covers nothing; entries are decided by the
   * watermark (`verifyAuthority`), which checks every tag and signature. */
  const guardrailsMode = (agentId: string): boolean => {
    try { if (seals().latchRecorded(agentId)) return true; } catch { /* Not a latch hint; the watermark decides entries. */ }
    try { if (guardrails().current(agentId) !== undefined) return true; } catch { return true; }
    return guardrailsCheck.get(agentId) === "found";
  };
  // A2 T5 (plan section 2.3): the guardrail usage of the spend ledger.
  /** The sealed latch as the ledger applies it: the record (binding, version, signed bankroll) and its effective limits. */
  const usageLatch = (sealed: PrivateGuardrailsSealed): PrivateUsageLatch => ({ walletBindingId: sealed.walletBindingId, version: sealed.version,
    signedBankroll: structuredClone(sealed.signed.bankroll), effective: privateGuardrailsEffective(sealed) });
  /** What a reservation applies (read inside its synchronous section). A seal that records a latch is the authority: verified, it is the
   * latch; unverifiable, every guarded buy refuses. A stored record not sealed yet (or an unreadable guardrails file) is unsealed; switched on,
   * a legacy agent whose recovery read has not answered waits. Never throws. */
  const spendGuardrailsState = (agentId: string): PrivateSpendGuardrailsState => {
    let latched: boolean;
    try { latched = seals().latchRecorded(agentId); } catch { return { mode: "unsealed" }; }
    if (latched) {
      try {
        const sealed = seals().sealedGuardrails(agentId);
        // The owner's local tightening reaches the seal through an awaited re-seal: the stored record's values apply at once (the tighter of
        // the two); a missing or unverifiable record under a latch holds the buy.
        const current = guardrails().current(agentId);
        if (!sealed || !current) return { mode: "unsealed" };
        const latch = usageLatch(sealed);
        return { mode: "latched", latch: { ...latch, effective: privateGuardrailsTighter(latch.effective, privateGuardrailsEffective(current)) } };
      } catch { return { mode: "unsealed" }; }
    }
    try { if (guardrails().current(agentId) !== undefined) return { mode: "unsealed" }; } catch { return { mode: "unsealed" }; }
    if (guardrailsEnabled && guardrailsCheck.get(agentId) !== "none") return { mode: "check_unavailable" };
    return { mode: "legacy" };
  };
  /** A2 T6 (plan sections 2.4, 2.6): the one reader of the guardrails an entry applies (signal builds, DCA adds and their shared gates):
   * exactly the latch the reservation applies (spendGuardrailsState), so the effective amount and the limits never disagree with it. */
  const entryGuardrails = (agentId: string): PrivateGuardrailsEntryState => {
    const state = spendGuardrailsState(agentId);
    if (state.mode === "latched") {
      // The signed daily of the same sealed record (Balchemy's DCA gate reads the signed value, never the local tightening).
      let signedDaily: RunnerGuardrailsLimits["daily"] | undefined;
      try {
        const sealed = seals().sealedGuardrails(agentId);
        if (sealed && sealed.version === state.latch.version) signedDaily = structuredClone(sealed.signed.daily);
      } catch { signedDaily = undefined; }
      if (!signedDaily) return { mode: "refused", code: "guardrails_unsealed" };
      return { mode: "guardrails", guardrails: { version: state.latch.version, limits: structuredClone(state.latch.effective), signedDaily } };
    }
    if (state.mode === "unsealed") return { mode: "refused", code: "guardrails_unsealed" };
    if (state.mode === "check_unavailable") return { mode: "refused", code: "guardrails_check_unavailable" };
    return { mode: "legacy" };
  };
  /** A2 T6 (plan sections 2.4-2.5, M8): the stop-loss guardrail of the SEALED latch only (the owner's local tightening reaches it through
   * the awaited re-seal; an untagged edit of the guardrails file never does), with the stop-loss source of `ruleRevisionId` when it is the
   * confirmed head (otherwise unknown: the tighter value applies). Never throws: null (legacy, no latch, an unreadable or unverifiable seal,
   * a locked wallet) leaves every exit on its snapshot. */
  const guardrailStop = (agentId: string, ruleRevisionId: string | null): PrivateGuardrailStop | null => {
    let maxStopLossBps: number | null = null;
    // Unknown (a throw before the read) counts as recorded, so stopMark still reads the seal on disk.
    let latchRecorded = true;
    try {
      latchRecorded = seals().latchRecorded(agentId);
      if (latchRecorded) {
        const sealed = seals().sealedGuardrails(agentId);
        if (sealed) maxStopLossBps = privateGuardrailsEffective(sealed).maxStopLossBps;
      }
    } catch { maxStopLossBps = null; }
    // Re-verify D2 N2: a seal that stops verifying (removed, put back older, unreadable, a locked wallet) keeps the stop of the newest latch
    // verified or written on every exit (F2: also across a restart, through the persisted mark). A2 security G1: with the mark absent or
    // broken, the stop of the seal on disk whose tag verifies (stopMark): an older v2 seal put back then gives its older stop, and a removed
    // or v1 seal none (each position keeps its own stop-loss; new buys are held either way).
    if (maxStopLossBps === null) { try { maxStopLossBps = seals().stopMark(agentId, { latchRecorded }); } catch { maxStopLossBps = null; } }
    if (maxStopLossBps === null) return null;
    let source: PrivateStopLossSource | null = null;
    if (ruleRevisionId !== null) {
      try {
        const { head, revision } = rules().readConfirmedRevision(agentId, "solana");
        if (revision && head.revisionId === ruleRevisionId && revision.revisionId === ruleRevisionId) source = privateStopLossSource(revision);
      } catch { source = null; }
    }
    return { maxStopLossBps, source };
  };
  /** A2 D2 F1: what the owner socket's `tighten` is classified against: the tag-verified SEALED latch once a seal records one (a seal that
   * cannot be verified now throws, and the gate counts that as raising), else the stored record (before any latch nothing of it reaches an
   * exit, a buy or a seal without the owner's seal card). Throws when it cannot be read. */
  const tightenBaseline = (agentId: string): PrivateGuardrailsSealed | null | undefined =>
    seals().latchRecorded(agentId) ? seals().sealedGuardrails(agentId) : guardrails().current(agentId);
  /** A2 D2 F1: the `effective` limits of the guardrails status (the baseline of the owner's next change and of the stop-loss sell list):
   * the SEALED latch's effective values while a latch verifies (an untagged edit of the guardrails file is never shown as in force); the
   * stored record's otherwise (no latch yet, or a seal that cannot be verified now, such as a locked wallet: as before). Null without a
   * readable record (as before). Never throws. */
  const guardrailsStatusEffective = (agentId: string, current: PrivateGuardrailsSealed | null | undefined): RunnerGuardrailsLimits | null => {
    if (!current) return null;
    try {
      if (seals().latchRecorded(agentId)) {
        const sealed = seals().sealedGuardrails(agentId);
        if (sealed) return privateGuardrailsEffective(sealed);
      }
    } catch { /* Not verifiable now: the stored record's values, as before. */ }
    return privateGuardrailsEffective(current);
  };
  /** Every open position and pending buy (a buy attempt that opened no position and is not settled without one), for a seed or rebuild.
   * Throws when the journal cannot be read. */
  const usageHoldings = (agentId: string): PrivateSpendUsageHoldings => {
    const ledgerPositions = positions();
    const list = ledgerPositions ? ledgerPositions.positions(agentId) : [];
    submissions();
    const attempts = submissionJournal?.list(agentId);
    if (!attempts) throw new Error("journal unavailable");
    const managed = ledgerPositions ? ledgerPositions.managedFrom(agentId) : null;
    const outside = new Set([...(ledgerPositions ? ledgerPositions.evicted(agentId) : []), ...(managed?.preEnable ?? []),
      ...(managed?.ownerUnmanaged ?? []).map((item) => item.reservationId)]);
    const opened = new Set(list.map((item) => item.entry.reservationId));
    return { positions: list.filter((item) => item.state !== "closed").map((item) => ({ reservationId: item.entry.reservationId, mint: item.tokenMint,
      costLamports: BigInt(item.costLamports), originalUnits: BigInt(item.originalUnits), remainingUnits: BigInt(item.remainingUnits), exits: item.exits.length })),
      // D3 F2: each pending buy carries its journaled gross amount (its cost when the reservation is gone). Re-verify D3 N3: a completed buy
      // with an observed copy never opens a position (T0 (8) item 4 realizes it), so a seed, which starts realized at 0, does not count it.
      buys: attempts.flatMap((item) => {
        const swap = item.swap;
        if (swap.direction !== "buy" || opened.has(item.reservationId) || outside.has(item.reservationId)
          || item.state === "failed_onchain" || item.state === "expired_not_landed" || item.state === "closed_by_owner"
          || (item.state === "completed" && item.observedSignature !== null)) return [];
        return [{ reservationId: item.reservationId, mint: swap.outputMint, amountLamports: BigInt(swap.grossInLamports) }];
      }) };
  };
  /** D3 F4: the reservations whose spend is still on its way to a position: a buy attempt that is not terminal, or a completed buy whose
   * position has not opened yet (privateBuyAwaitingPosition). settle_unaccounted refuses them and the status list leaves them out. Throws
   * when the journal cannot be read. */
  const usageInFlight = (agentId: string): Set<string> => {
    const ledgerPositions = positions();
    submissions();
    const attempts = submissionJournal?.list(agentId);
    if (!attempts) throw new Error("journal unavailable");
    return new Set(attempts.filter((item) => item.swap.direction === "buy" && (!isPrivateSubmissionTerminal(item.state)
      || (ledgerPositions !== undefined && privateBuyAwaitingPosition(item, ledgerPositions, options.ownerId, agentId)))).map((item) => item.reservationId));
  };
  /** The proceeds class of the read an exit is proven on (T0 (3)): `owner` only for an owner-configured endpoint while no Balchemy grant is
   * held for the agent (version 2 reads an exit through the gateway and witness while a grant is held). Never throws. */
  const proceedsReadClass = (agentId: string): PrivateProceedsClass => {
    try { return privateProceedsReadClass(effectiveRpc(agentId).endpoint?.class ?? null, Boolean(balchemyRpc.grant(agentId))); }
    catch { return "none"; }
  };
  /** The position ledger's settled events: a fold of the exit (inside its commit, before its write), or an owner-unmanaged buy realized
   * (after its write, D3 F5). Proceeds count only when the class is `owner` now AND the reader that proved this exit was bound `owner` at
   * its handout (D3 F3: the event's proofClass; none known counts 0). T5b: or when that reader was bound `witness` (the gateway+witness
   * exit reader: the witness verified the finalized transaction), whatever the class now. */
  const usageSettled = (agentId: string, event: PrivatePositionSettledEvent): void => {
    if (event.kind === "unmanaged") { ledger().realizeUnpositioned(agentId, event.reservationId, Date.now()); return; }
    const proceedsClass = privateProceedsEventClass(proceedsReadClass(agentId), event.proofClass, event.exit.proceedsLamports !== null);
    ledger().foldExit(agentId, { reservationId: event.position.entry.reservationId, exitIndex: event.exitIndex,
      originalUnits: BigInt(event.position.originalUnits), remainingUnits: BigInt(event.position.remainingUnits),
      proceedsLamports: event.exit.proceedsLamports === null ? null : BigInt(event.exit.proceedsLamports), proceedsClass }, Date.now());
  };
  /** The first latch's block, written right BEFORE the seal that installs a first guardrails record (only when no latch is sealed yet: a
   * latched agent whose block is missing is never re-seeded, the owner's rebuild_usage is the repair). Throws when it cannot be written. */
  const seedGuardrailUsage = (agentId: string, next: PrivateGuardrailsSealed): void => {
    let sealed: PrivateGuardrailsSealed | null = null;
    try { sealed = seals().latchRecorded(agentId) ? seals().sealedGuardrails(agentId) : null; }
    catch {
      // Re-verify D2 N2: a latch this run already verified or wrote (now put back older, or no longer verifying) is not a first latch: nothing
      // is counted again (an existing block is kept; a missing one waits for rebuild_usage), so the owner's seal step can still re-seal.
      let seen = false;
      try { seen = seals().latchSeen(agentId); } catch { seen = false; }
      if (seen) return;
      throw new Error("latch unreadable");
    }
    if (sealed) return;
    ledger().seedUsage(agentId, usageLatch(next), usageHoldings(agentId), Date.now());
  };
  // K2 one-visit setup: only when the host (or a test) enables it. Both workers read only through the lazy stores above.
  const setupSeam = options.setup && "ceilingTransport" in options.setup ? options.setup : undefined;
  const ceilingWorker = options.setup ? new PrivateCeilingWorker({ agentIds: store.agentIds() ?? [],
    // A2a: the sealed owner pin (no pin yet or a locked wallet reads as not ready).
    readIdentity: (agentId) => pins().identity(agentId),
    // A2 (plan section 2.2): an agent in guardrails mode never opens a first_enable challenge (no binding reads as not ready).
    readBinding: (agentId) => guardrailsMode(agentId) ? undefined : bindings().record(agentId), approvals: ownerApprovals,
    transport: setupSeam?.ceilingTransport ?? privateCeilingReadTransport({ directory: store.directory, localProfileId: options.ownerId, instanceId,
      readLease: (agentId) => runtimeBridge.activeLease(agentId) }),
    ...(setupSeam?.now ? { now: setupSeam.now } : {}), ...(setupSeam?.monotonicNow ? { monotonicNow: setupSeam.monotonicNow } : {}) }) : undefined;
  const autoBind = options.setup ? new PrivateAutoBind({ agentIds: store.agentIds() ?? [],
    readPaired: (agentId) => readPairingAdoption({ directory: store.directory, localProfileId: options.ownerId, agentId }) !== undefined,
    readWallet: (agentId) => tradingWallets().status(agentId), readBinding: (agentId) => bindings().status(agentId),
    readLease: (agentId) => runtimeBridge.activeLease(agentId),
    bind: (agentId, signal) => bindings().bind(agentId, signal),
    onBound: (agentId) => ceilingWorker?.opened(agentId),
    ...(setupSeam?.monotonicNow ? { monotonicNow: setupSeam.monotonicNow } : {}) }) : undefined;
  // S8a arming (CLI-only; the server and the web never reach this channel) and the owner's spend limits.
  const arming = (): PrivateArming => {
    armingService ??= new PrivateArming({ localProfileId: options.ownerId, instanceId, agentIds: store.agentIds() ?? [], ...capabilitySeam,
      liveExecutionOptions: liveOptions,
      // D-20261204-03 (option B): the daemon's chat plan and one-off buy seams, when a test sets them (production: the constants).
      ...(options.chatPlans !== undefined || options.adhocBuys !== undefined ? { adhocApprovalHeads: (options.chatPlans ?? PRIVATE_CHAT_PLANS_ENABLED)
        && (options.adhocBuys ?? PRIVATE_ADHOC_BUYS_ENABLED) } : {}),
      readState: readRuntimeState,
      readPaired: (agentId) => readPairingAdoption({ directory: store.directory, localProfileId: options.ownerId, agentId }) !== undefined,
      readLease: (agentId) => runtimeBridge.activeLease(agentId),
      readWallet: (agentId) => tradingWallets().status(agentId),
      readBinding: (agentId) => bindings().record(agentId),
      readRpc: (agentId) => effectiveRpc(agentId),
      readRules: (agentId) => rules().readConfirmedRevision(agentId, "solana"),
      readSizing: (agentId, signal) => readSizingPolicy(agentId, signal),
      ledger: ledger(),
      // S4: one read-only balance read at `confirmed`, to fix a percentage cap at confirmation (two sources must agree on the lamports)
      // or to show the balance (the first source that answers).
      readBalance: async (agentId, walletAddress, signal, purpose) => {
        const rpc = rpcReader(agentId, purpose === "display" ? "display" : "entry");
        if (!rpc) throw new Error("rpc unavailable");
        const account = await rpc.getAccountInfo(walletAddress, { commitment: "confirmed" }, signal);
        return account ? account.lamports : 0n;
      },
      readProposal: (agentId, proposalId, nowMs) => spendCapProposals().get(agentId, proposalId, nowMs),
      readSubmissions: (agentId) => {
        submissions();
        const attempts = submissionJournal?.list(agentId);
        if (!attempts) throw new Error("journal unavailable");
        // A4a C1 (version 2 under D5): an unrelayed buy the witness alone released no longer names the arming refusal.
        return privateArmingSubmissionCounts(attempts, { releasedUnrelayedFree: routingAccess.mode === "v2" && PRIVATE_EXIT_WITNESS_DECIDES });
      },
      // Phase 1 exits-only arming: the internal entries hold/release (never a wire control) and an immediate ensure-disarm.
      holdEntries: (agentId) => store.holdEntries(agentId),
      releaseEntries: (agentId, expectedVersion) => store.releaseEntries(agentId, expectedVersion),
      disarm: (agentId) => privateDisarmForOwnerChange(agentId, readRuntimeState, applyControl),
      // Reported at once; held: a reconcile pass now runs the releases that need the armed exit gate (F2, SF R10).
      onExitsOnly: (agentId, phase) => { runtimeBridge.nudge(agentId); if (phase === "held") protectionPass(); },
      // Owner `entries_resume`: the settings-change hold this daemon run placed (its hold version), so an owner resume never lifts it;
      // the released state is reported with the next heartbeat at once.
      readChangeHold: (agentId) => changeHolds.heldVersion(agentId),
      onEntriesResumed: (agentId) => { runtimeBridge.nudge(agentId); },
      // The display-only fee probe never waits long behind another assessment: the precheck answer has a 25 s deadline.
      assessFee: (agentId, request, signal, timeoutMs) => queryPrivateAssessmentReceipt({ directory: store.directory, localProfileId: options.ownerId,
        instanceId, readLease: (id) => runtimeBridge.activeLease(id), pacer: assessmentPacer, pacingMaxWaitMs: 6_000 },
        agentId, request, signal, timeoutMs),
      verifyPassphrase: (agentId, passphrase, signal) => tradingWallets().verifyPassphrase(agentId, passphrase, signal),
      ownerApprovals: ownerApprovals(),
      // A2a: the sealed owner pin (refusals named before the approval coverage) and the authority watermark (missing or looser arms for
      // exits only; entries resume only under sealed settings).
      readOwnerPin: (agentId) => { pins().identity(agentId); },
      verifyAuthority: (agentId, signal) => verifyAuthority(agentId, signal),
      // A2: in guardrails mode first_enable covers nothing (entries follow the latch; exits still arm).
      readGuardrailsMode: guardrailsMode,
      // A2 T6: the verified latch (the limits entries apply and the sealed stop-loss guardrail) or why none applies.
      readGuardrails: (agentId) => {
        const entry = entryGuardrails(agentId); const stop = guardrailStop(agentId, null);
        if (entry.mode === "guardrails" && stop) {
          return { state: "verified", version: entry.guardrails.version, limits: entry.guardrails.limits, maxStopLossBps: stop.maxStopLossBps };
        }
        let current: PrivateGuardrailsSealed | null | undefined;
        try { current = guardrails().current(agentId); } catch { current = null; }
        let latched: boolean;
        try { latched = seals().latchRecorded(agentId); } catch { latched = true; }
        return { state: "unverified", code: current === null || (latched && current !== undefined) ? "guardrails_unverifiable" : "guardrails_missing" };
      },
      // A2 security G1 item 3: this run's recovery read did not count (switched on only), so the card says the version on this computer applies.
      readGuardrailsServerCheck: guardrailsServerCheck,
      readConfigGuard: configGuard,
      // M3.6 F-M36-1: report the arm with the next heartbeat (about 1 s), not at the 10 s interval, like every control change.
      arm: (input) => {
        const result = store.arm(input);
        if (result.ok) { runtimeBridge.nudge(input.agentId); protectionChanged(); }
        return result;
      } });
    return armingService;
  };
  // Live owner facts for every entry and exit step (choke point): confirmed rules head + shadowMode, RPC class. Owner decision of 23 Nov
  // 2026: an unreadable rule store reads the rules fields null (entries refuse rules_unavailable; exits, which need only the RPC class,
  // continue). A closing or unavailable private store still fails the whole read, as before (every step refuses). Besides exit_build/exit_sign,
  // the same facts also let these RPC-class-only reconciliation checks run while the rule store is unreadable: the owner close-out proof
  // (private-submission.ts), the F2/stall releases, the proof that a buy did not land (#buyReadable), and the exit worker's balance
  // settlement and position opening (private-exit-worker.ts); none of them signs or relays.
  const executionFacts = (agentId: string): PrivateExecutionLiveFacts => {
    return privateExecutionLiveFacts(() => { if (closing || !store.isAvailable()) throw new Error("private writer unavailable"); }, () => {
      const { head, revision } = rules().readConfirmedRevision(agentId, "solana");
      const policy = head.state === "compiled" && revision && revision.revisionId === head.revisionId ? deriveBehaviorRuleExecutionPolicy(revision, liveOptions) : null;
      // Security review finding 2 (memory only): the head trades without asking by the predicate arming uses (private-arming.ts), so an
      // approval head armed under option B never reads as automatic at the entry gate.
      return { ruleRevisionId: head.revisionId, rulesShadowMode: policy ? policy.shadowMode : null,
        approvalAutomatic: policy && revision ? !privateApprovalRequired(policy.approval) && isBehaviorRuleApprovalAutomatic(revision, liveOptions) : null };
    }, () => effectiveRpc(agentId).endpoint?.class ?? null);
  };
  // K1b DCA: the durable add records and the add worker (run inside the execution drain). Undefined, and never constructed, unless
  // this build declares dca.v1 and exits are available (an add needs its lot's stop-loss).
  const dcaRecords = (): PrivateDcaStore | undefined => {
    if (!PRIVATE_DCA_ENABLED || !exitsAvailable) return undefined;
    dcaStore ??= new PrivateDcaStore({ directory: store.directory, localProfileId: options.ownerId, agentIds: store.agentIds() ?? [],
      assertAvailable: () => { if (closing || !store.isAvailable()) throw new Error("private writer unavailable"); } });
    return dcaStore;
  };
  const dcaRules = (agentId: string): PrivateDcaRules | null => {
    const { head, revision } = rules().readConfirmedRevision(agentId, "solana");
    if (head.state !== "compiled" || !revision || revision.revisionId !== head.revisionId) return null;
    // Delivery 3a-2 (M2): DCA stays off for an AI judgment head, also under the execution seam (whose options derive a policy for it); the
    // add build refuses such a revision job_not_executable as well (readJudgmentRevision below).
    if (privateJudgmentRevision(revision)) return null;
    const policy = deriveBehaviorRuleExecutionPolicy(revision, liveOptions);
    const binding = policy?.dca ? toBehaviorRuleExecutionBinding(policy) : null;
    if (!policy || !binding) return null;
    // A2 T6 (plan section 2.4): an add records (and its plan digest binds) the effective exit of this revision under the sealed guardrail.
    return { revisionId: revision.revisionId, rulesDigest: binding.rulesDigest.replace(/^sha256:/, ""), rules: revision.rules,
      exit: privateEffectiveExit(binding.exitSnapshot, guardrailStop(agentId, revision.revisionId)), risks: policy.approval,
      maxPositions: privateStatedMaxPositions(revision) };
  };
  const dcaAdds = (): PrivateDcaWorker | undefined => {
    const records = dcaRecords(); const ledgerPositions = positions();
    if (!records || !ledgerPositions) return undefined;
    dcaWorker ??= new PrivateDcaWorker({ localProfileId: options.ownerId, store: records, readRules: dcaRules, readRuntime: readRuntimeState,
      readWallet: (agentId) => tradingWallets().status(agentId), readPositions: (agentId) => ledgerPositions.positions(agentId),
      readManagedFrom: (agentId) => ledgerPositions.managedFrom(agentId), readEvicted: (agentId) => ledgerPositions.evicted(agentId),
      readAttempts: (agentId) => { submissions(); if (!submissionJournal) throw new Error("journal unavailable"); return submissionJournal.list(agentId); },
      readEvictedRecentAt: (agentId) => { submissions(); if (!submissionJournal) throw new Error("journal unavailable"); return submissionJournal.evictedRecentAt(agentId); },
      ledger: ledger(),
      readValuation: (agentId, positionId) => exits()?.valuation(agentId, positionId),
      readExitWanted: (agentId, mint) => exits()?.exitWanted(agentId, mint) ?? true,
      readEvidence: (agentId, mint, signal, evidenceOptions) => brain().dcaEvidence(agentId, mint, signal, evidenceOptions),
      // The signal buy's top-holder facts: version 1 the same entry-class reads (both Balchemy sources in agreement); version 2 the
      // gateway alone (F7; Balchemy data, never the witness).
      readHolderShares: (agentId, mint, counts, signal) => readPrivateHolderShares(holderShareReader(agentId), mint, counts, signal),
      // Data phase 0a: the signal buy's token-fact read (owner endpoint alone, else both Balchemy sources; none without a grant).
      readTokenFacts: (agentId, mint, needs, nowMs, signal) => readPrivateTokenFacts(entryFactsReader(agentId), mint, needs, signal, () => nowMs),
      build: async (agentId, input, signal) => {
        // A2a entry choke point: a DCA add is a new buy, so it needs the sealed settings too (before any reservation).
        const unsealed = await entryAuthorityRefusal(agentId, signal);
        if (unsealed) {
          const refused: PrivateExecutionBuildOutcome = { outcome: "refused", stage: "local", reason: unsealed, reservation: "none", reassessed: false };
          return refused;
        }
        const rpc = rpcReader(agentId, "entry");
        if (!rpc) {
          const refused: PrivateExecutionBuildOutcome = { outcome: "refused", stage: "local", reason: "rpc_missing", reservation: "none", reassessed: false };
          return refused;
        }
        return buildPrivateDcaCandidate({ directory: store.directory, localProfileId: options.ownerId, instanceId, ...capabilitySeam,
          // Delivery 3a-1 (M2, audit F1): an add under a judgment revision refuses job_not_executable (a failed read refuses).
          readJudgmentRevision: (id, revisionId) => privateJudgmentRevision(rules().readRevision(id, "solana", revisionId)),
          readLease: (id) => runtimeBridge.activeLease(id), readRuntime: readRuntimeState, readFacts: executionFacts,
          readWallet: (id) => tradingWallets().status(id), readBinding: (id) => bindings().record(id), ledger: ledger(),
          readKeptReservations: (id) => {
            submissions(); if (!submissionJournal) throw new Error("journal unavailable");
            return privateSubmissionKeptReservations(submissionJournal.list(id));
          },
          readGuardrails: entryGuardrails,
          rpc, assess: (id, request, abort) => queryPrivateAssessmentReceipt({ directory: store.directory, localProfileId: options.ownerId,
            instanceId, readLease: (agent) => runtimeBridge.activeLease(agent), pacer: assessmentPacer }, id, request, abort) }, agentId, input, signal);
      },
      readGuardrails: entryGuardrails,
      submit: (agentId, built, signal, expiry) => submissions().submit(agentId, built, signal, expiry) });
    return dcaWorker;
  };
  /** The exit worker's DCA hooks (absent unless dca.v1 is declared). */
  const dcaExitHooks = (): PrivateExitDcaHooks | undefined => {
    const records = dcaRecords();
    if (!records) return undefined;
    return { add: (agentId, reservationId) => records.add(agentId, reservationId),
      opened: (agentId, reservationId, units) => { records.update(agentId, reservationId, "submitted", { state: "opened", units }, Date.now()); },
      protectiveExit: (agentId, mint, trigger) => { records.end(agentId, mint, trigger, Date.now()); },
      running: (agentId) => records.read(agentId).adds.some((item) => item.state === "running") };
  };
  // Agent language layer L7 (design 2.4; D-20261202-16, D-20261203-02): one-off buys from a confirmed chat plan. The records, their recovery,
  // the exit worker's opening branch, the sell hold, the start gate and the re-bind read them whatever the switches (D-20261202-06); a yes
  // is taken only while PRIVATE_ADHOC_BUYS_ENABLED and PRIVATE_CHAT_PLANS_ENABLED are on (or their test seams). Never on the exits-off build.
  const adhocBuysOn = (options.chatPlans ?? PRIVATE_CHAT_PLANS_ENABLED) && (options.adhocBuys ?? PRIVATE_ADHOC_BUYS_ENABLED);
  const adhocRecords = (): PrivateAdhocStore | undefined => {
    if (!exitsAvailable) return undefined;
    adhocStore ??= new PrivateAdhocStore({ directory: store.directory, localProfileId: options.ownerId, agentIds: store.agentIds() ?? [],
      assertAvailable: () => { if (closing || !store.isAvailable()) throw new Error("private writer unavailable"); } });
    return adhocStore;
  };
  /** The plan facts of a taken yes: the stored plan, the confirmed head derived exactly as arming and DCA derive it (its effective exit under
   * the sealed guardrail), the current sizing and the most per buy (the effective maxTrade under the guardrails). */
  const adhocPlan = (agentId: string, grant: PrivateChatPlanApprovalGrant): PrivateAdhocPlan | string => {
    const record = brain().chatPlanRecord(agentId, grant.planId);
    if (typeof record === "string") return `approval:${record}`;
    const { head, revision } = rules().readConfirmedRevision(agentId, "solana");
    if (head.state !== "compiled" || !revision || revision.revisionId !== head.revisionId) return "approval:plan_changed";
    const policy = deriveBehaviorRuleExecutionPolicy(revision, liveOptions);
    const binding = policy ? toBehaviorRuleExecutionBinding(policy) : null;
    if (!policy || !binding) return "adhoc_rules_not_executable";
    const guardrails = entryGuardrails(agentId);
    if (guardrails.mode === "refused") return guardrails.code;
    const perTrade = guardrails.mode === "guardrails" ? guardrails.guardrails.limits.maxTrade : ledger().status(agentId, Date.now()).limits.perTrade;
    const sizing = brain().sizingPolicy(agentId);
    // Review R3-5: the owner's typed risk limits count the current holding of the mint and the rolling 24-hour trades, as a signal buy does
    // (read only when the head states the limit; a journal that cannot be read refuses).
    const journal = (): PrivateSubmissionJournal => { submissions(); if (!submissionJournal) throw new Error("journal unavailable"); return submissionJournal; };
    const counts = {
      buysOfToken: (mint: string) => privateTokenBuyCount(positions()?.positions(agentId) ?? null, journal().list(agentId), mint),
      tradesInLastDay: () => { const attempts = journal(); return privateDailyTradeCount(attempts.list(agentId), attempts.evictedRecentAt(agentId), Date.now()); } };
    return privateAdhocPlanFrom({ record, grant, perTrade, counts, sizing: sizing ? { amountBaseUnits: sizing.amountBaseUnits, slippageBps: sizing.slippageBps } : null,
      head: { revisionId: revision.revisionId, ai: privateJudgmentRevision(revision), rulesDigest: binding.rulesDigest.replace(/^sha256:/, ""),
        exit: privateEffectiveExit(binding.exitSnapshot, guardrailStop(agentId, revision.revisionId)), risks: policy.approval,
        maxPositions: privateStatedMaxPositions(revision), avoidMints: [...(revision.rules.avoid?.mints ?? [])], rules: revision.rules } });
  };
  const adhocBuys = (): PrivateAdhocWorker | undefined => {
    const records = adhocRecords(); const ledgerPositions = positions();
    if (!records || !ledgerPositions) return undefined;
    adhocWorker ??= new PrivateAdhocWorker({ localProfileId: options.ownerId, store: records, enabled: adhocBuysOn,
      approvals: {
        pending: (agentId) => brain().pendingPlanApprovals(agentId),
        take: (agentId, planId, stepId) => { const taken = brain().takePlanApproval(agentId, planId, stepId); return taken.ok ? { ok: true, grant: taken.grant } : taken; },
        check: (grant) => { const checked = brain().checkPlanApproval(grant); return checked.ok ? { ok: true } : checked; } },
      readPlan: adhocPlan, readRuntime: readRuntimeState, readWallet: (agentId) => tradingWallets().status(agentId),
      readPositions: (agentId) => ledgerPositions.positions(agentId), readEvicted: (agentId) => ledgerPositions.evicted(agentId),
      readAttempts: (agentId) => { submissions(); if (!submissionJournal) throw new Error("journal unavailable"); return submissionJournal.list(agentId); },
      ledger: ledger(),
      readEvidence: (agentId, mint, signal) => brain().dcaEvidence(agentId, mint, signal),
      build: async (agentId, input, signal) => {
        // A2a entry choke point: a one-off buy is a new buy, so it needs the sealed settings too (before any reservation).
        const unsealed = await entryAuthorityRefusal(agentId, signal);
        if (unsealed) {
          const refused: PrivateExecutionBuildOutcome = { outcome: "refused", stage: "local", reason: unsealed, reservation: "none", reassessed: false };
          return refused;
        }
        const rpc = rpcReader(agentId, "entry");
        if (!rpc) {
          const refused: PrivateExecutionBuildOutcome = { outcome: "refused", stage: "local", reason: "rpc_missing", reservation: "none", reassessed: false };
          return refused;
        }
        return buildPrivateAdhocCandidate({ directory: store.directory, localProfileId: options.ownerId, instanceId, ...capabilitySeam,
          // D-20261202-16: only an AI-mode head (a failed read refuses).
          readJudgmentRevision: (id, revisionId) => privateJudgmentRevision(rules().readRevision(id, "solana", revisionId)),
          readLease: (id) => runtimeBridge.activeLease(id), readRuntime: readRuntimeState, readFacts: executionFacts,
          readWallet: (id) => tradingWallets().status(id), readBinding: (id) => bindings().record(id), ledger: ledger(),
          readKeptReservations: (id) => {
            submissions(); if (!submissionJournal) throw new Error("journal unavailable");
            return privateSubmissionKeptReservations(submissionJournal.list(id));
          },
          readGuardrails: entryGuardrails,
          rpc, assess: (id, request, abort) => queryPrivateAssessmentReceipt({ directory: store.directory, localProfileId: options.ownerId,
            instanceId, readLease: (agent) => runtimeBridge.activeLease(agent), pacer: assessmentPacer }, id, request, abort) }, agentId, input, signal);
      },
      readGuardrails: entryGuardrails,
      // Delivery 3b T10: a one-off buy opens a reviewable AI-mode position, so the review holds apply (only while model exits are on).
      ...(reviewsOn ? { reviewHold: (agentId: string) => { const service = reviewer(); return service ? service.hold(agentId) : "reviews_unavailable" as const; } } : {}),
      submit: (agentId, built, signal, expiry) => submissions().submit(agentId, built, signal, expiry) });
    return adhocWorker;
  };
  /** The exit worker's one-off buy hooks (absent only on the exits-off build). */
  const adhocExitHooks = (): PrivateExitAdhocHooks | undefined => {
    const records = adhocRecords();
    if (!records) return undefined;
    return { buy: (agentId, reservationId) => records.buy(agentId, reservationId),
      opened: (agentId, reservationId, units) => { records.update(agentId, reservationId, "submitted", { state: "opened", units }, Date.now()); },
      running: (agentId) => records.read(agentId).some((item) => item.state === "running") };
  };
  // S8b: the autonomous execution queue. Completed buy decisions are admitted by the brain's completion hook; one worker
  // drain per agent runs choke point -> build -> the one signature (submission) -> relay; S4 owns settlement.
  const execution = (): PrivateExecutionWorker => {
    if (!executionWorker) {
      const agentIds = store.agentIds() ?? [];
      const intents = intentStore();
      const service = submissions();
      executionWorker = new PrivateExecutionWorker({ agentIds, intents, ...capabilitySeam,
        readJob: (agentId, jobId, signal) => brain().readSignal(agentId, jobId, signal),
        readRuntime: readRuntimeState, readFacts: executionFacts, readWallet: (agentId) => tradingWallets().status(agentId),
        readRpc: (agentId) => effectiveRpc(agentId), ledger: ledger(),
        readAttempts: (agentId) => { submissions(); if (!submissionJournal) throw new Error("journal unavailable"); return submissionJournal.list(agentId); },
        readHeldMints: heldMints, readMaxPositions: statedMaxPositions, checkEntryAge, checkEntryCurve, readEntryCurve: entryCurve,
        readGuardrails: entryGuardrails, kernelEntry,
        build: async (agentId, job, signal) => {
          // A2a entry choke point (amendments section C): every new buy runs under settings the owner sealed (equal or tighter), checked
          // before any reservation. Exits are never checked here.
          const unsealed = await entryAuthorityRefusal(agentId, signal);
          if (unsealed) {
            const refused: PrivateExecutionBuildOutcome = { outcome: "refused", stage: "local", reason: unsealed, reservation: "none", reassessed: false };
            return refused;
          }
          // Entry-deciding: with two Balchemy-provided sources every preflight read needs both, in agreement.
          const rpc = rpcReader(agentId, "entry");
          if (!rpc) {
            const refused: PrivateExecutionBuildOutcome = { outcome: "refused", stage: "local", reason: "rpc_missing", reservation: "none", reassessed: false };
            return refused;
          }
          return buildPrivateExecutionCandidate({ directory: store.directory, localProfileId: options.ownerId, instanceId, ...capabilitySeam,
            readLease: (id) => runtimeBridge.activeLease(id), readRuntime: readRuntimeState, readFacts: executionFacts,
            readWallet: (id) => tradingWallets().status(id), readBinding: (id) => bindings().record(id), ledger: ledger(),
            // C2: compaction never folds a reservation a non-terminal or released journal attempt still references.
            readKeptReservations: (id) => {
              submissions(); if (!submissionJournal) throw new Error("journal unavailable");
              return privateSubmissionKeptReservations(submissionJournal.list(id));
            },
            rpc, checkEntry, readEntrySymbol: entrySymbol, readEntryCreator: entryCreator, readEntryCurve: entryCurve, readEntryResearch: entryResearch,
            readGuardrails: entryGuardrails,
            assess: (id, request, abort) => queryPrivateAssessmentReceipt({ directory: store.directory, localProfileId: options.ownerId,
              instanceId, readLease: (agent) => runtimeBridge.activeLease(agent), pacer: assessmentPacer }, id, request, abort) }, agentId, job, signal);
        },
        submit: (agentId, built, signal, expiry) => service.submit(agentId, built, signal, expiry),
        // M3.6: a build waits for Balchemy's mirror of this armed state and for the signal's answered ACK (bounded).
        readServerArmed: (agentId) => runtimeBridge.acceptedArmedVersion(agentId),
        readSignalAcknowledged: (agentId, eventId, eventDigest) => signalsBridge.acknowledged(agentId, eventId, eventDigest),
        // S5c entry hold, only while exits are available (since S5; absent on the exits-off rollback build, whose buys the gate
        // refuses). Each use also retries a failed exit-worker start; an unavailable worker refuses the buy (fail closed).
        ...(exitsAvailable ? { entryHold: (agentId: string): string | null => {
          const worker = exits(); return worker ? worker.entryHold(agentId) : "unavailable";
        } } : {}),
        // K1b DCA adds run in this drain after the signal queue (only when dca.v1 is declared).
        ...((): { dca?: PrivateDcaWorker } => { const worker = dcaAdds(); return worker ? { dca: worker } : {}; })(),
        // L7 one-off buys run in this drain after the signal queue, before the DCA adds (absent only on the exits-off build).
        ...((): { adhoc?: PrivateAdhocWorker } => { const worker = adhocBuys(); return worker ? { adhoc: worker } : {}; })() });
    }
    // Started exactly once, lazily retried: a start that threw (or never ran) is repeated on the next use, including the
    // resolution of interrupted `running` intents (the worker also re-runs that resolution before each agent's drain).
    if (!executionStarted) { executionWorker.start(); executionStarted = true; }
    return executionWorker;
  };
  /** Delivery 3b T10 (D-20261202-08): the review allowance. Position reviews, and the AI sells they propose (Review B RB-1: the exit worker
   * re-reads it at propose() and right before an AI sell begins), go on only while the agent is live_armed (owner-paused entries included)
   * and idle, never while arming holds them (reviewsHeld: unsealed owner settings or the D-20261129-29 exits-only form: `held`, review B
   * recheck N1, where only the stop-loss and take-profit act). Anything else, and a throw, is `stopped`. */
  const reviewAllowance = (agentId: string): PrivateReviewAllowance => {
    try { return privateReviewAllowance(readRuntimeState(agentId), () => arming().reviewsHeld(agentId)); } catch { return "stopped"; }
  };
  // S5c: the exit worker (gate -> position opening -> valuation -> trigger -> exit build -> the one exit signature -> relay).
  // Undefined, and never constructed, on the exits-off rollback build.
  const exits = (): PrivateExitWorker | undefined => {
    const exitPositions = positions();
    if (!exitPositions) return undefined;
    if (!exitWorker) {
      const agentIds = store.agentIds() ?? [];
      const service = submissions();
      const journal = submissionJournal;
      if (!journal) throw new Error("journal unavailable");
      const intents = intentStore();
      // Exit-deciding: with two Balchemy-provided sources a sell may proceed on one when the other is unavailable (never on a
      // disagreement). Opening a position from the buy's finalized transaction is the same positive read (it gives the position its
      // stop-loss): one source showing it landed without error is enough; a disagreement or a lone "not found" opens nothing. A4a (version
      // 2): the one source is the witness (never the gateway alone, except liveness), and the witness decides a split (D5).
      const rpcFor = (agentId: string, readClass: PrivateRpcReadClass): PrivateSolanaReader | undefined => rpcReader(agentId, readClass);
      exitWorker = new PrivateExitWorker({ localProfileId: options.ownerId, agentIds, positions: exitPositions, ...capabilitySeam,
        readAttempts: (agentId) => journal.list(agentId), ledger: ledger(), intents, readGuardrailStop: guardrailStop,
        readJob: (agentId, jobId, signal) => brain().readSignal(agentId, jobId, signal),
        readRuntime: readRuntimeState, readFacts: executionFacts,
        readTransaction: async (agentId, signature, signal) => {
          const rpc = rpcFor(agentId, PRIVATE_POSITION_OPENING_READ_CLASS); if (!rpc) throw new Error("rpc unavailable");
          // Audit M2 (b): the only read that opts in to accepting a lasting single-source lag (a landed buy opens its position).
          return rpc.getTransaction(signature, { commitment: "finalized", acceptLagPositive: true }, signal);
        },
        assess: (agentId, request, signal) => queryPrivateSellAssessment({ directory: store.directory, localProfileId: options.ownerId, instanceId,
          readLease: (id) => runtimeBridge.activeLease(id) }, agentId, request, signal),
        build: async (agentId, input, signal) => {
          const rpc = rpcFor(agentId, "exit");
          if (!rpc) { const refused: PrivateExitBuildOutcome = { outcome: "refused", stage: "local", reason: "rpc_missing", exit: "untouched" }; return refused; }
          return buildPrivateExitCandidate({ directory: store.directory, localProfileId: options.ownerId, instanceId, ...capabilitySeam,
            readLease: (id) => runtimeBridge.activeLease(id), readRuntime: readRuntimeState, readFacts: executionFacts,
            readWallet: (id) => tradingWallets().status(id), readBinding: (id) => bindings().record(id), positions: exitPositions, journal, rpc },
          agentId, input, signal);
        },
        submit: (agentId, built, signal) => service.submitExit(agentId, built, signal),
        // Owner decision of 11 Nov 2026: `runner:` holds settle automatically from the wallet's finalized balance (reads and one
        // ledger commit; never a signature, relay or journal write). Started only by a pass the exit gate admitted, never awaited by
        // it; `admitted` re-checks the gate before every commit.
        settleHeld: async (agentId, signal, admitted) => { await recovery()?.settleHeld(agentId, signal, admitted); },
        // Review B RB-1: AI sells follow the review allowance (code exits never read it).
        modelSellAllowance: reviewAllowance,
        // Review I1: an AI sell citing a standing chat exit re-reads it right before it acts (withdrawn, unbound or unreadable: dropped).
        chatExitStanding: (agentId, positionId, exitId, sellBps) => brain().positionInstructions(agentId)
          .some((item) => item.id === exitId && item.positionId === positionId && item.sellBps === sellBps),
        // Delivery 3b T9/T10: the daemon's model-exits value reaches propose() (production: PRIVATE_MODEL_EXITS_ENABLED; a judgment seam
        // without it is off whatever the switch).
        modelExits: judgment.modelExits === true,
        ...((): { dca?: PrivateExitDcaHooks } => { const hooks = dcaExitHooks(); return hooks ? { dca: hooks } : {}; })(),
        // L7: a landed one-off buy opens its position (with its stop-loss) from its record, whatever the switches (D-20261202-06).
        ...((): { adhoc?: PrivateExitAdhocHooks } => { const hooks = adhocExitHooks(); return hooks ? { adhoc: hooks } : {}; })() });
    }
    if (!exitStarted) { exitWorker.start(); exitStarted = true; }
    return exitWorker;
  };
  // Owner decision of 21 Nov 2026: the owner's re-bind of open positions' exits to the current confirmed head (private-exit-rebind.ts).
  // Undefined on the exits-off rollback build (no position ledger exists there). The head is derived exactly as arming and DCA derive it.
  const exitRebindRules = (agentId: string): PrivateExitRebindRules | null => {
    const { head, revision } = rules().readConfirmedRevision(agentId, "solana");
    if (head.state !== "compiled" || !head.revisionId || !revision || revision.revisionId !== head.revisionId || revision.chain !== "solana") return null;
    const policy = deriveBehaviorRuleExecutionPolicy(revision, liveOptions);
    const binding = policy ? toBehaviorRuleExecutionBinding(policy) : null;
    if (!policy || !binding) return null;
    // A2 T6 (plan section 2.5, APPLY): the new revision's stop-loss is lowered to the guardrail too, so the preview, the "already current"
    // check and the re-bound snapshot all name the effective exit.
    return { revisionId: revision.revisionId, rulesDigest: binding.rulesDigest.replace(/^sha256:/, ""),
      exit: privateEffectiveExit(binding.exitSnapshot, guardrailStop(agentId, revision.revisionId)) };
  };
  const exitRebind = (): PrivateExitRebind | undefined => {
    const ledgerPositions = positions();
    if (!ledgerPositions) return undefined;
    submissions();
    const journal = submissionJournal;
    if (!journal) throw new Error("journal unavailable");
    const intents = intentStore(); const records = dcaRecords(); const adhoc = adhocRecords();
    return new PrivateExitRebind({ positions: ledgerPositions, readRules: exitRebindRules, readAttempts: (agentId) => journal.list(agentId),
      // L7: a running one-off buy refuses buy_preparing; an unsettled one's mint is in flight.
      ...(adhoc ? { readAdhocBuys: (agentId: string) => adhoc.read(agentId) } : {}),
      // Delivery 3a-1 (M9, audit F1): a judgment head refuses rules_mode_mismatch before anything else (a failed read refuses).
      readJudgmentHead: (agentId) => privateJudgmentRevision(rules().readConfirmedRevision(agentId, "solana").revision),
      readIntents: (agentId) => intents.list(agentId), ...(records ? { readDcaAdds: (agentId: string) => records.read(agentId).adds } : {}) });
  };
  // M3: position readback and the owner's resolution of `runner:` holds over the same ledger, journal and own RPC the settlement
  // uses. Undefined, and never constructed, on the exits-off rollback build (no position ledger exists there).
  const recovery = (): PrivatePositionRecovery | undefined => {
    const ledgerPositions = positions();
    if (!ledgerPositions) return undefined;
    if (!positionRecovery) {
      submissions();
      const journal = submissionJournal;
      if (!journal) throw new Error("journal unavailable");
      positionRecovery = new PrivatePositionRecovery({ agentIds: store.agentIds() ?? [], positions: ledgerPositions,
        readAttempts: (agentId) => journal.list(agentId),
        // A held sell's own finalized transaction (one source may prove it landed; anything else both) and the balance settlement
        // (a negative proof: whole on each source). A4a final review M2: the sell's own settlement reader (version 2: the witness's
        // finalized answer decides as it is, D5; version 1 ignores the direction, exactly rpcReader(agentId, "exit")).
        readRpc: (agentId) => settlementRpc(agentId, "exit", "sell"), proofClass,
        readBalanceRpc: (agentId) => rpcReader(agentId, "exit"),
        readWorker: (agentId) => {
          // A worker that cannot start holds every buy (the execution worker's entry hold refuses "unavailable").
          let worker: PrivateExitWorker | undefined;
          try { worker = exits(); } catch { return { status: { reason: null, opening: [], backoff: [] }, entryHold: "unavailable" }; }
          if (!worker) return undefined;
          let hold: ReturnType<PrivateExitWorker["entryHold"]> | "unavailable";
          try { hold = worker.entryHold(agentId); } catch { hold = "unavailable"; }
          const entryHold = hold === null || hold === "attempt_released_unsettled" || hold === "position_held" || hold === "exit_pending"
            || hold === "position_unopened" || hold === "buy_unprotected" || hold === "ledger_full" ? hold : "unavailable";
          return { status: worker.status(agentId), entryHold };
        },
        // Delivery 3b T10: the positions review line (display only), only while model exits are on.
        ...(reviewsOn ? { readAiReview: (agentId: string, positionId: string) => positionReviewer?.aiReview(agentId, positionId) } : {}) });
    }
    return positionRecovery;
  };
  /** Delivery 3b T10 (D-20261202-08): the position reviewer, constructed after the brain and the exit worker and only while model exits are on
   * (PRIVATE_MODEL_EXITS_ENABLED or the test seam); undefined otherwise and on the exits-off rollback build. It never values, builds or signs:
   * a review hands its proposal to the exit worker. Reviews run while the agent is live_armed (owner-paused entries included), never while
   * arming holds them (reviewsHeld: unsealed owner settings or the D-20261129-29 exits-only form). */
  const reviewer = (): PrivatePositionReviewer | undefined => {
    if (!reviewsOn || closing) return undefined;
    if (!positionReviewer) {
      const ledgerPositions = positions(); const worker = exits();
      if (!ledgerPositions || !worker) return undefined;
      const service = brain();
      positionReviewer = new PrivatePositionReviewer({ agentIds: store.agentIds() ?? [],
        positions: (agentId) => ledgerPositions.positions(agentId),
        readRevision: (agentId, revisionId) => rules().readRevision(agentId, "solana", revisionId),
        readHead: (agentId) => {
          const { head, revision } = rules().readConfirmedRevision(agentId, "solana");
          return head.state === "compiled" && revision && revision.revisionId === head.revisionId ? revision : null;
        },
        reviewAllowance,
        modelReady: (agentId) => service.modelReady(agentId),
        valuation: (agentId, positionId) => worker.valuation(agentId, positionId),
        // Review A A1-O1: a review's proposal carries the runtime version the review started under; the exit worker refuses it once moved.
        propose: (agentId, proposal, reviewedUnder) => worker.propose(agentId, proposal, reviewedUnder),
        runtimeVersion: (agentId) => {
          const version = readRuntimeState(agentId)?.version;
          return typeof version === "number" && Number.isSafeInteger(version) ? version : null;
        },
        modelExitOutcome: (agentId, positionId) => worker.modelExitOutcome(agentId, positionId),
        // Review B recheck O2: a position whose AI sells are paused is not reviewed (read-only).
        paused: (agentId, positionId) => worker.modelSellsPaused(agentId, positionId),
        // L8: the standing chat exits bound to the agent's open AI positions, read only through the brain's export.
        instructions: (agentId) => service.positionInstructions(agentId),
        review: (agentId, messages, signal) => service.reviewPosition(agentId, messages, signal),
        capacity: (agentId, messages) => service.reviewCapacity(agentId, messages),
        // Numbers only (privateReviewFacts): never the reports' symbol, verdict or any text.
        readFacts: async (agentId, mint, signal) => privateReviewFacts(await service.dcaEvidence(agentId, mint, signal, { tokenFacts: true })) });
      positionReviewer.start();
    }
    return positionReviewer;
  };
  /** Heartbeat and status view of the keystore lock plus this build's fixed exit capability: closed enums only. A restarted
   * daemon reports a configured wallet "locked" until the owner unlocks it in the CLI; "held" (unverifiable local record) and
   * any read failure are "unavailable". */
  const keystoreObservation = (agentId: string): RunnerKeystoreObservation => {
    const exits = exitsAvailable ? "available" : "unavailable";
    try {
      if (closing) return { lock: "unavailable", exits };
      const state = tradingWallets().status(agentId).state;
      return { lock: state === "absent" ? "not_configured" : state === "locked" || state === "unlocked" ? state : "unavailable", exits };
    } catch { return { lock: "unavailable", exits }; }
  };
  const executionSummary = (agentId: string): RunnerExecutionStatus => {
    let keystore: RunnerExecutionStatus["keystore"] = "unavailable";
    try { keystore = tradingWallets().status(agentId).state; } catch { /* Unavailable. */ }
    let limits: RunnerExecutionStatus["limits"] = "unavailable";
    try {
      const spend = ledger().status(agentId, Date.now());
      limits = { perTrade: spend.limits.perTrade, daily: spend.limits.daily, remaining: spend.remaining };
    } catch { /* Unavailable. */ }
    let queue: RunnerExecutionStatus["queue"] = "unavailable";
    try { queue = execution().status(agentId); } catch { /* Unavailable. */ }
    // S5c: a failed exit-worker start is retried on the next use, like execution() (a no-op on the exits-off rollback build).
    try { exits(); } catch { /* Retried on the next use. */ }
    // M3: the exits summary only while the exits capability is available (the key is absent on the exits-off rollback build).
    let exitsSummary: RunnerExecutionStatus["exits"];
    try { const service = recovery(); if (service) exitsSummary = service.summary(agentId); } catch { exitsSummary = "unavailable"; }
    // F2: the runner disputes S4 has not released yet and why (bounded; omitted when there is none or the journal is held).
    if (exitsSummary && exitsSummary !== "unavailable") {
      try { const releaseChecks = submissions().releaseChecks(agentId); if (releaseChecks.length > 0) exitsSummary = { ...exitsSummary, releaseChecks }; }
      catch { /* Omitted; runner trades shows them. */ }
    }
    // K1b DCA: why the add worker waits, while DCA adds run here (absent otherwise; omitted when it cannot be read).
    let dca: RunnerExecutionStatus["dca"];
    try {
      const worker = dcaAdds();
      if (worker) {
        const status = worker.status(agentId);
        dca = { reason: status.reason, holds: status.holds.slice(0, RUNNER_DCA_STATUS_MAX_HOLDS).map((item) => ({ mint: item.mint, reason: item.reason })) };
      }
    } catch { dca = undefined; }
    // Review R3-6: why the one-off buy worker refused or waits, only while one-off buys are on (absent otherwise: the status bytes of a
    // switch-off build are unchanged; omitted when it cannot be read).
    let adhoc: RunnerExecutionStatus["adhoc"];
    if (adhocBuysOn) {
      try { const worker = adhocBuys(); if (worker) adhoc = { reason: worker.status(agentId).reason }; } catch { adhoc = undefined; }
    }
    return { keystore, limits, queue, ...(exitsSummary ? { exits: exitsSummary } : {}), ...(dca ? { dca } : {}), ...(adhoc ? { adhoc } : {}) };
  };
  const rules = (): PrivateRuleService => {
    privateRules ??= new PrivateRuleService({ directory: store.directory, localProfileId: options.ownerId,
      instanceId, agentIds: store.agentIds() ?? [], assertAvailable: () => {
        if (closing || !store.isAvailable()) throw new Error("private writer unavailable");
      }, ...(judgment.entries ? { judgmentEntries: true } : {}),
      // Agent language layer L4: confirmed readings (compiler 1.7.0) are proposed only under the readings seam with the entries seam.
      ...(privateJudgmentReadingsOn(judgment) ? { judgmentReadings: true } : {}) });
    return privateRules;
  };
  const brain = (): PrivateBrainService => {
    // The owner-local model and working journal keep one daemon writer.
    privateBrain ??= new PrivateBrainService({ directory: store.directory, localProfileId: options.ownerId,
      instanceId, agentIds: store.agentIds() ?? [], assertAvailable: () => {
        if (closing || !store.isAvailable()) throw new Error("private writer unavailable");
      }, readState: (agentId) => store.control({ version: 1, id: randomUUID(), action: "status", agentId }).state,
      readLease: (agentId) => runtimeBridge.activeLease(agentId),
      onSignalCompleted: (job) => { execution().enqueue(job); },
      // Deferred past the decision and execution admission; the job is already durable, and enqueue never throws.
      onSignalTerminal: (job) => { setImmediate(() => { if (!closing) reportOutbox()?.enqueue(job); }); },
      readConfirmedRules: (agentId, chain) => rules().readConfirmedRevision(agentId, chain),
      // Delivery 3a-1: the owner's caps (read-only) a judgment signal binds and sizes from; the seam decides whether one is asked at all.
      readSpendLimits: (agentId) => { const status = ledger().status(agentId, Date.now()); return { limits: status.limits, remaining: status.remaining }; },
      // Stage K: the daily loss stop holds a signal before any model call.
      kernelHold,
      // Delivery 3b T10: the review holds and the review budget keep, only while model exits are on (absent: exactly the earlier service).
      // A reviewer that cannot be constructed holds new AI buys and keeps the review share.
      ...(reviewsOn ? {
        reviewHold: (agentId: string) => { const service = reviewer(); return service ? service.hold(agentId) : "reviews_unavailable" as const; },
        reviewKeep: (agentId: string) => { const service = reviewer(); return service ? service.keepNeeded(agentId) : true; },
      } : {}),
      judgment,
      // The chat plan and one-off buy test seams, only when a test set them (absent: the production switches).
      ...(options.chatPlans !== undefined ? { chatPlans: options.chatPlans } : {}), ...(options.adhocBuys !== undefined ? { adhocBuys: options.adhocBuys } : {}),
      ...(options.chatExits === true ? { chatExits: true } : {}),
      // Agent language layer L8 (D-20261202-16): the ledger and the one-off buy records a standing chat exit binds through (read-only, whatever
      // the switches, D-20261202-06). Never on the exits-off build (no exit can sell there).
      ...(exitsAvailable ? { chatExitBindings: {
        positions: (agentId: string) => { const ledgerPositions = positions(); if (!ledgerPositions) throw new Error("positions unavailable"); return ledgerPositions.positions(agentId); },
        adhocBuys: (agentId: string) => { const records = adhocRecords(); if (!records) throw new Error("one-off buys unavailable"); return records.read(agentId); },
        // Review R3-4: a lot's opening revision (a chat exit is kept only where a review may act, D-20261202-08).
        readRevision: (agentId: string, revisionId: string) => rules().readRevision(agentId, "solana", revisionId),
        // Review R3-1: each standing exit is tagged with the trading wallet's key at the proven yes and verified before any is offered.
        // Review I1: a withdrawal drops every AI sell proposal citing a withdrawn exit (process-local; nothing stored or reported).
        dropProposals: (agentId: string, exitIds: readonly string[] | "all") => { exits()?.dropChatExitProposals(agentId, exitIds); },
        keys: {
          unlocked: (agentId: string) => { const wallet = tradingWallets().status(agentId); return wallet.state === "unlocked" && wallet.addressVerified; },
          // Review M2: only a genuinely locked wallet is `chat_exits_locked` (absent, held or unreadable: `chat_exits_unverified`).
          isLocked: (agentId: string) => tradingWallets().status(agentId).state === "locked",
          tag: (agentId: string, fields: readonly string[]) => tradingWallets().authorityTag(agentId, "chat_exit", fields),
          verify: (agentId: string, fields: readonly string[], tag: string) => tradingWallets().verifyAuthorityTag(agentId, "chat_exit", fields, tag),
        } } } : {}),
      // K1: the top-N holder share reads (version 1: two Balchemy-provided sources must agree; version 2: the gateway alone, F7).
      readEntryRpc: (agentId) => holderShareReader(agentId),
      // Data phase 0a: the token-fact read of a tax filter or a creator list (owner endpoint alone, else both Balchemy sources).
      readEntryFactsRpc: (agentId) => entryFactsReader(agentId),
      // K4: launchpad signals are decided only for a subscribed, live launchpad.
      launchpads: { prepare: (agentId, bindingDigest, signal) => launchpads().prepare(agentId, bindingDigest, signal),
        admitted: (agentId, receipt) => launchpadAdmitted(agentId, receipt) },
      // Signal, DCA, chat and position-review research all share the pacer (signals pass their own wait bound and budget block).
      researchReceipt: (agentId, input, signal, pacing) => queryPrivateResearchReceipt({ directory: store.directory,
        localProfileId: options.ownerId, instanceId, readLease: (id) => runtimeBridge.activeLease(id), researchPacer }, agentId, input, signal, pacing),
      researchStatus: () => researchPacer.status(),
      assessmentReceipt: (agentId, input, signal, timeoutMs) => queryPrivateAssessmentReceipt({ directory: store.directory,
        localProfileId: options.ownerId, instanceId, readLease: (id) => runtimeBridge.activeLease(id), pacer: assessmentPacer },
        agentId, input, signal, timeoutMs),
      rules: { read: (agentId, chain) => rules().readForConversation(agentId, chain),
        propose: (jobId, view, source) => rules().proposeForConversation(jobId, view, source),
        // Canary finding 19: a dry compile before any proposal. The card skips its stop-loss check exactly when the guardrails status this
        // daemon reports says enabled and mode "guardrails" (cockpit guardrailsMode "signed"), so the same predicate decides here;
        // switched off (the shipped build) a stop-loss is always required.
        check: (agentId, view, source) => checkConversationRuleDraft(view, source, !(guardrailsEnabled && guardrailsMode(agentId))) },
      // S4: the owner's chat may only propose caps; the proposal store has no ledger access.
      spendCaps: { propose: (agentId, caps) => spendCapProposals().propose(agentId, caps, Date.now()) },
      // Cockpit UX T4/T8, review F-03: the first setup is open until the setup card's batch is saved: the Solana rules, the spend limits and
      // the buy size (setup-steps.ts firstSetupOpen; the same facts the setup guide reads below); a fact that cannot be read counts as not saved.
      readSetupOpen: async (agentId, signal) => {
        const rulesState = rules().readConfirmedRevision(agentId, "solana").head.state === "empty" ? "empty" as const : "present" as const;
        let limits: "set" | "unset" | "unknown" = "unknown";
        try {
          // In guardrails mode the signed guardrails are the limits (the legacy caps are not used), as the cockpit's limits reader says.
          if (guardrailsEnabled && guardrailsMode(agentId)) limits = "set";
          else {
            const spend = ledger().status(agentId, Date.now());
            limits = spend.configured && spend.limits.perTrade.kind !== "unset" && spend.limits.daily.kind !== "unset" ? "set" : "unset";
          }
        } catch { limits = "unknown"; }
        let sizing: "set" | "missing" | "unknown" = "unknown";
        try {
          const response = await brain().handleSizing(parsePrivateSizingRequest({ channel: "private_sizing", version: 1, id: randomUUID(),
            localProfileId: options.ownerId, instanceId, agentId, action: "status" }), signal);
          sizing = response.ok && response.data.kind === "status" ? (response.data.status.policy !== null ? "set" : "missing") : "unknown";
        } catch { sizing = "unknown"; }
        return firstSetupOpen({ rules: rulesState, limits, sizing });
      },
      // The cockpit guide's view of the setup: the same readers arming checks, reduced to closed values and public facts.
      readSetup: async (agentId, signal) => privateSetupContext(await readPrivateSetupFacts({
        paired: () => readPairingAdoption({ directory: store.directory, localProfileId: options.ownerId, agentId }) !== undefined,
        wallet: () => tradingWallets().status(agentId),
        walletLinked: () => bindings().record(agentId)?.state === "active",
        // A4a: version 2 reads the gateway status (a held grant's `state` stays ready while its token is expired; privateSetupRpcGateway).
        // E5 M1: in gateway mode the stored file only shows as a class (unused there); an unreadable one never fails this read.
        rpc: () => privateSetupRpcFromStatus((routingAccess.mode === "v1" ? solanaRpc().status(agentId) : solanaRpc().legacyStatus(agentId)).endpoint?.class ?? null, routingAccess.mode === "v1"
          ? { provided: routingAccess.access.status(agentId) } : { gateway: routingAccess.access.status(agentId) }),
        rpcSourcesDisagree: () => balchemyRpc.status(agentId).reason === "rpc_sources_disagree",
        limits: () => { const spend = ledger().status(agentId, Date.now()); return spend.configured && spend.limits.perTrade.kind !== "unset" && spend.limits.daily.kind !== "unset"; },
        rules: () => { const { head, revision } = rules().readConfirmedRevision(agentId, "solana");
          // Main-session decision (28 Nov 2026): under the judgment seam a judgment head's approval is read from the record, exactly as
          // the cockpit checklist reads it (privateRuleApproval); otherwise (production) the live execution options decide, as before.
          return { present: head.state !== "empty", automatic: revision !== null && (judgment.entries && privateJudgmentRevision(revision)
            ? privateRuleApproval(revision.compiled, revision.rules) === "automatic_within_limits"
            : isBehaviorRuleApprovalAutomatic(revision, liveOptions)) }; },
        sizing: async () => {
          const response = await brain().handleSizing(parsePrivateSizingRequest({ channel: "private_sizing", version: 1, id: randomUUID(),
            localProfileId: options.ownerId, instanceId, agentId, action: "status" }), signal);
          if (!response.ok || response.data.kind !== "status") throw new Error("sizing unavailable");
          return response.data.status.policy !== null;
        },
        armed: () => readRuntimeState(agentId)?.mode === "live_armed",
        // Delivery 3a-1: only under the judgment entries seam, and only for a judgment head (otherwise the facts JSON is unchanged).
        ...(judgment.entries ? { judgment: () => {
          const { revision } = rules().readConfirmedRevision(agentId, "solana");
          if (!privateJudgmentRevision(revision) || !revision) return null;
          const spend = ledger().status(agentId, Date.now()).limits;
          let sources = false;
          try { sources = (launchpads().subscription(agentId)?.launchpadIds.length ?? 0) > 0; } catch { sources = false; }
          let stop = false;
          try { stop = privateRuleStopLossStated({ compilerVersion: revision.compilerVersion, status: revision.compilationStatus, chain: revision.chain,
            source: revision.source, rules: revision.rules, rulesDigest: revision.rulesDigest, compiled: revision.compiled,
            compiledDigest: revision.compiledDigest, diagnostics: revision.diagnostics }); } catch { stop = false; }
          return { missing: [...(spend.perTrade.kind === "lamports" ? [] : ["per_trade_cap" as const]),
            ...(spend.daily.kind === "lamports" ? [] : ["daily_cap" as const]), ...(sources ? [] : ["sources" as const]),
            ...(stop ? [] : ["stop_loss" as const])] };
        } } : {}),
      })),
    });
    return privateBrain;
  };
  const brainObservation = (agentId: string): RunnerBrainObservation => {
    const observedRules = rules().observeConfirmedHead(agentId);
    try {
      if (closing || !store.isAvailable()) throw new Error("unavailable");
      return privateBrain?.observeBrain(observedRules, agentId) ?? Object.freeze({ version: 1, model: "locked",
        rules: observedRules, activity: "idle", lastTerminal: "none" });
    } catch {
      return Object.freeze({ version: 1, model: "unavailable", rules: observedRules, activity: "idle", lastTerminal: "none" });
    }
  };
  const intents = (): PrivateIntentService => {
    privateIntents ??= new PrivateIntentService({ directory: store.directory, localProfileId: options.ownerId,
      instanceId, agentIds: store.agentIds() ?? [], assertAvailable: () => {
        if (closing || !store.isAvailable()) throw new Error("private writer unavailable");
      }, readRuntime: (agentId) => store.control({ version: 1, id: randomUUID(), action: "status", agentId }).state,
      readRules: (agentId) => rules().readConfirmedRevision(agentId, "solana"),
      readEvidence: (agentId, refId, nowMs, signal) => brain().readIntentEvidence(agentId, refId, nowMs, signal) });
    return privateIntents;
  };
  // ---- A2a: the stored values the socket gate and the authority watermark compare against -----------------------------------------
  const readSizingPolicy = async (agentId: string, signal?: AbortSignal): Promise<PrivateBuyAmountPolicy | null> => {
    const response = await brain().handleSizing(parsePrivateSizingRequest({ channel: "private_sizing", version: 1, id: randomUUID(),
      localProfileId: options.ownerId, instanceId, agentId, action: "status" }), signal);
    if (!response.ok || response.data.kind !== "status") throw new Error("sizing unavailable");
    return response.data.status.policy;
  };
  const budgetStatus = async (agentId: string): Promise<PrivateModelBudgetStatus> => {
    const response = await brain().handleModelBudget(parsePrivateModelBudgetRequest({ channel: "private_model_budget", version: 1, id: randomUUID(),
      localProfileId: options.ownerId, instanceId, agentId, action: "status" }));
    if (!response.ok || response.data.kind !== "status") throw new Error("budget unavailable");
    return response.data.status;
  };
  const autonomyStatus = async (agentId: string, signal?: AbortSignal): Promise<PrivateAutonomyStatus> => {
    const response = await brain().handleAutonomy(parsePrivateAutonomyRequest({ channel: "private_autonomy", version: 1, id: randomUUID(),
      localProfileId: options.ownerId, instanceId, agentId, action: "status" }), signal);
    if (!response.ok || response.data.kind !== "status") throw new Error("call allowance unavailable");
    return response.data.status;
  };
  /** The launchpad baseline of the socket gate: only the local mirror exists (one signed query per exchange); revision 0 or a
   * subscription of another binding (or no lease to tell) is an empty baseline. */
  const launchpadBaseline = (agentId: string): readonly string[] => {
    const record = launchpads().subscription(agentId);
    const lease = runtimeBridge.activeLease(agentId);
    return record && record.revision > 0 && lease && record.bindingDigest === lease.bindingDigest ? record.launchpadIds : [];
  };
  /** Every current value the authority watermark covers (private-authority-seal.ts PrivateAuthorityCurrent). The model is the active
   * model, else the saved (vault) one, so a restart (model locked until unlocked) compares the same saved model. Throws when any of it
   * cannot be read (every caller fails closed). `ownerIdentity` (A2 security F1, the seal card's status only): see repinIdentity. */
  const authorityCurrent = async (agentId: string, signal?: AbortSignal, ownerIdentity?: PairingOwnerApprovalIdentity): Promise<PrivateAuthorityCurrent> => {
    const limits = ledger().status(agentId, Date.now()).limits;
    const sizing = await readSizingPolicy(agentId, signal);
    const { head, revision } = rules().readConfirmedRevision(agentId, "solana");
    const headProposal = head.revisionId ? rules().readHeadProposalKind(agentId, "solana") : null;
    const endpoint = solanaRpc().endpoint(agentId);
    const modelReply = brain().handle(parsePrivateBrainRequest({ channel: "private_brain", version: 1, id: randomUUID(), localProfileId: options.ownerId,
      instanceId, agentId, action: "model_status" }));
    const active = modelReply.ok ? modelReply.model : undefined; const vault = modelReply.ok ? modelReply.vault : undefined;
    if (!active || !vault || (active.state !== "ready" && vault.saved === "unavailable")) throw new Error("model unavailable");
    const model = active.state === "ready" ? { provider: active.provider, model: active.model }
      : vault.saved === true ? { provider: vault.provider, model: vault.model } : null;
    const budget = await budgetStatus(agentId);
    const autonomy = await autonomyStatus(agentId, signal);
    const subscription = launchpads().subscription(agentId);
    const price = budget.modelPrice;
    // A2: present only once a guardrails record (or an unreadable guardrails file) exists, so a legacy watermark stays v1 byte for byte.
    const signedGuardrails = guardrails().current(agentId, ownerIdentity);
    return { ...(signedGuardrails !== undefined ? { guardrails: signedGuardrails } : {}), caps: { perTrade: limits.perTrade, daily: limits.daily, perTradeBasis: limits.perTradeBasis, dailyBasis: limits.dailyBasis,
      // Stage K (D-20261202-02): sealed inside the caps, present only when set.
      ...(limits.openTotal ? { openTotal: limits.openTotal } : {}), ...(limits.dailyLoss ? { dailyLoss: limits.dailyLoss } : {}) },
      sizing: sizing ? { amountSol: sizing.amountSol, slippageBps: sizing.slippageBps } : null,
      rules: { revisionId: head.revisionId, parentRevisionId: revision ? revision.parentRevisionId : null, headProposal,
        approvalMode: revision ? (isBehaviorRuleApprovalAutomatic(revision, liveOptions) ? "automatic_within_limits" : "approval_required") : null },
      // A4a: only the owner endpoint is sealed. The version 2 gateway origin and path, the witness hosts and the enforcement constant are
      // compiled constants with no runtime override, and the gateway token is ephemeral and pinned to that origin: nothing to seal.
      // 0.13.0 seal decision (D-20261129-20, gateway mode): the STORED endpoint (a file an older version wrote) is still read and sealed
      // here, unchanged, although version 2 never reads it for RPC. This loosens nothing: comparePrivateAuthority is untouched, so a
      // file that is planted, changed or removed after the seal still reads as `rpc` looser (new buys held, exits-only arming) until the
      // owner re-seals with the passphrase, and a mismatch is never treated as covered. A kept file still matches its seal, so no
      // owner is asked to re-seal for a file that changed nothing, and a rollback to 0.12.0 (which reads the file again) computes the
      // same value. Feeding null here would also be non-loosening but would force every owner with an old file to re-seal now and
      // again after a rollback; skipping the comparison in gateway mode would loosen it and is not done.
      rpc: endpoint ? { url: endpoint.url } : null, model,
      budget: { dailyLimitMicroUsd: budget.policy.dailyLimitMicroUsd },
      modelPrice: price ? { provider: price.provider, model: price.model, inputMicroUsdPerMillion: price.inputMicroUsdPerMillion,
        outputMicroUsdPerMillion: price.outputMicroUsdPerMillion } : null,
      autonomy: { dailyCallLimit: autonomy.policy.dailyCallLimit },
      launchpads: { ids: subscription && subscription.revision > 0 ? [...subscription.launchpadIds] : [] } };
  };
  /** The watermark check of arming, the owner's entries resume and the entry choke point. Never throws: anything unreadable is
   * `state_unavailable` (never covered: arming then arms exits-only, so a corrupt vault or mirror never blocks stop-loss and take-profit,
   * while every new buy and entries_resume stay refused until it reads again). */
  const verifyAuthority = async (agentId: string, signal?: AbortSignal): Promise<PrivateAuthorityCheck> => {
    try {
      const current = await authorityCurrent(agentId, signal);
      const check = seals().verify(agentId, current);
      if (!check.ok) return check;
      // A2 latch (plan sections 2.2-2.3): sealed guardrails govern new buys only through the usage block of the spend ledger (v3, T5).
      // Until that block exists and verifies, a latched agent's new buys stay held; exits are never checked here.
      if (current.guardrails && !guardrailsUsageReady(agentId)) return { ok: false, code: "guardrails_unsealed" };
      // A2 (switched on): the legacy mode holds only after this run's recovery read answered that Balchemy has no guardrails record.
      if (guardrailsEnabled && !current.guardrails && guardrailsCheck.get(agentId) !== "none") return { ok: false, code: "guardrails_check_unavailable" };
      return check;
    } catch { return { ok: false, code: "state_unavailable" }; }
  };
  /** A2 T5: the v3 ledger's usage block verifies (its `guardrail_usage` tag and sums) and counts under the sealed latch (a block of an earlier
   * record is moved to it first, with the K2 reset). A missing, broken or newer block, or a latch that cannot be read, is not ready (new buys
   * held; the owner's rebuild_usage repairs a missing or broken one). */
  const guardrailsUsageReady = (agentId: string): boolean => {
    let sealed: PrivateGuardrailsSealed | null;
    try { sealed = seals().sealedGuardrails(agentId); } catch { return false; }
    return sealed !== null && ledger().syncUsage(agentId, usageLatch(sealed), Date.now()) === "ready";
  };
  /** The recovery read (plan section 2.2, H4) of one agent, switched on only: before arming, an entries resume and the seal step. A verified
   * record is stored, never sealed here: the watermark shows it as looser (new buys held, exits armed) until the owner's seal card installs
   * it with the passphrase (or a polled signature of a challenge this run opened seals it; a request never does, re-verify D2 N3). Never throws. */
  const recoverGuardrails = async (agentId: string, signal?: AbortSignal): Promise<void> => {
    if (!guardrailsEnabled) return;
    let found: PrivateGuardrailsSealed | null;
    try { found = await guardrails().recover(agentId, signal); }
    catch (error: unknown) {
      // G1 item 3: Balchemy answered, but its evidence did not verify here: said apart from no answer, so it never reads as a network problem.
      guardrailsCheckMiss.set(agentId, isRecord(error) && error.code === "approval_mismatch" ? "unverified" : "unanswered");
      guardrailsCheck.set(agentId, "unavailable"); return;
    }
    guardrailsCheck.set(agentId, found ? "found" : "none");
    // A2 security G1 item 3: the newest signed version Balchemy reports anchors entries and every seal write for the rest of this run (a
    // seal, mark and guardrails file put back together below it hold new buys; exits are never checked against it).
    if (found) { try { seals().noteGuardrailsReported(agentId, found); } catch { /* Closing: nothing is armed or sealed any more. */ } }
  };
  /** True when `sealed` (the verified latch) already holds `next` or a newer record of the same trading-wallet binding. */
  const guardrailsSealedAtLeast = (sealed: PrivateGuardrailsSealed | null, next: PrivateGuardrailsSealed): boolean =>
    sealed !== null && sealed.walletBindingId === next.walletBindingId && sealed.version >= next.version;
  /** The sealed latch version of the ACTIVE binding (0: none, or a latch of another binding): versions are per binding. */
  const guardrailsFloor = (agentId: string, sealed: PrivateGuardrailsSealed | null): number => {
    let active: { walletBindingId: string } | undefined;
    try { active = activeBinding(agentId); } catch { active = undefined; }
    return sealed && active && sealed.walletBindingId === active.walletBindingId ? sealed.version : 0;
  };
  /** Plan section 2.7 fourth re-seal path: a guardrails record verified against the pinned owner wallet re-seals only the guardrails field,
   * and only when it is newer than the sealed latch of its binding (or the seal is v1). No valid seal: nothing here (the owner's seal card
   * installs it). Never throws: the watermark then shows the record as looser until it is sealed. */
  const sealNewerGuardrails = async (agentId: string, record: PrivateGuardrailsSealed): Promise<void> => {
    try {
      if (closing || !seals().exists(agentId)) return;
      if (guardrailsSealedAtLeast(seals().sealedGuardrails(agentId), record)) return;
      // D2 F1: a new signed record is sealed at exactly its signed values (a new record resets the local values): an untagged local value
      // in the guardrails file is never sealed by this path.
      const next: PrivateGuardrailsSealed = { ...structuredClone(record), local: structuredClone(record.signed) };
      const current = await authorityCurrent(agentId);
      // A2 T5: a first latch seeds the usage block first (a failure seals nothing: the record stays looser, the seal card retries).
      seedGuardrailUsage(agentId, next);
      seals().sealGuardrails(agentId, next, current);
      // A later record moves the block to it (K2 reset) at once; otherwise the next authority check does.
      guardrailsUsageReady(agentId);
    } catch { /* The seal stays as it was. */ }
  };
  /** The entry choke point's refusal reason (null: covered). The stores keep their snapshot in memory once opened, but a record absent
   * at arm (an RPC, budget, launchpad or seal file) is probed on disk again at each read, so a file planted mid-run is caught here. */
  const entryAuthorityRefusal = async (agentId: string, signal?: AbortSignal): Promise<string | null> => {
    const check = await verifyAuthority(agentId, signal);
    return check.ok ? null : check.code;
  };
  /** Amendments section C re-seal, after a successful write of a gated frame (never on the byte-identical path): a valid seal the current
   * values still satisfy is re-sealed at them (a tightening, `onlyIfTighter`); after a PROVEN raising change it is re-sealed only when the
   * looser fields are exactly that frame's own fields (`fields`), so nothing else is ever sealed by the way; a looser launchpad field only
   * when the current mirror ids are within the proven frame's ids (`proven`), else the hold stays and the seal card shows it. A missing or invalid seal is
   * never created here (the owner's seal step is the only first seal), and a locked wallet leaves it as it was. Never throws.
   * A2 D2 F1: the sealed guardrails value is kept verbatim by every other channel's re-seal; `guardrailsLimits` (the owner socket's
   * gate-classified tighten or relax_within_signed frame only) re-seals the sealed record with exactly the frame's local values, and only
   * while the stored record is that same sealed record (never from the untagged file's local values, never another record).
   * Review K-2b: a looser `caps` field is re-sealed after a proven frame only when no kernel limit the frame did NOT set or clear
   * (`kernelKeys`: the keys the frame named) is removed or higher than its sealed value, so a limit dropped from the ledger outside Balchemy
   * is never sealed away by an unrelated per-buy or daily raise: the hold stays for the owner's seal card and the result is `kernel_held`
   * (the caller's reply says so). A key the frame named was compared with its sealed value at the gate too (review K-2b-R1), so a named
   * value looser than the seal is re-sealed only on a proof that key itself asked for. */
  const resealAuthority = async (agentId: string, fields: readonly PrivateAuthoritySealField[], proof: SocketProofPass,
    proven?: { launchpadIds: readonly string[] }, guardrailsLimits?: RunnerGuardrailsLimits,
    kernelKeys: readonly PrivateKernelLimitKey[] = []): Promise<"kernel_held" | undefined> => {
    if (!proof.gated || closing) return undefined;
    try {
      // No seal record (a partial one counts as present): nothing can be re-sealed here, so none of the other stores is read for it.
      if (!seals().exists(agentId)) return undefined;
      let current: PrivateAuthorityCurrent = await authorityCurrent(agentId);
      if (closing) return undefined;
      const sealStore = seals();
      if (guardrailsLimits) {
        const sealed = sealStore.sealedGuardrails(agentId);
        if (!sealed || !current.guardrails || !privateGuardrailsSameRecord(sealed, current.guardrails)) return undefined;
        current = { ...current, guardrails: { ...structuredClone(sealed), local: privateGuardrailsTighter(sealed.signed, guardrailsLimits) } };
      }
      const guardrailsFrame = guardrailsLimits ? { guardrailsFrame: true } : {};
      const check = sealStore.verify(agentId, current);
      // A2 T8 (K3 = a): while a signed bankroll amount hides the launchpad field from the comparison, a re-seal writes only launchpad ids
      // already sealed or named by this proven frame, so a Hub change is never sealed by the way (private-authority-seal.ts).
      const provenLaunchpadIds = proof.proven && proven ? proven.launchpadIds : [];
      if (check.ok) { sealStore.seal(agentId, current, { onlyIfTighter: true, provenLaunchpadIds, ...guardrailsFrame }); return undefined; }
      if (proof.proven && check.code === "authority_unsealed" && check.reason === "looser" && check.looser.every((field) => fields.includes(field))
        // The launchpad field is re-sealed only at ids the proven frame named: the mirror read now may already be another (proof-free) refresh.
        && (!check.looser.includes("launchpads") || (proven !== undefined && privateLaunchpadsWithinProven(current.launchpads.ids, proven.launchpadIds)))) {
        if (check.looser.includes("caps")) {
          // Review K-2b: the sealed caps (present while `caps` is looser; absent, nothing is sealed) against the current kernel limits.
          const sealedCaps = sealStore.status(agentId, current).sealedCaps;
          if (!sealedCaps) return undefined;
          for (const key of PRIVATE_KERNEL_LIMIT_KEYS) {
            if (!kernelKeys.includes(key) && kernelCapRaise(sealedCaps[key], current.caps[key])) return "kernel_held";
          }
        }
        sealStore.seal(agentId, current, { provenLaunchpadIds, ...guardrailsFrame });
      }
    } catch { /* The seal stays as it was: arming and new buys report authority_unsealed until the owner's seal step. */ }
    return undefined;
  };
  /** Plan section A2: the socket proof of one frame (owner socket only; never applyControl, which is also the Hub path). Order: classify
   * against the stored value; a frame that raises nothing passes without any passphrase check (no free oracle); a raising frame needs the
   * trading-wallet passphrase while the wallet is unlocked (`proof_required`, `passphrase_rejected`, `proof_throttled`), refuses
   * `wallet_locked` while it is locked and `state_unavailable` while it is held. No wallet: a frame that sets a watermark-sealed value is
   * allowed (bootstrap) only while no owner pin, authority seal or trading binding record exists for the agent (a moved envelope must not
   * open the exception); a one-shot frame is never exempt (`proof_required`). Enforced (the shipped constant since
   * A2a T4); with the requirement off (no shipped build) a frame without the field never reaches this and a supplied passphrase is still
   * checked while the wallet is unlocked. */
  const socketProof = async (frame: SocketProofFrame, signal: AbortSignal): Promise<{ ok: true; proven: boolean } | { ok: false; code: SocketProofRefusal }> => {
    let raising = true;
    if (frame.raises) { try { raising = await frame.raises(); } catch { raising = true; } }
    if (closing) return { ok: false, code: "closing" };
    if (classifySocketFrame(frame.channel, frame.action, () => raising) !== "raising") return { ok: true, proven: false };
    const lax = !proofEnforced;
    let wallet: TradingWalletStatus;
    try { wallet = tradingWallets().status(frame.agentId); } catch { return lax ? { ok: true, proven: false } : { ok: false, code: "state_unavailable" }; }
    if (wallet.state === "absent") {
      if (lax) return { ok: true, proven: false };
      // The bootstrap exemption covers only a stored setting the watermark seals (its first values before any wallet exists). A one-shot
      // frame (a position resolve or unmanage, a submission acknowledge_copy or close, an exit re-bind apply, entries_resume) acts on
      // trades a wallet made, so without a wallet it is never exempt: the proof it needs cannot be given yet.
      const entry = socketProofEntry(frame.channel, frame.action);
      if (!entry || (entry.kind !== "raising" && entry.kind !== "compare") || !Array.isArray(entry.authority)) return { ok: false, code: "proof_required" };
      // A pin, a seal or a trading binding record of this agent means a wallet existed: a moved or deleted envelope must not open the
      // exception (a held or unreadable record counts as present).
      let recorded = true;
      try { recorded = pins().exists(frame.agentId) || seals().exists(frame.agentId) || bindings().status(frame.agentId).state !== "unbound"; }
      catch { recorded = true; }
      return recorded ? { ok: false, code: "state_unavailable" } : { ok: true, proven: false };
    }
    if (wallet.state === "held") return lax ? { ok: true, proven: false } : { ok: false, code: "state_unavailable" };
    if (wallet.state === "locked") return lax ? { ok: true, proven: false } : { ok: false, code: "wallet_locked" };
    if (frame.passphrase === undefined) return { ok: false, code: "proof_required" };
    try { await tradingWallets().verifyPassphrase(frame.agentId, frame.passphrase, signal); }
    catch (error: unknown) { return { ok: false, code: proofRefusal(error) }; }
    // A verified proof covers this frame whatever the stored value became meanwhile; the CAS of each service pins the rest.
    if (closing) return { ok: false, code: "closing" };
    return { ok: true, proven: true };
  };
  /** A2 security F1 (plan decision (a) of 25 Nov 2026): the owner identity the seal card re-pins when the sealed owner pin does not verify
   * (missing, broken, or another pairing) while a guardrails record is stored but unreadable (a lost pin makes every guardrails record
   * unverifiable), or G3: no guardrails file is stored although a latch was seen (the recovery read needs the pin too): the plaintext pairing record the card shows and pins. Undefined otherwise (legacy mode, a verifying pin, a locked wallet,
   * a readable or no record), so every other card is exactly as before. Never throws. */
  const repinIdentity = (agentId: string): PairingOwnerApprovalIdentity | undefined => {
    try {
      const stored = guardrails().current(agentId);
      // A2 security G3: with no guardrails file at all (undefined) the pin is just as lost for the recovery read, which needs it; that applies
      // only once a latch was seen (this run, or the persisted mark), so a first-ever pin of an agent without guardrails is unchanged.
      if (stored === undefined ? !(guardrailsEnabled && seals().latchSeen(agentId)) : (!guardrailsMode(agentId) || stored !== null)) return undefined;
      try { pins().identity(agentId); return undefined; }
      catch (error: unknown) {
        const code = isRecord(error) ? error.code : undefined;
        if (code !== "owner_pin_missing" && code !== "owner_pin_invalid" && code !== "owner_pin_mismatch") return undefined;
      }
      return readPairingOwnerApprovalIdentity({ directory: store.directory, localProfileId: options.ownerId, agentId });
    } catch { return undefined; }
  };
  /** Plan section B3 (amendments section C): the owner's seal step. `status` shows what the card shows; `seal` needs the trading-wallet
   * passphrase regardless of PRIVATE_SOCKET_PROOF_ENFORCED, re-reads everything and refuses any difference from what was shown, then pins
   * the owner wallet and seals the settings in one synchronous section (nothing is written when any check fails). A2 security F1: while
   * repinIdentity applies, the card shows the guardrails checked against the pairing record it pins, and the seal writes the pin FIRST
   * (after the passphrase and the card's own pairing checks), then runs the recovery read and re-reads the guardrails under the new pin; a
   * later refusal then leaves only that pin written. Otherwise (switched on) a seal whose recovery read ran without a verifying pin (a fresh
   * agent's first seal) runs that read once more after the pin and the watermark are written; it seals nothing. */
  const ownerPinExchange = async (request: PrivateOwnerPinRequest, signal: AbortSignal): Promise<PrivateOwnerPinResponse> => {
    const refusedWith = (error: unknown): PrivateOwnerPinResponse => {
      const code = isRecord(error) ? error.code : undefined;
      return privateOwnerPinFailure(request, typeof code === "string" && (PRIVATE_OWNER_PIN_CHANNEL_ERRORS as readonly string[]).includes(code)
        ? code as PrivateOwnerPinChannelError : "state_unavailable");
    };
    const agentId = request.agentId;
    try {
      const pinStore = pins(); const sealStore = seals();
      if (request.action === "status") {
        const current = await authorityCurrent(agentId, signal, repinIdentity(agentId));
        return privateOwnerPinSuccess(request, { kind: "status", pin: pinStore.status(agentId), authority: sealStore.status(agentId, current) });
      }
      const wallet = tradingWallets().status(agentId);
      if (wallet.state === "absent") return privateOwnerPinFailure(request, "wallet_missing");
      if (wallet.state === "held") return privateOwnerPinFailure(request, "state_unavailable");
      if (wallet.state === "locked") return privateOwnerPinFailure(request, "wallet_locked");
      if (request.passphrase === undefined) return privateOwnerPinFailure(request, "proof_required");
      try { await tradingWallets().verifyPassphrase(agentId, request.passphrase, signal); }
      catch (error: unknown) { return privateOwnerPinFailure(request, proofRefusal(error)); }
      // A2 security G1 item 5: a held anti-rollback mark file refuses every seal write; named before anything (the pin included) is written.
      if (sealStore.markHeld(agentId)) return privateOwnerPinFailure(request, "authority_mark_held");
      const pinFields = { ownerAddress: request.ownerAddress, bindingDigest: request.bindingDigest, frontendOrigin: request.frontendOrigin,
        serverAgentId: request.serverAgentId, chainId: request.chainId, runnerFingerprint: request.runnerFingerprint };
      // A2 security F1: a lost or broken pin makes the guardrails unverifiable and every repair path needs the pin, so the card's pin is written
      // first (its own checks of every shown pairing field apply) and the guardrails are re-read under it below.
      let pin: ReturnType<PrivateOwnerPins["seal"]> | undefined;
      if (repinIdentity(agentId)) pin = pinStore.seal(agentId, pinFields);
      // PLAN-A2 T11 observation: the recovery read needs a verifying pin; without one (a fresh legacy agent's first seal) it never reaches
      // Balchemy, so it is run once more after this step wrote the pin (below).
      let pinVerified = true;
      if (guardrailsEnabled) { try { pinStore.identity(agentId); } catch { pinVerified = false; } }
      // A2 (switched on): the recovery read first, so a newer signed record Balchemy holds is stored (then shown: the digest the card showed no
      // longer matches, and the card opens again with it) and an older record put back on disk is never sealed over it.
      await recoverGuardrails(agentId, signal);
      const current = parsePrivateAuthorityCurrent(await authorityCurrent(agentId, signal));
      if (closing) return privateOwnerPinFailure(request, "closing");
      // A2 latch: an unreadable guardrails state is never sealed (only a new signature repairs it); refused before the pin is written (unless the
      // F1 re-pin above wrote it: a new request can then be opened under it).
      if (current.guardrails === null) return privateOwnerPinFailure(request, "guardrails_unsealed");
      // A2 security F3: a run that saw a sealed latch (F2: also an earlier run, through the persisted mark) never seals a state without guardrails
      // while the recovery read has not answered that Balchemy holds none (both files removed: the seal step must not drop the stop cap).
      if (guardrailsEnabled && current.guardrails === undefined && guardrailsCheck.get(agentId) !== "none" && sealStore.latchSeen(agentId)) {
        return privateOwnerPinFailure(request, "guardrails_check_unavailable");
      }
      // A2 D2 F6: the recovery read did not answer, so a newer record Balchemy may hold is unknown: a record on disk that no verified sealed
      // latch already covers (at least its version for its binding) is never sealed then (it could be an older record put back).
      if (guardrailsEnabled && current.guardrails && guardrailsCheck.get(agentId) === "unavailable") {
        let covered = false;
        try { covered = guardrailsSealedAtLeast(sealStore.sealedGuardrails(agentId), current.guardrails); } catch { covered = false; }
        if (!covered) return privateOwnerPinFailure(request, "guardrails_check_unavailable");
      }
      // Synchronous from here: the shown settings, then the pin (it re-reads the pairing record, checks every shown pairing field (address,
      // digest, Hub origin, Hub agent id, network id, runner key fingerprint)), then the watermark at exactly the values just compared.
      if (privateAuthorityViewDigest(privateAuthorityView(current)) !== request.authorityDigest) return privateOwnerPinFailure(request, "shown_mismatch");
      // A2 T5: sealing a first guardrails record seeds the usage block first (before the pin is written; nothing is sealed when it fails).
      if (current.guardrails) {
        try { seedGuardrailUsage(agentId, current.guardrails); } catch { return privateOwnerPinFailure(request, "state_unavailable"); }
      }
      pin ??= pinStore.seal(agentId, pinFields);
      let authority: ReturnType<PrivateAuthoritySeals["seal"]>;
      // The pin is already written: a watermark that could not be written leaves an unknown outcome (the card shows the status again).
      try { authority = sealStore.seal(agentId, current, { shownDigest: request.authorityDigest }); }
      catch (error: unknown) {
        // A2: the seal refused to drop the guardrails latch or move it to an older record (nothing of the seal was written).
        const code = isRecord(error) ? error.code : undefined;
        return privateOwnerPinFailure(request, code === "guardrails_unsealed" || code === "authority_mark_held" ? code : "write_outcome_unknown");
      }
      // PLAN-A2 T11 observation: the read above ran without a verifying pin, so it could not answer; it runs once under the pin just written,
      // so a legacy agent Balchemy holds no record for is not held until a second seal step. Nothing here is sealed: an unanswered read keeps
      // legacy buys held (guardrails_check_unavailable); a record found is stored and shown as looser (new buys held) until the seal card
      // installs it.
      if (guardrailsEnabled && !pinVerified && guardrailsCheck.get(agentId) === "unavailable") await recoverGuardrails(agentId, signal);
      // A2 security G1 item 3 (display only): sealed under guardrails while this exchange's recovery read did not count (F6 let it through
      // only because the sealed latch already covers the record on disk).
      const serverCheck = current.guardrails ? guardrailsServerCheck(agentId) : undefined;
      try { return privateOwnerPinSuccess(request, { kind: "sealed", pin, authority, ...(serverCheck ? { serverCheck } : {}) }); }
      catch { return privateOwnerPinFailure(request, "write_outcome_unknown"); }
    } catch (error: unknown) { return refusedWith(error); }
  };
  /** A2 guardrails channel (plan section 2.7), after the socket gate. `request`: the recovery read (a newer record not sealed yet refuses
   * `authority_unsealed`: the seal card installs it, re-verify D2 N3), a re-check of an unproven frame against what is sealed now (looser: `proof_required`), then one create at the next version.
   * `poll`: verified against the pinned owner wallet, stored, then sealed through the fourth path. `tighten` / `relax_within_signed`: the local
   * values, then the re-seal of a gated save. `settle_unaccounted` / `rebuild_usage`: the usage block arrives with T5. Never throws. */
  /** A2 T7: the usage block under the SEALED latch for `status` (the panel and the settle list): null without a latch or when the block
   * cannot be read or checked now (a locked wallet), never a guessed 0. Unaccounted: open entries no open position carries. Never throws. */
  const guardrailsStatusUsage = (agentId: string): PrivateGuardrailsStatusUsage | null => {
    try {
      if (!seals().sealedGuardrails(agentId)) return null;
      const view = ledger().usageView(agentId);
      if (!view) return null;
      const tracked = new Set((positions()?.positions(agentId) ?? []).filter((item) => item.state !== "closed").map((item) => item.entry.reservationId));
      // D3 F4: a buy still in flight or awaiting its position is not unaccounted.
      for (const id of usageInFlight(agentId)) tracked.add(id);
      const open = (ledger().usageOpenEntries(agentId) ?? []).filter((item) => !tracked.has(item.reservationId));
      return { ...view, unaccounted: open.slice(0, PRIVATE_GUARDRAILS_UNACCOUNTED_MAX),
        unaccountedMore: Math.max(0, open.length - PRIVATE_GUARDRAILS_UNACCOUNTED_MAX) };
    } catch { return null; }
  };
  /** A2 T7 `stop_preview` (read only; plan sections 2.5 and 2.7, M8): what a stop-loss guardrail of `next` does to each open position at the
   * exit worker's last complete valuation (no new price is read and the worker is never started for it). The current stop is the one the
   * exit applies now (the snapshot capped by the sealed guardrail); the next one is the snapshot capped by `next`. No valuation, one for
   * other units or an old one: `unknown` (it may sell). It never feeds the socket gate's class (that counts open trades only). */
  const guardrailsStopPreview = (agentId: string, next: number, nowMs: number): { items: PrivateGuardrailsStopPreviewItem[]; more: number } => {
    const open = (positions()?.positions(agentId) ?? []).filter((item) => item.state !== "closed");
    let sealedStop: number | null = null;
    try { sealedStop = guardrailStop(agentId, null)?.maxStopLossBps ?? null; } catch { sealedStop = null; }
    const items = open.map((position): PrivateGuardrailsStopPreviewItem => {
      // Delivery 3a-1: a position read with no automatic stop (null) shows its current stop as none; the candidate guardrail is its next one.
      const stopBps = privateCappedExit(position.exit, sealedStop).stopLossBps;
      const nextStopBps = privateCappedExit(position.exit, next).stopLossBps ?? next;
      const valuation = exitWorker?.valuation(agentId, position.positionId);
      const base = { tokenMint: position.tokenMint, costLamports: position.costLamports, stopBps, nextStopBps };
      if (!valuation) return { ...base, outcome: "unknown", valueLamports: null, observedAt: null };
      const seen = { valueLamports: valuation.valueLamports, observedAt: valuation.observedAtMs };
      const remaining = BigInt(position.remainingUnits); const original = BigInt(position.originalUnits);
      if (valuation.units !== position.remainingUnits || remaining <= 0n || nowMs - valuation.observedAtMs > PRIVATE_GUARDRAILS_PREVIEW_MAX_AGE_MS) {
        return { ...base, outcome: "unknown", ...seen };
      }
      // private-exit-triggers.ts: norm = floor(value x original / remaining); stop-loss when norm x 10000 <= cost x (10000 - stop).
      const norm = BigInt(valuation.valueLamports) * original / remaining;
      const sells = norm * 10_000n <= BigInt(position.costLamports) * BigInt(10_000 - nextStopBps);
      return { ...base, outcome: sells ? "sells" : "keeps", ...seen };
    });
    return { items: items.slice(0, PRIVATE_GUARDRAILS_PREVIEW_MAX), more: Math.max(0, items.length - PRIVATE_GUARDRAILS_PREVIEW_MAX) };
  };
  const guardrailsExchange = async (request: PrivateGuardrailsRequest, gate: SocketProofPass, signal: AbortSignal): Promise<PrivateGuardrailsResponse> => {
    const agentId = request.agentId;
    const refused = (error: unknown): PrivateGuardrailsResponse => {
      const code = isRecord(error) ? error.code : undefined;
      return privateGuardrailsFailure(request, typeof code === "string" && (PRIVATE_GUARDRAILS_CHANNEL_ERRORS as readonly string[]).includes(code)
        ? code as PrivateGuardrailsChannelError : "state_unavailable");
    };
    try {
      const guardrailStore = guardrails();
      if (request.action === "status") {
        const current = guardrailStore.current(agentId);
        return privateGuardrailsSuccess(request, { kind: "status", status: { enabled: guardrailsEnabled, mode: guardrailsMode(agentId) ? "guardrails" : "legacy",
          check: guardrailsCheck.get(agentId) ?? null, signed: guardrailStore.signed(agentId), effective: guardrailsStatusEffective(agentId, current),
          usage: guardrailsStatusUsage(agentId) } });
      }
      if (!guardrailsEnabled) return privateGuardrailsFailure(request, "guardrails_unavailable");
      if (request.action === "stop_preview") {
        const preview = guardrailsStopPreview(agentId, request.maxStopLossBps, Date.now());
        return privateGuardrailsSuccess(request, { kind: "stop_preview", items: preview.items, more: preview.more });
      }
      if (request.action === "settle_unaccounted" || request.action === "rebuild_usage") {
        // A2 T5 (plan sections 2.3, 2.7): both after the passphrase proof, under a verified sealed latch only.
        const sealed = seals().sealedGuardrails(agentId);
        if (!sealed) return privateGuardrailsFailure(request, "not_signed");
        if (request.action === "rebuild_usage") {
          const usage = ledger().rebuildUsage(agentId, usageLatch(sealed), usageHoldings(agentId), Date.now());
          return privateGuardrailsSuccess(request, { kind: "usage", usage });
        }
        // Only an entry no open position carries (a position the ledger tracks settles through its exits). D3 F4: nor one whose buy is still in
        // flight or awaits its position (it will open one); an unreadable journal refuses (state_unavailable).
        const tracked = (positions()?.positions(agentId).some((item) => item.state !== "closed" && item.entry.reservationId === request.reservationId) ?? false)
          || usageInFlight(agentId).has(request.reservationId);
        if (tracked) return privateGuardrailsFailure(request, "usage_entry_tracked");
        return privateGuardrailsSuccess(request, { kind: "usage", usage: ledger().settleUnaccounted(agentId, request.reservationId, Date.now()) });
      }
      if (request.action === "request") {
        const limits = request.limits;
        const link = await guardrailStore.request(agentId, limits, signal, async (recovered) => {
          guardrailsCheck.set(agentId, recovered ? "found" : "none");
          // D1 F2, re-verify D2 N3: a newer record Balchemy holds (stored by the recovery read) is never sealed by a request: the owner was
          // shown only the new request's values, never the recovered ones. It refuses authority_unsealed (nothing is created), so the client
          // opens the seal card, which shows the recovered values and seals them with the passphrase, then sends the request again.
          if (recovered && !guardrailsSealedAtLeast(seals().sealedGuardrails(agentId), recovered)) throw new PrivateGuardrailsSocketRefusal("authority_unsealed");
          const sealed = seals().sealedGuardrails(agentId);
          // The frame was classified before the read: one that is looser than what is sealed now needs the proof it did not carry.
          if (!gate.proven && proofEnforced && privateGuardrailsRequestRaises(sealed, limits)) throw new PrivateGuardrailsSocketRefusal("proof_required");
          return guardrailsFloor(agentId, sealed);
        });
        // D2 F3: only a challenge this daemon run opened through the socket gate is sealed when its signature arrives.
        const opened = gatedChallenges.get(agentId) ?? [];
        gatedChallenges.set(agentId, [...opened.filter((id) => id !== link.challengeId), link.challengeId].slice(-GATED_CHALLENGES_MAX));
        return privateGuardrailsSuccess(request, { kind: "link", link });
      }
      if (request.action === "poll") {
        let floor = 0;
        try { floor = guardrailsFloor(agentId, seals().sealedGuardrails(agentId)); } catch { floor = 0; }
        const state = await guardrailStore.poll(agentId, request.challengeId, floor, signal);
        if (state !== "approved") return privateGuardrailsSuccess(request, { kind: "poll", state });
        const current = guardrailStore.current(agentId);
        if (current) {
          guardrailsCheck.set(agentId, "found");
          // D2 F3: a challenge opened elsewhere (another process, or before a restart) is stored, never sealed here: the seal card shows it.
          if ((gatedChallenges.get(agentId) ?? []).includes(request.challengeId)) await sealNewerGuardrails(agentId, current);
        }
        // D2 F5: `sealed` only when the verified sealed latch now holds this record (the client says "sealed" only then).
        let sealed = false;
        try { sealed = !!current && guardrailsSealedAtLeast(seals().sealedGuardrails(agentId), current); } catch { sealed = false; }
        return privateGuardrailsSuccess(request, { kind: "poll", state, sealed });
      }
      const saved = request.action === "tighten" ? guardrailStore.tighten(agentId, request.limits) : guardrailStore.relax(agentId, request.limits);
      await resealAuthority(agentId, ["guardrails"], gate, undefined, request.limits);
      // Re-verify D2 N4: the receipt answers what is in force (the sealed latch's effective values while one verifies) and `sealed`: true only
      // when the verified latch now holds exactly the saved values of this same record (the re-seal may seal nothing: another record is
      // stored, another field is looser than the seal, no seal record, a locked wallet).
      const after = guardrailStore.current(agentId);
      let sealed = false;
      // A2 security F4: whether `effective` is what is in force (a sealed latch verifies now); otherwise it is only the saved values.
      let inForceKnown = false;
      try {
        const latch = seals().latchRecorded(agentId) ? seals().sealedGuardrails(agentId) : null;
        inForceKnown = !!latch && !!after;
        sealed = !!latch && !!after && privateGuardrailsSameRecord(latch, after)
          && JSON.stringify(privateGuardrailsEffective(latch)) === JSON.stringify(saved);
      } catch { sealed = false; inForceKnown = false; }
      return privateGuardrailsSuccess(request, { kind: "applied", effective: guardrailsStatusEffective(agentId, after) ?? saved, sealed, inForceKnown });
    } catch (error: unknown) { return refused(error); }
  };
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => { resolveClosed = resolve; });
  const applyControl = (request: RunnerRequest): RunnerResponse => {
    const prior = request.action === "stop" || request.action === "pause" ? store.lookupControlReceipt(request) : undefined;
    const result = store.control(request);
    // A historical receipt is not a new stop. Both CLI and web use this path,
    // so replaying an old stop after resume cannot cancel a newer private job.
    if (result.ok && prior?.kind === "missing") {
      try { privateBrain?.cancelAgent(request.agentId); } catch { /* The control receipt remains durable. */ }
    }
    // The next heartbeat reports the new state now (a disarm must not wait for the heartbeat interval).
    if (result.ok && request.action !== "status") { runtimeBridge.nudge(request.agentId); protectionChanged(); }
    return result;
  };
  // An RPC change of an armed agent without an open or unsettled trade disarms it first; still armed refuses the change.
  const disarmForChange = (agentId: string): boolean => privateDisarmForOwnerChange(agentId, readRuntimeState, applyControl);
  // Owner decision of 17 Nov 2026: a change to rules, caps or sizing of an armed agent pauses new entries only (exits keep
  // running) and resumes them after a confirmed save when every entry prerequisite still holds (private-change-entries.ts). The
  // config guard (beginConfig) is held from before the hold until after the release. No brain job is cancelled here: the cockpit
  // chat may be the one making the change; the version bump already ends any in-flight signal job (runtime_changed).
  const changeHolds = new PrivateChangeHolds({ readState: readRuntimeState,
    hold: (agentId) => store.holdEntries(agentId),
    release: (agentId, expectedVersion) => store.releaseEntries(agentId, expectedVersion),
    check: (agentId) => arming().entriesResumeRefusal(agentId),
    onChanged: (agentId) => runtimeBridge.nudge(agentId),
    exitsOnly: (agentId) => armingService?.exitsOnlyHeld(agentId) === true });
  // Positions open, pending an exit, held or not opened yet, plus unfinished trades and open reservations: what an RPC change of an
  // armed agent could leave without its stop-loss. Throws when any of it cannot be read (the change is then refused).
  const tradeExposure = (agentId: string): number => {
    const summary = recovery()?.summary(agentId);
    submissions();
    const attempts = submissionJournal?.list(agentId);
    if (!attempts) throw new Error("journal unavailable");
    const open = summary ? summary.open + summary.pending + summary.held + summary.unopened : 0;
    // 0.13.0 B4: a one-off buy that is running (written before its reservation and attempt) counts too; a submitted one is counted through the
    // journal and the ledger above. An unreadable record store throws (the caller refuses).
    const adhocRunning = adhocRecords()?.read(agentId).filter((item) => item.state === "running").length ?? 0;
    return open + privateSubmissionArmingCounts(attempts).unfinished + ledger().status(agentId, Date.now()).open.length + adhocRunning;
  };
  /** Delivery 3a-1 (M9, blocking fix): a judgment head cannot be armed in 3a-1, not even for exits only, and a restart disarms. So the first
   * AI-mode revision after a legacy (or empty) head is refused while the agent is armed, has a position that is not closed, an unfinished
   * buy or sell or an open reservation (tradeExposure), or an unsettled DCA add: no open position may lose its automatic sells to a head it
   * cannot arm. A switch back to legacy is never refused. Decided from the stored proposal; a state that cannot be read refuses.
   * Delivery 3a-2 (T5b): only while the judgment execution switch is off. With it on a judgment head can be armed, so an open legacy position
   * keeps its exit snapshot and its automatic sells, so only a head without the owner's typed worst-case stop (T5d, D-20261129-07; arming
   * refuses it) is refused while a position is open (judgment_stop_required). D-20261129-29 (N1): in guardrails mode a judgment head arms
   * for exits only and never buys, so its strategy change is refused while anything is open (judgment_guardrails_open). */
  const judgmentSwitchRefusal = (agentId: string, chain: "solana" | "base", proposalId: string): "positions_open" | "judgment_stop_required"
    | "judgment_disarm_required" | "judgment_guardrails_open" | "state_unavailable" | null =>
    privateJudgmentSwitchRefusal({ switches: () => rules().readJudgmentSwitch(agentId, chain, proposalId),
      armed: () => privateJudgmentArmed(readRuntimeState(agentId)),
      exposure: () => tradeExposure(agentId),
      dcaUnsettled: () => dcaRecords()?.read(agentId).adds.some(privateDcaAddUnsettled) === true,
      // T5d (D-20261129-07): with execution on, a switch without the owner's typed stop is refused while anything legacy is still open.
      // Review F1: every confirm of a judgment head (also AI to AI and a judgment rollback) is checked, not only the switch.
      // D-20261129-30 (review A F-2): an AI-mode strategy change (not an approval setting) of an armed agent is refused before any hold.
      // D-20261129-29 (N1): the same guardrails mode arming reads (never throws; an unreadable guardrails file reads as guardrails mode).
      ...(judgment.execution === true ? { ownerStop: () => rules().readJudgmentOwnerStop(agentId, chain, proposalId),
        judgmentHead: () => rules().readJudgmentHead(agentId, chain, proposalId),
        strategyChange: () => rules().readProposalKind(agentId, chain, proposalId).kind !== "approval",
        guardrailsMode: () => guardrailsMode(agentId) } : {}) });
  /** The saved reply of a change with its entries outcome attached when the agent was armed (otherwise unchanged). Never throws. */
  const settleChange = <T>(change: PrivateChangeHold | undefined, saved: boolean, response: T, attach: (entries: PrivateChangeEntries) => T): T => {
    if (!change) return response;
    const entries = change.finish(saved);
    if (!saved || !entries) return response;
    try { return attach(entries); } catch { return response; }
  };
  /** Owner decision of 19 Nov 2026: adds an agent to this running daemon (owner socket only). The control snapshot is written first
   * (what a restart reads), then every per-agent store and worker ALREADY BUILT learns the id; one built later reads it from
   * store.agentIds() like every agent. The new agent is shadow, idle and unarmed at version 1; no other agent's state, version, entries,
   * arming, keys, positions, reservations or keep-awake need changes, and nothing is rebuilt. Synchronous from the write to the reply:
   * no other request (another agent's arm, owner change or exit pass) interleaves, and nothing is held across an await. Each extension
   * is idempotent, so registering an existing id also completes any extension an earlier attempt missed (and changes nothing else).
   * Removal is not supported. */
  const registerAgent = (request: RunnerRegisterRequest): RunnerResponse => {
    const result = store.registerAgent(request.agentId);
    if (result.kind === "refused") return failure(request.id, result.error);
    // Stores first, then the services over them, then the workers (the exit and execution workers run the new agent's first pass at
    // once, reading the stores above), then the Hub bridges.
    const extended: ReadonlyArray<{ addAgent(agentId: string): void } | undefined> = [decisionOutbox, solanaRpcSettings, balchemyRpc,
      tradingKeystore, ownerPinStore, authoritySealStore, guardrailsStore, tradingBindings, spendLedger, positionLedger, submissionJournal, executionIntents, dcaStore, adhocStore, spendCapProposalStore, ownerApprovalStore, launchpadStore,
      kernelDayLossStore,
      privateRules, privateBrain, privateIntents, submissionService, armingService, positionRecovery, executionWorker, exitWorker, positionReviewer,
      autoBind, ceilingWorker, runtimeBridge, controlBridge, signalsBridge, decisionReports];
    let complete = true;
    // A store that could not learn the id keeps refusing it (unknown_agent): fail closed for that store only; a retry completes it.
    for (const target of extended) { try { target?.addAgent(request.agentId); } catch { complete = false; } }
    if (!complete) return failure(request.id, "state_unavailable");
    // The new agent's first heartbeat (not paired yet) goes out with the next poll.
    if (result.kind === "added") runtimeBridge.nudge(request.agentId);
    return { version: 1, id: request.id, ok: true, state: result.state, registration: result.kind };
  };
  const daemonState = (): RunnerDaemonState => ({ instanceId, process: closing ? "stopping" : "running", pairing: "unpaired", brain: "not_attached", execution: "unavailable", armed: false });
  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    if (closing || connections.size >= MAX_CONNECTIONS) { socket.destroy(); return; }
    connections.add(socket);
    let deadline = setTimeout(() => socket.destroy(), CONNECTION_TIMEOUT_MS);
    deadline.unref();
    const reader = new FrameReader();
    let finished = false;
    const reply = (response: RunnerResponse | PrivateBrainResponse | PrivateRuleResponse | PrivateIntentResponse | PrivateSignalResponse
      | PrivateAutonomyResponse | PrivateModelBudgetResponse | PrivateSizingResponse | PrivateTradingWalletResponse | PrivateSolanaRpcResponse | PrivateTradingBindingResponse
      | PrivateSubmissionResponse | PrivateArmingResponse | PrivatePositionResponse | PrivateSetupResponse | PrivateLaunchpadResponse
      | PrivateExitRebindResponse | PrivateOwnerPinResponse | PrivateGuardrailsResponse): void => {
      if (finished || socket.destroyed) return;
      finished = true;
      socket.end(encodeFrame(response), () => socket.destroy());
    };
    // A2a: the gate's passphrase check ends with this connection.
    const proofAbort = new AbortController();
    socket.setTimeout(CONNECTION_TIMEOUT_MS, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("close", () => { clearTimeout(deadline); connections.delete(socket); proofAbort.abort(); });
    /** A frame that carries a proof gets the arming deadline (one serialized scrypt); a branch's own longer deadline is set after it. */
    const proofDeadline = (): void => {
      clearTimeout(deadline);
      deadline = setTimeout(() => socket.destroy(), PRIVATE_ARMING_TIMEOUT_MS);
      deadline.unref(); socket.setTimeout(PRIVATE_ARMING_TIMEOUT_MS);
    };
    /** Plan section A2 in one place for every gated branch: after the branch's binding checks, before any side effect. A frame without a
     * proof field runs synchronously, exactly as before, when the requirement is off or its action raises nothing by definition; anything
     * else waits for `socketProof`. `run` strips the field and re-parses before beginConfig, a change hold, a disarm or the service. */
    const gated = (frame: SocketProofFrame, refuse: (code: SocketProofRefusal) => void, run: (proof: SocketProofPass) => void): void => {
      const entry = socketProofEntry(frame.channel, frame.action);
      const fixed = entry !== undefined && entry.kind !== "raising" && entry.kind !== "compare";
      if (frame.passphrase === undefined && (!proofEnforced || fixed)) { run({ gated: false, proven: false }); return; }
      if (frame.passphrase !== undefined) proofDeadline();
      void socketProof(frame, proofAbort.signal).then((outcome) => {
        if (!outcome.ok) { refuse(outcome.code); return; }
        try { run({ gated: true, proven: outcome.proven }); } catch { refuse("state_unavailable"); }
      }, () => refuse("state_unavailable"));
    };
    socket.on("data", (chunk: Buffer) => {
      if (finished) return;
      try { reader.push(chunk); }
      catch { reply(failure(null, "invalid_request")); }
    });
    socket.on("end", () => {
      if (finished) return;
      try {
        const raw: unknown = reader.finish();
        if (typeof raw === "object" && raw !== null && "channel" in raw && raw.channel === "private_keep_awake") {
          // Phase 1 keep-awake readback (read-only: no agent, no secret, nothing changes). Its frame is answered here directly.
          let answer: PrivateKeepAwakeResponse;
          try {
            const request = parsePrivateKeepAwakeRequest(raw);
            answer = privateKeepAwakeReply(raw, closing ? "closing" : request.localProfileId !== options.ownerId ? "profile_conflict"
              : request.instanceId !== instanceId ? "instance_conflict" : keepAwake ? keepAwake.status() : "state_unavailable");
          } catch { answer = privateKeepAwakeReply(raw, "invalid_request"); }
          if (!finished && !socket.destroyed) { finished = true; socket.end(encodeFrame(answer), () => socket.destroy()); }
          return;
        }
        if (typeof raw === "object" && raw !== null && "channel" in raw && raw.channel === "private_trading_wallet") {
          // The frame carries an envelope or a passphrase, never a secret key. Nothing here is logged.
          const request = parsePrivateTradingWalletRequest(raw);
          if (closing) { reply(privateTradingWalletFailure(request, "closing")); return; }
          if (request.localProfileId !== options.ownerId) { reply(privateTradingWalletFailure(request, "profile_conflict")); return; }
          if (request.instanceId !== instanceId) { reply(privateTradingWalletFailure(request, "instance_conflict")); return; }
          // Lock must reach a keystore that may hold a key even when the control store is held;
          // the keystore checks its own fixed agent list and clears the key before any other check.
          const lockExisting = request.action === "lock" && tradingKeystore !== undefined;
          if (!lockExisting && !store.agentIds()?.includes(request.agentId)) { reply(privateTradingWalletFailure(request, "unknown_agent")); return; }
          if (request.action === "unlock") {
            // scrypt N=2^17 is serialized in the keystore; give it a bounded, longer deadline.
            clearTimeout(deadline);
            deadline = setTimeout(() => socket.destroy(), TRADING_WALLET_UNLOCK_TIMEOUT_MS);
            deadline.unref(); socket.setTimeout(TRADING_WALLET_UNLOCK_TIMEOUT_MS);
          }
          let keystore: PrivateTradingKeystore;
          try { keystore = tradingWallets(); } catch { reply(privateTradingWalletFailure(request, "state_unavailable")); return; }
          const operation = new AbortController(); const abort = (): void => operation.abort();
          socket.once("close", abort);
          void keystore.handle(request, operation.signal).then(reply,
            () => reply(privateTradingWalletFailure(request, "state_unavailable"))).finally(() => {
            socket.off("close", abort);
            // The next heartbeat reports the new lock state now, not at the next interval (Hub's restart-lock warning).
            if (request.action !== "status" && !closing) runtimeBridge.nudge(request.agentId);
          });
          return;
        }
        if (typeof raw === "object" && raw !== null && "channel" in raw && raw.channel === "private_trading_binding") {
          // Public binding facts only; proofs and signatures stay inside the SDK exchange and are never logged or replied.
          const request = parsePrivateTradingBindingRequest(raw);
          if (closing) { reply(privateTradingBindingFailure(request, "closing")); return; }
          if (request.localProfileId !== options.ownerId) { reply(privateTradingBindingFailure(request, "profile_conflict")); return; }
          if (request.instanceId !== instanceId) { reply(privateTradingBindingFailure(request, "instance_conflict")); return; }
          if (!store.agentIds()?.includes(request.agentId)) { reply(privateTradingBindingFailure(request, "unknown_agent")); return; }
          if (request.action === "bind") {
            clearTimeout(deadline);
            deadline = setTimeout(() => socket.destroy(), TRADING_BINDING_TIMEOUT_MS);
            deadline.unref(); socket.setTimeout(TRADING_BINDING_TIMEOUT_MS);
          }
          let service: PrivateTradingBindings;
          try { service = bindings(); } catch { reply(privateTradingBindingFailure(request, "state_unavailable")); return; }
          const operation = new AbortController(); const abort = (): void => operation.abort();
          socket.once("close", abort);
          void service.handle(request, operation.signal).then(reply,
            () => reply(privateTradingBindingFailure(request, request.action === "bind" ? "outcome_unknown" : "state_unavailable")))
            .finally(() => socket.off("close", abort));
          return;
        }
        if (typeof raw === "object" && raw !== null && "channel" in raw && raw.channel === "private_setup") {
          // K2 setup readback (public facts only). `watch` only keeps the ceiling worker polling the owner's proposal.
          const request = parsePrivateSetupRequest(raw);
          if (closing) { reply(privateSetupFailure(request, "closing")); return; }
          if (request.localProfileId !== options.ownerId) { reply(privateSetupFailure(request, "profile_conflict")); return; }
          if (request.instanceId !== instanceId) { reply(privateSetupFailure(request, "instance_conflict")); return; }
          if (!store.agentIds()?.includes(request.agentId)) { reply(privateSetupFailure(request, "unknown_agent")); return; }
          if (!autoBind || !ceilingWorker) { reply(privateSetupFailure(request, "setup_unavailable")); return; }
          try {
            if (request.action === "watch") ceilingWorker.watch(request.agentId);
            reply(privateSetupSuccess(request, { link: autoBind.status(request.agentId), ceiling: ceilingWorker.status(request.agentId) }));
          } catch { reply(privateSetupFailure(request, "state_unavailable")); }
          return;
        }
        if (typeof raw === "object" && raw !== null && "channel" in raw && raw.channel === "private_launchpads") {
          // K4 launchpad sources: the public catalog and the runner-signed subscription (no wallet signature; public facts only).
          const request = parsePrivateLaunchpadRequest(raw);
          if (closing) { reply(privateLaunchpadFailure(request, "closing")); return; }
          if (request.localProfileId !== options.ownerId) { reply(privateLaunchpadFailure(request, "profile_conflict")); return; }
          if (request.instanceId !== instanceId) { reply(privateLaunchpadFailure(request, "instance_conflict")); return; }
          if (!store.agentIds()?.includes(request.agentId)) { reply(privateLaunchpadFailure(request, "unknown_agent")); return; }
          // A2a gate: a set adding any id to the stored subscription raises (a subset is tightening).
          const proof = request.action === "set" ? request.passphrase : undefined;
          const ids = request.action === "set" ? request.launchpadIds : undefined;
          gated({ channel: "private_launchpads", action: request.action, agentId: request.agentId, passphrase: proof,
            ...(ids ? { raises: () => launchpadRaise(launchpadBaseline(request.agentId), ids) } : {}) },
          (code) => reply(privateLaunchpadFailure(request, code)), (gate) => {
            const active = proof === undefined ? request : parsePrivateLaunchpadRequest(withoutProof(request, "passphrase"));
            clearTimeout(deadline);
            deadline = setTimeout(() => socket.destroy(), PRIVATE_LAUNCHPAD_TIMEOUT_MS);
            deadline.unref(); socket.setTimeout(PRIVATE_LAUNCHPAD_TIMEOUT_MS);
            let service: PrivateLaunchpads;
            try { service = launchpads(); } catch { reply(privateLaunchpadFailure(active, "launchpads_unavailable")); return; }
            const operation = new AbortController(); const abort = (): void => operation.abort();
            socket.once("close", abort);
            // One runner-signed query per exchange (Balchemy issues one nonce per agent per second): a set answers with its own result.
            void (async () => {
              const record = active.action === "set" ? await service.set(active.agentId, active.launchpadIds, operation.signal)
                : await service.refresh(active.agentId, operation.signal);
              if (active.action === "set") await resealAuthority(active.agentId, ["launchpads"], gate, { launchpadIds: active.launchpadIds });
              return privateLaunchpadView(await service.catalog(active.agentId, operation.signal), record);
            })().then((view) => reply(privateLaunchpadSuccess(active, view)),
              (error: unknown) => reply(privateLaunchpadFailure(active, error instanceof PrivateLaunchpadError ? error.code : "state_unavailable")))
              .finally(() => socket.off("close", abort));
          });
          return;
        }
        if (typeof raw === "object" && raw !== null && "channel" in raw && raw.channel === "private_arming") {
          // An arm frame carries the trading-keystore passphrase once; it is verified, discarded and never logged or replied.
          const request = parsePrivateArmingRequest(raw);
          if (closing) { reply(privateArmingFailure(request, "closing")); return; }
          if (request.localProfileId !== options.ownerId) { reply(privateArmingFailure(request, "profile_conflict")); return; }
          if (request.instanceId !== instanceId) { reply(privateArmingFailure(request, "instance_conflict")); return; }
          if (!store.agentIds()?.includes(request.agentId)) { reply(privateArmingFailure(request, "unknown_agent")); return; }
          // A2 (plan section 2.7, M10): in guardrails mode the legacy spend limits and their first_enable approval are not used; their
          // frames refuse before the gate and change nothing (the owner changes a limit through private_guardrails).
          if ((request.action === "limits_set" || request.action === "approval_request") && guardrailsMode(request.agentId)) {
            reply(privateArmingFailure(request, "guardrails_active")); return;
          }
          // D-20261202-04 (reader release first): while the switch is off, a limits_set that sets a kernel limit amount is refused before the
          // gate (no proof is read and nothing is written); a clear (`none`) of a stored one still goes through.
          if (request.action === "limits_set" && !(options.kernelLimits ?? PRIVATE_KERNEL_LIMITS_ENABLED) && privateKernelLimitsSetting(request)) {
            reply(privateArmingFailure(request, "invalid_request")); return;
          }
          // A2a gate: limits_set raising either cap (higher, `none`, or over `unset`) and every entries_resume need the proof; arm's own
          // passphrase is the arm's (self-proving), never a gate field and never stripped.
          const proof = request.action === "limits_set" || request.action === "entries_resume" ? request.passphrase : undefined;
          // Stage K (D-20261202-02): the kernel limits are compared as the save would store them (an omitted key keeps the stored value, a
          // clear removes it), the same merge the ledger writes under its revision CAS.
          // Review K-2b-R1: a kernel limit the frame names (set or cleared) is also compared with its sealed value, so a value looser than the
          // seal needs the proof for itself even where a ledger changed outside Balchemy already holds it (the re-seal then follows that proof).
          // The seal is read only for a frame that names one and only while a seal record exists; `sealedCaps` is present exactly while the
          // caps are looser than the seal. D-20261203-20 (3) (fail closed): without `sealedCaps`, only `sealed` and `looser` (the caps are
          // not looser than the seal, so the ledger comparison above covers the frame) read as not raising; every other state (invalid,
          // held, sealed_locked, or no record although one exists) cannot be compared with the seal and counts as raising, as does a throw
          // (the seal or the model vault unreadable). This read also runs with the switch off, for a `none` clear D-20261202-04 lets
          // through (review A A2-R1-live). It never writes, loosens or re-seals without a proof.
          const caps = request.action === "limits_set" ? request : undefined;
          gated({ channel: "private_arming", action: request.action, agentId: request.agentId, passphrase: proof,
            ...(caps ? { raises: async () => {
              const stored = ledger().status(request.agentId, Date.now()).limits;
              const next = { perTrade: caps.perTrade, daily: caps.daily, ...privateSpendKernelNext(stored, caps) };
              if (capsRaise(stored, next)) return true;
              const named = PRIVATE_KERNEL_LIMIT_KEYS.filter((key) => caps[key] !== undefined);
              if (!named.length || !seals().exists(request.agentId)) return false;
              const { state, sealedCaps } = seals().status(request.agentId, await authorityCurrent(request.agentId));
              if (sealedCaps === undefined) return state !== "sealed" && state !== "looser";
              return named.some((key) => kernelCapRaise(sealedCaps[key], next[key]));
            } } : {}) },
          (code) => reply(privateArmingFailure(request, code)), (gate) => {
            const active = proof === undefined ? request : parsePrivateArmingRequest(withoutProof(request, "passphrase"));
            if (active.action === "precheck" || active.action === "arm" || active.action === "limits_quote" || active.action === "wallet_balance"
              || active.action === "approval_request" || active.action === "approval_poll" || active.action === "entries_resume") {
              // One bounded fee probe, one scrypt passphrase check, one balance read, one spaced owner-approval exchange or (A2a) the
              // watermark's store reads: a longer, still bounded deadline.
              clearTimeout(deadline);
              deadline = setTimeout(() => socket.destroy(), PRIVATE_ARMING_TIMEOUT_MS);
              deadline.unref(); socket.setTimeout(PRIVATE_ARMING_TIMEOUT_MS);
            }
            const end = active.action === "limits_set" ? beginConfig(active.agentId) : () => undefined;
            // Caps of an armed agent: new entries pause until the save settles (an unreadable state or a failed hold refuses).
            const change = active.action === "limits_set" ? changeHolds.begin(active.agentId) : undefined;
            if (change === null) { end(); reply(privateArmingFailure(active, "state_unavailable")); return; }
            let service: PrivateArming;
            try { service = arming(); } catch { change?.finish(false); end(); reply(privateArmingFailure(active, "state_unavailable")); return; }
            const operation = new AbortController(); const abort = (): void => operation.abort();
            socket.once("close", abort);
            // A2 (switched on): the recovery read before a precheck, an arm and an entries resume (plan section 2.2, H4).
            const handled = guardrailsEnabled && (active.action === "precheck" || active.action === "arm" || active.action === "entries_resume")
              ? recoverGuardrails(active.agentId, operation.signal).then(() => service.handle(active, operation.signal))
              : service.handle(active, operation.signal);
            void handled.then(async (saveResponse) => {
              const saved = saveResponse.ok && saveResponse.data.kind === "limits_set";
              // Review K-2b: the kernel limits this frame set or cleared; another one looser than the seal keeps the hold (kernelSealHeld).
              const named = active.action === "limits_set" ? active : undefined;
              const kernelKeys = PRIVATE_KERNEL_LIMIT_KEYS.filter((key) => named?.[key] !== undefined);
              const held = saved ? await resealAuthority(active.agentId, ["caps"], gate, undefined, undefined, kernelKeys) : undefined;
              const response = held === "kernel_held" && saveResponse.ok && saveResponse.data.kind === "limits_set"
                ? privateArmingSuccess(active, { ...saveResponse.data, kernelSealHeld: true }) : saveResponse;
              reply(settleChange(change, saved, response, (entries) => response.ok && response.data.kind === "limits_set"
                ? privateArmingSuccess(active, { ...response.data, entries }) : response));
            }, () => { change?.finish(false); reply(privateArmingFailure(active, "state_unavailable")); })
              .finally(() => { end(); socket.off("close", abort); });
          });
          return;
        }
        if (typeof raw === "object" && raw !== null && "channel" in raw && raw.channel === "private_submissions") {
          // Read-only public journal facts; wire bytes, keys and proofs never leave the journal.
          const request = parsePrivateSubmissionRequest(raw);
          if (closing) { reply(privateSubmissionFailure(request, "closing")); return; }
          if (request.localProfileId !== options.ownerId) { reply(privateSubmissionFailure(request, "profile_conflict")); return; }
          if (request.instanceId !== instanceId) { reply(privateSubmissionFailure(request, "instance_conflict")); return; }
          if (!store.agentIds()?.includes(request.agentId)) { reply(privateSubmissionFailure(request, "unknown_agent")); return; }
          // A2a gate: acknowledge_copy lifts a security hold and close ends an attempt: both need the proof (list is a read).
          const proof = request.action === "acknowledge_copy" || request.action === "close" ? request.passphrase : undefined;
          gated({ channel: "private_submissions", action: request.action, agentId: request.agentId, passphrase: proof },
          (code) => reply(privateSubmissionFailure(request, code)), () => {
            const active = proof === undefined ? request : parsePrivateSubmissionRequest(withoutProof(request, "passphrase"));
            // acknowledge_copy (owner-typed confirmation in the CLI) only lifts the hold of observed re-signed copies.
            if (active.action === "close") {
              // Owner decision 26: the owner's close-out of one attempt (owner socket only; Hub has no path here). The typed confirmation
              // is checked again; the proof reads the owner's own RPC, so the deadline is longer and a closed socket aborts the reads.
              let service: PrivateSubmissions;
              try { service = submissions(); } catch { reply(privateSubmissionFailure(active, "state_unavailable")); return; }
              const respond = (closeOut: PrivateSubmissionCloseOut): void => {
                try { reply(privateSubmissionSuccess(active, service.list(active.agentId), closeOut)); }
                catch { reply(privateSubmissionFailure(active, "state_unavailable")); }
              };
              if (active.confirmation !== privateTradeClosePhrase(active.attemptKey)) {
                respond({ attemptKey: active.attemptKey, outcome: "refused", reason: "confirmation_mismatch" }); return;
              }
              clearTimeout(deadline);
              deadline = setTimeout(() => socket.destroy(), PRIVATE_TRADE_CLOSE_TIMEOUT_MS);
              deadline.unref(); socket.setTimeout(PRIVATE_TRADE_CLOSE_TIMEOUT_MS);
              const operation = new AbortController(); const abort = (): void => operation.abort();
              socket.once("close", abort);
              void service.closeByOwner(active.agentId, active.attemptKey, operation.signal).then(respond,
                () => reply(privateSubmissionFailure(active, "state_unavailable"))).finally(() => { socket.off("close", abort); });
              return;
            }
            try {
              const service = submissions();
              if (active.action === "acknowledge_copy") service.acknowledgeCopies(active.agentId);
              reply(privateSubmissionSuccess(active, service.list(active.agentId)));
            } catch { reply(privateSubmissionFailure(active, "state_unavailable")); }
          });
          return;
        }
        if (typeof raw === "object" && raw !== null && "channel" in raw && raw.channel === "private_positions") {
          // M3: position readback, a read-only chain proof of one held position, and the owner's typed resolution (one ledger
          // write on a proven readback; nothing signed or sent). Public facts only; never keys, wire bytes, proofs or RPC URLs.
          const request = parsePrivatePositionRequest(raw);
          if (closing) { reply(privatePositionFailure(request, "closing")); return; }
          if (request.localProfileId !== options.ownerId) { reply(privatePositionFailure(request, "profile_conflict")); return; }
          if (request.instanceId !== instanceId) { reply(privatePositionFailure(request, "instance_conflict")); return; }
          if (!store.agentIds()?.includes(request.agentId)) { reply(privatePositionFailure(request, "unknown_agent")); return; }
          // A2a gate: resolve rewrites a held position's outcome and unmanage drops its exit protection: both need the proof.
          const proof = request.action === "resolve" || request.action === "unmanage" ? request.passphrase : undefined;
          gated({ channel: "private_positions", action: request.action, agentId: request.agentId, passphrase: proof },
          (code) => reply(privatePositionFailure(request, code)), () => {
            const active = proof === undefined ? request : parsePrivatePositionRequest(withoutProof(request, "passphrase"));
            let service: PrivatePositionRecovery | undefined;
            try { service = recovery(); } catch { reply(privatePositionFailure(active, "state_unavailable")); return; }
            if (active.action === "list") {
              try {
                // F-M36-D15-SF11: without the exits capability, the positions a build with it left are read from the ledger file, read
                // only (its own instance per readback, closed at once; never positions(), recovery, submissions or an exit worker).
                const listed = service ? service.list(active.agentId) : readPrivatePositionsWithoutExits({ directory: store.directory,
                  localProfileId: options.ownerId, agentIds: store.agentIds() ?? [],
                  assertAvailable: () => { if (closing || !store.isAvailable()) throw new Error("private writer unavailable"); } }, active.agentId);
                // Final audit N5: only the closed Hub reason, and only while it is clock_skew (the readback text names the clock).
                const readback = listed.exits === "available" && runtimeBridge.status(active.agentId)?.reason === "clock_skew"
                  ? { ...listed, hubReason: "clock_skew" as const } : listed;
                reply(privatePositionSuccess(active, { kind: "list", readback }));
              } catch { reply(privatePositionFailure(active, "state_unavailable")); }
              return;
            }
            if (!service) { reply(privatePositionFailure(active, "exits_unavailable")); return; }
            const recovered = service;
            // Owner item 75: an unmanage check (read-only) or the owner's confirmed unmanage (one ledger write after the same checks).
            // Local only: no RPC read, nothing signed, sent or sold; the spend ledger, the journal and Balchemy are never changed.
            if (active.action === "unmanage_check" || active.action === "unmanage") {
              const work = active.action === "unmanage_check"
                ? recovered.checkUnmanage(active.agentId, active.reservationId).then((check) => privatePositionSuccess(active, { kind: "unmanage_check", check }))
                : recovered.unmanage(active.agentId, active.reservationId).then((result) => privatePositionSuccess(active, { kind: "unmanage", result }));
              void work.then(reply, () => reply(privatePositionFailure(active, "state_unavailable")));
              return;
            }
            // Up to four finalized reads on the owner's RPC: a longer, still bounded deadline.
            clearTimeout(deadline);
            deadline = setTimeout(() => socket.destroy(), PRIVATE_POSITION_PROOF_TIMEOUT_MS);
            deadline.unref(); socket.setTimeout(PRIVATE_POSITION_PROOF_TIMEOUT_MS);
            const operation = new AbortController(); const abort = (): void => operation.abort();
            socket.once("close", abort);
            const work = active.action === "verify"
              ? recovered.verify(active.agentId, active.positionId, operation.signal).then((check) => privatePositionSuccess(active, { kind: "verify", check }))
              : recovered.resolve(active.agentId, { positionId: active.positionId, reservationId: active.reservationId, result: active.result }, operation.signal)
                .then((resolution) => privatePositionSuccess(active, { kind: "resolve", resolution }));
            void work.then(reply, () => reply(privatePositionFailure(active, "state_unavailable"))).finally(() => socket.off("close", abort));
          });
          return;
        }
        if (typeof raw === "object" && raw !== null && "channel" in raw && raw.channel === "private_exit_rebind") {
          // Owner decision of 21 Nov 2026: preview (read-only) or the owner's typed APPLY of the exit re-bind. Synchronous from the head
          // read to the ledger commit (no await), so no exit pass, buy, settlement or rules confirm of this daemon interleaves.
          const request = parsePrivateExitRebindRequest(raw);
          if (closing) { reply(privateExitRebindFailure(request, "closing")); return; }
          if (request.localProfileId !== options.ownerId) { reply(privateExitRebindFailure(request, "profile_conflict")); return; }
          if (request.instanceId !== instanceId) { reply(privateExitRebindFailure(request, "instance_conflict")); return; }
          if (!store.agentIds()?.includes(request.agentId)) { reply(privateExitRebindFailure(request, "unknown_agent")); return; }
          // A2a gate: apply re-binds open positions' exits (raising); the proof's await comes before the synchronous section below.
          const proof = request.action === "apply" ? request.passphrase : undefined;
          gated({ channel: "private_exit_rebind", action: request.action, agentId: request.agentId, passphrase: proof },
          (code) => reply(privateExitRebindFailure(request, code)), () => {
            const active = proof === undefined ? request : parsePrivateExitRebindRequest(withoutProof(request, "passphrase"));
            let service: PrivateExitRebind | undefined;
            try { service = exitRebind(); } catch { reply(privateExitRebindFailure(active, "state_unavailable")); return; }
            if (!service) { reply(privateExitRebindFailure(active, "exits_unavailable")); return; }
            try {
              if (active.action === "preview") reply(privateExitRebindSuccess(active, { kind: "preview", preview: service.preview(active.agentId) }));
              else {
                const result = service.apply(active.agentId, { operationId: active.operationId, revisionId: active.revisionId, rulesDigest: active.rulesDigest,
                  previewDigest: active.previewDigest });
                // The exit worker values re-bound positions under their new snapshot from its next pass on (it re-reads the ledger).
                reply(privateExitRebindSuccess(active, { kind: "apply", result }));
              }
            } catch (error: unknown) {
              reply(privateExitRebindFailure(active, error instanceof PrivateExitRebindRefused ? error.code : "state_unavailable"));
            }
          });
          return;
        }
        if (typeof raw === "object" && raw !== null && "channel" in raw && raw.channel === "private_solana_rpc") {
          // A set frame carries the endpoint URL once; replies and failures carry the host or a code only.
          const request = parsePrivateSolanaRpcRequest(raw);
          if (closing) { reply(privateSolanaRpcFailure(request, "closing")); return; }
          if (request.localProfileId !== options.ownerId) { reply(privateSolanaRpcFailure(request, "profile_conflict")); return; }
          if (request.instanceId !== instanceId) { reply(privateSolanaRpcFailure(request, "instance_conflict")); return; }
          if (!store.agentIds()?.includes(request.agentId)) { reply(privateSolanaRpcFailure(request, "unknown_agent")); return; }
          // 0.13.0 E5 I1 (D-20261129-20): in gateway mode there is no own RPC, so `set` is refused here, before the socket gate (and so before
          // its pre-wallet bootstrap exemption), the config guard or a disarm: nothing is read, proved or written. `remove` exists only in
          // gateway mode (in version 1 the stored file is the live route). Existing codes only: an older CLI parses the refusal.
          if (routingAccess.mode === "v2" ? request.action === "set" : request.action === "remove") {
            reply(privateSolanaRpcFailure(request, "invalid_request")); return;
          }
          // A2a gate: every set is raising (no order exists between two endpoints). It runs before the config guard and the disarm, so an
          // unproven set changes nothing (it no longer disarms first). E5 I1: remove is raising one-shot (never exempt without a wallet).
          const proof = request.action === "status" ? undefined : request.passphrase;
          gated({ channel: "private_solana_rpc", action: request.action, agentId: request.agentId, passphrase: proof },
          (code) => reply(privateSolanaRpcFailure(request, code)), (gate) => {
            const active = proof === undefined ? request : parsePrivateSolanaRpcRequest(withoutProof(request, "passphrase"));
            const end = active.action !== "status" ? beginConfig(active.agentId) : () => undefined;
            if (active.action === "set") {
              // Owner decision of 17 Nov 2026: an armed agent with an open or unsettled trade keeps its endpoint (positions_open);
              // otherwise an armed agent is disarmed first, as before. Synchronous from the check to the disarm.
              const refusal = privateRpcSetRefusal(readRuntimeState(active.agentId), () => tradeExposure(active.agentId));
              if (refusal) { end(); reply(privateSolanaRpcFailure(active, refusal)); return; }
              if (!disarmForChange(active.agentId)) { end(); reply(privateSolanaRpcFailure(active, "state_unavailable")); return; }
            }
            let response: PrivateSolanaRpcResponse;
            try {
              const settings = solanaRpc();
              // The status also carries the Balchemy-provided connection (closed state, provider names only; never a URL or token). A4a:
              // a version 2 daemon sends its gateway status (private-balchemy-gateway.ts: closed states only, never a host, origin or
              // token) under the protocol's own `gateway` key instead; a reply never carries both keys. E5 M1: in gateway mode an unreadable
              // stored file is the distinct `unreadable` state (never a refusal), so the owner sees it and its remedy, `runner rpc remove`.
              if (active.action === "status") response = privateSolanaRpcSuccess(active, { kind: "status",
                status: routingAccess.mode === "v1" ? settings.status(active.agentId) : settings.legacyStatus(active.agentId),
                ...(routingAccess.mode === "v1" ? { provided: routingAccess.access.status(active.agentId) } : { gateway: routingAccess.access.status(active.agentId) }) });
              else if (active.action === "remove") {
                // E5 I1/M1: only the passphrase-proven owner reaches this (one-shot). No disarm (exits keep running) and no re-seal: a sealed
                // endpoint now reads as `rpc` looser, so new buys wait for the owner's seal step, exactly as for any other change of it.
                if (!gate.proven) throw new PrivateSolanaRpcSettingsError("state_unavailable");
                const { removed, status } = settings.remove(active.agentId);
                response = privateSolanaRpcSuccess(active, { kind: "remove", removed, status });
              } else {
                const { status } = settings.set(active.agentId, { operationId: active.operationId, expectedRevision: active.expectedRevision, url: active.url });
                response = privateSolanaRpcSuccess(active, { kind: "set", operationId: active.operationId, expectedRevision: active.expectedRevision, status });
              }
            } catch (error: unknown) {
              const code = error instanceof PrivateSolanaRpcSettingsError && PRIVATE_SOLANA_RPC_CHANNEL_ERRORS.includes(error.code as PrivateSolanaRpcChannelError)
                ? error.code as PrivateSolanaRpcChannelError : "state_unavailable";
              response = privateSolanaRpcFailure(active, code);
            } finally { end(); }
            if (gate.gated && active.action === "set" && response.ok) {
              const saved = response;
              void resealAuthority(active.agentId, ["rpc"], gate).finally(() => reply(saved));
            } else reply(response);
          });
          return;
        }
        if (typeof raw === "object" && raw !== null && "channel" in raw && raw.channel === "private_sizing") {
          const request = parsePrivateSizingRequest(raw);
          if (closing) { reply(privateSizingFailure(request, "closing")); return; }
          if (request.localProfileId !== options.ownerId) { reply(privateSizingFailure(request, "profile_conflict")); return; }
          if (request.instanceId !== instanceId) { reply(privateSizingFailure(request, "instance_conflict")); return; }
          if (!store.agentIds()?.includes(request.agentId)) { reply(privateSizingFailure(request, "unknown_agent")); return; }
          // A2a gate: the first set, a higher amount and ANY slippage change raise (exit sells reuse the entry slippage); a stored
          // revision other than the frame's expected one also counts as raising (its CAS would refuse it anyway).
          const proof = request.action === "update" ? request.passphrase : undefined;
          const next = request.action === "update" ? { amountSol: request.amountSol, slippageBps: request.slippageBps, expectedRevision: request.expectedRevision } : undefined;
          gated({ channel: "private_sizing", action: request.action, agentId: request.agentId, passphrase: proof,
            ...(next ? { raises: async () => {
              const stored = await readSizingPolicy(request.agentId);
              return (stored?.revision ?? 0) !== next.expectedRevision
                || sizingRaise(stored ? { amountSol: stored.amountSol, slippageBps: stored.slippageBps } : null, next);
            } } : {}) },
          (code) => reply(privateSizingFailure(request, code)), (gate) => {
            const active = proof === undefined ? request : parsePrivateSizingRequest(withoutProof(request, "passphrase"));
            // The sizing save awaits the private store: the config guard is held from before the entries hold until it settles.
            const end = active.action === "update" ? beginConfig(active.agentId) : () => undefined;
            const change = active.action === "update" ? changeHolds.begin(active.agentId) : undefined;
            if (change === null) { end(); reply(privateSizingFailure(active, "state_unavailable")); return; }
            const operation = new AbortController(); const abort = (): void => operation.abort();
            socket.once("close", abort);
            let pending: Promise<PrivateSizingResponse>;
            try { pending = brain().handleSizing(active, operation.signal); }
            catch { change?.finish(false); end(); socket.off("close", abort); reply(privateSizingFailure(active, "state_unavailable")); return; }
            void pending.then(async (response) => {
              const saved = response.ok && response.data.kind === "update";
              if (saved) await resealAuthority(active.agentId, ["sizing"], gate);
              reply(settleChange(change, saved, response, (entries) => response.ok && response.data.kind === "update"
                ? privateSizingSuccess(active, { ...response.data, entries }) : response));
            }, () => { change?.finish(false); reply(privateSizingFailure(active, "state_unavailable")); })
              .finally(() => { end(); socket.off("close", abort); });
          });
          return;
        }
        if (typeof raw === "object" && raw !== null && "channel" in raw && raw.channel === "private_model_budget") {
          // Owner-local daily AI budget: status and limit changes only; never a spend reset or a model call.
          const request = parsePrivateModelBudgetRequest(raw);
          if (closing) { reply(privateModelBudgetFailure(request, "closing")); return; }
          if (request.localProfileId !== options.ownerId) { reply(privateModelBudgetFailure(request, "profile_conflict")); return; }
          if (request.instanceId !== instanceId) { reply(privateModelBudgetFailure(request, "instance_conflict")); return; }
          if (!store.agentIds()?.includes(request.agentId)) { reply(privateModelBudgetFailure(request, "unknown_agent")); return; }
          // A2a gate: a limit above the effective stored one (or against another revision) raises; a captured price raises when it is the
          // first, of another provider or model, or lower (more calls fit under the same budget).
          const proof = request.action === "update" || request.action === "price" ? request.passphrase : undefined;
          const limit = request.action === "update" ? { dailyLimitMicroUsd: request.dailyLimitMicroUsd, expectedRevision: request.expectedRevision } : undefined;
          const quoted = request.action === "price" ? { provider: request.provider, model: request.model, inputMicroUsdPerMillion: request.inputMicroUsdPerMillion,
            outputMicroUsdPerMillion: request.outputMicroUsdPerMillion } : undefined;
          const raises = limit ? async (): Promise<boolean> => {
            const stored = await budgetStatus(request.agentId);
            return stored.policy.revision !== limit.expectedRevision || budgetRaise(stored.policy.dailyLimitMicroUsd, limit.dailyLimitMicroUsd);
          } : quoted ? async (): Promise<boolean> => {
            const stored = (await budgetStatus(request.agentId)).modelPrice;
            return priceRaise(stored ? { provider: stored.provider, model: stored.model, inputMicroUsdPerMillion: stored.inputMicroUsdPerMillion,
              outputMicroUsdPerMillion: stored.outputMicroUsdPerMillion } : null, quoted);
          } : undefined;
          gated({ channel: "private_model_budget", action: request.action, agentId: request.agentId, passphrase: proof, ...(raises ? { raises } : {}) },
          (code) => reply(privateModelBudgetFailure(request, code)), (gate) => {
            const active = proof === undefined ? request : parsePrivateModelBudgetRequest(withoutProof(request, "passphrase"));
            void brain().handleModelBudget(active).then(async (response) => {
              if (response.ok && active.action !== "status") await resealAuthority(active.agentId, active.action === "price" ? ["modelPrice"] : ["budget"], gate);
              reply(response);
            }, () => reply(privateModelBudgetFailure(active, "state_unavailable")));
          });
          return;
        }
        if (typeof raw === "object" && raw !== null && "channel" in raw && raw.channel === "private_autonomy") {
          const request = parsePrivateAutonomyRequest(raw);
          if (closing) { reply(privateAutonomyFailure(request, "closing")); return; }
          if (request.localProfileId !== options.ownerId) { reply(privateAutonomyFailure(request, "profile_conflict")); return; }
          if (request.instanceId !== instanceId) { reply(privateAutonomyFailure(request, "instance_conflict")); return; }
          if (!store.agentIds()?.includes(request.agentId)) { reply(privateAutonomyFailure(request, "unknown_agent")); return; }
          // A2a gate: a higher daily call limit (or one against another revision) raises.
          const proof = request.action === "update" ? request.passphrase : undefined;
          const next = request.action === "update" ? { dailyCallLimit: request.dailyCallLimit, expectedRevision: request.expectedRevision } : undefined;
          gated({ channel: "private_autonomy", action: request.action, agentId: request.agentId, passphrase: proof,
            ...(next ? { raises: async () => {
              const stored = (await autonomyStatus(request.agentId)).policy;
              return stored.revision !== next.expectedRevision || autonomyRaise(stored.dailyCallLimit, next.dailyCallLimit);
            } } : {}) },
          (code) => reply(privateAutonomyFailure(request, code)), (gate) => {
            const active = proof === undefined ? request : parsePrivateAutonomyRequest(withoutProof(request, "passphrase"));
            const operation = new AbortController(); const abort = (): void => operation.abort();
            socket.once("close", abort);
            void brain().handleAutonomy(active, operation.signal).then(async (response) => {
              if (response.ok && active.action === "update") await resealAuthority(active.agentId, ["autonomy"], gate);
              reply(response);
            }, () => reply(privateAutonomyFailure(active, "state_unavailable"))).finally(() => socket.off("close", abort));
          });
          return;
        }
        if (typeof raw === "object" && raw !== null && "channel" in raw && raw.channel === "private_signals") {
          const request = parsePrivateSignalRequest(raw);
          if (closing) { reply(privateSignalFailure(request, "closing")); return; }
          if (request.localProfileId !== options.ownerId) { reply(privateSignalFailure(request, "profile_conflict")); return; }
          if (request.instanceId !== instanceId) { reply(privateSignalFailure(request, "instance_conflict")); return; }
          if (!store.agentIds()?.includes(request.agentId)) { reply(privateSignalFailure(request, "unknown_agent")); return; }
          const operation = new AbortController(); const abort = (): void => operation.abort();
          socket.once("close", abort);
          const read = async (): Promise<void> => {
            try {
              const service = brain();
              // S8b readback: each completed buy decision carries its recorded execution outcome (a held store fails the read).
              const buy = (job: { state: string; action?: string }): boolean => job.state === "completed" && job.action === "buy";
              if (request.action === "list") {
                const page = await service.listSignals(request.agentId, request.beforeOrdinal, operation.signal);
                const outcomes = execution().outcomes(request.agentId);
                reply(privateSignalSuccess(request, { kind: "list", page: { ...page, items: page.items.map((item) => {
                  const outcome = buy(item) ? outcomes.get(item.jobId) : undefined; return outcome ? { ...item, executionOutcome: outcome } : item;
                }) } }));
              } else {
                const job = await service.readSignal(request.agentId, request.jobId, operation.signal);
                const outcome = buy({ state: job.state, action: job.result?.decision.action }) ? execution().outcome(request.agentId, job.jobId) : undefined;
                reply(privateSignalSuccess(request, { kind: "read", job, ...(outcome ? { executionOutcome: outcome } : {}) }));
              }
            } catch (error: unknown) {
              const code = error instanceof PrivateBrainStoreError && PRIVATE_SIGNAL_READ_ERRORS.includes(error.code as PrivateSignalReadError)
                ? error.code as PrivateSignalReadError : "state_unavailable";
              reply(privateSignalFailure(request, code));
            } finally { socket.off("close", abort); }
          };
          void read(); return;
        }
        if (typeof raw === "object" && raw !== null && "channel" in raw && raw.channel === "private_intents") {
          const request = parsePrivateIntentRequest(raw);
          if (closing) { reply(privateIntentFailure(request, "closing")); return; }
          if (request.localProfileId !== options.ownerId) { reply(privateIntentFailure(request, "profile_conflict")); return; }
          if (request.instanceId !== instanceId) { reply(privateIntentFailure(request, "instance_conflict")); return; }
          if (!store.agentIds()?.includes(request.agentId)) { reply(privateIntentFailure(request, "unknown_agent")); return; }
          void intents().handle(request).then(reply, () => reply(privateIntentFailure(request, "state_unavailable"))); return;
        }
        if (typeof raw === "object" && raw !== null && "channel" in raw && raw.channel === "private_rules") {
          const request = parsePrivateRuleRequest(raw);
          if (closing) { reply(privateRuleFailure(request, "closing")); return; }
          if (request.localProfileId !== options.ownerId) { reply(privateRuleFailure(request, "profile_conflict")); return; }
          if (request.instanceId !== instanceId) { reply(privateRuleFailure(request, "instance_conflict")); return; }
          if (!store.agentIds()?.includes(request.agentId)) { reply(privateRuleFailure(request, "unknown_agent")); return; }
          if (request.action !== "confirm") { reply(rules().handle(request)); return; }
          // A2a gate: a confirm is classified from the STORED proposal kind (never the frame): only "approval on" is tightening. The
          // proof's await comes before the synchronous section from the config guard to the commit.
          const target = { chain: request.chain, proposalId: request.proposalId };
          gated({ channel: "private_rules", action: request.action, agentId: request.agentId, passphrase: request.passphrase,
            raises: () => ruleConfirmRaise(rules().readProposalKind(request.agentId, target.chain, target.proposalId)) },
          (code) => reply(privateRuleFailure(request, code)), (gate) => {
            const parsed = request.passphrase === undefined ? request : parsePrivateRuleRequest(withoutProof(request, "passphrase"));
            if (parsed.action !== "confirm") { reply(privateRuleFailure(request, "invalid_request")); return; }
            const active = parsed;
            /** Synchronous from the config guard to the commit; undefined: the state could not be read or the hold not placed. */
            const commit = (): { response: PrivateRuleResponse; saved: boolean } | undefined => {
              const end = beginConfig(active.agentId);
              try {
                const switchRefusal = judgmentSwitchRefusal(active.agentId, active.chain, active.proposalId);
                if (switchRefusal) return { saved: false, response: privateRuleFailure(active, switchRefusal) };
                // Rules of an armed agent: new entries pause until the confirm settles; they resume only if the new revision still
                // passes the entry prerequisites (executable, stop-loss, not shadow mode, no per-trade approval) and caps coverage.
                const change = changeHolds.begin(active.agentId);
                if (!change) return undefined;
                let response: PrivateRuleResponse;
                try { response = rules().handle(active); } catch (error: unknown) { change.finish(false); throw error; }
                const confirmed = response.ok && response.data.kind === "receipt" ? response.data.receipt : null;
                return { saved: confirmed !== null, response: settleChange(change, confirmed !== null, response, (entries) => confirmed
                  ? privateRuleSuccess(active, { kind: "receipt", receipt: confirmed, entries }) : response) };
              } finally { end(); }
            };
            const outcome = commit();
            if (!outcome) { reply(privateRuleFailure(active, "state_unavailable")); return; }
            if (outcome.saved && gate.gated) void resealAuthority(active.agentId, ["rules"], gate).finally(() => reply(outcome.response));
            else reply(outcome.response);
          });
          return;
        }
        if (typeof raw === "object" && raw !== null && "channel" in raw && raw.channel === "private_brain") {
          const request = parsePrivateBrainRequest(raw);
          if (closing) { reply(privateBrainFailure(request, "closing")); return; }
          if (request.localProfileId !== options.ownerId) { reply(privateBrainFailure(request, "profile_conflict")); return; }
          if (request.instanceId !== instanceId) { reply(privateBrainFailure(request, "instance_conflict")); return; }
          if (!store.agentIds()?.includes(request.agentId)) { reply(privateBrainFailure(request, "unknown_agent")); return; }
          // Review AA-8: with chat plans or one-off buys off (production), plan_approve is refused here, before the socket gate reads the
          // wallet or runs any passphrase proof (the switches as the service reads them; the brain is not opened for it).
          // L8: or chat exits on (with AI sells, never on the exits-off build).
          if (request.action === "plan_approve" && !((options.chatPlans ?? PRIVATE_CHAT_PLANS_ENABLED)
            && ((options.adhocBuys ?? PRIVATE_ADHOC_BUYS_ENABLED)
              || ((options.chatExits === true || PRIVATE_CHAT_EXITS_ENABLED) && reviewsOn && exitsAvailable)))) {
            reply(privateBrainFailure(request, "invalid_request")); return;
          }
          // Review I8 (D-20261203-17): with chat exits off, a withdrawal or the list is refused here too, before the socket gate reads the
          // wallet or runs any passphrase proof, and the brain is not opened for it (no build with the switch off writes an exit).
          // D-20261203-19 (2), D-20261205-04: they are served while chat exits OR model exits are on, since the reviewer reads stored exits
          // whenever model exits are on (production since 0.12.0): the owner's list and recover (`withdraw all`) of a stored exit that does
          // not verify. The withdrawal stays a raising one-shot frame (the trading-wallet passphrase) in the service.
          if ((request.action === "chat_exit_withdraw" || request.action === "chat_exit_list") && !(options.chatExits === true || PRIVATE_CHAT_EXITS_ENABLED || reviewsOn)) {
            reply(privateBrainFailure(request, "invalid_request")); return;
          }
          // A2a gate: configure, save and reselect change the model (raising); their proof is `walletPassphrase` (the trading wallet's).
          // `passphrase` stays the model vault's own and is never stripped; model_unlock proves the vault passphrase itself.
          // plan_approve (gate (0), D-20261202-16) is raising one-shot: its proof is `walletPassphrase` too, and the service records the yes
          // only with this gate's `proven` outcome.
          // Review R3-9: chat_exit_withdraw (one exit, or `all`: the recover) is raising one-shot too, and the service writes only with this
          // gate's `proven` outcome. Review I8: it is behind the chat exits switch (above). chat_exit_list is read-only and carries no proof.
          const proof = request.action === "model_configure" || request.action === "model_save" || request.action === "model_reselect"
            || request.action === "plan_approve" || request.action === "chat_exit_withdraw" ? request.walletPassphrase : undefined;
          gated({ channel: "private_brain", action: request.action, agentId: request.agentId, passphrase: proof },
          (code) => reply(privateBrainFailure(request, code)), (gate) => {
            const active = proof === undefined ? request : parsePrivateBrainRequest(withoutProof(request, "walletPassphrase"));
            const changesModel = active.action === "model_configure" || active.action === "model_save" || active.action === "model_reselect";
            const settle = (response: PrivateBrainResponse): void => {
              if (changesModel && gate.gated && response.ok) void resealAuthority(active.agentId, ["model"], gate).finally(() => reply(response));
              else reply(response);
            };
            try {
              // Private state is initialized only when this local feature is used;
              // ordinary control/status never reads a model key or chat journal.
              const activeBrain = brain();
              if (active.action === "model_save" || active.action === "model_unlock" || active.action === "model_reselect") {
                const operation = new AbortController();
                socket.once("close", () => operation.abort());
                void activeBrain.handleCredential(active, operation.signal).then(settle,
                  () => reply(privateBrainFailure(active, "state_unavailable")));
              } else if (active.action === "chat_create" || active.action === "chat_read" || active.action === "chat_cancel") {
                void activeBrain.handleChat(active).then(reply,
                  () => reply(privateBrainFailure(active, "state_unavailable")));
              } else if (active.action === "setup_interpret") {
                // L3: the setup interpret call awaits one model call; the service tracks and aborts it (cancelAgent, close).
                void activeBrain.handleInterpret(active).then(reply,
                  () => reply(privateBrainFailure(active, "state_unavailable")));
              } else if (active.action === "plan_read" || active.action === "plan_confirm") {
                // L5: chat plans (refused by the service while PRIVATE_CHAT_PLANS_ENABLED is off); the read-only work runs in the service.
                void activeBrain.handlePlan(active).then(reply,
                  () => reply(privateBrainFailure(active, "state_unavailable")));
              } else if (active.action === "plan_approve") {
                // Gate (0): the service records the owner's yes only with this owner-socket gate's verified proof. L7: the execution drain then
                // runs at once, so a recorded yes of a one-off buy row is taken while it counts (the worker takes only a proven grant).
                void activeBrain.handlePlan(active, { proven: gate.proven }).then((response) => {
                  reply(response);
                  try { if (!closing) execution().poke(active.agentId); } catch { /* The next drain takes it while the yes still counts. */ }
                }, () => reply(privateBrainFailure(active, "state_unavailable")));
              } else if (active.action === "adhoc_outcomes") {
                // 0.13.0 B3 (R3-6): read-only, local only: the plan's approved one-off buy rows and their outcomes (records, waiting or ended
                // yeses). Served whatever the switches (the records' readers never depend on them, D-20261202-06); nothing is written.
                let rows: ReturnType<PrivateAdhocWorker["outcomes"]>;
                try { rows = adhocBuys()?.outcomes(active.agentId, active.planId) ?? []; }
                catch { reply(privateBrainFailure(active, "state_unavailable")); return; }
                reply(privateBrainSuccess(active, { adhocOutcomes: { rows } }));
              } else if (active.action === "chat_exit_withdraw" || active.action === "chat_exit_list") {
                // Review I1: a withdrawal drops the AI sell proposals citing it (the service calls the exit worker through its bindings).
                reply(activeBrain.handleChatExit(active, { proven: gate.proven }));
              } else settle(activeBrain.handle(active));
            } catch { reply(privateBrainFailure(active, "state_unavailable")); }
          });
          return;
        }
        if (typeof raw === "object" && raw !== null && "channel" in raw && raw.channel === "private_owner_pin") {
          // A2a seal step (owner socket only; Hub, the SDK and the backend never reach it). The seal frame carries the trading-wallet
          // passphrase once; it is verified, discarded and never stored, logged or replied.
          const request = parsePrivateOwnerPinRequest(raw);
          if (closing) { reply(privateOwnerPinFailure(request, "closing")); return; }
          if (request.localProfileId !== options.ownerId) { reply(privateOwnerPinFailure(request, "profile_conflict")); return; }
          if (request.instanceId !== instanceId) { reply(privateOwnerPinFailure(request, "instance_conflict")); return; }
          if (!store.agentIds()?.includes(request.agentId)) { reply(privateOwnerPinFailure(request, "unknown_agent")); return; }
          // The status reads every sealed store and the seal one scrypt: the arming deadline either way.
          proofDeadline();
          void ownerPinExchange(request, proofAbort.signal).then(reply, () => reply(privateOwnerPinFailure(request, "state_unavailable")));
          return;
        }
        if (typeof raw === "object" && raw !== null && "channel" in raw && raw.channel === "private_guardrails") {
          // A2 guardrails (owner socket only; Hub, the SDK and the backend never reach it). A frame's passphrase is the socket proof only:
          // verified, stripped and never stored, logged or replied.
          const request = parsePrivateGuardrailsRequest(raw);
          if (closing) { reply(privateGuardrailsFailure(request, "closing")); return; }
          if (request.localProfileId !== options.ownerId) { reply(privateGuardrailsFailure(request, "profile_conflict")); return; }
          if (request.instanceId !== instanceId) { reply(privateGuardrailsFailure(request, "instance_conflict")); return; }
          if (!store.agentIds()?.includes(request.agentId)) { reply(privateGuardrailsFailure(request, "unknown_agent")); return; }
          const proof = request.action === "status" || request.action === "poll" || request.action === "stop_preview" ? undefined : request.passphrase;
          // request: raising when any limit is looser than the SEALED signed one or nothing signed is sealed (an unverifiable seal counts as
          // raising). tighten: raising for a looser value, or for any stop-loss tightening while a position or trade is open (M8: it can start
          // a sell; no price is read, an unreadable exposure counts as open), both against the SEALED latch once one exists (D2 F1: an edit of
          // the untagged guardrails file never makes an equal-value frame look free; an unverifiable latch is raising).
          const agentId = request.agentId;
          const requested = request.action === "request" ? request.limits : undefined;
          const tightened = request.action === "tighten" ? request.limits : undefined;
          const raises = requested ? () => privateGuardrailsRequestRaises(seals().sealedGuardrails(agentId), requested)
            : tightened ? () => privateGuardrailsTightenRaises(tightenBaseline(agentId), tightened, () => tradeExposure(agentId)) : undefined;
          gated({ channel: "private_guardrails", action: request.action, agentId, passphrase: proof, ...(raises ? { raises } : {}) },
            (code) => reply(privateGuardrailsFailure(request, code)), (gate) => {
              const active = proof === undefined ? request : parsePrivateGuardrailsRequest(withoutProof(request, "passphrase"));
              // A recovery read and a spaced create, or one read: the arming deadline.
              clearTimeout(deadline);
              deadline = setTimeout(() => socket.destroy(), PRIVATE_ARMING_TIMEOUT_MS);
              deadline.unref(); socket.setTimeout(PRIVATE_ARMING_TIMEOUT_MS);
              const operation = new AbortController(); const abort = (): void => operation.abort();
              socket.once("close", abort);
              void guardrailsExchange(active, gate, operation.signal).then(reply, () => reply(privateGuardrailsFailure(active, "state_unavailable")))
                .finally(() => socket.off("close", abort));
            });
          return;
        }
        const request = parseLocalRequest(raw);
        if (closing) { reply(failure(request.id, "closing")); return; }
        if (request.action === "register_agent") {
          reply(request.instanceId !== instanceId ? failure(request.id, "instance_conflict") : registerAgent(request));
          return;
        }
        if (request.action === "daemon_status" || request.action === "daemon_version" || request.action === "agent_list" || request.action === "shutdown") {
          if (request.instanceId !== instanceId) { reply(failure(request.id, "instance_conflict")); return; }
          if (request.action === "shutdown") {
            closing = true;
            socket.once("close", () => { void close(); });
            reply({ version: 1, id: request.id, ok: true, daemon: daemonState() });
            if (socket.destroyed) void close();
          } else if (request.action === "daemon_version") {
            // Read-only: lets a newer CLI tell the owner to restart a runner that still runs older code.
            reply(PACKAGE_VERSION_PATTERN.test(PACKAGE_VERSION) ? { version: 1, id: request.id, ok: true, daemon: { ...daemonState(), packageVersion: PACKAGE_VERSION } }
              : failure(request.id, "state_unavailable"));
          } else if (request.action === "agent_list") {
            const agentIds = store.agentIds();
            reply(agentIds ? { version: 1, id: request.id, ok: true, inventory: { instanceId, agentIds } } : failure(request.id, "state_unavailable"));
          } else {
            reply(store.isAvailable() ? { version: 1, id: request.id, ok: true, daemon: daemonState() } : failure(request.id, "state_unavailable"));
          }
          return;
        }
        if ("agentId" in request) {
          const result = applyControl(request);
          const hub = request.action === "status" && result.ok ? runtimeBridge.status(request.agentId) : undefined;
          let submissionSecurity: { unacknowledgedResignedCopies: number } | undefined;
          if (request.action === "status" && result.ok) {
            // A held journal omits the warning here; the submission hold itself is enforced before any signature.
            try { const copies = submissions().copyHolds(request.agentId); if (copies > 0) submissionSecurity = { unacknowledgedResignedCopies: copies }; } catch { /* Omitted. */ }
          }
          // S8b: the execution summary while armed or while intents are queued/running. M3: also while (exits capability only)
          // a position is held, an exit is pending or a completed buy has no position yet.
          let executionStatus: RunnerExecutionStatus | undefined;
          if (request.action === "status" && result.ok && result.state) {
            let active = result.state.mode === "live_armed";
            try { active ||= execution().active(request.agentId); } catch { /* Shown only for an armed agent then. */ }
            try {
              const summary = active ? undefined : recovery()?.summary(request.agentId);
              if (summary && (summary.held > 0 || summary.pending > 0 || summary.unopened > 0 || summary.entryHold !== null)) active = true;
            } catch { /* The summary is reported unavailable when the status is shown for another reason. */ }
            if (active) executionStatus = executionSummary(request.agentId);
          }
          reply(request.action === "status" && result.ok
            // The lock state is on every status reply, armed or not: a restart always disarms, and the owner must still see it.
            ? { ...result, ...(hub ? { hub } : {}), brainObservation: brainObservation(request.agentId),
              keystoreObservation: keystoreObservation(request.agentId), ...(submissionSecurity ? { submissionSecurity } : {}),
              ...(executionStatus ? { executionStatus } : {}) } : result);
        } else reply(failure(request.id, "invalid_request"));
      } catch { reply(failure(null, "invalid_request")); }
    });
  });

  // Never delete an existing socket: it can belong to another process or an
  // unresolved crash. A deliberate recovery flow must reconcile that state.
  try {
    try {
      fs.lstatSync(socketPath);
      throw new RunnerDaemonError("socket_unavailable");
    } catch (error: unknown) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    }
    await new Promise<void>((resolve, reject) => {
      const onError = (): void => reject(new RunnerDaemonError("socket_unavailable"));
      server.once("error", onError);
      server.listen(socketPath, () => {
        server.off("error", onError);
        resolve();
      });
    });
    fs.chmodSync(socketPath, 0o600);
  } catch {
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    throw new RunnerDaemonError("socket_unavailable");
  }

  // Phase 1 (17 Nov 2026): keep-awake and the exits-only resume, created at startup (below), checked every 30 s and at once after
  // every arm and control. Stopped first on shutdown, so no inhibitor outlives a clean stop.
  let keepAwake: PrivateKeepAwake | undefined;
  let protectionTimer: NodeJS.Timeout | undefined;
  let balchemyRpcTimer: NodeJS.Timeout | undefined;
  let setupTimer: NodeJS.Timeout | undefined;
  const protectionAbort = new AbortController();
  /** Keep-awake only (synchronous, cheap): after an arm, a disarm or any control. */
  const protectionChanged = (): void => { try { if (!closing) keepAwake?.refresh(); } catch { /* The next pass retries. */ } };
  /** The periodic pass: keep-awake, then each exits-only arm. While one waits on an unresolved trade, a reconcile pass runs the releases
   * that need the armed exit gate (F2 for a runner dispute, SF R10 for a stalled buy): no timer of the submission service polls them
   * after a restart. Never throws. */
  const protectionPass = (): void => {
    if (closing) return;
    protectionChanged();
    for (const agentId of store.agentIds() ?? []) {
      let exitsOnly: ReturnType<PrivateArming["resumeExitsOnly"]> = "none";
      try { exitsOnly = armingService?.resumeExitsOnly(agentId) ?? "none"; } catch { exitsOnly = "none"; }
      if (exitsOnly !== "waiting") continue;
      try { void submissions().reconcile(agentId, protectionAbort.signal).catch(() => undefined); } catch { /* The next pass retries. */ }
    }
  };
  // OBS1 T4 (shipped off): the CLI telemetry sender. Fire and forget: nothing below awaits it, and it never sits on a decision, signing,
  // entry or exit path. The counters are the runner's own cumulative ones (the sender turns them into per-interval deltas).
  const zeroLanes = { entry: 0, exit: 0, display: 0 };
  // The state is the sibling `cli-telemetry` of this runner's own directory (the CLI that launched it wrote the notice marker there),
  // never `os.homedir()` of whatever environment the child got. The origin is the paired lease's own; none known, nothing is sent.
  const telemetryState = { stateDirectory: path.join(path.dirname(store.directory), TELEMETRY_DIRECTORY_NAME) };
  let telemetryOrigin: string | undefined;
  const rememberTelemetryOrigin = (): void => {
    for (const agentId of store.agentIds() ?? []) {
      const lease = runtimeBridge.activeLease(agentId);
      if (lease) { telemetryOrigin = lease.frontendOrigin; return; }
    }
  };
  const inertTelemetry: Pick<TelemetrySender, "active" | "recordLifecycle" | "start" | "stop" | "finish"> = {
    active: false, recordLifecycle: () => undefined, start: () => undefined, stop: () => undefined, finish: () => undefined };
  let telemetry = inertTelemetry;
  let disposeCrashRecord: (() => void) | undefined;
  if (telemetryActive(options.telemetry)) {
    const [{ createTelemetrySender }, { installCrashRecord }] = await Promise.all([import("../telemetry/telemetry-sender.js"), import("../telemetry/crash-record.js")]);
    telemetry = createTelemetrySender({ ...options.telemetry, ...telemetryState,
      // The last origin a lease had stays valid for the final send, after the bridge closed and its leases are gone.
      resolveOrigin: () => { try { rememberTelemetryOrigin(); } catch { /* Keep the last known origin. */ } return telemetryOrigin; },
      rpcCounters: () => {
        const witness = routingAccess.mode === "v2" ? routingAccess.witness.counters() : undefined;
        return { witnessRateLimited: witness?.rateLimited ?? zeroLanes, witnessBudgetOnly: witness?.budgetOnly ?? zeroLanes,
          executionSignCurveUnknown: executionWorker?.counters().signCurveUnknown ?? 0, dcaSignCurveUnknown: dcaWorker?.counters().signCurveUnknown ?? 0 };
      } });
    disposeCrashRecord = options.telemetry?.crashRecord === false ? undefined : installCrashRecord({ ...options.telemetry, ...telemetryState });
  }
  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    closing = true;
    if (telemetry.active) { try { rememberTelemetryOrigin(); } catch { /* Keep the last known origin. */ } }
    telemetry.recordLifecycle("stop");
    telemetry.stop();
    disposeCrashRecord?.();
    if (protectionTimer) clearInterval(protectionTimer);
    if (balchemyRpcTimer) clearInterval(balchemyRpcTimer);
    if (setupTimer) clearInterval(setupTimer);
    // The Balchemy-provided credentials leave memory with the daemon (never written anywhere).
    try { balchemyRpc.close(); } catch { /* Closed regardless. */ }
    protectionAbort.abort();
    try { keepAwake?.close(); } catch { /* Its own process group ends with the stop signal. */ }
    closePromise = (async () => {
      const listenerClosed = new Promise<void>((resolve) => server.close(() => resolve()));
      for (const socket of connections) socket.destroy();
      // Join receipt commits before closing their writer. Closing authority first
      // prevents any new proof while the signal bridge drains an admitted commit.
      // The setup workers first: no bind, proposal read or ceiling request starts while the stores close beneath them.
      await Promise.all([listenerClosed, autoBind?.close(), ceilingWorker?.close(), controlBridge.close(), runtimeBridge.close(), signalsBridge.close(),
        decisionReports?.close(), privateIntents?.close()]);
      // Execution first: no new build or signature starts while the brain, journal and ledger close beneath it.
      await executionWorker?.close();
      // S5c: no new exit starts while the brain, submissions and position ledger close beneath it.
      await positionReviewer?.close();
      await exitWorker?.close();
      await privateBrain?.close();
      decisionOutbox?.close();
      await submissionService?.close();
      executionIntents?.close();
      dcaStore?.close();
      adhocStore?.close();
      kernelDayLossStore?.close();
      positionLedger?.close();
      submissionJournal?.close();
      spendLedger?.close();
      ownerApprovalStore?.close();
      // A2a: the pin and seal stores close before the keystore they tag with.
      ownerPinStore?.close();
      authoritySealStore?.close();
      guardrailsStore?.close();
      await tradingBindings?.close();
      await tradingKeystore?.close();
      solanaRpcSettings?.close();
      launchpadStore?.close();
      privateRules?.close();
      store.close(); resolveClosed();
      // After the state, journal and ledger are closed, on the next turn of the event loop, never awaited.
      telemetry.finish();
    })();
    return closePromise;
  };
  const runtimeBridge = new RunnerRuntimeBridge({ directory: store.directory,
    localProfileId: options.ownerId, instanceId, agentIds: store.agentIds() ?? [],
    readBrainObservation: brainObservation,
    readKeystore: keystoreObservation,
    readState: (agentId) => {
      const result = store.control({ version: 1, id: randomUUID(), action: "status", agentId });
      return result.ok ? result.state : undefined;
    },
    onAccepted: (agentId) => { executionWorker?.wake(agentId); },
  });
  const controlBridge = new RunnerControlBridge({ directory: store.directory,
    localProfileId: options.ownerId, instanceId, agentIds: store.agentIds() ?? [],
    readLease: (agentId) => runtimeBridge.activeLease(agentId),
    lookupReceipt: (request) => store.lookupControlReceipt(request),
    control: applyControl,
  });
  const signalsBridge = new RunnerSignalsBridge({ directory: store.directory,
    localProfileId: options.ownerId, instanceId, agentIds: store.agentIds() ?? [],
    readLease: (agentId) => runtimeBridge.activeLease(agentId),
    receive: (agentId, receipt, signal) => brain().receiveSignal(agentId, receipt, signal),
    onAcknowledged: (agentId) => { executionWorker?.wake(agentId); },
  });
  const outboxForReports = reportOutbox();
  const decisionReports = outboxForReports ? new RunnerDecisionReportBridge({ directory: store.directory,
    localProfileId: options.ownerId, instanceId, agentIds: store.agentIds() ?? [], outbox: outboxForReports,
    readLease: (agentId) => runtimeBridge.activeLease(agentId),
  }) : undefined;
  // A listener error poisons availability instead of becoming an uncaught
  // exception or silently reopening a different transport.
  server.on("error", () => { void close(); });
  runtimeBridge.start();
  controlBridge.start();
  signalsBridge.start();
  decisionReports?.start();
  // Restart recovery: orphaned never-signed reservations are released; unfinished attempts poll status while a lease exists.
  try { submissions().recoverOnStart(); } catch { /* Held state keeps every unfinished wallet blocked. */ }
  // Then S8b: interrupted `running` intents are resolved from the journal (never rebuilt) and queues drain.
  try { execution(); } catch { /* A held intent store executes nothing; the next use retries the start. */ }
  // S5c exits, after recovery cleared never-signed pending exits; undefined (nothing constructed) on the exits-off rollback build.
  try { exits(); } catch { /* Retried on the next status read or buy (entry hold); until then every buy is held. */ }
  // Delivery 3b T10: the position reviewer, only while model exits are on (a failed start holds new AI buys and is retried on their next use).
  try { reviewer(); } catch { /* Retried by the brain's review hold. */ }
  // Phase 1 keep-awake: needed while any agent is live_armed or holds an open, exit-pending or held position (a restart starts
  // disarmed, so open positions alone keep the computer awake until the owner arms again or they close).
  if (options.keepAwake) keepAwake = new PrivateKeepAwake({ ...options.keepAwake, needed: () => {
    const agentIds = store.agentIds();
    if (!agentIds) throw new Error("state unavailable");
    const ledgerPositions = positions();
    return agentIds.some((agentId) => readRuntimeState(agentId)?.mode === "live_armed"
      || (ledgerPositions?.positions(agentId).some((item) => item.state !== "closed") ?? false));
  } });
  protectionPass();
  protectionTimer = setInterval(protectionPass, PRIVATE_KEEP_AWAKE_POLL_MS);
  protectionTimer.unref();
  // Owner decision of 17 Nov 2026: each agent's Balchemy-provided RPC grant, fetched once its lease exists and refreshed on time.
  if (options.balchemyRpc) {
    balchemyRpcTimer = setInterval(() => { try { if (!closing) balchemyRpc.pass(); } catch { /* The next pass retries. */ } }, BALCHEMY_RPC_PASS_MS);
    balchemyRpcTimer.unref();
    // A4a final review m5 (version 2 only): every witness host's network is checked once at start, so the first exit never waits on a
    // genesis read. Not awaited; it never throws.
    if (routingAccess.mode === "v2") void routingAccess.witness.verify().catch(() => undefined);
  }
  // K2 one-visit setup: the automatic link after pairing and the spend-ceiling worker (each does nothing until it is due).
  if (autoBind && ceilingWorker) {
    const setupWorkers = { autoBind, ceilingWorker };
    setupTimer = setInterval(() => {
      if (closing) return;
      void setupWorkers.autoBind.pass().catch(() => undefined);
      void setupWorkers.ceilingWorker.pass().catch(() => undefined);
    }, SETUP_PASS_MS);
    setupTimer.unref();
  }
  telemetry.recordLifecycle("start");
  telemetry.start();
  return { socketPath, instanceId, closed, close };
}
