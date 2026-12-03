/** Data phase 0a wiring (PLAN-VERI-FAZ0 §3.1, §3.4, T4): which token facts an agent's rules need, and the one entry-class read of them.
 * Every caller (the signal buy's prefilter, the build choke point's creator and curve checks and the DCA add) goes through readPrivateTokenFacts:
 * - nothing is read unless a rule names a fact (privateTokenFactNeeds), so the witness entry budget (A4a R4) is spent only when needed;
 * - one getMultipleAccountsEach call per read (`[mint]`, or `[mint, curve PDA, Global PDA]` for a curve or creator fact), each source's
 *   answer apart, merged by private-token-facts.ts; never the verified-accounts cache (P9);
 * - a refused or failed read, a missing reader (no grant and no owner endpoint) or an invalid mint gives no usable fact: the rule holds
 *   (fail closed). Only a cancellation propagates.
 * The facts never leave the runner (the decision report is unchanged, §5.4); nothing here carries execution authority. */
import { entryConditionFactKey, type BehaviorRules } from "@balchemyai/agent-rules";
import { PRIVATE_BALCHEMY_RPC_GATEWAY_ENABLED } from "./private-balchemy-gateway.js";
import type { PrivateEntryFactsReader } from "./private-rpc-routing.js";
import { privateTokenFactAddresses, privateTokenFacts, type PrivateEntryCreatorFact, type PrivateEntryFactRecord, type PrivateTokenFactNeeds,
  type PrivateTokenFacts } from "./private-token-facts.js";
import { privateTypedEntryConditions } from "./private-typed-rules.js";

const NO_FACTS: PrivateTokenFacts = Object.freeze({ records: Object.freeze([]) });
const NO_NEEDS: PrivateTokenFactNeeds = Object.freeze({ mintAuthority: false, freezeAuthority: false, tax: false, curve: false, creator: false });
/** The curve progress alone: the prefilter's re-read of a stale curve after the model call, the DCA add's re-read before a build check
 * and its read just before the signature (audit F1-F3 of phase 0b). */
export const PRIVATE_CURVE_FACT_NEEDS: PrivateTokenFactNeeds = Object.freeze({ ...NO_NEEDS, curve: true });

/** The token facts the rules name: tax for a buy or sell tax filter, the creator for a never-buy creator list, and (data phase 0b,
 * agent-rules compiler 1.4.0) the mint or freeze authority for an authority-revoked filter and the curve progress for a bonding curve
 * filter. */
export function privateTokenFactNeeds(rules: BehaviorRules): PrivateTokenFactNeeds {
  const keys = new Set(privateTypedEntryConditions(rules).map((condition) => entryConditionFactKey(condition)));
  return Object.freeze({ mintAuthority: keys.has("mint_authority_revoked"), freezeAuthority: keys.has("freeze_authority_revoked"),
    tax: keys.has("buy_tax_pct") || keys.has("sell_tax_pct"), curve: keys.has("bonding_curve_pct"), creator: (rules.avoid?.creators.length ?? 0) > 0 });
}
/** Whether any fact is needed (otherwise no read is made). */
export function privateTokenFactsNeeded(needs: PrivateTokenFactNeeds): boolean {
  return needs.mintAuthority || needs.freezeAuthority || needs.tax || needs.curve || needs.creator;
}
/** The one read of `needs` for `mint`. `nowMs` is taken before the request (the facts' age is counted from then, the safe side). No
 * reader, nothing needed or an invalid mint: no records (every such fact is unknown). A refused read: every needed fact `read_failed`.
 * A cancellation throws. */
export async function readPrivateTokenFacts(reader: PrivateEntryFactsReader | undefined, mint: string, needs: PrivateTokenFactNeeds,
  signal?: AbortSignal, now: () => number = Date.now): Promise<PrivateTokenFacts> {
  const addresses = privateTokenFactAddresses(mint, needs);
  if (!reader || addresses.length === 0) return NO_FACTS;
  const nowMs = Math.floor(now());
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) return NO_FACTS;
  let reads: Parameters<typeof privateTokenFacts>[0]["reads"];
  try { reads = await reader.getMultipleAccountsEach(addresses, { commitment: "confirmed" }, signal); }
  catch {
    if (signal?.aborted) throw new Error("cancelled");
    reads = [];
  }
  return privateTokenFacts({ source: reader.source, mint, reads }, needs, nowMs);
}
/** The build choke point's creator read (a never-buy creator list only): the curve creator fact, or undefined (unknown, the list holds). */
export async function readPrivateEntryCreator(reader: PrivateEntryFactsReader | undefined, rules: BehaviorRules, mint: string,
  signal?: AbortSignal, now: () => number = Date.now): Promise<PrivateEntryCreatorFact | undefined> {
  if ((rules.avoid?.creators.length ?? 0) === 0) return undefined;
  return (await readPrivateTokenFacts(reader, mint, { ...NO_NEEDS, creator: true }, signal, now)).creator;
}
/** Data phase 0b: the build choke point's fresh curve read, also the execution worker's read just before the signature (audit F1) and the
 * build's re-read of a stale record (audit F2), a bonding curve filter only: the curve records (privateEntryCurveRefusal
 * decides their freshness at each check), or undefined when no rule needs the curve (nothing is read). A failed read gives a read_failed
 * record (unknown, the filter refuses); a cancellation throws. */
export async function readPrivateEntryCurve(reader: PrivateEntryFactsReader | undefined, rules: BehaviorRules, mint: string,
  signal?: AbortSignal, now: () => number = Date.now): Promise<readonly PrivateEntryFactRecord[] | undefined> {
  if (!privateTokenFactNeeds(rules).curve) return undefined;
  return (await readPrivateTokenFacts(reader, mint, { ...NO_NEEDS, curve: true }, signal, now)).records;
}

/** Review L3 of the phase 0b curve fix: the sign-time curve read, bounded by the validated token's remaining lifetime (`remainingMs`, the
 * token's expiresAtMs less the worker's clock). `read` gets a signal that aborts when `parent` (the job's own) aborts or when the budget
 * runs out; the answer is undefined (unknown, so a curve rule refuses and the submission releases the reservation) on a throw, an abort or
 * a timeout, even when the read ignores its signal. No budget left (zero, negative or not a number) or an already aborted job: no read.
 * The timer and the listener are removed before it returns. Node 20.0 has no AbortSignal.any, hence the controller. */
export async function privateBoundedRead<T>(read: (signal: AbortSignal) => Promise<T>, parent: AbortSignal | undefined,
  remainingMs: number): Promise<T | undefined> {
  if (parent?.aborted || !Number.isFinite(remainingMs) || remainingMs <= 0) return undefined;
  const controller = new AbortController();
  const stop = (): void => controller.abort();
  parent?.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(stop, remainingMs);
  const stopped = new Promise<undefined>((resolve) => { controller.signal.addEventListener("abort", () => resolve(undefined), { once: true }); });
  try {
    let pending: Promise<T | undefined>;
    try { pending = read(controller.signal).catch(() => undefined); } catch { return undefined; }
    const value = await Promise.race([pending, stopped]);
    return controller.signal.aborted ? undefined : value;
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener("abort", stop);
  }
}

/** Audit F2 (owner-accepted residual): the curve's creator can be reassigned after the launch, so the note says which wallet it is. */
const CREATOR_NOTE = "The creator is the wallet the token's pump.fun curve names now, which may not be the wallet that launched the token. "
  + "The creator is known only for pump.fun tokens whose curve names a wallet; for any other token, or one not confirmed, a creator entry holds the buy and the DCA add.";
/** Data phase 0b: what the authority and curve facts are, and which tokens have a curve progress at all. */
const SAFETY_NOTE = "Mint and freeze authority count as revoked only when the token's mint account has none set. Bonding curve progress is "
  + "known only for pump.fun tokens (100% once the curve is complete); for any other token a curve rule holds the buy and the DCA add. ";
const NOTE_V1 ="Token tax, mint and freeze authority, bonding curve progress and the token's creator are read on chain by this runner, from "
  + "Balchemy's two RPC providers in agreement (or your own RPC when you set one). Tax is the token's own transfer fee (Token-2022); "
  + "launchpad and DEX trading fees are not counted. " + SAFETY_NOTE + CREATOR_NOTE;
const NOTE_V2 = "Token tax, mint and freeze authority, bonding curve progress and the token's creator are read on chain by this runner, from "
  + "Balchemy's RPC and an independent Solana node in agreement (or your own RPC when you set one). Tax is the token's own transfer fee "
  + "(Token-2022); launchpad and DEX trading fees are not counted. " + SAFETY_NOTE + CREATOR_NOTE;
/** The owner's explanation of the token facts: version 1 (two providers in agreement) or version 2 (the gateway with the witness). */
export function privateTokenFactsNote(gateway: boolean): string { return gateway ? NOTE_V2 : NOTE_V1; }
/** Shown in the rules summary wherever a tax, authority or curve filter or a creator list is listed (cockpit-setup.ts). */
export const PRIVATE_TOKEN_FACTS_NOTE = privateTokenFactsNote(PRIVATE_BALCHEMY_RPC_GATEWAY_ENABLED);
