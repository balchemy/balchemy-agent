/** Agent language layer L7 (design m0m1/design/AJAN-DIL-KATMANI-2026-11-29.md section 2.4 "Execution"; D-20261202-16, D-20261203-02): the
 * durable records of one-off buys from a confirmed chat plan. One fsynced snapshot per agent (OwnedJsonSnapshot under the daemon's exclusive
 * writer, one synchronous read-check-commit per change), modelled on the DCA add records (private-dca-store.ts). A separate, registry-listed
 * file: an older runner never opens it and never meets an ad-hoc key in the intent store, the journal or the position ledger.
 *
 * A record is written `running`, with its fresh UUID v4 reservationId and its digest-bound plan (the chat plan, the approved row and its
 * approval digest, the mint, amount and slippage, the confirmed AI-mode head with its rules digest and the exit snapshot taken from it), BEFORE
 * any reservation or network call; it is never rebuilt. A crash leaves it `running`; recovery resolves it from the journal only (an attempt for
 * its reservation: submitted, else refused interrupted). An ambiguous build or submission is `held` until the journal or the spend ledger
 * proves it. Only one buy per agent is `running`, and one chat plan step is bought at most once while its record is kept (the step's id is the
 * idempotency key, design 2.4). A submitted record is kept until its lot opens (`opened`) or its buy is proven not landed (`not_landed`): the
 * exit worker opens the lot from it (its exit snapshot, buy digest, slippage and head), so a landed buy always gets its stop-loss. Capacity makes
 * room only by evicting the oldest settled record (opened whose lot is no longer held, not_landed, refused) that is older than a chat plan's
 * whole life, so a step's record outlives every plan that could approve it again.
 *
 * The readers here are unconditional (D-20261202-06): only creating a record depends on PRIVATE_ADHOC_BUYS_ENABLED (its caller, the ad-hoc
 * worker). Nothing here builds, signs or sends. */
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { OwnedJsonSnapshot } from "./owned-json-snapshot.js";
import { isId, isRecord, isTimestamp } from "./protocol.js";
import { isSolanaAddress } from "./solana-base58.js";
import { privateExitSnapshotValid, type PrivateExitSnapshot } from "./private-exit-triggers.js";
import { PRIVATE_EXECUTION_MAX_SLIPPAGE_BPS } from "./private-sizing.js";
import { addRunnerAgent } from "./agent-roster.js";

export const PRIVATE_ADHOC_BUY_STATES = ["running", "submitted", "opened", "not_landed", "refused", "held"] as const;
export type PrivateAdhocBuyState = typeof PRIVATE_ADHOC_BUY_STATES[number];
export const PRIVATE_ADHOC_MAX_BUYS = 64;
/** A settled record is evicted only once it is older than this (a chat plan's 15-minute life, plus margin): the step it bought can never be
 * approved again while its record could still be needed as the step's consumed marker. */
export const PRIVATE_ADHOC_MIN_KEEP_MS = 60 * 60_000;
const MAX_BYTES = 256 * 1024;
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HEX = /^[0-9a-f]{64}$/;
const REVISION = /^brr_[0-9a-f]{64}$/;
const STEP = /^s(?:[1-9]|1[0-2])$/;
const U64 = /^(0|[1-9][0-9]{0,19})$/;
const U64_MAX = 18_446_744_073_709_551_615n;
const REASON = /^[a-z0-9_:]{1,96}$/;
const ATTEMPT = /^att:[0-9a-f]{32}$/;

export interface PrivateAdhocBuy {
  reservationId: string;
  /** The chat plan (UUID v4) and its approved row's step id; with `chatPlanDigest` and `approvalDigest` (64 hex, the runner's `sha256:` prefix
   * stripped), the audit bindings the request carries (D-20261202-10). */
  planId: string; stepId: string; chatPlanDigest: string; approvalDigest: string;
  mint: string; walletAddress: string; amountLamports: string; slippageBps: number;
  /** The confirmed AI-mode head the plan was built against (D-20261202-16) and its rules digest; the position opens with origin `judgment`
   * and this revision (design 2.4: no new ledger key). */
  ruleRevisionId: string; rulesDigest: string;
  /** The head's effective exit when the record was created: the position always opens with the head's exits and the owner's stop. */
  exit: PrivateExitSnapshot;
  runtimeVersion: number;
  /** privateAdhocBuyDigest of every field above (with the scope and createdAt): the spend reservation's and the position's plan digest. */
  buyDigest: string;
  state: PrivateAdhocBuyState; reason: string | null; attemptKey: string | null; createdAt: number; updatedAt: number;
}
export type PrivateAdhocBuyInput = Omit<PrivateAdhocBuy, "state" | "reason" | "attemptKey" | "updatedAt">;
export type PrivateAdhocBuyFields = Omit<PrivateAdhocBuyInput, "buyDigest"> & { localProfileId: string; agentId: string };
export type PrivateAdhocBuyChange = { state: "submitted"; attemptKey: string; reason: string | null }
  | { state: "refused" | "held"; reason: string }
  | { state: "opened"; units: string }
  | { state: "not_landed"; reason: string };

export const PRIVATE_ADHOC_STORE_ERRORS = ["invalid_request", "unknown_agent", "buy_conflict", "buy_running", "step_used", "capacity_exhausted",
  "clock_rollback", "state_unavailable", "closing"] as const;
export class PrivateAdhocStoreError extends Error {
  constructor(readonly code: typeof PRIVATE_ADHOC_STORE_ERRORS[number]) { super(`Ad-hoc buy store ${code}`); this.name = "PrivateAdhocStoreError"; }
}
function fail(code: PrivateAdhocStoreError["code"] = "invalid_request"): never { throw new PrivateAdhocStoreError(code); }
function exact(value: unknown, keys: readonly string[]): asserts value is Record<string, unknown> {
  if (!isRecord(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail();
  const fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(fields, key))
    || Object.values(fields).some((field) => !("value" in field) || !field.enumerable)) fail();
}
function u64(value: unknown): value is string { return typeof value === "string" && U64.test(value) && BigInt(value) <= U64_MAX; }
const nullable = (value: unknown, check: (item: unknown) => boolean): boolean => value === null || check(value);
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
/** The digest that binds every plan field of one ad-hoc buy (64 hex). */
export function privateAdhocBuyDigest(fields: PrivateAdhocBuyFields): string {
  return createHash("sha256").update(canonical(["balchemy.private-adhoc-buy.v1", fields.localProfileId, fields.agentId, fields.reservationId,
    fields.planId, fields.stepId, fields.chatPlanDigest, fields.approvalDigest, fields.mint, fields.walletAddress, fields.amountLamports,
    fields.slippageBps, fields.ruleRevisionId, fields.rulesDigest, fields.exit, fields.runtimeVersion, fields.createdAt]), "utf8").digest("hex");
}
/** The spend-ledger jobId of an ad-hoc buy's reservation (an isId value no signal job or DCA add can take). */
export function privateAdhocJobId(buyDigest: string): string { return `adhoc:${buyDigest}`; }
/** Records whose outcome or lot is not settled yet (their mint is in flight for the re-bind; a running one holds sells). */
export function privateAdhocBuyUnsettled(buy: Pick<PrivateAdhocBuy, "state">): boolean {
  return buy.state === "running" || buy.state === "held" || buy.state === "submitted";
}

function parseBuy(value: unknown, scope: { localProfileId: string; agentId: string }): PrivateAdhocBuy {
  exact(value, ["reservationId", "planId", "stepId", "chatPlanDigest", "approvalDigest", "mint", "walletAddress", "amountLamports", "slippageBps",
    "ruleRevisionId", "rulesDigest", "exit", "runtimeVersion", "buyDigest", "state", "reason", "attemptKey", "createdAt", "updatedAt"]);
  const v = value;
  if (typeof v.reservationId !== "string" || !UUID4.test(v.reservationId) || typeof v.planId !== "string" || !UUID4.test(v.planId)
    || typeof v.stepId !== "string" || !STEP.test(v.stepId) || typeof v.chatPlanDigest !== "string" || !HEX.test(v.chatPlanDigest)
    || typeof v.approvalDigest !== "string" || !HEX.test(v.approvalDigest) || !isSolanaAddress(v.mint) || !isSolanaAddress(v.walletAddress)
    || !u64(v.amountLamports) || BigInt(v.amountLamports) <= 0n || !Number.isSafeInteger(v.slippageBps) || (v.slippageBps as number) < 1
    || (v.slippageBps as number) > PRIVATE_EXECUTION_MAX_SLIPPAGE_BPS || typeof v.ruleRevisionId !== "string" || !REVISION.test(v.ruleRevisionId)
    || typeof v.rulesDigest !== "string" || !HEX.test(v.rulesDigest) || !privateExitSnapshotValid(v.exit) || !Number.isSafeInteger(v.runtimeVersion)
    || (v.runtimeVersion as number) < 0 || typeof v.buyDigest !== "string" || !HEX.test(v.buyDigest)
    || !PRIVATE_ADHOC_BUY_STATES.includes(v.state as PrivateAdhocBuyState) || !nullable(v.reason, (item) => typeof item === "string" && REASON.test(item))
    || !nullable(v.attemptKey, (item) => typeof item === "string" && ATTEMPT.test(item)) || !isTimestamp(v.createdAt) || !isTimestamp(v.updatedAt)
    || v.updatedAt < v.createdAt) fail();
  const state = v.state as PrivateAdhocBuyState;
  // Shape: an attempt key only once signed; every failed or ambiguous outcome names its reason; running names none.
  const attempt = v.attemptKey !== null;
  const ok = state === "running" ? !attempt && v.reason === null
    : state === "submitted" || state === "opened" ? attempt
      : state === "not_landed" ? v.reason !== null
        : !attempt && v.reason !== null;
  if (!ok) fail();
  const buy: PrivateAdhocBuy = { reservationId: v.reservationId, planId: v.planId, stepId: v.stepId, chatPlanDigest: v.chatPlanDigest,
    approvalDigest: v.approvalDigest, mint: v.mint as string, walletAddress: v.walletAddress as string, amountLamports: v.amountLamports,
    slippageBps: v.slippageBps as number, ruleRevisionId: v.ruleRevisionId, rulesDigest: v.rulesDigest, exit: structuredClone(v.exit) as PrivateExitSnapshot,
    runtimeVersion: v.runtimeVersion as number, buyDigest: v.buyDigest, state, reason: v.reason as string | null, attemptKey: v.attemptKey as string | null,
    createdAt: v.createdAt, updatedAt: v.updatedAt };
  // The buy digest binds every plan field (a tampered or mis-copied record never opens a lot or builds).
  const { buyDigest, state: _state, reason: _reason, attemptKey: _attempt, updatedAt: _updated, ...fields } = buy;
  void _state; void _reason; void _attempt; void _updated;
  if (privateAdhocBuyDigest({ ...scope, ...fields }) !== buyDigest) fail();
  return buy;
}
interface Snapshot { schemaVersion: 1; localProfileId: string; agentId: string; lastObservedAt: number; buys: PrivateAdhocBuy[] }
function parseSnapshot(value: unknown, scope: { localProfileId: string; agentId: string }): Snapshot {
  exact(value, ["schemaVersion", "localProfileId", "agentId", "lastObservedAt", "buys"]);
  if (value.schemaVersion !== 1 || value.localProfileId !== scope.localProfileId || value.agentId !== scope.agentId || !isTimestamp(value.lastObservedAt)
    || !Array.isArray(value.buys) || value.buys.length > PRIVATE_ADHOC_MAX_BUYS) fail();
  const buys = (value.buys as unknown[]).map((item) => parseBuy(item, scope));
  const mark = value.lastObservedAt as number;
  if (new Set(buys.map((item) => item.reservationId)).size !== buys.length || new Set(buys.map((item) => `${item.planId}:${item.stepId}`)).size !== buys.length
    || buys.some((item) => item.updatedAt > mark) || buys.filter((item) => item.state === "running").length > 1) fail();
  return { schemaVersion: 1, ...scope, lastObservedAt: mark, buys };
}
function freeze<T>(value: T): T { if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
export function privateAdhocStoreFiles(agentId: string): { snapshotFile: string; markerFile: string } {
  const stem = `adhoc-buys-${createHash("sha256").update(agentId, "utf8").digest("hex")}`;
  return { snapshotFile: `${stem}.json`, markerFile: `${stem}.initialized` };
}

export interface PrivateAdhocStoreOptions { directory: string; localProfileId: string; agentIds: readonly string[]; assertAvailable(): void }
type Slot = { kind: "held" } | { kind: "open"; storage: OwnedJsonSnapshot<Snapshot> };

export class PrivateAdhocStore {
  readonly #options: PrivateAdhocStoreOptions;
  readonly #agentIds: string[];
  readonly #slots = new Map<string, Slot>();
  #closed = false;
  constructor(options: PrivateAdhocStoreOptions) {
    if (!isRecord(options) || typeof options.directory !== "string" || !path.isAbsolute(options.directory) || !isId(options.localProfileId)
      || !Array.isArray(options.agentIds) || options.agentIds.some((id) => !isId(id)) || typeof options.assertAvailable !== "function") fail();
    this.#agentIds = [...options.agentIds]; this.#options = { ...options, directory: path.resolve(options.directory), agentIds: this.#agentIds };
  }
  /** An agent added to the running daemon (agent-roster.ts). */
  addAgent(agentId: string): void { addRunnerAgent(this.#agentIds, agentId); }
  /** Read-only; an agent without ad-hoc buys creates no file. */
  read(agentId: string): readonly PrivateAdhocBuy[] {
    return freeze((this.#read(agentId, false)?.buys ?? []).map((item) => structuredClone(item)));
  }
  buy(agentId: string, reservationId: string): PrivateAdhocBuy | undefined { return this.read(agentId).find((item) => item.reservationId === reservationId); }
  /** Writes a new buy `running` (durable before any reservation or network call). Refuses a second running buy of the agent, a chat plan step
   * already bought (`step_used`, the step's id is the idempotency key) and a reused reservationId. `keep`: the entry reservationIds of lots still
   * held (not closed); their opened records are never evicted for room (capacity_exhausted instead). */
  begin(agentId: string, input: PrivateAdhocBuyInput, nowMs: number, keep: ReadonlySet<string> = new Set()): PrivateAdhocBuy {
    if (!isRecord(input)) fail();
    return this.#mutate(agentId, nowMs, false, (snapshot, at) => {
      if (input.createdAt !== at) fail();
      const buy = parseBuy({ ...input, state: "running", reason: null, attemptKey: null, updatedAt: at }, { localProfileId: this.#options.localProfileId, agentId });
      if (snapshot.buys.some((item) => item.reservationId === buy.reservationId)) fail("buy_conflict");
      if (snapshot.buys.some((item) => item.planId === buy.planId && item.stepId === buy.stepId)) fail("step_used");
      if (snapshot.buys.some((item) => item.state === "running")) fail("buy_running");
      let buys = [...snapshot.buys];
      if (buys.length >= PRIVATE_ADHOC_MAX_BUYS) {
        const evictable = (item: PrivateAdhocBuy): boolean => at - item.createdAt >= PRIVATE_ADHOC_MIN_KEEP_MS
          && ((item.state === "opened" && !keep.has(item.reservationId)) || item.state === "not_landed" || item.state === "refused");
        const oldest = buys.filter(evictable).sort((a, b) => a.updatedAt - b.updatedAt)[0];
        if (!oldest) fail("capacity_exhausted");
        buys = buys.filter((item) => item !== oldest);
      }
      return { next: { ...snapshot, buys: [...buys, buy] }, result: buy };
    });
  }
  /** Compare-and-set on the buy's state. The outcome of a `running` buy is recorded even while the wall clock is behind the mark (clamped to
   * it), so a clock step never leaves it running. */
  update(agentId: string, reservationId: string, expected: PrivateAdhocBuyState, change: PrivateAdhocBuyChange, nowMs: number): PrivateAdhocBuy {
    const allowed: Readonly<Record<PrivateAdhocBuyState, readonly PrivateAdhocBuyState[]>> = { running: ["submitted", "refused", "held"],
      held: ["submitted", "refused"], submitted: ["opened", "not_landed"], opened: [], not_landed: [], refused: [] };
    if (!isRecord(change) || !allowed[expected]?.includes(change.state)) fail();
    if (change.state === "opened" && !u64(change.units)) fail();
    return this.#mutate(agentId, nowMs, expected === "running", (snapshot, at) => {
      const index = snapshot.buys.findIndex((item) => item.reservationId === reservationId);
      const existing = snapshot.buys[index];
      if (!existing || existing.state !== expected) fail("buy_conflict");
      const fields = change.state === "submitted" ? { state: change.state, attemptKey: change.attemptKey, reason: change.reason }
        : change.state === "opened" ? { state: change.state, reason: null }
          : { state: change.state, reason: change.reason };
      const next = parseBuy({ ...existing, ...fields, updatedAt: Math.max(at, existing.updatedAt) }, { localProfileId: this.#options.localProfileId, agentId });
      const buys = [...snapshot.buys]; buys[index] = next;
      return { next: { ...snapshot, buys }, result: next };
    });
  }
  close(): void {
    this.#closed = true;
    for (const slot of this.#slots.values()) if (slot.kind === "open") { try { slot.storage.close(); } catch { /* Preserve files. */ } }
    this.#slots.clear();
  }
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
      const scope = { localProfileId: this.#options.localProfileId, agentId };
      let parsed: Snapshot;
      try { parsed = parseSnapshot(structuredClone({ ...next, lastObservedAt: Math.max(at, snapshot.lastObservedAt) }), scope); } catch { return fail(); }
      if (Buffer.byteLength(JSON.stringify(parsed), "utf8") > MAX_BYTES) fail("capacity_exhausted");
      try { slot.storage.commit(parsed); }
      catch { this.#slots.set(agentId, { kind: "held" }); return fail("state_unavailable"); }
    }
    return freeze(structuredClone(result));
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
    const files = privateAdhocStoreFiles(agentId);
    const exists = (name: string): boolean => {
      try { fs.lstatSync(path.join(this.#options.directory, name)); return true; }
      catch (error: unknown) { if (isRecord(error) && error.code === "ENOENT") return false; throw error; }
    };
    try { if (!create && !exists(files.markerFile) && !exists(files.snapshotFile)) return undefined; }
    catch { const held: Slot = { kind: "held" }; this.#slots.set(agentId, held); return held; }
    try {
      const scope = { localProfileId: this.#options.localProfileId, agentId };
      const storage = new OwnedJsonSnapshot<Snapshot>({ directory: this.#options.directory, ...files,
        marker: { schemaVersion: 1, localProfileId: scope.localProfileId, agentId, kind: "adhoc_buys" }, maximumBytes: MAX_BYTES,
        initial: { schemaVersion: 1, ...scope, lastObservedAt: 0, buys: [] }, assertAvailable: this.#options.assertAvailable,
        decode: (value) => parseSnapshot(value, scope) });
      const slot: Slot = { kind: "open", storage }; this.#slots.set(agentId, slot); return slot;
    } catch { const held: Slot = { kind: "held" }; this.#slots.set(agentId, held); return held; }
  }
}
