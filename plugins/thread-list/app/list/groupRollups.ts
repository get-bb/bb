import { useMemo } from "react";
import { resolveThreadStatus } from "@get-bb/plugin/experimental-ui";
import {
  useSidebarSplitLayout,
  useSidebarThreadRowStatuses,
  type SidebarSplitPane,
  type SidebarThreadRowStatus,
  type ThreadStatus,
} from "@get-bb/plugin/ui";
import type { SidebarThread } from "../model/sidebar-thread.js";
import { useThreadsHaveDraft } from "./sidebarDraftPresence.js";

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

export function usePluginThreadRowStatusForThreads(
  threads: readonly { id: string }[],
): SidebarThreadRowStatus | null {
  const statuses = useSidebarThreadRowStatuses();
  return useMemo(() => {
    for (const thread of threads) {
      const status = statuses.get(thread.id);
      if (status) return status;
    }
    return null;
  }, [statuses, threads]);
}

export const NO_HIDDEN_THREADS: readonly SidebarThread[] = [];

export function useHiddenThreadsStatus(
  threads: readonly SidebarThread[],
  rowStatus: SidebarThreadRowStatus | null,
): ThreadStatus {
  const hasUnsubmittedDraft = useThreadsHaveDraft(threads);
  return useMemo(
    () =>
      resolveThreadStatus({
        thread: null,
        hiddenThreads: threads,
        hasUnsubmittedDraft,
        rowStatus,
      }),
    [hasUnsubmittedDraft, rowStatus, threads],
  );
}
