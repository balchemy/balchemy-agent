/**
 * OBS1 T4: the CLI telemetry switch, alone in its own module. This file imports nothing (no SDK, no `node:` module, no other
 * telemetry file), so the entry point can ask `telemetryActive()` on every start without loading anything the telemetry needs. The
 * sender, the notice, the crash record and the state files are loaded by a dynamic `import()` only when the answer is true.
 */

/** K3 = a: the code ships switched off. A later CLI release flips this after the published text and the owner's approval. There is
 * deliberately no user-facing switch, environment variable or command (owner decision): only the internal test seam below. */
export const PRIVATE_CLI_TELEMETRY_ENABLED = false;

/** The state directory's name under `~/.balchemy` (a sibling of `runner`). Here so the daemon can name it without loading the state module. */
export const TELEMETRY_DIRECTORY_NAME = "cli-telemetry";

/** Internal seams. `enabled` can only switch the telemetry on, never off; nothing at runtime (no env var, file or IPC) sets it. */
export interface TelemetrySeams {
  readonly enabled?: true;
  /** Home directory the state directory hangs off (default `os.homedir()`). Specs never touch the real home. */
  readonly homeDir?: string;
  /** The state directory itself; wins over `homeDir`. The daemon passes the sibling `cli-telemetry` of its own runner directory, so a
   * runner started with another HOME (or none) reads and writes exactly the state of the CLI that launched it, never the passwd home's. */
  readonly stateDirectory?: string;
  /** The CLI version the notice marker is compared with (default this package's version). */
  readonly cliVersion?: string;
}

export function telemetryActive(seams?: TelemetrySeams): boolean {
  return PRIVATE_CLI_TELEMETRY_ENABLED || seams?.enabled === true;
}
