/** A2 T7: the client side of the owner-local `private_guardrails` channel (private-guardrails-protocol.ts): one bounded exchange on the
 * owner's 0600 socket, the reply validated against exactly the frame that was sent (same binding, the data kind that action answers). A
 * changing frame whose reply is lost is `outcome_unknown` and is never sent again by this module (the caller reads the status first).
 * A passphrase only travels inside the frame the socket-proof exchange builds; it is never logged, stored or returned. */
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { SOCKET_PROOF_CLIENT_TIMEOUT_MS } from "./private-socket-proof.js";
import { encodeFrame, FrameReader } from "./protocol.js";
import type { PrivateBrainTarget } from "./private-brain-client.js";
import { parsePrivateGuardrailsRequest, parsePrivateGuardrailsResponse, type PrivateGuardrailsBinding, type PrivateGuardrailsData,
  type PrivateGuardrailsRequest, type PrivateGuardrailsResponse } from "./private-guardrails-protocol.js";

export class PrivateGuardrailsTransportError extends Error {
  constructor(readonly code: "connection_unavailable" | "outcome_unknown") { super(`Local guardrails ${code}`); this.name = "PrivateGuardrailsTransportError"; }
}
export type PrivateGuardrailsClient = (socketPath: string, request: PrivateGuardrailsRequest) => Promise<PrivateGuardrailsResponse>;

/** Frames that change something: a lost reply is an unknown outcome (a status, a preview or a poll is safe to read again). */
const CHANGING: ReadonlySet<PrivateGuardrailsRequest["action"]> = new Set(["request", "tighten", "relax_within_signed", "settle_unaccounted", "rebuild_usage"]);
/** The daemon's recovery read and create (spaced and bounded) run inside `request` and `poll`. */
const SLOW_MS = 45_000;
const READ_MS = 5_000;
const KIND: Readonly<Record<PrivateGuardrailsRequest["action"], PrivateGuardrailsData["kind"]>> = Object.freeze({ status: "status", request: "link",
  poll: "poll", tighten: "applied", relax_within_signed: "applied", settle_unaccounted: "usage", rebuild_usage: "usage", stop_preview: "stop_preview" });

export function privateGuardrailsBinding(target: PrivateBrainTarget): PrivateGuardrailsBinding {
  return { channel: "private_guardrails", version: 1, id: randomUUID(), localProfileId: target.localProfileId, instanceId: target.instanceId, agentId: target.agentId };
}
/** The reply to exactly this frame (binding and data kind); anything else throws. */
export function validatePrivateGuardrailsReply(request: PrivateGuardrailsRequest, value: unknown): PrivateGuardrailsResponse {
  const response = parsePrivateGuardrailsResponse(value);
  if (response.id !== request.id || response.localProfileId !== request.localProfileId || response.instanceId !== request.instanceId
    || response.agentId !== request.agentId) throw new Error("Invalid private guardrails reply");
  if (response.ok && response.data.kind !== KIND[request.action]) throw new Error("Invalid private guardrails reply");
  if (response.ok && response.data.kind === "link" && request.action === "request"
    && JSON.stringify(response.data.link.limits) !== JSON.stringify(request.limits)) throw new Error("Invalid private guardrails reply");
  return response;
}

/** One bounded owner-socket exchange (the socket and its directory must be the owner's own, 0600 / 0700, no symbolic link). */
export async function requestPrivateGuardrails(socketPath: string, input: PrivateGuardrailsRequest): Promise<PrivateGuardrailsResponse> {
  const request = parsePrivateGuardrailsRequest(input);
  try {
    const directory = fs.lstatSync(path.dirname(socketPath)); const socket = fs.lstatSync(socketPath);
    if (directory.isSymbolicLink() || !directory.isDirectory() || socket.isSymbolicLink() || !socket.isSocket()
      || (directory.mode & 0o077) !== 0 || (socket.mode & 0o077) !== 0
      || (process.getuid && (directory.uid !== process.getuid() || socket.uid !== process.getuid()))) throw new Error("Unsafe socket");
  } catch { throw new PrivateGuardrailsTransportError("connection_unavailable"); }
  const timeout = request.action === "request" || request.action === "poll" ? SLOW_MS
    : Object.hasOwn(request, "passphrase") || CHANGING.has(request.action) ? SOCKET_PROOF_CLIENT_TIMEOUT_MS : READ_MS;
  return new Promise<PrivateGuardrailsResponse>((resolve, reject) => {
    const socket = net.createConnection({ path: socketPath }); const reader = new FrameReader();
    let sent = false; let settled = false;
    const fail = (): void => {
      if (settled) return; settled = true; clearTimeout(deadline); socket.destroy();
      reject(new PrivateGuardrailsTransportError(sent && CHANGING.has(request.action) ? "outcome_unknown" : "connection_unavailable"));
    };
    const deadline = setTimeout(fail, timeout);
    socket.once("close", fail); socket.on("error", fail);
    socket.on("connect", () => { sent = true; socket.end(encodeFrame(request)); });
    socket.on("data", (chunk: Buffer) => { try { reader.push(chunk); } catch { fail(); } });
    socket.on("end", () => {
      if (settled) return;
      try {
        const response = validatePrivateGuardrailsReply(request, reader.finish());
        settled = true; clearTimeout(deadline); socket.destroy(); resolve(response);
      } catch { fail(); }
    });
  });
}
