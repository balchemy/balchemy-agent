/** Review I3 (D-20261203-17): `balchemy runner chat-exits <agent>` lists the agent's standing chat exits (their `cx_` ids; read-only, no
 * passphrase), and `balchemy runner chat-exits <agent> withdraw <cx_id|all>` withdraws one, or all of them (the recover of a
 * `chat_exits_unverified` hold), with the trading-wallet passphrase over the owner's local socket (a hidden prompt, never echoed or kept).
 * A withdrawal only removes sell authority: nothing is bought, sold or signed. 0.13.0 U5 (D-20261203-19 (2), D-20261205-04): the command
 * is reachable while chat exits OR AI sells are on (PRIVATE_CHAT_EXITS_ENABLED or PRIVATE_MODEL_EXITS_ENABLED), the same gate the daemon
 * serves both frames under, since the reviewer reads stored exits whenever AI sells are on. With both off it only says so and sends nothing;
 * the daemon refuses both frames then too. */
import { randomUUID } from "node:crypto";
import type { CliFlags } from "../cli-options.js";
import { TerminalError } from "../errors.js";
import { isId } from "./protocol.js";
import { knownRunnerAgents, runnerNotRunningError } from "./not-running.js";
import { readPrivateBrainTarget, requestPrivateBrain, type PrivateBrainTarget } from "./private-brain-client.js";
import { parsePrivateBrainRequest, type PrivateBrainChatExitItem, type PrivateBrainRequest, type PrivateBrainResponse,
  type PrivateChatExitWithdrawRefusal } from "./private-brain-protocol.js";
import { PRIVATE_CHAT_EXITS_ENABLED } from "./private-chat-plans.js";
import { PRIVATE_JUDGMENT_CAPABILITIES } from "./private-judgment.js";
import { exchangeWithSocketProof, socketProofFailure, socketProofUnlock, type SocketProofOutcome, type SocketProofSecret } from "./private-socket-proof-client.js";
import type { PrivateTradingWalletTransport } from "./private-trading-keystore-client.js";

export const RUNNER_CHAT_EXITS_USAGE = "Use runner chat-exits <agent> to list them, or runner chat-exits <agent> withdraw <cx_id|all>.";
export type PrivateChatExitCommand = { agentId: string; action: "list" } | { agentId: string; action: "withdraw"; exitId: string };
export type PrivateChatExitCommandResult = { kind: "off"; command: PrivateChatExitCommand } | { kind: "dry_run"; command: PrivateChatExitCommand }
  | { kind: "list"; agentId: string; exits: readonly PrivateBrainChatExitItem[] } | { kind: "withdrawn"; agentId: string; exitId: string; ids: readonly string[] };
export interface PrivateChatExitCommandOptions {
  args: string[]; directory: string;
  flags: Pick<CliFlags, "json" | "dryRun">;
  /** Test-only seam (the chat exits OR AI sells gate, privateChatExitCommandsOn): host code never passes it. */
  enabled?: boolean;
  resolveTarget?(agentId: string): PrivateBrainTarget;
  transport?: (socketPath: string, input: PrivateBrainRequest) => Promise<PrivateBrainResponse>;
  /** The hidden trading-wallet passphrase prompt (a real terminal only); null or absent: no prompt, so a withdrawal ends with its plain text. */
  proofSecret?: SocketProofSecret | null;
  walletTransport?: PrivateTradingWalletTransport;
}

function invalid(): never {
  throw new TerminalError({ code: "RUNTIME_ERROR", title: "Invalid chat exits command", cause: RUNNER_CHAT_EXITS_USAGE,
    fix: "A chat exit id is cx_ followed by 24 lowercase hex characters, as runner chat-exits <agent> lists it.", exitCode: 2 });
}
export function parsePrivateChatExitArguments(args: string[]): PrivateChatExitCommand {
  const [agentId] = args;
  if (!isId(agentId)) invalid();
  if (args.length === 1) return Object.freeze({ agentId, action: "list" });
  const exitId = args[2];
  if (args.length !== 3 || args[1] !== "withdraw" || typeof exitId !== "string" || (exitId !== "all" && !/^cx_[0-9a-f]{24}$/.test(exitId))) invalid();
  return Object.freeze({ agentId, action: "withdraw", exitId });
}

const REFUSAL_TEXT: Readonly<Record<PrivateChatExitWithdrawRefusal, string>> = Object.freeze({
  exit_not_found: "No standing chat exit has that id on this runner.",
  already_withdrawn: "That chat exit was already withdrawn.",
  chat_exits_unverified: "A stored chat exit failed its check, so none can be listed or withdrawn one by one. Withdraw them all instead: "
    + "balchemy runner chat-exits <agent> withdraw all.",
  wallet_locked: "The trading wallet is locked, so the chat exits cannot be checked. Unlock it (balchemy runner wallet <agent> unlock), then try again.",
  exits_unavailable: "This version of the runner has no automatic exits, so it keeps no chat exits.",
});
function refused(code: PrivateChatExitWithdrawRefusal, agentId: string, withdraw: boolean): never {
  throw new TerminalError({ code: "RUNTIME_ERROR", title: withdraw ? "Chat exit not withdrawn" : "Chat exits not listed",
    cause: REFUSAL_TEXT[code].split("<agent>").join(agentId), fix: withdraw ? "Nothing was changed." : "Nothing was changed; nothing was read back.",
    exitCode: code === "exit_not_found" || code === "already_withdrawn" ? 2 : 1 });
}

/** The gate of both frames, as the daemon reads it: chat exits on, or AI sells on (the reviewer reads stored exits then; the daemon's
 * privatePositionReviewsOn of the compiled capabilities is this same `modelExits` value). */
export function privateChatExitCommandsOn(): boolean { return PRIVATE_CHAT_EXITS_ENABLED || PRIVATE_JUDGMENT_CAPABILITIES.modelExits === true; }
export async function runPrivateChatExitCommand(options: PrivateChatExitCommandOptions): Promise<PrivateChatExitCommandResult> {
  const command = parsePrivateChatExitArguments(options.args);
  // With chat exits and AI sells both off no exit is ever read and the daemon refuses both frames: nothing is sent.
  if (!(options.enabled ?? privateChatExitCommandsOn())) return { kind: "off", command };
  if (options.flags.dryRun) return { kind: "dry_run", command };
  let target: PrivateBrainTarget;
  try { target = Object.freeze({ ...(options.resolveTarget ? options.resolveTarget(command.agentId) : readPrivateBrainTarget(options.directory, command.agentId)) }); }
  catch { throw runnerNotRunningError(command.agentId, knownRunnerAgents(options.directory)); }
  if (target.agentId !== command.agentId) invalid();
  const transport = options.transport ?? requestPrivateBrain;
  const binding = { channel: "private_brain" as const, version: 1 as const, localProfileId: target.localProfileId, instanceId: target.instanceId,
    agentId: target.agentId };
  const lost = (withdraw: boolean): never => {
    throw new TerminalError({ code: withdraw ? "RUNTIME_OUTCOME_UNKNOWN" : "RUNTIME_ERROR", title: withdraw ? "Withdrawal outcome unknown" : "Chat exits unavailable",
      cause: withdraw ? "The local runner did not confirm the withdrawal. Nothing was resent." : "The local runner did not answer.",
      fix: `Check: balchemy runner chat-exits ${command.agentId}`, exitCode: 1 });
  };
  const daemonError = (error: string, withdraw: boolean): never => {
    const off = error === "invalid_request";
    throw new TerminalError({ code: "RUNTIME_ERROR", title: withdraw ? "Chat exit not withdrawn" : "Chat exits not listed",
      cause: off ? "The running runner does not take chat exit commands (its version keeps no chat exits)." : `The local runner returned ${error}.`,
      fix: off ? "Nothing was changed. If you upgraded, run balchemy runner shutdown, then balchemy runner start." : "Nothing was changed. Check: balchemy runner status.",
      exitCode: 1 });
  };
  if (command.action === "list") {
    let response: PrivateBrainResponse;
    try { response = await transport(target.socketPath, parsePrivateBrainRequest({ ...binding, id: randomUUID(), action: "chat_exit_list" })); }
    catch { return lost(false); }
    if (!response.ok) return daemonError(response.error, false);
    if (!("chatExits" in response) || !response.chatExits) return lost(false);
    const answer = response.chatExits;
    if (answer.state === "refused") return refused(answer.code, command.agentId, false);
    if (answer.state !== "standing") return lost(false);
    return { kind: "list", agentId: command.agentId, exits: answer.exits };
  }
  const exitId = command.exitId;
  // A raising one-shot frame: the daemon answers proof_required first, then the hidden prompt asks the trading-wallet passphrase once.
  const build = (walletPassphrase?: string): PrivateBrainRequest => parsePrivateBrainRequest({ ...binding, id: randomUUID(), action: "chat_exit_withdraw",
    exitId, ...(walletPassphrase !== undefined ? { walletPassphrase } : {}) });
  let outcome: SocketProofOutcome<PrivateBrainResponse>;
  try {
    outcome = await exchangeWithSocketProof({ build, send: (request) => transport(target.socketPath, request),
      error: (reply) => (reply.ok ? undefined : reply.error), secret: options.proofSecret ?? null, unlock: socketProofUnlock(target, options.walletTransport) });
  } catch { return lost(true); }
  if (outcome.kind === "cancelled") {
    throw new TerminalError({ code: "RUNTIME_ERROR", title: "Chat exit not withdrawn", cause: "The passphrase prompt was closed. Nothing was changed.",
      fix: `List them: balchemy runner chat-exits ${command.agentId}`, exitCode: 1 });
  }
  if (outcome.kind !== "response") return socketProofFailure(outcome, command.agentId, "Chat exit not withdrawn");
  const response = outcome.response;
  if (!response.ok) return daemonError(response.error, true);
  if (!("chatExits" in response) || !response.chatExits) return lost(true);
  const answer = response.chatExits;
  if (answer.state === "refused") return refused(answer.code, command.agentId, true);
  if (answer.state !== "withdrawn") return lost(true);
  return { kind: "withdrawn", agentId: command.agentId, exitId, ids: answer.ids };
}

const AFTER_TEXT = { this_buy: "after the buy", held_position: "while you hold it" } as const;
const SHARE_TEXT = { 2500: "a quarter", 5000: "half", 10000: "all" } as const;
export function formatPrivateChatExitResult(result: PrivateChatExitCommandResult): string {
  if (result.kind === "off") return "This version keeps no chat exits (chat exits and AI sells are both off), so there is nothing to list or withdraw. Nothing was sent.\n";
  if (result.kind === "dry_run") return result.command.action === "list" ? "Read-only chat exits preview; no connection made.\n"
    : `Withdrawal preview: ${result.command.exitId}. Nothing was changed.\n`;
  if (result.kind === "withdrawn") {
    const lines = result.ids.length === 0 ? [result.exitId === "all" ? "No standing chat exit was left to withdraw." : "Nothing was withdrawn."]
      : [`Withdrawn: ${result.ids.join(", ")}.`, "Your AI model no longer sells on them; any AI sell already proposed under them was dropped."];
    return [`Chat exits for ${result.agentId}`, ...lines, "Your stop-loss and take-profit are unchanged.", ""].join("\n");
  }
  if (result.exits.length === 0) return `Chat exits for ${result.agentId}\nNo standing chat exit.\n`;
  const lines = [`Chat exits for ${result.agentId}`];
  for (const item of result.exits) {
    lines.push(`  ${item.id}  sells ${SHARE_TEXT[item.sellBps]} of ${item.mint} ${AFTER_TEXT[item.after]}, set ${new Date(item.createdAt).toISOString()}`);
  }
  lines.push(`Withdraw one: balchemy runner chat-exits ${result.agentId} withdraw <cx_id>   All: balchemy runner chat-exits ${result.agentId} withdraw all`, "");
  return lines.join("\n");
}
