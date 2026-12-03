/** Delivery 3 (plan TESLIMAT3-3A2-3B section 12.3 as corrected by 13.1 and 13.3): two pure readers over an AI-mode strategy's judged
 * statements, for setup.
 * - Conditions the program cannot see (D-11.3): the closed topics the runner has no data source for. Setup names each one on the card and
 *   the owner chooses: remove it, or keep it and wait for the data (buys that depend on it hold). The AI never substitutes other data. The
 *   list is not complete; a topic leaves it only when its typed fact ships. The typed entry facts that exist today (launch age, liquidity,
 *   market cap, 1-hour and 24-hour volume, top holders' share, holder count, mint and freeze authority, buy and sell tax, bonding curve;
 *   private-typed-rules.ts) are never topics.
 * - Limits written in the strategy (13.1): per-buy SOL, total SOL in open trades and the most coins held at once, read from the owner's own
 *   words only, for a typed confirmation in the unbreakable-limits step (never refused, never enforced from the text). An unreadable or
 *   conflicting limit is a closed conflict.
 * Leaf module: imports only agent-rules and private-judgment. */
import { behaviorRuleJudgmentCanonicalText, type BehaviorRuleJudgmentStatement, type BehaviorRuleRevision } from "@balchemyai/agent-rules";
import { sanitizePrivateDecisionReason } from "./private-judgment.js";

type JudgedStatement = Pick<BehaviorRuleJudgmentStatement, "statementIndex" | "exact">;
function judgedStatements(revision: Pick<BehaviorRuleRevision, "rules">): JudgedStatement[] {
  return (revision.rules.judgment?.statements ?? []).filter((statement) => typeof statement.exact === "string");
}

/* ----------------------------------------------------------------------------------------------------------------------------------- *
 * Conditions the program cannot see.
 * ----------------------------------------------------------------------------------------------------------------------------------- */

/** The closed topics, in card order. */
export const PRIVATE_JUDGMENT_UNSEEN_TOPICS = Object.freeze(["bundle_share", "holder_wallet_sol", "dev_wallet", "snipers_insiders", "smart_money",
  "short_window", "x_activity"] as const);
export type PrivateJudgmentUnseenTopic = typeof PRIVATE_JUDGMENT_UNSEEN_TOPICS[number];
/** Owner-facing name of each topic, for "The program has no data for <topic>". */
export const PRIVATE_JUDGMENT_UNSEEN_TOPIC_TEXT: Readonly<Record<PrivateJudgmentUnseenTopic, string>> = Object.freeze({
  bundle_share: "the bundle share (wallets that bought in the launch block)",
  holder_wallet_sol: "holder wallets' SOL balances or their average",
  dev_wallet: "the dev or creator wallet",
  snipers_insiders: "snipers or insiders",
  smart_money: "smart money or KOL wallets",
  short_window: "volume or price over a short window (the program has 1-hour and 24-hour volume)",
  x_activity: "X/Twitter activity (posts, hashtags, mentions, followers or hype)",
});
/** One unseen condition: the judged statement that names it and the owner's words (canonical tokens) that name it. */
export interface PrivateJudgmentUnseen {
  readonly statementIndex: number;
  readonly topic: PrivateJudgmentUnseenTopic;
  readonly words: readonly string[];
}

const DEV_WORDS = new Set(["dev", "devs", "developer", "developers", "creator", "creators", "deployer", "deployers"]);
const X_NEXT = new Set(["'", "’", "posts", "post", "account", "accounts", "mentions", "followers"]);
const X_PREVIOUS = new Set(["on", "in", "at"]);
const isHolder = (token: string): boolean => token === "wallets" || /^(?:holder|whale|balina|cüzdanlar|sahipler)/u.test(token);
const isSol = (token: string): boolean => token === "sol" || /^\p{N}+sol$/u.test(token) || /^sol(?:lü|lu|ü|ün|un)$/u.test(token)
  || /^(?:balance|bakiye)/u.test(token);
const isAverage = (token: string): boolean => ["min", "least", "az", "hold", "holds", "holding"].includes(token)
  || /^(?:averag|avg|mean|ortalama|minimum|balance|bakiye|wallet|cüzdan)/u.test(token);
const isMarketWindowSubject = (token: string): boolean => /^(?:volume|vol$|vols$|hacm|hacim|price|fiyat|change$|changes$|değişim)/u.test(token);
const HOUR_WORD = /^(?:hour|hours|hr|hrs|saat|saatlik)$/u;
/** A window word: "short" (not 1 hour or 24 hours), "typed" (1 hour or 24 hours), or null. */
function windowKind(tokens: readonly string[], index: number): "short" | "typed" | null {
  const token = tokens[index]!;
  if (HOUR_WORD.test(token)) {
    // "4 hour volume" or "4 saatlik hacim" is a short window; "last hour", "1 hour" and "24 saat" are the typed ones.
    const count = tokens[index - 1] ?? "";
    if (!/^\p{N}+$/u.test(count)) return "typed";
    return count === "1" || count === "24" ? "typed" : "short";
  }
  if (/^(?:1h|24h|hourly|daily|günlük)$/u.test(token)) return "typed";
  // Bare "min" or "mins" is a window only after a number ("10 min volume"); otherwise it is "minimum" ("min volume 20k").
  if (/^(?:min|mins)$/u.test(token)) return /^\p{N}+$/u.test(tokens[index - 1] ?? "") ? "short" : null;
  if (/^(?:minute|minutes|second|seconds|sec|secs|dk|sn|week|weeks|weekly)$/u.test(token) || /^(?:dakika|saniye|hafta)/u.test(token))
    return "short";
  // "5m" is five minutes only right before the subject ("5m volume") or after in, over, last, past, within or son; "volume above 1m" is a
  // million.
  if (/^\p{N}+m$/u.test(token))
    return isMarketWindowSubject(tokens[index + 1] ?? "") || /^(?:in|over|last|past|within|son)$/u.test(tokens[index - 1] ?? "") ? "short" : null;
  if (/^\p{N}+(?:min|mins|s|sec|secs|dk|sn|w)$/u.test(token)) return "short";
  const hours = /^(\p{N}+)(?:h|hr|hrs)$/u.exec(token);
  if (hours) return hours[1] === "1" || hours[1] === "24" ? "typed" : "short";
  return null;
}
/** The words naming one topic in one statement's canonical tokens, or none. */
function topicWords(topic: PrivateJudgmentUnseenTopic, tokens: readonly string[]): string[] {
  switch (topic) {
    case "bundle_share": return tokens.filter((token) => /^bundl/u.test(token));
    case "holder_wallet_sol": {
      const holders = tokens.filter(isHolder); const sol = tokens.filter(isSol);
      return holders.length && sol.length && tokens.some(isAverage) ? [...holders, ...sol] : [];
    }
    case "dev_wallet": return tokens.filter((token) => DEV_WORDS.has(token) || /^(?:geliştirici|yaratıcı)/u.test(token));
    case "snipers_insiders": return tokens.filter((token) => /^(?:sniper|snipe|sniped|sniping|insider)/u.test(token));
    case "smart_money": return tokens.flatMap((token, index) => {
      const next = tokens[index + 1] ?? "";
      if (token === "kol" || token === "kols") return [token];
      if (token === "smart" && /^(?:money|wallet|wallets|trader|traders)$/u.test(next)) return [`${token} ${next}`];
      if (token === "akıllı" && /^(?:para|cüzdan)/u.test(next)) return [`${token} ${next}`];
      return [];
    });
    case "short_window": {
      // A volume or price word whose nearest window word (within five tokens) is a short window; a 1-hour or 24-hour marker nearer to it
      // is a typed fact. A tie counts as short.
      const words: string[] = [];
      for (const [index, token] of tokens.entries()) {
        if (!isMarketWindowSubject(token)) continue;
        let best: { distance: number; kind: "short" | "typed"; at: number } | null = null;
        for (let at = Math.max(0, index - 5); at <= Math.min(tokens.length - 1, index + 5); at += 1) {
          const kind = at === index ? null : windowKind(tokens, at);
          if (kind === null) continue;
          const distance = Math.abs(at - index);
          if (!best || distance < best.distance || (distance === best.distance && kind === "short")) best = { distance, kind, at };
        }
        if (best?.kind === "short") words.push(tokens[best.at]!, token);
      }
      return words;
    }
    case "x_activity": return tokens.filter((token, index) =>
      /^(?:twitter|tweet|retweet|hashtag|etiket|gönderi|takipçi|follower|mention|social|sosyal)/u.test(token)
      || /^(?:hype|hyped|hypes|hyping)$/u.test(token)
      || (token === "x" && (X_NEXT.has(tokens[index + 1] ?? "") || X_PREVIOUS.has(tokens[index - 1] ?? ""))));
  }
}
/** The unseen conditions of these statements, in statement order then topic order (one entry per statement and topic). Pure. */
export function privateJudgmentUnseenOf(statements: readonly JudgedStatement[]): PrivateJudgmentUnseen[] {
  const found: PrivateJudgmentUnseen[] = [];
  for (const { statementIndex, exact } of statements) {
    if (typeof exact !== "string") continue;
    const text = behaviorRuleJudgmentCanonicalText(sanitizePrivateDecisionReason(exact));
    if (!text) continue;
    const tokens = text.split(" ");
    for (const topic of PRIVATE_JUDGMENT_UNSEEN_TOPICS) {
      const words = [...new Set(topicWords(topic, tokens))];
      if (words.length) found.push(Object.freeze({ statementIndex, topic, words: Object.freeze(words) }));
    }
  }
  return found;
}
/** The unseen conditions of a judgment head's judged statements (the owner-typed text only). Pure. */
export function privateJudgmentUnseen(revision: Pick<BehaviorRuleRevision, "rules">): PrivateJudgmentUnseen[] {
  return privateJudgmentUnseenOf(judgedStatements(revision));
}

/* ----------------------------------------------------------------------------------------------------------------------------------- *
 * Limits written in the strategy.
 * ----------------------------------------------------------------------------------------------------------------------------------- */

/** The closed conflict codes of the limit reader. */
export const PRIVATE_JUDGMENT_LIMIT_CONFLICT_CODES = Object.freeze(["limit_ambiguous", "limit_conflicting"] as const);
export type PrivateJudgmentLimitConflictCode = typeof PRIVATE_JUDGMENT_LIMIT_CONFLICT_CODES[number];
/** Owner-facing text of each conflict code (setup adds the owner's words). */
export const PRIVATE_JUDGMENT_LIMIT_CONFLICT_TEXT: Readonly<Record<PrivateJudgmentLimitConflictCode, string>> = Object.freeze({
  limit_ambiguous: "This part reads like a limit, but the program cannot tell which limit or which number it is. Write it as, for example, "
    + "'max 0.1 SOL per trade', 'max 0.4 SOL in total' or 'max 4 coins at once', in SOL. A daily amount is not written in the strategy: "
    + "take it out and type it in the limits step.",
  limit_conflicting: "Your strategy states this limit twice with different numbers, or a per-trade limit above the total. Keep one number.",
});
/** One limit read from the owner's words. `words` is the owner's phrase (sanitised, lower case). */
export interface PrivateJudgmentLimitPhrase<T> { readonly statementIndex: number; readonly words: string; readonly value: T }
export type PrivateJudgmentLimitPhrases =
  | { readonly state: "none" }
  | { readonly state: "found"; readonly perBuySol?: PrivateJudgmentLimitPhrase<string>; readonly openTotalSol?: PrivateJudgmentLimitPhrase<string>;
    readonly maxPositions?: PrivateJudgmentLimitPhrase<number> }
  | { readonly state: "conflict"; readonly code: PrivateJudgmentLimitConflictCode; readonly statementIndex: number; readonly words: string };

const L = String.raw`(?<![\p{L}\p{N}])`;
const R = String.raw`(?![\p{L}\p{N}])`;
const MAX_WORD = String.raw`max|maks|maksimum|maximum|en fazla|en çok|at most|up to|no more than`;
const MAX_CUE = new RegExp(`${L}(?:${MAX_WORD})${R}`, "u");
const PER_BUY_CUE = new RegExp(`${L}(?:işlem başı(?:na)?|alım başı(?:na)?|her (?:işlem|alım)\\p{L}*|tek (?:işlem|alım)\\p{L}*`
  + `|per (?:trade|buy|position|token|coin|entry)|each (?:trade|buy|position|token|coin|entry)|a trade|a buy)${R}`, "u");
const TOTAL_CUE = new RegExp(`${L}(?:toplam\\p{L}*|total\\p{L}*|overall|altogether|in open (?:trades|positions)|açık (?:işlem|pozisyon)\\p{L}*)${R}`, "u");
/** A per-token scope: "token başına max 4 işlem" or "max 4 buys per token" is no limit on coins held at once. */
const PER_TOKEN_CUE = new RegExp(`${L}(?:(?:per|each|every) (?:token|coin|mint)|(?:token|coin) başı(?:na)?|her (?:token|coin)\\p{L}*)${R}`, "u");
const RATE_CUE = new RegExp(`${L}(?:(?:per|a|each|every) (?:day|hour|minute)|daily|hourly|günde|günlük|saatte|saatlik|dakikada|her gün)${R}`, "u");
const POSITIONS = new RegExp(`${L}(?:${MAX_WORD}) (\\p{N}+) (?:(?:open|açık) )?(?:işlem|pozisyon|token|coin|trade|position)\\p{L}*${R}`, "gu");
const SOL_AMOUNT = new RegExp(`${L}([0-9]+(?:\\.[0-9]+)?) ?sol${R}`, "gu");
const USD_AMOUNT = new RegExp(`(?:\\$ ?[0-9]+(?:\\.[0-9]+)?|${L}[0-9]+(?:\\.[0-9]+)? ?(?:usd|usdc|usdt|dolar|\\$))${R}`, "gu");
const CONNECTIVE = new Set(["ve", "and", "ama", "but", "then", "sonra"]);
const CONTEXT_WORDS = 8;
/** The words in front of an amount, back to the previous number, unit or connective (at most eight). */
function leftContext(text: string, start: number): string {
  const words = text.slice(0, start).split(/\s+/u).filter(Boolean);
  const kept: string[] = [];
  for (let index = words.length - 1; index >= 0 && kept.length < CONTEXT_WORDS; index -= 1) {
    const word = words[index]!;
    if (/\p{N}/u.test(word) || word === "sol" || CONNECTIVE.has(word)) break;
    kept.unshift(word);
  }
  return kept.join(" ");
}
/** The words after an amount, up to the next number or connective (at most three). */
function rightContext(text: string, end: number): string {
  const words = text.slice(end).split(/\s+/u).filter(Boolean);
  const kept: string[] = [];
  for (const word of words) {
    if (kept.length >= 3 || /\p{N}/u.test(word) || CONNECTIVE.has(word)) break;
    kept.push(word);
  }
  return kept.join(" ");
}
/** Where the first limit cue (per buy, total or max) starts in a left context, so the owner's phrase starts at its cue. */
function cueStart(left: string): number {
  const starts = [PER_BUY_CUE, TOTAL_CUE, MAX_CUE].map((cue) => cue.exec(left)?.index ?? left.length);
  return Math.min(...starts);
}
/** A SOL decimal as lamports, or null for zero, more than nine decimals or above u64. */
function solLamports(decimal: string): bigint | null {
  const [whole = "", fraction = ""] = decimal.split(".");
  if (fraction.length > 9 || whole.length > 11) return null;
  const lamports = BigInt(whole) * 1_000_000_000n + BigInt(fraction.padEnd(9, "0") || "0");
  return lamports > 0n ? lamports : null;
}
function lamportsSol(lamports: bigint): string {
  const whole = lamports / 1_000_000_000n; const fraction = (lamports % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}
type Kind = "perBuySol" | "openTotalSol" | "maxPositions";
type Finding = { kind: Kind; value: string | number; lamports?: bigint; statementIndex: number; words: string } | { kind: "ambiguous"; statementIndex: number; words: string };
function statementLimits(statementIndex: number, text: string): Finding[] {
  const findings: { at: number; finding: Finding }[] = [];
  for (const match of text.matchAll(POSITIONS)) {
    const at = match.index ?? 0; const end = at + match[0].length;
    const count = Number(match[1]);
    const around = `${leftContext(text, at).split(" ").slice(-2).join(" ")} ${match[0]} ${text.slice(end).split(/\s+/u).filter(Boolean).slice(0, 3).join(" ")}`;
    const finding: Finding = !Number.isSafeInteger(count) || count < 1 || count > 50 || RATE_CUE.test(around) || PER_TOKEN_CUE.test(around)
      ? { kind: "ambiguous", statementIndex, words: match[0] } : { kind: "maxPositions", value: count, statementIndex, words: match[0] };
    findings.push({ at, finding });
  }
  for (const match of text.matchAll(SOL_AMOUNT)) {
    const at = match.index ?? 0; const end = at + match[0].length;
    const left = leftContext(text, at); const right = rightContext(text, end);
    const fromLeft = PER_BUY_CUE.test(left) || TOTAL_CUE.test(left);
    const context = fromLeft ? left : right;
    const perBuy = PER_BUY_CUE.test(context); const total = TOTAL_CUE.test(context);
    const words = fromLeft ? `${left.slice(cueStart(left))} ${match[0]}`.trim() : `${match[0]} ${right}`.trim();
    if (!perBuy && !total) {
      if (MAX_CUE.test(left) || MAX_CUE.test(right)) findings.push({ at, finding: { kind: "ambiguous", statementIndex, words: `${left} ${match[0]} ${right}`.trim() } });
      continue;
    }
    const lamports = solLamports(match[1]!);
    // A rate word beside the amount ("günde toplam 0.4 sol", "0.4 sol in total per day") is a daily number, not a limit read here.
    const rate = RATE_CUE.test(left) || RATE_CUE.test(text.slice(end).split(/\s+/u).filter(Boolean).slice(0, 5).join(" "));
    findings.push({ at, finding: (perBuy && total) || rate || lamports === null ? { kind: "ambiguous", statementIndex, words }
      : { kind: perBuy ? "perBuySol" : "openTotalSol", value: lamportsSol(lamports), lamports, statementIndex, words } });
  }
  for (const match of text.matchAll(USD_AMOUNT)) {
    const at = match.index ?? 0;
    const left = leftContext(text, at); const right = rightContext(text, at + match[0].length);
    if ([PER_BUY_CUE, TOTAL_CUE, MAX_CUE].some((cue) => cue.test(left) || cue.test(right)))
      findings.push({ at, finding: { kind: "ambiguous", statementIndex, words: `${left} ${match[0]} ${right}`.trim() } });
  }
  return findings.sort((a, b) => a.at - b.at).map((item) => item.finding);
}
/** The limits these statements write in words (see the header), or the first conflict: an unreadable limit (no or two kinds, a count
 * outside 1-50, per day or per token, an amount per day, zero or more than nine decimals, a USD amount) is `limit_ambiguous`; one limit with two different numbers, or a
 * per-buy limit above the total, is `limit_conflicting`. Numbers come only from the owner's text. Pure. */
export function privateJudgmentLimitPhrasesOf(statements: readonly JudgedStatement[]): PrivateJudgmentLimitPhrases {
  const findings = statements.flatMap(({ statementIndex, exact }) => typeof exact === "string"
    ? statementLimits(statementIndex, sanitizePrivateDecisionReason(exact).toLowerCase().replace(/i̇/gu, "i")) : []);
  const ambiguous = findings.find((finding) => finding.kind === "ambiguous");
  if (ambiguous) return { state: "conflict", code: "limit_ambiguous", statementIndex: ambiguous.statementIndex, words: ambiguous.words };
  const chosen: Partial<Record<Kind, Extract<Finding, { kind: Kind }>>> = {};
  for (const finding of findings) {
    if (finding.kind === "ambiguous") continue;
    const earlier = chosen[finding.kind];
    if (earlier && earlier.value !== finding.value)
      return { state: "conflict", code: "limit_conflicting", statementIndex: finding.statementIndex, words: finding.words };
    chosen[finding.kind] ??= finding;
  }
  const { perBuySol, openTotalSol, maxPositions } = chosen;
  if (perBuySol?.lamports !== undefined && openTotalSol?.lamports !== undefined && perBuySol.lamports > openTotalSol.lamports)
    return { state: "conflict", code: "limit_conflicting", statementIndex: openTotalSol.statementIndex, words: openTotalSol.words };
  if (!perBuySol && !openTotalSol && !maxPositions) return { state: "none" };
  const phrase = <T>(finding: Extract<Finding, { kind: Kind }>, value: T): PrivateJudgmentLimitPhrase<T> =>
    Object.freeze({ statementIndex: finding.statementIndex, words: finding.words, value });
  return Object.freeze({ state: "found" as const,
    ...(perBuySol ? { perBuySol: phrase(perBuySol, String(perBuySol.value)) } : {}),
    ...(openTotalSol ? { openTotalSol: phrase(openTotalSol, String(openTotalSol.value)) } : {}),
    ...(maxPositions ? { maxPositions: phrase(maxPositions, Number(maxPositions.value)) } : {}) });
}
/** The limits a judgment head's judged statements write in words. Pure. */
export function privateJudgmentLimitPhrases(revision: Pick<BehaviorRuleRevision, "rules">): PrivateJudgmentLimitPhrases {
  return privateJudgmentLimitPhrasesOf(judgedStatements(revision));
}
