import {
  experimental_findReferences,
  type experimental_MarkdownParseOptions,
} from "@get-bb/plugin-sdk";
import {
  findPastedThreadLinkCandidates,
  pastedThreadLinkAt,
  type PastedThreadLink,
  type ThreadLinkParser,
} from "./pasted-thread-link-candidates";

const PASTED_TEXT_PARSE_OPTIONS: experimental_MarkdownParseOptions = {
  breaks: true,
  directives: false,
  localFileLinks: false,
  threadMentions: false,
};

export function findPastedThreadLinks({
  text,
  parseLink,
}: {
  text: string;
  parseLink: ThreadLinkParser;
}): PastedThreadLink[] {
  if (
    findPastedThreadLinkCandidates({
      text,
      parseLink,
      offset: 0,
      allowMarkdownSuffix: true,
    }).length === 0
  ) {
    return [];
  }

  return experimental_findReferences(text, PASTED_TEXT_PARSE_OPTIONS).flatMap(
    (label) => {
      if (
        label.reference.kind !== "url" ||
        label.syntax !== "url" ||
        label.inQuote ||
        text[label.start] === "<"
      ) {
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
    },
  );
}
