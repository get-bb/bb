import {
  experimental_findReferences as findReferences,
  type BbPluginApi,
  type experimental_MarkdownParseOptions as MarkdownParseOptions,
} from "@get-bb/plugin-sdk";
import {
  SAVE_SOURCES_TOOL,
  type SourceKind,
  type SourceType,
} from "./contract.js";
import { sourceTitle } from "./titles.js";

export const SOURCE_EVENT_TYPES = [
  "client/turn/requested",
  "item/completed",
] as const;

export type SourceEventRow = Awaited<
  ReturnType<BbPluginApi["sdk"]["threads"]["events"]["list"]>
>[number];

export interface FoundRef {
  type: SourceType;
  target: string;
  hostId: string | null;
  folder: boolean;
  title: string | null;
  kind: SourceKind;
}

export interface TextRange {
  start: number;
  end: number;
}

const MAX_URL_LENGTH = 2048;
const MAX_PATH_LENGTH = 4096;
const MAX_TOOL_ARGUMENT_DEPTH = 4;
const MAC_PRIVATE_ALIAS = /^\/private\/(tmp|var|etc)(?=\/|$)/;

export function normalizeUrl(candidate: string): string | null {
  const url = candidate.trim();
  if (url.length === 0 || url.length > MAX_URL_LENGTH) return null;
  if (!/^https?:\/\//i.test(url)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  return parsed.hostname.length === 0 ? null : parsed.href;
}

export function isFolderPath(written: string): boolean {
  return /[\\/]$/.test(written.trim());
}

export function normalizeFilePath(candidate: string): string | null {
  let path = candidate.trim();
  if (path.startsWith("file://")) {
    try {
      path = decodeURI(path.slice("file://".length));
    } catch {
      path = path.slice("file://".length);
    }
  }
  path = path.replace(/(.)\/+$/, "$1").replace(MAC_PRIVATE_ALIAS, "/$1");
  return path.length === 0 || path.length > MAX_PATH_LENGTH ? null : path;
}

function refKey(ref: FoundRef): string {
  return ref.type + " " + ref.target;
}

export function refsInText(
  text: string,
  kind: SourceKind,
  options: MarkdownParseOptions = {},
  skip: readonly TextRange[] = [],
): FoundRef[] {
  const found = new Map<string, FoundRef>();
  for (const label of findReferences(text, options)) {
    if (
      skip.some(
        (range) => range.start === label.start && range.end === label.end,
      )
    ) {
      continue;
    }
    const { reference } = label;
    let ref: FoundRef | null = null;
    if (reference.kind === "url") {
      const url = normalizeUrl(reference.url);
      if (url !== null) {
        ref = {
          type: "link",
          target: url,
          hostId: null,
          folder: false,
          title: sourceTitle(label.label, "link", url),
          kind,
        };
      }
    } else if (reference.kind === "file") {
      const path = normalizeFilePath(reference.path);
      if (path !== null) {
        ref = {
          type: "file",
          target: path,
          hostId: null,
          folder: isFolderPath(reference.path),
          title: sourceTitle(label.label, "file", path),
          kind,
        };
      }
    }
    if (ref === null) continue;
    const existing = found.get(refKey(ref));
    if (existing === undefined) {
      found.set(refKey(ref), ref);
      continue;
    }
    existing.folder ||= ref.folder;
    existing.title ??= ref.title;
  }
  return [...found.values()];
}

function fileRef(
  path: string,
  kind: SourceKind,
  hostId: string | null,
): FoundRef[] {
  const normalized = normalizeFilePath(path);
  return normalized === null
    ? []
    : [
        {
          type: "file",
          target: normalized,
          hostId,
          folder: false,
          title: null,
          kind,
        },
      ];
}

function linkRef(url: string, kind: SourceKind): FoundRef[] {
  const normalized = normalizeUrl(url);
  return normalized === null
    ? []
    : [
        {
          type: "link",
          target: normalized,
          hostId: null,
          folder: false,
          title: null,
          kind,
        },
      ];
}

function refsInToolArguments(value: unknown, depth: number): FoundRef[] {
  if (depth > MAX_TOOL_ARGUMENT_DEPTH) return [];
  if (typeof value === "string") return linkRef(value, "tool");
  if (Array.isArray(value)) {
    return value.flatMap((entry) => refsInToolArguments(entry, depth + 1));
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).flatMap((entry) =>
      refsInToolArguments(entry, depth + 1),
    );
  }
  return [];
}

type CompletedItem = Extract<
  SourceEventRow,
  { type: "item/completed" }
>["data"]["item"];

function refsInItem(item: CompletedItem): FoundRef[] {
  switch (item.type) {
    case "agentMessage":
      return refsInText(item.text, "agent");
    case "webFetch":
      return linkRef(item.url, "fetched");
    case "webSearch":
      return item.resultText === null
        ? []
        : refsInText(item.resultText, "search").filter(
            (ref) => ref.type === "link",
          );
    case "toolCall":
      return item.tool === SAVE_SOURCES_TOOL
        ? []
        : refsInToolArguments(item.arguments ?? {}, 0);
    case "fileChange":
      return item.changes.flatMap((change) =>
        fileRef(change.movePath ?? change.path, "edited", null),
      );
    case "fileRead":
      return fileRef(item.path, "read", null);
    default:
      return [];
  }
}

type TurnInput = Extract<
  SourceEventRow,
  { type: "client/turn/requested" }
>["data"]["input"][number];

function refsInInput(input: TurnInput): FoundRef[] {
  switch (input.type) {
    case "text":
      return refsInText(
        input.text,
        "message",
        { breaks: true, promptMentions: input.mentions },
        input.mentions.filter(
          (mention) =>
            mention.resource.kind === "path" &&
            mention.resource.entryKind !== "file",
        ),
      );
    case "localFile":
    case "localImage":
      return fileRef(input.path, "message", input.hostId ?? null);
    default:
      return [];
  }
}

export function refsInEvent(row: SourceEventRow): FoundRef[] {
  if (row.type === "client/turn/requested") {
    return row.data.input.flatMap(refsInInput);
  }
  if (row.type === "item/completed") return refsInItem(row.data.item);
  return [];
}
