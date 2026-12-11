/** Owner report of 4 Dec 2026 (a forgotten passphrase left no way out but moving `~/.balchemy` by hand): the whole runner folder can be
 * set aside, and brought back, by one rename each. Nothing in it is ever opened, copied, changed or deleted: every encrypted key stays in
 * the folder exactly as it was. A set-aside folder is a sibling of the runner folder named `runner-set-aside-<UTC date>-<UTC time>-<8 hex>`.
 * This module's only file writes are that rename and the empty private folder it renames onto (runner-store-registry.spec.ts allows this
 * module alone for them); it writes no file inside a runner folder. */
import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { requireUnixPlatform, SOCKET_FILE } from "./daemon.js";
import { GATE_FILE, WRITER_FILE, RunnerKernelLock, inspectKernelFile, privateOwned } from "./kernel-lock.js";
import { requireRefusedSocket } from "./lifecycle.js";
import { exists, inspectDirectory, PROFILE_FILE, RunnerLifecycleError } from "./metadata.js";

const SET_ASIDE_NAME = /^runner-set-aside-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-[0-9a-f]{8}$/;
export interface RunnerSetAsideFolder { name: string; path: string; /** When it was set aside (from its name), as ISO 8601 UTC. */ at: string }
export type RunnerSetAsideResult = { kind: "moved"; folder: RunnerSetAsideFolder } | { kind: "absent" };

function setAsideFolder(parent: string, name: string): RunnerSetAsideFolder | undefined {
  const match = SET_ASIDE_NAME.exec(name);
  if (!match) return undefined;
  const [, year, month, day, hour, minute, second] = match;
  const at = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
  return Number.isNaN(at.getTime()) ? undefined : { name, path: path.join(parent, name), at: at.toISOString() };
}
/** After a rename that already happened: makes it durable when the filesystem allows. A failure here never changes the outcome (the
 * folder HAS moved, and the caller says so): review finding 1, an outcome is never reported as "nothing was moved" after the move. */
function syncParentBestEffort(parent: string): void {
  try {
    const descriptor = fs.openSync(parent, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
    try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
  } catch { /* The rename stands. */ }
}
function closeQuietly(...locks: RunnerKernelLock[]): void {
  for (const lock of locks) { try { lock.close(); } catch { /* A lock that cannot be closed twice changes nothing. */ } }
}
/** Proof that no runner is running or starting in this folder, held until the caller closes the two locks: with anything in the folder
 * both lock files must already exist as valid lock files (a legacy lock directory, which shares the writer lock's name, refuses here),
 * the start gate and the writer lock are taken, and a control socket must refuse a connection. It changes nothing inside the folder
 * (unlike `recoverLocalRunner`, it takes no inventory because it removes nothing). Throws, with both locks released, when unproven. */
async function holdQuietRunner(directory: string): Promise<{ gate: RunnerKernelLock; writer: RunnerKernelLock }> {
  const gateExists = inspectKernelFile(directory, GATE_FILE);
  const writerExists = inspectKernelFile(directory, WRITER_FILE);
  if (fs.readdirSync(directory).some((name) => name !== GATE_FILE && name !== WRITER_FILE) && (!gateExists || !writerExists)) {
    throw new RunnerLifecycleError("recovery_required");
  }
  const gate = RunnerKernelLock.acquire(directory, GATE_FILE);
  let writer: RunnerKernelLock | undefined;
  try {
    writer = RunnerKernelLock.acquire(directory, WRITER_FILE);
    if (exists(path.join(directory, SOCKET_FILE))) await requireRefusedSocket(path.join(directory, SOCKET_FILE));
    gate.assertValid(); writer.assertWriter(directory);
    return { gate, writer };
  } catch (error: unknown) { if (writer) closeQuietly(writer); closeQuietly(gate); throw error; }
}

/** Moves the whole runner folder to a new sibling folder, by one rename onto an empty private folder this call created itself (never
 * onto anything that existed, never a copy). Only while no runner can be running or starting in it (`holdQuietRunner`); a held lock
 * throws `lock_busy`, anything unproven throws, and nothing is moved then. `absent`: there is no runner folder. Nothing is deleted.
 * Every throw means the folder was NOT moved; once the rename returned, the result is `moved` whatever follows. */
export async function setAsideLocalRunner(input: string, now: Date = new Date()): Promise<RunnerSetAsideResult> {
  requireUnixPlatform();
  const directory = inspectDirectory(input);
  if (!directory) return { kind: "absent" };
  const parent = path.dirname(directory);
  const stamp = now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const folder = setAsideFolder(parent, `runner-set-aside-${stamp}-${randomUUID().slice(0, 8)}`);
  if (!folder) throw new RunnerLifecycleError("invalid_arguments");
  const held = await holdQuietRunner(directory);
  try {
    // Exclusive: an existing name refuses (EEXIST). The rename then replaces only this empty folder.
    fs.mkdirSync(folder.path, { mode: 0o700 });
    try {
      held.gate.assertValid(); held.writer.assertWriter(directory);
      fs.renameSync(directory, folder.path);
    } catch (error: unknown) {
      // Only ever removes the empty folder made above (rmdir refuses a folder that holds anything).
      try { fs.rmdirSync(folder.path); } catch { /* It is kept as it is. */ }
      throw error;
    }
  } catch (error: unknown) { closeQuietly(held.writer, held.gate); throw error; }
  // Moved. The locks name the old path now: they are only closed, never asserted or synced again, and nothing below can fail the move.
  closeQuietly(held.writer, held.gate);
  syncParentBestEffort(parent);
  return { kind: "moved", folder };
}

/** The folders set aside beside this runner folder that hold a runner's local profile, newest first. Read-only; only private folders of
 * this user with the exact name. A folder without a profile (the empty one a crash between the two steps of a set-aside can leave)
 * is not a runner's data and is not listed. */
export function listSetAsideRunners(input: string): RunnerSetAsideFolder[] {
  try {
    const parent = path.dirname(path.resolve(input));
    const found: RunnerSetAsideFolder[] = [];
    for (const name of fs.readdirSync(parent)) {
      const folder = setAsideFolder(parent, name);
      if (folder && privateOwned(fs.lstatSync(folder.path), "directory") && exists(path.join(folder.path, PROFILE_FILE))) found.push(folder);
    }
    return found.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
  } catch { return []; }
}

/** Whether no runner data is in place at this path: nothing exists there, or only an empty private folder of this user (which a crash
 * between the two steps of a bring-back can leave). Anything else, also a folder holding only lock files, is in place. */
export function runnerFolderVacant(input: string): boolean {
  try {
    const target = path.resolve(input);
    let stat: fs.Stats;
    try { stat = fs.lstatSync(target); }
    catch (error: unknown) { return error instanceof Error && "code" in error && error.code === "ENOENT"; }
    return privateOwned(stat, "directory") && fs.readdirSync(target).length === 0;
  } catch { return false; }
}

/** Brings one set-aside folder back as the runner folder, by one rename. Only while no runner data is in place (`runnerFolderVacant`;
 * `occupied` otherwise, and nothing is moved): the rename replaces only an empty folder (made here when none exists), and the kernel
 * itself refuses the rename when that folder is no longer empty. Nothing is deleted or merged. Every throw and `occupied` mean the
 * folder was NOT moved; once the rename returned, the result is `restored` whatever follows. */
export async function restoreSetAsideRunner(input: string, name: string): Promise<"restored" | "occupied"> {
  requireUnixPlatform();
  const target = path.resolve(input);
  const parent = path.dirname(target);
  const folder = setAsideFolder(parent, name);
  const source = folder ? inspectDirectory(folder.path) : undefined;
  if (!folder || !source || source !== path.join(fs.realpathSync(parent), name)) throw new RunnerLifecycleError("invalid_arguments");
  if (!runnerFolderVacant(target)) return "occupied";
  const held = await holdQuietRunner(source);
  try {
    let made = false;
    try { fs.mkdirSync(target, { mode: 0o700 }); made = true; }
    catch (error: unknown) {
      // An empty private folder already there is renamed onto as it is; anything else is occupied.
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      if (!runnerFolderVacant(target)) { closeQuietly(held.writer, held.gate); return "occupied"; }
    }
    try {
      held.gate.assertValid(); held.writer.assertWriter(source);
      fs.renameSync(source, target);
    } catch (error: unknown) {
      // Only ever removes the empty folder made above, and only when this call made it.
      if (made) { try { fs.rmdirSync(target); } catch { /* It is kept as it is. */ } }
      if (error instanceof Error && "code" in error && (error.code === "ENOTEMPTY" || error.code === "EEXIST")) { closeQuietly(held.writer, held.gate); return "occupied"; }
      throw error;
    }
  } catch (error: unknown) { closeQuietly(held.writer, held.gate); throw error; }
  closeQuietly(held.writer, held.gate);
  syncParentBestEffort(parent);
  return "restored";
}
