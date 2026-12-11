/** Owner-local IPC for the runner's own Solana RPC endpoint. A `set` request carries the full URL over
 * the owner's 0600 socket once; every reply carries the host only. No signing or execution authority. */
import * as fs from "node:fs";
import * as path from "node:path";
import * as net from "node:net";
import { randomUUID } from "node:crypto";
import { encodeFrame, FrameReader, isId, MAX_FRAME_BYTES } from "./protocol.js";
import type { CliFlags } from "../cli-options.js";
import { TerminalError } from "../errors.js";
import { readPrivateBrainTarget, type PrivateBrainTarget } from "./private-brain-client.js";
import { knownRunnerAgents, runnerNotRunningError } from "./not-running.js";
import { parsePrivateSolanaRpcEndpoint } from "./private-solana-rpc.js";
import { isTradingWalletPassphrase } from "./private-trading-keystore-protocol.js";
import { SOCKET_PROOF_CLIENT_TIMEOUT_MS } from "./private-socket-proof.js";
import { parsePrivateSolanaRpcSetInput, parsePrivateSolanaRpcStatus, type PrivateSolanaRpcSetInput,
  type PrivateSolanaRpcStatus } from "./private-solana-rpc-settings.js";
import { parsePrivateBalchemyRpcStatus, type PrivateBalchemyRpcStatus } from "./private-balchemy-rpc.js";
import { parsePrivateBalchemyGatewayStatus, type PrivateBalchemyGatewayStatus } from "./private-balchemy-gateway.js";
import { exchangeWithSocketProof, socketProofFailure, socketProofUnlock, terminalSocketProofSecret, type SocketProofOutcome, type SocketProofSecret, type SocketProofStop } from "./private-socket-proof-client.js";
import type { PrivateTradingWalletTransport } from "./private-trading-keystore-client.js";

export interface PrivateSolanaRpcBinding {
  channel: "private_solana_rpc"; version: 1; id: string; localProfileId: string; instanceId: string; agentId: string;
}
/** A2a: `passphrase` (optional) is the trading-wallet socket proof of a raising change; the daemon decides whether it is required. */
/** 0.13.0 E5 I1 (D-20261129-20): `remove` deletes the endpoint file an older version stored (gateway mode only; readable or not). A raising
 * one-shot frame: only the trading-wallet passphrase proves it, and an older daemon refuses the unknown action before anything is read. */
export type PrivateSolanaRpcRequest = PrivateSolanaRpcBinding & ({ action: "status" } | ({ action: "set"; passphrase?: string } & PrivateSolanaRpcSetInput)
  | { action: "remove"; passphrase?: string });
/** `positions_open` (owner decision of 17 Nov 2026): the agent is armed and has a position open, pending an exit, held or not
 * opened yet, or an unfinished trade (or the ledger could not be read), so its RPC endpoint is not changed: another endpoint
 * could leave the position without its stop-loss. Nothing was changed; the agent stays armed. */
export const PRIVATE_SOLANA_RPC_CHANNEL_ERRORS = ["invalid_request", "profile_conflict", "instance_conflict", "unknown_agent",
  "revision_conflict", "operation_conflict", "clock_rollback", "state_unavailable", "closing", "busy", "positions_open",
  // A2a socket proof (private-socket-proof.ts).
  "proof_required", "passphrase_rejected", "wallet_locked", "proof_throttled", "cancelled"] as const;
export type PrivateSolanaRpcChannelError = typeof PRIVATE_SOLANA_RPC_CHANNEL_ERRORS[number];
/** `provided` (owner decision of 17 Nov 2026, status only): the Balchemy-provided connection of this agent (closed state, provider
 * names). Absent from an older daemon. `gateway` (A4a, PLAN-A4A §4.5): the same for a version 2 daemon (Balchemy's gateway checked
 * against the witness; closed states only, never a host, origin or token). At most one of the two; a version 1 daemon sends `provided`. */
export type PrivateSolanaRpcData = { kind: "status"; status: PrivateSolanaRpcStatus; provided?: PrivateBalchemyRpcStatus; gateway?: PrivateBalchemyGatewayStatus }
  | { kind: "set"; operationId: string; expectedRevision: number; status: PrivateSolanaRpcStatus }
  /** E5 I1: `removed` false when no file was there; `status` is the state after the removal (no endpoint). */
  | { kind: "remove"; removed: boolean; status: PrivateSolanaRpcStatus };
export type PrivateSolanaRpcResponse = PrivateSolanaRpcBinding & ({ ok: true; data: PrivateSolanaRpcData } | { ok: false; error: PrivateSolanaRpcChannelError });

const BINDING = ["channel", "version", "id", "localProfileId", "instanceId", "agentId"];
function invalid(): never { throw new Error("Invalid private Solana RPC request or response"); }
function exact(value: unknown, keys: readonly string[], optional: readonly string[] = []): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid();
  const fields = Object.getOwnPropertyDescriptors(value);
  if (!keys.every((key) => Object.hasOwn(fields, key))
    || Reflect.ownKeys(value).some((key) => typeof key !== "string" || ![...keys, ...optional].includes(key))
    || Object.values(fields).some((field) => !("value" in field) || !field.enumerable)) invalid();
}
function binding(value: Record<string, unknown>): void {
  if (value.channel !== "private_solana_rpc" || value.version !== 1 || ![value.id, value.localProfileId, value.instanceId, value.agentId].every(isId)) invalid();
}
function bounded(value: unknown): void { if (Buffer.byteLength(JSON.stringify(value), "utf8") > MAX_FRAME_BYTES) invalid(); }

export function parsePrivateSolanaRpcRequest(value: unknown): PrivateSolanaRpcRequest {
  exact(value, [...BINDING, "action"], ["operationId", "expectedRevision", "url", "passphrase"]); binding(value);
  if (value.action === "status") { exact(value, [...BINDING, "action"]); bounded(value); return Object.freeze(structuredClone(value)) as unknown as PrivateSolanaRpcRequest; }
  if (value.action === "remove") {
    exact(value, [...BINDING, "action"], ["passphrase"]);
    if (Object.hasOwn(value, "passphrase") && !isTradingWalletPassphrase(value.passphrase)) invalid();
    bounded(value); return Object.freeze(structuredClone(value)) as unknown as PrivateSolanaRpcRequest;
  }
  if (value.action !== "set") invalid();
  exact(value, [...BINDING, "action", "operationId", "expectedRevision", "url"], ["passphrase"]);
  if (Object.hasOwn(value, "passphrase") && !isTradingWalletPassphrase(value.passphrase)) invalid();
  let input: PrivateSolanaRpcSetInput;
  try { input = parsePrivateSolanaRpcSetInput({ operationId: value.operationId, expectedRevision: value.expectedRevision, url: value.url }); }
  catch { return invalid(); }
  bounded(value); return Object.freeze({ ...structuredClone(value), ...input }) as unknown as PrivateSolanaRpcRequest;
}
export function parsePrivateSolanaRpcResponse(value: unknown): PrivateSolanaRpcResponse {
  exact(value, [...BINDING, "ok"], ["data", "error"]); binding(value);
  if (value.ok === true) {
    exact(value, [...BINDING, "ok", "data"]); exact(value.data, ["kind", "status"], ["operationId", "expectedRevision", "provided", "gateway", "removed"]);
    let status: PrivateSolanaRpcStatus;
    try { status = parsePrivateSolanaRpcStatus(value.data.status, value.agentId as string); } catch { return invalid(); }
    let provided: PrivateBalchemyRpcStatus | undefined;
    let gateway: PrivateBalchemyGatewayStatus | undefined;
    if (value.data.kind === "status") {
      exact(value.data, ["kind", "status"], ["provided", "gateway"]);
      // A4a: version 1 (`provided`) or version 2 (`gateway`), never both.
      if (Object.hasOwn(value.data, "provided") && Object.hasOwn(value.data, "gateway")) invalid();
      if (value.data.provided !== undefined) { try { provided = parsePrivateBalchemyRpcStatus(value.data.provided); } catch { return invalid(); } }
      if (value.data.gateway !== undefined) { try { gateway = parsePrivateBalchemyGatewayStatus(value.data.gateway); } catch { return invalid(); } }
    } else if (value.data.kind === "set") {
      exact(value.data, ["kind", "status", "operationId", "expectedRevision"]);
      const expected = value.data.expectedRevision;
      if (!isId(value.data.operationId) || typeof expected !== "number" || !Number.isSafeInteger(expected) || expected < 0
        || status.endpoint?.revision !== expected + 1) invalid();
    } else if (value.data.kind === "remove") {
      exact(value.data, ["kind", "status", "removed"]);
      if (typeof value.data.removed !== "boolean" || status.endpoint !== null || status.unreadable !== undefined) invalid();
    } else invalid();
    bounded(value); return Object.freeze({ ...structuredClone(value), data: Object.freeze({ ...structuredClone(value.data), status,
      ...(provided ? { provided } : {}), ...(gateway ? { gateway } : {}) }) }) as unknown as PrivateSolanaRpcResponse;
  }
  if (value.ok !== false) invalid();
  exact(value, [...BINDING, "ok", "error"]);
  if (!PRIVATE_SOLANA_RPC_CHANNEL_ERRORS.includes(value.error as PrivateSolanaRpcChannelError)) invalid();
  bounded(value); return Object.freeze(structuredClone(value)) as unknown as PrivateSolanaRpcResponse;
}
function responseBinding(request: PrivateSolanaRpcRequest): PrivateSolanaRpcBinding {
  return { channel: "private_solana_rpc", version: 1, id: request.id, localProfileId: request.localProfileId, instanceId: request.instanceId, agentId: request.agentId };
}
export function privateSolanaRpcSuccess(request: PrivateSolanaRpcRequest, data: PrivateSolanaRpcData): PrivateSolanaRpcResponse {
  return parsePrivateSolanaRpcResponse({ ...responseBinding(request), ok: true, data });
}
export function privateSolanaRpcFailure(request: PrivateSolanaRpcRequest, error: PrivateSolanaRpcChannelError): PrivateSolanaRpcResponse {
  return parsePrivateSolanaRpcResponse({ ...responseBinding(request), ok: false, error });
}
/** A `set` reply must acknowledge exactly this operation, revision and the host of the URL that was sent. */
export function validatePrivateSolanaRpcReply(request: PrivateSolanaRpcRequest, value: unknown): PrivateSolanaRpcResponse {
  const response = parsePrivateSolanaRpcResponse(value);
  if (response.id !== request.id || response.localProfileId !== request.localProfileId
    || response.instanceId !== request.instanceId || response.agentId !== request.agentId) invalid();
  if (response.ok) {
    if (request.action === "status") { if (response.data.kind !== "status") invalid(); }
    else if (request.action === "remove") { if (response.data.kind !== "remove") invalid(); }
    else {
      const sent = parsePrivateSolanaRpcEndpoint(request.url); const endpoint = response.data.status.endpoint;
      if (response.data.kind !== "set" || response.data.operationId !== request.operationId || response.data.expectedRevision !== request.expectedRevision
        || !endpoint || endpoint.host !== sent.host || endpoint.transport !== sent.transport || endpoint.class !== sent.class) invalid();
    }
  }
  return response;
}

/** `unsupported` (E5 I1, client only, never a wire code): the runner answered a `remove` with the generic refusal an older daemon sends for an
 * action it cannot parse ({ id: null, invalid_request }), which it sends before reading anything: nothing was changed. */
export class PrivateSolanaRpcTransportError extends Error {
  constructor(readonly code: "connection_unavailable" | "outcome_unknown" | "unsupported") { super(`Local Solana RPC setting ${code}`); this.name = "PrivateSolanaRpcTransportError"; }
}
/** The generic refusal of a frame a daemon could not parse (protocol.ts failure(null, "invalid_request")). */
function genericRefusal(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Reflect.ownKeys(record).length === 4 && record.version === 1 && record.id === null && record.ok === false && record.error === "invalid_request";
}
export type PrivateSolanaRpcTransport = (socketPath: string, request: PrivateSolanaRpcRequest) => Promise<PrivateSolanaRpcResponse>;
export function privateSolanaRpcBinding(target: PrivateBrainTarget): PrivateSolanaRpcBinding {
  return { channel: "private_solana_rpc", version: 1, id: randomUUID(), localProfileId: target.localProfileId, instanceId: target.instanceId, agentId: target.agentId };
}
/** One bounded owner-socket exchange. A lost `set` reply is unknown and never retried. */
export async function requestPrivateSolanaRpc(socketPath: string, input: PrivateSolanaRpcRequest): Promise<PrivateSolanaRpcResponse> {
  const request = parsePrivateSolanaRpcRequest(input);
  try {
    const directory = fs.lstatSync(path.dirname(socketPath)); const socket = fs.lstatSync(socketPath);
    if (directory.isSymbolicLink() || !directory.isDirectory() || socket.isSymbolicLink() || !socket.isSocket()
      || (directory.mode & 0o077) !== 0 || (socket.mode & 0o077) !== 0
      || (process.getuid && (directory.uid !== process.getuid() || socket.uid !== process.getuid()))) throw new Error("Unsafe socket");
  } catch { throw new PrivateSolanaRpcTransportError("connection_unavailable"); }
  return new Promise<PrivateSolanaRpcResponse>((resolve, reject) => {
    const socket = net.createConnection({ path: socketPath }); const reader = new FrameReader();
    let sent = false; let settled = false;
    const fail = (): void => {
      if (settled) return; settled = true; clearTimeout(deadline); socket.destroy();
      reject(new PrivateSolanaRpcTransportError(sent && request.action !== "status" ? "outcome_unknown" : "connection_unavailable"));
    };
    // A2a: a set that carries the socket proof waits for the daemon's proof deadline.
    const deadline = setTimeout(fail, Object.hasOwn(request, "passphrase") ? SOCKET_PROOF_CLIENT_TIMEOUT_MS : 3000);
    socket.once("close", fail); socket.on("error", fail);
    socket.on("connect", () => { sent = true; socket.end(encodeFrame(request)); });
    socket.on("data", (chunk: Buffer) => { try { reader.push(chunk); } catch { fail(); } });
    socket.on("end", () => {
      if (settled) return;
      let frame: unknown;
      try { frame = reader.finish(); } catch { fail(); return; }
      try {
        const response = validatePrivateSolanaRpcReply(request, frame);
        settled = true; clearTimeout(deadline); socket.destroy(); resolve(response);
      } catch {
        if (request.action === "remove" && genericRefusal(frame)) {
          settled = true; clearTimeout(deadline); socket.destroy(); reject(new PrivateSolanaRpcTransportError("unsupported")); return;
        }
        fail();
      }
    });
  });
}

/** E5 I1: the closed outcome of one `runner rpc <agent> remove` (the CLI renders it; no text here). `unsupported`: an older runner refused
 * the action before reading anything; `unknown`: the frame was sent and its answer was lost (never resent); `unavailable`: no frame was
 * answered (nothing changed). */
export type PrivateSolanaRpcRemoveOutcome = { kind: "removed"; removed: boolean } | { kind: "refused"; code: PrivateSolanaRpcChannelError }
  | { kind: "proof"; stop: SocketProofStop } | { kind: "cancelled" } | { kind: "unsupported" } | { kind: "unknown" } | { kind: "unavailable" };
export async function removePrivateSolanaRpcLegacy(options: { target: PrivateBrainTarget; secret: SocketProofSecret | null;
  transport?: PrivateSolanaRpcTransport; walletTransport?: PrivateTradingWalletTransport }): Promise<PrivateSolanaRpcRemoveOutcome> {
  const transport = options.transport ?? requestPrivateSolanaRpc;
  const target = options.target;
  const build = (passphrase: string | undefined): PrivateSolanaRpcRequest => parsePrivateSolanaRpcRequest({ ...privateSolanaRpcBinding(target),
    action: "remove", ...(passphrase !== undefined ? { passphrase } : {}) });
  let outcome: SocketProofOutcome<PrivateSolanaRpcResponse>;
  try {
    outcome = await exchangeWithSocketProof<PrivateSolanaRpcRequest, PrivateSolanaRpcResponse>({ build,
      send: async (request) => validatePrivateSolanaRpcReply(request, await transport(target.socketPath, request)),
      error: (reply) => (reply.ok ? undefined : reply.error), secret: options.secret, unlock: socketProofUnlock(target, options.walletTransport) });
  } catch (error: unknown) {
    if (error instanceof PrivateSolanaRpcTransportError) return { kind: error.code === "unsupported" ? "unsupported" : error.code === "outcome_unknown" ? "unknown" : "unavailable" };
    return { kind: "unknown" };
  }
  if (outcome.kind === "cancelled") return { kind: "cancelled" };
  if (outcome.kind === "refused" || outcome.kind === "unlock_unknown") return { kind: "proof", stop: outcome };
  const response = outcome.response;
  if (!response.ok) return { kind: "refused", code: response.error };
  return response.data.kind === "remove" ? { kind: "removed", removed: response.data.removed } : { kind: "unknown" };
}

/** E5 I1/M1: `balchemy runner rpc <agent> remove` (the CLI's index.ts sends it; private-solana-rpc-ui.ts keeps status only). Plain terminal
 * text (0.13.0 U5 final wording); every refusal says that nothing was changed. */
export interface PrivateSolanaRpcRemoveCommandOptions {
  args: string[]; directory: string; interactive: boolean; flags: Pick<CliFlags, "dryRun">;
  resolveTarget?(agentId: string): PrivateBrainTarget; transport?: PrivateSolanaRpcTransport; walletTransport?: PrivateTradingWalletTransport;
  secret?: SocketProofSecret | null;
}
export type PrivateSolanaRpcRemoveCommandResult = { kind: "dry_run" | "removed" | "nothing"; agentId: string; text: string };
export async function runPrivateSolanaRpcRemove(options: PrivateSolanaRpcRemoveCommandOptions): Promise<PrivateSolanaRpcRemoveCommandResult> {
  const [agentId] = options.args;
  const title = "Saved RPC not removed";
  if (options.args.length !== 2 || options.args[1] !== "remove" || typeof agentId !== "string" || !isId(agentId)) {
    throw new TerminalError({ code: "RUNTIME_ERROR", title: "Invalid local RPC command", cause: "Use runner rpc <agent> remove.", fix: "Nothing was changed.", exitCode: 2 });
  }
  if (options.flags.dryRun) return { kind: "dry_run", agentId, text: "Remove preview: the RPC file an older version saved would be deleted. Nothing was changed.\n" };
  let target: PrivateBrainTarget;
  try { target = Object.freeze({ ...(options.resolveTarget ? options.resolveTarget(agentId) : readPrivateBrainTarget(options.directory, agentId)) }); }
  catch { throw runnerNotRunningError(agentId, knownRunnerAgents(options.directory)); }
  if (target.agentId !== agentId) throw new TerminalError({ code: "RUNTIME_ERROR", title, cause: "The runner answered for another agent.", fix: "Nothing was changed.", exitCode: 2 });
  const outcome = await removePrivateSolanaRpcLegacy({ target, secret: options.secret !== undefined ? options.secret : terminalSocketProofSecret(options.interactive),
    ...(options.transport ? { transport: options.transport } : {}), ...(options.walletTransport ? { walletTransport: options.walletTransport } : {}) });
  const stop = (cause: string, fix: string, exitCode = 1): never => { throw new TerminalError({ code: "RUNTIME_ERROR", title, cause, fix, exitCode }); };
  switch (outcome.kind) {
    case "removed": return outcome.removed
      ? { kind: "removed", agentId, text: `Removed the RPC file an older version saved for ${agentId}. Balchemy's connection stays as it was. If `
        + `your confirmed settings included that file, new buys wait until you confirm your settings again (balchemy runner owner-pin ${agentId}); `
        + `stop-loss and take-profit keep running.\n` }
      : { kind: "nothing", agentId, text: `No RPC file saved by an older version was found for ${agentId}. Nothing was changed.\n` };
    case "proof": return socketProofFailure(outcome.stop, agentId, title);
    case "cancelled": return stop("The passphrase prompt was closed. Nothing was changed.", `Check: balchemy runner rpc ${agentId} status`);
    case "unsupported": return stop("The running runner is an older version that cannot remove it. Nothing was changed.",
      "If you upgraded, run balchemy runner shutdown, then balchemy runner start, and try again.");
    case "unavailable": return stop("The local runner did not answer. Nothing was changed.", "Check: balchemy runner status.");
    case "unknown": throw new TerminalError({ code: "RUNTIME_OUTCOME_UNKNOWN", title: "Removal outcome unknown",
      cause: "The local runner did not confirm the removal. Nothing was resent.", fix: `Check: balchemy runner rpc ${agentId} status`, exitCode: 1 });
    case "refused": return stop(outcome.code === "invalid_request" ? "This runner keeps no own RPC to remove in its mode. Nothing was changed."
      : `The local runner returned ${outcome.code}. Nothing was changed.`, `Check: balchemy runner rpc ${agentId} status`,
      ["invalid_request", "unknown_agent", "profile_conflict", "instance_conflict"].includes(outcome.code) ? 2 : 1);
  }
}
