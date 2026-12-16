import { defineService, local } from "./contract.js";
import type { ThreadDetail, ThreadStatus } from "./thread-directory.js";

type Operation = { ok: true; progress: "complete" | "in-progress" };
type Action<T = Operation> = (threadId: string) => Promise<T>;
export interface ThreadChanges {
  title?: string | null;
  sectionId?: string | null;
  parentThreadId?: string | null;
  model?: string | null;
  reasoningLevel?: string | null;
  sessionOptions?: Record<string, string | boolean | null>;
  visibility?: ThreadDetail["visibility"];
  parentNotifications?: ThreadDetail["parentNotifications"];
}
export const ThreadEdits = defineService("threads/edits", {
  update:
    local<
      (threadId: string, changes: ThreadChanges) => Promise<ThreadDetail>
    >(),
});
export const ThreadTitles = defineService("threads/titles", {
  regenerate: local<Action<ThreadDetail>>(),
});
export const ThreadArchive = defineService("threads/archive", {
  archive: local<Action<{ ok: true; archivedThreadIds: string[] }>>(),
  unarchive: local<Action>(),
});
export const ThreadDeletion = defineService("threads/deletion", {
  delete:
    local<
      (
        threadId: string,
        confirmation: { childThreadsConfirmed: boolean },
      ) => Promise<Operation>
    >(),
});
export const ThreadControls = defineService("threads/controls", {
  stop: local<Action<Operation & { status: ThreadStatus }>>(),
  compact: local<Action>(),
  clearContext: local<Action>(),
  cancelPlan: local<Action>(),
  clearGoal: local<Action>(),
});
