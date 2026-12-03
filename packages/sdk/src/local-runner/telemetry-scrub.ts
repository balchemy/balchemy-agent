import { isRunnerTelemetryFrame, runnerTelemetryCliErrorEvent, runnerTelemetryErrorClassOf, runnerTelemetryErrorCodeOf,
  RUNNER_TELEMETRY_MAX_FRAMES, type RunnerTelemetryCliError, type RunnerTelemetryErrorClass,
  type RunnerTelemetryErrorCode } from "./telemetry-contract";

/**
 * OBS1 T2 (PLAN-OBS1 §3, T2): turns a thrown value into the closed `cli_error` parts. The message text is never taken: it is read
 * only to find where the stack header ends, and every header line is discarded. Function names are never taken either; a frame is
 * the location of an `at` line inside one of our own packages, cut to `<package>/dist/<path>:<line>`. Everything else is dropped:
 * Node internals, other packages, eval frames, home and absolute directories, query strings and secret-shaped runs.
 */

/** Anchors in a normalised location (forward slashes, leading `/`), mapped to the canonical sent prefix. The installed CLI package
 * is named `balchemy`; a source checkout keeps the directory names. pnpm nesting resolves to the last anchor in the path. */
const FRAME_ANCHORS: ReadonlyArray<readonly [string, string]> = [
  ["/node_modules/balchemy/dist/", "create-balchemy-agent/dist/"],
  ["/create-balchemy-agent/dist/", "create-balchemy-agent/dist/"],
  ["/node_modules/@balchemyai/agent-sdk/dist/", "@balchemyai/agent-sdk/dist/"],
  ["/balchemy-agent-sdk/dist/", "@balchemyai/agent-sdk/dist/"],
  ["/node_modules/@balchemyai/agent-rules/dist/", "@balchemyai/agent-rules/dist/"],
  ["/packages/agent-rules/dist/", "@balchemyai/agent-rules/dist/"],
];
const MAX_STACK_CHARS = 16_384;
const MAX_STACK_LINES = 64;
const MAX_LOCATION_CHARS = 1_024;
const LOCATION_END = /:([0-9]{1,7}):[0-9]{1,7}\)?$/;

/** Reads one string property without trusting the value (a getter or proxy that throws yields undefined). */
function readString(value: unknown, key: "name" | "message" | "stack" | "code"): string | undefined {
  if ((typeof value !== "object" && typeof value !== "function") || value === null) return undefined;
  try {
    const read: unknown = Reflect.get(value, key);
    return typeof read === "string" ? read : undefined;
  } catch {
    return undefined;
  }
}

/** `error.name` by exact membership of the closed class list, else `other` (a thrown non-object is `other`). */
export function runnerTelemetryErrorClass(error: unknown): RunnerTelemetryErrorClass {
  return runnerTelemetryErrorClassOf(readString(error, "name"));
}
/** `error.code` by exact membership of the closed code list after lower-casing, else `other`. */
export function runnerTelemetryErrorCode(error: unknown): RunnerTelemetryErrorCode {
  return runnerTelemetryErrorCodeOf(readString(error, "code"));
}

/**
 * One V8 `at` line to a sent frame, or null. Only the location is used: `at fn (loc)`, `at async fn (loc)`, `at new X (loc)` or
 * `at loc`, where loc ends `:<line>:<column>` (a `file://` URL, a POSIX or a Windows path).
 */
export function runnerTelemetryFrame(line: string): string | null {
  if (typeof line !== "string") return null;
  const text = line.trim();
  if (!text.startsWith("at ") || text.length > MAX_LOCATION_CHARS || text.includes("eval at ")) return null;
  const end = LOCATION_END.exec(text);
  if (!end) return null;
  const body = text.slice(3, end.index);
  const open = body.lastIndexOf("(");
  const location = (text.endsWith(")") && open >= 0 ? body.slice(open + 1) : body).replace(/\\/g, "/");
  const normalised = `/${location}`;
  let best: { at: number; anchor: string; prefix: string } | null = null;
  for (const [anchor, prefix] of FRAME_ANCHORS) {
    const at = normalised.lastIndexOf(anchor);
    if (at >= 0 && (best === null || at > best.at)) best = { at, anchor, prefix };
  }
  if (best === null) return null;
  const frame = `${best.prefix}${normalised.slice(best.at + best.anchor.length)}:${Number(end[1])}`;
  return isRunnerTelemetryFrame(frame) ? frame : null;
}

/**
 * The sent frames of a thrown value: at most 8, in stack order, only our own packages. The stack header (the name line and every
 * line of the message) is skipped by its line count, and only when the header really ends with the current message; otherwise
 * (a changed message or a custom stack) no frame is sent.
 */
export function runnerTelemetryFrames(error: unknown): readonly string[] {
  const stack = readString(error, "stack");
  if (stack === undefined || stack.length === 0 || stack.length > MAX_STACK_CHARS) return Object.freeze([]);
  const name = readString(error, "name") ?? "";
  const message = readString(error, "message") ?? "";
  if (/[\r\n]/.test(name)) return Object.freeze([]);
  const lines = stack.replace(/\r\n?/g, "\n").split("\n");
  const headerLines = message.replace(/\r\n?/g, "\n").split("\n").length;
  if (lines.length <= headerLines) return Object.freeze([]);
  const header = lines.slice(0, headerLines).join("\n");
  if (message.length > 0 && !header.endsWith(message.replace(/\r\n?/g, "\n"))) return Object.freeze([]);
  const frames: string[] = [];
  for (const line of lines.slice(headerLines, headerLines + MAX_STACK_LINES)) {
    const frame = runnerTelemetryFrame(line);
    if (frame !== null) frames.push(frame);
    if (frames.length === RUNNER_TELEMETRY_MAX_FRAMES) break;
  }
  return Object.freeze(frames);
}

/**
 * A `cli_error` event of a thrown value. `code` overrides the error's own code (for example `uncaught_exception` from the crash
 * monitor); `count` is the client-merged occurrence count. Null only when `nowMs` is outside the accepted window.
 */
export function runnerTelemetryErrorEvent(error: unknown, options: { readonly nowMs: number; readonly code?: RunnerTelemetryErrorCode;
  readonly count?: number }): RunnerTelemetryCliError | null {
  return runnerTelemetryCliErrorEvent({ nowMs: options.nowMs, code: options.code ?? runnerTelemetryErrorCode(error),
    errorClass: runnerTelemetryErrorClass(error), frames: runnerTelemetryFrames(error), count: options.count });
}
