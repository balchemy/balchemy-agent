/** `balchemy runner rpc <agent> status`: Balchemy's Solana connection for this agent (read-only). D-20261129-20 (0.13.0): there is no
 * own-RPC option, so `set` is refused before anything is read or prompted. No command sends the daemon's local set frame any more (the
 * channel itself is unchanged, so an older CLI still parses its replies). An endpoint an older version stored is reported only as no
 * longer used; its URL is never shown, and its host only from an older runner's reply. */
import type { CliFlags } from "../cli-options.js";
import { TerminalError } from "../errors.js";
import { isId } from "./protocol.js";
import { knownRunnerAgents, runnerNotRunningError } from "./not-running.js";
import { readPrivateBrainTarget, type PrivateBrainTarget } from "./private-brain-client.js";
import type { PrivateSolanaRpcEndpoint } from "./private-solana-rpc.js";
import type { PrivateSolanaRpcStatus } from "./private-solana-rpc-settings.js";
import type { PrivateBalchemyRpcStatus } from "./private-balchemy-rpc.js";
import { PRIVATE_BALCHEMY_RPC_GATEWAY_ENABLED, type PrivateBalchemyGatewayReason,
  type PrivateBalchemyGatewayStatus } from "./private-balchemy-gateway.js";
import { parsePrivateSolanaRpcRequest, privateSolanaRpcBinding, requestPrivateSolanaRpc, validatePrivateSolanaRpcReply,
  type PrivateSolanaRpcChannelError, type PrivateSolanaRpcData, type PrivateSolanaRpcResponse,
  type PrivateSolanaRpcTransport } from "./private-solana-rpc-protocol.js";

export interface PrivateSolanaRpcCommandOptions {
  args: string[]; directory: string; interactive: boolean;
  flags: Pick<CliFlags, "json" | "ci" | "yes" | "force" | "dryRun" | "quiet">;
  write(text: string): void | Promise<void>;
  resolveTarget?(agentId: string): PrivateBrainTarget;
  transport?: PrivateSolanaRpcTransport;
}
export type RpcCommand = { agentId: string; action: "status" };
export type PrivateSolanaRpcStatusData = Extract<PrivateSolanaRpcData, { kind: "status" }>;
export type PrivateSolanaRpcCommandResult = PrivateSolanaRpcStatusData | { kind: "dry_run"; command: RpcCommand };

/** D-20261129-20: the refusal of `runner rpc <agent> set` (and of any URL argument). Nothing is echoed. */
export const PRIVATE_RPC_SET_REMOVED_TEXT = "There is no own-RPC setting any more: Balchemy provides the Solana connection for every agent "
  + "(Balchemy's RPC, checked against public Solana nodes from this computer).";
function invalid(): never {
  throw new TerminalError({ code: "RUNTIME_ERROR", title: "Invalid local RPC command",
    cause: `Use runner rpc <agent> status. ${PRIVATE_RPC_SET_REMOVED_TEXT}`,
    fix: "Run balchemy runner rpc <agent> status to see the connection. A URL argument is refused and never echoed.", exitCode: 2 });
}
export function parsePrivateSolanaRpcArguments(args: string[]): { command: RpcCommand } {
  const [agentId, action] = args; if (!isId(agentId)) invalid();
  if (args.length === 1 || (args.length === 2 && action === "status")) return { command: Object.freeze({ agentId, action: "status" }) };
  return invalid();
}
function unavailable(): never {
  throw new TerminalError({ code: "RUNTIME_ERROR", title: "Local RPC status unavailable",
    cause: "The selected runner could not return a validated connection status.",
    fix: "Inspect runner status and read the connection again.", exitCode: 1 });
}
function refused(code: PrivateSolanaRpcChannelError): never {
  throw new TerminalError({ code: "RUNTIME_ERROR", title: "Local RPC status unavailable", cause: `The local runner returned ${code}.`,
    fix: "Inspect runner status and read the connection again.", exitCode: ["invalid_request", "unknown_agent", "profile_conflict", "instance_conflict"].includes(code) ? 2 : 1 });
}
/** An older runner's (version 1) reply only: how that runner uses the endpoint it stored. */
function classLine(value: PrivateSolanaRpcEndpoint["class"]): string {
  return value === "public_shadow_only" ? "Class: public endpoint - shadow observation only; Balchemy's connection is used instead when it is ready."
    : "Class: owner-configured endpoint (this older runner uses it instead of Balchemy's connection, single source).";
}
/** D-20261129-20 (0.13.0): the status line of an endpoint an older version stored; this runner never reads it for RPC. */
export const PRIVATE_RPC_LEGACY_ENDPOINT_TEXT = "An RPC saved by an older version is no longer used.";
/** Owner text of `rpc_sources_disagree`: two Balchemy-provided sources answered differently. */
export const PRIVATE_RPC_SOURCES_DISAGREE_TEXT = "The two Balchemy-provided RPC sources disagreed (rpc_sources_disagree), so that step was stopped "
  + "and will be retried. New buys need both sources to agree; a sell goes ahead on one source only when the other does not answer.";
const PROVIDED_REASON_TEXT: Readonly<Record<string, string>> = {
  lease_unavailable: "waiting for this agent's Hub connection (start the runner and link the agent).",
  grant_pending: "being set up.",
  access_unavailable: "not offered by Balchemy right now; it is retried automatically every few minutes.",
  rate_limited: "temporarily rate limited; retrying.",
  request_failed: "could not be fetched; retrying.",
  grant_refused: "refused by this runner (a provider outside its fixed allow-list); retried automatically.",
  source_unavailable: "connected, but one provider is not answering right now (new buys wait; sells may go ahead on the other).",
  rpc_sources_disagree: PRIVATE_RPC_SOURCES_DISAGREE_TEXT,
  wrong_network: "refused by this runner: a provider endpoint is not on Solana mainnet (wrong_network); retried automatically.",
  rpc_source_lag_accepted: "one provider showed a finalized trade that landed while the other still had no record of it after repeated checks, "
    + "so the runner opened that position's stop-loss and take-profit on the one that showed it (rpc_source_lag_accepted; position openings only, never a sell or a new buy).",
};
/** The Balchemy-provided connection, display-safe: provider names and closed reasons only. */
export function privateBalchemyRpcLines(provided: PrivateBalchemyRpcStatus | undefined): string[] {
  if (!provided) return [];
  const head = provided.state === "ready" ? `Balchemy-provided connection: ready (${provided.providers.join(" and ")}, checked against each other).`
    : provided.state === "waiting" ? "Balchemy-provided connection: being set up." : "Balchemy-provided connection: unavailable.";
  const reason = provided.reason ? PROVIDED_REASON_TEXT[provided.reason] : undefined;
  return [head, ...(reason && provided.reason !== "grant_pending" ? [`  Note: ${reason}`] : [])];
}

/* A4a version 2 (PLAN-A4A §4.5): Balchemy's gateway checked against public Solana nodes (the witness) from the owner's computer. Static
 * strings follow PRIVATE_BALCHEMY_RPC_GATEWAY_ENABLED; status lines follow the reply (`gateway` or `provided`). No version 2 string
 * names a host, the gateway origin or a provider. */
const SUMMARY_V1 = "two independent providers";
const SUMMARY_V2 = "Balchemy's RPC, checked against public Solana nodes from this computer";
/** The parenthetical that says how Balchemy provides the connection. */
export function privateRpcConnectionSummary(gateway: boolean): string { return gateway ? SUMMARY_V2 : SUMMARY_V1; }
/** The `runner rpc status` intro line. */
export function privateRpcStatusIntro(gateway: boolean): string {
  return `Balchemy provides the Solana connection (${privateRpcConnectionSummary(gateway)}).`;
}
/** Version 2 owner text of `rpc_sources_disagree` (owner decision D5: on a sell the witness decides when it answers). */
export const PRIVATE_GATEWAY_SOURCES_DISAGREE_TEXT = "Balchemy's RPC and the public Solana nodes disagreed (rpc_sources_disagree). A new buy is "
  + "stopped and retried, because new buys need both to agree; a sell is not stopped by this: the public nodes decide when they answer, and "
  + "the disagreement is only reported.";
/** R7: what the public nodes see, without naming them. */
export const PRIVATE_GATEWAY_PRIVACY_TEXT = "Privacy: the public Solana nodes see this computer's IP address, the trading wallet and the tokens it "
  + "reads, as Balchemy's RPC does.";
const GATEWAY_REASON_TEXT: Readonly<Record<PrivateBalchemyGatewayReason, string>> = {
  lease_unavailable: "waiting for this agent's Hub connection (start the runner and link the agent).",
  grant_pending: "being set up.",
  access_unavailable: "not offered by Balchemy right now; it is retried automatically every few minutes.",
  rate_limited: "temporarily rate limited; retrying.",
  request_failed: "could not be fetched; retrying.",
  grant_refused: "refused by this runner (an access grant it could not verify); retried automatically.",
  rpc_sources_disagree: PRIVATE_GATEWAY_SOURCES_DISAGREE_TEXT,
  wrong_network: "refused by this runner: Balchemy's RPC is not on Solana mainnet (wrong_network), so it is not used; new buys wait, "
    + "sells continue on the public Solana nodes; checked again automatically.",
  rpc_source_lag_accepted: "the public Solana nodes showed a finalized trade that Balchemy's RPC still had no record of after repeated checks, "
    + "so the runner opened that position's stop-loss and take-profit on the public nodes' answer (rpc_source_lag_accepted; position openings "
    + "only, never a sell or a new buy).",
  gateway_unavailable: "Balchemy's RPC is not usable right now (not answering or not checked yet); new buys wait, sells continue on the "
    + "public Solana nodes; retried automatically.",
  token_expired: "this runner's access to Balchemy's RPC expired and is being renewed; new buys wait, sells continue on the public Solana nodes.",
  witness_unavailable: "the public Solana nodes this computer checks against are not answering, so new buys and sells wait until they answer "
    + "(nothing is trusted to Balchemy's RPC alone); retried automatically.",
  witness_limited: "the public Solana nodes are rate limiting this computer; checks are slower and sells go first.",
  witness_wrong_network: "a public Solana node answered for another network and is not used until it answers for Solana mainnet again "
    + "(checked every 10 minutes).",
  gateway_mismatch: "Balchemy's RPC moved to an address this runner version does not accept (gateway_mismatch); update balchemy and restart "
    + "the runner to keep using it.",
  upgrade_required: "Balchemy's RPC no longer accepts this runner version (upgrade_required); update balchemy and restart the runner.",
};
const GATEWAY_STATE_TEXT: Readonly<Record<PrivateBalchemyGatewayStatus["gateway"], string>> = {
  up: "answering", down: "not usable right now (retried automatically)", expired: "access expired (being renewed)",
  unverified: "being checked", none: "not connected",
};
const WITNESS_STATE_TEXT: Readonly<Record<PrivateBalchemyGatewayStatus["witness"], string>> = {
  up: "answering", limited: "rate limited (slower; sells go first)", down: "not answering (new buys and sells wait)",
};
/** The version 2 Balchemy-provided connection, display-safe: closed states and reasons only (never a host, origin or token). The head
 * reads `gateway` and `witness`, never `state` alone: a held grant whose token expired is not ready. */
export function privateBalchemyGatewayLines(status: PrivateBalchemyGatewayStatus | undefined): string[] {
  if (!status) return [];
  const usable = status.state === "ready" && status.gateway === "up" && status.witness !== "down";
  const head = usable ? `Balchemy-provided connection: ready (${SUMMARY_V2}).`
    : status.state === "ready" ? "Balchemy-provided connection: limited." : status.state === "waiting" ? "Balchemy-provided connection: being set up."
      : "Balchemy-provided connection: unavailable.";
  const parts = status.state === "ready" ? [`  Balchemy's RPC: ${GATEWAY_STATE_TEXT[status.gateway]}.`,
    `  Independent check (public Solana nodes): ${WITNESS_STATE_TEXT[status.witness]}.`] : [];
  const reason = status.reason && status.reason !== "grant_pending" ? GATEWAY_REASON_TEXT[status.reason] : undefined;
  return [head, ...parts, ...(reason ? [`  Note: ${reason}`] : []), `  ${PRIVATE_GATEWAY_PRIVACY_TEXT}`];
}
/** Version 1 or version 2 status lines from one status reply; when it carries neither, the compiled mode picks the intro. */
function balchemyLines(data: { provided?: PrivateBalchemyRpcStatus; gateway?: PrivateBalchemyGatewayStatus } | undefined): { gateway: boolean; lines: string[] } {
  if (data?.gateway) return { gateway: true, lines: privateBalchemyGatewayLines(data.gateway) };
  if (data?.provided) return { gateway: false, lines: privateBalchemyRpcLines(data.provided) };
  return { gateway: PRIVATE_BALCHEMY_RPC_GATEWAY_ENABLED, lines: [] };
}
/** 0.13.0 conformance review 17 (UX spec 2.11, 7.1): one line that says why Balchemy's connection is not ready, from a status reply (version
 * 1 or 2): the first note of its status lines (privateBalchemyRpcLines, privateBalchemyGatewayLines), else its state. Undefined while it is
 * ready or when the reply carries neither. Closed text only (never a host, origin or token). */
export function privateBalchemyConnectionReason(data: { provided?: PrivateBalchemyRpcStatus; gateway?: PrivateBalchemyGatewayStatus } | undefined): string | undefined {
  const { lines } = balchemyLines(data);
  const head = lines[0];
  if (head === undefined || head.includes(": ready (")) return undefined;
  const note = lines.find((line) => line.startsWith("  Note: "));
  if (note) return `Balchemy's connection: ${note.slice("  Note: ".length).trim().replace(/\.$/, "")}`;
  return `Balchemy's connection is ${head.replace(/^Balchemy-provided connection: /, "").replace(/\.$/, "")}`;
}
export async function runPrivateSolanaRpcCommand(options: PrivateSolanaRpcCommandOptions): Promise<PrivateSolanaRpcCommandResult> {
  const { command } = parsePrivateSolanaRpcArguments(options.args);
  if (options.flags.yes || options.flags.force || options.flags.quiet) invalid();
  if (options.flags.dryRun) return { kind: "dry_run", command };
  let target: PrivateBrainTarget;
  try { target = Object.freeze({ ...(options.resolveTarget ? options.resolveTarget(command.agentId)
    : readPrivateBrainTarget(options.directory, command.agentId)) }); }
  catch { throw runnerNotRunningError(command.agentId, knownRunnerAgents(options.directory)); }
  if (target.agentId !== command.agentId) invalid();
  const transport = options.transport ?? requestPrivateSolanaRpc;
  const read = parsePrivateSolanaRpcRequest({ ...privateSolanaRpcBinding(target), action: "status" });
  let response: PrivateSolanaRpcResponse;
  try { response = validatePrivateSolanaRpcReply(read, await transport(target.socketPath, read)); } catch { return unavailable(); }
  if (!response.ok) return refused(response.error);
  if (response.data.kind !== "status") return unavailable();
  return response.data;
}
/** 0.13.0 E5 M1/U5: an endpoint file an older version stored that cannot be read (gateway mode only): new buys wait until it is removed. */
export function privateRpcUnreadableText(agentId: string): string {
  return `An RPC file saved by an older version cannot be read, so new buys wait. Stop-loss and take-profit keep running. Remove it: `
    + `balchemy runner rpc ${agentId} remove (asks your trading wallet passphrase).`;
}
/** A version 2 reply (`gateway`): the stored endpoint is only named as no longer used, and an unreadable one with its remove command. A
 * version 1 reply (an older runner still running) shows how that runner uses it, as before. */
function statusLines(status: PrivateSolanaRpcStatus, data: { provided?: PrivateBalchemyRpcStatus; gateway?: PrivateBalchemyGatewayStatus } | undefined,
  agentId: string): string[] {
  const endpoint = status.endpoint;
  const { gateway, lines: balchemy } = balchemyLines(data);
  const intro = privateRpcStatusIntro(gateway);
  if (status.unreadable === true) return [intro, ...balchemy, privateRpcUnreadableText(agentId)];
  if (gateway) return [intro, ...balchemy, ...(endpoint ? [PRIVATE_RPC_LEGACY_ENDPOINT_TEXT] : [])];
  if (!endpoint) return [intro, ...balchemy];
  if (endpoint.class !== "owner_configured") return [intro, ...balchemy, `Saved RPC host: ${endpoint.host}`, classLine(endpoint.class), `Endpoint revision: ${endpoint.revision}`];
  return [`Host: ${endpoint.host}`, `Transport: ${endpoint.transport === "https" ? "https" : "http (numeric loopback only)"}`,
    classLine(endpoint.class), `Endpoint revision: ${endpoint.revision}`];
}
export function formatPrivateSolanaRpcResult(result: PrivateSolanaRpcCommandResult, agentId: string): string {
  if (result.kind === "dry_run") return "Read-only RPC preview; no connection or changes made.\n";
  return [`Solana connection for ${agentId}`, ...statusLines(result.status, result, agentId), ""].join("\n");
}
