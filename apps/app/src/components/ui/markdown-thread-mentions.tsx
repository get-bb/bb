import { createContext, useContext, type ReactNode } from "react";
import type { InlineCode, Nodes, Parent, PhrasingContent, Text } from "mdast";
import type {} from "mdast-util-to-hast";
import { visit } from "unist-util-visit";
import {
  GENERATED_ID_ALPHABET,
  GENERATED_ID_SUFFIX_LENGTH,
  PERSONAL_PROJECT_ID,
  isRawThreadId,
  RAW_THREAD_ID_PATTERN_SOURCE,
  type PromptMentionResource,
  type PromptTextMention,
} from "@bb/domain";
import {
  MessageMentionPill,
  PromptMentionPill,
  resolveThreadMentionResource,
} from "@/components/thread/timeline/ConversationMessageMentions.js";
import {
  isMentionBoundary,
  isMentionEndBoundary,
  isRawThreadIdBoundary,
  isRawThreadIdEndBoundary,
  unresolvedProjectMentionResource,
  useProjectMentionResource,
  useRawThreadMentionResource,
  useSidebarThreadMentionResource,
  useThreadMentionResource,
} from "@/components/thread/ThreadTitleMentions.js";
import { replaceTextMatches } from "./markdown-text-matches.js";

const THREAD_MENTION_PREFIX = "@thread";
const PROJECT_MENTION_PREFIX = "@project";
const THREAD_MENTION_ID_PATTERN = /^[A-Za-z0-9_-]+$/u;
const PROJECT_ID_SOURCE = `(?:${PERSONAL_PROJECT_ID}|proj_[${GENERATED_ID_ALPHABET}]{${GENERATED_ID_SUFFIX_LENGTH}})`;
const PROJECT_ID_PATTERN = new RegExp(`^${PROJECT_ID_SOURCE}$`, "u");
const MESSAGE_SEQUENCE_SOURCE = "0|[1-9]\\d*";
const MESSAGE_SUFFIX_PATTERN = new RegExp(
  `^#msg=(${MESSAGE_SEQUENCE_SOURCE})`,
  "u",
);
const MENTION_SOURCE = [
  `${THREAD_MENTION_PREFIX}:(?<thread>[A-Za-z0-9_-]+)(?:#msg=(?<message>${MESSAGE_SEQUENCE_SOURCE}))?`,
  `@(?<shortThread>${RAW_THREAD_ID_PATTERN_SOURCE})(?:#msg=(?<shortMessage>${MESSAGE_SEQUENCE_SOURCE}))?`,
  `(?<rawThread>${RAW_THREAD_ID_PATTERN_SOURCE})`,
  `${PROJECT_MENTION_PREFIX}:(?<project>${PROJECT_ID_SOURCE})`,
  `@(?<shortProject>${PROJECT_ID_SOURCE})`,
].join("|");
const PROSE_MENTION_PATTERN = new RegExp(MENTION_SOURCE, "gu");
const INLINE_MENTION_PATTERN = new RegExp(`^(?:${MENTION_SOURCE})$`, "u");
const RAW_THREAD_ID_PATTERN = new RegExp(RAW_THREAD_ID_PATTERN_SOURCE, "gu");
const CHARACTER_REFERENCE_PATTERN = /&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/iu;

const THREAD_MENTION_HAST_NAME = "bb-thread-mention";
const THREAD_MENTION_THREAD_ID_PROPERTY = "dataThreadId";
const RAW_THREAD_ID_PROPERTY = "dataRawThreadId";
const RAW_THREAD_INLINE_CODE_PROPERTY = "dataRawThreadInlineCode";
const MESSAGE_SEQ_PROPERTY = "dataMessageSeq";
const PROJECT_MENTION_HAST_NAME = "bb-project-mention";
const PROJECT_MENTION_PROJECT_ID_PROPERTY = "dataProjectId";
const RAW_PROJECT_ID_PROPERTY = "dataRawProjectId";
const RAW_PROJECT_INLINE_CODE_PROPERTY = "dataRawProjectInlineCode";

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

interface PhrasingTextContext {
  offset: number;
  text: string;
}

function collectPhrasingTextContexts(
  tree: Nodes,
): WeakMap<object, PhrasingTextContext> {
  const contexts = new WeakMap<object, PhrasingTextContext>();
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

function mentionNodeFromMatch(
  match: RegExpExecArray,
  boundaryText: string,
  boundaryStart: number,
  inlineCode: boolean,
): Text | null {
  const {
    thread,
    shortThread,
    rawThread,
    message,
    shortMessage,
    project,
    shortProject,
  } = match.groups ?? {};
  const source = match[0];
  const threadId = thread ?? shortThread ?? rawThread;
  const lookupRawId = shortThread !== undefined || rawThread !== undefined;
  const boundaryEnd = boundaryStart + source.length;
  if (
    !(lookupRawId ? isRawThreadIdBoundary : isMentionBoundary)(
      boundaryText,
      boundaryStart,
    ) ||
    !(lookupRawId ? isRawThreadIdEndBoundary : isMentionEndBoundary)(
      boundaryText,
      boundaryEnd,
    )
  ) {
    return null;
  }
  const projectId = project ?? shortProject;
  if (projectId !== undefined) {
    return projectMentionNode({
      source,
      projectId,
      rawProjectId: shortProject !== undefined,
      rawProjectInlineCode: inlineCode && shortProject !== undefined,
    });
  }
  if (threadId === undefined || (inlineCode && !isRawThreadId(threadId))) {
    return null;
  }
  return threadMentionNode({
    source,
    threadId,
    messageSeq: message ?? shortMessage ?? null,
    rawThreadId: lookupRawId,
    rawThreadInlineCode: inlineCode && lookupRawId,
  });
}

function splitTextNodeOnMentions(
  node: Text,
  context: PhrasingTextContext | undefined,
): PhrasingContent[] {
  return replaceTextMatches(node, PROSE_MENTION_PATTERN, (match) => {
    const needsRawIdBoundaries =
      match.groups?.rawThread !== undefined ||
      match.groups?.shortThread !== undefined;
    const boundaries = needsRawIdBoundaries ? context : undefined;
    return mentionNodeFromMatch(
      match,
      boundaries?.text ?? node.value,
      (boundaries?.offset ?? 0) + match.index,
      false,
    );
  });
}

interface ParsedTextDirective {
  attributes: unknown;
  children: unknown;
  name: string;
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
    type?: unknown;
  };
  return candidate.type === "textDirective" &&
    typeof candidate.name === "string"
    ? {
        type: candidate.type,
        name: candidate.name,
        attributes: candidate.attributes,
        children: candidate.children,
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

function collectAuthoredMarkdownLinkNodes(tree: Nodes): WeakSet<object> {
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

interface RawThreadIdTextSegment {
  rawThreadId: string | null;
  text: string;
}

export function splitRawThreadIdsInText(
  text: string,
): RawThreadIdTextSegment[] {
  RAW_THREAD_ID_PATTERN.lastIndex = 0;
  const segments: RawThreadIdTextSegment[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = RAW_THREAD_ID_PATTERN.exec(text)) !== null) {
    const matchEnd = match.index + match[0].length;
    if (
      !isRawThreadIdBoundary(text, match.index) ||
      !isRawThreadIdEndBoundary(text, matchEnd)
    ) {
      continue;
    }
    if (match.index > cursor) {
      segments.push({
        rawThreadId: null,
        text: text.slice(cursor, match.index),
      });
    }
    segments.push({ rawThreadId: match[0], text: match[0] });
    cursor = matchEnd;
  }
  if (segments.length === 0) {
    return [{ rawThreadId: null, text }];
  }
  if (cursor < text.length) {
    segments.push({ rawThreadId: null, text: text.slice(cursor) });
  }
  return segments;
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

function markdownMayContainThreadMention(markdown: string): boolean {
  if (CHARACTER_REFERENCE_PATTERN.test(markdown)) {
    return true;
  }
  const unescaped = markdown.includes("\\")
    ? markdown.replaceAll("\\", "")
    : markdown;
  return (
    unescaped.includes(THREAD_MENTION_PREFIX) ||
    unescaped.includes("@proj") ||
    unescaped.search(RAW_THREAD_ID_PATTERN) !== -1
  );
}

export function remarkThreadMentions() {
  return (tree: Nodes, file: { value: unknown }): void => {
    if (
      typeof file.value === "string" &&
      !markdownMayContainThreadMention(file.value)
    ) {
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
        const mention = mentionNodeFromMatch(
          match,
          context?.text ?? node.value,
          context?.offset ?? 0,
          true,
        );
        if (mention === null) {
          return;
        }
        parent.children.splice(index, 1, mention);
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
      const prefix = previous.value.endsWith(THREAD_MENTION_PREFIX)
        ? THREAD_MENTION_PREFIX
        : previous.value.endsWith(PROJECT_MENTION_PREFIX) &&
            PROJECT_ID_PATTERN.test(directive.name)
          ? PROJECT_MENTION_PREFIX
          : null;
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
      previous.value = previous.value.slice(0, prefixStart);
      const next = parent.children[index + 1];
      if (messageSuffix !== null && next?.type === "text") {
        next.value = next.value.slice(messageSuffix.length);
      }
      parent.children.splice(
        index,
        1,
        prefix === PROJECT_MENTION_PREFIX
          ? projectMentionNode({
              source,
              projectId: directive.name,
              rawProjectId: false,
              rawProjectInlineCode: false,
            })
          : threadMentionNode({
              source:
                messageSuffix === null
                  ? source
                  : `${source}#msg=${messageSuffix.messageSeq}`,
              threadId: directive.name,
              messageSeq: messageSuffix?.messageSeq ?? null,
              rawThreadId: false,
              rawThreadInlineCode: false,
            }),
      );
      return index + 1;
    });
  };
}

interface ThreadMentionElementProps {
  children?: ReactNode;
  "data-message-seq"?: string;
  "data-raw-thread-id"?: string;
  "data-raw-thread-inline-code"?: string;
  "data-thread-id"?: string;
}

interface ProjectMentionElementProps {
  children?: ReactNode;
  "data-project-id"?: string;
  "data-raw-project-id"?: string;
  "data-raw-project-inline-code"?: string;
}

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "bb-thread-mention": ThreadMentionElementProps;
      "bb-project-mention": ProjectMentionElementProps;
    }
  }
}

export const EMPTY_THREAD_MENTIONS: readonly PromptTextMention[] = [];

export const ThreadMentionsContext = createContext<
  readonly PromptTextMention[]
>(EMPTY_THREAD_MENTIONS);

function UnresolvedMentionText({
  inlineCode,
  source,
}: {
  inlineCode: boolean;
  source: ReactNode;
}) {
  return inlineCode ? (
    <code className="rounded bg-muted/70 px-1.5 py-0.5 font-mono text-xs">
      {source}
    </code>
  ) : (
    source
  );
}

function RawThreadMentionPillWithQuery({
  inlineCode,
  messageSeq,
  source,
  threadId,
}: {
  inlineCode: boolean;
  messageSeq: number | null;
  source: string;
  threadId: string;
}) {
  const resource = useRawThreadMentionResource(threadId);
  if (resource === null) {
    return <UnresolvedMentionText inlineCode={inlineCode} source={source} />;
  }
  if (messageSeq !== null) {
    return (
      <MessageMentionPill
        messageSeq={messageSeq}
        resource={resource}
        threadId={threadId}
      />
    );
  }
  return <PromptMentionPill resource={resource} serializedText={source} />;
}

function ResolvedThreadMentionPill({
  messageSeq,
  resource,
  threadId,
}: {
  messageSeq: number | null;
  resource: PromptMentionResource;
  threadId: string;
}) {
  if (messageSeq !== null) {
    return (
      <MessageMentionPill
        messageSeq={messageSeq}
        resource={resource}
        threadId={threadId}
      />
    );
  }
  return (
    <PromptMentionPill
      resource={resource}
      serializedText={`@thread:${threadId}`}
    />
  );
}

function ThreadMentionPillWithQuery({
  messageSeq,
  threadId,
}: {
  messageSeq: number | null;
  threadId: string;
}) {
  const mentions = useContext(ThreadMentionsContext);
  const liveResource = useThreadMentionResource(threadId);
  const resource =
    liveResource ?? resolveThreadMentionResource(mentions, threadId);
  return (
    <ResolvedThreadMentionPill
      messageSeq={messageSeq}
      resource={resource}
      threadId={threadId}
    />
  );
}

export function ThreadMentionElement(props: ThreadMentionElementProps) {
  const mentions = useContext(ThreadMentionsContext);
  const threadId = props["data-thread-id"] ?? "";
  const rawThreadId = props["data-raw-thread-id"];
  const rawMessageSeq = props["data-message-seq"];
  const messageSeq = rawMessageSeq === undefined ? null : Number(rawMessageSeq);
  const sidebarResource = useSidebarThreadMentionResource(threadId);
  if (threadId.length === 0) {
    return null;
  }
  if (rawThreadId !== undefined) {
    return (
      <RawThreadMentionPillWithQuery
        inlineCode={props["data-raw-thread-inline-code"] !== undefined}
        messageSeq={messageSeq}
        source={typeof props.children === "string" ? props.children : threadId}
        threadId={threadId}
      />
    );
  }
  const persistedResource = mentions.find(
    (mention) =>
      mention.resource.kind === "thread" &&
      mention.resource.threadId === threadId,
  )?.resource;
  const resource = sidebarResource ?? persistedResource;
  if (resource === undefined) {
    return (
      <ThreadMentionPillWithQuery messageSeq={messageSeq} threadId={threadId} />
    );
  }
  return (
    <ResolvedThreadMentionPill
      messageSeq={messageSeq}
      resource={resource}
      threadId={threadId}
    />
  );
}

export function ProjectMentionElement(props: ProjectMentionElementProps) {
  const projectId = props["data-project-id"] ?? "";
  const resource = useProjectMentionResource(projectId);
  if (!PROJECT_ID_PATTERN.test(projectId)) {
    return props.children;
  }
  if (resource === null && props["data-raw-project-id"] !== undefined) {
    return (
      <UnresolvedMentionText
        inlineCode={props["data-raw-project-inline-code"] !== undefined}
        source={props.children}
      />
    );
  }
  return (
    <PromptMentionPill
      resource={resource ?? unresolvedProjectMentionResource(projectId)}
      serializedText={`@project:${projectId}`}
    />
  );
}
