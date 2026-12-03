/** A4a witness (PLAN-A4A §4.3 with amendments F3, F5, F6/D1, F7): public Solana RPC hosts compiled into the runner and asked
 * DIRECTLY from this computer, so Balchemy's gateway is never the only source of what an exit signs. One instance per daemon, shared
 * by every agent (the public limits are per IP). It never sends anything: read methods and unsigned simulation only, like
 * PrivateSolanaRpc, and it never sends a credential (no header option exists; F7).
 *
 * - Hosts are tried in PRIVATE_SOLANA_WITNESS_ENDPOINTS order; each call goes to the first host that serves the method and is not
 *   paused, and fails over to the next one. A host is used only after its getGenesisHash matched Solana mainnet-beta (once per run,
 *   single flight). A mismatch keeps that host unused (fresh review P3: no longer for the whole run: a read that finds it due starts one
 *   background genesis re-check, at most every PRIVATE_WITNESS_WRONG_NETWORK_RECHECK_MS, never awaited by any read; only a match puts it
 *   back in use); a failed read keeps it unused and is retried after PRIVATE_WITNESS_GENESIS_RETRY_MS (F7).
 * - Failure memory per (host, method) (F3): a method is unsupported on a host only from the seeded probe table
 *   (PRIVATE_SOLANA_WITNESS_SEEDED_UNSUPPORTED) or after PRIVATE_WITNESS_UNSUPPORTED_AFTER consecutive HTTP 401/403 there (then for
 *   PRIVATE_WITNESS_UNSUPPORTED_MS). A JSON-RPC error, an invalid or oversized answer leave no memory: the next host is asked at once and
 *   the next call asks the first host again. HTTP 429 pauses that (host, method), a timeout or transport failure pauses the host, both
 *   from PRIVATE_WITNESS_PAUSE_MS doubling to PRIVATE_WITNESS_PAUSE_MAX_MS, for the entry and display lanes only. The exit lane asks
 *   every unpaused, verified host first; only when none of them answered does it probe a paused host (or method), read an unverified
 *   host's genesis, or probe a host whose method was LEARNED unsupported (never a seeded one), each at most once per
 *   PRIVATE_WITNESS_EXIT_PROBE_MS counted from the END of the previous probe (final review M4: a host that times out costs an exit at
 *   most one timeout per window, never one per read). So one bad hour of a public host cannot switch off every exit, and a dead host
 *   never delays one while another answers. (Fallback probing only: a paused host is not probed in the background.)
 * - Simulation (F6/D1): a passing simulation (err null) that lacks an evaluator field (fee, pre/post balances, pre/post token balances,
 *   the requested post-state accounts) is "simulate unsupported on this host" for this call: the next host is asked. A failing
 *   simulation (err set) is a verdict and is returned as it is.
 * - Budget: a token bucket per host. The exit lane may use the whole bucket, the entry lane keeps PRIVATE_WITNESS_ENTRY_RESERVE of it for
 *   exits, the display lane runs only while the bucket is above half, so the cockpit's balance poll can never starve a stop-loss.
 * - Outward errors are closed codes only: `rate_limited` when a 429 or the budget refused, else `transport_unavailable` (`cancelled` and
 *   `request_invalid` pass through). Never `unauthorized`, so a witness refusal can never refresh a Balchemy grant. No host, URL or
 *   provider text appears in an error or in `status()`.
 * - Proofs (F5): `pinnedReaders` gives one reader per eligible host that never fails over, so each negative-proof run is answered by
 *   ONE host; the caller retries the whole run on the next one. M3: a host is eligible when it is on mainnet-beta and serves the methods
 *   the proof names (only the seeded table excludes it; a learned refusal is left to the exit probe rule per read), and a paused host,
 *   or one whose genesis read failed, comes last. */
import { PrivateSolanaRpc, PrivateSolanaRpcError, type PrivateSolanaRpcErrorCode } from "./private-solana-rpc.js";
import type { PrivateSolanaContextReader, PrivateSolanaReader } from "./private-solana-rpc-sources.js";
import { PRIVATE_SOLANA_MAINNET_GENESIS_HASH } from "./private-balchemy-rpc.js";

/** W1 (fast; no indexed token methods), then W2 (slower; serves every proof method). Compiled in; never delivered by a grant, never
 * displayed. */
export const PRIVATE_SOLANA_WITNESS_ENDPOINTS: readonly string[] = Object.freeze(["https://solana-rpc.publicnode.com", "https://api.mainnet-beta.solana.com"]);
export const PRIVATE_SOLANA_WITNESS_TIMEOUT_MS = 6_000;
export type PrivateWitnessMethod = keyof PrivateSolanaReader;
export type PrivateWitnessLane = "entry" | "exit" | "display";
/** A witness reader: every read method, plus (data phase 0a, PLAN-VERI-FAZ0 §3.2) the account read with its context slot, budgeted and
 * failed over as getMultipleAccounts. */
export type PrivateSolanaWitnessReader = PrivateSolanaReader & PrivateSolanaContextReader;
/** The 23 Nov 2026 probe, by host index: W1 answers HTTP 403 to the indexed token methods, W2 429 to getTokenLargestAccounts. */
export const PRIVATE_SOLANA_WITNESS_SEEDED_UNSUPPORTED: readonly (readonly PrivateWitnessMethod[])[] = Object.freeze([
  Object.freeze<PrivateWitnessMethod[]>(["getTokenSupply", "getTokenLargestAccounts", "getTokenAccountsByOwner"]),
  Object.freeze<PrivateWitnessMethod[]>(["getTokenLargestAccounts"]),
]);
export interface PrivateWitnessBudget { readonly ratePerSecond: number; readonly burst: number }
/** Starting values (plan R4): 4 req/s on W1 and 2 req/s on W2, two seconds of burst. */
export const PRIVATE_SOLANA_WITNESS_BUDGETS: readonly PrivateWitnessBudget[] = Object.freeze([
  Object.freeze({ ratePerSecond: 4, burst: 8 }), Object.freeze({ ratePerSecond: 2, burst: 4 })]);
/** Every method a negative or recovery proof run may read (private-position-balance.ts): the default method set of `pinnedReaders`. */
export const PRIVATE_WITNESS_PROOF_METHODS: readonly PrivateWitnessMethod[] = Object.freeze<PrivateWitnessMethod[]>(["getEpochInfo",
  "isBlockhashValid", "getSignatureStatuses", "getTransaction", "getAccountInfo", "getTokenAccountsByOwner"]);
export const PRIVATE_WITNESS_UNSUPPORTED_AFTER = 2;
export const PRIVATE_WITNESS_UNSUPPORTED_MS = 3_600_000;
export const PRIVATE_WITNESS_PAUSE_MS = 30_000;
export const PRIVATE_WITNESS_PAUSE_MAX_MS = 300_000;
export const PRIVATE_WITNESS_EXIT_PROBE_MS = 5_000;
export const PRIVATE_WITNESS_GENESIS_RETRY_MS = 5_000;
/** Fresh review P3: how often a host that answered another network's genesis is checked again (in the background). */
export const PRIVATE_WITNESS_WRONG_NETWORK_RECHECK_MS = 600_000;
export const PRIVATE_WITNESS_ENTRY_RESERVE = 0.25;
/** Display-safe witness state: no host, URL or provider name. `wrongNetwork` is true when any host answered another cluster's genesis. */
export interface PrivateWitnessStatus { readonly state: "up" | "limited" | "down"; readonly wrongNetwork: boolean }
/** A4c T8 (PLAN-A4C §7, D5 measurement): display-safe counts of this daemon's reads since it started, per lane; no host, URL, method,
 * address or provider. `rateLimited`: reads that failed `rate_limited` (every host was refused by its budget, a 429 or a 429 pause).
 * `budgetOnly`: those of them where only this runner's own buckets refused (no 429 and no 429 pause was involved), the share the
 * witness budget model (private-witness-budget-model.spec.ts) predicts. In memory only; never reset while the daemon runs. */
export interface PrivateWitnessCounters {
  readonly rateLimited: Readonly<Record<PrivateWitnessLane, number>>;
  readonly budgetOnly: Readonly<Record<PrivateWitnessLane, number>>;
}
export interface PrivateSolanaWitnessRpcOptions {
  /** Test seams only; the daemon passes none of these. */
  readonly endpoints?: readonly string[];
  readonly budgets?: readonly PrivateWitnessBudget[];
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly now?: () => number;
}

interface Pause { until: number; backoffMs: number; probeAt: number }
interface Refusals { count: number; unsupportedUntil: number; probeAt: number }
interface Host {
  readonly rpc: PrivateSolanaRpc;
  readonly seeded: ReadonlySet<PrivateWitnessMethod>;
  readonly budget: PrivateWitnessBudget;
  tokens: number;
  refilledAt: number;
  genesis: "unverified" | "verified" | "wrong_network";
  genesisRetryAt: number;
  /** P3: when a `wrong_network` host's genesis is read again (in the background). */
  wrongNetworkRecheckAt: number;
  genesisFlight: Promise<void> | undefined;
  /** Timeout or transport failure: the whole host. */
  hostPause: Pause | undefined;
  /** HTTP 429: one method on this host. */
  readonly methodPause: Map<PrivateWitnessMethod, Pause>;
  /** Consecutive HTTP 401/403 of one method on this host, and the learned unsupported window. */
  readonly refusals: Map<PrivateWitnessMethod, Refusals>;
}
type Eligibility = "ok" | "skip" | "limited" | "learned" | "probe";

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function fail(code: PrivateSolanaRpcErrorCode): never { throw new PrivateSolanaRpcError(code); }
function codeOf(error: unknown): PrivateSolanaRpcErrorCode { return error instanceof PrivateSolanaRpcError ? error.code : "invalid_response"; }
const LANES: readonly PrivateWitnessLane[] = ["entry", "exit", "display"];

/** F6/D1: a passing simulation carries every field the evaluator reads (private-solana-simulation.ts privateSolanaSimulationFacts). */
export function privateWitnessSimulationComplete(value: Record<string, unknown>, requestedAccounts: number): boolean {
  if (value.err !== null && value.err !== undefined) return true;
  return typeof value.fee === "number" && Array.isArray(value.preBalances) && Array.isArray(value.postBalances)
    && Array.isArray(value.preTokenBalances) && Array.isArray(value.postTokenBalances)
    && (requestedAccounts === 0 ? value.accounts === undefined || value.accounts === null || Array.isArray(value.accounts)
      : Array.isArray(value.accounts) && value.accounts.length === requestedAccounts);
}

export class PrivateSolanaWitnessRpc {
  readonly #hosts: readonly Host[];
  readonly #now: () => number;
  readonly #rateLimited: Record<PrivateWitnessLane, number> = { entry: 0, exit: 0, display: 0 };
  readonly #budgetOnly: Record<PrivateWitnessLane, number> = { entry: 0, exit: 0, display: 0 };

  constructor(options: PrivateSolanaWitnessRpcOptions = {}) {
    const raw: unknown = options;
    if (!isRecord(raw)) fail("request_invalid");
    const endpoints: readonly string[] = options.endpoints ?? PRIVATE_SOLANA_WITNESS_ENDPOINTS;
    const budgets: readonly PrivateWitnessBudget[] = options.budgets ?? PRIVATE_SOLANA_WITNESS_BUDGETS;
    const timeoutMs: number = options.timeoutMs ?? PRIVATE_SOLANA_WITNESS_TIMEOUT_MS;
    const now: unknown = options.now;
    const validBudget = (item: unknown): boolean => isRecord(item) && typeof item.ratePerSecond === "number" && item.ratePerSecond > 0
      && item.ratePerSecond <= 100 && typeof item.burst === "number" && Number.isSafeInteger(item.burst) && item.burst >= 1 && item.burst <= 400;
    const validList = (value: unknown, length?: number): boolean => Array.isArray(value) && value.length >= 1 && value.length <= 4
      && (length === undefined || value.length === length);
    if (!validList(endpoints) || !validList(budgets, endpoints.length) || !budgets.every(validBudget)
      || (now !== undefined && typeof now !== "function")) fail("request_invalid");
    this.#now = options.now ?? Date.now;
    const start = this.#now();
    this.#hosts = Object.freeze(endpoints.map((endpoint, index): Host => {
      const budget = budgets[index]!;
      return {
        // F7: no headers option is passed; the witness never carries a credential.
        rpc: new PrivateSolanaRpc({ endpoint, timeoutMs, ...(options.fetchFn ? { fetchFn: options.fetchFn } : {}) }),
        seeded: new Set(PRIVATE_SOLANA_WITNESS_SEEDED_UNSUPPORTED[index] ?? []), budget: Object.freeze({ ...budget }),
        tokens: budget.burst, refilledAt: start, genesis: "unverified", genesisRetryAt: start, wrongNetworkRecheckAt: start, genesisFlight: undefined,
        hostPause: undefined, methodPause: new Map(), refusals: new Map(),
      };
    }));
  }

  /** The reader of one lane over every host, failing over in order. */
  reader(lane: PrivateWitnessLane): PrivateSolanaWitnessReader {
    if (!LANES.includes(lane)) fail("request_invalid");
    return this.#view(lane, this.#hosts);
  }
  /** F5: one reader per host that may serve every method in `methods` (not seeded unsupported, not on another network), healthy hosts
   * first (M3: a paused host, or one whose genesis read failed, last, so a dead host never costs a proof its probe before a live one),
   * otherwise in host order.
   * A method LEARNED unsupported does not exclude a host: the exit lane's probe rule decides it per read (M3). Each reader asks only its
   * own host and never fails over; a proof run that does not hold is retried WHOLE on the next. */
  pinnedReaders(lane: PrivateWitnessLane, methods: readonly PrivateWitnessMethod[] = PRIVATE_WITNESS_PROOF_METHODS): readonly PrivateSolanaReader[] {
    if (!LANES.includes(lane) || !Array.isArray(methods)) fail("request_invalid");
    const now = this.#now();
    const eligible = this.#hosts.filter((host) => host.genesis !== "wrong_network" && methods.every((method) => !host.seeded.has(method)));
    const healthy = (host: Host): boolean => !(host.hostPause && now < host.hostPause.until) && !(host.genesis === "unverified" && now < host.genesisRetryAt);
    return Object.freeze([...eligible.filter(healthy), ...eligible.filter((host) => !healthy(host))].map((host) => this.#view(lane, [host])));
  }
  /** Verifies every unverified host's network now (the daemon may call it at start so the first exit does not wait for it). Never throws. */
  async verify(): Promise<void> {
    await Promise.all(this.#hosts.map((host) => (host.genesis === "unverified" && this.#now() >= host.genesisRetryAt ? this.#genesis(host) : undefined)));
  }
  status(): PrivateWitnessStatus {
    const now = this.#now();
    const live = this.#hosts.filter((host) => host.genesis !== "wrong_network");
    const wrongNetwork = live.length !== this.#hosts.length;
    const reachable = live.filter((host) => !(host.hostPause && now < host.hostPause.until) && !(host.genesis === "unverified" && now < host.genesisRetryAt));
    const limited = reachable.length < live.length || reachable.some((host) => [...host.methodPause.values()].some((pause) => now < pause.until));
    return Object.freeze({ state: reachable.length === 0 ? "down" as const : limited ? "limited" as const : "up" as const, wrongNetwork });
  }
  /** A4c T8: the display-safe refusal counts (a frozen copy). */
  counters(): PrivateWitnessCounters {
    return Object.freeze({ rateLimited: Object.freeze({ ...this.#rateLimited }), budgetOnly: Object.freeze({ ...this.#budgetOnly }) });
  }

  #view(lane: PrivateWitnessLane, hosts: readonly Host[]): PrivateSolanaWitnessReader {
    const run = <T>(method: PrivateWitnessMethod, signal: AbortSignal | undefined, call: (rpc: PrivateSolanaRpc) => Promise<T>,
      complete?: (value: T) => boolean): Promise<T> => this.#run(lane, hosts, method, signal, call, complete);
    const reader: PrivateSolanaWitnessReader = {
      getAccountInfo: (address, options, signal) => run("getAccountInfo", signal, (rpc) => rpc.getAccountInfo(address, options, signal)),
      getMultipleAccounts: (addresses, options, signal) => run("getMultipleAccounts", signal, (rpc) => rpc.getMultipleAccounts(addresses, options, signal)),
      getMultipleAccountsWithContext: (addresses, options, signal) => run("getMultipleAccounts", signal,
        (rpc) => rpc.getMultipleAccountsWithContext(addresses, options, signal)),
      getLatestBlockhash: (options, signal) => run("getLatestBlockhash", signal, (rpc) => rpc.getLatestBlockhash(options, signal)),
      isBlockhashValid: (blockhash, options, signal) => run("isBlockhashValid", signal, (rpc) => rpc.isBlockhashValid(blockhash, options, signal)),
      getBlockHeight: (options, signal) => run("getBlockHeight", signal, (rpc) => rpc.getBlockHeight(options, signal)),
      getMinimumBalanceForRentExemption: (dataLength, options, signal) => run("getMinimumBalanceForRentExemption", signal,
        (rpc) => rpc.getMinimumBalanceForRentExemption(dataLength, options, signal)),
      getEpochInfo: (options, signal) => run("getEpochInfo", signal, (rpc) => rpc.getEpochInfo(options, signal)),
      getSignatureStatuses: (signatures, options, signal) => run("getSignatureStatuses", signal, (rpc) => rpc.getSignatureStatuses(signatures, options, signal)),
      getTokenAccountsByOwner: (owner, programId, options, signal) => run("getTokenAccountsByOwner", signal,
        (rpc) => rpc.getTokenAccountsByOwner(owner, programId, options, signal)),
      simulateTransaction: (wire, accounts, signal) => run("simulateTransaction", signal, (rpc) => rpc.simulateTransaction(wire, accounts, signal),
        (value) => privateWitnessSimulationComplete(value, Array.isArray(accounts) ? accounts.length : 0)),
      getTransaction: (signature, options, signal) => run("getTransaction", signal, (rpc) => rpc.getTransaction(signature, options, signal)),
      getTokenSupply: (mint, options, signal) => run("getTokenSupply", signal, (rpc) => rpc.getTokenSupply(mint, options, signal)),
      getTokenLargestAccounts: (mint, options, signal) => run("getTokenLargestAccounts", signal, (rpc) => rpc.getTokenLargestAccounts(mint, options, signal)),
    };
    return Object.freeze(reader);
  }

  async #run<T>(lane: PrivateWitnessLane, hosts: readonly Host[], method: PrivateWitnessMethod, signal: AbortSignal | undefined,
    call: (rpc: PrivateSolanaRpc) => Promise<T>, complete?: (value: T) => boolean): Promise<T> {
    if (signal?.aborted) fail("cancelled");
    let limited = false;
    /** A4c T8: a 429 or a 429 pause took part in `limited` (otherwise only this runner's own buckets refused). */
    let paused = false;
    /** M4: the exit lane's fallback hosts (a due probe of a paused host, an unverified host, a learned refusal), in host order. */
    const deferred: Host[] = [];
    const attempt = async (host: Host, fallback: boolean): Promise<{ value: T } | undefined> => {
      if (host.genesis !== "verified") {
        await this.#genesis(host);
        if (signal?.aborted) fail("cancelled");
        if (!PrivateSolanaWitnessRpc.#verified(host)) return undefined;
      }
      // Re-checked after the genesis wait, then the token is taken synchronously (parallel calls never overshoot the bucket).
      const now = this.#now();
      const eligible = this.#eligible(host, lane, method, now, fallback);
      if (eligible === "limited") { limited = true; paused = true; }
      if (eligible !== "ok" || !this.#take(host, lane, now)) { if (eligible === "ok") limited = true; return undefined; }
      const probing = this.#probing(host, method, now);
      let value: T;
      try { value = await call(host.rpc); } catch (error: unknown) {
        const code = codeOf(error);
        if (code === "cancelled" || code === "request_invalid") throw error;
        if (this.#failed(host, method, code) === "rate_limited") { limited = true; paused = true; }
        return undefined;
      } finally {
        // M4: the next probe is spaced from this one's END, so a host that times out is probed at most once per window.
        const done = this.#now() + PRIVATE_WITNESS_EXIT_PROBE_MS;
        for (const stamp of probing) stamp.probeAt = done;
      }
      this.#succeeded(host, method);
      // F6/D1: a passing simulation without the evaluator's fields is "simulate unsupported on this host" for this call.
      if (complete && !complete(value)) return undefined;
      return { value };
    };
    for (const host of hosts) {
      if (signal?.aborted) fail("cancelled");
      // P3: a host on another network stays skipped; when its slow re-check is due, one background genesis read starts (never awaited).
      if (host.genesis === "wrong_network" && this.#now() >= host.wrongNetworkRecheckAt) void this.#genesis(host);
      const eligible = this.#eligible(host, lane, method, this.#now(), false);
      if (eligible === "learned" || eligible === "probe") { if (lane === "exit") deferred.push(host); continue; }
      if (eligible !== "ok") { if (eligible === "limited") { limited = true; paused = true; } continue; }
      const answered = await attempt(host, false);
      if (answered) return answered.value;
    }
    // F3 and M4: only when no other host answered does the exit lane probe a paused host (spaced), read an unverified host's genesis,
    // or probe a host whose method was LEARNED unsupported (spaced).
    for (const host of deferred) {
      if (signal?.aborted) fail("cancelled");
      const answered = await attempt(host, true);
      if (answered) return answered.value;
    }
    if (signal?.aborted) fail("cancelled");
    if (limited) { this.#rateLimited[lane] += 1; if (!paused) this.#budgetOnly[lane] += 1; }
    return fail(limited ? "rate_limited" : "transport_unavailable");
  }

  /** Read through a call so the state a genesis wait changed is not narrowed away. */
  static #verified(host: Host): boolean { return host.genesis === "verified"; }
  /** Whether `lane` may ask `host` for `method` now (before the genesis check and the budget). The first pass (`fallback` false) of an
   * exit read defers ("probe") a paused host whose probe is due and an unverified host, and ("learned") a learned refusal; the fallback
   * pass asks a deferred host when its probe is due ("ok"). */
  #eligible(host: Host, lane: PrivateWitnessLane, method: PrivateWitnessMethod, now: number, fallback: boolean): Eligibility {
    if (host.genesis === "wrong_network" || host.seeded.has(method)) return "skip";
    if (host.genesis === "unverified" && now < host.genesisRetryAt) return "skip";
    const exit = lane === "exit";
    const refusals = host.refusals.get(method);
    if (refusals && now < refusals.unsupportedUntil && (!fallback || !exit || now < refusals.probeAt)) return fallback ? "skip" : "learned";
    const due = (pause: Pause): boolean => exit && now >= pause.probeAt;
    const hostPause = host.hostPause;
    if (hostPause && now < hostPause.until) return !due(hostPause) ? "skip" : fallback ? "ok" : "probe";
    const methodPause = host.methodPause.get(method);
    if (methodPause && now < methodPause.until) return !due(methodPause) ? "limited" : fallback ? "ok" : "probe";
    // M4: an exit never waits on an unverified host's genesis read while a verified host may answer.
    if (exit && !fallback && host.genesis === "unverified") return "probe";
    return "ok";
  }
  /** Takes one token from the host's bucket when the lane's share allows it. */
  #take(host: Host, lane: PrivateWitnessLane, now: number): boolean {
    const { ratePerSecond, burst } = host.budget;
    if (now > host.refilledAt) { host.tokens = Math.min(burst, host.tokens + ((now - host.refilledAt) / 1000) * ratePerSecond); host.refilledAt = now; }
    const needed = lane === "exit" ? 1 : lane === "entry" ? 1 + burst * PRIVATE_WITNESS_ENTRY_RESERVE : Math.max(1, burst / 2);
    if (lane === "display" ? !(host.tokens > needed) : host.tokens < needed) return false;
    host.tokens -= 1;
    return true;
  }
  /** An exit-lane request inside a pause or a learned refusal is the one probe of its window: while it is in flight no other probe of
   * that window starts (probeAt infinite), and the caller stamps the next one from this request's end (M4). */
  #probing(host: Host, method: PrivateWitnessMethod, now: number): { probeAt: number }[] {
    const stamped: { probeAt: number }[] = [];
    for (const pause of [host.hostPause, host.methodPause.get(method)]) if (pause && now < pause.until) stamped.push(pause);
    const refusals = host.refusals.get(method);
    if (refusals && now < refusals.unsupportedUntil) stamped.push(refusals);
    for (const stamp of stamped) stamp.probeAt = Number.POSITIVE_INFINITY;
    return stamped;
  }
  #succeeded(host: Host, method: PrivateWitnessMethod): void {
    host.hostPause = undefined; host.methodPause.delete(method); host.refusals.delete(method);
  }
  /** The pause after a failure at `now`: an active pause is kept, else 30 s doubling to 5 min from the one that ran out. */
  static #pause(prior: Pause | undefined, now: number): Pause {
    if (prior && now < prior.until) return prior;
    const backoffMs = prior ? Math.min(prior.backoffMs * 2, PRIVATE_WITNESS_PAUSE_MAX_MS) : PRIVATE_WITNESS_PAUSE_MS;
    return { until: now + backoffMs, backoffMs, probeAt: now + PRIVATE_WITNESS_EXIT_PROBE_MS };
  }
  /** Records one failed request; returns the code. Doubling applies only to a failure after the previous pause ran out, so exit probes
   * inside a pause never lengthen it. */
  #failed(host: Host, method: PrivateWitnessMethod, code: PrivateSolanaRpcErrorCode): PrivateSolanaRpcErrorCode {
    const now = this.#now();
    const pause = (prior: Pause | undefined): Pause => PrivateSolanaWitnessRpc.#pause(prior, now);
    if (code === "unauthorized") {
      const prior = host.refusals.get(method);
      // A refused exit probe inside the learned window keeps that window (its probe spacing is already set).
      if (prior && now < prior.unsupportedUntil) return code;
      const count = (prior ? prior.count : 0) + 1;
      host.refusals.set(method, count >= PRIVATE_WITNESS_UNSUPPORTED_AFTER
        ? { count: 0, unsupportedUntil: now + PRIVATE_WITNESS_UNSUPPORTED_MS, probeAt: now + PRIVATE_WITNESS_EXIT_PROBE_MS }
        : { count, unsupportedUntil: 0, probeAt: 0 });
    } else if (code === "rate_limited") {
      host.methodPause.set(method, pause(host.methodPause.get(method)));
    } else if (code === "timeout" || code === "transport_unavailable") {
      host.hostPause = pause(host.hostPause);
    }
    // rpc_error, invalid_response, response_too_large: no memory (F3); the next host is asked at once.
    return code;
  }
  /** One getGenesisHash per host and run (P3: and per due re-check of a `wrong_network` host), single flight, without any caller's
   * signal (one abort never fails the others). Never rejects. */
  #genesis(host: Host): Promise<void> {
    const recheck = host.genesis === "wrong_network";
    if (host.genesis === "verified" || (recheck && this.#now() < host.wrongNetworkRecheckAt)) return Promise.resolve();
    if (host.genesisFlight) return host.genesisFlight;
    const flight = (async () => {
      try {
        const hash = await host.rpc.getGenesisHash();
        host.genesis = hash === PRIVATE_SOLANA_MAINNET_GENESIS_HASH ? "verified" : "wrong_network";
        if (host.genesis === "wrong_network") host.wrongNetworkRecheckAt = this.#now() + PRIVATE_WITNESS_WRONG_NETWORK_RECHECK_MS;
      } catch (error: unknown) {
        // P3: a re-check that could not read keeps the host on another network until the next due re-check.
        if (recheck) { host.wrongNetworkRecheckAt = this.#now() + PRIVATE_WITNESS_WRONG_NETWORK_RECHECK_MS; return; }
        // F7: a failed read (not a mismatch) keeps the host unused until a later read verifies it. An unreachable host is also paused
        // (F3), so only the exit lane's spaced probes wait for its genesis read.
        const now = this.#now();
        host.genesisRetryAt = now + PRIVATE_WITNESS_GENESIS_RETRY_MS;
        const code = codeOf(error);
        if (code === "timeout" || code === "transport_unavailable") host.hostPause = PrivateSolanaWitnessRpc.#pause(host.hostPause, now);
      } finally { host.genesisFlight = undefined; }
    })();
    host.genesisFlight = flight;
    return flight;
  }
}
