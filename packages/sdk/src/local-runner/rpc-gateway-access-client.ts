import { AgentSdkError } from "../errors/agent-sdk-error";
import { readBoundedResponseText } from "../utils/redaction";
import type { RunnerRuntimeTarget } from "./runtime-client";
import { RUNNER_RPC_ACCESS_UNAVAILABLE } from "./rpc-access-client";
import { base64, cancelledFor, exactWith, invalidFor, pinTarget, positive, proofHttpClient, proofNonceMessage, sha256, signWithin,
  targetPart, TARGET_KEYS, timestampWith, validateProofNonce, waitFor, type ExactFn, type RunnerProofNonce } from "./runner-proof-transport";

/** Grant version 2 (A4a): one short-lived bearer token for Balchemy's own RPC gateway. The runner reads Solana through the gateway
 * and checks it against public Solana nodes it chooses itself; the grant never names those nodes. Version 1
 * (`RunnerRpcAccessClient`, POST /api/nest/local-agents/rpc-access/{nonce,grant}) is unchanged. Version 2 has its own route, nonce
 * purpose, audience and request digest, so a version 1 signature can never mint a version 2 token. The token is a credential: this
 * module never logs it, and every error is a fixed message without any origin, token or header value. */
export type RunnerRpcGatewayAccessTarget = RunnerRuntimeTarget;
/** Version 2, closed. Treat `token` as a secret: never log, print, persist or send it anywhere except the gateway. */
export interface RunnerRpcGatewayGrant {
  readonly version: 2; readonly issuedAt: string; readonly refreshAfter: string; readonly expiresAt: string;
  readonly gatewayOrigin: string; readonly token: string;
}
export type RunnerRpcGatewayAccessExpectedTarget = RunnerRpcGatewayAccessTarget & { epoch: number };
export type RunnerRpcGatewayAccessNonce = RunnerProofNonce<"balchemy.local-agent.rpc-access.v2">;
/** Runner key: sign only runnerRpcGatewayAccessNonceMessage after independently checking this context. Base64, 64 bytes. */
export type RunnerRpcGatewayAccessSigner = (nonce: Readonly<RunnerRpcGatewayAccessNonce>, expected: RunnerRpcGatewayAccessExpectedTarget) => string | Promise<string>;
export interface RunnerRpcGatewayAccessClientConfig extends RunnerRpcGatewayAccessTarget {
  /** The gateway origin the runner pins (normally RUNNER_RPC_GATEWAY_ORIGIN); a grant naming any other origin is refused. */
  apiBaseUrl: string; gatewayOrigin: string; signer: RunnerRpcGatewayAccessSigner; timeoutMs?: number; fetchFn?: typeof fetch;
}

/** Contract constants (owner decision D4 of 23 Nov 2026): the gateway is reached as origin + path with `authorization: Bearer
 * <token>`. The backend and the gateway must use exactly these values. */
export const RUNNER_RPC_GATEWAY_ORIGIN = "https://api.balchemy.ai";
export const RUNNER_RPC_GATEWAY_PATH = "/rpc";
/** Route base under `${frontendOrigin}/api`: POST `${route}/nonce` and `${route}/grant`. */
export const RUNNER_RPC_GATEWAY_ACCESS_ROUTE = "/nest/local-agents/rpc-access/v2";
export const RUNNER_RPC_GATEWAY_ACCESS_PURPOSE = "balchemy.local-agent.rpc-access.v2" as const;
export const RUNNER_RPC_GATEWAY_ACCESS_REQUEST_PURPOSE = "balchemy.local-agent.rpc-access.request.v2";
/** A grant's token lives at most this long (expiresAt - issuedAt). */
export const RUNNER_RPC_GATEWAY_GRANT_MAX_LIFETIME_MS = 15 * 60_000;
/** The refresh point lies at least this long before expiry. */
export const RUNNER_RPC_GATEWAY_GRANT_MIN_REFRESH_MARGIN_MS = 60_000;
/** AgentSdkError.machineCode of a 503 or 426 whose `details.reason` is `runner_upgrade_required`: this runner version can no longer
 * obtain gateway access. Keep the current grant while it is valid and tell the owner to upgrade; retrying does not help. */
export const RUNNER_RPC_ACCESS_UPGRADE_REQUIRED = "RPC_ACCESS_UPGRADE_REQUIRED";
/** AgentSdkError.machineCode of a grant that is valid in every way except that it names another canonical gateway origin than the one
 * this runner pins (the gateway moved): retrying does not help; this runner must be upgraded. The error names neither origin. */
export const RUNNER_RPC_GATEWAY_MISMATCH = "RPC_GATEWAY_MISMATCH";

const REQUEST_VERSION = 2;
/** The grant is a few short strings and one token of at most 2048 characters. */
const MAX_PAYLOAD_BYTES = 4096;
const MAX_TOKEN_LENGTH = 2048;
const MAX_ORIGIN_LENGTH = 253 + "https://".length;
/** A 503 or 426 body is read only to find its bounded reason. */
const MAX_FAILURE_BYTES = 8192;
const ISSUED_SKEW_MS = 5 * 60_000;
const UNAVAILABLE_REASON = "rpc_access_unavailable";
const UPGRADE_REASON = "runner_upgrade_required";
const JWS = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const invalid: () => never = invalidFor("RPC gateway access");
const cancelled = cancelledFor("RPC gateway access");
const exact: ExactFn = exactWith(invalid);
const timestamp = timestampWith(invalid);

/** The fixed request digest: SHA256(UTF8(JSON.stringify(["balchemy.local-agent.rpc-access.request.v2", 2]))). */
export function runnerRpcGatewayAccessRequestDigest(): string { return sha256([RUNNER_RPC_GATEWAY_ACCESS_REQUEST_PURPOSE, REQUEST_VERSION]); }
function expected(value: RunnerRpcGatewayAccessExpectedTarget): RunnerRpcGatewayAccessExpectedTarget {
  exact(value, [...TARGET_KEYS, "epoch"]);
  if (!positive(value.epoch)) invalid();
  return Object.freeze({ ...pinTarget(targetPart(value), invalid), epoch: value.epoch });
}
export function validateRunnerRpcGatewayAccessNonce(value: unknown, expectedTarget: RunnerRpcGatewayAccessExpectedTarget, now = Date.now()): RunnerRpcGatewayAccessNonce {
  return validateProofNonce(value, expected(expectedTarget), RUNNER_RPC_GATEWAY_ACCESS_PURPOSE, "rpc-access/v2/grant",
    runnerRpcGatewayAccessRequestDigest(), now, invalid);
}
export function runnerRpcGatewayAccessNonceMessage(value: RunnerRpcGatewayAccessNonce, expectedTarget: RunnerRpcGatewayAccessExpectedTarget, now = Date.now()): string {
  return proofNonceMessage(validateRunnerRpcGatewayAccessNonce(value, expectedTarget, now));
}
/** An https origin in canonical form: equal to its own URL origin (so no path, query, fragment, userinfo, explicit default port or
 * upper case), no trailing-dot hostname and no control or space characters. */
function gatewayOrigin(value: unknown): string {
  if (typeof value !== "string" || value.length < 9 || value.length > MAX_ORIGIN_LENGTH || /[\u0000- \u007f-\u009f]/.test(value)) invalid();
  let url: URL;
  try { url = new URL(value as string); } catch { return invalid(); }
  if (url.protocol !== "https:" || url.origin !== value || url.port !== "" || url.username || url.password || !url.hostname
    || url.hostname.endsWith(".")) invalid();
  return value as string;
}
/** Strict parser of grant version 2: exact keys, canonical timestamps, a token living at most 15 minutes that has not expired, a
 * refresh point inside the lifetime and at least one minute before expiry, the gateway origin equal to `expectedGatewayOrigin`
 * (the runner's own pinned origin), and a compact JWS token of at most 2048 characters. Any other version or shape is refused.
 * Never logs. */
export function validateRunnerRpcGatewayGrant(value: unknown, expectedGatewayOrigin: string, now = Date.now()): RunnerRpcGatewayGrant {
  const pinned = gatewayOrigin(expectedGatewayOrigin);
  exact(value, ["version", "issuedAt", "refreshAfter", "expiresAt", "gatewayOrigin", "token"]);
  if (value.version !== 2 || !Number.isFinite(now)) invalid();
  const issued = timestamp(value.issuedAt); const refresh = timestamp(value.refreshAfter); const expires = timestamp(value.expiresAt);
  if (issued > now + ISSUED_SKEW_MS || expires <= now || expires - issued > RUNNER_RPC_GATEWAY_GRANT_MAX_LIFETIME_MS
    || refresh <= issued || refresh >= expires || expires - refresh < RUNNER_RPC_GATEWAY_GRANT_MIN_REFRESH_MARGIN_MS) invalid();
  if (gatewayOrigin(value.gatewayOrigin) !== pinned) invalid();
  if (typeof value.token !== "string" || value.token.length > MAX_TOKEN_LENGTH || !JWS.test(value.token)) invalid();
  return Object.freeze({ version: 2 as const, issuedAt: value.issuedAt as string, refreshAfter: value.refreshAfter as string,
    expiresAt: value.expiresAt as string, gatewayOrigin: pinned, token: value.token as string });
}
/** A grant that passes the strict parser for the canonical origin it names, which is not the pinned one. Never throws. */
function movedGateway(value: unknown, pinned: string): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const named = (value as Record<string, unknown>).gatewayOrigin;
  if (typeof named !== "string" || named === pinned) return false;
  try { validateRunnerRpcGatewayGrant(value, named); return true; } catch { return false; }
}
/** The closed `details.reason` of a 503 or 426 body (canonical `error.details.reason` or legacy `details.reason`), if known. */
function failureReason(text: string): typeof UNAVAILABLE_REASON | typeof UPGRADE_REASON | undefined {
  let body: unknown; try { body = JSON.parse(text) as unknown; } catch { return undefined; }
  const reason = (item: unknown): unknown => item && typeof item === "object" && !Array.isArray(item)
    ? ((item as { details?: unknown }).details as { reason?: unknown } | null | undefined)?.reason : undefined;
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const found = reason((body as { error?: unknown }).error) ?? reason(body);
  return found === UNAVAILABLE_REASON || found === UPGRADE_REASON ? found : undefined;
}

/** Public runner route only (POST /api/nest/local-agents/rpc-access/v2/{nonce,grant}); credential-free, redirect-refusing. */
export class RunnerRpcGatewayAccessClient {
  private readonly pinned: RunnerRpcGatewayAccessTarget;
  private readonly gatewayOrigin: string;
  private readonly signer: RunnerRpcGatewayAccessSigner;
  private readonly timeoutMs: number;
  private readonly transport: typeof fetch;
  constructor(config: RunnerRpcGatewayAccessClientConfig) {
    exact(config, [...TARGET_KEYS, "apiBaseUrl", "gatewayOrigin", "signer"], ["timeoutMs", "fetchFn"]);
    this.pinned = pinTarget(targetPart(config), invalid);
    this.gatewayOrigin = gatewayOrigin(config.gatewayOrigin);
    if (config.apiBaseUrl !== `${this.pinned.frontendOrigin}/api` || typeof config.signer !== "function"
      || (config.fetchFn !== undefined && typeof config.fetchFn !== "function")
      || (config.timeoutMs !== undefined && (!positive(config.timeoutMs) || config.timeoutMs > 30_000))) invalid();
    this.signer = config.signer; this.timeoutMs = config.timeoutMs ?? 15_000; this.transport = config.fetchFn ?? fetch;
  }
  /** One signed attempt (nonce, signature, grant). A 503 `rpc_access_unavailable` is an AgentSdkError with machineCode
   * RUNNER_RPC_ACCESS_UNAVAILABLE; a 503 or 426 `runner_upgrade_required` has machineCode RUNNER_RPC_ACCESS_UPGRADE_REQUIRED; a 429
   * carries `retryAfterSeconds` when the server sent Retry-After. Anything else is the generic AgentSdkError. */
  async grant(epoch: number, callerSignal?: AbortSignal): Promise<RunnerRpcGatewayGrant> {
    const operation = expected({ ...this.pinned, epoch });
    if (callerSignal !== undefined && !(callerSignal instanceof AbortSignal)) invalid();
    const scope = new AbortController(); const forward = () => scope.abort();
    callerSignal?.addEventListener("abort", forward, { once: true }); if (callerSignal?.aborted) scope.abort();
    const deadline = setTimeout(forward, this.timeoutMs);
    // Only a 503 or 426 body is inspected, for its closed reason; the bytes are handed on unchanged.
    const seen: { reason?: ReturnType<typeof failureReason> } = {};
    const transport: typeof fetch = async (url, init) => {
      const response = await this.transport(url, init);
      if (response.status !== 503 && response.status !== 426) return response;
      const text = await readBoundedResponseText(response, MAX_FAILURE_BYTES, init?.signal ?? undefined);
      seen.reason = failureReason(text);
      return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
    };
    const http = proofHttpClient(this.pinned.frontendOrigin, this.timeoutMs, transport, scope.signal, MAX_PAYLOAD_BYTES, invalid, cancelled);
    try {
      const data = await waitFor(() => http.post<unknown>(`${RUNNER_RPC_GATEWAY_ACCESS_ROUTE}/nonce`, { agentId: operation.agentId,
        bindingDigest: operation.bindingDigest, instanceId: operation.instanceId, epoch: operation.epoch,
        requestDigest: runnerRpcGatewayAccessRequestDigest() },
      { kind: "side_effecting", operation: "local-agent:rpc-access-v2-nonce" }), scope.signal, cancelled);
      const nonce = validateRunnerRpcGatewayAccessNonce(data, operation);
      const signature = await signWithin(() => this.signer(nonce, operation), nonce.expiresAt, scope.signal, invalid, cancelled);
      validateRunnerRpcGatewayAccessNonce(nonce, operation); if (!base64(signature, 64)) invalid();
      const response = await waitFor(() => http.post<unknown>(`${RUNNER_RPC_GATEWAY_ACCESS_ROUTE}/grant`, { nonceId: nonce.nonceId,
        signature, epoch: operation.epoch }, { kind: "side_effecting", operation: "local-agent:rpc-access-v2-grant" }), scope.signal, cancelled);
      if (movedGateway(response, this.gatewayOrigin)) {
        throw new AgentSdkError({ code: "invalid_response", message: "Local-agent RPC gateway access names another gateway origin",
          details: { layer: "http_ingress", code: RUNNER_RPC_GATEWAY_MISMATCH, retryable: false } });
      }
      return validateRunnerRpcGatewayGrant(response, this.gatewayOrigin);
    } catch (error: unknown) {
      if (scope.signal.aborted) throw cancelled();
      if (error instanceof AgentSdkError && (error.status === 503 || error.status === 426) && seen.reason === UPGRADE_REASON) {
        throw new AgentSdkError({ code: error.code, status: error.status, message: "Local-agent runner upgrade required for RPC gateway access",
          details: { layer: "http_ingress", code: RUNNER_RPC_ACCESS_UPGRADE_REQUIRED, retryable: false } });
      }
      if (error instanceof AgentSdkError && error.status === 503 && seen.reason === UNAVAILABLE_REASON) {
        throw new AgentSdkError({ code: error.code, status: 503, message: "Local-agent RPC gateway access is not configured",
          details: { layer: "http_ingress", code: RUNNER_RPC_ACCESS_UNAVAILABLE, retryable: true } });
      }
      if (error instanceof AgentSdkError) throw error;
      return invalid();
    } finally { clearTimeout(deadline); callerSignal?.removeEventListener("abort", forward); scope.abort(); }
  }
}
