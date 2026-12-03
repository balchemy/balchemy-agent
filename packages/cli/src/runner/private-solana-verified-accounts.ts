/** A4a verified lookup-table and mint-fact cache (PLAN-A4A §2 with amendments F4 and F7; owner decision D3: memory only, nothing is
 * read from or written to disk). One instance per daemon, shared by every agent, built only in v2 mode. It never reads the network:
 * the dual reader hands it what the witness (or gateway and witness in agreement) answered, and asks it to vouch for a gateway-only
 * exit read. Every result is a closed value; reporting a contradiction is the caller's job (the reader is built per read, this cache
 * is shared).
 *
 * Address lookup tables, keyed by table address. Only the address region (data past the 56-byte meta) is identity: the meta
 * (deactivation slot, last extended slot and start index, authority) changes legitimately on extend and freeze.
 * - Seeded and updated only from `agreed` or `witness` reads (`observeTable`); a `gateway` read is ignored, never seeds.
 * - Growth rule (F4): a table's list is only ever appended to, and a lagging node honestly returns a strict prefix of it. Either list
 *   being a prefix of the other is consistent and the longer one is kept (`grown`, `kept`). Only divergence (a differing address at
 *   some index), or bytes that are not a lookup table at all, is a contradiction: the entry is evicted and `contradiction` returned.
 * - A deactivated table seen from agreement or the witness becomes a `deactivated` tombstone, a null read of a known table a `closed`
 *   tombstone. Tombstones only fail closed: they are never used for signing. Deactivation is one-way on chain, so a later active read
 *   of a `deactivated` tombstone is lag (`stale`), which keeps it without a report. A `closed` tombstone keeps the address list, and a
 *   later present agreed or witness read re-seeds it (final review m6: a lagging witness null must not disable a good table's cache
 *   path until restart); a divergent list is still a contradiction. A null read of an unknown key stores nothing (a node behind the
 *   table's creation answers null too).
 * - Exit cache path (`tableFromGateway`, only when the witness did not answer and the gateway did): an active entry vouches for an
 *   active gateway read whose list is prefix-consistent with it, in either direction. It returns a synthesized account (owner = the
 *   lookup-table program, data = the gateway's meta followed by the CACHED list), so a message index past the cached length is
 *   refused by the validator itself (`lookup_index_out_of_range`). A lying meta can only cause a non-landing signature. A divergent
 *   or malformed gateway read is `contradiction`; a tombstone read as active (deactivated) or present (closed) is `contradiction`; a
 *   null or deactivated gateway read, a tombstone or a missing entry is `not_covered`. The gateway path never changes the cache.
 *
 * Mint facts, keyed by mint: the screened result of privateSolanaMintFacts ({tokenProgram, decimals}), stored only when it is `ok`.
 * - An agreed or witness read that differs replaces them, one that is null or not `ok` evicts them (F7). A gateway read never
 *   changes them.
 * - Exit cache path (`mintFromGateway`): the gateway's facts must equal the cached ones (else `contradiction`); a null gateway read or
 *   a missing entry is `not_covered`.
 * - R5 (review wording): the cached facts are not immutable in general. The allowed MintCloseAuthority extension permits closing the
 *   mint and re-creating it at the same address at supply 0, and metadata and group extensions can be added after initialization.
 *   The cache is safe only because an exit implies a held balance (so the mint cannot have been closed) and a witness simulation is
 *   still mandatory for every exit signature; that is why any differing or null agreed/witness read replaces or evicts them.
 *
 * Bounds: at most PRIVATE_VERIFIED_MAX_TABLES tables (tombstones included) and PRIVATE_VERIFIED_MAX_MINTS mints; a table holds at most
 * PRIVATE_VERIFIED_MAX_TABLE_ADDRESSES addresses (more is malformed). Eviction is least recently used by `lastUsedAt`, tombstones
 * first. Byte arrays are copied in and out, so no caller can mutate a cached list. */
import type { PrivateSolanaAccount } from "./private-solana-rpc.js";
import { ADDRESS_LOOKUP_TABLE_PROGRAM, privateSolanaMintFacts } from "./private-solana-tx-validator.js";

export const PRIVATE_VERIFIED_MAX_TABLES = 128;
export const PRIVATE_VERIFIED_MAX_MINTS = 512;
/** An address lookup table holds at most 256 addresses (about 8 KiB; the 128-table bound is about 1 MiB). */
export const PRIVATE_VERIFIED_MAX_TABLE_ADDRESSES = 256;
/** Who answered a read: gateway and witness agreeing, the witness alone, or the gateway alone (never seeds). */
export type PrivateVerifiedSource = "agreed" | "witness" | "gateway";
export type PrivateVerifiedProvenance = Exclude<PrivateVerifiedSource, "gateway">;
export type PrivateVerifiedTableObservation = "seeded" | "same" | "grown" | "kept" | "deactivated" | "closed" | "stale" | "ignored"
  | "contradiction";
export type PrivateVerifiedMintObservation = "seeded" | "same" | "replaced" | "evicted" | "ignored";
export type PrivateVerifiedRefusal = "not_covered" | "contradiction";
export type PrivateVerifiedUse = { readonly ok: true; readonly account: PrivateSolanaAccount }
  | { readonly ok: false; readonly reason: PrivateVerifiedRefusal };
export type PrivateVerifiedTableState = "active" | "deactivated" | "closed";
export interface PrivateVerifiedTableView {
  readonly state: PrivateVerifiedTableState;
  readonly provenance: PrivateVerifiedProvenance;
  readonly addressCount: number;
}
export interface PrivateVerifiedMintFacts { readonly tokenProgram: string; readonly decimals: number }
/** Test seams only; the daemon builds `new PrivateVerifiedAccounts()`. */
export interface PrivateVerifiedAccountsOptions {
  readonly now?: () => number;
  readonly maxTables?: number;
  readonly maxMints?: number;
}

const LOOKUP_TABLE_META_SIZE = 56;
const U64_MAX = 18_446_744_073_709_551_615n;
type TableEntry = { state: PrivateVerifiedTableState; provenance: PrivateVerifiedProvenance; addresses: Uint8Array; lastUsedAt: number };
type MintEntry = { facts: PrivateVerifiedMintFacts; lastUsedAt: number };
type ParsedTable = { readonly active: boolean; readonly addresses: Uint8Array };
type Relation = "equal" | "longer" | "shorter" | "divergent";

/** The lookup-table layout without the validator's deactivation refusal; undefined when it is not a lookup table at all. */
function parseTable(account: PrivateSolanaAccount): ParsedTable | undefined {
  if (account.owner !== ADDRESS_LOOKUP_TABLE_PROGRAM || account.executable !== false) return undefined;
  const data = account.data;
  if (!(data instanceof Uint8Array) || data.length < LOOKUP_TABLE_META_SIZE) return undefined;
  const region = data.length - LOOKUP_TABLE_META_SIZE;
  if (region % 32 !== 0 || region / 32 > PRIVATE_VERIFIED_MAX_TABLE_ADDRESSES) return undefined;
  const view = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (view.readUInt32LE(0) !== 1) return undefined;
  return { active: view.readBigUInt64LE(4) === U64_MAX, addresses: data.subarray(LOOKUP_TABLE_META_SIZE) };
}
/** How a fresh address list relates to the cached one. */
function relation(cached: Uint8Array, fresh: Uint8Array): Relation {
  const shared = Math.min(cached.length, fresh.length);
  for (let index = 0; index < shared; index += 1) if (cached[index] !== fresh[index]) return "divergent";
  return fresh.length === cached.length ? "equal" : fresh.length > cached.length ? "longer" : "shorter";
}
function boundedCount(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : fallback;
}

export class PrivateVerifiedAccounts {
  readonly #tables = new Map<string, TableEntry>();
  readonly #mints = new Map<string, MintEntry>();
  readonly #now: () => number;
  readonly #maxTables: number;
  readonly #maxMints: number;

  constructor(options: PrivateVerifiedAccountsOptions = {}) {
    this.#now = options.now ?? Date.now;
    this.#maxTables = boundedCount(options.maxTables, PRIVATE_VERIFIED_MAX_TABLES);
    this.#maxMints = boundedCount(options.maxMints, PRIVATE_VERIFIED_MAX_MINTS);
  }

  /** Records what an agreed or witness read showed for one lookup table (null: the account does not exist). */
  observeTable(key: string, account: PrivateSolanaAccount | null, source: PrivateVerifiedSource): PrivateVerifiedTableObservation {
    if (typeof key !== "string" || key.length === 0 || (source !== "agreed" && source !== "witness")) return "ignored";
    const cached = this.#tables.get(key);
    if (account === null) {
      if (!cached) return "ignored";
      if (cached.state === "closed") return "same";
      // m6: the address list is kept, so a later present read that re-seeds the table is still checked against it.
      this.#setTable(key, { state: "closed", provenance: source, addresses: cached.addresses, lastUsedAt: this.#now() });
      return "closed";
    }
    const parsed = parseTable(account);
    if (!parsed) {
      if (!cached) return "ignored";
      this.#tables.delete(key);
      return "contradiction";
    }
    if (!cached) {
      this.#setTable(key, { state: parsed.active ? "active" : "deactivated", provenance: source, addresses: Uint8Array.from(parsed.addresses),
        lastUsedAt: this.#now() });
      return parsed.active ? "seeded" : "deactivated";
    }
    const related = relation(cached.addresses, parsed.addresses);
    if (related === "divergent") { this.#tables.delete(key); return "contradiction"; }
    if (cached.state === "closed") {
      // m6: a null read is usually a lagging node (a closed table cannot reappear at its address), so a later present agreed or witness
      // read re-seeds the table from that read rather than leaving a tombstone until restart.
      this.#setTable(key, { state: parsed.active ? "active" : "deactivated", provenance: source,
        addresses: related === "longer" ? Uint8Array.from(parsed.addresses) : cached.addresses, lastUsedAt: this.#now() });
      return parsed.active ? "seeded" : "deactivated";
    }
    const addresses = related === "longer" ? Uint8Array.from(parsed.addresses) : cached.addresses;
    if (cached.state === "deactivated") {
      if (parsed.active) return "stale";
      this.#setTable(key, { state: "deactivated", provenance: related === "longer" ? source : cached.provenance, addresses, lastUsedAt: this.#now() });
      return "same";
    }
    if (!parsed.active) {
      this.#setTable(key, { state: "deactivated", provenance: source, addresses, lastUsedAt: this.#now() });
      return "deactivated";
    }
    this.#setTable(key, { state: "active", provenance: related === "longer" ? source : cached.provenance, addresses, lastUsedAt: this.#now() });
    return related === "longer" ? "grown" : related === "shorter" ? "kept" : "same";
  }

  /** Exit cache path: vouches for a gateway-only lookup-table read, or refuses. Never changes the cache. */
  tableFromGateway(key: string, account: PrivateSolanaAccount | null): PrivateVerifiedUse {
    const cached = typeof key === "string" ? this.#tables.get(key) : undefined;
    if (!cached) return refusal("not_covered");
    if (account === null) return refusal("not_covered");
    const parsed = parseTable(account);
    if (!parsed) return refusal("contradiction");
    if (cached.state === "closed") return refusal("contradiction");
    if (cached.state === "deactivated") return refusal(parsed.active ? "contradiction" : "not_covered");
    if (relation(cached.addresses, parsed.addresses) === "divergent") return refusal("contradiction");
    if (!parsed.active) return refusal("not_covered");
    cached.lastUsedAt = this.#now();
    const data = new Uint8Array(LOOKUP_TABLE_META_SIZE + cached.addresses.length);
    data.set(account.data.subarray(0, LOOKUP_TABLE_META_SIZE));
    data.set(cached.addresses, LOOKUP_TABLE_META_SIZE);
    return Object.freeze({ ok: true as const, account: Object.freeze({ owner: ADDRESS_LOOKUP_TABLE_PROGRAM, lamports: account.lamports,
      executable: false, data }) });
  }

  /** Records what an agreed or witness read showed for one mint (null: the account does not exist). */
  observeMint(key: string, account: PrivateSolanaAccount | null, source: PrivateVerifiedSource): PrivateVerifiedMintObservation {
    if (typeof key !== "string" || key.length === 0 || (source !== "agreed" && source !== "witness")) return "ignored";
    const cached = this.#mints.get(key);
    const facts = account === null ? undefined : privateSolanaMintFacts(account);
    if (!facts || !facts.ok) {
      if (!cached) return "ignored";
      this.#mints.delete(key);
      return "evicted";
    }
    const fresh: PrivateVerifiedMintFacts = Object.freeze({ tokenProgram: facts.tokenProgram, decimals: facts.decimals });
    const same = cached !== undefined && sameFacts(cached.facts, fresh);
    this.#setMint(key, { facts: same ? cached.facts : fresh, lastUsedAt: this.#now() });
    return !cached ? "seeded" : same ? "same" : "replaced";
  }

  /** Exit cache path: vouches for a gateway-only mint read whose screened facts equal the cached ones. Never changes the cache. */
  mintFromGateway(key: string, account: PrivateSolanaAccount | null): PrivateVerifiedUse {
    const cached = typeof key === "string" ? this.#mints.get(key) : undefined;
    if (!cached || account === null) return refusal("not_covered");
    const facts = privateSolanaMintFacts(account);
    if (!facts.ok || !sameFacts(cached.facts, facts)) return refusal("contradiction");
    cached.lastUsedAt = this.#now();
    return Object.freeze({ ok: true as const, account });
  }

  /** What the cache holds for one table (no bytes), or undefined. */
  table(key: string): PrivateVerifiedTableView | undefined {
    const cached = this.#tables.get(key);
    return cached ? Object.freeze({ state: cached.state, provenance: cached.provenance, addressCount: cached.addresses.length / 32 }) : undefined;
  }

  /** The cached facts of one mint, or undefined. */
  mint(key: string): PrivateVerifiedMintFacts | undefined { return this.#mints.get(key)?.facts; }

  size(): { readonly tables: number; readonly mints: number } {
    return Object.freeze({ tables: this.#tables.size, mints: this.#mints.size });
  }

  #setTable(key: string, entry: TableEntry): void {
    if (!this.#tables.has(key) && this.#tables.size >= this.#maxTables) this.#evictTable();
    this.#tables.set(key, entry);
  }

  /** Least recently used tombstone first, else the least recently used active table. */
  #evictTable(): void {
    let victim: string | undefined; let victimTombstone = false; let victimAt = Number.POSITIVE_INFINITY;
    for (const [key, entry] of this.#tables) {
      const tombstone = entry.state !== "active";
      if ((tombstone && !victimTombstone) || (tombstone === victimTombstone && entry.lastUsedAt < victimAt)) {
        victim = key; victimTombstone = tombstone; victimAt = entry.lastUsedAt;
      }
    }
    if (victim !== undefined) this.#tables.delete(victim);
  }

  #setMint(key: string, entry: MintEntry): void {
    if (!this.#mints.has(key) && this.#mints.size >= this.#maxMints) {
      let victim: string | undefined; let victimAt = Number.POSITIVE_INFINITY;
      for (const [candidate, cached] of this.#mints) if (cached.lastUsedAt < victimAt) { victim = candidate; victimAt = cached.lastUsedAt; }
      if (victim !== undefined) this.#mints.delete(victim);
    }
    this.#mints.set(key, entry);
  }
}

function refusal(reason: PrivateVerifiedRefusal): PrivateVerifiedUse { return Object.freeze({ ok: false as const, reason }); }
function sameFacts(left: PrivateVerifiedMintFacts, right: PrivateVerifiedMintFacts): boolean {
  return left.tokenProgram === right.tokenProgram && left.decimals === right.decimals;
}
