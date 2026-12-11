import { runnerResearchRequestDigest, runnerAssessmentRequestDigest, type RunnerResearchRequest, type RunnerResearchResponse,
  type RunnerAssessmentRequest } from "@balchemyai/agent-sdk";
import * as fs from "node:fs";
import { PrivateBrainModels, PrivateBrainModelError, type PrivateBrainModelConfig } from "./private-brain-models.js";
import { PrivateBrainStore, PrivateBrainStoreError, PRIVATE_BRAIN_SNAPSHOT_FILE, PRIVATE_BRAIN_INITIALIZED_FILE,
  type PrivateBrainStoreOptions } from "./private-brain-store.js";
import { BRAIN_ARCHIVE_PREFIX } from "./private-working-archive.js";
import { parsePrivateBrainRequest, privateBrainSuccess, privateBrainFailure,
  type PrivateBrainRequest, type PrivateBrainResponse, type PrivateBrainErrorCode, type PrivateChatExitWithdrawRefusal } from "./private-brain-protocol.js";
import type { PrivateBrainModelState, PrivateBrainVaultState } from "./private-brain-protocol.js";
import { PrivateModelVault, PrivateModelVaultError } from "./private-model-vault.js";
import { runPrivateConversation, PrivateConversationError } from "./private-conversation.js";
import { privateSecretKind } from "./private-secret-guard.js";
import type { PrivateCapProposalInput } from "./private-spend-cap.js";
import type { RunnerAgentState } from "./protocol.js";
import type { LlmAdapter, LlmMessage, RunnerBrainObservation } from "@balchemyai/agent-sdk";
import type { ConversationRuleCheck, ConversationRuleView, ConversationRuleProposal } from "./private-rule-service.js";
import type { PrivateResearchReceipt } from "./private-research.js";
import { PrivateAssessmentError, type PrivateAssessmentReceipt } from "./private-assessment.js";
import { PrivateWorkingSetStore, PrivateWorkingSetError, type WorkingSetSelector, type WorkingSetSelection } from "./private-working-set.js";
import { projectWorkingContext, renderWorkingContext } from "./private-working-context.js";
import type { RunnerRuntimeActiveLease } from "./runtime-bridge.js";
import type { PrivateRuleService } from "./private-rule-service.js";
import { privateSignalJobId, validatePrivateSignalReceipt, privateSignalAssessmentRequest, privateSignalAssessmentNotRequested,
  privateSignalAssessmentFailure, privateSignalAssessmentEvidence, type PrivateSignalReceiptInput, type PrivateSignalJob,
  type PrivateSignalHoldReason, type PrivateSignalResult, type PrivateSignalAssessment, type PrivateAssessmentFailureReason } from "./private-signal-job.js";
import { assetRef, PRIVATE_RESEARCH_TOKEN_FACTS_ENABLED, privateCandidateReportRequest } from "./private-research-evidence.js";
import { evaluatePrivateOuterPrefilter, privateBoundReportSymbol, privateBoundReportTokenFacts, privateOuterSignalDigest, privateRuleShapeHold,
  type PrivateOuterSignal } from "./private-outer-decision.js";
import { privateAvoidOutcome, privateEntryFacts, privateLaunchObservedAtMs, privateTypedEntryFails } from "./private-typed-rules.js";
import { PrivateResearchError } from "./private-research.js";
import type { PrivateResearchPacing } from "./private-research-pacer.js";
import type { PrivateBrainEngineStatus } from "./private-brain-protocol.js";
import { classifyPrivateProviderFailure, privateProviderFailureText, type PrivateProviderFailureLabel } from "./private-provider-failure.js";
import { requestPrivateSignalDecision, privateSignalDecisionMessages, privateSignalDecisionMessagesV2, privateSignalDecisionMessagesV3, PrivateSignalModelError,
  PRIVATE_SIGNAL_DECISION_MAX_TOKENS, type PrivateSignalDecisionFact, type PrivateSignalDecisionLimits } from "./private-signal-decision.js";
import { PRIVATE_JUDGMENT_CAPABILITIES, PRIVATE_JUDGMENT_SIZE_BPS_V2, privateJudgmentLamportsSol, privateJudgmentReadingsOn, privateJudgmentRevision,
  type PrivateJudgmentCapabilities } from "./private-judgment.js";
import { PRIVATE_READINGS_MAX_STATEMENT_BYTES, PRIVATE_READINGS_MAX_STATEMENTS, privateReadingsHeadLines, privateReadingsSetupInput, privateReadingsTripwire, privateRevisionReadings, PrivateReadingsError,
  requestPrivateReadings, type PrivateReadingsFailure } from "./private-readings.js";
import type { BehaviorRuleReadingRefusal } from "@balchemyai/agent-rules";
import type { PrivateSpendLimits } from "./private-spend-ledger.js";
import type { PrivateSpendRemaining } from "./private-spend-cap.js";
import type { PrivateSignalPlanSpendCaps } from "./private-signal-plan.js";
import { PrivateModelBudget, PrivateModelBudgetError, privateModelBudgetReply } from "./private-model-budget.js";
import { meterPrivateModelAdapter, privateModelCallEstimate } from "./private-model-budget-meter.js";
import { PrivatePositionReviewError, PRIVATE_REVIEW_MAX_TOKENS, PRIVATE_REVIEW_TIMEOUT_MS, privatePositionReviewsOn, privateReviewCapacity,
  privateReviewKeepMicroUsd, privateReviewSellRules } from "./private-position-review.js";
import { parsePrivateModelBudgetRequest, privateModelBudgetSuccess, privateModelBudgetFailure, PRIVATE_MODEL_BUDGET_CHANNEL_ERRORS,
  type PrivateModelBudgetRequest, type PrivateModelBudgetResponse, type PrivateModelBudgetChannelError } from "./private-model-budget-protocol.js";
import { PrivateAutonomyError, unpreparedPrivateAutonomyStatus } from "./private-autonomy.js";
import { parsePrivateAutonomyRequest, privateAutonomySuccess, privateAutonomyFailure,
  PRIVATE_AUTONOMY_CHANNEL_ERRORS, type PrivateAutonomyRequest, type PrivateAutonomyResponse,
  type PrivateAutonomyChannelError } from "./private-autonomy-protocol.js";

import { PrivateSizingError, type PrivateBuyAmountPolicy } from "./private-sizing.js";
import { parsePrivateSizingRequest, privateSizingSuccess, privateSizingFailure, PRIVATE_SIZING_CHANNEL_ERRORS,
  type PrivateSizingRequest, type PrivateSizingResponse, type PrivateSizingChannelError } from "./private-sizing-protocol.js";
import { buildPrivateSignalPlan, type PrivateSignalPlan } from "./private-signal-plan.js";
import type { PrivateSignalPage } from "./private-signal-protocol.js";
import { addRunnerAgent } from "./agent-roster.js";
import type { BehaviorRuleExecutionFeature, BehaviorRuleRevision } from "@balchemyai/agent-rules";
import { readPrivateHolderWallets } from "./private-holder-wallets.js";
import { readPrivateHolderShares, type PrivateHolderShareReader, type PrivateHolderShares } from "./private-holder-share.js";
import { privateEntryCurveStale, privateHolderWalletsCounts, privateResearchHolderCount, privateResearchTokenFactsWanted, privateTopHolderCounts,
  privateWithFreshCurve } from "./private-typed-rules.js";
import { PRIVATE_CURVE_FACT_NEEDS, privateTokenFactNeeds, privateTokenFactsNeeded, readPrivateTokenFacts } from "./private-token-facts-read.js";
import type { PrivateEntryFactRecord, PrivateTokenFacts } from "./private-token-facts.js";
import type { PrivateEntryFactsReader } from "./private-rpc-routing.js";
import { privateDcaEvidence, type PrivateDcaEvidenceResult } from "./private-dca.js";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { PRIVATE_ADHOC_BUYS_ENABLED, PRIVATE_CHAT_EXITS_ENABLED, PRIVATE_CHAT_PLAN_APPROVAL_TTL_MS, PRIVATE_CHAT_PLAN_APPROVAL_WORD, PRIVATE_CHAT_PLANS_ENABLED, PrivateChatPlanStore, PrivateChatPlanStoreError,
  privateChatPlanApprovalCheck, privateChatPlanBuyBasisOf, privateChatPlanResearchRequest, privateChatPlanView, requestPrivateChatPlanSummary, runPrivateChatInterpret,
  type PrivateChatPlanApproval, type PrivateChatPlanApprovalGrant, type PrivateChatPlanConfirm, type PrivateChatPlanRecord, type PrivateChatPlanRefusal,
  type PrivateChatPlanBuyBasis } from "./private-chat-plans.js";
import { PRIVATE_CHAT_EXIT_MAX_POSITIONS, PrivateChatExitHoldError, PrivateChatExitStore, PrivateChatExitStoreError, privateChatExitInstructions, privateChatExitLive,
  privateChatExitHoldOf, privateChatExitStanding, privateChatExitVerified, privateChatExitWords, type PrivateChatExitHold, type PrivateChatExitInput,
  type PrivateChatExitKeys, type PrivateChatExitSealed,
  type PrivateChatPositionInstruction } from "./private-chat-exits.js";
import type { PrivateAdhocBuy } from "./private-adhoc-store.js";
import { privateRevisionApprovalRequired } from "./private-adhoc-arming.js";
import type { PrivatePosition } from "./private-positions.js";
import { splitSetupLine, type SetupLine } from "./setup-guide.js";

/** `done` (a signal receipt being recorded only): settles when that receipt's preparation ends, so an owner chat waits for it (B1). */
interface Active { jobId: string; abort: AbortController; kind?: "signal"; started?: boolean; done?: Promise<void> }
/** 0.13.0 B1 (D-20261205-04): how long an owner chat_create waits for a signal receipt of the same agent being recorded (a short local write)
 * instead of answering busy; well under the client's 3 s request deadline (private-brain-client.ts). */
const PRIVATE_CHAT_RECEIPT_WAIT_MS = 1_500;
/** 0.13.0 B4 (N-1): how many plans' approval-window anchors this daemon run keeps (oldest dropped first). */
const PLAN_ANCHOR_LIMIT = 256;
/** Freshness limits shared with guard() and the prefilter's maximumSignalAgeMs; the assessment never spends the last margin. */
const SIGNAL_MAX_AGE_MS = 300_000;
/** 0.13.0: the part of a signal's age budget its research wait leaves for the research call itself (up to 20 s) and the decision. */
const PRIVATE_SIGNAL_RESEARCH_RESERVE_MS = 60_000;
const ASSESSMENT_MAX_MS = 20_000;
const ASSESSMENT_MARGIN_MS = 2_000;
/** The time bound of one setup interpret (its model call and the corrective retry together); the client waits 70 s for the answer. */
export const PRIVATE_BRAIN_INTERPRET_TIMEOUT_MS = 60_000;
class SignalHold extends Error {
  constructor(readonly reason: PrivateSignalHoldReason) { super(`Private signal held: ${reason}`); }
}
function allowanceHold(error: unknown): SignalHold {
  if (error instanceof SignalHold) return error;
  // The daily AI budget: a refusal holds the job; its storage problems reuse the existing closed holds.
  if (error instanceof PrivateModelBudgetError)
    return new SignalHold(error.code === "model_budget_exhausted" || error.code === "clock_rollback" || error.code === "review_budget_reserved"
      ? error.code : "call_allowance_unavailable");
  if (error instanceof PrivateAutonomyError && ["daily_call_limit", "token_cooldown", "legacy_usage_unknown", "clock_rollback"].includes(error.code))
    return new SignalHold(error.code as PrivateSignalHoldReason);
  return new SignalHold("call_allowance_unavailable");
}
export interface PrivateBrainServiceOptions extends PrivateBrainStoreOptions {
  readState(agentId: string): RunnerAgentState | undefined;
  /** Production transport returns the pinned acquisition receipt for local persistence. */
  /** 0.13.0: `pacing` (a launchpad signal's wait bound and budget block, private-research-pacer.ts); absent, the pacer's defaults. */
  researchReceipt?(agentId: string, request: RunnerResearchRequest, signal: AbortSignal, pacing?: PrivateResearchPacing): Promise<PrivateResearchReceipt>;
  /** 0.13.0: the daemon's research status for the cockpit (`engine_status`, read-only); absent, it reads ready. */
  researchStatus?(agentId: string): PrivateBrainEngineStatus["research"];
  /** Compatibility test seam without durable research context. Not used by the daemon. */
  research?(agentId: string, request: RunnerResearchRequest, signal: AbortSignal): Promise<RunnerResearchResponse>;
  /** Read-only pre-trade evidence for a resolved saved plan. Never changes the plan or authorizes execution. */
  assessmentReceipt?(agentId: string, request: RunnerAssessmentRequest, signal: AbortSignal, timeoutMs?: number): Promise<PrivateAssessmentReceipt>;
  /** Test seam only: production uses the direct provider factory. */
  modelFactory?: (config: PrivateBrainModelConfig) => LlmAdapter;
  readLease?(agentId: string): Readonly<RunnerRuntimeActiveLease> | undefined;
  readConfirmedRules?: PrivateRuleService["readConfirmedRevision"];
  /** S8b: called once with each newly completed signal job (the execution queue admits it). A throw never changes the job. */
  onSignalCompleted?(job: PrivateSignalJob): void;
  /** Called once with each signal job that reached a final state (completed, held or failed), after it is durable. Used only
   * for the bounded decision report outbox; a throw is ignored and never changes the job or its admission. */
  onSignalTerminal?(job: PrivateSignalJob): void;
  rules?: {
    read(agentId: string, chain: "solana" | "base"): ConversationRuleView;
    propose(jobId: string, view: ConversationRuleView, exactSource: string): ConversationRuleProposal;
    /** Canary finding 19: the dry compile of a draft before it is proposed (nothing stored). Absent: drafts are proposed as before. */
    check?(agentId: string, view: ConversationRuleView, exactSource: string): ConversationRuleCheck;
  };
  /** S4: saves an unconfirmed spend cap proposal from the owner's chat (never the ledger; only the CLI confirmation saves caps). */
  spendCaps?: { propose(agentId: string, caps: PrivateCapProposalInput): { proposalId: string } };
  /** Cockpit setup guide: the agent's setup state as compact JSON of closed values and public facts (never a secret). */
  readSetup?(agentId: string, signal: AbortSignal): string | Promise<string>;
  /** Cockpit UX T4: whether the agent's first setup is still open (setup-steps.ts firstSetupOpen: rules, spend limits and buy size not all
   * saved); while it is, the chat guide proposes nothing (no spend cap, buy size or rule proposal is saved and no card line is added). A
   * throw counts as open. */
  readSetupOpen?(agentId: string, signal: AbortSignal): boolean | Promise<boolean>;
  /** K1 entry facts: the agent's ENTRY-class Solana reader (two Balchemy-provided sources must agree) for the top-N holder share of a
   * rule that needs it. Absent or undefined: the share is unknown and such a rule holds. */
  readEntryRpc?(agentId: string): PrivateHolderShareReader | undefined;
  /** Data phase 0a token facts (PLAN-VERI-FAZ0 §3.1): the agent's entry token-fact reader (private-rpc-routing.ts entryFactsReader),
   * asked only when a rule names a tax filter or a creator list. Absent or undefined: those facts are unknown and such a rule holds. */
  readEntryFactsRpc?(agentId: string): PrivateEntryFactsReader | undefined;
  /** K4 launchpad provenance (private-launchpads.ts): `prepare` refreshes a stale catalog or subscription before a launchpad decision
   * (never throws); `admitted` is the synchronous check every guard pass repeats. Absent: every launchpad signal holds. */
  launchpads?: {
    prepare(agentId: string, bindingDigest: string, signal: AbortSignal): Promise<void>;
    admitted(agentId: string, receipt: PrivateSignalReceiptInput): boolean;
  };
  /** Delivery 3a-1: the owner's spend caps and today's remaining daily cap (the spend ledger's status, read-only). A judgment signal binds
   * the caps' revision and its plan is held above them (3a-2: sized from the per-buy amount, never lowered to a cap); it is never read for a
   * legacy head. Absent or throwing: a judgment signal holds. */
  readSpendLimits?(agentId: string): { limits: PrivateSpendLimits; remaining: PrivateSpendRemaining };
  /** Stage K (plan 12.2, the daemon): the daily loss stop's hold of a signal, checked in every guard before and between model calls, so the AI
   * budget is not spent on a signal that cannot buy (`daily_loss_stop`; a day that cannot be counted holds `admission_unavailable`). A throw
   * holds `admission_unavailable`. Absent: no hold. */
  kernelHold?(agentId: string): "daily_loss_stop" | "admission_unavailable" | null;
  /** Delivery 3b T10 (plan 3.1 O2 and M8, the daemon's position reviewer; present only while model exits are on): the review hold of a
   * signal, checked in every guard beside kernelHold, so before any model call. A throw holds `reviews_unavailable`. Absent: no hold. */
  reviewHold?(agentId: string): "review_capacity" | "reviews_unavailable" | PrivateChatExitHold | null;
  /** Delivery 3b T10 (plan 3.1 budget; present only while model exits are on): whether the shared chat and entry adapter keeps
   * PRIVATE_REVIEW_KEEP_BPS of the daily AI limit for position reviews (the head has a sell rule a review may cite, or a position needs
   * reviews). A throw keeps it. Absent: no keep (the budget behaves exactly as before). The review call itself never keeps anything. */
  reviewKeep?(agentId: string): boolean;
  /** Delivery 3a-1 daemon test seam (private-judgment.ts). Absent: PRIVATE_JUDGMENT_CAPABILITIES (the production constants); with
   * them off a judgment head is decided like any other revision this runner cannot execute (held rules_invalid before any model call). */
  judgment?: PrivateJudgmentCapabilities;
  /** Data phase 0c test-only seam: send `includeTokenFacts` when the rules want it (privateResearchTokenFactsWanted) even while
   * PRIVATE_RESEARCH_TOKEN_FACTS_ENABLED is off. It can only switch the flag on; the host never passes it, and nothing at runtime (no env
   * var, file or IPC) can set it. */
  researchTokenFacts?: true;
  /** Data track DW test-only seam (review F3): execution features declared for the prefilter and the plan's execution policy beyond
   * PRIVATE_RULE_SUPPORTED_FEATURES, so the holder-wallets read site can run in a test before `holder_wallets.v1` is declared. The host
   * never passes it, and nothing at runtime (no env var, file or IPC) can set it. */
  dataFeatures?: readonly BehaviorRuleExecutionFeature[];
  /** Agent language layer L5 test-only seam (replaces PRIVATE_CHAT_PLANS_ENABLED): a chat message may be read as a plan, and plan_read /
   * plan_confirm are served. The host never passes it, and nothing at runtime (no env var, file or IPC) can set it. */
  chatPlans?: boolean;
  /** D-20261202-09 test-only seam (replaces PRIVATE_ADHOC_BUYS_ENABLED): with `chatPlans`, plan_approve is served. The host never passes it, and
   * nothing at runtime (no env var, file or IPC) can set it. */
  adhocBuys?: boolean;
  /** L8 test-only seam (PRIVATE_CHAT_EXITS_ENABLED, off): with `chatPlans`, AI sells (`judgment.modelExits`) and the bindings, a new plan
   * shows its exit rows as needing the owner's yes and plan_approve takes that yes. The host never passes it, and nothing at runtime (no env
   * var, file or IPC) can set it. */
  chatExits?: boolean;
  /** The process-monotonic clock of the approval grants (review AA-9). Absent: performance.now(). Only specs pass it. */
  monotonicNow?(): number;
  /** Agent language layer L8: the position ledger and the one-off buy records a standing chat exit binds through (read-only; a throw is
   * unreadable). Wired whatever the switches (D-20261202-06); absent (the exits-off build): no instruction is ever bound. */
  chatExitBindings?: PrivateChatExitBindings;
}
/** L8 bindings of the standing chat exits (the daemon wires them only where exits are available). */
export interface PrivateChatExitBindings {
  positions(agentId: string): readonly PrivatePosition[];
  adhocBuys(agentId: string): readonly PrivateAdhocBuy[];
  /** Review R3-4 (D-20261202-08): one confirmed rule revision by id (a lot's opening revision, or the plan's head); a throw is unreadable. */
  readRevision(agentId: string, revisionId: string): BehaviorRuleRevision;
  /** Review R3-1: the trading wallet's `chat_exit` authority tag (private-trading-keystore.ts authorityTag and verifyAuthorityTag): `tag`
   * at the proven yes, `verify` before any stored exit is offered (a throw, such as a locked wallet, is unreadable); `unlocked` is checked
   * before a yes that keeps an exit is recorded. Review M2: `isLocked` (the wallet's status is exactly `locked`) decides whether a `verify`
   * that throws is `chat_exits_locked` (unlock it) or `chat_exits_unverified` (absent, held or unreadable wallet; a throw is not locked). */
  keys: {
    unlocked(agentId: string): boolean;
    isLocked(agentId: string): boolean;
    tag(agentId: string, fields: readonly string[]): string;
    verify(agentId: string, fields: readonly string[], tag: string): boolean;
  };
  /** Review I1: after the owner's withdrawal, drops every pending AI sell proposal citing a withdrawn exit (`all`: any chat exit). Process-local
   * (the exit worker's memory); a throw is ignored (the worker also reads the cited exit again right before it acts). */
  dropProposals?(agentId: string, exitIds: readonly string[] | "all"): void;
}

/** Delivery 3a-1: the caps a plan v2 records (null unless both caps are SOL amounts of a saved revision). */
function privateJudgmentSpendCaps(limits: PrivateSpendLimits): PrivateSignalPlanSpendCaps | null {
  return limits.revision > 0 && limits.perTrade.kind === "lamports" && limits.daily.kind === "lamports"
    ? { revision: limits.revision, perTradeLamports: limits.perTrade.lamports, dailyLamports: limits.daily.lamports } : null;
}
/** Delivery 3a-1: the limits a decision v2 is told (code-built from the ledger) and the sizes it may name. Delivery 3a-2: the per-buy
 * amount (the sizing policy's amountSol, the base of every size), the most per buy, and the sizes of PRIVATE_JUDGMENT_SIZE_BPS_V2. */
function privateJudgmentDecisionLimits(spend: { limits: PrivateSpendLimits; remaining: PrivateSpendRemaining },
  policy: { amountSol: string } | null): PrivateSignalDecisionLimits {
  return { perBuySol: policy?.amountSol ?? null,
    perTradeMaxSol: spend.limits.perTrade.kind === "lamports" ? privateJudgmentLamportsSol(spend.limits.perTrade.lamports) : null,
    dailyRemainingSol: spend.remaining.kind === "lamports" ? privateJudgmentLamportsSol(spend.remaining.lamports) : null,
    sizeOptionsBps: PRIVATE_JUDGMENT_SIZE_BPS_V2 };
}
/** Delivery 3a-1: the typed entry facts the prefilter read, with their source and time (numbers and closed names only). Review A F-7: `label`
 * (the holder wallets' read, data track DW version 2: "Balchemy data, not independently verified", a code constant) is carried on the
 * records of that read, so the decision is told what the program tells the owner. */
export function privateJudgmentDecisionFacts(records: readonly PrivateEntryFactRecord[], label: string | null = null): PrivateSignalDecisionFact[] {
  return records.map((record) => ({ key: record.key, value: record.value, ...(record.range ? { range: { ...record.range } } : {}),
    source: record.source, observedAtMs: record.observedAtMs, ...(label !== null ? { label } : {}) }));
}

/** Audit finding 3 of phase 0c: a DCA add's holder count is refreshed once it is this close to its 300 s TTL (or unknown). */
export const PRIVATE_DCA_HOLDER_COUNT_REFRESH_MARGIN_MS = 60_000;

/** Jobs are acknowledged only after durable creation. Archive and provider work
 * yield independently of socket handlers and the control command queue. */
export class PrivateBrainService {
  private store?: PrivateBrainStore;
  private storeOpen?: Promise<PrivateBrainStore>;
  private readonly storeAbort = new AbortController();
  private readonly chatWork = new Set<Promise<PrivateBrainResponse>>();
  private readonly signalWork = new Set<Promise<void>>();
  private readonly signalReads = new Set<Promise<unknown>>();
  private readonly sizingWork = new Set<Promise<PrivateSizingResponse>>();
  private readonly autonomyWork = new Set<Promise<PrivateAutonomyResponse>>();
  private readonly lastSignalTerminal = new Map<string, RunnerBrainObservation["lastTerminal"]>();
  private readonly signalPending = new Map<string, string[]>();
  private readonly preparing = new Map<string, Active>();
  private readonly models: PrivateBrainModels;
  private readonly pending = new Map<string, string>();
  /** 0.13.0 U3: the setup line removed from a queued chat job's text, by job ID (memory only; taken when the job runs). */
  private readonly setupLines = new Map<string, SetupLine>();
  private readonly active = new Map<string, Active>();
  private readonly inFlight = new Set<Promise<void>>();
  private scheduled = false;
  private closed = false;
  private closePromise?: Promise<void>;
  private vault?: PrivateModelVault;
  private workingSet?: PrivateWorkingSetStore;
  private workingSetOpen?: Promise<PrivateWorkingSetStore>;
  private readonly workingSetAbort = new AbortController();
  private vaultUnavailable = false;
  private budget?: PrivateModelBudget;
  private budgetUnavailable = false;
  private readonly credentialOperations = new Map<string, AbortController>();
  private readonly credentialWork = new Set<Promise<PrivateBrainResponse>>();
  /** L3: setup interpret calls in flight, each with its agent (aborted by cancelAgent and close). */
  private readonly interpretWork = new Set<Promise<PrivateBrainResponse>>();
  private readonly interpretAborts = new Map<AbortController, string>();
  /** Delivery 3b T10: each shared metered adapter's sibling for position reviews (the same provider adapter, metered with keep 0), and the
   * review calls in flight with their agent (aborted by cancelAgent and close). */
  private readonly reviewAdapters = new WeakMap<LlmAdapter, LlmAdapter>();
  /** 0.13.0 (D-20261205-04 (2)): each shared adapter's signal-decision sibling (same provider adapter; leaves the owner's chat keep). */
  private readonly signalAdapters = new WeakMap<LlmAdapter, LlmAdapter>();
  private readonly reviewAborts = new Map<AbortController, string>();
  private readonly reviewWork = new Set<Promise<unknown>>();
  /** L5: the chat plan store (opened on first use) and the read-only plan work in flight, keyed by plan id with its agent. */
  private planStore?: PrivateChatPlanStore;
  /** L8: the standing chat exit store (opened on first use). */
  private exitStore?: PrivateChatExitStore;
  private readonly planWork = new Map<string, { agentId: string; abort: AbortController; work: Promise<void> }>();
  /** Review AA-1 (option b): the grants of proven yeses, keyed by agent, plan and step. Only plan_approve with the owner socket's verified
   * proof adds one; takePlanApproval removes it (at most once); a restart loses them all (nothing in a file can make one). */
  private readonly approvalGrants = new Map<string, PrivateChatPlanApprovalGrant>();
  /** Every grant this service made (checkPlanApproval accepts no other object, so no caller can build one from a plan file's data). */
  private readonly issuedGrants = new WeakSet<PrivateChatPlanApprovalGrant>();
  /** 0.13.0 B4 (N-1): plan id -> the monotonic anchor of its approval window (anchorPlan). */
  private readonly planAnchors = new Map<string, { monoMs: number; wallMs: number }>();

  private readonly options: PrivateBrainServiceOptions;
  /** 0.13.0: the last failed provider call of each agent (cleared by the next answer); memory only, for the engine status. */
  private readonly modelFailures = new Map<string, PrivateBrainEngineStatus["model"]>();
  private readonly agentList: string[];

  constructor(options: PrivateBrainServiceOptions) {
    this.agentList = [...options.agentIds]; this.options = { ...options, agentIds: this.agentList };
    // Every configured adapter, including an injected test factory's, is metered by the daily AI budget. Delivery 3b T10: the shared one
    // (chat, entries, setup) keeps the review share while reviews may be needed (reviewKeep, only while model exits are on); its review
    // sibling meters the same provider adapter with keep 0.
    this.models = new PrivateBrainModels(options.agentIds, (agent) => this.cancelAgent(agent), options.modelFactory,
      (agentId, selected, adapter) => {
        // 0.13.0: every provider call's outcome is noted for the model status (memory only).
        const outcome = (label: PrivateProviderFailureLabel | null): void => {
          if (label === null) this.modelFailures.delete(agentId); else this.modelFailures.set(agentId, { lastFailure: label, at: Date.now() });
        };
        const shared = meterPrivateModelAdapter(adapter, { agentId, ...selected, outcome, ...(options.reviewKeep ? { keep: () => this.reviewKeepMicroUsd(agentId) } : {}) },
          () => this.getBudget());
        if (options.reviewKeep) this.reviewAdapters.set(shared, meterPrivateModelAdapter(adapter, { agentId, ...selected, outcome }, () => this.getBudget()));
        // 0.13.0 (D-20261205-04 (2)): the signal-decision sibling keeps the review share as the shared one does and also the owner's chat keep.
        this.signalAdapters.set(shared, meterPrivateModelAdapter(adapter, { agentId, ...selected, outcome, signal: true,
          ...(options.reviewKeep ? { keep: () => this.reviewKeepMicroUsd(agentId) } : {}) }, () => this.getBudget()));
        return shared;
      });
  }

  /** Owner decision of 19 Nov 2026 (agent-roster.ts): an agent added to the running daemon. Its model starts locked; the job journal,
   * vault, working set and AI budget opened so far learn the id (one opening now learns it when it resolves); every other agent's
   * model, key, jobs and budget are untouched. Idempotent; throws (changing nothing) on an invalid id or past 64 agents. */
  addAgent(agentId: string): void {
    if (!addRunnerAgent(this.agentList, agentId)) return;
    this.models.addAgent(agentId);
    this.store?.addAgent(agentId); this.vault?.addAgent(agentId); this.workingSet?.addAgent(agentId); this.budget?.addAgent(agentId);
    this.exitStore?.addAgent(agentId);
  }

  /** Enum-only current-instance projection. No journal/vault initialization or history scan. */
  observeBrain(rules: RunnerBrainObservation["rules"], agentId: string): RunnerBrainObservation {
    if (this.closed || !this.options.agentIds.includes(agentId)) throw new PrivateBrainStoreError("state_unavailable");
    this.options.assertAvailable();
    const active = this.active.get(agentId);
    const signal = active?.kind === "signal" && !active.abort.signal.aborted ? active : undefined;
    return Object.freeze({ version: 1, model: this.models.state(agentId).state, rules,
      activity: signal ? signal.started ? "running" : "pending" : this.signalPending.get(agentId)?.length ? "pending" : "idle",
      lastTerminal: this.lastSignalTerminal.get(agentId) ?? "none" });
  }
  private observedTerminal(job: PrivateSignalJob): void {
    if (job.state !== "received" && job.state !== "running") {
      this.lastSignalTerminal.set(job.agentId, job.state);
      try { this.options.onSignalTerminal?.(job); } catch { /* A report is never part of the decision. */ }
    }
  }

  /** Owner-local exact reference lookup; never calls a model or a provider. */
  async readIntentEvidence(agentId: string, refId: string, nowMs: number, signal: AbortSignal): Promise<{
    selection: WorkingSetSelection; assertCurrent(): void;
  }> {
    const guard = (): void => {
      if (this.closed || signal.aborted) throw new PrivateBrainStoreError("state_unavailable");
      this.options.assertAvailable();
      if (!this.options.agentIds.includes(agentId)) throw new PrivateBrainStoreError("unknown_agent");
    };
    guard(); const store = await this.getWorkingSet(); guard();
    const checkpoint = store.captureCheckpointGuard();
    const selection = await store.selectAsync({ localAgentId: agentId, conversationId: "main" }, { kind: "refId", refId }, nowMs, { signal, guard });
    const assertCurrent = (): void => { guard(); checkpoint(); };
    assertCurrent(); return { selection, assertCurrent };
  }

  /** The never-buy symbol of a completed decision at the build choke point: the symbol its own bound reports carry
   * (privateBoundReportSymbol over the asset's current working-set selection, conversation "main"); null when unknown. */
  async entrySymbol(agentId: string, refId: string, bindings: Parameters<typeof privateBoundReportSymbol>[2], signal?: AbortSignal): Promise<string | null> {
    const guard = (): void => {
      if (this.closed || signal?.aborted) throw new PrivateBrainStoreError("state_unavailable");
      this.options.assertAvailable();
      if (!this.options.agentIds.includes(agentId)) throw new PrivateBrainStoreError("unknown_agent");
    };
    guard(); const store = await this.getWorkingSet(); guard();
    const queryScope = { localAgentId: agentId, conversationId: "main" };
    const selection = await store.selectAsync(queryScope, { kind: "refId", refId }, Date.now(), { ...(signal ? { signal } : {}), guard });
    guard();
    return privateBoundReportSymbol(selection, { localProfileId: this.options.localProfileId, agentId, conversationId: "main" }, bindings, Date.now());
  }

  /** Data phase 0c (audit finding 4): the token facts of a completed decision's own bound reports at the build choke point
   * (privateBoundReportTokenFacts over the asset's current working-set selection, conversation "main"), so the build and the signature
   * decide a non-launchpad age and the creator on the facts the prefilter used. Only while this runner sends the flag at all
   * (PRIVATE_RESEARCH_TOKEN_FACTS_ENABLED or its test seam): otherwise no report can carry them and nothing is read (undefined). */
  async entryResearch(agentId: string, refId: string, bindings: Parameters<typeof privateBoundReportTokenFacts>[2],
    signal?: AbortSignal): Promise<ReturnType<typeof privateBoundReportTokenFacts>> {
    if (!this.researchTokenFactsEnabled()) return undefined;
    const guard = (): void => {
      if (this.closed || signal?.aborted) throw new PrivateBrainStoreError("state_unavailable");
      this.options.assertAvailable();
      if (!this.options.agentIds.includes(agentId)) throw new PrivateBrainStoreError("unknown_agent");
    };
    guard(); const store = await this.getWorkingSet(); guard();
    const queryScope = { localAgentId: agentId, conversationId: "main" };
    const selection = await store.selectAsync(queryScope, { kind: "refId", refId }, Date.now(), { ...(signal ? { signal } : {}), guard });
    guard();
    return privateBoundReportTokenFacts(selection, { localProfileId: this.options.localProfileId, agentId, conversationId: "main" }, bindings, Date.now());
  }

  /** K1b DCA: fresh usable research of exactly `mint` for one add. The working set's (conversation "main") when every report stays
   * fresh long enough (privateDcaEvidence), else one research query (candidate report with onchain data, under the active lease)
   * appended to the working set and read again. Never calls a model; a failure is a throw or a closed reason. */
  async dcaEvidence(agentId: string, mint: string, signal: AbortSignal, options?: { tokenFacts: boolean; holderCount?: boolean }): Promise<PrivateDcaEvidenceResult> {
    const guard = (): void => {
      if (this.closed || signal.aborted) throw new PrivateBrainStoreError("state_unavailable");
      this.options.assertAvailable();
      if (!this.options.agentIds.includes(agentId)) throw new PrivateBrainStoreError("unknown_agent");
    };
    guard();
    const asset = assetRef("solana", mint);
    const queryScope = { localAgentId: agentId, conversationId: "main" };
    const scope = { localProfileId: this.options.localProfileId, ...queryScope };
    const store = await this.getWorkingSet(); guard();
    const read = async (): Promise<PrivateDcaEvidenceResult> => {
      const selection = await store.selectAsync(queryScope, { kind: "refId", refId: asset.refId }, Date.now(), { signal, guard });
      guard(); return privateDcaEvidence(selection, scope, mint, Date.now());
    };
    // Data phase 0c: the add's rules need the report's token facts and this runner sends the flag; a fresh report without them (the
    // signal buy's own, flagless) is refreshed once with a flagged query instead of holding every add until it ages out.
    // Audit finding 3: a holder_count rule also refreshes once when the reports' holder count is unknown now or within 60 s of its own
    // 300 s TTL (the report itself stays usable for ~25 minutes); at most one query per call, the worker's DCA backoff bounds the rest.
    const tokenFacts = options?.tokenFacts === true && this.researchTokenFactsEnabled();
    const first = await read();
    const refreshFacts = (result: Extract<PrivateDcaEvidenceResult, { ok: true }>): boolean => {
      if (!tokenFacts) return false;
      const research = result.reports.map((item) => item.tokenFacts);
      if (!research.some((item) => item !== undefined)) return true;
      if (options?.holderCount !== true) return false;
      const at = Date.now();
      return privateResearchHolderCount(research, at) === null || privateResearchHolderCount(research, at + PRIVATE_DCA_HOLDER_COUNT_REFRESH_MARGIN_MS) === null;
    };
    if ((first.ok && !refreshFacts(first))
      || (!first.ok && first.reason === "evidence_mismatch") || !this.options.researchReceipt) return first;
    const lease = this.options.readLease?.(agentId);
    if (!lease || lease.instanceId !== this.options.instanceId || !Number.isFinite(lease.remainingMs) || lease.remainingMs <= 0) return first;
    const request: RunnerResearchRequest = privateCandidateReportRequest("solana", mint, tokenFacts);
    const requestDigest = runnerResearchRequestDigest(request);
    const research = await this.options.researchReceipt(agentId, request, signal); guard();
    const target = research.expectedTarget;
    if (target.frontendOrigin !== lease.frontendOrigin || target.agentId !== lease.agentId || target.bindingDigest !== lease.bindingDigest
      || target.instanceId !== lease.instanceId || target.epoch !== lease.epoch || target.runnerPublicKey !== lease.runnerPublicKey
      || runnerResearchRequestDigest(target.request) !== requestDigest || research.response.requestDigest !== requestDigest) return { ok: false, reason: "evidence_mismatch" };
    await store.appendAsync({ ...queryScope, jobId: `dca:${requestDigest.slice(0, 32)}:${Date.now()}`, requestId: requestDigest, receipt: research }, guard, signal);
    guard();
    return read();
  }

  handle(input: PrivateBrainRequest): PrivateBrainResponse {
    const request = parsePrivateBrainRequest(input);
    try {
      if (this.closed) return privateBrainFailure(request, "closing");
      if (request.localProfileId !== this.options.localProfileId) return privateBrainFailure(request, "profile_conflict");
      if (request.instanceId !== this.options.instanceId) return privateBrainFailure(request, "instance_conflict");
      if (!this.options.agentIds.includes(request.agentId)) return privateBrainFailure(request, "unknown_agent");
      switch (request.action) {
        case "model_status": return this.modelResponse(request, this.models.state(request.agentId));
        // 0.13.0: read-only, memory only (nothing is stored, sent or decided from it).
        case "engine_status": return privateBrainSuccess(request, { engine: {
          research: this.options.researchStatus?.(request.agentId) ?? { state: "ready", until: null, skipped: 0, since: null },
          model: this.modelFailures.get(request.agentId) ?? { lastFailure: null, at: null } } });
        case "model_configure": return this.modelResponse(request, this.models.configure(request.agentId, request.expectedRevision,
          { provider: request.provider, model: request.model, apiKey: request.apiKey }));
        case "model_lock": return this.modelResponse(request, this.models.lock(request.agentId, request.expectedRevision));
        case "model_save": case "model_unlock": case "model_reselect": return privateBrainFailure(request, "invalid_request");
        case "chat_read": case "chat_cancel": case "chat_create": return privateBrainFailure(request, "invalid_request");
        // L3: served only by handleInterpret (it awaits a model call).
        case "setup_interpret": return privateBrainFailure(request, "invalid_request");
        // L5: served only by handlePlan.
        case "plan_read": case "plan_confirm": case "plan_approve": return privateBrainFailure(request, "invalid_request");
        // Review R3-9: served only by handleChatExit (it needs the owner socket's proof). Review I3: so is the list.
        case "chat_exit_withdraw": case "chat_exit_list": return privateBrainFailure(request, "invalid_request");
        // 0.13.0 B3: served by the daemon from the one-off buy store and its worker, never by the brain.
        case "adhoc_outcomes": return privateBrainFailure(request, "invalid_request");
      }
    } catch (error: unknown) { return privateBrainFailure(request, this.error(error)); }
  }

  /** Historical lookup is asynchronous. No socket disconnect resubmits a job;
   * callers recover uncertain acknowledgements using the same read-only ID. */
  handleChat(input: PrivateBrainRequest): Promise<PrivateBrainResponse> {
    const request = Object.freeze({ ...parsePrivateBrainRequest(input) });
    if (this.chatWork.size >= 16) return Promise.resolve(privateBrainFailure(request, "busy"));
    const work = this.chat(request);
    this.chatWork.add(work);
    void work.then(() => this.chatWork.delete(work), () => this.chatWork.delete(work));
    return work;
  }

  /** Agent language layer L3 (design 2.1, 2.2, 2.6, 2.7 "Model budget", 2.9; D-20261129-23, D-20261129-24): one setup interpret call over
   * the owner's own strategy text, on the metered adapter (the daily AI budget; a refusal is a closed result, no provider call). The readings
   * switch is checked before any model, budget or store is touched. Nothing is stored: the owner confirms on the card. */
  handleInterpret(input: PrivateBrainRequest): Promise<PrivateBrainResponse> {
    const request = Object.freeze({ ...parsePrivateBrainRequest(input) });
    if (this.interpretWork.size >= 4) return Promise.resolve(privateBrainFailure(request, "busy"));
    const work = this.interpret(request);
    this.interpretWork.add(work);
    void work.then(() => this.interpretWork.delete(work), () => this.interpretWork.delete(work));
    return work;
  }

  private async interpret(request: PrivateBrainRequest): Promise<PrivateBrainResponse> {
    try {
      if (this.closed) return privateBrainFailure(request, "closing");
      if (request.localProfileId !== this.options.localProfileId) return privateBrainFailure(request, "profile_conflict");
      if (request.instanceId !== this.options.instanceId) return privateBrainFailure(request, "instance_conflict");
      if (!this.options.agentIds.includes(request.agentId)) return privateBrainFailure(request, "unknown_agent");
      if (request.action !== "setup_interpret") return privateBrainFailure(request, "invalid_request");
      if (!privateJudgmentReadingsOn(this.options.judgment ?? PRIVATE_JUDGMENT_CAPABILITIES)) return privateBrainFailure(request, "invalid_request");
      // As chat_create: text that looks like a secret never reaches a provider.
      if (privateSecretKind(request.text)) return privateBrainFailure(request, "invalid_request");
      if (this.models.state(request.agentId).state !== "ready") return privateBrainFailure(request, "model_locked");
      const refused = (code: BehaviorRuleReadingRefusal | PrivateReadingsFailure, readingId: string | null = null): PrivateBrainResponse =>
        privateBrainSuccess(request, { interpret: { state: "refused", code, readingId } });
      const model = this.models.current(request.agentId);
      // The owner's text only (design 2.9): the code-split statements of a dry judgment compile; never research, token text or history.
      const setup = privateReadingsSetupInput(request.text);
      // Refused before the metered call when the result could never be carried back: no statement to judge, more statements than the
      // result carries, or too little of one frame left for the readings (a smaller worst case can still exceed it; it is refused after the
      // call, never truncated).
      if (!setup || setup.judged.length === 0 || setup.statements.length > PRIVATE_READINGS_MAX_STATEMENTS
        || Buffer.byteLength(JSON.stringify(setup.statements), "utf8") > PRIVATE_READINGS_MAX_STATEMENT_BYTES) return refused("text_unreadable");
      let head: ReturnType<typeof privateReadingsHeadLines> = [];
      try { head = privateReadingsHeadLines(this.options.readConfirmedRules?.(request.agentId, "solana").revision); } catch { head = []; }
      const abort = new AbortController(); this.interpretAborts.set(abort, request.agentId);
      const timer = setTimeout(() => abort.abort(), PRIVATE_BRAIN_INTERPRET_TIMEOUT_MS); timer.unref();
      let result: Awaited<ReturnType<typeof requestPrivateReadings>>;
      try {
        result = await requestPrivateReadings({ adapter: model.adapter, signal: abort.signal, statements: setup.statements, judged: setup.judged,
          exactBuyAmount: setup.exactBuyAmount, ...(head.length > 0 ? { head } : {}) });
      } catch (error: unknown) {
        if (this.closed) return privateBrainFailure(request, "closing");
        if (error instanceof PrivateReadingsError) return abort.signal.aborted && error.code === "provider_unavailable"
          ? privateBrainFailure(request, "cancelled") : refused(error.code);
        throw error;
      } finally { clearTimeout(timer); this.interpretAborts.delete(abort); }
      if (this.closed) return privateBrainFailure(request, "closing");
      if (abort.signal.aborted || this.models.current(request.agentId).revision !== model.revision) return privateBrainFailure(request, "cancelled");
      if (!result.ok) return refused(result.code, result.readingId);
      const tripwire = privateReadingsTripwire(setup.judged, result.readings);
      try {
        return privateBrainSuccess(request, { interpret: { state: "read", statements: setup.statements, sentences: setup.judged.map((statement) => statement.statementIndex),
          exactBuyAmount: setup.exactBuyAmount, readings: result.readings.map((reading) => ({ ...reading,
            span: setup.statements[reading.sentence]!.slice(reading.sliceStart, reading.sliceEnd) })), conflicts: result.conflicts, tripwire } });
      } catch { return refused("text_unreadable"); } // The result does not fit one frame: the owner shortens the text.
    } catch (error: unknown) { return privateBrainFailure(request, this.error(error)); }
  }

  /** Whether chat plans are on (L5): the production constant, or the test-only seam. */
  private chatPlansEnabled(): boolean { return this.options.chatPlans ?? PRIVATE_CHAT_PLANS_ENABLED; }
  /** Whether one-off buys are on (the owner's row approval): the production constant, or the test-only seam. */
  private adhocBuysEnabled(): boolean { return this.options.adhocBuys ?? PRIVATE_ADHOC_BUYS_ENABLED; }
  /** L8: whether the owner's yes on a standing chat exit is taken: chat plans, chat exits and AI sells on (production constants or the test
   * seams), with the position bindings wired (never on the exits-off build). */
  private chatExitsEnabled(): boolean {
    return this.chatPlansEnabled() && (this.options.chatExits ?? PRIVATE_CHAT_EXITS_ENABLED)
      && privatePositionReviewsOn(this.options.judgment ?? PRIVATE_JUDGMENT_CAPABILITIES) && this.options.chatExitBindings !== undefined;
  }
  private getPlanStore(): PrivateChatPlanStore {
    this.planStore ??= new PrivateChatPlanStore({ directory: this.options.directory, localProfileId: this.options.localProfileId,
      agentIds: this.agentList, assertAvailable: () => this.options.assertAvailable() });
    return this.planStore;
  }
  private getExitStore(): PrivateChatExitStore {
    this.exitStore ??= new PrivateChatExitStore({ directory: this.options.directory, localProfileId: this.options.localProfileId,
      agentIds: this.agentList, assertAvailable: () => this.options.assertAvailable() });
    return this.exitStore;
  }
  /** The confirmed Solana head a plan binds: null when there is none, undefined when it cannot be read (review R2 finding 1 (d): an
   * unreadable head is never taken as "no head"). A plan made while it is unreadable binds null and so refuses plan_changed once a head
   * exists; RUN while it is unreadable refuses rules_unreadable. */
  private planHead(agentId: string): string | null | undefined {
    try { return this.options.readConfirmedRules?.(agentId, "solana").head.revisionId ?? null; } catch { return undefined; }
  }
  /** Review AA-5: the head id and whether it is an AI-mode head (D-20261202-16), from one read; undefined when it cannot be read. */
  private planHeadMode(agentId: string): { id: string | null; ai: boolean } | undefined {
    try {
      const rules = this.options.readConfirmedRules?.(agentId, "solana");
      return { id: rules?.head.revisionId ?? null, ai: privateJudgmentRevision(rules?.revision) };
    } catch { return undefined; }
  }
  private monotonicNow(): number { return (this.options.monotonicNow ?? (() => performance.now()))(); }
  /** 0.13.0 B4 (N-1): the monotonic anchor of a plan's 2-minute approval window: the process clock and the wall clock read together when this
   * daemon run first saw the plan (made here, or first read back). Memory only, the newest PLAN_ANCHOR_LIMIT plans; a restart loses them (a
   * plan made before it is anchored at its first read after it). */
  private anchorPlan(planId: string, wallMs: number = Date.now()): void {
    if (this.planAnchors.has(planId)) return;
    this.planAnchors.set(planId, { monoMs: this.monotonicNow(), wallMs });
    while (this.planAnchors.size > PLAN_ANCHOR_LIMIT) { const oldest = this.planAnchors.keys().next().value; if (oldest === undefined) break; this.planAnchors.delete(oldest); }
  }
  /** The monotonic end of the plan's approval window (`windowEndWallMs` is its createdAt plus the 2 minutes), or Infinity without an anchor. */
  private planWindowEndMono(planId: string, windowEndWallMs: number): number {
    const anchor = this.planAnchors.get(planId);
    return anchor ? anchor.monoMs + (windowEndWallMs - anchor.wallMs) : Number.POSITIVE_INFINITY;
  }
  private approvalGrantKey(agentId: string, planId: string, stepId: string): string { return `${agentId}\u0000${planId}\u0000${stepId}`; }
  /** The agent's runtime version now, or null when it cannot be read. */
  private runtimeVersion(agentId: string): number | null {
    try { const state = this.options.readState(agentId); return state ? state.version : null; } catch { return null; }
  }
  /** Review AA-1, AA-4, AA-6, AA-9: the check of one proven yes now (the grant from this daemon's memory, the stored record, the current head
   * and its mode, the runtime version, the wall clock and the monotonic clock). Never ok without a grant; a grant never comes from a file. */
  checkPlanApproval(grant: PrivateChatPlanApprovalGrant | undefined):
    { ok: true; approval: PrivateChatPlanApproval } | { ok: false; code: PrivateChatPlanRefusal } {
    if (!grant || !this.issuedGrants.has(grant) || this.closed || !this.chatPlansEnabled() || !this.adhocBuysEnabled()) {
      return { ok: false, code: "approval_unproven" };
    }
    const read = this.getPlanStore().read(grant.agentId, grant.planId);
    if (!read) return { ok: false, code: "plan_not_found" };
    if (read.kind === "unreadable") return { ok: false, code: "plan_unreadable" };
    const head = this.planHeadMode(grant.agentId);
    if (head === undefined) return { ok: false, code: "rules_unreadable" };
    return privateChatPlanApprovalCheck(read.record, grant, { head: head.id, headAi: head.ai, version: this.runtimeVersion(grant.agentId),
      wallMs: Date.now(), monoMs: this.monotonicNow() });
  }
  /** L7: the proven yeses of the agent not yet taken (planId and stepId, oldest first), for the one-off buy worker; nothing while the
   * switches are off. Never a grant: the worker takes one with takePlanApproval. */
  pendingPlanApprovals(agentId: string): readonly { planId: string; stepId: string }[] {
    if (this.closed || !this.chatPlansEnabled() || !this.adhocBuysEnabled()) return [];
    const monoMs = this.monotonicNow();
    // Only a buy row's yes (no exit data): an exit's yes is never taken (or used up) by the one-off buy worker.
    return [...this.approvalGrants.values()].filter((item) => item.agentId === agentId && item.deadlineMonoMs > monoMs && item.approval.exitData === null)
      .sort((a, b) => a.approval.approvedAt - b.approval.approvedAt).map((item) => ({ planId: item.planId, stepId: item.stepId }));
  }
  /** L8: the standing exit one exit row would keep (pure over the stored plan as shown now, plus, for `held_position`, the agent's lots of the
   * coin now), or why the yes must be refused. Undefined when the row is no well-formed exit row of a readable plan: the store's approve then
   * refuses it (and a yes it records anyway keeps nothing: exit_not_saved). The store's approve re-checks the row; this only adds what the
   * exit binds. */
  private standingExit(agentId: string, planId: string, rowIndex: number, stepId: string):
    Omit<PrivateChatExitInput, "approvalDigest" | "createdAt"> | PrivateChatPlanRefusal | undefined {
    const read = this.getPlanStore().read(agentId, planId);
    if (!read || read.kind === "unreadable") return undefined;
    const record = read.record;
    const view = privateChatPlanView(record, Date.now());
    const step = Number.isSafeInteger(rowIndex) ? view?.steps[rowIndex] : undefined;
    const reading = record.readings[Number(stepId.slice(1)) - 1];
    if (!view || !view.coin || !step || step.stepId !== stepId || step.kind !== "conditional_exit" || !reading || reading.kind !== "conditional_exit"
      || record.ruleRevisionId === null) return undefined;
    const value = reading.value as { after?: unknown; sellBps?: unknown };
    const after = value.after === "this_buy" || value.after === "held_position" ? value.after : undefined;
    const sellBps = value.sellBps === 2500 || value.sellBps === 5000 || value.sellBps === 10000 ? value.sellBps : undefined;
    if (!after || !sellBps || !privateChatExitWords(step.condition) || !privateChatExitWords(step.quote)) return "row_not_approvable";
    const buy = view.steps.find((item) => item.kind === "adhoc_buy");
    if (after === "this_buy" && !buy) return "row_not_approvable";
    const bindings = this.options.chatExitBindings!;
    // Review R3-4 (D-20261202-08): a position is reviewed only while its opening revision holds a confirmed sell reading a review may cite
    // (a compiler 1.7.0 head); a chat exit only adds one more citable id there and never makes a 1.5.0 or 1.6.0 position reviewable, so a
    // yes no review could ever act on is refused.
    const reviewed = (revisionId: string): boolean | undefined => {
      try { return privateReviewSellRules(bindings.readRevision(agentId, revisionId)).length > 0; } catch { return undefined; }
    };
    let positionIds: string[] = [];
    if (after === "held_position") {
      let positions: readonly PrivatePosition[];
      try { positions = bindings.positions(agentId); } catch { return "exit_positions_unreadable"; }
      const lots = positions.filter((item) => item.state !== "closed" && item.tokenMint === view.coin!.mint);
      // A chat exit sells only AI-bought lots; a held lot it could not sell would make "while you hold it" untrue, so the yes is refused.
      if (lots.some((item) => item.origin !== "judgment" || typeof item.judgmentRevisionId !== "string")) return "exit_position_not_ai";
      if (lots.length === 0) return "exit_no_position";
      if (lots.length > PRIVATE_CHAT_EXIT_MAX_POSITIONS) return "exit_position_count";
      for (const lot of lots) {
        const ok = reviewed(lot.judgmentRevisionId!);
        if (ok === undefined) return "rules_unreadable";
        if (!ok) return "exit_not_reviewed";
      }
      positionIds = lots.map((item) => item.positionId).sort();
    } else {
      // `this_buy`: the plan's own buy opens its lot under the plan's head (the one-off buy refuses any other head).
      const ok = reviewed(record.ruleRevisionId);
      if (ok === undefined) return "rules_unreadable";
      if (!ok) return "exit_not_reviewed";
    }
    // Review R3-1: the exit is kept only with its `chat_exit` tag, which needs the unlocked trading wallet; checked before the yes is recorded.
    let unlocked = false;
    try { unlocked = bindings.keys.unlocked(agentId); } catch { unlocked = false; }
    if (!unlocked) return "exit_wallet_locked";
    return { planId, stepId, chatPlanDigest: record.planDigest.slice("sha256:".length), mint: view.coin.mint, after,
      buyStepId: after === "this_buy" ? buy!.stepId : null, positionIds, sellBps, condition: step.condition!, sellWords: step.quote,
      ruleRevisionId: record.ruleRevisionId };
  }
  /** L8: writes one standing exit (false when it could not be saved: the store refused or could not be read). Records still bound to an open
   * position, or whose one-off buy is not settled, are never evicted for room. */
  private saveStandingExit(agentId: string, input: PrivateChatExitInput): boolean {
    try {
      const store = this.getExitStore(); const bindings = this.options.chatExitBindings!;
      // A withdrawn exit is never live, so it may be evicted for room (with its withdrawal).
      const exits = privateChatExitStanding(store.readSealed(agentId));
      const live = privateChatExitLive(exits, bindings.positions(agentId), bindings.adhocBuys(agentId));
      store.record(agentId, input, input.createdAt, live, this.chatExitKeys(agentId));
      return true;
    } catch { return false; }
  }
  /** Review R3-1, R3-9: the trading wallet's `chat_exit` key of one agent (a throw is a wallet that cannot tag or verify). */
  private chatExitKeys(agentId: string): PrivateChatExitKeys {
    const bindings = this.options.chatExitBindings!;
    return { tag: (fields) => bindings.keys.tag(agentId, fields), verify: (fields, tag) => bindings.keys.verify(agentId, fields, tag) };
  }
  /** L7: one stored plan for the one-off buy worker's plan facts (read-only), or why it cannot be read. */
  chatPlanRecord(agentId: string, planId: string): PrivateChatPlanRecord | "plan_not_found" | "plan_unreadable" {
    const read = this.getPlanStore().read(agentId, planId);
    if (!read) return "plan_not_found";
    return read.kind === "unreadable" ? "plan_unreadable" : read.record;
  }
  /** L7 (review AA-7): the owner's setup sizing policy now (the per-buy amount a buy row's SOL figure is computed from, and its slippage). */
  sizingPolicy(agentId: string): PrivateBuyAmountPolicy | null { return this.getStore().sizingPolicy(agentId); }
  /** L7 and review R3-8: a new plan's buy basis (privateChatPlanBuyBasisOf over one read of the setup sizing and of the spend limits now). */
  private planBuyBasis(agentId: string): PrivateChatPlanBuyBasis {
    const readLimits = this.options.readSpendLimits;
    return privateChatPlanBuyBasisOf(() => this.getStore().sizingPolicy(agentId), readLimits === undefined ? undefined : () => readLimits(agentId).limits);
  }
  /** L7 for L8 (design 2.4, 2.5; D-20261202-16): the standing chat exit instructions bound to the agent's open AI-bought positions now,
   * read-only (privateChatExitInstructions over the standing exit store, the position ledger and the one-off buy records). The reviewer reads
   * chat instructions only through this. Unconditional (D-20261202-06): a stored instruction is read whatever the switches; only the reviewer,
   * constructed while model exits are on, ever offers one. Throws when any of the three cannot be read (the reviewer then offers none and its
   * holds fail closed); no bindings wired (the exits-off build) or no stored exit: none. Review R3-1: every stored record's `chat_exit` tag
   * is verified first with the trading wallet's key; one record whose tag does not verify (written by any path other than the proven yes),
   * or a wallet that cannot verify (locked, missing, held), throws too, so nothing is offered and the holds fail closed. R3 recheck N2: those
   * two throws carry their own hold (PrivateChatExitHoldError: `chat_exits_locked`, `chat_exits_unverified`), so the owner is told to unlock
   * the wallet or to run the recover instead of a generic `reviews_unavailable`. Review R3-9: every withdrawal's tag and the whole-snapshot
   * seal are verified too, and a withdrawn exit is never offered. */
  positionInstructions(agentId: string): readonly PrivateChatPositionInstruction[] {
    const bindings = this.options.chatExitBindings;
    if (this.closed) throw new PrivateBrainStoreError("state_unavailable");
    if (!bindings || !this.options.agentIds.includes(agentId)) return Object.freeze([]);
    const sealed = this.readSealedExits(agentId);
    if (sealed.exits.length === 0) return Object.freeze([]);
    let verified: boolean;
    try { verified = privateChatExitVerified(sealed, (fields, tag) => bindings.keys.verify(agentId, fields, tag)); }
    catch { throw new PrivateChatExitHoldError(this.walletLocked(agentId) ? "chat_exits_locked" : "chat_exits_unverified"); }
    if (!verified) throw new PrivateChatExitHoldError("chat_exits_unverified");
    return privateChatExitInstructions(privateChatExitStanding(sealed), bindings.positions(agentId), bindings.adhocBuys(agentId));
  }
  /** Review I2: the stored exits as read; a file changed under the running daemon (the store holds it until the recover) is
   * `chat_exits_unverified`, so the owner is told to withdraw all, which opens it again. */
  private readSealedExits(agentId: string): PrivateChatExitSealed {
    const store = this.getExitStore();
    try { return store.readSealed(agentId); } catch (error: unknown) {
      if (!this.closed && error instanceof PrivateChatExitStoreError && error.code === "state_unavailable" && store.changed(agentId)) {
        throw new PrivateChatExitHoldError("chat_exits_unverified");
      }
      throw error;
    }
  }
  /** Review M2: true only when the trading wallet's status is exactly `locked` (a throw is not locked). */
  private walletLocked(agentId: string): boolean {
    try { return this.options.chatExitBindings?.keys.isLocked(agentId) === true; } catch { return false; }
  }
  /** Review AA-4: the only way to obtain an approval for use (L7 takes it before it builds or signs, then re-checks the same grant with
   * checkPlanApproval in the sign-time callback). A grant is handed out at most once: it leaves this daemon's memory when taken, so a second
   * take, a retry or a restart finds none (`approval_unproven`) and the stored yes refuses any new yes for that step (`approval_replayed`). */
  takePlanApproval(agentId: string, planId: string, stepId: string):
    { ok: true; grant: PrivateChatPlanApprovalGrant; approval: PrivateChatPlanApproval } | { ok: false; code: PrivateChatPlanRefusal } {
    const key = this.approvalGrantKey(agentId, planId, stepId);
    const grant = this.approvalGrants.get(key);
    const checked = this.checkPlanApproval(grant);
    if (!checked.ok || !grant) return checked.ok ? { ok: false, code: "approval_unproven" } : checked;
    this.approvalGrants.delete(key);
    return { ok: true, grant, approval: checked.approval };
  }

  /** Review R3-9 and R3 recheck N2: the owner's withdrawal of one standing chat exit (`exitId`) or the recover (`all`). Only with the owner
   * socket's proven frame (`proof.proven`, the trading-wallet passphrase verified for this frame: `proof_required` otherwise, before any store
   * is touched); review I8: the daemon refuses it (and the list) before any proof while chat exits are off; only on a build where chat exits can be read
   * (`exits_unavailable` otherwise). One exit: the stored content must verify first (`chat_exits_unverified`: run the recover). The recover
   * trusts nothing stored: it drops what does not verify and withdraws every exit left. Writes nothing when nothing is stored. */
  handleChatExit(input: PrivateBrainRequest, proof?: { readonly proven: boolean }): PrivateBrainResponse {
    const request = parsePrivateBrainRequest(input);
    try {
      if (this.closed) return privateBrainFailure(request, "closing");
      if (request.localProfileId !== this.options.localProfileId) return privateBrainFailure(request, "profile_conflict");
      if (request.instanceId !== this.options.instanceId) return privateBrainFailure(request, "instance_conflict");
      if (!this.options.agentIds.includes(request.agentId)) return privateBrainFailure(request, "unknown_agent");
      if (request.action !== "chat_exit_withdraw" && request.action !== "chat_exit_list") return privateBrainFailure(request, "invalid_request");
      const refused = (code: PrivateChatExitWithdrawRefusal): PrivateBrainResponse => privateBrainSuccess(request, { chatExits: { state: "refused", code } });
      if (request.action === "chat_exit_list") return this.listChatExits(request, refused);
      if (proof?.proven !== true) return privateBrainFailure(request, "proof_required");
      const bindings = this.options.chatExitBindings;
      if (!bindings) return refused("exits_unavailable");
      const store = this.getExitStore(); const keys = this.chatExitKeys(request.agentId);
      try {
        const ids = request.exitId === "all" ? store.recover(request.agentId, Date.now(), keys)
          : [store.withdraw(request.agentId, request.exitId, Date.now(), keys)];
        // Review I1: every pending AI sell citing a withdrawn exit is dropped now (the recover: any chat exit, since it also drops exits
        // that did not verify and returns only the ids withdrawn now).
        try { bindings.dropProposals?.(request.agentId, request.exitId === "all" ? "all" : ids); } catch { /* The worker re-reads it before it acts. */ }
        return privateBrainSuccess(request, { chatExits: { state: "withdrawn", ids: [...ids] } });
      } catch (error: unknown) {
        if (error instanceof PrivateChatExitStoreError) {
          if (error.code === "exit_not_found" || error.code === "already_withdrawn" || error.code === "wallet_locked") return refused(error.code);
          if (error.code === "unverified") return refused("chat_exits_unverified");
          // Review I2: one exit of a file changed under the running daemon: the recover (`all`) is the owner's way out.
          if (error.code === "state_unavailable" && request.exitId !== "all" && store.changed(request.agentId)) return refused("chat_exits_unverified");
        }
        throw error;
      }
    } catch (error: unknown) { return privateBrainFailure(request, this.error(error)); }
  }

  /** Review I3: the owner's list of standing chat exits (read-only, no proof): only once every stored exit, withdrawal, the seal and the mark
   * verify (`chat_exits_unverified` otherwise: withdraw all; `wallet_locked` when the wallet is locked). Withdrawn exits are not listed. */
  private listChatExits(request: PrivateBrainRequest, refused: (code: PrivateChatExitWithdrawRefusal) => PrivateBrainResponse): PrivateBrainResponse {
    const bindings = this.options.chatExitBindings;
    if (!bindings) return refused("exits_unavailable");
    let sealed: PrivateChatExitSealed;
    try { sealed = this.readSealedExits(request.agentId); } catch (error: unknown) {
      if (privateChatExitHoldOf(error) === "chat_exits_unverified") return refused("chat_exits_unverified");
      throw error;
    }
    let verified: boolean;
    try { verified = privateChatExitVerified(sealed, (fields, tag) => bindings.keys.verify(request.agentId, fields, tag)); }
    catch { return refused(this.walletLocked(request.agentId) ? "wallet_locked" : "chat_exits_unverified"); }
    if (!verified) return refused("chat_exits_unverified");
    const exits = privateChatExitStanding(sealed).map((item) => ({ id: item.id, mint: item.mint, after: item.after, sellBps: item.sellBps,
      createdAt: item.createdAt }));
    return privateBrainSuccess(request, { chatExits: { state: "standing", exits } });
  }

  /** Agent language layer L5 (design 2.7; D-20261129-25, D-20261129-31): plan_read and plan_confirm. The switch (off in production) is
   * checked before any store, model or budget is touched. plan_confirm records the owner's RUN (bound to the plan digest and the head) with
   * every read-only item `pending`, answers at once, and runs the items in the background; the card reads the plan back. A plan read while
   * no work of it is in flight has its open items made `interrupted` (never run again). Nothing here buys, sells, reserves or builds. */
  /** `proof` (plan_approve only): the daemon's owner-socket gate outcome. Only `proven: true` (the trading-wallet passphrase verified on the
   * owner's local socket for this frame) lets an approval be recorded; no other caller (an in-process call, a chat reply, a relayed message)
   * can supply it. */
  handlePlan(input: PrivateBrainRequest, proof?: { readonly proven: boolean }): Promise<PrivateBrainResponse> {
    const request = Object.freeze({ ...parsePrivateBrainRequest(input) });
    try {
      if (this.closed) return Promise.resolve(privateBrainFailure(request, "closing"));
      if (request.localProfileId !== this.options.localProfileId) return Promise.resolve(privateBrainFailure(request, "profile_conflict"));
      if (request.instanceId !== this.options.instanceId) return Promise.resolve(privateBrainFailure(request, "instance_conflict"));
      if (!this.options.agentIds.includes(request.agentId)) return Promise.resolve(privateBrainFailure(request, "unknown_agent"));
      if ((request.action !== "plan_read" && request.action !== "plan_confirm" && request.action !== "plan_approve") || !this.chatPlansEnabled()
        || (request.action === "plan_approve" && !this.adhocBuysEnabled() && !this.chatExitsEnabled())) {
        return Promise.resolve(privateBrainFailure(request, "invalid_request"));
      }
      const refused = (code: PrivateChatPlanRefusal): Promise<PrivateBrainResponse> => Promise.resolve(privateBrainSuccess(request, { plan: { state: "refused", code } }));
      if (request.action === "plan_approve") {
        // The owner's socket proof first, before any store, head or text check (a frame without it never reaches the store).
        if (proof?.proven !== true) return Promise.resolve(privateBrainFailure(request, "proof_required"));
        if (request.typed !== PRIVATE_CHAT_PLAN_APPROVAL_WORD) return refused("approval_not_typed");
        const head = this.planHeadMode(request.agentId);
        if (head === undefined) return refused("rules_unreadable");
        // Review AA-6: the yes binds the agent's runtime version at this moment.
        const version = this.runtimeVersion(request.agentId);
        if (version === null) return refused("agent_unreadable");
        const kinds = { buys: this.adhocBuysEnabled(), exits: this.chatExitsEnabled() };
        // L8: a standing exit the owner keeps is built (and a held position bound) before the yes is recorded, so a yes that cannot keep
        // its exit is refused, never recorded with nothing standing.
        let standing: Omit<PrivateChatExitInput, "approvalDigest" | "createdAt"> | undefined;
        if (request.exitData === "keep_numbers" && kinds.exits) {
          const built = this.standingExit(request.agentId, request.planId, request.rowIndex, request.stepId);
          if (typeof built === "string") return refused(built);
          standing = built;
        }
        let approved: PrivateChatPlanConfirm;
        // Review AA-9: the monotonic clock is read beside the wall clock the store records the yes with.
        const monoMs = this.monotonicNow();
        // 0.13.0 B4 (N-1): the window also holds on the monotonic clock since this run first saw the plan (a wall clock set back between the
        // plan and the yes cannot extend it). Without an anchor (a plan made before a restart, never read since) the yes anchors it now.
        const shown = this.getPlanStore().read(request.agentId, request.planId);
        if (shown?.kind === "plan") {
          if (this.planAnchors.has(request.planId)
            && monoMs >= this.planWindowEndMono(request.planId, shown.record.createdAt + PRIVATE_CHAT_PLAN_APPROVAL_TTL_MS)) return refused("approval_expired");
          this.anchorPlan(request.planId);
        }
        try {
          approved = this.getPlanStore().approve(request.agentId, request.planId, { planDigest: request.planDigest, rowIndex: request.rowIndex,
            stepId: request.stepId, approvalDigest: request.approvalDigest, exitData: request.exitData, ruleRevisionId: head.id, headAi: head.ai, kinds },
          Date.now());
        } catch (error: unknown) {
          if (error instanceof PrivateChatPlanStoreError && error.code === "clock_rollback") return refused("clock_behind");
          throw error;
        }
        if (approved.kind === "plan") {
          const approval = approved.record.approvals?.find((item) => item.stepId === request.stepId);
          // L8: the owner's kept exit is written once, from this proven yes only (D-20261202-16); a remove writes nothing and grants nothing.
          if (approval && approval.exitData !== null) {
            if (approval.exitData === "keep_numbers") {
              if (!standing || head.id === null) return refused("exit_not_saved");
              const saved = this.saveStandingExit(request.agentId, { ...standing, ruleRevisionId: head.id,
                approvalDigest: approval.approvalDigest.slice("sha256:".length), createdAt: approval.approvedAt });
              if (!saved) return refused("exit_not_saved");
            }
            return Promise.resolve(privateBrainSuccess(request, { plan: { state: "plan", record: approved.record } }));
          }
          // Review AA-1: the grant of this proven yes, in memory only. A recorded yes always has a head (a plan without one refuses no_strategy).
          if (approval && head.id !== null) {
            for (const [key, item] of this.approvalGrants) if (item.deadlineMonoMs <= monoMs) this.approvalGrants.delete(key);
            const grant: PrivateChatPlanApprovalGrant = Object.freeze({ agentId: request.agentId, planId: request.planId, stepId: request.stepId,
              approval: Object.freeze({ ...approval }), head: head.id, version,
              deadlineMonoMs: Math.min(monoMs + (approval.expiresAt - approval.approvedAt), this.planWindowEndMono(request.planId, approval.expiresAt)) });
            this.issuedGrants.add(grant);
            this.approvalGrants.set(this.approvalGrantKey(request.agentId, request.planId, request.stepId), grant);
          }
        }
        return Promise.resolve(privateBrainSuccess(request, { plan: approved.kind === "refused" ? { state: "refused", code: approved.code }
          : { state: "plan", record: approved.record } }));
      }
      const store = this.getPlanStore();
      if (request.action === "plan_read") {
        const read = store.read(request.agentId, request.planId);
        if (!read) return refused("plan_not_found");
        if (read.kind === "unreadable") return refused("plan_unreadable");
        this.anchorPlan(request.planId);
        const record = this.planWork.has(request.planId) ? read.record : store.interrupt(request.agentId, request.planId, Date.now());
        return Promise.resolve(privateBrainSuccess(request, { plan: { state: "plan", record } }));
      }
      // The summary needs the model: a locked model refuses before anything is recorded.
      if (this.models.state(request.agentId).state !== "ready") return Promise.resolve(privateBrainFailure(request, "model_locked"));
      if (this.planWork.size >= 4) return Promise.resolve(privateBrainFailure(request, "busy"));
      const head = this.planHead(request.agentId);
      if (head === undefined) return refused("rules_unreadable");
      let confirmed: PrivateChatPlanConfirm;
      try { confirmed = store.confirm(request.agentId, request.planId, { planDigest: request.planDigest, ruleRevisionId: head }, Date.now()); }
      catch (error: unknown) {
        if (error instanceof PrivateChatPlanStoreError && error.code === "clock_rollback") return refused("clock_behind");
        throw error;
      }
      if (confirmed.kind === "refused") return Promise.resolve(privateBrainSuccess(request, { plan: { state: "refused", code: confirmed.code } }));
      const abort = new AbortController();
      const work = this.runPlan(request.agentId, request.planId, abort.signal).catch(() => undefined)
        .finally(() => { if (this.planWork.get(request.planId)?.work === work) this.planWork.delete(request.planId); });
      this.planWork.set(request.planId, { agentId: request.agentId, abort, work });
      return Promise.resolve(privateBrainSuccess(request, { plan: { state: "plan", record: confirmed.record } }));
    } catch (error: unknown) { return Promise.resolve(privateBrainFailure(request, this.planError(error))); }
  }

  /** The read-only items of one confirmed plan, each at most once: every report of its one analysis (the existing bounded research call,
   * recorded in the working set like a chat report), then one summary on the metered adapter. An item is written `running` before its call;
   * an abort or a closed service leaves it for plan_read to mark `interrupted`. */
  private async runPlan(agentId: string, planId: string, signal: AbortSignal): Promise<void> {
    const store = this.getPlanStore();
    const guard = (current: AbortSignal = signal): void => {
      if (this.closed || current.aborted || signal.aborted) throw new PrivateBrainStoreError("cancelled");
      this.options.assertAvailable();
      if (!this.options.agentIds.includes(agentId)) throw new PrivateBrainStoreError("unknown_agent");
    };
    const read = store.read(agentId, planId);
    if (read?.kind !== "plan") return;
    const view = privateChatPlanView(read.record, read.record.readOnlyConfirmedAt ?? Date.now());
    if (!view?.coin || !read.record.run) return;
    const mint = view.coin.mint;
    const reports: { request: RunnerResearchRequest; completedAt: string; text: string }[] = [];
    for (const [index, item] of read.record.run.reports.entries()) {
      guard();
      store.advance(agentId, planId, { target: "report", index, state: "running" }, Date.now());
      const request = privateChatPlanResearchRequest(item.report, mint);
      let response: RunnerResearchResponse | undefined;
      try { response = await this.conversationResearch(agentId, `plan:${planId}:${item.report}`, request, signal, guard); }
      catch { response = undefined; }
      guard();
      const ok = response !== undefined && response.result.ok;
      store.advance(agentId, planId, { target: "report", index, state: ok ? "done" : "failed" }, Date.now());
      if (ok && response) reports.push({ request, completedAt: response.completedAt, text: response.result.text });
    }
    guard();
    store.advance(agentId, planId, { target: "summary", state: "running" }, Date.now());
    let summary: string | undefined;
    if (reports.length > 0) {
      try {
        if (this.models.state(agentId).state !== "ready") throw new PrivateBrainStoreError("model_locked");
        summary = await requestPrivateChatPlanSummary({ adapter: this.models.current(agentId).adapter, signal, ownerText: read.record.ownerText, reports });
      } catch { summary = undefined; }
    }
    guard();
    store.advance(agentId, planId, summary === undefined ? { target: "summary", state: "failed" } : { target: "summary", state: "done", text: summary }, Date.now());
  }

  /** One research request of a chat job or a plan item (the conversation's research path, unchanged): the pinned receipt, its digests
   * checked and appended to the working set; a failure is recorded there and throws research_unavailable. The compatibility test seam
   * `research` is used only when no receipt transport is configured. */
  private async conversationResearch(agentId: string, jobId: string, request: RunnerResearchRequest, signal: AbortSignal,
    guard: (signal: AbortSignal) => void): Promise<RunnerResearchResponse> {
    guard(signal);
    const queryScope = { localAgentId: agentId, conversationId: "main" };
    if (!this.options.researchReceipt) {
      if (!this.options.research) throw new PrivateConversationError("research_unavailable");
      return this.options.research(agentId, request, signal);
    }
    const expectedDigest = runnerResearchRequestDigest(request);
    const recordedRequest = structuredClone(request);
    const recordFailure = async (reason: "transport_unavailable" | "invalid_response"): Promise<void> => {
      guard(signal);
      const store = await this.getWorkingSet(); guard(signal);
      await store.appendFailureAsync({ ...queryScope, jobId, requestId: expectedDigest,
        request: recordedRequest, failedAt: new Date().toISOString(), reason }, () => guard(signal), signal);
    };
    let receipt: PrivateResearchReceipt;
    try { receipt = await this.options.researchReceipt(agentId, structuredClone(recordedRequest), signal); }
    catch (error: unknown) {
      // 0.13.0 E5 M2 (as in runSignal): a pacer refusal sent nothing, so there is no failed request to record.
      if (!(error instanceof PrivateResearchError && error.blocker !== undefined)) await recordFailure("transport_unavailable");
      throw new PrivateConversationError("research_unavailable");
    }
    guard(signal);
    if (receipt.response.requestDigest !== expectedDigest
      || runnerResearchRequestDigest(receipt.expectedTarget.request) !== expectedDigest) {
      await recordFailure("invalid_response"); throw new PrivateConversationError("research_unavailable");
    }
    try {
      const store = await this.getWorkingSet(); guard(signal);
      await store.appendAsync({ ...queryScope, jobId, requestId: expectedDigest, receipt }, () => guard(signal), signal);
    }
    catch (error: unknown) {
      if (error instanceof PrivateWorkingSetError && error.code === "invalid_evidence") await recordFailure("invalid_response");
      throw error;
    }
    return receipt.response;
  }

  /** The transport may ACK only after this resolves. Model work is independent
   * of transport lifetime; an exact receipt replay never enqueues it again. */
  receiveSignal(agentId: string, input: PrivateSignalReceiptInput, signal?: AbortSignal): Promise<void> {
    if (this.signalWork.size >= 16) return Promise.reject(new PrivateBrainStoreError("busy"));
    let receipt: PrivateSignalReceiptInput;
    try { receipt = validatePrivateSignalReceipt(input); }
    catch { return Promise.reject(new PrivateBrainStoreError("invalid_request")); }
    const work = this.receive(agentId, receipt, signal);
    this.signalWork.add(work);
    void work.then(() => this.signalWork.delete(work), () => this.signalWork.delete(work));
    return work;
  }

  /** Private local readback; never sent to server heartbeat or analytics. */
  readSignal(agentId: string, jobId: string, signal?: AbortSignal): Promise<PrivateSignalJob> {
    return this.readSignals(agentId, signal, async (store, operation) => {
      if (this.preparing.get(agentId)?.jobId === jobId) throw new PrivateBrainStoreError("busy");
      try { return await store.readSignalAsync(agentId, jobId, operation); }
      catch (error: unknown) {
        if (error instanceof PrivateBrainStoreError && error.code === "job_not_found"
          && this.preparing.get(agentId)?.jobId === jobId) throw new PrivateBrainStoreError("busy");
        throw error;
      }
    });
  }

  listSignals(agentId: string, beforeOrdinal?: number, signal?: AbortSignal): Promise<PrivateSignalPage> {
    return this.readSignals(agentId, signal, (store, operation) => store.listSignalsAsync(agentId, beforeOrdinal, operation));
  }

  /** Allowance changes require the exact local owner transport binding. They
   * never configure a model, reset usage, or dispatch autonomous work. */
  handleAutonomy(input: PrivateAutonomyRequest, signal?: AbortSignal): Promise<PrivateAutonomyResponse> {
    const request = parsePrivateAutonomyRequest(input);
    if (this.autonomyWork.size >= 16) return Promise.resolve(privateAutonomyFailure(request, "busy"));
    const work = this.autonomy(request, signal);
    this.autonomyWork.add(work);
    void work.then(() => this.autonomyWork.delete(work), () => this.autonomyWork.delete(work));
    return work;
  }

  private async autonomy(request: PrivateAutonomyRequest, signal?: AbortSignal): Promise<PrivateAutonomyResponse> {
    try {
      if (request.localProfileId !== this.options.localProfileId) return privateAutonomyFailure(request, "profile_conflict");
      if (request.instanceId !== this.options.instanceId) return privateAutonomyFailure(request, "instance_conflict");
      if (!this.options.agentIds.includes(request.agentId)) return privateAutonomyFailure(request, "unknown_agent");
      const operation = { signal: signal ?? this.storeAbort.signal, guard: (): void => {
        if (this.closed) throw new PrivateBrainStoreError("closing");
        if (signal?.aborted) throw new PrivateBrainStoreError("cancelled");
        this.options.assertAvailable();
      } };
      operation.guard();
      if (request.action === "status" && !this.storeOpen) {
        const names = fs.readdirSync(this.options.directory);
        if (!names.some((name) => name === PRIVATE_BRAIN_SNAPSHOT_FILE || name === PRIVATE_BRAIN_INITIALIZED_FILE || name.startsWith(BRAIN_ARCHIVE_PREFIX))) {
          operation.guard();
          return privateAutonomySuccess(request, { kind: "status", status: unpreparedPrivateAutonomyStatus(request.agentId, Date.now()) });
        }
      }
      const store = await this.openStore(); operation.guard();
      if (request.action === "status")
        return privateAutonomySuccess(request, { kind: "status", status: store.autonomyStatus(request.agentId, Date.now()) });
      const status = store.setAutonomyPolicy(request.agentId, { operationId: request.operationId,
        expectedRevision: request.expectedRevision, dailyCallLimit: request.dailyCallLimit }, Date.now(), operation);
      return privateAutonomySuccess(request, { kind: "update", operationId: request.operationId,
        expectedRevision: request.expectedRevision, status });
    } catch (error: unknown) {
      const code = error instanceof PrivateBrainStoreError || error instanceof PrivateAutonomyError ? error.code : "state_unavailable";
      return privateAutonomyFailure(request, PRIVATE_AUTONOMY_CHANNEL_ERRORS.includes(code as PrivateAutonomyChannelError)
        ? code as PrivateAutonomyChannelError : "state_unavailable");
    }
  }

  /** Owner-local daily AI budget: status and limit changes only. Never resets spend, calls a model or arms execution. */
  handleModelBudget(input: PrivateModelBudgetRequest): Promise<PrivateModelBudgetResponse> {
    const request = parsePrivateModelBudgetRequest(input);
    try {
      if (this.closed) return Promise.resolve(privateModelBudgetFailure(request, "closing"));
      if (request.localProfileId !== this.options.localProfileId) return Promise.resolve(privateModelBudgetFailure(request, "profile_conflict"));
      if (request.instanceId !== this.options.instanceId) return Promise.resolve(privateModelBudgetFailure(request, "instance_conflict"));
      if (!this.options.agentIds.includes(request.agentId)) return Promise.resolve(privateModelBudgetFailure(request, "unknown_agent"));
      const budget = this.getBudget();
      if (request.action === "status") return Promise.resolve(privateModelBudgetSuccess(request, { kind: "status", status: budget.status(request.agentId) }));
      if (request.action === "price") return Promise.resolve(privateModelBudgetSuccess(request, { kind: "status", status: budget.setModelPrice(request.agentId,
        { provider: request.provider, model: request.model, inputMicroUsdPerMillion: request.inputMicroUsdPerMillion, outputMicroUsdPerMillion: request.outputMicroUsdPerMillion }) }));
      const { status } = budget.setPolicy(request.agentId, { operationId: request.operationId,
        expectedRevision: request.expectedRevision, dailyLimitMicroUsd: request.dailyLimitMicroUsd });
      return Promise.resolve(privateModelBudgetSuccess(request, { kind: "update", operationId: request.operationId,
        expectedRevision: request.expectedRevision, status }));
    } catch (error: unknown) {
      const code = error instanceof PrivateModelBudgetError ? error.code : "state_unavailable";
      return Promise.resolve(privateModelBudgetFailure(request, PRIVATE_MODEL_BUDGET_CHANNEL_ERRORS.includes(code as PrivateModelBudgetChannelError)
        ? code as PrivateModelBudgetChannelError : "state_unavailable"));
    }
  }

  /** Read-only budget admission of one decision call, before the call allowance is debited; holds the job otherwise. */
  private checkModelBudget(agentId: string, messages: readonly LlmMessage[]): void {
    const state = this.models.state(agentId);
    if (state.state !== "ready") throw new SignalHold("model_locked");
    const budget = this.getBudget();
    // The same price the metered call reserves at (a captured OpenRouter catalog price for exactly this model, else the table).
    const check = budget.check(agentId, privateModelCallEstimate(state.provider, state.model, messages, PRIVATE_SIGNAL_DECISION_MAX_TOKENS,
      budget.modelPrice(agentId, state.provider, state.model)), this.reviewKeepMicroUsd(agentId), true);
    if (!check.allowed) throw new SignalHold(check.reason);
  }

  /** Delivery 3b T10: whether the agent's model is configured (ready) now; false when closing or unknown. */
  modelReady(agentId: string): boolean {
    try { return !this.closed && this.options.agentIds.includes(agentId) && this.models.state(agentId).state === "ready"; } catch { return false; }
  }

  /** Delivery 3b T10: the micro-USD the shared adapter and entry admission leave for position reviews: 0 without the reviewKeep hook (model
   * exits off: exactly as before) or while it answers false; PRIVATE_REVIEW_KEEP_BPS of today's limit otherwise (a throw keeps it). Throws
   * a budget error when the limit cannot be read. */
  private reviewKeepMicroUsd(agentId: string): number {
    if (!this.options.reviewKeep) return 0;
    let needed = true;
    try { needed = this.options.reviewKeep(agentId) !== false; } catch { needed = true; }
    return needed ? privateReviewKeepMicroUsd(this.getBudget().status(agentId).policy.dailyLimitMicroUsd) : 0;
  }

  /** Delivery 3b T10 (plan 3.1 O2): how many open positions the review keep can check (N_max) at the agent's current model and price,
   * from one representative review's estimate. 0 while the model is not ready. Throws when the budget cannot be read. */
  reviewCapacity(agentId: string, messages: readonly LlmMessage[]): number {
    if (this.closed || !this.options.agentIds.includes(agentId)) return 0;
    const state = this.models.state(agentId);
    if (state.state !== "ready") return 0;
    const budget = this.getBudget();
    const estimate = privateModelCallEstimate(state.provider, state.model, messages, PRIVATE_REVIEW_MAX_TOKENS,
      budget.modelPrice(agentId, state.provider, state.model));
    return privateReviewCapacity(privateReviewKeepMicroUsd(budget.status(agentId).policy.dailyLimitMicroUsd), estimate);
  }

  /** Delivery 3b T10: one position review call on the agent's review adapter (metered with keep 0), bounded by PRIVATE_REVIEW_TIMEOUT_MS and
   * PRIVATE_REVIEW_MAX_TOKENS; never the chat working set (the reviewer builds the messages). Returns the response text, or throws
   * PrivatePositionReviewError: `budget_refused` when the daily budget refused it (no provider call), `model_unavailable` for a locked or
   * changed model, a provider failure, a timeout, an abort or a closing service. A result is dropped if the model changed during the call. */
  async reviewPosition(agentId: string, messages: LlmMessage[], signal: AbortSignal): Promise<string> {
    if (this.closed || !this.options.agentIds.includes(agentId) || signal.aborted) throw new PrivatePositionReviewError("model_unavailable");
    let model: Readonly<{ revision: number; adapter: LlmAdapter }>;
    try { model = this.models.current(agentId); } catch { throw new PrivatePositionReviewError("model_unavailable"); }
    const adapter = this.reviewAdapters.get(model.adapter);
    if (!adapter) throw new PrivatePositionReviewError("model_unavailable");
    const abort = new AbortController(); const relay = (): void => abort.abort();
    signal.addEventListener("abort", relay, { once: true });
    const timer = setTimeout(relay, PRIVATE_REVIEW_TIMEOUT_MS); timer.unref();
    this.reviewAborts.set(abort, agentId);
    const call = adapter.chat(messages, PRIVATE_REVIEW_MAX_TOKENS, { signal: abort.signal });
    this.reviewWork.add(call);
    let text: string;
    try { text = (await call).text; }
    catch (error: unknown) {
      // A budget refusal (exhausted, clock behind or an unreadable budget) made no provider call.
      throw new PrivatePositionReviewError(error instanceof PrivateModelBudgetError ? "budget_refused" : "model_unavailable");
    } finally {
      this.reviewWork.delete(call); clearTimeout(timer); signal.removeEventListener("abort", relay); this.reviewAborts.delete(abort);
    }
    let current: number | undefined;
    try { current = this.models.current(agentId).revision; } catch { current = undefined; }
    if (this.closed || abort.signal.aborted || current !== model.revision || typeof text !== "string") throw new PrivatePositionReviewError("model_unavailable");
    return text;
  }

  /** Explicit owner setup amount; never initializes a model or arms execution. */
  handleSizing(input: PrivateSizingRequest, signal?: AbortSignal): Promise<PrivateSizingResponse> {
    const request = parsePrivateSizingRequest(input);
    if (this.sizingWork.size >= 16) return Promise.resolve(privateSizingFailure(request, "busy"));
    const work = this.sizing(request, signal); this.sizingWork.add(work);
    void work.then(() => this.sizingWork.delete(work), () => this.sizingWork.delete(work));
    return work;
  }

  private async sizing(request: PrivateSizingRequest, signal?: AbortSignal): Promise<PrivateSizingResponse> {
    try {
      if (request.localProfileId !== this.options.localProfileId) return privateSizingFailure(request, "profile_conflict");
      if (request.instanceId !== this.options.instanceId) return privateSizingFailure(request, "instance_conflict");
      if (!this.options.agentIds.includes(request.agentId)) return privateSizingFailure(request, "unknown_agent");
      const operation = { signal: signal ?? this.storeAbort.signal, guard: (): void => {
        if (this.closed) throw new PrivateBrainStoreError("closing");
        if (signal?.aborted) throw new PrivateBrainStoreError("cancelled");
        this.options.assertAvailable();
      } };
      const currentRevision = (): `brr_${string}` | null => {
        operation.guard();
        if (!this.options.readConfirmedRules) throw new PrivateSizingError("state_unavailable");
        return this.options.readConfirmedRules(request.agentId, "solana").head.revisionId;
      };
      const ruleRevision = currentRevision();
      if (request.action === "status" && !this.storeOpen) {
        const names = fs.readdirSync(this.options.directory);
        if (!names.some((name) => name === PRIVATE_BRAIN_SNAPSHOT_FILE || name === PRIVATE_BRAIN_INITIALIZED_FILE || name.startsWith(BRAIN_ARCHIVE_PREFIX))) {
          operation.guard();
          return privateSizingSuccess(request, { kind: "status", status: {
            agentId: request.agentId, currentRuleRevisionId: ruleRevision, policy: null } });
        }
      }
      const store = await this.openStore(); operation.guard();
      const currentRuleRevisionId = currentRevision();
      if (request.action === "status") return privateSizingSuccess(request, { kind: "status", status: {
        agentId: request.agentId, currentRuleRevisionId, policy: store.sizingPolicy(request.agentId) } });
      const policyInput = { operationId: request.operationId, expectedRevision: request.expectedRevision,
        expectedRuleRevisionId: request.expectedRuleRevisionId, amountSol: request.amountSol, slippageBps: request.slippageBps };
      const recovered = store.sizingPolicyChange(request.agentId, policyInput);
      if (recovered) return privateSizingSuccess(request, { kind: "update", operationId: request.operationId, expectedRevision: request.expectedRevision,
        status: { agentId: request.agentId, currentRuleRevisionId, policy: recovered } });
      if (request.expectedRuleRevisionId !== currentRuleRevisionId) return privateSizingFailure(request, "rule_revision_conflict");
      const policy = store.setSizingPolicy(request.agentId, policyInput, Date.now(), { ...operation, guard: (): void => {
          operation.guard();
          if (currentRevision() !== request.expectedRuleRevisionId) throw new PrivateSizingError("rule_revision_conflict");
        } });
      return privateSizingSuccess(request, { kind: "update", operationId: request.operationId, expectedRevision: request.expectedRevision,
        status: { agentId: request.agentId, currentRuleRevisionId, policy } });
    } catch (error: unknown) {
      const code = error instanceof PrivateBrainStoreError || error instanceof PrivateSizingError ? error.code : "state_unavailable";
      return privateSizingFailure(request, PRIVATE_SIZING_CHANNEL_ERRORS.includes(code as PrivateSizingChannelError)
        ? code as PrivateSizingChannelError : "state_unavailable");
    }
  }

  private readSignals<T>(agentId: string, signal: AbortSignal | undefined,
    read: (store: PrivateBrainStore, operation: { signal: AbortSignal; guard(): void }) => Promise<T>): Promise<T> {
    if (this.signalReads.size >= 16) return Promise.reject(new PrivateBrainStoreError("busy"));
    const operation = { signal: signal ?? this.storeAbort.signal, guard: (): void => {
      if (this.closed) throw new PrivateBrainStoreError("closing");
      if (signal?.aborted) throw new PrivateBrainStoreError("cancelled");
      if (!this.options.agentIds.includes(agentId)) throw new PrivateBrainStoreError("unknown_agent");
      this.options.assertAvailable();
    } };
    const work = (async (): Promise<T> => {
      operation.guard(); const store = await this.openStore(); operation.guard();
      const result = await read(store, operation); operation.guard(); return result;
    })();
    this.signalReads.add(work);
    void work.then(() => this.signalReads.delete(work), () => this.signalReads.delete(work));
    return work;
  }

  private async receive(agentId: string, input: PrivateSignalReceiptInput, signal?: AbortSignal): Promise<void> {
    const jobId = privateSignalJobId(input);
    if (agentId !== input.agentId || input.localProfileId !== this.options.localProfileId
      || !this.options.agentIds.includes(agentId)) throw new PrivateBrainStoreError("invalid_request");
    if (this.preparing.has(agentId)) throw new PrivateBrainStoreError("busy");
    let settle!: () => void;
    const preparing: Active = { jobId, abort: new AbortController(), kind: "signal", done: new Promise<void>((resolve) => { settle = resolve; }) };
    this.preparing.set(agentId, preparing);
    const abort = (): void => preparing.abort.abort();
    signal?.addEventListener("abort", abort, { once: true }); if (signal?.aborted) abort();
    const guard = (): void => {
      if (this.closed || preparing.abort.signal.aborted || this.preparing.get(agentId) !== preparing)
        throw new PrivateBrainStoreError("cancelled");
      this.options.assertAvailable(); this.assertSignalLease(input);
    };
    try {
      guard(); const store = await this.openStore(); guard();
      // Resolve exact durable replay before applying new-work queue capacity.
      let replay = false;
      try { await store.readSignalAsync(agentId, jobId, { signal: preparing.abort.signal, guard }); replay = true; }
      catch (error: unknown) { if (!(error instanceof PrivateBrainStoreError) || error.code !== "job_not_found") throw error; }
      const createGuard = (): void => {
        guard();
        if (!replay && (this.signalPending.get(agentId)?.length ?? 0) >= 16) throw new PrivateBrainStoreError("busy");
      };
      const result = await store.recordSignalAsync(input, { signal: preparing.abort.signal, guard: createGuard });
      try { guard(); }
      catch (error: unknown) {
        if (result.created) {
          try { this.observedTerminal(store.holdSignal(agentId, result.job.jobId, result.job.generation,
            error instanceof SignalHold ? error.reason : "runtime_changed")); }
          catch { /* A stop or failed writer may already have invalidated this receipt. */ }
        }
        throw error;
      }
      if (result.created) {
        const queue = this.signalPending.get(agentId) ?? [];
        queue.push(result.job.jobId); this.signalPending.set(agentId, queue); this.schedule();
      }
    } finally {
      signal?.removeEventListener("abort", abort);
      if (this.preparing.get(agentId) === preparing) this.preparing.delete(agentId);
      settle();
    }
  }

  /** 0.13.0 B1: waits (bounded by PRIVATE_CHAT_RECEIPT_WAIT_MS) while a signal receipt of the agent is being recorded. True once no
   * preparation of the agent is left; false when another chat is preparing, the wait ran out or the service closed. */
  private async waitForReceipt(agentId: string): Promise<boolean> {
    const deadline = Date.now() + PRIVATE_CHAT_RECEIPT_WAIT_MS;
    for (;;) {
      if (this.closed) return false;
      const current = this.preparing.get(agentId);
      if (!current) return true;
      const left = deadline - Date.now();
      if (current.kind !== "signal" || !current.done || left <= 0) return false;
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([current.done, new Promise<void>((resolve) => { timer = setTimeout(resolve, left); timer.unref(); })]);
      if (timer) clearTimeout(timer);
    }
  }

  private async chat(request: PrivateBrainRequest): Promise<PrivateBrainResponse> {
    let preparing: Active | undefined;
    try {
      if (this.closed) return privateBrainFailure(request, "closing");
      if (request.localProfileId !== this.options.localProfileId) return privateBrainFailure(request, "profile_conflict");
      if (request.instanceId !== this.options.instanceId) return privateBrainFailure(request, "instance_conflict");
      if (!this.options.agentIds.includes(request.agentId)) return privateBrainFailure(request, "unknown_agent");
      if (request.action !== "chat_create" && request.action !== "chat_read" && request.action !== "chat_cancel")
        return privateBrainFailure(request, "invalid_request");
      const preparingId = [...this.preparing.entries()].find(([, value]) => value.jobId === request.jobId);
      if (request.action === "chat_create") {
        if (preparingId) return privateBrainFailure(request, preparingId[0] === request.agentId ? "busy" : "job_conflict");
        // 0.13.0 B1: a signal receipt being recorded for this agent is waited for (bounded), not refused; another chat preparing still is.
        const earlier = this.preparing.get(request.agentId);
        if (earlier && earlier.kind !== "signal") return privateBrainFailure(request, "busy");
        if (earlier && !(await this.waitForReceipt(request.agentId))) return privateBrainFailure(request, this.closed ? "closing" : "busy");
        if (this.preparing.has(request.agentId) || [...this.preparing.values()].some((value) => value.jobId === request.jobId)) {
          return privateBrainFailure(request, "busy");
        }
        preparing = { jobId: request.jobId, abort: new AbortController() };
        this.preparing.set(request.agentId, preparing);
      } else if (preparingId) {
        if (preparingId[0] !== request.agentId) return privateBrainFailure(request, "job_not_found");
        if (request.action === "chat_read") return privateBrainFailure(request, "busy");
        preparingId[1].abort.abort();
      }
      if (request.action === "chat_cancel") {
        if (this.pending.get(request.agentId) === request.jobId) this.pending.delete(request.agentId);
        this.setupLines.delete(request.jobId);
        const active = this.active.get(request.agentId);
        if (active?.jobId === request.jobId) active.abort.abort();
      }
      const guard = (): void => {
        if (this.closed) throw new PrivateBrainStoreError("closing");
        this.options.assertAvailable();
        if (preparing && (preparing.abort.signal.aborted || this.preparing.get(request.agentId) !== preparing))
          throw new PrivateBrainStoreError("cancelled");
      };
      guard(); const store = await this.openStore(); guard();
      const operation = { signal: preparing?.abort.signal ?? this.storeAbort.signal, guard };
      if (request.action === "chat_read") return privateBrainSuccess(request, { job: await store.readAsync(request.agentId, request.jobId, operation) });
      if (request.action === "chat_cancel") return privateBrainSuccess(request, { job: await store.cancelAsync(request.agentId, request.jobId, operation) });
      if (request.action !== "chat_create") return privateBrainFailure(request, "invalid_request");
      // A secret pasted into chat never reaches the model or the job journal; the cockpit refuses it first and explains.
      if (privateSecretKind(request.text)) return privateBrainFailure(request, "invalid_request");
      // 0.13.0 U3 (UX spec 3.2, A-34): the cockpit's code-built setup line is removed before the job is stored, so it never reaches the
      // journal, the history or model memory; it only selects the step's guide entry for this job (memory only). A resent create of the
      // same job is stripped the same way, so its replay still matches.
      const split = splitSetupLine(request.text);
      const stored = split.line ? { ...request, text: split.text } : request;
      // Resolve durable replay before consulting current model or busy state.
      // Passing revision zero cannot create anything when this ID is absent.
      try { return privateBrainSuccess(request, { job: await store.createAsync(stored, 0, operation) }); }
      catch (error: unknown) { if (!(error instanceof PrivateBrainStoreError) || error.code !== "model_locked") throw error; }
      guard();
      // 0.13.0 B1 (D-20261205-03, D-20261205-04): the owner's chat is never refused because of signal work. It is queued as the agent's next
      // job (the scheduler takes a queued chat before queued signals), so it waits behind at most the signal check running now. Only another
      // chat of the agent, queued or running, answers busy.
      const chatBusy = (): boolean => this.pending.has(request.agentId)
        || (this.active.has(request.agentId) && this.active.get(request.agentId)?.kind !== "signal");
      if (chatBusy()) return privateBrainFailure(request, "busy");
      const state = this.options.readState(request.agentId);
      if (!state || state.lifecycle !== "idle") return privateBrainFailure(request, "cancelled");
      const model = this.models.current(request.agentId);
      const createGuard = (): void => {
        guard();
        const current = this.options.readState(request.agentId);
        if (!current || current.version !== state.version || current.lifecycle !== "idle"
          || this.models.current(request.agentId).revision !== model.revision || chatBusy()) throw new PrivateBrainStoreError("cancelled");
      };
      const job = await store.createAsync(stored, model.revision, { ...operation, guard: createGuard });
      createGuard();
      const currentJob = store.read(request.agentId, request.jobId);
      if (currentJob.state !== "queued" || currentJob.generation !== job.generation) throw new PrivateBrainStoreError("cancelled");
      // No await between final post-commit checks and enqueue. Cancellation
      // during archive traversal is also fenced before the durable commit.
      if (split.line) this.setupLines.set(request.jobId, split.line);
      this.pending.set(request.agentId, request.jobId); this.schedule();
      return privateBrainSuccess(request, { job });
    } catch (error: unknown) { return privateBrainFailure(request, this.error(error)); }
    finally { if (preparing && this.preparing.get(request.agentId) === preparing) this.preparing.delete(request.agentId); }
  }

  cancelAgent(agentId: string): void {
    const active = this.active.get(agentId);
    for (const [abort, owner] of this.interpretAborts) if (owner === agentId) abort.abort();
    for (const item of this.planWork.values()) if (item.agentId === agentId) item.abort.abort();
    for (const [abort, owner] of this.reviewAborts) if (owner === agentId) abort.abort();
    const signalId = this.signalPending.get(agentId)?.[0] ?? (active?.kind === "signal" ? active.jobId : undefined);
    this.credentialOperations.get(agentId)?.abort();
    this.preparing.get(agentId)?.abort.abort();
    this.pending.delete(agentId);
    this.signalPending.delete(agentId);
    this.active.get(agentId)?.abort.abort();
    // Invalidate the durable generation even if the transport ignores abort.
    this.store?.cancelAgent(agentId);
    if (signalId && this.store) {
      try { this.observedTerminal(this.store.readSignal(agentId, signalId)); } catch { /* Observation cannot change cancellation semantics. */ }
    }
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.storeAbort.abort();
    for (const preparing of this.preparing.values()) preparing.abort.abort();
    this.workingSetAbort.abort();
    for (const operation of this.credentialOperations.values()) operation.abort();
    for (const active of this.active.values()) active.abort.abort();
    for (const abort of this.interpretAborts.keys()) abort.abort();
    for (const item of this.planWork.values()) item.abort.abort();
    for (const abort of this.reviewAborts.keys()) abort.abort();
    this.pending.clear();
    this.signalPending.clear();
    this.models.close();
    for (const agent of this.options.agentIds) {
      try { this.store?.cancelAgent(agent); } catch { /* Corrupt storage stays unavailable. */ }
    }
    this.closePromise = Promise.allSettled([...this.inFlight, ...this.credentialWork, ...this.chatWork, ...this.interpretWork, ...this.reviewWork, ...this.signalWork, ...this.signalReads, ...this.autonomyWork, ...this.sizingWork,
      ...[...this.planWork.values()].map((item) => item.work),
      ...(this.storeOpen ? [this.storeOpen] : []), ...(this.workingSetOpen ? [this.workingSetOpen] : [])]).then(() => {
      this.vault?.close(); this.workingSet?.close(); this.store?.close(); this.budget?.close(); this.planStore?.close(); this.exitStore?.close();
    });
    return this.closePromise;
  }

  /** The two password-derived credential operations never hold
   * the control queue; observed disconnect, lock, stop, replacement and shutdown fence
   * both the durable write and the later in-memory selection. */
  handleCredential(input: PrivateBrainRequest, signal?: AbortSignal): Promise<PrivateBrainResponse> {
    const request = Object.freeze({ ...parsePrivateBrainRequest(input) });
    const work = this.credential(request, signal);
    this.credentialWork.add(work);
    void work.then(() => this.credentialWork.delete(work), () => this.credentialWork.delete(work));
    return work;
  }

  private async credential(request: PrivateBrainRequest, signal?: AbortSignal): Promise<PrivateBrainResponse> {
    let operation: AbortController | undefined;
    let onAbort: (() => void) | undefined;
    try {
      if (this.closed) return privateBrainFailure(request, "closing");
      if (request.localProfileId !== this.options.localProfileId) return privateBrainFailure(request, "profile_conflict");
      if (request.instanceId !== this.options.instanceId) return privateBrainFailure(request, "instance_conflict");
      if (!this.options.agentIds.includes(request.agentId)) return privateBrainFailure(request, "unknown_agent");
      if (request.action !== "model_save" && request.action !== "model_unlock" && request.action !== "model_reselect") return privateBrainFailure(request, "invalid_request");
      if (this.credentialOperations.has(request.agentId)) return privateBrainFailure(request, "busy");
      if (this.models.state(request.agentId).revision !== request.expectedRevision) return privateBrainFailure(request, "revision_conflict");
      operation = new AbortController();
      this.credentialOperations.set(request.agentId, operation);
      onAbort = () => operation?.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) operation.abort();
      const guard = (): void => {
        if (this.closed) throw new PrivateBrainModelError("closing");
        if (operation?.signal.aborted || this.credentialOperations.get(request.agentId) !== operation) throw new PrivateModelVaultError("cancelled");
        this.options.assertAvailable();
        if (this.models.state(request.agentId).revision !== request.expectedRevision) throw new PrivateBrainModelError("revision_conflict");
      };
      guard();
      const vault = this.getVault();
      let selected: PrivateBrainModelConfig;
      if (request.action === "model_save") {
        selected = { provider: request.provider, model: request.model, apiKey: request.apiKey };
        await vault.save(request.agentId, request.expectedVaultRevision, selected, request.passphrase, operation.signal, guard);
      } else if (request.action === "model_reselect") {
        selected = await vault.reselect(request.agentId, request.expectedVaultRevision, request.model, request.passphrase, operation.signal, guard);
      } else {
        selected = await vault.unlock(request.agentId, request.expectedVaultRevision, request.passphrase, operation.signal, guard);
      }
      guard();
      const saved = vault.state(request.agentId);
      if (!saved.saved) throw new PrivateModelVaultError("vault_missing");
      // The selector's invalidation cancels older assistant jobs. This completed
      // credential operation is no longer pending and must not cancel itself.
      this.credentialOperations.delete(request.agentId);
      return this.modelResponse(request, this.models.configure(request.agentId, request.expectedRevision, selected,
        { source: "vault", vaultRevision: saved.revision }));
    } catch (error: unknown) { return privateBrainFailure(request, this.error(error)); }
    finally {
      if (onAbort) signal?.removeEventListener("abort", onAbort);
      if (operation && this.credentialOperations.get(request.agentId) === operation) this.credentialOperations.delete(request.agentId);
    }
  }

  private getStore(): PrivateBrainStore {
    // Active jobs are in the bounded current window. They never scan archives.
    if (!this.store) throw new PrivateBrainStoreError("state_unavailable");
    return this.store;
  }
  private openStore(): Promise<PrivateBrainStore> {
    if (this.closed) return Promise.reject(new PrivateBrainStoreError("closing"));
    // A single lifecycle-owned open validates committed history before restart
    // recovery. Status/model-only clients do not initialize the chat journal.
    this.storeOpen ??= PrivateBrainStore.open(this.options, { signal: this.storeAbort.signal }).then((store) => {
      if (this.closed) { store.close(); throw new PrivateBrainStoreError("closing"); }
      // An agent added while this open was in flight (the open copied the list before its first await).
      for (const agentId of this.agentList) store.addAgent(agentId);
      this.store = store; return store;
    });
    return this.storeOpen;
  }

  private getVault(): PrivateModelVault {
    if (this.vaultUnavailable) throw new PrivateModelVaultError("state_unavailable");
    if (!this.vault) {
      try { this.vault = new PrivateModelVault(this.options); }
      catch { this.vaultUnavailable = true; throw new PrivateModelVaultError("state_unavailable"); }
    }
    return this.vault;
  }
  private getBudget(): PrivateModelBudget {
    if (this.closed) throw new PrivateModelBudgetError("closing");
    if (this.budgetUnavailable) throw new PrivateModelBudgetError("state_unavailable");
    if (!this.budget) {
      try { this.budget = new PrivateModelBudget(this.options); }
      catch { this.budgetUnavailable = true; throw new PrivateModelBudgetError("state_unavailable"); }
    }
    return this.budget;
  }
  private getWorkingSet(): Promise<PrivateWorkingSetStore> {
    if (this.closed) return Promise.reject(new PrivateBrainStoreError("state_unavailable"));
    this.workingSetOpen ??= PrivateWorkingSetStore.open(this.options, { signal: this.workingSetAbort.signal }).then((store) => {
      if (this.closed) { store.close(); throw new PrivateBrainStoreError("state_unavailable"); }
      // An agent added while this open was in flight (the open copied the list before its first await).
      for (const agentId of this.agentList) store.addAgent(agentId);
      this.workingSet = store; return store;
    });
    return this.workingSetOpen;
  }
  private modelResponse(request: PrivateBrainRequest, model: PrivateBrainModelState): PrivateBrainResponse {
    let vault: PrivateBrainVaultState;
    try { vault = this.getVault().state(request.agentId); }
    catch { vault = { saved: "unavailable" }; }
    return privateBrainSuccess(request, { model, vault });
  }

  private schedule(): void {
    if (this.closed || this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      if (this.closed) return;
      for (const agentId of new Set([...this.pending.keys(), ...this.signalPending.keys()])) {
        if (this.active.size >= 4) break;
        if (this.active.has(agentId)) continue;
        const chatId = this.pending.get(agentId);
        const signalQueue = this.signalPending.get(agentId);
        const jobId = chatId ?? signalQueue?.shift();
        if (!jobId) continue;
        if (chatId) this.pending.delete(agentId);
        else if (!signalQueue?.length) this.signalPending.delete(agentId);
        else { this.signalPending.delete(agentId); this.signalPending.set(agentId, signalQueue); }
        const active: Active = { jobId, abort: new AbortController(), ...(!chatId ? { kind: "signal" as const } : {}) };
        this.active.set(agentId, active);
        const work = (active.kind === "signal" ? this.runSignal(agentId, active) : this.run(agentId, active)).finally(() => {
          const queued = this.signalPending.get(agentId);
          if (queued) { this.signalPending.delete(agentId); this.signalPending.set(agentId, queued); }
          this.active.delete(agentId); this.inFlight.delete(work); this.schedule();
        });
        this.inFlight.add(work);
      }
    });
  }

  private assertSignalLease(receipt: PrivateSignalReceiptInput): Readonly<RunnerRuntimeActiveLease> {
    const lease = this.options.readLease?.(receipt.agentId);
    if (!lease || lease.frontendOrigin !== receipt.frontendOrigin || lease.agentId !== receipt.serverAgentId
      || lease.bindingDigest !== receipt.bindingDigest || lease.instanceId !== receipt.instanceId
      || lease.instanceId !== this.options.instanceId || lease.epoch !== receipt.epoch
      || !Number.isFinite(lease.remainingMs) || lease.remainingMs <= 0) throw new SignalHold("lease_unavailable");
    return lease;
  }

  private async runSignal(agentId: string, active: Active): Promise<void> {
    let generation: number | undefined;
    try {
      const store = this.getStore(); const received = store.readSignal(agentId, active.jobId);
      generation = received.generation;
      if (received.state !== "received") return;
      const receipt = received.receipt;
      this.assertSignalLease(receipt);
      // K4: a launchpad launch is a public observation; it is decided only for a subscribed, live launchpad (held otherwise).
      const launchpad = receipt.signal.platform === "launchpad";
      if (launchpad) {
        if (!this.options.launchpads) throw new SignalHold("launchpad_unavailable");
        await this.options.launchpads.prepare(agentId, receipt.bindingDigest, active.abort.signal);
        if (this.closed || active.abort.signal.aborted) return;
        if (!this.options.launchpads.admitted(agentId, receipt)) throw new SignalHold("launchpad_unavailable");
      }
      const runtime = this.options.readState(agentId);
      if (!runtime || runtime.lifecycle !== "idle" || runtime.mode === "paused") throw new SignalHold("runtime_disallowed");
      if (this.models.state(agentId).state !== "ready") throw new SignalHold("model_locked");
      if (!this.options.readConfirmedRules) throw new SignalHold("rules_missing");
      const rules = this.options.readConfirmedRules(agentId, receipt.signal.chain);
      if (!rules.revision || !rules.head.revisionId) throw new SignalHold("rules_missing");
      if (rules.head.state !== "compiled") throw new SignalHold("rules_held");
      // D-20261204-03 (option B): with chat plans and one-off buys on, a head that requires the owner's approval before a trade trades only
      // the one-off buys approved on their row; its signals are held here, before any research or model call (never written with either
      // switch off, so the stored reader floor of D-20261203-04 holds).
      if (this.chatPlansEnabled() && this.adhocBuysEnabled() && privateRevisionApprovalRequired(rules.revision)) {
        throw new SignalHold("approval_before_trade");
      }
      const model = this.models.current(agentId);
      const sizingPolicy = store.sizingPolicy(agentId);
      const conversationId = "main";
      // Delivery 3a-1: a judgment head is decided with decision v2 and plan v2 only under the entries seam; it binds the owner's caps.
      const capabilities = this.options.judgment ?? PRIVATE_JUDGMENT_CAPABILITIES;
      const judgmentEntries = capabilities.entries === true;
      // Agent language layer L3 (design 2.5, D-20261129-27): a compiler 1.7.0 head (confirmed readings) is decided with decision v3 and plan
      // v3 only under the readings seam, which also declares readings.v1 for it; it never reaches the v2 messages, parser or quote check.
      // Without the seam it is decided like any other revision this runner cannot execute (held rules_invalid before any model call).
      const readingsHead = privateRevisionReadings(rules.revision) !== null;
      const v3 = judgmentEntries && readingsHead && privateJudgmentReadingsOn(capabilities) && privateJudgmentRevision(rules.revision);
      const v2 = judgmentEntries && !readingsHead && privateJudgmentRevision(rules.revision);
      const features: readonly BehaviorRuleExecutionFeature[] | undefined = v3
        ? [...(this.options.dataFeatures ?? []).filter((item) => item !== "readings.v1"), "readings.v1"] : this.options.dataFeatures;
      let spend: { limits: PrivateSpendLimits; remaining: PrivateSpendRemaining } | undefined;
      if (v2 || v3) {
        try { spend = this.options.readSpendLimits?.(agentId); } catch { spend = undefined; }
        if (!spend) throw new SignalHold("admission_unavailable");
      }
      const spendRevision = spend?.limits.revision;
      let phase: "received" | "running" = "received";
      const guard = (): void => {
        if (this.closed || active.abort.signal.aborted || this.active.get(agentId) !== active)
          throw new PrivateBrainStoreError("cancelled");
        this.options.assertAvailable();
        const currentJob = store.readSignal(agentId, active.jobId);
        if (currentJob.state !== phase || currentJob.generation !== generation
          || this.models.current(agentId).revision !== model.revision) throw new PrivateBrainStoreError("cancelled");
        const currentRuntime = this.options.readState(agentId);
        if (!currentRuntime || currentRuntime.version !== runtime.version || currentRuntime.lifecycle !== "idle"
          || currentRuntime.mode !== runtime.mode) throw new SignalHold("runtime_changed");
        this.assertSignalLease(receipt);
        if (this.options.readConfirmedRules!(agentId, receipt.signal.chain).head.revisionId !== rules.head.revisionId)
          throw new SignalHold("rules_changed");
        if ((store.sizingPolicy(agentId)?.digest ?? null) !== (sizingPolicy?.digest ?? null)) throw new SignalHold("sizing_policy_changed");
        if (v2 || v3) {
          let revision: number | undefined;
          try { revision = this.options.readSpendLimits?.(agentId).limits.revision; } catch { revision = undefined; }
          if (revision !== spendRevision) throw new SignalHold("spend_limits_changed");
        }
        if (this.options.kernelHold) {
          let kernel: "daily_loss_stop" | "admission_unavailable" | null;
          try { kernel = this.options.kernelHold(agentId); } catch { kernel = "admission_unavailable"; }
          if (kernel !== null) throw new SignalHold(kernel);
        }
        // Delivery 3b T10: the position reviewer's hold (only while model exits are on), before any model call.
        if (this.options.reviewHold) {
          let review: "review_capacity" | "reviews_unavailable" | PrivateChatExitHold | null;
          try { review = this.options.reviewHold(agentId); } catch (error: unknown) { review = privateChatExitHoldOf(error) ?? "reviews_unavailable"; }
          if (review !== null) throw new SignalHold(review);
        }
        const now = Date.now();
        if (now >= Date.parse(receipt.signal.sourceHealthFreshUntil)) throw new SignalHold("source_stale");
        const age = now - Date.parse(receipt.signal.observedAt);
        if (age < 0) throw new SignalHold("signal_future");
        if (age >= SIGNAL_MAX_AGE_MS) throw new SignalHold("signal_stale");
        if (launchpad && !this.options.launchpads?.admitted(agentId, receipt)) throw new SignalHold("launchpad_unavailable");
      };
      // 0.13.0 (D-20261205-01 (2)): before any research or model call of a launchpad signal, the confirmed rule conditions the runner reads
      // itself: the revision's own shape, then the launch age (an allow-listed launchpad's observedAt), then a never-buy mint. Only a
      // definite fail holds (existing codes); an unknown fact never does, so the full prefilter after research still decides every buy.
      if (launchpad) {
        const shape = privateRuleShapeHold(rules.revision);
        if (shape) throw new SignalHold(shape);
        const nowMs = Date.now();
        const launchAt = privateLaunchObservedAtMs({ platform: receipt.signal.platform, sourceId: receipt.signal.sourceId, observedAt: receipt.signal.observedAt });
        if (privateTypedEntryFails(rules.revision.rules, privateEntryFacts(rules.revision.rules, [], {}, { nowMs,
          ...(launchAt === undefined ? {} : { launchpadObservedAtMs: launchAt }) }))) throw new SignalHold("entry_rule_failed");
        if (privateAvoidOutcome(rules.revision.rules, { mint: receipt.signal.assetId, symbol: null, creator: null }) === "listed") {
          throw new SignalHold("entry_rule_failed");
        }
      }
      guard();
      // The first autonomous use may validate historical reservations. Neither
      // readback nor configuring a model initializes or resets this accounting.
      try {
        await store.prepareAutonomyAsync(agentId, Date.now(), { signal: active.abort.signal, guard });
        guard();
        const allowance = store.checkSignalAllowance(agentId, active.jobId, Date.now());
        if (!allowance.allowed) throw new SignalHold(allowance.reason);
        // Not even one decision's output fits today's AI budget: hold before any research fetch or call debit.
        this.checkModelBudget(agentId, []);
      } catch (error: unknown) { throw allowanceHold(error); }
      guard();
      const started = store.startSignal(agentId, active.jobId, generation, { modelRevision: model.revision,
        runtimeVersion: runtime.version, ruleRevisionId: rules.head.revisionId, conversationId,
        ...(v3 && spendRevision !== undefined ? { planVersion: 3 as const, sizingPolicyDigest: sizingPolicy?.digest ?? null,
          spendLimitsRevision: spendRevision, decisionVersion: 3 as const }
          : v2 && spendRevision !== undefined ? { planVersion: 2 as const, sizingPolicyDigest: sizingPolicy?.digest ?? null,
            spendLimitsRevision: spendRevision, decisionVersion: 2 as const } : { planVersion: 1 as const, sizingPolicyDigest: sizingPolicy?.digest ?? null }) });
      generation = started.generation; phase = "running"; active.started = true;
      guard();
      // Data phase 0c: ask for the token facts only when the rules need one the runner cannot read itself (a holder count, a non-launchpad
      // age, a creator list) and the runner sends the flag at all (PRIVATE_RESEARCH_TOKEN_FACTS_ENABLED, shipped off).
      const request: RunnerResearchRequest = privateCandidateReportRequest(receipt.signal.chain, receipt.signal.assetId,
        this.researchTokenFactsEnabled() && privateResearchTokenFactsWanted(rules.revision.rules,
          { platform: receipt.signal.platform, sourceId: receipt.signal.sourceId, observedAt: receipt.signal.observedAt }));
      if (!this.options.researchReceipt) throw new PrivateConversationError("research_unavailable");
      const requestDigest = runnerResearchRequestDigest(request);
      const queryScope = { localAgentId: agentId, conversationId };
      const working = await this.getWorkingSet(); guard();
      let research: PrivateResearchReceipt;
      // 0.13.0: paced per agent; a signal waits only within what is left of its age budget (keeping time for the decision after it), and a
      // launchpad signal is refused at once while Balchemy's research budget blocks it.
      const pacing: PrivateResearchPacing = { maxWaitMs: Math.max(0, Date.parse(receipt.signal.observedAt) + SIGNAL_MAX_AGE_MS - Date.now()
        - PRIVATE_SIGNAL_RESEARCH_RESERVE_MS), launchpadSignal: launchpad };
      try { research = await this.options.researchReceipt(agentId, request, active.abort.signal, pacing); }
      catch (error: unknown) {
        guard();
        // A pacer refusal sent nothing, so there is no failed request to record.
        if (!(error instanceof PrivateResearchError && error.blocker !== undefined)) {
          await working.appendFailureAsync({ ...queryScope, jobId: active.jobId, requestId: requestDigest,
            request, failedAt: new Date().toISOString(), reason: "transport_unavailable" }, guard, active.abort.signal);
        }
        throw new PrivateConversationError("research_unavailable");
      }
      guard();
      const lease = this.assertSignalLease(receipt);
      const target = research.expectedTarget;
      if (target.frontendOrigin !== receipt.frontendOrigin || target.agentId !== receipt.serverAgentId
        || target.bindingDigest !== receipt.bindingDigest || target.instanceId !== receipt.instanceId
        || target.epoch !== receipt.epoch || target.runnerPublicKey !== lease.runnerPublicKey
        || runnerResearchRequestDigest(target.request) !== requestDigest || research.response.requestDigest !== requestDigest) {
        await working.appendFailureAsync({ ...queryScope, jobId: active.jobId, requestId: requestDigest,
          request, failedAt: new Date().toISOString(), reason: "invalid_response" }, guard, active.abort.signal);
        throw new PrivateConversationError("research_unavailable");
      }
      try { await working.appendAsync({ ...queryScope, jobId: active.jobId, requestId: requestDigest, receipt: research }, guard, active.abort.signal); }
      catch (error: unknown) {
        if (error instanceof PrivateWorkingSetError && error.code === "invalid_evidence") {
          guard();
          await working.appendFailureAsync({ ...queryScope, jobId: active.jobId, requestId: requestDigest,
            request, failedAt: new Date().toISOString(), reason: "invalid_response" }, guard, active.abort.signal);
        }
        throw error;
      }
      guard();
      const asset = assetRef(receipt.signal.chain, receipt.signal.assetId);
      const scope = { localProfileId: this.options.localProfileId, agentId, conversationId };
      const content = { signalId: receipt.signal.eventId, chain: asset.chain, assetId: asset.assetId, refId: asset.refId,
        observedAt: receipt.signal.observedAt, source: { platform: receipt.signal.platform, sourceId: receipt.signal.sourceId } };
      const observation: PrivateOuterSignal = { ...content, digest: privateOuterSignalDigest(scope, content) };
      const select = async (): Promise<WorkingSetSelection> => {
        guard(); const checkpoint = working.captureCheckpointGuard();
        const selection = await working.selectAsync(queryScope, { kind: "refId", refId: asset.refId }, Date.now(),
          { signal: active.abort.signal, guard });
        guard(); checkpoint(); return selection;
      };
      // K1: the top-N holder shares a typed rule needs, read once (both sources in agreement) and reused by every evaluation below.
      const holderCounts = privateTopHolderCounts(rules.revision.rules);
      let holderShares: PrivateHolderShares | undefined;
      if (holderCounts.length) {
        let reader: PrivateHolderShareReader | undefined;
        try { reader = this.options.readEntryRpc?.(agentId); } catch { reader = undefined; }
        holderShares = await readPrivateHolderShares(reader, asset.assetId, holderCounts, active.abort.signal);
        guard();
      }
      // Data phase 0a: the token facts a typed rule or a creator list needs, read once (one entry-class read, each source apart) and
      // reused by every evaluation below; each evaluation re-checks their freshness, so a stale fact holds (except the curve, which
      // refreshCurve re-reads once when it went stale before a later evaluation).
      const factNeeds = privateTokenFactNeeds(rules.revision.rules);
      let tokenFacts: PrivateTokenFacts | undefined;
      if (privateTokenFactsNeeded(factNeeds)) {
        let reader: PrivateEntryFactsReader | undefined;
        try { reader = this.options.readEntryFactsRpc?.(agentId); } catch { reader = undefined; }
        tokenFacts = await readPrivateTokenFacts(reader, asset.assetId, factNeeds, active.abort.signal);
        guard();
      }
      // Audit F2 of phase 0b: the curve's 30 s TTL can run out between the first judgement and a later one (the local reads, the model
      // call). A curve record that was usable and is now stale is read once more (the same reader, curve only; a failure is unknown, a
      // cancellation propagates) and replaces the stale one, so the later judgement never holds on, or uses, a stale value.
      const refreshCurve = async (): Promise<void> => {
        const read = tokenFacts;
        if (!read || !factNeeds.curve || !privateEntryCurveStale(read.records, Date.now())) return;
        let reader: PrivateEntryFactsReader | undefined;
        try { reader = this.options.readEntryFactsRpc?.(agentId); } catch { reader = undefined; }
        const curve = (await readPrivateTokenFacts(reader, asset.assetId, PRIVATE_CURVE_FACT_NEEDS, active.abort.signal)).records;
        guard();
        tokenFacts = { ...read, records: privateWithFreshCurve(read.records, curve) };
      };
      // Data track DW (VERI-IZI-PLAN §2 cost guard): the holder wallets' SOL records, read at most once per candidate and only when the first
      // prefilter held solely for them (`deferredOnly`); merged with the token facts for every evaluation after it.
      let walletRecords: readonly PrivateEntryFactRecord[] = [];
      // Review A F-7: the read's "not independently verified" label (version 2 only), kept for the decision facts.
      let walletLabel: string | null = null;
      const entryRecords = (): readonly PrivateEntryFactRecord[] => [...(tokenFacts?.records ?? []), ...walletRecords];
      const prefilter = (selection: WorkingSetSelection) => evaluatePrivateOuterPrefilter({ scope, signal: observation,
        runtime: this.options.readState(agentId)!, expectedRuntimeVersion: runtime.version,
        rules: this.options.readConfirmedRules!(agentId, asset.chain), expectedRevisionId: rules.head.revisionId,
        selection, nowMs: Date.now(), maximumSignalAgeMs: SIGNAL_MAX_AGE_MS, ...(holderShares ? { holderShares } : {}),
        ...(tokenFacts || walletRecords.length ? { entryFacts: entryRecords() } : {}), ...(tokenFacts?.creator ? { entryCreator: tokenFacts.creator } : {}),
        ...(judgmentEntries ? { judgmentEntries: true } : {}), ...(features ? { dataFeatures: features } : {}) });
      const selection = await select(); let admission = prefilter(selection);
      if (admission.state === "held" && admission.deferredOnly === true) {
        let share: PrivateHolderShareReader | undefined; let facts: PrivateEntryFactsReader | undefined;
        try { share = this.options.readEntryRpc?.(agentId); facts = this.options.readEntryFactsRpc?.(agentId); } catch { share = undefined; facts = undefined; }
        const wallets = await readPrivateHolderWallets({ ...(share ? { share } : {}), ...(facts ? { facts } : {}) }, asset.assetId,
          privateHolderWalletsCounts(rules.revision.rules), active.abort.signal);
        walletRecords = wallets.records; walletLabel = wallets.label;
        guard();
        admission = prefilter(selection);
      }
      if (admission.state !== "passed") throw new SignalHold(admission.reasons[0] ?? "evidence_held");
      guard();
      const contextCheckpoint = working.captureCheckpointGuard();
      const view = await working.readAsync(queryScope, Date.now(), { focusRefIds: [asset.refId] }, { signal: active.abort.signal, guard });
      guard(); contextCheckpoint();
      const context = projectWorkingContext({ scope: { localProfileId: scope.localProfileId, ...queryScope },
        view, selection, nowMs: Date.now() });
      await refreshCurve();
      const beforeModel = prefilter(selection);
      if (context.selection?.kind !== "resolved" || beforeModel.state !== "passed")
        throw new SignalHold(beforeModel.state === "held" ? beforeModel.reasons[0] ?? "evidence_held" : "evidence_held");
      // An oversized context keeps its existing failure in the call itself; only the budget is checked here.
      // Delivery 3a-1: decision v2 carries the owner's limits and the typed entry facts with their provenance (code-built, no free text).
      const judgedDecision = (v2 || v3) && spend ? { limits: privateJudgmentDecisionLimits(spend, sizingPolicy),
        facts: [...privateJudgmentDecisionFacts(tokenFacts?.records ?? []), ...privateJudgmentDecisionFacts(walletRecords, walletLabel)] } : undefined;
      const decisionV2 = v2 ? judgedDecision : undefined;
      // L3: decision v3 carries the same code-built limits and facts, plus the confirmed readings as code lines (the messages add them).
      const decisionV3 = v3 ? judgedDecision : undefined;
      let decisionMessages: LlmMessage[] | undefined;
      try {
        decisionMessages = decisionV3 ? privateSignalDecisionMessagesV3({ observation, revision: rules.revision, context, ...decisionV3 })
          : decisionV2 ? privateSignalDecisionMessagesV2({ observation, revision: rules.revision, context, ...decisionV2 })
            : privateSignalDecisionMessages({ observation, revision: rules.revision, context });
      } catch { decisionMessages = undefined; }
      // Durable debit precedes the actual provider invocation. An ambiguous
      // write, cancellation or failed call cannot refund it or trigger replay.
      try {
        guard();
        const allowance = store.checkSignalAllowance(agentId, active.jobId, Date.now());
        if (!allowance.allowed) throw new SignalHold(allowance.reason);
        // The exact decision estimate must fit today's AI budget before the call allowance is debited.
        if (decisionMessages) this.checkModelBudget(agentId, decisionMessages);
        const reserved = store.reserveSignalCall(agentId, active.jobId, generation,
          { policyRevision: allowance.policyRevision, admission: beforeModel.binding, nowMs: Date.now() },
          { signal: active.abort.signal, guard });
        if (!reserved.created) throw new SignalHold("call_allowance_unavailable");
        generation = reserved.job.generation;
      } catch (error: unknown) { throw allowanceHold(error); }
      guard();
      let decision: Awaited<ReturnType<typeof requestPrivateSignalDecision>>;
      // The metered adapter refuses without a provider call when the budget changed since the check above. 0.13.0: the signal sibling,
      // which also leaves the owner's chat keep (a missing sibling refuses before the provider).
      const signalAdapter = this.signalAdapters.get(model.adapter);
      try {
        if (!signalAdapter) throw new PrivateModelBudgetError("state_unavailable");
        decision = await requestPrivateSignalDecision({ adapter: signalAdapter, signal: active.abort.signal,
        observation, revision: rules.revision, context, ...(decisionV3 ? { v3: decisionV3 } : decisionV2 ? { v2: decisionV2 } : {}) }); }
      catch (error: unknown) { throw error instanceof PrivateModelBudgetError ? allowanceHold(error) : error; }
      guard();
      // Review L2: the curve re-read first, so the judged selection is taken after it (nothing awaited between select and judgement).
      await refreshCurve();
      const latest = await select();
      const current = prefilter(latest);
      if (current.state !== "passed") throw new SignalHold(current.reasons[0] ?? "evidence_held");
      if (JSON.stringify(current.binding) !== JSON.stringify(admission.binding)) throw new SignalHold("evidence_mismatch");
      guard();
      const plan = buildPrivateSignalPlan({ receipt, start: started.start!, decision, admission: current.binding,
        jobId: active.jobId, runtime, rules, policy: sizingPolicy, nowMs: Date.now(),
        // Delivery 3a-2: the plan records the execution switch or seam, so it resolves only with it on.
        ...(judgedDecision && spend ? { spendCaps: privateJudgmentSpendCaps(spend.limits), judgmentEntries: true,
          judgmentExecution: capabilities.execution === true } : {}),
        ...(features ? { dataFeatures: features } : {}) });
      guard();
      const assessment = plan.state === "resolved" && this.options.assessmentReceipt
        ? await this.assessSignalPlan(agentId, receipt, plan, guard, active.abort.signal) : undefined;
      guard();
      const result: PrivateSignalResult = { decision, admission: current.binding, plan };
      // Only the bounded record may degrade: the full projection, then an explicit failure, then none.
      const attempts: (PrivateSignalAssessment | undefined)[] = assessment === undefined ? [undefined]
        : assessment.outcome === "complete" || assessment.outcome === "unavailable"
          ? [assessment, privateSignalAssessmentFailure(plan, "record_unrepresentable", new Date().toISOString()), undefined] : [assessment, undefined];
      for (const [index, attempt] of attempts.entries()) {
        try {
          guard();
          const completed = store.completeSignal(agentId, active.jobId, generation, attempt ? { ...result, assessment: attempt } : result);
          this.observedTerminal(completed);
          try { this.options.onSignalCompleted?.(completed); } catch { /* The completed record stands; a lost admission is never retried, so it never executes. */ }
          break;
        } catch (error: unknown) {
          // A codec size rejection happens before commit; any other failure keeps existing semantics.
          if (index === attempts.length - 1 || !(error instanceof PrivateBrainStoreError) || error.code !== "invalid_result") throw error;
        }
      }
    } catch (error: unknown) {
      if (this.closed || active.abort.signal.aborted || generation === undefined) return;
      try {
        if (error instanceof SignalHold) this.observedTerminal(this.getStore().holdSignal(agentId, active.jobId, generation, error.reason));
        else if (this.getStore().readSignal(agentId, active.jobId).state === "received")
          this.observedTerminal(this.getStore().holdSignal(agentId, active.jobId, generation, "admission_unavailable"));
        else this.observedTerminal(this.getStore().failSignal(agentId, active.jobId, generation,
          error instanceof PrivateSignalModelError ? error.code
            : error instanceof PrivateConversationError || error instanceof PrivateWorkingSetError ? "research_unavailable" : "invalid_result"));
      } catch { /* Changed, cancelled or corrupt state cannot accept a late decision. */ }
    }
  }

  /** One fresh read for exactly this plan. Assessment problems are recorded, never promoted to a job
   * failure; the job guard and signal lease still drop late results under existing semantics. */
  private async assessSignalPlan(agentId: string, receipt: PrivateSignalReceiptInput, plan: PrivateSignalPlan,
    guard: () => void, signal: AbortSignal): Promise<PrivateSignalAssessment> {
    const derived = privateSignalAssessmentRequest(plan);
    if ("reason" in derived) return privateSignalAssessmentNotRequested(plan, derived.reason);
    const failed = (reason: PrivateAssessmentFailureReason): PrivateSignalAssessment =>
      privateSignalAssessmentFailure(plan, reason, new Date().toISOString());
    guard();
    // Same clock and fields as guard(): the read may not consume the source-health or signal freshness window the commit still needs.
    const at = Date.now();
    const budget = Math.min(ASSESSMENT_MAX_MS, Date.parse(receipt.signal.sourceHealthFreshUntil) - at - ASSESSMENT_MARGIN_MS,
      Date.parse(receipt.signal.observedAt) + SIGNAL_MAX_AGE_MS - at - ASSESSMENT_MARGIN_MS);
    if (!(budget >= ASSESSMENT_MARGIN_MS)) return failed("deadline_insufficient");
    // The bound is also enforced here: a transport seam that ignores the timeout argument still cannot outlive it.
    const bounded = new AbortController(); const relay = (): void => bounded.abort();
    if (signal.aborted) relay(); else signal.addEventListener("abort", relay, { once: true });
    const timer = setTimeout(relay, Math.floor(budget)); timer.unref();
    let assessed: PrivateAssessmentReceipt;
    try { assessed = await this.options.assessmentReceipt!(agentId, structuredClone(derived.request), bounded.signal, Math.floor(budget)); }
    catch (error: unknown) {
      guard();
      return failed(error instanceof PrivateAssessmentError && error.code === "invalid_response" ? "invalid_response" : "transport_unavailable");
    }
    finally { clearTimeout(timer); signal.removeEventListener("abort", relay); }
    guard();
    const lease = this.assertSignalLease(receipt);
    try {
      const target = assessed.expectedTarget; const response = assessed.response;
      if (target.frontendOrigin !== receipt.frontendOrigin || target.agentId !== receipt.serverAgentId
        || target.bindingDigest !== receipt.bindingDigest || target.instanceId !== receipt.instanceId
        || target.epoch !== receipt.epoch || target.runnerPublicKey !== lease.runnerPublicKey
        || runnerAssessmentRequestDigest(target.request) !== derived.requestDigest || response.requestDigest !== derived.requestDigest
        || response.agentId !== receipt.serverAgentId || response.bindingDigest !== receipt.bindingDigest
        || response.instanceId !== receipt.instanceId || response.epoch !== receipt.epoch) return failed("invalid_response");
      return privateSignalAssessmentEvidence(plan, response, assessed.receivedAt);
    } catch { return failed("invalid_response"); }
  }

  private async run(agentId: string, active: Active): Promise<void> {
    let generation: number | undefined;
    try {
      const model = this.models.current(agentId);
      const work = this.getStore().start(agentId, active.jobId);
      generation = work.job.generation;
      if (model.revision !== work.job.modelRevision) { this.getStore().cancel(agentId, active.jobId); return; }
      const guard = (signal: AbortSignal): void => this.assertJobCurrent(agentId, active, model.revision, work.job.generation, signal);
      // The current CLI exposes one private conversation per local agent. This
      // stable ID survives daemon instances without mixing agents or profiles.
      const scope = { localProfileId: this.options.localProfileId, localAgentId: agentId, conversationId: "main" };
      const queryScope = { localAgentId: agentId, conversationId: scope.conversationId };
      const setupLine = this.setupLines.get(active.jobId); this.setupLines.delete(active.jobId);
      const history = await this.getStore().historyAsync(agentId, 8, { signal: active.abort.signal, guard: () => guard(active.abort.signal) });
      guard(active.abort.signal);
      // Delivery 3a-1: AI judgment mode only under the entries seam and for a judgment head (a read that fails is legacy).
      let judgmentMode = false;
      if ((this.options.judgment ?? PRIVATE_JUDGMENT_CAPABILITIES).entries === true && this.options.readConfirmedRules) {
        try { judgmentMode = privateJudgmentRevision(this.options.readConfirmedRules(agentId, "solana").revision); } catch { judgmentMode = false; }
      }
      let reply: string;
      try { reply = await runPrivateConversation({ text: work.text, history, ...(judgmentMode ? { judgment: true as const } : {}),
        ...(setupLine ? { setupLine } : {}),
        adapter: model.adapter, signal: active.abort.signal,
        research: (request, signal) => this.conversationResearch(agentId, active.jobId, request, signal, guard),
        // L5 (test seam only; off in production): an `interpret` reply reads the owner's current message only into a stored plan.
        ...(this.chatPlansEnabled() ? { chatPlans: { interpret: (signal: AbortSignal) => {
          this.assertJobCurrent(agentId, active, model.revision, work.job.generation, signal);
          return runPrivateChatInterpret({ adapter: model.adapter, signal, text: work.text, planId: randomUUID(), nowMs: () => Date.now(),
            // Review AA-3: a plan made while one-off buys are on says on its buy row what the owner's yes does.
            ruleRevisionId: this.planHead(agentId) ?? null, oneOffBuys: this.adhocBuysEnabled(),
            // L8: a plan made while chat exits are on asks the owner's yes on its exit rows now.
            ...(this.chatExitsEnabled() ? { chatExits: true } : {}),
            // L7 (review AA-7): a plan made while one-off buys are on turns each buy size into the SOL figure its row shows.
            // Review R3-8: with the terms that row shows (the setup slippage and the spend limits now).
            ...(this.adhocBuysEnabled() ? { buyBasis: this.planBuyBasis(agentId) } : {}), save: (record) => {
              this.assertJobCurrent(agentId, active, model.revision, work.job.generation, signal);
              this.getPlanStore().create(agentId, record, record.createdAt);
              // 0.13.0 B4 (N-1): the 2-minute window's monotonic anchor, taken when the plan is made.
              this.anchorPlan(record.planId, record.createdAt);
            } });
        } } } : {}),
        ...(this.options.researchReceipt ? { context: {
          read: async (signal: AbortSignal) => {
            guard(signal); const store = await this.getWorkingSet(); guard(signal);
            const checkpoint = store.captureCheckpointGuard();
            const view = await store.readAsync(queryScope, Date.now(), {}, { signal, guard: () => guard(signal) });
            guard(signal); checkpoint();
            return renderWorkingContext({ scope, view, nowMs: Date.now() });
          },
          select: async (selector: WorkingSetSelector, signal: AbortSignal) => {
            guard(signal); const store = await this.getWorkingSet(); guard(signal);
            const checkpoint = store.captureCheckpointGuard();
            const selection = await store.selectAsync(queryScope, selector, Date.now(), { signal, guard: () => guard(signal) });
            const view = await store.readAsync(queryScope, Date.now(), selector.kind === "refId" ? { focusRefIds: [selector.refId] } : {},
              { signal, guard: () => guard(signal) });
            guard(signal); checkpoint();
            const projected = projectWorkingContext({ scope, view, selection, nowMs: Date.now() });
            const currentSelection: WorkingSetSelection = projected.selection?.kind === "unresolved"
              ? { ...projected.selection, executionAuthority: "not_authorized_by_report" } : selection;
            return { selection: currentSelection, context: JSON.stringify(projected) };
          },
        } } : {}),
        ...(this.options.readSetup ? { setup: {
          read: async (signal: AbortSignal) => {
            this.assertJobCurrent(agentId, active, model.revision, work.job.generation, signal);
            return this.options.readSetup!(agentId, signal);
          },
          ...(this.options.readSetupOpen ? { open: (signal: AbortSignal) => {
            this.assertJobCurrent(agentId, active, model.revision, work.job.generation, signal);
            return this.options.readSetupOpen!(agentId, signal);
          } } : {}),
        } } : {}),
        ...(this.options.spendCaps ? { spendCaps: { agentId,
          propose: (caps: PrivateCapProposalInput, signal: AbortSignal) => {
            this.assertJobCurrent(agentId, active, model.revision, work.job.generation, signal);
            return this.options.spendCaps!.propose(agentId, caps);
          },
        } } : {}),
        ...(this.options.rules ? { rules: { agentId,
          read: (chain: "solana" | "base", signal: AbortSignal) => {
            this.assertJobCurrent(agentId, active, model.revision, work.job.generation, signal);
            return this.options.rules!.read(agentId, chain);
          },
          propose: (view: ConversationRuleView, source: string, signal: AbortSignal) => {
            this.assertJobCurrent(agentId, active, model.revision, work.job.generation, signal);
            return this.options.rules!.propose(active.jobId, view, source);
          },
          ...(this.options.rules.check ? { check: (view: ConversationRuleView, source: string, signal: AbortSignal) => {
            this.assertJobCurrent(agentId, active, model.revision, work.job.generation, signal);
            return this.options.rules!.check!(agentId, view, source);
          } } : {}),
        } } : {}),
      }); } catch (error: unknown) {
        // The daily AI budget refused a model call before the provider was reached: the owner gets a short answer.
        if (error instanceof PrivateModelBudgetError && (error.code === "model_budget_exhausted" || error.code === "clock_rollback"
          || error.code === "review_budget_reserved")) reply = privateModelBudgetReply(agentId, error);
        // 0.13.0 (D-20261205-01 (5), D-20261204-04 (3)): a provider failure, or a budget record that cannot be read, answers the owner with
        // the specific sentence of its local label (a code-built reply, like the budget reply), so no stored code or wire shape changes.
        else if (error instanceof PrivateConversationError && error.code === "provider_unavailable" && error.label !== undefined) {
          reply = privateProviderFailureText(error.label);
        } else if (error instanceof PrivateModelBudgetError) reply = privateProviderFailureText(classifyPrivateProviderFailure(error));
        else throw error;
      }
      if (this.closed || active.abort.signal.aborted || this.models.current(agentId).revision !== model.revision) return;
      this.getStore().complete(agentId, active.jobId, generation, reply);
    } catch (error: unknown) {
      if (this.closed || active.abort.signal.aborted || generation === undefined) return;
      try { this.getStore().fail(agentId, active.jobId, generation,
        error instanceof PrivateConversationError ? error.code
          : error instanceof PrivateWorkingSetError ? "research_unavailable"
            : error instanceof PrivateModelBudgetError ? "provider_unavailable" : "invalid_result"); }
      catch { /* A cancelled, changed or corrupt journal cannot accept late output. */ }
    }
  }

  private assertJobCurrent(agentId: string, active: Active, revision: number, generation: number, signal: AbortSignal): void {
    if (this.closed || signal.aborted || active.abort.signal.aborted || this.active.get(agentId) !== active
      || this.models.current(agentId).revision !== revision) throw new PrivateBrainStoreError("cancelled");
    this.options.assertAvailable();
    const job = this.getStore().read(agentId, active.jobId);
    if (job.state !== "running" || job.generation !== generation) throw new PrivateBrainStoreError("cancelled");
  }

  /** Data phase 0c: whether this runner sends `includeTokenFacts` at all (the shipped-off constant, or the test-only seam). */
  private researchTokenFactsEnabled(): boolean {
    return PRIVATE_RESEARCH_TOKEN_FACTS_ENABLED || this.options.researchTokenFacts === true;
  }

  /** Review R2 finding 7: a plan store code the brain list also has keeps its own text (closing, unknown_agent, invalid_request); the others
   * (a conflicting or unreadable store) are state_unavailable. clock_rollback is answered as the clock_behind refusal before this. */
  private planError(error: unknown): PrivateBrainErrorCode {
    if (error instanceof PrivateChatPlanStoreError) {
      return error.code === "closing" || error.code === "unknown_agent" || error.code === "invalid_request" ? error.code : "state_unavailable";
    }
    return this.error(error);
  }

  private error(error: unknown): PrivateBrainErrorCode {
    return error instanceof PrivateBrainStoreError || error instanceof PrivateBrainModelError || error instanceof PrivateModelVaultError ? error.code : "state_unavailable";
  }
}
