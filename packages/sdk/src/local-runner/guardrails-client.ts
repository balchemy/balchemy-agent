import { AgentSdkError } from "../errors/agent-sdk-error";
import type { RunnerRuntimeTarget } from "./runtime-client";
import { base58Decode, base58Encode, base64, cancelledFor, CLOCK_SKEW_MS, exactWith, HEX, invalidFor, matches, pinTarget, positive, proofHttpClient,
  proofNonceMessage, sha256, signWithin, solanaAddress, targetPart, TARGET_KEYS, timestampWith, UUID, validateProofNonce, waitFor,
  type ExactFn, type RunnerProofNonce } from "./runner-proof-transport";
import { RUNNER_OWNER_APPROVAL_TTL_MS } from "./owner-approval-message";
import { runnerGuardrailsFields, runnerGuardrailsFieldsTuple, runnerGuardrailsLocalCheckCode, type RunnerGuardrailsFields } from "./guardrails-message";

/**
 * A2 guardrails, runner side of the transport (plan A2 section 2.1, task T2): the runner-signed create and read of a `guardrails`
 * owner wallet approval (backend `nest/local-agents/approvals/guardrails`). Public API client only. The read returns the stored
 * message inputs and signature; the caller must re-derive the message from its OWN facts (`runnerGuardrailsApprovalMessage`),
 * verify the signature against its pinned paired wallet, and refuse a guardrails version at or below the one it already sealed,
 * before trusting an approval. This client never does that for it. Backend refusals go through HttpClient's canonical error
 * mapping, as for first_enable. A create 409 is `approval_stale` (the binding changed) or `approval_version_not_increasing` (newer
 * guardrails are signed); the backend's error filter flattens both to CONFLICT on the wire.
 */
export type RunnerGuardrailsTarget = RunnerRuntimeTarget;
/** Closed create request. The envelope `version` is 1; the signed guardrails version is `fields.version`. */
export interface RunnerGuardrailsRequest { version: 1; fields: RunnerGuardrailsFields }
/** Closed read request. challengeId null: the HIGHEST-version stored approval for this binding (the recovery read). */
export interface RunnerGuardrailsReadRequest { version: 1; walletBindingId: string; challengeId: string | null }
export type RunnerGuardrailsExpectedTarget = RunnerGuardrailsTarget & { epoch: number; request: RunnerGuardrailsRequest };
export type RunnerGuardrailsReadExpectedTarget = RunnerGuardrailsTarget & { epoch: number; request: RunnerGuardrailsReadRequest };
export const RUNNER_GUARDRAILS_ROUTE = "/nest/local-agents/approvals/guardrails";
export const RUNNER_GUARDRAILS_PURPOSE = "balchemy.local-agent.approval.guardrails.v1";
export const RUNNER_GUARDRAILS_READ_PURPOSE = "balchemy.local-agent.approval.guardrails-read.v1";
export type RunnerGuardrailsNonce = RunnerProofNonce<typeof RUNNER_GUARDRAILS_PURPOSE>;
export type RunnerGuardrailsReadNonce = RunnerProofNonce<typeof RUNNER_GUARDRAILS_READ_PURPOSE>;
interface RunnerEnvelope { version: 1; requestDigest: string; agentId: string; bindingDigest: string; instanceId: string; epoch: number }
/** Link: `<frontendOrigin>/hub/local-agents/<agentId>/approve/<challengeId>`; Hub shows the same check code. `checkCode` is validated
 * to equal the code recomputed from the runner's own request with this nonce and issuedAt; the CLI prints the LOCAL code
 * (`runnerGuardrailsChallengeCheckCode`). */
export interface RunnerGuardrailsChallenge extends RunnerEnvelope {
  challengeId: string; checkCode: string; nonce: string; issuedAt: string; expiresAt: string;
}
export interface RunnerGuardrailsEvidence {
  approvalId: string; nonce: string; issuedAt: string; expiresAt: string; approvedAt: string; walletChain: "solana" | "base";
  walletAddress: string; runnerPublicKey: string; actionFields: RunnerGuardrailsFields; signature: string;
}
/**
 * Transport-valid evidence whose owner signature has NOT been checked. The brand is type-only: nothing here proves an approval.
 * The runner must re-derive the message from its OWN facts (`runnerGuardrailsApprovalMessage`, with the chain id from its pinned
 * pairing record), verify the signature against its pinned paired wallet and check the version before it trusts or stores this.
 */
export type RunnerGuardrailsUnverifiedEvidence = Readonly<RunnerGuardrailsEvidence> & { readonly ownerSignature: "unverified" };
export type RunnerGuardrailsReadResponse = RunnerEnvelope & (
  | { state: "pending"; expiresAt: string; evidence: null }
  | { state: "approved"; expiresAt: null; evidence: RunnerGuardrailsUnverifiedEvidence }
  | { state: "none"; expiresAt: null; evidence: null });
/** Runner key: sign only the nonce message after independently checking this context. Base64, 64 bytes. */
export type RunnerGuardrailsSigner = (nonce: Readonly<RunnerGuardrailsNonce>, expected: RunnerGuardrailsExpectedTarget) => string | Promise<string>;
export type RunnerGuardrailsReadSigner = (nonce: Readonly<RunnerGuardrailsReadNonce>, expected: RunnerGuardrailsReadExpectedTarget) => string | Promise<string>;
export interface RunnerGuardrailsClientConfig extends RunnerGuardrailsTarget {
  apiBaseUrl: string; signer: RunnerGuardrailsSigner; readSigner: RunnerGuardrailsReadSigner; timeoutMs?: number; fetchFn?: typeof fetch;
}

const REQUEST_PURPOSE = "balchemy.local-agent.approval.guardrails-request.v1";
const READ_REQUEST_PURPOSE = "balchemy.local-agent.approval.guardrails-read-request.v1";
const AUDIENCE_ROUTE = "approvals/guardrails";
const READ_AUDIENCE_ROUTE = "approvals/guardrails/read";
const MAX_PAYLOAD_BYTES = 8 * 1024;
const invalid: () => never = invalidFor("guardrails approval");
const cancelled = cancelledFor("guardrails approval");
const exact: ExactFn = exactWith(invalid);
const timestamp = timestampWith(invalid);
const ENVELOPE_KEYS = ["version", "requestDigest", "agentId", "bindingDigest", "instanceId", "epoch"] as const;

function request(value: unknown): Readonly<RunnerGuardrailsRequest> {
  exact(value, ["version", "fields"]);
  if (value.version !== 1) invalid();
  return Object.freeze({ version: 1, fields: runnerGuardrailsFields(value.fields) });
}
function readRequest(value: unknown): Readonly<RunnerGuardrailsReadRequest> {
  exact(value, ["version", "walletBindingId", "challengeId"]);
  if (value.version !== 1 || !matches(value.walletBindingId, UUID) || (value.challengeId !== null && !matches(value.challengeId, UUID))) invalid();
  return Object.freeze({ version: 1, walletBindingId: value.walletBindingId as string, challengeId: value.challengeId as string | null });
}
/** sha256(JSON.stringify([REQUEST_PURPOSE, 1, localProfileId, tradingWalletAddress, walletBindingId, version, bankroll, maxTrade,
 * maxOpenExposure, maxOpenTrades, maxStopLossBps, daily])) with `["none"]` / `["lamports", n]` and `["none"]` / `["count", n]`. */
export function runnerGuardrailsRequestDigest(value: RunnerGuardrailsRequest): string {
  return sha256([REQUEST_PURPOSE, 1, ...runnerGuardrailsFieldsTuple(request(value).fields)]);
}
/** sha256(JSON.stringify([READ_REQUEST_PURPOSE, 1, walletBindingId, challengeId | null])). */
export function runnerGuardrailsReadRequestDigest(value: RunnerGuardrailsReadRequest): string {
  const r = readRequest(value);
  return sha256([READ_REQUEST_PURPOSE, 1, r.walletBindingId, r.challengeId]);
}
function expected(value: RunnerGuardrailsExpectedTarget): RunnerGuardrailsExpectedTarget {
  exact(value, [...TARGET_KEYS, "epoch", "request"]);
  if (!positive(value.epoch)) invalid();
  return Object.freeze({ ...pinTarget(targetPart(value), invalid), epoch: value.epoch, request: request(value.request) });
}
function expectedRead(value: RunnerGuardrailsReadExpectedTarget): RunnerGuardrailsReadExpectedTarget {
  exact(value, [...TARGET_KEYS, "epoch", "request"]);
  if (!positive(value.epoch)) invalid();
  return Object.freeze({ ...pinTarget(targetPart(value), invalid), epoch: value.epoch, request: readRequest(value.request) });
}

export function validateRunnerGuardrailsNonce(value: unknown, expectedTarget: RunnerGuardrailsExpectedTarget, now = Date.now()): RunnerGuardrailsNonce {
  const pinned = expected(expectedTarget);
  return validateProofNonce(value, pinned, RUNNER_GUARDRAILS_PURPOSE, AUDIENCE_ROUTE, runnerGuardrailsRequestDigest(pinned.request), now, invalid);
}
export function runnerGuardrailsNonceMessage(value: RunnerGuardrailsNonce, expectedTarget: RunnerGuardrailsExpectedTarget, now = Date.now()): string {
  return proofNonceMessage(validateRunnerGuardrailsNonce(value, expectedTarget, now));
}
export function validateRunnerGuardrailsReadNonce(value: unknown, expectedTarget: RunnerGuardrailsReadExpectedTarget, now = Date.now()): RunnerGuardrailsReadNonce {
  const pinned = expectedRead(expectedTarget);
  return validateProofNonce(value, pinned, RUNNER_GUARDRAILS_READ_PURPOSE, READ_AUDIENCE_ROUTE, runnerGuardrailsReadRequestDigest(pinned.request), now, invalid);
}
export function runnerGuardrailsReadNonceMessage(value: RunnerGuardrailsReadNonce, expectedTarget: RunnerGuardrailsReadExpectedTarget, now = Date.now()): string {
  return proofNonceMessage(validateRunnerGuardrailsReadNonce(value, expectedTarget, now));
}

function envelope(value: Record<string, unknown>, pinned: RunnerGuardrailsTarget & { epoch: number }, requestDigest: string): void {
  if (value.version !== 1 || value.requestDigest !== requestDigest || value.agentId !== pinned.agentId || value.bindingDigest !== pinned.bindingDigest
    || value.instanceId !== pinned.instanceId || value.epoch !== pinned.epoch) invalid();
}
function bounded<T>(value: T): T {
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > MAX_PAYLOAD_BYTES) invalid();
  return value;
}

export function validateRunnerGuardrailsChallenge(value: unknown, expectedTarget: RunnerGuardrailsExpectedTarget, now = Date.now()): Readonly<RunnerGuardrailsChallenge> {
  const pinned = expected(expectedTarget);
  exact(value, [...ENVELOPE_KEYS, "challengeId", "checkCode", "nonce", "issuedAt", "expiresAt"]);
  envelope(value, pinned, runnerGuardrailsRequestDigest(pinned.request));
  if (!Number.isFinite(now) || !matches(value.challengeId, UUID) || !matches(value.checkCode, /^[0-9A-F]{6}$/) || !matches(value.nonce, HEX)) invalid();
  const issued = timestamp(value.issuedAt); const expires = timestamp(value.expiresAt);
  // A fresh challenge: issued now (within clock skew) and alive for exactly the 10-minute TTL.
  if (expires - issued !== RUNNER_OWNER_APPROVAL_TTL_MS || issued > now + CLOCK_SKEW_MS || expires <= now - CLOCK_SKEW_MS
    || expires > now + RUNNER_OWNER_APPROVAL_TTL_MS + CLOCK_SKEW_MS) invalid();
  const challenge: RunnerGuardrailsChallenge = { version: 1, requestDigest: value.requestDigest as string, agentId: pinned.agentId,
    bindingDigest: pinned.bindingDigest, instanceId: pinned.instanceId, epoch: pinned.epoch, challengeId: value.challengeId as string,
    checkCode: value.checkCode as string, nonce: value.nonce as string, issuedAt: value.issuedAt as string, expiresAt: value.expiresAt as string };
  // The backend's code must be the one the runner derives from its OWN request: other limits under this challenge refuse here.
  if (runnerGuardrailsChallengeCheckCode(challenge, pinned) !== challenge.checkCode) invalid();
  return Object.freeze(bounded(challenge));
}
/**
 * The check code the CLI must print: recomputed from the runner's own pinned identity and request plus the challenge's nonce and
 * times (never the backend's `checkCode`, which `validateRunnerGuardrailsChallenge` already requires to equal this).
 */
export function runnerGuardrailsChallengeCheckCode(challenge: Pick<RunnerGuardrailsChallenge, "nonce" | "issuedAt" | "expiresAt">,
  expectedTarget: RunnerGuardrailsExpectedTarget): string {
  const pinned = expected(expectedTarget);
  return runnerGuardrailsLocalCheckCode({ agentId: pinned.agentId, bindingDigest: pinned.bindingDigest, runnerPublicKey: pinned.runnerPublicKey,
    nonce: challenge.nonce, issuedAt: challenge.issuedAt, expiresAt: challenge.expiresAt, fields: pinned.request.fields });
}

function evidence(value: unknown, pinned: RunnerGuardrailsReadExpectedTarget): RunnerGuardrailsUnverifiedEvidence {
  exact(value, ["approvalId", "nonce", "issuedAt", "expiresAt", "approvedAt", "walletChain", "walletAddress", "runnerPublicKey", "actionFields", "signature"]);
  const e = value;
  if (!matches(e.approvalId, UUID) || (pinned.request.challengeId !== null && e.approvalId !== pinned.request.challengeId) || !matches(e.nonce, HEX)
    || e.runnerPublicKey !== pinned.runnerPublicKey || typeof e.signature !== "string" || typeof e.walletAddress !== "string") invalid();
  const issued = timestamp(e.issuedAt); const expires = timestamp(e.expiresAt); const approved = timestamp(e.approvedAt);
  if (expires - issued !== RUNNER_OWNER_APPROVAL_TTL_MS || approved < issued || approved >= expires) invalid();
  if (e.walletChain === "solana") {
    const signature = base58Decode(e.signature as string);
    if (!solanaAddress(e.walletAddress) || signature === null || signature.length !== 64 || base58Encode(signature) !== e.signature) invalid();
  } else if (e.walletChain === "base") {
    if (!matches(e.walletAddress, /^0x[0-9a-f]{40}$/) || !matches(e.signature, /^0x[0-9a-fA-F]{130}$/)) invalid();
  } else invalid();
  const actionFields = runnerGuardrailsFields(e.actionFields);
  if (actionFields.walletBindingId !== pinned.request.walletBindingId) invalid();
  return Object.freeze({ approvalId: e.approvalId as string, nonce: e.nonce as string, issuedAt: e.issuedAt as string, expiresAt: e.expiresAt as string,
    approvedAt: e.approvedAt as string, walletChain: e.walletChain as "solana" | "base", walletAddress: e.walletAddress as string, runnerPublicKey: pinned.runnerPublicKey,
    actionFields, signature: e.signature as string }) as RunnerGuardrailsUnverifiedEvidence;
}
/** Closed validation of the read answer. An approved answer is transport-valid only (`RunnerGuardrailsUnverifiedEvidence`): verify it
 * against your own facts, and its version against your sealed one, before use. */
export function validateRunnerGuardrailsReadResponse(value: unknown, expectedTarget: RunnerGuardrailsReadExpectedTarget, now = Date.now()): Readonly<RunnerGuardrailsReadResponse> {
  const pinned = expectedRead(expectedTarget);
  exact(value, [...ENVELOPE_KEYS, "state", "expiresAt", "evidence"]);
  envelope(value, pinned, runnerGuardrailsReadRequestDigest(pinned.request));
  if (!Number.isFinite(now)) invalid();
  const head = { version: 1 as const, requestDigest: value.requestDigest as string, agentId: pinned.agentId, bindingDigest: pinned.bindingDigest,
    instanceId: pinned.instanceId, epoch: pinned.epoch };
  if (value.state === "pending") {
    // Only a named challenge can be pending; it is still open now.
    if (pinned.request.challengeId === null || value.evidence !== null) invalid();
    const expires = timestamp(value.expiresAt);
    if (expires <= now - CLOCK_SKEW_MS || expires > now + RUNNER_OWNER_APPROVAL_TTL_MS + CLOCK_SKEW_MS) invalid();
    return Object.freeze(bounded<RunnerGuardrailsReadResponse>({ ...head, state: "pending", expiresAt: value.expiresAt as string, evidence: null }));
  }
  if (value.expiresAt !== null) invalid();
  if (value.state === "none") {
    if (value.evidence !== null) invalid();
    return Object.freeze(bounded<RunnerGuardrailsReadResponse>({ ...head, state: "none", expiresAt: null, evidence: null }));
  }
  if (value.state !== "approved") invalid();
  const record = evidence(value.evidence, pinned);
  if (timestamp(record.approvedAt) > now + CLOCK_SKEW_MS) invalid();
  return Object.freeze(bounded<RunnerGuardrailsReadResponse>({ ...head, state: "approved", expiresAt: null, evidence: record }));
}

export class RunnerGuardrailsClient {
  private readonly pinned: RunnerGuardrailsTarget;
  private readonly signer: RunnerGuardrailsSigner;
  private readonly readSigner: RunnerGuardrailsReadSigner;
  private readonly timeoutMs: number;
  private readonly transport: typeof fetch;
  constructor(config: RunnerGuardrailsClientConfig) {
    exact(config, [...TARGET_KEYS, "apiBaseUrl", "signer", "readSigner"], ["timeoutMs", "fetchFn"]);
    this.pinned = pinTarget(targetPart(config), invalid);
    if (config.apiBaseUrl !== `${this.pinned.frontendOrigin}/api` || typeof config.signer !== "function" || typeof config.readSigner !== "function"
      || (config.fetchFn !== undefined && typeof config.fetchFn !== "function")
      || (config.timeoutMs !== undefined && (!positive(config.timeoutMs) || config.timeoutMs > 30_000))) invalid();
    this.signer = config.signer; this.readSigner = config.readSigner; this.timeoutMs = config.timeoutMs ?? 20_000;
    this.transport = config.fetchFn ?? fetch;
  }

  /** One bounded attempt to open a guardrails challenge for the runner's ACTIVE trading-wallet binding and requested limits.
   * The caller still enforces its current runner lease and its own version rule. */
  async requestGuardrails(input: RunnerGuardrailsRequest, epoch: number, callerSignal?: AbortSignal): Promise<Readonly<RunnerGuardrailsChallenge>> {
    const operation = expected({ ...this.pinned, epoch, request: input });
    return this.run(callerSignal, async (http, scope) => {
      const data = await waitFor(() => http.post<unknown>(`${RUNNER_GUARDRAILS_ROUTE}/nonce`, { agentId: operation.agentId, bindingDigest: operation.bindingDigest,
        instanceId: operation.instanceId, epoch: operation.epoch, requestDigest: runnerGuardrailsRequestDigest(operation.request) },
      { kind: "side_effecting", operation: "local-agent:guardrails-nonce" }), scope, cancelled);
      const nonce = validateRunnerGuardrailsNonce(data, operation);
      const signature = await signWithin(() => this.signer(nonce, operation), nonce.expiresAt, scope, invalid, cancelled);
      validateRunnerGuardrailsNonce(nonce, operation); if (!base64(signature, 64)) invalid();
      const response = await waitFor(() => http.post<unknown>(RUNNER_GUARDRAILS_ROUTE, { nonceId: nonce.nonceId, signature, epoch: operation.epoch,
        request: operation.request }, { kind: "side_effecting", operation: "local-agent:guardrails-create" }), scope, cancelled);
      return validateRunnerGuardrailsChallenge(response, operation);
    });
  }

  /** One bounded, read-only attempt: pending, approved (transport-valid, UNVERIFIED evidence) or none. */
  async readGuardrails(input: RunnerGuardrailsReadRequest, epoch: number, callerSignal?: AbortSignal): Promise<Readonly<RunnerGuardrailsReadResponse>> {
    const operation = expectedRead({ ...this.pinned, epoch, request: input });
    return this.run(callerSignal, async (http, scope) => {
      const data = await waitFor(() => http.post<unknown>(`${RUNNER_GUARDRAILS_ROUTE}/read/nonce`, { agentId: operation.agentId, bindingDigest: operation.bindingDigest,
        instanceId: operation.instanceId, epoch: operation.epoch, requestDigest: runnerGuardrailsReadRequestDigest(operation.request) },
      { kind: "side_effecting", operation: "local-agent:guardrails-read-nonce" }), scope, cancelled);
      const nonce = validateRunnerGuardrailsReadNonce(data, operation);
      const signature = await signWithin(() => this.readSigner(nonce, operation), nonce.expiresAt, scope, invalid, cancelled);
      validateRunnerGuardrailsReadNonce(nonce, operation); if (!base64(signature, 64)) invalid();
      const response = await waitFor(() => http.post<unknown>(`${RUNNER_GUARDRAILS_ROUTE}/read`, { nonceId: nonce.nonceId, signature, epoch: operation.epoch,
        request: operation.request }, { kind: "side_effecting", operation: "local-agent:guardrails-read" }), scope, cancelled);
      return validateRunnerGuardrailsReadResponse(response, operation);
    });
  }

  private async run<T>(callerSignal: AbortSignal | undefined, body: (http: ReturnType<typeof proofHttpClient>, scope: AbortSignal) => Promise<T>): Promise<T> {
    if (callerSignal !== undefined && !(callerSignal instanceof AbortSignal)) invalid();
    const scope = new AbortController(); const forward = () => scope.abort();
    callerSignal?.addEventListener("abort", forward, { once: true }); if (callerSignal?.aborted) scope.abort();
    const deadline = setTimeout(forward, this.timeoutMs);
    const http = proofHttpClient(this.pinned.frontendOrigin, this.timeoutMs, this.transport, scope.signal, MAX_PAYLOAD_BYTES, invalid, cancelled);
    try { return await body(http, scope.signal); }
    catch (error: unknown) {
      if (scope.signal.aborted) throw cancelled();
      if (error instanceof AgentSdkError) throw error;
      return invalid();
    } finally { clearTimeout(deadline); callerSignal?.removeEventListener("abort", forward); scope.abort(); }
  }
}
