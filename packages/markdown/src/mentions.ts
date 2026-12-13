import {
  GENERATED_ID_ALPHABET,
  GENERATED_ID_SUFFIX_LENGTH,
  PERSONAL_PROJECT_ID,
  isRawThreadId,
  RAW_THREAD_ID_PATTERN_SOURCE,
} from "@bb/domain";

export const THREAD_MENTION_PREFIX = "@thread";
export const PROJECT_MENTION_PREFIX = "@project";
export const SECTION_MENTION_PREFIXES = ["@section", "@folder"] as const;
export const PROJECT_ID_SOURCE = `(?:${PERSONAL_PROJECT_ID}|proj_[${GENERATED_ID_ALPHABET}]{${GENERATED_ID_SUFFIX_LENGTH}})`;
export const SECTION_ID_SOURCE = `(?:sec|fld)_[${GENERATED_ID_ALPHABET}]{${GENERATED_ID_SUFFIX_LENGTH}}`;
export const MESSAGE_SEQUENCE_SOURCE = "0|[1-9]\\d*";
export const MENTION_SOURCE = [
  `${THREAD_MENTION_PREFIX}:(?<thread>[A-Za-z0-9_-]+)(?:#msg=(?<message>${MESSAGE_SEQUENCE_SOURCE}))?`,
  `@(?<shortThread>${RAW_THREAD_ID_PATTERN_SOURCE})(?:#msg=(?<shortMessage>${MESSAGE_SEQUENCE_SOURCE}))?`,
  `(?<rawThread>${RAW_THREAD_ID_PATTERN_SOURCE})`,
  `${PROJECT_MENTION_PREFIX}:(?<project>${PROJECT_ID_SOURCE})`,
  `@(?<shortProject>${PROJECT_ID_SOURCE})`,
  `@(?:section|folder):(?<section>${SECTION_ID_SOURCE})`,
].join("|");
export const PROSE_MENTION_PATTERN = new RegExp(MENTION_SOURCE, "gu");
export function isMentionBoundary(text: string, index: number): boolean {
  const previous = text[index - 1];
  return previous === undefined || !/[\p{L}\p{N}_.+-]/u.test(previous);
}

export function isRawThreadIdBoundary(text: string, index: number): boolean {
  const previous = text[index - 1];
  return (
    previous !== "/" && previous !== "\\" && isMentionBoundary(text, index)
  );
}

export function isMentionEndBoundary(text: string, index: number): boolean {
  const next = text[index];
  if (next === undefined) return true;
  if (next === ".") {
    const afterPeriod = text[index + 1];
    return afterPeriod === undefined || /[\s,;:!?)}\]"'’”]/u.test(afterPeriod);
  }
  return !/[\p{L}\p{N}_.+\/-]/u.test(next);
}

export function isRawThreadIdEndBoundary(text: string, index: number): boolean {
  return text[index] !== "\\" && isMentionEndBoundary(text, index);
}

export type ParsedMention =
  | {
      kind: "thread";
      threadId: string;
      messageSeq: string | null;
      raw: boolean;
    }
  | { kind: "project"; projectId: string; raw: boolean }
  | { kind: "section"; sectionId: string };

export function parseMentionMatch(
  match: RegExpExecArray,
  boundaryText: string,
  boundaryStart: number,
  inlineCode: boolean,
): ParsedMention | null {
  const {
    thread,
    shortThread,
    rawThread,
    message,
    shortMessage,
    project,
    shortProject,
    section,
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
  if (section !== undefined) {
    return { kind: "section", sectionId: section };
  }
  const projectId = project ?? shortProject;
  if (projectId !== undefined) {
    return { kind: "project", projectId, raw: shortProject !== undefined };
  }
  if (threadId === undefined || (inlineCode && !isRawThreadId(threadId))) {
    return null;
  }
  return {
    kind: "thread",
    threadId,
    messageSeq: message ?? shortMessage ?? null,
    raw: lookupRawId,
  };
}

export interface MentionBoundaryContext {
  offset: number;
  text: string;
}

export function isRawThreadMentionMatch(match: RegExpExecArray): boolean {
  return (
    match.groups?.rawThread !== undefined ||
    match.groups?.shortThread !== undefined
  );
}

export function parseProseMentionMatch(
  match: RegExpExecArray,
  text: string,
  context: MentionBoundaryContext | undefined,
): ParsedMention | null {
  const boundaries = isRawThreadMentionMatch(match) ? context : undefined;
  return parseMentionMatch(
    match,
    boundaries?.text ?? text,
    (boundaries?.offset ?? 0) + match.index,
    false,
  );
}
