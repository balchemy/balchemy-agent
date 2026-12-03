import { createHash } from "node:crypto";
import { invalidFor } from "./runner-proof-transport";

/** A4c (PLAN-A4C §2.8, owner decision D1 = a of 24 Nov 2026): every request to Balchemy's RPC gateway carries a proof of possession of
 * the runner Ed25519 key its gateway token is bound to (`cnf.jkt`), so a token copied on its own (from a log, a crash dump or a proxy)
 * cannot be used. The proof covers the token's `jti`, a fresh nonce and the SHA-256 of the exact request body bytes. It does not protect
 * against anyone who can read the runner's disk or memory: they hold the key as well.
 *
 * Contract constants: the gateway (balchemy-backend/src/rpc-gateway-service/gateway-auth.ts) must use exactly these values; a backend
 * contract spec reads this file. Nothing here logs; every refusal is one fixed message without a token, key or body. */
export const RUNNER_RPC_GATEWAY_PROOF_HEADER = "x-balchemy-rpc-proof";
export const RUNNER_RPC_GATEWAY_PROOF_VERSION = "v1";
/** First line of the signed message: `<prefix>\n<jti>\n<nonce>\n<sha256(body) hex>`. */
export const RUNNER_RPC_GATEWAY_PROOF_MESSAGE_PREFIX = "balchemy.rpc-gateway.request-proof.v1";

/** A token's binding claims as the runner reads them before it signs request proofs for it. Read only, NOT verified: the runner has no
 * backend key; the gateway verifies the token itself. The runner uses them to refuse signing for a token bound to another agent, key,
 * binding, instance or epoch. */
export interface RunnerRpcGatewayTokenBinding {
  readonly sub: string; readonly ins: string; readonly epo: number; readonly bnd: string; readonly jkt: string; readonly jti: string; readonly exp: number;
}

const invalid: () => never = invalidFor("RPC gateway request proof");
const TOKEN_MAX_CHARACTERS = 2048;
const JWS = /^[A-Za-z0-9_-]+\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HEX32 = /^[0-9a-f]{32}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const THUMBPRINT = /^[A-Za-z0-9_-]{43}$/;
const RUNNER_KEY = /^[A-Za-z0-9+/]{43}=$/;
const SIGNATURE = /^[A-Za-z0-9+/]{86}==$/;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** Canonical standard base64 of exactly `length` bytes. */
function canonicalBase64(value: unknown, pattern: RegExp, length: number): Buffer {
  if (typeof value !== "string" || !pattern.test(value)) invalid();
  const bytes = Buffer.from(value as string, "base64");
  if (bytes.length !== length || bytes.toString("base64") !== value) invalid();
  return bytes;
}

/** Reads (never verifies) a gateway token's binding claims: a compact JWS whose payload is canonical base64url JSON with a lowercase
 * UUID `sub` and `ins`, a safe integer `epo` of at least 1, a 64-hex `bnd`, a `cnf.jkt` thumbprint, a 32-hex `jti` and a safe integer
 * `exp`. Anything else is the fixed refusal. */
export function readRunnerRpcGatewayTokenBinding(token: unknown): RunnerRpcGatewayTokenBinding {
  if (typeof token !== "string" || token.length > TOKEN_MAX_CHARACTERS) invalid();
  const segment = JWS.exec(token as string)?.[1];
  if (!segment) return invalid();
  const bytes = Buffer.from(segment, "base64url");
  if (bytes.toString("base64url") !== segment) invalid();
  let payload: unknown;
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) invalid();
  try { payload = JSON.parse(text); } catch { return invalid(); }
  if (!isRecord(payload) || !isRecord(payload.cnf)) return invalid();
  const { sub, ins, epo, bnd, jti, exp } = payload; const jkt = payload.cnf.jkt;
  if (typeof sub !== "string" || !UUID.test(sub) || typeof ins !== "string" || !UUID.test(ins) || typeof epo !== "number" || !Number.isSafeInteger(epo)
    || epo < 1 || typeof bnd !== "string" || !HEX64.test(bnd) || typeof jkt !== "string" || !THUMBPRINT.test(jkt)
    || typeof jti !== "string" || !HEX32.test(jti) || typeof exp !== "number" || !Number.isSafeInteger(exp) || exp < 1) return invalid();
  return Object.freeze({ sub, ins, epo, bnd, jkt, jti, exp });
}

/** `cnf.jkt` of a runner key: the RFC 7638 SHA-256 thumbprint of its RFC 8037 OKP JWK, base64url without padding. The input is the
 * canonical standard padded base64 of the 32-byte Ed25519 public key (the pairing binding's `runnerPublicKey`). */
export function runnerRpcGatewayKeyThumbprint(runnerPublicKey: string): string {
  const key = canonicalBase64(runnerPublicKey, RUNNER_KEY, 32);
  return createHash("sha256").update(`{"crv":"Ed25519","kty":"OKP","x":"${key.toString("base64url")}"}`, "utf8").digest("base64url");
}

/** The exact message a request proof signs: the prefix, the token's `jti`, the request's nonce (32 lowercase hex) and the SHA-256 hex of
 * the body bytes (a string body is its UTF-8 bytes, as fetch sends it). */
export function runnerRpcGatewayProofMessage(jti: string, nonce: string, body: string | Uint8Array): string {
  if (typeof jti !== "string" || !HEX32.test(jti) || typeof nonce !== "string" || !HEX32.test(nonce)
    || (typeof body !== "string" && !(body instanceof Uint8Array))) invalid();
  const digest = createHash("sha256").update(typeof body === "string" ? Buffer.from(body, "utf8") : body).digest("hex");
  return `${RUNNER_RPC_GATEWAY_PROOF_MESSAGE_PREFIX}\n${jti}\n${nonce}\n${digest}`;
}

/** The header value: `v1.<runner public key, base64url 43>.<nonce, 32 hex>.<Ed25519 signature, base64url 86>`. The key and the signature
 * are given in canonical standard base64 (32 and 64 bytes). */
export function runnerRpcGatewayProofHeader(runnerPublicKey: string, nonce: string, signature: string): string {
  const key = canonicalBase64(runnerPublicKey, RUNNER_KEY, 32);
  const signed = canonicalBase64(signature, SIGNATURE, 64);
  if (typeof nonce !== "string" || !HEX32.test(nonce)) invalid();
  return `${RUNNER_RPC_GATEWAY_PROOF_VERSION}.${key.toString("base64url")}.${nonce}.${signed.toString("base64url")}`;
}
