/**
 * OBS1 T4: how the CLI entry point (index.ts) uses the telemetry, in one small function that takes the seams.
 *
 * This module imports only the switch (telemetry-switch.ts: no SDK, no `node:http`/`node:https`, no file system) and types. The
 * sender, the notice and the crash record are loaded by a dynamic `import()` and only when the switch is on, so `--version`,
 * `--help`, `doctor` and every other start with the switch off (the shipped state) load nothing new, read and write nothing and
 * register nothing.
 *
 * `readOnly` marks a path that promises not to change files (`--dry-run`, `doctor`, `runner status`, the bare overview, help and
 * version): it gets the inert hooks even with the switch on, so it shows no notice, writes no notice marker, claims or writes no
 * record and registers no crash monitor.
 */
import { telemetryActive, type TelemetrySeams } from "./telemetry-switch.js";
import type { CrashMonitorTarget } from "./crash-record.js";
import type { TelemetrySenderOptions } from "./telemetry-sender.js";

export interface CliTelemetryOptions extends TelemetrySeams, Omit<TelemetrySenderOptions, "resolveOrigin" | "rpcCounters"> {
  /** A path that promises not to change files: inert even with the switch on. */
  readonly readOnly?: boolean;
  /** Where the stderr notice goes (default `process.stderr`). */
  readonly stderr?: (text: string) => void;
  /** What the crash monitor listens on (default `process`; a spec passes an EventEmitter). */
  readonly target?: CrashMonitorTarget;
}

export interface CliTelemetry {
  /** False for the inert hooks (switch off, or a read-only path). */
  readonly active: boolean;
  /** The notice on stderr (non-interactive paths, once per CLI version; stdout is never touched). */
  stderrNotice(): Promise<void>;
  /** The notice on the cockpit's own screen (`write` is the cockpit's writer), once per CLI version. */
  cockpitNotice(write: (text: string) => Promise<void>): Promise<void>;
  /** Starts the sender: its interval and the record an earlier run left. */
  begin(): void;
  /** The command ran to its end: queue its event and make the final, best-effort send. Only the real cockpit path (`cockpit`) is
   * labelled "cockpit"; any other path is labelled with its own command key, and an unknown or empty one becomes "other". */
  completed(input: { readonly cockpit: boolean; readonly cmd: string; readonly outcome: "ok" | "error"; readonly durationMs: number }): void;
  /** The command failed: keep the closed-set record of this error for the next daemon or cockpit start (never throws). */
  failed(error: unknown): void;
}

const INERT: CliTelemetry = Object.freeze({
  active: false,
  stderrNotice: () => Promise.resolve(),
  cockpitNotice: () => Promise.resolve(),
  begin: () => undefined,
  completed: () => undefined,
  failed: () => undefined,
});

/** Paths that promise not to change files, so they carry no telemetry at all (see the header). `cmd` is the command key as typed;
 * `cockpit` is the real cockpit path (a bare `balchemy` in a terminal), which is the only bare-command path that is not read only. */
export function isReadOnlyTelemetryPath(input: { readonly cmd: string; readonly cockpit: boolean; readonly dryRun: boolean; readonly help: boolean; readonly version: boolean }): boolean {
  return input.dryRun || input.help || input.version || (input.cmd === "" && !input.cockpit) || input.cmd === "help" || input.cmd === "version"
    || input.cmd === "doctor" || input.cmd === "runner status";
}

/** Builds the hooks. With the switch off (or `readOnly`) this returns the inert hooks without importing anything. */
export async function createCliTelemetry(options: CliTelemetryOptions = {}): Promise<CliTelemetry> {
  if (options.readOnly === true || !telemetryActive(options)) return INERT;
  const [{ createTelemetrySender }, { installCrashRecord }, { showStderrTelemetryNotice, showTelemetryNotice }] = await Promise.all([
    import("./telemetry-sender.js"), import("./crash-record.js"), import("./telemetry-notice.js"),
  ]);
  const sender = createTelemetrySender(options);
  installCrashRecord(options); // Observes only; it stays for the life of the process.
  let began = false;
  return {
    active: true,
    async stderrNotice() { await showStderrTelemetryNotice(options); },
    async cockpitNotice(write) { await showTelemetryNotice({ ...options, write }); },
    begin() { began = true; sender.start(); },
    completed({ cockpit, cmd, outcome, durationMs }) {
      if (!began) return;
      sender.recordCommand(cockpit ? "cockpit" : cmd, outcome, durationMs);
      sender.finish();
    },
    failed(error) { sender.persistError(error); },
  };
}
