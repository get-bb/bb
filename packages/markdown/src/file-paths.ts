import type { Nodes, Parent, PhrasingContent, Text } from "mdast";
import type {} from "mdast-util-to-hast";
import {
  parseWrittenHomeFilePath,
  parseWrittenLocalFilePath,
  splitMachinePrefix,
  type MarkdownWrittenFilePath,
} from "./local-file-link.js";
import { positionBetween, valueOffsetResolver } from "./source-positions.js";
import {
  isUndecoratedTextDirective,
  parseTextDirective,
} from "./thread-mentions.js";

type Point = NonNullable<Text["position"]>["end"];

export const FILE_PATH_HAST_NAME = "bb-file-path";
const FILE_PATH_PROPERTY = "dataFilePath";

const PATH_START_PATTERN = /~?\//gu;
const PATH_RUN_PATTERN = /[^\s"<>`|]+/uy;
const PATH_BOUNDARY_PATTERN = /[\s([{"'“‘]/u;
const MACHINE_CHARACTER_PATTERN = /[A-Za-z0-9._-]/u;
const TEXT_CANDIDATE_PATTERN =
  /(?:(?:^|[\s([{"'“‘])~?|:~?)\/(?!\/)[^\s"<>`|]*\.\p{L}/u;
const PHRASING_CONTAINER_TYPES = new Set<string>([
  "heading",
  "paragraph",
  "tableCell",
]);
const SOURCE_CANDIDATE_PATTERN =
  /(?:(?:^|[\s([{"'“‘*_])~?|:~?)\/(?!\/)\S*\.\p{L}/mu;
const TRAILING_PUNCTUATION_PATTERN = /[.,:;!?*_~'"’”]/u;
const CLOSING_BRACKETS = new Map([
  [")", "("],
  ["]", "["],
  ["}", "{"],
]);
const LINE_SUFFIX_DIRECTIVE_NAME_PATTERN = /^\d+(?:-\d+)?$/u;
const TRAILING_PATH_RUN_PATTERN = /\/\S*$/u;
const EXTENSION_PATTERN = /^[\p{N}_-]*\p{L}[\p{L}\p{N}_-]*$/u;
const UNLINKED_CONTAINER_TYPES = new Set<string>([
  "containerDirective",
  "leafDirective",
  "link",
  "linkReference",
  "textDirective",
]);

export interface BareFilePathMatch {
  end: number;
  file: MarkdownWrittenFilePath;
  start: number;
  written: string;
}

function countCharacter(text: string, character: string): number {
  let count = 0;
  for (const current of text) {
    if (current === character) count += 1;
  }
  return count;
}

function trimPathRun(run: string): string {
  let end = run.length;
  while (end > 0) {
    const last = run[end - 1] ?? "";
    if (TRAILING_PUNCTUATION_PATTERN.test(last)) {
      end -= 1;
      continue;
    }
    const opening = CLOSING_BRACKETS.get(last);
    const kept = run.slice(0, end);
    if (
      opening !== undefined &&
      countCharacter(kept, last) > countCharacter(kept, opening)
    ) {
      end -= 1;
      continue;
    }
    return kept;
  }
  return "";
}

function hasFileExtension(path: string): boolean {
  const basename = path.slice(path.lastIndexOf("/") + 1);
  const dot = basename.lastIndexOf(".");
  return dot > 0 && EXTENSION_PATTERN.test(basename.slice(dot + 1));
}

export function parseBareFilePath(
  written: string,
): MarkdownWrittenFilePath | null {
  const file =
    parseWrittenHomeFilePath(written) ?? parseWrittenLocalFilePath(written);
  return file !== null &&
    (file.path.startsWith("/") || file.path.startsWith("~/")) &&
    !file.path.includes("\\") &&
    hasFileExtension(file.path)
    ? file
    : null;
}

function writtenPathStart(
  text: string,
  pathStart: number,
  from: number,
): number | null {
  const previous = text[pathStart - 1];
  if (previous === undefined || PATH_BOUNDARY_PATTERN.test(previous)) {
    return pathStart;
  }
  if (previous !== ":") {
    return null;
  }
  let start = pathStart - 1;
  while (
    start > from &&
    MACHINE_CHARACTER_PATTERN.test(text[start - 1] ?? "")
  ) {
    start -= 1;
  }
  const beforeMachine = text[start - 1];
  return start < pathStart - 1 &&
    (beforeMachine === undefined || PATH_BOUNDARY_PATTERN.test(beforeMachine))
    ? start
    : null;
}

export function findBareFilePaths(
  text: string,
  from = 0,
  to = text.length,
): BareFilePathMatch[] {
  const matches: BareFilePathMatch[] = [];
  PATH_START_PATTERN.lastIndex = from;
  let start: RegExpExecArray | null;
  while ((start = PATH_START_PATTERN.exec(text)) !== null) {
    if (start.index >= to) break;
    const index = writtenPathStart(text, start.index, from);
    if (index === null) {
      continue;
    }
    PATH_RUN_PATTERN.lastIndex = index;
    const written = trimPathRun(PATH_RUN_PATTERN.exec(text)?.[0] ?? "");
    const end = index + written.length;
    const file =
      end > to || (index < start.index && splitMachinePrefix(written) === null)
        ? null
        : parseBareFilePath(written);
    if (file !== null) {
      matches.push({ start: index, end, file, written });
      PATH_START_PATTERN.lastIndex = end;
    }
  }
  return matches;
}

export function bareFilePathOf(node: Text): MarkdownWrittenFilePath | null {
  return node.data?.hName === FILE_PATH_HAST_NAME
    ? parseBareFilePath(node.value)
    : null;
}

function lineSuffixDirectiveEnd(
  node: Nodes | undefined,
  start: number,
): Point | null {
  const directive = parseTextDirective(node);
  const end = directive?.position?.end;
  return directive !== null &&
    end !== undefined &&
    directive.position?.start.offset === start &&
    isUndecoratedTextDirective(directive) &&
    LINE_SUFFIX_DIRECTIVE_NAME_PATTERN.test(directive.name)
    ? end
    : null;
}

function mergeLineSuffixDirectives(parent: Parent, source: string): void {
  const { children } = parent;
  for (let index = 0; index < children.length - 1; index += 1) {
    const text = children[index];
    const position = text?.position;
    if (
      text?.type !== "text" ||
      text.data?.hName !== undefined ||
      position === undefined ||
      !TRAILING_PATH_RUN_PATTERN.test(text.value)
    ) {
      continue;
    }
    let directiveEnd: Point | null;
    while (
      position.end.offset !== undefined &&
      (directiveEnd = lineSuffixDirectiveEnd(
        children[index + 1],
        position.end.offset,
      )) !== null
    ) {
      text.value += source.slice(position.end.offset, directiveEnd.offset);
      position.end = directiveEnd;
      children.splice(index + 1, 1);
      const next = children[index + 1];
      if (
        next?.type === "text" &&
        next.position !== undefined &&
        next.position.start.offset === position.end.offset
      ) {
        text.value += next.value;
        position.end = next.position.end;
        children.splice(index + 1, 1);
      }
    }
  }
}

function filePathNode(written: string): Text {
  return {
    type: "text",
    value: written,
    data: {
      hName: FILE_PATH_HAST_NAME,
      hProperties: { [FILE_PATH_PROPERTY]: written },
    },
  };
}

function splitTextNodeOnFilePaths(
  node: Text,
  matches: readonly BareFilePathMatch[],
  offset: number,
  source: string | null,
): PhrasingContent[] {
  const resolveOffset =
    source === null ? null : valueOffsetResolver(node, source);
  const pieces: PhrasingContent[] = [];
  const piece = (start: number, end: number, file: boolean): void => {
    const value = node.value.slice(start, end);
    const created: Text = file ? filePathNode(value) : { type: "text", value };
    if (resolveOffset !== null && source !== null && node.position) {
      created.position = positionBetween(
        source,
        node.position,
        resolveOffset(start),
        resolveOffset(end),
      );
    }
    pieces.push(created);
  };
  let cursor = 0;
  for (const match of matches) {
    const start = match.start - offset;
    const end = match.end - offset;
    if (start > cursor) piece(cursor, start, false);
    piece(start, end, true);
    cursor = end;
  }
  if (cursor < node.value.length) piece(cursor, node.value.length, false);
  return pieces;
}

interface PhrasingLeaf {
  node: Text;
  offset: number;
  parent: Parent;
}

interface PhrasingText {
  leaves: PhrasingLeaf[];
  text: string;
}

function hasCandidateText(parent: Parent): boolean {
  return parent.children.some((child) =>
    child.type === "text"
      ? child.data?.hName === undefined &&
        TEXT_CANDIDATE_PATTERN.test(child.value)
      : "children" in child &&
        !UNLINKED_CONTAINER_TYPES.has(child.type) &&
        hasCandidateText(child),
  );
}

function mergePhrasingLineSuffixDirectives(
  parent: Parent,
  source: string,
): void {
  mergeLineSuffixDirectives(parent, source);
  for (const child of parent.children) {
    if ("children" in child && !UNLINKED_CONTAINER_TYPES.has(child.type)) {
      mergePhrasingLineSuffixDirectives(child, source);
    }
  }
}

function collectPhrasingText(
  parent: Parent,
  linkable: boolean,
  phrasing: PhrasingText,
): void {
  for (const child of parent.children) {
    switch (child.type) {
      case "text":
        if (linkable && child.data?.hName === undefined) {
          phrasing.leaves.push({
            node: child,
            offset: phrasing.text.length,
            parent,
          });
        }
        phrasing.text += child.value;
        break;
      case "inlineCode":
        phrasing.text += child.value;
        break;
      case "image":
      case "imageReference":
        phrasing.text += child.alt ?? "";
        break;
      case "break":
        phrasing.text += "\n";
        break;
      default:
        if ("children" in child) {
          collectPhrasingText(
            child,
            linkable && !UNLINKED_CONTAINER_TYPES.has(child.type),
            phrasing,
          );
        }
    }
  }
}

function isGluedToDirective(
  parent: Parent,
  index: number,
  match: BareFilePathMatch,
  leaf: { end: number; start: number },
): boolean {
  return (
    (match.start === leaf.start &&
      parseTextDirective(parent.children[index - 1]) !== null) ||
    (match.end === leaf.end &&
      parseTextDirective(parent.children[index + 1]) !== null)
  );
}

function linkPhrasingFilePaths(container: Parent, source: string | null) {
  if (!hasCandidateText(container)) {
    return;
  }
  if (source !== null) {
    mergePhrasingLineSuffixDirectives(container, source);
  }
  const phrasing: PhrasingText = { leaves: [], text: "" };
  collectPhrasingText(container, true, phrasing);
  for (const { node, offset, parent } of phrasing.leaves) {
    if (!node.value.includes("/")) {
      continue;
    }
    const index = parent.children.indexOf(node);
    const leaf = { start: offset, end: offset + node.value.length };
    const matches = findBareFilePaths(
      phrasing.text,
      leaf.start,
      leaf.end,
    ).filter((match) => !isGluedToDirective(parent, index, match, leaf));
    if (matches.length > 0) {
      parent.children.splice(
        index,
        1,
        ...splitTextNodeOnFilePaths(node, matches, offset, source),
      );
    }
  }
}

function linkFilePaths(node: Nodes, source: string | null): void {
  if (!("children" in node) || UNLINKED_CONTAINER_TYPES.has(node.type)) {
    return;
  }
  if (PHRASING_CONTAINER_TYPES.has(node.type)) {
    linkPhrasingFilePaths(node, source);
    return;
  }
  for (const child of node.children) {
    linkFilePaths(child, source);
  }
}

export function remarkFilePaths() {
  return (tree: Nodes, file: { value: unknown }): void => {
    const source = typeof file.value === "string" ? file.value : null;
    if (source === null || SOURCE_CANDIDATE_PATTERN.test(source)) {
      linkFilePaths(tree, source);
    }
  };
}
