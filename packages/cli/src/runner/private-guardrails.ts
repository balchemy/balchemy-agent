/** A2 guardrails (plan A2 sections 2.1, 2.2 and 2.7; T4): the runner's own record of the owner's wallet-signed guardrails.
 *
 * Neither side trusts the other, exactly as for first_enable (private-owner-approvals.ts): Balchemy opens a challenge (runner-signed
 * create), the owner signs it in Hub with the PAIRED wallet, and this runner fetches the evidence (runner-signed read) and verifies it
 * itself: the message is re-derived from its OWN facts (the sealed owner pin's identity, its profile and active trading-wallet
 * binding, plus the requested version and limits) and the Ed25519 signature is checked against the pinned owner wallet. A Base-paired
 * owner is `owner_approval_unverifiable`, never an approval. Only verified records are stored, and every read re-verifies the stored
 * record against the current facts, so a tampered file never counts (it reads as null: broken, never as legacy).
 *
 * Versions (D1 F1/F2): Balchemy accepts exactly its highest stored version + 1. Before a new request the runner reads the highest
 * stored record (the recovery read), verifies and stores it when it is newer, lets the caller seal it, and only then asks for the next
 * version. A failed or unverifiable recovery read refuses: no request is ever opened on a guessed version.
 *
 * Local values: the owner may tighten any limit without a signature (and relax it again up to the signed value with the passphrase);
 * the effective limit of each field is the tighter of the signed and the local value. A new signed record resets the local values.
 * Nothing here arms, signs a transaction or moves funds; the sealing (latch) is the daemon's, through private-authority-seal.ts. */
import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";
import * as path from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { RUNNER_OWNER_APPROVAL_CHAIN_IDS, runnerGuardrailsApprovalMessage, runnerGuardrailsChallengeCheckCode, runnerGuardrailsFields,
  type RunnerGuardrailsChallenge, type RunnerGuardrailsExpectedTarget, type RunnerGuardrailsFields, type RunnerGuardrailsLimits,
  type RunnerGuardrailsReadResponse, type RunnerGuardrailsUnverifiedEvidence, type RunnerOwnerApprovalChainId } from "@balchemyai/agent-sdk";
import { PrivateAgentRecords } from "./private-authority-seal.js";
import { PrivateOwnerApprovalError, type PrivateGuardrailsTransport, type PrivateOwnerApprovalBinding } from "./private-owner-approvals.js";
import { parsePrivateGuardrailsLimits, privateGuardrailsEffective, privateGuardrailsTighter, type PrivateGuardrailsChannelError,
  type PrivateGuardrailsLink, type PrivateGuardrailsSealed } from "./private-guardrails-protocol.js";
import { guardrailsLooserFields } from "./private-socket-proof.js";
import type { PairingOwnerApprovalIdentity } from "./pairing-identity.js";
import { isId, isRecord } from "./protocol.js";
import { decodeBase58, encodeBase58, isSolanaAddress } from "./solana-base58.js";

/** A2b ships with the guardrails switched off (plan A2 section 3, "Yayın sırası"): the flag-on release waits for T5b. Off, the
 * `private_guardrails` channel answers `guardrails_unavailable`, no recovery read is ever sent and nothing writes a guardrails file, a v2
 * seal or a v3 ledger. A daemon test seam can only switch it on. */
export const PRIVATE_GUARDRAILS_ENABLED = false;

export type PrivateGuardrailsErrorCode = Extract<PrivateGuardrailsChannelError, "state_unavailable" | "guardrails_unavailable" | "not_signed"
  | "above_signed" | "not_tightening" | "version_not_increasing" | "approval_unavailable" | "approval_mismatch" | "approval_superseded"
  | "owner_approval_unverifiable" | "lease_unavailable" | "cancelled" | "write_outcome_unknown">;
export class PrivateGuardrailsError extends Error {
  constructor(readonly code: PrivateGuardrailsErrorCode) { super(`Guardrails ${code}`); this.name = "PrivateGuardrailsError"; }
}
function fail(code: PrivateGuardrailsErrorCode = "state_unavailable"): never { throw new PrivateGuardrailsError(code); }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HEX = /^[0-9a-f]{64}$/;
const RUNNER_KEY = /^[A-Za-z0-9+/]{43}=$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const MAX_REQUESTS = 8;
const MAX_SNAPSHOT_BYTES = 32 * 1024;
const TTL_MS = 10 * 60_000;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
/** Balchemy spaces creates and reads per agent like first_enable's (private-owner-approvals.ts). */
const CREATE_SPACING_MS = 6_250;
const READ_SPACING_MS = 2_250;
const READ_TIMEOUT_MS = 6_000;
const CREATE_TIMEOUT_MS = 8_000;
const CLOCK_SKEW_MS = 30_000;

/** The socket gate's class of a `request` (plan section 2.7, M9): raising when nothing signed is sealed yet (the first request) or any
 * requested limit is looser than the SEALED signed one; equal or tighter limits are neutral. */
export function privateGuardrailsRequestRaises(sealed: PrivateGuardrailsSealed | null, next: RunnerGuardrailsLimits): boolean {
  return !sealed || guardrailsLooserFields(sealed.signed, next).length > 0;
}
/** The socket gate's class of a `tighten` (plan sections 2.5, 2.7, M8): raising without a current record, for any value looser than the
 * current effective one, and for ANY stop-loss tightening while a position or trade is open (it can start a sell at today's price; no
 * price is read, so the value just short of selling needs the proof too). `openTrades` throwing counts as open. */
export function privateGuardrailsTightenRaises(current: PrivateGuardrailsSealed | null | undefined, next: RunnerGuardrailsLimits, openTrades: () => number): boolean {
  if (!current) return true;
  const effective = privateGuardrailsEffective(current);
  if (guardrailsLooserFields(effective, next).length > 0) return true;
  if (next.maxStopLossBps >= effective.maxStopLossBps) return false;
  try { return openTrades() !== 0; } catch { return true; }
}

export function privateGuardrailsFiles(agentId: string): { snapshotFile: string; markerFile: string } {
  const stem = `guardrails-${createHash("sha256").update(agentId, "utf8").digest("hex")}`;
  return { snapshotFile: `${stem}.json`, markerFile: `${stem}.initialized` };
}

/** Everything a record is checked against: only the runner's own facts. */
export interface PrivateGuardrailsFacts extends PrivateOwnerApprovalBinding { localProfileId: string; identity: PairingOwnerApprovalIdentity }
type Key = { serverAgentId: string; bindingDigest: string; runnerPublicKey: string; walletBindingId: string; tradingWalletAddress: string };
/** One verified guardrails approval as stored. */
export interface PrivateGuardrailsRecord extends Key {
  approvalId: string; approvedAt: string; nonce: string; issuedAt: string; expiresAt: string; fields: RunnerGuardrailsFields; signature: string;
}
/** One challenge this runner opened, kept so a poll is bound to exactly this challenge and these fields. */
interface RequestRecord extends Key { challengeId: string; nonce: string; issuedAt: string; expiresAt: string; fields: RunnerGuardrailsFields }
interface Snapshot { schemaVersion: 1; localProfileId: string; agentId: string; record: PrivateGuardrailsRecord | null;
  local: RunnerGuardrailsLimits | null; requests: RequestRecord[] }

function iso(value: unknown): value is string {
  return typeof value === "string" && ISO.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Reflect.ownKeys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key)) && own.every((key) => typeof key === "string");
}
function canonicalSignature(value: unknown): Buffer | undefined {
  const bytes = decodeBase58(value, 64);
  return bytes && encodeBase58(bytes) === value ? bytes : undefined;
}
function chainId(value: string): RunnerOwnerApprovalChainId | undefined {
  return (RUNNER_OWNER_APPROVAL_CHAIN_IDS as readonly string[]).includes(value) ? value as RunnerOwnerApprovalChainId : undefined;
}
const keyText = (k: Key): string => JSON.stringify([k.serverAgentId, k.bindingDigest, k.runnerPublicKey, k.walletBindingId, k.tradingWalletAddress]);
function keyOf(facts: PrivateGuardrailsFacts): Key {
  return { serverAgentId: facts.identity.agentId, bindingDigest: facts.identity.bindingDigest, runnerPublicKey: facts.identity.runnerPublicKey,
    walletBindingId: facts.walletBindingId, tradingWalletAddress: facts.tradingWalletAddress };
}
function canonicalFields(value: unknown): RunnerGuardrailsFields {
  try { return structuredClone(runnerGuardrailsFields(value)) as RunnerGuardrailsFields; } catch { return fail(); }
}
const sameFields = (a: RunnerGuardrailsFields, b: RunnerGuardrailsFields): boolean => JSON.stringify(canonicalFields(a)) === JSON.stringify(canonicalFields(b));

type Signed = Pick<PrivateGuardrailsRecord, "approvalId" | "approvedAt" | "nonce" | "issuedAt" | "expiresAt" | "fields" | "signature">;
/** Verifies one guardrails approval against the runner's OWN facts (message re-derived, pinned wallet's Ed25519 signature, the fields'
 * profile, binding and trading address equal to the facts). `unverifiable`: a Base-paired owner or a pairing chain id outside the set. */
export function verifyPrivateGuardrails(facts: PrivateGuardrailsFacts, signed: Signed): "verified" | "invalid" | "unverifiable" {
  const identity = facts.identity;
  if (identity.pairedWallet.chain !== "solana") return "unverifiable";
  const chain = chainId(identity.chainId);
  if (!chain) return "unverifiable";
  try {
    if (!iso(signed.approvedAt) || !iso(signed.issuedAt) || !iso(signed.expiresAt) || !UUID.test(signed.approvalId)) return "invalid";
    const approved = Date.parse(signed.approvedAt);
    if (approved < Date.parse(signed.issuedAt) || approved >= Date.parse(signed.expiresAt)) return "invalid";
    const fields = runnerGuardrailsFields(signed.fields);
    if (fields.localProfileId !== facts.localProfileId || fields.walletBindingId !== facts.walletBindingId
      || fields.tradingWalletAddress !== facts.tradingWalletAddress) return "invalid";
    const signature = canonicalSignature(signed.signature);
    const owner = decodeBase58(identity.pairedWallet.address, 32);
    if (!signature || !owner || !isSolanaAddress(identity.pairedWallet.address)) return "invalid";
    const message = runnerGuardrailsApprovalMessage({ frontendOrigin: identity.frontendOrigin, agentId: identity.agentId,
      bindingDigest: identity.bindingDigest, runnerPublicKey: identity.runnerPublicKey,
      pairedWallet: { chain: "solana", address: identity.pairedWallet.address }, chainId: chain, nonce: signed.nonce, issuedAt: signed.issuedAt,
      expiresAt: signed.expiresAt, fields: structuredClone(fields) as RunnerGuardrailsFields });
    const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, owner]), format: "der", type: "spki" });
    return verifySignature(null, Buffer.from(message, "utf8"), key, signature) ? "verified" : "invalid";
  } catch { return "invalid"; }
}
/** UNVERIFIED backend evidence into a verified record, or a refusal. With `requested` (a poll of a challenge this runner opened) the
 * evidence fields must deep-equal the runner's own request and the signature is checked over the runner's OWN fields. */
export function acceptPrivateGuardrails(facts: PrivateGuardrailsFacts, evidence: RunnerGuardrailsUnverifiedEvidence, requested?: RunnerGuardrailsFields):
  { verification: "verified"; record: PrivateGuardrailsRecord } | { verification: "invalid" | "unverifiable" } {
  const identity = facts.identity;
  if (identity.pairedWallet.chain !== "solana" || !chainId(identity.chainId)) return { verification: "unverifiable" };
  let fields: RunnerGuardrailsFields;
  try { fields = structuredClone(runnerGuardrailsFields(evidence.actionFields)) as RunnerGuardrailsFields; } catch { return { verification: "invalid" }; }
  if (evidence.walletChain !== "solana" || evidence.walletAddress !== identity.pairedWallet.address || evidence.runnerPublicKey !== identity.runnerPublicKey)
    return { verification: "invalid" };
  if (requested) {
    let own: RunnerGuardrailsFields;
    try { own = structuredClone(runnerGuardrailsFields(requested)) as RunnerGuardrailsFields; } catch { return { verification: "invalid" }; }
    if (JSON.stringify(own) !== JSON.stringify(fields)) return { verification: "invalid" };
    fields = own;
  }
  const signed: Signed = { approvalId: evidence.approvalId, approvedAt: evidence.approvedAt, nonce: evidence.nonce, issuedAt: evidence.issuedAt,
    expiresAt: evidence.expiresAt, fields, signature: evidence.signature };
  const verification = verifyPrivateGuardrails(facts, signed);
  if (verification === "invalid") {
    // Signed for another Solana network than the pinned one: never accepted, reported as unverifiable rather than a forgery.
    const otherNetwork = RUNNER_OWNER_APPROVAL_CHAIN_IDS.some((other) => other !== identity.chainId
      && verifyPrivateGuardrails({ ...facts, identity: { ...identity, chainId: other } }, signed) === "verified");
    return { verification: otherNetwork ? "unverifiable" : "invalid" };
  }
  if (verification !== "verified") return { verification };
  return { verification, record: { ...keyOf(facts), ...signed } };
}

function parseKey(r: Record<string, unknown>): Key {
  if (typeof r.serverAgentId !== "string" || !UUID.test(r.serverAgentId) || typeof r.bindingDigest !== "string" || !HEX.test(r.bindingDigest)
    || typeof r.runnerPublicKey !== "string" || !RUNNER_KEY.test(r.runnerPublicKey) || typeof r.walletBindingId !== "string" || !UUID.test(r.walletBindingId)
    || !isSolanaAddress(r.tradingWalletAddress)) fail();
  return { serverAgentId: r.serverAgentId as string, bindingDigest: r.bindingDigest as string, runnerPublicKey: r.runnerPublicKey as string,
    walletBindingId: r.walletBindingId as string, tradingWalletAddress: r.tradingWalletAddress as string };
}
function parseRecord(value: unknown): PrivateGuardrailsRecord {
  const keys = ["serverAgentId", "bindingDigest", "runnerPublicKey", "walletBindingId", "tradingWalletAddress", "approvalId", "approvedAt", "nonce",
    "issuedAt", "expiresAt", "fields", "signature"] as const;
  if (!isRecord(value) || !exactKeys(value, keys)) fail();
  const r = value;
  if (typeof r.approvalId !== "string" || !UUID.test(r.approvalId) || !iso(r.approvedAt) || typeof r.nonce !== "string" || !HEX.test(r.nonce)
    || !iso(r.issuedAt) || !iso(r.expiresAt) || !canonicalSignature(r.signature)) fail();
  const fields = canonicalFields(r.fields);
  if (JSON.stringify(fields) !== JSON.stringify(r.fields)) fail();
  return { ...parseKey(r), approvalId: r.approvalId as string, approvedAt: r.approvedAt as string, nonce: r.nonce as string, issuedAt: r.issuedAt as string,
    expiresAt: r.expiresAt as string, fields, signature: r.signature as string };
}
function parseRequest(value: unknown): RequestRecord {
  const keys = ["serverAgentId", "bindingDigest", "runnerPublicKey", "walletBindingId", "tradingWalletAddress", "challengeId", "nonce", "issuedAt",
    "expiresAt", "fields"] as const;
  if (!isRecord(value) || !exactKeys(value, keys)) fail();
  const r = value;
  if (typeof r.challengeId !== "string" || !UUID.test(r.challengeId) || typeof r.nonce !== "string" || !HEX.test(r.nonce) || !iso(r.issuedAt)
    || !iso(r.expiresAt) || Date.parse(r.expiresAt as string) - Date.parse(r.issuedAt as string) !== TTL_MS) fail();
  const fields = canonicalFields(r.fields);
  if (JSON.stringify(fields) !== JSON.stringify(r.fields)) fail();
  return { ...parseKey(r), challengeId: r.challengeId as string, nonce: r.nonce as string, issuedAt: r.issuedAt as string, expiresAt: r.expiresAt as string, fields };
}
function parseSnapshot(value: unknown, scope: { localProfileId: string; agentId: string }): Snapshot {
  if (!isRecord(value) || !exactKeys(value, ["schemaVersion", "localProfileId", "agentId", "record", "local", "requests"]) || value.schemaVersion !== 1
    || value.localProfileId !== scope.localProfileId || value.agentId !== scope.agentId || !Array.isArray(value.requests)
    || value.requests.length > MAX_REQUESTS) fail();
  const record = value.record === null ? null : parseRecord(value.record);
  let local: RunnerGuardrailsLimits | null = null;
  if (value.local !== null) { try { local = parsePrivateGuardrailsLimits(value.local); } catch { return fail(); } }
  if (local && !record) fail();
  const requests = value.requests.map(parseRequest);
  if (new Set(requests.map((item) => item.challengeId)).size !== requests.length) fail();
  return { schemaVersion: 1, localProfileId: scope.localProfileId, agentId: scope.agentId, record, local, requests };
}

export interface PrivateGuardrailsOptions {
  directory: string; localProfileId: string; agentIds: readonly string[];
  /** Existing daemon writer capability; this store never creates a second lock. */
  assertAvailable(): void;
  /** The sealed owner pin's identity (`PrivateOwnerPins.identity`): a missing or broken pin, or a locked wallet, throws (fail closed). */
  readIdentity(agentId: string): PairingOwnerApprovalIdentity | undefined;
  /** The agent's ACTIVE trading-wallet binding (undefined: none). */
  readBinding(agentId: string): PrivateOwnerApprovalBinding | undefined;
  transport?: PrivateGuardrailsTransport;
  now?(): number;
  monotonicNow?(): number;
  /** Test seam for the per-agent spacing wait. */
  sleep?(ms: number, signal: AbortSignal | undefined): Promise<void>;
}

export class PrivateGuardrails {
  readonly #options: PrivateGuardrailsOptions;
  readonly #agentIds: string[];
  readonly #records: PrivateAgentRecords<Snapshot>;
  readonly #lastCreate = new Map<string, number>();
  readonly #lastRead = new Map<string, number>();
  constructor(options: PrivateGuardrailsOptions) {
    if (!isRecord(options) || typeof options.directory !== "string" || !path.isAbsolute(options.directory) || !isId(options.localProfileId)
      || !Array.isArray(options.agentIds) || options.agentIds.some((id) => !isId(id)) || typeof options.assertAvailable !== "function"
      || typeof options.readIdentity !== "function" || typeof options.readBinding !== "function") fail();
    this.#agentIds = [...options.agentIds];
    this.#options = { ...options, agentIds: this.#agentIds };
    const localProfileId = options.localProfileId;
    this.#records = new PrivateAgentRecords<Snapshot>({ directory: path.resolve(options.directory), localProfileId, agentIds: this.#agentIds,
      kind: "guardrails", maximumBytes: MAX_SNAPSHOT_BYTES, files: privateGuardrailsFiles, assertAvailable: options.assertAvailable,
      decode: (value, agentId) => parseSnapshot(value, { localProfileId, agentId }) });
  }
  /** Owner decision of 19 Nov 2026 (agent-roster.ts): extends the one agent list this store and its records share. */
  addAgent(agentId: string): void { this.#records.addAgent(agentId); }
  close(): void { this.#records.close(); }

  /** True when a guardrails file of this agent exists on disk (an unreadable one included). Throws `state_unavailable`. */
  present(agentId: string): boolean {
    try { this.#records.available(agentId); return this.#records.present(agentId); } catch { return fail(); }
  }
  /**
   * The current guardrails as the authority watermark compares them (never throws). undefined: no stored record (legacy; a file with only
   * open requests included). null: a file exists but cannot be read, or its record no longer verifies against the pinned owner wallet,
   * this profile and the ACTIVE trading-wallet binding (fail closed: never legacy). The local values are clamped to the signed ones.
   * A2 security F1 `identity` (the owner's seal card only, while the sealed owner pin does not verify): the record is checked against that
   * owner identity instead (the plaintext pairing record the same card pins), so the card shows the guardrails its seal will re-read under
   * the new pin. Never used by an entry, an exit or the watermark check.
   */
  current(agentId: string, identity?: PairingOwnerApprovalIdentity): PrivateGuardrailsSealed | null | undefined {
    let snapshot: Snapshot | undefined;
    try { snapshot = this.#records.read(agentId); } catch { return null; }
    if (!snapshot?.record) return undefined;
    const record = snapshot.record;
    let facts: PrivateGuardrailsFacts;
    try { facts = this.#facts(agentId, identity); } catch { return null; }
    if (keyText(record) !== keyText(keyOf(facts)) || verifyPrivateGuardrails(facts, record) !== "verified") return null;
    const signed = structuredClone(record.fields.limits);
    return { latched: true, version: record.fields.version, approvalId: record.approvalId, walletBindingId: record.walletBindingId, signed,
      local: snapshot.local ? privateGuardrailsTighter(signed, snapshot.local) : structuredClone(signed) };
  }
  /** The stored record's public facts (status only), or null: none, or a file that cannot be read (`current` tells those apart). */
  signed(agentId: string): { version: number; approvalId: string; approvedAt: string; limits: RunnerGuardrailsLimits } | null {
    let snapshot: Snapshot | undefined;
    try { snapshot = this.#records.read(agentId); } catch { return null; }
    const record = snapshot?.record;
    return record ? { version: record.fields.version, approvalId: record.approvalId, approvedAt: record.approvedAt, limits: structuredClone(record.fields.limits) } : null;
  }

  /**
   * The recovery read (plan section 2.2, H4; D1 F2): the HIGHEST-version stored record for the active binding. A verified record newer than
   * the stored one is stored (fsynced; the local values reset) and returned. `null`: Balchemy has none. Any failure, an unverifiable owner or
   * evidence that does not verify throws (the caller fails closed: buys wait `guardrails_check_unavailable`, a request is not opened).
   */
  async recover(agentId: string, signal?: AbortSignal): Promise<PrivateGuardrailsSealed | null> {
    const transport = this.#options.transport;
    if (!transport) fail("guardrails_unavailable");
    const facts = this.#facts(agentId);
    if (facts.identity.pairedWallet.chain !== "solana" || !chainId(facts.identity.chainId)) fail("owner_approval_unverifiable");
    await this.#space(this.#lastRead, agentId, READ_SPACING_MS, signal);
    let answer: Readonly<RunnerGuardrailsReadResponse>;
    try { answer = await transport.read(agentId, facts.identity, { version: 1, walletBindingId: facts.walletBindingId, challengeId: null }, signal, READ_TIMEOUT_MS); }
    catch (error: unknown) { return this.#transportFailure(error, signal); }
    finally { this.#lastRead.set(agentId, this.#monotonic()); }
    if (answer.state !== "approved") return null;
    const accepted = acceptPrivateGuardrails(facts, answer.evidence);
    if (accepted.verification === "unverifiable") fail("owner_approval_unverifiable");
    if (accepted.verification !== "verified") fail("approval_mismatch");
    this.#store(agentId, facts, accepted.record);
    const current = this.current(agentId);
    if (!current) fail();
    return current;
  }

  /**
   * One runner-signed create for EXACTLY these limits at version max(stored, floor, recovered) + 1, all for the active binding. The recovery
   * read runs first and must succeed; `afterRecovery` (the daemon: seal a newer recovered record only for a proven frame, then re-check the
   * frame's class against what is sealed) runs before anything is created and returns the sealed latch version of this binding (the
   * floor; 0 for another binding). The check code is the runner's own (recomputed from its
   * request) and must equal Balchemy's, and the request is fsynced before the link is returned.
   */
  async request(agentId: string, limits: RunnerGuardrailsLimits, signal: AbortSignal | undefined,
    afterRecovery: (recovered: PrivateGuardrailsSealed | null) => Promise<number>): Promise<PrivateGuardrailsLink> {
    const transport = this.#options.transport;
    if (!transport) fail("guardrails_unavailable");
    const recovered = await this.recover(agentId, signal);
    const floor = await afterRecovery(recovered);
    if (!Number.isSafeInteger(floor) || floor < 0) fail();
    const facts = this.#facts(agentId);
    // Versions are per trading-wallet binding: a record that does not verify for the ACTIVE binding (another binding after a re-bind, or an
    // unreadable file) is no floor; the recovery read above already answered for this binding.
    const stored = this.current(agentId);
    const version = Math.max(stored?.version ?? 0, recovered?.version ?? 0, floor) + 1;
    const fields = canonicalFields({ localProfileId: facts.localProfileId, tradingWalletAddress: facts.tradingWalletAddress, walletBindingId: facts.walletBindingId,
      version, limits: parsePrivateGuardrailsLimits(limits) });
    await this.#space(this.#lastCreate, agentId, CREATE_SPACING_MS, signal);
    let created: { challenge: Readonly<RunnerGuardrailsChallenge>; expected: RunnerGuardrailsExpectedTarget };
    try { created = await transport.create(agentId, facts.identity, { version: 1, fields: structuredClone(fields) }, signal, CREATE_TIMEOUT_MS); }
    catch (error: unknown) { return this.#transportFailure(error, signal); }
    finally { this.#lastCreate.set(agentId, this.#monotonic()); }
    const { challenge, expected } = created;
    const identity = facts.identity;
    if (expected.frontendOrigin !== identity.frontendOrigin || expected.agentId !== identity.agentId || expected.bindingDigest !== identity.bindingDigest
      || expected.runnerPublicKey !== identity.runnerPublicKey || !sameFields(expected.request.fields, fields)) fail("approval_mismatch");
    let local: string;
    try { local = runnerGuardrailsChallengeCheckCode(challenge, expected); } catch { return fail("approval_mismatch"); }
    if (local !== challenge.checkCode || !UUID.test(challenge.challengeId) || !iso(challenge.expiresAt) || !HEX.test(challenge.nonce) || !iso(challenge.issuedAt)
      || Date.parse(challenge.expiresAt) - Date.parse(challenge.issuedAt) !== TTL_MS) fail("approval_mismatch");
    this.#mutate(agentId, (snapshot) => {
      const entry: RequestRecord = { ...keyOf(facts), challengeId: challenge.challengeId, nonce: challenge.nonce, issuedAt: challenge.issuedAt,
        expiresAt: challenge.expiresAt, fields: structuredClone(fields) };
      const requests = [...snapshot.requests.filter((item) => item.challengeId !== entry.challengeId), entry]
        .sort((a, b) => Date.parse(a.issuedAt) - Date.parse(b.issuedAt)).slice(-MAX_REQUESTS);
      return { ...snapshot, requests };
    });
    return { challengeId: challenge.challengeId, checkCode: local, expiresAt: challenge.expiresAt, frontendOrigin: identity.frontendOrigin,
      path: `/hub/local-agents/${identity.agentId}/approve/${challenge.challengeId}`, version, limits: structuredClone(fields.limits) };
  }

  /**
   * One runner-signed read of a challenge this runner opened. `approved` only after the evidence is for exactly that challenge and the
   * runner's own requested fields, the signature verifies against the pinned owner wallet, the version is above `floorVersion` (the
   * sealed latch) and the record was fsynced (or that same approval was already stored). A record not newer than the sealed or stored
   * one refuses `version_not_increasing`.
   */
  async poll(agentId: string, challengeId: string, floorVersion: number, signal?: AbortSignal): Promise<"pending" | "approved" | "expired"> {
    const transport = this.#options.transport;
    if (!transport) fail("guardrails_unavailable");
    const asked = this.#read(agentId)?.requests.find((item) => item.challengeId === challengeId);
    if (!asked) return "expired";
    const facts = this.#facts(agentId);
    if (keyText(keyOf(facts)) !== keyText(asked)) return "expired";
    await this.#space(this.#lastRead, agentId, READ_SPACING_MS, signal);
    let answer: Readonly<RunnerGuardrailsReadResponse>;
    try { answer = await transport.read(agentId, facts.identity, { version: 1, walletBindingId: facts.walletBindingId, challengeId }, signal, READ_TIMEOUT_MS); }
    catch (error: unknown) { return this.#transportFailure(error, signal); }
    finally { this.#lastRead.set(agentId, this.#monotonic()); }
    if (answer.state === "pending") return this.#now() > Date.parse(asked.expiresAt) + CLOCK_SKEW_MS ? "expired" : "pending";
    if (answer.state === "none") return "expired";
    const evidence = answer.evidence;
    if (evidence.approvalId !== challengeId || evidence.nonce !== asked.nonce || evidence.issuedAt !== asked.issuedAt || evidence.expiresAt !== asked.expiresAt) fail("approval_mismatch");
    const accepted = acceptPrivateGuardrails(facts, evidence, asked.fields);
    if (accepted.verification === "unverifiable") fail("owner_approval_unverifiable");
    if (accepted.verification !== "verified") fail("approval_mismatch");
    const stored = this.#read(agentId)?.record;
    // The very approval already stored (a repeated poll): idempotent, never a refusal.
    if (stored && stored.approvalId === accepted.record.approvalId && stored.signature === accepted.record.signature) return "approved";
    if (accepted.record.fields.version <= floorVersion) fail("version_not_increasing");
    if (this.#store(agentId, facts, accepted.record) !== "stored") fail("version_not_increasing");
    return "approved";
  }

  /** Passphrase-free tightening (the daemon's gate decides when a stop-loss tightening needs the proof): every limit equal to or tighter
   * than the current effective one, never above the signed one. The local values are replaced. Returns the new effective limits. */
  tighten(agentId: string, limits: RunnerGuardrailsLimits): RunnerGuardrailsLimits {
    return this.#setLocal(agentId, limits, true);
  }
  /** Relaxing back up to (at most) the signed limits; the daemon requires the passphrase first. */
  relax(agentId: string, limits: RunnerGuardrailsLimits): RunnerGuardrailsLimits {
    return this.#setLocal(agentId, limits, false);
  }

  #setLocal(agentId: string, input: RunnerGuardrailsLimits, tightening: boolean): RunnerGuardrailsLimits {
    let limits: RunnerGuardrailsLimits;
    try { limits = parsePrivateGuardrailsLimits(input); } catch { return fail(); }
    const current = this.current(agentId);
    if (current === undefined) fail("not_signed");
    if (current === null) fail();
    if (guardrailsLooserFields(current.signed, limits).length > 0) fail("above_signed");
    if (tightening && guardrailsLooserFields(privateGuardrailsEffective(current), limits).length > 0) fail("not_tightening");
    this.#mutate(agentId, (snapshot) => {
      if (!snapshot.record || snapshot.record.approvalId !== current.approvalId) return fail();
      return { ...snapshot, local: structuredClone(limits) };
    });
    const after = this.current(agentId);
    if (!after) fail("write_outcome_unknown");
    return privateGuardrailsEffective(after);
  }
  /** Keeps only the newest verified record: a stored record that still verifies and is not older is never replaced. A new record resets
   * the local values (the owner signed exactly these limits). */
  #store(agentId: string, facts: PrivateGuardrailsFacts, record: PrivateGuardrailsRecord): "stored" | "kept_same" | "kept_newer" {
    if (verifyPrivateGuardrails(facts, record) !== "verified") fail("approval_mismatch");
    let result: "stored" | "kept_same" | "kept_newer" = "stored";
    this.#mutate(agentId, (snapshot) => {
      const existing = snapshot.record;
      if (existing && keyText(existing) === keyText(record) && verifyPrivateGuardrails(facts, existing) === "verified"
        && existing.fields.version >= record.fields.version) {
        result = existing.approvalId === record.approvalId && existing.signature === record.signature ? "kept_same" : "kept_newer";
        return undefined;
      }
      return { ...snapshot, record: structuredClone(record), local: null };
    });
    return result;
  }
  /** One synchronous read-change-write; `undefined` writes nothing. An unreadable file is replaced only by a new record or request (the
   * owner's own signed step), never kept as the base of one. */
  #mutate(agentId: string, change: (snapshot: Snapshot) => Snapshot | undefined): void {
    this.#records.available(agentId);
    let snapshot: Snapshot | undefined;
    try { snapshot = this.#records.read(agentId); } catch { snapshot = undefined; }
    const base: Snapshot = snapshot ?? { schemaVersion: 1, localProfileId: this.#options.localProfileId, agentId, record: null, local: null, requests: [] };
    const next = change(base);
    if (!next) return;
    let checked: Snapshot;
    try { checked = parseSnapshot(structuredClone(next), { localProfileId: this.#options.localProfileId, agentId }); } catch { return fail(); }
    try { this.#records.write(agentId, checked); } catch { return fail("write_outcome_unknown"); }
  }
  #read(agentId: string): Snapshot | undefined {
    try { return this.#records.read(agentId); } catch { return fail(); }
  }
  #facts(agentId: string, override?: PairingOwnerApprovalIdentity): PrivateGuardrailsFacts {
    this.#records.available(agentId);
    let identity: PairingOwnerApprovalIdentity | undefined;
    let binding: PrivateOwnerApprovalBinding | undefined;
    try { identity = override ?? this.#options.readIdentity(agentId); binding = this.#options.readBinding(agentId); } catch { return fail(); }
    if (!identity || !binding || typeof binding.walletBindingId !== "string" || !UUID.test(binding.walletBindingId) || !isSolanaAddress(binding.tradingWalletAddress)) fail();
    return { localProfileId: this.#options.localProfileId, identity: structuredClone(identity), walletBindingId: binding.walletBindingId,
      tradingWalletAddress: binding.tradingWalletAddress };
  }
  #transportFailure(error: unknown, signal: AbortSignal | undefined): never {
    if (signal?.aborted) fail("cancelled");
    if (error instanceof PrivateGuardrailsError) throw error;
    if (error instanceof PrivateOwnerApprovalError) {
      const code = error.code;
      fail(code === "approval_mismatch" || code === "lease_unavailable" || code === "cancelled" || code === "state_unavailable" ? code : "approval_unavailable");
    }
    return fail("approval_unavailable");
  }
  #now(): number { return (this.#options.now ?? Date.now)(); }
  #monotonic(): number { return (this.#options.monotonicNow ?? (() => performance.now()))(); }
  async #space(last: Map<string, number>, agentId: string, spacingMs: number, signal: AbortSignal | undefined): Promise<void> {
    const wait = (last.get(agentId) ?? -Infinity) + spacingMs - this.#monotonic();
    if (wait > 0) {
      try { await (this.#options.sleep ?? ((ms: number, s: AbortSignal | undefined) => delay(ms, undefined, s ? { signal: s } : undefined)))(Math.ceil(wait), signal); }
      catch { return fail("cancelled"); }
    }
    if (signal?.aborted) fail("cancelled");
  }
}
