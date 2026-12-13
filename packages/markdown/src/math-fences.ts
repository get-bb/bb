import {
  isMarkdownFenceClose,
  type MarkdownFence,
  parseMarkdownFenceStart,
  trimMarkdownLineCarriageReturn,
} from "./prompt-blockquote-boundaries.js";
import type { EditedText, TextEdit } from "./source-offsets.js";

const OPEN_WITH_META_PATTERN = /^( {0,3})\$\$[ \t]*([^$]+?)[ \t]*$/u;
export const BARE_FENCE_PATTERN = /^( {0,3})\$\$[ \t]*$/u;
export const TRAILING_CLOSE_PATTERN = /^(.*?[^$\s])[ \t]*\$\$[ \t]*$/u;

interface MathFenceClose {
  index: number;
  tex: string | null;
}

function findMathFenceClose(
  lines: readonly string[],
  from: number,
): MathFenceClose | null {
  for (let index = from; index < lines.length; index += 1) {
    const line = trimMarkdownLineCarriageReturn(lines[index] ?? "");
    if (parseMarkdownFenceStart(line) !== null) {
      return null;
    }
    if (BARE_FENCE_PATTERN.test(line)) {
      return { index, tex: null };
    }
    const trailing = TRAILING_CLOSE_PATTERN.exec(line);
    if (trailing !== null) {
      return { index, tex: trailing[1]! };
    }
  }
  return null;
}

export function normalizeMathFencesWithEdits(markdown: string): EditedText {
  if (!markdown.includes("$$")) {
    return { text: markdown, edits: [] };
  }
  const lines = markdown.split("\n");
  const lineStarts: number[] = [];
  let lineStart = 0;
  for (const line of lines) {
    lineStarts.push(lineStart);
    lineStart += line.length + 1;
  }
  const normalized: string[] = [];
  const edits: TextEdit[] = [];
  let activeFence: MarkdownFence | null = null;
  let index = 0;
  while (index < lines.length) {
    const rawLine = lines[index] ?? "";
    const line = trimMarkdownLineCarriageReturn(rawLine);
    if (activeFence !== null) {
      normalized.push(rawLine);
      if (isMarkdownFenceClose(line, activeFence)) {
        activeFence = null;
      }
      index += 1;
      continue;
    }
    activeFence = parseMarkdownFenceStart(line);
    if (activeFence !== null) {
      normalized.push(rawLine);
      index += 1;
      continue;
    }

    const open =
      OPEN_WITH_META_PATTERN.exec(line) ?? BARE_FENCE_PATTERN.exec(line);
    const close = open === null ? null : findMathFenceClose(lines, index + 1);
    if (open === null || close === null) {
      normalized.push(rawLine);
      index += 1;
      continue;
    }

    const blockStart = normalized.length;
    const indent = open[1]!;
    normalized.push(`${indent}$$`);
    if (open[2] !== undefined) {
      normalized.push(`${indent}${open[2]}`);
    }
    for (let body = index + 1; body < close.index; body += 1) {
      normalized.push(lines[body] ?? "");
    }
    if (close.tex !== null) {
      normalized.push(close.tex);
    }
    normalized.push(`${indent}$$`);
    const start = lineStarts[index] ?? 0;
    const end =
      (lineStarts[close.index] ?? 0) + (lines[close.index] ?? "").length;
    const replacement = normalized.slice(blockStart).join("\n");
    if (replacement !== markdown.slice(start, end)) {
      edits.push({ start, end, replacement });
    }
    index = close.index + 1;
  }
  const result = normalized.join("\n");
  return result === markdown
    ? { text: markdown, edits: [] }
    : { text: result, edits };
}

export function normalizeMathFences(markdown: string): string {
  return normalizeMathFencesWithEdits(markdown).text;
}
