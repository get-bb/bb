import type { PromptTextMention } from "@bb/domain";
import type { Root } from "mdast";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { prepareMarkdown } from "./prepare.js";
import {
  collectReferenceLabels,
  remarkReferences,
  type MarkdownReferenceLabel,
} from "./references.js";
import { markdownRemarkPlugins } from "./remark-plugins.js";

export interface MarkdownParseOptions {
  breaks: boolean;
  directives: boolean;
  headingIds: boolean;
  localFileLinks: boolean;
  promptMentions: readonly PromptTextMention[] | null;
  threadMentions: boolean;
}

export function parseMarkdown(
  text: string,
  options: MarkdownParseOptions,
): Root {
  const prepared = prepareMarkdown(text, {
    localFileLinks: options.localFileLinks,
    promptMentions: options.promptMentions,
  });
  const processor = unified()
    .use(remarkParse)
    .use(
      markdownRemarkPlugins({
        breaks: options.breaks,
        directives: options.directives,
        headingIds: options.headingIds,
        promptMentions: options.promptMentions !== null,
        threadMentions: options.threadMentions,
      }),
    )
    .use(remarkReferences, {
      localFileLinks: options.localFileLinks,
      promptMentions: prepared.promptMentions,
      threadMentions: options.threadMentions,
      toSourceOffset: prepared.toSourceOffset,
    });
  const tree = processor.parse(prepared.body);
  processor.runSync(tree, prepared.body);
  return tree;
}

export function findReferences(
  text: string,
  options: MarkdownParseOptions,
): MarkdownReferenceLabel[] {
  return collectReferenceLabels(parseMarkdown(text, options));
}
