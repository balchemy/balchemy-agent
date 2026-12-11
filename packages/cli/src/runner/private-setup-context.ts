/** The setup state the cockpit's guide (the owner's model) sees: closed values and public facts only. Never a key, a
 * passphrase, an RPC URL or a host. It explains; it decides nothing: cards and every gate are computed by code. */
import type { PrivateBalchemyRpcState, PrivateBalchemyRpcStatus } from "./private-balchemy-rpc.js";
import type { PrivateBalchemyGatewayStatus } from "./private-balchemy-gateway.js";
import type { PrivateSolanaRpcEndpoint } from "./private-solana-rpc.js";
import { setupFlowPosition, setupFlowRows } from "./setup-steps.js";

export type SetupContextStep = "done" | "todo" | "unknown";
/** Owner decision of 17 Nov 2026: users are never asked for an RPC. `balchemy`: Balchemy's two providers (version 2: Balchemy's gateway
 * checked against the witness) are connected; `waiting`:
 * the connection is being set up (nothing for the owner to do); `own`: version 1 only, an endpoint the owner stored;
 * `public` / `missing`: no Balchemy connection can be obtained right now (version 2: always `missing`, D-20261129-20). */
export type PrivateSetupRpc = "missing" | "public" | "own" | "balchemy" | "waiting";
/** The one mapping from the owner's endpoint class and the Balchemy connection state to the setup value. */
export function privateSetupRpc(ownClass: PrivateSolanaRpcEndpoint["class"] | null, provided: PrivateBalchemyRpcState | null): PrivateSetupRpc {
  if (ownClass === "owner_configured") return "own";
  if (provided === "ready") return "balchemy";
  if (provided === "waiting") return "waiting";
  return ownClass === "public_shadow_only" ? "public" : "missing";
}
/** A4a version 2 (PLAN-A4A §4.5): the values from the gateway status. Its `state` stays `ready` while a grant is held, even an expired
 * one, so readiness reads `gateway` and `witness`: `balchemy` only while the gateway is up and the witness answers. A held grant whose
 * gateway is not checked yet, expired, cooling down or on the wrong network, or whose witness is down, is `waiting` (retried
 * automatically; nothing for the owner to do). Otherwise `waiting` or `missing` from the grant state. D-20261129-20 (0.13.0): an endpoint
 * an older version stored is never read in version 2, so this is never `own` or `public`. */
export function privateSetupRpcGateway(gateway: PrivateBalchemyGatewayStatus | null): PrivateSetupRpc {
  if (gateway?.state === "ready") return gateway.gateway === "up" && gateway.witness !== "down" ? "balchemy" : "waiting";
  return privateSetupRpc(null, gateway?.state ?? null);
}
/** The setup value from one status reply (private-solana-rpc-protocol.ts): version 2 when it carries `gateway` (the stored endpoint's
 * class is not read), else version 1. */
export function privateSetupRpcFromStatus(ownClass: PrivateSolanaRpcEndpoint["class"] | null,
  data: { provided?: PrivateBalchemyRpcStatus; gateway?: PrivateBalchemyGatewayStatus }): PrivateSetupRpc {
  return data.gateway ? privateSetupRpcGateway(data.gateway) : privateSetupRpc(ownClass, data.provided?.state ?? null);
}
/** True when the RPC setup step is done (the agent can execute on it). */
export function privateSetupRpcDone(value: PrivateSetupRpc): boolean { return value === "own" || value === "balchemy"; }
export interface PrivateSetupFacts {
  paired: boolean | "unknown";
  wallet: "absent" | "held" | "locked" | "unlocked" | "unknown";
  walletLinked: boolean | "unknown";
  rpc: PrivateSetupRpc | "unknown";
  limits: boolean | "unknown";
  rules: boolean | "unknown";
  automatic: boolean | "unknown";
  sizing: boolean | "unknown";
  armed: boolean | "unknown";
  walletAddress?: string;
  /** The two Balchemy-provided sources disagreed recently (closed reason rpc_sources_disagree); that step was stopped. */
  rpcSourcesDisagree?: boolean;
  /** Delivery 3a-1: present only for an agent in AI judgment mode (a judgment head); absent, the facts JSON is byte-identical. */
  strategyMode?: "judgment";
  /** Delivery 3a-1, judgment mode only: what AI mode still needs, from the closed list PRIVATE_SETUP_JUDGMENT_MISSING (canonical order). */
  judgmentMissing?: PrivateSetupJudgmentMissing[];
}
/** Delivery 3a-1: the closed list of what an AI judgment agent still needs (caps are mandatory, "none" does not exist). */
export const PRIVATE_SETUP_JUDGMENT_MISSING = Object.freeze(["per_trade_cap", "daily_cap", "sources", "stop_loss", "slippage_default"] as const);
export type PrivateSetupJudgmentMissing = typeof PRIVATE_SETUP_JUDGMENT_MISSING[number];
/** The RPC step comes last before arming: Balchemy provides the connection, so it is only ever the guide's topic when that is
 * unavailable (D-20261129-20: there is no own-RPC option to offer then; the guide says it is retried). */
const ORDER = ["hub", "wallet", "limits", "rules", "approval", "sizing", "rpc", "arm"] as const;

function step(value: boolean | "unknown"): SetupContextStep { return value === "unknown" ? "unknown" : value ? "done" : "todo"; }

/** Compact JSON for the model: each step, the first unfinished one, and the public wallet address. */
export function privateSetupContext(facts: PrivateSetupFacts): string {
  const steps: Record<(typeof ORDER)[number], SetupContextStep> = {
    hub: step(facts.paired),
    wallet: facts.wallet === "unknown" || facts.walletLinked === "unknown" ? "unknown" : step(facts.wallet === "unlocked" && facts.walletLinked === true),
    rpc: facts.rpc === "unknown" || facts.rpc === "waiting" ? "unknown" : step(privateSetupRpcDone(facts.rpc)),
    limits: step(facts.limits), rules: step(facts.rules), approval: step(facts.automatic), sizing: step(facts.sizing), arm: step(facts.armed),
  };
  const next = ORDER.find((name) => steps[name] !== "done") ?? "running";
  // Cockpit UX T2: the owner's step list (setup-steps.ts) and where the owner is in it, so the guide names the same step and number the
  // screen shows. Funding is not read here, so it is unknown (never done); `next` above stays the guide's topic order.
  const all = (...values: Array<boolean | "unknown">): boolean | "unknown" => (values.every((value) => value === true) ? true : values.includes(false) ? false : "unknown");
  const flow = setupFlowRows("legacy", { named: true, model: true, wallet: facts.wallet === "unknown" ? "unknown" : facts.wallet === "unlocked",
    linked: all(facts.paired, facts.walletLinked), funded: "unknown", armed: facts.armed,
    rules: ((strategy) => (strategy === true ? "present" : strategy === false ? "empty" : "unknown"))(all(facts.rules, facts.automatic, facts.limits, facts.sizing)) });
  const current = flow.find((row) => row.state !== "done");
  const address = facts.walletAddress && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(facts.walletAddress) ? facts.walletAddress : undefined;
  return JSON.stringify({ chain: "solana", steps, next, setupSteps: Object.fromEntries(flow.map((row) => [row.id, row.state])),
    ...(current ? { setupStep: current.id, setupPosition: setupFlowPosition("legacy", current.id) } : {}), ...(facts.wallet === "locked" ? { walletLocked: true } : {}),
    ...(facts.rpc === "public" ? { rpcIsPublicShadowOnly: true } : {}), ...(facts.rpc === "balchemy" ? { rpcProvidedByBalchemy: true } : {}),
    ...(facts.rpc === "waiting" ? { rpcConnecting: true } : {}), ...(facts.rpc === "missing" || facts.rpc === "public" ? { rpcBalchemyUnavailable: true } : {}),
    ...(facts.rpcSourcesDisagree === true ? { rpcSourcesDisagree: true } : {}), ...(address ? { tradingWalletAddress: address } : {}),
    ...(facts.strategyMode === "judgment" ? { strategyMode: "judgment", judgmentMissing: PRIVATE_SETUP_JUDGMENT_MISSING
      .filter((item) => facts.judgmentMissing?.includes(item)) } : {}) });
}

/** Reads every fact independently; one failing read is `unknown`, never a guess. */
export async function readPrivateSetupFacts(readers: {
  paired(): boolean;
  wallet(): { state: "absent" | "held" | "locked" | "unlocked"; address?: string };
  walletLinked(): boolean;
  rpc(): PrivateSetupRpc;
  limits(): boolean;
  rules(): { present: boolean; automatic: boolean };
  sizing(): Promise<boolean>;
  armed(): boolean;
  rpcSourcesDisagree?(): boolean;
  /** Delivery 3a-1: null for a legacy agent; for an AI judgment agent, the missing caps, sources and stop-loss (the slippage default is
   * read from `sizing`). A throw counts as legacy (nothing is added). */
  judgment?(): { missing: readonly Exclude<PrivateSetupJudgmentMissing, "slippage_default">[] } | null;
}): Promise<PrivateSetupFacts> {
  const read = <T>(reader: () => T): T | "unknown" => { try { return reader(); } catch { return "unknown"; } };
  const wallet = read(readers.wallet);
  const rules = read(readers.rules);
  let sizing: boolean | "unknown";
  try { sizing = await readers.sizing(); } catch { sizing = "unknown"; }
  const judgment = read(() => readers.judgment?.() ?? null);
  return {
    paired: read(readers.paired), wallet: wallet === "unknown" ? "unknown" : wallet.state, walletLinked: read(readers.walletLinked),
    rpc: read(readers.rpc), limits: read(readers.limits),
    rules: rules === "unknown" ? "unknown" : rules.present, automatic: rules === "unknown" ? "unknown" : rules.automatic,
    sizing, armed: read(readers.armed),
    ...(wallet !== "unknown" && wallet.address ? { walletAddress: wallet.address } : {}),
    ...(read(() => readers.rpcSourcesDisagree?.() === true) === true ? { rpcSourcesDisagree: true } : {}),
    ...(judgment && judgment !== "unknown" ? { strategyMode: "judgment" as const,
      judgmentMissing: [...judgment.missing, ...(sizing === true ? [] : ["slippage_default" as const])] } : {}),
  };
}
