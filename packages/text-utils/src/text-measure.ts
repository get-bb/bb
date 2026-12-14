const WORD_SEGMENTER_LOCALE = "en";

const NON_PRINTABLE_ASCII = /[^\x20-\x7e]/u;

const WIDE_SCRIPT_PATTERN =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\p{Script=Yi}⺀-〾㈀-㏿︰-﹯！-｠￠-￦]/u;

const EMOJI_PATTERN =
  /^(?:\p{Emoji_Presentation}|\p{Emoji}\uFE0F|[#*0-9]\uFE0F?\u20E3)/u;

let wordSegmenter: Intl.Segmenter | null = null;
let graphemeSegmenter: Intl.Segmenter | null = null;

function words(text: string): Intl.Segments {
  wordSegmenter ??= new Intl.Segmenter(WORD_SEGMENTER_LOCALE, {
    granularity: "word",
  });
  return wordSegmenter.segment(text);
}

function graphemes(text: string): Intl.Segments {
  graphemeSegmenter ??= new Intl.Segmenter(WORD_SEGMENTER_LOCALE, {
    granularity: "grapheme",
  });
  return graphemeSegmenter.segment(text);
}

function graphemeWidth(grapheme: string): number {
  if (grapheme.length === 0) {
    return 0;
  }
  if (EMOJI_PATTERN.test(grapheme)) {
    return 2;
  }
  return WIDE_SCRIPT_PATTERN.test(grapheme) ? 2 : 1;
}

export function truncateWithEllipsis(
  text: string,
  maxWidth: number,
  ellipsis: "..." | "…" = "...",
): string {
  const prefix = truncateToWidth(text, maxWidth);
  if (prefix === text) return text;
  return truncateToWidth(prefix, maxWidth - ellipsis.length) + ellipsis;
}

export function countWords(text: string, options?: { limit: number }): number {
  if (options !== undefined && options.limit <= 0) return 0;
  let count = 0;
  for (const segment of words(text)) {
    if (segment.isWordLike) {
      count += 1;
      if (count === options?.limit) break;
    }
  }
  return count;
}

export function displayWidth(text: string): number {
  if (!NON_PRINTABLE_ASCII.test(text)) return text.length;
  let width = 0;
  for (const segment of graphemes(text)) {
    width += graphemeWidth(segment.segment);
  }
  return width;
}

export function truncateToWidth(text: string, maxWidth: number): string {
  if (maxWidth >= 0 && !NON_PRINTABLE_ASCII.test(text.slice(0, maxWidth + 1))) {
    return text.slice(0, maxWidth);
  }
  let width = 0;
  let end = 0;
  for (const segment of graphemes(text)) {
    const next = width + graphemeWidth(segment.segment);
    if (next > maxWidth) {
      break;
    }
    width = next;
    end = segment.index + segment.segment.length;
  }
  return text.slice(0, end);
}

export function truncateToWidthAtWordBoundary(
  text: string,
  maxWidth: number,
): string {
  const prefix = truncateToWidth(text, maxWidth);
  if (prefix === text) return text;

  let end = 0;
  for (const segment of words(text)) {
    if (!segment.isWordLike) {
      continue;
    }
    const candidateEnd = segment.index + segment.segment.length;
    if (candidateEnd > prefix.length) {
      break;
    }
    end = candidateEnd;
  }

  return end > 0 ? text.slice(0, end) : prefix;
}
