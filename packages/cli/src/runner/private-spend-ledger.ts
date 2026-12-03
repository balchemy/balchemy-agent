/** Owner-local SOL spend ledger (S3; M3.2 S4 schema v2). One fsynced snapshot per agent holds the owner's caps and every
 * reservation; a reservation record is its own journal entry (plan, assessment, request, wallet, amount), created and fsynced in
 * one synchronous commit under the daemon's exclusive writer, so no reservation exists without its journal or the reverse.
 * States: reserved -> committed | released. Caps count reserved + committed at reservation time. Only an explicit terminal
 * transition frees budget: an unknown outcome keeps its reservation, which also blocks its wallet (decision 11: one unfinished
 * swap per wallet), across restarts. A wall clock behind the last write fails closed for every write that creates or widens
 * (reserve, configure); the two writes that settle an existing reservation (release, commit) are recorded at the last write's
 * time instead (F1 of the flip review: a step back must not keep a wallet held). Grants no authority.
 *
 * S4: each cap is a `PrivateCapSetting` (`unset` never answered, `none` the owner's explicit "no limit", or lamports). `unset`
 * refuses every reservation (`limits_missing`); `none` skips only that cap. There is no per-day reservation count any more:
 * settled entries are kept individually for 60 minutes (beyond the 30-minute evidence horizon, so any replay of a
 * reservation id inside it is still refused), then folded into a per-day aggregate at the next reservation. An open
 * (`reserved`) entry is never folded, so F2 and SF2 holds keep blocking new buys on the wallet with or without a cap; nor is a
 * settled entry a non-terminal or released journal attempt still references (the caller's `keep`), so its close-out or settlement
 * still finds it.
 * Schema v1 snapshots are read in memory (v1 caps are two amounts); the next write is v2, which an older runner refuses
 * (it holds the ledger: fail closed).
 *
 * A2 T5 (plan A2 section 2.3): schema v3 adds the guardrail usage block (private-guardrail-usage.ts) and its tag (purpose
 * `guardrail_usage`, re-computed at every write that changes the block). v3 is written only when a sealed guardrails latch seeds the block
 * (`seedUsage`, the daemon's seal paths) or the owner rebuilds it; until then a v2 ledger is read and written byte for byte as before, and
 * the reservation records never change shape (the buy's mint rides in the block). A v3 ledger:
 * - `reserve` applies the sealed latch (the `guardrails` hooks, read inside the one synchronous section): per trade, open trades, open SOL,
 *   bankroll, per day, in that order; the legacy caps are not read. An unsealed latch, or no hooks at all (an older caller), refuses
 *   `guardrails_unsealed`; a missing or broken block refuses `usage_unavailable` (the builds report state_unavailable). D3 F6: the hooks'
 *   `legacy` (no latch recorded and no guardrails record) applies the legacy caps on a v3 ledger too, so a seed whose seal never followed
 *   (or a deleted guardrails file under a build with the switch off) does not hold legacy buys for good; the block is kept as it is.
 * - `commit` and `release` keep the block in step; when its tag cannot be computed or checked (a locked wallet) a commit refuses
 *   `usage_unavailable` BEFORE any write (retryable; the slot is never held for it). D3 F1: a release then still writes the reservation's
 *   transition and leaves the block as it is (its stale uncommitted entry over-counts, the safe side), so a one-shot release of a
 *   never-signed buy never keeps its wallet busy; the next verified write drops every uncommitted entry whose reservation is released.
 *   A block whose tag or sums do not verify is left as it is (the reservation still settles): only the owner's `rebuild_usage` replaces it.
 * - folds and realizations never refuse an exit: they change a verified block or nothing. D3 F7: one that meets a block it cannot check
 *   (a locked wallet) is queued in memory and applied at the next verified write (a restart loses the queue: the over-count side).
 * The file cap is 256 KB for v3 (T0 (9): the reservations alone can approach 96 KB); a v1/v2 file keeps the 96 KB cap exactly as before,
 * at read (D3 F8) and at write. */
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { OwnedJsonSnapshot } from "./owned-json-snapshot.js";
import { isId, isRecord, isTimestamp } from "./protocol.js";
import { isSolanaAddress } from "./solana-base58.js";
import { parsePrivateCapBasis, parsePrivateCapChoice, parsePrivateCapSetting, privateCapBasisMatches, privateCapsAnswered,
  privateSpendRemaining, validPrivateCapPair, PRIVATE_SPEND_CAP_MAX_LAMPORTS, type PrivateCapBasis, type PrivateCapChoice,
  type PrivateCapSetting, type PrivateSpendRemaining } from "./private-spend-cap.js";
import { addRunnerAgent } from "./agent-roster.js";
import { parsePrivateKernelCap, privateKernelCapNext, PRIVATE_KERNEL_LIMIT_KEYS, type PrivateKernelLimits } from "./private-kernel-limits.js";
import { parsePrivateGuardrailUsage, privateUsageCommit, privateUsageConsistent, privateUsageFold, privateUsageNetLoss, privateUsageOpenCost,
  privateUsageOpenTrades, privateUsageRealize, privateUsageRefusal, privateUsageRelease, privateUsageReserve, privateUsageSeed, privateUsageSync,
  privateUsageTagFields, PRIVATE_USAGE_MAX_OPEN_ENTRIES, type PrivateGuardrailUsage, type PrivateUsageFold, type PrivateUsageHolding,
  type PrivateUsageLatch } from "./private-guardrail-usage.js";

/** Mirrors the backend's hard daily backstop (LOCAL_AGENT_DAILY_CAP_MAX_LAMPORTS, 10 SOL); it applies only to amount caps. */
export const PRIVATE_SPEND_DAILY_CAP_MAX_LAMPORTS = PRIVATE_SPEND_CAP_MAX_LAMPORTS;
/** A settled entry stays individually addressable this long (beyond LOCAL_AGENT_EXECUTION_EVIDENCE_TTL_MS, 30 minutes). */
export const PRIVATE_SPEND_SETTLED_RETENTION_MS = 60 * 60_000;
const MAX_LEDGER_BYTES = 96 * 1024;
/** A2 T5: the cap of a v3 snapshot (the file store's cap; a v2 write is still checked against MAX_LEDGER_BYTES). */
export const PRIVATE_SPEND_MAX_LEDGER_BYTES_V3 = 256 * 1024;
const MAX_ENTRIES = 160;
const TAG = /^[0-9a-f]{64}$/;
const MAX_AGGREGATES = 4;
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HEX = /^[0-9a-f]{64}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const PRIVATE_SPEND_ERRORS = ["invalid_request", "unknown_agent", "limits_missing", "revision_conflict", "per_trade_cap_exceeded",
  "daily_cap_exceeded", "reservation_capacity_exhausted", "wallet_busy", "reservation_conflict", "reservation_released",
  "reservation_committed", "reservation_missing", "clock_rollback", "state_unavailable", "closing",
  // A2 T5 (plan section 2.3): the three new limits, the latch refusals, and the usage block's own codes.
  "open_trades_cap_exceeded", "open_exposure_cap_exceeded", "bankroll_exceeded", "guardrails_unsealed", "guardrails_check_unavailable",
  "usage_unavailable", "usage_entry_missing", "usage_entry_tracked"] as const;
export type PrivateSpendErrorCode = typeof PRIVATE_SPEND_ERRORS[number];
export class PrivateSpendLedgerError extends Error {
  constructor(readonly code: PrivateSpendErrorCode) { super(`Local spend ledger ${code}`); this.name = "PrivateSpendLedgerError"; }
}
function fail(code: PrivateSpendErrorCode = "invalid_request"): never { throw new PrivateSpendLedgerError(code); }

/** Owner caps. Revision 0 is "never answered": both caps `unset`, no basis. A saved revision has both caps answered. Stage K
 * (D-20261128-06, private-kernel-limits.ts): the optional `openTotal` and `dailyLoss` amounts, present only when set (a ledger without them
 * is read and written byte for byte as before); `openTotal` is at least an amount per-trade cap. */
export interface PrivateSpendLimits extends PrivateKernelLimits {
  revision: number; perTrade: PrivateCapSetting; daily: PrivateCapSetting;
  perTradeBasis: PrivateCapBasis | null; dailyBasis: PrivateCapBasis | null; updatedAt: number;
}
/** Stage K (D-20261202-02): `openTotal` / `dailyLoss` omitted keep the stored value, `none` clears it, an amount sets it. */
export interface PrivateSpendLimitsInput {
  expectedRevision: number; perTrade: PrivateCapChoice; daily: PrivateCapChoice;
  perTradeBasis: PrivateCapBasis | null; dailyBasis: PrivateCapBasis | null;
  openTotal?: PrivateCapChoice; dailyLoss?: PrivateCapChoice;
}
export type PrivateSpendState = "reserved" | "committed" | "released";
export interface PrivateSpendReservation {
  reservationId: string; walletAddress: string; utcDay: string; amountLamports: string; state: PrivateSpendState;
  jobId: string; planDigest: string; assessmentDigest: string; requestDigest: string;
  reservedAt: number; settledAt: number | null; reason: string | null;
}
/** Settled entries older than the retention, folded per UTC day (only today's day is kept). */
export interface PrivateSpendDayAggregate { utcDay: string; committedLamports: string; committedCount: number; releasedCount: number }
export interface PrivateSpendReserveInput {
  reservationId: string; walletAddress: string; amountLamports: string;
  jobId: string; planDigest: string; assessmentDigest: string; requestDigest: string;
}
export interface PrivateSpendStatus {
  agentId: string; limits: PrivateSpendLimits; configured: boolean; utcDay: string; spentLamports: string; reservedLamports: string;
  remaining: PrivateSpendRemaining; open: readonly PrivateSpendReservation[];
}
interface Snapshot {
  schemaVersion: 2 | 3; localProfileId: string; agentId: string; limits: PrivateSpendLimits;
  /** Highest wall-clock time any write observed; a later write earlier than this is a clock rollback. */
  lastObservedAt: number; reservations: PrivateSpendReservation[]; aggregates: PrivateSpendDayAggregate[];
  /** A2 T5: schema v3 only (both present together). `usageTag` null: written while the tag could not be computed (never by this build's
   * writers, which refuse first) or a rebuild input; such a block is broken. */
  usage?: PrivateGuardrailUsage; usageTag?: string | null;
}
/** A2 T5: what the reservation applies, read by the daemon inside the reservation's synchronous section (private-spend-ledger hooks).
 * `legacy`: no guardrails latch (today's caps); `check_unavailable`: switched on and this run's recovery read has not answered;
 * `unsealed`: a guardrails latch or record exists but cannot be verified; `latched`: the sealed record and its effective limits. */
export type PrivateSpendGuardrailsState = { mode: "legacy" } | { mode: "check_unavailable" } | { mode: "unsealed" } | { mode: "latched"; latch: PrivateUsageLatch };
export interface PrivateSpendGuardrailsHooks {
  read(agentId: string): PrivateSpendGuardrailsState;
  /** privateHeldMints of the agent (null or a throw: unknown, every guarded buy refuses state_unavailable). */
  heldMints(agentId: string): ReadonlySet<string> | null;
  /** The keystore's `guardrail_usage` tag of the unlocked trading wallet (throws when locked or missing). */
  tag(agentId: string, fields: readonly string[]): string;
  verify(agentId: string, fields: readonly string[], tag: string): boolean;
}
/** A2 T5: one open position a seed or rebuild counts (its entry reservation, cost, units and exits so far). */
export interface PrivateSpendUsagePosition { reservationId: string; mint: string; costLamports: bigint; originalUnits: bigint; remainingUnits: bigint; exits: number }
/** A2 T5: the holdings of a seed or rebuild: open positions and pending buys (a buy attempt that has opened no position yet, with its
 * journaled gross amount: D3 F2, the cost when its reservation is gone). Reserved reservations of the ledger that neither names are added
 * with an unknown mint. */
export interface PrivateSpendUsageHoldings {
  positions: readonly PrivateSpendUsagePosition[]; buys: readonly { reservationId: string; mint: string; amountLamports: bigint }[];
}
/** A2 T5: the owner-facing usage summary (null fields: no block). */
export interface PrivateSpendUsageView {
  state: "ready" | "broken"; openLamports: string; openTrades: number; netLossLamports: string; exhausted: boolean; entries: number;
}
const UNSET_LIMITS: PrivateSpendLimits = Object.freeze({ revision: 0, perTrade: Object.freeze({ kind: "unset" as const }),
  daily: Object.freeze({ kind: "unset" as const }), perTradeBasis: null, dailyBasis: null, updatedAt: 0 });

function u64(value: unknown, minimum = 0n): bigint {
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]{0,19})$/.test(value)) fail();
  const result = BigInt(value); if (result < minimum || result > (1n << 64n) - 1n) fail(); return result;
}
function exact(value: unknown, keys: readonly string[]): asserts value is Record<string, unknown> {
  if (!isRecord(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail();
  const fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(fields, key))
    || Object.values(fields).some((field) => !("value" in field) || !field.enumerable)) fail();
}
function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) fail();
  return value;
}
export function privateSpendUtcDay(nowMs: number): string {
  if (!isTimestamp(nowMs) || !Number.isFinite(new Date(nowMs).getTime())) fail();
  return new Date(nowMs).toISOString().slice(0, 10);
}
/** The backend idempotency key: one UUIDv4-shaped id per (agent, job, plan, assessment). A retry of the same assessed plan
 * reuses it and gets the same server reservation and unsigned message; a re-assessment is a distinct reservation. */
export function privateSpendReservationId(input: { localProfileId: string; agentId: string; jobId: string; planDigest: string; assessmentDigest: string }): string {
  if (![input.localProfileId, input.agentId, input.jobId].every(isId) || !HEX.test(input.planDigest) || !HEX.test(input.assessmentDigest)) fail();
  const hex = createHash("sha256").update(JSON.stringify(["balchemy.local-agent.spend-reservation.v1", input.localProfileId, input.agentId,
    input.jobId, input.planDigest, input.assessmentDigest]), "utf8").digest("hex");
  const variant = "89ab"[Number.parseInt(hex[16]!, 16) & 3]!;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
function cap<T>(read: () => T): T { try { return read(); } catch { return fail(); } }
/** Stage K (D-20261202-02): the kernel limits a `limits_set` saves over `stored` (omitted keeps, `none` clears, an amount sets); only the
 * keys that end up set. Throws on an invalid amount. */
export function privateSpendKernelNext(stored: PrivateKernelLimits, frame: { openTotal?: PrivateCapChoice; dailyLoss?: PrivateCapChoice }): PrivateKernelLimits {
  const openTotal = privateKernelCapNext(stored.openTotal, frame.openTotal);
  const dailyLoss = privateKernelCapNext(stored.dailyLoss, frame.dailyLoss);
  return { ...(openTotal ? { openTotal } : {}), ...(dailyLoss ? { dailyLoss } : {}) };
}
/** v2 limits: revision 0 <=> both unset (no basis, updatedAt 0); a saved revision has two answered caps that form a valid pair. Stage K: a
 * saved revision may carry `openTotal` (at least an amount per-trade cap) and `dailyLoss`, each an amount. */
function parseLimits(value: unknown): PrivateSpendLimits {
  const kernelKeys = isRecord(value) ? PRIVATE_KERNEL_LIMIT_KEYS.filter((key) => Object.hasOwn(value, key)) : [];
  exact(value, ["revision", "perTrade", "daily", "perTradeBasis", "dailyBasis", "updatedAt", ...kernelKeys]);
  const perTrade = cap(() => parsePrivateCapSetting(value.perTrade, { allowUnset: true }));
  const daily = cap(() => parsePrivateCapSetting(value.daily, { allowUnset: true }));
  const perTradeBasis = cap(() => parsePrivateCapBasis(value.perTradeBasis)), dailyBasis = cap(() => parsePrivateCapBasis(value.dailyBasis));
  const revision = count(value.revision);
  if (!isTimestamp(value.updatedAt)) fail();
  if (revision === 0) {
    if (perTrade.kind !== "unset" || daily.kind !== "unset" || perTradeBasis || dailyBasis || value.updatedAt !== 0) fail();
  } else if (!validPrivateCapPair(perTrade, daily) || !privateCapBasisMatches(perTrade, perTradeBasis) || !privateCapBasisMatches(daily, dailyBasis)
    || [perTradeBasis, dailyBasis].some((basis) => basis && basis.observedAt > (value.updatedAt as number))) fail();
  if (revision === 0 && kernelKeys.length > 0) fail();
  const openTotal = kernelKeys.includes("openTotal") ? cap(() => parsePrivateKernelCap(value.openTotal)) : undefined;
  const dailyLoss = kernelKeys.includes("dailyLoss") ? cap(() => parsePrivateKernelCap(value.dailyLoss)) : undefined;
  if (openTotal && perTrade.kind === "lamports" && BigInt(openTotal.lamports) < BigInt(perTrade.lamports)) fail();
  return { revision, perTrade, daily, perTradeBasis, dailyBasis, updatedAt: value.updatedAt,
    ...(openTotal ? { openTotal } : {}), ...(dailyLoss ? { dailyLoss } : {}) };
}
/** v1 limits (null or two amounts) read as v2 in memory. */
function parseLimitsV1(value: unknown): PrivateSpendLimits {
  if (value === null) return UNSET_LIMITS;
  exact(value, ["revision", "perTradeCapLamports", "dailyCapLamports", "updatedAt"]);
  return parseLimits({ revision: value.revision, perTrade: { kind: "lamports", lamports: value.perTradeCapLamports },
    daily: { kind: "lamports", lamports: value.dailyCapLamports }, perTradeBasis: null, dailyBasis: null, updatedAt: value.updatedAt });
}
function parseReservation(value: unknown): PrivateSpendReservation {
  exact(value, ["reservationId", "walletAddress", "utcDay", "amountLamports", "state", "jobId", "planDigest", "assessmentDigest",
    "requestDigest", "reservedAt", "settledAt", "reason"]);
  const v = value;
  u64(v.amountLamports, 1n);
  if (typeof v.reservationId !== "string" || !UUID4.test(v.reservationId) || !isSolanaAddress(v.walletAddress) || !isId(v.jobId)
    || ![v.planDigest, v.assessmentDigest, v.requestDigest].every((item) => typeof item === "string" && HEX.test(item))
    || !isTimestamp(v.reservedAt) || v.utcDay !== privateSpendUtcDay(v.reservedAt)
    || (v.state === "reserved" ? v.settledAt !== null || v.reason !== null
      : (v.state !== "committed" && v.state !== "released") || !isTimestamp(v.settledAt) || v.settledAt < v.reservedAt
        || typeof v.reason !== "string" || !/^[a-z0-9_:]{1,96}$/.test(v.reason))) fail();
  return { reservationId: v.reservationId, walletAddress: v.walletAddress, utcDay: v.utcDay as string, amountLamports: v.amountLamports as string,
    state: v.state as PrivateSpendState, jobId: v.jobId, planDigest: v.planDigest as string, assessmentDigest: v.assessmentDigest as string,
    requestDigest: v.requestDigest as string, reservedAt: v.reservedAt, settledAt: v.settledAt as number | null, reason: v.reason as string | null };
}
function parseAggregate(value: unknown): PrivateSpendDayAggregate {
  exact(value, ["utcDay", "committedLamports", "committedCount", "releasedCount"]);
  u64(value.committedLamports);
  if (typeof value.utcDay !== "string" || !DAY.test(value.utcDay)) fail();
  return { utcDay: value.utcDay, committedLamports: value.committedLamports as string, committedCount: count(value.committedCount),
    releasedCount: count(value.releasedCount) };
}
function parseSnapshot(value: unknown, scope: { localProfileId: string; agentId: string }): Snapshot {
  if (!isRecord(value)) fail();
  const v1 = value.schemaVersion === 1, v3 = value.schemaVersion === 3;
  const v2Keys = ["schemaVersion", "localProfileId", "agentId", "limits", "lastObservedAt", "reservations", "aggregates"];
  exact(value, v1 ? ["schemaVersion", "localProfileId", "agentId", "limits", "lastObservedAt", "reservations"]
    : v3 ? [...v2Keys, "usage", "usageTag"] : v2Keys);
  if ((!v1 && !v3 && value.schemaVersion !== 2) || value.localProfileId !== scope.localProfileId || value.agentId !== scope.agentId
    || !isTimestamp(value.lastObservedAt) || !Array.isArray(value.reservations) || value.reservations.length > MAX_ENTRIES) fail();
  const limits = v1 ? parseLimitsV1(value.limits) : parseLimits(value.limits);
  const reservations = (value.reservations as unknown[]).map(parseReservation);
  const aggregates = v1 ? [] : (Array.isArray(value.aggregates) && value.aggregates.length <= MAX_AGGREGATES ? value.aggregates : fail()).map(parseAggregate);
  if (new Set(reservations.map((item) => item.reservationId)).size !== reservations.length
    || new Set(aggregates.map((item) => item.utcDay)).size !== aggregates.length
    || reservations.some((item) => item.reservedAt > (value.lastObservedAt as number) || (item.settledAt ?? 0) > (value.lastObservedAt as number))
    || limits.updatedAt > (value.lastObservedAt as number)) fail();
  // At most one unfinished swap per wallet, ever.
  const open = reservations.filter((item) => item.state === "reserved").map((item) => item.walletAddress);
  if (new Set(open).size !== open.length) fail();
  const base = { localProfileId: scope.localProfileId, agentId: scope.agentId, limits, lastObservedAt: value.lastObservedAt, reservations, aggregates };
  if (!v3) return { schemaVersion: 2, ...base };
  let usage: PrivateGuardrailUsage;
  try { usage = parsePrivateGuardrailUsage(value.usage); } catch { return fail(); }
  if (value.usageTag !== null && (typeof value.usageTag !== "string" || !TAG.test(value.usageTag))) fail();
  return { schemaVersion: 3, ...base, usage, usageTag: value.usageTag as string | null };
}
/** Folds settled entries older than the retention into today's aggregate (earlier days are simply dropped) and drops
 * aggregates of earlier days. A `reserved` entry is never folded, and neither is one in `keep` (C2: a settled reservation a
 * still-open submission attempt references; its owner close-out or buy settlement reads it again). D3 F1: on a v3 ledger, neither is a
 * reservation an uncommitted usage entry still names (the next verified write reads its state to drop the entry). */
function compact(snapshot: Snapshot, nowMs: number, keep: ReadonlySet<string>): Snapshot {
  const day = privateSpendUtcDay(nowMs);
  const today = snapshot.aggregates.find((item) => item.utcDay === day);
  let committed = BigInt(today?.committedLamports ?? "0"), committedCount = today?.committedCount ?? 0, releasedCount = today?.releasedCount ?? 0;
  const kept: PrivateSpendReservation[] = [];
  const named = new Set((snapshot.usage?.entries ?? []).filter((item) => !item.committed).map((item) => item.reservationId));
  for (const item of snapshot.reservations) {
    if (item.state === "reserved" || item.settledAt === null || keep.has(item.reservationId) || named.has(item.reservationId)
      || nowMs - item.settledAt < PRIVATE_SPEND_SETTLED_RETENTION_MS) {
      kept.push(item); continue;
    }
    if (item.utcDay !== day) continue;
    if (item.state === "committed") { committed += BigInt(item.amountLamports); committedCount += 1; } else releasedCount += 1;
  }
  const folded = committedCount + releasedCount > 0;
  return { ...snapshot, reservations: kept,
    aggregates: folded ? [{ utcDay: day, committedLamports: committed.toString(), committedCount, releasedCount }] : [] };
}
function usedToday(snapshot: Snapshot, day: string): { spent: bigint; reserved: bigint } {
  const today = snapshot.reservations.filter((item) => item.utcDay === day);
  const sum = (state: PrivateSpendState): bigint => today.filter((item) => item.state === state).reduce((total, item) => total + BigInt(item.amountLamports), 0n);
  const folded = BigInt(snapshot.aggregates.find((item) => item.utcDay === day)?.committedLamports ?? "0");
  return { spent: sum("committed") + folded, reserved: sum("reserved") };
}
function freeze<T>(value: T): T {
  if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); } return value;
}
export function privateSpendFiles(agentId: string): { snapshotFile: string; markerFile: string } {
  const stem = `spend-ledger-${createHash("sha256").update(agentId, "utf8").digest("hex")}`;
  return { snapshotFile: `${stem}.json`, markerFile: `${stem}.initialized` };
}

export interface PrivateSpendLedgerOptions {
  directory: string; localProfileId: string; agentIds: readonly string[];
  /** Existing daemon writer capability; this ledger never creates a second lock. */
  assertAvailable(): void;
  /** A2 T5: the guardrails latch, held mints and the usage tag (the daemon). Absent: every reservation is legacy, and a v3 ledger refuses. */
  guardrails?: PrivateSpendGuardrailsHooks;
}
type Slot = { kind: "held" } | { kind: "open"; storage: OwnedJsonSnapshot<Snapshot> };
type UsageState = { kind: "none" } | { kind: "broken"; usage: PrivateGuardrailUsage } | { kind: "valid"; usage: PrivateGuardrailUsage };
/** D3 F7: a fold or realization that met a block it could not check (in memory, per agent, oldest first). */
type PendingUsage = { kind: "fold"; fold: PrivateUsageFold } | { kind: "realize"; reservationId: string };
/** D3 F7: the queue bound per agent (the oldest is dropped past it: that one stays over-counted, the safe side). */
const MAX_PENDING_USAGE = 256;
const usageUnavailable = (error: unknown): boolean => error instanceof PrivateSpendLedgerError && error.code === "usage_unavailable";

export class PrivateSpendLedger {
  readonly #options: PrivateSpendLedgerOptions;
  readonly #agentIds: string[];
  readonly #slots = new Map<string, Slot>();
  readonly #pending = new Map<string, PendingUsage[]>();
  #closed = false;

  constructor(options: PrivateSpendLedgerOptions) {
    if (!isRecord(options) || typeof options.directory !== "string" || !path.isAbsolute(options.directory) || !isId(options.localProfileId)
      || !Array.isArray(options.agentIds) || options.agentIds.some((id) => !isId(id)) || typeof options.assertAvailable !== "function"
      || (options.guardrails !== undefined && (!isRecord(options.guardrails) || typeof options.guardrails.read !== "function"
        || typeof options.guardrails.heldMints !== "function" || typeof options.guardrails.tag !== "function" || typeof options.guardrails.verify !== "function"))) fail();
    this.#agentIds = [...options.agentIds]; this.#options = { ...options, directory: path.resolve(options.directory), agentIds: this.#agentIds };
  }
  /** Owner decision of 19 Nov 2026 (agent-roster.ts): an agent added to the running daemon. Only extends this instance's agent list;
   * nothing of another agent is read, rebuilt or reset. Idempotent; throws (changing nothing) on an invalid id or past 64 agents. */
  addAgent(agentId: string): void { addRunnerAgent(this.#agentIds, agentId); }

  /** A2 T5: the usage summary (read only, creates no file). null: no block (a v1/v2 ledger or none). Throws `usage_unavailable` when the
   * tag cannot be checked (a locked wallet). */
  usageView(agentId: string): PrivateSpendUsageView | null {
    const snapshot = this.#read(agentId, false);
    if (!snapshot) return null;
    const state = this.#usageState(agentId, snapshot);
    if (state.kind === "none") return null;
    const usage = state.usage;
    return freeze({ state: state.kind === "valid" ? "ready" : "broken", openLamports: privateUsageOpenCost(usage).toString(),
      openTrades: privateUsageOpenTrades(usage, new Set()).count, netLossLamports: privateUsageNetLoss(usage).toString(), exhausted: usage.exhausted,
      entries: usage.entries.length });
  }
  /** A2 T7: the committed entries of a VERIFIED block that still carry open cost (read only, creates no file): the candidates the owner
   * may close with `settle_unaccounted` once no open position carries them. null: no block, or one that does not verify. Throws
   * `usage_unavailable` when the tag cannot be checked (a locked wallet). */
  usageOpenEntries(agentId: string): { reservationId: string; mint: string | null; openLamports: string }[] | null {
    const snapshot = this.#read(agentId, false);
    if (!snapshot) return null;
    const state = this.#usageState(agentId, snapshot);
    if (state.kind !== "valid") return null;
    return state.usage.entries.filter((entry) => entry.committed && BigInt(entry.cost) > BigInt(entry.closedCost))
      .map((entry) => ({ reservationId: entry.reservationId, mint: entry.mint, openLamports: (BigInt(entry.cost) - BigInt(entry.closedCost)).toString() }));
  }
  /** A2 T5: the block against the sealed latch (the daemon's `guardrailsUsageReady`): `ready` (verified, consistent and counting under this
   * latch; a block of an earlier record or another binding is moved to it first, with the K2 reset, in one write), `missing` (no block:
   * a v2 ledger under a latch), `broken` (tag or sums), `newer` (the block counts under a later record of this binding than the latch) or
   * `unavailable` (cannot be read, checked or written now). Creates no file. Never throws. */
  syncUsage(agentId: string, latch: PrivateUsageLatch, nowMs: number): "ready" | "missing" | "broken" | "newer" | "unavailable" {
    try {
      if (!this.#read(agentId, false)) return "missing";
      const applied: PendingUsage[] = [];
      const result = this.#mutate(agentId, nowMs, true, (snapshot, at): { next: Snapshot | undefined; result: "ready" | "missing" | "broken" | "newer" } => {
        const state = this.#usageState(agentId, snapshot);
        if (state.kind !== "valid") return { next: undefined, result: state.kind === "none" ? "missing" : "broken" };
        // D3 F1/F7: the verified block is brought up to date first (folds of the earlier record before any K2 reset).
        const normal = this.#normalized(agentId, snapshot, state.usage, applied);
        const synced = privateUsageSync(normal.usage, latch, at);
        if (synced === "newer") { applied.length = 0; return { next: undefined, result: "newer" }; }
        return { next: synced.changed || normal.changed ? this.#withUsage(agentId, snapshot, synced.usage) : undefined, result: "ready" };
      });
      this.#drain(agentId, applied);
      return result;
    } catch { return "unavailable"; }
  }
  /** A2 T5: the block a first latch starts with (the daemon's seal paths call it right BEFORE sealing the first guardrails record, so a
   * crash in between leaves a block that the retried seal keeps). Every holding counts at its open share, realized 0. An existing block is
   * kept as it is (`kept`; the sync moves it to the latch). Refuses `usage_unavailable` when the tag cannot be computed. */
  seedUsage(agentId: string, latch: PrivateUsageLatch, holdings: PrivateSpendUsageHoldings, nowMs: number): "seeded" | "kept" {
    return this.#mutate(agentId, nowMs, true, (snapshot, at): { next: Snapshot | undefined; result: "seeded" | "kept" } => {
      if (snapshot.schemaVersion === 3) return { next: undefined, result: "kept" };
      const usage = privateUsageSeed(latch, this.#holdings(snapshot, holdings, false), at, false);
      return { next: this.#withUsage(agentId, snapshot, usage), result: "seeded" };
    });
  }
  /** A2 T5 `rebuild_usage` (the owner's passphrase, plan section 2.3): a new block from every open position and pending buy at FULL cost,
   * united with the entries of the old block (even one whose tag no longer verifies), the bankroll counted as spent and the block marked
   * exhausted: new buys return only with a new bankroll signature (K2), or at once when the bankroll is `none`. Never counts less. */
  rebuildUsage(agentId: string, latch: PrivateUsageLatch, holdings: PrivateSpendUsageHoldings, nowMs: number): PrivateSpendUsageView {
    this.#mutate(agentId, nowMs, true, (snapshot, at) => {
      // The old entries: an uncommitted one is kept only while its reservation is still reserved (released: a proven non-spend), and
      // one whose reservation is gone counts as committed (it can then be settled as a loss).
      const states = new Map(snapshot.reservations.map((item) => [item.reservationId, item.state]));
      const prior = (snapshot.usage?.entries ?? []).flatMap((item) => {
        if (item.committed) return [item];
        const own = states.get(item.reservationId);
        return own === "released" ? [] : own === "reserved" ? [item] : [{ ...item, committed: true }];
      });
      const usage = privateUsageSeed(latch, this.#holdings(snapshot, holdings, true), at, true, prior);
      return { next: this.#withUsage(agentId, snapshot, usage), result: null };
    });
    const view = this.usageView(agentId);
    if (!view) fail("state_unavailable");
    return view;
  }
  /** A2 T5: one proven exit folded into its entry (the position ledger's exit hook, before the position write). A missing or broken block,
   * or an exit index already folded, changes nothing. Throws only what the write throws (the caller never lets that stop an exit). D3 F7:
   * a block that cannot be checked now (`usage_unavailable`, a locked wallet) queues the fold for the next verified write, then throws. */
  foldExit(agentId: string, fold: PrivateUsageFold, nowMs: number): boolean {
    if (!this.#read(agentId, false)) return false;
    const applied: PendingUsage[] = [];
    let result: boolean;
    try {
      result = this.#mutate(agentId, nowMs, true, (snapshot) => {
        const state = this.#usageState(agentId, snapshot);
        if (state.kind !== "valid") return { next: undefined, result: false };
        const normal = this.#normalized(agentId, snapshot, state.usage, applied);
        const next = privateUsageFold(normal.usage, fold);
        return { next: next || normal.changed ? this.#withUsage(agentId, snapshot, next ?? normal.usage) : undefined, result: next !== undefined };
      });
    } catch (error: unknown) {
      if (usageUnavailable(error)) this.#queue(agentId, { kind: "fold", fold: structuredClone(fold) });
      throw error;
    }
    this.#drain(agentId, applied);
    return result;
  }
  /** A2 T5: spend that will never become a position (T0 (8): the owner close-out, a released buy Balchemy later completed, a completed buy
   * with an observed copy, a buy the owner took off management): its whole open cost becomes realized cost, once. Without an entry, a
   * committed or released reservation's amount is counted. A missing or broken block changes nothing. D3 F7: a block that cannot be checked
   * now queues the realization for the next verified write, then throws `usage_unavailable`. */
  realizeUnpositioned(agentId: string, reservationId: string, nowMs: number): boolean {
    if (typeof reservationId !== "string" || !UUID4.test(reservationId)) fail();
    if (!this.#read(agentId, false)) return false;
    const applied: PendingUsage[] = [];
    let result: boolean;
    try {
      result = this.#mutate(agentId, nowMs, true, (snapshot) => {
        const state = this.#usageState(agentId, snapshot);
        if (state.kind !== "valid") return { next: undefined, result: false };
        const normal = this.#normalized(agentId, snapshot, state.usage, applied);
        const next = privateUsageRealize(normal.usage, reservationId, this.#settledAmount(snapshot, reservationId));
        return { next: next || normal.changed ? this.#withUsage(agentId, snapshot, next ?? normal.usage) : undefined, result: next !== undefined };
      });
    } catch (error: unknown) {
      if (usageUnavailable(error)) this.#queue(agentId, { kind: "realize", reservationId });
      throw error;
    }
    this.#drain(agentId, applied);
    return result;
  }
  /** A2 T5 `settle_unaccounted` (the owner's passphrase; the daemon has checked no open position carries it): a committed entry the
   * position ledger does not track is closed as a loss (its whole open cost realized). `usage_entry_missing` / `usage_entry_tracked` (still
   * a reserved, in-flight buy) / `usage_unavailable` (no verified block). */
  settleUnaccounted(agentId: string, reservationId: string, nowMs: number): PrivateSpendUsageView {
    if (typeof reservationId !== "string" || !UUID4.test(reservationId)) fail();
    const applied: PendingUsage[] = [];
    this.#mutate(agentId, nowMs, true, (snapshot) => {
      const state = this.#usageState(agentId, snapshot);
      if (state.kind !== "valid") fail("usage_unavailable");
      const usage = this.#normalized(agentId, snapshot, state.usage, applied).usage;
      const entry = usage.entries.find((item) => item.reservationId === reservationId);
      if (!entry) fail("usage_entry_missing");
      if (!entry.committed) fail("usage_entry_tracked");
      const next = privateUsageRealize(usage, reservationId, null);
      if (!next) fail("usage_entry_missing");
      return { next: this.#withUsage(agentId, snapshot, next), result: null };
    });
    this.#drain(agentId, applied);
    const view = this.usageView(agentId);
    if (!view) fail("state_unavailable");
    return view;
  }

  /** Read-only; an unconfigured agent's status creates no file. Today's use includes folded settled entries. */
  status(agentId: string, nowMs: number): PrivateSpendStatus {
    const day = privateSpendUtcDay(nowMs);
    const snapshot = this.#read(agentId, false);
    const limits = snapshot?.limits ?? UNSET_LIMITS;
    const { spent, reserved } = snapshot ? usedToday(snapshot, day) : { spent: 0n, reserved: 0n };
    return freeze({ agentId, limits: structuredClone(limits), configured: privateCapsAnswered(limits.perTrade, limits.daily), utcDay: day,
      spentLamports: spent.toString(), reservedLamports: reserved.toString(), remaining: privateSpendRemaining(limits.daily, spent + reserved),
      open: (snapshot?.reservations ?? []).filter((item) => item.state === "reserved").map((item) => ({ ...item })) });
  }
  reservation(agentId: string, reservationId: string): PrivateSpendReservation | undefined {
    const found = this.#read(agentId, false)?.reservations.find((item) => item.reservationId === reservationId);
    return found ? freeze({ ...found }) : undefined;
  }

  /** Owner-confirmed caps with a revision CAS (the only cap writer; reached only from the owner's `private_arming limits_set`).
   * Each cap is `none` or an amount, never `unset`; a basis must reproduce its amount. Lowering below today's usage is allowed
   * and simply refuses new reservations. Raising or removing a cap needs the owner's wallet signature once S6 ships. */
  configure(agentId: string, input: PrivateSpendLimitsInput, nowMs: number): PrivateSpendLimits {
    const kernelKeys = isRecord(input) ? PRIVATE_KERNEL_LIMIT_KEYS.filter((key) => Object.hasOwn(input, key)) : [];
    exact(input, ["expectedRevision", "perTrade", "daily", "perTradeBasis", "dailyBasis", ...kernelKeys]);
    if (typeof input.expectedRevision !== "number" || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) fail();
    const perTrade = cap(() => parsePrivateCapChoice(input.perTrade)), daily = cap(() => parsePrivateCapChoice(input.daily));
    const perTradeBasis = cap(() => parsePrivateCapBasis(input.perTradeBasis)), dailyBasis = cap(() => parsePrivateCapBasis(input.dailyBasis));
    const openTotal = input.openTotal === undefined ? undefined : cap(() => parsePrivateCapChoice(input.openTotal));
    const dailyLoss = input.dailyLoss === undefined ? undefined : cap(() => parsePrivateCapChoice(input.dailyLoss));
    return this.#mutate(agentId, nowMs, false, (snapshot) => {
      if (snapshot.limits.revision !== input.expectedRevision) fail("revision_conflict");
      // D-20261202-02: the same merge the socket gate compared (privateSpendKernelNext), under this revision CAS.
      const kernel = cap(() => privateSpendKernelNext(snapshot.limits, { openTotal, dailyLoss }));
      const limits = parseLimits({ revision: input.expectedRevision + 1, perTrade, daily, perTradeBasis, dailyBasis, updatedAt: nowMs, ...kernel });
      return { next: { ...snapshot, limits }, result: limits };
    });
  }

  /** Atomic check-and-reserve. Idempotent for the same id and facts while reserved; never re-opens a terminal one. `keep` (C2): the
   * reservation ids compaction must not fold (privateSubmissionKeptReservations of the agent's journal). */
  reserve(agentId: string, input: PrivateSpendReserveInput, nowMs: number, keep: readonly string[] = [],
    guard?: { mint: string }): { reservation: PrivateSpendReservation; replayed: boolean } {
    exact(input, ["reservationId", "walletAddress", "amountLamports", "jobId", "planDigest", "assessmentDigest", "requestDigest"]);
    const amount = u64(input.amountLamports, 1n);
    if (typeof input.reservationId !== "string" || !UUID4.test(input.reservationId) || !isSolanaAddress(input.walletAddress) || !isId(input.jobId)
      || ![input.planDigest, input.assessmentDigest, input.requestDigest].every((item) => typeof item === "string" && HEX.test(item))
      || !Array.isArray(keep) || keep.some((id) => typeof id !== "string")) fail();
    const kept = new Set(keep);
    const day = privateSpendUtcDay(nowMs);
    const applied: PendingUsage[] = [];
    const reserved = this.#mutate(agentId, nowMs, false, (snapshot): { next: Snapshot | undefined; result: { reservation: PrivateSpendReservation; replayed: boolean } } => {
      const existing = snapshot.reservations.find((item) => item.reservationId === input.reservationId);
      if (existing) {
        if (existing.walletAddress !== input.walletAddress || existing.amountLamports !== input.amountLamports || existing.jobId !== input.jobId
          || existing.planDigest !== input.planDigest || existing.assessmentDigest !== input.assessmentDigest
          || existing.requestDigest !== input.requestDigest) fail("reservation_conflict");
        if (existing.state === "released") fail("reservation_released");
        if (existing.state === "committed") fail("reservation_committed");
        return { next: undefined, result: { reservation: { ...existing }, replayed: true } };
      }
      // A2 T5: the latch, read in this synchronous section. D3 F6: the hooks' legacy (no latch recorded, no guardrails record) applies the
      // legacy caps on a v3 ledger too (its block is kept as it is); without hooks (an older caller) a v3 ledger still refuses.
      const hooks = this.#options.guardrails;
      let mode: PrivateSpendGuardrailsState;
      try { mode = hooks ? hooks.read(agentId) : { mode: "legacy" }; } catch { return fail("state_unavailable"); }
      if (mode.mode === "check_unavailable") fail("guardrails_check_unavailable");
      if (mode.mode === "unsealed" || (!hooks && snapshot.schemaVersion === 3)) fail("guardrails_unsealed");
      if (mode.mode === "latched") return this.#reserveGuarded(agentId, snapshot, input, amount, nowMs, kept, mode.latch, guard, applied);
      const limits = snapshot.limits;
      if (!privateCapsAnswered(limits.perTrade, limits.daily)) fail("limits_missing");
      if (limits.perTrade.kind === "lamports" && amount > BigInt(limits.perTrade.lamports)) fail("per_trade_cap_exceeded");
      if (snapshot.reservations.some((item) => item.state === "reserved" && item.walletAddress === input.walletAddress)) fail("wallet_busy");
      // Compaction replaces the per-day count: only settled entries past the retention fold; open ones never do.
      const compacted = compact(snapshot, nowMs, kept);
      const { spent, reserved } = usedToday(compacted, day);
      if (limits.daily.kind === "lamports" && spent + reserved + amount > BigInt(limits.daily.lamports)) fail("daily_cap_exceeded");
      const reservation: PrivateSpendReservation = { reservationId: input.reservationId, walletAddress: input.walletAddress, utcDay: day,
        amountLamports: amount.toString(), state: "reserved", jobId: input.jobId, planDigest: input.planDigest, assessmentDigest: input.assessmentDigest,
        requestDigest: input.requestDigest, reservedAt: nowMs, settledAt: null, reason: null };
      // The file stays bounded: more than MAX_ENTRIES entries inside one retention window refuses (an integrity bound, not a cap).
      if (compacted.reservations.length + 1 > MAX_ENTRIES) fail("reservation_capacity_exhausted");
      const next: Snapshot = { ...compacted, reservations: [...compacted.reservations, reservation] };
      return { next: this.#legacyEntry(agentId, snapshot, next, input.reservationId, amount, guard, applied), result: { reservation: { ...reservation }, replayed: false } };
    });
    this.#drain(agentId, applied);
    return reserved;
  }
  /** A2 T5 (plan section 2.3): the guarded reservation. The verified block is moved to the latch first (K2), then, never reducing the
   * amount (decision 4): per trade, the one-unfinished-swap rule, open trades (a mint already held is not a new trade), open SOL, bankroll
   * (open + realized net loss), per day; the legacy caps are not read. The new entry carries the buy's mint. */
  #reserveGuarded(agentId: string, snapshot: Snapshot, input: PrivateSpendReserveInput, amount: bigint, nowMs: number, kept: ReadonlySet<string>,
    latch: PrivateUsageLatch, guard: { mint: string } | undefined, applied: PendingUsage[]): { next: Snapshot; result: { reservation: PrivateSpendReservation; replayed: boolean } } {
    if (!isRecord(guard) || typeof guard.mint !== "string" || !isSolanaAddress(guard.mint)) fail();
    const state = this.#usageState(agentId, snapshot);
    if (state.kind !== "valid") fail("usage_unavailable");
    // D3 F1/F7: released reservations' stale entries dropped and queued folds applied (read from the snapshot before compaction).
    const synced = privateUsageSync(this.#normalized(agentId, snapshot, state.usage, applied).usage, latch, nowMs);
    if (synced === "newer") fail("guardrails_unsealed");
    const usage = synced.usage; const limits = latch.effective;
    if (limits.maxTrade.kind === "lamports" && amount > BigInt(limits.maxTrade.lamports)) fail("per_trade_cap_exceeded");
    if (snapshot.reservations.some((item) => item.state === "reserved" && item.walletAddress === input.walletAddress)) fail("wallet_busy");
    const compacted = compact(snapshot, nowMs, kept);
    const { spent, reserved } = usedToday(compacted, privateSpendUtcDay(nowMs));
    let held: ReadonlySet<string> | null;
    try { held = this.#options.guardrails!.heldMints(agentId); } catch { held = null; }
    if (!held || typeof held.has !== "function") fail("state_unavailable");
    const tracked = new Set(usage.entries.map((item) => item.reservationId));
    const loose = compacted.reservations.filter((item) => item.state === "reserved" && !tracked.has(item.reservationId));
    const refusal = privateUsageRefusal(usage, limits, { amount, mint: guard.mint, held, dailyUsed: spent + reserved, extraUnknown: loose.length,
      extraReserved: loose.reduce((sum, item) => sum + BigInt(item.amountLamports), 0n) });
    if (refusal) fail(refusal);
    if (usage.entries.length + 1 > PRIVATE_USAGE_MAX_OPEN_ENTRIES || compacted.reservations.length + 1 > MAX_ENTRIES) fail("reservation_capacity_exhausted");
    const reservation: PrivateSpendReservation = { reservationId: input.reservationId, walletAddress: input.walletAddress, utcDay: privateSpendUtcDay(nowMs),
      amountLamports: amount.toString(), state: "reserved", jobId: input.jobId, planDigest: input.planDigest, assessmentDigest: input.assessmentDigest,
      requestDigest: input.requestDigest, reservedAt: nowMs, settledAt: null, reason: null };
    const next = this.#withUsage(agentId, { ...compacted, reservations: [...compacted.reservations, reservation] },
      privateUsageReserve(usage, input.reservationId, guard.mint, amount));
    return { next, result: { reservation: { ...reservation }, replayed: false } };
  }
  /** A2 re-verify D3 N1: a legacy buy on a v3 ledger (a block seeded, then the seal never followed) records its mint in a VERIFIED block as
   * an uncommitted entry, so a later latch counts its position once (by mint) in open trades and its cost in open exposure and bankroll,
   * instead of a mint-less entry at commit next to the held mint. No mint (an older caller), no block, a broken block, a tag that cannot be
   * checked now or a full block: the snapshot as it is (the commit then counts it with an unknown mint, never under). A v1/v2 ledger is
   * never touched. Never throws. */
  #legacyEntry(agentId: string, snapshot: Snapshot, next: Snapshot, reservationId: string, amount: bigint, guard: { mint: string } | undefined,
    applied: PendingUsage[]): Snapshot {
    if (snapshot.schemaVersion !== 3 || !isRecord(guard) || typeof guard.mint !== "string" || !isSolanaAddress(guard.mint)) return next;
    try {
      const state = this.#usageState(agentId, snapshot);
      if (state.kind !== "valid") return next;
      const own: PendingUsage[] = [];
      const usage = this.#normalized(agentId, next, state.usage, own).usage;
      if (usage.entries.some((item) => item.reservationId === reservationId) || usage.entries.length + 1 > PRIVATE_USAGE_MAX_OPEN_ENTRIES) return next;
      const withEntry = this.#withUsage(agentId, next, privateUsageReserve(usage, reservationId, guard.mint, amount));
      applied.push(...own);
      return withEntry;
    } catch { return next; }
  }
  /** A2 T5: the usage block of a snapshot. `none`: no block (v1/v2); `broken`: the tag is null or does not verify, or the sums do not
   * add up; `valid`. Throws `usage_unavailable` (nothing written) when the tag cannot be checked: no hooks, or a locked or missing wallet. */
  #usageState(agentId: string, snapshot: Snapshot): UsageState {
    if (snapshot.schemaVersion !== 3 || !snapshot.usage) return { kind: "none" };
    const usage = snapshot.usage;
    if (snapshot.usageTag === null || snapshot.usageTag === undefined) return { kind: "broken", usage };
    const hooks = this.#options.guardrails;
    if (!hooks) fail("usage_unavailable");
    let verified: boolean;
    try { verified = hooks.verify(agentId, privateUsageTagFields(usage), snapshot.usageTag) === true; } catch { return fail("usage_unavailable"); }
    return verified && privateUsageConsistent(usage) ? { kind: "valid", usage } : { kind: "broken", usage };
  }
  /** A2 T5: `snapshot` as v3 with this block and its fresh tag. Throws `usage_unavailable` (before any write) when it cannot be tagged. */
  #withUsage(agentId: string, snapshot: Snapshot, usage: PrivateGuardrailUsage): Snapshot {
    const hooks = this.#options.guardrails;
    if (!hooks) fail("usage_unavailable");
    let usageTag: string;
    try { usageTag = hooks.tag(agentId, privateUsageTagFields(usage)); } catch { return fail("usage_unavailable"); }
    if (typeof usageTag !== "string" || !TAG.test(usageTag)) fail("usage_unavailable");
    return { ...snapshot, schemaVersion: 3, usage, usageTag };
  }
  /** A2 T5: the holdings a seed (`full` false: positions at their open share) or rebuild (`full` true: at full cost) counts, joined with
   * this ledger's reservations: a reservation's own amount is the cost when it is still here, a pending buy whose reservation is released
   * is not counted, and every reserved reservation neither list names is added with an unknown mint. D3 F2: a pending buy whose
   * reservation is gone (compacted, or a lost ledger) counts its journaled amount, as committed spend (the rule rebuildUsage applies to an
   * old entry whose reservation is gone; the daemon's settle_unaccounted refuses it while its buy is in flight or awaits its position), so
   * neither a seed nor a rebuild ever counts less than the journal shows. */
  #holdings(snapshot: Snapshot, input: PrivateSpendUsageHoldings, full: boolean): PrivateUsageHolding[] {
    if (!isRecord(input) || !Array.isArray(input.positions) || !Array.isArray(input.buys)) fail();
    const byId = new Map(snapshot.reservations.map((item) => [item.reservationId, item]));
    const out: PrivateUsageHolding[] = [];
    for (const item of input.positions) {
      if (!isRecord(item) || typeof item.reservationId !== "string" || !UUID4.test(item.reservationId) || !isSolanaAddress(item.mint)
        || typeof item.costLamports !== "bigint" || typeof item.originalUnits !== "bigint" || typeof item.remainingUnits !== "bigint"
        || item.originalUnits <= 0n || item.remainingUnits < 0n || item.remainingUnits > item.originalUnits || typeof item.exits !== "number"
        || !Number.isSafeInteger(item.exits) || item.exits < 0) fail();
      const own = byId.get(item.reservationId);
      const cost = own ? BigInt(own.amountLamports) : item.costLamports;
      if (cost <= 0n || item.remainingUnits === 0n) continue;
      const openShare = (cost * item.remainingUnits + item.originalUnits - 1n) / item.originalUnits;
      out.push({ reservationId: item.reservationId, mint: item.mint, cost, committed: true, closedCost: full ? 0n : cost - openShare, folded: item.exits });
    }
    const named = new Set(out.map((item) => item.reservationId));
    for (const item of input.buys) {
      if (!isRecord(item) || typeof item.reservationId !== "string" || !UUID4.test(item.reservationId) || !isSolanaAddress(item.mint)
        || typeof item.amountLamports !== "bigint" || item.amountLamports <= 0n || item.amountLamports > (1n << 64n) - 1n) fail();
      const own = byId.get(item.reservationId);
      if (own?.state === "released" || named.has(item.reservationId)) continue;
      named.add(item.reservationId);
      out.push({ reservationId: item.reservationId, mint: item.mint, cost: own ? BigInt(own.amountLamports) : item.amountLamports,
        committed: own ? own.state === "committed" : true, closedCost: 0n, folded: 0 });
    }
    for (const item of snapshot.reservations) {
      if (item.state !== "reserved" || named.has(item.reservationId)) continue;
      out.push({ reservationId: item.reservationId, mint: null, cost: BigInt(item.amountLamports), committed: false, closedCost: 0n, folded: 0 });
    }
    return out;
  }
  /** reserved -> released, only for a proven non-spend (no bytes, bytes never signed, or signed bytes the runner proved on its own
   * RPC did not land: S4's buy settlement, SF2 R4; never on Balchemy's word alone). Idempotent; never un-commits. Below the mark it
   * is recorded at the mark (#settle). */
  release(agentId: string, reservationId: string, reason: string, nowMs: number): PrivateSpendReservation {
    return this.#settle(agentId, reservationId, "released", reason, nowMs);
  }
  /** reserved -> committed (S4: a finalized spend). Idempotent; never un-releases. Below the mark it is recorded at the mark (#settle). */
  commit(agentId: string, reservationId: string, reason: string, nowMs: number): PrivateSpendReservation {
    return this.#settle(agentId, reservationId, "committed", reason, nowMs);
  }
  close(): void {
    this.#closed = true;
    for (const slot of this.#slots.values()) if (slot.kind === "open") { try { slot.storage.close(); } catch { /* Preserve files. */ } }
    this.#slots.clear();
  }

  /** F1 of the flip review: a settlement only closes a reservation that already exists, so it is recorded even while the wall clock
   * is behind lastObservedAt, at lastObservedAt itself (the pattern of the position ledger's exit path and the intent store's
   * outcome). Its day never moves: the day is the reservation's utcDay, fixed at reserve time; settledAt only starts the retention. */
  #settle(agentId: string, reservationId: string, state: "committed" | "released", reason: string, nowMs: number): PrivateSpendReservation {
    if (typeof reservationId !== "string" || !UUID4.test(reservationId) || typeof reason !== "string" || !/^[a-z0-9_:]{1,96}$/.test(reason)) fail();
    const applied: PendingUsage[] = [];
    const result = this.#mutate(agentId, nowMs, true, (snapshot, at) => {
      const index = snapshot.reservations.findIndex((item) => item.reservationId === reservationId);
      const existing = snapshot.reservations[index]; if (!existing) fail("reservation_missing");
      if (existing.state === state) return { next: undefined, result: { ...existing } };
      if (existing.state !== "reserved") fail(existing.state === "committed" ? "reservation_committed" : "reservation_released");
      const settled: PrivateSpendReservation = { ...existing, state, settledAt: at, reason };
      const reservations = [...snapshot.reservations]; reservations[index] = settled;
      const moved: Snapshot = { ...snapshot, reservations };
      // A2 T5: a verified block follows the settlement in the same write (a broken one is left as it is); a tag that cannot be checked or
      // computed refuses usage_unavailable before any write (retryable, never a hold).
      const withBlock = (): Snapshot => {
        const usage = this.#usageState(agentId, snapshot);
        if (usage.kind !== "valid") return moved;
        const normal = this.#normalized(agentId, moved, usage.usage, applied);
        const changed = state === "committed" ? privateUsageCommit(normal.usage, reservationId, BigInt(existing.amountLamports))
          : privateUsageRelease(normal.usage, reservationId);
        return changed || normal.changed ? this.#withUsage(agentId, moved, changed ?? normal.usage) : moved;
      };
      if (state === "committed") return { next: withBlock(), result: { ...settled } };
      // D3 F1: a release (a proven non-spend) is written even when the tag cannot be checked: the block is left as it is (its uncommitted
      // entry over-counts until the next verified write drops it), so no one-shot release keeps the wallet busy.
      try { return { next: withBlock(), result: { ...settled } }; }
      catch (error: unknown) {
        if (!usageUnavailable(error)) throw error;
        applied.length = 0;
        return { next: moved, result: { ...settled } };
      }
    });
    this.#drain(agentId, applied);
    return result;
  }
  /** D3 F1/F7: a verified block brought up to date (pure; the caller writes it): every uncommitted entry whose reservation `snapshot`
   * holds as released is dropped (a proven non-spend whose release could not update the block), then this agent's queued folds and
   * realizations are applied in order (each is idempotent: a replayed exit index or a settled id changes nothing). The items read are
   * pushed to `applied`; the caller drains them once its write succeeded. */
  #normalized(agentId: string, snapshot: Snapshot, usage: PrivateGuardrailUsage, applied: PendingUsage[]): { usage: PrivateGuardrailUsage; changed: boolean } {
    const states = new Map(snapshot.reservations.map((item) => [item.reservationId, item.state]));
    let next = usage; let changed = false;
    for (const entry of usage.entries) {
      if (entry.committed || states.get(entry.reservationId) !== "released") continue;
      const dropped = privateUsageRelease(next, entry.reservationId);
      if (dropped) { next = dropped; changed = true; }
    }
    for (const item of this.#pending.get(agentId) ?? []) {
      applied.push(item);
      const done = item.kind === "fold" ? privateUsageFold(next, item.fold) : privateUsageRealize(next, item.reservationId, this.#settledAmount(snapshot, item.reservationId));
      if (done) { next = done; changed = true; }
    }
    return { usage: next, changed };
  }
  /** The amount a realization without an entry counts: a committed or released reservation's own amount, else nothing. */
  #settledAmount(snapshot: Snapshot, reservationId: string): bigint | null {
    const reservation = snapshot.reservations.find((item) => item.reservationId === reservationId);
    return reservation && reservation.state !== "reserved" ? BigInt(reservation.amountLamports) : null;
  }
  /** A2 re-verify D3 N2: one queued item per (kind, reservationId, exitIndex): a retried realization (every status pass while the wallet is
   * locked) or fold is kept once, as first queued (#drain matches by identity), so duplicates never push one-shot items out. */
  #queue(agentId: string, item: PendingUsage): void {
    const list = this.#pending.get(agentId) ?? [];
    const key = (value: PendingUsage): string => value.kind === "fold" ? `fold:${value.fold.reservationId}:${value.fold.exitIndex}` : `realize:${value.reservationId}`;
    if (list.some((queued) => key(queued) === key(item))) return;
    list.push(item);
    while (list.length > MAX_PENDING_USAGE) list.shift();
    this.#pending.set(agentId, list);
  }
  /** Removes the queued items a successful write applied (or found to be no-ops). */
  #drain(agentId: string, applied: readonly PendingUsage[]): void {
    if (applied.length === 0) return;
    const done = new Set(applied);
    const left = (this.#pending.get(agentId) ?? []).filter((item) => !done.has(item));
    if (left.length === 0) this.#pending.delete(agentId); else this.#pending.set(agentId, left);
  }
  /** One synchronous read-check-commit section at `at`: nowMs, or, when `clampToMark` and the wall clock is below lastObservedAt,
   * lastObservedAt itself (without `clampToMark` that refuses clock_rollback and writes nothing). `next: undefined` writes nothing.
   * Any write failure holds the agent. */
  #mutate<T>(agentId: string, nowMs: number, clampToMark: boolean, change: (snapshot: Snapshot, at: number) => { next: Snapshot | undefined; result: T }): T {
    if (!isTimestamp(nowMs)) fail();
    const slot = this.#slot(agentId, true);
    if (!slot || slot.kind !== "open") return fail("state_unavailable");
    let snapshot: Snapshot;
    try { snapshot = slot.storage.read(); } catch { this.#slots.set(agentId, { kind: "held" }); return fail("state_unavailable"); }
    let at = nowMs;
    if (nowMs < snapshot.lastObservedAt) {
      if (!clampToMark) fail("clock_rollback");
      at = snapshot.lastObservedAt;
    }
    const { next, result } = change(snapshot, at);
    if (next) {
      try {
        const checked = parseSnapshot(structuredClone({ ...next, lastObservedAt: at }), { localProfileId: this.#options.localProfileId, agentId });
        // A v2 snapshot keeps its 96 KB cap exactly as before (the store's cap is the v3 one).
        if (checked.schemaVersion !== 3 && Buffer.byteLength(JSON.stringify(checked), "utf8") > MAX_LEDGER_BYTES) throw new Error("snapshot too large");
        slot.storage.commit(checked);
      }
      catch { this.#slots.set(agentId, { kind: "held" }); return fail("state_unavailable"); }
    }
    return freeze(result);
  }
  #read(agentId: string, create: boolean): Snapshot | undefined {
    const slot = this.#slot(agentId, create);
    if (!slot) return undefined;
    if (slot.kind === "held") return fail("state_unavailable");
    try { return slot.storage.read(); } catch { this.#slots.set(agentId, { kind: "held" }); return fail("state_unavailable"); }
  }
  #slot(agentId: string, create: boolean): Slot | undefined {
    if (this.#closed) fail("closing");
    if (!isId(agentId) || !this.#options.agentIds.includes(agentId)) fail("unknown_agent");
    try { this.#options.assertAvailable(); } catch { return fail("state_unavailable"); }
    const current = this.#slots.get(agentId);
    if (current) return current;
    const files = privateSpendFiles(agentId);
    const exists = (name: string): boolean => {
      try { fs.lstatSync(path.join(this.#options.directory, name)); return true; }
      catch (error: unknown) { if (isRecord(error) && error.code === "ENOENT") return false; throw error; }
    };
    try { if (!create && !exists(files.markerFile) && !exists(files.snapshotFile)) return undefined; }
    catch { const held: Slot = { kind: "held" }; this.#slots.set(agentId, held); return held; }
    try {
      const scope = { localProfileId: this.#options.localProfileId, agentId };
      const storage = new OwnedJsonSnapshot<Snapshot>({ directory: this.#options.directory, ...files,
        marker: { schemaVersion: 1, localProfileId: scope.localProfileId, agentId, kind: "spend_ledger" }, maximumBytes: PRIVATE_SPEND_MAX_LEDGER_BYTES_V3,
        initial: { schemaVersion: 2, ...scope, limits: UNSET_LIMITS, lastObservedAt: 0, reservations: [], aggregates: [] }, assertAvailable: this.#options.assertAvailable,
        decode: (value) => {
          // D3 F8: a v1/v2 file keeps its 96 KB read cap (the store's cap is the v3 one). The store reads only canonical JSON, so its bytes
          // are exactly JSON.stringify(value).
          if ((!isRecord(value) || value.schemaVersion !== 3) && Buffer.byteLength(JSON.stringify(value), "utf8") > MAX_LEDGER_BYTES) fail();
          return parseSnapshot(value, scope);
        } });
      const slot: Slot = { kind: "open", storage };
      this.#slots.set(agentId, slot);
      return slot;
    } catch { const held: Slot = { kind: "held" }; this.#slots.set(agentId, held); return held; }
  }
}
