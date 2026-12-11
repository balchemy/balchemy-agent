/** The metering decorator around the owner's model adapter. It is applied at the PrivateBrainModels seam, so it covers
 * every model call of the runner: owner chat (private-conversation) and autonomous signal decisions (private-signal-decision).
 * Before the call it reserves a conservative estimate and refuses with `model_budget_exhausted` WITHOUT calling the provider
 * when the estimate does not fit today's budget. After the call it settles exactly once: at the charge OpenRouter reports,
 * else at the reported tokens times the table price, else (failure, abort, timeout) at the full estimate. 0.13.0 (D-20261205-01 (5)): a
 * request the provider refused outright (HTTP 400-404, 413) settles at 0, since the provider bills nothing for it; a 408, 429, 5xx, timeout or
 * incomplete answer keeps the estimate. E5 M3: only the first PRIVATE_PROVIDER_ZERO_SETTLE_LIMIT consecutive refusals of one adapter settle at 0
 * (privateProviderRefusalBrake); later ones keep the estimate until an answer or a model change. */
import type { LlmAdapter, LlmMessage, LlmRequestOptions, LlmResponse } from "@balchemyai/agent-sdk";
import type { PrivateBrainProvider } from "./private-brain-providers.js";
import { PrivateModelBudgetError, type PrivateModelBudget } from "./private-model-budget.js";
import { privateModelCallEstimateMicroUsd, privateModelCallMicroUsd, privateModelPrice, type PrivateModelPrice } from "./private-model-prices.js";
import { classifyPrivateProviderFailure, privateProviderRefusalBrake, type PrivateProviderFailureLabel } from "./private-provider-failure.js";

/** The SDK adapters' own default when a caller passes no maximum. */
const ADAPTER_DEFAULT_MAX_TOKENS = 500;

/** `captured`: the OpenRouter catalog price stored for exactly this model (Phase 2, private-model-budget.ts), else the table. */
export function privateModelCallEstimate(provider: PrivateBrainProvider, model: string, messages: readonly LlmMessage[], maxTokens: number,
  captured?: PrivateModelPrice): number {
  return privateModelCallEstimateMicroUsd(captured ?? privateModelPrice(provider, model).price, messages, maxTokens);
}

/** Integer micro-USD of one completed call; the estimate when the response carries no usable usage. */
export function privateModelResponseMicroUsd(provider: PrivateBrainProvider, model: string, response: LlmResponse, estimateMicroUsd: number,
  captured?: PrivateModelPrice): number {
  try {
    if (provider === "openrouter" && typeof response.costUsd === "number" && Number.isFinite(response.costUsd) && response.costUsd >= 0
      && response.costUsd <= 1_000_000) {
      // Floating dollars to whole micro-USD, rounded up; the epsilon absorbs binary representation (0.000123 * 1e6).
      return Math.max(0, Math.ceil(response.costUsd * 1_000_000 - 1e-6));
    }
    return privateModelCallMicroUsd(captured ?? privateModelPrice(provider, model).price, response.inputTokens, response.outputTokens);
  } catch { return estimateMicroUsd; }
}

/** `keep` (Delivery 3b T10): the micro-USD of today's budget this adapter must leave for position reviews (absent: 0, exactly as before);
 * a throw refuses the call `state_unavailable` before any provider call. */
export interface PrivateModelMeterScope { agentId: string; provider: PrivateBrainProvider; model: string; keep?: () => number;
  /** 0.13.0 (D-20261205-04 (2)): the autonomous signal-decision sibling, which also leaves the owner's chat keep (PrivateModelBudget.check). */
  signal?: true;
  /** 0.13.0: the outcome of each provider call: null on an answer, else its local failure label (memory only; never stored or sent). */
  outcome?: (label: PrivateProviderFailureLabel | null) => void }

export function meterPrivateModelAdapter(adapter: LlmAdapter, scope: PrivateModelMeterScope, budget: () => PrivateModelBudget): LlmAdapter {
  let model = scope.model;
  const brake = privateProviderRefusalBrake();
  return Object.freeze({
    setModel(next: string): void { adapter.setModel(next); model = next; brake.answered(); },
    async chat(messages: LlmMessage[], maxTokens?: number, options?: LlmRequestOptions): Promise<LlmResponse> {
      const priced = model;
      const store = budget();
      const captured = store.modelPrice(scope.agentId, scope.provider, priced);
      let estimate: number;
      try { estimate = privateModelCallEstimate(scope.provider, priced, messages, maxTokens ?? ADAPTER_DEFAULT_MAX_TOKENS, captured); }
      catch { throw new PrivateModelBudgetError("invalid_request"); }
      let keep = 0;
      if (scope.keep) { try { keep = scope.keep(); } catch { throw new PrivateModelBudgetError("state_unavailable"); } }
      // Throws model_budget_exhausted, review_budget_reserved, clock_rollback or state_unavailable: the provider is never called then.
      const reservationId = store.reserve(scope.agentId, estimate, keep, scope.signal === true);
      let actual = estimate;
      try {
        const response = await adapter.chat(messages, maxTokens, options);
        actual = privateModelResponseMicroUsd(scope.provider, priced, response, estimate, captured);
        brake.answered();
        try { scope.outcome?.(null); } catch { /* A status note never fails the call. */ }
        return response;
      } catch (error: unknown) {
        if (brake.settlesAtZero(error)) actual = 0;
        // The caller's own abort is not a provider failure.
        if (!options?.signal?.aborted || error instanceof Error && /timed out/.test(error.message)) {
          try { scope.outcome?.(classifyPrivateProviderFailure(error)); } catch { /* A status note never fails the call. */ }
        }
        throw error;
      } finally {
        // A failed settle leaves the store held, so every later call is refused; the call itself already happened.
        try { store.settle(scope.agentId, reservationId, actual); } catch { /* Fail closed through the held store. */ }
      }
    },
  });
}
