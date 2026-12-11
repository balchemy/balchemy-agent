import * as fs from "node:fs";
import * as path from "node:path";
import * as net from "node:net";
import { randomUUID } from "node:crypto";
import { readLocalProfile, readDaemonMetadata, inspectDirectory } from "./metadata.js";
import { encodeFrame, FrameReader, isId } from "./protocol.js";
import { SOCKET_PROOF_CLIENT_TIMEOUT_MS } from "./private-socket-proof.js";
import { parsePrivateBrainRequest, parsePrivateBrainResponse, privateBrainSuccess,
  type PrivateBrainAdhocOutcomes, type PrivateBrainEngineStatus, type PrivateBrainRequest, type PrivateBrainResponse } from "./private-brain-protocol.js";
import { PRIVATE_CHAT_PLAN_APPROVAL_TTL_MS, privateChatPlanApprovalDigest, privateChatPlanView,
  type PrivateChatPlanExitData, type PrivateChatPlanRecord, type PrivateChatPlanRefusal } from "./private-chat-plans.js";

export class PrivateBrainTransportError extends Error {
  constructor(readonly code: "connection_unavailable" | "outcome_unknown", readonly operationId?: string) {
    super(`Local conversation ${code}`); this.name = "PrivateBrainTransportError";
  }
}
export interface PrivateBrainTarget { socketPath: string; localProfileId: string; instanceId: string; agentId: string }

/** Read-only target discovery; the daemon independently validates every binding. */
export function readPrivateBrainTarget(directory: string, agentId: string): PrivateBrainTarget {
  try {
    if (!isId(agentId)) throw new Error("invalid agent");
    const resolved = inspectDirectory(directory);
    if (!resolved) throw new Error("missing directory");
    const profile = readLocalProfile(resolved);
    const metadata = profile ? readDaemonMetadata(resolved, profile) : undefined;
    if (!profile || !metadata) throw new Error("missing metadata");
    return { socketPath: path.join(resolved, "control.sock"), localProfileId: profile.localProfileId,
      instanceId: metadata.instanceId, agentId };
  } catch { throw new PrivateBrainTransportError("connection_unavailable"); }
}

/** 0.13.0: the daemon's in-memory engine status (read-only). Undefined when it cannot be read, including from a runner before 0.13.0
 * (it refuses the action as invalid_request): the cockpit then shows no status line. */
export async function readPrivateEngineStatus(directory: string, agentId: string): Promise<PrivateBrainEngineStatus | undefined> {
  try {
    const target = readPrivateBrainTarget(directory, agentId);
    const response = await requestPrivateBrain(target.socketPath, { channel: "private_brain", version: 1, id: randomUUID(),
      localProfileId: target.localProfileId, instanceId: target.instanceId, agentId, action: "engine_status" });
    return response.ok && "engine" in response && response.engine ? response.engine : undefined;
  } catch { return undefined; }
}
/** 0.13.0 B3 (R3-6): the per-row outcome of one plan's approved one-off buys (read-only). Undefined when it cannot be read, including from a
 * runner before 0.13.0 (it refuses the unknown action or drops the frame): the card then shows no outcome line. */
export async function readPrivateAdhocOutcomes(directory: string, agentId: string, planId: string): Promise<PrivateBrainAdhocOutcomes | undefined> {
  try {
    const target = readPrivateBrainTarget(directory, agentId);
    const response = await requestPrivateBrain(target.socketPath, { channel: "private_brain", version: 1, id: randomUUID(),
      localProfileId: target.localProfileId, instanceId: target.instanceId, agentId, action: "adhoc_outcomes", planId });
    return response.ok && "adhocOutcomes" in response && response.adhocOutcomes ? response.adhocOutcomes : undefined;
  } catch { return undefined; }
}

/** 0.13.0 B3 (R3-6, D-20261203-09 (1), D-20261204-03 (2)): the owner's typed yes on one row of a chat plan the card shows: `plan_approve` with
 * the typed word, the trading-wallet passphrase (the owner socket's proof; never stored, logged or echoed) and the row's approval digest,
 * computed here from the same record with privateChatPlanApprovalDigest. Nothing is sent when the row's 2-minute window (the plan's
 * createdAt plus PRIVATE_CHAT_PLAN_APPROVAL_TTL_MS, read on this computer's clock) has already ended (`approval_expired`), or the record
 * cannot be shown (`plan_unreadable`) or has no such row (`row_mismatch`): those answer as a plan refusal built here, so the card reads one
 * shape. The daemon checks the window, the digests, the proof and every gate again; this check only avoids asking for a passphrase that
 * cannot count. A transport failure throws PrivateBrainTransportError (`outcome_unknown` once the frame was sent: read the plan back). */
export interface PrivateChatPlanApproveInput {
  readonly record: PrivateChatPlanRecord; readonly rowIndex: number; readonly typed: string; readonly walletPassphrase: string;
  readonly exitData?: PrivateChatPlanExitData | null;
}
/** The row fields of the plan_approve frame for one shown row, or the local refusal that sends nothing (pure; see approvePrivateChatPlanRow). */
export function privateChatPlanApproveFields(record: PrivateChatPlanRecord, rowIndex: number, exitData: PrivateChatPlanExitData | null, nowMs: number):
  { readonly refused: PrivateChatPlanRefusal } | { readonly planId: string; readonly planDigest: string; readonly rowIndex: number; readonly stepId: string;
    readonly approvalDigest: string; readonly exitData: PrivateChatPlanExitData | null } {
  const view = privateChatPlanView(record, nowMs);
  if (!view) return { refused: "plan_unreadable" };
  const step = Number.isSafeInteger(rowIndex) ? view.steps[rowIndex] : undefined;
  const approvalDigest = privateChatPlanApprovalDigest(view, rowIndex, exitData);
  if (!step || !approvalDigest) return { refused: "row_mismatch" };
  if (!(nowMs < record.createdAt + PRIVATE_CHAT_PLAN_APPROVAL_TTL_MS)) return { refused: "approval_expired" };
  return { planId: record.planId, planDigest: record.planDigest, rowIndex, stepId: step.stepId, approvalDigest, exitData };
}
export async function approvePrivateChatPlanRow(directory: string, agentId: string, input: PrivateChatPlanApproveInput,
  nowMs: number = Date.now()): Promise<PrivateBrainResponse> {
  const target = readPrivateBrainTarget(directory, agentId);
  const binding = { channel: "private_brain" as const, version: 1 as const, id: randomUUID(), localProfileId: target.localProfileId,
    instanceId: target.instanceId, agentId };
  const fields = privateChatPlanApproveFields(input.record, input.rowIndex, input.exitData ?? null, nowMs);
  if ("refused" in fields) {
    return privateBrainSuccess({ ...binding, action: "plan_read", planId: input.record.planId }, { plan: { state: "refused", code: fields.refused } });
  }
  return requestPrivateBrain(target.socketPath, { ...binding, action: "plan_approve", ...fields, typed: input.typed, walletPassphrase: input.walletPassphrase });
}

/** L4: the client deadline of one `setup_interpret` request: the daemon aborts the interpret call after 60 seconds, plus a margin. */
export const PRIVATE_BRAIN_INTERPRET_CLIENT_TIMEOUT_MS = 70_000;
/** No implicit retries, transcript logging, environment imports or key storage. */
export async function requestPrivateBrain(socketPath: string, input: PrivateBrainRequest): Promise<PrivateBrainResponse> {
  // Every field is primitive. Pin the validated operation before connecting;
  // later edits to the caller's object must not change its job or credential.
  const request = Object.freeze({ ...parsePrivateBrainRequest(input) }) as PrivateBrainRequest;
  try {
    const directory = fs.lstatSync(path.dirname(socketPath));
    const socket = fs.lstatSync(socketPath);
    if (directory.isSymbolicLink() || !directory.isDirectory() || socket.isSymbolicLink() || !socket.isSocket()
      || (directory.mode & 0o077) !== 0 || (socket.mode & 0o077) !== 0
      || (process.getuid && (directory.uid !== process.getuid() || socket.uid !== process.getuid()))) throw new Error("unsafe socket");
  } catch { throw new PrivateBrainTransportError("connection_unavailable"); }
  return new Promise<PrivateBrainResponse>((resolve, reject) => {
    const socket = net.createConnection({ path: socketPath });
    const reader = new FrameReader();
    let sent = false; let settled = false;
    const fail = (): void => {
      if (settled) return;
      settled = true; socket.destroy();
      reject(new PrivateBrainTransportError(sent && request.action !== "chat_read" && request.action !== "model_status" && request.action !== "chat_exit_list"
        && request.action !== "engine_status" && request.action !== "adhoc_outcomes"
        ? "outcome_unknown" : "connection_unavailable", request.id));
    };
    // A2a: a model change that carries the trading-wallet proof waits for the daemon's proof deadline. L4: a setup interpret call waits for
    // the daemon's own interpret deadline (one model call and its one corrective retry); every other request keeps 3 seconds.
    const deadline = setTimeout(fail, Object.hasOwn(request, "walletPassphrase") ? SOCKET_PROOF_CLIENT_TIMEOUT_MS
      : request.action === "setup_interpret" ? PRIVATE_BRAIN_INTERPRET_CLIENT_TIMEOUT_MS : 3_000);
    socket.once("close", () => { clearTimeout(deadline); fail(); });
    socket.on("error", fail);
    socket.on("connect", () => { sent = true; socket.end(encodeFrame(request)); });
    socket.on("data", (chunk: Buffer) => { try { reader.push(chunk); } catch { fail(); } });
    socket.on("end", () => {
      if (settled) return;
      try {
        const response = parsePrivateBrainResponse(reader.finish());
        const modelRequest = request.action.startsWith("model_");
        // Review I3: a chat exit request is answered with `chatExits`, never a job. L3/L5: a setup interpret request with `interpret`, a
        // plan request with `plan` (the daemon's success payload of each action, private-brain-service.ts).
        const expected = modelRequest ? "model" : request.action === "chat_exit_withdraw" || request.action === "chat_exit_list" ? "chatExits"
          : request.action === "setup_interpret" ? "interpret" : request.action.startsWith("plan_") ? "plan"
            : request.action === "engine_status" ? "engine" : request.action === "adhoc_outcomes" ? "adhocOutcomes" : "job";
        if (response.id !== request.id || response.agentId !== request.agentId
          || response.localProfileId !== request.localProfileId || response.instanceId !== request.instanceId
          || (response.ok && !(expected in response))
          || (response.ok && "job" in response && response.job && (modelRequest || !("jobId" in request) || response.job.jobId !== request.jobId))) {
          fail(); return;
        }
        settled = true; clearTimeout(deadline); socket.destroy(); resolve(response);
      } catch { fail(); }
    });
  });
}
