import { defineService, local } from "./contract.js";

type Ids = readonly string[];
type Rows<T> = Promise<{ threads: ({ threadId: string } & T)[] }>;
export const ThreadTree = defineService("threads/tree", {
  ancestors:
    local<
      (threadIds: Ids, signal?: AbortSignal) => Rows<{ ancestorIds: string[] }>
    >(),
  descendants:
    local<
      (
        threadIds: Ids,
        input?: { includeArchived?: boolean; includeHidden?: boolean },
        signal?: AbortSignal,
      ) => Rows<{ descendantIds: string[] }>
    >(),
  cascade:
    local<
      (
        threadIds: Ids,
        action: "archive" | "delete",
        signal?: AbortSignal,
      ) => Rows<{ cascadeThreadIds: string[] }>
    >(),
  childSummary: local<
    (
      threadId: string,
      signal?: AbortSignal,
    ) => Promise<{
      nonDeletedChildCount: number;
      unarchivedDescendantCount: number;
    }>
  >(),
});
type JsonValue = string | number | boolean | null | JsonValue[] | Metadata;
export interface Metadata {
  [key: string]: JsonValue;
}
export const ThreadMetadata = defineService("threads/metadata", {
  get: local<(threadId: string, signal?: AbortSignal) => Promise<Metadata>>(),
  list: local<
    (threadIds: Ids, signal?: AbortSignal) => Rows<{ metadata: Metadata }>
  >(),
  patch:
    local<
      (
        threadId: string,
        patch: { set?: Metadata; remove?: string[] },
        signal?: AbortSignal,
      ) => Promise<Metadata>
    >(),
});
