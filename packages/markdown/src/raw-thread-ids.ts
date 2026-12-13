import { RAW_THREAD_ID_PATTERN_SOURCE } from "@bb/domain";
import { isRawThreadIdBoundary, isRawThreadIdEndBoundary } from "./mentions.js";

export const RAW_THREAD_ID_PATTERN = new RegExp(
  RAW_THREAD_ID_PATTERN_SOURCE,
  "gu",
);

export interface RawThreadIdTextSegment {
  rawThreadId: string | null;
  text: string;
}

export function splitRawThreadIdsInText(
  text: string,
): RawThreadIdTextSegment[] {
  RAW_THREAD_ID_PATTERN.lastIndex = 0;
  const segments: RawThreadIdTextSegment[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = RAW_THREAD_ID_PATTERN.exec(text)) !== null) {
    const matchEnd = match.index + match[0].length;
    if (
      !isRawThreadIdBoundary(text, match.index) ||
      !isRawThreadIdEndBoundary(text, matchEnd)
    ) {
      continue;
    }
    if (match.index > cursor) {
      segments.push({
        rawThreadId: null,
        text: text.slice(cursor, match.index),
      });
    }
    segments.push({ rawThreadId: match[0], text: match[0] });
    cursor = matchEnd;
  }
  if (segments.length === 0) {
    return [{ rawThreadId: null, text }];
  }
  if (cursor < text.length) {
    segments.push({ rawThreadId: null, text: text.slice(cursor) });
  }
  return segments;
}
