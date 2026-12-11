/** D-20261204-03 (1), option B of D-20261203-15: a head that requires the owner's approval before a trade may arm, with new entries on, only
 * to trade the one-off buys the owner approved on their row (D-20261203-09 (1)) and exits. Every signal and DCA buy on such a head is still
 * refused: a signal is held before any model call with `approval_before_trade` (D-20261203-16; private-brain-service.ts runSignal), the
 * admission (private-execution-intents.ts privateExecutionAdmission) and the shared entry gate (private-execution-gate.ts) refuse the rest.
 * Only while PRIVATE_CHAT_PLANS_ENABLED and PRIVATE_ADHOC_BUYS_ENABLED are both on (or their test seams): with either off, arming refuses an
 * approval head as before and nothing writes the hold. No stored key or list value is added here. */
import type { BehaviorRuleRevision } from "@balchemyai/agent-rules";
import { PRIVATE_ADHOC_BUYS_ENABLED, PRIVATE_CHAT_PLANS_ENABLED } from "./private-chat-plans.js";
import { privateJudgmentRevision } from "./private-judgment.js";

/** Option B is in force in this build: both switches on (production constants; tests use the services' own seams). */
export const PRIVATE_ADHOC_APPROVAL_HEADS = PRIVATE_CHAT_PLANS_ENABLED && PRIVATE_ADHOC_BUYS_ENABLED;

/** Whether the revision asks the owner's approval before a trade, above an amount or for new tokens: exactly the approval part of
 * isBehaviorRuleApprovalAutomatic (agent-rules), without its executability part, so an approval head reads the same here as at arming. A
 * revision without an approval policy (compiler 1.0.0 and 1.1.0) asks for approval. */
export function privateRevisionApprovalRequired(revision: BehaviorRuleRevision): boolean {
  const policy = revision.compiled?.approvalPolicy;
  return !(policy?.schemaVersion === "balchemy.behavior-rule-approval-policy.v1" && policy.mode === "automatic_within_limits"
    && policy.source === "owner_setting" && policy.confirmBeforeTrade === false && policy.requireApprovalAboveUsd === null
    && policy.requireApprovalForNewTokens === false && revision.rules.personality.confirmBeforeTrade === false
    && revision.rules.risk.requireApprovalAboveUsd === undefined && revision.rules.risk.requireApprovalForNewTokens !== true);
}

/** Option B at arming: with both switches on (`enabled`), an AI-mode head (the only kind a one-off buy row can be approved on,
 * private-chat-plans.ts row_head_not_ai) may arm although it requires the owner's approval. A rules-mode approval head still refuses. */
export function privateApprovalHeadArmable(revision: BehaviorRuleRevision, enabled: boolean): boolean {
  return enabled && privateJudgmentRevision(revision);
}
