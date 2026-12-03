import { createHash } from "node:crypto";
import {
  AgentSdkError, RunnerPairingClient, createPairingCode, formatPairingCode, normalizePairingCode, pairingCodeDigest,
  type LocalAgentPairingBindingV1, type RunnerPairingChallenge, type RunnerPairingReceipt,
} from "@balchemyai/agent-sdk";
import { TerminalError } from "../errors.js";
import { inspectLocalRunner } from "./lifecycle.js";
import { readLocalProfile } from "./metadata.js";
import { isId } from "./protocol.js";
import { runnerKeyFingerprint } from "./runner-key-fingerprint.js";
import {
  beginPairingIdentity, readPairingIdentity, readPairingApproval, readPairingAdoption,
  signPairingReadProof, signPairingIntentReadProof, approvePairingIdentity, adoptPairingIdentity, checkPairingWalletSeparation,
  signPairingCodeRegisterProof, signPairingIntentV2ReadProof,
  PairingIdentityError, type PairingIdentityOptions,
} from "./pairing-identity.js";

export interface PairingPreview {
  localAgentId: string;
  site: string;
  ownerId: string;
  agentId: string;
  walletChain: "solana" | "base";
  walletAddress: string;
  runnerFingerprint: string;
  challengeId: string;
  bindingDigest: string;
  expiresAt: string;
}
/** The typed owner approval of a pairing preview: exactly `PAIR` and the first 8 characters of the Challenge ID (or the
 * whole ID). A shorter, longer or different prefix, other casing or anything else cancels. */
export function pairingConfirmationPhrase(challengeId: string): string { return `PAIR ${challengeId.slice(0, 8)}`; }
export function isPairingConfirmation(answer: string, challengeId: string): boolean {
  const typed = answer.trim();
  return challengeId.length > 0 && (typed === pairingConfirmationPhrase(challengeId) || typed === `PAIR ${challengeId}`);
}
/** The approval screen of a pairing preview. Only validated public binding fields enter it; the exact wallet stays visible
 * because this is a deliberate ownership decision (the generic log redactor would hide it). */
export function pairingApprovalDetails(preview: PairingPreview): string {
  return ["Pair this local agent?", `Local agent: ${preview.localAgentId}`, `Site: ${preview.site}`,
    `Owner account: ${preview.ownerId}`, `Server agent: ${preview.agentId}`,
    `Wallet (${preview.walletChain}): ${preview.walletAddress}`, `Runner ID: ${preview.runnerFingerprint.match(/.{1,8}/g)?.join(" ")}`,
    `Binding: ${preview.bindingDigest}`, `Expires: ${preview.expiresAt}`,
    `Challenge ID: ${preview.challengeId}`,
    "This verifies identity only; it grants no trading.",
    `Type ${pairingConfirmationPhrase(preview.challengeId)} (PAIR and the first 8 characters of the Challenge ID) to approve; anything else cancels.`].join("\n");
}
export type PairingCommandResult =
  | { state: "preview"; action: "begin" | "approve" | "confirm"; execution: "unavailable" }
  | { state: "awaiting_browser"; url: string; runnerFingerprint: string; execution: "unavailable" }
  | { state: "cancelled"; execution: "unavailable" }
  | { state: "awaiting_wallet"; proof: { version: 1; challengeId: string; bindingDigest: string; runnerSignature: string }; execution: "unavailable" }
  | { state: "paired"; agentId: string; pairedAt: string; execution: "unavailable" };
interface PairingCommandOptions {
  directory: string;
  frontendOrigin: string;
  args: string[];
  dryRun: boolean;
  approve: (preview: PairingPreview) => Promise<boolean>;
  fetchFn?: typeof fetch;
  /** `confirm` only (28 Nov F1): shows the receipt's card and returns exactly what the owner typed, or null. Only LINK adopts. Without it
   * (no interactive terminal) `confirm` refuses before anything is read. */
  confirmEarlier?: (card: AutoPairingCard) => Promise<string | null>;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function failure(kind: "arguments" | "state" | "network" | "verification" | "trading_wallet" | "refused" | "unclear" | "approval_kept" | "open_cockpit"): TerminalError {
  if (kind === "open_cockpit") {
    return new TerminalError({ code: "RUNTIME_ERROR", title: "Pairing needs your check",
      cause: "Finishing a pairing needs you to check its wallet and type LINK, and this session cannot ask.",
      fix: "Open balchemy to finish pairing; it shows this pairing for you to check.",
      commandSuggestion: "balchemy", retryable: false, exitCode: 2 });
  }
  if (kind === "approval_kept") {
    // F2: an unexpected answer after the owner approved here (relay, or the by-ID challenge or receipt read). It ends the wait at once,
    // as before; it is not a mismatch, and the pinned approval is not lost.
    return new TerminalError({ code: "RUNTIME_ERROR", title: "Pairing is not confirmed",
      cause: "Balchemy did not answer clearly after you approved this pairing, so it is not linked yet.",
      fix: "Your approval is kept on this device. Open the pairing again to continue it (or, once your browser shows the pairing confirmed, "
        + "finish with: balchemy runner pair <agent> confirm). Never paste an owner token or private key.",
      commandSuggestion: "balchemy runner status --json", retryable: false, exitCode: 1 });
  }
  if (kind === "unclear") {
    // F2 (26 Nov 2026): an unexpected answer before any challenge or receipt was read is not a mismatch of anything.
    return new TerminalError({ code: "RUNTIME_ERROR", title: "Pairing is not confirmed",
      cause: "Balchemy did not answer the pairing request clearly, so nothing was read, approved or linked.",
      fix: "Check the pairing page in your browser and pair again. Nothing was changed; open balchemy again to pair (it shows a new code for the page).",
      commandSuggestion: "balchemy runner status --json", retryable: false, exitCode: 1 });
  }
  if (kind === "refused") {
    return new TerminalError({ code: "RUNTIME_ERROR", title: "Pairing refused",
      cause: "Balchemy keeps refusing this runner's pairing requests (for example a wrong site, or an account the runner cannot pair with).",
      fix: "Nothing was approved or linked. Check the site address and your Hub account, then open balchemy again to pair (it shows a new code for the page).",
      commandSuggestion: "balchemy runner status --json", retryable: false, exitCode: 1 });
  }
  if (kind === "trading_wallet") {
    return new TerminalError({ code: "RUNTIME_ERROR", title: "Pairing wallet refused",
      cause: "This wallet is a local agent's trading wallet on this device. Pairing proves the owner wallet; it never uses a trading hot wallet.",
      fix: "Choose your owner wallet in Hub and start a new pairing request. Nothing was approved or signed by this runner.",
      commandSuggestion: "balchemy runner status --json", retryable: false, exitCode: 2 });
  }
  return new TerminalError({
    code: "RUNTIME_ERROR",
    title: kind === "arguments" ? "Invalid pairing command" : "Pairing is not confirmed",
    cause: kind === "arguments" ? "Use runner pair <local-agent-id> [challenge-id|confirm]."
      : kind === "state" ? "The local agent identity or its durable pairing record is unavailable."
      : kind === "network" ? "Could not reach Balchemy, or its pairing reply could not be verified."
      : "The pairing response does not match the locally approved owner, wallet, agent and site.",
    fix: kind === "arguments" ? "Start your local agent first, then use the pairing link from this CLI."
      : kind === "state" ? "Preserve local files. Start the named agent if it has not been created. Do not delete or regenerate an existing pairing identity."
      : kind === "network" ? "Check your internet connection and open balchemy again; nothing was changed (it shows a new code for the page). A pairing "
        + "already confirmed in the browser is also finished with: balchemy runner pair <agent> confirm."
      : "Check the browser pairing status. An expired request needs a new browser challenge; a committed pairing can be recovered with confirm. Never paste an owner token or private key.",
    commandSuggestion: "balchemy runner status --json", retryable: false, exitCode: kind === "arguments" ? 2 : 1,
  });
}
function origin(input: string): string {
  try {
    const value = new URL(input);
    if (value.username || value.password || value.hash || value.search || value.pathname !== "/"
      || (value.protocol !== "https:" && !(value.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(value.hostname)))) throw failure("arguments");
    return value.origin;
  } catch { throw failure("arguments"); }
}
/** The same derivation the A2a seal card shows (runner-key-fingerprint.ts), so the owner compares one value everywhere. */
const fingerprint = runnerKeyFingerprint;
function preview(localAgentId: string, site: string, challenge: RunnerPairingChallenge): PairingPreview {
  return { localAgentId, site, ownerId: challenge.binding.ownerUserId, agentId: challenge.agentId,
    walletChain: challenge.walletChain, walletAddress: challenge.binding.walletAddress,
    runnerFingerprint: fingerprint(challenge.binding.runnerPublicKey), challengeId: challenge.challengeId,
    bindingDigest: challenge.bindingDigest, expiresAt: challenge.expiresAt };
}

/** The CLI's only handoff is public identity plus fixed-purpose proof, never an owner session. */
export async function runPairingCommand(input: PairingCommandOptions): Promise<PairingCommandResult> {
  const [agentId, argument] = input.args;
  if (!agentId || !isId(agentId) || input.args.length > 2 || (argument !== undefined && argument !== "confirm" && !UUID.test(argument))) throw failure("arguments");
  const site = origin(input.frontendOrigin);
  const action = argument === undefined ? "begin" : argument === "confirm" ? "confirm" : "approve";
  if (input.dryRun) return { state: "preview", action, execution: "unavailable" };
  /** F2: the unclear text ("nothing was approved") fits only a read made while no approval is pinned on this device. */
  let options: PairingIdentityOptions | undefined;
  const approvalPinned = (): boolean => {
    if (action === "confirm") return true;
    if (!options) return false;
    try { return readPairingApproval(options) !== undefined; } catch { return true; }
  };
  try {
    const profile = readLocalProfile(input.directory);
    if (!profile) throw failure("state");
    options = { directory: input.directory, localProfileId: profile.localProfileId, agentId };
    const existing = readPairingAdoption(options);
    if (existing && existing.frontendOrigin !== site) throw failure("verification");
    if (existing) return { state: "paired", agentId: existing.agentId, pairedAt: existing.pairedAt, execution: "unavailable" };
    if (action === "begin") {
      const runner = await inspectLocalRunner(input.directory, agentId);
      if (runner.process !== "running" || !runner.agents.some((agent) => agent.agentId === agentId)) throw failure("state");
      const descriptor = beginPairingIdentity(options);
      const fragment = new URLSearchParams({ runnerPublicKey: descriptor.runnerPublicKey, localIntentNonce: descriptor.localIntentNonce });
      return { state: "awaiting_browser", url: `${site}/hub/agents/pair#${fragment.toString()}`,
        runnerFingerprint: fingerprint(descriptor.runnerPublicKey), execution: "unavailable" };
    }
    const descriptor = readPairingIdentity(options);
    if (!descriptor) throw failure("state");
    const client = new RunnerPairingClient({ frontendOrigin: site, apiBaseUrl: `${site}/api`,
      runnerPublicKey: descriptor.runnerPublicKey, localIntentNonce: descriptor.localIntentNonce, fetchFn: input.fetchFn });
    if (action === "confirm") {
      if (!input.confirmEarlier) throw failure("open_cockpit");
      const approved = readPairingApproval(options);
      if (!approved || approved.frontendOrigin !== site) throw failure("state");
      const nonce = await client.requestReadNonce(approved.challengeId, "receipt");
      const signature = signPairingReadProof(options, { frontendOrigin: site, nonce });
      const receipt = await client.read(nonce, signature, approved.bindingDigest);
      if (receipt.resource !== "receipt") throw failure("verification");
      // F1: this call did not make the approval, so its wallet is shown on the card and only a typed LINK adopts the receipt.
      const binding = receipt.binding;
      const answer = await input.confirmEarlier({ localAgentId: agentId, site, ownerId: binding.ownerUserId, agentId: binding.agentId,
        walletChain: binding.walletChain, walletAddress: binding.walletAddress, runnerFingerprint: fingerprint(binding.runnerPublicKey), expiresAt: binding.expiresAt });
      if (answer === null || !isPairingContinueConfirmation(answer)) return { state: "cancelled", execution: "unavailable" };
      const adopted = adoptPairingIdentity(options, { frontendOrigin: site, receipt });
      return { state: "paired", agentId: adopted.agentId, pairedAt: adopted.pairedAt, execution: "unavailable" };
    }
    const nonce = await client.requestReadNonce(argument!, "challenge");
    const signature = signPairingReadProof(options, { frontendOrigin: site, nonce });
    const challenge = await client.read(nonce, signature);
    if (challenge.resource !== "challenge") throw failure("verification");
    // Refuse a local trading wallet before showing any approval prompt.
    checkPairingWalletSeparation(options, { chain: challenge.binding.walletChain, address: challenge.binding.walletAddress });
    if (!await input.approve(preview(agentId, site, challenge))) return { state: "cancelled", execution: "unavailable" };
    // The helper independently revalidates and durably pins this exact binding
    // before returning the single-purpose signature for browser confirmation.
    const proof = approvePairingIdentity(options, { frontendOrigin: site, challenge, approvedBindingDigest: challenge.bindingDigest });
    return { state: "awaiting_wallet", proof, execution: "unavailable" };
  } catch (error: unknown) {
    if (error instanceof TerminalError) throw error;
    if (error instanceof PairingIdentityError) throw failure(error.code === "trading_wallet" ? "trading_wallet" : "state");
    if (error instanceof AgentSdkError && error.code === "network_error") throw failure("network");
    // An HTTP refusal carries no challenge or receipt: nothing was read, so it is never shown as a mismatch. With an approval pinned here
    // it does not claim that nothing was approved.
    if (unclearStatus(error)) throw failure(approvalPinned() ? "approval_kept" : "unclear");
    throw failure("verification");
  }
}

/**
 * One-step pairing (cockpit phase 1). The owner never types a Challenge ID into the CLI or pastes JSON into Hub:
 * 1. the CLI opens the pairing page; the owner signs in and picks the identity wallet;
 * 2. the runner finds that page's challenge through its own signed intent read;
 * 3. the card shows owner, site, wallet and Runner ID, and the owner types `PAIR` plus the 8 characters shown on the
 *    page (never shown here): that is what ties the owner's own browser tab to this CLI;
 * 4. the runner's response goes to the page through the server. The CLI then shows a response code that the owner types
 *    on the page before signing: that ties the page back to this CLI, so a link that carries someone else's runner key
 *    cannot get that runner paired just by the owner signing on the page; the owner signs with the wallet there;
 * 5. the CLI reads the receipt and adopts it; no `confirm` command.
 * Server-side `confirm` verification is unchanged. The manual commands keep working as the fallback.
 *
 * Delivery 2 B.7 (K8, flow v2): before the link is shown, the runner registers the DIGEST of a short code it shows in this terminal (the
 * code is never in the link, a QR, a log or a request). The owner types that code on the page; the server compares digests and creates
 * the challenge. The runner's v2 intent read returns the challenge with the digest it was made from, and the runner signs automatically
 * only when that digest is one this run registered (no typed PAIR, no response code). A site without the v2 routes (404, 405, 410, 501)
 * or with a two-code challenge or a pairing already in place (409) runs the two-code flow above for this run, decided before any code is
 * shown; after a registration the run never goes back to it. An approval pinned when the run started that expires unconfirmed during it
 * leads to that same decision then (a code, or the two-code flow), never to the two-code poll on a site that has the v2 routes.
 *
 * Review F1 (28 Nov 2026): in flow v2 the runner signs before the owner sees the wallet, and stopping the wait (Esc, a timeout, a closed
 * terminal) withdraws nothing: the page can still finish that request until it expires. So an approval this call did not make itself (an
 * earlier run's, whatever its flow) is never relayed again and its receipt never adopted until the owner has seen its wallet on the card
 * of `confirmEarlier` and typed LINK. Memory only: nothing is written for a stop, so a crash or a closed terminal fails closed too.
 */
export interface AutoPairingCard {
  localAgentId: string;
  site: string;
  ownerId: string;
  agentId: string;
  walletChain: "solana" | "base";
  walletAddress: string;
  runnerFingerprint: string;
  expiresAt: string;
}
export type AutoPairingEvent =
  | { type: "link"; url: string; runnerFingerprint: string }
  | { type: "browser_failed" }
  | { type: "waiting_for_page" }
  | { type: "code_mismatch"; attemptsLeft: number }
  | { type: "challenge_expired" }
  /** Show `responseCode`: the owner types it on the Hub page before signing. It is derived from the public runner response. */
  | { type: "response_sent"; responseCode: string }
  | { type: "waiting_for_wallet" }
  /** Flow v2: the code to type on the page (`XXXX-XXXX`), shown in this terminal only, and when it expires. */
  | { type: "code"; code: string; expiresAt: string }
  /** Flow v2: the code expired (or the server no longer holds it); a new one follows. */
  | { type: "code_expired" }
  /** Flow v2: the page's challenge carried this terminal's own code, so the runner signed it (nothing typed here); the card is shown. */
  | { type: "approved_by_code"; card: AutoPairingCard }
  /** `unclear`: an unexpected answer on the intent poll, before any challenge or receipt is in hand (F2); the wait goes on, bounded. */
  | { type: "retrying"; reason: "network" | "rate_limited" | "unavailable" | "unclear" };
export type AutoPairingResult =
  | { state: "paired"; agentId: string; pairedAt: string; execution: "unavailable" }
  /** `requestOpen`: an unexpired approval is pinned here, so the page can still finish that request; this device then asks (LINK) before
   * it links anything. Without it nothing is open. */
  | { state: "cancelled"; requestOpen?: true; execution: "unavailable" }
  | { state: "timed_out"; requestOpen?: true; execution: "unavailable" }
  /** F1: the owner did not type LINK for an approval of an earlier run: nothing was relayed again and no receipt was adopted. */
  | { state: "declined"; execution: "unavailable" }
  /**
   * The site does not offer the one-step relay (404, 405, 410 or 501 on its routes): use `runner pair <agent>` and
   * `<challenge-id>`. Partial deploys:
   * - backend without the new Hub page: the runner still finds the challenge, and the owner can type `PAIR` plus the
   *   first 8 characters of the Challenge ID that the old page shows. But the old page neither loads the relayed response
   *   nor asks for the CLI code; it asks for a pasted runner JSON that this flow does not print, so the owner must finish
   *   with the step-by-step commands. Backend and Hub page therefore ship together.
   * - Hub page without the backend: the page keeps its paste field (its relay read just keeps waiting) and this flow
   *   answers `unsupported` at once.
   */
  | { state: "unsupported"; execution: "unavailable" }
  /** Flow v2: Balchemy refused a new code for this link (3 codes per hour); nothing was linked. */
  | { state: "code_limit"; execution: "unavailable" };
/** Delivery 2 B.7: the cockpit's memory of the code it showed for one agent and intent, so a retried pairing shows the same unexpired code
 * instead of spending one of the hourly registrations. Memory only (never written). */
export interface AutoPairingCodeCache {
  get(): { code: string; expiresAt: string } | undefined;
  set(value: { code: string; expiresAt: string }): void;
  clear(): void;
}
export interface AutoPairingOptions {
  directory: string;
  frontendOrigin: string;
  agentId: string;
  /** Open the pairing link in the browser. A failure is reported as `browser_failed`; the `link` event carries the URL. */
  openUrl: (url: string) => void | Promise<void>;
  /** Show the card and return exactly what the owner typed, or null to stop. The workflow checks the phrase. */
  confirm: (card: AutoPairingCard) => Promise<string | null>;
  /** F1: show the wallet of an approval this call did not make (an earlier run signed it) and return exactly what the owner typed, or null
   * to stop. Only LINK (isPairingContinueConfirmation) lets this call relay it again or adopt its receipt; anything else declines. */
  confirmEarlier: (card: AutoPairingCard) => Promise<string | null>;
  onProgress?: (event: AutoPairingEvent) => void | Promise<void>;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
  /** Each poll is a nonce and a read against a 30-per-minute route limit; never below 3 s. Default 4 s. */
  pollIntervalMs?: number;
  /** Default 15 minutes: enough for sign-in, a renewed 5-minute challenge and the wallet signature. */
  timeoutMs?: number;
  /** Test seam; defaults to an abortable timer. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Flow v2: the code shown for this agent and intent in an earlier run of this process (see AutoPairingCodeCache). */
  codeCache?: AutoPairingCodeCache;
}
const MAX_CODE_ATTEMPTS = 3;
/** Consecutive 401s (an account operation in flight is transient) before a refusal is treated as final: about 2 minutes. */
const MAX_CONSECUTIVE_REFUSALS = 30;
/** Statuses that mean the relay routes do not exist on this site. */
const UNSUPPORTED_STATUSES = new Set([404, 405, 410, 501]);
/** F2: HTTP answers that carry no challenge or receipt (a request the server did not take as sent, a timeout, a conflict). Retried only
 * on the intent poll; after an approval they end the wait (`approval_kept`). */
const UNCLEAR_STATUSES = new Set([400, 408, 409, 422]);
/** Consecutive unclear answers before the wait ends with a neutral failure (never a mismatch): about one minute at 4 s. */
const MAX_CONSECUTIVE_UNCLEAR = 15;
function unclearStatus(error: unknown): boolean {
  return error instanceof AgentSdkError && typeof error.status === "number" && UNCLEAR_STATUSES.has(error.status);
}

/**
 * The one-step card's approval: `PAIR` and the page's 8-character code (or the whole Challenge ID). Letter case and spacing
 * do not matter: the code is lowercase hex, the page shows it that way, and a casing slip must not cost one of the three
 * attempts. The step-by-step card keeps its exact phrase (`isPairingConfirmation`).
 */
export function isAutoPairingConfirmation(answer: string, challengeId: string): boolean {
  const match = /^pair\s+([0-9a-f-]+)$/i.exec(answer.trim());
  if (!match || !UUID.test(challengeId)) return false;
  const code = match[1]!.toLowerCase();
  return code === challengeId.slice(0, 8) || code === challengeId;
}
/** F1: the word that continues an approval an earlier run signed (`confirmEarlier`). Letter case and surrounding spaces do not matter. */
export const PAIRING_CONTINUE_PHRASE = "LINK";
export function isPairingContinueConfirmation(answer: string): boolean { return answer.trim().toUpperCase() === PAIRING_CONTINUE_PHRASE; }
const RESPONSE_CODE_PURPOSE ="balchemy.local-agent.pairing-response-code.v1";

/** The 8 characters the owner types on the Hub page (the page derives the same from the relayed response). */
export function pairingResponseCode(runnerSignature: string): string {
  return createHash("sha256").update(`${RESPONSE_CODE_PURPOSE}:${runnerSignature}`, "utf8").digest("hex").slice(0, 8);
}

/** The card the cockpit renders. The code is deliberately absent: the owner reads it from their own Hub page. */
export function autoPairingCardDetails(card: AutoPairingCard): string {
  return ["Pair this local agent?", `Local agent: ${card.localAgentId}`, `Site: ${card.site}`,
    `Owner account: ${card.ownerId}`, `Server agent: ${card.agentId}`,
    `Wallet (${card.walletChain}): ${card.walletAddress}`, `Runner ID: ${card.runnerFingerprint.match(/.{1,8}/g)?.join(" ")}`,
    `Expires: ${card.expiresAt}`,
    "Check that this wallet is yours and that your own Hub pairing page shows the same wallet and Runner ID.",
    "If your page shows an error instead of a code, another sign-in opened your link first: type nothing. This local agent cannot be paired while that sign-in holds the link; pair a new local agent instead.",
    "This verifies identity only; it grants no trading.",
    "Type PAIR and the 8-character code shown on your Hub pairing page to approve; anything else cancels."].join("\n");
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(); return; }
    const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
    const stop = () => { clearTimeout(timer); resolve(); };
    signal?.addEventListener("abort", stop, { once: true });
  });
}
function sdkStatus(error: unknown): number | undefined {
  return error instanceof AgentSdkError && typeof error.status === "number" ? error.status : undefined;
}
/** A runner read of a receipt or challenge that does not exist (yet, or any more) is a plain 401. */
function notThere(error: unknown): boolean { return error instanceof AgentSdkError && error.code === "provider_auth_error"; }

export async function runAutoPairing(input: AutoPairingOptions): Promise<AutoPairingResult> {
  if (!input || !isId(input.agentId) || typeof input.openUrl !== "function" || typeof input.confirm !== "function"
    || typeof input.confirmEarlier !== "function") throw failure("arguments");
  const site = origin(input.frontendOrigin);
  const interval = Math.max(3_000, input.pollIntervalMs ?? 4_000);
  const deadline = Date.now() + Math.max(interval, input.timeoutMs ?? 15 * 60_000);
  const sleep = input.sleep ?? abortableSleep;
  const emit = async (event: AutoPairingEvent) => { await input.onProgress?.(event); };
  const unavailable = { execution: "unavailable" as const };
  try {
    const profile = readLocalProfile(input.directory);
    if (!profile) throw failure("state");
    const options: PairingIdentityOptions = { directory: input.directory, localProfileId: profile.localProfileId, agentId: input.agentId };
    const existing = readPairingAdoption(options);
    if (existing && existing.frontendOrigin !== site) throw failure("verification");
    if (existing) return { state: "paired", agentId: existing.agentId, pairedAt: existing.pairedAt, ...unavailable };
    /** F1: a stop says whether the page can still finish a request (an unexpired approval pinned here); unreadable counts as open. */
    const stopped = (state: "cancelled" | "timed_out"): AutoPairingResult => {
      let open = true;
      try { const pinned = readPairingApproval(options); open = pinned !== undefined && Date.parse(pinned.expiresAt) > Date.now(); } catch { /* open */ }
      if (state === "cancelled") return open ? { state, requestOpen: true, ...unavailable } : { state, ...unavailable };
      return open ? { state, requestOpen: true, ...unavailable } : { state, ...unavailable };
    };
    /** F1: binding digests this call approved itself (the typed PAIR, or the page's challenge from this run's own code, after its card) or
     * the owner continued with LINK. Only these are relayed or adopted; never kept beyond this call. */
    const approvedHere = new Set<string>();
    const cardOf = (binding: LocalAgentPairingBindingV1): AutoPairingCard => ({ localAgentId: input.agentId, site, ownerId: binding.ownerUserId,
      agentId: binding.agentId, walletChain: binding.walletChain, walletAddress: binding.walletAddress,
      runnerFingerprint: fingerprint(binding.runnerPublicKey), expiresAt: binding.expiresAt });
    const continueEarlier = async (binding: LocalAgentPairingBindingV1, digest: string): Promise<boolean> => {
      if (approvedHere.has(digest)) return true;
      const answer = await input.confirmEarlier(cardOf(binding));
      if (answer === null || input.signal?.aborted || !isPairingContinueConfirmation(answer)) return false;
      approvedHere.add(digest);
      return true;
    };
    const declined = { state: "declined" as const, ...unavailable };
    const runner = await inspectLocalRunner(input.directory, input.agentId);
    if (runner.process !== "running" || !runner.agents.some((agent) => agent.agentId === input.agentId)) throw failure("state");
    const descriptor = beginPairingIdentity(options);
    const client = new RunnerPairingClient({ frontendOrigin: site, apiBaseUrl: `${site}/api`,
      runnerPublicKey: descriptor.runnerPublicKey, localIntentNonce: descriptor.localIntentNonce, fetchFn: input.fetchFn });
    // Delivery 2 B.7: the code is registered before the link exists on screen (an unexpired pinned approval keeps its own branch first).
    const registered = new Set<string>();
    let live: { code: string; expiresAt: string } | undefined;
    const digestOf = (code: string): string => pairingCodeDigest(code, descriptor.runnerPublicKey, descriptor.localIntentNonce);
    /** `wait`: a local clock ahead of the server, so an approval that looks expired here is not yet expired there (its signer refuses such
     * a nonce); nothing was registered, wait without a retry line. */
    type Registration = { kind: "registered" } | { kind: "unsupported" } | { kind: "conflict" } | { kind: "limit" } | { kind: "wait" }
      | { kind: "retry"; reason: "network" | "rate_limited" | "unavailable" | "unclear"; pause?: number };
    const registerOnce = async (): Promise<Registration> => {
      const code = createPairingCode();
      const digest = digestOf(code);
      let stage: "nonce" | "register" = "nonce";
      try {
        const nonce = await client.requestCodeNonce(digest);
        const pinned = readPairingApproval(options);
        if (pinned && Date.parse(nonce.issuedAt) < Date.parse(pinned.expiresAt)) return { kind: "wait" };
        stage = "register";
        const registration = await client.registerCode(nonce, signPairingCodeRegisterProof(options, { frontendOrigin: site, nonce }));
        registered.add(digest);
        live = { code, expiresAt: registration.expiresAt };
        input.codeCache?.set({ ...live });
        return { kind: "registered" };
      } catch (error: unknown) {
        if (error instanceof TerminalError || error instanceof PairingIdentityError) throw error;
        // Branches on the HTTP status only (the SDK does not surface the refusal's reason).
        const status = sdkStatus(error);
        if (status !== undefined && UNSUPPORTED_STATUSES.has(status)) return { kind: "unsupported" };
        if (status === 403) throw failure("refused");
        if (status === 409) return { kind: "conflict" };
        if (status === 429 && stage === "register") return { kind: "limit" };
        // F2: nothing was read or approved by a registration, so an answer the server did not take as sent (or the SDK refused) is unclear.
        if (unclearStatus(error) || (error instanceof AgentSdkError && error.code === "invalid_response")) return { kind: "retry", reason: "unclear" };
        if (error instanceof AgentSdkError && error.code === "rate_limit_error") {
          return { kind: "retry", reason: "rate_limited", pause: Math.max(interval * 3, ((error.details as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds ?? 0) * 1_000) };
        }
        if (error instanceof AgentSdkError && error.code === "network_error") return { kind: "retry", reason: "network" };
        if (error instanceof AgentSdkError && (status === 401 || (status ?? 0) >= 500)) return { kind: "retry", reason: "unavailable" };
        throw error;
      }
    };
    let flow: "v1" | "v2" = "v1";
    /** A code this process showed for this link, still unexpired: shown again, no new registration (the hourly budget is kept). */
    const reuseCachedCode = (): boolean => {
      const cached = input.codeCache?.get();
      const cachedCode = cached && Date.parse(cached.expiresAt) > Date.now() ? normalizePairingCode(cached.code) : undefined;
      if (cached && cachedCode) { registered.add(digestOf(cachedCode)); live = { code: cachedCode, expiresAt: cached.expiresAt }; return true; }
      if (cached) input.codeCache?.clear();
      return false;
    };
    const first = readPairingApproval(options);
    if (first && first.frontendOrigin !== site) throw failure("verification");
    /** An unexpired approval pinned at the start keeps its own branch first; the flow decision is made once it expires unconfirmed. */
    let registerLater = false;
    if (!first || Date.parse(first.expiresAt) <= Date.now()) {
      if (reuseCachedCode()) flow = "v2";
      else {
        let unclearRegistrations = 0;
        for (;;) {
          if (input.signal?.aborted) return stopped("cancelled");
          if (Date.now() >= deadline) return stopped("timed_out");
          const outcome = await registerOnce();
          if (outcome.kind === "registered") { flow = "v2"; break; }
          // No v2 routes, a two-code challenge or a pairing already in place: the two-code flow for this run (no code was shown).
          if (outcome.kind === "unsupported" || outcome.kind === "conflict") break;
          if (outcome.kind === "limit") return { state: "code_limit", ...unavailable };
          if (outcome.kind === "wait") { await sleep(Math.min(interval, Math.max(0, deadline - Date.now())), input.signal); continue; }
          if (outcome.reason === "unclear" && (unclearRegistrations += 1) >= MAX_CONSECUTIVE_UNCLEAR) throw failure(first ? "approval_kept" : "unclear");
          await emit({ type: "retrying", reason: outcome.reason });
          await sleep(Math.min(outcome.pause ?? interval, Math.max(0, deadline - Date.now())), input.signal);
        }
      }
    } else registerLater = true;
    const codeEvent = (): AutoPairingEvent => ({ type: "code", code: formatPairingCode(live!.code), expiresAt: live!.expiresAt });
    /** A run of this process that showed a code (this one, or an earlier one whose code the cockpit still holds): an approval pinned then was
     * signed by code, so relaying it again shows no response code (the v2 page asks for none). */
    const byCode = (): boolean => flow === "v2" || input.codeCache?.get() !== undefined;
    let unclearRenewals = 0;
    const fragment = new URLSearchParams({ runnerPublicKey: descriptor.runnerPublicKey, localIntentNonce: descriptor.localIntentNonce });
    const url = `${site}/hub/agents/pair#${fragment.toString()}`;
    const runnerFingerprint = fingerprint(descriptor.runnerPublicKey);
    await emit({ type: "link", url, runnerFingerprint });
    try { await input.openUrl(url); } catch { await emit({ type: "browser_failed" }); }
    if (flow === "v2") await emit(codeEvent());

    let posted: string | undefined;
    /** F1: a receipt of an approval this call did not make is adopted only after its card and the typed LINK. */
    const adopt = async (receipt: RunnerPairingReceipt): Promise<AutoPairingResult> => {
      if (!await continueEarlier(receipt.binding, receipt.bindingDigest)) return declined;
      const adopted = adoptPairingIdentity(options, { frontendOrigin: site, receipt });
      return { state: "paired", agentId: adopted.agentId, pairedAt: adopted.pairedAt, ...unavailable };
    };
    /** Sign the pinned approval's pairing message again (same binding, no new approval) and relay it to the page. */
    const relay = async (challenge: RunnerPairingChallenge) => {
      const proof = approvePairingIdentity(options, { frontendOrigin: site, challenge, approvedBindingDigest: challenge.bindingDigest });
      await client.submitResponse({ challengeId: proof.challengeId, bindingDigest: proof.bindingDigest, runnerSignature: proof.runnerSignature });
      posted = proof.challengeId;
      if (!byCode()) await emit({ type: "response_sent", responseCode: pairingResponseCode(proof.runnerSignature) });
      await emit({ type: "waiting_for_wallet" });
    };
    let waitingShown = false;
    let mismatches = 0;
    let refusals = 0;
    let unclear = 0;
    /** F2: set only around the intent poll (its nonce and its read), the step before any challenge or receipt is in hand. */
    let polling = false;
    while (Date.now() < deadline) {
      if (input.signal?.aborted) return stopped("cancelled");
      let pause = interval;
      polling = false;
      try {
        const approval = readPairingApproval(options);
        if (approval && approval.frontendOrigin !== site) throw failure("verification");
        if (approval) {
          // The owner already approved here: wait for the receipt of exactly that binding (adopted after LINK when an earlier run approved it).
          try {
            const nonce = await client.requestReadNonce(approval.challengeId, "receipt");
            const receipt = await client.read(nonce, signPairingReadProof(options, { frontendOrigin: site, nonce }), approval.bindingDigest);
            if (receipt.resource !== "receipt") throw failure("verification");
            return await adopt(receipt);
          } catch (error: unknown) { if (!notThere(error)) throw error; }
        }
        if (approval && Date.parse(approval.expiresAt) > Date.now()) {
          if (posted !== approval.challengeId) {
            // A restart after approval: the page may still be waiting for the relayed response. F1: an earlier run's approval is relayed
            // again only after its card and the typed LINK.
            try {
              const nonce = await client.requestReadNonce(approval.challengeId, "challenge");
              const challenge = await client.read(nonce, signPairingReadProof(options, { frontendOrigin: site, nonce }));
              if (challenge.resource !== "challenge" || challenge.bindingDigest !== approval.bindingDigest) throw failure("verification");
              if (!await continueEarlier(challenge.binding, challenge.bindingDigest)) return declined;
              if (Date.parse(challenge.expiresAt) <= Date.now()) { await emit({ type: "challenge_expired" }); continue; }
              await relay(challenge);
            } catch (error: unknown) { if (!notThere(error)) throw error; }
          }
        } else if (registerLater) {
          // The approval pinned when this run started expired unconfirmed: the flow decision of the start is made now. A code (flow v2), or,
          // on a site without the v2 routes or with a two-code challenge or a pairing in place (409), the two-code poll for the rest of the run.
          // The expiry is said first, so the wait for the wallet does not turn into a new code without a word.
          if (approval && posted === approval.challengeId) { posted = undefined; await emit({ type: "challenge_expired" }); }
          if (reuseCachedCode()) { flow = "v2"; registerLater = false; await emit(codeEvent()); pause = 0; }
          else {
            const outcome = await registerOnce();
            if (outcome.kind === "registered") { flow = "v2"; registerLater = false; unclearRenewals = 0; await emit(codeEvent()); pause = 0; }
            else if (outcome.kind === "unsupported" || outcome.kind === "conflict") { registerLater = false; pause = 0; }
            else if (outcome.kind === "limit") return { state: "code_limit", ...unavailable };
            else if (outcome.kind === "retry") {
              if (outcome.reason === "unclear" && (unclearRenewals += 1) >= MAX_CONSECUTIVE_UNCLEAR) throw failure("approval_kept");
              await emit({ type: "retrying", reason: outcome.reason });
              if (outcome.pause !== undefined) pause = outcome.pause;
            }
          }
        } else if (flow === "v2") {
          // Flow v2: a code that expired here is replaced first; then the v2 intent read.
          if (live && Date.parse(live.expiresAt) <= Date.now()) { live = undefined; input.codeCache?.clear(); await emit({ type: "code_expired" }); }
          if (!live) {
            const outcome = await registerOnce();
            if (outcome.kind === "registered") { unclearRenewals = 0; await emit(codeEvent()); }
            else if (outcome.kind === "limit") return { state: "code_limit", ...unavailable };
            else if (outcome.kind === "wait") { /* the local clock is ahead: poll again after the interval */ }
            else {
              if (outcome.kind === "retry" && outcome.reason === "unclear" && (unclearRenewals += 1) >= MAX_CONSECUTIVE_UNCLEAR) {
                throw failure(readPairingApproval(options) ? "approval_kept" : "unclear");
              }
              // Never the two-code flow after a registration: wait and try again within the deadline.
              await emit({ type: "retrying", reason: outcome.kind === "retry" ? outcome.reason : "unavailable" });
              if (outcome.kind === "retry" && outcome.pause !== undefined) pause = outcome.pause;
            }
          } else {
            polling = true;
            const nonce = await client.requestIntentV2Nonce();
            if (approval && Date.parse(nonce.issuedAt) < Date.parse(approval.expiresAt)) {
              await sleep(Math.min(interval, Math.max(0, deadline - Date.now())), input.signal);
              continue;
            }
            const found = await client.readIntentV2(nonce, signPairingIntentV2ReadProof(options, { frontendOrigin: site, nonce }), approval?.bindingDigest);
            polling = false;
            if (found.resource === "receipt") return await adopt(found);
            if (found.resource === "none") {
              if (approval && posted === approval.challengeId) { posted = undefined; await emit({ type: "challenge_expired" }); }
              if (found.code === "missing") {
                // Expired, burned, consumed or lost on the server: a new code at once.
                live = undefined; input.codeCache?.clear(); await emit({ type: "code_expired" }); pause = 0;
              } else if (!waitingShown) { waitingShown = true; await emit({ type: "waiting_for_page" }); }
            } else if (!registered.has(found.pairingCodeDigest)) {
              // A challenge made from any other code (or none of this run) is never signed: keep waiting.
              if (!waitingShown) { waitingShown = true; await emit({ type: "waiting_for_page" }); }
            } else {
              const challenge = found.challenge;
              // Refuse a local trading wallet before anything is signed.
              checkPairingWalletSeparation(options, { chain: challenge.binding.walletChain, address: challenge.binding.walletAddress });
              if (Date.parse(challenge.expiresAt) <= Date.now()) { await emit({ type: "challenge_expired" }); continue; }
              const card: AutoPairingCard = { localAgentId: input.agentId, site, ownerId: challenge.binding.ownerUserId, agentId: challenge.agentId,
                walletChain: challenge.walletChain, walletAddress: challenge.binding.walletAddress,
                runnerFingerprint: fingerprint(challenge.binding.runnerPublicKey), expiresAt: challenge.expiresAt };
              const proof = approvePairingIdentity(options, { frontendOrigin: site, challenge, approvedBindingDigest: challenge.bindingDigest });
              approvedHere.add(proof.bindingDigest);
              // F1: the card comes before the response leaves this device (a stop right here sends nothing; a failed relay still showed it).
              await emit({ type: "approved_by_code", card });
              if (input.signal?.aborted) return stopped("cancelled");
              await client.submitResponse({ challengeId: proof.challengeId, bindingDigest: proof.bindingDigest, runnerSignature: proof.runnerSignature });
              posted = proof.challengeId;
              await emit({ type: "waiting_for_wallet" });
              pause = 0;
            }
          }
        } else {
          // No approval yet, or it expired unconfirmed: find the page's current challenge for this runner's intent.
          polling = true;
          const nonce = await client.requestIntentNonce();
          // A local clock ahead of the server: the approval looks expired here but not yet at the server. Wait for it.
          if (approval && Date.parse(nonce.issuedAt) < Date.parse(approval.expiresAt)) {
            await sleep(Math.min(interval, Math.max(0, deadline - Date.now())), input.signal);
            continue;
          }
          const found = await client.readIntent(nonce, signPairingIntentReadProof(options, { frontendOrigin: site, nonce }), approval?.bindingDigest);
          polling = false;
          if (found.resource === "receipt") return await adopt(found);
          if (found.resource === "none") {
            if (approval && posted === approval.challengeId) { posted = undefined; await emit({ type: "challenge_expired" }); }
            if (!waitingShown) { waitingShown = true; await emit({ type: "waiting_for_page" }); }
          } else {
            // Refuse a local trading wallet before showing any approval card.
            checkPairingWalletSeparation(options, { chain: found.binding.walletChain, address: found.binding.walletAddress });
            const answer = await input.confirm({ localAgentId: input.agentId, site, ownerId: found.binding.ownerUserId,
              agentId: found.agentId, walletChain: found.walletChain, walletAddress: found.binding.walletAddress,
              runnerFingerprint: fingerprint(found.binding.runnerPublicKey), expiresAt: found.expiresAt });
            if (answer === null || input.signal?.aborted) return stopped("cancelled");
            if (!isAutoPairingConfirmation(answer, found.challengeId)) {
              mismatches += 1;
              if (mismatches >= MAX_CODE_ATTEMPTS) return stopped("cancelled");
              await emit({ type: "code_mismatch", attemptsLeft: MAX_CODE_ATTEMPTS - mismatches });
              continue;
            }
            if (Date.parse(found.expiresAt) <= Date.now()) { await emit({ type: "challenge_expired" }); continue; }
            // The owner saw this wallet and typed PAIR with the page's code in this call.
            approvedHere.add(found.bindingDigest);
            await relay(found);
            pause = 0;
          }
        }
        refusals = 0; unclear = 0;
      } catch (error: unknown) {
        if (error instanceof TerminalError || error instanceof PairingIdentityError) throw error;
        const status = sdkStatus(error);
        // B.7: only a run that never registered a code can find the routes missing; after a registration the two-code flow is never entered.
        const routeMissing = status !== undefined && UNSUPPORTED_STATUSES.has(status);
        if (routeMissing && flow !== "v2") return { state: "unsupported", ...unavailable };
        // A 403 is never produced by the pairing routes for a valid runner: a proxy or the site refuses it for good.
        if (status === 403) throw failure("refused");
        // F2: on the intent poll (nothing in hand yet), an HTTP refusal or an answer the SDK could not accept (no card is shown for it, so
        // nothing can be approved from it) is unclear, not a mismatch: keep waiting, bounded. After an approval (the relay, or the by-ID
        // challenge or receipt read) the same refusal ends the wait at once, as before, and says the approval is kept. A challenge or
        // receipt that was actually read and fails a check (the explicit verification throws above, or the SDK's own check of a read in
        // the approval branch) still ends the wait as a mismatch.
        if (!polling && unclearStatus(error)) throw failure("approval_kept");
        if (routeMissing) {
          // After a registration (flow v2) a missing route is a deployment in flux: wait and try again within the deadline.
          await emit({ type: "retrying", reason: "unavailable" });
        } else if (polling && (unclearStatus(error) || (error instanceof AgentSdkError && error.code === "invalid_response"))) {
          // An expired approval may still be pinned here: then the final text does not claim that nothing was approved.
          if ((unclear += 1) >= MAX_CONSECUTIVE_UNCLEAR) throw failure(readPairingApproval(options) ? "approval_kept" : "unclear");
          await emit({ type: "retrying", reason: "unclear" });
        } else if (error instanceof AgentSdkError && error.code === "rate_limit_error") {
          await emit({ type: "retrying", reason: "rate_limited" });
          pause = Math.max(interval * 3, ((error.details as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds ?? 0) * 1_000);
        } else if (error instanceof AgentSdkError && error.code === "network_error") {
          await emit({ type: "retrying", reason: "network" });
        } else if (error instanceof AgentSdkError && (status === 401 || (status ?? 0) >= 500)) {
          // A dependency outage (5xx) is transient until the deadline. A 401 (an account operation in flight, or a challenge
          // that just expired) is transient too, but a run of them is a refusal. A response that fails verification
          // (invalid_response) still ends the wait at once.
          if (status === 401 && (refusals += 1) >= MAX_CONSECUTIVE_REFUSALS) throw failure("refused");
          await emit({ type: "retrying", reason: "unavailable" });
        } else throw error;
      }
      if (pause > 0) await sleep(Math.min(pause, Math.max(0, deadline - Date.now())), input.signal);
    }
    return stopped("timed_out");
  } catch (error: unknown) {
    if (error instanceof TerminalError) throw error;
    if (error instanceof PairingIdentityError) throw failure(error.code === "trading_wallet" ? "trading_wallet" : "state");
    if (error instanceof AgentSdkError && error.code === "network_error") throw failure("network");
    throw failure("verification");
  }
}
