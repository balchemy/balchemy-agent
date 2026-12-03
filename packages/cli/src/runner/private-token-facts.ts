/** Data phase 0a (PLAN-VERI-FAZ0 §2-§3): exact token facts the runner reads itself from public chain data. This module is pure: no IO,
 * clock, key or signing. The caller hands in one getMultipleAccounts answer per source (`[mint]`, or `[mint, curve PDA, Global PDA]`
 * when a curve or creator fact is needed) and the runner's wall clock; every parser below answers a value or an explicit unknown reason,
 * never a guess. An unknown fact holds the buy (fail closed, entry rules); nothing here carries execution authority.
 *
 * Facts and methods:
 * - `mint_authority_revoked`, `freeze_authority_revoked` (`spl-mint-authority-v1`): the COption tag (u32 LE) at offsets 0 and 46 of an
 *   initialized SPL Token or Token-2022 mint whose shape is the one privateSolanaMintFacts accepts. Tag 0 -> 1 (revoked), 1 -> 0.
 * - `buy_tax_pct`, `sell_tax_pct` (`token2022-transfer-fee-max-bps-v1`): an SPL mint or a Token-2022 mint without a fee is 0. With
 *   TransferFeeConfig (ext 1): max(older, newer) bps / 100 (`maximum_fee` is ignored: an upper bound is the safe side for a cap). A
 *   transfer hook (ext 14), ConfidentialTransferFeeConfig (ext 16) without ext 1 or an extension off the allow-list is unknown, even
 *   when ext 1 is present (unknown beats a number).
 * - `bonding_curve_pct` (`pump-bonding-curve-v1:<fixture digest>`, pump.fun only): `complete` -> 100; otherwise
 *   (initial_real - real_token_reserves) / initial_real x 100 with Global's initial_real_token_reserves. A curve whose
 *   virtual - real differs from Global's initial_virtual - initial_real is unknown (changed Global or a differently seeded curve).
 * - the curve's `creator` (same method): the raw pubkey and whether it lies on the ed25519 curve. T0-3 found the field is the fee
 *   recipient, not always the launcher (holder-rewards and fee-sharing PDAs are off the curve); how an off-curve creator counts and its
 *   TTL are decided outside this module, so neither is fixed here. A zero pubkey is unknown.
 * Two sources (v1 two providers, v2 gateway + witness) must agree on every discrete fact (otherwise `sources_differ`, never an
 * agent-wide disagreement report: a slot apart is not an alarm, PLAN-VERI-FAZ0 P7); the curve percentage becomes a [low, high] range
 * when the two reads differ. */
import { findSolanaProgramAddress, isOnEd25519Curve, token2022Extensions, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "./private-solana-tx-validator.js";
import type { PrivateSolanaAccount } from "./private-solana-rpc.js";
import { decodeBase58, encodeBase58 } from "./solana-base58.js";

/** `rpc_gateway_only` (data track DW): the gateway's single answer without the witness (holder wallets, version 2): "Balchemy data, not
 * independently verified"; it never satisfies a witness requirement (private-typed-rules.ts). */
export type PrivateFactSource = "rpc_dual" | "rpc_gateway_witness" | "rpc_gateway_only" | "rpc_owner" | "signal_launchpad" | "research_balchemy";
export type PrivateFactUnknown = "not_needed" | "unsupported_token" | "read_failed" | "sources_differ" | "stale" | "future"
  | "conflict" | "malformed";
export interface PrivateEntryFactRecord {
  /** entryConditionFactKey (e.g. "bonding_curve_pct", "holder_count"). */
  readonly key: string;
  /** The exact value, or null. */
  readonly value: number | null;
  /** When two sources read different values (continuous facts only); value is then null. */
  readonly range?: { readonly low: number; readonly high: number };
  readonly source: PrivateFactSource;
  /** Runner wall clock (RPC) or the backend's observedAt. */
  readonly observedAtMs: number;
  /** RPC context slot (the lowest of the sources), when known. */
  readonly slot?: string;
  readonly method: string;
  /** Why neither value nor range is set. */
  readonly unknown?: PrivateFactUnknown;
}

// ── constants ───────────────────────────────────────────────────────────────────────────────

/** pump.fun program (engine `crates/event-stream/src/tx_parser.rs`). */
export const PRIVATE_PUMP_PROGRAM = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
/** pump.fun Global PDA `["global"]` (the spec derives it). */
export const PRIVATE_PUMP_GLOBAL_ADDRESS = "4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf";
/** sha256 of the T0 fixture set (file name, NUL, bytes; sorted) the pump layout was checked against (spec-pinned). */
export const PRIVATE_PUMP_LAYOUT_FIXTURE_DIGEST = "675a54188b3b205c49d5c1a7491cc7f485cece22419389a651afc83ae98ddd77";
export const PRIVATE_TOKEN_FACT_METHODS = Object.freeze({
  authority: "spl-mint-authority-v1",
  tax: "token2022-transfer-fee-max-bps-v1",
  pump: `pump-bonding-curve-v1:${PRIVATE_PUMP_LAYOUT_FIXTURE_DIGEST.slice(0, 16)}`,
  /** Data track DF1: the mean SOL of the largest holder wallets (private-holder-wallets.ts). */
  holderWallets: "holder-wallet-sol-v1",
} as const);
/** Fact TTLs in ms (PLAN-VERI-FAZ0 §2.3); null means the fact never goes stale. The curve creator's TTL is not fixed here (T0-3 decision
 * pending); the launchpad age is recomputed on every evaluation and has no TTL. */
export const PRIVATE_ENTRY_FACT_TTL_MS = Object.freeze({
  authority_revoked: null,
  authority_active: 60_000,
  tax: 60_000,
  bonding_curve_pct: 30_000,
  holder_count: 300_000,
  /** Data track DF1: balances move, so the holder wallets' SOL lives as long as a tax fact. */
  holder_wallets_avg_sol: 60_000,
  launch: null,
} as const);

/** Data track DF1: the holder wallets' SOL fact key, `top<N>_holders_avg_sol`, N whole in 1..15 (the grammar's bounds). */
export const PRIVATE_HOLDER_WALLETS_COUNT_MAX = 15;
export const PRIVATE_HOLDER_WALLETS_COUNT_DEFAULT = 10;
export function privateHolderWalletsKey(count: number): string { return `top${count}_holders_avg_sol`; }
/** The N of a valid holder-wallets fact key, or undefined for any other key (including an N out of bounds or with leading zeros). */
export function privateHolderWalletsCountOfKey(key: string): number | undefined {
  const match = /^top([1-9]\d?)_holders_avg_sol$/.exec(key);
  if (!match) return undefined;
  const count = Number(match[1]);
  return count >= 1 && count <= PRIVATE_HOLDER_WALLETS_COUNT_MAX ? count : undefined;
}
/** Largest clock skew a fact's timestamp may be ahead of the runner's clock (§2.2). */
export const PRIVATE_ENTRY_FACT_FUTURE_SKEW_MS = 30_000;

const SPL_MINT_LEN = 82; const SPL_ACCOUNT_LEN = 165; const MINT_ACCOUNT_TYPE = 1;
/** The Token-2022 mint extensions privateSolanaMintFacts accepts (private-solana-tx-validator.ts, spec-checked for parity). */
const TAX_NEUTRAL_EXTENSIONS: readonly number[] = [3, 18, 19, 20, 21, 22, 23];
const EXT_TRANSFER_FEE_CONFIG = 1; const EXT_TRANSFER_HOOK = 14; const EXT_CONFIDENTIAL_TRANSFER_FEE_CONFIG = 16;
const TRANSFER_FEE_CONFIG_LEN = 108; const OLDER_BPS_OFFSET = 88; const NEWER_BPS_OFFSET = 106; const MAX_BPS = 10_000;
const CURVE_DISCRIMINATOR = [23, 183, 248, 55, 96, 216, 172, 96] as const;
const GLOBAL_DISCRIMINATOR = [167, 232, 232, 177, 200, 108, 114, 127] as const;
/** Curve allocations of 115, 150 and 166 bytes exist on chain: minimum lengths only (percent needs `complete`, creator its 32 bytes). */
const CURVE_MIN_LEN_PCT = 49; const CURVE_MIN_LEN_CREATOR = 81;
/** The IDL's Global struct; the live account is longer (1096). */
const GLOBAL_MIN_LEN = 1088;
/** Percent precision kept in the curve fact (1e-6 %), as the holder share. */
const SCALE = 1_000_000n;

// ── addresses ───────────────────────────────────────────────────────────────────────────────

/** The pump.fun bonding-curve PDA `["bonding-curve", mint]`, or undefined for an invalid mint address. */
export function privatePumpBondingCurveAddress(mint: string): string | undefined {
  const bytes = decodeBase58(mint, 32); if (!bytes) return undefined;
  return findSolanaProgramAddress([Buffer.from("bonding-curve"), bytes], PRIVATE_PUMP_PROGRAM);
}
export interface PrivateTokenFactNeeds {
  readonly mintAuthority: boolean; readonly freezeAuthority: boolean; readonly tax: boolean; readonly curve: boolean; readonly creator: boolean;
}
/** The one entry-class getMultipleAccounts address list: `[mint]`, or `[mint, curve PDA, Global PDA]` when a curve or creator fact is
 * needed; empty when nothing is needed or the mint is invalid. */
export function privateTokenFactAddresses(mint: string, needs: PrivateTokenFactNeeds): string[] {
  const curve = privatePumpBondingCurveAddress(mint);
  if (!curve || !(needs.mintAuthority || needs.freezeAuthority || needs.tax || needs.curve || needs.creator)) return [];
  return needs.curve || needs.creator ? [mint, curve, PRIVATE_PUMP_GLOBAL_ADDRESS] : [mint];
}

// ── parsers ─────────────────────────────────────────────────────────────────────────────────

export type PrivateFactParse<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly unknown: PrivateFactUnknown };
const known = <T>(value: T): PrivateFactParse<T> => Object.freeze({ ok: true as const, value });
const unknownAs = <T>(reason: PrivateFactUnknown): PrivateFactParse<T> => Object.freeze({ ok: false as const, unknown: reason });

function u16(data: Uint8Array, offset: number): number { return data[offset]! | (data[offset + 1]! << 8); }
function u64(data: Uint8Array, offset: number): bigint {
  let value = 0n; for (let index = 7; index >= 0; index--) value = (value << 8n) | BigInt(data[offset + index]!);
  return value;
}
function startsWith(data: Uint8Array, prefix: readonly number[]): boolean { return prefix.every((value, index) => data[index] === value); }

/** The mint's bytes when its shape is exactly what privateSolanaMintFacts accepts (initialized SPL or Token-2022 mint, Token-2022
 * padding zero and a well-formed TLV area), else the unknown reason: a non-token owner is unsupported, any other defect malformed. */
function mintShape(account: PrivateSolanaAccount | null | undefined): PrivateFactParse<{ data: Uint8Array; extensions: number[] }> {
  if (!account) return unknownAs("read_failed");
  if (account.owner !== TOKEN_PROGRAM && account.owner !== TOKEN_2022_PROGRAM) return unknownAs("unsupported_token");
  const data = account.data;
  if (account.executable !== false || !(data instanceof Uint8Array) || data.length < SPL_MINT_LEN || data[45] !== 1) return unknownAs("malformed");
  if (data.length === SPL_MINT_LEN) return known({ data, extensions: [] });
  if (account.owner !== TOKEN_2022_PROGRAM || data.length <= SPL_ACCOUNT_LEN
    || data.subarray(SPL_MINT_LEN, SPL_ACCOUNT_LEN).some((value) => value !== 0)) return unknownAs("malformed");
  const extensions = token2022Extensions(data, MINT_ACCOUNT_TYPE);
  return extensions ? known({ data, extensions }) : unknownAs("malformed");
}
/** COption<Pubkey> tag as a u32 LE: 0 None (revoked) -> 1, 1 Some (active) -> 0, anything else malformed. */
function optionRevoked(data: Uint8Array, offset: number): number | undefined {
  if (data[offset + 1] !== 0 || data[offset + 2] !== 0 || data[offset + 3] !== 0) return undefined;
  return data[offset] === 0 ? 1 : data[offset] === 1 ? 0 : undefined;
}
export interface PrivateMintAuthorityFacts { readonly mintAuthorityRevoked: number; readonly freezeAuthorityRevoked: number }
/** Mint and freeze authority (1 revoked, 0 active) of an SPL Token or Token-2022 mint. */
export function privateMintAuthorityFacts(account: PrivateSolanaAccount | null | undefined): PrivateFactParse<PrivateMintAuthorityFacts> {
  const shape = mintShape(account); if (!shape.ok) return unknownAs(shape.unknown);
  const mintAuthorityRevoked = optionRevoked(shape.value.data, 0); const freezeAuthorityRevoked = optionRevoked(shape.value.data, 46);
  if (mintAuthorityRevoked === undefined || freezeAuthorityRevoked === undefined) return unknownAs("malformed");
  return known(Object.freeze({ mintAuthorityRevoked, freezeAuthorityRevoked }));
}
/** The body of every TLV entry of the given type past the 166-byte base (the area token2022Extensions already proved well formed). */
function extensionBodies(data: Uint8Array, kind: number): Uint8Array[] {
  const bodies: Uint8Array[] = []; let offset = SPL_ACCOUNT_LEN + 1;
  while (offset + 4 <= data.length) {
    const type = u16(data, offset); const length = u16(data, offset + 2);
    if (type === 0) break;
    if (type === kind) bodies.push(data.subarray(offset + 4, offset + 4 + length));
    offset += 4 + length;
  }
  return bodies;
}
/** The transfer tax in percent (the same for a buy and a sell): 0 for SPL and fee-free Token-2022 mints, max(older, newer) bps / 100
 * for TransferFeeConfig; a hook, ext 16 without ext 1 or an unlisted extension is unsupported; a bad fee body is malformed. */
export function privateTransferTaxPct(account: PrivateSolanaAccount | null | undefined): PrivateFactParse<number> {
  const shape = mintShape(account); if (!shape.ok) return unknownAs(shape.unknown);
  const { data, extensions } = shape.value;
  if (extensions.length === 0) return known(0);
  const hasFee = extensions.includes(EXT_TRANSFER_FEE_CONFIG);
  for (const kind of extensions) {
    if (kind === EXT_TRANSFER_FEE_CONFIG) continue;
    if (kind === EXT_CONFIDENTIAL_TRANSFER_FEE_CONFIG && hasFee) continue;
    if (kind === EXT_TRANSFER_HOOK || !TAX_NEUTRAL_EXTENSIONS.includes(kind)) return unknownAs("unsupported_token");
  }
  if (!hasFee) return known(0);
  const bodies = extensionBodies(data, EXT_TRANSFER_FEE_CONFIG);
  if (bodies.length !== 1 || bodies[0]!.length !== TRANSFER_FEE_CONFIG_LEN) return unknownAs("malformed");
  const older = u16(bodies[0]!, OLDER_BPS_OFFSET); const newer = u16(bodies[0]!, NEWER_BPS_OFFSET);
  if (older > MAX_BPS || newer > MAX_BPS) return unknownAs("malformed");
  return known(Math.max(older, newer) / 100);
}

export interface PrivatePumpGlobal {
  readonly initialVirtualTokenReserves: bigint; readonly initialRealTokenReserves: bigint; readonly tokenTotalSupply: bigint;
}
/** pump.fun Global: `initial_virtual_token_reserves` 73, `initial_real_token_reserves` 89, `token_total_supply` 97 (u64 LE). */
export function privatePumpGlobal(account: PrivateSolanaAccount | null | undefined): PrivateFactParse<PrivatePumpGlobal> {
  if (!account) return unknownAs("read_failed");
  const data = account.data;
  if (account.owner !== PRIVATE_PUMP_PROGRAM || account.executable !== false || !(data instanceof Uint8Array) || data.length < GLOBAL_MIN_LEN
    || !startsWith(data, GLOBAL_DISCRIMINATOR) || data[8] !== 1) return unknownAs("malformed");
  return known(Object.freeze({ initialVirtualTokenReserves: u64(data, 73), initialRealTokenReserves: u64(data, 89), tokenTotalSupply: u64(data, 97) }));
}
export interface PrivatePumpBondingCurve {
  readonly virtualTokenReserves: bigint; readonly virtualQuoteReserves: bigint; readonly realTokenReserves: bigint;
  readonly realQuoteReserves: bigint; readonly tokenTotalSupply: bigint; readonly complete: boolean;
  /** The raw `creator` pubkey (49..81), or null when the allocation is shorter. */
  readonly creator: string | null;
  /** Whether `creator` lies on the ed25519 curve (a wallet key); a PDA (holder rewards, fee sharing) does not. */
  readonly creatorOnCurve: boolean;
}
/** A pump.fun bonding curve: null when the account is missing or not owned by pump (not a pump.fun token), malformed for a bad
 * discriminator, `complete` byte or a length below the percent minimum. */
export function privatePumpBondingCurve(account: PrivateSolanaAccount | null | undefined): PrivateFactParse<PrivatePumpBondingCurve> | null {
  if (!account || account.owner !== PRIVATE_PUMP_PROGRAM) return null;
  const data = account.data;
  if (account.executable !== false || !(data instanceof Uint8Array) || data.length < CURVE_MIN_LEN_PCT
    || !startsWith(data, CURVE_DISCRIMINATOR) || (data[48] !== 0 && data[48] !== 1)) return unknownAs("malformed");
  const creatorBytes = data.length >= CURVE_MIN_LEN_CREATOR ? data.subarray(49, 81) : undefined;
  return known(Object.freeze({
    virtualTokenReserves: u64(data, 8), virtualQuoteReserves: u64(data, 16), realTokenReserves: u64(data, 24),
    realQuoteReserves: u64(data, 32), tokenTotalSupply: u64(data, 40), complete: data[48] === 1,
    creator: creatorBytes ? encodeBase58(creatorBytes) : null, creatorOnCurve: creatorBytes ? isOnEd25519Curve(creatorBytes) : false,
  }));
}
/** Curve progress in percent (0..100, 1e-6 precision). */
export function privateBondingCurvePct(curve: PrivatePumpBondingCurve, global: PrivatePumpGlobal): PrivateFactParse<number> {
  if (curve.complete) return known(100);
  const initialReal = global.initialRealTokenReserves; const real = curve.realTokenReserves;
  if (initialReal <= 0n || global.initialVirtualTokenReserves < initialReal || real > initialReal || curve.virtualTokenReserves < real) {
    return unknownAs("malformed");
  }
  if (curve.virtualTokenReserves - real !== global.initialVirtualTokenReserves - initialReal) return unknownAs("unsupported_token");
  return known(Number(((initialReal - real) * 100n * SCALE) / initialReal) / Number(SCALE));
}
/** The curve's creator when it is set (a zero pubkey or a short allocation is unsupported). */
export function privatePumpCreator(curve: PrivatePumpBondingCurve): PrivateFactParse<{ readonly creator: string; readonly onCurve: boolean }> {
  if (curve.creator === null || curve.creator === "11111111111111111111111111111111") return unknownAs("unsupported_token");
  return known(Object.freeze({ creator: curve.creator, onCurve: curve.creatorOnCurve }));
}

// ── per-source facts -> records ─────────────────────────────────────────────────────────────

/** One source's getMultipleAccounts answer for privateTokenFactAddresses (same order). */
export interface PrivateTokenFactRead { readonly contextSlot?: bigint; readonly accounts: readonly (PrivateSolanaAccount | null)[] }
export interface PrivateTokenFactInput {
  readonly source: "rpc_dual" | "rpc_gateway_witness" | "rpc_owner";
  readonly mint: string;
  /** Every source's answer: two for rpc_dual and rpc_gateway_witness, one for rpc_owner; empty when the read failed. */
  readonly reads: readonly PrivateTokenFactRead[];
}
/** The curve creator as read from chain (not a number, so it is not a PrivateEntryFactRecord). */
export interface PrivateEntryCreatorFact {
  readonly value: string | null; readonly onCurve: boolean; readonly source: PrivateFactSource; readonly observedAtMs: number;
  readonly slot?: string; readonly method: string; readonly unknown?: PrivateFactUnknown;
}
export interface PrivateTokenFacts { readonly records: readonly PrivateEntryFactRecord[]; readonly creator?: PrivateEntryCreatorFact }

/** Every source must give the same known value; the first unknown reason wins, otherwise different values are `sources_differ`. */
function agree<T>(values: readonly PrivateFactParse<T>[], same: (a: T, b: T) => boolean): PrivateFactParse<T> {
  const found: T[] = [];
  for (const item of values) { if (!item.ok) return unknownAs(item.unknown); found.push(item.value); }
  if (found.length === 0) return unknownAs("read_failed");
  const first = found[0]!;
  return found.every((item) => same(item, first)) ? known(first) : unknownAs("sources_differ");
}
interface PumpPair { readonly curve: PrivatePumpBondingCurve; readonly global: PrivatePumpGlobal }
/** The pump curve and Global of one read: null when the curve PDA is missing or not owned by pump (not a pump.fun token). */
function curveOf(read: PrivateTokenFactRead): PrivateFactParse<PumpPair> | null {
  const curve = privatePumpBondingCurve(read.accounts[1]);
  if (curve === null) return null;
  if (!curve.ok) return unknownAs(curve.unknown);
  const global = privatePumpGlobal(read.accounts[2]); if (!global.ok) return unknownAs(global.unknown);
  return known(Object.freeze({ curve: curve.value, global: global.value }));
}
/** Every source must see the same thing: all not pump (unsupported), all pump (each pair), or they differ. */
function curvesOf(reads: readonly PrivateTokenFactRead[]): PrivateFactParse<PumpPair[]> {
  if (reads.length === 0) return unknownAs("read_failed");
  const curves = reads.map(curveOf);
  const pump = curves.filter((item): item is PrivateFactParse<PumpPair> => item !== null);
  if (pump.length === 0) return unknownAs("unsupported_token");
  if (pump.length !== curves.length) return unknownAs("sources_differ");
  const pairs: PumpPair[] = [];
  for (const item of pump) { if (!item.ok) return unknownAs(item.unknown); pairs.push(item.value); }
  return known(pairs);
}
/** One curve percentage, or a [low, high] range when the sources read different values. */
function curvePct(pairs: PrivateFactParse<PumpPair[]>): PrivateFactParse<{ low: number; high: number }> {
  if (!pairs.ok) return unknownAs(pairs.unknown);
  const values: number[] = [];
  for (const pair of pairs.value) {
    const pct = privateBondingCurvePct(pair.curve, pair.global); if (!pct.ok) return unknownAs(pct.unknown);
    values.push(pct.value);
  }
  return known({ low: Math.min(...values), high: Math.max(...values) });
}

/** Per-source facts merged into records (PLAN-VERI-FAZ0 §2.5): discrete facts must agree, the curve percentage is a [low, high] range
 * when the sources differ. Only needed facts get a record (the creator only when needed). Every record is frozen. */
export function privateTokenFacts(input: PrivateTokenFactInput, needs: PrivateTokenFactNeeds, nowMs: number): PrivateTokenFacts {
  const expectedReads = input.source === "rpc_owner" ? 1 : 2;
  const addresses = privateTokenFactAddresses(input.mint, needs);
  const readsOk = addresses.length > 0 && input.reads.length === expectedReads && input.reads.every((read) => Array.isArray(read.accounts));
  const shapeOk = readsOk && input.reads.every((read) => read.accounts.length === addresses.length);
  const reads = shapeOk ? input.reads : [];
  const readFailure: PrivateFactUnknown = readsOk || addresses.length === 0 ? "malformed" : "read_failed";
  const slots = reads.map((read) => read.contextSlot).filter((slot): slot is bigint => typeof slot === "bigint");
  const slot = slots.length === reads.length && slots.length > 0 ? slots.reduce((a, b) => (b < a ? b : a)).toString() : undefined;
  const base = { source: input.source, observedAtMs: nowMs, ...(slot === undefined ? {} : { slot }) };
  const record = (key: string, method: string, parsed: PrivateFactParse<number>): PrivateEntryFactRecord => Object.freeze(parsed.ok
    ? { key, value: parsed.value, ...base, method }
    : { key, value: null, ...base, method, unknown: reads.length === 0 ? readFailure : parsed.unknown });
  const records: PrivateEntryFactRecord[] = [];

  if (needs.mintAuthority || needs.freezeAuthority) {
    const authority = agree(reads.map((read) => privateMintAuthorityFacts(read.accounts[0])),
      (a, b) => a.mintAuthorityRevoked === b.mintAuthorityRevoked && a.freezeAuthorityRevoked === b.freezeAuthorityRevoked);
    const pick = (field: keyof PrivateMintAuthorityFacts): PrivateFactParse<number> => authority.ok ? known(authority.value[field]) : unknownAs(authority.unknown);
    if (needs.mintAuthority) records.push(record("mint_authority_revoked", PRIVATE_TOKEN_FACT_METHODS.authority, pick("mintAuthorityRevoked")));
    if (needs.freezeAuthority) records.push(record("freeze_authority_revoked", PRIVATE_TOKEN_FACT_METHODS.authority, pick("freezeAuthorityRevoked")));
  }
  if (needs.tax) {
    const tax = agree(reads.map((read) => privateTransferTaxPct(read.accounts[0])), (a, b) => a === b);
    records.push(record("buy_tax_pct", PRIVATE_TOKEN_FACT_METHODS.tax, tax), record("sell_tax_pct", PRIVATE_TOKEN_FACT_METHODS.tax, tax));
  }
  let creator: PrivateEntryCreatorFact | undefined;
  if (needs.curve || needs.creator) {
    const pairs = curvesOf(reads);
    if (needs.curve) {
      const pct = curvePct(pairs); const method = PRIVATE_TOKEN_FACT_METHODS.pump;
      if (!pct.ok || pct.value.low === pct.value.high) records.push(record("bonding_curve_pct", method, pct.ok ? known<number>(pct.value.low) : unknownAs<number>(pct.unknown)));
      else records.push(Object.freeze({ key: "bonding_curve_pct", value: null, range: Object.freeze({ ...pct.value }), ...base, method }));
    }
    if (needs.creator) {
      const parsed = pairs.ok ? agree(pairs.value.map((item) => privatePumpCreator(item.curve)), (a, b) => a.creator === b.creator && a.onCurve === b.onCurve)
        : unknownAs<{ readonly creator: string; readonly onCurve: boolean }>(pairs.unknown);
      creator = Object.freeze(parsed.ok ? { value: parsed.value.creator, onCurve: parsed.value.onCurve, ...base, method: PRIVATE_TOKEN_FACT_METHODS.pump }
        : { value: null, onCurve: false, ...base, method: PRIVATE_TOKEN_FACT_METHODS.pump, unknown: reads.length === 0 ? readFailure : parsed.unknown });
    }
  }
  return Object.freeze({ records: Object.freeze(records), ...(creator === undefined ? {} : { creator }) });
}

/** The TTL (ms, null = never stale) of an RPC-read record by key and value (§2.3); undefined for keys this table does not cover. */
export function privateEntryFactTtlMs(record: Pick<PrivateEntryFactRecord, "key" | "value">): number | null | undefined {
  switch (record.key) {
    case "mint_authority_revoked": case "freeze_authority_revoked":
      return record.value === 1 ? PRIVATE_ENTRY_FACT_TTL_MS.authority_revoked : PRIVATE_ENTRY_FACT_TTL_MS.authority_active;
    case "buy_tax_pct": case "sell_tax_pct": return PRIVATE_ENTRY_FACT_TTL_MS.tax;
    case "bonding_curve_pct": return PRIVATE_ENTRY_FACT_TTL_MS.bonding_curve_pct;
    case "holder_count": return PRIVATE_ENTRY_FACT_TTL_MS.holder_count;
    default: return privateHolderWalletsCountOfKey(record.key) === undefined ? undefined : PRIVATE_ENTRY_FACT_TTL_MS.holder_wallets_avg_sol;
  }
}
/** Whether a record may be used at `nowMs`: `future` beyond the allowed skew, `stale` past its TTL (an unknown TTL is stale). */
export function privateEntryFactAge(record: Pick<PrivateEntryFactRecord, "key" | "value" | "observedAtMs">, nowMs: number): "fresh" | "stale" | "future" {
  if (!Number.isFinite(record.observedAtMs) || !Number.isFinite(nowMs)) return "stale";
  if (record.observedAtMs - nowMs > PRIVATE_ENTRY_FACT_FUTURE_SKEW_MS) return "future";
  const ttl = privateEntryFactTtlMs(record);
  if (ttl === undefined) return "stale";
  return ttl === null || nowMs - record.observedAtMs <= ttl ? "fresh" : "stale";
}
