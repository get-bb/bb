import {
  experimental_findReferences,
  type experimental_MarkdownParseOptions,
  type experimental_MarkdownReference,
} from "@get-bb/plugin-sdk";
import {
  findPastedMentionCandidates,
  pastedThreadLinkAt,
  type PastedMention,
  type PastedMentionTarget,
  type ThreadLinkParser,
} from "./pasted-mention-candidates";

const PASTED_TEXT_PARSE_OPTIONS: experimental_MarkdownParseOptions = {
  breaks: true,
  directives: false,
  localFileLinks: false,
  sectionMentions: true,
};

function pastedMentionTarget(
  reference: experimental_MarkdownReference,
): PastedMentionTarget | null {
  switch (reference.kind) {
    case "thread":
      return { kind: "thread", threadId: reference.threadId };
    case "project":
      return { kind: "project", projectId: reference.projectId };
    case "section":
      return { kind: "section", sectionId: reference.sectionId };
    default:
      return null;
  }
}

export function findPastedMentions({
  text,
  parseLink,
}: {
  text: string;
  parseLink: ThreadLinkParser;
}): PastedMention[] {
  if (findPastedMentionCandidates({ text, parseLink }).length === 0) {
    return [];
  }

  const labels = experimental_findReferences(text, PASTED_TEXT_PARSE_OPTIONS);
  const links = labels.filter(
    (label) => label.syntax === "link" || label.syntax === "url",
  );
  return labels.flatMap((label): PastedMention[] => {
    if (label.inQuote) return [];
    if (label.syntax === "url") {
      if (label.reference.kind !== "url" || text[label.start] === "<") {
        return [];
      }
      const link = pastedThreadLinkAt({
        text,
        from: label.start,
        to: label.end,
        parseLink,
        allowMarkdownSuffix: false,
      });
      return link === null ? [] : [link];
    }
    if (
      label.syntax !== "text" ||
      links.some((link) => link.start <= label.start && link.end >= label.end)
    ) {
      return [];
    }
    const target = pastedMentionTarget(label.reference);
    return target === null
      ? []
      : [
          {
            trigger: text[label.start] === "@" ? "@" : null,
            from: label.start,
            to: label.end,
            text: text.slice(label.start, label.end),
            target,
          },
        ];
  });
}
