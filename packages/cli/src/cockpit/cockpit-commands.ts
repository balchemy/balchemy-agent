/** K5b: the cockpit's slash commands. They are parsed ONLY from the line the owner typed into the input (CockpitScreen's Enter key),
 * never from a model reply, a signal, a token name or a feed line, so text containing "/stop" anywhere else does nothing.
 *
 * Risk rule: a command that lowers risk acts at once (pause, stop, a lower budget, lower limits, lower slippage, fewer signal
 * sources). A command that raises risk opens a code-built card and runs the owner command with its own typed confirmation (BUDGET,
 * SET LIMITS, CONFIRM, ARM and the passphrase, RESUME). Raising a limit above the signed spend ceiling says that arming then needs a
 * new wallet signature in the browser. Every line here is built by code from runner readbacks. Nothing here buys or sells. */
import type { PrivatePositionView } from "../runner/private-position-protocol.js";
import type { PrivateSpendLimitsView } from "../runner/private-arming-protocol.js";
import type { PrivateLaunchpadView } from "../runner/private-launchpads.js";
import type { PrivateCapSetting } from "../runner/private-spend-cap.js";
import { parsePrivateCapArgument, type PrivateLimitsReviewFacts } from "../runner/private-arming-ui.js";
import type { PrivateSizingReviewFacts } from "../runner/private-sizing-ui.js";
import { parsePrivateModelBudgetUsd } from "../runner/private-model-budget-ui.js";
import { formatPrivateModelUsd } from "../runner/private-model-prices.js";
import { privateLamportsToSol, PRIVATE_SPEND_CAP_MAX_LAMPORTS } from "../runner/private-spend-cap.js";
import { PRIVATE_KERNEL_SESSION_PROOF_WORDS } from "../runner/private-kernel-limits.js";
import { formatPnl, positionRealizedPnl, totalRealizedPnl, type CockpitMode } from "./cockpit-panel.js";
import type { CockpitCard } from "./cockpit-cards.js";
import type { CockpitChatExit } from "./cockpit-flow.js";
import type { RunnerGuardrailsLimits } from "@balchemyai/agent-sdk";
import type { PrivateGuardrailsUsageFacts } from "../runner/private-guardrails-text.js";
import { COCKPIT_LIMITS_OVERRIDE, cockpitLimitsSummary, cockpitLimitsUsageLines } from "./cockpit-limits-text.js";

/** 0.13.0 U4 (UX spec 6.1): the cleaned `/help` list, grouped; each line says what happens. The internal names are unchanged (closed list):
 * `directive` is typed as /strategy, `limit` as /limits and `signals` as /sources; the old spellings stay accepted as hidden aliases
 * (COCKPIT_COMMAND_ALIASES) and are never listed. A1 (owner decision of 22 Nov 2026): unfinished commands (/ask, /buy, /sell) are not
 * listed or accepted until they work. */
export const COCKPIT_COMMANDS = Object.freeze([
  { name: "pause", group: "TRADING", usage: "/pause", help: "Stop new buys now. Sells and stop-loss keep running." },
  { name: "resume", group: "TRADING", usage: "/resume", help: "Turn paused buys back on. After /stop it opens a card and asks you to type RESUME." },
  { name: "stop", group: "TRADING", usage: "/stop", help: "Stop the agent now, sells and stop-loss too. Warns first when it has positions." },
  { name: "arm", group: "TRADING", usage: "/arm", help: "Let the agent trade by itself. A card asks you to type ARM <agent> and your passphrase." },
  { name: "directive", group: "YOUR SETUP", usage: "/strategy", help: "Show your strategy. /strategy change opens the card." },
  { name: "limit", group: "YOUR SETUP", usage: "/limits", help: "Show your limits. /limits 0.1 0.5 sets Max per buy and Max per day. Lower works at once; higher opens a card." },
  { name: "budget", group: "YOUR SETUP", usage: "/budget", help: "Show today's AI budget and use. /budget 5 sets it. Lower works at once; higher opens a card." },
  { name: "model", group: "YOUR SETUP", usage: "/model", help: "Show or change the AI model." },
  { name: "signals", group: "YOUR SETUP", usage: "/sources", help: "Choose where the agent looks for new tokens (Telegram and Discord sources: on your Hub page)." },
  { name: "status", group: "WHAT IS HAPPENING", usage: "/status", help: "State, wallet, limits and today's numbers." },
  { name: "positions", group: "WHAT IS HAPPENING", usage: "/positions", help: "The coins the agent holds." },
  { name: "checks", group: "WHAT IS HAPPENING", usage: "/checks", help: "The last 100 tokens checked without a buy, and why." },
  { name: "wallet", group: "WHAT IS HAPPENING", usage: "/wallet", help: "Trading wallet address, QR code and balance." },
  { name: "agents", group: "THIS COMPUTER", usage: "/agents", help: "Switch to another agent." },
  { name: "new", group: "THIS COMPUTER", usage: "/new", help: "Set up another agent." },
  { name: "backup", group: "THIS COMPUTER", usage: "/backup", help: "Show your trading wallet's secret key again, to back it up. Asks your passphrase." },
  { name: "settings", group: "THIS COMPUTER", usage: "/settings", help: "Reply language, price tolerance and the rows above." },
  { name: "lang", group: "THIS COMPUTER", usage: "/lang", help: "Change the language your agent answers in." },
  { name: "help", group: "THIS COMPUTER", usage: "/help", help: "This list." },
  { name: "exit", group: "THIS COMPUTER", usage: "/exit", help: "Leave Balchemy. The runner keeps running." },
] as const);
export type CockpitCommandName = typeof COCKPIT_COMMANDS[number]["name"];
export interface CockpitSlash { name: CockpitCommandName; args: string[] }
/** 0.13.0 U4 (UX spec 6.2): the typed names that differ from the internal ones. /strategy, /limits and /sources are the listed names;
 * /directive, /limit and /signals stay accepted (hidden, never in /help) with their usage and sub-forms unchanged. */
export const COCKPIT_COMMAND_ALIASES: Readonly<Record<string, CockpitCommandName>> = Object.freeze({ strategy: "directive", limits: "limit", sources: "signals" });
/** Kept from before K5b: the open card and the same-job chat controls (hidden: Ctrl+E opens the card; a waiting reply is read again by itself). */
export const COCKPIT_CHAT_CONTROLS = ["card", "check", "retry"] as const;
/** U4 (spec 6.1 KEYS). Ctrl+R stays a key but is named only in the offline notice (CARD_OFFLINE_NEXT), not here. */
export const COCKPIT_SHORTCUTS = Object.freeze([
  "Enter send · Esc back · Ctrl+E switch between chat and card",
  "? help · PgUp/PgDn scroll · Ctrl+S settings · Ctrl+N agents",
  "Ctrl+Q or Ctrl+C leave (asks first)",
]);

/** One typed line: a known command, an unknown one (shown as a notice, never sent to the model), or not a command (chat). */
export function parseSlashCommand(line: string): CockpitSlash | { unknown: string } | undefined {
  const text = line.trim();
  if (!text.startsWith("/")) return undefined;
  const match = /^\/([a-z]{1,16})(?:\s+([\s\S]*))?$/.exec(text);
  const name = match?.[1];
  if (!match || !name) return { unknown: text.slice(0, 24) };
  if ((COCKPIT_CHAT_CONTROLS as readonly string[]).includes(name)) return undefined;
  const internal = Object.hasOwn(COCKPIT_COMMAND_ALIASES, name) ? COCKPIT_COMMAND_ALIASES[name]! : name;
  const known = COCKPIT_COMMANDS.find((item) => item.name === internal);
  if (!known) return { unknown: `/${name}` };
  const args = (match[2] ?? "").split(/\s+/).filter(Boolean).slice(0, 4).map((value) => value.slice(0, 64));
  return { name: known.name, args };
}

export const COCKPIT_LANGUAGES = Object.freeze({ auto: "the language of my latest message", en: "English", tr: "Turkish", es: "Spanish",
  de: "German", fr: "French", pt: "Portuguese", it: "Italian", ru: "Russian", zh: "Chinese", ja: "Japanese", ko: "Korean" } as const);
export type CockpitLanguage = keyof typeof COCKPIT_LANGUAGES;
export function isCockpitLanguage(value: string): value is CockpitLanguage { return Object.hasOwn(COCKPIT_LANGUAGES, value); }
/** T15 (design screen 1): the languages the first-setup question lists, numbered in this order (the closed list without `auto`). */
export const COCKPIT_REPLY_LANGUAGES = Object.freeze((Object.keys(COCKPIT_LANGUAGES) as CockpitLanguage[]).filter((code) => code !== "auto"));
/** T15: the default reply language: the system locale's language when it is in the closed list, else English. */
export function cockpitSystemLanguage(locale: string | undefined): CockpitLanguage {
  const code = /^([a-z]{2})(?:[-_.@]|$)/i.exec(locale ?? "")?.[1]?.toLowerCase();
  return code && code !== "auto" && isCockpitLanguage(code) ? code : "en";
}
/** T15: one answer to the reply-language question: Enter (the default), a list number, a code (`tr`) or a name (`Turkish`); undefined when
 * it is none of these. */
export function parseCockpitReplyLanguage(answer: string, fallback: CockpitLanguage): CockpitLanguage | undefined {
  const text = answer.trim().toLowerCase();
  if (!text) return fallback;
  if (/^[0-9]{1,2}$/.test(text)) return COCKPIT_REPLY_LANGUAGES[Number(text) - 1];
  if (isCockpitLanguage(text) && text !== "auto") return text;
  return COCKPIT_REPLY_LANGUAGES.find((code) => COCKPIT_LANGUAGES[code].toLowerCase() === text);
}
/** The reply-language note sent with each of the owner's messages (closed list, code-built), or "" for auto. */
export function cockpitLanguageNote(language: CockpitLanguage): string {
  return language === "auto" ? "" : `(Please reply in ${COCKPIT_LANGUAGES[language]}.)\n`;
}

/** U4 (spec 6.1): the commands by group (in list order), then the keys. */
export function cockpitHelpLines(): string[] {
  const groups: string[] = [];
  for (const item of COCKPIT_COMMANDS) if (!groups.includes(item.group)) groups.push(item.group);
  const width = Math.max(...COCKPIT_COMMANDS.map((item) => item.usage.length)) + 2;
  return ["── HELP · Commands ──", ...groups.flatMap((group, index) => [...(index ? [""] : []), ` ${group}`,
    ...COCKPIT_COMMANDS.filter((item) => item.group === group).map((item) => `   ${item.usage.padEnd(width)}${item.help}`)]),
  "", " KEYS", ...COCKPIT_SHORTCUTS.map((line) => `   ${line}`)];
}

// ---- lower or raise ---------------------------------------------------------------------------------------------------

export type CockpitChange = "lower" | "same" | "raise" | "invalid";
/** A cap value as typed into /limit: lamports, none, or a percentage (fixed from the balance when confirmed). */
function capRequest(value: string): ReturnType<typeof parsePrivateCapArgument> | undefined {
  try {
    const parsed = parsePrivateCapArgument(value);
    return parsed.kind === "lamports" && BigInt(parsed.lamports) > PRIVATE_SPEND_CAP_MAX_LAMPORTS ? undefined : parsed;
  } catch { return undefined; }
}
/** The current cap as /limit text ("0.1", "none"), or undefined when it was never answered. */
export function capText(cap: PrivateCapSetting): string | undefined {
  return cap.kind === "lamports" ? privateLamportsToSol(cap.lamports).replace(/ SOL$/, "") : cap.kind === "none" ? "none" : undefined;
}
function capChange(current: PrivateCapSetting, next: NonNullable<ReturnType<typeof capRequest>>): CockpitChange {
  if (current.kind === "unset") return "raise";
  if (next.kind === "percent") return "raise";
  if (next.kind === "none") return current.kind === "none" ? "same" : "raise";
  if (current.kind === "none") return "lower";
  const a = BigInt(next.lamports), b = BigInt(current.lamports);
  return a < b ? "lower" : a === b ? "same" : "raise";
}
/** Lower only when both caps are SOL amounts at or below the current ones (no percentage, no "none" over an amount, none unset). */
export function classifyLimits(current: Pick<PrivateSpendLimitsView, "perTrade" | "daily">, perTrade: string, daily: string): CockpitChange {
  const one = capRequest(perTrade), day = capRequest(daily);
  if (!one || !day) return "invalid";
  if (one.kind === "lamports" && day.kind === "lamports" && BigInt(one.lamports) > BigInt(day.lamports)) return "invalid";
  const changes = [capChange(current.perTrade, one), capChange(current.daily, day)];
  if (changes.includes("raise")) return "raise";
  return changes.every((change) => change === "same") ? "same" : "lower";
}
/** The caps above the signed ceiling (lamports), for the browser-signature note. */
export function aboveCeiling(ceiling: { perTradeLamports: string; dailyLamports: string } | undefined, perTrade: string, daily: string): string[] {
  if (!ceiling) return [];
  const over = (value: string, limit: string): boolean => {
    const parsed = capRequest(value);
    return !parsed || parsed.kind !== "lamports" || BigInt(parsed.lamports) > BigInt(limit);
  };
  return [...(over(perTrade, ceiling.perTradeLamports) ? [`per buy (signed: ${privateLamportsToSol(ceiling.perTradeLamports)})`] : []),
    ...(over(daily, ceiling.dailyLamports) ? [`per day (signed: ${privateLamportsToSol(ceiling.dailyLamports)})`] : [])];
}
export function classifyBudget(currentMicroUsd: number, usd: string): CockpitChange {
  const next = parsePrivateModelBudgetUsd(usd);
  if (next === undefined) return "invalid";
  return next < currentMicroUsd ? "lower" : next === currentMicroUsd ? "same" : "raise";
}
export function classifySlippage(currentBps: number, bps: number): CockpitChange {
  if (!Number.isSafeInteger(bps) || bps < 1) return "invalid";
  return bps < currentBps ? "lower" : bps === currentBps ? "same" : "raise";
}
/** Removing launchpads lowers what the agent researches; adding one is shown as a review in the overlay before it is saved. */
export function classifySources(current: readonly string[], next: readonly string[]): CockpitChange {
  const added = next.filter((id) => !current.includes(id)), removed = current.filter((id) => !next.includes(id));
  return added.length ? "raise" : removed.length ? "lower" : "same";
}

// ---- the command runner -----------------------------------------------------------------------------------------------

export interface CockpitRuntimeView { mode: CockpitMode; openPositions: number | null }
export interface CockpitAgentRow { agentId: string; mode: CockpitMode | "not in the runner"; current: boolean }
/** Everything a command reads or does (production: cockpit-runtime.ts). Each mutation is an existing owner command or control. */
export interface CockpitCommandDeps {
  agentId: string;
  /** D-20261202-04: whether the most in open trades and the daily loss stop may be set (PRIVATE_KERNEL_LIMITS_ENABLED; absent: off). */
  kernelLimits?: boolean;
  now?(): number;
  status(): Promise<string[]>;
  runtime(): Promise<CockpitRuntimeView | undefined>;
  positions(): Promise<readonly PrivatePositionView[] | undefined>;
  budget(): Promise<{ limitMicroUsd: number; spentMicroUsd: number } | undefined>;
  /** The budget command for a lower limit (it applies without a typed phrase); returns its result line. */
  lowerBudget(usd: string): Promise<string>;
  limits(): Promise<PrivateSpendLimitsView | undefined>;
  ceiling(): Promise<{ perTradeLamports: string; dailyLamports: string } | undefined>;
  /** The limits command for caps `classifyLimits` called lower against `revision`; its SET LIMITS is answered only for that revision. */
  lowerLimits(perTrade: string, daily: string, revision: number): Promise<string>;
  sizing(): Promise<{ amountSol: string; slippageBps: number; revision: number } | undefined>;
  /** The sizing command for a lower slippage at the same amount; its CONFIRM is answered only for `revision`. A2a: the runner treats any
   * slippage change as raising (exit sells reuse it), so this asks the trading-wallet passphrase in a secret card when the runner asks. */
  lowerSlippage(amountSol: string, slippageBps: number, revision: number): Promise<string>;
  /** The daemon's pause control (an armed agent stays armed: new buys pause, exits keep running). */
  pause(): Promise<string>;
  /** The runner's stop (exits stop too). */
  stop(): Promise<string>;
  directive(): Promise<string[]>;
  launchpads(): Promise<PrivateLaunchpadView | undefined>;
  setLaunchpads(ids: readonly string[]): Promise<string>;
  agents(): Promise<CockpitAgentRow[]>;
  /** A2 T7: the effective guardrails and usage, only in guardrails mode (undefined: legacy, /limit works as before). Optional: absent keeps
   * today's behaviour. */
  guardrails?(): Promise<{ limits: RunnerGuardrailsLimits; usage: PrivateGuardrailsUsageFacts | null } | undefined>;
  /** Cockpit UX S5 A: the routine "checked, no buy" lines folded into the rolling summary, newest last. Optional (absent: not available). */
  checks?(): readonly string[];
}
export type CockpitCommandOutcome =
  | { kind: "lines"; lines: string[] }
  | { kind: "exit"; exit: CockpitChatExit }
  | { kind: "overlay"; overlay: "help" | "settings" | "agents" | "signals" }
  | { kind: "language"; language: CockpitLanguage; lines: string[] };
/** Per-screen state of the commands: the reply language and a pending /stop warning. */
export interface CockpitCommandState { language: CockpitLanguage; stopWarnedAt?: number }
export const COCKPIT_STOP_REPEAT_MS = 60_000;

const lines = (...text: string[]): CockpitCommandOutcome => ({ kind: "lines", lines: text });
const card = (value: CockpitCard): CockpitCommandOutcome => ({ kind: "exit", exit: { kind: "card", card: value } });

export function positionsLines(views: readonly PrivatePositionView[] | undefined): string[] {
  if (!views) return ["Positions could not be read right now."];
  const open = views.filter((view) => view.state !== "closed");
  if (!open.length) return ["No open positions.", `Realized PnL of closed positions: ${formatPnl(totalRealizedPnl(views))}`];
  return [`Open positions (${open.length}):`, ...open.map((view) => {
    const token = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(view.tokenMint) ? `${view.tokenMint.slice(0, 4)}…${view.tokenMint.slice(-4)}` : "(token)";
    return `  ${token}${view.state === "held" ? " (held for review)" : view.pendingExit ? " (exit in progress)" : ""}: cost ${privateLamportsToSol(view.costLamports)}, `
      + `proceeds ${privateLamportsToSol(view.proceedsLamports)}, realized ${formatPnl(positionRealizedPnl(view))}`;
  }), `Realized PnL in total: ${formatPnl(totalRealizedPnl(views))}. Unrealized PnL: not available yet.`];
}

async function limitCommand(deps: CockpitCommandDeps, args: string[]): Promise<CockpitCommandOutcome> {
  // A2 T7 (M10): in guardrails mode /limit shows the signed guardrails and their usage; any change opens the guardrails card (a lower value
  // applies at once there, a higher one needs the passphrase or a new wallet signature). The legacy spend limits are not used then.
  const guarded = deps.guardrails ? await deps.guardrails().catch(() => undefined) : undefined;
  if (guarded) {
    if (args.length) return card({ kind: "guardrails" });
    return lines(COCKPIT_LIMITS_OVERRIDE, `Limits: ${cockpitLimitsSummary(guarded.limits)}`,
      ...cockpitLimitsUsageLines(guarded.limits, guarded.usage).map((row) => `${row.full ? "! " : "  "}${row.text}${row.full ? " (new buys wait)" : ""}`),
      "Change them: /limits change (lower applies at once; higher asks your passphrase or a new wallet signature).");
  }
  const current = await deps.limits();
  if (!current) return lines("Your limits could not be read right now. Nothing was changed.");
  const perTradeNow = capText(current.perTrade), dailyNow = capText(current.daily);
  if (!args.length) {
    // U4 (glossary 6): the fixed limit names.
    return lines(`Limits: Max per buy ${capWords(current.perTrade)}, Max per day ${capWords(current.daily)} (the day resets at 00:00 UTC).`,
      // Stage K (TK2): the two kernel limits, shown as saved (D-20261128-06).
      `Max in open trades: ${current.openTotal ? privateLamportsToSol(current.openTotal.lamports) : "no limit"}. Daily loss stop: `
        + `${current.dailyLoss ? privateLamportsToSol(current.dailyLoss.lamports) : "no limit"}.`,
      "Change: /limits <per-buy> <per-day>, /limits trade <SOL> or /limits day <SOL>. Lower applies at once; higher opens a card."
        + (deps.kernelLimits ? ` /limits open changes Max in open trades and the daily loss stop (raising or removing one ${PRIVATE_KERNEL_SESSION_PROOF_WORDS}).` : ""));
  }
  // Stage K (TK2): the most in open trades and the daily loss stop are changed in their own card (the limits command's review and SET LIMITS).
  if (args.length === 1 && args[0] === "open") return card({ kind: "kernel_limits" });
  let perTrade: string | undefined, daily: string | undefined;
  if (args[0] === "trade" && args.length === 2) { perTrade = args[1]; daily = dailyNow; }
  else if (args[0] === "day" && args.length === 2) { perTrade = perTradeNow; daily = args[1]; }
  else if (args.length === 2) { perTrade = args[0]; daily = args[1]; }
  if (perTrade === undefined || daily === undefined) {
    return lines(args.length === 2 && (args[0] === "trade" || args[0] === "day")
      ? "Both limits must be set once first: /limits <per-buy> <per-day>." : "Use /limits <per-buy> <per-day>, /limits trade <SOL> or /limits day <SOL>.");
  }
  const change = classifyLimits(current, perTrade, daily);
  if (change === "invalid") return lines("Use SOL amounts up to 10 with at most 9 decimals (0.1), N% or none; Max per buy cannot be above Max per day.");
  if (change === "same") return lines("Those are the current limits. Nothing was changed.");
  if (change === "lower") return lines(await deps.lowerLimits(perTrade, daily, current.revision));
  return card({ kind: "limits_set", perTrade, daily });
}
async function budgetCommand(deps: CockpitCommandDeps, args: string[]): Promise<CockpitCommandOutcome> {
  const current = await deps.budget();
  if (!current) return lines("The AI budget could not be read right now. Nothing was changed.");
  if (!args.length) {
    return lines(`AI budget: ${formatPrivateModelUsd(current.limitMicroUsd)} a day, ${formatPrivateModelUsd(current.spentMicroUsd)} used today (the day resets at 00:00 UTC).`,
      "Change: /budget <USD>. Lower applies at once; higher opens a card with the typed BUDGET confirmation.");
  }
  const usd = args[0]!.replace(/^\$/, "");
  const change = args.length === 1 ? classifyBudget(current.limitMicroUsd, usd) : "invalid";
  if (change === "invalid") return lines("Use a dollar amount from 0.10 to 1000 with at most two decimals, such as /budget 5.");
  if (change === "same") return lines("That is the current AI budget. Nothing was changed.");
  if (change === "lower") return lines(await deps.lowerBudget(usd));
  return card({ kind: "budget", usd });
}
async function stopCommand(deps: CockpitCommandDeps, state: CockpitCommandState): Promise<CockpitCommandOutcome> {
  const now = (deps.now ?? Date.now)();
  const runtime = await deps.runtime();
  const open = runtime?.openPositions ?? null;
  const repeated = state.stopWarnedAt !== undefined && now - state.stopWarnedAt <= COCKPIT_STOP_REPEAT_MS;
  if ((open === null || open > 0) && !repeated) {
    state.stopWarnedAt = now;
    return lines(open === null ? "The open positions could not be read. Stopping also stops stop-loss and take-profit exits."
      : `${deps.agentId} has ${open} open position${open === 1 ? "" : "s"}: stopping also stops their stop-loss and take-profit exits.`,
      "/pause stops new buys and keeps the exits running. Type /stop again within a minute to stop anyway.");
  }
  delete state.stopWarnedAt;
  return lines(await deps.stop());
}

async function slippageCommand(deps: CockpitCommandDeps, value: string): Promise<CockpitCommandOutcome> {
  const sizing = await deps.sizing();
  // U4 (glossary 10): "price tolerance"; the value is still typed in its stored unit (hundredths of a percent).
  if (!sizing) return lines("No buy size is set yet (the setup card sets it), so there is no price tolerance to change.");
  const unit = "Type the price tolerance in hundredths of a percent, as a whole number: 100 is 1%.";
  if (!/^[1-9][0-9]{0,4}$/.test(value)) return lines(unit);
  const bps = Number(value);
  const change = classifySlippage(sizing.slippageBps, bps);
  if (change === "invalid") return lines(unit);
  if (change === "same") return lines("That is the current price tolerance. Nothing was changed.");
  if (change === "lower") return lines(await deps.lowerSlippage(sizing.amountSol, bps, sizing.revision));
  return card({ kind: "sizing", amountSol: sizing.amountSol, slippageBps: bps, owner: true });
}

/** The Ctrl+S settings: each field follows the same rule (lower at once, higher through its card and typed confirmation; A2a: a lower
 * slippage also asks the trading-wallet passphrase, since exit sells reuse it). A1 rows and order
 * (KOKPIT-SPEC §6 rule 9) for the settings that exist today: AI model · Daily AI budget · Directive · Reply language · Advanced (slippage).
 * D-20261129-20 (0.13.0): there is no own-RPC row. Rows of features not built yet (guardrails, notifications, transfers out) are not shown.
 * The `field` keys are unchanged. */
export const COCKPIT_SETTINGS = Object.freeze([
  { field: "model", label: "AI model", hint: "Enter: keep or change (card)" },
  // U4 (spec 6.4, glossary): the row labels use the glossary names; the field keys are unchanged.
  { field: "budget", label: "AI budget (USD a day)", hint: "Enter: type a new amount" },
  // Stage K (TK2): every limit viewed, and Max in open trades and the daily loss stop changed (card, typed SET LIMITS).
  { field: "limits", label: "Limits", hint: "Enter: view and change (card)" },
  { field: "strategy", label: "Strategy", hint: "Enter: write a new one (card, typed CONFIRM)" },
  { field: "language", label: "Reply language", hint: "Enter: next language" },
  { field: "slippage", label: "Price tolerance (100 = 1%)", hint: "Enter: type a new value" },
] as const);
export type CockpitSettingField = typeof COCKPIT_SETTINGS[number]["field"];
/** A limit as saved, in words: an amount in SOL, `no limit` (the owner's none) or `not set` (never answered). */
function capWords(cap: PrivateCapSetting): string {
  return cap.kind === "lamports" ? privateLamportsToSol(cap.lamports) : cap.kind === "none" ? "no limit" : "not set";
}
/** Stage K (TK2): the Settings row of the limits as saved (code-built; "?" is never shown for a stored value). U4: the fixed limit names. */
export function cockpitUnbreakableSummary(limits: Pick<PrivateSpendLimitsView, "perTrade" | "daily" | "openTotal" | "dailyLoss">): string {
  const kernel = (cap: { lamports: string } | undefined): string => (cap ? privateLamportsToSol(cap.lamports) : "no limit");
  return `Max per buy ${capWords(limits.perTrade)} · Max per day ${capWords(limits.daily)} · Max in open trades ${kernel(limits.openTotal)}`
    + ` · Daily loss stop ${kernel(limits.dailyLoss)}`;
}
/** The next language in the closed list (the settings row cycles through it). */
export function nextCockpitLanguage(language: CockpitLanguage): CockpitLanguage {
  const codes = Object.keys(COCKPIT_LANGUAGES) as CockpitLanguage[];
  return codes[(codes.indexOf(language) + 1) % codes.length]!;
}
export async function applyCockpitSetting(field: CockpitSettingField, value: string, deps: CockpitCommandDeps, state: CockpitCommandState): Promise<CockpitCommandOutcome> {
  switch (field) {
    case "model": return card({ kind: "model" });
    case "strategy": return card({ kind: "rules_edit" });
    case "limits": return card({ kind: "kernel_limits" });
    case "budget": return budgetCommand(deps, [value]);
    case "slippage": return slippageCommand(deps, value);
    case "language": return runCockpitCommand({ name: "lang", args: [value] }, deps, state);
  }
}

/** The in-screen answer to the limits command's `limits> ` prompt for a classified lowering: SET LIMITS only while the command's review is
 * sent against the revision the cockpit compared against (a change in between cancels: nothing is sent). Cockpit UX T1: it compares the
 * review's structured facts (`onReview`), never its wording, so rewording the review changes nothing; no review seen answers nothing. */
export function lowerLimitsAnswer(agentId: string, revision: number, review: PrivateLimitsReviewFacts | undefined, label: string): string | null {
  return label === "limits> " && review !== undefined && review.revision === revision ? `SET LIMITS ${agentId}` : null;
}
/** The in-screen acceptance of the sizing command's CONFIRM for a classified lower slippage: only the compared revision and value
 * (T1: from the review's structured facts). */
export function lowerSlippageAccepts(revision: number, slippageBps: number, review: PrivateSizingReviewFacts | undefined, phrase: string): boolean {
  return /^CONFIRM [0-9a-f]{8}$/.test(phrase) && review !== undefined && review.revision === revision && review.slippageBps === slippageBps;
}

/** A screen without runner access (tests, an older wiring): reads say so and nothing is changed. */
export function unavailableCommandDeps(agentId: string): CockpitCommandDeps {
  const text = async (): Promise<string> => "Not available on this screen. Nothing was changed.";
  const none = async (): Promise<undefined> => undefined;
  return { agentId, status: async () => ["The runner state is not available on this screen."], runtime: none, positions: none, budget: none, lowerBudget: text,
    limits: none, ceiling: none, lowerLimits: text, sizing: none, lowerSlippage: text, pause: text, stop: text,
    directive: async () => ["The strategy is not available on this screen."], launchpads: none, setLaunchpads: text, agents: async () => [] };
}

/** Runs one command typed by the owner. Mutations are only the risk-lowering ones; every raise returns a card. */
export async function runCockpitCommand(command: CockpitSlash, deps: CockpitCommandDeps, state: CockpitCommandState): Promise<CockpitCommandOutcome> {
  const { args } = command;
  if (command.name !== "stop") delete state.stopWarnedAt;
  switch (command.name) {
    case "help": return { kind: "overlay", overlay: "help" };
    case "settings": return { kind: "overlay", overlay: "settings" };
    case "agents": return { kind: "overlay", overlay: "agents" };
    case "signals": return { kind: "overlay", overlay: "signals" };
    case "exit": return { kind: "exit", exit: { kind: "quit" } };
    case "new": return { kind: "exit", exit: { kind: "new" } };
    case "arm": return card({ kind: "arm" });
    case "model": return card({ kind: "model" });
    case "wallet": return card({ kind: "wallet" });
    case "backup": return card({ kind: "backup" });
    case "resume": return card({ kind: "resume" });
    case "pause": return lines(await deps.pause());
    case "stop": return stopCommand(deps, state);
    case "status": return lines(...await deps.status());
    case "positions": return lines(...positionsLines(await deps.positions()));
    case "checks": {
      if (!deps.checks) return lines("The checks are not available on this screen.");
      const shown = deps.checks();
      return lines(...(shown.length ? [`Tokens checked without a buy (${shown.length}, newest last):`, ...shown.map((line) => `  ${line}`)]
        : ["No token was checked without a buy since the cockpit opened."]));
    }
    case "limit": return limitCommand(deps, args);
    case "budget": return budgetCommand(deps, args);
    case "directive":
      if (args[0] === "change" || args[0] === "edit") return card({ kind: "rules_edit" });
      return lines(...await deps.directive(), "Change it: /strategy change (opens the strategy card; you confirm there).");
    case "lang": {
      const code = args[0]?.toLowerCase();
      if (!code) return lines(`Reply language: ${COCKPIT_LANGUAGES[state.language]}.`, `Choose: /lang ${Object.keys(COCKPIT_LANGUAGES).join(" | ")}`);
      if (!isCockpitLanguage(code)) return lines(`Unknown language. Choose: ${Object.keys(COCKPIT_LANGUAGES).join(", ")}.`);
      state.language = code;
      return { kind: "language", language: code, lines: [`Your agent now replies in ${COCKPIT_LANGUAGES[code]}. Commands and cards stay in English.`] };
    }
  }
}
