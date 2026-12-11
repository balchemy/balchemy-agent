/** 0.13.0 (D-20261205-01 (2)): the per-agent research pacer, modelled on PrivateAssessmentPacer (private-assessment.ts). Balchemy
 * accepts one research call per agent in flight and one per 5 s, counted from its claim (local-agent-research.service.ts), and a per-user
 * research budget that answers `quota_blocked` with a retry time. Unpaced calls were refused 429 and dropped the signal.
 *
 * - Each agent's research calls run one at a time, the next at least PRIVATE_RESEARCH_SPACING_MS after the previous one ended.
 * - A 429 with a retry time holds that agent's next call until then; a call this runner timed out holds it PRIVATE_RESEARCH_TIMEOUT_BACKOFF_MS
 *   (Balchemy keeps the claim of a timed-out call).
 * - A `quota_blocked` answer (the user's research budget, one per daemon) blocks launchpad signals until its retry time (at most 1 hour,
 *   then one signal goes through as a probe): such a signal is
 *   refused at once, before any network call, and counted. Chat, DCA and position reviews only get the spacing, so a signal flood never
 *   delays them behind a budget wait. A later usable answer clears the block.
 * - Every wait is bounded by the caller's `maxWaitMs` (a signal: what is left of its age budget); a wait that would run past it sends
 *   nothing and fails at once. The caller's abort signal cancels a wait.
 * Read-only timing only: it never sends, retries or changes a request, and nothing here is stored. Its status is the cockpit's (the
 * `engine_status` reply), in memory only. */
import { setTimeout as delay } from "node:timers/promises";
import { PrivateResearchError, type PrivateResearchReceipt } from "./private-research.js";

export const PRIVATE_RESEARCH_SPACING_MS = 5_250;
export const PRIVATE_RESEARCH_TIMEOUT_BACKOFF_MS = 75_000;
/** The wait bound of a caller that names none (chat, DCA, a position review). */
export const PRIVATE_RESEARCH_DEFAULT_WAIT_MS = 30_000;
/** A `quota_blocked` answer without a retry time blocks signals this long. */
export const PRIVATE_RESEARCH_QUOTA_DEFAULT_MS = 60_000;
/** Broad review 3: the longest a `quota_blocked` retry time blocks signals (1 hour), so one answer with a huge value cannot hold launchpad
 * research until a restart; once it ends, the next signal goes through as a probe and a new answer sets the block again. */
export const PRIVATE_RESEARCH_QUOTA_MAX_MS = 3_600_000;

/** How one call may be paced: `maxWaitMs` bounds the wait; `launchpadSignal` makes the user's research budget block apply. */
export interface PrivateResearchPacing { readonly maxWaitMs?: number; readonly launchpadSignal?: boolean }
/** In-memory status: `budget_blocked` while Balchemy's research budget blocks signals (`until`), with the signals skipped since `since`. */
export interface PrivateResearchPacerStatus {
  readonly state: "ready" | "budget_blocked"; readonly until: number | null; readonly skipped: number; readonly since: number | null;
}

export class PrivateResearchPacer {
  readonly #tails = new Map<string, Promise<void>>();
  readonly #lastEnded = new Map<string, number>();
  readonly #notBefore = new Map<string, number>();
  readonly #now: () => number;
  readonly #spacingMs: number;
  #quotaUntil = 0;
  #skipped = 0;
  #since: number | null = null;
  constructor(options: { now?: () => number; spacingMs?: number } = {}) {
    this.#now = options.now ?? Date.now;
    this.#spacingMs = options.spacingMs ?? PRIVATE_RESEARCH_SPACING_MS;
  }

  status(): PrivateResearchPacerStatus {
    const now = this.#now();
    return now < this.#quotaUntil ? Object.freeze({ state: "budget_blocked", until: this.#quotaUntil, skipped: this.#skipped, since: this.#since })
      : Object.freeze({ state: "ready", until: null, skipped: 0, since: null });
  }

  /** Runs `task` once it is this agent's turn and every hold has passed; refuses at once when it cannot start within the bound. */
  async run(agentId: string, signal: AbortSignal | undefined, pacing: PrivateResearchPacing | undefined,
    task: () => Promise<PrivateResearchReceipt>): Promise<PrivateResearchReceipt> {
    const maxWaitMs = Math.max(0, pacing?.maxWaitMs ?? PRIVATE_RESEARCH_DEFAULT_WAIT_MS);
    const launchpadSignal = pacing?.launchpadSignal === true;
    const budgetBlocked = (): boolean => {
      if (!launchpadSignal || this.#now() >= this.#quotaUntil) return false;
      this.#skipped += 1; this.#since ??= this.#now();
      return true;
    };
    if (signal?.aborted) throw new PrivateResearchError("cancelled");
    if (budgetBlocked()) throw new PrivateResearchError("research_unavailable", { blocker: "research_budget" });
    const deadline = this.#now() + maxWaitMs;
    const previous = this.#tails.get(agentId) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => mine);
    this.#tails.set(agentId, tail);
    let started = false;
    try {
      await turn(previous, signal, maxWaitMs);
      if (budgetBlocked()) throw new PrivateResearchError("research_unavailable", { blocker: "research_budget" });
      const ready = Math.max((this.#lastEnded.get(agentId) ?? -Infinity) + this.#spacingMs, this.#notBefore.get(agentId) ?? -Infinity);
      const wait = ready - this.#now();
      if (wait > 0) {
        if (this.#now() + wait > deadline) throw new PrivateResearchError("research_unavailable", { blocker: "pacing" });
        await delay(Math.ceil(wait), undefined, signal ? { signal } : undefined);
      }
      if (signal?.aborted) throw new PrivateResearchError("cancelled");
      started = true;
      let receipt: PrivateResearchReceipt;
      try { receipt = await task(); }
      catch (error: unknown) {
        if (error instanceof PrivateResearchError) {
          const hold = error.retryAfterMs ?? (error.timedOut ? PRIVATE_RESEARCH_TIMEOUT_BACKOFF_MS : undefined);
          if (hold !== undefined) this.#notBefore.set(agentId, this.#now() + hold);
        }
        throw error;
      }
      this.#note(receipt);
      return receipt;
    } catch (error: unknown) {
      if (error instanceof PrivateResearchError) throw error;
      // An aborted wait: nothing was sent.
      throw new PrivateResearchError(signal?.aborted ? "cancelled" : "research_unavailable", started ? {} : { blocker: "pacing" });
    } finally {
      if (started) this.#lastEnded.set(agentId, this.#now());
      release();
      void tail.then(() => { if (this.#tails.get(agentId) === tail) this.#tails.delete(agentId); });
    }
  }

  /** A `quota_blocked` answer blocks signals until its retry time; any other answer that went through clears the block. */
  #note(receipt: PrivateResearchReceipt): void {
    const result = receipt.response.result;
    if (!result.ok && result.status === "quota_blocked") {
      const seconds = result.error.details?.retryAfterSeconds;
      const until = this.#now() + (typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
        ? Math.min(seconds * 1000, PRIVATE_RESEARCH_QUOTA_MAX_MS) : PRIVATE_RESEARCH_QUOTA_DEFAULT_MS);
      if (until > this.#quotaUntil) this.#quotaUntil = until;
      this.#since ??= this.#now();
      return;
    }
    if (result.ok) { this.#quotaUntil = 0; this.#skipped = 0; this.#since = null; }
  }
}

/** Resolves when the previous call of the agent ended; rejects on the caller's abort or after maxWaitMs. */
function turn(previous: Promise<void>, signal: AbortSignal | undefined, maxWaitMs: number): Promise<void> {
  if (signal?.aborted) return Promise.reject(new PrivateResearchError("cancelled"));
  return new Promise<void>((resolve, reject) => {
    const settle = (error?: PrivateResearchError): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancelled);
      if (error) reject(error); else resolve();
    };
    const cancelled = (): void => settle(new PrivateResearchError("cancelled"));
    signal?.addEventListener("abort", cancelled, { once: true });
    const timer = setTimeout(() => settle(new PrivateResearchError("research_unavailable", { blocker: "pacing" })), maxWaitMs);
    timer.unref();
    void previous.then(() => settle());
  });
}
