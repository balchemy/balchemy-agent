/** Cockpit UX finding 31 (27 Nov 2026): the roles of a code-built card line, so the cockpit card can style it.
 * - `type`: an exact phrase, code or address the owner must type or copy. It stands alone on its own line, and the card draws it as a
 *   chip with a `▸ ` (ASCII `> `) before it, readable with colour off.
 * - `warn`: a warning line (caution colour; a `! ` before it with colour off).
 * - `ok`: a confirmed result ("Funds received.", "Backup confirmed").
 * Each mark is a C0 control sequence, like the keystore's CLEAR_SCREEN request. Card text loses every control character when it is
 * sanitised, so no sanitised text can carry a mark; only code that writes one on purpose does. The marks only ever reach the cockpit's
 * card host (card-host.ts reads them). A runner command writes them only when the cockpit passes `CARD_OWNER_TEXT` as its `ownerText`
 * option; on the plain terminal that option is absent and the command's text is unchanged. */
/* 0.13.0 U5 (UX spec 1.9): the five roles plus `type`. `err`: failed or refused, nothing happened (failure colour, `× ` / ASCII `x `);
 * `info`: an explanation or fact (default text, no mark); `choice`: an option number or label, the next-step chip (control colour, no mark,
 * its number is the mark). The card draws the marks of `warn` (`! `), `ok` (`✓ ` / `ok `) and `err` before the line with colour on or off,
 * so no meaning is carried by colour alone (A-18); a writer never adds its own mark. */
export type OwnerTextRole = "type" | "warn" | "ok" | "err" | "info" | "choice";
const OWNER_TEXT_ROLES: readonly OwnerTextRole[] = Object.freeze(["type", "warn", "ok", "err", "info", "choice"]);
export const OWNER_TEXT_MARKS: Readonly<Record<OwnerTextRole, string>> = Object.freeze({
  type: "\u0001type\u0001", warn: "\u0001warn\u0001", ok: "\u0001ok\u0001", err: "\u0001err\u0001", info: "\u0001info\u0001", choice: "\u0001choice\u0001",
});
/** How a command marks its lines for the cockpit card. */
export interface OwnerTextStyle { line(role: OwnerTextRole, text: string): string }
/** Each line of `text` marked with `role` (a mark covers one line only). */
export function ownerTextLine(role: OwnerTextRole, text: string): string {
  return text.split("\n").map((line) => `${OWNER_TEXT_MARKS[role]}${line}`).join("\n");
}
export const CARD_OWNER_TEXT: OwnerTextStyle = Object.freeze({ line: ownerTextLine });
/** Finding 29 (review F1, 28 Nov 2026): the mark of a QR code's lines. Only a block written with it is the card's QR code (the card host
 * offers its dedicated view only while that block is the last thing in the card); any other block drawing is plain `pre` text. */
export const OWNER_TEXT_QR = "\u0001qr\u0001";
/** A QR code's rows (renderTerminalQrPlain), each marked, as one write. */
export function ownerTextQr(rows: readonly string[]): string {
  return `${rows.map((row) => `${OWNER_TEXT_QR}${row}`).join("\n")}\n`;
}
/** The role a raw (unsanitised) line starts with, and the line without it. */
export function readOwnerTextMark(line: string): { role?: OwnerTextRole; text: string } {
  for (const role of OWNER_TEXT_ROLES) {
    if (line.startsWith(OWNER_TEXT_MARKS[role])) return { role, text: line.slice(OWNER_TEXT_MARKS[role].length) };
  }
  return { text: line };
}
