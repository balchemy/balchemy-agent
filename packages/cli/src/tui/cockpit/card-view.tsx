/** A1: the in-screen card anatomy (KOKPIT-SPEC §6), as plain rows so layout is checked without Ink:
 *   ── KIND · Title ───────────────────────────── progress ──
 *     code-built body (newest at the bottom; PgUp/PgDn scroll it)
 *   ───────────────────────────────────────────────────────────
 *    field ›  answer▌            (wraps to at most 4 rows)
 *    Enter submit · Esc back to the chat
 * and (T12) the one "Next:" line a waiting card leaves: "Next: <what is waiting>. Press Ctrl+E to continue." Every row fits `width`. */
import React from "react";
import { Box, Text } from "ink";
import { COCKPIT_CARD_TONE, type CockpitCardTone } from "../../cockpit/cockpit-cards.js";
import { displayWidth, sliceToWidth, truncateEnd, wrapText } from "../text-layout.js";
import type { CardBodyLine, CardView, CardViewport } from "./card-host.js";
import { processCockpitTheme, type CockpitRole, type CockpitTheme } from "./theme.js";
import type { OwnerTextRole } from "../../runner/owner-text.js";

export type CardRowRole = "title" | "body" | "rule" | "input" | "hint";
/** `mark` (finding 31): the row's text from `lead` on is drawn in that role (what to type or copy, a warning, a confirmed result); the first
 * `lead` characters (the indent, the `▸ ` chip glyph, an input's field label) stay plain. */
export interface CardRow { role: CardRowRole; text: string; tone?: CockpitCardTone; mark?: OwnerTextRole; lead?: number }
/** How the card marks a role line without colour: the chip glyph before a phrase to type, and whether colour is on (a warning then needs
 * no `! `). From the theme (theme.ts glyphs.chip and colors). */
export interface CardLook { chip: string; colors: boolean }
const DEFAULT_LOOK: CardLook = Object.freeze({ chip: "▸", colors: true });
interface BodyRow { text: string; mark?: OwnerTextRole; lead?: number }
/** Rows of the input line at most (owner decision: the input may wrap to 4 rows). */
export const CARD_INPUT_ROWS = 4;
/** A body line that is one bare https (or local http) link and nothing else. */
const LINK_LINE = /^https?:\/\/\S+$/;

/** A body line wrapped to `width`, keeping its leading indent on every row; a `pre` line is cut into width-sized pieces as written. */
function bodyRows(text: string, pre: boolean, width: number): string[] {
  if (!text) return [""];
  // A line that fits is kept exactly as written (aligned columns keep their spacing).
  if (displayWidth(text) <= width) return [text];
  if (pre) {
    const rows: string[] = []; let rest = text;
    while (rest) { const piece = sliceToWidth(rest, width); if (!piece) break; rows.push(piece); rest = rest.slice(piece.length); }
    return rows.length ? rows : [""];
  }
  const indent = /^ */.exec(text)?.[0] ?? "";
  const room = Math.max(8, width - indent.length);
  return wrapText(text.slice(indent.length), room).map((row) => sliceToWidth(`${indent}${row}`, width));
}
function titleRule(card: CardView, width: number): string {
  // T9: a running countdown (the pairing request's expiry) joins the step's place in the list.
  const progress = [card.meta.progress, card.timer].filter(Boolean).join(" · ");
  const right = progress ? ` ${progress} ──` : "";
  const room = Math.max(4, width - 3 - displayWidth(right) - 2);
  const label = truncateEnd(`${card.meta.kind} · ${card.meta.title}`, room, "…");
  const left = `── ${label} `;
  return sliceToWidth(`${left}${"─".repeat(Math.max(2, width - displayWidth(left) - displayWidth(right)))}${right}`, width);
}
/** T7: the row that stands in for the input line while a review is not read to its end. */
export const CARD_READ_ON = " The confirmation is at the end: PgDn or ↓ reads on";
function hintText(card: CardView, gated: boolean): string {
  if (card.closing) return "Closing…";
  if (gated) return "PgDn/↓ read on · PgUp/↑ back · Esc cancels (nothing is saved)";
  if (!card.input && card.waitHint) return `${card.waitHint} · Esc stops waiting`;
  if (!card.input) return card.meta.kind === "WAITING" ? "Esc stops waiting (nothing else changes)" : "Working… · Esc stops";
  if (card.input.multi) return "Enter adds a line · :done finishes · Esc back to the chat";
  // T3: a card with a details block says how to see it.
  const details = card.details === "hidden" ? " · Tab details" : card.details === "shown" ? " · Tab hides details" : "";
  return card.secret ? `Enter submit${details} · Esc cancels (nothing is kept)` : `Enter submit${details} · Esc back to the chat`;
}

/** One body line as rows. Finding 31: a `type` line gets the chip glyph before it (its own line, so it reads without colour), a `warn`
 * line a `! ` when colour is off; the role covers the line's rows after the plain lead. */
function lineRows(line: CardBodyLine, width: number, inner: number, look: CardLook): BodyRow[] {
  // F4: a line that is only a link (the pairing link) uses the whole width without the body indent, so it stays on one row whenever it
  // fits, and when it does not, its rows hold nothing but the link (no indent to strip after copying).
  if (!line.role && LINK_LINE.test(line.text)) return bodyRows(line.text, true, width).map((text) => ({ text }));
  const prefix = line.role === "type" ? `${look.chip} ` : line.role === "warn" && !look.colors ? "! " : "";
  const rows = bodyRows(`${prefix}${line.text}`, line.pre, inner).map((row) => (row ? `  ${row}` : ""));
  if (!line.role) return rows.map((text) => ({ text }));
  const mark = line.role;
  return rows.map((text, index) => ({ text, mark, lead: Math.min(text.length, 2 + (index === 0 && mark === "type" ? prefix.length : 0)) }));
}

/** The card as rows, at most `maxRows` (the body is cut from the top first; the title, rules, input and hint always show).
 * T7: a gated review (`card.gate`) is shown from its first row instead, and its input line appears only once the last body row is on
 * screen (before that one "read on" row stands in for it); `report` tells the host what was drawn. */
export function cardFrameRows(card: CardView, width: number, maxRows: number, report?: (view: CardViewport) => void, look: CardLook = DEFAULT_LOOK): CardRow[] {
  const tone = COCKPIT_CARD_TONE[card.meta.kind];
  const inner = Math.max(10, width - 2);
  const indented = (rows: string[]): BodyRow[] => rows.map((row) => ({ text: row ? `  ${row}` : "" }));
  // T3: technical lines stay hidden until Tab shows the details block.
  const lines = card.body.map((line, index) => ({ line, index })).filter(({ line }) => card.details === "shown" || !line.details);
  const perLine = lines.map(({ line, index }) => ({ index, rows: lineRows(line, width, inner, look) }));
  const body: BodyRow[] = [...perLine.flatMap((item) => item.rows), ...(card.question ? indented(bodyRows(card.question, false, inner)) : [])];
  // T7: the first row of a gated review (the card may hold earlier steps above it).
  const topRow = card.gate ? perLine.filter((item) => item.index < card.gate!.top).reduce((sum, item) => sum + item.rows.length, 0) : 0;
  const field = card.input ? ` ${card.input.field} ›  ` : " ";
  const typed = card.input ? `${card.input.shown}▌` : card.closing ? "" : "…";
  // The input wraps by width (not by words: a pasted key or phrase is one token); only its last rows show. Finding 31: what is typed is
  // drawn in the `type` role (the field label before it stays plain).
  const inputRows: BodyRow[] = [];
  let rest = `${field}${typed}`;
  let label = card.input ? field.length : rest.length;
  while (rest) {
    const piece = sliceToWidth(rest, width); if (!piece) break;
    inputRows.push({ text: piece, ...(card.input ? { mark: "type" as const, lead: Math.min(piece.length, label) } : {}) });
    label = Math.max(0, label - piece.length); rest = rest.slice(piece.length);
  }
  const input = inputRows.slice(-CARD_INPUT_ROWS).map((row, index, all) => (index === 0 && all.length < inputRows.length
    ? { ...row, text: sliceToWidth(` …${Array.from(row.text).slice(2).join("")}`, width), ...(row.mark ? { lead: Math.max(2, row.lead ?? 0) } : {}) } : row));
  const fixed = 3 + input.length;
  const room = Math.max(1, maxRows - fixed);
  let end: number;
  let held = false;
  let shown: BodyRow[];
  const note = (text: string): BodyRow => ({ text: sliceToWidth(text, width) });
  if (card.gate && card.input) {
    // T7: the review is shown from its own first row; the "↑ more rows" note takes a row of its own, so that first row stays visible.
    // Past the first row one row is the note, so the last start that reaches the end is one row later.
    const maxStart = body.length <= room ? 0 : body.length - Math.max(1, room - 1);
    const start = Math.max(0, Math.min(topRow + card.gate.from, maxStart));
    const span = start > 0 ? Math.max(1, room - 1) : room;
    end = Math.min(body.length, start + span);
    const endVisible = end >= body.length;
    // Review F4: the body rows this page really shows (the "↓ more rows" note replaces the last one), so one PgDn never skips a row.
    const page = Math.max(1, end - start - (endVisible ? 0 : 1));
    report?.({ maxStart: Math.max(0, maxStart - topRow), minStart: -topRow, endVisible, page });
    held = !endVisible && !card.gate.reached;
    shown = [...(start > 0 ? [note(`  ↑ ${start} more rows: PgUp`)] : []), ...body.slice(start, end)];
  } else {
    end = Math.max(0, body.length - Math.min(card.offset, Math.max(0, body.length - room)));
    shown = body.slice(Math.max(0, end - room), end);
    if (end - room > 0 && shown.length) shown = [note(`  ↑ ${end - room + 1} more rows: PgUp`), ...shown.slice(1)];
  }
  if (end < body.length && shown.length) shown = [...shown.slice(0, -1), note(`  ↓ ${body.length - end + 1} more rows: PgDn`)];
  const inputRowsShown: BodyRow[] = held ? [note(CARD_READ_ON), ...input.slice(1).map(() => ({ text: "" }))] : input;
  const row = (role: CardRowRole, item: BodyRow): CardRow => ({ role, text: item.text, ...(item.mark ? { mark: item.mark, lead: item.lead ?? 0 } : {}) });
  return [
    { role: "title", text: titleRule(card, width), tone },
    ...(shown.length ? shown : [{ text: "" }]).map((item) => row("body", item)),
    { role: "rule", text: "─".repeat(Math.max(1, width)) },
    ...inputRowsShown.map((item) => row(held ? "hint" : "input", held ? { text: item.text } : item)),
    { role: "hint", text: sliceToWidth(` ${hintText(card, held)}`, width) },
  ];
}

/** Finding 29: the open card's QR code (the last run of lines its writer marked as one, review F1) and the phrase line above it (the
 * address to copy). Undefined: no marked QR code in the card. */
export function cardQrBlock(card: CardView): { start: number; end: number; address?: string } | undefined {
  let end = card.body.length - 1;
  while (end >= 0 && !card.body[end]!.qr) end--;
  if (end < 0) return undefined;
  let start = end;
  while (start > 0 && card.body[start - 1]!.qr) start--;
  const address = card.body.slice(0, start).reverse().find((line) => line.role === "type")?.text;
  return { start, end, ...(address ? { address } : {}) };
}
/** Finding 29: the QR code must always be seen whole. While the host offers the view (review F1: `card.qrOffer`, only while the code's
 * own step is on) and the card frame (`frameRows`, scrolled to its end: PgUp never brings the view back) cannot show the whole code, the
 * screen draws this dedicated view instead, over the whole main column (`screenRows`): a heading, the address alone on its own line, the
 * code, and "Enter continues". A column too short even for that shows the address and says how tall the window must be. Undefined: not
 * offered, no QR code, or the frame shows it whole. */
export function cardQrRows(card: CardView, width: number, frameRows: number, screenRows: number, look: CardLook = DEFAULT_LOOK): CardRow[] | undefined {
  if (!card.qrOffer) return undefined;
  const qr = cardQrBlock(card);
  if (!qr) return undefined;
  const inner = Math.max(10, width - 2);
  const framed = cardFrameRows({ ...card, offset: 0 }, width, frameRows, undefined, look).filter((row) => row.role === "body").map((row) => row.text);
  const qrRows = card.body.slice(qr.start, qr.end + 1).flatMap((line) => bodyRows(line.text, true, inner).map((text) => `  ${text}`));
  // The frame shows the code whole when all its rows are drawn in order (no "more rows" note in between).
  const first = framed.indexOf(qrRows[0]!);
  if (first >= 0 && qrRows.every((text, index) => framed[first + index] === text)) return undefined;
  const tone = COCKPIT_CARD_TONE[card.meta.kind];
  const address = qr.address ? lineRows({ text: qr.address, pre: false, role: "type" }, width, inner, look)
    .map((item): CardRow => ({ role: "body", text: item.text, ...(item.mark ? { mark: item.mark, lead: item.lead ?? 0 } : {}) })) : [];
  const title: CardRow = { role: "title", text: titleRule(card, width), tone };
  const hint: CardRow = { role: "hint", text: sliceToWidth(` Enter continues${card.input ? "" : " · Esc stops waiting"}`, width) };
  const heading: CardRow = { role: "body", text: sliceToWidth("  Scan this QR code with your wallet app, or copy the address:", width) };
  const rows: CardRow[] = [title, heading, ...address, { role: "body", text: "" }, ...qrRows.map((text): CardRow => ({ role: "body", text })), hint];
  if (rows.length <= screenRows) return rows;
  const tall: CardRow = { role: "body", text: sliceToWidth(`  Make this window at least ${rows.length + 2} rows tall to see the QR code, or copy the address.`, width) };
  return [title, ...address, tall, hint].slice(-Math.max(1, screenRows));
}

/** T12: the one "Next:" line above the input: the card the code chose next (Ctrl+E opens it). */
export function cardChipRow(label: string, width: number): string {
  const tail = ". Press Ctrl+E to continue.";
  return sliceToWidth(`Next: ${truncateEnd(label, Math.max(4, width - 6 - displayWidth(tail)), "…")}${tail}`, width);
}
/** T12: the "Next:" line while nothing is waiting and the agent is armed. */
export function cardIdleRow(width: number): string { return sliceToWidth("Next: nothing to do. The agent is working.", width); }
/** T13 R4 (design section 4.4): the "Next:" line while the runner is not answering (OFFLINE); Ctrl+R takes the start path again. */
export const CARD_OFFLINE_NEXT = "Next: The runner is not answering. Press Ctrl+R to start it again.";
export function cardOfflineRow(width: number): string { return sliceToWidth(CARD_OFFLINE_NEXT, width); }

/** The card kind's tone as a palette role (theme.ts): the kind word carries the meaning without colour; colour is off with NO_COLOR. */
const ROLE: Readonly<Record<CockpitCardTone, CockpitRole>> = Object.freeze({ control: "control", caution: "caution", danger: "failure" });
/** Finding 31: the palette role of each owner-text role. */
const MARK_ROLE: Readonly<Record<OwnerTextRole, CockpitRole>> = Object.freeze({ type: "type", warn: "caution", ok: "confirmed" });
export function CardFrame({ rows, theme }: { rows: readonly CardRow[]; theme?: CockpitTheme }): React.ReactElement {
  const palette = theme ?? processCockpitTheme();
  return <Box flexDirection="column">
    {rows.map((row, index) => row.role === "title"
      ? <Text key={`card${index}`} {...palette.style(ROLE[row.tone ?? "control"])} bold>{row.text}</Text>
      : row.mark && row.text.length > (row.lead ?? 0)
        ? <Text key={`card${index}`}>{row.text.slice(0, row.lead ?? 0)}<Text {...palette.style(MARK_ROLE[row.mark])}>{row.text.slice(row.lead ?? 0)}</Text></Text>
        : <Text key={`card${index}`}>{row.text || " "}</Text>)}
  </Box>;
}
/** The rows' look from a theme (the chip glyph, colour on or off). */
export function cardLook(theme: CockpitTheme): CardLook { return { chip: theme.glyphs.chip, colors: theme.colors }; }
