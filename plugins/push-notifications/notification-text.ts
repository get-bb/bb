import {
  experimental_markdownParagraphs as markdownParagraphs,
  experimental_referencesInText as referencesInText,
  experimental_sliceUtf16Head as sliceUtf16Head,
} from "@get-bb/plugin-sdk";

const REFERENCED_TITLE_MAX_LENGTH = 40;
const BLANK_LINE_PATTERN = /\n[ \t]*\r?\n/gu;
const PREFIX_DEPENDENT_SYNTAX_PATTERN = /\]:|\$\$/u;

export function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${sliceUtf16Head(text, maxLength - 1).trimEnd()}…`;
}

function isJsonContainer(text: string): boolean {
  if (!/^[[{]/u.test(text)) return false;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null;
  } catch {
    return false;
  }
}

function previewParagraph(markdown: string): string | null {
  for (const paragraph of markdownParagraphs(markdown)) {
    const text = paragraph.replace(/\s*\n\s*/gu, " ").trim();
    if (text.length > 0 && !isJsonContainer(text)) return text;
  }
  return null;
}

function blankLineEndAfter(markdown: string, position: number): number {
  BLANK_LINE_PATTERN.lastIndex = position;
  const match = BLANK_LINE_PATTERN.exec(markdown);
  return match === null ? markdown.length : match.index + match[0].length;
}

function firstParagraph(markdown: string): string {
  if (
    markdown.startsWith("---") ||
    PREFIX_DEPENDENT_SYNTAX_PATTERN.test(markdown)
  ) {
    return previewParagraph(markdown) ?? "";
  }
  let end = blankLineEndAfter(markdown, 0);
  for (;;) {
    const paragraph = previewParagraph(markdown.slice(0, end));
    if (paragraph !== null || end === markdown.length) return paragraph ?? "";
    end = blankLineEndAfter(markdown, end * 2);
  }
}

export async function notificationPreviewText(
  markdown: string,
  threadTitle: (threadId: string) => Promise<string | null>,
): Promise<string> {
  const text = firstParagraph(markdown);
  const references = referencesInText(text).flatMap((label) =>
    label.reference.kind === "thread"
      ? [{ ...label, threadId: label.reference.threadId }]
      : [],
  );
  if (references.length === 0) return text;
  const titles = new Map(
    await Promise.all(
      [...new Set(references.map((reference) => reference.threadId))].map(
        async (threadId) => [threadId, await threadTitle(threadId)] as const,
      ),
    ),
  );
  let preview = "";
  let cursor = 0;
  for (const reference of references) {
    const title = titles.get(reference.threadId);
    if (!title) continue;
    preview += `${text.slice(cursor, reference.start)}“${truncate(title, REFERENCED_TITLE_MAX_LENGTH)}”`;
    cursor = reference.end;
  }
  return preview + text.slice(cursor);
}
