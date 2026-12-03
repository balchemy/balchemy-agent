/** Cockpit UX T13 R1 (owner decision S6 A; review F-02 of 27 Nov 2026): the two runner reads behind the cockpit's repair screen. The probe is
 * read-only and decides whether the screen may say that nothing is trading; the repair is the existing recovery, unchanged (it keeps every
 * data file and refuses while a runner still answers or holds the folder). */
import { RunnerLockError } from "../runner/kernel-lock.js";
import { probeRunnerQuiet, recoverLocalRunner } from "../runner/lifecycle.js";

export type CockpitRepairProbe = "quiet" | "maybe_running";
export type CockpitRepairOutcome = "recovered" | "not_needed" | "busy" | "failed";

/** "quiet" only when no runner can be running or starting in the folder (lifecycle.ts probeRunnerQuiet); anything else is "maybe_running". */
export async function probeCockpitRepair(directory: string): Promise<CockpitRepairProbe> {
  try { return await probeRunnerQuiet(directory); } catch { return "maybe_running"; }
}

/** The existing recovery once. `busy`: a runner or another process holds the folder (nothing was changed). */
export async function runCockpitRepair(directory: string): Promise<CockpitRepairOutcome> {
  const report = { removed: [] as string[] };
  try { await recoverLocalRunner(directory, report); return report.removed.length ? "recovered" : "not_needed"; }
  catch (error: unknown) { return error instanceof RunnerLockError && error.code === "lock_busy" ? "busy" : "failed"; }
}
