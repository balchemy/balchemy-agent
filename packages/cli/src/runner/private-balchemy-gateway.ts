/** A4a (PLAN-A4A §4.1, §4.2, §4.5 with the amendments): grant version 2. Each agent holds one short-lived bearer token for Balchemy's
 * own RPC gateway (POST rpc-access/v2/{nonce,grant}, the runner proof, SDK RunnerRpcGatewayAccessClient). The gateway is reached at
 * the compiled origin and path only; its answers count as availability, never as proof: every signature-determining read is checked
 * against the witness (private-solana-rpc-witness.ts), which this module never touches.
 *
 * - The whole v2 path is behind PRIVATE_BALCHEMY_RPC_GATEWAY_ENABLED (on since 0.13.0, D-20261205-01/02). Off, the daemon would build
 *   the version 1 PrivateBalchemyRpcAccess (private-balchemy-rpc.ts, unchanged) and nothing here would run.
 * - Lifecycle as version 1: fetched only while the agent holds its live runtime lease, held IN MEMORY only (never written, logged or
 *   sent anywhere but the gateway), single flight per agent, spaced at least PRIVATE_BALCHEMY_RPC_MIN_SPACING_MS, refreshed at
 *   `refreshAfter`. Backoff: 429 the server's Retry-After (at least 10 s); 503 `rpc_access_unavailable`, an upgrade-required answer, a
 *   refused or mismatched grant 5 minutes; anything else 5 s doubling to 5 minutes. A failed refresh keeps the current grant.
 * - Only close() clears a held grant. Token expiry, a failed refresh, a gateway on the wrong network, an upgrade-required answer: the
 *   grant stays held (the agent keeps an executable RPC class, so exits keep running on the witness) and only `gatewayAvailable` is
 *   false. The refresh goes to the backend, never through the gateway, so a gateway outage never stops it.
 * - Adoption has no network precondition (version 1 adopts only after a source verified). The gateway is used only after its
 *   getGenesisHash matched Solana mainnet-beta, once per run for the origin (a refreshed token is not re-read). A failed read is retried
 *   in `pass` (30 s doubling to 5 minutes); a mismatch keeps the gateway unavailable (`wrong_network`) and is re-read on the same
 *   backoff, and the grant stays held.
 * - Gateway 401/403 (`unauthorized`): one refresh at once (spaced). Every v2 refresh mints a new token, so the streak is not keyed on the
 *   credential as in version 1: it survives a refresh made for a refusal and restarts only with a scheduled refresh. A fresh token
 *   refused again therefore backs off (30 s doubling to 5 minutes) instead of refreshing every 10 s. Timeout, transport, 429 and other
 *   read failures: a 30 s gateway cooldown.
 * - Witness failures never reach this object: `gatewaySourceFailure` forwards only the gateway source's (`a`) failures, so a public
 *   host's 403 can never refresh a grant or cool the gateway down.
 * - A4c proof of possession (PLAN-A4C §2.8, owner decision D1 = a): every gateway request also carries `x-balchemy-rpc-proof`, signed
 *   over its exact body by the runner key the token is bound to. The signer is scoped to the grant: `openRequestSigner` opens it right
 *   after the grant is pinned (pairing-identity.ts: the full identity checks), the pinned grant's `requestHeaders` is its only use, and
 *   it is closed when the grant is replaced, when its token expires, at close() and when the next grant's signer cannot be opened (a
 *   locked, unpaired or re-profiled identity stops request signing there, at the latest when the token expires). A grant without an
 *   open signer sends nothing: its reads fail as `proof_unavailable` before any network call; there is no bearer-only fallback.
 * Every status names neither the token, the gateway origin nor a witness host. */
import { createHash } from "node:crypto";
import { RUNNER_RPC_ACCESS_UNAVAILABLE, RUNNER_RPC_ACCESS_UPGRADE_REQUIRED, RUNNER_RPC_GATEWAY_MISMATCH, RUNNER_RPC_GATEWAY_ORIGIN,
  RUNNER_RPC_GATEWAY_PATH, validateRunnerRpcGatewayGrant, type RunnerRpcGatewayGrant } from "@balchemyai/agent-sdk";
import type { RunnerRuntimeActiveLease } from "./runtime-bridge.js";
import { isId } from "./protocol.js";
import { addRunnerAgent } from "./agent-roster.js";
import { PRIVATE_BALCHEMY_RPC_MAX_BACKOFF_MS, PRIVATE_BALCHEMY_RPC_MIN_SPACING_MS, PRIVATE_BALCHEMY_RPC_SOURCE_COOLDOWN_MS,
  PRIVATE_BALCHEMY_RPC_STATES, PRIVATE_BALCHEMY_RPC_UNCONFIGURED_BACKOFF_MS, PRIVATE_SOLANA_MAINNET_GENESIS_HASH,
  type PrivateBalchemyRpcState } from "./private-balchemy-rpc.js";
import { PrivateRpcLagPositives, type PrivateRpcLagTracker, type PrivateRpcSourceId } from "./private-solana-rpc-sources.js";
import { PrivateSolanaRpcError, type PrivateSolanaRpcErrorCode } from "./private-solana-rpc.js";
import type { PrivateWitnessStatus } from "./private-solana-rpc-witness.js";

/** The enforcement constant (PLAN-A4A §4.1, T11). True (0.13.0, D-20261205-01 (1) and D-20261205-02): every agent's Solana RPC is the
 * version 2 grant (Balchemy's gateway checked against the witness); an endpoint an older version stored is never read (private-rpc-routing.ts).
 * False would mean the version 1 grant and its two providers, byte for byte, and no witness egress (the backend has closed version 1, so
 * no runner could arm). Nothing at runtime (env, file, IPC) can change it; a test reaches version 2's seams through the daemon's option. */
export const PRIVATE_BALCHEMY_RPC_GATEWAY_ENABLED: boolean = true;
/** Owner decision D4 (23 Nov 2026): the SDK's contract constants, never a second literal. */
export const PRIVATE_BALCHEMY_RPC_GATEWAY_ORIGIN: string = RUNNER_RPC_GATEWAY_ORIGIN;
export const PRIVATE_BALCHEMY_RPC_GATEWAY_PATH: string = RUNNER_RPC_GATEWAY_PATH;
/** The only URL the gateway is reached at. Never display or log it. */
export const PRIVATE_BALCHEMY_RPC_GATEWAY_ENDPOINT: string = `${PRIVATE_BALCHEMY_RPC_GATEWAY_ORIGIN}${PRIVATE_BALCHEMY_RPC_GATEWAY_PATH}`;

/** Display-safe gateway state: `none` no grant held; `unverified` its network is not checked yet; `expired` the token expired;
 * `down` inside a failure cooldown or on the wrong network; `up` usable. */
export const PRIVATE_BALCHEMY_GATEWAY_STATES = ["up", "down", "expired", "unverified", "none"] as const;
export type PrivateBalchemyGatewayState = typeof PRIVATE_BALCHEMY_GATEWAY_STATES[number];
export const PRIVATE_BALCHEMY_WITNESS_STATES = ["up", "limited", "down"] as const;
export type PrivateBalchemyWitnessState = typeof PRIVATE_BALCHEMY_WITNESS_STATES[number];
/** Version 1's closed reasons without the provider-specific one (`source_unavailable`), plus the gateway and witness reasons.
 * `wrong_network` is the gateway answering another cluster's genesis hash (the grant stays held). */
export const PRIVATE_BALCHEMY_GATEWAY_REASONS = ["lease_unavailable", "grant_pending", "access_unavailable", "rate_limited", "request_failed",
  "grant_refused", "rpc_sources_disagree", "wrong_network", "rpc_source_lag_accepted", "gateway_unavailable", "token_expired",
  "witness_unavailable", "witness_limited", "witness_wrong_network", "gateway_mismatch", "upgrade_required"] as const;
export type PrivateBalchemyGatewayReason = typeof PRIVATE_BALCHEMY_GATEWAY_REASONS[number];
/** Status version 2 (owner-local IPC, setup and cockpit). `state` keeps version 1's meaning: `ready` exactly while a grant is held. */
export interface PrivateBalchemyGatewayStatus {
  state: PrivateBalchemyRpcState;
  gateway: PrivateBalchemyGatewayState;
  witness: PrivateBalchemyWitnessState;
  reason: PrivateBalchemyGatewayReason | null;
  /** When the gateway and the witness last disagreed (closed reason rpc_sources_disagree), else null. */
  disagreedAt: number | null;
}

/** Closed parse of status version 2: exact keys, closed enums, `gateway: "none"` exactly when not `ready`. */
export function parsePrivateBalchemyGatewayStatus(value: unknown): PrivateBalchemyGatewayStatus {
  const invalid = (): never => { throw new Error("Invalid Balchemy RPC gateway status"); };
  if (!value || typeof value !== "object" || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid();
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(",") !== "disagreedAt,gateway,reason,state,witness" || Reflect.ownKeys(record).length !== 5) invalid();
  const { state, gateway, witness, reason, disagreedAt } = record;
  if (!(PRIVATE_BALCHEMY_RPC_STATES as readonly unknown[]).includes(state) || !(PRIVATE_BALCHEMY_GATEWAY_STATES as readonly unknown[]).includes(gateway)
    || !(PRIVATE_BALCHEMY_WITNESS_STATES as readonly unknown[]).includes(witness) || (state === "ready") !== (gateway !== "none")
    || (reason !== null && !(PRIVATE_BALCHEMY_GATEWAY_REASONS as readonly unknown[]).includes(reason))
    || (disagreedAt !== null && (typeof disagreedAt !== "number" || !Number.isSafeInteger(disagreedAt) || disagreedAt < 0))) invalid();
  return Object.freeze({ state: state as PrivateBalchemyRpcState, gateway: gateway as PrivateBalchemyGatewayState,
    witness: witness as PrivateBalchemyWitnessState, reason: reason as PrivateBalchemyGatewayReason | null, disagreedAt: disagreedAt as number | null });
}

/** A4c (D1 = a): one grant's request signer (pairing-identity.ts openRunnerRpcGatewayRequestSigner). `headers` returns the proof header
 * for exactly these body bytes with a new nonce each call and throws once closed; `close` drops the key (idempotent). */
export interface PrivateBalchemyGatewayRequestSigner {
  headers(body: string): Readonly<Record<string, string>>;
  close(): void;
}
/** One agent's held version 2 grant. Never display or log `endpoint`, `headers` or what `requestHeaders` returns. */
export interface PrivateBalchemyGatewayGrant {
  readonly issuedAtMs: number;
  readonly refreshAfterMs: number;
  readonly expiresAtMs: number;
  /** PRIVATE_BALCHEMY_RPC_GATEWAY_ENDPOINT (or the access object's test seam). */
  readonly endpoint: string;
  /** Exactly `{ authorization: "Bearer <token>" }`. */
  readonly headers: Readonly<Record<string, string>>;
  /** SHA-256 of origin and token, to tell a new token from the same one. Never displayed. */
  readonly fingerprint: string;
  /** A4c (D1 = a): the per-request proof headers over exactly these body bytes (PrivateSolanaRpc `requestHeaders`). Throws once this
   * grant's signer is closed or when none was opened, so the read fails as `proof_unavailable` and nothing is sent. */
  readonly requestHeaders: (body: string) => Readonly<Record<string, string>>;
}
/** The `requestHeaders` of a grant without an open signer: nothing is ever signed or sent. */
function noRequestSigner(): never { throw new PrivateSolanaRpcError("proof_unavailable"); }

/** The runner's own check of a received grant (the SDK client already parsed it): its origin must equal the compiled one
 * (`gateway_mismatch` otherwise) and it must pass the SDK's strict version 2 parser at `now`. Null when refused. `requestHeaders` is the
 * grant's proof function (PrivateBalchemyGatewayAccess binds its signer); without one the grant can never send a request. */
export function pinPrivateBalchemyGatewayGrant(value: RunnerRpcGatewayGrant, now: number,
  endpoint: string = PRIVATE_BALCHEMY_RPC_GATEWAY_ENDPOINT,
  requestHeaders: (body: string) => Readonly<Record<string, string>> = noRequestSigner): PrivateBalchemyGatewayGrant | "gateway_mismatch" | null {
  try {
    const raw: unknown = value;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const origin = (raw as Record<string, unknown>).gatewayOrigin;
      if (typeof origin === "string" && origin !== PRIVATE_BALCHEMY_RPC_GATEWAY_ORIGIN) return "gateway_mismatch";
    }
    const grant = validateRunnerRpcGatewayGrant(raw, PRIVATE_BALCHEMY_RPC_GATEWAY_ORIGIN, now);
    const fingerprint = createHash("sha256").update(JSON.stringify([grant.gatewayOrigin, grant.token]), "utf8").digest("hex");
    return Object.freeze({ issuedAtMs: Date.parse(grant.issuedAt), refreshAfterMs: Date.parse(grant.refreshAfter), expiresAtMs: Date.parse(grant.expiresAt),
      endpoint, headers: Object.freeze({ authorization: `Bearer ${grant.token}` }), fingerprint, requestHeaders });
  } catch { return null; }
}

/** What a failed grant request was, from the SDK error's public fields only (status, machine code, Retry-After). */
interface Failure { status?: number; code?: string; retryAfterSeconds?: number; refused?: boolean; mismatch?: boolean }
function failureOf(error: unknown): Failure {
  if (typeof error !== "object" || error === null) return {};
  const record = error as Record<string, unknown>;
  return { ...(typeof record.status === "number" ? { status: record.status } : {}), ...(typeof record.machineCode === "string" ? { code: record.machineCode } : {}),
    ...(typeof record.retryAfterSeconds === "number" && Number.isFinite(record.retryAfterSeconds) ? { retryAfterSeconds: record.retryAfterSeconds } : {}) };
}

export interface PrivateBalchemyGatewayAccessOptions {
  agentIds: readonly string[];
  readLease(agentId: string): Readonly<RunnerRuntimeActiveLease> | undefined;
  /** One signed version 2 grant request (SDK RunnerRpcGatewayAccessClient.grant under the runner key); throws the SDK error. */
  fetchGrant(agentId: string, lease: Readonly<RunnerRuntimeActiveLease>, signal: AbortSignal): Promise<RunnerRpcGatewayGrant>;
  /** One getGenesisHash read through the gateway with this grant (the daemon: PrivateSolanaRpc over its endpoint and headers); throws
   * when the read fails (a PrivateSolanaRpcError's code is reported as a gateway failure). */
  readGenesisHash(grant: PrivateBalchemyGatewayGrant, signal: AbortSignal): Promise<string>;
  /** The daemon's witness state (PrivateSolanaWitnessRpc.status), for status version 2 only. */
  witnessStatus(): PrivateWitnessStatus;
  /** A4c (D1 = a): opens the request signer of a received grant for this agent and lease, after the full identity checks and only for a
   * token bound to this identity (the daemon: pairing-identity.ts openRunnerRpcGatewayRequestSigner); throws when refused. Called once
   * per grant, right after it is pinned. Absent (tests only): every gateway read of every grant fails as `proof_unavailable`. */
  openRequestSigner?(agentId: string, lease: Readonly<RunnerRuntimeActiveLease>, grant: RunnerRpcGatewayGrant): PrivateBalchemyGatewayRequestSigner;
  now?(): number;
  /** Test seam only (a loopback gateway); production uses PRIVATE_BALCHEMY_RPC_GATEWAY_ENDPOINT. The grant's origin is checked
   * against the compiled origin either way. */
  endpoint?: string;
}
interface Entry {
  grant: PrivateBalchemyGatewayGrant | null;
  /** The held grant's open request signer (A4c), null once closed or never opened. */
  signer: PrivateBalchemyGatewayRequestSigner | null;
  inflight: boolean;
  nextAttemptAt: number;
  lastAttemptAt: number;
  failures: number;
  reason: PrivateBalchemyGatewayReason | null;
  unavailable: boolean;
  refreshNow: boolean;
  disagreedAt: number | null;
  /** The gateway is not used before this (a failure cooldown) for this agent's token. */
  downUntil: number;
  /** Consecutive gateway refusals since the last scheduled refresh (see the header). */
  refusedStreak: number;
  /** The token last refused (its fingerprint), so concurrent refusals of one token count once. */
  refusedFingerprint: string | null;
  lag: PrivateRpcLagPositives;
  lagAcceptedAt: number | null;
}
interface Network { state: "unverified" | "verified" | "wrong_network"; verifying: boolean; nextAt: number; failures: number }
const DISAGREE_REPORT_MS = 10 * 60_000;
const COOLDOWN_CODES: ReadonlySet<PrivateSolanaRpcErrorCode> = new Set<PrivateSolanaRpcErrorCode>(["timeout", "transport_unavailable",
  "rate_limited", "response_too_large", "invalid_response", "rpc_error"]);

export class PrivateBalchemyGatewayAccess {
  readonly #options: PrivateBalchemyGatewayAccessOptions;
  readonly #agentIds: string[];
  readonly #entries = new Map<string, Entry>();
  readonly #abort = new AbortController();
  readonly #endpoint: string;
  /** Per origin per run (one origin): shared by every agent's token. */
  readonly #network: Network = { state: "unverified", verifying: false, nextAt: 0, failures: 0 };
  #closed = false;
  constructor(options: PrivateBalchemyGatewayAccessOptions) {
    if (!Array.isArray(options.agentIds) || options.agentIds.some((id) => !isId(id)) || typeof options.readLease !== "function"
      || typeof options.fetchGrant !== "function" || typeof options.readGenesisHash !== "function" || typeof options.witnessStatus !== "function"
      || (options.now !== undefined && typeof options.now !== "function")
      || (options.openRequestSigner !== undefined && typeof options.openRequestSigner !== "function")
      || (options.endpoint !== undefined && (typeof options.endpoint !== "string" || options.endpoint.length === 0))) {
      throw new Error("Invalid Balchemy RPC gateway access options");
    }
    this.#agentIds = [...options.agentIds];
    this.#options = { ...options, agentIds: this.#agentIds };
    this.#endpoint = options.endpoint ?? PRIVATE_BALCHEMY_RPC_GATEWAY_ENDPOINT;
    for (const agentId of options.agentIds) this.#entries.set(agentId, this.#newEntry());
  }
  #newEntry(): Entry {
    const entry: Entry = { grant: null, signer: null, inflight: false, nextAttemptAt: 0, lastAttemptAt: Number.NEGATIVE_INFINITY, failures: 0, reason: null,
      unavailable: false, refreshNow: false, disagreedAt: null, downUntil: 0, refusedStreak: 0, refusedFingerprint: null,
      lag: new PrivateRpcLagPositives({ now: () => this.#now(), onAccepted: () => { entry.lagAcceptedAt = this.#now(); } }), lagAcceptedAt: null };
    return entry;
  }
  /** As version 1 (agent-roster.ts): idempotent; throws (changing nothing) on an invalid id or past 64 agents. */
  addAgent(agentId: string): void { if (addRunnerAgent(this.#agentIds, agentId)) this.#entries.set(agentId, this.#newEntry()); }
  #now(): number { return (this.#options.now ?? Date.now)(); }

  /** The grant held for this agent, also while its token is expired or the gateway is unusable (the RPC class stays), else undefined. */
  grant(agentId: string): PrivateBalchemyGatewayGrant | undefined { return this.#entries.get(agentId)?.grant ?? undefined; }
  /** True only while a grant is held, the gateway's network is verified, the token has not expired and no cooldown runs. */
  gatewayAvailable(agentId: string): boolean {
    const entry = this.#entries.get(agentId); const grant = entry?.grant;
    if (!entry || !grant) return false;
    const now = this.#now();
    return this.#network.state === "verified" && grant.expiresAtMs > now && entry.downUntil <= now && this.#signing(entry);
  }
  /** A4c: false only when a signer is required (an opener is configured) and the held grant has none open, so a grant that cannot
   * sign is shown as down and never asked. */
  #signing(entry: Entry): boolean { return !this.#options.openRequestSigner || entry.signer !== null; }
  /** A gateway read failed with a closed code (never a value). `unauthorized` asks for a refresh (once per streak); transport-class
   * failures start the cooldown. Gateway failures only: wire the dual reader through `gatewaySourceFailure`. */
  reportFailure(agentId: string, code: PrivateSolanaRpcErrorCode): void {
    const entry = this.#entries.get(agentId);
    if (!entry || !entry.grant || this.#closed) return;
    const now = this.#now();
    if (code === "unauthorized") {
      // Several reads in flight on one token refused at once count once: a refusal of the same token inside its cooldown is no news.
      if (entry.refusedFingerprint === entry.grant.fingerprint && entry.downUntil > now) return;
      entry.refusedFingerprint = entry.grant.fingerprint;
      entry.refusedStreak += 1;
      entry.downUntil = now + Math.min(PRIVATE_BALCHEMY_RPC_MAX_BACKOFF_MS, PRIVATE_BALCHEMY_RPC_SOURCE_COOLDOWN_MS * 2 ** Math.min(entry.refusedStreak - 1, 10));
      if (entry.refusedStreak === 1) { entry.refreshNow = true; entry.nextAttemptAt = Math.max(now, entry.lastAttemptAt + PRIVATE_BALCHEMY_RPC_MIN_SPACING_MS); }
      return;
    }
    if (COOLDOWN_CODES.has(code)) entry.downUntil = Math.max(entry.downUntil, now + PRIVATE_BALCHEMY_RPC_SOURCE_COOLDOWN_MS);
  }
  /** The dual reader's `onFailure` for this agent: the gateway source's (`a`) failures are reported, the witness's (`b`) dropped. */
  gatewaySourceFailure(agentId: string): (source: PrivateRpcSourceId, code: PrivateSolanaRpcErrorCode) => void {
    return (source, code) => { if (source === "a") this.reportFailure(agentId, code); };
  }
  /** The gateway and the witness disagreed (closed reason; logged nowhere with a value). */
  reportDisagreement(agentId: string): void { const entry = this.#entries.get(agentId); if (entry) entry.disagreedAt = this.#now(); }
  /** Audit M2: this agent's lag-pass memory for the dual reader. */
  lagPositives(agentId: string): PrivateRpcLagTracker | undefined { return this.#entries.get(agentId)?.lag; }

  status(agentId: string): PrivateBalchemyGatewayStatus {
    let witness: PrivateWitnessStatus;
    try { witness = this.#options.witnessStatus(); } catch { witness = { state: "down", wrongNetwork: false }; }
    const witnessState: PrivateBalchemyWitnessState = (PRIVATE_BALCHEMY_WITNESS_STATES as readonly unknown[]).includes(witness.state) ? witness.state : "down";
    const entry = this.#entries.get(agentId);
    if (!entry) return Object.freeze({ state: "unavailable", gateway: "none", witness: witnessState, reason: "request_failed", disagreedAt: null });
    const disagreedAt = entry.disagreedAt;
    if (entry.grant) {
      const now = this.#now();
      const network = this.#network.state;
      const gateway: PrivateBalchemyGatewayState = network === "wrong_network" ? "down" : entry.grant.expiresAtMs <= now ? "expired"
        : network === "unverified" ? "unverified" : entry.downUntil > now || !this.#signing(entry) ? "down" : "up";
      const recent = (at: number | null): boolean => at !== null && now - at < DISAGREE_REPORT_MS;
      // A refresh refused for good (this runner must be upgraded) is shown while the held token still works.
      const reason: PrivateBalchemyGatewayReason | null = entry.reason === "upgrade_required" || entry.reason === "gateway_mismatch" ? entry.reason
        : recent(disagreedAt) ? "rpc_sources_disagree" : recent(entry.lagAcceptedAt) ? "rpc_source_lag_accepted"
          : network === "wrong_network" ? "wrong_network" : gateway === "expired" ? "token_expired" : gateway !== "up" ? "gateway_unavailable"
            : witness.wrongNetwork === true ? "witness_wrong_network" : witnessState === "down" ? "witness_unavailable"
              : witnessState === "limited" ? "witness_limited" : null;
      return Object.freeze({ state: "ready", gateway, witness: witnessState, reason, disagreedAt });
    }
    if (entry.unavailable) return Object.freeze({ state: "unavailable", gateway: "none", witness: witnessState, reason: entry.reason ?? "request_failed", disagreedAt });
    let lease: Readonly<RunnerRuntimeActiveLease> | undefined;
    try { lease = this.#options.readLease(agentId); } catch { lease = undefined; }
    return Object.freeze({ state: "waiting", gateway: "none", witness: witnessState, reason: !lease ? "lease_unavailable" : entry.reason ?? "grant_pending", disagreedAt });
  }

  /** One pass: the gateway's network check when due, then a grant request for each agent that needs one and may make one now (lease
   * held, spacing and backoff passed, none in flight). Never throws; never awaits the requests (each settles on its own). */
  pass(): void {
    if (this.#closed) return;
    const now = this.#now();
    this.#verifyDue(now);
    for (const [agentId, entry] of this.#entries) {
      // A4c: an expired token's signer drops its key (the grant stays held for its class).
      if (entry.signer && entry.grant && now >= entry.grant.expiresAtMs) this.#dropSigner(entry);
      const due = !entry.grant || entry.refreshNow || now >= entry.grant.refreshAfterMs;
      if (!due || entry.inflight || now < entry.nextAttemptAt || now < entry.lastAttemptAt + PRIVATE_BALCHEMY_RPC_MIN_SPACING_MS) continue;
      let lease: Readonly<RunnerRuntimeActiveLease> | undefined;
      try { lease = this.#options.readLease(agentId); } catch { lease = undefined; }
      if (!lease) continue;
      void this.#request(agentId, entry, lease);
    }
  }
  async #request(agentId: string, entry: Entry, lease: Readonly<RunnerRuntimeActiveLease>): Promise<void> {
    const forRefusal = entry.refreshNow;
    entry.inflight = true; entry.lastAttemptAt = this.#now(); entry.refreshNow = false;
    try {
      let received: RunnerRpcGatewayGrant;
      try { received = await this.#options.fetchGrant(agentId, lease, this.#abort.signal); }
      catch (error: unknown) { if (!this.#closed) this.#failed(entry, failureOf(error)); return; }
      if (this.#closed) return;
      const checked = pinPrivateBalchemyGatewayGrant(received, this.#now(), this.#endpoint);
      if (checked === "gateway_mismatch") { this.#failed(entry, { mismatch: true }); return; }
      if (!checked) { this.#failed(entry, { refused: true }); return; }
      // A4c: the new grant's signer, opened after the identity checks; refused, the held grant stops signing as well.
      let signer: PrivateBalchemyGatewayRequestSigner | null = null;
      if (this.#options.openRequestSigner) {
        try { signer = this.#options.openRequestSigner(agentId, lease, received); } catch { signer = null; }
        if (!signer || typeof signer.headers !== "function" || typeof signer.close !== "function") {
          // Retried on the ordinary short backoff (a lease that changed between the fetch and the open is the usual cause).
          this.#dropSigner(entry); this.#failed(entry, {}); return;
        }
      }
      const pinned = this.#signed(entry, checked, signer);
      // No network precondition: the grant is held at once; the gateway is used only once its network is verified.
      const previous = entry.grant;
      this.#dropSigner(entry);
      entry.grant = pinned; entry.signer = signer; entry.failures = 0; entry.reason = null; entry.unavailable = false; entry.nextAttemptAt = 0;
      if (previous?.fingerprint !== pinned.fingerprint) entry.downUntil = 0;
      if (!forRefusal) entry.refusedStreak = 0;
      this.#verifyDue(this.#now());
    } finally { entry.inflight = false; }
  }
  /** A4c: the grant with its proof function. It signs only while it is the held grant, its signer is open and its token has not
   * expired (an expired token's signer is closed here); otherwise it throws `proof_unavailable` and nothing is sent. */
  #signed(entry: Entry, grant: PrivateBalchemyGatewayGrant, signer: PrivateBalchemyGatewayRequestSigner | null): PrivateBalchemyGatewayGrant {
    const holder: { grant?: PrivateBalchemyGatewayGrant } = {};
    const requestHeaders = (body: string): Readonly<Record<string, string>> => {
      const current = holder.grant !== undefined && entry.grant === holder.grant ? entry.signer : null;
      if (this.#closed || !signer || current !== signer) throw new PrivateSolanaRpcError("proof_unavailable");
      if (this.#now() >= grant.expiresAtMs) { this.#dropSigner(entry); throw new PrivateSolanaRpcError("proof_unavailable"); }
      try { return signer.headers(body); } catch { throw new PrivateSolanaRpcError("proof_unavailable"); }
    };
    holder.grant = Object.freeze({ ...grant, requestHeaders });
    return holder.grant;
  }
  #dropSigner(entry: Entry): void {
    const signer = entry.signer; entry.signer = null;
    try { signer?.close(); } catch { /* Closing never fails the caller. */ }
  }
  /** Starts the gateway's genesis read when it is not verified, none is in flight, its backoff passed and some agent holds a usable
   * token (never an expired one or one inside its cooldown). */
  #verifyDue(now: number): void {
    const network = this.#network;
    if (this.#closed || network.state === "verified" || network.verifying || now < network.nextAt) return;
    for (const [agentId, entry] of this.#entries) {
      if (entry.grant && entry.grant.expiresAtMs > now && entry.downUntil <= now) { void this.#verify(agentId, entry.grant); return; }
    }
  }
  async #verify(agentId: string, grant: PrivateBalchemyGatewayGrant): Promise<void> {
    const network = this.#network;
    network.verifying = true;
    try {
      let hash: string;
      // A reader that throws synchronously is one failed read, never a daemon crash.
      try { hash = await Promise.resolve().then(() => this.#options.readGenesisHash(grant, this.#abort.signal)); }
      catch (error: unknown) {
        if (this.#closed) return;
        // A refused token is `unauthorized` (a refresh), never a wrong network.
        if (error instanceof PrivateSolanaRpcError && this.#entries.get(agentId)?.grant === grant) this.reportFailure(agentId, error.code);
        this.#verifyLater(); return;
      }
      if (this.#closed) return;
      if (hash === PRIVATE_SOLANA_MAINNET_GENESIS_HASH) { network.state = "verified"; network.failures = 0; return; }
      network.state = "wrong_network"; this.#verifyLater();
    } catch { this.#verifyLater(); }
    finally { network.verifying = false; }
  }
  #verifyLater(): void {
    const network = this.#network;
    network.failures += 1;
    network.nextAt = this.#now() + Math.min(PRIVATE_BALCHEMY_RPC_MAX_BACKOFF_MS, PRIVATE_BALCHEMY_RPC_SOURCE_COOLDOWN_MS * 2 ** Math.min(network.failures - 1, 10));
  }
  #failed(entry: Entry, failure: Failure): void {
    const now = this.#now();
    entry.failures += 1;
    const later = now + PRIVATE_BALCHEMY_RPC_UNCONFIGURED_BACKOFF_MS;
    // Final review m5: the SDK client refuses a moved gateway with its own machine code (RUNNER_RPC_GATEWAY_MISMATCH) before the
    // runner's own pin (pinPrivateBalchemyGatewayGrant) could see it.
    if (failure.mismatch || failure.code === RUNNER_RPC_GATEWAY_MISMATCH) { entry.reason = "gateway_mismatch"; entry.unavailable = true; entry.nextAttemptAt = later; return; }
    if (failure.refused) { entry.reason = "grant_refused"; entry.unavailable = true; entry.nextAttemptAt = later; return; }
    // Before the 503 branch: an upgrade-required answer arrives as 503 or 426. Retrying does not help.
    if (failure.code === RUNNER_RPC_ACCESS_UPGRADE_REQUIRED) { entry.reason = "upgrade_required"; entry.unavailable = true; entry.nextAttemptAt = later; return; }
    if (failure.status === 503 && failure.code === RUNNER_RPC_ACCESS_UNAVAILABLE) {
      entry.reason = "access_unavailable"; entry.unavailable = true; entry.nextAttemptAt = later; return;
    }
    if (failure.status === 429) {
      entry.reason = "rate_limited"; entry.unavailable = entry.failures >= 3;
      entry.nextAttemptAt = now + Math.max(PRIVATE_BALCHEMY_RPC_MIN_SPACING_MS, (failure.retryAfterSeconds ?? 0) * 1000); return;
    }
    entry.reason = "request_failed"; entry.unavailable = entry.failures >= 3;
    entry.nextAttemptAt = now + Math.min(PRIVATE_BALCHEMY_RPC_MAX_BACKOFF_MS, 5_000 * 2 ** Math.min(entry.failures - 1, 10));
  }
  close(): void {
    this.#closed = true; this.#abort.abort();
    for (const entry of this.#entries.values()) { this.#dropSigner(entry); entry.grant = null; }
  }
}
