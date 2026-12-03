/**
 * OBS1 T4: the CLI telemetry sender (PLAN-OBS1 section 3 and T4). It ships switched off (PRIVATE_CLI_TELEMETRY_ENABLED = false):
 * with the switch off `createTelemetrySender` returns an inert object that owns no timer, reads no file, writes no file and makes no
 * network call.
 *
 * Rules once on:
 * - Fire and forget. `record*` only appends to a bounded in-memory queue (200 events, the oldest drop first; the same code, class
 *   and top frame within 10 minutes merge into one event with a count). Nothing on a decision, signing, entry or exit path ever
 *   awaits this module or the network.
 * - Nothing is sent until the notice marker for this CLI version exists (telemetry-state.ts); a flush without it sends nothing.
 * - A flush runs every 60 seconds and once at the end (`finish`, after state and journal are persisted, deferred to the next turn
 *   of the event loop and never awaited, so it cannot lengthen a shutdown). The final attempt of the default transport goes out only
 *   over a connection an earlier send of this process left open (an idle keep-alive socket is unref'd): it never resolves a name or
 *   connects, because a pending lookup or connect would keep the process alive. A failed or slow request is dropped silently.
 *   Consequence, by design: a process that never sent before (a one-shot command) delivers nothing at its end. The last error of such
 *   a command is persisted locally instead (`persistError`) and goes out at the next daemon or cockpit start; its `cli_command` and
 *   the daemon's `stop` event are best effort only.
 * - The same code, class and top frame within 10 minutes are one event with a count, across flushes too: a repeat after the first
 *   was sent is held (counted) and goes out as one event when the window ends.
 * - `runner_rpc_summary` carries per-interval deltas (the runner's own counters are cumulative): `diffRunnerRpcSummary` turns two
 *   snapshots into the increase since the previous sample (T2 decision 3).
 * - The body is exactly what the SDK contract builds: closed fields only, at most 50 events and 8 KiB.
 */
import { DEFAULT_WEB_ORIGIN } from "../web-origin.js";
import * as http from "node:http";
import * as https from "node:https";
import { createRequire } from "node:module";
import {
  RUNNER_TELEMETRY_ROUTE,
  buildRunnerTelemetryBatch,
  diffRunnerRpcSummary,
  parseRunnerTelemetryEvent,
  runnerTelemetryCliErrorEvent,
  runnerTelemetryCommandEvent,
  runnerTelemetryEnvironment,
  runnerTelemetryErrorEvent,
  runnerTelemetryLifecycleEvent,
  runnerTelemetryRpcSummaryEvent,
  type RunnerTelemetryCliError,
  type RunnerTelemetryCommandOutcome,
  type RunnerTelemetryErrorCode,
  type RunnerTelemetryEvent,
  type RunnerTelemetryLifecycleKind,
  type RunnerTelemetryRpcCounters,
} from "@balchemyai/agent-sdk";
import { PACKAGE_VERSION } from "../package-version.js";
import { claimCrashRecord, noticeMarkerCurrent, readCrashRecord, recoverStaleCrashClaims, telemetryActive, writeCrashRecord, type CrashClaim, type TelemetrySeams } from "./telemetry-state.js";

export const TELEMETRY_QUEUE_MAX = 200;
export const TELEMETRY_MERGE_WINDOW_MS = 10 * 60_000;
export const TELEMETRY_INTERVAL_MS = 60_000;
export const TELEMETRY_REQUEST_TIMEOUT_MS = 5_000;
const TELEMETRY_RECENT_MAX = 100;

/**
 * The one origin rule of the CLI (the same as `origin()` in runner/pairing-workflow.ts): https, or http only for localhost,
 * 127.0.0.1 and [::1]; no credentials, path, query or fragment. Anything else is undefined and nothing is sent. It applies to every
 * origin the sender can use: the environment's BALCHEMY_WEB_ORIGIN, the default, and the paired lease's own frontendOrigin.
 */
export function telemetryOrigin(input: unknown): string | undefined {
  if (typeof input !== "string" || input === "") return undefined;
  try {
    const value = new URL(input);
    if (value.username || value.password || value.hash || value.search || value.pathname !== "/") return undefined;
    if (value.protocol !== "https:" && !(value.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(value.hostname))) return undefined;
    return value.origin;
  } catch { return undefined; }
}

/** A definitive answer ends the crash record's life: success, or a 4xx other than 429 (the server will never take this record).
 * A network failure, a 5xx and a 429 keep it for the next start. */
export function isDefinitiveTelemetryAnswer(status: number): boolean {
  return (status >= 200 && status < 300) || (status >= 400 && status < 500 && status !== 429);
}

/** One POST: the final status code, or a rejection (network error, abort). `final`: the last attempt of a process; the default
 * implementation then sends only over an already open connection and never keeps the process alive. */
export interface TelemetryRequest { readonly url: string; readonly body: string; readonly signal: AbortSignal; readonly final: boolean }
export type TelemetryTransport = (request: TelemetryRequest) => Promise<number>;
/** Runs `run` every `ms` until the returned canceller is called. A spec passes a manual one. */
export type TelemetrySchedule = (run: () => void, ms: number) => () => void;

export interface TelemetrySenderOptions extends TelemetrySeams {
  /** The web origin (default `BALCHEMY_WEB_ORIGIN`, then https://balchemy.ai: the origin the CLI's API traffic already uses). */
  readonly origin?: string;
  /** The daemon: the origin of the runner's own paired lease. When set it is the only source (no environment, no default): a flush
   * with no known origin sends nothing, so a staging or isolated run never reaches another tenant's intake. */
  readonly resolveOrigin?: () => string | undefined;
  readonly transport?: TelemetryTransport;
  readonly now?: () => number;
  readonly schedule?: TelemetrySchedule;
  readonly intervalMs?: number;
  readonly timeoutMs?: number;
  readonly sdkVersion?: string;
  readonly nodeVersion?: string;
  readonly platform?: string;
  readonly arch?: string;
  /** The runner's cumulative counters (daemon only); undefined when it cannot read them. */
  readonly rpcCounters?: () => RunnerTelemetryRpcCounters | undefined;
}

export interface TelemetrySender {
  /** False for the inert sender (switch off). */
  readonly active: boolean;
  /** Queues one error (never its message text). `code` overrides the error's own code. Synchronous, no I/O. */
  recordError(error: unknown, code?: RunnerTelemetryErrorCode): void;
  recordLifecycle(kind: RunnerTelemetryLifecycleKind): void;
  recordCommand(command: string, outcome: RunnerTelemetryCommandOutcome, durationMs: number): void;
  /** Persists the closed-set record of this error (one synchronous local write) unless an earlier record is still pending, for the next
   * start to send. For a one-shot process that cannot deliver anything itself. Never throws. */
  persistError(error: unknown): void;
  /** Starts the interval and queues the record left by an earlier run (a synchronous read of one small file). */
  start(): void;
  /** Stops the interval. Sends nothing. */
  stop(): void;
  /** Samples the counters and sends what is queued, once (the interval does this). Never rejects. */
  flush(): Promise<void>;
  /** The last attempt: stops the interval and sends on the next turn of the event loop, over an open connection only (see the header).
   * Never awaited, never throws. */
  finish(): void;
}

const INERT: TelemetrySender = Object.freeze({
  active: false,
  recordError: () => undefined, recordLifecycle: () => undefined, recordCommand: () => undefined, persistError: () => undefined,
  start: () => undefined, stop: () => undefined, flush: () => Promise.resolve(), finish: () => undefined,
});

/** The SDK version the CLI package depends on (the two ship in lockstep). `other` when it cannot be read. */
function sdkVersionFromManifest(): string {
  try {
    const manifest = createRequire(import.meta.url)("../../package.json") as { dependencies?: Record<string, unknown> };
    const range = manifest.dependencies?.["@balchemyai/agent-sdk"];
    return typeof range === "string" ? /\d+\.\d+\.\d+/.exec(range)?.[0] ?? "other" : "other";
  } catch { return "other"; }
}

/** The default transport: node:http(s) over one keep-alive agent per origin. Idle sockets are unref'd by the agent and a busy one is
 * unref'd here, so an open connection never holds the process. A `final` request is refused before it touches the network unless an
 * idle connection is already open: a pending name lookup or connect is an active request that no unref can release. */
export function createDefaultTelemetryTransport(): TelemetryTransport {
  let agent: http.Agent | https.Agent | undefined;
  let agentOrigin: string | undefined;
  return ({ url, body, signal, final }) => new Promise<number>((resolve, reject) => {
    const target = new URL(url);
    if (target.protocol !== "https:" && target.protocol !== "http:") { reject(new Error("unsupported protocol")); return; }
    const secure = target.protocol === "https:";
    if (!agent || agentOrigin !== target.origin) {
      agent?.destroy();
      agent = secure ? new https.Agent({ keepAlive: true, maxSockets: 1 }) : new http.Agent({ keepAlive: true, maxSockets: 1 });
      agentOrigin = target.origin;
    }
    if (final && !Object.values(agent.freeSockets).some((sockets) => sockets?.some((socket) => !socket.destroyed) === true)) {
      reject(new Error("no open connection for the final send")); return;
    }
    const request = (secure ? https : http).request(target, { method: "POST", agent, signal,
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, (response) => {
      const status = response.statusCode ?? 0;
      response.on("error", reject);
      // Settled when the body is read, so the socket is back in the agent's idle pool when the caller continues.
      response.on("end", () => { resolve(status); });
      response.on("close", () => { resolve(status); });
      response.resume();
    });
    request.on("socket", (socket) => { socket.unref(); });
    request.on("error", reject);
    request.end(body);
  });
}
const defaultSchedule: TelemetrySchedule = (run, ms) => {
  const timer = setInterval(run, ms);
  timer.unref();
  return () => { clearInterval(timer); };
};

interface QueueEntry { event: RunnerTelemetryEvent; readonly key: string | undefined; crash: boolean }
/** One error key seen in the last merge window, kept apart from the queue (a flush empties the queue, not the window). */
interface RecentError { readonly template: RunnerTelemetryCliError; firstAt: number; entry: QueueEntry | undefined; held: number; heldCrash: boolean }

export function createTelemetrySender(options: TelemetrySenderOptions = {}): TelemetrySender {
  if (!telemetryActive(options)) return INERT;
  const now = options.now ?? Date.now;
  const transport = options.transport ?? createDefaultTelemetryTransport();
  const schedule = options.schedule ?? defaultSchedule;
  /** The origin to send to now, or undefined (nothing is sent). */
  const currentOrigin = (): string | undefined => {
    try {
      return telemetryOrigin(options.resolveOrigin ? options.resolveOrigin() : (options.origin ?? process.env.BALCHEMY_WEB_ORIGIN ?? DEFAULT_WEB_ORIGIN));
    } catch { return undefined; }
  };
  const environment = runnerTelemetryEnvironment({ cliVersion: options.cliVersion ?? PACKAGE_VERSION, sdkVersion: options.sdkVersion ?? sdkVersionFromManifest(),
    nodeVersion: options.nodeVersion ?? process.versions.node, platform: options.platform ?? process.platform, arch: options.arch ?? process.arch });
  let queue: QueueEntry[] = [];
  let cancel: (() => void) | undefined;
  let stopped = false;
  let inFlight = false;
  let previousCounters: RunnerTelemetryRpcCounters | null = null;

  const recent = new Map<string, RecentError>();

  const push = (event: RunnerTelemetryEvent | null, extra: { key?: string; crash?: boolean } = {}): QueueEntry | undefined => {
    // Every queued event is the validated, frozen copy, so a flush never meets an invalid one.
    const valid = event === null ? null : parseRunnerTelemetryEvent(event);
    if (valid === null) return undefined;
    if (queue.length >= TELEMETRY_QUEUE_MAX) queue = queue.slice(queue.length - TELEMETRY_QUEUE_MAX + 1);
    const entry: QueueEntry = { event: valid, key: extra.key, crash: extra.crash === true };
    queue.push(entry);
    return entry;
  };
  const errorKey = (event: RunnerTelemetryCliError): string => `${event.code}|${event.errorClass}|${event.frames[0] ?? ""}`;
  const errorWithCount = (template: RunnerTelemetryCliError, count: number, at: number): RunnerTelemetryCliError | null => {
    const event = runnerTelemetryCliErrorEvent({ nowMs: at, code: template.code, errorClass: template.errorClass, frames: template.frames, count });
    const valid = event === null ? null : parseRunnerTelemetryEvent(event);
    return valid !== null && valid.type === "cli_error" ? valid : null;
  };
  /** Starts a merge window for `key` with this event (plus anything held from the window that just ended). */
  const openWindow = (key: string, template: RunnerTelemetryCliError, count: number, crash: boolean, at: number): void => {
    const event = errorWithCount(template, count, at);
    const entry = event ? push(event, { key, crash }) : undefined;
    recent.delete(key);
    if (!entry) return;
    if (recent.size >= TELEMETRY_RECENT_MAX) { const oldest = recent.keys().next(); if (!oldest.done) recent.delete(oldest.value); }
    recent.set(key, { template, firstAt: at, entry, held: 0, heldCrash: false });
  };
  const pushError = (event: RunnerTelemetryCliError | null, crash: boolean): void => {
    if (event === null) return;
    const key = errorKey(event);
    const at = now();
    const known = recent.get(key);
    if (!known || at - known.firstAt >= TELEMETRY_MERGE_WINDOW_MS) {
      openWindow(key, event, event.count + (known?.held ?? 0), crash || known?.heldCrash === true, at);
      return;
    }
    // Inside the window: one event with a count. Still queued, it grows; already sent, the repeat is held until the window ends.
    const queued = known.entry;
    if (queued && queued.event.type === "cli_error" && queue.includes(queued)) {
      const merged = errorWithCount(queued.event, queued.event.count + event.count, at);
      if (merged) queued.event = merged;
      queued.crash = queued.crash || crash;
    } else {
      known.held += event.count;
      known.heldCrash = known.heldCrash || crash;
    }
  };
  /** Held repeats whose window ended become one event with their count; windows with nothing held are forgotten. */
  const releaseHeld = (): void => {
    const at = now();
    for (const [key, record] of recent) {
      if (at - record.firstAt < TELEMETRY_MERGE_WINDOW_MS) continue;
      if (record.held === 0) { recent.delete(key); continue; }
      openWindow(key, record.template, record.held, record.heldCrash, at);
    }
  };
  const sampleCounters = (): void => {
    let next: RunnerTelemetryRpcCounters | undefined;
    try { next = options.rpcCounters?.(); } catch { next = undefined; }
    if (!next) return;
    const delta = diffRunnerRpcSummary(previousCounters, next);
    previousCounters = next;
    const nonZero = delta.executionSignCurveUnknown > 0 || delta.dcaSignCurveUnknown > 0
      || Object.values(delta.witnessRateLimited).some((count) => count > 0) || Object.values(delta.witnessBudgetOnly).some((count) => count > 0);
    if (!nonZero) return;
    push(runnerTelemetryRpcSummaryEvent({ nowMs: now(), witness: { rateLimited: delta.witnessRateLimited, budgetOnly: delta.witnessBudgetOnly },
      executionSignCurveUnknown: delta.executionSignCurveUnknown, dcaSignCurveUnknown: delta.dcaSignCurveUnknown }));
  };

  /** Takes the pending crash record for this send, once per run. When another process already took it (the CLI and the daemon both
   * read it at their start), the queued copy is dropped: that process sends it. */
  const claimQueuedCrash = (): CrashClaim | undefined => {
    if (!queue.some((entry) => entry.crash)) return undefined;
    const claim = claimCrashRecord(options);
    if (!claim) queue = queue.filter((entry) => !entry.crash);
    return claim;
  };
  const run = async (final: boolean): Promise<void> => {
    if (inFlight) return;
    inFlight = true;
    let claim: CrashClaim | undefined;
    try {
      releaseHeld();
      sampleCounters();
      if (queue.length === 0) return;
      // Nothing leaves before the notice was shown for this CLI version.
      if (!noticeMarkerCurrent(options)) return;
      const origin = currentOrigin();
      if (origin === undefined) return;
      claim = claimQueuedCrash();
      if (queue.length === 0) return;
      const entries = queue;
      const built = buildRunnerTelemetryBatch(environment, entries.map((entry) => entry.event));
      if (built.batch === null || built.body === null) { queue = []; return; }
      const taken = built.batch.events.length + built.dropped;
      queue = entries.slice(taken);
      const sent = entries.slice(0, taken);
      if (!sent.some((entry) => entry.crash)) { claim?.restore(); claim = undefined; }
      const controller = new AbortController();
      const timer = setTimeout(() => { controller.abort(); }, options.timeoutMs ?? TELEMETRY_REQUEST_TIMEOUT_MS);
      timer.unref();
      try {
        const status = await transport({ url: `${origin}/api${RUNNER_TELEMETRY_ROUTE}`, body: built.body, signal: controller.signal, final });
        if (claim && isDefinitiveTelemetryAnswer(status)) { claim.consume(); claim = undefined; }
      } catch { /* A failed request is dropped silently: telemetry never retries into the runner's way. */ }
      finally { clearTimeout(timer); }
    } catch { /* Never reaches a caller. */ }
    finally {
      // Whatever was not answered definitively goes back: the record is kept for the next start.
      try { claim?.restore(); } catch { /* Best effort. */ }
      inFlight = false;
    }
  };

  const flush = (): Promise<void> => run(false);

  const stop = (): void => {
    stopped = true;
    try { cancel?.(); } catch { /* Already stopped. */ }
    cancel = undefined;
  };

  return {
    active: true,
    recordError(error, code) {
      try { pushError(runnerTelemetryErrorEvent(error, { nowMs: now(), ...(code ? { code } : {}) }), false); } catch { /* Telemetry never throws. */ }
    },
    recordLifecycle(kind) {
      try { push(runnerTelemetryLifecycleEvent({ nowMs: now(), kind })); } catch { /* Telemetry never throws. */ }
    },
    recordCommand(command, outcome, durationMs) {
      try { push(runnerTelemetryCommandEvent({ nowMs: now(), command, outcome, durationMs })); } catch { /* Telemetry never throws. */ }
    },
    persistError(error) {
      try {
        const event = runnerTelemetryErrorEvent(error, { nowMs: now() });
        if (event) writeCrashRecord(event, options, { keepExisting: true });
      } catch { /* Telemetry never throws. */ }
    },
    start() {
      if (stopped || cancel) return;
      try {
        recoverStaleCrashClaims(options);
        const crash = readCrashRecord(options);
        if (crash) pushError(crash, true);
        cancel = schedule(() => { void run(false); }, options.intervalMs ?? TELEMETRY_INTERVAL_MS);
      } catch { /* No interval means no sending; nothing else is affected. */ }
    },
    stop,
    flush,
    finish() {
      stop();
      // The next turn of the event loop: by then the caller's state and journal writes are done. Not awaited, never extends a shutdown.
      try { setImmediate(() => { void run(true); }); } catch { /* Best effort. */ }
    },
  };
}
