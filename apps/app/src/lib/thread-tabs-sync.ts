import { closeSecondaryPanelTabInState } from "@bb/client-core";
import type { QueryClient } from "@tanstack/react-query";
import {
  threadTabsSchema,
  type ThreadTab,
  type ThreadTabsResponse,
} from "@bb/server-contract";
import { appToast } from "@/components/ui/app-toast";
import {
  getCachedThreadTabs,
  invalidateCachedThreadTabs,
  setCachedThreadTabs,
} from "@/hooks/cache-owners/thread-tabs-cache-owner";
import { BbHttpError, sdk } from "./sdk";
import {
  areFixedPanelTabsEquivalent,
  ensureOpenFixedPanelHasActiveTab,
  migrateLegacyFixedPanelTab,
  type FixedPanelTab,
  type FixedPanelTabsState,
} from "./fixed-panel-tabs-state";

interface ThreadTabsSyncArgs {
  queryClient: QueryClient;
  threadId: string;
}

interface PersistThreadTabsArgs extends ThreadTabsSyncArgs {
  previousTabs: readonly FixedPanelTab[];
  tabs: readonly FixedPanelTab[];
}

interface MigrateLocalThreadTabsArgs extends ThreadTabsSyncArgs {
  tabs: readonly FixedPanelTab[];
}

const writeQueues = new WeakMap<QueryClient, Map<string, Promise<void>>>();
const pendingWriteCounts = new WeakMap<QueryClient, Map<string, number>>();
const attemptedLocalMigrations = new WeakMap<QueryClient, Set<string>>();
const MAX_WRITE_ATTEMPTS = 3;

type PersistedThreadFixedPanelTab = Exclude<
  FixedPanelTab,
  { kind: "plugin-page-fixed" | "plugin-detail" }
>;

function isClientOnlyThreadTab(tab: FixedPanelTab): boolean {
  return tab.kind === "plugin-page-fixed" || tab.kind === "plugin-detail";
}

function persistedThreadTabs(
  tabs: readonly (FixedPanelTab | ThreadTab)[],
): readonly PersistedThreadFixedPanelTab[] {
  const seenTabIds = new Set<string>();
  return tabs
    .filter(
      (tab): tab is PersistedThreadFixedPanelTab =>
        tab.kind !== "side-chat" &&
        tab.kind !== "plugin-page-fixed" &&
        tab.kind !== "plugin-detail",
    )
    .map(migrateLegacyFixedPanelTab)
    .filter((tab) => {
      if (seenTabIds.has(tab.id)) return false;
      seenTabIds.add(tab.id);
      return true;
    });
}

export function areThreadTabListsEquivalent(
  left: readonly (FixedPanelTab | ThreadTab)[],
  right: readonly (FixedPanelTab | ThreadTab)[],
): boolean {
  const leftTabs = persistedThreadTabs(left);
  const rightTabs = persistedThreadTabs(right);
  return (
    leftTabs.length === rightTabs.length &&
    leftTabs.every((tab, index) => {
      const other = rightTabs[index];
      return other !== undefined && areFixedPanelTabsEquivalent(tab, other);
    })
  );
}

export function reconcileFixedPanelTabsState(
  current: FixedPanelTabsState,
  serverTabs: readonly ThreadTab[],
): FixedPanelTabsState {
  if (areThreadTabListsEquivalent(current.secondary.tabs, serverTabs)) {
    return current;
  }
  const tabs: FixedPanelTab[] = [...persistedThreadTabs(serverTabs)];
  current.secondary.tabs.forEach((tab, index) => {
    if (isClientOnlyThreadTab(tab) && !tabs.some(({ id }) => id === tab.id)) {
      tabs.splice(Math.min(index, tabs.length), 0, tab);
    }
  });
  const retainedIds = new Set(tabs.map((tab) => tab.id));
  let reconciled = current;
  for (const tab of current.secondary.tabs) {
    if (!retainedIds.has(tab.id)) {
      reconciled = closeSecondaryPanelTabInState(reconciled, tab.id);
    }
  }
  const activeTabId = reconciled.secondary.activeTabId;
  return {
    ...current,
    secondary: {
      ...reconciled.secondary,
      isOpen: current.secondary.isOpen,
      activeTabId,
      tabs,
    },
  };
}

export type FixedPanelTabsHydration =
  | { kind: "migrate-local-tabs" }
  | { kind: "replace"; state: FixedPanelTabsState };

export function resolveFixedPanelTabsHydration({
  current,
  hasPendingWrite,
  localTabs,
  server,
}: {
  current: FixedPanelTabsState;
  hasPendingWrite: boolean;
  localTabs: readonly FixedPanelTab[];
  server: ThreadTabsResponse;
}): FixedPanelTabsHydration | null {
  if (hasPendingWrite) return null;
  if (server.revision === 0 && localTabs.length > 0) {
    return { kind: "migrate-local-tabs" };
  }
  const next = ensureOpenFixedPanelHasActiveTab(
    reconcileFixedPanelTabsState(current, server.tabs),
  );
  return next === current ? null : { kind: "replace", state: next };
}

function getWriteQueue(queryClient: QueryClient): Map<string, Promise<void>> {
  let queue = writeQueues.get(queryClient);
  if (queue === undefined) {
    queue = new Map();
    writeQueues.set(queryClient, queue);
  }
  return queue;
}

function adjustPendingWriteCount(
  queryClient: QueryClient,
  threadId: string,
  adjustment: 1 | -1,
): void {
  let counts = pendingWriteCounts.get(queryClient);
  if (counts === undefined) {
    counts = new Map();
    pendingWriteCounts.set(queryClient, counts);
  }
  const nextCount = (counts.get(threadId) ?? 0) + adjustment;
  if (nextCount <= 0) {
    counts.delete(threadId);
  } else {
    counts.set(threadId, nextCount);
  }
}

export function hasPendingThreadTabsWrite(
  queryClient: QueryClient,
  threadId: string,
): boolean {
  return (pendingWriteCounts.get(queryClient)?.get(threadId) ?? 0) > 0;
}

async function readCurrentThreadTabs({
  queryClient,
  threadId,
}: ThreadTabsSyncArgs): Promise<ThreadTabsResponse> {
  const cached = getCachedThreadTabs(queryClient, threadId);
  if (cached !== undefined) {
    return cached;
  }
  const response = await sdk.threads.tabs.get({ threadId });
  setCachedThreadTabs(queryClient, threadId, response);
  return response;
}

function isThreadTabsConflict(error: unknown): boolean {
  return (
    error instanceof BbHttpError &&
    error.status === 409 &&
    error.code === "thread_tabs_conflict"
  );
}

function withServerDesktopTarget(
  local: PersistedThreadFixedPanelTab,
  server: PersistedThreadFixedPanelTab,
): PersistedThreadFixedPanelTab {
  if (local.kind !== "browser" || server.kind !== "browser") return local;
  if (local.desktopTarget === server.desktopTarget) return local;
  const { desktopTarget: _localTarget, ...rest } = local;
  return server.desktopTarget === undefined
    ? rest
    : { ...rest, desktopTarget: server.desktopTarget };
}

export function mergeThreadTabChanges(
  serverTabs: readonly ThreadTab[],
  previousTabs: readonly FixedPanelTab[],
  nextTabs: readonly FixedPanelTab[],
): readonly PersistedThreadFixedPanelTab[] {
  const next = persistedThreadTabs(nextTabs);
  if (previousTabs.length === 0 && serverTabs.length === 0) return next;
  const previous = persistedThreadTabs(previousTabs);
  const previousById = new Map(previous.map((tab) => [tab.id, tab]));
  const nextById = new Map(next.map((tab) => [tab.id, tab]));
  const merged = persistedThreadTabs(serverTabs)
    .filter((tab) => !previousById.has(tab.id) || nextById.has(tab.id))
    .map((tab) => {
      const before = previousById.get(tab.id);
      const after = nextById.get(tab.id);
      return before !== undefined &&
        after !== undefined &&
        !areFixedPanelTabsEquivalent(before, after)
        ? withServerDesktopTarget(after, tab)
        : tab;
    });
  for (const [index, tab] of next.entries()) {
    if (previousById.has(tab.id)) continue;
    const existingIndex = merged.findIndex((item) => item.id === tab.id);
    const followingIds = new Set(next.slice(index + 1).map((item) => item.id));
    if (
      existingIndex !== -1 &&
      !merged.some((item) => followingIds.has(item.id))
    ) {
      continue;
    }
    const existing =
      existingIndex === -1 ? undefined : merged.splice(existingIndex, 1)[0];
    const insertionIndex = merged.findIndex((item) =>
      followingIds.has(item.id),
    );
    merged.splice(
      insertionIndex === -1 ? merged.length : insertionIndex,
      0,
      existing ?? tab,
    );
  }
  const retainedIds = new Set(merged.map((tab) => tab.id));
  const beforeOrder = previous.filter(
    (tab) => nextById.has(tab.id) && retainedIds.has(tab.id),
  );
  const afterOrder = next.filter(
    (tab) => previousById.has(tab.id) && retainedIds.has(tab.id),
  );
  if (beforeOrder.some((tab, index) => tab.id !== afterOrder[index]?.id)) {
    const ordered = next
      .filter((tab) => retainedIds.has(tab.id))
      .map((tab) => merged.find((item) => item.id === tab.id) ?? tab);
    let index = 0;
    return merged.map((tab) =>
      nextById.has(tab.id) ? (ordered[index++] ?? tab) : tab,
    );
  }
  return merged;
}

async function persistThreadTabs({
  previousTabs,
  tabs,
  queryClient,
  threadId,
}: PersistThreadTabsArgs): Promise<void> {
  let current = await readCurrentThreadTabs({ queryClient, threadId });
  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt++) {
    const tabsToPersist = mergeThreadTabChanges(
      current.tabs,
      previousTabs,
      tabs,
    );
    if (
      !current.tabs.some(
        (tab) => tab.kind === "git-diff" || tab.kind === "thread-info",
      ) &&
      areThreadTabListsEquivalent(current.tabs, tabsToPersist)
    ) {
      return;
    }
    try {
      const response = await sdk.threads.tabs.update({
        expectedRevision: current.revision,
        tabs: threadTabsSchema.parse(tabsToPersist),
        threadId,
      });
      setCachedThreadTabs(queryClient, threadId, response);
      return;
    } catch (error) {
      if (!isThreadTabsConflict(error) || attempt === MAX_WRITE_ATTEMPTS) {
        throw error;
      }
      current = await sdk.threads.tabs.get({ threadId });
      setCachedThreadTabs(queryClient, threadId, current);
    }
  }
}

async function migrateLocalThreadTabs({
  queryClient,
  tabs,
  threadId,
}: MigrateLocalThreadTabsArgs): Promise<void> {
  const current = await readCurrentThreadTabs({ queryClient, threadId });
  if (current.revision !== 0) {
    return;
  }
  const tabsToPersist = persistedThreadTabs(tabs);
  const response = await sdk.threads.tabs.update({
    expectedRevision: 0,
    tabs: threadTabsSchema.parse(tabsToPersist),
    threadId,
  });
  setCachedThreadTabs(queryClient, threadId, response);
}

function enqueueThreadTabsWrite(
  { queryClient, threadId }: ThreadTabsSyncArgs,
  operation: () => Promise<void>,
): void {
  const queue = getWriteQueue(queryClient);
  const previous = queue.get(threadId) ?? Promise.resolve();
  adjustPendingWriteCount(queryClient, threadId, 1);
  const next = previous.catch(() => undefined).then(operation);
  queue.set(threadId, next);

  let didFail = false;
  void next
    .catch((error: unknown) => {
      didFail = true;
      if (!isThreadTabsConflict(error)) {
        appToast.error("Couldn’t sync tabs", {
          description:
            error instanceof Error ? error.message : "Please try again.",
        });
      }
    })
    .finally(() => {
      adjustPendingWriteCount(queryClient, threadId, -1);
      if (didFail) {
        invalidateCachedThreadTabs(queryClient, threadId);
      }
      if (queue.get(threadId) === next) {
        queue.delete(threadId);
      }
    });
}

export function scheduleThreadTabsPersistence(
  args: PersistThreadTabsArgs,
): void {
  enqueueThreadTabsWrite(args, () => persistThreadTabs(args));
}

export function scheduleLocalThreadTabsMigration(
  args: MigrateLocalThreadTabsArgs,
): void {
  let attempted = attemptedLocalMigrations.get(args.queryClient);
  if (attempted === undefined) {
    attempted = new Set();
    attemptedLocalMigrations.set(args.queryClient, attempted);
  }
  if (attempted.has(args.threadId)) {
    return;
  }
  attempted.add(args.threadId);
  enqueueThreadTabsWrite(args, () => migrateLocalThreadTabs(args));
}
