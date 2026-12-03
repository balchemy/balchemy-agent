/** A2a (plan section A5, amendments decision 1): the client side of the socket proof. One owner change goes through
 * `exchangeWithSocketProof`:
 * 1. the frame is sent WITHOUT the proof field (a frame that raises nothing, or a daemon that does not require it, applies as before);
 * 2. on a validated `proof_required` reply the owner's trading-wallet passphrase is asked through the caller's own hidden prompt (or the
 *    passphrase this card already holds, decision 1) and the frame is sent again with a FRESH frame id and the same operation id;
 * 3. on `wallet_locked` the wallet is unlocked with that passphrase first (keystore IPC), then the frame is sent again with it;
 * 4. `passphrase_rejected` and `proof_throttled` end with a plain message; a transport failure is never retried (the caller decides
 *    what an unknown outcome means); at most three frames are sent.
 * The typed confirmation phrase of every command stays BEFORE the first send (the callers ask it first, unchanged).
 * The passphrase is a local variable of one exchange only: it is never written, logged, stored, returned, placed in history, rows, model
 * memory, a result object or an error message, and a thrown error never carries it. The one exception is the cockpit's session
 * (K5, owner decision of 27 Nov 2026): a hidden prompt may carry a `SocketProofSession`, the passphrase this cockpit process already
 * verified in this run. The exchange then offers it first like a `known` one (a refusal drops it and asks the prompt once), and hands back
 * a passphrase the daemon accepted. The session lives in the cockpit process's memory only (never on disk, in a log or in a message). */
import { TerminalError } from "../errors.js";
import type { PrivateBrainTarget } from "./private-brain-client.js";
import { privateTradingWalletBinding, PrivateTradingWalletTransportError, requestPrivateTradingWallet,
  type PrivateTradingWalletTransport } from "./private-trading-keystore-client.js";
import { isTradingWalletPassphrase, parsePrivateTradingWalletRequest, validatePrivateTradingWalletReply,
  type PrivateTradingWalletRequest, type PrivateTradingWalletResponse } from "./private-trading-keystore-protocol.js";

/** The hidden prompt's label (plan section A5). */
export const SOCKET_PROOF_PROMPT = "Trading wallet passphrase (confirms this change; not stored): ";
/** Frames one exchange may send (the first one without the proof). */
export const SOCKET_PROOF_ATTEMPTS = 3;
/** K5: the passphrase one cockpit run verified, in that cockpit process's memory only. */
export interface SocketProofSession {
  /** The passphrase held now, or undefined (also once it sat unused for the idle time: it is then dropped). */
  peek(): string | undefined;
  /** Keeps a passphrase the daemon just accepted (a value that is not a passphrase at all is ignored); restarts the idle time. */
  remember(value: string): void;
  /** Drops it: a refusal of it, an agent switch, a runner restart, the end of the cockpit run. */
  forget(): void;
}
/** K5 (security consult A.1 of 27 Nov 2026): the session passphrase is wiped after 15 minutes without an accepted use. */
export const SOCKET_PROOF_SESSION_IDLE_MS = 15 * 60_000;
/** `now` (tests): the clock. The wipe is checked at every read and also runs on an unref'd timer, so an idle cockpit drops it by itself. */
export function socketProofSession(options: { idleMs?: number; now?: () => number } = {}): SocketProofSession {
  const idleMs = options.idleMs ?? SOCKET_PROOF_SESSION_IDLE_MS;
  const now = options.now ?? Date.now;
  let value: string | undefined; let at = 0; let timer: ReturnType<typeof setTimeout> | undefined;
  const forget = (): void => { value = undefined; at = 0; if (timer !== undefined) { clearTimeout(timer); timer = undefined; } };
  return {
    peek: () => { if (value !== undefined && now() - at >= idleMs) forget(); return value; },
    remember: (next) => {
      if (!isTradingWalletPassphrase(next)) return;
      value = next; at = now();
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(forget, idleMs); timer.unref?.();
    },
    forget,
  };
}
/** A hidden prompt: null when the owner closed it (Esc, Ctrl+C, closed input). `session` (K5, cockpit only): the passphrase this run already
 * verified, offered before the prompt is asked. Only a cockpit site that runs after the owner's own typed phrase or keypress (handled by
 * code, never a model reply) attaches a session; a wrapper that builds a new function drops it, so that path simply asks again. */
export type SocketProofSecret = ((label: string) => Promise<string | null>) & { readonly session?: SocketProofSession };
/** The cockpit's hidden prompt that offers `session` first (exchangeWithSocketProof reads it). */
export function sessionProofSecret(session: SocketProofSession, ask: (label: string) => Promise<string | null>): SocketProofSecret {
  return Object.assign((label: string) => ask(label), { session });
}
/** The proof refusals a client ends with (everything else is the daemon's own answer, handled by the caller). */
export const SOCKET_PROOF_REFUSALS = ["proof_required", "passphrase_rejected", "proof_throttled", "wallet_locked"] as const;
export type SocketProofRefusal = typeof SOCKET_PROOF_REFUSALS[number];
/** One wallet unlock: `rejected` (wrong passphrase), `throttled` (too many wrong ones), `refused` (any other closed refusal, nothing
 * changed), `unknown` (the key may or may not be in memory now; never retried). */
export type SocketProofUnlock = "unlocked" | "rejected" | "throttled" | "refused" | "unknown";
export type SocketProofOutcome<Res> =
  /** The daemon's answer to the last frame: a success or a refusal that is not a proof refusal (the caller's own handling). */
  | { kind: "response"; response: Res }
  /** The owner closed the passphrase prompt: nothing was changed. */
  | { kind: "cancelled" }
  /** A proof refusal that ends the exchange: nothing was changed. */
  | { kind: "refused"; code: SocketProofRefusal }
  /** The wallet unlock's outcome is unknown; the change itself was not sent again. */
  | { kind: "unlock_unknown" };
export type SocketProofStop = Extract<SocketProofOutcome<unknown>, { kind: "refused" } | { kind: "unlock_unknown" }>;

export interface SocketProofExchange<Req, Res> {
  /** The frame, with the proof field only when `passphrase` is given (never `passphrase: undefined`). Each call builds a fresh frame
   * id; the operation id (where the frame has one) stays the caller's one. */
  build(passphrase: string | undefined): Req;
  /** The caller's existing exchange (transport plus reply validation against exactly this frame). A throw is passed through unchanged
   * and never retried. */
  send(request: Req): Promise<Res>;
  /** The closed error code of a refusal reply, undefined for a success. */
  error(response: Res): string | undefined;
  /** The caller's hidden prompt; null or absent: no prompt here (a lowered path), so `proof_required` ends the exchange. */
  secret?: SocketProofSecret | null;
  /** A passphrase this card already holds (one setup batch, one model or arm card): tried before any prompt; if it is rejected the owner
   * is asked once for the wallet's own. */
  known?: string;
  /** The first frame already carries the proof (`known`, or one prompt): the seal step always needs it. */
  proveFirst?: boolean;
  /** Unlocks the trading wallet (`socketProofUnlock`); absent: `wallet_locked` ends the exchange. */
  unlock?(passphrase: string): Promise<SocketProofUnlock>;
  label?: string;
  attempts?: number;
}

const PROOF_CODES: ReadonlySet<string> = new Set<string>(SOCKET_PROOF_REFUSALS);
/** `held`: the value came from the cockpit's session (K5). */
type Obtained = { value: string; known: boolean; held?: boolean } | "cancelled" | "none";

export async function exchangeWithSocketProof<Req, Res>(options: SocketProofExchange<Req, Res>): Promise<SocketProofOutcome<Res>> {
  const attempts = Math.max(1, Math.min(SOCKET_PROOF_ATTEMPTS, options.attempts ?? SOCKET_PROOF_ATTEMPTS));
  // K5: the card's own passphrase first; without one, the passphrase the cockpit session holds (both are tried before any prompt).
  const session = options.secret?.session;
  const own = options.known !== undefined && isTradingWalletPassphrase(options.known) ? options.known : undefined;
  const sessionValue = own === undefined ? session?.peek() : undefined;
  const first = own ?? (sessionValue !== undefined && isTradingWalletPassphrase(sessionValue) ? sessionValue : undefined);
  let knownLeft = first !== undefined;
  let prompted = false;
  /** The next passphrase: the card's own (or the session's) first, then one prompt. A typed value is checked for shape before anything is sent. */
  const obtain = async (): Promise<Obtained> => {
    if (knownLeft) { knownLeft = false; return { value: first as string, known: true, held: own === undefined }; }
    if (!options.secret || prompted) return "none";
    prompted = true;
    const typed = await options.secret(options.label ?? SOCKET_PROOF_PROMPT);
    return typed === null ? "cancelled" : { value: typed, known: false };
  };
  const refused = (code: SocketProofRefusal): SocketProofOutcome<Res> => ({ kind: "refused", code });
  /** Ends on cancel or no prompt; a value that is not a passphrase at all is a rejection (nothing is sent with it). */
  const take = async (whenNone: SocketProofRefusal): Promise<{ value: string; known: boolean; held?: boolean } | SocketProofOutcome<Res>> => {
    const next = await obtain();
    if (next === "cancelled") return { kind: "cancelled" };
    if (next === "none") return refused(whenNone);
    return isTradingWalletPassphrase(next.value) ? next : refused("passphrase_rejected");
  };
  let passphrase: string | undefined; let fromKnown = false; let fromHeld = false;
  /** K5: a refusal of the session's passphrase drops it (the owner is asked once instead, and only an accepted one is kept again). */
  const dropHeld = (): void => { if (fromHeld) session?.forget(); };
  if (options.proveFirst) {
    const proof = await take("proof_required");
    if ("kind" in proof) return proof;
    passphrase = proof.value; fromKnown = proof.known; fromHeld = proof.held === true;
  }
  let unlocked = false; let last: SocketProofRefusal = "proof_required";
  for (let sent = 0; sent < attempts; sent++) {
    let request: Req;
    // A build failure never carries the frame (or its passphrase) into the error.
    try { request = options.build(passphrase); } catch { throw new Error("Invalid local owner request"); }
    const response = await options.send(request);
    const code = options.error(response);
    if (code === undefined || !PROOF_CODES.has(code)) {
      // K5: a passphrase the daemon accepted (it was sent and the frame applied) is the one the cockpit session keeps.
      if (code === undefined && passphrase !== undefined) session?.remember(passphrase);
      return { kind: "response", response };
    }
    last = code as SocketProofRefusal;
    if (code === "proof_throttled") { dropHeld(); return refused("proof_throttled"); }
    if (code === "proof_required") {
      // The daemon refused a frame that carried a proof: never loop on it.
      if (passphrase !== undefined) { dropHeld(); return refused("proof_required"); }
      const next = await take("proof_required");
      if ("kind" in next) return next;
      passphrase = next.value; fromKnown = next.known; fromHeld = next.held === true; continue;
    }
    if (code === "passphrase_rejected") {
      // The card's own passphrase (the model key's, by default the same) was not the wallet's: the owner types the wallet's once.
      dropHeld();
      if (!fromKnown) return refused("passphrase_rejected");
      const next = await take("passphrase_rejected");
      if ("kind" in next) return next;
      passphrase = next.value; fromKnown = false; fromHeld = false; continue;
    }
    // wallet_locked: unlock with this passphrase, then send again with it (once).
    if (unlocked || !options.unlock) return refused("wallet_locked");
    // K5: a wallet locked now was locked on purpose or after a restart: the session's passphrase is dropped and never unlocks it; the
    // owner types it (a card's own `known` passphrase keeps its old use).
    if (own === undefined && (fromHeld || knownLeft)) {
      session?.forget(); knownLeft = false;
      if (fromHeld) { passphrase = undefined; fromHeld = false; fromKnown = false; }
    }
    if (passphrase === undefined) {
      const next = await take("wallet_locked");
      if ("kind" in next) return next;
      passphrase = next.value; fromKnown = next.known; fromHeld = next.held === true;
    }
    for (;;) {
      const result = await options.unlock(passphrase);
      if (result === "unlocked") break;
      if (result === "unknown") return { kind: "unlock_unknown" };
      if (result === "throttled") { dropHeld(); return refused("proof_throttled"); }
      if (result === "refused") return refused("wallet_locked");
      dropHeld();
      if (!fromKnown) return refused("passphrase_rejected");
      const next = await take("passphrase_rejected");
      if ("kind" in next) return next;
      passphrase = next.value; fromKnown = false; fromHeld = false;
    }
    unlocked = true;
  }
  return refused(last);
}

/** The keystore unlock of one exchange (the precedent of private-arming-ui.ts resumeUnlock): a lost or invalid reply, `state_unavailable`,
 * `cancelled` or `write_outcome_unknown` is unknown and never retried; a connection that never opened is a plain refusal. */
export function socketProofUnlock(target: PrivateBrainTarget, transport: PrivateTradingWalletTransport = requestPrivateTradingWallet): (passphrase: string) => Promise<SocketProofUnlock> {
  return async (passphrase) => {
    let request: PrivateTradingWalletRequest;
    try { request = parsePrivateTradingWalletRequest({ ...privateTradingWalletBinding(target), action: "unlock", passphrase }); }
    catch { return "rejected"; }
    let response: PrivateTradingWalletResponse;
    try { response = validatePrivateTradingWalletReply(request, await transport(target.socketPath, request)); }
    catch (error: unknown) { return error instanceof PrivateTradingWalletTransportError && error.code === "connection_unavailable" ? "refused" : "unknown"; }
    if (response.ok) return response.wallet.state === "unlocked" ? "unlocked" : "unknown";
    if (response.error === "unlock_failed") return "rejected";
    if (response.error === "proof_throttled") return "throttled";
    if (response.error === "state_unavailable" || response.error === "cancelled" || response.error === "write_outcome_unknown") return "unknown";
    return "refused";
  };
}

/** Plain owner text of an exchange that ended on a proof refusal (`<agent>` replaced by the caller's agent). */
export function socketProofText(stop: SocketProofStop, agentId = "<agent>"): string {
  if (stop.kind === "unlock_unknown") return `The trading wallet unlock could not be confirmed, so this change was not sent. Nothing was changed. Check: balchemy runner wallet ${agentId} status, then try again.`;
  switch (stop.code) {
    case "proof_required": return "This change needs your trading wallet passphrase, and it was not asked here. Nothing was changed. Make the change from its own card or command: it asks for the passphrase.";
    case "passphrase_rejected": return "Wrong trading wallet passphrase. Nothing was changed.";
    case "proof_throttled": return "Too many wrong passphrases in a row. Nothing was changed. Wait a few minutes, then try again.";
    case "wallet_locked": return `The trading wallet is locked and was not unlocked here, so this change cannot be confirmed. Nothing was changed. Unlock it (balchemy runner wallet ${agentId} unlock), then try again.`;
  }
}
/** The CLI commands' refusal of a proof that ended the exchange (nothing was changed; never an unknown outcome). */
export function socketProofFailure(stop: SocketProofStop, agentId: string, title: string): never {
  throw new TerminalError({ code: "RUNTIME_ERROR", title, cause: socketProofText(stop, agentId),
    fix: stop.kind === "refused" && stop.code === "proof_throttled" ? "Nothing was retried. Try again in a few minutes."
      : "Nothing was retried. Read the current state before another change.", exitCode: 1 });
}

/** A hidden prompt on the real terminal for a command that has none of its own (runner limits, runner signals, and the readline-based
 * rule and sizing commands once their typed confirmation is answered). Raw mode, nothing echoed or kept in history. Null when the
 * command does not run in an interactive terminal: `proof_required` then ends with its plain text. */
export function terminalSocketProofSecret(interactive: boolean, before?: () => void): SocketProofSecret | null {
  if (!interactive) return null;
  return async (label) => {
    // The command's own readline owner (if any) is closed first: exactly one input owner at a time.
    before?.();
    const { createWalletPrompt, guardTerminalSignals } = await import("./private-trading-keystore-ui.js");
    const prompt = createWalletPrompt();
    const release = guardTerminalSignals(() => prompt.close());
    try { return await prompt.secret(label); } finally { release(); prompt.close(); }
  };
}
