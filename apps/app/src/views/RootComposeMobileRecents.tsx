import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtom } from "jotai";
import type { ProviderInfo, ThreadListEntry } from "@bb/domain";
import { RouteAnchor } from "@/components/ui/app-route-anchor";
import { ThreadStatusGlyph } from "@/components/thread/ThreadStatusGlyph";
import { ThreadActionsContextMenu } from "@/components/thread/ThreadActionsMenu";
import { getSidebarThreadRowPaddingLeft } from "@bb/shared-ui/sidebar-row-classes";
import { SIDEBAR_WORKING_STATUS_COLOR_CLASS } from "@bb/shared-ui/sidebar-row-classes";
import { CHROME_SECTION_LABEL_CLASS } from "@bb/shared-ui/chrome-style-tokens";
import {
  COARSE_POINTER_ICON_SIZE_CLASS,
  COARSE_POINTER_TEXT_BASE_CLASS,
  COARSE_POINTER_TEXT_SM_CLASS,
} from "@bb/shared-ui/coarse-pointer-sizing";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import { Icon } from "@bb/shared-ui/icon";
import { OverflowFade } from "@bb/shared-ui/overflow-fade";
import {
  getThreadLocationPath,
  isProjectlessProjectId,
} from "@/lib/route-paths";
import {
  buildChronologicalThreadList,
  getProjectThreadItemDescendants,
  type ProjectThreadItem,
} from "@bb/client-core";
import { getThreadDisplayTitle } from "@/lib/thread-title";
import {
  ThreadTitle,
  useThreadTitleDisplayText,
} from "@/components/thread/ThreadTitleMentions";
import { formatRelativeTime } from "@/lib/relative-time";
import { getEnvironmentDisplayIconName } from "@/lib/environment-workspace-display";
import { useSystemEnvironmentProviders } from "@/hooks/queries/environment-provider-queries";
import {
  resolveEnvironmentDisplayName,
  type EnvironmentDisplayProviderLookup,
} from "@bb/core-ui";
import { getProviderIconInfo } from "@/lib/provider-icon";
import { useProviderIconLabel } from "@/components/plugin/ProviderIcon";
import { ProviderIconMark } from "@/components/plugin/ProviderIconMark";
import { cn } from "@bb/shared-ui/lib/utils";
import { usePromptDraftInputThreadIds } from "@/hooks/usePromptDraftStorage";
import { useThreadListEntryStatus } from "@/hooks/useThreadListEntryStatus";
import { mobileRecentsCollapsedThreadIdsAtom } from "./mobile-recents-collapse";

export const MOBILE_RECENT_ROW_HEIGHT_PX = 60;
export const MOBILE_RECENT_LABEL_HEIGHT_PX = 24;

const MOBILE_RECENT_ROW_HEIGHT_CLASS = "h-15";
const MOBILE_RECENT_INITIAL_MIN_ROWS = 30;
const MOBILE_RECENT_PAGE_SIZE = 40;
const LOADING_ENVIRONMENT_PROVIDER = { status: "loading" } as const;
const MISSING_ENVIRONMENT_PROVIDER = {
  status: "loaded",
  provider: null,
} as const;

type ThreadListEntryComparator = (
  left: ThreadListEntry,
  right: ThreadListEntry,
) => number;

interface GetMobileRecentThreadsArgs {
  collapsedThreadIds: ReadonlySet<string>;
  draftThreadIds: ReadonlySet<string>;
  threads: readonly ThreadListEntry[];
}

interface MobileRecentThreadRowProps {
  environmentProviderLookup: EnvironmentDisplayProviderLookup;
  highlighted: boolean;
  onToggleCollapsed: (threadId: string) => void;
  projectName: string | null;
  provider: ProviderInfo | null;
  row: MobileRecentThreadRow;
}

function repeatsProjectName(
  workspaceName: string,
  projectName: string | null,
): boolean {
  return (
    projectName !== null &&
    (workspaceName === projectName ||
      workspaceName.startsWith(`${projectName} `))
  );
}

function getMobileRecentThreadMetadata({
  environmentProviderLookup,
  projectName,
  thread,
}: {
  environmentProviderLookup: EnvironmentDisplayProviderLookup;
  projectName: string | null;
  thread: ThreadListEntry;
}): string {
  const workspaceName = resolveEnvironmentDisplayName(
    {
      name: thread.environmentName,
      branchName: thread.environmentBranchName,
      path: thread.environmentPath,
      environmentProviderId: thread.environmentProviderId,
    },
    environmentProviderLookup,
  );
  return [
    projectName,
    workspaceName !== null && repeatsProjectName(workspaceName, projectName)
      ? null
      : workspaceName,
    formatRelativeTime({
      timestamp: thread.latestAttentionAt,
      now: Date.now(),
    }),
  ]
    .filter((part): part is string => part !== null && part.length > 0)
    .join(" \u00b7 ");
}

interface RootComposeMobileRecentsProps {
  highlightedThreadId: string | null;
  projectNamesById: ReadonlyMap<string, string>;
  providersById: ReadonlyMap<string, ProviderInfo>;
  showCreatingRow: boolean;
  page?: {
    hasNextPage: boolean;
    isFetchingNextPage: boolean;
    isFetchNextPageError: boolean;
    fetchNextPage(): Promise<void>;
  };
  threads: readonly ThreadListEntry[];
}

const compareMobileRecentThreads: ThreadListEntryComparator = (left, right) => {
  const latestAttentionAtDelta =
    right.latestAttentionAt - left.latestAttentionAt;
  if (latestAttentionAtDelta !== 0) {
    return latestAttentionAtDelta;
  }

  const createdAtDelta = right.createdAt - left.createdAt;
  if (createdAtDelta !== 0) {
    return createdAtDelta;
  }

  return left.id.localeCompare(right.id);
};

export interface MobileRecentThreadRow {
  thread: ThreadListEntry;
  depth: number;
  hiddenThreads: readonly ThreadListEntry[];
  hiddenThreadsHaveDraft: boolean;
  hasChildren: boolean;
  isCollapsed: boolean;
}

const NO_HIDDEN_THREADS: readonly ThreadListEntry[] = [];

function flattenMobileRecentNodes({
  collapsedThreadIds,
  draftThreadIds,
  items,
  rows,
}: {
  collapsedThreadIds: ReadonlySet<string>;
  draftThreadIds: ReadonlySet<string>;
  items: readonly ProjectThreadItem[];
  rows: MobileRecentThreadRow[];
}): void {
  for (const { node } of items) {
    const hasChildren = node.children.length > 0;
    const isCollapsed = hasChildren && collapsedThreadIds.has(node.thread.id);
    const hiddenThreads = isCollapsed
      ? getProjectThreadItemDescendants(node.children)
      : NO_HIDDEN_THREADS;
    rows.push({
      thread: node.thread,
      depth: node.depth,
      hiddenThreads,
      hiddenThreadsHaveDraft: hiddenThreads.some((thread) =>
        draftThreadIds.has(thread.id),
      ),
      hasChildren,
      isCollapsed,
    });
    if (hasChildren && !isCollapsed) {
      flattenMobileRecentNodes({
        collapsedThreadIds,
        draftThreadIds,
        items: node.children,
        rows,
      });
    }
  }
}

export function getMobileRecentAncestorIds({
  threadId,
  threads,
}: {
  threadId: string;
  threads: readonly ThreadListEntry[];
}): string[] {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const selected = byId.get(threadId);
  if (selected === undefined || selected.visibility === "hidden") {
    return [];
  }

  const ancestorIds: string[] = [];
  let current: ThreadListEntry | undefined = selected;
  let remainingHops = byId.size;
  while (current !== undefined && remainingHops > 0) {
    const parentThreadId: string | null = current.parentThreadId;
    if (parentThreadId === null) break;
    const parent = byId.get(parentThreadId);
    if (parent === undefined) break;
    ancestorIds.push(parent.id);
    current = parent;
    remainingHops -= 1;
  }
  return ancestorIds;
}

function getFirstPaintMobileRecentRowCount(): number {
  return Math.ceil(window.innerHeight / MOBILE_RECENT_ROW_HEIGHT_PX) + 1;
}

function getInitialVisibleRowCount(): number {
  return Math.max(
    MOBILE_RECENT_INITIAL_MIN_ROWS,
    getFirstPaintMobileRecentRowCount() + 15,
  );
}

export function getMobileRecentThreads({
  collapsedThreadIds,
  draftThreadIds,
  threads,
}: GetMobileRecentThreadsArgs): MobileRecentThreadRow[] {
  const rows: MobileRecentThreadRow[] = [];
  flattenMobileRecentNodes({
    collapsedThreadIds,
    draftThreadIds,
    items: buildChronologicalThreadList(threads, compareMobileRecentThreads),
    rows,
  });
  return rows;
}

const MobileRecentThreadRow = memo(function MobileRecentThreadRow({
  environmentProviderLookup,
  highlighted,
  onToggleCollapsed,
  projectName,
  provider,
  row,
}: MobileRecentThreadRowProps) {
  const {
    thread,
    depth,
    hiddenThreads,
    hiddenThreadsHaveDraft,
    hasChildren,
    isCollapsed,
  } = row;
  const touchStartedBeforeLink = useRef(false);
  const threadTitle = useThreadTitleDisplayText(getThreadDisplayTitle(thread));
  const {
    indicator,
    rowStatus,
    label: indicatorLabel,
  } = useThreadListEntryStatus(thread, {
    threads: hiddenThreads,
    haveDraft: hiddenThreadsHaveDraft,
  });
  const metadataText = getMobileRecentThreadMetadata({
    environmentProviderLookup,
    projectName,
    thread,
  });
  const workspaceIconName = getEnvironmentDisplayIconName(
    environmentProviderLookup,
  );
  const providerIcon = getProviderIconInfo(
    "agent",
    thread.providerId,
    provider,
  );
  const ProviderMark = providerIcon?.icon;
  const providerLabel = useProviderIconLabel({
    providerKind: "agent",
    provider: { id: thread.providerId, displayName: providerIcon.ariaLabel },
    model: thread.model,
  });
  const providerTile = (
    <span
      role="img"
      aria-label={providerLabel}
      className={cn(
        "flex size-7 shrink-0 items-center justify-center rounded-md border border-border-seam bg-surface-raised",
        depth > 0 && "opacity-60",
      )}
    >
      {ProviderMark === undefined ? null : provider === null ? (
        <ProviderMark
          threadId={thread.id}
          className="size-4"
          model={thread.model}
        />
      ) : (
        <ProviderIconMark
          provider={provider}
          threadId={thread.id}
          icon={ProviderMark}
          model={thread.model}
          className="size-4"
        />
      )}
    </span>
  );
  return (
    <ThreadActionsContextMenu thread={thread}>
      <li
        onTouchStart={(event) => {
          const touch = event.touches[0];
          const link = event.currentTarget.querySelector("a");
          touchStartedBeforeLink.current =
            hasChildren &&
            touch !== undefined &&
            link !== null &&
            touch.clientX < link.getBoundingClientRect().left;
        }}
        style={{ paddingLeft: getSidebarThreadRowPaddingLeft(depth) }}
        className={cn(
          "flex select-none items-center gap-2.5 rounded-md pr-2",
          MOBILE_RECENT_ROW_HEIGHT_CLASS,
          highlighted && "bg-surface-selected",
        )}
      >
        {hasChildren ? (
          <button
            type="button"
            aria-expanded={!isCollapsed}
            aria-label={
              isCollapsed
                ? `Show threads under ${threadTitle}`
                : `Hide threads under ${threadTitle}`
            }
            className="group relative -ml-6 flex h-11 w-13 shrink-0 cursor-pointer items-center rounded-md pl-6 outline-none"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onToggleCollapsed(thread.id);
            }}
          >
            <Icon
              name="ChevronRight"
              className={cn(
                "absolute left-2 size-3 text-subtle-foreground transition-transform duration-150 group-hover:text-muted-foreground group-focus-visible:text-muted-foreground",
                !isCollapsed && "rotate-90",
                depth > 0 && "opacity-60",
              )}
              aria-hidden="true"
            />
            {providerTile}
          </button>
        ) : (
          providerTile
        )}
        <RouteAnchor
          href={getThreadLocationPath({
            projectId: thread.projectId,
            threadId: thread.id,
          })}
          aria-label={`Open ${threadTitle}${indicatorLabel ? ` — ${indicatorLabel}` : ""}`}
          onClick={(event) => {
            const ignoreTouchClick = touchStartedBeforeLink.current;
            touchStartedBeforeLink.current = false;
            if (event.detail > 0 && ignoreTouchClick) {
              event.preventDefault();
            }
          }}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-2.5 rounded-md text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            MOBILE_RECENT_ROW_HEIGHT_CLASS,
          )}
        >
          <span className="min-w-0 flex-1 space-y-0.5">
            <span className="flex min-w-0 items-center gap-1.5">
              <ThreadTitle
                title={getThreadDisplayTitle(thread)}
                className={cn("font-medium", COARSE_POINTER_TEXT_BASE_CLASS)}
              />
            </span>
            <span
              className={cn(
                "flex min-w-0 items-center gap-1.5 leading-4 text-muted-foreground",
                COARSE_POINTER_TEXT_SM_CLASS,
              )}
              title={metadataText}
            >
              {workspaceIconName ? (
                <Icon
                  name={workspaceIconName}
                  className="size-3.5 shrink-0"
                  aria-hidden="true"
                />
              ) : null}
              <span className="min-w-0 truncate">{metadataText}</span>
            </span>
          </span>
          {indicator !== "none" || rowStatus !== null ? (
            <span className="flex size-6 shrink-0 items-center justify-center">
              <ThreadStatusGlyph indicator={indicator} rowStatus={rowStatus} />
            </span>
          ) : null}
        </RouteAnchor>
      </li>
    </ThreadActionsContextMenu>
  );
});

export function RootComposeMobileRecents({
  highlightedThreadId,
  projectNamesById,
  providersById,
  showCreatingRow,
  page,
  threads,
}: RootComposeMobileRecentsProps) {
  const [visibleRowCount, setVisibleRowCount] = useState(
    getInitialVisibleRowCount,
  );
  const loadMoreRef = useRef<HTMLLIElement>(null);
  const { providers: environmentProviders } = useSystemEnvironmentProviders();
  const environmentProviderLookup = useMemo(() => {
    if (environmentProviders === undefined) return undefined;
    return new Map<string, EnvironmentDisplayProviderLookup>(
      environmentProviders.map((provider) => [
        provider.id,
        { status: "loaded", provider },
      ]),
    );
  }, [environmentProviders]);
  const [collapsedThreadIdList, setCollapsedThreadIdList] = useAtom(
    mobileRecentsCollapsedThreadIdsAtom,
  );
  const collapsedThreadIds = useMemo(
    () => new Set(collapsedThreadIdList),
    [collapsedThreadIdList],
  );
  const draftThreadIds = usePromptDraftInputThreadIds(threads);
  const toggleCollapsed = useCallback(
    (threadId: string) => {
      setCollapsedThreadIdList((current) =>
        current.includes(threadId)
          ? current.filter((id) => id !== threadId)
          : [...current, threadId],
      );
    },
    [setCollapsedThreadIdList],
  );
  useEffect(() => {
    if (highlightedThreadId === null) return;
    const ancestorIds = getMobileRecentAncestorIds({
      threadId: highlightedThreadId,
      threads,
    });
    if (ancestorIds.length === 0) return;
    setCollapsedThreadIdList((current) => {
      const next = current.filter((id) => !ancestorIds.includes(id));
      return next.length === current.length ? current : next;
    });
  }, [highlightedThreadId, setCollapsedThreadIdList, threads]);
  const recentThreads = useMemo(
    () =>
      getMobileRecentThreads({
        collapsedThreadIds,
        draftThreadIds,
        threads,
      }),
    [collapsedThreadIds, draftThreadIds, threads],
  );
  const highlightedRowIndex =
    highlightedThreadId === null
      ? -1
      : recentThreads.findIndex(
          ({ thread }) => thread.id === highlightedThreadId,
        );
  const effectiveVisibleRowCount = Math.max(
    visibleRowCount,
    highlightedRowIndex + 1,
  );
  const renderedThreads = recentThreads.slice(0, effectiveVisibleRowCount);
  const hasMoreRows = effectiveVisibleRowCount < recentThreads.length;

  useEffect(() => {
    const sentinel = loadMoreRef.current;
    if (!hasMoreRows || sentinel === null) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleRowCount((count) =>
            Math.max(count, effectiveVisibleRowCount + MOBILE_RECENT_PAGE_SIZE),
          );
        }
      },
      {
        root: sentinel.closest("[data-page-scroll-viewport]"),
        rootMargin: "300px 0px",
      },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [effectiveVisibleRowCount, hasMoreRows]);

  if (!showCreatingRow && recentThreads.length === 0) {
    return null;
  }

  return (
    <section
      data-root-compose-mobile-recents=""
      aria-labelledby="root-compose-mobile-recents"
      className="md:hidden"
    >
      <div className="sticky top-0 z-10 mb-1 bg-background px-2">
        <h2
          id="root-compose-mobile-recents"
          className={CHROME_SECTION_LABEL_CLASS}
        >
          Recent
        </h2>
        <OverflowFade placement="below" tone="background" size="sm" />
      </div>
      {showCreatingRow ? (
        <div
          role="status"
          className={cn(
            "flex items-center gap-2.5 rounded-md px-2 text-sm text-muted-foreground",
            MOBILE_RECENT_ROW_HEIGHT_CLASS,
          )}
        >
          <span className="min-w-0 flex-1 truncate">Creating thread</span>
          <span className="flex size-6 shrink-0 items-center justify-center">
            <ActivityMotion
              motion="spin"
              icon="Loading"
              iconClassName={cn(
                "shrink-0",
                SIDEBAR_WORKING_STATUS_COLOR_CLASS,
                COARSE_POINTER_ICON_SIZE_CLASS,
              )}
              aria-hidden
            />
          </span>
        </div>
      ) : null}
      {recentThreads.length > 0 ? (
        <ul className="space-y-px">
          {renderedThreads.map((row) => (
            <MobileRecentThreadRow
              key={row.thread.id}
              environmentProviderLookup={
                row.thread.environmentProviderId === null
                  ? MISSING_ENVIRONMENT_PROVIDER
                  : environmentProviderLookup === undefined
                    ? LOADING_ENVIRONMENT_PROVIDER
                    : (environmentProviderLookup.get(
                        row.thread.environmentProviderId,
                      ) ?? MISSING_ENVIRONMENT_PROVIDER)
              }
              highlighted={row.thread.id === highlightedThreadId}
              onToggleCollapsed={toggleCollapsed}
              provider={providersById.get(row.thread.providerId) ?? null}
              projectName={
                isProjectlessProjectId(row.thread.projectId)
                  ? null
                  : (projectNamesById.get(row.thread.projectId) ?? null)
              }
              row={row}
            />
          ))}
          {hasMoreRows ? (
            <li
              ref={loadMoreRef}
              data-mobile-recents-sentinel=""
              aria-hidden="true"
              className="h-px"
            />
          ) : null}
        </ul>
      ) : null}
      {!hasMoreRows && page?.hasNextPage && (
        <button
          type="button"
          className="px-2 py-2 text-sm text-muted-foreground"
          disabled={page.isFetchingNextPage}
          onClick={() => void page.fetchNextPage()}
        >
          {page.isFetchingNextPage
            ? "Loading…"
            : page.isFetchNextPageError
              ? "Retry loading"
              : "Load more threads"}
        </button>
      )}
    </section>
  );
}
