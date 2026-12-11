/** A2a seal step (plan section B3, amendments section C "first seal / re-seal is ONE explicit card"): `balchemy runner owner-pin <agent>`,
 * the cockpit's seal card (between pairing and the spend ceiling), and the same card inline in arm and /resume.
 *
 * The card shows, all code-built from the daemon's `private_owner_pin` status:
 * - the FULL owner address of the plaintext pairing record (the owner compares the whole address with the wallet they signed in to Hub
 *   with: six characters alone are attention, not authentication; plan finding 7);
 * - every other field the pin seals, in full: the Hub origin (with a line to check it against the Hub the owner signed in to), the Hub
 *   agent id and network id, the runner key fingerprint (the one Hub's pairing page showed) and the binding digest; on a re-seal the old
 *   and the new value of EVERY pinned field that differs (not only the address);
 * - a plain tamper line when the stored settings seal does not verify;
 * - the authority view: spend limits, buy size and slippage, the plain-language rules review (injected, setupProposalReview style, never a
 *   revision id), the trade approval setting, the RPC host only (never the URL), the model, the AI budget and price, the AI call allowance,
 *   the launchpad sources, and which of them are looser than the last seal (the tamper signal the owner re-authorises).
 * Then the owner presses Enter (finding 30, 27 Nov 2026: the typed last six characters are gone; they only forced a look, they never
 * authenticated anything), then the trading-wallet passphrase (hidden; the socket proof, never stored; in the cockpit the passphrase this
 * cockpit run already verified, `proofSecret`). The protection is the daemon's passphrase-keyed HMAC seal of exactly what was shown: the
 * seal frame echoes it (every pairing field and `currentDigest` as `authorityDigest`; Delivery 2 C removed the last-six suffix from the
 * frame); the daemon re-reads everything and refuses any difference. Migration is trust-on-first-use: a record swapped before the first
 * seal shows the attacker's address here (documented residual), hence the compare instruction; dropping the suffix does not change that
 * residual, since a swapped record's own suffix was always what a careful owner would have typed.
 * Review F3 (28 Nov 2026), the combined effect with the cockpit's session passphrase (K5) and the arm card's own passphrase (`known`):
 * while this cockpit run holds a verified passphrase (under 15 minutes idle), or the arm card that opens this seal already took one, the
 * ordinary first seal and an unchanged or tighter re-seal are ONE Enter and no typing at all. A CHANGED pairing (a pin exists and the
 * card's "DIFFERENT wallet" / "pairing differs" lines show) and settings LOOSER than the last seal never use either: this card ignores the
 * session passphrase and `known` and always asks the passphrase fresh (hidden prompt, as before the session cache), so a same-user process
 * that rewrote the plaintext pairing record or loosened the settings cannot get its values sealed by one habitual Enter. Residual risk: the
 * first seal stays trust-on-first-use, and an unchanged or tighter re-seal stays one Enter on the session passphrase (it adds nothing the
 * sealed values did not already allow). A passphrase typed fresh and accepted is still kept by the cockpit session afterwards. */
import * as path from "node:path";
import type { CliFlags } from "../cli-options.js";
import { TerminalError } from "../errors.js";
import { isId } from "./protocol.js";
import { knownRunnerAgents, runnerNotRunningError } from "./not-running.js";
import { readPrivateBrainTarget, type PrivateBrainTarget } from "./private-brain-client.js";
import { formatPrivateCap } from "./private-spend-cap.js";
import { formatPrivateModelUsd } from "./private-model-prices.js";
import { createWalletPrompt, guardTerminalSignals, type WalletPrompt } from "./private-trading-keystore-ui.js";
import type { PrivateTradingWalletTransport } from "./private-trading-keystore-client.js";
import { privateAuthorityMarkFiles, privateLaunchpadsBoundByBankroll, type PrivateAuthorityCaps, type PrivateAuthoritySealState,
  type PrivateAuthorityView } from "./private-authority-seal.js";
import { PRIVATE_KERNEL_LIMITS_ENABLED, privateKernelLimitsLine } from "./private-kernel-limits.js";
import { PRIVATE_ADHOC_APPROVAL_HEADS } from "./private-adhoc-arming.js";
import type { RunnerGuardrailsLimits } from "@balchemyai/agent-sdk";
import { privateGuardrailsEffective, type PrivateGuardrailsServerCheck } from "./private-guardrails-protocol.js";
import { PRIVATE_GUARDRAILS_SERVER_CHECK_TEXT, PRIVATE_GUARDRAILS_UNDESCRIBED } from "./private-guardrails-text.js";
import { privateGuardrailsStopPreviewLines, readPrivateGuardrailsStopPreview } from "./private-guardrails-ui.js";
import type { PrivateGuardrailsClient } from "./private-guardrails-client.js";
import { PRIVATE_BALCHEMY_RPC_GATEWAY_ENABLED } from "./private-balchemy-gateway.js";
import type { PrivateAuthoritySealField } from "./private-socket-proof.js";
import { exchangeWithSocketProof, socketProofText, socketProofUnlock, type SocketProofOutcome, type SocketProofSecret } from "./private-socket-proof-client.js";
import { parsePrivateOwnerPinRequest, privateOwnerPairingDiff, privateOwnerPinBinding, PrivateOwnerPinTransportError,
  requestPrivateOwnerPin, validatePrivateOwnerPinReply, type PrivateOwnerPairingField, type PrivateOwnerPairingView, type PrivateOwnerPinChannelError,
  type PrivateOwnerPinData, type PrivateOwnerPinRequest, type PrivateOwnerPinResponse } from "./private-owner-pin-protocol.js";

export type PrivateOwnerPinTransport = (socketPath: string, request: PrivateOwnerPinRequest) => Promise<PrivateOwnerPinResponse>;
/** The plain-language lines of the confirmed rules revision `revisionId` (cockpit-setup.ts readSetupRulesReview), or undefined when it
 * cannot be read or the head is another revision. Injected: no runner module imports the cockpit. */
export type PrivateOwnerPinRulesReview = (agentId: string, revisionId: string, guardrails?: PrivateOwnerPinRulesGuardrails) => Promise<string[] | undefined>;
/** A2 D2 F2: in guardrails mode the rules review shows what runs under the guardrails this card seals (their effective values) and the buy
 * size it seals: `!` rows with both numbers; a `×` row (PRIVATE_GUARDRAILS_UNDESCRIBED) blocks the seal. */
export interface PrivateOwnerPinRulesGuardrails { limits: RunnerGuardrailsLimits; sizingAmountSol: string | undefined }
/** One prompt for the card: the visible Enter and the hidden passphrase (a card's prompt or the raw-mode terminal prompt). */
export type PrivateOwnerPinPrompt = Pick<WalletPrompt, "closed" | "line" | "secret">;
/** Finding 30: the card's one visible answer (any answer continues; Esc, Ctrl+C or a closed input cancels). */
export const PRIVATE_OWNER_PIN_CONTINUE_PROMPT = "Enter continues: ";
export const PRIVATE_OWNER_PIN_PASSPHRASE_PROMPT = "Trading wallet passphrase (seals your Hub wallet and these settings; not stored): ";

export interface PrivateOwnerPinSealOptions {
  target: PrivateBrainTarget;
  write(text: string): void | Promise<void>;
  prompt: PrivateOwnerPinPrompt;
  describeRules: PrivateOwnerPinRulesReview;
  transport?: PrivateOwnerPinTransport;
  walletTransport?: PrivateTradingWalletTransport;
  /** The passphrase this card already holds (one-step resume: the arm card's), tried before the hidden prompt (decision 1). */
  known?: string;
  /** The hidden passphrase prompt (the cockpit's, which offers the passphrase its run already verified first); default: `prompt.secret`. */
  proofSecret?: SocketProofSecret;
  /** Inline in arm or /resume: one line on why the card opened. */
  reason?: string;
  /** The guardrails channel (re-verify D2 N5: the stop-loss preview, read only); default: the runner socket. */
  guardrailsTransport?: PrivateGuardrailsClient;
  /** D-20261202-04 spec seam (review K-2a): PRIVATE_KERNEL_LIMITS_ENABLED for this card (the kernel line is then always shown). Never read
   * from a file, env or IPC. */
  kernelLimits?: boolean;
}
export type PrivateOwnerPinSealResult =
  /** `launchpadsBound` (A2 T8, K3 = a): the sealed guardrails carry a signed bankroll amount, so a Hub launchpad change applies without a seal. */
  /** `serverCheck` (A2 security G1 item 3): this seal's check of the newest signed guardrails version did not count (the result says so). */
  | { kind: "sealed"; agentId: string; ownerAddress: string; replaced: boolean; launchpadsBound?: true; serverCheck?: PrivateGuardrailsServerCheck }
  | { kind: "cancelled"; agentId: string; reason: "input_closed" }
  /** Nothing was sealed; `text` says why in plain words. */
  | { kind: "refused"; agentId: string; text: string }
  /** The pin may already be written (the watermark write's outcome is unknown); read the status again. */
  | { kind: "outcome_unknown"; agentId: string };
/** What the cockpit flow needs: `needed` (no pin, a broken one, another pairing, or no seal of the settings yet), `sealed`, `unpaired`,
 * `unavailable` (not readable now; the flow does not block on it). A seal that is only looser than the current settings is handled
 * inline where it matters (arm, /resume), not as a setup step. */
export type PrivateOwnerPinNeed = "needed" | "sealed" | "unpaired" | "unavailable";

const FIELD_TEXT: Readonly<Record<PrivateAuthoritySealField, string>> = Object.freeze({
  caps: "limits", sizing: "buy size or price tolerance", rules: "strategy or trade approval", rpc: "Solana RPC", model: "AI model",
  budget: "AI budget", modelPrice: "AI model price", autonomy: "AI calls per day", launchpads: "launchpad sources",
  // A2: the wallet-signed guardrails (their own card and wording arrive with T7).
  guardrails: "signed guardrails",
});
const CHAIN_TEXT = { solana: "Solana", base: "Base" } as const;
/** Shown above the settings when the stored settings seal does not verify (edited, foreign, or damaged). */
export const PRIVATE_OWNER_PIN_SEAL_TAMPER_TEXT = "The settings seal on disk is damaged or was changed outside Balchemy; review every value below before sealing.";
/** Review K-2a: shown above the settings while the trading wallet is locked (`sealed_locked`): the seal on disk cannot be checked, so no
 * value below was compared with it (sealing records exactly these values). */
export const PRIVATE_OWNER_PIN_SEAL_LOCKED_TEXT = "Your trading wallet is locked, so these settings could not be compared with your last seal: a limit removed or "
  + "raised since then is not marked below. Review every value below before sealing; sealing records exactly these values.";
const PAIRING_FIELD_TEXT: Readonly<Record<PrivateOwnerPairingField, string>> = Object.freeze({
  owner: "Hub wallet", bindingDigest: "Pairing binding digest", frontendOrigin: "Hub address", serverAgentId: "Agent on Hub", chainId: "Network",
  runnerFingerprint: "Runner ID",
});
function groupFingerprint(value: string): string { return value.match(/.{1,8}/g)?.join(" ") ?? value; }
function pairingFieldText(view: PrivateOwnerPairingView, field: PrivateOwnerPairingField): string {
  if (field === "owner") return `${view.owner.address} (${CHAIN_TEXT[view.owner.chain]})`;
  return field === "runnerFingerprint" ? groupFingerprint(view.runnerFingerprint) : view[field];
}

async function statusOf(target: PrivateBrainTarget, transport: PrivateOwnerPinTransport): Promise<PrivateOwnerPinData | undefined> {
  try {
    const request = parsePrivateOwnerPinRequest({ ...privateOwnerPinBinding(target), action: "status" });
    const response = validatePrivateOwnerPinReply(request, await transport(target.socketPath, request));
    return response.ok ? response.data : undefined;
  } catch { return undefined; }
}
/** Read-only: whether the seal card is a setup step now (cockpit-flow.ts). */
export async function readPrivateOwnerPinNeed(target: PrivateBrainTarget, transport: PrivateOwnerPinTransport = requestPrivateOwnerPin): Promise<PrivateOwnerPinNeed> {
  const data = await statusOf(target, transport);
  if (!data) return "unavailable";
  const pin = data.pin.state; const authority = data.authority.state;
  if (pin === "unpaired") return "unpaired";
  if (pin === "held" || authority === "held") return "unavailable";
  if (pin === "unpinned" || pin === "invalid" || pin === "mismatch" || authority === "unsealed" || authority === "invalid") return "needed";
  return "sealed";
}

/** Delivery 2 A.3 (decision D8 alternative, read-only): true only while the pin verifies (`pinned`) and the settings seal verifies at the
 * current values (`sealed`); false otherwise; undefined when the status cannot be read. */
export async function readPrivateOwnerPinSealed(target: PrivateBrainTarget, transport: PrivateOwnerPinTransport = requestPrivateOwnerPin): Promise<boolean | undefined> {
  const data = await statusOf(target, transport);
  return data ? data.pin.state === "pinned" && data.authority.state === "sealed" : undefined;
}

/** The authority view's Balchemy-provided connection (A4a final review m3: version 1 text unchanged while the gateway constant is off). */
export function privateOwnerPinBalchemyRpcText(gateway: boolean): string {
  return gateway ? "provided by Balchemy (Balchemy's RPC, checked against public Solana nodes from this computer)"
    : "provided by Balchemy (two independent providers)";
}
/** The seal card's connection line. Version 1: a stored endpoint is the RPC the agent uses. Version 2 (D-20261129-20): Balchemy's
 * connection is always used; a stored endpoint is still sealed (daemon.ts authorityCurrent) and named only as no longer used. */
export function privateOwnerPinRpcText(rpc: { host: string } | null, gateway: boolean): string {
  if (!gateway) return rpc ? `your own RPC at ${rpc.host}` : privateOwnerPinBalchemyRpcText(false);
  return `${privateOwnerPinBalchemyRpcText(true)}${rpc ? `; an RPC saved by an older version (${rpc.host}) is no longer used` : ""}`;
}
/** Security review finding 5: in gateway mode a stored RPC file that is looser than the last seal (added or changed since) is never used by
 * this version, but an older version would use it as its only Solana connection after a rollback. The card says so and offers removing it
 * instead of sealing it. Delta review finding 4: a seal state with no verified comparison (unsealed, invalid, held, sealed_locked: their
 * `looser` is always empty) shows it too for any stored file, in words that do not claim a change since the last seal, so a process that plants
 * the file and also removes or damages the seal record is still named. Empty otherwise. Pure. */
export function privateOwnerPinRpcLooserLines(agentId: string, rpc: { host: string } | null,
  authority: { readonly state: PrivateAuthoritySealState; readonly looser: readonly string[] }, gateway = PRIVATE_BALCHEMY_RPC_GATEWAY_ENABLED): string[] {
  const unverified = authority.state === "unsealed" || authority.state === "invalid" || authority.state === "held" || authority.state === "sealed_locked";
  if (!gateway || rpc === null || (!authority.looser.includes("rpc") && !unverified)) return [];
  const found = authority.looser.includes("rpc") ? `An RPC file for ${rpc.host} was added or changed on this computer since your last seal.`
    : `An RPC file for ${rpc.host} is saved on this computer, and with no verified seal to compare it with now, the program cannot tell whether it was added or changed.`;
  return [`${found} This version never uses it, but an older `
    + "version of Balchemy would use it as its only Solana connection. If you did not save it yourself, do not seal it: press Esc, remove it "
    + `in a terminal with balchemy runner rpc ${agentId} remove, then open this card again. Balchemy's own screen has no command for this, so `
    + "if you are in it, leave it first with Ctrl+Q (the runner keeps running)."];
}
/** The authority view in owner words (the RPC host only; never a revision id or the URL). Review K-2: the most in open trades and the daily
 * loss stop are shown whenever either is set now or in `sealedCaps` (the last seal's limits, when they are looser now), so a removed one reads
 * "no limit". Review K-2a: and always while `kernelLimits` is true, so a limit dropped from the ledger reads "no limit" also where no
 * comparison with the last seal exists. Review K-2a-R1: the seal card passes true for an invalid, unsealed or locked seal whatever
 * PRIVATE_KERNEL_LIMITS_ENABLED (or its spec seam) says. */
export function privateOwnerPinAuthorityLines(view: PrivateAuthorityView, rules: readonly string[], sealedCaps?: PrivateAuthorityCaps,
  kernelLimits = PRIVATE_KERNEL_LIMITS_ENABLED): string[] {
  // Conformance review 15 (glossary 6, 10): Limits with their fixed names and Price tolerance (display only; the seal binds the values).
  const sizing = view.sizing ? `${view.sizing.amountSol} SOL per buy, price tolerance ${(view.sizing.slippageBps / 100).toFixed(2).replace(/\.?0+$/, "")}%`
    : "not set";
  // Conformance review 5 (option B): the view carries no mode, so the words hold for both: a Rules-only approval head cannot arm, an AI-mode
  // one arms for the one-off buys the owner approves in the chat.
  const approval = view.rules.approvalMode === "automatic_within_limits" ? "automatic within your limits, no question per trade"
    : view.rules.approvalMode === "approval_required" ? (PRIVATE_ADHOC_APPROVAL_HEADS
      ? "asks before each trade (new tokens from your sources are held; in AI mode an armed agent trades only the one-off buys you approve in the chat, and in Rules only arming refuses)"
      : "asks before each trade (arming refuses while this applies)") : "no confirmed rules yet";
  const price = view.modelPrice ? `${view.modelPrice.model}: ${formatPrivateModelUsd(view.modelPrice.inputMicroUsdPerMillion)} per million input tokens, `
    + `${formatPrivateModelUsd(view.modelPrice.outputMicroUsdPerMillion)} per million output tokens` : "none captured (the budget counts at the highest listed price)";
  const kernel = kernelLimits || view.caps.openTotal || view.caps.dailyLoss || sealedCaps?.openTotal || sealedCaps?.dailyLoss;
  return [privateOwnerPinCapsLine(view.caps),
    ...(kernel ? [privateKernelLimitsLine(view.caps)] : []),
    `  Buy size: ${sizing}`,
    ...(view.rules.revisionId === null ? ["  Strategy: no confirmed rules yet"]
      : ["  Strategy (built by the runner from the confirmed rules; not written by the AI model):", ...rules.map((line) => `    ${line}`)]),
    `  Trade approval: ${approval}`,
    `  Solana connection: ${privateOwnerPinRpcText(view.rpc, PRIVATE_BALCHEMY_RPC_GATEWAY_ENABLED)}`,
    `  AI model: ${view.model ? `${view.model.provider} / ${view.model.model}` : "none saved"}`,
    `  AI model price: ${price}`,
    `  AI budget: ${formatPrivateModelUsd(view.budget.dailyLimitMicroUsd)} per UTC day`,
    `  AI calls per day: ${view.autonomy.dailyCallLimit}`,
    `  Sources: ${view.launchpads.ids.length ? view.launchpads.ids.join(", ") : "none"}${launchpadsBound(view)
      ? " (a launchpad change made in the Hub applies without a new seal while your signed bankroll is an amount)" : ""}`,
    // A2: shown only once a wallet-signed guardrails record exists (a legacy card is unchanged).
    ...(view.guardrails === undefined ? [] : [view.guardrails === null ? "  Signed guardrails: unreadable on this computer (sign them again: the guardrails raise command opens the request)"
      // D2 F5: these are the values in force (the signed ones, or tighter ones set on this computer), not the signed values as such.
      : `  Guardrails in force (version ${view.guardrails.version}: what you signed, or tighter where you lowered it here): bankroll ${formatPrivateCap(view.guardrails.local.bankroll)}, `
        + `per trade ${formatPrivateCap(view.guardrails.local.maxTrade)}, in open trades ${formatPrivateCap(view.guardrails.local.maxOpenExposure)}, `
        + `open trades ${view.guardrails.local.maxOpenTrades.kind === "none" ? "no limit" : view.guardrails.local.maxOpenTrades.count}, `
        + `stop-loss never deeper than ${view.guardrails.local.maxStopLossBps / 100}%, per day ${formatPrivateCap(view.guardrails.local.daily)}`])];
}

/** The Max per buy and Max per day line of the seal card (conformance review 15, glossary 6). */
function privateOwnerPinCapsLine(caps: Pick<PrivateAuthorityCaps, "perTrade" | "perTradeBasis" | "daily" | "dailyBasis">): string {
  return `  Max per buy: ${formatPrivateCap(caps.perTrade, caps.perTradeBasis)}  Max per day (UTC day): ${formatPrivateCap(caps.daily, caps.dailyBasis)}`;
}
/** Review K-2: the limits of the last seal, all four values, shown when they are looser now. */
export function privateOwnerPinSealedCapsLines(caps: PrivateAuthorityCaps): string[] {
  return ["Your limits at your last seal:", privateOwnerPinCapsLine(caps), privateKernelLimitsLine(caps)];
}
/** A2 T8, K3 = a (plan R8: its cost is on the card): the guardrails this card seals carry a SIGNED bankroll amount (the comparison then hides
 * the launchpad field), so a Hub launchpad change is no longer a looser change that pauses new buys. */
function launchpadsBound(view: PrivateAuthorityView): boolean {
  return !!view.guardrails && privateLaunchpadsBoundByBankroll({ guardrails: view.guardrails }, { guardrails: view.guardrails });
}
const REFUSAL_TEXT: Readonly<Partial<Record<PrivateOwnerPinChannelError, string>>> = Object.freeze({
  not_paired: "This agent is not paired with your Hub account yet, so there is no Hub wallet to seal. Pair it first.",
  wallet_missing: "This agent has no trading wallet yet; the seal uses its key. Create or import it first.",
  wallet_locked: "The trading wallet is locked; the seal needs it unlocked. Unlock it first.",
  shown_mismatch: "The Hub wallet, its binding or a setting changed while this card was open. Nothing was sealed; open the card again and compare it once more.",
  // UX recheck S4: the shell steps say how to reach a terminal from Balchemy's own screen (the same words as privateOwnerPinRpcLooserLines).
  // UX recheck NP4: /status and the Ctrl+Q route come before any shell command (the order of the arm card's state_unavailable).
  state_unavailable: "The local pairing, wallet or settings state could not be confirmed. Nothing was sealed; /status shows it. An RPC file "
    + "an older version saved that cannot be read also causes this: Balchemy's own screen has no command to remove it, so if you are in it, "
    + "leave it first with Ctrl+Q (the runner keeps running). Then, in a terminal, balchemy runner status shows the state, and if balchemy "
    + "runner rpc <agent> status says the RPC file cannot be read, remove it with balchemy runner rpc <agent> remove.",
  closing: "The runner is closing. Nothing was sealed.",
  unknown_agent: "This agent is not registered with the running runner.",
  // A2 T7: the seal never drops the guardrails latch or seals an unreadable or older guardrails record (only a new signature repairs it).
  // A2 security F7: this card already sealed your Hub wallet again when its seal was lost, so raise works after this refusal.
  guardrails_unsealed: "Your signed guardrails are missing, damaged or older than the ones sealed here, so your settings were not sealed. Sign them again "
    + "(balchemy runner guardrails <agent> raise: the runner opens the request and you sign it in Hub), then seal. New buys stay paused until then.",
  // A2 D2 F6: the recovery read did not answer, so the record on this computer may be older than the one Balchemy holds.
  guardrails_check_unavailable: "Balchemy could not be asked for your newest signed guardrails right now, so the guardrails on this computer were not "
    + "sealed (they could be an older record). Nothing was sealed; try again once Balchemy answers. New buys stay paused until then.",
});
function refusalText(code: PrivateOwnerPinChannelError, agentId: string, directory: string): string {
  if (code === "authority_mark_held") return privateAuthorityMarkHeldText(agentId, directory);
  return (REFUSAL_TEXT[code] ?? `The runner refused the seal (${code.replace(/_/g, " ")}). Nothing was sealed.`).replace(/<agent>/g, agentId);
}
/** A2 security G1 item 5: which file blocks every seal write and what the owner does; the runner never deletes it itself. */
export function privateAuthorityMarkHeldText(agentId: string, directory: string): string {
  const files = privateAuthorityMarkFiles(agentId);
  return [`The anti-rollback mark of ${agentId} on this computer is incomplete, unreadable or not this runner's, so no seal can be written while it is there.`,
    "Nothing was sealed, and nothing was deleted: the runner never removes this file by itself.",
    `It is in ${directory}:`, `  ${files.snapshotFile}`, `  ${files.markerFile} (one of the two may be missing)`,
    "If you did not change these files yourself, someone else on this computer may have: check your account before you go on.",
    "To repair it, move both files out of that folder (keep them if you want to look at them), then run the seal card again "
      + `(balchemy runner owner-pin ${agentId}). The seal card needs Balchemy to answer its check of your newest signed guardrails; `
      + "if it refuses, try again once Balchemy answers. New buys stay paused until it seals; stop-loss and take-profit keep running."].join("\n");
}

/** The seal card: shows everything, asks one Enter, then the passphrase, then seals (one frame, its proof first). */
export async function runPrivateOwnerPinSeal(options: PrivateOwnerPinSealOptions): Promise<PrivateOwnerPinSealResult> {
  const { target, prompt } = options;
  const agentId = target.agentId;
  const transport = options.transport ?? requestPrivateOwnerPin;
  const refused = (text: string): PrivateOwnerPinSealResult => ({ kind: "refused", agentId, text });
  const data = await statusOf(target, transport);
  if (!data) return refused("The seal state could not be read from the runner. Nothing was sealed; /status shows it. An RPC file an older version "
    + "saved that cannot be read also causes this: Balchemy's own screen has no command to remove it, so if you are in it, leave it first with "
    + "Ctrl+Q (the runner keeps running). Then, in a terminal, balchemy runner status shows the state, and if balchemy runner rpc "
    + `${agentId} status says the RPC file cannot be read, remove it with balchemy runner rpc ${agentId} remove.`);
  const { pin, authority } = data;
  if (pin.state === "unpaired" || !pin.pairing) return refused(REFUSAL_TEXT.not_paired!);
  if (pin.state === "held" || authority.state === "held") return refused(REFUSAL_TEXT.state_unavailable!.replace(/<agent>/g, agentId));
  const pairing = pin.pairing;
  const view = authority.current;
  let rules: string[] = [];
  if (view.rules.revisionId !== null) {
    // A2 D2 F2: under guardrails, what runs under the guardrails this card seals (and the buy size it seals).
    const guarded = view.guardrails ? { limits: privateGuardrailsEffective(view.guardrails), sizingAmountSol: view.sizing?.amountSol } : undefined;
    const described = await (guarded ? options.describeRules(agentId, view.rules.revisionId, guarded) : options.describeRules(agentId, view.rules.revisionId))
      .catch(() => undefined);
    // The digest commits only to the revision id: a review of another revision is never shown under it.
    if (!described) return refused("The confirmed rules could not be read in plain words right now (or they changed while this card opened). Nothing was sealed; try again.");
    rules = described;
  }
  // Re-verify D2 N5: guardrails whose stop-loss is tighter than the one open positions follow now (an edit of the guardrails file sealed
  // here) list what that stop-loss sells at the last valuation, as the tighten card does (M8). Read only, and only when this card seals
  // guardrails (a legacy card sends no extra frame and is unchanged).
  let stopLines: string[] = [];
  if (view.guardrails) {
    const preview = await readPrivateGuardrailsStopPreview(target, privateGuardrailsEffective(view.guardrails).maxStopLossBps,
      options.guardrailsTransport).catch(() => undefined);
    // Delivery 3a-1 reader: a position with no automatic stop (null) gains one from this guardrail, so it is listed like a tighter one.
    if (preview?.items.some((item) => item.stopBps === null || item.nextStopBps < item.stopBps)) {
      stopLines = ["", "The stop-loss guardrail this card seals is tighter than the one your open positions follow now. Sealing it applies it to them at once.",
        ...privateGuardrailsStopPreviewLines(preview)];
    } else if (!preview || preview.more > 0) {
      // A2 security F5: a list that could not be read, or open positions beyond the ones listed (never compared here), is never silent.
      stopLines = ["", "Sealing applies the stop-loss guardrail of this card to every open position at once.", ...privateGuardrailsStopPreviewLines(preview)];
    }
  }
  const address = pairing.owner.address;
  // Old and new whenever ANY pinned field differs from the pairing record (not only the address).
  const changed = pin.pinned ? privateOwnerPairingDiff(pin.pinned, pairing) : [];
  const old = pin.pinned && changed.length ? pin.pinned : undefined;
  // Review F3: a changed pairing or looser settings never seal on the session passphrase or the arm card's `known` one: asked fresh.
  // Security review c finding 5: neither does a card that names a stored RPC file (privateOwnerPinRpcLooserLines), also in the unverified seal
  // states whose looser list is always empty (a planted file with the seal record removed).
  const rpcLines = privateOwnerPinRpcLooserLines(agentId, view.rpc, authority);
  const changedFresh = old !== undefined || authority.looser.length > 0;
  const askFresh = changedFresh || rpcLines.length > 0;
  const reuse = !askFresh && (options.known !== undefined || options.proofSecret?.session?.peek() !== undefined);
  const lines = [...(options.reason ? [options.reason, ""] : []),
    `Seal your Hub wallet and your settings for ${agentId} on this computer.`,
    `Your Hub wallet (the wallet you signed in to Hub with), ${CHAIN_TEXT[pairing.owner.chain]}:`, `  ${address}`,
    "Compare the WHOLE address, character by character, with the wallet you signed in to Hub with. If any character differs, stop here: "
      + "someone may have changed the pairing record on this computer.",
    "Hub address this agent is paired with:", `  ${pairing.frontendOrigin}`,
    "Check the Hub address too: it must be exactly the address of the Balchemy Hub you signed in to (your browser's address bar). "
      + "If it differs, stop here.",
    `Agent on Hub: ${pairing.serverAgentId} (network ${pairing.chainId})`,
    `Runner ID: ${groupFingerprint(pairing.runnerFingerprint)} (the one Hub's pairing page showed)`,
    ...(old ? [`Sealed before (${new Date(old.pinnedAt).toISOString()}), and different now:`,
      ...changed.map((field) => `  ${PAIRING_FIELD_TEXT[field]}: was ${pairingFieldText(old, field)}, now ${pairingFieldText(pairing, field)}`),
      changed.includes("owner") ? "The address above is a DIFFERENT wallet. Seal it only if you paired this agent again yourself with that wallet."
        : "The pairing above differs from your last seal. Seal it only if you paired this agent again yourself."] : []),
    ...(pin.state === "pinned" && !old ? ["This wallet is already sealed; sealing again also records the settings below."] : []),
    ...(pin.state === "mismatch" && !old ? ["The earlier seal on this computer was made with another trading wallet; this replaces it."] : []),
    ...(pin.state === "invalid" ? ["The earlier seal on this computer does not verify any more (edited or from another wallet); this replaces it."] : []),
    `Pairing binding digest: ${pairing.bindingDigest}`,
    "", `Settings this seal records. A later change that loosens one of them keeps new buys paused until you seal again${launchpadsBound(view)
      ? " (except a launchpad change made in the Hub: while your signed bankroll is an amount, the bankroll bounds what any source can lose)" : ""}:`,
    ...(authority.state === "invalid" ? [PRIVATE_OWNER_PIN_SEAL_TAMPER_TEXT] : []),
    ...(authority.state === "sealed_locked" ? [PRIVATE_OWNER_PIN_SEAL_LOCKED_TEXT] : []),
    // Review K-2a-R1: an invalid, unsealed or locked seal has no comparison with the last seal, so the kernel line always shows there
    // ("no limit" for an absent one), whatever the switch or the card seam says.
    ...privateOwnerPinAuthorityLines(view, rules, authority.sealedCaps, (options.kernelLimits ?? PRIVATE_KERNEL_LIMITS_ENABLED)
      || authority.state === "invalid" || authority.state === "unsealed" || authority.state === "sealed_locked"),
    ...(authority.looser.length ? [`Looser now than your last seal: ${authority.looser.map((field) => FIELD_TEXT[field]).join(", ")}. `
      + "Seal only if you made these changes yourself."] : []),
    ...rpcLines,
    // Review K-2: looser spend limits show every value the last seal held beside the ones above.
    ...(authority.sealedCaps ? privateOwnerPinSealedCapsLines(authority.sealedCaps) : []),
    ...(authority.state === "unsealed" && authority.sealedAt === null && pin.state !== "unpinned" ? ["Your settings have no seal on this computer (never sealed, or the seal was removed)."] : []),
    ...stopLines,
    "", reuse
      ? "Press Enter to seal (Esc cancels; nothing is sealed). The passphrase you already typed in this session seals it; if it does not fit, you are asked for it."
      : `Press Enter to seal (Esc cancels; nothing is sealed). Then your trading wallet passphrase${changedFresh
        ? ", typed again even if you typed it earlier, because the pairing or the settings changed"
        : askFresh ? ", typed again even if you typed it earlier, because of the RPC file named above" : ""}.`, ""];
  await options.write(lines.join("\n"));
  // Plan section 2.9: a rules line under the guardrails this version cannot describe blocks the seal (nothing is asked or sent).
  if (rules.some((line) => line.startsWith(PRIVATE_GUARDRAILS_UNDESCRIBED))) {
    return refused("The rules review has a line this version cannot describe (marked ×), so nothing was sealed. Change the strategy, then seal again.");
  }
  if (prompt.closed) return { kind: "cancelled", agentId, reason: "input_closed" };
  const answer = await prompt.line(PRIVATE_OWNER_PIN_CONTINUE_PROMPT);
  if (answer === null || prompt.closed) return { kind: "cancelled", agentId, reason: "input_closed" };
  // Every pairing field shown above is echoed: the daemon refuses if any of them changed after this card showed it.
  const build = (passphrase?: string): PrivateOwnerPinRequest => parsePrivateOwnerPinRequest({ ...privateOwnerPinBinding(target), action: "seal",
    ownerAddress: address, bindingDigest: pairing.bindingDigest, frontendOrigin: pairing.frontendOrigin, serverAgentId: pairing.serverAgentId,
    chainId: pairing.chainId, runnerFingerprint: pairing.runnerFingerprint, authorityDigest: authority.currentDigest,
    ...(passphrase !== undefined ? { passphrase } : {}) });
  // Fresh ask: a plain function (it carries no session, so the exchange offers none) that remembers what the owner typed for the session
  // once the seal applied.
  const base: SocketProofSecret = options.proofSecret ?? ((label) => prompt.secret(label));
  let typed: string | undefined;
  const secret: SocketProofSecret = askFresh ? async (label) => { const value = await base(label); if (value !== null) typed = value; return value; } : base;
  let outcome: SocketProofOutcome<PrivateOwnerPinResponse>;
  try {
    outcome = await exchangeWithSocketProof({ build, proveFirst: true, label: PRIVATE_OWNER_PIN_PASSPHRASE_PROMPT,
      send: async (request) => validatePrivateOwnerPinReply(request, await transport(target.socketPath, request)),
      error: (reply) => (reply.ok ? undefined : reply.error), secret,
      ...(options.known !== undefined && !askFresh ? { known: options.known } : {}), unlock: socketProofUnlock(target, options.walletTransport) });
  } catch (error: unknown) {
    if (error instanceof PrivateOwnerPinTransportError && error.code === "connection_unavailable") return refused("The runner could not be reached. Nothing was sealed.");
    return { kind: "outcome_unknown", agentId };
  }
  if (outcome.kind === "cancelled") return { kind: "cancelled", agentId, reason: "input_closed" };
  if (outcome.kind !== "response") return refused(socketProofText(outcome, agentId).replace("this change", "the seal"));
  const response = outcome.response;
  if (!response.ok) {
    if (response.error === "write_outcome_unknown") return { kind: "outcome_unknown", agentId };
    return refused(refusalText(response.error, agentId, path.dirname(target.socketPath)));
  }
  if (askFresh && typed !== undefined) options.proofSecret?.session?.remember(typed);
  const serverCheck = response.data.serverCheck;
  return { kind: "sealed", agentId, ownerAddress: address, replaced: old !== undefined || pin.state === "pinned" || pin.state === "invalid"
    || pin.state === "mismatch", ...(launchpadsBound(view) ? { launchpadsBound: true as const } : {}), ...(serverCheck ? { serverCheck } : {}) };
}

/** The Balchemy row / CLI text of one seal result (code-built; never a passphrase). */
export function formatPrivateOwnerPinResult(result: PrivateOwnerPinSealResult | { kind: "dry_run"; agentId: string }): string {
  switch (result.kind) {
    case "dry_run": return `Seal preview for ${result.agentId}. No connection, prompt or change made.\n`;
    case "sealed": return [`Sealed on this computer: your Hub wallet ${result.ownerAddress} and the settings shown for ${result.agentId}.`,
      `Arming and new buys now trust only this wallet and settings at or below these; a looser change pauses new buys until you seal again${result.launchpadsBound
        ? " (except a launchpad change made in the Hub, while your signed bankroll is an amount)" : ""}.`,
      ...(result.serverCheck ? [PRIVATE_GUARDRAILS_SERVER_CHECK_TEXT[result.serverCheck]] : []), ""].join("\n");
    case "cancelled": return "Seal cancelled. Nothing was sealed.\n";
    case "refused": return `${result.text}\n`;
    case "outcome_unknown": return [`The seal outcome is unknown for ${result.agentId}. Nothing was retried.`,
      `Read it again: balchemy runner owner-pin ${result.agentId} shows the current seal before anything is sealed.`, ""].join("\n");
  }
}

export interface PrivateOwnerPinCommandOptions {
  args: string[]; directory: string; interactive: boolean;
  flags: Pick<CliFlags, "json" | "ci" | "yes" | "force" | "dryRun" | "quiet">;
  write(text: string): void | Promise<void>;
  describeRules: PrivateOwnerPinRulesReview;
  resolveTarget?(agentId: string): PrivateBrainTarget;
  transport?: PrivateOwnerPinTransport;
  walletTransport?: PrivateTradingWalletTransport;
  createPrompt?(): WalletPrompt;
  guardSignals?(cleanup: () => void): () => void;
}
/** `balchemy runner owner-pin <agent>`: the seal card in a real terminal (the Enter and the hidden passphrase need one). */
export async function runPrivateOwnerPinCommand(options: PrivateOwnerPinCommandOptions): Promise<PrivateOwnerPinSealResult | { kind: "dry_run"; agentId: string }> {
  const [agentId] = options.args;
  if (options.args.length !== 1 || !isId(agentId) || options.flags.yes || options.flags.force || options.flags.quiet) {
    throw new TerminalError({ code: "RUNTIME_ERROR", title: "Invalid owner-pin command", cause: "Use runner owner-pin <agent>.",
      fix: "Pass one local agent label. --yes, --force and --quiet are not supported: the seal needs you to compare the address, press Enter and type your passphrase.", exitCode: 2 });
  }
  if (options.flags.dryRun) return { kind: "dry_run", agentId };
  if (!options.interactive || options.flags.json || options.flags.ci) {
    throw new TerminalError({ code: "TERMINAL_UNSUPPORTED_TUI", title: "Interactive seal terminal required",
      cause: "Sealing your Hub wallet and settings needs a real terminal: you compare the whole address, press Enter and type your passphrase.",
      fix: "Run without --json or --ci in a terminal on the runner's device.", exitCode: 2 });
  }
  let target: PrivateBrainTarget;
  try { target = Object.freeze({ ...(options.resolveTarget ? options.resolveTarget(agentId) : readPrivateBrainTarget(options.directory, agentId)) }); }
  catch { throw runnerNotRunningError(agentId, knownRunnerAgents(options.directory)); }
  if (target.agentId !== agentId) throw new TerminalError({ code: "RUNTIME_ERROR", title: "Invalid owner-pin command", cause: "Agent mismatch.", fix: "Try again.", exitCode: 2 });
  const prompt = (options.createPrompt ?? createWalletPrompt)();
  const release = (options.guardSignals ?? guardTerminalSignals)(() => prompt.close());
  try {
    return await runPrivateOwnerPinSeal({ target, write: options.write, prompt, describeRules: options.describeRules,
      ...(options.transport ? { transport: options.transport } : {}), ...(options.walletTransport ? { walletTransport: options.walletTransport } : {}) });
  } finally { release(); prompt.close(); }
}
