/** Cockpit UX T3 (design of 26 Nov 2026, section 3 and screen 3b): the cockpit's own words for the five wallet-signed limits ("Safety
 * limits"). The runner's texts (runner/private-guardrails-text.ts) stay as they are for the `balchemy runner guardrails` command; these are
 * cockpit-side copies so the banned words (guardrails, bankroll, directive, UTC day) leave the cockpit screens. Display text only: no text
 * here is signed, hashed or compared (the signature carries the limit values, and the Hub page shows its own words). The guardrails flag
 * (PRIVATE_GUARDRAILS_ENABLED) is unchanged. */
import type { RunnerGuardrailsLimits } from "@balchemyai/agent-sdk";
import type { PrivateGuardrailsServerCheck } from "../runner/private-guardrails-protocol.js";
import { PRIVATE_GUARDRAIL_FIELDS, PRIVATE_GUARDRAILS_REVIEW_UNREADABLE, privateGuardrailPercent, privateGuardrailsUsageLines, privateGuardrailValue,
  type PrivateGuardrailField, type PrivateGuardrailsUsageFacts } from "../runner/private-guardrails-text.js";

/** Screen 3b: the first lines of the limits form and the summary's one sentence (the runner's "These limits override your directive"). */
export const COCKPIT_LIMITS_OVERRIDE = "These limits win over your strategy. A strategy can be stricter, never looser.";
/** The cockpit label of each signed field, in the runner's signed order. */
export const COCKPIT_LIMIT_LABELS: Readonly<Record<PrivateGuardrailField, string>> = Object.freeze({
  bankroll: "Total budget: the most SOL this agent may use in total",
  maxTrade: "Most SOL in one trade",
  maxOpenExposure: "Most SOL in open trades at the same time",
  maxOpenTrades: "Most open trades at the same time",
  maxStopLossBps: "Deepest stop loss allowed, in percent",
  daily: "Most SOL all buys may spend per day (the day resets at 00:00 UTC)",
});
/** The fields in the runner's signed order with the cockpit labels. */
export const COCKPIT_LIMIT_FIELDS: ReadonlyArray<{ field: PrivateGuardrailField; label: string }> = Object.freeze(
  PRIVATE_GUARDRAIL_FIELDS.map(({ field }) => ({ field, label: COCKPIT_LIMIT_LABELS[field] })));
/** The section 2.9 row of a part a card cannot name (it blocks the confirmation). */
export const COCKPIT_LIMITS_UNDESCRIBED = "× A part this version cannot describe: ";

/** The runner's server-check notes (PRIVATE_GUARDRAILS_SERVER_CHECK_TEXT) in the cockpit's words: the same two cases, the same meaning. */
export const COCKPIT_LIMITS_SERVER_CHECK_TEXT: Readonly<Record<PrivateGuardrailsServerCheck, string>> = Object.freeze({
  unanswered: "Balchemy did not answer the check for a newer signed version of your safety limits just now, so the version kept on this computer applies.",
  unverified: "Balchemy answered the check for a newer signed version of your safety limits, but its answer did not verify on this computer "
    + "(the record or its wallet signature did not match), so it was not used and the version kept on this computer applies. "
    + "This is not a connection problem; if it repeats, check that this agent is still linked to your own Hub wallet.",
});
/** A rule review in safety-limits mode whose limits cannot be read refuses (the runner's PRIVATE_GUARDRAILS_REVIEW_UNREADABLE). */
export const COCKPIT_LIMITS_REVIEW_UNREADABLE = cockpitLimitsWords(PRIVATE_GUARDRAILS_REVIEW_UNREADABLE);

/** The runner's usage rows (privateGuardrailsUsageLines: values, order and the `full` marks unchanged) in the cockpit's words, with the
 * value column kept aligned. */
export function cockpitLimitsUsageLines(limits: RunnerGuardrailsLimits, usage: PrivateGuardrailsUsageFacts | null): Array<{ text: string; full: boolean }> {
  return privateGuardrailsUsageLines(limits, usage).map((line) => ({ ...line, text: cockpitLimitsWords(line.text.replace(/^Bankroll {6}/, "Total budget  ")) }));
}

/** One line of the five limits (the runner's privateGuardrailsSummary in the cockpit's words). */
export function cockpitLimitsSummary(limits: RunnerGuardrailsLimits): string {
  const cap = (field: "bankroll" | "maxTrade" | "maxOpenExposure" | "daily", none: string, some: (text: string) => string): string =>
    limits[field].kind === "none" ? none : some(privateGuardrailValue(limits, field));
  return [cap("bankroll", "total budget no limit", (text) => `total budget ${text}`), cap("maxTrade", "no limit per trade", (text) => `${text} per trade`),
    cap("maxOpenExposure", "no limit in open trades", (text) => `${text} in open trades`),
    limits.maxOpenTrades.kind === "none" ? "no limit on open trades" : `${limits.maxOpenTrades.count} open trade${limits.maxOpenTrades.count === 1 ? "" : "s"}`,
    `stop loss never deeper than ${privateGuardrailPercent(limits.maxStopLossBps)}`, cap("daily", "per day no limit", (text) => `${text} per day`)].join(" · ");
}
/** The form's rows (label and value), in the signed order. */
export function cockpitLimitsLines(limits: RunnerGuardrailsLimits, indent = "  "): string[] {
  return COCKPIT_LIMIT_FIELDS.map(({ field, label }) => `${indent}${label.padEnd(44)} ${privateGuardrailValue(limits, field)}`);
}
/** A runner-built sentence about the limits (a review row, a refusal reason) in the cockpit's words. The runner's numbers and order are kept;
 * only the banned words are replaced. */
export function cockpitLimitsWords(text: string): string {
  return text.replace(/\bguardrails\b/g, "safety limits").replace(/\bGuardrails\b/g, "Safety limits")
    .replace(/\bguardrail\b/g, "safety limit").replace(/\bGuardrail\b/g, "Safety limit")
    .replace(/\bbankroll\b/g, "total budget").replace(/\bBankroll\b/g, "Total budget")
    .replace(/\bdirective\b/g, "strategy").replace(/\bDirective\b/g, "Strategy")
    .replace(/\bper UTC day\b/g, "per day");
}
