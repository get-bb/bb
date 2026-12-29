import type { ThreadListEntry } from "@bb/domain";
import type { PluginThreadStatus } from "@get-bb/plugin-sdk";
import { experimental_resolveThreadStatus } from "@get-bb/plugin-sdk/internal/thread-status";
import { usePromptDraftHasInput } from "@/hooks/usePromptDraftStorage";
import { toThreadStatusThread } from "@/lib/plugin-sidebar-threads";
import {
  usePluginThreadRowStatus,
  usePluginThreadRowStatuses,
} from "@/lib/plugin-thread-row-status";

export function useThreadListEntryStatus(
  thread: ThreadListEntry,
): PluginThreadStatus {
  const hasDraft = usePromptDraftHasInput({
    kind: "thread",
    projectId: thread.projectId,
    threadId: thread.id,
  });
  const rowStatus = usePluginThreadRowStatus(thread.id);
  return experimental_resolveThreadStatus({
    thread: toThreadStatusThread(thread),
    hiddenThreads: [],
    hasUnsubmittedDraft: hasDraft,
    rowStatus,
  });
}

export function useHiddenThreadListEntryStatuses(
  threads: readonly ThreadListEntry[],
  draftThreadIds: ReadonlySet<string>,
): PluginThreadStatus[] {
  const rowStatuses = usePluginThreadRowStatuses();
  return threads.map((thread) =>
    experimental_resolveThreadStatus({
      thread: null,
      hiddenThreads: [toThreadStatusThread(thread)],
      hasUnsubmittedDraft: draftThreadIds.has(thread.id),
      rowStatus: rowStatuses.get(thread.id) ?? null,
    }),
  );
}
