/** 0.13.0 (D-20261205-01 (5), D-20261204-04 (3)): a closed, LOCAL label for a failed model call, read from the SDK adapter's own safe
 * messages ("<Provider> request failed with HTTP <status>", "... timed out", "... was cancelled", "... returned an invalid response
 * envelope", "... returned invalid JSON", "... request failed") and from this runner's own errors. The label lives only in memory and in
 * owner text (a chat reply, the engine status); it is never stored as a job code, never sent to Balchemy and never a wire code: a failed
 * job keeps the stored code provider_unavailable, which every earlier runner reads. A provider payload or key is never read here. */
import { PrivateModelBudgetError } from "./private-model-budget.js";
import { PrivateModelCallTimeoutError } from "./private-brain-providers.js";

export const PRIVATE_PROVIDER_FAILURE_LABELS = ["unauthorized", "billing_or_rejected", "forbidden", "model_not_found", "rate_limited", "overloaded",
  "timed_out", "incomplete", "network", "budget"] as const;
export type PrivateProviderFailureLabel = typeof PRIVATE_PROVIDER_FAILURE_LABELS[number];


function message(error: unknown): string { return error instanceof Error ? error.message : ""; }
/** The provider's HTTP status from the adapter's fixed message, else undefined. */
export function privateProviderHttpStatus(error: unknown): number | undefined {
  const match = /request failed with HTTP (\d{3})$/.exec(message(error));
  return match ? Number(match[1]) : undefined;
}
export function classifyPrivateProviderFailure(error: unknown): PrivateProviderFailureLabel {
  if (error instanceof PrivateModelBudgetError) return "budget";
  if (error instanceof PrivateModelCallTimeoutError) return "timed_out";
  const status = privateProviderHttpStatus(error);
  if (status !== undefined) {
    if (status === 401) return "unauthorized";
    if (status === 403) return "forbidden";
    if (status === 404) return "model_not_found";
    if (status === 408) return "timed_out";
    if (status === 429) return "rate_limited";
    if (status >= 500) return "overloaded";
    return "billing_or_rejected";
  }
  const text = message(error);
  if (/ timed out$/.test(text)) return "timed_out";
  if (/returned an invalid response envelope$|returned invalid JSON$|invalid response/.test(text)) return "incomplete";
  return "network";
}
/** The meter's settle rule: a request the provider refused outright (HTTP 400-404 and 413) is billed nothing, so it settles at 0. A 408,
 * 429, 5xx, a timeout or an incomplete answer keeps the estimate (the provider may have done and billed the work). */
export function privateProviderFailureSettlesAtZero(error: unknown): boolean {
  const status = privateProviderHttpStatus(error);
  return status !== undefined && ((status >= 400 && status <= 404) || status === 413);
}
/** 0.13.0 E5 M3: consecutive outright refusals that may settle at 0 before the brake trips. */
export const PRIVATE_PROVIDER_ZERO_SETTLE_LIMIT = 3;
/** E5 M3: the brake on settle-at-0. Each metered adapter keeps one (memory only, never stored): the first
 * PRIVATE_PROVIDER_ZERO_SETTLE_LIMIT consecutive refusals settle at 0; every further one keeps the estimate, so a caller that repeats a
 * refused request is bounded by the daily AI budget again. An answer or a model change ends the streak; other failures neither count nor
 * end it. */
export interface PrivateProviderRefusalBrake { settlesAtZero(error: unknown): boolean; answered(): void }
export function privateProviderRefusalBrake(limit = PRIVATE_PROVIDER_ZERO_SETTLE_LIMIT): PrivateProviderRefusalBrake {
  let streak = 0;
  return {
    settlesAtZero(error: unknown): boolean {
      if (!privateProviderFailureSettlesAtZero(error)) return false;
      streak = Math.min(streak + 1, Number.MAX_SAFE_INTEGER);
      return streak <= limit;
    },
    answered(): void { streak = 0; },
  };
}
/** One owner sentence per label: what failed and what to do. Names no key, host or payload. */
export const PRIVATE_PROVIDER_FAILURE_TEXT: Readonly<Record<PrivateProviderFailureLabel, string>> = Object.freeze({
  unauthorized: "Your AI provider refused the API key (unauthorized). Check the key, then enter it again with /model.",
  billing_or_rejected: "Your AI provider rejected the request. This is most often missing credit or billing on your provider account; check its billing page.",
  forbidden: "Your AI provider does not allow this key to use this model (forbidden). Check the key's permissions or choose another model with /model.",
  model_not_found: "Your AI provider does not know this model ID. Choose a model from the list with /model.",
  rate_limited: "Your AI provider is rate limiting this key, or its spend limit is reached. Wait a little, or check the limits on your provider account.",
  overloaded: "Your AI provider is overloaded or having an outage right now. Try again in a few minutes.",
  timed_out: "Your AI model did not answer in time. Try again; a shorter question or a faster model helps.",
  incomplete: "Your AI model's answer was cut off or incomplete. Try again, or choose another model with /model.",
  network: "Your AI provider could not be reached from this computer. Check the internet connection and try again.",
  budget: "The local AI budget record could not be read, so no model call was made. Restart the runner; if it repeats, check /status.",
});
export function privateProviderFailureText(label: PrivateProviderFailureLabel): string { return PRIVATE_PROVIDER_FAILURE_TEXT[label]; }
