import type { Nodes, Parent, PhrasingContent, Text } from "mdast";
import type {} from "mdast-util-to-hast";
import { visit } from "unist-util-visit";
import type { PromptTextMention } from "@bb/domain";
import { positionBetween, valueOffsetResolver } from "./source-positions.js";
import { replaceTextMatches } from "./text-matches.js";

const SENTINEL_OPEN = String.fromCharCode(0xe000);
const SENTINEL_CLOSE = String.fromCharCode(0xe001);
const PROMPT_MENTION_PATTERN = new RegExp(
  `${SENTINEL_OPEN}(\\d+)${SENTINEL_CLOSE}`,
  "gu",
);

export const PROMPT_MENTION_HAST_NAME = "bb-prompt-mention";
export const PROMPT_MENTION_INDEX_PROPERTY = "dataMentionIndex";

function promptMentionSentinel(index: number): string {
  return `${SENTINEL_OPEN}${index}${SENTINEL_CLOSE}`;
}

export interface IndexedPromptMention {
  resource: PromptTextMention["resource"];
  serializedText: string;
}

export interface PromptMentionSubstitution {
  start: number;
  end: number;
  replacement: string;
}

interface SubstitutePromptMentionsResult {
  content: string;
  mentions: IndexedPromptMention[];
  substitutions: PromptMentionSubstitution[];
}

function normalizePromptTextMentions(
  mentions: readonly PromptTextMention[],
  textLength: number,
): PromptTextMention[] {
  return mentions
    .filter(
      (mention) =>
        mention.start >= 0 &&
        mention.end > mention.start &&
        mention.end <= textLength,
    )
    .sort((left, right) => left.start - right.start || left.end - right.end);
}

export function substitutePromptMentions(
  text: string,
  mentions: readonly PromptTextMention[],
): SubstitutePromptMentionsResult {
  const normalized = normalizePromptTextMentions(mentions, text.length);
  if (normalized.length === 0) {
    return { content: text, mentions: [], substitutions: [] };
  }

  const indexed: IndexedPromptMention[] = [];
  const substitutions: PromptMentionSubstitution[] = [];
  let content = "";
  let cursor = 0;
  for (const mention of normalized) {
    if (mention.start < cursor) {
      continue;
    }
    const replacement = promptMentionSentinel(indexed.length);
    content += text.slice(cursor, mention.start);
    content += replacement;
    substitutions.push({ start: mention.start, end: mention.end, replacement });
    indexed.push({
      resource: mention.resource,
      serializedText: text.slice(mention.start, mention.end),
    });
    cursor = mention.end;
  }
  content += text.slice(cursor);
  return { content, mentions: indexed, substitutions };
}

function promptMentionNode(index: number): Text {
  return {
    type: "text",
    value: "",
    data: {
      hName: PROMPT_MENTION_HAST_NAME,
      hProperties: { [PROMPT_MENTION_INDEX_PROPERTY]: index },
    },
  };
}

function splitTextNodeOnMentions(
  node: Text,
  source: string | null,
): PhrasingContent[] {
  const resolveOffset =
    source === null ? null : valueOffsetResolver(node, source);
  return replaceTextMatches(node, PROMPT_MENTION_PATTERN, (match) => {
    const index = match[1] === undefined ? Number.NaN : Number(match[1]);
    if (!Number.isInteger(index)) {
      return null;
    }
    const created = promptMentionNode(index);
    if (resolveOffset !== null && source !== null && node.position) {
      created.position = positionBetween(
        source,
        node.position,
        resolveOffset(match.index),
        resolveOffset(match.index + match[0].length),
      );
    }
    return created;
  });
}

export function remarkPromptMentions() {
  return (tree: Nodes, file: { value: unknown }): void => {
    const source = typeof file.value === "string" ? file.value : null;
    visit(tree, "text", (node: Text, index, parent: Parent | undefined) => {
      if (parent === undefined || index === undefined) {
        return;
      }
      const replacements = splitTextNodeOnMentions(node, source);
      if (replacements.length === 1 && replacements[0] === node) {
        return;
      }
      parent.children.splice(index, 1, ...replacements);
      return index + replacements.length;
    });
  };
}
