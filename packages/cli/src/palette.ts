/** The one colour table of the CLI (cockpit UX, finding 31 of 27 Nov 2026). The cockpit theme (tui/cockpit/theme.ts) and the plain
 * terminal's escapes (colors.ts) both derive from it, so the two never drift. Roles: control (teal), caution (amber), failure (red),
 * confirmed (green) and muted (a real grey). Hex values are per terminal background; without truecolor the 16 named colours are used.
 * No imports: both sides import this module. */
type Env = Readonly<Record<string, string | undefined>>;

export type PaletteRole = "control" | "caution" | "failure" | "confirmed" | "muted";
export type PaletteBackground = "dark" | "light" | "unknown";

export const PALETTE_HEX: Readonly<Record<PaletteBackground, Readonly<Record<PaletteRole, string>>>> = Object.freeze({
  dark: Object.freeze({ control: "#26A3AA", caution: "#D4943A", failure: "#E05545", confirmed: "#3B9B62", muted: "#9A958C" }),
  light: Object.freeze({ control: "#17616B", caution: "#94602A", failure: "#A83A32", confirmed: "#2A6F45", muted: "#4E4C46" }),
  unknown: Object.freeze({ control: "#1F8A94", caution: "#B87A22", failure: "#D24A3C", confirmed: "#349058", muted: "#858078" }),
});
/** 16-colour terminals: muted stays the default foreground in the cockpit (bright black vanishes on common themes). */
export const PALETTE_NAMED: Readonly<Record<PaletteRole, string | undefined>> = Object.freeze({
  control: "cyan", caution: "yellow", failure: "red", confirmed: "green", muted: undefined,
});
/** The plain terminal's 16/256-colour escapes of the same roles (muted: the 256-colour grey the CLI always used, never bright black). */
const ANSI_FALLBACK: Readonly<Record<PaletteRole, string>> = Object.freeze({
  control: "\x1b[36m", caution: "\x1b[33m", failure: "\x1b[31m", confirmed: "\x1b[32m", muted: "\x1b[38;5;245m",
});

/** The terminal background: BALCHEMY_THEME first, then COLORFGBG ("fg;bg", bg 0-6 or 8 is dark, 7 or 9-15 light), else unknown. */
export function paletteBackground(env: Env): PaletteBackground {
  const chosen = env.BALCHEMY_THEME?.trim().toLowerCase();
  if (chosen === "dark" || chosen === "light") return chosen;
  const bg = /;(\d{1,2})$/.exec(env.COLORFGBG?.trim() ?? "")?.[1];
  if (bg === undefined) return "unknown";
  const value = Number(bg);
  return value === 7 || (value >= 9 && value <= 15) ? "light" : value <= 8 ? "dark" : "unknown";
}
export function paletteTruecolor(env: Env): boolean { return /^(truecolor|24bit)$/i.test(env.COLORTERM ?? ""); }

/** The plain terminal's foreground escape of `role`: the table's hex with truecolor, else the 16-colour code. */
export function paletteAnsi(role: PaletteRole, env: Env): string {
  if (!paletteTruecolor(env)) return ANSI_FALLBACK[role];
  const hex = PALETTE_HEX[paletteBackground(env)][role];
  const [red, green, blue] = [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
  return `\x1b[38;2;${red};${green};${blue}m`;
}
