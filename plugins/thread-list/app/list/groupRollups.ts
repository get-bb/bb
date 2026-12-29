import { useMemo } from "react";
import {
  resolveThreadStatus,
  useSidebarSplitLayout,
  useSidebarThreadRowStatuses,
  type SidebarSplitPane,
  type ThreadStatus,
} from "@get-bb/plugin/ui";
import { combineThreadStatuses } from "@/components/ui/thread-status-group";
import type { SidebarThread } from "../model/sidebar-thread.js";
import { useThreadIdsWithDraft } from "./sidebarDraftPresence.js";

export interface ThreadSplitIndicatorTarget {
  id: string;
}

interface ThreadGroupSplitIndicator {
  isOpenInSplit: boolean;
  miniMap: SidebarSplitPane[] | null;
}

const NO_INDICATOR: ThreadGroupSplitIndicator = {
  isOpenInSplit: false,
  miniMap: null,
};

export function useThreadGroupSplitIndicator(
  threads: readonly ThreadSplitIndicatorTarget[],
  enabled: boolean,
): ThreadGroupSplitIndicator {
  const layout = useSidebarSplitLayout();
  return useMemo<ThreadGroupSplitIndicator>(() => {
    if (!enabled || threads.length === 0 || layout === null) {
      return NO_INDICATOR;
    }
    const threadIds = new Set(threads.map((thread) => thread.id));
    const slots = layout.panes.map<SidebarSplitPane>((pane) => ({
      paneId: pane.paneId,
      rect: pane.rect,
      isMe: pane.threadId !== null && threadIds.has(pane.threadId),
      isFocused: pane.isFocused,
    }));
    return slots.some((slot) => slot.isMe)
      ? { isOpenInSplit: true, miniMap: slots }
      : NO_INDICATOR;
  }, [enabled, layout, threads]);
}

export const NO_HIDDEN_THREADS: readonly SidebarThread[] = [];

const NO_STATUS: ThreadStatus = {
  indicator: "none",
  rowStatus: null,
  label: null,
  isWorking: false,
};

export function useHiddenThreadsStatus(
  threads: readonly SidebarThread[],
): ThreadStatus {
  const draftThreadIds = useThreadIdsWithDraft(threads);
  const rowStatuses = useSidebarThreadRowStatuses();
  return useMemo(
    () =>
      combineThreadStatuses(
        NO_STATUS,
        threads.map((thread) =>
          resolveThreadStatus({
            thread: null,
            hiddenThreads: [thread],
            hasUnsubmittedDraft: draftThreadIds.has(thread.id),
            rowStatus: rowStatuses.get(thread.id) ?? null,
          }),
        ),
      ),
    [draftThreadIds, rowStatuses, threads],
  );
}
