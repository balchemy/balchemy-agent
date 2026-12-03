/** A4a T6 (PLAN-A4A §4.4 with amendments F2, F7 and F8): the daemon's single RPC factory, out of daemon.ts so the routing is testable
 * without a daemon. Every read of every reader of an agent goes through `rpcReader` (or its two narrower forms below), so the class
 * policy of private-solana-rpc-sources.ts applies everywhere.
 *
 * - Version 1 (`mode: "v1"`, PRIVATE_BALCHEMY_RPC_GATEWAY_ENABLED off): the daemon's former effectiveRpc and rpcReader, moved verbatim.
 *   An owner-configured endpoint is one source; a held grant is the two Balchemy providers (`balchemy:<a>:<b>`); otherwise the owner's
 *   public endpoint (shadow only) or none. The resend height ignores the attempt's direction and the holder share is an entry-class
 *   reader of both providers, exactly as before except that (follow-up L3) its failures are never reported. No witness exists in this mode.
 * - Version 2 (`mode: "v2"`): a held gateway grant gives the class `balchemy_provided` (host `balchemy:gateway`) from the HELD grant
 *   alone, never from gateway or witness health, so an expired token or a gateway outage never takes the class (and the exits) away.
 *   - `entry` and `exit` readers are the gateway (source a) with the witness (source b), the witness on the read's own lane and its proof
 *     runs pinned to one host (F5); the verified cache rides along for the swap preflight (F7). Only the gateway's failures reach the
 *     grant holder (a witness 403 never refreshes a grant).
 *   - `display` reads the witness display lane only: the gateway is never asked for it.
 *   - The resend height of a sell is exit-class with `resend` (F2); of a buy (C1, under D5) exit-class without it (the witness's height
 *     or both agreeing, never the gateway's alone); both take the lower height.
 *   - C1 (owner decision of 23 Nov 2026, "Tanık satış kilidini açsın"): `releaseRpc` is the exit-class reader of the buy proofs that may
 *     free a buy's wallet lock (the sell hold) on the witness run alone; the buy's reservation still needs both runs.
 *   - Final review M1/M2: every exit-class gateway reader times out at PRIVATE_EXIT_GATEWAY_TIMEOUT_MS; a SELL's exit-class settlement
 *     reader (settlementRpc with direction "sell") carries `sellSettlement` (the witness's finalized transaction decides as it is).
 *   - The holder share (F7) is the gateway alone, through a frozen object that exposes only getTokenSupply, getTokenLargestAccounts and (data track DF1)
 *     getMultipleAccounts, and only while the gateway is usable; the witness is never asked.
 * - Follow-up L3 (both versions, like audit F3 for the fact read): the holder-share reads decide only an entry rule and read a signal's
 *   mint, so their failures never reach source health (no cooldown, no grant refresh): a hostile mint (an oversized or slow largest-accounts
 *   answer) cannot take Balchemy's sources away from the agent's other reads, exits included. A failed read leaves the share unknown, which
 *   holds the buy. The swap preflight, settlement, resend, release and exit readers report exactly as before.
 *   - F8: an owner-configured endpoint keeps its single source, except that an EXIT reader ignores it while a grant is held and the
 *     authority watermark does not seal that endpoint (`ownEndpointSealed`): a same-user process that plants an endpoint file cannot
 *     answer what an exit signs or settles. The class (effectiveRpc) is unchanged.
 * - Data phase 0a (PLAN-VERI-FAZ0 §3.2): `entryFactsReader` reads the token facts of an entry, each source's answer apart
 *   (getMultipleAccountsEach) and labelled for private-token-facts.ts: an owner-configured endpoint is its one source (`rpc_owner`);
 *   otherwise a held grant gives the entry-class reader, the two providers in version 1 (`rpc_dual`, the entry reader above) and the
 *   gateway with the witness's entry lane in version 2 (`rpc_gateway_witness`); without a grant there is none (a public shadow endpoint
 *   never answers an entry fact), so every fact stays unknown.
 * - A4c (D1 = a): both gateway client sites (the dual reader's source `a` and the holder share) send the grant's per-request proof
 *   (`requestHeaders`), never the bearer token alone.
 * Never logs or displays a URL, a token or a witness host. */
import { PrivateSolanaRpc, PrivateSolanaRpcError, type PrivateSolanaRpcErrorCode } from "./private-solana-rpc.js";
import { isPrivateDualSolanaRpc, PrivateDualSolanaRpc, PRIVATE_EXIT_GATEWAY_TIMEOUT_MS, PRIVATE_EXIT_WITNESS_DECIDES, type PrivateDualSolanaSource, type PrivateRpcReadClass,
  type PrivateRpcSourceAccounts, type PrivateRpcSourceId, type PrivateSolanaReader, type PrivateVerifiedAccountsCache } from "./private-solana-rpc-sources.js";
import type { PrivateBalchemyRpcAccess } from "./private-balchemy-rpc.js";
import type { PrivateBalchemyGatewayAccess } from "./private-balchemy-gateway.js";
import type { PrivateSolanaWitnessRpc } from "./private-solana-rpc-witness.js";
import type { PrivateEffectiveRpcStatus, PrivateSolanaRpcSettings } from "./private-solana-rpc-settings.js";
import type { PrivateHolderShareReader } from "./private-holder-share.js";
import type { PrivateAuthorityCheck, PrivateAuthorityCurrent } from "./private-authority-seal.js";

/** The display host of a version 2 grant (no origin, path or provider). */
export const PRIVATE_RPC_GATEWAY_DISPLAY_HOST = "balchemy:gateway";
/** The direction of the attempt whose resend height is read (private-submission.ts). */
export type PrivateRpcAttemptDirection = "buy" | "sell";
/** Data phase 0a: who answers an entry's token facts (private-token-facts.ts PrivateTokenFactInput.source). */
export type PrivateEntryFactsSource = "rpc_dual" | "rpc_gateway_witness" | "rpc_owner";
/** Data phase 0a: the token-fact read of an entry: one answer per source, two for `rpc_dual` and `rpc_gateway_witness`, one for
 * `rpc_owner`. Only this read is reachable through it. */
export interface PrivateEntryFactsReader {
  readonly source: PrivateEntryFactsSource;
  getMultipleAccountsEach(...args: Parameters<PrivateDualSolanaRpc["getMultipleAccountsEach"]>): Promise<readonly PrivateRpcSourceAccounts[]>;
}

export interface PrivateRpcRoutingV1 {
  readonly mode: "v1";
  readonly access: Pick<PrivateBalchemyRpcAccess, "grant" | "sourceAvailable" | "reportFailure" | "reportDisagreement" | "lagPositives">;
}
export interface PrivateRpcRoutingV2 {
  readonly mode: "v2";
  readonly access: Pick<PrivateBalchemyGatewayAccess, "grant" | "gatewayAvailable" | "reportFailure" | "gatewaySourceFailure" | "reportDisagreement"
    | "lagPositives">;
  readonly witness: Pick<PrivateSolanaWitnessRpc, "reader" | "pinnedReaders">;
  readonly verifiedAccounts: PrivateVerifiedAccountsCache;
  /** F8: true only while the agent's authority watermark seals exactly this owner endpoint URL (a throw counts as not sealed). Asked
   * only for an exit reader of an agent that holds a grant (the daemon: privateRpcSealCovers over privateRpcSealProbe). */
  ownEndpointSealed(agentId: string, url: string): boolean;
}
export interface PrivateRpcRoutingOptions {
  /** The owner endpoint store (created on first use by the daemon). */
  settings(): Pick<PrivateSolanaRpcSettings, "status" | "endpoint">;
  readonly balchemy: PrivateRpcRoutingV1 | PrivateRpcRoutingV2;
}
export interface PrivateRpcRouting {
  /** The RPC an agent executes on (the one place that decides its class). Display-safe: hosts or provider names only. */
  effectiveRpc(agentId: string): PrivateEffectiveRpcStatus;
  /** The reader of one call site's class (`height`: which of two heights a getBlockHeight answers). */
  rpcReader(agentId: string, readClass: PrivateRpcReadClass, height?: "max" | "min"): PrivateSolanaReader | undefined;
  /** The block height that bounds an attempt's identical resends and closes its relay (the lower height; F2 in version 2). */
  resendRpc(agentId: string, direction?: PrivateRpcAttemptDirection): Pick<PrivateSolanaReader, "getBlockHeight"> | undefined;
  /** The settlement and proof reader of private-submission.ts: `readClass` when the call site names one, else `entry`. A4a F2/F8: in
   * version 2 a SELL attempt's reads without a named class are exit-class (the witness exit lane, and an unsealed owner endpoint is
   * ignored while a grant is held); a buy's stay entry-class. Version 1 ignores the direction. */
  settlementRpc(agentId: string, readClass?: PrivateRpcReadClass, direction?: PrivateRpcAttemptDirection): PrivateSolanaReader | undefined;
  /** K1 holder share: getTokenSupply and getTokenLargestAccounts (F7 in version 2); data track DF1 adds getMultipleAccounts (the holder wallets' SOL). */
  holderShareReader(agentId: string): PrivateHolderShareReader | undefined;
  /** Owner decision of 23 Nov 2026 on the fresh review's C1 ("Tanık satış kilidini açsın"): the reader of the proofs about a BUY that may
   * free its wallet lock, the sell hold (private-submission.ts: the buy settlement, the stall release, a buy dispute's release). Version 2
   * with PRIVATE_EXIT_WITNESS_DECIDES, a held grant and no owner endpoint only: an exit-class gateway+witness reader (the witness exit
   * lane), whose witness run alone may free that lock while the reservation still needs both runs. Undefined otherwise (version 1
   * always): the caller then reads settlementRpc exactly as before. */
  releaseRpc(agentId: string): PrivateSolanaReader | undefined;
  /** Data phase 0a (PLAN-VERI-FAZ0 §3.2): the entry token-fact reader (see the header); undefined without an owner endpoint or a grant. */
  entryFactsReader(agentId: string): PrivateEntryFactsReader | undefined;
}

/** F8: the watermark values that probe ONLY the `rpc` field (private-authority-seal.ts comparePrivateAuthority compares it by the URL's
 * keyed tag alone): this URL with neutral values everywhere else, whose own verdicts are never read. */
export function privateRpcSealProbe(url: string): PrivateAuthorityCurrent {
  return { caps: { perTrade: { kind: "unset" }, daily: { kind: "unset" }, perTradeBasis: null, dailyBasis: null }, sizing: null,
    rules: { revisionId: null, approvalMode: null, parentRevisionId: null, headProposal: null }, rpc: { url }, model: null,
    budget: { dailyLimitMicroUsd: 0 }, modelPrice: null, autonomy: { dailyCallLimit: 0 }, launchpads: { ids: [] } };
}
/** F8: true only when a valid seal verified and did not find the `rpc` field looser (the other fields of a probe are ignored). A missing
 * or invalid seal, a locked or missing wallet and an unreadable store are never covered. */
export function privateRpcSealCovers(check: PrivateAuthorityCheck): boolean {
  if (check.ok) return true;
  return check.code === "authority_unsealed" && check.reason === "looser" && Array.isArray(check.looser) && !check.looser.includes("rpc");
}

/** Data phase 0a: an owner endpoint's facts reader, its one answer. */
function ownerFactsReader(rpc: PrivateSolanaRpc): PrivateEntryFactsReader {
  return Object.freeze({ source: "rpc_owner" as const,
    getMultipleAccountsEach: async (...args: Parameters<PrivateDualSolanaRpc["getMultipleAccountsEach"]>): Promise<readonly PrivateRpcSourceAccounts[]> => {
      const read = await rpc.getMultipleAccountsWithContext(...args);
      return Object.freeze([Object.freeze({ id: "a" as const, trust: "owner" as const, contextSlot: read.contextSlot, accounts: Object.freeze([...read.accounts]) })]);
    } });
}
/** Data phase 0a: an entry-class dual reader's facts reader (each source's answer apart). */
function dualFactsReader(reader: PrivateSolanaReader | undefined, source: "rpc_dual" | "rpc_gateway_witness"): PrivateEntryFactsReader | undefined {
  if (!isPrivateDualSolanaRpc(reader) || reader.readClass !== "entry" || reader.gatewayMode !== (source === "rpc_gateway_witness")) return undefined;
  const dual = reader;
  return Object.freeze({ source, getMultipleAccountsEach: (...args: Parameters<PrivateDualSolanaRpc["getMultipleAccountsEach"]>) => dual.getMultipleAccountsEach(...args) });
}

export function privateRpcRouting(options: PrivateRpcRoutingOptions): PrivateRpcRouting {
  const balchemy = options.balchemy;
  return balchemy.mode === "v2" ? gatewayRouting(options.settings, balchemy) : providerRouting(options.settings, balchemy);
}

/** Version 1, verbatim from daemon.ts (0.9.0). */
function providerRouting(settings: PrivateRpcRoutingOptions["settings"], balchemy: PrivateRpcRoutingV1): PrivateRpcRouting {
  const balchemyRpc = balchemy.access;
  /** An owner endpoint of the owner class keeps today's single source; otherwise a held, pinned Balchemy grant (two providers) is
   * `balchemy_provided`; otherwise the owner's public endpoint (shadow only) or none. */
  const effectiveRpc = (agentId: string): PrivateEffectiveRpcStatus => {
    const own = settings().status(agentId).endpoint;
    if (own?.class === "owner_configured") return { agentId, endpoint: own };
    const grant = balchemyRpc.grant(agentId);
    if (grant) return { agentId, endpoint: { class: "balchemy_provided", host: `balchemy:${grant.sources[0].provider}:${grant.sources[1].provider}`, revision: 0 } };
    return { agentId, endpoint: own };
  };
  /** `entry` both sources must agree; `exit` one source may prove a positive result when the other is unavailable; `display` the first
   * answer. Owner endpoint: one source, as before. */
  const rpcReader = (agentId: string, readClass: PrivateRpcReadClass, height?: "max" | "min", report = true): PrivateSolanaReader | undefined => {
    const own = settings().endpoint(agentId);
    if (own?.class === "owner_configured") return new PrivateSolanaRpc({ endpoint: own.url });
    const grant = balchemyRpc.grant(agentId);
    if (grant) {
      const source = (index: 0 | 1): PrivateDualSolanaSource => {
        const held = grant.sources[index];
        return { id: held.id, provider: held.provider, rpc: new PrivateSolanaRpc({ endpoint: held.url, headers: held.headers }),
          // Audit follow-up: a reader built from an older grant never uses its URLs once a new grant is adopted.
          available: () => balchemyRpc.grant(agentId) === grant && balchemyRpc.sourceAvailable(agentId, held.id) };
      };
      // Audit M2: the lag-pass memory is the agent's (held by balchemyRpc), never this per-read instance's.
      const lagPositives = balchemyRpc.lagPositives(agentId);
      return new PrivateDualSolanaRpc({ readClass, ...(height ? { height } : {}), sources: [source(0), source(1)],
        ...(report ? { onFailure: (id: PrivateRpcSourceId, code: PrivateSolanaRpcErrorCode) => balchemyRpc.reportFailure(agentId, id, code) } : {}),
        onDisagree: () => balchemyRpc.reportDisagreement(agentId), ...(lagPositives ? { lagPositives } : {}) });
    }
    return own ? new PrivateSolanaRpc({ endpoint: own.url }) : undefined;
  };
  return Object.freeze({ effectiveRpc, rpcReader: (agentId: string, readClass: PrivateRpcReadClass, height?: "max" | "min") => rpcReader(agentId, readClass, height),
    // The resend check of a buy (closes its relay once the blockhash is past): with two sources, both and the LOWER height. Version 1
    // reads every attempt's height this way, whatever its direction.
    resendRpc: (agentId: string) => rpcReader(agentId, "entry", "min"),
    // The settlement reader (the daemon's former `rpcReader(agentId, readClass ?? "entry")`): the direction is ignored.
    settlementRpc: (agentId: string, readClass?: PrivateRpcReadClass) => rpcReader(agentId, readClass ?? "entry"),
    // The signal buy's top-holder facts, from the same entry-class reads (both Balchemy sources in agreement); follow-up L3: a reader of
    // its own whose failures are never reported (the entry, preflight and every other reader above still report theirs).
    holderShareReader: (agentId: string) => rpcReader(agentId, "entry", undefined, false),
    // A4a C1 is version 2 only: the buy proofs keep the settlement reader.
    releaseRpc: () => undefined,
    // Data phase 0a: the owner endpoint alone, else the entry reader of a held grant (both providers), else none.
    entryFactsReader: (agentId: string) => {
      const own = settings().endpoint(agentId);
      if (own?.class === "owner_configured") return ownerFactsReader(new PrivateSolanaRpc({ endpoint: own.url }));
      return balchemyRpc.grant(agentId) ? dualFactsReader(rpcReader(agentId, "entry"), "rpc_dual") : undefined;
    } });
}

/** Version 2: the gateway grant with the witness (see the header). */
function gatewayRouting(settings: PrivateRpcRoutingOptions["settings"], balchemy: PrivateRpcRoutingV2): PrivateRpcRouting {
  const { access, witness, verifiedAccounts } = balchemy;
  const effectiveRpc = (agentId: string): PrivateEffectiveRpcStatus => {
    const own = settings().status(agentId).endpoint;
    if (own?.class === "owner_configured") return { agentId, endpoint: own };
    // From the HELD grant only (an expired token or a gateway outage keeps it): exits keep an executable class.
    if (access.grant(agentId)) return { agentId, endpoint: { class: "balchemy_provided", host: PRIVATE_RPC_GATEWAY_DISPLAY_HOST, revision: 0 } };
    return { agentId, endpoint: own };
  };
  /** F8; a throw counts as not sealed. */
  const sealed = (agentId: string, url: string): boolean => {
    try { return balchemy.ownEndpointSealed(agentId, url) === true; } catch { return false; }
  };
  /** `ownKept` (a buy's resend height, C1): an owner endpoint answers it whatever the class, exactly as the entry-class reader did. */
  const reader = (agentId: string, readClass: PrivateRpcReadClass, height?: "max" | "min", resend = false, sellSettlement = false,
    ownKept = false): PrivateSolanaReader | undefined => {
    const own = settings().endpoint(agentId);
    const grant = access.grant(agentId);
    // F8: an exit reader of an agent holding a grant ignores an owner endpoint the authority watermark does not seal.
    if (own?.class === "owner_configured" && (ownKept || !(readClass === "exit" && grant && !sealed(agentId, own.url)))) return new PrivateSolanaRpc({ endpoint: own.url });
    if (grant) {
      // The display lane is the witness's alone: the gateway is never asked for it.
      if (readClass === "display") return witness.reader("display");
      const lane = readClass;
      const gateway: PrivateDualSolanaSource = { id: "a", provider: "gateway", trust: "gateway",
        // Final review M1: an exit's gateway reads time out well inside the blockhash window (entries keep the default).
        // A4c (D1 = a): every gateway request carries the grant's proof of possession over its exact body.
        rpc: new PrivateSolanaRpc({ endpoint: grant.endpoint, requestHeaders: grant.requestHeaders,
          headers: grant.headers, ...(readClass === "exit" ? { timeoutMs: PRIVATE_EXIT_GATEWAY_TIMEOUT_MS } : {}) }),
        // A reader built from an older grant never uses its token once a new grant is adopted.
        available: () => access.grant(agentId) === grant && access.gatewayAvailable(agentId) };
      // M3: each proof names its methods, so a host that serves them qualifies.
      const witnessSource: PrivateDualSolanaSource = { id: "b", provider: "witness", trust: "witness", rpc: witness.reader(lane),
        available: () => true, proofReaders: (methods) => witness.pinnedReaders(lane, methods) };
      const lagPositives = access.lagPositives(agentId);
      return new PrivateDualSolanaRpc({ readClass, ...(height ? { height } : {}), ...(resend ? { resend: true } : {}),
        ...(sellSettlement && readClass === "exit" ? { sellSettlement: true } : {}), sources: [gateway, witnessSource],
        verifiedAccounts, onFailure: access.gatewaySourceFailure(agentId), onDisagree: () => access.reportDisagreement(agentId),
        ...(lagPositives ? { lagPositives } : {}) });
    }
    return own ? new PrivateSolanaRpc({ endpoint: own.url }) : undefined;
  };
  const holderShareReader = (agentId: string): PrivateHolderShareReader | undefined => {
    const own = settings().endpoint(agentId);
    if (own?.class === "owner_configured") return new PrivateSolanaRpc({ endpoint: own.url });
    const grant = access.grant(agentId);
    if (!grant) return own ? new PrivateSolanaRpc({ endpoint: own.url }) : undefined;
    const rpc = new PrivateSolanaRpc({ endpoint: grant.endpoint, headers: grant.headers, requestHeaders: grant.requestHeaders });
    // Follow-up L3: a failure is never reported to the grant holder (no cooldown, no refresh); the read only fails (the share unknown).
    const guarded = async <T>(call: () => Promise<T>): Promise<T> => {
      if (!(access.grant(agentId) === grant && access.gatewayAvailable(agentId))) throw new PrivateSolanaRpcError("transport_unavailable");
      return call();
    };
    // F7: only the two holder-share methods and (data track DF1, the holder wallets' SOL) getMultipleAccounts are reachable through this
    // object, all under the same guard: a failure is never reported and the witness is never asked.
    return Object.freeze({
      getTokenSupply: (...args: Parameters<PrivateSolanaRpc["getTokenSupply"]>) => guarded(() => rpc.getTokenSupply(...args)),
      getTokenLargestAccounts: (...args: Parameters<PrivateSolanaRpc["getTokenLargestAccounts"]>) => guarded(() => rpc.getTokenLargestAccounts(...args)),
      getMultipleAccounts: (...args: Parameters<PrivateSolanaRpc["getMultipleAccounts"]>) => guarded(() => rpc.getMultipleAccounts(...args)),
    });
  };
  return Object.freeze({ effectiveRpc, rpcReader: (agentId: string, readClass: PrivateRpcReadClass, height?: "max" | "min") => reader(agentId, readClass, height),
    // F2: a sell's resend height is exit-class (`resend`: the gateway alone may answer it). C1 (owner decision of 23 Nov 2026): a buy's
    // closes its relay after a restart (arming waits for that) and only ever stops or continues identical resends of the same signed
    // bytes, so under D5 it is exit-class WITHOUT `resend`: the witness's height, or both within the tolerance (the lower), never the
    // gateway's alone; an owner endpoint keeps answering it as before. With D5 off it needs both (entry). The lower height.
    resendRpc: (agentId: string, direction?: PrivateRpcAttemptDirection) => (direction === "sell" ? reader(agentId, "exit", "min", true)
      : PRIVATE_EXIT_WITNESS_DECIDES ? reader(agentId, "exit", "min", false, false, true) : reader(agentId, "entry", "min")),
    // F2/F8: a sell attempt's proof reads (the F2 landing release) are exit-class; a buy's, and every unknown direction, entry-class.
    // M2: a sell's exit-class settlement reader takes the witness's finalized transaction as it is (D5 extended to the whole sell).
    settlementRpc: (agentId: string, readClass?: PrivateRpcReadClass, direction?: PrivateRpcAttemptDirection) =>
      reader(agentId, readClass ?? (direction === "sell" ? "exit" : "entry"), undefined, false, direction === "sell"),
    holderShareReader,
    // C1: an exit-class gateway+witness reader for the buy proofs that may free a buy's wallet lock; undefined (the settlement reader
    // decides, as before) with D5 off, without a grant, or with an owner endpoint.
    releaseRpc: (agentId: string) => (PRIVATE_EXIT_WITNESS_DECIDES && access.grant(agentId) && settings().endpoint(agentId)?.class !== "owner_configured"
      ? reader(agentId, "exit") : undefined),
    // Data phase 0a: the owner endpoint alone (an entry keeps it, F8 is about exits), else the gateway with the witness's entry lane.
    entryFactsReader: (agentId: string) => {
      const own = settings().endpoint(agentId);
      if (own?.class === "owner_configured") return ownerFactsReader(new PrivateSolanaRpc({ endpoint: own.url }));
      return access.grant(agentId) ? dualFactsReader(reader(agentId, "entry"), "rpc_gateway_witness") : undefined;
    } });
}
