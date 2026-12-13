import {
  PROSE_MENTION_PATTERN,
  parseProseMentionMatch,
  type ParsedMention,
} from "./mentions.js";
import type {
  MarkdownReference,
  MarkdownReferenceLabel,
} from "./reference-types.js";

export function referenceForMention(mention: ParsedMention): MarkdownReference {
  switch (mention.kind) {
    case "project":
      return { kind: "project", projectId: mention.projectId };
    case "section":
      return { kind: "section", sectionId: mention.sectionId };
    case "thread":
      return {
        kind: "thread",
        threadId: mention.threadId,
        messageSeq:
          mention.messageSeq === null ? null : Number(mention.messageSeq),
      };
  }
}

export function referencesInText(text: string): MarkdownReferenceLabel[] {
  const labels: MarkdownReferenceLabel[] = [];
  for (const match of text.matchAll(PROSE_MENTION_PATTERN)) {
    const mention = parseProseMentionMatch(match, text, undefined);
    if (mention === null) {
      continue;
    }
    labels.push({
      reference: referenceForMention(mention),
      syntax: "text",
      label: match[0],
      start: match.index,
      end: match.index + match[0].length,
      inQuote: false,
    });
  }
  return labels;
}
