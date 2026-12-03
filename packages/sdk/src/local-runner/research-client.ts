import { AgentSdkError } from "../errors/agent-sdk-error";
import { redactSecretLikeText } from "../utils/redaction";
import type { RunnerRuntimeTarget } from "./runtime-client";
import { base64, cancelledFor, CLOCK_SKEW_MS, exactWith, invalidFor, matches, pinTarget, positive, proofHttpClient, proofNonceMessage,
  sha256, signWithin, solanaAddress, targetPart, TARGET_KEYS, timestampWith, validateProofNonce, waitFor, type ExactFn } from "./runner-proof-transport";

export type RunnerResearchTarget = RunnerRuntimeTarget;
export type RunnerResearchChain = "solana" | "base";
export type RunnerResearchSignal = "launches" | "trending" | "social" | "liquidity";
/** Closed public-market requests. Private prompts, rules and URLs are not inputs.
 * includeTokenFacts (candidate_report only) asks for structured token facts. Only `true` is canonical: `false` or an absent
 * key is dropped from the digest and the wire, so flagless requests keep their digest and old backends never see the key.
 * A present key must be a boolean; an explicit `undefined` is rejected like any other non-boolean. */
export type RunnerResearchRequest =
  | { kind: "market_brief"; chain: RunnerResearchChain; limit: number; timeWindowMinutes: number; signals: readonly RunnerResearchSignal[] }
  | { kind: "candidate_report"; chain: RunnerResearchChain; assetId: string; includeX: boolean; includeOnchain: boolean; includeTokenFacts?: boolean }
  | { kind: "risk_report"; chain: RunnerResearchChain; assetId: string };
export type RunnerResearchExpectedTarget = RunnerResearchTarget & { epoch: number; request: RunnerResearchRequest };
export interface RunnerResearchNonce {
  version: 1; purpose: "balchemy.local-agent.research.query.v1"; audience: string; nonceId: string;
  agentId: string; bindingDigest: string; runnerPublicKey: string; instanceId: string; epoch: number;
  requestDigest: string; nonce: string; issuedAt: string; expiresAt: string;
}
export interface RunnerResearchFailureDetails {
  layer?: "transport" | "http_ingress" | "mcp_ingress" | "mcp_scope" | "research_budget" | "provider" | "policy" | "unknown";
  source?: string; retryable?: boolean; retryAfterSeconds?: number; degraded?: boolean; dataAvailable?: boolean;
}
export type RunnerResearchFailureStatus = "tool_not_found" | "policy_denied" | "scope_denied" | "quota_blocked"
  | "concurrency_rejected" | "timeout" | "tool_error" | "internal_error";
/** ok describes the tool call, not evidence usability or execution authority.
 * Source health, missing evidence and holds remain in the unchanged report text. */
export type RunnerResearchResult =
  | { text: string; ok: true; status: "ok" }
  | { text: string; ok: false; status: RunnerResearchFailureStatus;
      error: { code: string; message: string; details?: RunnerResearchFailureDetails } };
export interface RunnerResearchResponse {
  version: 1; requestDigest: string; agentId: string; bindingDigest: string; instanceId: string;
  epoch: number; completedAt: string; result: RunnerResearchResult;
}
/** Sign only runnerResearchNonceMessage after independently checking this context. */
export type RunnerResearchSigner = (nonce: Readonly<RunnerResearchNonce>, expected: RunnerResearchExpectedTarget) => string | Promise<string>;
export interface RunnerResearchClientConfig extends RunnerResearchTarget {
  apiBaseUrl: string; signer: RunnerResearchSigner; timeoutMs?: number; fetchFn?: typeof fetch;
}

const PATH = "/nest/local-agents/research";
const PURPOSE = "balchemy.local-agent.research.query.v1";
const REQUEST_PURPOSE = "balchemy.local-agent.research.request.v1";
const MAX_PAYLOAD_BYTES = 256 * 1024;
const SIGNALS = ["launches", "trending", "social", "liquidity"] as const;
const FAILURE_STATUSES = ["tool_not_found", "policy_denied", "scope_denied", "quota_blocked", "concurrency_rejected", "timeout", "tool_error", "internal_error"] as const;
const LAYERS = ["transport", "http_ingress", "mcp_ingress", "mcp_scope", "research_budget", "provider", "policy", "unknown"] as const;

const invalid: () => never = invalidFor("research");
const cancelled = cancelledFor("research");
const exact: ExactFn = exactWith(invalid);
const timestamp = timestampWith(invalid);
function request(value: unknown): RunnerResearchRequest {
  exact(value, ["kind"], ["chain", "limit", "timeWindowMinutes", "signals", "assetId", "includeX", "includeOnchain", "includeTokenFacts"]);
  if (value.chain !== "solana" && value.chain !== "base") invalid();
  const chain = value.chain;
  if (value.kind === "market_brief") {
    exact(value, ["kind", "chain", "limit", "timeWindowMinutes", "signals"]);
    if (!positive(value.limit) || value.limit > 20 || !positive(value.timeWindowMinutes) || value.timeWindowMinutes > 1440
      || !Array.isArray(value.signals) || Object.getPrototypeOf(value.signals) !== Array.prototype || value.signals.length > 4) invalid();
    const descriptors = Object.getOwnPropertyDescriptors(value.signals);
    if (Reflect.ownKeys(value.signals).length !== value.signals.length + 1
      || Object.values(descriptors).some((part) => !("value" in part))) invalid();
    const signals: RunnerResearchSignal[] = [];
    for (let index = 0; index < value.signals.length; index++) {
      const signal: unknown = descriptors[String(index)]?.value;
      if (!SIGNALS.includes(signal as RunnerResearchSignal) || signals.includes(signal as RunnerResearchSignal)) invalid();
      signals.push(signal as RunnerResearchSignal);
    }
    return Object.freeze({ kind: "market_brief", chain, limit: value.limit, timeWindowMinutes: value.timeWindowMinutes, signals: Object.freeze(signals) });
  }
  if (value.kind !== "candidate_report" && value.kind !== "risk_report") invalid();
  const candidate = value.kind === "candidate_report";
  exact(value, ["kind", "chain", "assetId", ...(candidate ? ["includeX", "includeOnchain"] : [])], candidate ? ["includeTokenFacts"] : []);
  if (typeof value.assetId !== "string" || (chain === "base" ? !/^0x[0-9a-f]{40}$/.test(value.assetId) : !solanaAddress(value.assetId))) invalid();
  if (value.kind === "risk_report") return Object.freeze({ kind: "risk_report", chain, assetId: value.assetId });
  if (typeof value.includeX !== "boolean" || typeof value.includeOnchain !== "boolean"
    || (Object.hasOwn(value, "includeTokenFacts") && typeof value.includeTokenFacts !== "boolean")) invalid();
  // Key order is canonical (digest bytes): kind, chain, assetId, includeX, includeOnchain, includeTokenFacts.
  return Object.freeze({ kind: "candidate_report", chain, assetId: value.assetId, includeX: value.includeX, includeOnchain: value.includeOnchain,
    ...(value.includeTokenFacts === true ? { includeTokenFacts: true } : {}) });
}
export function runnerResearchRequestDigest(value: RunnerResearchRequest): string {
  return sha256([REQUEST_PURPOSE, request(value)]);
}
function expected(value: RunnerResearchExpectedTarget): RunnerResearchExpectedTarget {
  exact(value, [...TARGET_KEYS, "epoch", "request"]);
  if (!positive(value.epoch)) invalid();
  return Object.freeze({ ...pinTarget(targetPart(value), invalid), epoch: value.epoch, request: request(value.request) });
}
export function validateRunnerResearchNonce(value: unknown, expectedTarget: RunnerResearchExpectedTarget, now = Date.now()): RunnerResearchNonce {
  const pinned = expected(expectedTarget);
  return validateProofNonce(value, pinned, PURPOSE, "research/query", runnerResearchRequestDigest(pinned.request), now, invalid);
}
export function runnerResearchNonceMessage(value: RunnerResearchNonce, expectedTarget: RunnerResearchExpectedTarget, now = Date.now()): string {
  return proofNonceMessage(validateRunnerResearchNonce(value, expectedTarget, now));
}
function failureDetails(value: unknown): RunnerResearchFailureDetails {
  exact(value, [], ["layer", "source", "retryable", "retryAfterSeconds", "degraded", "dataAvailable"]);
  if ((value.layer !== undefined && !LAYERS.includes(value.layer as typeof LAYERS[number]))
    || (value.source !== undefined && !matches(value.source, /^[a-zA-Z0-9_.-]{1,64}$/))
    || (value.retryAfterSeconds !== undefined && (typeof value.retryAfterSeconds !== "number" || !Number.isSafeInteger(value.retryAfterSeconds)
      || value.retryAfterSeconds < 0 || value.retryAfterSeconds > 86_400))) invalid();
  for (const key of ["retryable", "degraded", "dataAvailable"]) if (value[key] !== undefined && typeof value[key] !== "boolean") invalid();
  return Object.freeze({ ...value, ...(typeof value.source === "string" ? { source: redactSecretLikeText(value.source) } : {}) }) as RunnerResearchFailureDetails;
}
function result(value: unknown): RunnerResearchResult {
  exact(value, ["text", "ok", "status"], ["error"]);
  if (typeof value.text !== "string" || Buffer.byteLength(value.text, "utf8") > MAX_PAYLOAD_BYTES) invalid();
  if (value.ok === true) {
    exact(value, ["text", "ok", "status"]); if (value.status !== "ok") invalid();
    return Object.freeze({ text: value.text, ok: true, status: "ok" });
  }
  if (value.ok !== false || !FAILURE_STATUSES.includes(value.status as RunnerResearchFailureStatus)) invalid();
  exact(value.error, ["code", "message"], ["details"]);
  if (!matches(value.error.code, /^[A-Z0-9_:-]{1,96}$/) || typeof value.error.message !== "string" || value.error.message.length > 500) invalid();
  const error = Object.freeze({ code: value.error.code, message: redactSecretLikeText(value.error.message),
    ...(value.error.details !== undefined ? { details: failureDetails(value.error.details) } : {}) });
  return Object.freeze({ text: redactSecretLikeText(value.text), ok: false, status: value.status as RunnerResearchFailureStatus, error });
}
export function validateRunnerResearchResponse(value: unknown, expectedTarget: RunnerResearchExpectedTarget, now = Date.now()): RunnerResearchResponse {
  const pinned = expected(expectedTarget);
  exact(value, ["version", "requestDigest", "agentId", "bindingDigest", "instanceId", "epoch", "completedAt", "result"]);
  if (!Number.isFinite(now) || value.version !== 1 || value.requestDigest !== runnerResearchRequestDigest(pinned.request)
    || value.agentId !== pinned.agentId || value.bindingDigest !== pinned.bindingDigest || value.instanceId !== pinned.instanceId
    || value.epoch !== pinned.epoch || Math.abs(timestamp(value.completedAt) - now) > CLOCK_SKEW_MS) invalid();
  const response = Object.freeze({ ...value, result: result(value.result) }) as unknown as RunnerResearchResponse;
  if (Buffer.byteLength(JSON.stringify(response), "utf8") > MAX_PAYLOAD_BYTES) invalid();
  return response;
}
export class RunnerResearchClient {
  private readonly pinned: RunnerResearchTarget;
  private readonly signer: RunnerResearchSigner;
  private readonly timeoutMs: number;
  private readonly transport: typeof fetch;
  constructor(config: RunnerResearchClientConfig) {
    exact(config, [...TARGET_KEYS, "apiBaseUrl", "signer"], ["timeoutMs", "fetchFn"]);
    this.pinned = pinTarget(targetPart(config), invalid);
    if (config.apiBaseUrl !== `${this.pinned.frontendOrigin}/api` || typeof config.signer !== "function"
      || (config.fetchFn !== undefined && typeof config.fetchFn !== "function")
      || (config.timeoutMs !== undefined && (!positive(config.timeoutMs) || config.timeoutMs > 30_000))) invalid();
    this.signer = config.signer; this.timeoutMs = config.timeoutMs ?? 20_000; this.transport = config.fetchFn ?? fetch;
  }
  /** A single bounded attempt; the caller still enforces its current runner lease. */
  async query(input: RunnerResearchRequest, epoch: number, callerSignal?: AbortSignal): Promise<RunnerResearchResponse> {
    const operation = expected({ ...this.pinned, epoch, request: input });
    if (callerSignal !== undefined && !(callerSignal instanceof AbortSignal)) invalid();
    const scope = new AbortController(); const forward = () => scope.abort();
    callerSignal?.addEventListener("abort", forward, { once: true }); if (callerSignal?.aborted) scope.abort();
    const deadline = setTimeout(forward, this.timeoutMs);
    const http = proofHttpClient(this.pinned.frontendOrigin, this.timeoutMs, this.transport, scope.signal, MAX_PAYLOAD_BYTES, invalid, cancelled);
    try {
      const data = await waitFor(() => http.post<unknown>(`${PATH}/nonce`, { agentId: operation.agentId, bindingDigest: operation.bindingDigest,
        instanceId: operation.instanceId, epoch: operation.epoch, requestDigest: runnerResearchRequestDigest(operation.request) },
      { kind: "side_effecting", operation: "local-agent:research-nonce" }), scope.signal, cancelled);
      const nonce = validateRunnerResearchNonce(data, operation);
      const signature = await signWithin(() => this.signer(nonce, operation), nonce.expiresAt, scope.signal, invalid, cancelled);
      validateRunnerResearchNonce(nonce, operation); if (!base64(signature, 64)) invalid();
      const response = await waitFor(() => http.post<unknown>(`${PATH}/query`, { nonceId: nonce.nonceId, signature,
        epoch: operation.epoch, request: operation.request }, { kind: "side_effecting", operation: "local-agent:research-query" }), scope.signal, cancelled);
      return validateRunnerResearchResponse(response, operation);
    } catch (error: unknown) {
      if (scope.signal.aborted) throw cancelled();
      if (error instanceof AgentSdkError) throw error;
      return invalid();
    } finally { clearTimeout(deadline); callerSignal?.removeEventListener("abort", forward); scope.abort(); }
  }
}
