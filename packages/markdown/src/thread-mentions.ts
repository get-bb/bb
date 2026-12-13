import type { InlineCode, Nodes, Parent, PhrasingContent, Text } from "mdast";
import type {} from "mdast-util-to-hast";
import {
  INLINE_MENTION_PATTERN,
  MESSAGE_SUFFIX_PATTERN,
  THREAD_MENTION_ID_PATTERN,
  isProjectId,
  isSectionId,
} from "./inline-mentions.js";
import { RAW_THREAD_ID_PATTERN } from "./raw-thread-ids.js";
import { visit } from "unist-util-visit";
import {
  PROJECT_MENTION_PREFIX,
  PROSE_MENTION_PATTERN,
  SECTION_MENTION_PREFIXES,
  THREAD_MENTION_PREFIX,
  isMentionBoundary,
  isMentionEndBoundary,
  parseMentionMatch,
  parseProseMentionMatch,
  type MentionBoundaryContext,
  type ParsedMention,
} from "./mentions.js";
import { positionBetween, valueOffsetResolver } from "./source-positions.js";
import { replaceTextMatches } from "./text-matches.js";

const CHARACTER_REFERENCE_PATTERN = /&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/iu;

export const THREAD_MENTION_HAST_NAME = "bb-thread-mention";
const THREAD_MENTION_THREAD_ID_PROPERTY = "dataThreadId";
const RAW_THREAD_ID_PROPERTY = "dataRawThreadId";
const RAW_THREAD_INLINE_CODE_PROPERTY = "dataRawThreadInlineCode";
const MESSAGE_SEQ_PROPERTY = "dataMessageSeq";
export const PROJECT_MENTION_HAST_NAME = "bb-project-mention";
const PROJECT_MENTION_PROJECT_ID_PROPERTY = "dataProjectId";
const RAW_PROJECT_ID_PROPERTY = "dataRawProjectId";
const RAW_PROJECT_INLINE_CODE_PROPERTY = "dataRawProjectInlineCode";
export const SECTION_MENTION_HAST_NAME = "bb-section-mention";
const SECTION_MENTION_SECTION_ID_PROPERTY = "dataSectionId";

interface ThreadMentionsOptions {
  sectionMentions: boolean;
}

type Position = NonNullable<Text["position"]>;

interface ThreadMentionNodeArgs {
  source: string;
  threadId: string;
  messageSeq: string | null;
  rawThreadId: boolean;
  rawThreadInlineCode: boolean;
}

function threadMentionNode({
  source,
  threadId,
  messageSeq,
  rawThreadId,
  rawThreadInlineCode,
}: ThreadMentionNodeArgs): Text {
  return {
    type: "text",
    value: source,
    data: {
      hName: THREAD_MENTION_HAST_NAME,
      hProperties: {
        [THREAD_MENTION_THREAD_ID_PROPERTY]: threadId,
        ...(messageSeq === null ? {} : { [MESSAGE_SEQ_PROPERTY]: messageSeq }),
        ...(rawThreadId ? { [RAW_THREAD_ID_PROPERTY]: threadId } : {}),
        ...(rawThreadInlineCode
          ? { [RAW_THREAD_INLINE_CODE_PROPERTY]: "true" }
          : {}),
      },
    },
  };
}

interface ProjectMentionNodeArgs {
  source: string;
  projectId: string;
  rawProjectId: boolean;
  rawProjectInlineCode: boolean;
}

function projectMentionNode({
  source,
  projectId,
  rawProjectId,
  rawProjectInlineCode,
}: ProjectMentionNodeArgs): Text {
  return {
    type: "text",
    value: source,
    data: {
      hName: PROJECT_MENTION_HAST_NAME,
      hProperties: {
        [PROJECT_MENTION_PROJECT_ID_PROPERTY]: projectId,
        ...(rawProjectId ? { [RAW_PROJECT_ID_PROPERTY]: projectId } : {}),
        ...(rawProjectInlineCode
          ? { [RAW_PROJECT_INLINE_CODE_PROPERTY]: "true" }
          : {}),
      },
    },
  };
}

function sectionMentionNode(source: string, sectionId: string): Text {
  return {
    type: "text",
    value: source,
    data: {
      hName: SECTION_MENTION_HAST_NAME,
      hProperties: { [SECTION_MENTION_SECTION_ID_PROPERTY]: sectionId },
    },
  };
}

function mentionNode(
  mention: ParsedMention,
  source: string,
  inlineCode: boolean,
  options: ThreadMentionsOptions,
): Text | null {
  switch (mention.kind) {
    case "project":
      return projectMentionNode({
        source,
        projectId: mention.projectId,
        rawProjectId: mention.raw,
        rawProjectInlineCode: inlineCode && mention.raw,
      });
    case "section":
      return options.sectionMentions
        ? sectionMentionNode(source, mention.sectionId)
        : null;
    case "thread":
      return threadMentionNode({
        source,
        threadId: mention.threadId,
        messageSeq: mention.messageSeq,
        rawThreadId: mention.raw,
        rawThreadInlineCode: inlineCode && mention.raw,
      });
  }
}

function collectPhrasingTextContexts(
  tree: Nodes,
): WeakMap<object, MentionBoundaryContext> {
  const contexts = new WeakMap<object, MentionBoundaryContext>();
  visit(tree, (node) => {
    if (
      node.type !== "paragraph" &&
      node.type !== "heading" &&
      node.type !== "tableCell"
    ) {
      return;
    }

    const leaves: Array<{ node: InlineCode | Text; offset: number }> = [];
    let visibleText = "";
    visit(node, (descendant) => {
      if (descendant.type === "text" || descendant.type === "inlineCode") {
        leaves.push({ node: descendant, offset: visibleText.length });
        visibleText += descendant.value;
        return;
      }
      if (descendant.type === "image" || descendant.type === "imageReference") {
        visibleText += descendant.alt ?? "";
        return;
      }
      if (descendant.type === "break") {
        visibleText += "\n";
      }
    });
    for (const leaf of leaves) {
      contexts.set(leaf.node, { offset: leaf.offset, text: visibleText });
    }
  });
  return contexts;
}

function splitTextNodeOnMentions(
  node: Text,
  context: MentionBoundaryContext | undefined,
  source: string | null,
  options: ThreadMentionsOptions,
): PhrasingContent[] {
  const resolveOffset =
    source === null ? null : valueOffsetResolver(node, source);
  return replaceTextMatches(node, PROSE_MENTION_PATTERN, (match) => {
    const mention = parseProseMentionMatch(match, node.value, context);
    if (mention === null) {
      return null;
    }
    const created = mentionNode(mention, match[0], false, options);
    if (created === null) {
      return null;
    }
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

interface ParsedTextDirective {
  attributes: unknown;
  children: unknown;
  name: string;
  position: Position | undefined;
  type: "textDirective";
}

function parseTextDirective(node: unknown): ParsedTextDirective | null {
  if (typeof node !== "object" || node === null) {
    return null;
  }
  const candidate = node as {
    attributes?: unknown;
    children?: unknown;
    name?: unknown;
    position?: Position;
    type?: unknown;
  };
  return candidate.type === "textDirective" &&
    typeof candidate.name === "string"
    ? {
        type: candidate.type,
        name: candidate.name,
        attributes: candidate.attributes,
        children: candidate.children,
        position: candidate.position,
      }
    : null;
}

function isUndecoratedTextDirective(directive: ParsedTextDirective): boolean {
  return (
    Array.isArray(directive.children) &&
    directive.children.length === 0 &&
    typeof directive.attributes === "object" &&
    directive.attributes !== null &&
    !Array.isArray(directive.attributes) &&
    Object.keys(directive.attributes).length === 0
  );
}

export function collectAuthoredMarkdownLinkNodes(tree: Nodes): WeakSet<object> {
  const linkNodes = new WeakSet<object>();
  visit(tree, (node) => {
    if (node.type !== "link" && node.type !== "linkReference") {
      return;
    }
    visit(node, (descendant) => {
      linkNodes.add(descendant);
    });
  });
  return linkNodes;
}

function directiveMessageSuffix(
  parent: Parent,
  index: number,
): { messageSeq: string; length: number } | null {
  const next = parent.children[index + 1];
  const match =
    next?.type === "text" ? MESSAGE_SUFFIX_PATTERN.exec(next.value) : null;
  return match === null || match[1] === undefined
    ? null
    : { messageSeq: match[1], length: match[0].length };
}

function isDirectiveMentionEndBoundary(
  parent: Parent,
  index: number,
  suffixLength: number,
): boolean {
  const next = parent.children[index + 1];
  return (
    next?.type !== "text" || isMentionEndBoundary(next.value, suffixLength)
  );
}

function markdownMayContainThreadMention(
  markdown: string,
  options: ThreadMentionsOptions,
): boolean {
  if (CHARACTER_REFERENCE_PATTERN.test(markdown)) {
    return true;
  }
  const unescaped = markdown.includes("\\")
    ? markdown.replaceAll("\\", "")
    : markdown;
  return (
    unescaped.includes(THREAD_MENTION_PREFIX) ||
    unescaped.includes("@proj") ||
    unescaped.search(RAW_THREAD_ID_PATTERN) !== -1 ||
    (options.sectionMentions &&
      SECTION_MENTION_PREFIXES.some((prefix) => unescaped.includes(prefix)))
  );
}

export function remarkThreadMentions(attached?: ThreadMentionsOptions) {
  const options: ThreadMentionsOptions = {
    sectionMentions: attached?.sectionMentions ?? false,
  };
  return (tree: Nodes, file: { value: unknown }): void => {
    const source = typeof file.value === "string" ? file.value : null;
    if (source !== null && !markdownMayContainThreadMention(source, options)) {
      return;
    }
    const authoredMarkdownLinkNodes = collectAuthoredMarkdownLinkNodes(tree);
    const phrasingTextContexts = collectPhrasingTextContexts(tree);
    visit(
      tree,
      "inlineCode",
      (node: InlineCode, index, parent: Parent | undefined) => {
        if (
          parent === undefined ||
          index === undefined ||
          authoredMarkdownLinkNodes.has(node)
        ) {
          return;
        }
        const match = INLINE_MENTION_PATTERN.exec(node.value);
        if (match === null) {
          return;
        }
        const context = phrasingTextContexts.get(node);
        const mention = parseMentionMatch(
          match,
          context?.text ?? node.value,
          context?.offset ?? 0,
          true,
        );
        if (mention === null) {
          return;
        }
        const created = mentionNode(mention, match[0], true, options);
        if (created === null) {
          return;
        }
        if (node.position !== undefined) {
          created.position = node.position;
        }
        parent.children.splice(index, 1, created);
        return index + 1;
      },
    );
    visit(tree, "text", (node: Text, index, parent: Parent | undefined) => {
      if (
        parent === undefined ||
        index === undefined ||
        node.data?.hName !== undefined ||
        authoredMarkdownLinkNodes.has(node)
      ) {
        return;
      }
      const replacements = splitTextNodeOnMentions(
        node,
        phrasingTextContexts.get(node),
        source,
        options,
      );
      if (replacements.length === 1 && replacements[0] === node) {
        return;
      }
      parent.children.splice(index, 1, ...replacements);
      return index + replacements.length;
    });
    visit(tree, (node, index, parent: Parent | undefined) => {
      const directive = parseTextDirective(node);
      if (
        directive === null ||
        index === undefined ||
        index === 0 ||
        parent === undefined ||
        !isUndecoratedTextDirective(directive) ||
        !THREAD_MENTION_ID_PATTERN.test(directive.name)
      ) {
        return;
      }
      const previous = parent.children[index - 1];
      if (previous?.type !== "text") {
        return;
      }
      const sectionPrefix = options.sectionMentions
        ? SECTION_MENTION_PREFIXES.find(
            (candidate) =>
              previous.value.endsWith(candidate) && isSectionId(directive.name),
          )
        : undefined;
      const prefix = previous.value.endsWith(THREAD_MENTION_PREFIX)
        ? THREAD_MENTION_PREFIX
        : previous.value.endsWith(PROJECT_MENTION_PREFIX) &&
            isProjectId(directive.name)
          ? PROJECT_MENTION_PREFIX
          : (sectionPrefix ?? null);
      if (prefix === null) {
        return;
      }
      const prefixStart = previous.value.length - prefix.length;
      const source = `${prefix}:${directive.name}`;
      const messageSuffix =
        prefix === THREAD_MENTION_PREFIX
          ? directiveMessageSuffix(parent, index)
          : null;
      if (
        !isMentionBoundary(previous.value, prefixStart) ||
        !isDirectiveMentionEndBoundary(
          parent,
          index,
          messageSuffix?.length ?? 0,
        ) ||
        authoredMarkdownLinkNodes.has(node)
      ) {
        const leadingText = previous.value.slice(0, prefixStart);
        const mentionText: Text = {
          type: "text",
          value: source,
        };
        if (leadingText.length === 0) {
          parent.children.splice(index - 1, 2, mentionText);
          return index;
        }
        previous.value = leadingText;
        parent.children.splice(index, 1, mentionText);
        return index + 1;
      }
      const mentionPosition =
        typeof file.value !== "string" ||
        previous.position?.end.offset === undefined ||
        directive.position?.end.offset === undefined
          ? undefined
          : positionBetween(
              file.value,
              previous.position,
              previous.position.end.offset - prefix.length,
              directive.position.end.offset + (messageSuffix?.length ?? 0),
            );
      previous.value = previous.value.slice(0, prefixStart);
      const next = parent.children[index + 1];
      if (messageSuffix !== null && next?.type === "text") {
        next.value = next.value.slice(messageSuffix.length);
      }
      const created =
        prefix === PROJECT_MENTION_PREFIX
          ? projectMentionNode({
              source,
              projectId: directive.name,
              rawProjectId: false,
              rawProjectInlineCode: false,
            })
          : prefix === sectionPrefix
            ? sectionMentionNode(source, directive.name)
            : threadMentionNode({
                source:
                  messageSuffix === null
                    ? source
                    : `${source}#msg=${messageSuffix.messageSeq}`,
                threadId: directive.name,
                messageSeq: messageSuffix?.messageSeq ?? null,
                rawThreadId: false,
                rawThreadInlineCode: false,
              });
      if (mentionPosition !== undefined) {
        created.position = mentionPosition;
      }
      parent.children.splice(index, 1, created);
      return index + 1;
    });
  };
}
