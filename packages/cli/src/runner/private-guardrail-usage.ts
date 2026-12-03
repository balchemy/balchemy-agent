/** A2 T5 (plan A2 section 2.3; H1, M5-M7; T0 findings (3), (8), (9), (12)): the guardrail usage block of the spend ledger (schema v3).
 * Pure functions only: the ledger (private-spend-ledger.ts) reads, checks and writes the block inside its one synchronous section, and
 * re-tags it (purpose `guardrail_usage`, private-trading-keystore.ts) at every write.
 *
 * Counting is done on the spend side, never from the position ledger or the journal (H1): an entry opens when a buy is reserved (its mint
 * rides along), counts as committed spend when its reservation commits, and only an in-process, proven transition lowers what is open:
 * - a fold of an exit (completeExit or a balance settlement of the position the entry opened; entry : position is 1 : 1, a DCA add is its
 *   own lot, T0 (8)): the closed share is `cost - ceil(cost x remaining / original)`, the position's append-only exit index is the
 *   replay key (an index at or below the folded one folds nothing), and an entry fully closed is dropped;
 * - spend that never becomes a position (owner close-out, a released buy Balchemy later completed, a completed buy with an observed
 *   copy, a buy the owner took off management): its whole open cost becomes realized cost (`realize`), recorded once in `settled`;
 * - the owner's passphrase-proven `settle_unaccounted` (the same) and `rebuild_usage` (every holding at full cost, the bankroll counted
 *   as spent and the block marked exhausted until a new bankroll signature).
 * Nothing found missing at startup closes anything: an entry whose position is gone stays open (over-count, the safe side).
 *
 * Conservation (spec-locked): committedSinceReset = sum over committed entries of (cost - closedCost) + realizedCost.
 * K6 (owner decision of 24 Nov 2026, profit and loss counted together): realized cost and proceeds are both kept, never clamped on a fold;
 * the bankroll check reads `privateUsageNetLoss` = max(0, realizedCost - realizedProceeds) (the plan's K6(b) formula: earlier profit
 * covers later losses but never adds headroom above the bankroll, decision 1). Proceeds count only when proven on a read Balchemy cannot
 * control (class `owner`, T0 (3); T5b: class `witness`, an exit read through Balchemy's gateway and verified by the A4a/A4c witness);
 * everything else counts 0 and the class is recorded per fold.
 * K2 (= a): a newer signature whose signed bankroll differs resets the realized totals (the open entries carry over). */
import { createHash } from "node:crypto";
import type { RunnerGuardrailsLimits } from "@balchemyai/agent-sdk";
import { isRecord, isTimestamp } from "./protocol.js";
import { isSolanaAddress } from "./solana-base58.js";
import { isPrivateDualSolanaRpc } from "./private-solana-rpc-sources.js";

type Cap = RunnerGuardrailsLimits["bankroll"];
/** The first field of the keystore tuple of a usage tag (the keystore adds purpose, profile, agent and wallet address). */
export const PRIVATE_USAGE_TAG_TUPLE = "balchemy.local-agent.guardrail-usage.v1";
/** A new buy is refused `reservation_capacity_exhausted` once this many entries are open (64 active positions, pending buys and lots). */
export const PRIVATE_USAGE_MAX_OPEN_ENTRIES = 128;
/** Parse bounds (an integrity bound, not a cap): entries a commit may still add past the reserve bound, folds per entry (the position
 * ledger's MAX_EXITS) and the realized-without-entry ids kept for idempotency. */
export const PRIVATE_USAGE_MAX_ENTRIES = 160;
export const PRIVATE_USAGE_MAX_FOLDS = 20;
export const PRIVATE_USAGE_MAX_SETTLED = 128;
/** The read that proved a fold's proceeds: `owner` (an owner-configured endpoint with no Balchemy grant held at the proof read and at the
 * fold: counted), `owner_grant` (owner endpoint while a grant was held: T5b), `balchemy`, `public`, `none` (no class), `balance` (proven
 * from the wallet balance: proceeds unknown), and (A2 T5b) `witness`: the sell's finalized transaction read through an exit-class
 * gateway+witness reader (private-solana-rpc-sources.ts, source a the gateway, source b the public witness of
 * private-solana-rpc-witness.ts), whose getTransaction answers only what the witness answered or both agreed on (never the gateway alone;
 * the agreement compares every fact privateSellProceeds reads). Only `owner` and `witness` count. */
export const PRIVATE_PROCEEDS_CLASSES = ["owner", "owner_grant", "balchemy", "public", "none", "balance", "witness"] as const;
export type PrivateProceedsClass = typeof PRIVATE_PROCEEDS_CLASSES[number];
/** The classes whose proceeds are counted (T0 (3) and T5b). */
export const PRIVATE_PROCEEDS_COUNTED_CLASSES: readonly PrivateProceedsClass[] = Object.freeze<PrivateProceedsClass[]>(["owner", "witness"]);
/** A2 T5b: the class bound to a proof reader at its handout (the daemon's settlementRpc of an exit or a sell): `witness` for an
 * exit-class gateway+witness reader, otherwise `agentClass` (privateProceedsReadClass of the agent, unchanged: a version 1 two-provider
 * reader stays `balchemy`, an owner endpoint `owner` or `owner_grant`). An entry-class or a display reader is never `witness`. */
export function privateProceedsHandoutClass(reader: unknown, agentClass: PrivateProceedsClass): PrivateProceedsClass {
  return isPrivateDualSolanaRpc(reader) && reader.gatewayMode && reader.readClass === "exit" ? "witness" : agentClass;
}
/** T0 (3): the class of one proof read from the agent's effective RPC class and whether a Balchemy grant is held for it: `owner` only for an
 * owner-configured endpoint while no grant is held (version 2 reads an exit through the gateway and witness while one is). */
export function privateProceedsReadClass(rpcClass: string | null | undefined, grantHeld: boolean): PrivateProceedsClass {
  if (rpcClass === "owner_configured") return grantHeld ? "owner_grant" : "owner";
  return rpcClass === "balchemy_provided" ? "balchemy" : rpcClass === "public_shadow_only" ? "public" : "none";
}
/** The class a fold records (and counts only when `owner`): unknown proceeds (a balance-proven sale) are `balance`; otherwise `owner` only
 * when the class is `owner` at the fold AND every proof read sampled since the last fold was (`sampled` true). No sampled read counts
 * nothing (`none`); a non-owner sample with an owner class now is `owner_grant`; a non-owner class now is that class. */
export function privateProceedsFoldClass(now: PrivateProceedsClass, sampled: boolean | undefined, proceedsKnown: boolean): PrivateProceedsClass {
  if (!proceedsKnown) return "balance";
  if (now !== "owner") return now;
  return sampled === true ? "owner" : sampled === false ? "owner_grant" : "none";
}
/** A2 T5b: the class a settled exit event folds with, from the class now, the class bound to the reader that proved it (`proof`, D3 F3;
 * undefined when none is known) and whether its proceeds are known. A `witness` proof with known proceeds is `witness` whatever the class
 * now (the witness verified the finalized transaction itself); every other case is exactly privateProceedsFoldClass, its sample `owner`
 * only for an `owner` proof. */
export function privateProceedsEventClass(now: PrivateProceedsClass, proof: PrivateProceedsClass | undefined, proceedsKnown: boolean): PrivateProceedsClass {
  if (proceedsKnown && proof === "witness") return "witness";
  return privateProceedsFoldClass(now, proof === undefined ? undefined : proof === "owner", proceedsKnown);
}
export const PRIVATE_USAGE_REFUSALS = ["per_trade_cap_exceeded", "open_trades_cap_exceeded", "open_exposure_cap_exceeded", "bankroll_exceeded",
  "daily_cap_exceeded"] as const;
export type PrivateUsageRefusal = typeof PRIVATE_USAGE_REFUSALS[number];

export interface PrivateUsageEntry {
  reservationId: string; mint: string | null; cost: string; committed: boolean; closedCost: string; folded: number; proceedsClass: PrivateProceedsClass[];
}
export interface PrivateGuardrailUsage {
  /** The signed record the block counts under (the sync point of K2) and its signed bankroll. */
  walletBindingId: string; guardrailsVersion: number; bankroll: Cap;
  resetAt: number; committedSinceReset: string; realizedCost: string; realizedProceeds: string;
  /** `rebuild_usage`: the bankroll is counted as spent until a new bankroll signature resets it (proven proceeds never reopen it). */
  exhausted: boolean;
  entries: PrivateUsageEntry[]; settled: string[];
}
/** The sealed guardrails the reservation applies: the record (binding, version, signed bankroll) and the effective limits. */
export interface PrivateUsageLatch { walletBindingId: string; version: number; signedBankroll: Cap; effective: RunnerGuardrailsLimits }
/** One holding a seed or rebuild counts: an open position (its entry reservation, cost, closed share and exits folded) or a pending buy. */
export interface PrivateUsageHolding { reservationId: string; mint: string | null; cost: bigint; committed: boolean; closedCost: bigint; folded: number }

const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const U64 = /^(?:0|[1-9][0-9]{0,19})$/;
const MAX_U64 = (1n << 64n) - 1n;
function invalid(): never { throw new Error("Invalid guardrail usage"); }
function keys(value: unknown, list: readonly string[]): asserts value is Record<string, unknown> {
  if (!isRecord(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid();
  const fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).length !== list.length || !list.every((key) => Object.hasOwn(fields, key))
    || Object.values(fields).some((field) => !("value" in field) || !field.enumerable)) invalid();
}
function u64(value: unknown, minimum = 0n): bigint {
  if (typeof value !== "string" || !U64.test(value)) invalid();
  const result = BigInt(value); if (result < minimum || result > MAX_U64) invalid(); return result;
}
function parseCap(value: unknown): Cap {
  if (isRecord(value) && value.kind === "none") { keys(value, ["kind"]); return { kind: "none" }; }
  keys(value, ["kind", "lamports"]);
  if (value.kind !== "lamports") invalid();
  u64(value.lamports, 1n);
  return { kind: "lamports", lamports: value.lamports as string };
}
const sameCap = (a: Cap, b: Cap): boolean => a.kind === b.kind && (a.kind === "none" || (b.kind === "lamports" && a.lamports === b.lamports));
function parseEntry(value: unknown): PrivateUsageEntry {
  keys(value, ["reservationId", "mint", "cost", "committed", "closedCost", "folded", "proceedsClass"]);
  const v = value;
  const cost = u64(v.cost, 1n); const closed = u64(v.closedCost);
  if (typeof v.reservationId !== "string" || !UUID4.test(v.reservationId) || (v.mint !== null && !isSolanaAddress(v.mint)) || typeof v.committed !== "boolean"
    || closed >= cost || typeof v.folded !== "number" || !Number.isSafeInteger(v.folded) || v.folded < 0 || v.folded > PRIVATE_USAGE_MAX_FOLDS
    || !Array.isArray(v.proceedsClass) || v.proceedsClass.length > PRIVATE_USAGE_MAX_FOLDS
    || v.proceedsClass.some((item: unknown) => !(PRIVATE_PROCEEDS_CLASSES as readonly unknown[]).includes(item))) invalid();
  return { reservationId: v.reservationId, mint: v.mint as string | null, cost: v.cost as string, committed: v.committed, closedCost: v.closedCost as string,
    folded: v.folded, proceedsClass: [...v.proceedsClass as PrivateProceedsClass[]] };
}
/** The closed shape of a stored block (throws on anything else). Consistency is checked apart (privateUsageConsistent): a block whose
 * sums do not add up is broken like one whose tag does not verify, never a reason to hold the reservations. */
export function parsePrivateGuardrailUsage(value: unknown): PrivateGuardrailUsage {
  keys(value, ["walletBindingId", "guardrailsVersion", "bankroll", "resetAt", "committedSinceReset", "realizedCost", "realizedProceeds", "exhausted",
    "entries", "settled"]);
  const v = value;
  u64(v.committedSinceReset); u64(v.realizedCost); u64(v.realizedProceeds);
  if (typeof v.walletBindingId !== "string" || !UUID.test(v.walletBindingId) || typeof v.guardrailsVersion !== "number"
    || !Number.isSafeInteger(v.guardrailsVersion) || v.guardrailsVersion < 1 || !isTimestamp(v.resetAt) || typeof v.exhausted !== "boolean"
    || !Array.isArray(v.entries) || v.entries.length > PRIVATE_USAGE_MAX_ENTRIES || !Array.isArray(v.settled) || v.settled.length > PRIVATE_USAGE_MAX_SETTLED
    || v.settled.some((item: unknown) => typeof item !== "string" || !UUID4.test(item))) invalid();
  const entries = (v.entries as unknown[]).map(parseEntry);
  const settled = [...v.settled as string[]];
  const ids = new Set(entries.map((item) => item.reservationId));
  if (ids.size !== entries.length || new Set(settled).size !== settled.length || settled.some((item) => ids.has(item))) invalid();
  return { walletBindingId: v.walletBindingId, guardrailsVersion: v.guardrailsVersion, bankroll: parseCap(v.bankroll), resetAt: v.resetAt,
    committedSinceReset: v.committedSinceReset as string, realizedCost: v.realizedCost as string, realizedProceeds: v.realizedProceeds as string,
    exhausted: v.exhausted, entries, settled };
}
/** The block in its one canonical key order (every writer goes through it, so the tag digest is stable). */
function canonical(usage: PrivateGuardrailUsage): PrivateGuardrailUsage {
  return parsePrivateGuardrailUsage(structuredClone(usage));
}
/** The keystore fields of the usage tag: the tuple name and the SHA-256 of the canonical block (the block can exceed a tag field). */
export function privateUsageTagFields(usage: PrivateGuardrailUsage): string[] {
  return [PRIVATE_USAGE_TAG_TUPLE, createHash("sha256").update(JSON.stringify(canonical(usage)), "utf8").digest("hex")];
}
const open = (entry: PrivateUsageEntry): bigint => BigInt(entry.cost) - BigInt(entry.closedCost);
const committedOpen = (entries: readonly PrivateUsageEntry[]): bigint => entries.filter((item) => item.committed).reduce((sum, item) => sum + open(item), 0n);
/** Conservation and the per-entry rules: an uncommitted entry has nothing closed or folded, and the committed sums add up. */
export function privateUsageConsistent(usage: PrivateGuardrailUsage): boolean {
  if (usage.entries.some((item) => !item.committed && (item.closedCost !== "0" || item.folded !== 0 || item.proceedsClass.length !== 0))) return false;
  if (usage.entries.some((item) => item.proceedsClass.length > item.folded)) return false;
  return BigInt(usage.committedSinceReset) === committedOpen(usage.entries) + BigInt(usage.realizedCost);
}
/** K6 evaluation (one place; switching to unclamped is this line): the realized net loss the bankroll counts, never below 0. */
export function privateUsageNetLoss(usage: Pick<PrivateGuardrailUsage, "realizedCost" | "realizedProceeds">): bigint {
  const net = BigInt(usage.realizedCost) - BigInt(usage.realizedProceeds);
  return net > 0n ? net : 0n;
}
/** What is open now: every entry's open share plus reserved reservations the block has no entry for (`extraReserved`). */
export function privateUsageOpenCost(usage: PrivateGuardrailUsage, extraReserved = 0n): bigint {
  return usage.entries.reduce((sum, item) => sum + open(item), 0n) + extraReserved;
}
/** The open trades: the distinct mints of the entries (an entry with an unknown mint is its own trade) and of `held` (privateHeldMints). */
export function privateUsageOpenTrades(usage: PrivateGuardrailUsage, held: ReadonlySet<string>, extraUnknown = 0): { mints: Set<string>; count: number } {
  const mints = new Set<string>(held);
  let unknown = extraUnknown;
  for (const item of usage.entries) { if (item.mint === null) unknown += 1; else mints.add(item.mint); }
  return { mints, count: mints.size + unknown };
}
/** The four checks after the per-trade one (plan section 2.3 order); `none` skips a limit. The amount is never reduced (decision 4). */
export function privateUsageRefusal(usage: PrivateGuardrailUsage, limits: RunnerGuardrailsLimits,
  buy: { amount: bigint; mint: string; held: ReadonlySet<string>; extraReserved: bigint; extraUnknown: number; dailyUsed: bigint }): PrivateUsageRefusal | null {
  if (limits.maxOpenTrades.kind === "count") {
    const trades = privateUsageOpenTrades(usage, buy.held, buy.extraUnknown);
    if (!trades.mints.has(buy.mint) && trades.count + 1 > limits.maxOpenTrades.count) return "open_trades_cap_exceeded";
  }
  const openCost = privateUsageOpenCost(usage, buy.extraReserved);
  if (limits.maxOpenExposure.kind === "lamports" && openCost + buy.amount > BigInt(limits.maxOpenExposure.lamports)) return "open_exposure_cap_exceeded";
  if (limits.bankroll.kind === "lamports"
    && (usage.exhausted || openCost + privateUsageNetLoss(usage) + buy.amount > BigInt(limits.bankroll.lamports))) return "bankroll_exceeded";
  if (limits.daily.kind === "lamports" && buy.dailyUsed + buy.amount > BigInt(limits.daily.lamports)) return "daily_cap_exceeded";
  return null;
}

/** K2 (= a) and the sync point: `newer` when the block counts under a later record of the same binding than the latch (a seal put back).
 * A later record (or another binding) moves the block to it; a different signed bankroll resets the realized totals and the exhausted
 * mark, carrying every open entry (committedSinceReset starts at the committed open cost). */
export function privateUsageSync(usage: PrivateGuardrailUsage, latch: Pick<PrivateUsageLatch, "walletBindingId" | "version" | "signedBankroll">,
  nowMs: number): { usage: PrivateGuardrailUsage; changed: boolean } | "newer" {
  const sameBinding = usage.walletBindingId === latch.walletBindingId;
  if (sameBinding && latch.version < usage.guardrailsVersion) return "newer";
  if (sameBinding && latch.version === usage.guardrailsVersion) return { usage, changed: false };
  const reset = !sameCap(usage.bankroll, latch.signedBankroll);
  const next: PrivateGuardrailUsage = { ...usage, walletBindingId: latch.walletBindingId, guardrailsVersion: latch.version,
    bankroll: structuredClone(latch.signedBankroll) };
  if (reset) Object.assign(next, { resetAt: nowMs, realizedCost: "0", realizedProceeds: "0", exhausted: false,
    committedSinceReset: committedOpen(usage.entries).toString() });
  return { usage: canonical(next), changed: true };
}

/** A new reserved buy (its own entry, nothing committed yet). */
export function privateUsageReserve(usage: PrivateGuardrailUsage, reservationId: string, mint: string, amount: bigint): PrivateGuardrailUsage {
  if (usage.entries.some((item) => item.reservationId === reservationId)) invalid();
  return canonical({ ...usage, entries: [...usage.entries, { reservationId, mint, cost: amount.toString(), committed: false, closedCost: "0", folded: 0,
    proceedsClass: [] }] });
}
/** A released reservation: its uncommitted entry is dropped (a proven non-spend). Nothing else changes. */
export function privateUsageRelease(usage: PrivateGuardrailUsage, reservationId: string): PrivateGuardrailUsage | undefined {
  const entry = usage.entries.find((item) => item.reservationId === reservationId);
  if (!entry || entry.committed) return undefined;
  return canonical({ ...usage, entries: usage.entries.filter((item) => item !== entry) });
}
function commitEntry(usage: PrivateGuardrailUsage, entry: PrivateUsageEntry): PrivateGuardrailUsage {
  if (entry.committed) return usage;
  return { ...usage, committedSinceReset: (BigInt(usage.committedSinceReset) + BigInt(entry.cost)).toString(),
    entries: usage.entries.map((item) => item === entry ? { ...item, committed: true } : item) };
}
/** A committed reservation: its entry counts as committed spend. A reservation the block has no entry for (reserved before the block
 * existed) opens one with an unknown mint, so it is counted (never under). */
export function privateUsageCommit(usage: PrivateGuardrailUsage, reservationId: string, amount: bigint): PrivateGuardrailUsage | undefined {
  if (usage.settled.includes(reservationId)) return undefined;
  const entry = usage.entries.find((item) => item.reservationId === reservationId);
  if (entry) return entry.committed ? undefined : canonical(commitEntry(usage, entry));
  return canonical({ ...usage, committedSinceReset: (BigInt(usage.committedSinceReset) + amount).toString(),
    entries: [...usage.entries, { reservationId, mint: null, cost: amount.toString(), committed: true, closedCost: "0", folded: 0, proceedsClass: [] }] });
}
export interface PrivateUsageFold {
  /** The position's entry reservation, its exit index (the number of exits after this one), units and the exit's proven proceeds. */
  reservationId: string; exitIndex: number; originalUnits: bigint; remainingUnits: bigint; proceedsLamports: bigint | null; proceedsClass: PrivateProceedsClass;
}
/** One exit folded into its entry (undefined: nothing to fold: no entry, or this exit index was already folded). */
export function privateUsageFold(usage: PrivateGuardrailUsage, fold: PrivateUsageFold): PrivateGuardrailUsage | undefined {
  const found = usage.entries.find((item) => item.reservationId === fold.reservationId);
  if (!found || !Number.isSafeInteger(fold.exitIndex) || fold.exitIndex <= found.folded || fold.exitIndex > PRIVATE_USAGE_MAX_FOLDS
    || fold.originalUnits <= 0n || fold.remainingUnits < 0n || fold.remainingUnits > fold.originalUnits) return undefined;
  let next = commitEntry(usage, found);
  const entry = next.entries.find((item) => item.reservationId === fold.reservationId)!;
  const cost = BigInt(entry.cost);
  const openShare = (cost * fold.remainingUnits + fold.originalUnits - 1n) / fold.originalUnits;
  const target = cost - openShare;
  const closed = BigInt(entry.closedCost);
  const delta = target > closed ? target - closed : 0n;
  const counted = PRIVATE_PROCEEDS_COUNTED_CLASSES.includes(fold.proceedsClass) && fold.proceedsLamports !== null ? fold.proceedsLamports : 0n;
  next = { ...next, realizedCost: (BigInt(next.realizedCost) + delta).toString(), realizedProceeds: (BigInt(next.realizedProceeds) + counted).toString() };
  const closedCost = closed + delta;
  next = { ...next, entries: closedCost >= cost ? next.entries.filter((item) => item !== entry)
    : next.entries.map((item) => item === entry ? { ...item, closedCost: closedCost.toString(), folded: fold.exitIndex,
      proceedsClass: [...item.proceedsClass, fold.proceedsClass].slice(-PRIVATE_USAGE_MAX_FOLDS) } : item) };
  return canonical(next);
}
/** Spend that never becomes a position: the entry's whole open cost becomes realized cost (proceeds 0) and the id is kept in `settled`.
 * `amountWithoutEntry` (a buy released and later completed, T0 (8) item 2): the lost reservation's amount is counted as spent once.
 * undefined: nothing to change. */
export function privateUsageRealize(usage: PrivateGuardrailUsage, reservationId: string, amountWithoutEntry: bigint | null): PrivateGuardrailUsage | undefined {
  if (usage.settled.includes(reservationId)) return undefined;
  const found = usage.entries.find((item) => item.reservationId === reservationId);
  const settled = [...usage.settled, reservationId].slice(-PRIVATE_USAGE_MAX_SETTLED);
  if (!found) {
    if (amountWithoutEntry === null || amountWithoutEntry <= 0n) return undefined;
    return canonical({ ...usage, settled, realizedCost: (BigInt(usage.realizedCost) + amountWithoutEntry).toString(),
      committedSinceReset: (BigInt(usage.committedSinceReset) + amountWithoutEntry).toString() });
  }
  const next = commitEntry(usage, found);
  const entry = next.entries.find((item) => item.reservationId === reservationId)!;
  return canonical({ ...next, settled, realizedCost: (BigInt(next.realizedCost) + open(entry)).toString(),
    entries: next.entries.filter((item) => item !== entry) });
}
/** The block a latch starts with (`full` false: realized 0) or the owner's rebuild (`full` true: every holding at its open share, the
 * bankroll counted as spent and exhausted). `prior` entries (an existing block, even one whose tag no longer verifies) are kept in the
 * union, the larger open share per reservation, so a rebuild never counts less than either side. */
export function privateUsageSeed(latch: Pick<PrivateUsageLatch, "walletBindingId" | "version" | "signedBankroll">, holdings: readonly PrivateUsageHolding[],
  nowMs: number, full: boolean, prior: readonly PrivateUsageEntry[] = []): PrivateGuardrailUsage {
  const entries = new Map<string, PrivateUsageEntry>();
  const keep = (entry: PrivateUsageEntry): void => {
    const existing = entries.get(entry.reservationId);
    if (!existing || open(entry) > open(existing)) entries.set(entry.reservationId, entry);
  };
  for (const item of prior) keep({ ...item, proceedsClass: [...item.proceedsClass] });
  for (const item of holdings) {
    if (item.cost <= 0n || item.closedCost < 0n || item.closedCost >= item.cost) continue;
    keep({ reservationId: item.reservationId, mint: item.mint, cost: item.cost.toString(), committed: item.committed,
      closedCost: item.committed ? item.closedCost.toString() : "0", folded: item.committed ? Math.min(Math.max(item.folded, 0), PRIVATE_USAGE_MAX_FOLDS) : 0,
      proceedsClass: [] });
  }
  const list = [...entries.values()].map((item) => item.committed ? item : { ...item, closedCost: "0", folded: 0, proceedsClass: [] });
  if (list.length > PRIVATE_USAGE_MAX_ENTRIES) invalid();
  const bankroll = structuredClone(latch.signedBankroll);
  const realizedCost = full && bankroll.kind === "lamports" ? BigInt(bankroll.lamports) : 0n;
  return canonical({ walletBindingId: latch.walletBindingId, guardrailsVersion: latch.version, bankroll, resetAt: nowMs,
    committedSinceReset: (committedOpen(list) + realizedCost).toString(), realizedCost: realizedCost.toString(), realizedProceeds: "0",
    exhausted: full && bankroll.kind === "lamports", entries: list, settled: [] });
}
