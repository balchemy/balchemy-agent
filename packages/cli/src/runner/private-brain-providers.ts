/** The closed set of model providers the local runner can use with the owner's API key, and the fixed endpoint of each.
 * A provider name always maps to exactly one endpoint in this table: no URL is ever accepted from IPC, a saved record or
 * the owner. Saved records of 0.6.0 (`openai` and `anthropic`, IDs without `/`) stay valid unchanged. */
import { isLlmModelId, type LlmAdapter, type LlmMessage, type LlmResponse, type LocalLlmAdapterConfig } from "@balchemyai/agent-sdk";

export const PRIVATE_BRAIN_PROVIDERS = ["openai", "anthropic", "openrouter"] as const;
export type PrivateBrainProvider = typeof PRIVATE_BRAIN_PROVIDERS[number];

export function isPrivateBrainProvider(value: unknown): value is PrivateBrainProvider {
  return typeof value === "string" && (PRIVATE_BRAIN_PROVIDERS as readonly string[]).includes(value);
}
/** 1-160 characters; letters, digits, `.`, `_`, `:` and `-`, optionally in `/`-separated segments (`vendor/model`). */
export function isPrivateBrainModelId(value: unknown): value is string { return isLlmModelId(value); }

/** OpenRouter speaks the OpenAI chat-completions protocol at its own fixed host. */
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export const PRIVATE_BRAIN_PROVIDER_LABELS: Readonly<Record<PrivateBrainProvider, string>> = Object.freeze({
  openai: "OpenAI", anthropic: "Anthropic", openrouter: "OpenRouter",
});

/** The transport timeout of every brain adapter, a backstop only: above the longest per-call timer of any caller (setup interpret, 60 s)
 * so each caller's own timer governs, and below the 70 s interpret client bound. */
export const PRIVATE_BRAIN_ADAPTER_TIMEOUT_MS = 65_000;
/** The per-call bound of the owner-chat model calls (the conversation, a chat plan's interpret call and a plan's summary), which have no
 * timer of their own. 0.13.0 (D-20261205-01 (6)): 30 s (it was the SDK's 10 s default, too short for a 2048-token answer). */
export const PRIVATE_BRAIN_CHAT_CALL_TIMEOUT_MS = 30_000;
/** The bound of one model call ended it (privateBrainBoundedChat's own timer), so it reads as timed_out rather than as cancelled. */
export class PrivateModelCallTimeoutError extends Error {
  constructor() { super("Model request timed out"); this.name = "PrivateModelCallTimeoutError"; }
}

/** The SDK adapter configuration for one provider: the endpoint comes only from this table. */
export function privateBrainAdapterConfig(config: { provider: PrivateBrainProvider; model: string; apiKey: string }): LocalLlmAdapterConfig {
  const timeoutMs = PRIVATE_BRAIN_ADAPTER_TIMEOUT_MS;
  switch (config.provider) {
    case "openai": return { provider: "openai", model: config.model, apiKey: config.apiKey, timeoutMs };
    case "anthropic": return { provider: "anthropic", model: config.model, apiKey: config.apiKey, timeoutMs };
    case "openrouter": return { provider: "openai", baseUrl: OPENROUTER_BASE_URL, model: config.model, apiKey: config.apiKey, timeoutMs };
  }
}

/** One model call bounded by `timeoutMs` as well as by `signal`. The adapter gets a derived signal, so a timeout fails only this call
 * (as a provider error) and never aborts `signal` itself, whose own abort still means cancel or close to the caller. 0.13.0: when this
 * bound's own timer ended the call it throws PrivateModelCallTimeoutError (a local timed_out label; the SDK would say "cancelled"). */
export async function privateBrainBoundedChat(adapter: LlmAdapter, messages: LlmMessage[], maxTokens: number, signal: AbortSignal,
  timeoutMs: number = PRIVATE_BRAIN_CHAT_CALL_TIMEOUT_MS): Promise<LlmResponse> {
  const controller = new AbortController();
  const abort = (): void => { controller.abort(); };
  if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; abort(); }, timeoutMs); timer.unref();
  try { return await adapter.chat(messages, maxTokens, { signal: controller.signal }); }
  catch (error: unknown) {
    if (timedOut && !signal.aborted) throw new PrivateModelCallTimeoutError();
    throw error;
  } finally { clearTimeout(timer); signal.removeEventListener("abort", abort); }
}
