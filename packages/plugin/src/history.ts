import { defineService, local } from "./contract.js";

export type MentionResource = { label: string } & (
  | { kind: "thread"; threadId: string; projectId?: string }
  | { kind: "project"; projectId: string }
  | { kind: "section"; sectionId: string }
  | {
      kind: "path";
      source: "workspace" | "thread-storage";
      entryKind: "file" | "directory";
      path: string;
    }
  | {
      kind: "command";
      trigger: "/" | "$";
      name: string;
      source: "skill" | "command";
      origin: "builtin" | "project" | "user";
      argumentHint: string | null;
    }
  | { kind: "plugin"; pluginId: string; icon?: string | null; itemId: string }
  | { kind: "attachment"; path: string }
);
type Attachment = { path: string; sourceProjectId?: string; hostId?: string };
export type PromptInput = { visibility?: "agent-only" } & (
  | {
      type: "text";
      text: string;
      mentions: { start: number; end: number; resource: MentionResource }[];
    }
  | { type: "image"; url: string }
  | ({ type: "localImage" } & Attachment)
  | ({
      type: "localFile";
      name?: string;
      sizeBytes?: number;
      mimeType?: string;
    } & Attachment)
);
export interface HistoryEntry {
  id: string;
  createdAt: number;
  input: PromptInput[];
}
export interface HistoryPage {
  entries: (HistoryEntry & {
    projectId: string;
    threadId: string;
    scope: "project" | "thread";
  })[];
  nextCursor: string | null;
}
type Filter = { limit?: number };
export const RecentPrompts = defineService("threads/prompts", {
  forThread:
    local<
      (
        threadId: string,
        filter?: Filter,
        signal?: AbortSignal,
      ) => Promise<HistoryEntry[]>
    >(),
  forProject:
    local<
      (
        projectId: string,
        filter?: Filter,
        signal?: AbortSignal,
      ) => Promise<HistoryEntry[]>
    >(),
});
export const PromptHistory = defineService("threads/prompt-history", {
  list: local<
    (
      filter?: Filter & { cursor?: string },
      signal?: AbortSignal,
    ) => Promise<HistoryPage>
  >(),
});

export interface ThreadSection {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}
type SectionChange = Promise<{
  id: string;
  name: string;
  updatedThreadCount: number;
}>;
export const ThreadSections = defineService("threads/sections", {
  list: local<(signal?: AbortSignal) => Promise<ThreadSection[]>>(),
  create: local<(name: string) => Promise<ThreadSection>>(),
  rename: local<(sectionId: string, name: string) => SectionChange>(),
  delete: local<(sectionId: string) => SectionChange>(),
});
