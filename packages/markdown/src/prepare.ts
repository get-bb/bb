import type { PromptTextMention } from "@bb/domain";
import { splitMarkdownFrontmatter } from "./frontmatter.js";
import { normalizeLocalFileMarkdownLinksWithEdits } from "./local-file-link-normalize.js";
import { normalizeMathFencesWithEdits } from "./math-fences.js";
import { normalizePromptBlockquoteBoundariesWithEdits } from "./prompt-blockquote-boundaries.js";
import {
  substitutePromptMentions,
  type IndexedPromptMention,
} from "./prompt-mentions.js";
import {
  composeSourceOffsetMaps,
  type SourceOffsetMap,
  type TextEdit,
} from "./source-offsets.js";

export interface PrepareMarkdownOptions {
  localFileLinks: boolean;
  promptMentions: readonly PromptTextMention[] | null;
}

export interface PreparedMarkdown {
  body: string;
  frontmatter: string | null;
  promptMentions: readonly IndexedPromptMention[] | null;
  toSourceOffset: SourceOffsetMap;
}

export function prepareMarkdown(
  content: string,
  { localFileLinks, promptMentions }: PrepareMarkdownOptions,
): PreparedMarkdown {
  const substitution =
    promptMentions === null
      ? null
      : substitutePromptMentions(content, promptMentions);
  const substituted = substitution?.content ?? content;
  const localFiles = localFileLinks
    ? normalizeLocalFileMarkdownLinksWithEdits(substituted)
    : { text: substituted, edits: [] };
  const blockquotes =
    promptMentions === null
      ? { text: localFiles.text, edits: [] }
      : normalizePromptBlockquoteBoundariesWithEdits(localFiles.text);
  const split = splitMarkdownFrontmatter(blockquotes.text);
  const frontmatterEdits: TextEdit[] =
    split.bodyOffset === 0
      ? []
      : [{ start: 0, end: split.bodyOffset, replacement: "" }];
  const math = normalizeMathFencesWithEdits(split.body);
  return {
    body: math.text,
    frontmatter: split.frontmatter,
    promptMentions: substitution?.mentions ?? null,
    toSourceOffset: composeSourceOffsetMaps([
      substitution?.substitutions ?? [],
      localFiles.edits,
      blockquotes.edits,
      frontmatterEdits,
      math.edits,
    ]),
  };
}
