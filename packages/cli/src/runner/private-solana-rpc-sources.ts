/** Owner decision of 17 Nov 2026: Balchemy provides two independent Solana RPC providers and the runner reads both DIRECTLY. This
 * module is the dual-source reader the daemon's single RPC factory hands to every reader of a Balchemy-provided agent. It never
 * sends anything: read methods and unsigned simulation only, like PrivateSolanaRpc.
 *
 * Policy, by the class the daemon gives each read site (`readClass`):
 * - `entry` (buy preflight, buy resend height, the cap quote): BOTH sources must answer and agree; one unavailable or any
 *   disagreement refuses the step (new entries wait).
 * - `exit` (sell preflight and simulation, a sell's finalized transaction, and the buy's finalized transaction that OPENS a position
 *   and gives it its stop-loss: PRIVATE_POSITION_OPENING_READ_CLASS): when both answer they must agree, otherwise the step
 *   stops and the disagreement is reported; when exactly one answers (the other unavailable, NOT disagreeing) the step proceeds on
 *   that one, but only for a POSITIVE result (`acceptOne`): a finalized transaction that landed without error, a valid blockhash, an
 *   account read, a height, a rent minimum. A negative one (absent, failed, expired) frees units for another sell, so it needs both.
 * - `display` (wallet balance shown to the owner): the first source that answers.
 * Negative proofs (a sell or buy that did NOT land, an expiry, a balance settlement) never merge single reads: they run WHOLE on each
 * source (`readers`, private-position-balance.ts) and hold unless both prove.
 *
 * Agreement per method (`combine`):
 * - account reads (getAccountInfo, getMultipleAccounts): identical owner, executable flag and data bytes at every index (and the
 *   lamports for getAccountInfo, which also serves the cap quote); null on both is agreement; null on one is lag (wait, no warning);
 * - getBlockHeight and getEpochInfo: within PRIVATE_RPC_SOURCE_HEIGHT_TOLERANCE blocks; getBlockHeight answers the higher height by
 *   default (signing freshness wants it) or the lower one (`height: "min"`, the resend check that closes a relay), getEpochInfo the
 *   lower height and the higher slot (an expiry is harder to prove);
 * - isBlockhashValid: the same `valid` on both (a split is lag; the lower context slot is answered);
 * - getMinimumBalanceForRentExemption: equal lamports;
 * - simulateTransaction: each source's raw value is handed to the same evaluator (simulateTransactionEach; the preflight requires
 *   every one to pass, private-solana-swap-preflight.ts), never compared byte for byte;
 * - getTransaction: null on both, or the same canonical facts the fact extractors read (slot, signatures, message, meta err/fee/
 *   balances/token balances/loaded addresses/inner instructions; key order and `stackHeight` ignored); present on one only is lag;
 * - getSignatureStatuses and getTokenAccountsByOwner (negative proofs; both always required): the same entries; the lower context
 *   slot and the lower confirmation status are answered.
 * - getTokenSupply and getTokenLargestAccounts (K1 entry filter top_holders_pct, `entry` class only): the same supply and decimals,
 *   and the same accounts with the same amounts in the same order; any difference is lag (a fresh launch trades between two slots),
 *   which holds the entry without the agent-wide disagreement report. Different decimals are a disagreement (they never change).
 * A disagreement is re-read once after PRIVATE_RPC_SOURCE_RECHECK_MS before it is raised (`sources_disagree`, reported through
 * `onDisagree`). Phase 1 audit M2: a lag answer (one source null or a different valid/blockhash, the other present) is re-read once
 * the same way before it refuses (`transport_unavailable`); the lag and the disagreement share that one re-read. One exception after
 * the re-read: an EXIT-class finalized getTransaction that opts in (`acceptLagPositive`, the position-opening read only; never the sell
 * settlement) where one source shows the transaction landed with err null and the other answers null is accepted after PRIVATE_RPC_LAG_ACCEPT_PASSES consecutive such passes (spaced, same source, same facts; counted per agent by
 * `lagPositives`, PrivateRpcLagPositives, because the daemon builds a new reader per read) and reported (closed reason
 * rpc_source_lag_accepted, no URL). A negative (failed, absent) is never accepted this way, nor any other method.
 * URLs, tokens and headers never appear in an error or a report: only the closed codes and the provider names.
 *
 * A4a (PLAN-A4A §1 with amendments D1, D5, F1, F2, F5, F7): a reader whose sources are labelled source a `gateway` (Balchemy's RPC
 * gateway: availability only, never proof of integrity) and source b `witness` (public Solana nodes asked from this computer) keeps
 * every rule above for `entry` and changes `exit` (#readTrusted); unlabelled (`provider`) sources keep the rules above unchanged.
 * - An exit proceeds on the witness alone for a positive result, never on the gateway alone, except isBlockhashValid (valid) and
 *   getLatestBlockhash (liveness: the witness simulation runs without replaceRecentBlockhash, so a pass already proves the blockhash)
 *   and, only for a reader built for an identical resend or a local relay close (`resend`, F2), getBlockHeight. F1: the preflight's
 *   getBlockHeight is the witness's, or both within PRIVATE_RPC_SOURCE_HEIGHT_TOLERANCE.
 * - D5 (owner decision, PRIVATE_EXIT_WITNESS_DECIDES): when both answer an exit read and do not agree after the one re-read, the
 *   witness decides exactly as if it had answered alone, and a disagreement is reported (onDisagree). A witness answer an exit would
 *   not accept alone (a negative, a lag) stays held: the gateway can never make it proceed.
 * - D1: simulateTransactionEach of an exit needs the witness's simulation; it comes first (the preflight authorises on index 0) and a
 *   gateway-only simulation refuses.
 * - F7: the mint and lookup-table read of the swap preflight (accountsWithSource) names who answered; only an exit-class read with
 *   the daemon's verified cache (`verifiedAccounts`) may answer from the gateway alone, and the preflight then lets the cache vouch
 *   for it. The plain getMultipleAccounts never does.
 * - Lag acceptance counts only a positive whose present side is the witness.
 * - F2 and F5: negative and recovery proofs run through proofRuns: whole on the gateway and whole on ONE pinned witness host (retried
 *   whole on the next host when it could not read), each proof naming the methods it reads so a host that serves them qualifies (M3).
 *   Buy-direction proofs always need both, run one after the other (fresh review C2: the witness run falls through to the next pinned
 *   host when it read fully but concluded nothing). Owner decision of 23 Nov 2026 on the fresh review's C1: a proof whose only effect is
 *   to free a buy's wallet lock (`release`) is decided like a sell under D5; the buy's spend reservation still needs both. Final review M2 (D5 extended to the whole sell): a sell-direction
 *   proof runs both at once and is decided by the witness run alone; the gateway's run only reports a contradiction (onDisagree), and is
 *   waited for at most PRIVATE_EXIT_GATEWAY_GRACE_MS after the witness run (a late gateway run counts as "could not read" and reads no
 *   further). With D5 off a sell keeps the F2 rule (the witness alone only while the gateway could not read).
 * - Final review M2: a reader built for a SELL's settlement (`sellSettlement`, settlementRpc of a sell) takes the witness's finalized
 *   getTransaction as it is under D5: landed, failed or absent. An absent sell frees nothing at those call sites (it only routes the
 *   sell into its own whole proof); a failed one returns its units, as with v1 sources. Every other exit reader (the position-opening
 *   read of a buy, a relay close) keeps the landed-only rule.
 * - Final review M1: an exit read returns once the witness has an answer the exit accepts, after waiting at most
 *   PRIVATE_EXIT_GATEWAY_GRACE_MS for the gateway (a later gateway answer is treated as "could not read"; its own timeout, which the
 *   routing keeps at PRIVATE_EXIT_GATEWAY_TIMEOUT_MS for exit readers, still reports it). So a slow gateway never stalls a sell.
 *   Re-check N3: the grace expiry itself is reported as a gateway `timeout` (onFailure), so the grant holder's cooldown starts and
 *   later exits stop paying the grace; entries never report it.
 * - Re-check N1: a sell proof's witness run that read fully but concluded nothing (behind, or a history too short for its witness) is
 *   repeated whole on the next pinned host; the first concluding run decides, else the first result.
 * - A `display` reader with these sources is refused (`request_invalid`): the display lane reads the witness only.
 *
 * Data phase 0a (PLAN-VERI-FAZ0 §3.2): getMultipleAccountsEach (entry-class readers only; any other class is `request_invalid`) hands
 * back each source's own answer, `{ id, trust, contextSlot, accounts }` in source order, for the token-fact parsers to read per source
 * (private-token-facts.ts). It never compares them, never re-reads, never reports a disagreement (onDisagree: a hot bonding curve differs
 * between two slots, P7) and never touches the verified cache (authorities change, P9). Both sources must answer, with v1 providers as
 * with the gateway and the witness; one that is down or fails refuses (`transport_unavailable`): no entry reads one source alone.
 * Audit F3: its failures never reach onFailure (no cooldown, no grant refresh), so one hostile mint cannot take a source away from the
 * agent's other reads; the facts are only unknown. */
import { PrivateSolanaRpcError, type PrivateSolanaAccount, type PrivateSolanaRpc, type PrivateSolanaRpcErrorCode, type SolanaCommitment } from "./private-solana-rpc.js";
import type { PrivateVerifiedAccounts, PrivateVerifiedSource } from "./private-solana-verified-accounts.js";
import { isSolanaAddress } from "./solana-base58.js";

/** Every read method of PrivateSolanaRpc (structural: PrivateSolanaRpc itself has private fields). */
export type PrivateSolanaReader = Pick<PrivateSolanaRpc, "getAccountInfo" | "getMultipleAccounts" | "getLatestBlockhash" | "isBlockhashValid"
  | "getBlockHeight" | "getMinimumBalanceForRentExemption" | "getEpochInfo" | "getSignatureStatuses" | "getTokenAccountsByOwner"
  | "simulateTransaction" | "getTransaction" | "getTokenSupply" | "getTokenLargestAccounts">;
/** Data phase 0a: the account read with its context slot (PrivateSolanaRpc and the witness readers serve it; kept out of
 * PrivateSolanaReader, so no proof or reader that does not read entry facts has to). */
export type PrivateSolanaContextReader = Pick<PrivateSolanaRpc, "getMultipleAccountsWithContext">;
/** Data phase 0a: one source's own getMultipleAccounts answer (getMultipleAccountsEach). `owner` is the owner's single endpoint
 * (private-rpc-routing.ts entryFactsReader); `contextSlot` is absent only for a source that cannot report it. */
export interface PrivateRpcSourceAccounts {
  readonly id: PrivateRpcSourceId;
  readonly trust: PrivateRpcSourceTrust | "owner";
  readonly contextSlot?: bigint;
  readonly accounts: readonly (PrivateSolanaAccount | null)[];
}
export type PrivateRpcReadClass = "entry" | "exit" | "display";
/** Main-session fund-safety decision (18 Nov 2026): the finalized buy transaction that opens a position is an exit-class POSITIVE
 * read. Requiring both sources would leave a filled buy without its stop-loss while one provider is down; a false single-source
 * "landed" is harmless (the later sell simulation fails without the tokens). One source showing it landed with err null opens the
 * position; two that disagree open nothing (rpc_sources_disagree); a lone "not found" concludes nothing (wait). Audit M2: one source
 * showing it landed with err null while the other keeps answering null opens it after PRIVATE_RPC_LAG_ACCEPT_PASSES consecutive
 * passes (rpc_source_lag_accepted; the read opts in with `acceptLagPositive`), so a lagging provider cannot keep a filled buy without
 * its stop-loss. A sell's settlement never does: it stays held until both agree or the other is unreachable. */
export const PRIVATE_POSITION_OPENING_READ_CLASS: PrivateRpcReadClass = "exit";
export type PrivateRpcSourceId = "a" | "b";
/** A4a: `provider` (absent; v1, two Balchemy-held providers, symmetric), or source a `gateway` with source b `witness`. */
export type PrivateRpcSourceTrust = "provider" | "gateway" | "witness";
/** A4a F2: the direction of the attempt a negative proof is about (keyed at each call site, never inside the proof). `release` (owner
 * decision of 23 Nov 2026 on the fresh review's C1, "Tanık satış kilidini açsın"): a proof about a BUY whose only effect is to free that
 * buy's wallet lock, the sell hold (a release, a relay close or an owner close-out; never its spend reservation, a spend-ledger unit or an
 * entry). Under D5 on an exit-class gateway+witness reader it is decided like a sell, by the witness run (the gateway run only reported);
 * otherwise it is a buy (both runs). */
export type PrivateProofDirection = "buy" | "sell" | "release";
/** A4a owner decision D5 (23 Nov 2026): for EXITS of a gateway+witness reader, when the witness answers, its answer decides as if it
 * had answered alone and a gateway disagreement is only reported (onDisagree). Entries still need both to agree. False restores the
 * plan's rule (both must agree whenever both answer), under which the gateway could veto an exit. */
export const PRIVATE_EXIT_WITNESS_DECIDES = true;
/** Final review M1: how long an exit read (and a sell proof) waits for the gateway once the witness has an answer the exit accepts. */
export const PRIVATE_EXIT_GATEWAY_GRACE_MS = 1_000;
/** Final review M1: the request timeout of an exit-class gateway reader (private-rpc-routing.ts), well inside the blockhash window. */
export const PRIVATE_EXIT_GATEWAY_TIMEOUT_MS = 3_500;
/** A4a M3: a read method a negative proof run names (PrivateSolanaWitnessRpc.pinnedReaders qualifies a host by them). */
export type PrivateProofMethod = keyof PrivateSolanaReader;
/** The verified lookup-table and mint cache as the swap preflight uses it (private-solana-verified-accounts.ts). */
export type PrivateVerifiedAccountsCache = Pick<PrivateVerifiedAccounts, "observeTable" | "tableFromGateway" | "observeMint" | "mintFromGateway">;
/** Two answering sources' block heights may be this many blocks apart and still agree (about 12 s; the signing slack). */
export const PRIVATE_RPC_SOURCE_HEIGHT_TOLERANCE = 30n;
export const PRIVATE_RPC_SOURCE_RECHECK_MS = 500;
/** Audit M2: consecutive lag passes (one source landed with err null, the other null, after the re-read) before an exit-class finalized
 * positive is accepted on the source that shows it, and the least time between two counted passes (several readers may ask for the
 * same signature within one settlement pass; those count once). */
export const PRIVATE_RPC_LAG_ACCEPT_PASSES = 3;
export const PRIVATE_RPC_LAG_ACCEPT_SPACING_MS = 2_000;
const LAG_ACCEPT_MAX_KEYS = 64;
/** The per-agent memory of lag passes (structural, so a test can count across reader instances). */
export interface PrivateRpcLagTracker {
  /** One lag pass for `key` (a transaction signature) whose present side is `witness` (source id and canonical facts). True when this
   * pass is the PRIVATE_RPC_LAG_ACCEPT_PASSES-th consecutive one: the positive is accepted (the entry is cleared and reported). */
  observe(key: string, witness: string): boolean;
  /** Any other outcome for `key` (agreement, both null, a disagreement, a failed source, a negative): the count restarts. */
  clear(key: string): void;
}
/** Audit M2: the daemon's per-agent lag-pass memory (private-balchemy-rpc.ts holds one per agent). In memory only, bounded; a restart
 * starts every count again (it waits longer, never less). A different witness (another source or other facts) restarts the count. */
export class PrivateRpcLagPositives implements PrivateRpcLagTracker {
  readonly #entries = new Map<string, { witness: string; count: number; lastAt: number }>();
  readonly #now: () => number;
  readonly #onAccepted: (() => void) | undefined;
  constructor(options: { now?: () => number; onAccepted?: () => void } = {}) {
    this.#now = options.now ?? Date.now; this.#onAccepted = options.onAccepted;
  }
  observe(key: string, witness: string): boolean {
    const now = this.#now(); const prior = this.#entries.get(key);
    const entry = !prior || prior.witness !== witness ? { witness, count: 1, lastAt: now }
      : now - prior.lastAt >= PRIVATE_RPC_LAG_ACCEPT_SPACING_MS ? { witness, count: prior.count + 1, lastAt: now } : prior;
    this.#entries.delete(key); this.#entries.set(key, entry);
    while (this.#entries.size > LAG_ACCEPT_MAX_KEYS) { const oldest = this.#entries.keys().next().value; if (oldest === undefined) break; this.#entries.delete(oldest); }
    if (entry.count < PRIVATE_RPC_LAG_ACCEPT_PASSES) return false;
    this.#entries.delete(key);
    try { this.#onAccepted?.(); } catch { /* Reporting never changes the read. */ }
    return true;
  }
  clear(key: string): void { this.#entries.delete(key); }
}
export interface PrivateDualSolanaSource {
  readonly id: PrivateRpcSourceId;
  readonly provider: string;
  readonly rpc: PrivateSolanaReader;
  /** False while this source is known down (a recent failure inside its cooldown, an expired credential): it is not queried. */
  available(): boolean;
  /** A4a: absent is `provider`. */
  readonly trust?: PrivateRpcSourceTrust;
  /** A4a F5 (witness only): one reader per eligible host, none failing over (PrivateSolanaWitnessRpc.pinnedReaders). Each proof run is
   * answered by ONE of them and retried whole on the next when it could not read. `methods` (M3): what the proof reads, so a host
   * qualifies when it serves those (absent: every proof method). Absent: the source's own reader. */
  proofReaders?(methods?: readonly PrivateProofMethod[]): readonly PrivateSolanaReader[];
}
export interface PrivateDualSolanaRpcOptions {
  readonly sources: readonly [PrivateDualSolanaSource, PrivateDualSolanaSource];
  readonly readClass: PrivateRpcReadClass;
  readonly height?: "max" | "min";
  /** A source read failed (closed code only); the daemon marks the source down or refreshes the grant on `unauthorized`. */
  onFailure?(source: PrivateRpcSourceId, code: PrivateSolanaRpcErrorCode): void;
  /** Two answering sources disagreed twice (closed reason rpc_sources_disagree; never a value or a URL). */
  onDisagree?(readClass: PrivateRpcReadClass): void;
  /** Audit M2: the agent's lag-pass memory; without it a lag answer is never accepted (it refuses, as for every other method). */
  lagPositives?: PrivateRpcLagTracker;
  recheckMs?: number;
  /** A4a F2 (gateway+witness, `exit` only): this reader decides only an identical resend or a local relay close, so its
   * getBlockHeight may come from the gateway alone (a wrong height can only stop or continue resending the same signed bytes). */
  readonly resend?: boolean;
  /** A4a F7 (gateway+witness only): the daemon's verified cache, for the swap preflight. This reader never reads or writes it; its
   * presence lets an exit's accountsWithSource answer from the gateway alone for the cache to vouch for. */
  readonly verifiedAccounts?: PrivateVerifiedAccountsCache;
  /** Test seam only: D5 for this reader (default PRIVATE_EXIT_WITNESS_DECIDES). */
  readonly witnessDecides?: boolean;
  /** Final review M2 (gateway+witness, `exit` only): this reader settles a SELL attempt; under D5 its finalized getTransaction takes the
   * witness's answer as it is (landed, failed or absent). */
  readonly sellSettlement?: boolean;
  /** Test seam only: PRIVATE_EXIT_GATEWAY_GRACE_MS for this reader. */
  readonly gatewayGraceMs?: number;
}
/** The options of one negative-proof run pair (proofRuns). */
export interface PrivateProofRunOptions<R> {
  /** A4a M3: the methods the run reads (absent: every proof method). */
  readonly methods?: readonly PrivateProofMethod[];
  /** Final review M2: a sell decided by the witness run reports (onDisagree) when the gateway's run read fully and this is true. */
  contradicts?(gateway: R, witness: R): boolean;
  /** Re-check N1 (and, fresh review C2, a buy's witness run too): a witness run that read fully but concluded nothing (behind, or its
   * history too short). The run is then repeated whole on the next pinned host; the first run that concludes is returned, else the
   * first such run. A buy still needs both runs to prove. */
  inconclusive?(result: R): boolean;
}

const LAG = Symbol("lag");
const DISAGREE = Symbol("disagree");
type Combined<T> = T | typeof LAG | typeof DISAGREE;
type Answer<T> = { ok: true; value: T } | { ok: false; code: PrivateSolanaRpcErrorCode };
/** Audit M2: how a lasting lag of one read may count toward acceptance (getTransaction only): the present side as a witness, or
 * undefined when it is not a positive. */
type LagPositive<T> = { key: string; accept(x: T, y: T): { witness: string; value: T; from: PrivateRpcSourceId } | undefined };
type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
/** Final review M1: resolves `late` after `ms` unless cancelled first. An awaited timer, never unref'd (an unref'd one could let the
 * process exit with the read pending). */
function graceTimer<L>(ms: number, late: L): { readonly done: Promise<L>; cancel(): void } {
  let id: ReturnType<typeof setTimeout> | undefined;
  const done = new Promise<L>((resolve) => { id = setTimeout(() => resolve(late), ms); });
  return { done, cancel: () => { if (id !== undefined) clearTimeout(id); } };
}
function fail(code: PrivateSolanaRpcErrorCode): never { throw new PrivateSolanaRpcError(code); }
function sameBytes(left: Uint8Array, right: Uint8Array): boolean { return Buffer.from(left).equals(Buffer.from(right)); }
function accountsAgree(left: PrivateSolanaAccount | null, right: PrivateSolanaAccount | null, lamports: boolean): Combined<true> {
  if (left === null && right === null) return true;
  if (left === null || right === null) return LAG;
  return left.owner === right.owner && left.executable === right.executable && sameBytes(left.data, right.data)
    && (!lamports || left.lamports === right.lamports) ? true : DISAGREE;
}
/** Sorted-key JSON of a value, without `stackHeight` (an optional field providers serve differently). Never displayed. */
export function privateCanonicalJson(value: unknown): string {
  const walk = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(walk);
    if (!isRecord(item)) return item;
    return Object.fromEntries(Object.keys(item).filter((key) => key !== "stackHeight").sort().map((key) => [key, walk(item[key])]));
  };
  return JSON.stringify(walk(value));
}
/** The facts of a finalized transaction the fact extractors read (private-position-facts.ts), canonical. */
export function privateTransactionFacts(value: Record<string, unknown>): string {
  const transaction = isRecord(value.transaction) ? value.transaction : {};
  const message = isRecord(transaction.message) ? transaction.message : {};
  const meta = isRecord(value.meta) ? value.meta : {};
  const pick = (record: Record<string, unknown>, keys: readonly string[]) => Object.fromEntries(keys.filter((key) => key in record).map((key) => [key, record[key]]));
  return privateCanonicalJson({ slot: value.slot, signatures: transaction.signatures,
    message: pick(message, ["accountKeys", "addressTableLookups", "header", "instructions", "recentBlockhash"]),
    meta: pick(meta, ["err", "fee", "preBalances", "postBalances", "preTokenBalances", "postTokenBalances", "loadedAddresses", "innerInstructions"]) });
}
/** A finalized transaction that landed without error: the only getTransaction result an exit accepts from one source. */
export function privateTransactionLanded(value: unknown): boolean {
  return isRecord(value) && isRecord(value.transaction) && isRecord(value.meta) && "err" in value.meta && value.meta.err === null;
}
const STATUS_RANK = { processed: 0, confirmed: 1, finalized: 2 } as const;
type Status = { slot: bigint; failed: boolean; confirmationStatus: "processed" | "confirmed" | "finalized" | null };
function lowerStatus(left: Status["confirmationStatus"], right: Status["confirmationStatus"]): Status["confirmationStatus"] {
  if (left === null || right === null) return null;
  return STATUS_RANK[left] <= STATUS_RANK[right] ? left : right;
}
const min = (left: bigint, right: bigint): bigint => (left < right ? left : right);
const max = (left: bigint, right: bigint): bigint => (left > right ? left : right);
const apart = (left: bigint, right: bigint): bigint => (left > right ? left - right : right - left);
type Accounts = Awaited<ReturnType<PrivateSolanaReader["getMultipleAccounts"]>>;
function multipleAgree(x: Accounts, y: Accounts): Combined<Accounts> {
  if (x.length !== y.length) return DISAGREE;
  const each = x.map((item, index) => accountsAgree(item, y[index] ?? null, false));
  return each.includes(DISAGREE) ? DISAGREE : each.includes(LAG) ? LAG : x;
}

export class PrivateDualSolanaRpc implements PrivateSolanaReader {
  readonly #options: PrivateDualSolanaRpcOptions;
  /** A4a: source a is the gateway and source b the witness. */
  readonly #trusted: boolean;
  constructor(options: PrivateDualSolanaRpcOptions) {
    if (!isRecord(options) || !Array.isArray(options.sources) || options.sources.length !== 2 || options.sources[0].id !== "a"
      || options.sources[1].id !== "b" || !["entry", "exit", "display"].includes(options.readClass)
      || (options.height !== undefined && options.height !== "max" && options.height !== "min")) fail("request_invalid");
    const trust = (source: PrivateDualSolanaSource): unknown => source.trust ?? "provider";
    const [a, b] = [trust(options.sources[0]), trust(options.sources[1])];
    const trusted = a === "gateway" && b === "witness";
    if (!(trusted || (a === "provider" && b === "provider")) || (trusted && options.readClass === "display")
      || (options.resend !== undefined && (options.resend !== true || !trusted || options.readClass !== "exit"))
      || (options.verifiedAccounts !== undefined && !trusted)
      || (options.witnessDecides !== undefined && typeof options.witnessDecides !== "boolean")
      || (options.sellSettlement !== undefined && (options.sellSettlement !== true || !trusted || options.readClass !== "exit"))
      || (options.gatewayGraceMs !== undefined && (typeof options.gatewayGraceMs !== "number" || !Number.isFinite(options.gatewayGraceMs)
        || options.gatewayGraceMs < 0))) fail("request_invalid");
    this.#options = options;
    this.#trusted = trusted;
  }
  get readClass(): PrivateRpcReadClass { return this.#options.readClass; }
  /** Display-safe identity: the two provider names (v2: the gateway), never a host, path or key. */
  get host(): string { return this.#trusted ? "balchemy:gateway" : `balchemy:${this.#options.sources[0].provider}:${this.#options.sources[1].provider}`; }
  /** A4a: true for a gateway+witness reader. */
  get gatewayMode(): boolean { return this.#trusted; }
  /** A4a D5: an exit of a gateway+witness reader decides on the witness (the preflight then reports, never refuses, a gateway split). */
  get witnessDecides(): boolean {
    return this.#trusted && this.#options.readClass === "exit" && (this.#options.witnessDecides ?? PRIVATE_EXIT_WITNESS_DECIDES);
  }
  /** A4a F7: the daemon's verified cache (gateway+witness readers only). */
  get verifiedAccounts(): PrivateVerifiedAccountsCache | undefined { return this.#trusted ? this.#options.verifiedAccounts : undefined; }
  /** Each source on its own, for proofs that must hold whole on BOTH (private-position-balance.ts). A source that is known down
   * answers `transport_unavailable` at once. */
  get readers(): readonly [PrivateSolanaReader, PrivateSolanaReader] {
    return [this.#single(this.#options.sources[0]), this.#single(this.#options.sources[1])];
  }
  /** A whole-proof run on each source contradicted the other (private-position-balance.ts): reported like a read disagreement. */
  disagree(): void { try { this.#options.onDisagree?.(this.#options.readClass); } catch { /* Reporting never changes the refusal. */ } }

  getAccountInfo(...args: Parameters<PrivateSolanaReader["getAccountInfo"]>): ReturnType<PrivateSolanaReader["getAccountInfo"]> {
    return this.#read((rpc, signal) => rpc.getAccountInfo(args[0], args[1], signal), (x, y) => {
      const agreed = accountsAgree(x, y, true); return agreed === true ? x : agreed;
    }, (value) => value !== null, args[2]);
  }
  getMultipleAccounts(...args: Parameters<PrivateSolanaReader["getMultipleAccounts"]>): ReturnType<PrivateSolanaReader["getMultipleAccounts"]> {
    return this.#read((rpc, signal) => rpc.getMultipleAccounts(args[0], args[1], signal), multipleAgree, () => true, args[2]);
  }
  /** A4a F7: the swap preflight's mint and lookup-table read (gateway+witness readers only) with who answered it: `agreed`, `witness`
   * (alone, or deciding under D5), or `gateway` (alone; only an exit-class reader that carries the verified cache, for the preflight to
   * let the cache vouch for). Never cached here. */
  async accountsWithSource(...args: Parameters<PrivateSolanaReader["getMultipleAccounts"]>): Promise<{ readonly accounts: Accounts; readonly source: PrivateVerifiedSource }> {
    if (!this.#trusted) fail("request_invalid");
    const cached = this.#options.readClass === "exit" && this.#options.verifiedAccounts !== undefined;
    const read = await this.#readTrusted((rpc, signal) => rpc.getMultipleAccounts(args[0], args[1], signal), multipleAgree, () => true, args[2],
      undefined, cached);
    return Object.freeze({ accounts: read.value, source: read.from });
  }
  /** Data phase 0a (PLAN-VERI-FAZ0 §3.2, see the header): each source's own answer, never combined. `entry` readers only. Audit F3: its
   * failures are never reported (onFailure): the addresses come from a signal's mint, and a hostile token (a huge or malformed account,
   * a slow read) must not cool a source down for the whole agent, exits included. A failed read only leaves the facts unknown (the buy
   * holds); a source already known down is still not queried. */
  async getMultipleAccountsEach(addresses: readonly string[], options: { commitment?: SolanaCommitment } = {},
    signal?: AbortSignal): Promise<readonly PrivateRpcSourceAccounts[]> {
    if (this.#options.readClass !== "entry" || !Array.isArray(addresses) || addresses.length < 1 || addresses.length > 100
      || !addresses.every(isSolanaAddress)) fail("request_invalid");
    type Own = { contextSlot?: bigint; accounts: readonly (PrivateSolanaAccount | null)[] };
    const answers = await this.#ask(async (rpc, read): Promise<Own> => {
      // PrivateSolanaRpc and the witness readers carry the context read; a reader without it answers without a slot.
      const withContext = rpc as PrivateSolanaReader & Partial<PrivateSolanaContextReader>;
      const answer: Own = typeof withContext.getMultipleAccountsWithContext === "function"
        ? await withContext.getMultipleAccountsWithContext(addresses, options, read)
        : { accounts: await rpc.getMultipleAccounts(addresses, options, read) };
      if (!Array.isArray(answer.accounts) || answer.accounts.length !== addresses.length
        || (answer.contextSlot !== undefined && typeof answer.contextSlot !== "bigint")) fail("invalid_response");
      return answer;
    }, signal, undefined, false);
    const [a, b] = answers;
    if (!a.ok || !b.ok) return this.#none(answers, signal);
    return Object.freeze([a.value, b.value].map((value, index): PrivateRpcSourceAccounts => {
      const source = this.#options.sources[index]!;
      return Object.freeze({ id: source.id, trust: source.trust ?? "provider", ...(value.contextSlot === undefined ? {} : { contextSlot: value.contextSlot }),
        accounts: Object.freeze([...value.accounts]) });
    }));
  }
  /** Liveness: an exit may take it from the gateway alone (A4a). */
  getLatestBlockhash(...args: Parameters<PrivateSolanaReader["getLatestBlockhash"]>): ReturnType<PrivateSolanaReader["getLatestBlockhash"]> {
    return this.#read((rpc, signal) => rpc.getLatestBlockhash(args[0], signal), (x, y) => (x.blockhash === y.blockhash
      && x.lastValidBlockHeight === y.lastValidBlockHeight ? x : LAG), () => true, args[1], undefined, true);
  }
  /** Liveness: an exit may take a valid blockhash from the gateway alone (A4a F1: the witness simulation already proves it). */
  isBlockhashValid(...args: Parameters<PrivateSolanaReader["isBlockhashValid"]>): ReturnType<PrivateSolanaReader["isBlockhashValid"]> {
    return this.#read((rpc, signal) => rpc.isBlockhashValid(args[0], args[1], signal), (x, y) => (x.valid === y.valid
      ? Object.freeze({ valid: x.valid, contextSlot: min(x.contextSlot, y.contextSlot) }) : LAG), (value) => value.valid === true, args[2],
    undefined, true);
  }
  /** A4a F1: an exit's height comes from the witness, or from both within the tolerance; from the gateway alone only for a `resend`
   * reader (F2). */
  getBlockHeight(...args: Parameters<PrivateSolanaReader["getBlockHeight"]>): ReturnType<PrivateSolanaReader["getBlockHeight"]> {
    const pick = this.#options.height === "min" ? min : max;
    return this.#read((rpc, signal) => rpc.getBlockHeight(args[0], signal), (x, y) => (apart(x, y) <= PRIVATE_RPC_SOURCE_HEIGHT_TOLERANCE
      ? pick(x, y) : DISAGREE), () => true, args[1], undefined, this.#options.resend === true);
  }
  getMinimumBalanceForRentExemption(...args: Parameters<PrivateSolanaReader["getMinimumBalanceForRentExemption"]>): ReturnType<PrivateSolanaReader["getMinimumBalanceForRentExemption"]> {
    return this.#read((rpc, signal) => rpc.getMinimumBalanceForRentExemption(args[0], args[1], signal), (x, y) => (x === y ? x : DISAGREE),
      () => true, args[2]);
  }
  /** Negative-proof read: both sources always. */
  getEpochInfo(...args: Parameters<PrivateSolanaReader["getEpochInfo"]>): ReturnType<PrivateSolanaReader["getEpochInfo"]> {
    return this.#read((rpc, signal) => rpc.getEpochInfo(args[0], signal), (x, y) => (apart(x.blockHeight, y.blockHeight) <= PRIVATE_RPC_SOURCE_HEIGHT_TOLERANCE
      ? Object.freeze({ absoluteSlot: max(x.absoluteSlot, y.absoluteSlot), blockHeight: min(x.blockHeight, y.blockHeight) }) : DISAGREE),
    () => false, args[1]);
  }
  /** Negative-proof read: both sources always. */
  getSignatureStatuses(...args: Parameters<PrivateSolanaReader["getSignatureStatuses"]>): ReturnType<PrivateSolanaReader["getSignatureStatuses"]> {
    return this.#read((rpc, signal) => rpc.getSignatureStatuses(args[0], args[1], signal), (x, y) => {
      if (x.statuses.length !== y.statuses.length) return DISAGREE;
      let lag = false; let disagree = false;
      const statuses = x.statuses.map((left, index) => {
        const right = y.statuses[index] ?? null;
        if (left === null && right === null) return null;
        if (left === null || right === null) { lag = true; return null; }
        if (left.slot !== right.slot || left.failed !== right.failed) { disagree = true; return null; }
        return Object.freeze({ slot: left.slot, failed: left.failed, confirmationStatus: lowerStatus(left.confirmationStatus, right.confirmationStatus) });
      });
      return disagree ? DISAGREE : lag ? LAG : Object.freeze({ contextSlot: min(x.contextSlot, y.contextSlot), statuses: Object.freeze(statuses) });
    }, () => false, args[2]);
  }
  /** Negative-proof read: both sources always. */
  getTokenAccountsByOwner(...args: Parameters<PrivateSolanaReader["getTokenAccountsByOwner"]>): ReturnType<PrivateSolanaReader["getTokenAccountsByOwner"]> {
    return this.#read((rpc, signal) => rpc.getTokenAccountsByOwner(args[0], args[1], args[2], signal), (x, y) => {
      if (x.accounts.length !== y.accounts.length) return LAG;
      const right = new Map(y.accounts.map((item) => [item.address, item.data]));
      return x.accounts.every((item) => { const other = right.get(item.address); return other !== undefined && sameBytes(item.data, other); })
        ? Object.freeze({ contextSlot: min(x.contextSlot, y.contextSlot), accounts: x.accounts }) : LAG;
    }, () => false, args[3]);
  }
  /** K1 entry facts: both sources must answer the same supply (a difference is lag; decimals never change). */
  getTokenSupply(...args: Parameters<PrivateSolanaReader["getTokenSupply"]>): ReturnType<PrivateSolanaReader["getTokenSupply"]> {
    return this.#read((rpc, signal) => rpc.getTokenSupply(args[0], args[1], signal), (x, y) => (x.decimals !== y.decimals ? DISAGREE
      : x.amount === y.amount ? Object.freeze({ contextSlot: min(x.contextSlot, y.contextSlot), amount: x.amount, decimals: x.decimals }) : LAG),
    () => false, args[2]);
  }
  /** K1 entry facts: both sources must answer the same largest accounts and amounts in the same order (a difference is lag). */
  getTokenLargestAccounts(...args: Parameters<PrivateSolanaReader["getTokenLargestAccounts"]>): ReturnType<PrivateSolanaReader["getTokenLargestAccounts"]> {
    return this.#read((rpc, signal) => rpc.getTokenLargestAccounts(args[0], args[1], signal), (x, y) => (x.accounts.length === y.accounts.length
      && x.accounts.every((item, index) => item.address === y.accounts[index]?.address && item.amount === y.accounts[index]?.amount)
      ? Object.freeze({ contextSlot: min(x.contextSlot, y.contextSlot), accounts: x.accounts }) : LAG), () => false, args[2]);
  }
  /** The first source's raw value under the same availability rules; the preflight uses simulateTransactionEach instead. */
  async simulateTransaction(...args: Parameters<PrivateSolanaReader["simulateTransaction"]>): ReturnType<PrivateSolanaReader["simulateTransaction"]> {
    const each = await this.simulateTransactionEach(...args);
    return each[0]!;
  }
  /** Each available source's raw simulation value, for the SAME evaluator: both for `entry`; one or both for `exit`; the first for
   * `display`. Never compared byte for byte (slots, logs and compute units differ legitimately). A gateway+witness reader puts the
   * witness's simulation first. */
  async simulateTransactionEach(...args: Parameters<PrivateSolanaReader["simulateTransaction"]>): Promise<Record<string, unknown>[]> {
    const [wire, accounts, signal] = args;
    const answers = await this.#ask((rpc, read) => rpc.simulateTransaction(wire, accounts, read), signal,
      this.#trusted && this.#options.readClass === "exit" ? (witness) => witness.ok : undefined);
    if (this.#trusted) {
      const [gateway, witness] = answers;
      // Final review m4: the witness's simulation first for an entry too (the authorization evaluates index 0; both must pass).
      if (this.#options.readClass === "entry") return gateway.ok && witness.ok ? [witness.value, gateway.value] : this.#none(answers, signal);
      // A4a D1: an exit needs the witness's simulation, first (the preflight authorises on index 0); the gateway's, when it answered,
      // follows so a split verdict is seen (refused, or under D5 only reported).
      if (!witness.ok) return this.#none(answers, signal);
      return gateway.ok ? [witness.value, gateway.value] : [witness.value];
    }
    const values = answers.filter((item): item is { ok: true; value: Record<string, unknown> } => item.ok).map((item) => item.value);
    if (this.#options.readClass === "display") return values.length > 0 ? [values[0]!] : this.#none(answers, signal);
    if (values.length === 2) return values;
    if (values.length === 1 && this.#options.readClass === "exit") return values;
    return this.#none(answers, signal);
  }
  getTransaction(...args: Parameters<PrivateSolanaReader["getTransaction"]>): ReturnType<PrivateSolanaReader["getTransaction"]> {
    // Audit M2: only an exit-class FINALIZED read that opts in (`acceptLagPositive`: the position-opening read only, main-session
    // decision of 18 Nov 2026) may accept a lasting lag, and only for a landed transaction (never a negative). The sell settlement
    // never opts in: a false "sold" would close a position that still holds tokens, while waiting is harmless.
    const finalized = (args[1]?.commitment ?? "finalized") === "finalized";
    const lag: LagPositive<Record<string, unknown> | null> | undefined = finalized && args[1]?.acceptLagPositive === true
      && this.#options.readClass === "exit" ? { key: args[0],
      accept: (x, y) => {
        const present: Record<string, unknown> | null = x !== null && y === null ? x : x === null && y !== null ? y : null;
        const id: PrivateRpcSourceId = x !== null ? "a" : "b";
        return present !== null && privateTransactionLanded(present) ? { witness: `${id}:${privateTransactionFacts(present)}`, value: present, from: id }
          : undefined;
      } } : undefined;
    const commitment = args[1]?.commitment;
    // Final review M2: a sell's settlement under D5 takes the witness's answer as it is (landed, failed or absent).
    const accept = this.#sellDecides() ? (): boolean => true : privateTransactionLanded;
    return this.#read((rpc, signal) => rpc.getTransaction(args[0], commitment ? { commitment } : {}, signal), (x, y) => {
      if (x === null && y === null) return null;
      if (x === null || y === null) return LAG;
      return privateTransactionFacts(x) === privateTransactionFacts(y) ? x : DISAGREE;
    }, accept, args[2], lag);
  }
  /** Final review M2: this reader settles a sell and the witness decides exits (D5). */
  #sellDecides(): boolean { return this.#options.sellSettlement === true && this.witnessDecides; }

  /** A4a F2 and F5 (gateway+witness readers only): the whole runs of one negative or recovery proof, for the caller's own combine
   * (every returned run must prove). The witness's run is on ONE pinned host (source.proofReaders, qualified by `options.methods`),
   * retried whole on the next host only when it could not read: the run threw, or one of its reads failed and the run concluded
   * `failed` (its own "could not read" result).
   * - `buy`: the gateway's run first, then the witness's; both always (a gateway run that threw rethrows, as before). `next(first)`
   *   false skips the witness run (the caller's early exit): `complete` is then false and `runs` holds the gateway's only. Fresh review
   *   C2: the witness run moves to the next pinned host when `options.inconclusive` says so (both runs must still prove).
   * - `sell` under D5 (final review M2): both runs at once; `runs` is the witness's run alone (it decides, its F included). The gateway's
   *   run is waited for at most the grace after it; when it read fully in time and `options.contradicts` says so, the split is reported
   *   (onDisagree). A late gateway run reads nothing further. A witness run that threw rethrows.
   * - `sell` with D5 off: the F2 rule: the witness run alone only while the gateway's run could not read, else both.
   * - `release` (C1, a buy's wallet lock only): exactly `sell` under D5 (witnessDecides: an exit-class reader), else exactly `buy`. */
  async proofRuns<R>(direction: PrivateProofDirection, run: (reader: PrivateSolanaReader) => Promise<R>, failed: (result: R) => boolean,
    next: (first: R) => boolean, options: PrivateProofRunOptions<R> = {}): Promise<{ readonly runs: readonly R[]; readonly complete: boolean }> {
    if (!this.#trusted || (direction !== "buy" && direction !== "sell" && direction !== "release")) fail("request_invalid");
    const [gateway, witness] = this.#options.sources;
    const methods = options.methods;
    if ((direction === "sell" || direction === "release") && this.witnessDecides) return this.#sellRuns(gateway, witness, run, failed, options);
    let unread = false;
    let first: Settled<R>;
    try { first = { ok: true, value: await run(this.#single(gateway, gateway.rpc, () => { unread = true; })) }; }
    catch (error: unknown) { first = { ok: false, error }; }
    if (direction === "sell" && (!first.ok || (unread && failed(first.value)))) {
      return Object.freeze({ runs: Object.freeze([await this.#witnessRun(witness, run, failed, methods, options.inconclusive)]), complete: true });
    }
    if (!first.ok) throw first.error;
    if (!next(first.value)) return Object.freeze({ runs: Object.freeze([first.value]), complete: false });
    return Object.freeze({ runs: Object.freeze([first.value, await this.#witnessRun(witness, run, failed, methods, options.inconclusive)]), complete: true });
  }
  /** Final review M2 (D5 extended to the sell): the witness run decides; the gateway run, started at the same time, is only reported. */
  async #sellRuns<R>(gateway: PrivateDualSolanaSource, witness: PrivateDualSolanaSource, run: (reader: PrivateSolanaReader) => Promise<R>,
    failed: (result: R) => boolean, options: PrivateProofRunOptions<R>): Promise<{ readonly runs: readonly R[]; readonly complete: boolean }> {
    let unread = false; let closed = false;
    // Never rejects: a gateway run that threw could not read.
    const gatewayRun: Promise<Settled<R>> = (async (): Promise<Settled<R>> => {
      try { return { ok: true, value: await run(this.#single(gateway, gateway.rpc, () => { unread = true; }, () => closed)) }; }
      catch (error: unknown) { return { ok: false, error }; }
    })();
    let decided: R;
    try { decided = await this.#witnessRun(witness, run, failed, options.methods, options.inconclusive); }
    catch (error: unknown) { closed = true; throw error; }
    const grace = graceTimer<"late">(this.#options.gatewayGraceMs ?? PRIVATE_EXIT_GATEWAY_GRACE_MS, "late");
    const graced = await Promise.race([gatewayRun, grace.done]);
    grace.cancel();
    // Re-check N3: a gateway run past the grace is reported as a gateway timeout (its cooldown starts, so later exits stop paying the grace).
    if (graced === "late") this.#failed(gateway.id, new PrivateSolanaRpcError("timeout"));
    // A late gateway run starts no further read (its read in flight ends at its own timeout; reads only, never a write).
    closed = true;
    if (graced !== "late" && graced.ok && !(unread && failed(graced.value))) {
      let split = false;
      try { split = options.contradicts?.(graced.value, decided) === true; } catch { split = false; }
      if (split) this.disagree();
    }
    return Object.freeze({ runs: Object.freeze([decided]), complete: true });
  }
  /** F5: one witness proof run on one pinned host, retried whole on the next host when it could not read. Re-check N1 (sell proofs,
   * `inconclusive`): also when it read fully but concluded nothing; the first concluding run is returned, else the first inconclusive one
   * (never a mix of hosts inside one run). */
  async #witnessRun<R>(witness: PrivateDualSolanaSource, run: (reader: PrivateSolanaReader) => Promise<R>, failed: (result: R) => boolean,
    methods?: readonly PrivateProofMethod[], inconclusive?: (result: R) => boolean): Promise<R> {
    let pinned: readonly PrivateSolanaReader[];
    try { pinned = witness.proofReaders ? witness.proofReaders(methods) : [witness.rpc]; } catch { pinned = []; }
    // No eligible host: one run on a source that answers nothing (its reads fail transport_unavailable).
    const hosts: { rpc: PrivateSolanaReader; up: boolean }[] = Array.isArray(pinned) && pinned.length > 0 ? pinned.map((rpc) => ({ rpc, up: true }))
      : [{ rpc: witness.rpc, up: false }];
    let kept: { value: R } | undefined;
    for (let index = 0; ; index += 1) {
      const host = hosts[index]!; const last = index === hosts.length - 1;
      const source: PrivateDualSolanaSource = host.up ? witness : { id: witness.id, provider: witness.provider, rpc: witness.rpc, available: () => false };
      let unread = false;
      try {
        const result = await run(this.#single(source, host.rpc, () => { unread = true; }));
        const couldNotRead = unread && failed(result);
        let open = false;
        if (!couldNotRead && inconclusive) { try { open = inconclusive(result) === true; } catch { open = false; } }
        if (!couldNotRead && !open) return result;
        if (open && kept === undefined) kept = { value: result };
        if (last) return kept ? kept.value : result;
      } catch (error: unknown) { if (last) { if (kept) return kept.value; throw error; } }
    }
  }
  /** `closed` (a sell proof's late gateway run): every further read is refused as `cancelled` (not a failure, not "could not read"). */
  #single(source: PrivateDualSolanaSource, rpc: PrivateSolanaReader = source.rpc, unread?: () => void, closed?: () => boolean): PrivateSolanaReader {
    const guard = <A extends unknown[], R>(call: (...input: A) => Promise<R>) => async (...input: A): Promise<R> => {
      if (closed?.() === true) fail("cancelled");
      if (!source.available()) { unread?.(); fail("transport_unavailable"); }
      try { return await call(...input); } catch (error: unknown) {
        this.#failed(source.id, error);
        if (!(error instanceof PrivateSolanaRpcError && error.code === "cancelled")) unread?.();
        throw error;
      }
    };
    return Object.freeze({
      getAccountInfo: guard(rpc.getAccountInfo.bind(rpc)), getMultipleAccounts: guard(rpc.getMultipleAccounts.bind(rpc)),
      getLatestBlockhash: guard(rpc.getLatestBlockhash.bind(rpc)), isBlockhashValid: guard(rpc.isBlockhashValid.bind(rpc)),
      getBlockHeight: guard(rpc.getBlockHeight.bind(rpc)), getMinimumBalanceForRentExemption: guard(rpc.getMinimumBalanceForRentExemption.bind(rpc)),
      getEpochInfo: guard(rpc.getEpochInfo.bind(rpc)), getSignatureStatuses: guard(rpc.getSignatureStatuses.bind(rpc)),
      getTokenAccountsByOwner: guard(rpc.getTokenAccountsByOwner.bind(rpc)), simulateTransaction: guard(rpc.simulateTransaction.bind(rpc)),
      getTransaction: guard(rpc.getTransaction.bind(rpc)), getTokenSupply: guard(rpc.getTokenSupply.bind(rpc)),
      getTokenLargestAccounts: guard(rpc.getTokenLargestAccounts.bind(rpc)),
    });
  }
  #failed(source: PrivateRpcSourceId, error: unknown): void {
    const code = error instanceof PrivateSolanaRpcError ? error.code : "invalid_response";
    if (code === "cancelled" || code === "request_invalid") return;
    try { this.#options.onFailure?.(source, code); } catch { /* Reporting never changes the read. */ }
  }
  /** Both sources in parallel (a known-down source is not queried). Throws only `cancelled` when the caller aborted.
   * `settled` (final review M1, gateway+witness exit reads only): once the witness's answer satisfies it, the gateway is waited for at
   * most the grace; a later gateway answer counts as `timeout` here (its read still ends, and is reported, on its own timeout). */
  async #ask<T>(read: (rpc: PrivateSolanaReader, signal: AbortSignal | undefined) => Promise<T>, signal?: AbortSignal,
    settled?: (witness: Answer<T>) => boolean, report = true): Promise<[Answer<T>, Answer<T>]> {
    if (signal?.aborted) fail("cancelled");
    const one = async (source: PrivateDualSolanaSource): Promise<Answer<T>> => {
      let up: boolean; try { up = source.available(); } catch { up = false; }
      if (!up) return { ok: false, code: "transport_unavailable" };
      try { return { ok: true, value: await read(source.rpc, signal) }; }
      catch (error: unknown) {
        if (report) this.#failed(source.id, error);
        return { ok: false, code: error instanceof PrivateSolanaRpcError ? error.code : "invalid_response" };
      }
    };
    let answers: [Answer<T>, Answer<T>];
    if (!settled) answers = await Promise.all([one(this.#options.sources[0]), one(this.#options.sources[1])]);
    else {
      const gatewayAnswer = one(this.#options.sources[0]);
      const witness = await one(this.#options.sources[1]);
      let accepted = false;
      try { accepted = settled(witness); } catch { accepted = false; }
      if (!accepted) answers = [await gatewayAnswer, witness];
      else {
        const late: Answer<T> = { ok: false, code: "timeout" };
        const grace = graceTimer<Answer<T>>(this.#options.gatewayGraceMs ?? PRIVATE_EXIT_GATEWAY_GRACE_MS, late);
        const gateway = await Promise.race([gatewayAnswer, grace.done]);
        grace.cancel();
        // Re-check N3: a gateway past the grace is reported as a timeout, so its normal cooldown starts and later exits do not wait again.
        if (gateway === late) this.#failed(this.#options.sources[0].id, new PrivateSolanaRpcError("timeout"));
        answers = [gateway, witness];
      }
    }
    if (signal?.aborted) fail("cancelled");
    return answers;
  }
  #none(answers: readonly Answer<unknown>[], signal?: AbortSignal): never {
    if (signal?.aborted) fail("cancelled");
    const codes = answers.flatMap((item) => (item.ok ? [] : [item.code]));
    // A provider that refused the credential is reported as such only when no source answered at all.
    return fail(codes.length === 2 && codes.every((code) => code === "unauthorized") ? "unauthorized"
      : codes.length === 2 && codes.every((code) => code === "timeout") ? "timeout" : "transport_unavailable");
  }
  /** A4a: #read of a gateway+witness reader (source a gateway, source b witness), with who answered. `entry` keeps the v1 rules (both
   * must agree). `exit`: agreement answers; otherwise, after the one re-read, a disagreement is reported and under D5 the witness decides
   * as if alone (its value only when an exit accepts it alone, else held); without D5 a disagreement refuses. One source answering: the
   * witness's positive, or the gateway's only when `gatewayAlone`. A lasting lag counts toward acceptance only with the witness present. */
  async #readTrusted<T>(read: (rpc: PrivateSolanaReader, signal: AbortSignal | undefined) => Promise<T>, combine: (x: T, y: T) => Combined<T>,
    acceptOne: (value: T) => boolean, signal: AbortSignal | undefined, lag: LagPositive<T> | undefined, gatewayAlone: boolean): Promise<{ value: T; from: PrivateVerifiedSource }> {
    const exit = this.#options.readClass === "exit";
    const decides = this.witnessDecides;
    // M1: an exit does not wait past the grace for the gateway once the witness answered what the exit accepts alone.
    const settled = exit ? (witness: Answer<T>): boolean => witness.ok && acceptOne(witness.value) : undefined;
    let answers = await this.#ask(read, signal, settled);
    const tracker = this.#options.lagPositives;
    const restart = (): void => { if (lag && tracker) { try { tracker.clear(lag.key); } catch { /* Memory only. */ } } };
    for (let attempt = 0; ; attempt += 1) {
      const [gateway, witness] = answers;
      if (gateway.ok && witness.ok) {
        const combined = combine(gateway.value, witness.value);
        if (combined !== LAG && combined !== DISAGREE) { restart(); return { value: combined, from: "agreed" }; }
        if (attempt === 0) {
          // The one bounded re-read, as for v1 sources (two nodes a slot apart are neither lag nor a disagreement).
          await new Promise<void>((resolve) => { setTimeout(resolve, this.#options.recheckMs ?? PRIVATE_RPC_SOURCE_RECHECK_MS); });
          answers = await this.#ask(read, signal, settled);
          continue;
        }
        if (combined === DISAGREE) {
          restart();
          try { this.#options.onDisagree?.(this.#options.readClass); } catch { /* Reporting never changes the outcome. */ }
        }
        // D5: the witness decides an exit exactly as if it had answered alone; the gateway is only reported.
        if (exit && decides && acceptOne(witness.value)) { restart(); return { value: witness.value, from: "witness" }; }
        if (combined === DISAGREE) fail("sources_disagree");
        const positive = exit && lag && tracker ? lag.accept(gateway.value, witness.value) : undefined;
        if (!positive || positive.from !== "b" || !lag || !tracker) { restart(); fail("transport_unavailable"); }
        let accepted = false;
        try { accepted = tracker.observe(lag.key, positive.witness); } catch { accepted = false; }
        if (accepted) return { value: positive.value, from: "witness" };
        fail("transport_unavailable");
      }
      restart();
      if (exit && witness.ok && acceptOne(witness.value)) return { value: witness.value, from: "witness" };
      if (exit && gatewayAlone && gateway.ok && !witness.ok && acceptOne(gateway.value)) return { value: gateway.value, from: "gateway" };
      return this.#none(answers, signal);
    }
  }
  /** `gatewayAlone`: a gateway+witness exit may proceed on the gateway alone (liveness, a `resend` height, a cached account read). */
  async #read<T>(read: (rpc: PrivateSolanaReader, signal: AbortSignal | undefined) => Promise<T>, combine: (x: T, y: T) => Combined<T>,
    acceptOne: (value: T) => boolean, signal?: AbortSignal, lag?: LagPositive<T>, gatewayAlone = false): Promise<T> {
    if (this.#trusted) return (await this.#readTrusted(read, combine, acceptOne, signal, lag, gatewayAlone)).value;
    const readClass = this.#options.readClass;
    let answers = await this.#ask(read, signal);
    if (readClass === "display") {
      const first = answers.find((item): item is { ok: true; value: T } => item.ok);
      return first ? first.value : this.#none(answers, signal);
    }
    const tracker = this.#options.lagPositives;
    const restart = (): void => { if (lag && tracker) { try { tracker.clear(lag.key); } catch { /* Memory only. */ } } };
    for (let attempt = 0; ; attempt += 1) {
      const [x, y] = answers;
      if (x.ok && y.ok) {
        const combined = combine(x.value, y.value);
        if (combined !== LAG && combined !== DISAGREE) { restart(); return combined; }
        if (attempt > 0) {
          if (combined === DISAGREE) {
            restart();
            try { this.#options.onDisagree?.(readClass); } catch { /* Reporting never changes the refusal. */ }
            fail("sources_disagree");
          }
          // Audit M2 (b): a lag that outlasted the re-read. Only an exit-class finalized landed positive may count toward acceptance.
          const positive = lag && tracker ? lag.accept(x.value, y.value) : undefined;
          if (!positive || !lag || !tracker) { restart(); fail("transport_unavailable"); }
          let accepted = false;
          try { accepted = tracker.observe(lag.key, positive.witness); } catch { accepted = false; }
          if (accepted) return positive.value;
          fail("transport_unavailable");
        }
        // One bounded re-read, shared by a disagreement and a lag (audit M2 (a), (c)): two providers a slot apart is neither.
        // An awaited re-read delay keeps the event loop alive (never unref'd), so the caller always gets its answer.
        await new Promise<void>((resolve) => { setTimeout(resolve, this.#options.recheckMs ?? PRIVATE_RPC_SOURCE_RECHECK_MS); });
        answers = await this.#ask(read, signal);
        continue;
      }
      restart();
      const single = x.ok ? x : y.ok ? y : undefined;
      // Exactly one answered (the other unavailable, not disagreeing): an exit proceeds on a positive result only.
      if (single && readClass === "exit" && acceptOne(single.value)) return single.value;
      return this.#none(answers, signal);
    }
  }
}

export function isPrivateDualSolanaRpc(value: unknown): value is PrivateDualSolanaRpc { return value instanceof PrivateDualSolanaRpc; }
