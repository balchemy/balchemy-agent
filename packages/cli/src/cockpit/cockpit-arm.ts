/** Cockpit UX T11 (design of 26 Nov 2026, screen 7): the in-screen arm card and its result row, in plain words. Code-built from the
 * runner's precheck summary only (never model text). Arming stays its own act: the typed `ARM <agent>`, its exact comparison, the
 * passphrase and the digest-bound arm request are the arm command's own and unchanged (private-arming-ui.ts); this file only words what the
 * owner reads. Technical lines (the full address, the Hub link id, revisions, the RPC hosts) sit in the card's Tab details block. */
import { CARD_DETAILS } from "../tui/cockpit/card-host.js";
import { ownerTextLine } from "../runner/owner-text.js";
import { lamportsToSol, privateRpcHostLabel, PRIVATE_START_MAX_FEE_BPS, type PrivateArmResult, type PrivateArmReviewInput,
  type PrivateStartDifference } from "../runner/private-arming-ui.js";
import type { PrivateArmingChannelError, PrivateArmingSummary } from "../runner/private-arming-protocol.js";
import type { PrivateCapBasis, PrivateCapSetting } from "../runner/private-spend-cap.js";
import { PRIVATE_RPC_GATEWAY_DISPLAY_HOST } from "../runner/private-rpc-routing.js";
import { PRIVATE_KERNEL_DAY_LOSS_WORDS } from "../runner/private-kernel-limits.js";
import { SETUP_WITNESS_PRIVACY_TEXT } from "../runner/setup-guide.js";
import { PRIVATE_ADHOC_APPROVAL_HEADS } from "../runner/private-adhoc-arming.js";

function percent(bps: number): string { return `${(bps / 100).toFixed(2).replace(/\.?0+$/, "")}%`; }
function shortAddress(address: string): string { return address.length > 12 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address; }
function limitText(cap: PrivateCapSetting, basis: PrivateCapBasis | null): string {
  if (cap.kind === "none") return "no limit (your choice)";
  if (cap.kind !== "lamports") return "not set";
  return basis ? `${lamportsToSol(cap.lamports)} (${percent(basis.percentBps)} of ${lamportsToSol(basis.balanceLamports)}, fixed when saved)` : lamportsToSol(cap.lamports);
}
function row(label: string, value: string): string { return `  ${label.padEnd(18)} ${value}`; }
function feeText(summary: PrivateArmingSummary): string {
  return summary.fee.state === "shown"
    ? `${percent(summary.fee.rateBps)} of each buy (${lamportsToSol(summary.fee.feeLamports)} on a ${lamportsToSol(summary.fee.grossInputLamports)} buy)`
    : "shown at each trade (it could not be read right now)";
}
/** Why an arm buys nothing yet, and what turns new buys on, without command names. */
const HOLD_TEXT: Readonly<Record<NonNullable<PrivateArmReviewInput["hold"]>, string>> = Object.freeze({
  submission_unresolved: "Selling only for now: a trade from before is not settled yet. Stop loss and take profit work for your open positions; "
    + "new buys start by themselves once that trade is settled.",
  authority_unsealed: "Selling only for now: your settings changed since you confirmed your Hub wallet, or they could not be read. New buys stay "
    + "off until you confirm them again; then /resume turns new buys on.",
  // D-20261129-29 (N1): never "signed" (the mode may come from a record that is unreadable or not confirmed here).
  judgment_guardrails: "Selling only for now: AI mode cannot be combined with Hub limits yet, so this agent buys nothing while both are on, "
    + "and /resume cannot turn new buys on. Stop loss and take profit work for your open positions. To buy again, change the strategy with "
    + "/strategy to one without AI mode, or remove the Hub limits.",
  guardrails_unverified: "Selling only for now: your signed limits cannot be checked on this computer. New buys stay off until they are "
    + "confirmed again; then /resume turns new buys on.",
  check_pending: "Selling only for now: Balchemy has not answered yet whether you signed limits. When it answers, /resume turns new buys on.",
});

/** Review F5: the arm card's line when Balchemy's check for newer signed safety limits did not settle (the CLI keeps its own wording). */
const SERVER_CHECK_TEXT: Readonly<Record<NonNullable<PrivateArmReviewInput["serverCheck"]>, string>> = Object.freeze({
  unanswered: "Balchemy did not answer just now about newer signed limits, so the ones confirmed on this computer apply.",
  unverified: "Balchemy's answer about newer signed limits did not check out on this computer, so it was not used and the ones confirmed on this "
    + "computer apply. This is not a connection problem; if it repeats, check that this agent is still linked to your own Hub wallet.",
});

/** The arm card (design screen 7): what the step asks for, what arming does, the money facts, how to stop it, then the typed phrase. */
export function cockpitArmReview(input: PrivateArmReviewInput): { text: string; label: string } {
  const { agentId, summary, hold } = input;
  const phrase = `ARM ${agentId}`;
  const sellingOnly = hold !== undefined;
  const guardrails = summary.guardrailCaps;
  // The exits-only forms with no limits in force: no buy size and no stop loss of the strategy are shown as what runs.
  const noBuys = hold === "guardrails_unverified" || hold === "judgment_guardrails";
  const lines = ["This step asks for: a typed phrase · your passphrase.", "",
    sellingOnly ? `Arming lets ${agentId} sell its open positions by itself (stop loss and take profit), starting now. It buys nothing yet.`
      : `Arming lets ${agentId} trade real money by itself, starting now.`,
    ...(hold ? [HOLD_TEXT[hold]] : []),
    ...(summary.judgment && PRIVATE_ADHOC_APPROVAL_HEADS && !sellingOnly ? [COCKPIT_ARM_APPROVAL_HEAD_TEXT] : []), "",
    row("Trading wallet", shortAddress(summary.walletAddress)),
    ...(noBuys ? [row("Buy size", "none while selling only")]
      // Review A F-6: an AI buy may be a share or a multiple of the buy size the strategy quotes, up to the most per buy.
      : [row("Buy size", summary.judgment ? `${summary.sizingAmountSol} SOL, or a share or multiple of it your strategy quotes, up to your Max per buy`
        : `${summary.sizingAmountSol} SOL`), row("Max per buy", limitText(summary.perTrade, summary.perTradeBasis)),
        row("Max per day", `${limitText(summary.daily, summary.dailyBasis)}${summary.daily.kind === "lamports" ? " (the day resets at 00:00 UTC)" : ""}`),
        // Stage K (review K-2): the most in open trades and the daily loss stop in force, only when one is set.
        ...(summary.kernelCaps ? [row("Open trades", summary.kernelCaps.openTotal ? `at most ${lamportsToSol(summary.kernelCaps.openTotal.lamports)} in all` : "no limit"),
          row("Daily loss stop", summary.kernelCaps.dailyLoss ? `${lamportsToSol(summary.kernelCaps.dailyLoss.lamports)} (${PRIVATE_KERNEL_DAY_LOSS_WORDS})` : "no limit")] : [])]),
    ...(guardrails ? [row("Signed limits", `total budget ${limitText(guardrails.bankroll, null)} · in open trades ${limitText(guardrails.maxOpenExposure, null)} · `
      + `open trades ${guardrails.maxOpenTrades.kind === "none" ? "no limit" : guardrails.maxOpenTrades.count}`)] : []),
    row("Strategy", noBuys ? `each open position keeps its own stop loss · ${summary.takeProfitLevels} take-profit level${summary.takeProfitLevels === 1 ? "" : "s"}`
      : `stop loss ${percent(summary.stopLossBps)} · ${summary.takeProfitLevels} take-profit level${summary.takeProfitLevels === 1 ? "" : "s"}`),
    row("Price tolerance", percent(summary.sizingSlippageBps)),
    row("Fee", feeText(summary)),
    row("Connection", summary.rpcHost === PRIVATE_RPC_GATEWAY_DISPLAY_HOST || /^balchemy:/.test(summary.rpcHost) ? "provided by Balchemy" : "your own Solana connection"),
    ...(input.serverCheck ? [SERVER_CHECK_TEXT[input.serverCheck]] : []), "",
    "Stop loss and take profit run only while this computer is on, the runner is running and the wallet is unlocked. If any of these stop,",
    "nothing sells for you. While armed, the runner keeps this computer awake (a closed lid on battery can still sleep it).",
    "To stop it: /pause stops new buys, /stop stops everything. Stopping it from your Hub page stops selling too.",
    "After the runner restarts it is never armed until you arm it again.", "",
    `${CARD_DETAILS}Trading wallet address: ${summary.walletAddress}`,
    `${CARD_DETAILS}Hub link: ${summary.walletBindingId}`,
    `${CARD_DETAILS}Limits revision ${summary.limitsRevision} · rules ${summary.rulesRevisionId} · runtime version ${summary.runtimeVersion}`,
    `${CARD_DETAILS}Solana connection: ${privateRpcHostLabel(summary.rpcHost)}`,
    `Type exactly ${phrase} to continue. Any other answer cancels.`, ownerTextLine("type", phrase), ""];
  return { text: lines.join("\n"), label: phrase };
}

/** 0.13.0 U4 (D-20261204-03, option B): the arm card's refusal of an approval head. With option B on (both one-off buy switches) only a
 * Rules-only approval head is refused (an AI-mode one arms for its approved one-off buys); off, every approval head is refused as before. */
export function cockpitArmOwnerApprovalText(optionB: boolean): string {
  return optionB
    ? "the saved strategy asks before each trade, and a strategy without AI mode cannot trade that way. Change it with /strategy (in AI mode it "
      + "arms for the one-off buys you approve in the chat), then arm again."
    : "the saved strategy still asks before each trade. Finish setup (it turns that off with your confirmation), then arm again.";
}
/** U4 (option B): the arm card's line for an AI-mode head while option B is on; it is conditional, so it is true whether or not this head asks. */
export const COCKPIT_ARM_APPROVAL_HEAD_TEXT = "If your strategy asks for your approval before each trade, the armed agent trades only the one-off buys "
  + "you approve on their row in the chat, and their stop-loss and take-profit; new tokens from your sources are held as approval before trade.";

/** Conformance review 5, 7 and N9 (D-20261204-03, option B): the approval_off card's first lines, in the words of the feed notice. The card
 * does not know the mode, so with option B on the words hold for both modes. */
export function cockpitApprovalOffCardText(optionB: boolean): string {
  return optionB
    ? "Your strategy asks for your approval before each trade, so new tokens from your sources are held. In AI mode an armed agent buys only "
      + "the one-off buys you approve in the chat; in Rules only arming refuses while approval applies. Turning approval off lets it trade by "
      + "itself within your limits.\n"
    : "Your strategy still asks for your approval before each trade. In-app trade approval is not available yet, so arming refuses while it applies.\n";
}

/** The arm card's result row: what happened and the one next step, in plain words (no command names besides cockpit slash commands).
 * Review F5: one sentence for EVERY refusal code (the compiler checks the record is complete). */
export const COCKPIT_ARM_REFUSAL: Readonly<Record<PrivateArmingChannelError, string>> = Object.freeze({
  wallet_locked: "the trading wallet is locked. Unlock it (Ctrl+E), then arm again.",
  wallet_missing: "this agent has no trading wallet yet. Finish setup first.",
  wallet_unbound: "the trading wallet is not linked to your Hub account yet. Finish the link step, then arm again.",
  wallet_binding_inactive: "the trading wallet's link to your Hub account is not active. Link it again, then arm again.",
  not_paired: "this agent is not linked to your Hub account yet. Finish the link step, then arm again.",
  rules_missing: "there is no saved strategy yet. Finish setup first.",
  rules_not_executable: "part of the saved strategy cannot run in this version. Change it with /strategy, then arm again.",
  rules_shadow_mode: "the saved strategy is set not to trade. Change it with /strategy, then arm again.",
  stop_loss_missing: "the saved strategy has no stop loss. Add one with /strategy, then arm again.",
  owner_approval_required: cockpitArmOwnerApprovalText(PRIVATE_ADHOC_APPROVAL_HEADS),
  limits_missing: "the limits are not saved yet. Finish setup first.",
  sizing_missing: "no buy size is saved yet. Finish setup first.",
  sizing_slippage_above_bound: "the price tolerance is so high that no buy could go through. Lower it in Settings, then arm again.",
  passphrase_rejected: "that passphrase was not accepted. Nothing was armed; arm again with /arm.",
  version_conflict: "something changed while you read the card. Nothing was armed; arm again with /arm.",
  revision_conflict: "a setting changed while you read the card. Nothing was armed; arm again with /arm to see it.",
  summary_changed: "a setting changed while you read the card. Nothing was armed; arm again with /arm to see it.",
  already_armed: "it is already armed.",
  agent_paused: "the agent is paused. /resume returns it to not armed, then arm again.",
  agent_stopped: "the agent is stopped. /resume returns it to not armed, then arm again.",
  lease_unavailable: "the runner is waiting to check in with Balchemy. Check your network, then arm again.",
  approval_unavailable: "Balchemy could not be reached for your wallet approval. Check your network, then arm again.",
  approval_mismatch: "Balchemy's answer did not match what this runner asked you to approve. Do not sign that page; arm again with /arm, "
    + "and contact Balchemy support if it repeats.",
  approval_superseded: "a newer wallet approval is already stored on this computer, so this one was not used. Arm again with /arm.",
  owner_wallet_approval_missing: "your wallet approval for trading on this computer is missing. Arm again with /arm: it shows a Hub page where "
    + "you sign once with your own wallet (signing never arms by itself).",
  owner_approval_unverifiable: "this runner cannot check your wallet approval (a Base wallet, or a different Solana network). Nothing trades; "
    + "contact Balchemy support.",
  balance_unavailable: "the trading wallet balance could not be read. Arm again in a moment.",
  // D-20261205-01: say what is wrong instead of "in a moment" (it can stay refused for long: no link, offline, or not offered).
  rpc_missing: "Balchemy's Solana connection is not ready for this agent, so nothing was armed. The runner gets it only while the agent is "
    + "linked to Balchemy and the runner is online; if it stays not ready, Balchemy is not offering it right now or this version needs an "
    + "update. /status shows the connection; arm again once it is ready.",
  rpc_public: "Balchemy's Solana connection is not available for this agent, so nothing was armed (a public connection cannot trade). "
    + "/status shows the connection; arm again once it is ready.",
  submission_unresolved: "a trade from before is not settled yet. Arm again once it is settled; /status shows it.",
  submission_unrelayed: "a trade signed before a restart was never sent. The runner ends it by itself while it is not armed; arm again after that.",
  copy_unacknowledged: "a transaction with this trading wallet's key was made outside Balchemy, so nothing trades until it is checked. /status shows it.",
  exits_unavailable: "this version cannot sell by itself, so it cannot be armed. Nothing trades.",
  guardrails_missing: "the saved strategy has no stop loss, and no signed limit gives one. Add one with /strategy, then arm again.",
  guardrails_unverifiable: "your signed limits cannot be checked on this computer. Sign them again with /limits, then arm again.",
  // D-20261129-29 (N1): arming itself arms selling only; this refusal comes from a request that would turn buys on.
  judgment_guardrails_unsupported: "AI mode cannot be combined with Hub limits yet, so this agent never buys while both are on. Arming still lets "
    + "it sell its open positions (stop loss and take profit). To buy again, change the strategy with /strategy to one without AI mode, or remove "
    + "the Hub limits.",
  guardrails_unsealed: "your signed limits are not confirmed on this computer yet. Arm again with /arm: it asks you to confirm them first.",
  guardrails_check_unavailable: "Balchemy did not answer whether you signed newer limits. Check your network, then arm again.",
  guardrails_active: "this agent uses signed limits, so the older limits do not apply. Arm again with /arm.",
  owner_pin_missing: "your Hub wallet is not confirmed on this computer yet. Arm again with /arm: it asks you to confirm it first.",
  owner_pin_invalid: "the confirmation of your Hub wallet on this computer does not check out. Arm again with /arm to confirm it again.",
  owner_pin_mismatch: "the Hub wallet confirmed on this computer is not the one this agent is linked to now. Arm again with /arm to confirm it again.",
  authority_unsealed: "your settings changed since you confirmed your Hub wallet. Arm again with /arm to confirm them.",
  proof_required: "the runner asks for your trading wallet passphrase to prove it is you, and none was given. Arm again with /arm.",
  proof_throttled: "too many wrong passphrases in a row. Wait a few minutes, then arm again.",
  busy: "the runner is busy with another change. Arm again in a moment.",
  cancelled: "the runner stopped the request. Nothing was armed; arm again with /arm.",
  closing: "the runner is shutting down. Start balchemy again, then arm.",
  // E5 M1 (U5): an unreadable RPC file an older version saved fails the settings check the same way; its remedy is named. UX recheck S4:
  // the real command (the package's bin is balchemy), after leaving with Ctrl+Q.
  state_unavailable: "the runner could not read its own state right now. Arm again in a moment; /status shows it. An RPC file an older "
    + "version saved that cannot be read also causes this: this screen has no command to remove it, so leave Balchemy with Ctrl+Q (the runner "
    + "keeps running), remove it in a terminal with balchemy runner rpc <agent> remove, then start balchemy again and arm.",
  clock_rollback: "this computer's clock went back in time. Check the date and time, then arm again.",
  invalid_request: "the runner refused the request. Arm again with /arm; if it repeats, start balchemy again.",
  profile_conflict: "this computer's runner profile changed. Start balchemy again, then arm.",
  instance_conflict: "another runner answered for this agent. Start balchemy again, then arm.",
  unknown_agent: "the runner does not know this agent. Start balchemy again, then arm.",
  proposal_missing: "the change it refers to is gone. Arm again with /arm.",
  basis_stale: "a percentage limit was fixed too long ago. Save your limits again in Settings, then arm.",
  cap_out_of_bounds: "a limit is outside what is allowed (at most 10 SOL, and per buy not above per day). Change it in Settings, then arm again.",
  not_armed: "the agent is not in a state that can be armed now. /status shows it.",
  entries_not_paused: "new buys are not paused. Nothing was changed.",
  change_pending: "a change to its settings is still being saved. Arm again in a moment.",
});
/** Delivery 3a-1: the refusal row of arming a judgment head (`rules_not_executable`: no build declares judgment.v1 for arming in 3a-1).
 * Delivery 3a-2: shown only while the judgment execution switch is off; with it on, the arm row is today's. */
export const COCKPIT_ARM_JUDGMENT_WATCH_ONLY = "the saved strategy is in AI mode, which only watches in this version: its decisions appear in your feed, "
  + "and it cannot be armed. Nothing trades.";
/** Conformance review 19 (UX spec 2.12): the code-built block under the armed row after the setup card's START (an agent armed to buy). */
export const COCKPIT_STARTED_TEXT = ["What you will see now:",
  "· one summary line per source for the tokens it checks, not one line per token",
  "· its own line for every buy, sell and stop-loss",
  "· /pause stops new buys (sells keep running) · /stop stops everything",
  "Stop-loss and take-profit run only while this computer is on and the runner is running."].join("\n");
/** `fallback` (the CLI formatter) is never reached for today's result kinds; it stays for a result kind a later version adds. */
export function cockpitArmRow(result: PrivateArmResult, fallback: (result: PrivateArmResult) => string): string {
  const agentId = result.agentId;
  switch (result.kind) {
    case "cancelled":
      if (result.reason === "approval_expired") return "Not armed: the wallet approval page expired before it was signed. Arm again with /arm.";
      if (result.reason === "approval_stopped") return "Not armed: the wait for your wallet approval was stopped. Nothing was armed; arm again with /arm.";
      return "Not armed. Everything is saved; nothing trades. Arm later with /arm.";
    case "refused":
      // Review F2: an agent that is already armed is not a refusal to the owner (nothing changed; it keeps trading).
      if (result.code === "already_armed") return `${agentId} is already armed. Nothing was changed.`;
      return `Not armed: ${COCKPIT_ARM_REFUSAL[result.code].replace(/<agent>/g, result.agentId)}`;
    case "armed":
      // Conformance review 7 (option B): an AI-mode head may ask before each trade; the result carries no approval fact, so the line is
      // conditional, like COCKPIT_ARM_APPROVAL_HEAD_TEXT on the card.
      if (!result.exitsOnly) return result.summary.judgment && PRIVATE_ADHOC_APPROVAL_HEADS
        ? `✓ ${agentId} is armed. It trades by itself within your limits; if your strategy asks before each trade, it buys only the one-off buys you approve in the chat.`
        : `✓ ${agentId} is armed. It trades by itself within your limits.`;
      return `✓ ${agentId} is armed for selling only: stop loss and take profit work for its open positions. New buys stay off; the arm card said why.`;
    case "outcome_unknown": return `Not known whether ${agentId} is armed: the runner did not answer in time. Nothing was retried; /status shows it.`;
    case "dry_run": return `Not armed: only a preview of arming ${agentId} was shown.`;
    // Delivery 2 A.6: reached only through the setup card, which writes "Saved, not started" and opens the arm card next.
    case "start_held": return `Saved, not started: ${cockpitStartHeldText(result)}.`;
    default: return fallback(result).trim();
  }
}

/** Delivery 2 A.2 (K7): the STARTING block of the setup card's summary (code-written; replaces "NOT IN THIS CONFIRMATION"). `rpcHost`:
 * privateStartRpcKey's words (`balchemy` or the owner's host); undefined: the connection is not ready yet. */
export function cockpitStartingLines(rpcHost: string | undefined): string[] {
  const connection = rpcHost === undefined ? "not ready yet" : rpcHost === "balchemy" ? "provided by Balchemy" : "your own Solana connection";
  return ["STARTING",
    "    START turns on live trading with real money now.",
    "    It trades by itself, without asking you before each trade, inside the limits above.",
    "    Stop loss and take profit run only while this computer is on, the runner is running and the wallet is unlocked.",
    `    Balchemy's fee on each buy: at most ${percent(PRIVATE_START_MAX_FEE_BPS)} (the runner refuses more); the exact amount is shown at each trade.`,
    `    Connection: ${connection}`,
    // 0.13.0 U2 (mythos-security I2): only while the gateway's witness exists (setup-guide.ts gates the sentence on its switch).
    ...(SETUP_WITNESS_PRIVACY_TEXT && rpcHost === "balchemy" ? [`    ${SETUP_WITNESS_PRIVACY_TEXT}`] : []),
    "    To stop it: /pause stops new buys, /stop stops everything."];
}
/** Delivery 2 A.6: why START did not arm, in plain words (the setup card writes "Saved, not started: <this>."). */
const START_DIFFERENCE_TEXT: Readonly<Record<PrivateStartDifference, string>> = Object.freeze({
  mode: "the agent is not in a state that can start now",
  wallet: "the trading wallet the runner would use differs from the card",
  caps: "the limits the runner would use differ from the card",
  guardrail_caps: "the runner would use signed limits the card did not show",
  kernel_caps: "the Max in open trades or the daily loss stop the runner would use differs from the card",
  sizing: "the buy size the runner would use differs from the card",
  slippage: "the price tolerance the runner would use differs from the card",
  stop_loss: "the stop loss the runner would use differs from the card",
  take_profit: "the take-profit levels the runner would use differ from the card",
  rules: "the strategy the runner would use differs from the card",
  rpc: "the Solana connection the runner would use differs from the card, or it is not ready yet",
  entries_hold: "the runner would start for selling only, which the card did not show",
  hold_code: "the runner would start for selling only, which the card did not show",
  server_check: "Balchemy's check for newer signed limits did not settle",
  fee: "Balchemy's fee is above the most the card named",
});
export function cockpitStartHeldText(result: Extract<PrivateArmResult, { kind: "start_held" }>): string {
  if (result.reason.kind === "refused") return COCKPIT_ARM_REFUSAL[result.reason.code].replace(/<agent>/g, result.agentId).replace(/\.$/, "");
  return `${result.reason.fields.map((field) => START_DIFFERENCE_TEXT[field]).filter((text, index, all) => all.indexOf(text) === index).join("; ")}`;
}
