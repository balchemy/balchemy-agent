/** Agent language layer L7 (design m0m1/design/AJAN-DIL-KATMANI-2026-11-29.md section 2.4 "Execution"; D-20261117-05, D-20261129-32,
 * D-20261202-16, D-20261203-02): the one-off buy from a confirmed chat plan. The third consumer of PrivateExecutionSharedGates
 * (private-execution-intents.ts runs it inside its per-agent drain, after the signal queue and before the DCA adds, so a one-off buy, a signal
 * buy and an add never overlap and share every gate). At most one buy per drain:
 * 0. Recovery and reconciliation of the durable records (private-adhoc-store.ts) from the journal, the spend ledger and the position ledger, as
 *    the DCA adds do: a `running` record left by a crash is submitted when the journal has its attempt, else refused interrupted (never
 *    rebuilt or re-sent); a held one is submitted or refused once proven; a submitted one is opened once its lot exists, not_landed once its
 *    buy is proven not landed. These readers run whatever the switches (D-20261202-06).
 * 1. The owner's approval (gate (0) of D-20261130-02, the raising one-shot plan_approve of D-20261202-16): only while one-off buys are on
 *    (PRIVATE_ADHOC_BUYS_ENABLED with the chat plans switch, or their test seams) is a proven yes taken, once (takePlanApproval: a grant leaves
 *    the service when taken, so a yes never backs two buys). The grant is re-checked (checkPlanApproval: the 2 minutes from when the row was
 *    shown, the runtime version, the head, the row as shown) before every step and in the sign-time callback; an approval at 2 minutes plus
 *    1 second makes no buy.
 * 2. The plan facts (`readPlan`, the daemon): the approved buy row of the plan's own coin, the confirmed AI-mode head the plan was built against
 *    with its exit binding (the position always opens with the head's exits and the owner's stop), the head's approval facts and stated max
 *    positions, and the amount: the SOL figure shown on the row, recomputed from the current per-buy amount (a figure that moved refuses, review
 *    AA-7) and never above the most per buy (not bought, never lowered, D-20261128-02).
 * 3. The shared gates (the entry choke point with the gate plan marked `judgment`, the S5c entry hold, max positions, limits, the kernel
 *    limits, RPC class, wallet holds), the review holds of Delivery 3b T10 (`review_capacity`, `reviews_unavailable`: a one-off buy opens a
 *    reviewable AI-mode position), the keystore, one running start per agent and the per-wallet rate guard across signal intents, adds and
 *    one-off buys, Balchemy's armed mirror, a daily cap that is an amount. A refusal that only means "not yet" (the rate guard, a running start,
 *    a locked keystore, Balchemy's armed mirror, a busy wallet) keeps the taken yes and is tried again on the next poll while the yes still
 *    counts; any other refusal ends it: no buy (the owner sends the message again).
 * 4. Fresh research evidence of the mint, then the record is written `running` with a fresh reservationId BEFORE any reservation or network
 *    call that could spend; built (private-adhoc-build.ts) and submitted through PrivateSubmissions.submit with an expiry that refuses the
 *    signature once the yes no longer counts, the record changed, the amount moved, a review hold applies, the evidence went stale or the
 *    kernel limits refuse the built gross input (each refusal before the signature releases the reservation). Never rebuilt.
 * Nothing here decides for the owner: the owner's typed yes on the row as shown is the only thing that starts a buy, and every hard limit is
 * code's. */
import { randomUUID } from "node:crypto";
import type { BehaviorRules } from "@balchemyai/agent-rules";
import type { PrivateExecutionBuildOutcome } from "./private-execution-build.js";
import type { PrivateExecutionGatePlan } from "./private-execution-gate.js";
import type { PrivateExecutionAdhocStep, PrivateExecutionSharedGates } from "./private-execution-intents.js";
import type { PrivateExitSnapshot } from "./private-exit-triggers.js";
import type { PrivatePosition } from "./private-positions.js";
import type { PrivateSpendLedger } from "./private-spend-ledger.js";
import type { PrivateSubmissionOutcome, PrivateValidatedExecution } from "./private-submission.js";
import type { PrivateSubmissionAttempt } from "./private-submission-journal.js";
import type { TradingWalletStatus } from "./private-trading-keystore-protocol.js";
import type { RunnerAgentState } from "./protocol.js";
import { privateEntryRuleReasonText, privateEntryRuleRefusal, type PrivateMaxPositions } from "./private-typed-rules.js";
import type { PrivateDcaEvidence, PrivateDcaEvidenceResult } from "./private-dca.js";
import type { PrivateGuardrailsEntryState } from "./private-effective-plan.js";
import { privateChatPlanBuyLamports, privateChatPlanBuyRow, PRIVATE_CHAT_PLAN_REFUSAL_TEXT, type PrivateChatPlanApprovalGrant,
  type PrivateChatPlanRecord, type PrivateChatPlanRefusal } from "./private-chat-plans.js";
import { privateAdhocBuyDigest, PRIVATE_ADHOC_BUY_STATES, type PrivateAdhocBuy, type PrivateAdhocBuyChange,
  type PrivateAdhocStore } from "./private-adhoc-store.js";
import { privateAdhocGatePlan, type PrivateAdhocBuildInput } from "./private-adhoc-build.js";
import { privateChatExitHoldOf, type PrivateChatExitHold } from "./private-chat-exits.js";
import type { PrivateAdhocRowOutcome, PrivateAdhocRowOutcomeState } from "./private-brain-protocol.js";

/** While a yes is taken or waiting, the drain polls this often (a yes counts for at most 2 minutes). */
export const PRIVATE_ADHOC_POLL_MS = 2_000;
/** Refusals before the record exists that only mean "not yet": the taken yes is kept and tried again while it still counts. */
export const PRIVATE_ADHOC_RETRY_REFUSALS: readonly string[] = Object.freeze(["rate_limited", "intent_running", "keystore_locked",
  "arm_unconfirmed", "wallet_busy", "wallet_held", "copy_unacknowledged", "exit_hold:position_unopened", "exit_hold:exit_pending",
  // R3 recheck N2: the standing chat exits could not be verified because the wallet was locked between the two reads.
  "chat_exits_locked"]);
const code = (text: string): string => text.replace(/[^a-z0-9_:]/g, "_").slice(0, 96) || "refused";
const HEX = /^[0-9a-f]{64}$/;

/** The owner's approvals as the brain service hands them out (D-20261202-16; review AA-1, AA-4). */
export interface PrivateAdhocApprovals {
  /** The proven, untaken yeses of the agent (planId and stepId), oldest first; a throw is none. */
  pending(agentId: string): readonly { planId: string; stepId: string }[];
  /** Takes one yes, once (PrivateBrainService.takePlanApproval). */
  take(agentId: string, planId: string, stepId: string): { ok: true; grant: PrivateChatPlanApprovalGrant } | { ok: false; code: string };
  /** Re-checks a taken yes now (PrivateBrainService.checkPlanApproval). */
  check(grant: PrivateChatPlanApprovalGrant): { ok: true } | { ok: false; code: string };
}
/** What one approved buy row means now (the daemon's reader over the stored plan, the confirmed head and the sizing). */
export interface PrivateAdhocPlan {
  mint: string;
  /** The SOL figure the row showed, in lamports, recomputed now (equal, or the reader refuses). */
  amountLamports: string;
  slippageBps: number;
  /** The plan digest and the row's approval digest, 64 hex (the runner's `sha256:` prefix stripped for the wire). */
  chatPlanDigest: string; approvalDigest: string;
  ruleRevisionId: string; rulesDigest: string;
  /** The head's effective exit (its compiled exits with the owner's stop under the sealed guardrail). */
  exit: PrivateExitSnapshot;
  risks: PrivateExecutionGatePlan["risks"];
  maxPositions: PrivateMaxPositions | null;
}
/** The worker's own closed codes (its status reason and the plan reader's refusals; the shared gates' codes have their own text), each with its
 * fixed owner text. `approval:<code>` reads as the approval refusal's text. */
export const PRIVATE_ADHOC_CODES = Object.freeze(["adhoc_unavailable", "adhoc_recovery_pending", "adhoc_plan_invalid", "adhoc_buy_changed",
  "adhoc_amount_changed", "adhoc_amount_unbound", "adhoc_above_per_buy", "adhoc_daily_cap_required", "adhoc_head_not_ai", "adhoc_row_invalid",
  "adhoc_filters", "adhoc_rules_not_executable", "adhoc_sizing_missing", "adhoc_buy_unsettled", "adhoc_buy_mismatch", "adhoc_buy_missing",
  "adhoc_avoid_listed", "adhoc_slippage_unbound", "adhoc_slippage_changed"] as const);
export type PrivateAdhocCode = (typeof PRIVATE_ADHOC_CODES)[number];
export const PRIVATE_ADHOC_CODE_TEXT = Object.freeze({
  adhoc_unavailable: "The one-off buy records could not be read just now, so nothing was bought.",
  adhoc_recovery_pending: "An interrupted one-off buy is being resolved from the journal first; it is never sent again.",
  adhoc_plan_invalid: "The plan of this one-off buy could not be read correctly, so nothing was bought.",
  adhoc_buy_changed: "This one-off buy's record changed before it was signed, so nothing was signed.",
  adhoc_amount_changed: "Your buy size or strategy changed after you saw the SOL amount on the card, so nothing was bought. Send your message again for a new plan.",
  adhoc_amount_unbound: "The card did not show a SOL amount for this buy, so it is never bought. Send your message again for a new plan.",
  adhoc_above_per_buy: "This buy is above your Max per buy, so it is not bought (it is never lowered). Send your message again with a smaller amount.",
  adhoc_daily_cap_required: "A one-off buy needs your Max per day in SOL, so nothing was bought.",
  adhoc_head_not_ai: "A one-off buy from chat is available only while your confirmed strategy is in AI mode, so nothing was bought.",
  adhoc_row_invalid: "This step is not a buy of this plan's own coin, so nothing was bought.",
  adhoc_filters: "A one-off buy that must also pass your strategy's filters is not available, so nothing was bought.",
  adhoc_rules_not_executable: "Your confirmed strategy cannot be used for a buy here, so nothing was bought.",
  adhoc_sizing_missing: "Your buy size and price tolerance are not set, so nothing was bought.",
  adhoc_buy_unsettled: "The one-off buy's outcome is still being recorded; its position opens right after.",
  adhoc_buy_mismatch: "The landed one-off buy does not match its own record, so its position was not opened automatically: check it in your wallet.",
  adhoc_buy_missing: "The record of this landed one-off buy is gone, so its position was not opened automatically: check it in your wallet.",
  adhoc_avoid_listed: "This coin is on your never-buy list, so the one-off buy was not made.",
  // Review R3-8: the slippage the row showed is bound like its amount.
  adhoc_slippage_unbound: "The card did not show the price tolerance for this buy, so it is never bought. Send your message again for a new plan.",
  adhoc_slippage_changed: "Your price tolerance changed after you saw it on the card, so nothing was bought. Send your message again for a new plan.",
} satisfies Record<PrivateAdhocCode, string>);
/** The owner text of a reason this worker records (its own codes, the approval refusals as `approval:<code>`), or the code's words. */
export function privateAdhocReasonText(reason: string): string {
  if (Object.hasOwn(PRIVATE_ADHOC_CODE_TEXT, reason)) return PRIVATE_ADHOC_CODE_TEXT[reason as PrivateAdhocCode];
  const approval = /^approval:([a-z_]+)$/.exec(reason);
  if (approval && Object.hasOwn(PRIVATE_CHAT_PLAN_REFUSAL_TEXT, approval[1]!)) return PRIVATE_CHAT_PLAN_REFUSAL_TEXT[approval[1] as PrivateChatPlanRefusal];
  // Review R3-5: the owner's typed risk limits (rule_token_buy_limit, rule_daily_trade_limit, rule_fact_unknown) read as at a signal buy.
  const typed = privateEntryRuleReasonText(reason);
  if (typed) return typed;
  return reason.replace(/[_:]+/g, " ");
}
/** Review R3-6: one short owner line for the one-off buy worker's status (`runner status` and the cockpit), or null when nothing waits or the
 * last buy was sent. */
export function formatPrivateAdhocStatus(status: { reason: string | null }): string | null {
  return status.reason === null ? null : `One-off buy: ${privateAdhocReasonText(status.reason)}`;
}
/** The confirmed head as the plan reader needs it (the daemon derives it exactly as arming and DCA do). */
export interface PrivateAdhocHead {
  revisionId: string; ai: boolean; rulesDigest: string; exit: PrivateExitSnapshot; risks: PrivateExecutionGatePlan["risks"];
  maxPositions: PrivateMaxPositions | null;
  /** The head's never-buy mints (a one-off buy of one is refused; the never-buy symbols and creators need evidence a one-off buy does not
   * read, and the strategy's other entry filters are never asked of a one-off buy, D-20261202-16). */
  avoidMints: readonly string[];
  /** Review R3-5 (D-20261129-32): the head's typed rules, for the owner's risk limits every buy obeys (max buys per token, max trades per
   * day), as the signal buys and the DCA adds check them; the never-buy symbol and creator lists are not asked of a one-off buy. */
  rules: BehaviorRules;
}
/** Review R3-5: the counts the owner's typed risk limits are decided on (the signal buy's and the DCA add's: the current holding of the mint
 * and the rolling 24-hour trade count); null is unknown and refuses `rule_fact_unknown`. Each is read only when its limit is stated. */
export interface PrivateAdhocCounts {
  buysOfToken(mint: string): number | null;
  tradesInLastDay(): number | null;
}
/** The plan facts of a taken yes (pure; the daemon reads the inputs): the plan built against exactly the current confirmed head the yes was
 * given under, an AI-mode head with an execution binding (D-20261202-16), the approved row a buy of the plan's own coin without the strategy's
 * filters, its SOL figure shown on the card and equal to the figure from the current per-buy amount (review AA-7), not above the most per buy
 * (`perTrade`, never lowered, D-20261128-02), and the setup slippage, equal to the slippage the row showed (review R3-8). A string is the
 * refusal. */
export function privateAdhocPlanFrom(input: { record: PrivateChatPlanRecord; grant: PrivateChatPlanApprovalGrant; head: PrivateAdhocHead | null;
  sizing: { amountBaseUnits: string; slippageBps: number } | null; perTrade: { kind: string; lamports?: string }; counts: PrivateAdhocCounts }): PrivateAdhocPlan | string {
  const { record, grant, head, sizing, perTrade, counts } = input;
  if (record.planId !== grant.planId || record.ruleRevisionId !== grant.head) return "approval:plan_changed";
  if (!head || head.revisionId !== grant.head) return "approval:plan_changed";
  if (!head.ai) return "adhoc_head_not_ai";
  const row = privateChatPlanBuyRow(record, grant.stepId);
  if (!row) return "adhoc_row_invalid";
  if (row.strategyFilters) return "adhoc_filters";
  if (head.avoidMints.includes(row.mint)) return "adhoc_avoid_listed";
  // Review R3-5: the owner's typed risk limits, decided as for every other buy (privateEntryRuleRefusal over the mint-only never-buy list).
  const risk = head.rules.risk;
  const typed = privateEntryRuleRefusal({ ...head.rules, ...(head.rules.avoid ? { avoid: { ...head.rules.avoid, symbols: [], creators: [] } } : {}) }, {
    avoid: { mint: row.mint, symbol: null, creator: null },
    buysOfToken: risk.maxBuysPerToken === undefined ? 0 : counts.buysOfToken(row.mint),
    tradesInLastDay: risk.maxTradesPerDay === undefined ? 0 : counts.tradesInLastDay() });
  if (typed) return typed;
  if (row.lamports === null) return "adhoc_amount_unbound";
  if (!sizing) return "adhoc_sizing_missing";
  if (privateChatPlanBuyLamports(row.size, { perBuyLamports: sizing.amountBaseUnits }) !== row.lamports) return "adhoc_amount_changed";
  // Review R3-8: the slippage is the one the row showed (the plan's buy terms): a row without it never buys, a changed setting refuses.
  const shown = record.buyBasis?.slippageBps;
  if (shown === undefined || shown === null) return "adhoc_slippage_unbound";
  if (shown !== sizing.slippageBps) return "adhoc_slippage_changed";
  if (perTrade.kind === "unset") return "limits_missing";
  if (perTrade.kind === "lamports" && (perTrade.lamports === undefined || BigInt(row.lamports) > BigInt(perTrade.lamports))) return "adhoc_above_per_buy";
  if (!/^sha256:[0-9a-f]{64}$/.test(record.planDigest) || !/^sha256:[0-9a-f]{64}$/.test(grant.approval.approvalDigest)) return "adhoc_plan_invalid";
  return { mint: row.mint, amountLamports: row.lamports, slippageBps: sizing.slippageBps, chatPlanDigest: record.planDigest.slice("sha256:".length),
    approvalDigest: grant.approval.approvalDigest.slice("sha256:".length), ruleRevisionId: head.revisionId, rulesDigest: head.rulesDigest,
    exit: structuredClone(head.exit), risks: head.risks, maxPositions: head.maxPositions };
}
export interface PrivateAdhocWorkerOptions {
  localProfileId: string;
  store: Pick<PrivateAdhocStore, "read" | "begin" | "update">;
  approvals: PrivateAdhocApprovals;
  /** The plan facts of a taken yes; a string is the closed refusal (no buy), a throw is state_unavailable. Read before the record is written and
   * again in the buy's own re-check (build and sign time): a different mint or amount refuses `adhoc_amount_changed`. */
  readPlan(agentId: string, grant: PrivateChatPlanApprovalGrant): PrivateAdhocPlan | string;
  readRuntime(agentId: string): RunnerAgentState | undefined;
  readWallet(agentId: string): TradingWalletStatus;
  readPositions(agentId: string): readonly PrivatePosition[];
  readEvicted(agentId: string): readonly string[];
  readAttempts(agentId: string): readonly PrivateSubmissionAttempt[];
  ledger: Pick<PrivateSpendLedger, "status" | "reservation">;
  /** Fresh usable research of the mint (the DCA reader: the working set, refreshed with one research query when stale); a throw is unavailable. */
  readEvidence(agentId: string, mint: string, signal: AbortSignal): Promise<PrivateDcaEvidenceResult>;
  build(agentId: string, input: PrivateAdhocBuildInput, signal: AbortSignal): Promise<PrivateExecutionBuildOutcome>;
  submit(agentId: string, built: PrivateValidatedExecution, signal: AbortSignal, expiry: () => string | null): Promise<PrivateSubmissionOutcome>;
  /** Delivery 3b T10: the position reviewer's hold (only while model exits are on; absent: none). A throw holds `reviews_unavailable`. */
  reviewHold?(agentId: string): "review_capacity" | "reviews_unavailable" | PrivateChatExitHold | null;
  readGuardrails?(agentId: string): PrivateGuardrailsEntryState;
  /** PRIVATE_ADHOC_BUYS_ENABLED with PRIVATE_CHAT_PLANS_ENABLED, or their test seams: the only thing that lets a yes be taken. Recovery,
   * reconciliation and every reader of the records never read it (D-20261202-06). */
  enabled: boolean;
  now?(): number; pollMs?: number;
}
export interface PrivateAdhocWorkerStatus { reason: string | null }
/** 0.13.0 B3: every stored buy state is a row outcome state (compile-time check; private-brain-protocol.ts PRIVATE_ADHOC_ROW_OUTCOME_STATES). */
const BUY_STATES_ARE_ROW_STATES: readonly PrivateAdhocRowOutcomeState[] = PRIVATE_ADHOC_BUY_STATES;
void BUY_STATES_ARE_ROW_STATES;
const ENDED_LIMIT = 64;
interface Taken { grant: PrivateChatPlanApprovalGrant; planId: string; stepId: string }

export class PrivateAdhocWorker implements PrivateExecutionAdhocStep {
  readonly #options: PrivateAdhocWorkerOptions;
  readonly #recovered = new Set<string>();
  readonly #taken = new Map<string, Taken>();
  readonly #reasons = new Map<string, string | null>();
  /** 0.13.0 B3: why a taken yes ended in this daemon run (agent, plan and step), memory only, the newest ENDED_LIMIT. */
  readonly #ended = new Map<string, { reason: string | null; at: number }>();
  constructor(options: PrivateAdhocWorkerOptions) { this.#options = options; }
  #endTaken(agentId: string, taken: Taken): void {
    const key = `${agentId}\u0000${taken.planId}\u0000${taken.stepId}`;
    this.#ended.delete(key); this.#ended.set(key, { reason: this.#reasons.get(agentId) ?? null, at: this.#now() });
    while (this.#ended.size > ENDED_LIMIT) { const oldest = this.#ended.keys().next().value; if (oldest === undefined) break; this.#ended.delete(oldest); }
    if (this.#taken.get(agentId) === taken) this.#taken.delete(agentId);
  }
  /** 0.13.0 B3: every approved row of one plan with its outcome (read-only, local only): stored buy records first, then a yes still
   * waiting, then one that ended in this run without a record. A record read that fails throws (the caller answers state_unavailable). */
  outcomes(agentId: string, planId: string): readonly PrivateAdhocRowOutcome[] {
    const rows: PrivateAdhocRowOutcome[] = this.#options.store.read(agentId).filter((item) => item.planId === planId)
      .map((item) => Object.freeze({ stepId: item.stepId, state: item.state, reason: item.reason, attemptKey: item.attemptKey, updatedAt: item.updatedAt }));
    const known = new Set(rows.map((item) => item.stepId));
    const taken = this.#taken.get(agentId);
    let pending: readonly { planId: string; stepId: string }[] = [];
    try { pending = this.#options.enabled ? this.#options.approvals.pending(agentId) : []; } catch { pending = []; }
    for (const item of [...(taken ? [{ planId: taken.planId, stepId: taken.stepId }] : []), ...pending]) {
      if (item.planId !== planId || known.has(item.stepId)) continue;
      known.add(item.stepId);
      rows.push(Object.freeze({ stepId: item.stepId, state: "waiting", reason: taken?.stepId === item.stepId && taken.planId === planId
        ? this.#reasons.get(agentId) ?? null : null, attemptKey: null, updatedAt: null }));
    }
    for (const [key, item] of this.#ended) {
      const [agent, plan, stepId] = key.split("\u0000");
      if (agent !== agentId || plan !== planId || stepId === undefined || known.has(stepId)) continue;
      known.add(stepId);
      rows.push(Object.freeze({ stepId, state: "ended", reason: item.reason, attemptKey: null, updatedAt: item.at }));
    }
    return Object.freeze(rows);
  }
  get pollMs(): number { return this.#options.pollMs ?? PRIVATE_ADHOC_POLL_MS; }
  #now(): number { return (this.#options.now ?? Date.now)(); }
  #note(agentId: string, reason: string | null): void { this.#reasons.set(agentId, reason === null ? null : code(reason)); }
  status(agentId: string): PrivateAdhocWorkerStatus { return { reason: this.#reasons.get(agentId) ?? null }; }

  /** Resolves interrupted `running` buys from the journal only (never rebuilt, never re-sent). True once none is left. */
  recover(agentId: string): boolean {
    if (this.#recovered.has(agentId)) return true;
    const o = this.#options;
    try {
      const attempts = o.readAttempts(agentId);
      for (const buy of o.store.read(agentId).filter((item) => item.state === "running")) {
        const attempt = attempts.find((item) => item.reservationId === buy.reservationId);
        o.store.update(agentId, buy.reservationId, "running", attempt ? { state: "submitted", attemptKey: attempt.attemptKey, reason: "recovered" }
          : { state: "refused", reason: "interrupted" }, this.#now());
      }
      this.#recovered.add(agentId); return true;
    } catch { return false; }
  }
  /** Every buy's start (the shared rate guard and single-running rule); a throw refuses the caller's start. */
  starts(agentId: string): readonly { walletAddress: string; startedAt: number; running: boolean }[] {
    return this.#options.store.read(agentId).map((item) => ({ walletAddress: item.walletAddress, startedAt: item.createdAt, running: item.state === "running" }));
  }
  /** True while a buy of the agent is running (the exit worker's sell hold, like a running signal intent). */
  running(agentId: string): boolean { return this.#options.store.read(agentId).some((item) => item.state === "running"); }
  /** True while a yes is taken or waiting, or a record is running or held: the drain polls again. Never throws. */
  wanted(agentId: string): boolean {
    if (this.#taken.has(agentId)) return true;
    try {
      if (this.#options.enabled && this.#options.approvals.pending(agentId).length > 0) return true;
      return this.#options.store.read(agentId).some((item) => item.state === "running" || item.state === "held");
    } catch { return false; }
  }

  /** 0.13.0 B1: true only while a yes is taken or waiting to be taken (the drain runs this step before queued signal intents). Never throws. */
  approvalWaiting(agentId: string): boolean {
    if (this.#taken.has(agentId)) return true;
    try { return this.#options.enabled && this.#options.approvals.pending(agentId).length > 0; } catch { return false; }
  }

  /** Step 0 (synchronous, never throws). */
  #reconcile(agentId: string): void {
    const o = this.#options;
    let buys: readonly PrivateAdhocBuy[]; let attempts: readonly PrivateSubmissionAttempt[]; let positions: readonly PrivatePosition[];
    let evicted: ReadonlySet<string>;
    try { buys = o.store.read(agentId); attempts = o.readAttempts(agentId); positions = o.readPositions(agentId); evicted = new Set(o.readEvicted(agentId)); }
    catch { return; }
    const now = this.#now();
    const update = (buy: PrivateAdhocBuy, change: PrivateAdhocBuyChange): void => {
      try { o.store.update(agentId, buy.reservationId, buy.state, change, now); } catch { /* Re-checked at the next step. */ }
    };
    for (const buy of buys) {
      const attempt = attempts.find((item) => item.reservationId === buy.reservationId);
      if (buy.state === "held") {
        if (attempt) { update(buy, { state: "submitted", attemptKey: attempt.attemptKey, reason: "reconciled" }); continue; }
        let reservation: ReturnType<PrivateAdhocWorkerOptions["ledger"]["reservation"]>;
        try { reservation = o.ledger.reservation(agentId, buy.reservationId); } catch { continue; }
        if (!reservation || reservation.state === "released") update(buy, { state: "refused", reason: "held_released" });
      } else if (buy.state === "submitted") {
        const lot = positions.find((item) => item.entry.reservationId === buy.reservationId);
        if (lot) update(buy, { state: "opened", units: lot.entry.units });
        else if (attempt && (attempt.state === "failed_onchain" || attempt.state === "expired_not_landed" || attempt.state === "closed_by_owner")) {
          update(buy, { state: "not_landed", reason: attempt.state });
        } else if (!attempt && evicted.has(buy.reservationId)) update(buy, { state: "opened", units: "0" });
      }
    }
  }

  /** One drain's one-off buy work for the agent. Never throws. */
  async step(agentId: string, gates: PrivateExecutionSharedGates, signal: AbortSignal): Promise<void> {
    // A throw ends a taken yes (no buy, fail closed): a buy already written is resolved from the journal by the next drain.
    try { await this.#step(agentId, gates, signal); }
    catch {
      const taken = this.#taken.get(agentId);
      this.#note(agentId, "adhoc_unavailable");
      if (taken) this.#endTaken(agentId, taken); else this.#taken.delete(agentId);
    }
  }
  async #step(agentId: string, gates: PrivateExecutionSharedGates, signal: AbortSignal): Promise<void> {
    const o = this.#options;
    if (!this.recover(agentId)) { this.#note(agentId, "adhoc_recovery_pending"); return; }
    this.#reconcile(agentId);
    let taken = this.#taken.get(agentId);
    if (!taken) {
      // Only taking a yes depends on the switch (D-20261202-06): everything above runs whatever it says.
      if (!o.enabled) return;
      let next: { planId: string; stepId: string } | undefined;
      try { next = o.approvals.pending(agentId)[0]; } catch { next = undefined; }
      if (!next) return;
      const took = o.approvals.take(agentId, next.planId, next.stepId);
      if (!took.ok) { this.#note(agentId, `approval:${took.code}`); return; }
      taken = { grant: took.grant, planId: next.planId, stepId: next.stepId };
      this.#taken.set(agentId, taken);
    }
    const outcome = await this.#attempt(agentId, taken, gates, signal);
    // A refusal that only means "not yet" keeps the yes for the next poll (it is re-checked there); anything else ends it.
    if (outcome !== "retry" || signal.aborted) this.#endTaken(agentId, taken);
  }
  /** The yes still counts (a refusal code otherwise). */
  #approval(taken: Taken): string | null {
    let checked: ReturnType<PrivateAdhocApprovals["check"]>;
    try { checked = this.#options.approvals.check(taken.grant); } catch { return "state_unavailable"; }
    return checked.ok ? null : `approval:${checked.code}`;
  }
  async #attempt(agentId: string, taken: Taken, gates: PrivateExecutionSharedGates, signal: AbortSignal): Promise<"retry" | "done"> {
    const o = this.#options;
    const end = (reason: string): "done" => { this.#note(agentId, reason); return "done"; };
    const wait = (reason: string): "retry" | "done" => { this.#note(agentId, reason); return PRIVATE_ADHOC_RETRY_REFUSALS.includes(reason) ? "retry" : "done"; };
    const approval = this.#approval(taken);
    if (approval) return end(approval);
    let plan: PrivateAdhocPlan | string;
    try { plan = o.readPlan(agentId, taken.grant); } catch { plan = "state_unavailable"; }
    if (typeof plan === "string") return end(plan);
    if (!HEX.test(plan.chatPlanDigest) || !HEX.test(plan.approvalDigest)) return end("adhoc_plan_invalid");
    const runtime = o.readRuntime(agentId);
    if (!runtime || runtime.mode !== "live_armed" || !runtime.armed || runtime.lifecycle !== "idle" || runtime.entries !== "enabled") return end("runtime_disallowed");
    // The grant binds the runtime version of the yes: a buy is gated at exactly that version.
    if (runtime.version !== taken.grant.version) return end("approval:approval_agent_changed");
    const gatePlan = privateAdhocGatePlan({ runtimeVersion: runtime.version, ruleRevisionId: plan.ruleRevisionId, exit: plan.exit }, plan.risks);
    const amount = BigInt(plan.amountLamports);
    const buyGates = { mint: plan.mint, maxPositions: plan.maxPositions, amountLamports: amount };
    const entry = gates.entry(gatePlan, buyGates, this.#now());
    if (entry) return wait(entry);
    // R3 recheck N2: the wallet first, so a locked wallet (which also cannot verify the standing chat exits) waits `keystore_locked` while the
    // yes still counts instead of ending it on the review hold; the review hold is still checked before anything is written.
    const wallet = o.readWallet(agentId);
    if (wallet.state === "absent") return end("wallet_missing");
    if (wallet.state !== "unlocked" || !wallet.addressVerified) return wait("keystore_locked");
    const review = this.#reviewHold(agentId);
    if (review) return wait(review);
    const start = gates.start(wallet.address, this.#now());
    if (start) return wait(start);
    if (!gates.armedSynced()) return wait("arm_unconfirmed");
    // The server needs a SIGNED daily amount for an ad-hoc buy (adhoc_daily_cap_required): refused here first.
    let guardrails: PrivateGuardrailsEntryState = { mode: "legacy" };
    if (o.readGuardrails) { try { guardrails = o.readGuardrails(agentId); } catch { return end("state_unavailable"); } }
    if (guardrails.mode === "refused") return end(guardrails.code);
    const daily = guardrails.mode === "guardrails" ? guardrails.guardrails.signedDaily : o.ledger.status(agentId, this.#now()).limits.daily;
    if (daily.kind !== "lamports") return end("adhoc_daily_cap_required");
    const evidence = await o.readEvidence(agentId, plan.mint, signal).catch((): PrivateDcaEvidenceResult => ({ ok: false, reason: "evidence_missing" }));
    if (signal.aborted) return "done";
    if (!evidence.ok) return end(evidence.reason);
    return this.#run(agentId, taken, plan, runtime, wallet.address, evidence.evidence, gates, gatePlan, signal);
  }
  #reviewHold(agentId: string): string | null {
    if (!this.#options.reviewHold) return null;
    try { return this.#options.reviewHold(agentId); } catch (error: unknown) { return privateChatExitHoldOf(error) ?? "reviews_unavailable"; }
  }
  async #run(agentId: string, taken: Taken, plan: PrivateAdhocPlan, runtime: RunnerAgentState, walletAddress: string,
    evidence: readonly PrivateDcaEvidence[], gates: PrivateExecutionSharedGates, gatePlan: PrivateExecutionGatePlan, signal: AbortSignal): Promise<"retry" | "done"> {
    const o = this.#options;
    const end = (reason: string | null): "done" => { this.#note(agentId, reason); return "done"; };
    // Re-checked after the evidence read: the yes still counts, the shared gates still pass.
    const before = this.#approval(taken);
    if (before) return end(before);
    const recheck = gates.entry(gatePlan, { mint: plan.mint, maxPositions: plan.maxPositions, amountLamports: BigInt(plan.amountLamports) }, this.#now())
      ?? gates.start(walletAddress, this.#now());
    if (recheck) { this.#note(agentId, recheck); return PRIVATE_ADHOC_RETRY_REFUSALS.includes(recheck) ? "retry" : "done"; }
    const createdAt = this.#now();
    const fields = { reservationId: randomUUID(), planId: taken.planId, stepId: taken.stepId, chatPlanDigest: plan.chatPlanDigest,
      approvalDigest: plan.approvalDigest, mint: plan.mint, walletAddress, amountLamports: plan.amountLamports, slippageBps: plan.slippageBps,
      ruleRevisionId: plan.ruleRevisionId, rulesDigest: plan.rulesDigest, exit: structuredClone(plan.exit), runtimeVersion: runtime.version, createdAt };
    let buy: PrivateAdhocBuy;
    // Durable before any reservation or network call that could spend: a crash from here is resolved from the journal, never rebuilt.
    try {
      const lotsHeld = new Set(o.readPositions(agentId).filter((item) => item.state !== "closed").map((item) => item.entry.reservationId));
      buy = o.store.begin(agentId, { ...fields, buyDigest: privateAdhocBuyDigest({ localProfileId: o.localProfileId, agentId, ...fields }) }, createdAt, lotsHeld);
    } catch (error: unknown) {
      return end(error instanceof Error && "code" in error && typeof error.code === "string" ? `adhoc:${error.code}` : "adhoc_unavailable");
    }
    const finish = (change: PrivateAdhocBuyChange): "done" => {
      // The buy stays running when this write fails; the next drain resolves it from the journal before anything else starts.
      try { o.store.update(agentId, buy.reservationId, "running", change, this.#now()); } catch { this.#recovered.delete(agentId); }
      return end(change.state === "submitted" ? null : "reason" in change ? change.reason : null);
    };
    // The buy's own gates, re-checked before the lease, before the reservation, after the build exchange and in the sign-time callback.
    const own = (): string | null => {
      const approval = this.#approval(taken);
      if (approval) return approval;
      let state: PrivateAdhocBuy["state"] | undefined;
      try { state = o.store.read(agentId).find((item) => item.reservationId === buy.reservationId)?.state; } catch { return "state_unavailable"; }
      if (state !== "running") return "adhoc_buy_changed";
      let now: PrivateAdhocPlan | string;
      try { now = o.readPlan(agentId, taken.grant); } catch { return "state_unavailable"; }
      if (typeof now === "string") return now;
      if (now.mint !== buy.mint || now.amountLamports !== buy.amountLamports || now.ruleRevisionId !== buy.ruleRevisionId) return "adhoc_amount_changed";
      return this.#reviewHold(agentId);
    };
    let built: PrivateExecutionBuildOutcome;
    try { built = await o.build(agentId, { buy, evidence, risks: plan.risks, checkBuy: own }, signal); }
    catch { return finish({ state: "held", reason: "build_outcome_unknown" }); }
    if (built.outcome === "unknown") return finish({ state: built.reservation === "released" ? "refused" : "held", reason: "build_outcome_unknown" });
    if (built.outcome === "refused") {
      const reason = code(`build:${built.stage}:${built.reason}`);
      return finish(built.reservation === "retained" ? { state: "held", reason } : { state: "refused", reason });
    }
    // The last-moment callback, run by the submission synchronously just before the one signature: the yes (its 2 minutes from when the row was
    // shown, D-20261117-05), the record and amount, the review hold, the evidence, then the kernel limits with the built gross input (this buy
    // has no journal attempt yet, so it is not counted twice).
    const expiry = (): string | null => {
      const refusal = own();
      if (refusal) return refusal;
      if (evidence.some((item) => !(this.#now() < Date.parse(item.staleAt)))) return "evidence_stale";
      if (!gates.kernel) return null;
      let gross: bigint;
      try { gross = BigInt(built.swap.inAmount) + BigInt(built.swap.feeAmount); } catch { return "state_unavailable"; }
      return gates.kernel(gross, this.#now());
    };
    let submitted: PrivateSubmissionOutcome;
    try { submitted = await o.submit(agentId, built, signal, expiry); }
    catch { return finish({ state: "held", reason: "submit_outcome_unknown" }); }
    if (submitted.outcome === "refused") {
      if (submitted.reason === "attempt_exists") {
        let attempt: PrivateSubmissionAttempt | undefined;
        try { attempt = o.readAttempts(agentId).find((item) => item.reservationId === buy.reservationId); } catch { attempt = undefined; }
        if (attempt) return finish({ state: "submitted", attemptKey: attempt.attemptKey, reason: null });
      }
      const reason = code(`submit:${submitted.reason}`);
      return finish(submitted.reservation === "released" ? { state: "refused", reason } : { state: "held", reason });
    }
    if (submitted.outcome === "unknown") return finish({ state: "held", reason: code(submitted.reason) });
    return finish({ state: "submitted", attemptKey: submitted.attemptKey, reason: submitted.reason === null ? null : code(submitted.reason) });
  }
}

