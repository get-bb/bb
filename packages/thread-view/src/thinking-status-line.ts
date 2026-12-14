const FENCE_RE = /^\s*(?:```|~~~)/u;
const ATX_HEADING_RE = /^#{1,6}\s+(.+?)(?:\s+#+)?$/u;
const BOLD_HEADING_RE = /^\*\*(.+?)\*\*:?$/u;
const UNDERLINE_BOLD_HEADING_RE = /^__(.+?)__:?(?:\s*)$/u;
const UNCLOSED_BOLD_PREFIX_RE = /^(?:\*\*|__)(?!.*(?:\*\*|__))/u;
const LIST_OR_QUOTE_PREFIX_RE = /^(?:>+\s*|[-*+]\s+|\d+[.)]\s+)/u;
const INLINE_IMAGE_RE = /!\[([^\]]*)\]\([^)]*\)/gu;
const INLINE_LINK_RE = /\[([^\]]+)\]\([^)]*\)/gu;
const INLINE_CODE_RE = /`([^`\n]+)`/gu;
const INLINE_BOLD_STAR_RE = /\*\*([^\n]+?)\*\*/gu;
const INLINE_BOLD_UNDERSCORE_RE = /(?<!\w)__([^\n]+?)__(?!\w)/gu;
const INLINE_ITALIC_STAR_RE = /\*([^\s*][^\n*]*?[^\s*]|[^\s*])\*/gu;
const INLINE_ITALIC_UNDERSCORE_RE =
  /(?<!\w)_([^\s_][^\n_]*?[^\s_]|[^\s_])_(?!\w)/gu;
const HAS_WORD_CHAR_RE = /[\p{L}\p{N}]/u;

function cleanThinkingLine(raw: string): string | null {
  let line = raw.trim();
  while (LIST_OR_QUOTE_PREFIX_RE.test(line)) {
    line = line.replace(LIST_OR_QUOTE_PREFIX_RE, "").trim();
  }
  const atx = ATX_HEADING_RE.exec(line);
  if (atx !== null) {
    line = (atx[1] ?? "").trim();
  }
  line = line
    .replace(INLINE_IMAGE_RE, "$1")
    .replace(INLINE_LINK_RE, "$1")
    .replace(INLINE_CODE_RE, "$1")
    .replace(INLINE_BOLD_STAR_RE, "$1")
    .replace(INLINE_BOLD_UNDERSCORE_RE, "$1")
    .replace(INLINE_ITALIC_STAR_RE, "$1")
    .replace(INLINE_ITALIC_UNDERSCORE_RE, "$1")
    .replace(/\s+/gu, " ")
    .trim();

  if (line.length === 0 || !HAS_WORD_CHAR_RE.test(line)) {
    return null;
  }
  return line;
}

function extractStandaloneHeading(trimmedLine: string): string | null {
  const atx = ATX_HEADING_RE.exec(trimmedLine);
  if (atx !== null) {
    return cleanThinkingLine(atx[1] ?? "");
  }
  const bold = BOLD_HEADING_RE.exec(trimmedLine);
  if (bold !== null) {
    const inner = bold[1] ?? "";
    if (!inner.includes("**")) {
      return cleanThinkingLine(inner);
    }
  }
  const underlineBold = UNDERLINE_BOLD_HEADING_RE.exec(trimmedLine);
  if (underlineBold !== null) {
    const inner = underlineBold[1] ?? "";
    if (!inner.includes("__")) {
      return cleanThinkingLine(inner);
    }
  }
  return null;
}

export function extractThinkingStatusLine(
  text: string | null | undefined,
): string | null {
  if (text === null || text === undefined) {
    return null;
  }
  if (
    !text.includes("#") &&
    !text.includes("*") &&
    !text.includes("_") &&
    !text.includes("\r")
  ) {
    const first = text.trimStart().split("\n", 1)[0] ?? "";
    if (!FENCE_RE.test(first)) {
      const status = cleanThinkingLine(first);
      if (status !== null) return status;
    }
  }
  const normalized = text.replace(/\r\n?/gu, "\n");
  const lines = normalized.split("\n");

  let inFence = false;
  let latestHeading: string | null = null;
  let firstLine: string | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed.length === 0) {
      continue;
    }
    if (FENCE_RE.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      continue;
    }

    const heading = extractStandaloneHeading(trimmed);
    if (heading !== null) {
      latestHeading = heading;
    }

    if (firstLine === null) {
      const isIncompleteStreamingHeading =
        i === lines.length - 1 && UNCLOSED_BOLD_PREFIX_RE.test(trimmed);
      if (!isIncompleteStreamingHeading) {
        firstLine = heading ?? cleanThinkingLine(trimmed);
      }
    }
  }

  return latestHeading ?? firstLine;
}
