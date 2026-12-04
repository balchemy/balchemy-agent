/** Agent language layer L7 (design 2.4 "Execution"; D-20261129-32, D-20261202-10, D-20261202-16): the build of one one-off buy from a
 * confirmed chat plan, modelled on the DCA add build (private-dca-build.ts): the S2b/S3 buy build path in the same order and with the same
 * guarantees and the same validated result shape, so PrivateSubmissions.submit signs and journals it exactly like a signal buy. Differences,
 * all from the durable record (private-adhoc-store.ts) and never from a signal:
 * - the request is the ad-hoc buy variant (purpose balchemy.local-agent.execution.adhoc-request.v1): `adhoc` {planId, planDigest,
 *   approvalDigest, ruleRevisionId, rulesDigest} replaces the signal provenance (each digest as 64 hex, the runner's `sha256:` prefix
 *   stripped); planDigest is the record's buy digest; evidence is the fresh research binding the worker read for the mint;
 * - the reservationId is the record's own UUID v4 (minted once, durable before this runs), never derived again;
 * - the assessment is always fresh: exactly one lease-pinned assessment of the record's mint, amount and slippage under its buy digest,
 *   complete with pre-trade `allow`; the fee is the backend's global fee on the buy leg, inside the runner's fee policy;
 * - the gate plan is a judgment plan (D-20261202-16), so with PRIVATE_JUDGMENT_EXECUTION_ENABLED off the choke point refuses it
 *   `judgment_not_executing`; the record's head must still be an AI-mode head (`readJudgmentRevision`), else job_not_executable;
 * - the daily cap must be an amount (the server refuses adhoc_daily_cap_required for a signed "no cap"; refused here first);
 * - the proof signer pins the exact request digest and the ad-hoc variant.
 * Every refusal proven before a signature releases the local reservation; an ambiguous exchange releases it too (F3, no bytes reached this
 * process); only a failed release retains it. It never signs a transaction, sends or submits. */
import { isRunnerAdhocRequest, RunnerExecutionBuildClient, runnerExecutionRequestDigest, type RunnerAssessmentRequest,
  type RunnerExecutionAdhocRequest, type RunnerExecutionResponse } from "@balchemyai/agent-sdk";
import { RunnerKernelLock, RunnerLockError } from "./kernel-lock.js";
import { signRunnerExecutionProof } from "./pairing-identity.js";
import { queryPrivateAssessmentReceipt, type PrivateAssessmentReceipt } from "./private-assessment.js";
import { privateSignalAssessmentEvidence, privateSignalAssessmentRequest, PRIVATE_ASSESSMENT_INPUT_MINT, PRIVATE_ASSESSMENT_MAX_SLIPPAGE_BPS,
  type PrivateBuyPlanFacts, type PrivateSignalAssessmentEvidence } from "./private-signal-job.js";
import { PrivateSpendLedgerError, type PrivateSpendLedger } from "./private-spend-ledger.js";
import { preparePrivateSolanaSwapSignature, type PrivateSolanaBuyPreflightRpc } from "./private-solana-swap-preflight.js";
import type { PrivateTradingBindingRecord } from "./private-trading-binding.js";
import type { TradingWalletStatus } from "./private-trading-keystore-protocol.js";
import type { RunnerAgentState } from "./protocol.js";
import { privateExecutionGate, type PrivateExecutionCapabilities, type PrivateExecutionGatePlan, type PrivateExecutionGateRefusal,
  type PrivateExecutionLiveFacts } from "./private-execution-gate.js";
import { privateFeePolicyRefusal, privateFeeWallets } from "./private-fee-policy.js";
import type { RunnerRuntimeActiveLease } from "./runtime-bridge.js";
import { PRIVATE_EXECUTION_MAX_PRIORITY_FEE_LAMPORTS, type PrivateExecutionBuildOutcome, type PrivateExecutionHold } from "./private-execution-build.js";
import { assetRef } from "./private-research-evidence.js";
import type { PrivateDcaEvidence } from "./private-dca.js";
import { privateAdhocJobId, type PrivateAdhocBuy } from "./private-adhoc-store.js";
import type { PrivateGuardrailsEntryState } from "./private-effective-plan.js";

export interface PrivateAdhocBuildOptions {
  directory: string; localProfileId: string; instanceId: string;
  readLease(agentId: string): Readonly<RunnerRuntimeActiveLease> | undefined;
  readRuntime(agentId: string): RunnerAgentState | undefined;
  readFacts(agentId: string): PrivateExecutionLiveFacts;
  readWallet(agentId: string): TradingWalletStatus;
  readBinding(agentId: string): PrivateTradingBindingRecord | undefined;
  ledger: Pick<PrivateSpendLedger, "status" | "reserve" | "release">;
  readKeptReservations?(agentId: string): readonly string[];
  rpc: PrivateSolanaBuyPreflightRpc;
  assess?(agentId: string, request: RunnerAssessmentRequest, signal?: AbortSignal): Promise<PrivateAssessmentReceipt>;
  fetchFn?: typeof fetch;
  now?(): number;
  capabilities?: PrivateExecutionCapabilities;
  /** The agent's guardrails as an entry applies them (the daemon's one reader): `guardrails` makes the daily cap the server needs the effective
   * guardrails daily (still an amount, or adhoc_daily_cap_required); `refused` refuses with the latch's code; a throw refuses state_unavailable. */
  readGuardrails?(agentId: string): PrivateGuardrailsEntryState;
  /** D-20261202-16: true when the record's rule revision is an AI-mode (judgment) head. Anything else refuses job_not_executable before anything
   * else, and a throw refuses state_unavailable. Required: a one-off buy is never built for a legacy head. */
  readJudgmentRevision(agentId: string, ruleRevisionId: string): boolean;
}
export interface PrivateAdhocBuildInput {
  buy: PrivateAdhocBuy;
  evidence: readonly PrivateDcaEvidence[];
  /** The confirmed revision's approval facts (the live gate re-checks the revision is still the record's). */
  risks: PrivateExecutionGatePlan["risks"];
  /** The worker's re-check of the buy's own gates (the owner's approval, the record still running, the amount still the one shown, the review
   * hold), run before the lease, right before the reservation and after the build exchange; a non-null reason refuses (and releases what was
   * reserved), a throw refuses state_unavailable. */
  checkBuy?(): string | null;
}
const LEDGER_REFUSALS: readonly string[] = ["limits_missing", "per_trade_cap_exceeded", "daily_cap_exceeded", "reservation_capacity_exhausted",
  "wallet_busy", "reservation_conflict", "reservation_released", "reservation_committed", "clock_rollback",
  "open_trades_cap_exceeded", "open_exposure_cap_exceeded", "bankroll_exceeded", "guardrails_unsealed", "guardrails_check_unavailable"];
function identity(lease: Readonly<RunnerRuntimeActiveLease>): string {
  return JSON.stringify([lease.frontendOrigin, lease.agentId, lease.bindingDigest, lease.runnerPublicKey, lease.instanceId, lease.epoch]);
}
function fresh(assessment: PrivateSignalAssessmentEvidence, nowMs: number): boolean {
  return nowMs >= Number(assessment.startedAtMs) && nowMs < Number(assessment.expiresAtMs);
}
function lamportsSol(lamports: string): string {
  const value = BigInt(lamports); const whole = value / 1_000_000_000n; const fraction = (value % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}
/** The plan facts the assessment and the swap expectation read, from the record alone (the owner's own size: source `rule`). */
export function privateAdhocPlanFacts(buy: Pick<PrivateAdhocBuy, "mint" | "amountLamports" | "slippageBps" | "buyDigest">): PrivateBuyPlanFacts {
  return { state: "resolved", asset: assetRef("solana", buy.mint), amount: { amountSol: lamportsSol(buy.amountLamports), amountBaseUnits: buy.amountLamports,
    source: "rule", statementIndex: null }, slippageBps: buy.slippageBps, digest: `sha256:${buy.buyDigest}` };
}
/** The gate plan of one ad-hoc buy: a judgment plan (D-20261202-16) at the record's runtime version and head. L7, D-20261203-09 (1): the
 * owner's typed yes with the passphrase on this buy's row is the approval of this buy (`ownerApprovedBuy`), so a head that requires the
 * owner's approval before a trade does not refuse it `owner_approval_required`; every other gate is unchanged. */
export function privateAdhocGatePlan(buy: Pick<PrivateAdhocBuy, "runtimeVersion" | "ruleRevisionId" | "exit">, risks: PrivateExecutionGatePlan["risks"]): PrivateExecutionGatePlan {
  return { runtimeVersion: buy.runtimeVersion, ruleRevisionId: buy.ruleRevisionId, risks, exit: { stopLossBps: buy.exit.stopLossBps }, amountSource: "rule", judgment: true,
    ownerApprovedBuy: true };
}

export async function buildPrivateAdhocCandidate(options: PrivateAdhocBuildOptions, agentId: string, input: PrivateAdhocBuildInput,
  signal?: AbortSignal): Promise<PrivateExecutionBuildOutcome> {
  const now = options.now ?? Date.now;
  const refuse = (reason: string, stage: "local" | "server" | "preflight" = "local",
    reservation: "none" | "released" | "retained" = "none"): PrivateExecutionBuildOutcome => Object.freeze({ outcome: "refused" as const, stage, reason, reservation, reassessed: true });
  const buy = input.buy;
  if (buy.state !== "running" || buy.mint === PRIVATE_ASSESSMENT_INPUT_MINT || buy.slippageBps > PRIVATE_ASSESSMENT_MAX_SLIPPAGE_BPS
    || input.evidence.length < 1 || input.evidence.length > 2) return refuse("job_not_executable");
  let judgment: boolean;
  try { judgment = options.readJudgmentRevision(agentId, buy.ruleRevisionId); } catch { return refuse("state_unavailable"); }
  if (judgment !== true) return refuse("job_not_executable");
  const plan = privateAdhocPlanFacts(buy);
  const gatePlan = privateAdhocGatePlan(buy, input.risks);
  const gate = (): PrivateExecutionGateRefusal | null => {
    let runtime: RunnerAgentState | undefined; let facts: PrivateExecutionLiveFacts | undefined;
    try { runtime = options.readRuntime(agentId); } catch { return "runtime_unavailable"; }
    try { facts = options.readFacts(agentId); } catch { facts = undefined; }
    return privateExecutionGate(runtime, { step: "entry_build", agentId, plan: gatePlan, facts }, options.capabilities);
  };
  const own = (): string | null => { if (!input.checkBuy) return null; try { return input.checkBuy(); } catch { return "state_unavailable"; } };
  const evidenceStale = (): boolean => input.evidence.some((item) => !(now() < Date.parse(item.staleAt)));
  const blocked = gate(); if (blocked) return refuse(blocked);
  const first = own(); if (first) return refuse(first);
  if (evidenceStale()) return refuse("evidence_stale");
  const lease = options.readLease(agentId);
  if (!lease || lease.instanceId !== options.instanceId || !(lease.remainingMs > 0)) return refuse("lease_unavailable");
  const pinned = identity(lease);
  const walletRead = (): { address: string } | string => {
    let wallet: TradingWalletStatus;
    try { wallet = options.readWallet(agentId); } catch { return "state_unavailable"; }
    if (wallet.state === "absent") return "wallet_missing";
    if (wallet.state !== "unlocked" || !wallet.addressVerified) return wallet.state === "held" ? "state_unavailable" : "wallet_locked";
    return { address: wallet.address };
  };
  const wallet = walletRead();
  if (typeof wallet === "string") return refuse(wallet);
  if (wallet.address !== buy.walletAddress) return refuse("wallet_binding_mismatch");
  let binding: PrivateTradingBindingRecord | undefined;
  try { binding = options.readBinding(agentId); } catch { return refuse("state_unavailable"); }
  if (!binding) return refuse("wallet_unbound");
  if (binding.state === "revoked") return refuse("wallet_revoked");
  const bound = binding.binding;
  if (bound.status !== "active" || bound.walletAddress !== wallet.address || bound.agentId !== lease.agentId || bound.bindingDigest !== lease.bindingDigest
    || bound.runnerPublicKey !== lease.runnerPublicKey || binding.frontendOrigin !== lease.frontendOrigin) return refuse("wallet_binding_mismatch");

  // Evidence of the pre-trade checks: exactly one fresh assessment of this buy.
  const derived = privateSignalAssessmentRequest(plan);
  if ("reason" in derived) return refuse("request_unrepresentable");
  const assess = options.assess ?? ((id: string, request: RunnerAssessmentRequest, abort?: AbortSignal): Promise<PrivateAssessmentReceipt> =>
    queryPrivateAssessmentReceipt({ directory: options.directory, localProfileId: options.localProfileId, instanceId: options.instanceId,
      readLease: options.readLease, ...(options.fetchFn ? { fetchFn: options.fetchFn } : {}) }, id, request, abort));
  let assessment: PrivateSignalAssessmentEvidence;
  try {
    const receipt = await assess(agentId, derived.request, signal);
    assessment = privateSignalAssessmentEvidence(plan, receipt.response, receipt.receivedAt);
  } catch { return refuse("assessment_unavailable"); }
  if (assessment.outcome !== "complete" || !assessment.quote || !assessment.pretrade) return refuse("assessment_incomplete");
  if (!fresh(assessment, now())) return refuse("assessment_unavailable");
  if (assessment.pretrade.verdict === "block") return refuse("pretrade_blocked");
  if (assessment.pretrade.verdict !== "allow") return refuse("pretrade_requires_approval");
  const feePolicy = privateFeePolicyRefusal(assessment.fee.rateBps, assessment.fee.recipient, privateFeeWallets(options.capabilities));
  if (feePolicy) return refuse(feePolicy);
  const current = options.readLease(agentId);
  if (!current || identity(current) !== pinned || !(current.remainingMs > 0)) return refuse("lease_unavailable");
  if (signal?.aborted) return refuse("build_unavailable");
  const stillArmed = gate(); if (stillArmed) return refuse(stillArmed);
  const stillOwn = own(); if (stillOwn) return refuse(stillOwn);
  if (evidenceStale()) return refuse("evidence_stale");

  let limits: ReturnType<PrivateAdhocBuildOptions["ledger"]["status"]>["limits"];
  try { limits = options.ledger.status(agentId, now()).limits; } catch (error: unknown) {
    return refuse(error instanceof PrivateSpendLedgerError && error.code === "clock_rollback" ? "clock_rollback" : "state_unavailable");
  }
  let guardrails: PrivateGuardrailsEntryState = { mode: "legacy" };
  if (options.readGuardrails) { try { guardrails = options.readGuardrails(agentId); } catch { return refuse("state_unavailable"); } }
  if (guardrails.mode === "refused") return refuse(guardrails.code);
  let daily: string;
  if (guardrails.mode === "guardrails") {
    // Balchemy's gate needs a SIGNED daily amount for an ad-hoc buy; the cap reported is the effective one (never above the signed one).
    const effectiveDaily = guardrails.guardrails.limits.daily;
    if (guardrails.guardrails.signedDaily.kind !== "lamports" || effectiveDaily.kind !== "lamports") return refuse("adhoc_daily_cap_required");
    daily = effectiveDaily.lamports;
  } else {
    if (limits.perTrade.kind === "unset" || limits.daily.kind === "unset") return refuse("limits_missing");
    if (limits.daily.kind !== "lamports") return refuse("adhoc_daily_cap_required");
    daily = limits.daily.lamports;
  }
  const request: RunnerExecutionAdhocRequest = { version: 1, chain: "solana", direction: "buy", reservationId: buy.reservationId, planDigest: buy.buyDigest,
    assessmentDigest: assessment.assessmentDigest, adhoc: { planId: buy.planId, planDigest: buy.chatPlanDigest, approvalDigest: buy.approvalDigest,
      ruleRevisionId: buy.ruleRevisionId, rulesDigest: buy.rulesDigest },
    evidence: input.evidence.map((item) => ({ kind: item.kind, serverEvidenceId: item.serverEvidenceId, snapshotDigest: item.snapshotDigest, staleAt: item.staleAt })),
    walletAddress: wallet.address, inputMint: PRIVATE_ASSESSMENT_INPUT_MINT, outputMint: buy.mint, grossInputAmount: buy.amountLamports,
    slippageBps: buy.slippageBps, minOutBound: assessment.quote.minOut, maxPriorityFeeLamports: PRIVATE_EXECUTION_MAX_PRIORITY_FEE_LAMPORTS.toString(),
    feeRateBps: assessment.fee.rateBps, feePolicyDigest: assessment.fee.policyDigest, dailyCap: { kind: "lamports", lamports: daily } };
  let requestDigest: string;
  try { requestDigest = runnerExecutionRequestDigest(request); } catch { return refuse("request_unrepresentable"); }
  let keep: readonly string[];
  try { keep = options.readKeptReservations?.(agentId) ?? []; } catch { return refuse("state_unavailable"); }

  let lock: RunnerKernelLock;
  try { lock = RunnerKernelLock.acquireWallet(options.directory, wallet.address); }
  catch (error: unknown) { return refuse(error instanceof RunnerLockError && error.code === "lock_busy" ? "wallet_busy" : "state_unavailable"); }
  let held = true; let transferred = false;
  const unlock = (): void => { if (held) { held = false; try { lock.close(); } catch { /* Process exit releases it. */ } } };
  try {
    try {
      options.ledger.reserve(agentId, { reservationId: buy.reservationId, walletAddress: wallet.address, amountLamports: buy.amountLamports,
        jobId: privateAdhocJobId(buy.buyDigest), planDigest: buy.buyDigest, assessmentDigest: assessment.assessmentDigest, requestDigest }, now(), keep,
      { mint: buy.mint });
    } catch (error: unknown) {
      return refuse(error instanceof PrivateSpendLedgerError && LEDGER_REFUSALS.includes(error.code) ? error.code : "state_unavailable");
    }
    const release = (reason: string, stage: "local" | "server" | "preflight", code: string): PrivateExecutionBuildOutcome => {
      try { options.ledger.release(agentId, buy.reservationId, reason, now()); return refuse(code, stage, "released"); }
      catch { return refuse(code, stage, "retained"); }
    };
    const seen: { signed: boolean } = { signed: false };
    let response: RunnerExecutionResponse;
    try {
      const client = new RunnerExecutionBuildClient({ frontendOrigin: lease.frontendOrigin, agentId: lease.agentId, bindingDigest: lease.bindingDigest,
        runnerPublicKey: lease.runnerPublicKey, instanceId: lease.instanceId, apiBaseUrl: `${lease.frontendOrigin}/api`, timeoutMs: 20_000,
        ...(options.fetchFn ? { fetchFn: options.fetchFn } : {}),
        signer: (nonce, expected) => {
          const live = options.readLease(agentId);
          if (signal?.aborted || !live || identity(live) !== pinned || !(live.remainingMs > 0)) throw new Error("lease changed");
          // Only exactly this ad-hoc buy is ever proven (its own request digest, the ad-hoc variant).
          if (expected.request.direction !== "buy" || !isRunnerAdhocRequest(expected.request) || runnerExecutionRequestDigest(expected.request) !== requestDigest) {
            throw new Error("intent mismatch");
          }
          const proof = signRunnerExecutionProof({ directory: options.directory, localProfileId: options.localProfileId, agentId },
            { instanceId: lease.instanceId, epoch: expected.epoch, request: expected.request, nonce });
          seen.signed = true;
          return proof;
        } });
      response = await client.build(request, lease.epoch, signal);
    } catch {
      if (!seen.signed) return release("build_not_sent", "local", "build_unavailable");
      let reservation: "released" | "retained" = "retained";
      try { options.ledger.release(agentId, buy.reservationId, "build_outcome_unknown", now()); reservation = "released"; } catch { /* Retained. */ }
      unlock();
      return Object.freeze({ outcome: "unknown" as const, reservationId: buy.reservationId, reservation });
    }
    if (response.outcome === "refused") return release(`server:${response.reasonCode}`.slice(0, 96), "server", response.reasonCode);
    const build = response.build;
    if (build.walletBindingId !== bound.walletBindingId) return release("build_binding_mismatch", "server", "build_binding_mismatch");
    const after = walletRead();
    const leaseAfter = options.readLease(agentId);
    if (typeof after === "string" || after.address !== wallet.address) return release("wallet_changed", "local", typeof after === "string" ? after : "wallet_locked");
    if (!leaseAfter || identity(leaseAfter) !== pinned) return release("lease_changed", "local", "lease_unavailable");
    const armedAfter = gate();
    if (armedAfter) return release(`gate:${armedAfter}`, "local", armedAfter);
    const ownAfter = own();
    if (ownAfter) return release(`adhoc:${ownAfter}`.slice(0, 96), "local", ownAfter);
    const verdict = await preparePrivateSolanaSwapSignature(options.rpc, { agentId, wallet: wallet.address, plan, assessment,
      build: { unsignedMessageB64: build.unsignedMessageB64, messageSha256: build.messageSha256, lastValidBlockHeight: build.lastValidBlockHeight,
        expected: structuredClone(build.expected) }, maxPriorityFeeLamports: PRIVATE_EXECUTION_MAX_PRIORITY_FEE_LAMPORTS }, signal, now, options.capabilities);
    if (!verdict.ok) return release(`preflight:${verdict.reason}`.replace(/[^a-z0-9_:]/g, "_").slice(0, 96), "preflight", verdict.reason);
    const hold: PrivateExecutionHold = Object.freeze({ walletAddress: wallet.address, release: unlock,
      assertHeld: (): void => { if (!held) throw new RunnerLockError("unsafe_lock"); lock.assertValid(); } });
    const result = Object.freeze({ outcome: "validated" as const, reservationId: buy.reservationId, message: verdict.message, swap: verdict.swap,
      expiresAtMs: verdict.expiresAtMs, build: Object.freeze({ walletBindingId: build.walletBindingId, unsignedMessageB64: build.unsignedMessageB64,
        messageSha256: build.messageSha256, lastValidBlockHeight: build.lastValidBlockHeight, buildDigest: build.buildDigest, expiresAt: build.expiresAt }),
      assessmentDigest: assessment.assessmentDigest, hold, runtimeVersion: buy.runtimeVersion, ruleRevisionId: buy.ruleRevisionId });
    transferred = true;
    return result;
  } finally { if (!transferred) unlock(); }
}
