// The prompt-line editing helpers shared by the cockpit, the local runner chat and the choice list.
import { displayWidth } from "./text-layout.js";

export function getPromptViewport(
  value: string,
  cursorIndex: number,
  maxWidth: number,
): { text: string; cursorIndex: number } {
  const chars = Array.from(value);
  const cursor = Math.min(Math.max(0, cursorIndex), chars.length);
  const width = Math.max(1, maxWidth);
  let start = Math.max(0, cursor - width + 1);
  let end = Math.min(chars.length, start + width);

  while (cursor > end) {
    start += 1;
    end += 1;
  }
  while (displayWidth(chars.slice(start, end).join("")) > width && start < cursor) {
    start += 1;
  }
  while (displayWidth(chars.slice(start, end).join("")) > width && end > cursor) {
    end -= 1;
  }

  return {
    text: chars.slice(start, end).join(""),
    cursorIndex: cursor - start,
  };
}

const CSI_FRAGMENT_PATTERN = /^(?:\[(?:5|6)(?:;\d+)?~?|\[(?:5|6)|(?:5|6)(?:;\d+)?~|\[\d*[A-Za-z~]|O[A-Za-z])$/;
const PROMPT_CURSOR = "▌";
export interface PromptEditorState {
  value: string;
  cursorIndex: number;
}

export interface PromptInputKey {
  return?: boolean;
  backspace?: boolean;
  delete?: boolean;
  leftArrow?: boolean;
  rightArrow?: boolean;
  upArrow?: boolean;
  downArrow?: boolean;
  home?: boolean;
  end?: boolean;
  escape?: boolean;
  tab?: boolean;
  ctrl?: boolean;
  meta?: boolean;
}

export function isTerminalControlInput(input: string): boolean {
  const value = input.replace(/[\r\n]/g, "");
  if (value.length === 0) return false;
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 32 || (code >= 127 && code <= 159)) return true;
  }
  return CSI_FRAGMENT_PATTERN.test(value);
}

function isBackspaceInput(input: string): boolean {
  return input === "\u0008" || input === "\u007f";
}

function isDeleteInput(input: string): boolean {
  const value = input.replace(/\u001b/g, "");
  return value === "[3~"
    || value === "3~"
    || /^\[3(?:;\d+)*~$/.test(value)
    || /^3(?:;\d+)*~$/.test(value);
}

function isBackspaceKey(input: string, key: PromptInputKey): boolean {
  if (key.backspace || isBackspaceInput(input)) return true;
  // In macOS terminals the physical Backspace key is often DEL/Delete at the
  // protocol layer. Keep Balchemy's prompt behavior simple: every erase key
  // removes the character left of the cursor.
  return key.delete === true || isDeleteInput(input);
}

export function isTranscriptPageUpInput(input: string): boolean {
  const value = input.replace(/\u001b/g, "");
  return value === "[5"
    || value === "[5~"
    || value === "5~"
    || /^\[5(?:;\d+)*~?$/.test(value)
    || /^5(?:;\d+)*~$/.test(value);
}

export function isTranscriptPageDownInput(input: string): boolean {
  const value = input.replace(/\u001b/g, "");
  return value === "[6"
    || value === "[6~"
    || value === "6~"
    || /^\[6(?:;\d+)*~?$/.test(value)
    || /^6(?:;\d+)*~$/.test(value);
}

export function applyPromptEditorInput(
  state: PromptEditorState,
  input: string,
  key: PromptInputKey,
): PromptEditorState {
  const chars = Array.from(state.value);
  const cursor = Math.min(Math.max(0, state.cursorIndex), chars.length);

  if (key.return) {
    return { value: chars.join(""), cursorIndex: cursor };
  }

  if (isBackspaceKey(input, key)) {
    if (cursor === 0) return { value: chars.join(""), cursorIndex: cursor };
    chars.splice(cursor - 1, 1);
    return { value: chars.join(""), cursorIndex: cursor - 1 };
  }

  if (key.leftArrow) {
    return {
      value: chars.join(""),
      cursorIndex: key.meta ? previousWordStart(chars, cursor) : Math.max(0, cursor - 1),
    };
  }

  if (key.rightArrow) {
    return {
      value: chars.join(""),
      cursorIndex: key.meta ? nextWordEnd(chars, cursor) : Math.min(chars.length, cursor + 1),
    };
  }

  if ((input === "a" && key.ctrl) || key.home) {
    return { value: chars.join(""), cursorIndex: 0 };
  }

  if ((input === "e" && key.ctrl) || key.end) {
    return { value: chars.join(""), cursorIndex: chars.length };
  }

  if (input === "u" && key.ctrl) {
    chars.splice(0, cursor);
    return { value: chars.join(""), cursorIndex: 0 };
  }

  if (input === "k" && key.ctrl) {
    chars.splice(cursor);
    return { value: chars.join(""), cursorIndex: cursor };
  }

  if (input === "w" && key.ctrl) {
    const start = previousWordStart(chars, cursor);
    chars.splice(start, cursor - start);
    return { value: chars.join(""), cursorIndex: start };
  }

  if (key.escape || key.tab || key.upArrow || key.downArrow || key.ctrl || key.meta) {
    return { value: chars.join(""), cursorIndex: cursor };
  }

  if (isTerminalControlInput(input)) {
    return { value: chars.join(""), cursorIndex: cursor };
  }

  const printable = input.replace(/[\r\n]+/g, " ");
  if (printable.length === 0) {
    return { value: chars.join(""), cursorIndex: cursor };
  }

  const inserted = Array.from(printable);
  chars.splice(cursor, 0, ...inserted);
  return { value: chars.join(""), cursorIndex: cursor + inserted.length };
}

function previousWordStart(chars: string[], cursor: number): number {
  let index = Math.max(0, cursor);
  while (index > 0 && /\s/.test(chars[index - 1] ?? "")) index -= 1;
  while (index > 0 && !/\s/.test(chars[index - 1] ?? "")) index -= 1;
  return index;
}

function nextWordEnd(chars: string[], cursor: number): number {
  let index = Math.min(chars.length, cursor);
  while (index < chars.length && /\s/.test(chars[index] ?? "")) index += 1;
  while (index < chars.length && !/\s/.test(chars[index] ?? "")) index += 1;
  return index;
}
