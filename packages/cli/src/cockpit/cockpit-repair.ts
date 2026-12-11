/** Cockpit UX T13 R1 (owner decision S6 A; review F-02 of 27 Nov 2026): the two runner reads behind the cockpit's repair screen. The probe is
 * read-only and decides whether the screen may say that nothing is trading; the repair is the existing recovery, unchanged (it keeps every
 * data file and refuses while a runner still answers or holds the folder).
 * Owner report of 4 Dec 2026: the runner calls behind the cockpit's "forgot your passphrase" way out (closing the runner, setting the whole
 * runner folder aside and bringing one back; set-aside.ts). Each maps every failure to a plain outcome and never deletes anything. */
import { RunnerLockError } from "../runner/kernel-lock.js";
import { probeRunnerQuiet, recoverLocalRunner, type RunnerStatus } from "../runner/lifecycle.js";
import { RunnerLifecycleError } from "../runner/metadata.js";
import { listSetAsideRunners, restoreSetAsideRunner, runnerFolderVacant, setAsideLocalRunner } from "../runner/set-aside.js";
import type { CockpitSetAsideFolder } from "./cockpit-flow.js";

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

export type CockpitSetAsideOutcome = { kind: "moved"; folder: CockpitSetAsideFolder } | { kind: "busy" } | { kind: "failed" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
function shown(folder: { name: string; path: string; at: string }): CockpitSetAsideFolder {
  const at = new Date(folder.at);
  const two = (value: number): string => String(value).padStart(2, "0");
  return { name: folder.name, path: folder.path,
    when: `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}, ${two(at.getUTCHours())}:${two(at.getUTCMinutes())} UTC` };
}

/** The existing shutdown, with the outcomes of the version change (cockpit-runtime.ts replaceRunnerWith): only a shutdown the runner
 * rejected is `not_closed` (it keeps running); any outcome that is not a confirmed stop is `close_unknown`. */
export async function closeCockpitRunner(shutdown: () => Promise<RunnerStatus>): Promise<"closed" | "not_closed" | "close_unknown"> {
  try { return (await shutdown()).process === "stopped" ? "closed" : "close_unknown"; }
  catch (error: unknown) { return error instanceof RunnerLifecycleError && error.code === "control_rejected" ? "not_closed" : "close_unknown"; }
}

/** Sets the whole runner folder aside (one rename; nothing is deleted). `busy`: a runner or another Balchemy window holds the folder;
 * `failed`: it could not be proven safe or the move was refused, or there is no runner folder. Nothing was moved in either case
 * (set-aside.ts: every throw happens before the rename; after it the result is always `moved`). */
export async function runCockpitSetAside(directory: string, now?: Date): Promise<CockpitSetAsideOutcome> {
  try {
    const result = await setAsideLocalRunner(directory, now);
    return result.kind === "moved" ? { kind: "moved", folder: shown(result.folder) } : { kind: "failed" };
  } catch (error: unknown) { return error instanceof RunnerLockError && error.code === "lock_busy" ? { kind: "busy" } : { kind: "failed" }; }
}

/** The folders that can be brought back right now, newest first: none while runner data is in place (it is never replaced or merged). */
export function listCockpitSetAside(directory: string): CockpitSetAsideFolder[] {
  try { return runnerFolderVacant(directory) ? listSetAsideRunners(directory).map(shown) : []; } catch { return []; }
}

/** Brings one set-aside folder back as the runner folder. `occupied`: runner data is in place now; `failed`: refused. Nothing was moved then. */
export async function runCockpitBringBack(directory: string, name: string): Promise<"restored" | "occupied" | "failed"> {
  try { return await restoreSetAsideRunner(directory, name); } catch { return "failed"; }
}
