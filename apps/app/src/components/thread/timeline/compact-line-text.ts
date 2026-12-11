import type { PromptTextMention } from "@bb/domain";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

interface MarkdownNode {
  type: string;
  value?: string;
  alt?: string | null;
  children?: MarkdownNode[];
}

const markdownParser = unified().use(remarkParse).use(remarkGfm);

function markdownNodeText(node: MarkdownNode): string {
  if (node.type === "html") return "";
  if (node.type === "image") return node.alt ?? "";
  if (node.type === "break") return " ";
  if (typeof node.value === "string") return node.value;
  return (node.children ?? []).map(markdownNodeText).join("");
}

export function compactLineText(
  text: string,
  mentions: readonly PromptTextMention[],
): string {
  let source = text;
  for (const mention of [...mentions].sort((a, b) => b.start - a.start)) {
    source =
      source.slice(0, mention.start) +
      mention.resource.label +
      source.slice(mention.end);
  }
  const tree: MarkdownNode = markdownParser.parse(source);
  return markdownNodeText(tree).replace(/\s+/gu, " ").trim();
}

const NON_PROSE_LINE = /^(?:```|~~~|<[A-Za-z!/]|\|)/u;
const FENCE_LINE = /^(?:```|~~~)/u;
const LEADING_TASK_KEY = /^[A-Z][A-Z0-9]*-\d+(?![A-Za-z0-9-])/u;

export function compactLineStart(text: string): number {
  const lines = text.split(/(?<=\n)/u);
  if (!NON_PROSE_LINE.test(lines[0]?.trim() ?? "")) return 0;
  let inFence = false;
  let offset = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (FENCE_LINE.test(trimmed)) {
      inFence = !inFence;
    } else if (!inFence && trimmed !== "" && !NON_PROSE_LINE.test(trimmed)) {
      return offset;
    }
    offset += line.length;
  }
  return 0;
}

export function lineStartsWithSenderTaskKey(
  text: string,
  senderTitle: string,
): boolean {
  const key = LEADING_TASK_KEY.exec(senderTitle.trim())?.[0];
  if (key === undefined) return false;
  const line = text.trimStart();
  const keyed = line.startsWith("[tasks]")
    ? line.slice("[tasks]".length).trimStart()
    : line;
  return LEADING_TASK_KEY.exec(keyed)?.[0] === key;
}
