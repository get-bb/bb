import type { HeadState } from "./thread-timeline.js";
import { defineService, local } from "./contract.js";
import type { Project } from "./projects.js";
import type { ThreadSection } from "./history.js";

export type ThreadStatus =
  | "pending"
  | "idle"
  | "starting"
  | "active"
  | "stopping"
  | "error";
interface ThreadRow {
  id: string;
  projectId: string;
  environmentId: string | null;
  providerId: string;
  title: string | null;
  titleFallback: string | null;
  sectionId: string | null;
  status: ThreadStatus;
  parentThreadId: string | null;
  lifecycleOwnerThreadId: string | null;
  sourceThreadId: string | null;
  originKind: "fork" | null;
  originPluginId: string | null;
  visibility: "visible" | "hidden";
  parentNotifications: "auto" | "stuck" | "off";
  archivedAt: number | null;
  pinnedAt: number | null;
  deletedAt: number | null;
  lastReadAt: number | null;
  latestAttentionAt: number;
  createdAt: number;
  updatedAt: number;
  runtime: {
    displayStatus: ThreadStatus | "provisioning" | "waiting-for-host";
    failure: "provisioning" | null;
  };
  workEnvironmentIds: string[];
}
export interface ThreadDetail extends ThreadRow {
  activeBackgroundAgentCount: number;
  canRestoreEnvironment: boolean;
  canEditMessages: boolean;
  canSpawnChild: boolean;
  failedTurn: {
    turnRequestId: string;
    inputAccepted: boolean;
    retryQueued: boolean;
  } | null;
  queuedMessageCount: number;
}
export interface ThreadListEntry extends ThreadRow {
  statusChangedAt: number;
  activity: {
    activeWorkflowCount: number;
    activeBackgroundAgentCount: number;
    activeBackgroundCommandCount: number;
    activePlanModeCount: number;
  };
  queuedWork: "none" | "waiting" | "failed";
  pinSortKey: string | null;
  hasPendingInteraction: boolean;
  environmentHostId: string | null;
  environmentName: string | null;
  environmentBranchName: string | null;
  environmentPath: string | null;
  environmentStatus:
    | "creating"
    | "provisioning"
    | "ready"
    | "error"
    | "destroyed"
    | null;
  environmentHostLifecycle:
    | "active"
    | "removing"
    | "cleanup-failed"
    | "removed"
    | null;
  environmentProviderId: string | null;
  environmentIsWorktree: boolean | null;
  environmentWorkspaceDisplayKind:
    | "managed-worktree"
    | "unmanaged-worktree"
    | "other";
}
export interface ProjectWithThreads extends Project {
  threads: ThreadListEntry[];
  defaultExecutionOptions: {
    providerId: string;
    model: string;
    reasoningLevel: string;
    permissionMode: "accept-edits" | "auto" | "full";
    serviceTier: string;
  } | null;
}
type Filters = {
  projectId?: string;
  hostId?: string;
  includeHidden?: boolean;
  parentThreadId?: string;
};
type List = Filters & {
  limit: number;
  offset?: number;
  threadIds?: readonly string[];
  environmentId?: string;
  sectionId?: string;
  unsectioned?: boolean;
  archived?: boolean;
  hasParent?: boolean;
  originKind?: "fork";
  originPluginId?: string;
  sourceThreadId?: string;
};
type Count = Filters & {
  groupBy?: "host" | "provider" | "project";
  includeArchived?: boolean;
  providerId?: string;
  status?: ThreadStatus;
};
export type Sidebar = {
  sections: ThreadSection[];
  projects: ProjectWithThreads[];
  personalProject: ProjectWithThreads;
  page?: {
    nextCursor: string | null;
    hasUnread: boolean;
    pendingCount: number;
    attention?: { unreadThreadIds: string[]; pendingThreadIds: string[] };
  };
};
type Page = {
  cursor?: string;
  limit?: number;
  sectionId?: string;
  unsectioned?: boolean;
};
type Bootstrap = { view: "compact"; attention?: "ids"; limit?: number };
type Query<I, O> = (input: I, signal?: AbortSignal) => Promise<O>;
export const ThreadDirectory = defineService("threads/directory", {
  get: local<
    (threadId: string, signal?: AbortSignal) => Promise<ThreadDetail>
  >(),
  list: local<Query<List, ThreadListEntry[]>>(),
  running:
    local<
      (signal?: AbortSignal) => Promise<{ id: string; hostId: string | null }[]>
    >(),
  count:
    local<
      Query<
        Count,
        { total: number; groups?: { key: string | null; count: number }[] }
      >
    >(),
  projects: local<Query<{ includePersonal?: boolean }, ProjectWithThreads[]>>(),
  sidebar:
    local<(input?: Bootstrap, signal?: AbortSignal) => Promise<Sidebar>>(),
  page: local<
    Query<Page, { threads: ThreadListEntry[]; nextCursor: string | null }>
  >(),
  mentions:
    local<
      Query<string[], { threadId: string; projectId: string; label: string }[]>
    >(),
});
interface SearchGroup {
  total: number;
  totalCapped: boolean;
  results: {
    thread: ThreadListEntry;
    matches: {
      sourceKind:
        | "title"
        | "title_fallback"
        | "user_message"
        | "assistant_message"
        | "system_message";
      text: string;
      highlightRanges: { start: number; end: number }[];
      sourceSeq: number | null;
    }[];
  }[];
}
export const ThreadSearch = defineService("threads/search", {
  search:
    local<
      Query<
        { query: string; limitPerGroup?: number },
        { active: SearchGroup; archived: SearchGroup }
      >
    >(),
});
type Marker = (threadId: string) => Promise<ThreadDetail>;
export const ThreadMarkers = defineService("threads/markers", {
  markRead: local<Marker>(),
  markUnread: local<Marker>(),
  pin: local<Marker>(),
  unpin: local<Marker>(),
  reorderPinned:
    local<
      (
        threadId: string,
        input: { previousThreadId: string | null; nextThreadId: string | null },
      ) => Promise<ThreadListEntry[]>
    >(),
});

export interface Overview {
  project: Project | null;
  thread: Pick<
    ThreadDetail,
    | "id"
    | "title"
    | "projectId"
    | "environmentId"
    | "pinnedAt"
    | "parentThreadId"
    | "parentNotifications"
    | "status"
  > | null;
  childThreads: ThreadListEntry[] | null;
  pendingTodos: HeadState["pendingTodos"];
}
export const ThreadOverview = defineService("threads/overview", {
  get: local<
    (
      threadId?: string,
      input?: { projectId?: string },
      signal?: AbortSignal,
    ) => Promise<Overview>
  >(),
});
export const WorkspaceActivity = defineService("system/activity", {
  attention:
    local<(signal?: AbortSignal) => Promise<{ hasAttention: boolean }>>(),
  quitPrompt:
    local<
      () => Promise<{ confirmDesktopQuit: boolean; runningAgentCount: number }>
    >(),
});
