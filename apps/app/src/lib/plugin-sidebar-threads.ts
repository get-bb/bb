import { withPlainNames } from "@get-bb/plugin-sdk/internal/plain-names";
import type { ThreadListEntry } from "@bb/domain";
import type {
  PluginSidebarThread,
  PluginSidebarThreadActivity,
  PluginThreadStatusThread,
} from "@get-bb/plugin-sdk";
import { experimental_resolveThreadStatus } from "@get-bb/plugin-sdk/internal/thread-status";
import { isThreadRead } from "@bb/client-core";
import {
  EMPTY_TITLE_MENTION_RESOURCES,
  resolveThreadTitleDisplayText,
  type ThreadTitleMentionResources,
} from "@/components/thread/ThreadTitleMentions";
import { getThreadDisplayTitle } from "./thread-title";
import { getThreadLocationPath } from "./route-paths";
import { persistentHostIconName } from "./host-display";

export interface PluginSidebarThreadHostInfo {
  name: string;
  icon: string;
}

type PluginSidebarThreadActivityWithRetiredGoals =
  PluginSidebarThreadActivity & { goals: 0 };

export function toThreadStatusThread(
  entry: ThreadListEntry,
): PluginThreadStatusThread {
  const activity: PluginSidebarThreadActivityWithRetiredGoals = {
    workflows: entry.activity.activeWorkflowCount,
    backgroundAgents: entry.activity.activeBackgroundAgentCount,
    backgroundCommands: entry.activity.activeBackgroundCommandCount,
    planMode: entry.activity.activePlanModeCount,
    goals: 0,
  };
  return {
    status: entry.status,
    runtimeStatus: entry.runtime.displayStatus,
    queuedWork: entry.queuedWork,
    hasPendingInteraction: entry.hasPendingInteraction,
    activity,
    isUnread: !isThreadRead(entry),
    parentThreadId: entry.parentThreadId,
  };
}

export function toPluginSidebarThread(
  entry: ThreadListEntry,
  hostsById: ReadonlyMap<string, PluginSidebarThreadHostInfo> = new Map(),
  titleResources: ThreadTitleMentionResources = EMPTY_TITLE_MENTION_RESOURCES,
): PluginSidebarThread {
  const statusThread = toThreadStatusThread(entry);
  const { indicator, label } = experimental_resolveThreadStatus({
    thread: statusThread,
    hiddenThreads: [],
    hasUnsubmittedDraft: false,
    rowStatus: null,
  });

  return withPlainNames({
    ...statusThread,
    id: entry.id,
    projectId: entry.projectId,
    title: entry.title,
    titleFallback: entry.titleFallback,
    displayTitle: resolveThreadTitleDisplayText(
      getThreadDisplayTitle(entry),
      titleResources,
    ),
    parentNotifications: entry.parentNotifications,
    lifecycleOwnerThreadId: entry.lifecycleOwnerThreadId,
    sourceThreadId: entry.sourceThreadId,
    sectionId: entry.sectionId,
    originKind: entry.originKind,
    originPluginId: entry.originPluginId,
    providerId: entry.providerId,
    indicator,
    indicatorLabel: label,
    isPinned: entry.pinnedAt !== null,
    pinnedAt: entry.pinnedAt,
    pinSortKey: entry.pinSortKey,
    isArchived: entry.archivedAt !== null,
    archivedAt: entry.archivedAt,
    href: getThreadLocationPath({
      projectId: entry.projectId,
      threadId: entry.id,
    }),
    isHidden: entry.visibility === "hidden",
    environment:
      entry.environmentId === null
        ? null
        : {
            id: entry.environmentId,
            name: entry.environmentName,
            branchName: entry.environmentBranchName,
            path: entry.environmentPath,
            isWorktree: entry.environmentIsWorktree,
            providerId: entry.environmentProviderId,
            workspaceDisplayKind: entry.environmentWorkspaceDisplayKind,
          },
    experimental_workEnvironmentIds: entry.workEnvironmentIds,
    experimental_model: entry.model,
    host:
      entry.environmentHostId === null
        ? null
        : withPlainNames({
            id: entry.environmentHostId,
            name:
              hostsById.get(entry.environmentHostId)?.name ??
              entry.environmentHostId,
            experimental_icon:
              hostsById.get(entry.environmentHostId)?.icon ??
              persistentHostIconName(null),
          }),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    lastReadAt: entry.lastReadAt,
    latestAttentionAt: entry.latestAttentionAt,
    experimental_statusChangedAt: entry.statusChangedAt,
  });
}
