/**
 * Shared ANSI color constants and color-awareness logic.
 *
 * All CLI modules import from here instead of defining their own
 * escape sequences. Respects NO_COLOR, TERM=dumb, --no-color, and
 * non-TTY stdout per clig.dev best practices.
 */
import { paletteAnsi, type PaletteRole } from "./palette.js";

// ── Color disable detection ──────────────────────────────────────────────────

let forceNoColor = false;

/** Call once at startup if --no-color was passed. */
export function setNoColor(): void {
  forceNoColor = true;
}

export function isColorEnabled(): boolean {
  if (forceNoColor) return false;
  if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== "") return false;
  if (process.env.TERM === "dumb") return false;
  if (!process.stdout.isTTY) return false;
  return true;
}

// ── Brand color codes ────────────────────────────────────────────────────────

function esc(code: string): string {
  return isColorEnabled() ? code : "";
}
/** Finding 31 (27 Nov 2026): every colour below comes from the one table the cockpit uses too (palette.ts). */
function role(name: PaletteRole, bold = false): string { return esc(`${bold ? "\x1b[1m" : ""}${paletteAnsi(name, process.env)}`); }

/** Teal — primary brand */
export function teal(): string { return role("control"); }
/** Subtle variant (rules, separators): the muted grey */
export function darkTeal(): string { return role("muted"); }
/** Gold — accent / warnings */
export function gold(): string { return role("caution"); }
/** White bold */
export function white(): string { return esc("\x1b[1;37m"); }
/** Dim gray — secondary text */
export function dim(): string { return role("muted"); }
/** Green — success */
export function green(): string { return role("confirmed", true); }
/** Red — error */
export function red(): string { return role("failure", true); }
/** Reset */
export function reset(): string { return esc("\x1b[0m"); }

// ── Shorthand constants (backward compatible) ────────────────────────────────
// These are evaluated at call time, not import time, so they respect runtime
// NO_COLOR changes. Use the functions above for new code.

export const C = {
  get T() { return teal(); },
  get DT() { return darkTeal(); },
  get G() { return gold(); },
  get W() { return white(); },
  get D() { return dim(); },
  get R() { return reset(); },
  get OK() { return green(); },
  get ERR() { return red(); },
} as const;
