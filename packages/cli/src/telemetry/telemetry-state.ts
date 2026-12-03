/**
 * OBS1 T4 (PLAN-OBS1 section 3): the CLI telemetry switch and its tiny local state.
 *
 * The state lives in `~/.balchemy/cli-telemetry/` (directory 0700, files 0600), never inside `~/.balchemy/runner`: the runner stops
 * with `recovery_required` on any file it does not know in its own directory. Two files only: the notice marker (the CLI version
 * the notice was shown for) and one pending crash record. The send queue is memory only and is never written to disk.
 *
 * With the switch off (the shipped state) nothing here reads or writes anything: every writer returns false before it touches the
 * file system and no directory is created.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { parseRunnerTelemetryEvent, type RunnerTelemetryCliError } from "@balchemyai/agent-sdk";
import { PACKAGE_VERSION } from "../package-version.js";
import { TELEMETRY_DIRECTORY_NAME, telemetryActive, type TelemetrySeams } from "./telemetry-switch.js";

export { PRIVATE_CLI_TELEMETRY_ENABLED, TELEMETRY_DIRECTORY_NAME, telemetryActive, type TelemetrySeams } from "./telemetry-switch.js";

export const NOTICE_MARKER_FILE = "notice-shown.json";
export const CRASH_RECORD_FILE = "crash-record.json";
/** A record one process took for sending: `crash-record.claim.<pid>.<random>.json` (the pid lets a later start tell a dead owner). */
const CRASH_CLAIM_PREFIX = "crash-record.claim.";
const CRASH_CLAIM_PATTERN = /^crash-record\.claim\.(\d+)\.[0-9a-f]{8}\.json$/;
const MAX_FILE_BYTES = 4096;

export function telemetryDirectory(seams?: TelemetrySeams): string {
  return seams?.stateDirectory ?? path.join(seams?.homeDir ?? os.homedir(), ".balchemy", TELEMETRY_DIRECTORY_NAME);
}
function currentVersion(seams?: TelemetrySeams): string { return seams?.cliVersion ?? PACKAGE_VERSION; }

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
}

/** Creates the state directory when missing (0700) and checks it is a real, own, private directory. False on any doubt. */
function ensureDirectory(directory: string): boolean {
  try {
    fs.mkdirSync(path.dirname(directory), { recursive: true, mode: 0o700 });
    try { fs.mkdirSync(directory, { mode: 0o700 }); } catch (error: unknown) { if (errorCode(error) !== "EEXIST") throw error; }
    const stat = fs.lstatSync(directory);
    if (stat.isSymbolicLink() || !stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) return false;
    if ((stat.mode & 0o077) !== 0) fs.chmodSync(directory, 0o700);
    return true;
  } catch { return false; }
}

/** Synchronous, atomic (temporary file, fsync, rename) write of one 0600 file. Never throws. */
function writeFile(directory: string, name: string, text: string): boolean {
  if (!ensureDirectory(directory)) return false;
  const temporary = path.join(directory, `.${name}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(temporary, "wx", 0o600);
    fs.writeFileSync(descriptor, text);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor); descriptor = undefined;
    fs.renameSync(temporary, path.join(directory, name));
    return true;
  } catch {
    if (descriptor !== undefined) { try { fs.closeSync(descriptor); } catch { /* Best effort. */ } }
    try { fs.unlinkSync(temporary); } catch { /* Nothing was left. */ }
    return false;
  }
}

/** One small own regular file as JSON, or undefined (missing, unsafe, too large, unreadable). Never creates anything. */
function readJson(directory: string, name: string): unknown {
  const file = path.join(directory, name);
  let descriptor: number | undefined;
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_FILE_BYTES || (process.getuid && stat.uid !== process.getuid())) return undefined;
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    return JSON.parse(fs.readFileSync(descriptor, "utf8")) as unknown;
  } catch { return undefined; }
  finally { if (descriptor !== undefined) { try { fs.closeSync(descriptor); } catch { /* Read only. */ } } }
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True when the notice was shown for exactly this CLI version. An older (or any other) version's marker counts as not shown, so an
 * upgraded install sees the notice again. False when the switch is off (no file is read). */
export function noticeMarkerCurrent(seams?: TelemetrySeams): boolean {
  if (!telemetryActive(seams)) return false;
  const value = readJson(telemetryDirectory(seams), NOTICE_MARKER_FILE);
  return isRecord(value) && Object.keys(value).length === 2 && value.schemaVersion === 1 && value.noticeVersion === currentVersion(seams);
}
/** Records that the notice was shown for this CLI version. False (and nothing written) when the switch is off. */
export function writeNoticeMarker(seams?: TelemetrySeams): boolean {
  if (!telemetryActive(seams)) return false;
  return writeFile(telemetryDirectory(seams), NOTICE_MARKER_FILE, JSON.stringify({ schemaVersion: 1, noticeVersion: currentVersion(seams) }));
}

/** The one pending record, written synchronously (already closed-set fields only): by the crash monitor, and for the last error of a
 * one-shot command (`keepExisting`: an earlier unsent record, usually a crash, is never replaced by it). */
export function writeCrashRecord(event: RunnerTelemetryCliError, seams?: TelemetrySeams, options: { readonly keepExisting?: boolean } = {}): boolean {
  if (!telemetryActive(seams)) return false;
  const directory = telemetryDirectory(seams);
  if (options.keepExisting === true && fs.existsSync(path.join(directory, CRASH_RECORD_FILE))) return false;
  return writeFile(directory, CRASH_RECORD_FILE, JSON.stringify({ schemaVersion: 1, event }));
}
/** The pending crash record re-validated against the closed contract, or null. */
export function readCrashRecord(seams?: TelemetrySeams): RunnerTelemetryCliError | null {
  if (!telemetryActive(seams)) return null;
  const value = readJson(telemetryDirectory(seams), CRASH_RECORD_FILE);
  if (!isRecord(value) || Object.keys(value).length !== 2 || value.schemaVersion !== 1) return null;
  const event = parseRunnerTelemetryEvent(value.event);
  return event !== null && event.type === "cli_error" ? event : null;
}
export function clearCrashRecord(seams?: TelemetrySeams): void {
  if (!telemetryActive(seams)) return;
  try { fs.unlinkSync(path.join(telemetryDirectory(seams), CRASH_RECORD_FILE)); } catch { /* Already gone. */ }
}

/** One process's exclusive hold on the pending crash record while it sends it. */
export interface CrashClaim {
  /** The server gave a definitive answer: the claimed record is deleted for good. */
  consume(): void;
  /** Not delivered (network failure, 5xx, 429, nothing sent): the record goes back for the next start, unless a newer record was
   * written meanwhile, which then stays. */
  restore(): void;
}
/**
 * Takes the pending crash record by an atomic rename, so exactly one process (the CLI or the daemon) can send it: the other one's
 * rename finds nothing and it sends nothing. Undefined when the switch is off or there is no record to take (or it is already
 * claimed). The caller must end the claim with `consume` or `restore`.
 */
export function claimCrashRecord(seams?: TelemetrySeams): CrashClaim | undefined {
  if (!telemetryActive(seams)) return undefined;
  const directory = telemetryDirectory(seams);
  const record = path.join(directory, CRASH_RECORD_FILE);
  const claimed = path.join(directory, `${CRASH_CLAIM_PREFIX}${process.pid}.${randomBytes(4).toString("hex")}.json`);
  try { fs.renameSync(record, claimed); } catch { return undefined; }
  let ended = false;
  return {
    consume() {
      if (ended) return; ended = true;
      try { fs.unlinkSync(claimed); } catch { /* Already gone. */ }
    },
    restore() {
      if (ended) return; ended = true;
      putClaimBack(claimed, record);
    },
  };
}
/** Puts a claimed record back without ever replacing a newer one (a hard link fails when the target exists). */
function putClaimBack(claimed: string, record: string): void {
  try {
    try { fs.linkSync(claimed, record); } catch (error: unknown) {
      if (errorCode(error) !== "EEXIST") fs.renameSync(claimed, record); // No hard links here: a plain rename is the fallback.
    }
    try { fs.unlinkSync(claimed); } catch { /* Renamed away or gone. */ }
  } catch { /* Best effort: the claim file stays and the next start recovers it. */ }
}
/** A process that died between claiming and hearing the answer leaves its claim behind: the next start puts a dead owner's claim back. */
export function recoverStaleCrashClaims(seams?: TelemetrySeams): void {
  if (!telemetryActive(seams)) return;
  const directory = telemetryDirectory(seams);
  try {
    for (const name of fs.readdirSync(directory)) {
      const match = CRASH_CLAIM_PATTERN.exec(name);
      if (!match) continue;
      const pid = Number(match[1]);
      if (pid === process.pid || processAlive(pid)) continue;
      putClaimBack(path.join(directory, name), path.join(directory, CRASH_RECORD_FILE));
    }
  } catch { /* No directory yet: nothing to recover. */ }
}
function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error: unknown) { return errorCode(error) === "EPERM"; }
}
