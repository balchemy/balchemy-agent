import { base64, exactWith, HEX, invalidFor, matches, sha256, solanaAddress, timestampWith, U64_MAX, UUID, type ExactFn } from "./runner-proof-transport";
import { RUNNER_OWNER_APPROVAL_CHAIN_IDS, RUNNER_OWNER_APPROVAL_PURPOSE, RUNNER_OWNER_APPROVAL_TTL_MS, RUNNER_OWNER_APPROVAL_URI_PATH,
  type RunnerOwnerApprovalChainId, type RunnerSignableCap } from "./owner-approval-message";

/**
 * A2 `guardrails` owner-approval message (plan A2 section 2.1), rebuilt by the runner from its OWN facts. It mirrors the backend
 * renderer byte for byte (`canonicalActionFields`, `actionFieldsTuple`, `approvalDigest`, `approvalStatement` for action
 * `guardrails` in balchemy-backend `owner-wallet-approval.message.ts`); both sides pin the same golden strings, and a backend
 * contract spec reads this source. Solana-paired owners only, as for first_enable: the domain and URI come from the pinned frontend
 * origin plus `/hub/approvals`, the chain id from the locally pinned pairing record. Version monotonicity is the runner's check,
 * not this builder's: any safe integer of at least 1 renders.
 */
/** Per-trade ceiling of a signed guardrail (the runner's 10 SOL spend cap). */
export const RUNNER_GUARDRAILS_MAX_TRADE_LAMPORTS = 10_000_000_000n;
/** At most this many open trades can be signed (the runner's active position capacity). */
export const RUNNER_GUARDRAILS_MAX_OPEN_TRADES = 64;
/** The deepest stop-loss is always a percentage between 1 and 99 (owner decision K1 = a: never "no limit"). */
export const RUNNER_GUARDRAILS_STOP_LOSS_MIN_BPS = 100;
export const RUNNER_GUARDRAILS_STOP_LOSS_MAX_BPS = 9_900;

export type RunnerGuardrailsCount = { kind: "none" } | { kind: "count"; count: number };
/** The six signed limits, in the backend's key order. "none" means no limit and is never compared. */
export interface RunnerGuardrailsLimits {
  bankroll: RunnerSignableCap; maxTrade: RunnerSignableCap; maxOpenExposure: RunnerSignableCap; maxOpenTrades: RunnerGuardrailsCount;
  maxStopLossBps: number; daily: RunnerSignableCap;
}
/** The signed action fields, in the backend's key order. `version` is the guardrails version (strictly increasing per binding). */
export interface RunnerGuardrailsFields {
  localProfileId: string; tradingWalletAddress: string; walletBindingId: string; version: number; limits: RunnerGuardrailsLimits;
}
export interface RunnerGuardrailsMessageInput {
  frontendOrigin: string; agentId: string; bindingDigest: string; runnerPublicKey: string;
  /** The paired owner wallet the runner pinned at pairing (never a backend-supplied value). */
  pairedWallet: { chain: "solana"; address: string };
  /** The chain id from the locally pinned pairing record (never a backend-supplied value). */
  chainId: RunnerOwnerApprovalChainId;
  nonce: string; issuedAt: string; expiresAt: string; fields: RunnerGuardrailsFields;
}
/** Everything the approval digest (and so the check code) binds: no origin, no paired wallet and no chain id. */
export interface RunnerGuardrailsDigestInput {
  agentId: string; bindingDigest: string; runnerPublicKey: string; nonce: string; issuedAt: string; expiresAt: string; fields: RunnerGuardrailsFields;
}

const invalid: () => never = invalidFor("guardrails approval");
const exact: ExactFn = exactWith(invalid);
const timestamp = timestampWith(invalid);
const PROFILE_ID = /^[A-Za-z0-9._-]{1,64}$/;
const STATEMENT_CHARACTERS = /^[A-Za-z0-9 .,:;()/+=_-]+$/;

function u64(value: unknown, minimum: bigint): string {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,19})$/.test(value)) invalid();
  const parsed = BigInt(value as string);
  if (parsed < minimum || parsed > U64_MAX) invalid();
  return value as string;
}
function safeInteger(value: unknown, minimum: number, maximum: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum || value > maximum) invalid();
  return value as number;
}
function cap(value: unknown): RunnerSignableCap {
  exact(value, ["kind"], ["lamports"]);
  if (value.kind === "none" && !Object.hasOwn(value, "lamports")) return Object.freeze({ kind: "none" });
  // `unset` (never answered) and anything else are never signable.
  if (value.kind !== "lamports" || !Object.hasOwn(value, "lamports")) invalid();
  return Object.freeze({ kind: "lamports", lamports: u64(value.lamports, 1n) });
}
function count(value: unknown): RunnerGuardrailsCount {
  exact(value, ["kind"], ["count"]);
  if (value.kind === "none" && !Object.hasOwn(value, "count")) return Object.freeze({ kind: "none" });
  if (value.kind !== "count" || !Object.hasOwn(value, "count")) invalid();
  return Object.freeze({ kind: "count", count: safeInteger(value.count, 1, RUNNER_GUARDRAILS_MAX_OPEN_TRADES) });
}
/** Every amount pair that is an amount on both sides must nest (plan A2 section 2.1); "none" on either side is not compared. */
function consistent(limits: RunnerGuardrailsLimits): void {
  const amount = (value: RunnerSignableCap): bigint | null => (value.kind === "lamports" ? BigInt(value.lamports) : null);
  const trade = amount(limits.maxTrade); const exposure = amount(limits.maxOpenExposure);
  const bankroll = amount(limits.bankroll); const daily = amount(limits.daily);
  if (trade !== null && trade > RUNNER_GUARDRAILS_MAX_TRADE_LAMPORTS) invalid();
  const above = (low: bigint | null, high: bigint | null): boolean => low !== null && high !== null && low > high;
  if (above(trade, exposure) || above(exposure, bankroll) || above(trade, bankroll) || above(trade, daily)) invalid();
}

/** Closed, canonical guardrails fields (the backend's `canonicalActionFields('guardrails', ...)` rules). */
export function runnerGuardrailsFields(value: unknown): Readonly<RunnerGuardrailsFields> {
  exact(value, ["localProfileId", "tradingWalletAddress", "walletBindingId", "version", "limits"]);
  const raw: unknown = value.limits;
  exact(raw, ["bankroll", "maxTrade", "maxOpenExposure", "maxOpenTrades", "maxStopLossBps", "daily"]);
  const limits: RunnerGuardrailsLimits = { bankroll: cap(raw.bankroll), maxTrade: cap(raw.maxTrade), maxOpenExposure: cap(raw.maxOpenExposure),
    maxOpenTrades: count(raw.maxOpenTrades),
    maxStopLossBps: safeInteger(raw.maxStopLossBps, RUNNER_GUARDRAILS_STOP_LOSS_MIN_BPS, RUNNER_GUARDRAILS_STOP_LOSS_MAX_BPS), daily: cap(raw.daily) };
  consistent(limits);
  if (!matches(value.localProfileId, PROFILE_ID) || !solanaAddress(value.tradingWalletAddress) || !matches(value.walletBindingId, UUID)) invalid();
  return Object.freeze({ localProfileId: value.localProfileId as string, tradingWalletAddress: value.tradingWalletAddress as string,
    walletBindingId: value.walletBindingId as string, version: safeInteger(value.version, 1, Number.MAX_SAFE_INTEGER), limits: Object.freeze(limits) });
}

/** The fields tuple shared by the approval digest and the runner request digest (backend `actionFieldsTuple('guardrails', ...)`). */
export function runnerGuardrailsFieldsTuple(value: RunnerGuardrailsFields): unknown[] {
  const f = runnerGuardrailsFields(value); const l = f.limits;
  const capTuple = (setting: RunnerSignableCap): string[] => (setting.kind === "none" ? ["none"] : ["lamports", setting.lamports]);
  const countTuple: unknown[] = l.maxOpenTrades.kind === "none" ? ["none"] : ["count", l.maxOpenTrades.count];
  return [f.localProfileId, f.tradingWalletAddress, f.walletBindingId, f.version, capTuple(l.bankroll), capTuple(l.maxTrade),
    capTuple(l.maxOpenExposure), countTuple, l.maxStopLossBps, capTuple(l.daily)];
}

interface PinnedInput extends Omit<RunnerGuardrailsMessageInput, "fields"> { fields: Readonly<RunnerGuardrailsFields>; domain: string; uri: string }
function pinned(value: RunnerGuardrailsMessageInput): PinnedInput {
  exact(value, ["frontendOrigin", "agentId", "bindingDigest", "runnerPublicKey", "pairedWallet", "chainId", "nonce", "issuedAt", "expiresAt", "fields"]);
  if (!(RUNNER_OWNER_APPROVAL_CHAIN_IDS as readonly unknown[]).includes(value.chainId)) invalid();
  const wallet: unknown = value.pairedWallet;
  exact(wallet, ["chain", "address"]);
  if (wallet.chain !== "solana" || !solanaAddress(wallet.address) || typeof value.frontendOrigin !== "string") invalid();
  let url: URL;
  try { url = new URL(value.frontendOrigin); } catch { return invalid(); }
  if (url.origin !== value.frontendOrigin || url.username || url.password
    || (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) invalid();
  const digest = pinnedDigest(value);
  // The trading wallet is never the paired owner wallet (the backend refuses that at challenge creation).
  if (digest.fields.tradingWalletAddress === value.pairedWallet.address) invalid();
  return { ...digest, frontendOrigin: value.frontendOrigin, pairedWallet: { chain: "solana", address: value.pairedWallet.address }, chainId: value.chainId,
    domain: url.host.toLowerCase(), uri: `${url.origin}${RUNNER_OWNER_APPROVAL_URI_PATH}` };
}
type DigestPinned = Omit<PinnedInput, "frontendOrigin" | "pairedWallet" | "chainId" | "domain" | "uri">;
function pinnedDigest(value: RunnerGuardrailsDigestInput): DigestPinned {
  if (!matches(value.agentId, UUID) || !matches(value.bindingDigest, HEX) || !base64(value.runnerPublicKey, 32) || !matches(value.nonce, HEX)) invalid();
  const issued = timestamp(value.issuedAt); const expires = timestamp(value.expiresAt);
  if (expires - issued !== RUNNER_OWNER_APPROVAL_TTL_MS) invalid();
  return { agentId: value.agentId, bindingDigest: value.bindingDigest, runnerPublicKey: value.runnerPublicKey, nonce: value.nonce,
    issuedAt: value.issuedAt, expiresAt: value.expiresAt, fields: runnerGuardrailsFields(value.fields) };
}
function digestOf(p: DigestPinned): string {
  return sha256([RUNNER_OWNER_APPROVAL_PURPOSE, "guardrails", p.agentId, p.bindingDigest, p.runnerPublicKey, p.nonce, p.issuedAt, p.expiresAt,
    ...runnerGuardrailsFieldsTuple(p.fields)]);
}

/**
 * The check code computed LOCALLY from the runner's own identity and request plus the challenge's nonce and times. The CLI prints
 * this local code, never the backend's; a backend code that differs means the challenge is not the one the runner asked for.
 */
export function runnerGuardrailsLocalCheckCode(input: RunnerGuardrailsDigestInput): string {
  exact(input, ["agentId", "bindingDigest", "runnerPublicKey", "nonce", "issuedAt", "expiresAt", "fields"]);
  return digestOf(pinnedDigest(input)).slice(0, 6).toUpperCase();
}

/** Exact decimal SOL for integer lamports, without floating point. */
function lamportsToSol(lamports: string): string {
  const value = BigInt(lamports);
  const whole = value / 1_000_000_000n;
  const fraction = (value % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}
/** Exact decimal percent of basis points ("percent" is written out: `%` is not a statement character). */
function bpsToPercent(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const fraction = String(bps % 100).padStart(2, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}
const shortAddress = (address: string): string => `${address.slice(0, 4)}...${address.slice(-4)}`;
const capText = (value: RunnerSignableCap): string => (value.kind === "none" ? "no limit" : `${lamportsToSol(value.lamports)} SOL`);

function statementOf(p: PinnedInput): string {
  const f = p.fields; const l = f.limits;
  const openTrades = l.maxOpenTrades.kind === "none" ? "no limit" : String(l.maxOpenTrades.count);
  const statement = "Balchemy approval, not a sign-in. No funds move. " +
    `Guardrails version ${f.version} for agent ${p.agentId.slice(0, 8)} on runner key ${p.runnerPublicKey.slice(0, 8)} ` +
    `with trading wallet ${shortAddress(f.tradingWalletAddress)}: bankroll ${capText(l.bankroll)}, per trade ${capText(l.maxTrade)}, ` +
    `in open trades ${capText(l.maxOpenExposure)}, open trades ${openTrades}, stop-loss never deeper than ${bpsToPercent(l.maxStopLossBps)} percent, ` +
    `per day ${capText(l.daily)}. These limits override every plan. Stop-loss works only while this computer is on and unlocked.`;
  if (!STATEMENT_CHARACTERS.test(statement)) invalid();
  return statement;
}

/** `sha256(JSON.stringify([purpose, "guardrails", agentId, bindingDigest, runnerPublicKey, nonce, issuedAt, expiresAt, ...fields tuple]))`. */
export function runnerGuardrailsApprovalDigest(input: RunnerGuardrailsMessageInput): string { return digestOf(pinned(input)); }
/** Six characters the CLI prints and Hub shows for the same challenge. */
export function runnerGuardrailsCheckCode(input: RunnerGuardrailsMessageInput): string { return digestOf(pinned(input)).slice(0, 6).toUpperCase(); }
export function runnerGuardrailsApprovalStatement(input: RunnerGuardrailsMessageInput): string { return statementOf(pinned(input)); }

/** The exact SIWS bytes the owner signs (UTF-8), re-derived from the runner's own facts plus the requested limits. */
export function runnerGuardrailsApprovalMessage(input: RunnerGuardrailsMessageInput): string {
  const p = pinned(input);
  return [
    `${p.domain} wants you to sign in with your Solana account:`,
    p.pairedWallet.address, "", statementOf(p), "",
    `URI: ${p.uri}`, "Version: 1", `Chain ID: ${p.chainId}`,
    `Nonce: ${p.nonce}`, `Issued At: ${p.issuedAt}`, `Expiration Time: ${p.expiresAt}`,
    "Resources:", `- urn:balchemy:owner-approval:v1:guardrails:${digestOf(p)}`,
  ].join("\n");
}
