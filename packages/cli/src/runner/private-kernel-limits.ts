/** Stage K kernel limits in the runner (D-20261128-06, D-20261128-10, D-20261202-01, D-20261202-02; plan 12.2). The owner's two optional
 * limits beside the per-buy and daily caps of the spend ledger: `openTotal`, the most SOL in open trades, and `dailyLoss`, the daily loss
 * stop. Both are amounts only (1 lamport to 10 SOL), written into the spend limits only when set, sealed inside the existing `caps` seal,
 * and never set or loosened by the AI (only the owner's passphrase-proven `limits_set` raises or removes one).
 *
 * The open total is checked at the shared entry gate and again in the sign-time callback; the daily loss stop holds new buys (gate refusal
 * and a brain hold before any model call) and never touches an exit. The day's realised loss is folded once per exit from the position
 * ledger on the buy side only (an entry gate, the sign-time callback or the brain's hold check), into a store of its own that no exit path
 * reads (`kernel-day-loss-<sha256(agentId)>.json`, written only while the agent's limits carry `dailyLoss`): a store that cannot be read or
 * written refuses new buys (`kernel_daily_loss_unknown`) and nothing else. Older readers are measured in kernel-limits-reader-probe.spec.ts;
 * their rollback floor is D-20261202-04: every writer of an amount (the daemon's `limits_set`, the CLI flags, the cockpit's questions) is
 * behind PRIVATE_KERNEL_LIMITS_ENABLED, shipped off in the reader release. The readers and every check of a stored key stay on. */
import { createHash } from "node:crypto";
import * as path from "node:path";
import { OwnedJsonSnapshot } from "./owned-json-snapshot.js";
import { isId, isRecord, isTimestamp } from "./protocol.js";
import { addRunnerAgent } from "./agent-roster.js";
import { parsePrivateCapSetting, privateLamportsToSol, type PrivateCapChoice } from "./private-spend-cap.js";
import type { PrivatePosition, PrivatePositionLedger } from "./private-positions.js";
import type { PrivateSubmissionAttempt } from "./private-submission-journal.js";

/** A kernel limit as stored: an amount only (absent = no such limit). */
export type PrivateKernelCap = { kind: "lamports"; lamports: string };
/** The two optional kernel limits of the spend limits (each present only when set). */
export interface PrivateKernelLimits { openTotal?: PrivateKernelCap; dailyLoss?: PrivateKernelCap }
export const PRIVATE_KERNEL_LIMIT_KEYS = ["openTotal", "dailyLoss"] as const;
export type PrivateKernelLimitKey = typeof PRIVATE_KERNEL_LIMIT_KEYS[number];

/** D-20261202-04 (reader release first): whether this build may write a kernel limit amount. Off, a frame or argument that sets one is
 * refused before anything is read or written; clearing a stored one (`none`) and every reader and check stay on. The production value is
 * this constant; besides it only specs set it, through their own seams; nothing at runtime (no env var, file or IPC) can. */
export const PRIVATE_KERNEL_LIMITS_ENABLED = true;
/** The owner text of a kernel limit amount refused while PRIVATE_KERNEL_LIMITS_ENABLED is off. */
export const PRIVATE_KERNEL_LIMITS_OFF_TEXT = "The most in open trades and the daily loss stop cannot be set in this version yet. Nothing was changed.";
/** Stage K note (handoff block 8h): while the switch is off the cockpit asks no kernel question, so a limit still stored (a rollback from a
 * build with the switch on) is removed with the CLI flags this text names; null when none is stored. */
export function privateKernelLimitsRemoveText(agentId: string, caps: PrivateKernelLimits): string | null {
  const flags = [...(caps.openTotal ? ["--open-total none"] : []), ...(caps.dailyLoss ? ["--daily-loss none"] : [])];
  if (!flags.length) return null;
  return `To remove a saved one: balchemy runner wallet ${agentId} limits ${flags.join(" ")} (removing one needs your trading wallet passphrase).`;
}
/** True when `frame` sets (not clears) a kernel limit: the writes D-20261202-04 holds back while the switch is off. */
export function privateKernelLimitsSetting(frame: { openTotal?: { kind: string }; dailyLoss?: { kind: string } }): boolean {
  return frame.openTotal?.kind === "lamports" || frame.dailyLoss?.kind === "lamports";
}

export class PrivateKernelLimitError extends Error {
  constructor(readonly code: "invalid_request" | "state_unavailable" | "unknown_agent" | "closing") { super(`Kernel limits ${code}`); this.name = "PrivateKernelLimitError"; }
}
function invalid(): never { throw new PrivateKernelLimitError("invalid_request"); }

/** Strict parser of one stored kernel limit: an amount within the 10 SOL backstop, never `none` or `unset`. */
export function parsePrivateKernelCap(value: unknown): PrivateKernelCap {
  let cap: ReturnType<typeof parsePrivateCapSetting>;
  try { cap = parsePrivateCapSetting(value, { allowUnset: false }); } catch { return invalid(); }
  if (cap.kind !== "lamports") invalid();
  return Object.freeze({ kind: "lamports", lamports: cap.lamports });
}
/** D-20261202-02: a frame value applied to the stored one. Omitted keeps the stored value, `none` (the explicit clear) removes it, an amount
 * sets it. The one merge both the socket gate's comparison and the ledger write use. */
export function privateKernelCapNext(stored: PrivateKernelCap | undefined, frame: PrivateCapChoice | undefined): PrivateKernelCap | undefined {
  if (frame === undefined) return stored;
  if (frame.kind === "none") return undefined;
  return parsePrivateKernelCap(frame);
}

// ---- open total (the most SOL in open trades) -----------------------------------------------------------------------------------
/** The SOL in open trades: every position that is not closed at its open share ceil(cost x remaining / original) (the A2 fold formula),
 * plus the validated gross input of every buy attempt that opened no position yet, counted by the privateHeldMints rule (not opened, not
 * failed_onchain, expired_not_landed or closed_by_owner, not outside). */
export function privateKernelOpenCost(positions: readonly PrivatePosition[], attempts: readonly PrivateSubmissionAttempt[], outside: ReadonlySet<string>): bigint {
  let total = 0n;
  for (const item of positions) {
    if (item.state === "closed") continue;
    const cost = BigInt(item.costLamports); const original = BigInt(item.originalUnits); const remaining = BigInt(item.remainingUnits);
    if (original <= 0n || remaining <= 0n || cost <= 0n) continue;
    total += (cost * remaining + original - 1n) / original;
  }
  const opened = new Set(positions.map((item) => item.entry.reservationId));
  for (const item of attempts) {
    if (item.swap.direction !== "buy" || opened.has(item.reservationId) || outside.has(item.reservationId)) continue;
    if (item.state === "failed_onchain" || item.state === "expired_not_landed" || item.state === "closed_by_owner") continue;
    total += BigInt(item.swap.grossInLamports);
  }
  return total;
}
/** `kernel_open_total:<limit lamports>` when the open trades plus this buy are above the owner's most in open trades; null otherwise. */
export function privateKernelOpenTotalRefusal(openTotal: PrivateKernelCap | undefined, openCost: bigint, amountLamports: bigint): string | null {
  if (!openTotal) return null;
  return openCost + amountLamports > BigInt(openTotal.lamports) ? `kernel_open_total:${openTotal.lamports}` : null;
}

// ---- daily loss stop ------------------------------------------------------------------------------------------------------------
/** One completed exit of one UTC day: its id (the exit's reservation id), when it completed and its realised loss (negative: a profit). */
export interface PrivateKernelDayExit { exitId: string; completedAt: number; lossLamports: bigint }
/** The day's record: the running net realised loss over the day's exits folded so far (in time order; profits offset later losses), its peak
 * (the latch: a later profit never lowers it) and the folded exit ids (each exit counts once). */
export interface PrivateKernelDayLoss { utcDay: string; netLamports: string; peakLamports: string; folded: string[] }
/** The folded ids a day may hold; beyond it the day's loss is unknown (new buys refuse until the next UTC day). */
export const PRIVATE_KERNEL_DAY_MAX_EXITS = 512;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SIGNED = /^-?(?:0|[1-9][0-9]{0,24})$/;
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function privateKernelUtcDay(nowMs: number): string {
  if (!isTimestamp(nowMs)) invalid();
  return new Date(nowMs).toISOString().slice(0, 10);
}
/** The completed exits of `utcDay` across the retained positions, each with its realised loss: its share of the position's cost, computed
 * cumulatively with the A2 fold formula (closed share = cost - ceil(cost x remaining / original) after each exit, in the position's exit
 * order), minus its proceeds (an exit proven only from the wallet balance has unknown proceeds, counted 0: the A2 rule). Only sold coins
 * count (D-20261128-10). Sorted by completion time, then id. */
export function privateKernelDayExits(positions: readonly PrivatePosition[], utcDay: string): PrivateKernelDayExit[] {
  const out: PrivateKernelDayExit[] = [];
  for (const item of positions) {
    const cost = BigInt(item.costLamports); const original = BigInt(item.originalUnits);
    if (original <= 0n) continue;
    let sold = 0n; let closedBefore = 0n;
    for (const exit of item.exits) {
      sold += BigInt(exit.units);
      const remaining = sold >= original ? 0n : original - sold;
      const closed = cost - (cost * remaining + original - 1n) / original;
      const share = closed - closedBefore; closedBefore = closed;
      const proceeds = exit.proceedsLamports === null ? 0n : BigInt(exit.proceedsLamports);
      if (privateKernelUtcDay(exit.completedAt) === utcDay) out.push({ exitId: exit.reservationId, completedAt: exit.completedAt, lossLamports: share - proceeds });
    }
  }
  return out.sort((a, b) => a.completedAt - b.completedAt || (a.exitId < b.exitId ? -1 : a.exitId > b.exitId ? 1 : 0));
}
/** Folds the day's exits not folded yet into `record` (a record of an earlier day starts the new day at 0; on the first day this is the
 * seed from the retained exits). Pure. `unknown`: the record is of a later day than `utcDay` (the clock stepped back) or the day holds more
 * exits than the bound. */
export function privateKernelDayLossFold(record: PrivateKernelDayLoss | null, exits: readonly PrivateKernelDayExit[], utcDay: string):
  { record: PrivateKernelDayLoss; changed: boolean } | "unknown" {
  if (!DAY.test(utcDay)) invalid();
  if (record && record.utcDay > utcDay) return "unknown";
  const base = record && record.utcDay === utcDay ? record : { utcDay, netLamports: "0", peakLamports: "0", folded: [] };
  const folded = new Set(base.folded); const ids = [...base.folded];
  let net = BigInt(base.netLamports); let peak = BigInt(base.peakLamports);
  for (const exit of exits) {
    if (folded.has(exit.exitId)) continue;
    folded.add(exit.exitId); ids.push(exit.exitId);
    net += exit.lossLamports;
    if (net > peak) peak = net;
  }
  if (ids.length > PRIVATE_KERNEL_DAY_MAX_EXITS) return "unknown";
  const next: PrivateKernelDayLoss = { utcDay, netLamports: net.toString(), peakLamports: peak.toString(), folded: ids };
  return { record: next, changed: record === null || record.utcDay !== utcDay || ids.length !== base.folded.length };
}
/** `kernel_daily_loss:<limit lamports>` once the day's running net loss reached the daily loss stop at any point that day; null otherwise. */
export function privateKernelDailyLossRefusal(dailyLoss: PrivateKernelCap | undefined, record: PrivateKernelDayLoss): string | null {
  if (!dailyLoss) return null;
  return BigInt(record.peakLamports) >= BigInt(dailyLoss.lamports) ? `kernel_daily_loss:${dailyLoss.lamports}` : null;
}
function parseDayLoss(value: unknown): PrivateKernelDayLoss {
  if (!isRecord(value) || Reflect.ownKeys(value).length !== 4) invalid();
  const { utcDay, netLamports, peakLamports, folded } = value;
  if (typeof utcDay !== "string" || !DAY.test(utcDay) || typeof netLamports !== "string" || !SIGNED.test(netLamports)
    || typeof peakLamports !== "string" || !SIGNED.test(peakLamports) || BigInt(peakLamports) < 0n || BigInt(peakLamports) < BigInt(netLamports)
    || !Array.isArray(folded) || folded.length > PRIVATE_KERNEL_DAY_MAX_EXITS
    || folded.some((item) => typeof item !== "string" || !UUID4.test(item)) || new Set(folded).size !== folded.length) invalid();
  return { utcDay, netLamports, peakLamports, folded: [...folded as string[]] };
}

interface DayLossSnapshot { schemaVersion: 1; localProfileId: string; agentId: string; record: PrivateKernelDayLoss | null }
export function privateKernelDayLossFiles(agentId: string): { snapshotFile: string; markerFile: string } {
  const stem = `kernel-day-loss-${createHash("sha256").update(agentId, "utf8").digest("hex")}`;
  return { snapshotFile: `${stem}.json`, markerFile: `${stem}.initialized` };
}
export interface PrivateKernelDayLossOptions {
  directory: string; localProfileId: string; agentIds: readonly string[];
  /** Existing daemon writer capability; this store never creates a second lock. */
  assertAvailable(): void;
}
const MAX_DAY_LOSS_BYTES = 64 * 1024;
type DaySlot = { kind: "held" } | { kind: "open"; storage: OwnedJsonSnapshot<DayLossSnapshot> };

/** The per-agent day-loss record. `fold` is the only writer; any failure throws (the caller refuses new buys) and holds the agent's slot until
 * the daemon restarts. Never read by an exit path. */
export class PrivateKernelDayLossStore {
  readonly #options: PrivateKernelDayLossOptions;
  readonly #agentIds: string[];
  readonly #slots = new Map<string, DaySlot>();
  #closed = false;
  constructor(options: PrivateKernelDayLossOptions) {
    if (!isRecord(options) || typeof options.directory !== "string" || !path.isAbsolute(options.directory) || !isId(options.localProfileId)
      || !Array.isArray(options.agentIds) || options.agentIds.some((id) => !isId(id)) || typeof options.assertAvailable !== "function") invalid();
    this.#agentIds = [...options.agentIds]; this.#options = { ...options, directory: path.resolve(options.directory), agentIds: this.#agentIds };
  }
  addAgent(agentId: string): void { addRunnerAgent(this.#agentIds, agentId); }
  /** The day's record after folding `positions`' exits of the UTC day of `nowMs` that are not folded yet (one write when anything changed;
   * the file is created by the first fold). Throws `state_unavailable` when the record cannot be read, folded or written. */
  fold(agentId: string, positions: readonly PrivatePosition[], nowMs: number): PrivateKernelDayLoss {
    const day = privateKernelUtcDay(nowMs);
    const slot = this.#slot(agentId);
    if (slot.kind !== "open") throw new PrivateKernelLimitError("state_unavailable");
    let snapshot: DayLossSnapshot;
    try { snapshot = slot.storage.read(); } catch { this.#slots.set(agentId, { kind: "held" }); throw new PrivateKernelLimitError("state_unavailable"); }
    // A day the record cannot count (the clock behind the record's day, or more exits than the bound) writes nothing and holds nothing:
    // it refuses new buys until the day can be counted again.
    const folded = privateKernelDayLossFold(snapshot.record, privateKernelDayExits(positions, day), day);
    if (folded === "unknown") throw new PrivateKernelLimitError("state_unavailable");
    if (folded.changed) {
      try { slot.storage.commit({ ...snapshot, record: folded.record }); }
      catch { this.#slots.set(agentId, { kind: "held" }); throw new PrivateKernelLimitError("state_unavailable"); }
    }
    return structuredClone(folded.record);
  }
  close(): void {
    this.#closed = true;
    for (const slot of this.#slots.values()) if (slot.kind === "open") { try { slot.storage.close(); } catch { /* Preserve files. */ } }
    this.#slots.clear();
  }
  #slot(agentId: string): DaySlot {
    if (this.#closed) throw new PrivateKernelLimitError("closing");
    if (!isId(agentId) || !this.#agentIds.includes(agentId)) throw new PrivateKernelLimitError("unknown_agent");
    const current = this.#slots.get(agentId);
    if (current) return current;
    let slot: DaySlot;
    try {
      this.#options.assertAvailable();
      const scope = { localProfileId: this.#options.localProfileId, agentId };
      slot = { kind: "open", storage: new OwnedJsonSnapshot<DayLossSnapshot>({ directory: this.#options.directory, ...privateKernelDayLossFiles(agentId),
        marker: { schemaVersion: 1, localProfileId: scope.localProfileId, agentId, kind: "kernel_day_loss" }, maximumBytes: MAX_DAY_LOSS_BYTES,
        initial: { schemaVersion: 1, ...scope, record: null }, assertAvailable: this.#options.assertAvailable,
        decode: (value) => {
          if (!isRecord(value) || Reflect.ownKeys(value).length !== 4 || value.schemaVersion !== 1 || value.localProfileId !== scope.localProfileId
            || value.agentId !== agentId) invalid();
          return { schemaVersion: 1, ...scope, record: value.record === null ? null : parseDayLoss(value.record) };
        } }) };
    } catch { slot = { kind: "held" }; }
    this.#slots.set(agentId, slot);
    return slot;
  }
}

// ---- the decisions the daemon wires -----------------------------------------------------------------------------------------------
export const PRIVATE_KERNEL_DAILY_LOSS_UNKNOWN = "kernel_daily_loss_unknown";
/** What the kernel decisions read (the daemon: the spend limits, the position ledger, the journal, the outside buys and the day-loss store). */
export interface PrivateKernelReaders {
  limits(): PrivateKernelLimits;
  /** The retained positions; null when no position ledger exists. */
  positions(): readonly PrivatePosition[] | null;
  attempts(): readonly PrivateSubmissionAttempt[];
  /** Buy reservations that never become a managed position (evicted, pre-enable, taken off management); null when unknown. */
  outside(): ReadonlySet<string> | null;
  /** The day's record folded from `positions` (PrivateKernelDayLossStore.fold); throws when the day cannot be counted. */
  day(positions: readonly PrivatePosition[]): PrivateKernelDayLoss;
}
/** Where the daemon reads the kernel decisions from (daemon.ts wires its stores; the DCA end-to-end spec wires the same store classes). */
export interface PrivateKernelSources {
  /** The agent's spend limits at `nowMs` (the spend ledger's status). */
  limits(agentId: string, nowMs: number): PrivateKernelLimits;
  /** The position ledger; undefined or null when none exists. */
  positions(): Pick<PrivatePositionLedger, "positions" | "managedFrom" | "evicted"> | null | undefined;
  /** The agent's submission journal attempts (a throw is state_unavailable to the caller). */
  attempts(agentId: string): readonly PrivateSubmissionAttempt[];
  /** The day-loss store (its fold is the only writer). */
  days(): Pick<PrivateKernelDayLossStore, "fold">;
}
/** The kernel decisions' readers of one agent at `nowMs`: the outside buys are the evicted ones, the pre-enable buys and the owner-unmanaged
 * ones of the watermark (null while no watermark exists); the day is folded on the buy side only, never by an exit. */
export function privateKernelReadersOf(sources: PrivateKernelSources, agentId: string, nowMs: number): PrivateKernelReaders {
  return {
    limits: () => sources.limits(agentId, nowMs),
    positions: () => sources.positions()?.positions(agentId) ?? null,
    attempts: () => sources.attempts(agentId),
    outside: () => {
      const ledger = sources.positions(); const managed = ledger?.managedFrom(agentId);
      return ledger && managed ? new Set([...ledger.evicted(agentId), ...managed.preEnable, ...(managed.ownerUnmanaged ?? []).map((item) => item.reservationId)]) : null;
    },
    day: (list) => sources.days().fold(agentId, list, nowMs),
  };
}
/** One new buy of `amountLamports` against the kernel limits, in the A2 order (open trades, then the loss): null passes; `kernel_open_total:*`,
 * `kernel_daily_loss:*`, `kernel_daily_loss_unknown` (the day's record cannot be read, folded or written) or `state_unavailable` (no position
 * ledger or watermark). Nothing is read for a limit that is not set; the day is folded only while `dailyLoss` is set. A reader's throw
 * propagates (the caller refuses state_unavailable). */
export function privateKernelEntryRefusal(readers: PrivateKernelReaders, amountLamports: bigint): string | null {
  const limits = readers.limits();
  if (!limits.openTotal && !limits.dailyLoss) return null;
  const positions = readers.positions();
  if (!positions) return "state_unavailable";
  if (limits.openTotal) {
    const outside = readers.outside();
    if (!outside) return "state_unavailable";
    const refusal = privateKernelOpenTotalRefusal(limits.openTotal, privateKernelOpenCost(positions, readers.attempts(), outside), amountLamports);
    if (refusal) return refusal;
  }
  if (!limits.dailyLoss) return null;
  let day: PrivateKernelDayLoss;
  try { day = readers.day(positions); } catch { return PRIVATE_KERNEL_DAILY_LOSS_UNKNOWN; }
  return privateKernelDailyLossRefusal(limits.dailyLoss, day);
}
/** The brain's hold of a signal (plan 12.2): `daily_loss_stop` once the day's loss reached the stop, `admission_unavailable` when it cannot be
 * told (any read or the day's fold failed), null otherwise (no daily loss stop set: nothing is folded). Never throws. */
export function privateKernelHold(readers: Pick<PrivateKernelReaders, "limits" | "positions" | "day">): "daily_loss_stop" | "admission_unavailable" | null {
  try {
    const limits = readers.limits();
    if (!limits.dailyLoss) return null;
    const positions = readers.positions();
    if (!positions) return "admission_unavailable";
    return privateKernelDailyLossRefusal(limits.dailyLoss, readers.day(positions)) ? "daily_loss_stop" : null;
  } catch { return "admission_unavailable"; }
}

// ---- owner texts ----------------------------------------------------------------------------------------------------------------
/** The owner text of a kernel refusal, bare (the entry gate) or `submit:`-prefixed (the sign-time callback); null for any other reason. */
export function privateKernelReasonText(reason: string | null | undefined): string | null {
  const code = typeof reason === "string" && reason.startsWith("submit:") ? reason.slice("submit:".length) : reason;
  if (typeof code !== "string") return null;
  if (code === PRIVATE_KERNEL_DAILY_LOSS_UNKNOWN) {
    return "Not bought: today's losses could not be counted, so your daily loss stop holds new buys. Sells keep running.";
  }
  const match = /^(kernel_open_total|kernel_daily_loss):([1-9][0-9]{0,10})$/.exec(code);
  if (!match) return null;
  const amount = privateLamportsToSol(match[2]!);
  return match[1] === "kernel_open_total"
    ? `Not bought: your open trades plus this buy would be above your most in open trades (${amount}). Nothing was spent.`
    : `Not bought: today's realised losses from sells, after today's earlier realised profits, reached your daily loss stop (${amount}). `
      + "No new buys until 00:00 UTC; sells keep running.";
}
/** Stage K (review K-2): the most in open trades and the daily loss stop as the arm card and the seal card show them ("no limit" when absent). */
export function privateKernelLimitsLine(caps: PrivateKernelLimits): string {
  const text = (cap: PrivateKernelCap | undefined): string => (cap ? privateLamportsToSol(cap.lamports) : "no limit");
  return `  Most in open trades: ${text(caps.openTotal)}  Daily loss stop (UTC day, ${PRIVATE_KERNEL_DAY_LOSS_WORDS}): ${text(caps.dailyLoss)}`;
}
/** Review K-2b: the owner text of a saved limits change whose reply carries `kernelSealHeld` (`<agent>` replaced by the caller). */
export const PRIVATE_KERNEL_SEAL_HELD_TEXT = "Your settings seal was not renewed: the most in open trades or the daily loss stop on this computer is missing "
  + "or higher than at your last seal, and this change did not set it. New buys stay paused until you review the values and seal again "
  + "(balchemy runner owner-pin <agent>, or the seal card in the cockpit). Stop-loss and take-profit keep running.";
/** The cockpit's K5 session rule as it applies to a kernel limit raise or removal (the cockpit sends the passphrase it already holds). */
export const PRIVATE_KERNEL_SESSION_PROOF_WORDS = "needs your trading wallet passphrase, asked again unless this cockpit accepted it in the last 15 minutes";
/** Plan 12.2 (the running net, D-20261128-10): how every owner text names what the daily loss stop counts. */
export const PRIVATE_KERNEL_DAY_LOSS_WORDS = "realised losses from sells today, after today's earlier realised profits";
