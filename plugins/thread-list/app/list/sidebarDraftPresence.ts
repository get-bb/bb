import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import { useSidebarThreadDraftIds } from "@get-bb/plugin/ui";

const NO_DRAFT_THREAD_IDS: ReadonlySet<string> = new Set();

let publishedDraftThreadIds: ReadonlySet<string> = NO_DRAFT_THREAD_IDS;
let mountedSyncCount = 0;
const listeners = new Set<() => void>();

function publishDraftThreadIds(draftThreadIds: ReadonlySet<string>): void {
  if (publishedDraftThreadIds === draftThreadIds) return;
  publishedDraftThreadIds = draftThreadIds;
  for (const listener of listeners) {
    listener();
  }
}

function subscribeDraftThreadIds(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function SidebarDraftPresenceSync({
  threads,
}: {
  threads?: readonly { id: string; projectId: string }[];
}): null {
  const draftThreadIds = useSidebarThreadDraftIds(threads);

  useLayoutEffect(() => {
    publishDraftThreadIds(draftThreadIds);
  }, [draftThreadIds]);
  useLayoutEffect(() => {
    mountedSyncCount += 1;
    return () => {
      mountedSyncCount -= 1;
      if (mountedSyncCount === 0) {
        publishDraftThreadIds(NO_DRAFT_THREAD_IDS);
      }
    };
  }, []);
  return null;
}

export function useThreadIdsWithDraft(
  threads: readonly { id: string }[],
): ReadonlySet<string> {
  const getSnapshot = useCallback(
    () =>
      threads
        .filter((thread) => publishedDraftThreadIds.has(thread.id))
        .map((thread) => thread.id)
        .join(" "),
    [threads],
  );
  const draftThreadIds = useSyncExternalStore(
    subscribeDraftThreadIds,
    getSnapshot,
    () => "",
  );
  return useMemo(() => new Set(draftThreadIds.split(" ")), [draftThreadIds]);
}
