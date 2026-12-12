import type { PromptTextMention } from "@bb/domain";
import type { Nodes, Root } from "mdast";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { prepareMarkdown, type PreparedMarkdown } from "./prepare.js";
import {
  PROMPT_MENTION_HAST_NAME,
  PROMPT_MENTION_INDEX_PROPERTY,
} from "./prompt-mentions.js";
import { labelReferences, type RemarkReferencesOptions } from "./references.js";
import type { MarkdownReferenceLabel } from "./reference-types.js";
import {
  markdownRemarkPlugins,
  type MarkdownRemarkPluginOptions,
} from "./remark-plugins.js";

export interface MarkdownParseOptions {
  breaks?: boolean;
  directives?: boolean;
  headingIds?: boolean;
  localFileLinks?: boolean;
  promptMentions?: readonly PromptTextMention[] | null;
  sectionMentions?: boolean;
  threadMentions?: boolean;
}

export type ResolvedMarkdownParseOptions = Required<MarkdownParseOptions>;

export function resolveMarkdownParseOptions(
  options: MarkdownParseOptions,
): ResolvedMarkdownParseOptions {
  return {
    breaks: options.breaks ?? false,
    directives: options.directives ?? true,
    headingIds: options.headingIds ?? false,
    localFileLinks: options.localFileLinks ?? true,
    promptMentions: options.promptMentions ?? null,
    sectionMentions: options.sectionMentions ?? false,
    threadMentions: options.threadMentions ?? true,
  };
}

export function prepareMarkdownForParse(
  text: string,
  options: ResolvedMarkdownParseOptions,
): PreparedMarkdown {
  return prepareMarkdown(text, {
    localFileLinks: options.localFileLinks,
    promptMentions: options.promptMentions,
  });
}

function createMarkdownProcessor(options: MarkdownRemarkPluginOptions) {
  return unified()
    .use(remarkParse)
    .use(markdownRemarkPlugins(options))
    .freeze();
}

const markdownProcessors = new Map<
  string,
  ReturnType<typeof createMarkdownProcessor>
>();

function markdownProcessor(options: ResolvedMarkdownParseOptions) {
  const pluginOptions: MarkdownRemarkPluginOptions = {
    breaks: options.breaks,
    directives: options.directives,
    headingIds: options.headingIds,
    promptMentions: options.promptMentions !== null,
    sectionMentions: options.sectionMentions,
    threadMentions: options.threadMentions,
  };
  const key = Object.values(pluginOptions).join();
  const cached = markdownProcessors.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const processor = createMarkdownProcessor(pluginOptions);
  markdownProcessors.set(key, processor);
  return processor;
}

export function parsePreparedMarkdown(
  prepared: PreparedMarkdown,
  options: ResolvedMarkdownParseOptions,
): Root {
  const processor = markdownProcessor(options);
  const tree = processor.parse(prepared.body);
  processor.runSync(tree, prepared.body);
  return tree;
}

function paragraphText(node: Nodes, prepared: PreparedMarkdown): string {
  switch (node.type) {
    case "text":
      return node.data?.hName === PROMPT_MENTION_HAST_NAME
        ? (prepared.promptMentions?.[
            Number(node.data.hProperties?.[PROMPT_MENTION_INDEX_PROPERTY])
          ]?.serializedText ?? "")
        : node.value;
    case "inlineCode":
    case "inlineMath":
      return node.value;
    case "break":
      return "\n";
    case "textDirective":
      return node.position?.start.offset === undefined ||
        node.position.end.offset === undefined
        ? ""
        : prepared.body.slice(
            node.position.start.offset,
            node.position.end.offset,
          );
    case "image":
    case "imageReference":
      return node.alt ?? "";
    default:
      return "children" in node
        ? node.children.map((child) => paragraphText(child, prepared)).join("")
        : "";
  }
}

export function markdownParagraphs(
  text: string,
  parseOptions: MarkdownParseOptions = {},
): string[] {
  const options = resolveMarkdownParseOptions(parseOptions);
  const prepared = prepareMarkdownForParse(text, options);
  const paragraphs: string[] = [];
  const visit = (node: Nodes): void => {
    if (node.type === "paragraph") {
      paragraphs.push(paragraphText(node, prepared));
      return;
    }
    if ("children" in node) {
      for (const child of node.children) visit(child);
    }
  };
  visit(parsePreparedMarkdown(prepared, options));
  return paragraphs;
}

export function referenceLabelOptions(
  prepared: PreparedMarkdown,
  options: ResolvedMarkdownParseOptions,
): RemarkReferencesOptions {
  return {
    localFileLinks: options.localFileLinks,
    promptMentions: prepared.promptMentions,
    threadMentions: options.threadMentions,
    toSourceOffset: prepared.toSourceOffset,
  };
}

export function findReferences(
  text: string,
  parseOptions: MarkdownParseOptions = {},
): MarkdownReferenceLabel[] {
  const options = resolveMarkdownParseOptions(parseOptions);
  const prepared = prepareMarkdownForParse(text, options);
  const labels: MarkdownReferenceLabel[] = [];
  labelReferences(
    parsePreparedMarkdown(prepared, options),
    prepared.body,
    referenceLabelOptions(prepared, options),
    (_node, label) => {
      labels.push(label);
    },
  );
  return labels;
}
