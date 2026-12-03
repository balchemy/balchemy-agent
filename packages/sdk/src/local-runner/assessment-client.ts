import { AgentSdkError } from "../errors/agent-sdk-error";
import type { RunnerRuntimeTarget } from "./runtime-client";
import { base64, cancelledFor, CLOCK_SKEW_MS, exactWith, HEX, integerTextWith, invalidFor, matches, pinTarget, positive, proofHttpClient,
  proofNonceMessage, sha256, signWithin, solanaAddress, targetPart, TARGET_KEYS, timestampWith, validateProofNonce, waitFor, WSOL,
  type ExactFn } from "./runner-proof-transport";

export type RunnerAssessmentTarget = RunnerRuntimeTarget;
/** Fixed public read request; no private rules, wallet or client-selected fees. */
export interface RunnerAssessmentRequest {
  version: 1; chain: "solana"; inputMint: string; outputMint: string;
  grossInputLamports: string; slippageBps: number; planDigest: string;
}
export type RunnerAssessmentExpectedTarget = RunnerAssessmentTarget & { epoch: number; request: RunnerAssessmentRequest };
export interface RunnerAssessmentNonce {
  version: 1; purpose: "balchemy.local-agent.assessment.query.v1"; audience: string; nonceId: string;
  agentId: string; bindingDigest: string; runnerPublicKey: string; instanceId: string; epoch: number;
  requestDigest: string; nonce: string; issuedAt: string; expiresAt: string;
}
export interface RunnerAssessmentFee {
  source: "backend_global_fee_config"; rateBps: number; recipient: string;
  grossInputLamports: string; feeLamports: string; netInputLamports: string; policyDigest: string;
}
export interface RunnerAssessmentQuote {
  inputMint: string; outputMint: string; inAmount: string; outAmount: string;
  minOut: string; slippageBps: number; contextSlot: string; observedAtMs: string;
}
export interface RunnerAssessmentPretrade {
  verdict: "allow" | "require_approval" | "block"; reasons: readonly string[];
  rugcheckStatus: "available" | "unavailable"; rugcheckObservedAtMs: string;
  mintStatus: "available" | "unavailable"; mintObservedAtMs: string; mintContextSlot: string;
}
/** Complete describes read evidence only. Every result remains non-executing. */
export interface RunnerSolanaAssessment {
  version: 1; requestDigest: string; planDigest: string; inputMint: string; outputMint: string;
  grossInputLamports: string; slippageBps: number; startedAtMs: string; completedAtMs: string; expiresAtMs: string;
  status: "complete" | "unavailable"; reasonCode: string; fee: Readonly<RunnerAssessmentFee>;
  quote?: Readonly<RunnerAssessmentQuote>; pretrade?: Readonly<RunnerAssessmentPretrade>;
  executionAvailable: false; assessmentDigest: string;
}
export interface RunnerAssessmentResponse {
  version: 1; requestDigest: string; agentId: string; bindingDigest: string; instanceId: string;
  epoch: number; completedAt: string; assessment: Readonly<RunnerSolanaAssessment>;
}
/** Sign only runnerAssessmentNonceMessage after independently checking this context. */
export type RunnerAssessmentSigner = (nonce: Readonly<RunnerAssessmentNonce>, expected: RunnerAssessmentExpectedTarget) => string | Promise<string>;
export interface RunnerAssessmentClientConfig extends RunnerAssessmentTarget {
  apiBaseUrl: string; signer: RunnerAssessmentSigner; timeoutMs?: number; fetchFn?: typeof fetch;
}

const PATH = "/nest/local-agents/assessment";
const PURPOSE = "balchemy.local-agent.assessment.query.v1";
const REQUEST_PURPOSE = "balchemy.local-agent.assessment.request.v1";
const MAX_PAYLOAD_BYTES = 16 * 1024;
const PRETRADE_REASONS = ["signal_unavailable:rugcheck", "signal_unavailable:helius", "rugcheck_risks_present",
  "mint_authority_present", "freeze_authority_present", "high_risk_combined"] as const;

const invalid: () => never = invalidFor("assessment");
const cancelled = cancelledFor("assessment");
const exact: ExactFn = exactWith(invalid);
const timestamp = timestampWith(invalid);
const integerText = integerTextWith(invalid);
function request(value: unknown): Readonly<RunnerAssessmentRequest> {
  exact(value, ["version", "chain", "inputMint", "outputMint", "grossInputLamports", "slippageBps", "planDigest"]);
  if (value.version !== 1 || value.chain !== "solana" || value.inputMint !== WSOL
    || typeof value.outputMint !== "string" || !solanaAddress(value.outputMint) || value.outputMint === WSOL
    || !positive(value.slippageBps) || value.slippageBps > 5000 || !matches(value.planDigest, HEX)) invalid();
  integerText(value.grossInputLamports, 1n);
  return Object.freeze({ version: 1, chain: "solana", inputMint: WSOL, outputMint: value.outputMint,
    grossInputLamports: value.grossInputLamports as string, slippageBps: value.slippageBps, planDigest: value.planDigest });
}
export function runnerAssessmentRequestDigest(value: RunnerAssessmentRequest): string {
  return sha256([REQUEST_PURPOSE, request(value)]);
}
function expected(value: RunnerAssessmentExpectedTarget): RunnerAssessmentExpectedTarget {
  exact(value, [...TARGET_KEYS, "epoch", "request"]);
  if (!positive(value.epoch)) invalid();
  return Object.freeze({ ...pinTarget(targetPart(value), invalid), epoch: value.epoch, request: request(value.request) });
}
export function validateRunnerAssessmentNonce(value: unknown, expectedTarget: RunnerAssessmentExpectedTarget, now = Date.now()): RunnerAssessmentNonce {
  const pinned = expected(expectedTarget);
  return validateProofNonce(value, pinned, PURPOSE, "assessment/query", runnerAssessmentRequestDigest(pinned.request), now, invalid);
}
export function runnerAssessmentNonceMessage(value: RunnerAssessmentNonce, expectedTarget: RunnerAssessmentExpectedTarget, now = Date.now()): string {
  return proofNonceMessage(validateRunnerAssessmentNonce(value, expectedTarget, now));
}
function observed(value: unknown, start: bigint, end: bigint): void {
  const time = integerText(value, 1n); if (time < start || time > end) invalid();
}
function fee(value: unknown, pinned: RunnerAssessmentRequest): Readonly<RunnerAssessmentFee> {
  exact(value, ["source", "rateBps", "recipient", "grossInputLamports", "feeLamports", "netInputLamports", "policyDigest"]);
  if (value.source !== "backend_global_fee_config" || typeof value.rateBps !== "number" || !Number.isInteger(value.rateBps)
    || value.rateBps < 0 || value.rateBps > 10000 || typeof value.recipient !== "string"
    || (value.rateBps === 0 ? value.recipient !== "" : !solanaAddress(value.recipient))
    || value.grossInputLamports !== pinned.grossInputLamports
    || value.policyDigest !== sha256(["balchemy.solana-fee-policy.v1", value.source, value.rateBps, value.recipient])) invalid();
  const gross = integerText(value.grossInputLamports, 1n), cost = integerText(value.feeLamports), net = integerText(value.netInputLamports, 1n);
  if (cost !== gross * BigInt(value.rateBps) / 10000n || cost + net !== gross) invalid();
  return Object.freeze({ ...value }) as unknown as Readonly<RunnerAssessmentFee>;
}
function quote(value: unknown, pinned: RunnerAssessmentRequest, cost: RunnerAssessmentFee, start: bigint, end: bigint): Readonly<RunnerAssessmentQuote> {
  exact(value, ["inputMint", "outputMint", "inAmount", "outAmount", "minOut", "slippageBps", "contextSlot", "observedAtMs"]);
  if (value.inputMint !== pinned.inputMint || value.outputMint !== pinned.outputMint
    || value.inAmount !== cost.netInputLamports || value.slippageBps !== pinned.slippageBps) invalid();
  const out = integerText(value.outAmount, 1n), minimum = integerText(value.minOut, 1n);
  if (minimum !== out * BigInt(10000 - pinned.slippageBps) / 10000n) invalid();
  integerText(value.contextSlot, 1n); observed(value.observedAtMs, start, end);
  return Object.freeze({ ...value }) as unknown as Readonly<RunnerAssessmentQuote>;
}
function pretrade(value: unknown, start: bigint, end: bigint): Readonly<RunnerAssessmentPretrade> {
  exact(value, ["verdict", "reasons", "rugcheckStatus", "rugcheckObservedAtMs", "mintStatus", "mintObservedAtMs", "mintContextSlot"]);
  if (!Array.isArray(value.reasons) || Object.getPrototypeOf(value.reasons) !== Array.prototype || value.reasons.length > PRETRADE_REASONS.length) invalid();
  const descriptors = Object.getOwnPropertyDescriptors(value.reasons);
  if (Reflect.ownKeys(value.reasons).length !== value.reasons.length + 1
    || Object.values(descriptors).some((part) => !("value" in part))) invalid();
  const reasons: string[] = [];
  for (let i = 0; i < value.reasons.length; i++) {
    const reason: unknown = descriptors[String(i)]?.value;
    if (typeof reason !== "string" || !PRETRADE_REASONS.includes(reason as typeof PRETRADE_REASONS[number]) || reasons.includes(reason)) invalid();
    reasons.push(reason);
  }
  if (reasons.some((reason, index) => index > 0
    && PRETRADE_REASONS.indexOf(reason as typeof PRETRADE_REASONS[number])
      <= PRETRADE_REASONS.indexOf(reasons[index - 1] as typeof PRETRADE_REASONS[number]))) invalid();
  const rugMissing = reasons.includes("signal_unavailable:rugcheck"), mintMissing = reasons.includes("signal_unavailable:helius");
  const rugRisk = reasons.includes("rugcheck_risks_present"), mintRisk = reasons.includes("mint_authority_present"), freeze = reasons.includes("freeze_authority_present");
  if (value.rugcheckStatus !== (rugMissing ? "unavailable" : "available") || value.mintStatus !== (mintMissing ? "unavailable" : "available")
    || (rugMissing && rugRisk) || (mintMissing && (mintRisk || freeze))
    || reasons.includes("high_risk_combined") !== (rugRisk && mintRisk)
    || value.verdict !== (rugRisk && mintRisk ? "block" : reasons.length > 0 ? "require_approval" : "allow")) invalid();
  observed(value.rugcheckObservedAtMs, start, end); observed(value.mintObservedAtMs, start, end);
  if (mintMissing) { if (value.mintContextSlot !== "") invalid(); } else integerText(value.mintContextSlot, 1n);
  return Object.freeze({ ...value, reasons: Object.freeze(reasons) }) as unknown as Readonly<RunnerAssessmentPretrade>;
}
function assessment(value: unknown, pinned: RunnerAssessmentExpectedTarget, now: number): Readonly<RunnerSolanaAssessment> {
  exact(value, ["version", "requestDigest", "planDigest", "inputMint", "outputMint", "grossInputLamports", "slippageBps",
    "startedAtMs", "completedAtMs", "expiresAtMs", "status", "reasonCode", "fee", "executionAvailable", "assessmentDigest"], ["quote", "pretrade"]);
  if (value.version !== 1 || value.requestDigest !== runnerAssessmentRequestDigest(pinned.request)
    || value.planDigest !== pinned.request.planDigest || value.inputMint !== pinned.request.inputMint
    || value.outputMint !== pinned.request.outputMint || value.grossInputLamports !== pinned.request.grossInputLamports
    || value.slippageBps !== pinned.request.slippageBps || value.executionAvailable !== false || !matches(value.assessmentDigest, HEX)) invalid();
  const start = integerText(value.startedAtMs, 1n), end = integerText(value.completedAtMs, 1n), expiry = integerText(value.expiresAtMs, 1n);
  if (!Number.isSafeInteger(now) || now < 0 || end < start || expiry !== start + 15000n || end >= expiry
    || end > BigInt(now + CLOCK_SKEW_MS) || BigInt(now) >= expiry) invalid();
  const cost = fee(value.fee, pinned.request);
  const route = value.quote === undefined ? undefined : quote(value.quote, pinned.request, cost, start, end);
  const safety = value.pretrade === undefined ? undefined : pretrade(value.pretrade, start, end);
  const complete = route !== undefined && safety?.rugcheckStatus === "available" && safety.mintStatus === "available";
  if (value.status === "complete") {
    if (!complete || value.reasonCode !== "" || end - start > 12000n) invalid();
  } else if (value.status === "unavailable") {
    if (value.reasonCode === "deadline_exceeded") {
      if (route !== undefined || safety !== undefined || end - start < 12000n) invalid();
    } else if (value.reasonCode === "quote_unavailable") {
      if (route !== undefined || end - start > 12000n) invalid();
    } else if (value.reasonCode === "pretrade_unavailable") {
      if (route === undefined || complete || end - start > 12000n) invalid();
    } else invalid();
  } else invalid();
  const computed = sha256(["balchemy.solana-assessment.v1", value.requestDigest, value.planDigest, value.inputMint,
    value.outputMint, value.grossInputLamports, value.slippageBps, value.startedAtMs, value.completedAtMs,
    value.expiresAtMs, value.status, value.reasonCode,
    [cost.source, cost.rateBps, cost.recipient, cost.grossInputLamports, cost.feeLamports, cost.netInputLamports, cost.policyDigest],
    route ? [route.inputMint, route.outputMint, route.inAmount, route.outAmount, route.minOut, route.slippageBps, route.contextSlot, route.observedAtMs] : null,
    safety ? [safety.verdict, safety.reasons, safety.rugcheckStatus, safety.rugcheckObservedAtMs, safety.mintStatus, safety.mintObservedAtMs, safety.mintContextSlot] : null, false]);
  if (value.assessmentDigest !== computed) invalid();
  return Object.freeze({ ...value, fee: cost, ...(route ? { quote: route } : {}), ...(safety ? { pretrade: safety } : {}) }) as unknown as Readonly<RunnerSolanaAssessment>;
}
export function validateRunnerAssessmentResponse(value: unknown, expectedTarget: RunnerAssessmentExpectedTarget, now = Date.now()): RunnerAssessmentResponse {
  const pinned = expected(expectedTarget);
  exact(value, ["version", "requestDigest", "agentId", "bindingDigest", "instanceId", "epoch", "completedAt", "assessment"]);
  if (!Number.isFinite(now) || value.version !== 1 || value.requestDigest !== runnerAssessmentRequestDigest(pinned.request)
    || value.agentId !== pinned.agentId || value.bindingDigest !== pinned.bindingDigest || value.instanceId !== pinned.instanceId
    || value.epoch !== pinned.epoch || Math.abs(timestamp(value.completedAt) - now) > CLOCK_SKEW_MS) invalid();
  const result = Object.freeze({ ...value, assessment: assessment(value.assessment, pinned, now) }) as unknown as RunnerAssessmentResponse;
  if (integerText(result.assessment.completedAtMs) > BigInt(timestamp(result.completedAt))
    || BigInt(timestamp(result.completedAt)) >= integerText(result.assessment.expiresAtMs)
    || Buffer.byteLength(JSON.stringify(result), "utf8") > MAX_PAYLOAD_BYTES) invalid();
  return result;
}
export class RunnerAssessmentClient {
  private readonly pinned: RunnerAssessmentTarget;
  private readonly signer: RunnerAssessmentSigner;
  private readonly timeoutMs: number;
  private readonly transport: typeof fetch;
  constructor(config: RunnerAssessmentClientConfig) {
    exact(config, [...TARGET_KEYS, "apiBaseUrl", "signer"], ["timeoutMs", "fetchFn"]);
    this.pinned = pinTarget(targetPart(config), invalid);
    if (config.apiBaseUrl !== `${this.pinned.frontendOrigin}/api` || typeof config.signer !== "function"
      || (config.fetchFn !== undefined && typeof config.fetchFn !== "function")
      || (config.timeoutMs !== undefined && (!positive(config.timeoutMs) || config.timeoutMs > 30_000))) invalid();
    this.signer = config.signer; this.timeoutMs = config.timeoutMs ?? 20_000; this.transport = config.fetchFn ?? fetch;
  }
  /** A single bounded attempt; the caller still enforces its current runner lease. */
  async query(input: RunnerAssessmentRequest, epoch: number, callerSignal?: AbortSignal): Promise<RunnerAssessmentResponse> {
    const operation = expected({ ...this.pinned, epoch, request: input });
    if (callerSignal !== undefined && !(callerSignal instanceof AbortSignal)) invalid();
    const scope = new AbortController(); const forward = () => scope.abort();
    callerSignal?.addEventListener("abort", forward, { once: true }); if (callerSignal?.aborted) scope.abort();
    const deadline = setTimeout(forward, this.timeoutMs);
    const http = proofHttpClient(this.pinned.frontendOrigin, this.timeoutMs, this.transport, scope.signal, MAX_PAYLOAD_BYTES, invalid, cancelled);
    try {
      const data = await waitFor(() => http.post<unknown>(`${PATH}/nonce`, { agentId: operation.agentId, bindingDigest: operation.bindingDigest,
        instanceId: operation.instanceId, epoch: operation.epoch, requestDigest: runnerAssessmentRequestDigest(operation.request) },
      { kind: "side_effecting", operation: "local-agent:assessment-nonce" }), scope.signal, cancelled);
      const nonce = validateRunnerAssessmentNonce(data, operation);
      const signature = await signWithin(() => this.signer(nonce, operation), nonce.expiresAt, scope.signal, invalid, cancelled);
      validateRunnerAssessmentNonce(nonce, operation); if (!base64(signature, 64)) invalid();
      const response = await waitFor(() => http.post<unknown>(`${PATH}/query`, { nonceId: nonce.nonceId, signature,
        epoch: operation.epoch, request: operation.request }, { kind: "side_effecting", operation: "local-agent:assessment-query" }), scope.signal, cancelled);
      return validateRunnerAssessmentResponse(response, operation);
    } catch (error: unknown) {
      if (scope.signal.aborted) throw cancelled();
      if (error instanceof AgentSdkError) throw error;
      return invalid();
    } finally { clearTimeout(deadline); callerSignal?.removeEventListener("abort", forward); scope.abort(); }
  }
}
