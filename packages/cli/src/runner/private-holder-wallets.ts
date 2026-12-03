/** Data track DF1 (VERI-IZI-PLAN §2, Fact 1): `top<N>_holders_avg_sol`, the mean native SOL balance of the N largest holder WALLETS of a
 * mint (N 1..15, 10 when a clause names none; the compiler fixes N, this module only reads 1..15). The pure parts only: the parse, the
 * merge, the range and the reader. Nothing here decides a buy, declares `holder_wallets.v1` or reads on its own: the read site (DW) calls
 * readPrivateHolderWallets only when this is the sole missing fact (privateTypedEntryDeferred), and the feature stays undeclared until then.
 *
 * Steps (every defect is an explicit unknown, never a guess; an unknown fact holds the buy):
 * 1. getTokenLargestAccounts: at most 20 token accounts (the holder-share reader).
 * 2. getMultipleAccounts of those token accounts. Each must belong to a token program (SPL Token 165 bytes, or Token-2022 with the
 *    account type byte), hold this mint and be initialized. The owner is bytes 32..64.
 * 3. Owners that are not on the ed25519 curve (PDAs: the bonding curve, pool vaults, program accounts) are dropped; accounts sharing an
 *    owner are merged; the owners are ranked by token amount (a tie keeps the first account's order).
 * 4. Fewer than N eligible owners is unknown (never an average of fewer wallets than the rule names).
 * 5. getMultipleAccounts of the first K owners (K the largest feasible N; one read serves every N): the owner account's lamports only (no
 *    wSOL, stake or other tokens); an owner account that does not exist is UNKNOWN (fail closed, VERI-IZI-PLAN §7), never 0
 *    lamports. The mean is floored to 1e-6 SOL.
 *
 * Sources, by the reader the caller passes (PLAN §2):
 * - owner endpoint (`rpc_owner`, one answer): the value is exact;
 * - version 1 (`rpc_dual`, both Balchemy providers, each answer apart): the ranked owner lists must be equal, or the fact is unknown
 *   (`sources_differ`); the balances become a range, low the mean of the per-owner minima and high of the maxima (a filter decides only
 *   when both ends agree);
 * - version 2 (`rpc_gateway_witness`, the gateway alone through the holder-share reader, never the witness): one answer, labelled
 *   "Balchemy data, not independently verified" (runner-local, like the holder share). Its records carry their own source name,
 *   `rpc_gateway_only` (single source, never `rpc_gateway_witness`: the witness did not answer), so no check that needs a witnessed fact
 *   can be satisfied by it (private-typed-rules.ts accepts it for the wallet keys only).
 * A failed or refused read, a missing reader or a malformed answer gives unknown; only a cancellation throws. TTL 60 s (private-token-facts.ts). */
import { isOnEd25519Curve, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "./private-solana-tx-validator.js";
import type { PrivateSolanaAccount } from "./private-solana-rpc.js";
import type { PrivateRpcSourceAccounts } from "./private-solana-rpc-sources.js";
import type { PrivateEntryFactsReader } from "./private-rpc-routing.js";
import { PRIVATE_HOLDER_SHARE_UNVERIFIED_LABEL, type PrivateHolderShareReader } from "./private-holder-share.js";
import { PRIVATE_HOLDER_WALLETS_COUNT_MAX, PRIVATE_TOKEN_FACT_METHODS, privateHolderWalletsKey,
  type PrivateEntryFactRecord, type PrivateFactUnknown } from "./private-token-facts.js";
import { decodeBase58, encodeBase58 } from "./solana-base58.js";

/** The token accounts getTokenLargestAccounts lists (the node's own bound: 20). */
const SPL_ACCOUNT_LEN = 165; const ACCOUNT_TYPE_ACCOUNT = 2; const STATE_OFFSET = 108;
const LAMPORTS_PER_SOL = 1_000_000_000n;
/** SOL precision kept in the fact (1e-6 SOL), floored. */
const SCALE = 1_000_000n;

export type PrivateHolderWalletsParse<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly unknown: PrivateFactUnknown };
const known = <T>(value: T): PrivateHolderWalletsParse<T> => Object.freeze({ ok: true as const, value });
const unknownAs = <T>(reason: PrivateFactUnknown): PrivateHolderWalletsParse<T> => Object.freeze({ ok: false as const, unknown: reason });

/** One ranked holder wallet: its address (base58) and the token amount of its merged accounts among the listed ones. */
export interface PrivateHolderWallet { readonly owner: string; readonly amount: bigint }

/** The owner of one token account (SPL Token or Token-2022), 32 bytes at offset 32, when the account is a well-formed initialized token
 * account of `mint`; the unknown reason otherwise (a missing account `read_failed`, a non-token owner `unsupported_token`, any other
 * defect `malformed`). */
export function privateTokenAccountOwner(account: PrivateSolanaAccount | null | undefined, mint: string): PrivateHolderWalletsParse<Uint8Array> {
  if (!account) return unknownAs("read_failed");
  if (account.owner !== TOKEN_PROGRAM && account.owner !== TOKEN_2022_PROGRAM) return unknownAs("unsupported_token");
  const data = account.data; const mintBytes = decodeBase58(mint, 32);
  if (account.executable !== false || !(data instanceof Uint8Array) || !mintBytes || data.length < SPL_ACCOUNT_LEN) return unknownAs("malformed");
  // SPL Token accounts are exactly 165 bytes; Token-2022 adds the account type byte (2) and a TLV area.
  if (account.owner === TOKEN_PROGRAM ? data.length !== SPL_ACCOUNT_LEN : data.length > SPL_ACCOUNT_LEN && data[SPL_ACCOUNT_LEN] !== ACCOUNT_TYPE_ACCOUNT) return unknownAs("malformed");
  if (data[STATE_OFFSET] !== 1 && data[STATE_OFFSET] !== 2) return unknownAs("malformed");
  for (let index = 0; index < 32; index++) if (data[index] !== mintBytes[index]) return unknownAs("malformed");
  return known(data.slice(32, 64));
}

/** The wallets ranked by token amount from the listed token accounts and their account reads (`accounts[i]` is `listed[i]`): owners off
 * the ed25519 curve dropped, accounts of one owner merged, a zero amount not a holder. Unknown when an account is missing or malformed. */
export function privateHolderWalletsRanked(mint: string, listed: readonly { readonly amount: bigint }[],
  accounts: readonly (PrivateSolanaAccount | null)[]): PrivateHolderWalletsParse<readonly PrivateHolderWallet[]> {
  if (accounts.length !== listed.length) return unknownAs("malformed");
  const byOwner = new Map<string, bigint>();
  for (const [index, item] of listed.entries()) {
    if (typeof item.amount !== "bigint" || item.amount < 0n) return unknownAs("malformed");
    const owner = privateTokenAccountOwner(accounts[index], mint);
    if (!owner.ok) return unknownAs(owner.unknown);
    if (item.amount === 0n || !isOnEd25519Curve(owner.value)) continue;
    const address = encodeBase58(owner.value);
    byOwner.set(address, (byOwner.get(address) ?? 0n) + item.amount);
  }
  // Array.prototype.sort is stable: equal amounts keep the order of the owner's first listed account.
  return known(Object.freeze([...byOwner.entries()].map(([owner, amount]) => Object.freeze({ owner, amount })).sort((a, b) => (a.amount === b.amount ? 0 : a.amount > b.amount ? -1 : 1))));
}

/** The mean of `lamports` in SOL, floored to 1e-6. */
export function privateMeanSol(lamports: readonly bigint[]): number {
  let sum = 0n; for (const item of lamports) sum += item;
  return Number((sum * SCALE) / (BigInt(lamports.length) * LAMPORTS_PER_SOL)) / Number(SCALE);
}

/** The owners' lamports of one source's read, or unknown when the read does not match the owners or an owner account is missing
 * (fail closed: a missing account is never 0 lamports). */
function lamportsOf(owners: readonly string[], accounts: readonly (PrivateSolanaAccount | null)[]): PrivateHolderWalletsParse<readonly bigint[]> {
  if (accounts.length !== owners.length) return unknownAs("malformed");
  const lamports: bigint[] = [];
  for (const account of accounts) {
    if (account === null) return unknownAs("read_failed");
    if (typeof account.lamports !== "bigint" || account.lamports < 0n) return unknownAs("malformed");
    lamports.push(account.lamports);
  }
  return known(Object.freeze(lamports));
}

/** The records of every feasible requested N from each source's lamports (one list per source, in owner order): an exact value when the
 * means of the minima and of the maxima agree (one source always does), else a [low, high] range. */
function recordsOf(counts: readonly number[], reads: readonly (readonly bigint[])[], base: Omit<PrivateEntryFactRecord, "key" | "value">): PrivateEntryFactRecord[] {
  return counts.map((count) => {
    const per = (pick: (a: bigint, b: bigint) => bigint): number => privateMeanSol(reads[0]!.slice(0, count).map((first, index) =>
      reads.slice(1).reduce((best, read) => pick(best, read[index]!), first)));
    const low = per((a, b) => (b < a ? b : a)); const high = per((a, b) => (b > a ? b : a));
    return Object.freeze(low === high ? { key: privateHolderWalletsKey(count), value: low, ...base }
      : { key: privateHolderWalletsKey(count), value: null, range: Object.freeze({ low, high }), ...base });
  });
}

/** What the caller reads with. `share` is the holder-share reader (getTokenLargestAccounts, and getMultipleAccounts for version 2 and
 * the owner endpoint's one answer); `facts` is the entry facts reader (version 1 and the owner endpoint: getMultipleAccountsEach). The
 * source of `facts` picks the rule: `rpc_owner`, `rpc_dual` and `rpc_gateway_witness` (the gateway alone through `share`, never the witness;
 * its records are labelled `rpc_gateway_only`). */
export interface PrivateHolderWalletsReaders {
  readonly share?: PrivateHolderShareReader;
  readonly facts?: PrivateEntryFactsReader;
}
export interface PrivateHolderWalletsRead {
  /** One record per distinct requested N (an unknown record carries its reason); empty when nothing was read. */
  readonly records: readonly PrivateEntryFactRecord[];
  /** Version 2 only: "Balchemy data, not independently verified" (runner-local, shown in the owner's text). */
  readonly label: string | null;
}
const EMPTY: PrivateHolderWalletsRead = Object.freeze({ records: Object.freeze([]), label: null });
const cancelled = (signal?: AbortSignal): void => { if (signal?.aborted) throw new Error("cancelled"); };

/** The holder wallets' SOL for each requested N (1..15; any other N is an unknown record), from one read of the largest token accounts,
 * one of those accounts and one of the owners (PLAN §2: owner endpoint, version 1 range, version 2 gateway alone). `now` is taken once
 * before the first request (the facts' age is counted from then, the safe side). No reader for the source, no valid N or an invalid mint:
 * no records (every such fact stays unknown). A refused or failed read: `read_failed` for every N. A cancellation throws. */
export async function readPrivateHolderWallets(readers: PrivateHolderWalletsReaders, mint: string, counts: readonly number[],
  signal?: AbortSignal, now: () => number = Date.now): Promise<PrivateHolderWalletsRead> {
  const unique = [...new Set(counts)].filter((count) => Number.isSafeInteger(count)).sort((a, b) => a - b);
  const valid = unique.filter((count) => count >= 1 && count <= PRIVATE_HOLDER_WALLETS_COUNT_MAX);
  const source = readers.facts?.source;
  if (unique.length === 0 || !decodeBase58(mint, 32) || !readers.share || !readers.facts || source === undefined) return EMPTY;
  cancelled(signal);
  const nowMs = Math.floor(now());
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) return EMPTY;
  const method = PRIVATE_TOKEN_FACT_METHODS.holderWallets;
  const gatewayOnly = source === "rpc_gateway_witness";
  const label = gatewayOnly ? PRIVATE_HOLDER_SHARE_UNVERIFIED_LABEL : null;
  const base = { source: gatewayOnly ? "rpc_gateway_only" : source, observedAtMs: nowMs, method } as const;
  const allUnknown = (reason: PrivateFactUnknown): PrivateHolderWalletsRead => Object.freeze({ label,
    records: Object.freeze(unique.map((count) => Object.freeze({ key: privateHolderWalletsKey(count), value: null, ...base, unknown: valid.includes(count) ? reason : "malformed" as const }))) });
  if (valid.length === 0) return allUnknown("malformed");
  const getAccounts = async (addresses: readonly string[]): Promise<readonly PrivateRpcSourceAccounts[] | undefined> => {
    try {
      if (gatewayOnly) {
        // Version 2: the gateway alone, one answer, never the witness.
        const accounts = await readers.share!.getMultipleAccounts(addresses, { commitment: "confirmed" }, signal);
        return Object.freeze([Object.freeze({ id: "a" as const, trust: "gateway" as const, accounts: Object.freeze([...accounts]) })]);
      }
      return await readers.facts!.getMultipleAccountsEach(addresses, { commitment: "confirmed" }, signal);
    } catch { cancelled(signal); return undefined; }
  };
  const expected = source === "rpc_dual" ? 2 : 1;
  const answered = (reads: readonly PrivateRpcSourceAccounts[] | undefined, size: number): reads is readonly PrivateRpcSourceAccounts[] =>
    reads !== undefined && reads.length === expected && reads.every((read) => Array.isArray(read.accounts) && read.accounts.length === size);
  let largest: Awaited<ReturnType<PrivateHolderShareReader["getTokenLargestAccounts"]>>;
  try { largest = await readers.share.getTokenLargestAccounts(mint, { commitment: "confirmed" }, signal); }
  catch { cancelled(signal); return allUnknown("read_failed"); }
  const listed = largest.accounts;
  if (!Array.isArray(listed) || listed.length === 0) return allUnknown("unsupported_token");
  const tokenReads = await getAccounts(listed.map((item) => item.address));
  if (!answered(tokenReads, listed.length)) return allUnknown("read_failed");
  // Each source ranks the owners from its own answer; version 1 needs both to name the same wallets in the same order.
  const rankings: (readonly PrivateHolderWallet[])[] = [];
  for (const read of tokenReads) {
    const ranked = privateHolderWalletsRanked(mint, listed, read.accounts);
    if (!ranked.ok) return allUnknown(ranked.unknown);
    rankings.push(ranked.value);
  }
  const first = rankings[0]!;
  // The largest N every source can name with the same first N owners; a larger N than that is unknown (too few wallets or sources differ).
  const same = (count: number): boolean => rankings.every((ranking) => ranking.length >= count && ranking.slice(0, count).every((item, index) => item.owner === first[index]!.owner));
  const feasible = valid.filter(same);
  const reason = (count: number): PrivateFactUnknown => (rankings.every((ranking) => ranking.length >= count) ? "sources_differ" : "unsupported_token");
  if (feasible.length === 0) return Object.freeze({ label, records: Object.freeze(unique.map((count) => Object.freeze({ key: privateHolderWalletsKey(count), value: null, ...base,
    unknown: valid.includes(count) ? reason(count) : "malformed" as const }))) });
  const owners = first.slice(0, Math.max(...feasible)).map((item) => item.owner);
  const ownerReads = await getAccounts(owners);
  if (!answered(ownerReads, owners.length)) return allUnknown("read_failed");
  const lamports: (readonly bigint[])[] = [];
  for (const read of ownerReads) {
    const parsed = lamportsOf(owners, read.accounts);
    if (!parsed.ok) return allUnknown(parsed.unknown);
    lamports.push(parsed.value);
  }
  const slots = ownerReads.map((read) => read.contextSlot).filter((slot): slot is bigint => typeof slot === "bigint");
  const slot = slots.length === ownerReads.length && slots.length > 0 ? slots.reduce((a, b) => (b < a ? b : a)).toString() : undefined;
  const good = recordsOf(feasible, lamports, { ...base, ...(slot === undefined ? {} : { slot }) });
  const byKey = new Map(good.map((item) => [item.key, item] as const));
  return Object.freeze({ label, records: Object.freeze(unique.map((count): PrivateEntryFactRecord => byKey.get(privateHolderWalletsKey(count))
    ?? Object.freeze({ key: privateHolderWalletsKey(count), value: null, ...base, unknown: valid.includes(count) ? reason(count) : "malformed" as const }))) });
}
