/** Agent language layer L8 (design m0m1/design/AJAN-DIL-KATMANI-2026-11-29.md sections 2.4 and 2.5; D-20261202-16, D-20261203-02): the
 * standing chat exits. A conditional exit the owner approved on a chat plan card (its own typed yes and the data choice `keep_numbers`) lives
 * here for the life of the position it is bound to, never in the plan store (a plan lives 15 minutes) and never as a key of the position
 * ledger (D-20261129-31: an older runner keeps reading the ledger and running every code exit). One fsynced snapshot per agent
 * (OwnedJsonSnapshot under the daemon's exclusive writer), modelled on the one-off buy records (private-adhoc-store.ts); a separate,
 * registry-listed file an older runner never opens.
 *
 * A record is written once, only from the owner socket's proven plan_approve (the brain service), and never changed: it carries its own copy
 * of everything a review shows (the owner's condition and sell words, the share, the coin, `after`), because the plan is evicted long before
 * the position closes. Its id is `cx_` plus 24 hex (D-20261202-16), derived from the agent, the plan and the step, so one step makes at most
 * one instruction. Which position it is bound to:
 * - `held_position`: the AI-bought positions of the coin the agent held at the yes (`positionIds`, at least one; the yes is refused when the
 *   agent held none, or held a lot of the coin that was not AI-bought).
 * - `this_buy`: the position the plan's own one-off buy (`buyStepId`) opens; resolved when read, from the one-off buy record (its
 *   reservationId) to the position's entry, and only when that entry's plan digest is the buy's digest (review R3 recheck N1). Until that buy
 *   opens a position the instruction is bound to nothing.
 * An instruction is offered (privateChatExitInstructions) only while its position is open and AI-bought (origin `judgment`) and of its coin.
 * A review may cite its id; code takes the stored share, the model never states it (design 2.5), and the exit worker sells it as `model_exit`
 * under every limit of an AI sell (no new trigger).
 *
 * Review R3-1: every record carries `mac`, a purpose-fixed tag of the trading wallet's unlocked key (private-trading-keystore.ts authorityTag,
 * purpose `chat_exit`) over its id and digest, made only at the owner socket's proven yes (`record` takes the tag function from its caller,
 * the brain service). The id and digest are plain hashes of public fields, so a same-user file write could otherwise create a standing exit
 * the owner never approved (the class of private-authority-seal.ts). The structural reader here never checks the tag (a read with a locked
 * wallet must not latch the store held); the brain checks every record's tag before any instruction is offered
 * (privateChatExitMacFields), and one record whose tag does not verify, or a wallet that cannot verify, offers none and the review holds
 * fail closed.
 *
 * Review R3-9 (withdrawal) and R3 recheck N2 (recover): the owner withdraws a standing exit with a withdrawal record (`withdrawals`), written
 * only at the owner socket's proven frame and tagged with the same `chat_exit` key over its own tuple, so a same-user write cannot fake one.
 * The snapshot carries a `seal`, a `chat_exit` tag over the whole stored content (every exit and withdrawal with their tags and the clock
 * mark), renewed at every proven write: deleting one withdrawal (to bring a withdrawn exit back), adding or changing a record breaks the seal,
 * and the brain then offers no exit (`chat_exits_unverified`) until the owner's proven recover withdraws every stored exit. A proven write
 * first verifies the stored seal, so a tampered file is never re-sealed by the next yes. Review B2 (D-20261203-16): the anti-rollback anchor
 * is the mark file (`chat-exit-mark-*`, a separate registry-listed store): it names the current seal, tagged with the same `chat_exit` key
 * over its own tuple, and every proven write commits it BEFORE the snapshot it names (a crash between the two fails closed: the recover).
 * Stored exits verify only when a mark that verifies names their seal, so putting back an earlier copy of the snapshot alone (saved before a
 * withdrawal) or deleting the mark offers nothing (`chat_exits_unverified`). Residual (as private-authority-seal.ts documents for its mark
 * and seal): a process of the same OS user that puts back the mark TOGETHER with the snapshot of that time is not caught on this computer,
 * and unlike the authority seal nothing anchors chat exits to Balchemy. Schema 2
 * (`withdrawals`, `seal`) is written by every write of this build; an older reader refuses it (exact keys) and its review holds fail closed.
 * A schema 1 file (no seal) still reads, but one with exits never verifies: the owner's recover rewrites it.
 *
 * The readers here are unconditional (D-20261202-06): only writing a record depends on the switches (its caller). A withdrawal and the recover
 * only ever remove authority; review I8 (D-20261203-17): the daemon still refuses them while chat exits are off (no exit is written then).
 * Nothing here values, builds, signs or sends. */
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { OwnedJsonSnapshot } from "./owned-json-snapshot.js";
import { isId, isRecord, isTimestamp } from "./protocol.js";
import { isSolanaAddress } from "./solana-base58.js";
import { addRunnerAgent } from "./agent-roster.js";
import type { PrivateAdhocBuy } from "./private-adhoc-store.js";
import type { PrivatePosition } from "./private-positions.js";

export const PRIVATE_CHAT_EXIT_AFTER = ["this_buy", "held_position"] as const;
export type PrivateChatExitAfter = typeof PRIVATE_CHAT_EXIT_AFTER[number];
export const PRIVATE_CHAT_EXIT_SELL_BPS = [2500, 5000, 10000] as const;
export type PrivateChatExitSellBps = typeof PRIVATE_CHAT_EXIT_SELL_BPS[number];
/** `cx_` plus 24 lowercase hex (D-20261202-16); the exit worker's rule-id shape (two lowercase letters, `_`, 24 hex) accepts it unchanged. */
export const PRIVATE_CHAT_EXIT_ID = /^cx_[0-9a-f]{24}$/;
export const PRIVATE_CHAT_EXIT_MAX = 64;
/** The most AI-bought lots of one coin a `held_position` yes binds. */
export const PRIVATE_CHAT_EXIT_MAX_POSITIONS = 8;
/** A settled record (its position closed or gone, or its buy never opened one) is evicted for room only once it is this old: longer than a
 * chat plan's whole life, so a step's instruction outlives every plan that could approve it again. */
export const PRIVATE_CHAT_EXIT_MIN_KEEP_MS = 60 * 60_000;
/** The owner's words a record keeps (each an original-text slice of the plan, display-safe). */
export const PRIVATE_CHAT_EXIT_MAX_WORDS_BYTES = 512;
const MAX_BYTES = 256 * 1024;
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HEX = /^[0-9a-f]{64}$/;
const REVISION = /^brr_[0-9a-f]{64}$/;
const STEP = /^s(?:[1-9]|1[0-2])$/;
const POSITION = /^pos:[0-9a-f]{32}$/;
const MAC_TUPLE = "balchemy.private-chat-exit.mac.v1";
/** Review R3-9: the tuple of a withdrawal's tag and of the whole-snapshot seal (each its own, so no record tag stands in for another). */
const WITHDRAWAL_TUPLE = "balchemy.private-chat-exit.withdrawal.v1";
const SEAL_TUPLE = "balchemy.private-chat-exit.seal.v1";
/** Review B2 (D-20261203-16): the tuple of the mark's tag over the seal it names. */
const MARK_TUPLE = "balchemy.private-chat-exit.mark.v1";
const MAX_MARK_BYTES = 4 * 1024;
const WORD_CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** One standing chat exit as stored. */
export interface PrivateChatExit {
  /** `cx_` plus 24 hex: privateChatExitId(agent, plan, step). */
  id: string;
  /** The chat plan (UUID v4), the approved exit row's step id, the plan digest and the row's approval digest (64 hex, `sha256:` stripped). */
  planId: string; stepId: string; chatPlanDigest: string; approvalDigest: string;
  /** The plan's own resolved coin. */
  mint: string;
  after: PrivateChatExitAfter;
  /** `this_buy`: the plan's buy step whose one-off buy opens the position; null for `held_position`. */
  buyStepId: string | null;
  /** `held_position`: the AI-bought positions of the coin held at the yes (1..8, sorted); empty for `this_buy`. */
  positionIds: string[];
  /** The stored share of what is left (code takes it; a review never states it). */
  sellBps: PrivateChatExitSellBps;
  /** The owner's own condition words and sell words, as the card showed them. */
  condition: string; sellWords: string;
  /** The confirmed head the plan was built against (audit only). */
  ruleRevisionId: string;
  createdAt: number;
  /** privateChatExitDigest of every field above with the scope. */
  digest: string;
  /** Review R3-1: the `chat_exit` authority tag (64 hex) over privateChatExitMacFields, made at the proven yes. */
  mac: string;
}
export type PrivateChatExitInput = Omit<PrivateChatExit, "id" | "digest" | "mac">;
/** Review R3-9: the owner's withdrawal of one standing exit, written only at the owner socket's proven frame (never changed afterwards). */
export interface PrivateChatExitWithdrawal {
  /** The withdrawn exit's id and digest (an exit of the same snapshot). */
  id: string; exitDigest: string;
  withdrawnAt: number;
  /** The `chat_exit` tag (64 hex) over privateChatExitWithdrawalMacFields. */
  mac: string;
}
/** The ordered fields a withdrawal's `chat_exit` tag covers. */
export function privateChatExitWithdrawalMacFields(item: Pick<PrivateChatExitWithdrawal, "id" | "exitDigest" | "withdrawnAt">): string[] {
  return [WITHDRAWAL_TUPLE, item.id, item.exitDigest, String(item.withdrawnAt)];
}
/** The trading wallet's `chat_exit` key as a write and a verification use it: `tag` and `verify` throw while the wallet cannot be used
 * (locked, missing or held); `verify` is false for a tag that does not match. */
export interface PrivateChatExitKeys {
  tag(fields: readonly string[]): string;
  verify(fields: readonly string[], tag: string): boolean;
}
/** R3 recheck N2: the closed holds of a new AI buy while the standing chat exits cannot be checked: the trading wallet cannot verify them
 * (`chat_exits_locked`: unlock it), or a stored record, withdrawal or the seal does not verify (`chat_exits_unverified`: the owner's recover). */
export const PRIVATE_CHAT_EXIT_HOLDS = ["chat_exits_locked", "chat_exits_unverified"] as const;
export type PrivateChatExitHold = typeof PRIVATE_CHAT_EXIT_HOLDS[number];
export class PrivateChatExitHoldError extends Error {
  constructor(readonly code: PrivateChatExitHold) { super(`Chat exits ${code}`); this.name = "PrivateChatExitHoldError"; }
}
/** The chat exit hold an error carries, or null for any other error. */
export function privateChatExitHoldOf(error: unknown): PrivateChatExitHold | null {
  return error instanceof PrivateChatExitHoldError && (PRIVATE_CHAT_EXIT_HOLDS as readonly string[]).includes(error.code) ? error.code : null;
}
/** Review R3-1: the ordered fields the `chat_exit` tag of one record covers (its id and its digest, which binds every other field and the
 * scope); the keystore frames them with the purpose, the profile, the agent and the wallet address. */
export function privateChatExitMacFields(exit: Pick<PrivateChatExit, "id" | "digest">): string[] { return [MAC_TUPLE, exit.id, exit.digest]; }

export const PRIVATE_CHAT_EXIT_STORE_ERRORS = ["invalid_request", "unknown_agent", "step_used", "capacity_exhausted", "clock_rollback",
  "state_unavailable", "closing",
  // Review R3-9 and R3 recheck N2: the stored content does not verify (a proven write never re-seals it; only the recover does), the wallet
  // cannot verify or tag (locked, missing or held), the exit to withdraw is not stored, or it is already withdrawn.
  "unverified", "wallet_locked", "exit_not_found", "already_withdrawn"] as const;
export class PrivateChatExitStoreError extends Error {
  constructor(readonly code: typeof PRIVATE_CHAT_EXIT_STORE_ERRORS[number]) { super(`Chat exit store ${code}`); this.name = "PrivateChatExitStoreError"; }
}
function fail(code: PrivateChatExitStoreError["code"] = "invalid_request"): never { throw new PrivateChatExitStoreError(code); }
function exact(value: unknown, keys: readonly string[]): asserts value is Record<string, unknown> {
  if (!isRecord(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail();
  const fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(fields, key))
    || Object.values(fields).some((field) => !("value" in field) || !field.enumerable)) fail();
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
function words(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value === value.trim() && !WORD_CONTROLS.test(value)
    && Buffer.byteLength(value, "utf8") <= PRIVATE_CHAT_EXIT_MAX_WORDS_BYTES;
}
/** Whether owner words can be kept on a standing exit (non-empty, trimmed, no control characters, at most 512 UTF-8 bytes). */
export function privateChatExitWords(value: unknown): value is string { return words(value); }
/** The ids a capacity eviction must keep: every exit bound to an open AI-bought lot now, and every `this_buy` exit whose one-off buy is not
 * settled yet (running, held or submitted). */
export function privateChatExitLive(exits: readonly PrivateChatExit[], positions: readonly PrivatePosition[],
  adhocBuys: readonly PrivateAdhocBuy[]): Set<string> {
  const live = new Set(privateChatExitInstructions(exits, positions, adhocBuys).map((item) => item.id));
  for (const exit of exits) {
    if (exit.after === "this_buy" && adhocBuys.some((item) => item.planId === exit.planId && item.stepId === exit.buyStepId
      && (item.state === "running" || item.state === "held" || item.state === "submitted"))) live.add(exit.id);
  }
  return live;
}
/** The id of the standing exit of one chat plan step (deterministic: one step makes at most one instruction). */
export function privateChatExitId(scope: { localProfileId: string; agentId: string }, planId: string, stepId: string): string {
  return `cx_${createHash("sha256").update(canonical(["balchemy.private-chat-exit.id.v1", scope.localProfileId, scope.agentId, planId, stepId]), "utf8")
    .digest("hex").slice(0, 24)}`;
}
/** The digest that binds every field of one standing exit with its scope (64 hex): a tampered or mis-copied record is never read. */
export function privateChatExitDigest(scope: { localProfileId: string; agentId: string }, fields: Omit<PrivateChatExit, "digest" | "mac">): string {
  return createHash("sha256").update(canonical(["balchemy.private-chat-exit.v1", scope.localProfileId, scope.agentId, fields.id, fields.planId,
    fields.stepId, fields.chatPlanDigest, fields.approvalDigest, fields.mint, fields.after, fields.buyStepId, fields.positionIds, fields.sellBps,
    fields.condition, fields.sellWords, fields.ruleRevisionId, fields.createdAt]), "utf8").digest("hex");
}

function parseExit(value: unknown, scope: { localProfileId: string; agentId: string }): PrivateChatExit {
  exact(value, ["id", "planId", "stepId", "chatPlanDigest", "approvalDigest", "mint", "after", "buyStepId", "positionIds", "sellBps", "condition",
    "sellWords", "ruleRevisionId", "createdAt", "digest", "mac"]);
  const v = value;
  if (typeof v.id !== "string" || !PRIVATE_CHAT_EXIT_ID.test(v.id) || typeof v.planId !== "string" || !UUID4.test(v.planId)
    || typeof v.stepId !== "string" || !STEP.test(v.stepId) || typeof v.chatPlanDigest !== "string" || !HEX.test(v.chatPlanDigest)
    || typeof v.approvalDigest !== "string" || !HEX.test(v.approvalDigest) || !isSolanaAddress(v.mint)
    || !(PRIVATE_CHAT_EXIT_AFTER as readonly unknown[]).includes(v.after) || !Array.isArray(v.positionIds)
    || !(PRIVATE_CHAT_EXIT_SELL_BPS as readonly unknown[]).includes(v.sellBps) || !words(v.condition) || !words(v.sellWords)
    || typeof v.ruleRevisionId !== "string" || !REVISION.test(v.ruleRevisionId) || !isTimestamp(v.createdAt)
    || typeof v.digest !== "string" || !HEX.test(v.digest) || typeof v.mac !== "string" || !HEX.test(v.mac)) fail();
  const positionIds = v.positionIds as unknown[];
  if (positionIds.some((item) => typeof item !== "string" || !POSITION.test(item)) || new Set(positionIds).size !== positionIds.length
    || positionIds.some((item, index) => index > 0 && (positionIds[index - 1] as string) >= (item as string))) fail();
  // Shape: a `this_buy` exit names its buy step and no position; a `held_position` exit names 1..8 positions and no buy step.
  if (v.after === "this_buy" ? typeof v.buyStepId !== "string" || !STEP.test(v.buyStepId) || v.buyStepId === v.stepId || positionIds.length !== 0
    : v.buyStepId !== null || positionIds.length < 1 || positionIds.length > PRIVATE_CHAT_EXIT_MAX_POSITIONS) fail();
  const exit: PrivateChatExit = { id: v.id, planId: v.planId, stepId: v.stepId, chatPlanDigest: v.chatPlanDigest, approvalDigest: v.approvalDigest,
    mint: v.mint as string, after: v.after as PrivateChatExitAfter, buyStepId: v.buyStepId as string | null, positionIds: [...positionIds] as string[],
    sellBps: v.sellBps as PrivateChatExitSellBps, condition: v.condition as string, sellWords: v.sellWords as string, ruleRevisionId: v.ruleRevisionId,
    createdAt: v.createdAt, digest: v.digest, mac: v.mac };
  if (privateChatExitId(scope, exit.planId, exit.stepId) !== exit.id) fail();
  if (privateChatExitDigest(scope, { id: exit.id, planId: exit.planId, stepId: exit.stepId, chatPlanDigest: exit.chatPlanDigest,
    approvalDigest: exit.approvalDigest, mint: exit.mint, after: exit.after, buyStepId: exit.buyStepId, positionIds: exit.positionIds,
    sellBps: exit.sellBps, condition: exit.condition, sellWords: exit.sellWords, ruleRevisionId: exit.ruleRevisionId, createdAt: exit.createdAt }) !== exit.digest) fail();
  return exit;
}
function parseWithdrawal(value: unknown, exits: readonly PrivateChatExit[]): PrivateChatExitWithdrawal {
  exact(value, ["id", "exitDigest", "withdrawnAt", "mac"]);
  const v = value;
  if (typeof v.id !== "string" || !PRIVATE_CHAT_EXIT_ID.test(v.id) || typeof v.exitDigest !== "string" || !HEX.test(v.exitDigest)
    || !isTimestamp(v.withdrawnAt) || typeof v.mac !== "string" || !HEX.test(v.mac)) fail();
  // A withdrawal names an exit of the same snapshot, with that exit's digest, and comes after it.
  const exit = exits.find((item) => item.id === v.id);
  if (!exit || exit.digest !== v.exitDigest || v.withdrawnAt < exit.createdAt) fail();
  return { id: v.id, exitDigest: v.exitDigest, withdrawnAt: v.withdrawnAt, mac: v.mac };
}
/** Schema 1 (written by builds before review R3-9): exits only, no seal. Schema 2: exits, withdrawals and the seal (null only while the
 * snapshot holds nothing). */
interface Snapshot { schemaVersion: 1 | 2; localProfileId: string; agentId: string; lastObservedAt: number; exits: PrivateChatExit[];
  withdrawals: PrivateChatExitWithdrawal[]; seal: string | null }
function parseSnapshot(value: unknown, scope: { localProfileId: string; agentId: string }): Snapshot {
  const v2 = isRecord(value) && value.schemaVersion === 2;
  exact(value, ["schemaVersion", "localProfileId", "agentId", "lastObservedAt", "exits", ...(v2 ? ["withdrawals", "seal"] : [])]);
  if ((value.schemaVersion !== 1 && !v2) || value.localProfileId !== scope.localProfileId || value.agentId !== scope.agentId || !isTimestamp(value.lastObservedAt)
    || !Array.isArray(value.exits) || value.exits.length > PRIVATE_CHAT_EXIT_MAX) fail();
  const exits = (value.exits as unknown[]).map((item) => parseExit(item, scope));
  if (new Set(exits.map((item) => item.id)).size !== exits.length || exits.some((item) => item.createdAt > (value.lastObservedAt as number))) fail();
  if (!v2) return { schemaVersion: 1, ...scope, lastObservedAt: value.lastObservedAt as number, exits, withdrawals: [], seal: null };
  if (!Array.isArray(value.withdrawals) || value.withdrawals.length > exits.length) fail();
  const withdrawals = (value.withdrawals as unknown[]).map((item) => parseWithdrawal(item, exits));
  if (new Set(withdrawals.map((item) => item.id)).size !== withdrawals.length || withdrawals.some((item) => item.withdrawnAt > (value.lastObservedAt as number))) fail();
  // A missing seal over stored exits reads (structurally) but never verifies, so the owner's recover can still rewrite the file.
  const seal = value.seal;
  if (seal !== null && (typeof seal !== "string" || !HEX.test(seal))) fail();
  return { schemaVersion: 2, ...scope, lastObservedAt: value.lastObservedAt as number, exits, withdrawals, seal: seal as string | null };
}
/** Review R3-9: the ordered fields the whole-snapshot `chat_exit` seal covers: the scope, the clock mark, every exit and every withdrawal with
 * their own tags (one digest of their canonical form). */
export function privateChatExitSealFields(snapshot: Pick<Snapshot, "localProfileId" | "agentId" | "lastObservedAt" | "exits" | "withdrawals">): string[] {
  return [SEAL_TUPLE, createHash("sha256").update(canonical(["balchemy.private-chat-exit.sealed.v1", snapshot.localProfileId, snapshot.agentId,
    snapshot.lastObservedAt, snapshot.exits, snapshot.withdrawals]), "utf8").digest("hex")];
}
/** Review B2 (D-20261203-16): the ordered fields the mark's `chat_exit` tag covers (the seal it names). */
export function privateChatExitMarkFields(seal: string): string[] { return [MARK_TUPLE, seal]; }
/** The anchor of one agent's snapshot as stored: the seal it names and its tag. */
export interface PrivateChatExitMark { readonly seal: string; readonly mac: string }
/** What a verification reads of one agent's stored exits (read-only, structural; the brain verifies it with privateChatExitVerified). */
export interface PrivateChatExitSealed {
  readonly exits: readonly PrivateChatExit[];
  readonly withdrawals: readonly PrivateChatExitWithdrawal[];
  readonly seal: string | null;
  readonly sealFields: readonly string[];
  /** Review B2: the mark naming the current seal; null when it is absent, blank or does not decode (stored exits then never verify). */
  readonly mark: PrivateChatExitMark | null;
}
/** Review R3-1, R3-9, B2: true only when every exit's tag, every withdrawal's tag, the whole-snapshot seal and the mark naming that seal
 * verify with the wallet's `chat_exit` key (an empty store is true and asks nothing). A throw of `verify` (a wallet that cannot verify)
 * propagates. */
export function privateChatExitVerified(sealed: PrivateChatExitSealed, verify: PrivateChatExitKeys["verify"]): boolean {
  if (sealed.exits.length === 0 && sealed.withdrawals.length === 0) return true;
  if (sealed.seal === null) return false;
  // Review B2: an earlier copy of the snapshot put back (or the mark deleted) never verifies: the mark names the seal of the last proven write.
  if (sealed.mark === null || sealed.mark.seal !== sealed.seal || verify(privateChatExitMarkFields(sealed.mark.seal), sealed.mark.mac) !== true) return false;
  for (const exit of sealed.exits) if (verify(privateChatExitMacFields(exit), exit.mac) !== true) return false;
  for (const item of sealed.withdrawals) if (verify(privateChatExitWithdrawalMacFields(item), item.mac) !== true) return false;
  return verify(sealed.sealFields, sealed.seal) === true;
}
/** The exits not withdrawn (the only ones a binding, an eviction's live set or a review may read). */
export function privateChatExitStanding(sealed: Pick<PrivateChatExitSealed, "exits" | "withdrawals">): readonly PrivateChatExit[] {
  const withdrawn = new Set(sealed.withdrawals.map((item) => item.id));
  return sealed.exits.filter((item) => !withdrawn.has(item.id));
}
/** The wallet's tag, or `wallet_locked` when it cannot tag (locked, missing or held). */
function tagWith(keys: PrivateChatExitKeys, fields: readonly string[]): string {
  try { return keys.tag(fields); } catch { return fail("wallet_locked"); }
}
/** One tag checked: true or false; `wallet_locked` when the wallet cannot verify. */
function verifyWith(keys: PrivateChatExitKeys, fields: readonly string[], tag: string): boolean {
  try { return keys.verify(fields, tag) === true; } catch { return fail("wallet_locked"); }
}
function freeze<T>(value: T): T { if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
export function privateChatExitFiles(agentId: string): { snapshotFile: string; markerFile: string } {
  const stem = `chat-exits-${createHash("sha256").update(agentId, "utf8").digest("hex")}`;
  return { snapshotFile: `${stem}.json`, markerFile: `${stem}.initialized` };
}
/** Review B2 (D-20261203-16): the mark store's files (registry-listed, so `runner recover` and an older reader of this release know them). */
export function privateChatExitMarkFiles(agentId: string): { snapshotFile: string; markerFile: string } {
  const stem = `chat-exit-mark-${createHash("sha256").update(agentId, "utf8").digest("hex")}`;
  return { snapshotFile: `${stem}.json`, markerFile: `${stem}.initialized` };
}
/** The mark as stored: `seal` and `mac` both null (created, nothing named yet) or both 64 hex. */
interface MarkFile { schemaVersion: 1; localProfileId: string; agentId: string; seal: string | null; mac: string | null }
/** A mark file that reads as JSON but not as a mark is kept as `broken` (it names nothing, so stored exits never verify) instead of holding
 * the store, so the owner's recover can still write a new one. */
type MarkState = MarkFile | { broken: true };
function parseMark(value: unknown, scope: { localProfileId: string; agentId: string }): MarkState {
  try {
    exact(value, ["schemaVersion", "localProfileId", "agentId", "seal", "mac"]);
    const ok = value.schemaVersion === 1 && value.localProfileId === scope.localProfileId && value.agentId === scope.agentId
      && ((value.seal === null && value.mac === null) || (typeof value.seal === "string" && HEX.test(value.seal) && typeof value.mac === "string" && HEX.test(value.mac)));
    return ok ? { schemaVersion: 1, ...scope, seal: value.seal as string | null, mac: value.mac as string | null } : { broken: true };
  } catch { return { broken: true }; }
}

/** One standing chat exit bound to one open AI-bought position, as the position reviewer reads it (read-only): the reviewer offers its id,
 * the owner's own condition and sell words and the code line, and code takes its stored share. */
export interface PrivateChatPositionInstruction {
  /** `cx_` plus 24 lowercase hex (D-20261202-16). */
  readonly id: string;
  readonly positionId: string;
  readonly planId: string;
  readonly stepId: string;
  readonly after: PrivateChatExitAfter;
  readonly sellBps: PrivateChatExitSellBps;
  /** Only `keep_numbers` is ever stored: the owner's `remove` makes no instruction. */
  readonly exitData: "keep_numbers";
  readonly condition: string;
  readonly sellWords: string;
}
/** The standing exits bound to the agent's open AI-bought positions now (pure): a `held_position` record to each of its positions, a `this_buy`
 * record to the position its plan's one-off buy opened (the buy's reservationId is the position's entry reservationId; a buy record that is
 * missing, not opened yet or not unique binds nothing). A position that is closed, not AI-bought (origin `judgment`) or of another coin is
 * never bound. Sorted by position, then id. */
export function privateChatExitInstructions(exits: readonly PrivateChatExit[], positions: readonly PrivatePosition[],
  adhocBuys: readonly PrivateAdhocBuy[]): readonly PrivateChatPositionInstruction[] {
  const out: PrivateChatPositionInstruction[] = [];
  const live = (position: PrivatePosition | undefined, exit: PrivateChatExit): position is PrivatePosition => position !== undefined
    && position.state !== "closed" && position.origin === "judgment" && typeof position.judgmentRevisionId === "string" && position.tokenMint === exit.mint;
  for (const exit of exits) {
    let bound: PrivatePosition[] = [];
    if (exit.after === "held_position") {
      bound = exit.positionIds.map((id) => positions.find((item) => item.positionId === id)).filter((item): item is PrivatePosition => live(item, exit));
    } else {
      const buys = adhocBuys.filter((item) => item.planId === exit.planId && item.stepId === exit.buyStepId);
      const buy = buys.length === 1 && buys[0]!.mint === exit.mint && (buys[0]!.state === "opened" || buys[0]!.state === "submitted") ? buys[0] : undefined;
      const lots = buy ? positions.filter((item) => item.entry.reservationId === buy.reservationId) : [];
      // Review R3 recheck N1: the buy record is not tagged, so its reservationId alone could point a this_buy exit at any lot. Bound only when
      // the lot was opened from exactly this buy (its entry plan digest is the buy digest, which binds the plan, the step and the
      // reservationId): a record forged onto another lot never matches that lot's digest.
      if (buy && lots.length === 1 && lots[0]!.entry.planDigest === buy.buyDigest && live(lots[0], exit)) bound = [lots[0]!];
    }
    for (const position of bound) {
      out.push(Object.freeze({ id: exit.id, positionId: position.positionId, planId: exit.planId, stepId: exit.stepId, after: exit.after,
        sellBps: exit.sellBps, exitData: "keep_numbers" as const, condition: exit.condition, sellWords: exit.sellWords }));
    }
  }
  return Object.freeze(out.sort((a, b) => (a.positionId < b.positionId ? -1 : a.positionId > b.positionId ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));
}

export interface PrivateChatExitStoreOptions { directory: string; localProfileId: string; agentIds: readonly string[]; assertAvailable(): void }
/** Review I2: `changed` is a file changed under the running daemon (its read failed after it opened): it stays failed closed for every read
 * and write (`state_unavailable`, which the brain reports as `chat_exits_unverified`), and only the owner's proven recover opens it again. */
type Slot = { kind: "held" } | { kind: "changed"; storage: OwnedJsonSnapshot<Snapshot> } | { kind: "open"; storage: OwnedJsonSnapshot<Snapshot> };
type MarkSlot = { kind: "held" } | { kind: "changed"; storage: OwnedJsonSnapshot<MarkState> } | { kind: "open"; storage: OwnedJsonSnapshot<MarkState> };

export class PrivateChatExitStore {
  readonly #options: PrivateChatExitStoreOptions;
  readonly #agentIds: string[];
  readonly #slots = new Map<string, Slot>();
  readonly #markSlots = new Map<string, MarkSlot>();
  #closed = false;
  constructor(options: PrivateChatExitStoreOptions) {
    if (!isRecord(options) || typeof options.directory !== "string" || !path.isAbsolute(options.directory) || !isId(options.localProfileId)
      || !Array.isArray(options.agentIds) || options.agentIds.some((id) => !isId(id)) || typeof options.assertAvailable !== "function") fail();
    this.#agentIds = [...options.agentIds]; this.#options = { ...options, directory: path.resolve(options.directory), agentIds: this.#agentIds };
  }
  /** An agent added to the running daemon (agent-roster.ts). */
  addAgent(agentId: string): void { addRunnerAgent(this.#agentIds, agentId); }
  /** Read-only; an agent without standing exits creates no file. Throws state_unavailable when the file cannot be read. Every stored exit,
   * withdrawn or not (privateChatExitStanding filters them). */
  read(agentId: string): readonly PrivateChatExit[] {
    return freeze((this.#read(agentId)?.exits ?? []).map((item) => structuredClone(item)));
  }
  /** Review R3-9: read-only, structural: the stored exits, withdrawals, seal and the fields the seal covers (privateChatExitVerified checks
   * them). An agent without standing exits creates no file and has none. */
  readSealed(agentId: string): PrivateChatExitSealed {
    const snapshot = this.#read(agentId);
    if (!snapshot) return freeze({ exits: [], withdrawals: [], seal: null, sealFields: [], mark: null });
    return freeze(structuredClone({ exits: snapshot.exits, withdrawals: snapshot.withdrawals, seal: snapshot.seal, sealFields: privateChatExitSealFields(snapshot),
      mark: this.#readMark(agentId) }));
  }
  /** Writes one standing exit (never changed afterwards). Refuses a step that already has one (`step_used`). At capacity it evicts the
   * oldest record older than PRIVATE_CHAT_EXIT_MIN_KEEP_MS whose id is not in `live` (the ids still bound to an open position, or whose
   * `this_buy` is not settled), with its withdrawal; none: capacity_exhausted. Review R3-1: `keys.tag` is the caller's `chat_exit` authority
   * tag of the record (privateChatExitMacFields). Review R3-9: the stored content must verify first (`unverified` otherwise: a tampered file
   * is never re-sealed by a yes), and the whole snapshot is sealed again. A wallet that cannot tag or verify writes nothing (`wallet_locked`). */
  record(agentId: string, input: PrivateChatExitInput, nowMs: number, live: ReadonlySet<string>, keys: PrivateChatExitKeys): PrivateChatExit {
    if (!isRecord(input) || !isTimestamp(nowMs) || !isRecord(keys) || typeof keys.tag !== "function" || typeof keys.verify !== "function") fail();
    const scope = { localProfileId: this.#options.localProfileId, agentId };
    return this.#write(agentId, nowMs, keys, true, (snapshot) => {
      if (input.createdAt !== nowMs) fail();
      const id = privateChatExitId(scope, input.planId, input.stepId);
      const fields: Omit<PrivateChatExit, "digest" | "mac"> = { id, planId: input.planId, stepId: input.stepId, chatPlanDigest: input.chatPlanDigest,
        approvalDigest: input.approvalDigest, mint: input.mint, after: input.after, buyStepId: input.buyStepId,
        positionIds: Array.isArray(input.positionIds) ? [...input.positionIds].sort() : input.positionIds, sellBps: input.sellBps,
        condition: input.condition, sellWords: input.sellWords, ruleRevisionId: input.ruleRevisionId, createdAt: input.createdAt };
      const digest = privateChatExitDigest(scope, fields);
      const exit = parseExit({ ...fields, digest, mac: tagWith(keys, privateChatExitMacFields({ id, digest })) }, scope);
      if (snapshot.exits.some((item) => item.id === exit.id || (item.planId === exit.planId && item.stepId === exit.stepId))) fail("step_used");
      let exits = [...snapshot.exits]; let withdrawals = [...snapshot.withdrawals];
      if (exits.length >= PRIVATE_CHAT_EXIT_MAX) {
        const oldest = exits.filter((item) => nowMs - item.createdAt >= PRIVATE_CHAT_EXIT_MIN_KEEP_MS && !live.has(item.id))
          .sort((a, b) => a.createdAt - b.createdAt)[0];
        if (!oldest) fail("capacity_exhausted");
        exits = exits.filter((item) => item !== oldest); withdrawals = withdrawals.filter((item) => item.id !== oldest.id);
      }
      return { exits: [...exits, exit], withdrawals, result: exit };
    });
  }
  /** Review R3-9: the owner's withdrawal of one standing exit (its caller holds the owner socket's proven frame). The stored content must
   * verify first (`unverified` otherwise: the recover below is the owner's way out); the exit must be stored (`exit_not_found`) and not yet
   * withdrawn (`already_withdrawn`). The withdrawal is tagged and the snapshot sealed again. Returns the withdrawn id. */
  withdraw(agentId: string, exitId: string, nowMs: number, keys: PrivateChatExitKeys): string {
    if (typeof exitId !== "string" || !PRIVATE_CHAT_EXIT_ID.test(exitId) || !isTimestamp(nowMs) || !isRecord(keys)) fail();
    // No stored exit: nothing to withdraw, and no file is created (an older reader refuses a schema 2 file).
    if ((this.#read(agentId)?.exits.length ?? 0) === 0) fail("exit_not_found");
    return this.#write(agentId, nowMs, keys, true, (snapshot) => {
      const exit = snapshot.exits.find((item) => item.id === exitId);
      if (!exit) fail("exit_not_found");
      if (snapshot.withdrawals.some((item) => item.id === exitId)) fail("already_withdrawn");
      const fields = { id: exit.id, exitDigest: exit.digest, withdrawnAt: nowMs };
      return { exits: snapshot.exits, withdrawals: [...snapshot.withdrawals, { ...fields, mac: tagWith(keys, privateChatExitWithdrawalMacFields(fields)) }],
        result: exit.id };
    });
  }
  /** R3 recover (recheck N2): the owner's way out of `chat_exits_unverified` (its caller holds the owner socket's proven frame). Nothing stored
   * is trusted: every exit whose own tag does not verify is dropped, with every withdrawal whose tag does not verify, and every exit left is
   * withdrawn, so nothing this file holds can sell again (a withdrawal deleted by a same-user write is withdrawn again). The snapshot is
   * sealed again. Writes nothing (and creates no file) when nothing is stored. Returns the ids withdrawn now. A wallet that cannot verify or
   * tag writes nothing (`wallet_locked`); a file that cannot be read at all is the store registry's `runner recover`. */
  recover(agentId: string, nowMs: number, keys: PrivateChatExitKeys): readonly string[] {
    if (!isTimestamp(nowMs) || !isRecord(keys)) fail();
    // Review I2: a file changed under the running daemon is opened again from disk here only (it is trusted no more than any other). Both
    // files are read first, so a change to either (both put back together, or a whole folder copied back) is seen even when no read reached it.
    try { this.#read(agentId); } catch { /* A changed file is flagged; any other failure is met again below. */ }
    try { this.#readMark(agentId); } catch { /* As above. */ }
    this.#reopenChanged(agentId);
    // No stored exit: nothing can sell and nothing holds (a withdrawal always names a stored exit).
    if ((this.#read(agentId)?.exits.length ?? 0) === 0) return freeze([]);
    return this.#write(agentId, nowMs, keys, false, (snapshot) => {
      const exits = snapshot.exits.filter((item) => verifyWith(keys, privateChatExitMacFields(item), item.mac));
      const kept = snapshot.withdrawals.filter((item) => exits.some((exit) => exit.id === item.id && exit.digest === item.exitDigest)
        && verifyWith(keys, privateChatExitWithdrawalMacFields(item), item.mac));
      const added = exits.filter((item) => !kept.some((other) => other.id === item.id)).map((item) => {
        const fields = { id: item.id, exitDigest: item.digest, withdrawnAt: Math.max(nowMs, item.createdAt) };
        return { ...fields, mac: tagWith(keys, privateChatExitWithdrawalMacFields(fields)) };
      });
      return { exits, withdrawals: [...kept, ...added], result: freeze(added.map((item) => item.id)) };
    });
  }
  /** Review I2: whether the agent's snapshot or mark file changed under the running daemon (a `changed` slot: only the recover opens it). */
  changed(agentId: string): boolean {
    return this.#slots.get(agentId)?.kind === "changed" || this.#markSlots.get(agentId)?.kind === "changed";
  }
  close(): void {
    this.#closed = true;
    for (const slot of [...this.#slots.values(), ...this.#markSlots.values()]) if (slot.kind !== "held") { try { slot.storage.close(); } catch { /* Preserve files. */ } }
    this.#slots.clear(); this.#markSlots.clear();
  }
  /** One proven write: the snapshot read, the clock checked, the stored content verified (`verifyFirst`, with its mark), the change applied,
   * and the result committed as schema 2 with a fresh seal, after the mark naming that seal (review B2: mark first, so a crash between the
   * two fails closed until the recover, which trusts no stored mark). A mark file that cannot be opened at all holds the write
   * (`state_unavailable`: the store registry's `runner recover`). */
  #write<T>(agentId: string, nowMs: number, keys: PrivateChatExitKeys, verifyFirst: boolean,
    change: (snapshot: Snapshot) => { exits: PrivateChatExit[]; withdrawals: PrivateChatExitWithdrawal[]; result: T }): T {
    if (typeof keys.tag !== "function" || typeof keys.verify !== "function") fail();
    const scope = { localProfileId: this.#options.localProfileId, agentId };
    const slot = this.#slot(agentId, true);
    if (!slot || slot.kind !== "open") return fail("state_unavailable");
    let snapshot: Snapshot;
    try { snapshot = slot.storage.read(); } catch { this.#slots.set(agentId, { kind: "changed", storage: slot.storage }); return fail("state_unavailable"); }
    // The recover trusts nothing stored, its clock mark included (a same-user write of a far-future mark would otherwise block it forever).
    if (verifyFirst && nowMs < snapshot.lastObservedAt) fail("clock_rollback");
    if (verifyFirst) {
      let ok: boolean;
      const mark = this.#readMark(agentId);
      try { ok = privateChatExitVerified({ ...snapshot, sealFields: privateChatExitSealFields(snapshot), mark }, keys.verify); } catch { return fail("wallet_locked"); }
      if (!ok) fail("unverified");
    }
    const { exits, withdrawals, result } = change(snapshot);
    // A proven write moves the mark to now; the recover to now or the latest time it keeps (never before a kept record).
    const mark = verifyFirst ? nowMs : Math.max(nowMs, ...exits.map((item) => item.createdAt), ...withdrawals.map((item) => item.withdrawnAt));
    const body = { schemaVersion: 2 as const, ...scope, lastObservedAt: mark, exits, withdrawals };
    const next = { ...body, seal: tagWith(keys, privateChatExitSealFields(body)) };
    let parsed: Snapshot;
    try { parsed = parseSnapshot(structuredClone(next), scope); } catch { return fail(); }
    if (Buffer.byteLength(JSON.stringify(parsed), "utf8") > MAX_BYTES) fail("capacity_exhausted");
    if (parsed.seal === null) return fail();
    const markFile: MarkFile = { schemaVersion: 1, ...scope, seal: parsed.seal, mac: tagWith(keys, privateChatExitMarkFields(parsed.seal)) };
    const markSlot = this.#markSlot(agentId, true);
    if (!markSlot || markSlot.kind !== "open") return fail("state_unavailable");
    try { markSlot.storage.commit(markFile); } catch { this.#markSlots.set(agentId, { kind: "held" }); return fail("state_unavailable"); }
    try { slot.storage.commit(parsed); } catch { this.#slots.set(agentId, { kind: "held" }); return fail("state_unavailable"); }
    return freeze(structuredClone(result));
  }
  #read(agentId: string): Snapshot | undefined {
    const slot = this.#slot(agentId, false);
    if (!slot) return undefined;
    if (slot.kind !== "open") return fail("state_unavailable");
    try { return slot.storage.read(); } catch { this.#slots.set(agentId, { kind: "changed", storage: slot.storage }); return fail("state_unavailable"); }
  }
  /** Review B2: the stored mark, or null when absent, blank or broken. Throws state_unavailable when the mark file cannot be opened or read. */
  #readMark(agentId: string): PrivateChatExitMark | null {
    const slot = this.#markSlot(agentId, false);
    if (!slot) return null;
    if (slot.kind !== "open") return fail("state_unavailable");
    let state: MarkState;
    try { state = slot.storage.read(); } catch { this.#markSlots.set(agentId, { kind: "changed", storage: slot.storage }); return fail("state_unavailable"); }
    return "broken" in state || state.seal === null || state.mac === null ? null : { seal: state.seal, mac: state.mac };
  }
  /** Review I2: closes a `changed` snapshot or mark slot so the next access opens the file from disk (a file that cannot be opened then holds,
   * as at start: the store registry's `runner recover`). */
  #reopenChanged(agentId: string): void {
    const slot = this.#slots.get(agentId);
    if (slot?.kind === "changed") { try { slot.storage.close(); } catch { /* Preserve files. */ } this.#slots.delete(agentId); }
    const mark = this.#markSlots.get(agentId);
    if (mark?.kind === "changed") { try { mark.storage.close(); } catch { /* Preserve files. */ } this.#markSlots.delete(agentId); }
  }
  #markSlot(agentId: string, create: boolean): MarkSlot | undefined {
    if (this.#closed) fail("closing");
    if (!isId(agentId) || !this.#options.agentIds.includes(agentId)) fail("unknown_agent");
    try { this.#options.assertAvailable(); } catch { return fail("state_unavailable"); }
    const current = this.#markSlots.get(agentId);
    if (current) return current;
    const files = privateChatExitMarkFiles(agentId);
    const exists = (name: string): boolean => {
      try { fs.lstatSync(path.join(this.#options.directory, name)); return true; }
      catch (error: unknown) { if (isRecord(error) && error.code === "ENOENT") return false; throw error; }
    };
    try { if (!create && !exists(files.markerFile) && !exists(files.snapshotFile)) return undefined; }
    catch { const held: MarkSlot = { kind: "held" }; this.#markSlots.set(agentId, held); return held; }
    try {
      const scope = { localProfileId: this.#options.localProfileId, agentId };
      const storage = new OwnedJsonSnapshot<MarkState>({ directory: this.#options.directory, ...files,
        marker: { schemaVersion: 1, localProfileId: scope.localProfileId, agentId, kind: "chat_exit_mark" }, maximumBytes: MAX_MARK_BYTES,
        initial: { schemaVersion: 1, ...scope, seal: null, mac: null }, assertAvailable: this.#options.assertAvailable,
        decode: (value) => parseMark(value, scope) });
      const slot: MarkSlot = { kind: "open", storage }; this.#markSlots.set(agentId, slot); return slot;
    } catch { const held: MarkSlot = { kind: "held" }; this.#markSlots.set(agentId, held); return held; }
  }
  #slot(agentId: string, create: boolean): Slot | undefined {
    if (this.#closed) fail("closing");
    if (!isId(agentId) || !this.#options.agentIds.includes(agentId)) fail("unknown_agent");
    try { this.#options.assertAvailable(); } catch { return fail("state_unavailable"); }
    const current = this.#slots.get(agentId);
    if (current) return current;
    const files = privateChatExitFiles(agentId);
    const exists = (name: string): boolean => {
      try { fs.lstatSync(path.join(this.#options.directory, name)); return true; }
      catch (error: unknown) { if (isRecord(error) && error.code === "ENOENT") return false; throw error; }
    };
    try { if (!create && !exists(files.markerFile) && !exists(files.snapshotFile)) return undefined; }
    catch { const held: Slot = { kind: "held" }; this.#slots.set(agentId, held); return held; }
    try {
      const scope = { localProfileId: this.#options.localProfileId, agentId };
      const storage = new OwnedJsonSnapshot<Snapshot>({ directory: this.#options.directory, ...files,
        marker: { schemaVersion: 1, localProfileId: scope.localProfileId, agentId, kind: "chat_exits" }, maximumBytes: MAX_BYTES,
        initial: { schemaVersion: 2, ...scope, lastObservedAt: 0, exits: [], withdrawals: [], seal: null }, assertAvailable: this.#options.assertAvailable,
        decode: (value) => parseSnapshot(value, scope) });
      const slot: Slot = { kind: "open", storage }; this.#slots.set(agentId, slot); return slot;
    } catch { const held: Slot = { kind: "held" }; this.#slots.set(agentId, held); return held; }
  }
}
