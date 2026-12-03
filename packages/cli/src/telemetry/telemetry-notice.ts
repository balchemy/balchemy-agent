/**
 * OBS1 T4: the first-run telemetry notice (PLAN-OBS1 section 3, T1). The text is the one fixed in
 * `docs/product/PRIVACY_POLICY_DRAFT.md` section 5.2 and is shown word for word (a spec compares them). It does not say the
 * telemetry can be switched off, because it cannot. Nothing is sent before the notice has been shown: the sender checks the marker
 * this module writes, and the marker is written only after the text was handed to the screen (or to stderr).
 *
 * With the switch off nothing is shown and no marker is written.
 */
import { noticeMarkerCurrent, telemetryActive, writeNoticeMarker, type TelemetrySeams } from "./telemetry-state.js";

export const TELEMETRY_NOTICE_TEXT = [
  "Balchemy receives a small set of error and usage facts from this CLI:",
  "error codes and classes, stack frames from Balchemy's own code (file names",
  "relative to the package, and line numbers), versions, your operating system",
  "and CPU architecture, command names and their duration, runner events and",
  "summary counts. It never receives keys, passwords, seed phrases, rules, chats,",
  "wallet or token addresses, absolute file paths, home-directory names or",
  "message text. This is part of how the CLI works and is not optional.",
  "Details: https://balchemy.ai/privacy",
].join("\n");

/** `off`: switch off (nothing shown, nothing written); `already`: shown before for this CLI version; `shown`: shown now and the
 * marker written; `unrecorded`: shown now but the marker could not be written (the next run shows it again; nothing is sent). */
export type TelemetryNoticeResult = "off" | "already" | "shown" | "unrecorded";

export interface TelemetryNoticeOptions extends TelemetrySeams {
  /** Where the text goes: the cockpit screen, or stderr. */
  readonly write: (text: string) => void | Promise<void>;
}

export async function showTelemetryNotice(options: TelemetryNoticeOptions): Promise<TelemetryNoticeResult> {
  if (!telemetryActive(options)) return "off";
  if (noticeMarkerCurrent(options)) return "already";
  try { await options.write(`\n${TELEMETRY_NOTICE_TEXT}\n\n`); } catch { return "unrecorded"; }
  return writeNoticeMarker(options) ? "shown" : "unrecorded";
}

/** The non-interactive paths (`runner start`, `--json`, `--ci`, scripts): one stderr write, once per CLI version. Standard output is
 * never touched, so `--json` output stays byte for byte what it was. */
export function showStderrTelemetryNotice(options: TelemetrySeams & { readonly stderr?: (text: string) => void } = {}): Promise<TelemetryNoticeResult> {
  const stderr = options.stderr ?? ((text: string): void => { process.stderr.write(text); });
  return showTelemetryNotice({ ...options, write: stderr });
}
