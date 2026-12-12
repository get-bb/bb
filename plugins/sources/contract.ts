import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const SOURCES_PLUGIN_ID = "bb--sources";
export const SHOW_SITE_ICONS_SETTING = "showSiteIcons";
export const AUTO_ADD_WEB_LINKS_SETTING = "autoAddWebLinks";
export const AUTO_ADD_FILE_LINKS_SETTING = "autoAddFileLinks";
export const AUTO_ADD_DOMAINS_SETTING = "autoAddWebLinkDomains";
export const AUTO_ADD_FILE_EXTENSIONS_SETTING = "autoAddFileExtensions";
export const DEFAULT_AUTO_ADD_FILE_EXTENSIONS = [
  "md",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
].join("\n");
export const SAVE_SOURCES_TOOL = "save_sources";

export const sourceKindSchema = z.enum([
  "message",
  "agent",
  "fetched",
  "search",
  "tool",
  "read",
  "edited",
  "added",
  "saved",
]);
export type SourceKind = z.infer<typeof sourceKindSchema>;

export const sourceTypeSchema = z.enum(["link", "file"]);
export type SourceType = z.infer<typeof sourceTypeSchema>;

export const sourceFileTargetSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("workspace"),
      environmentId: z.string(),
      path: z.string(),
    })
    .strict(),
  z
    .object({ kind: z.literal("host"), hostId: z.string(), path: z.string() })
    .strict(),
]);
export type SourceFileTarget = z.infer<typeof sourceFileTargetSchema>;

const sourceFields = {
  title: z.string().nullable(),
  kinds: z.array(sourceKindSchema).min(1),
  mentions: z.number().int().nonnegative(),
  pinned: z.boolean(),
  firstSeenAt: z.number(),
  lastSeenAt: z.number(),
  chosenAt: z.number().nullable(),
};

export const threadSourceSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("link"),
      url: z.string(),
      host: z.string(),
      ...sourceFields,
    })
    .strict(),
  z
    .object({
      type: z.literal("file"),
      path: z.string(),
      hostId: z.string(),
      folder: z.boolean(),
      fileTarget: sourceFileTargetSchema,
      exists: z.boolean().nullable(),
      ...sourceFields,
    })
    .strict(),
]);
export type ThreadSource = z.infer<typeof threadSourceSchema>;
export type LinkSource = Extract<ThreadSource, { type: "link" }>;
export type FileSource = Extract<ThreadSource, { type: "file" }>;

export function sourceTarget(source: ThreadSource): string {
  return source.type === "link" ? source.url : source.path;
}

export interface SourceRef {
  target: string;
  hostId: string | null;
}

export function sourceRef(source: ThreadSource): SourceRef {
  return source.type === "link"
    ? { target: source.url, hostId: null }
    : { target: source.path, hostId: source.hostId };
}

export function sameSourceRef(left: SourceRef, right: SourceRef): boolean {
  return left.target === right.target && left.hostId === right.hostId;
}

export function sourceId(source: ThreadSource): string {
  return JSON.stringify([sourceTarget(source), sourceRef(source).hostId]);
}

export function threadSourcesTag(threadId: string): string {
  return "sources:" + threadId;
}

const threadIdSchema = z.string().min(1);
const targetSchema = z.string().min(1).max(4096);
const hostIdSchema = z.string().min(1).nullable();
const sourceRefSchema = z
  .object({ target: targetSchema, hostId: hostIdSchema })
  .strict();

export const sourcesRpcContract = defineRpcContract({
  list: {
    experimental_description:
      "Every link and file a thread has referenced that the plugin's settings let through, pinned first, then newest first.",
    input: z.object({ threadId: threadIdSchema }).strict(),
    output: z.object({ sources: z.array(threadSourceSchema) }).strict(),
    tags: ({ threadId }) => [threadSourcesTag(threadId)],
  },
  add: {
    experimental_description:
      "Add an http(s) URL or a file path to a thread's sources by hand, or bring back one that was removed. A file is on hostId, or on the machine the thread opens its file links on when hostId is null; the same path on another machine is a separate source.",
    input: z
      .object({
        threadId: threadIdSchema,
        target: targetSchema,
        title: z.string().max(300).nullable(),
        hostId: hostIdSchema,
        pinned: z.boolean(),
      })
      .strict(),
    output: z.object({ source: threadSourceSchema }).strict(),
  },
  remove: {
    experimental_description:
      "Remove a link or file from a thread's sources; it stays removed when the thread mentions it again. hostId names a file's machine, as in add.",
    input: z
      .object({
        threadId: threadIdSchema,
        target: targetSchema,
        hostId: hostIdSchema,
      })
      .strict(),
    output: z.object({ removed: z.boolean() }).strict(),
  },
  setPinned: {
    experimental_description:
      "Pin a link or file to the top of a thread's sources, or unpin it. A new pin goes above the other pins. hostId names a file's machine, as in add.",
    input: z
      .object({
        threadId: threadIdSchema,
        target: targetSchema,
        hostId: hostIdSchema,
        pinned: z.boolean(),
      })
      .strict(),
    output: z.object({ source: threadSourceSchema.nullable() }).strict(),
  },
  movePinned: {
    experimental_description:
      "Move a pinned link or file before another pinned one, or to the end of the pinned sources when before is null. hostId names a file's machine, as in add.",
    input: z
      .object({
        threadId: threadIdSchema,
        target: targetSchema,
        hostId: hostIdSchema,
        before: sourceRefSchema.nullable(),
      })
      .strict(),
    output: z.object({ moved: z.boolean() }).strict(),
  },
});
