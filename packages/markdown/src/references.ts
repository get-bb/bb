import { parseApplicationUrl } from "@bb/domain/application-url";
import type { Nodes, Parent, PhrasingContent, Root, Text } from "mdast";
import type {} from "mdast-util-to-hast";
import {
  parseWrittenLocalFilePath,
  type MarkdownLineRange,
} from "./local-file-link.js";
import {
  INLINE_MENTION_PATTERN,
  PROSE_MENTION_PATTERN,
  parseMentionMatch,
  parseProseMentionMatch,
  splitRawThreadIdsInText,
  type ParsedMention,
} from "./mentions.js";
import {
  PROMPT_MENTION_HAST_NAME,
  PROMPT_MENTION_INDEX_PROPERTY,
  type IndexedPromptMention,
} from "./prompt-mentions.js";
import type { SourceOffsetMap } from "./source-offsets.js";
import { positionBetween, valueOffsetResolver } from "./source-positions.js";
import {
  PROJECT_MENTION_HAST_NAME,
  THREAD_MENTION_HAST_NAME,
} from "./thread-mentions.js";

export type MarkdownReference =
  | { kind: "url"; url: string }
  | { kind: "file"; path: string; lineRange: MarkdownLineRange | null }
  | { kind: "thread"; threadId: string; messageSeq: number | null }
  | { kind: "project"; projectId: string };

export type MarkdownReferenceSyntax = "code" | "image" | "link" | "text" | "url";

export interface MarkdownReferenceLabel {
  end: number;
  inQuote: boolean;
  label: string;
  reference: MarkdownReference;
  start: number;
  syntax: MarkdownReferenceSyntax;
}

declare module "mdast" {
  interface Data {
    bbReference?: MarkdownReferenceLabel | undefined;
  }
}

const SAFE_URL_PROTOCOL_PATTERN = /^(?:https?|ircs?|mailto|xmpp):/iu;
const URI_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/u;
const INLINE_CODE_PATH_PREFIX_PATTERN =
  /^(?:[/\\]|\.{1,2}[/\\]|[a-zA-Z]:[/\\]|file:\/\/)/u;
const FILE_EXTENSION_PATTERN = /\.[\p{L}\p{N}_-]+$/u;

function referenceForMention(mention: ParsedMention): MarkdownReference {
  return mention.kind === "project"
    ? { kind: "project", projectId: mention.projectId }
    : {
        kind: "thread",
        threadId: mention.threadId,
        messageSeq:
          mention.messageSeq === null ? null : Number(mention.messageSeq),
      };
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

export function referenceForInlineCode(
  code: string,
): MarkdownReference | null {
  const mentionMatch = INLINE_MENTION_PATTERN.exec(code);
  const mention =
    mentionMatch === null
      ? null
      : parseMentionMatch(mentionMatch, code, 0, true);
  if (mention !== null) {
    return referenceForMention(mention);
  }
  if (code.length === 0 || /\s/u.test(code)) {
    return null;
  }
  const file = parseWrittenLocalFilePath(code);
  return file !== null &&
    (INLINE_CODE_PATH_PREFIX_PATTERN.test(code) ||
      FILE_EXTENSION_PATTERN.test(file.path) ||
      file.lineRange !== null)
    ? { kind: "file", path: file.path, lineRange: file.lineRange }
    : null;
}

export function referenceForLink(href: string): MarkdownReference | null {
  if (href.length === 0 || href.startsWith("#")) {
    return null;
  }
  if (SAFE_URL_PROTOCOL_PATTERN.test(href) || parseApplicationUrl(href)) {
    return { kind: "url", url: href };
  }
  const file = parseWrittenLocalFilePath(href);
  if (file !== null) {
    return { kind: "file", path: file.path, lineRange: file.lineRange };
  }
  return URI_SCHEME_PATTERN.test(href) ? null : { kind: "url", url: href };
}

function referenceForPromptMention(
  mention: IndexedPromptMention,
): MarkdownReference | null {
  const { resource } = mention;
  switch (resource.kind) {
    case "thread":
      return { kind: "thread", threadId: resource.threadId, messageSeq: null };
    case "project":
      return { kind: "project", projectId: resource.projectId };
    case "path":
      return { kind: "file", path: resource.path, lineRange: null };
    default:
      return null;
  }
}

export interface RemarkReferencesOptions {
  localFileLinks: boolean;
  promptMentions: readonly IndexedPromptMention[] | null;
  threadMentions: boolean;
  toSourceOffset: SourceOffsetMap;
}

interface LabelContext {
  definitions: ReadonlyMap<string, string>;
  options: RemarkReferencesOptions;
  source: string;
}

function plainText(node: Nodes): string {
  if (node.type === "text" || node.type === "inlineCode") return node.value;
  if (node.type === "image" || node.type === "imageReference") {
    return node.alt ?? "";
  }
  if (!("children" in node)) return "";
  return node.children.map(plainText).join("");
}

function collectDefinitions(tree: Root): Map<string, string> {
  const definitions = new Map<string, string>();
  const visit = (node: Nodes): void => {
    if (node.type === "definition" && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, node.url);
    }
    if ("children" in node) {
      for (const child of node.children) visit(child);
    }
  };
  visit(tree);
  return definitions;
}

function sourceRange(
  node: Nodes,
  context: LabelContext,
): { end: number; start: number } | null {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) {
    return null;
  }
  return {
    start: context.options.toSourceOffset(start, "start"),
    end: context.options.toSourceOffset(end, "end"),
  };
}

function label(
  node: Nodes,
  context: LabelContext,
  args: {
    inQuote: boolean;
    label: string;
    reference: MarkdownReference | null;
    syntax: MarkdownReferenceSyntax;
  },
): void {
  const range = sourceRange(node, context);
  if (args.reference === null || range === null) {
    return;
  }
  node.data = {
    ...node.data,
    bbReference: {
      reference: args.reference,
      syntax: args.syntax,
      label: args.label,
      start: range.start,
      end: range.end,
      inQuote: args.inQuote,
    },
  };
}

function mentionReference(node: Text): MarkdownReference | null {
  const properties = node.data?.hProperties ?? {};
  if (node.data?.hName === THREAD_MENTION_HAST_NAME) {
    const threadId = properties.dataThreadId;
    const messageSeq = properties.dataMessageSeq;
    return typeof threadId === "string"
      ? {
          kind: "thread",
          threadId,
          messageSeq: typeof messageSeq === "string" ? Number(messageSeq) : null,
        }
      : null;
  }
  if (node.data?.hName === PROJECT_MENTION_HAST_NAME) {
    const projectId = properties.dataProjectId;
    return typeof projectId === "string"
      ? { kind: "project", projectId }
      : null;
  }
  return null;
}

function labelText(node: Text, context: LabelContext, inQuote: boolean): void {
  const hName = node.data?.hName;
  if (hName === PROMPT_MENTION_HAST_NAME) {
    const index = Number(node.data?.hProperties?.[PROMPT_MENTION_INDEX_PROPERTY]);
    const mention = context.options.promptMentions?.[index];
    if (mention !== undefined) {
      label(node, context, {
        inQuote,
        label: mention.serializedText,
        reference: referenceForPromptMention(mention),
        syntax: "text",
      });
    }
    return;
  }
  const reference = mentionReference(node);
  if (reference === null) {
    return;
  }
  const start = node.position?.start.offset;
  label(node, context, {
    inQuote,
    label: node.value,
    reference,
    syntax:
      start !== undefined && context.source[start] === "`" ? "code" : "text",
  });
}

interface LinkLabelLeaf {
  code: boolean;
  node: Text | null;
  offset: number;
  parent: Parent;
  value: string;
}

function collectLinkLabelLeaves(
  parent: Parent,
  leaves: LinkLabelLeaf[],
  offset: number,
): number {
  let cursor = offset;
  for (const child of parent.children) {
    if (
      child.type === "text" ||
      child.type === "inlineCode" ||
      child.type === "inlineMath"
    ) {
      leaves.push({
        code: child.type !== "text",
        node: child.type === "text" ? child : null,
        offset: cursor,
        parent,
        value: child.value,
      });
      cursor += child.value.length;
    } else if ("children" in child) {
      cursor = collectLinkLabelLeaves(child, leaves, cursor);
    }
  }
  return cursor;
}

function splitLinkLabelLeaf(
  leaf: LinkLabelLeaf & { node: Text },
  ranges: ReadonlyArray<{ end: number; start: number; threadId: string }>,
  context: LabelContext,
  inQuote: boolean,
): void {
  const { node } = leaf;
  const resolveOffset = valueOffsetResolver(node, context.source);
  const pieces: PhrasingContent[] = [];
  const piece = (
    start: number,
    end: number,
    threadId: string | null,
  ): void => {
    const created: Text = { type: "text", value: node.value.slice(start, end) };
    if (resolveOffset !== null && node.position) {
      created.position = positionBetween(
        context.source,
        node.position,
        resolveOffset(start),
        resolveOffset(end),
      );
    }
    if (threadId !== null) {
      label(created, context, {
        inQuote,
        label: created.value,
        reference: { kind: "thread", threadId, messageSeq: null },
        syntax: "text",
      });
    }
    pieces.push(created);
  };
  let cursor = 0;
  for (const range of ranges) {
    const start = range.start - leaf.offset;
    const end = range.end - leaf.offset;
    if (start > cursor) piece(cursor, start, null);
    piece(start, end, range.threadId);
    cursor = end;
  }
  if (cursor < node.value.length) piece(cursor, node.value.length, null);
  const index = leaf.parent.children.indexOf(node);
  leaf.parent.children.splice(index, 1, ...pieces);
}

function liftLinkLabelThreadIds(
  link: Parent,
  context: LabelContext,
  inQuote: boolean,
): void {
  const leaves: LinkLabelLeaf[] = [];
  collectLinkLabelLeaves(link, leaves, 0);
  const text = leaves.map((leaf) => leaf.value).join("");
  const candidates: Array<{ end: number; start: number; threadId: string }> =
    [];
  let offset = 0;
  for (const segment of splitRawThreadIdsInText(text)) {
    const start = offset;
    const end = start + segment.text.length;
    offset = end;
    if (segment.rawThreadId !== null) {
      candidates.push({ start, end, threadId: segment.rawThreadId });
    }
  }
  for (const leaf of leaves) {
    if (leaf.node === null) {
      continue;
    }
    const leafEnd = leaf.offset + leaf.value.length;
    const contained = candidates.filter(
      (candidate) => candidate.start >= leaf.offset && candidate.end <= leafEnd,
    );
    if (contained.length > 0) {
      splitLinkLabelLeaf({ ...leaf, node: leaf.node }, contained, context, inQuote);
    }
  }
}

function fillMissingPositions(parent: Parent, source: string): void {
  const anchor = parent.position;
  if (anchor?.start.offset === undefined || anchor.end.offset === undefined) {
    return;
  }
  let cursor = anchor.start.offset;
  for (const child of parent.children) {
    if (child.position?.end.offset !== undefined) {
      cursor = child.position.end.offset;
      continue;
    }
    const text =
      child.type === "text" ? child.value : child.type === "link" ? plainText(child) : "";
    const start = text.length === 0 ? -1 : source.indexOf(text, cursor);
    if (start === -1 || start + text.length > anchor.end.offset) {
      continue;
    }
    child.position = positionBetween(source, anchor, start, start + text.length);
    cursor = start + text.length;
  }
}

function labelNode(node: Nodes, context: LabelContext, inQuote: boolean): void {
  switch (node.type) {
    case "link":
    case "linkReference": {
      const url =
        node.type === "link"
          ? node.url
          : context.definitions.get(node.identifier);
      const start = node.position?.start.offset;
      label(node, context, {
        inQuote,
        label: plainText(node),
        reference: url === undefined ? null : referenceForLink(url),
        syntax:
          node.type === "linkReference" ||
          (start !== undefined && context.source[start] === "[")
            ? "link"
            : "url",
      });
      if (context.options.threadMentions) {
        fillMissingPositions(node, context.source);
        liftLinkLabelThreadIds(node, context, inQuote);
      }
      return;
    }
    case "image":
    case "imageReference": {
      const url =
        node.type === "image"
          ? node.url
          : context.definitions.get(node.identifier);
      label(node, context, {
        inQuote,
        label: node.alt ?? "",
        reference: url === undefined ? null : referenceForLink(url),
        syntax: "image",
      });
      return;
    }
    case "inlineCode": {
      const reference = context.options.localFileLinks
        ? referenceForInlineCode(node.value)
        : null;
      label(node, context, {
        inQuote,
        label: node.value,
        reference: reference?.kind === "file" ? reference : null,
        syntax: "code",
      });
      return;
    }
    case "text":
      labelText(node, context, inQuote);
      return;
    case "code":
    case "definition":
    case "html":
    case "math":
    case "inlineMath":
      return;
    default:
      if ("children" in node) {
        fillMissingPositions(node, context.source);
        const childInQuote = inQuote || node.type === "blockquote";
        for (const child of node.children) {
          labelNode(child, context, childInQuote);
        }
      }
  }
}

export function labelReferences(
  tree: Root,
  source: string,
  options: RemarkReferencesOptions,
): void {
  labelNode(
    tree,
    { definitions: collectDefinitions(tree), options, source },
    false,
  );
}

export function remarkReferences(options: RemarkReferencesOptions) {
  return (tree: Root, file: { value: unknown }): void => {
    labelReferences(
      tree,
      typeof file.value === "string" ? file.value : "",
      options,
    );
  };
}

export function collectReferenceLabels(tree: Root): MarkdownReferenceLabel[] {
  const labels: MarkdownReferenceLabel[] = [];
  const visit = (node: Nodes): void => {
    if (node.data?.bbReference !== undefined) {
      labels.push(node.data.bbReference);
    }
    if ("children" in node) {
      for (const child of node.children) visit(child);
    }
  };
  visit(tree);
  return labels;
}
