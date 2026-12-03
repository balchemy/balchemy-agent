import { AgentSdkError } from "../errors/agent-sdk-error";
import type { RunnerRuntimeTarget } from "./runtime-client";
import { base64, cancelledFor, CLOCK_SKEW_MS, exactWith, HEX, invalidFor, matches, pinTarget, positive, proofHttpClient, proofNonceMessage,
  sha256, signWithin, solanaAddress, targetPart, TARGET_KEYS, timestampWith, UUID, validateProofNonce, waitFor, type ExactFn } from "./runner-proof-transport";

export type RunnerSignalsTarget = RunnerRuntimeTarget;
/** Poll returns data only. ACK is a separate explicit call after local durable commit. */
export type RunnerSignalsRequest = { kind: "poll" } | { kind: "ack"; eventId: string; eventDigest: string };
export type RunnerSignalsExpectedTarget = RunnerSignalsTarget & { epoch: number; request: RunnerSignalsRequest };
export interface RunnerSignalsNonce {
  version: 1; purpose: "balchemy.local-agent.signals.query.v1"; audience: string; nonceId: string;
  agentId: string; bindingDigest: string; runnerPublicKey: string; instanceId: string; epoch: number;
  requestDigest: string; nonce: string; issuedAt: string; expiresAt: string;
}
/** Signal platforms this SDK parses. `launchpad` (K4, 19 Nov 2026): a public on-chain launch observation from a launchpad the
 * agent subscribed to (sourceId is the catalog source id, sourceRevision the subscription revision). It is not a buy signal. */
export const RUNNER_SIGNAL_PLATFORMS = ["telegram", "discord", "launchpad"] as const;
export type RunnerSignalPlatform = typeof RUNNER_SIGNAL_PLATFORMS[number];
export interface RunnerSignalProjection {
  version: 1; eventId: string; agentId: string; bindingDigest: string; sourceId: string;
  sourceRevision: number; attributionKey: string; platform: RunnerSignalPlatform; chain: "solana";
  assetId: string; observedAt: string; recordedAt: string; sourceHealthFreshUntil: string;
}
export interface RunnerSignal extends RunnerSignalProjection { eventDigest: string }
/** A delivered row of a platform this SDK does not know (a newer server): its identity only, so the runner can ACK it without acting
 * (one unknown row never invalidates the whole page). Its digest re-derives over the same closed projection. */
export interface RunnerIgnoredSignal { eventId: string; eventDigest: string }
export type RunnerSignalsResult = { kind: "poll"; signals: readonly RunnerSignal[]; ignored?: readonly RunnerIgnoredSignal[] }
  | { kind: "ack"; eventId: string; eventDigest: string; receivedAt: string };
export interface RunnerSignalsResponse {
  version: 1; requestDigest: string; agentId: string; bindingDigest: string; instanceId: string;
  epoch: number; completedAt: string; result: RunnerSignalsResult;
}
/** Sign only runnerSignalsNonceMessage after independently checking this context. */
export type RunnerSignalsSigner = (nonce: Readonly<RunnerSignalsNonce>, expected: RunnerSignalsExpectedTarget) => string | Promise<string>;
export interface RunnerSignalsClientConfig extends RunnerSignalsTarget {
  apiBaseUrl: string; signer: RunnerSignalsSigner; timeoutMs?: number; fetchFn?: typeof fetch;
}

const PATH = "/nest/local-agents/signals";
const PURPOSE = "balchemy.local-agent.signals.query.v1";
const REQUEST_PURPOSE = "balchemy.local-agent.signals.request.v1";
const MAX_PAYLOAD_BYTES = 64 * 1024;
const EVENT_ID = /^lsi_[0-9a-f]{64}$/;
const EVENT_PURPOSE = "balchemy.local-agent.signal.v1";
const PROJECTION_KEYS = ["version", "eventId", "agentId", "bindingDigest", "sourceId", "sourceRevision", "attributionKey",
  "platform", "chain", "assetId", "observedAt", "recordedAt", "sourceHealthFreshUntil"] as const;

const invalid: () => never = invalidFor("signals");
const cancelled = cancelledFor("signals");
const exact: ExactFn = exactWith(invalid);
const timestamp = timestampWith(invalid);
function request(value: unknown): RunnerSignalsRequest {
  exact(value, ["kind"], ["eventId", "eventDigest"]);
  if (value.kind === "poll") { exact(value, ["kind"]); return Object.freeze({ kind: "poll" }); }
  exact(value, ["kind", "eventId", "eventDigest"]);
  if (value.kind !== "ack" || !matches(value.eventId, EVENT_ID) || !matches(value.eventDigest, HEX)) invalid();
  return Object.freeze({ kind: "ack", eventId: value.eventId, eventDigest: value.eventDigest });
}
export function runnerSignalsRequestDigest(value: RunnerSignalsRequest): string {
  const checked = request(value);
  const parts = checked.kind === "poll" ? [REQUEST_PURPOSE, checked.kind]
    : [REQUEST_PURPOSE, checked.kind, checked.eventId, checked.eventDigest];
  return sha256(parts);
}
/** A platform slug a newer server may send (same shape as a launchpad id). */
const PLATFORM_SLUG = /^[a-z][a-z0-9_]{1,31}$/;
function knownPlatform(value: unknown): value is RunnerSignalPlatform {
  return typeof value === "string" && (RUNNER_SIGNAL_PLATFORMS as readonly string[]).includes(value);
}
function projection(value: unknown, platform: (value: unknown) => boolean = knownPlatform): RunnerSignalProjection {
  exact(value, PROJECTION_KEYS);
  if (value.version !== 1 || !matches(value.eventId, EVENT_ID) || !matches(value.agentId, UUID)
    || !matches(value.bindingDigest, HEX) || !matches(value.sourceId, /^src_[0-9a-f]{24}$/)
    || !positive(value.sourceRevision) || !matches(value.attributionKey, /^sig_[0-9a-f]{32}$/)
    || !platform(value.platform) || value.chain !== "solana"
    || typeof value.assetId !== "string" || !solanaAddress(value.assetId)) invalid();
  const observed = timestamp(value.observedAt), recorded = timestamp(value.recordedAt), health = timestamp(value.sourceHealthFreshUntil);
  if (observed > recorded + 30_000 || recorded - observed > 300_000 || health <= recorded || health > recorded + 300_000) invalid();
  return Object.freeze({ ...value }) as unknown as RunnerSignalProjection;
}
/** Hash the closed event projection, without its eventDigest field. */
export function runnerSignalEventDigest(value: RunnerSignalProjection): string {
  return projectionDigest(projection(value));
}
function projectionDigest(checked: RunnerSignalProjection): string {
  return sha256([EVENT_PURPOSE, ...PROJECTION_KEYS.map((key) => checked[key])]);
}
function checkedSignal(value: unknown, scope: Pick<RunnerSignalsTarget, "agentId" | "bindingDigest">, completedAt: string,
  platform: (value: unknown) => boolean): RunnerSignal {
  exact(scope, ["agentId", "bindingDigest"]);
  if (!matches(scope.agentId, UUID) || !matches(scope.bindingDigest, HEX)) invalid();
  const completed = timestamp(completedAt);
  exact(value, [...PROJECTION_KEYS, "eventDigest"]);
  const checked = projection(Object.fromEntries(PROJECTION_KEYS.map((key) => [key, value[key]])), platform);
  if (checked.agentId !== scope.agentId || checked.bindingDigest !== scope.bindingDigest
    || timestamp(checked.recordedAt) > completed + 30_000 || timestamp(checked.observedAt) > completed + 30_000
    || value.eventDigest !== projectionDigest(checked)) invalid();
  // Historical source health remains historical. This receipt grants no execution authority.
  return Object.freeze({ ...checked, eventDigest: value.eventDigest }) as RunnerSignal;
}
export function validateRunnerSignal(value: unknown, scope: Pick<RunnerSignalsTarget, "agentId" | "bindingDigest">, completedAt: string): RunnerSignal {
  return checkedSignal(value, scope, completedAt, knownPlatform);
}
/** True when a delivered row names a well-formed platform slug this SDK does not know. */
function unknownPlatform(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const platform = Object.getOwnPropertyDescriptor(value, "platform");
  return Boolean(platform && "value" in platform && typeof platform.value === "string" && PLATFORM_SLUG.test(platform.value)
    && !knownPlatform(platform.value));
}
function expected(value: RunnerSignalsExpectedTarget): RunnerSignalsExpectedTarget {
  exact(value, [...TARGET_KEYS, "epoch", "request"]);
  if (!positive(value.epoch)) invalid();
  return Object.freeze({ ...pinTarget(targetPart(value), invalid), epoch: value.epoch, request: request(value.request) });
}
export function validateRunnerSignalsNonce(value: unknown, expectedTarget: RunnerSignalsExpectedTarget, now = Date.now()): RunnerSignalsNonce {
  const pinned = expected(expectedTarget);
  return validateProofNonce(value, pinned, PURPOSE, "signals/query", runnerSignalsRequestDigest(pinned.request), now, invalid);
}
export function runnerSignalsNonceMessage(value: RunnerSignalsNonce, expectedTarget: RunnerSignalsExpectedTarget, now = Date.now()): string {
  return proofNonceMessage(validateRunnerSignalsNonce(value, expectedTarget, now));
}
function result(value: unknown, operation: RunnerSignalsExpectedTarget, completedAt: string): RunnerSignalsResult {
  exact(value, ["kind"], ["signals", "eventId", "eventDigest", "receivedAt"]);
  if (operation.request.kind === "ack") {
    exact(value, ["kind", "eventId", "eventDigest", "receivedAt"]);
    if (value.kind !== "ack" || value.eventId !== operation.request.eventId || value.eventDigest !== operation.request.eventDigest
      || timestamp(value.receivedAt) > timestamp(completedAt) + CLOCK_SKEW_MS) invalid();
    return Object.freeze({ kind: "ack", eventId: value.eventId, eventDigest: value.eventDigest, receivedAt: value.receivedAt }) as RunnerSignalsResult;
  }
  exact(value, ["kind", "signals"]);
  if (value.kind !== "poll" || !Array.isArray(value.signals) || Object.getPrototypeOf(value.signals) !== Array.prototype || value.signals.length > 16) invalid();
  const descriptors = Object.getOwnPropertyDescriptors(value.signals);
  if (Reflect.ownKeys(value.signals).length !== value.signals.length + 1
    || Object.values(descriptors).some((part) => !("value" in part))) invalid();
  const signals: RunnerSignal[] = [], ignored: RunnerIgnoredSignal[] = [], ids = new Set<string>();
  const scope = { agentId: operation.agentId, bindingDigest: operation.bindingDigest };
  for (let index = 0; index < value.signals.length; index++) {
    const field = descriptors[String(index)]; if (!field?.enumerable) invalid();
    // A row of a platform this SDK does not know is checked whole (digest, scope, times) and returned only as an id to ACK.
    if (unknownPlatform(field.value)) {
      const row = checkedSignal(field.value, scope, completedAt, () => true);
      if (ids.has(row.eventId)) invalid(); ids.add(row.eventId);
      ignored.push(Object.freeze({ eventId: row.eventId, eventDigest: row.eventDigest }));
      continue;
    }
    const signal = validateRunnerSignal(field.value, scope, completedAt);
    if (ids.has(signal.eventId)) invalid(); ids.add(signal.eventId); signals.push(signal);
  }
  return Object.freeze({ kind: "poll", signals: Object.freeze(signals), ...(ignored.length ? { ignored: Object.freeze(ignored) } : {}) });
}
export function validateRunnerSignalsResponse(value: unknown, expectedTarget: RunnerSignalsExpectedTarget, now = Date.now()): RunnerSignalsResponse {
  const pinned = expected(expectedTarget);
  exact(value, ["version", "requestDigest", "agentId", "bindingDigest", "instanceId", "epoch", "completedAt", "result"]);
  if (!Number.isFinite(now) || value.version !== 1 || value.requestDigest !== runnerSignalsRequestDigest(pinned.request)
    || value.agentId !== pinned.agentId || value.bindingDigest !== pinned.bindingDigest || value.instanceId !== pinned.instanceId
    || value.epoch !== pinned.epoch || Math.abs(timestamp(value.completedAt) - now) > CLOCK_SKEW_MS) invalid();
  const response = Object.freeze({ ...value, result: result(value.result, pinned, value.completedAt as string) }) as unknown as RunnerSignalsResponse;
  if (Buffer.byteLength(JSON.stringify(response), "utf8") > MAX_PAYLOAD_BYTES) invalid();
  return response;
}
export class RunnerSignalsClient {
  private readonly pinned: RunnerSignalsTarget;
  private readonly signer: RunnerSignalsSigner;
  private readonly timeoutMs: number;
  private readonly transport: typeof fetch;
  constructor(config: RunnerSignalsClientConfig) {
    exact(config, [...TARGET_KEYS, "apiBaseUrl", "signer"], ["timeoutMs", "fetchFn"]);
    this.pinned = pinTarget(targetPart(config), invalid);
    if (config.apiBaseUrl !== `${this.pinned.frontendOrigin}/api` || typeof config.signer !== "function"
      || (config.fetchFn !== undefined && typeof config.fetchFn !== "function")
      || (config.timeoutMs !== undefined && (!positive(config.timeoutMs) || config.timeoutMs > 30_000))) invalid();
    this.signer = config.signer; this.timeoutMs = config.timeoutMs ?? 20_000; this.transport = config.fetchFn ?? fetch;
  }
  /** One signed attempt. Enforce the current lease; poll never performs an ACK. */
  async query(input: RunnerSignalsRequest, epoch: number, callerSignal?: AbortSignal): Promise<RunnerSignalsResponse> {
    const operation = expected({ ...this.pinned, epoch, request: input });
    if (callerSignal !== undefined && !(callerSignal instanceof AbortSignal)) invalid();
    const scope = new AbortController(); const forward = () => scope.abort();
    callerSignal?.addEventListener("abort", forward, { once: true }); if (callerSignal?.aborted) scope.abort();
    const deadline = setTimeout(forward, this.timeoutMs);
    const http = proofHttpClient(this.pinned.frontendOrigin, this.timeoutMs, this.transport, scope.signal, MAX_PAYLOAD_BYTES, invalid, cancelled);
    try {
      const data = await waitFor(() => http.post<unknown>(`${PATH}/nonce`, { agentId: operation.agentId, bindingDigest: operation.bindingDigest,
        instanceId: operation.instanceId, epoch: operation.epoch, requestDigest: runnerSignalsRequestDigest(operation.request) },
      { kind: "side_effecting", operation: "local-agent:signals-nonce" }), scope.signal, cancelled);
      const nonce = validateRunnerSignalsNonce(data, operation);
      const signature = await signWithin(() => this.signer(nonce, operation), nonce.expiresAt, scope.signal, invalid, cancelled);
      validateRunnerSignalsNonce(nonce, operation); if (!base64(signature, 64)) invalid();
      const response = await waitFor(() => http.post<unknown>(`${PATH}/query`, { nonceId: nonce.nonceId, signature,
        epoch: operation.epoch, request: operation.request }, { kind: "side_effecting", operation: "local-agent:signals-query" }), scope.signal, cancelled);
      return validateRunnerSignalsResponse(response, operation);
    } catch (error: unknown) {
      if (scope.signal.aborted) throw cancelled();
      if (error instanceof AgentSdkError) throw error;
      return invalid();
    } finally { clearTimeout(deadline); callerSignal?.removeEventListener("abort", forward); scope.abort(); }
  }
}
