import { sliceUtf16Head } from "./utf16.js";

const TRUNCATION_MARKER_END = " more characters truncated]";

export function endsWithTruncationMarker(value: string): boolean {
  return value.endsWith(TRUNCATION_MARKER_END);
}

export function truncateWithMarker(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }
  const head = sliceUtf16Head(value, maxChars);
  const dropped = (value.length - head.length).toLocaleString("en-US");
  return `${head}\n…[${dropped}${TRUNCATION_MARKER_END}`;
}
