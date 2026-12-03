/**
 * OBS1 T4: the crash record (PLAN-OBS1 section 3). `uncaughtExceptionMonitor` only observes: Node still runs its default crash
 * behaviour (the error is printed and the process exits non-zero), nothing is swallowed and no `uncaughtException` listener is added
 * (a listener would change that default). The handler writes the closed-set fields to the local state file synchronously and makes
 * no network call; the sender picks the record up at the next start.
 *
 * With the switch off no listener is registered and no file is written.
 */
import { runnerTelemetryErrorEvent } from "@balchemyai/agent-sdk";
import { telemetryActive, writeCrashRecord, type TelemetrySeams } from "./telemetry-state.js";

/** The slice of `process` this needs (a spec passes an EventEmitter). */
export interface CrashMonitorTarget {
  on(event: "uncaughtExceptionMonitor", listener: (error: unknown, origin: string) => void): unknown;
  off(event: "uncaughtExceptionMonitor", listener: (error: unknown, origin: string) => void): unknown;
}
export interface CrashRecordOptions extends TelemetrySeams {
  readonly now?: () => number;
  readonly target?: CrashMonitorTarget;
}

/** Registers the monitor; returns its disposer, or undefined when the switch is off (nothing registered). */
export function installCrashRecord(options: CrashRecordOptions = {}): (() => void) | undefined {
  if (!telemetryActive(options)) return undefined;
  const target: CrashMonitorTarget = options.target ?? process;
  const now = options.now ?? Date.now;
  const monitor = (error: unknown, origin: string): void => {
    try {
      const event = runnerTelemetryErrorEvent(error, { nowMs: now(), code: origin === "unhandledRejection" ? "unhandled_rejection" : "uncaught_exception" });
      if (event) writeCrashRecord(event, options);
    } catch { /* A failing record must never change how the process ends. */ }
  };
  target.on("uncaughtExceptionMonitor", monitor);
  return () => { target.off("uncaughtExceptionMonitor", monitor); };
}
