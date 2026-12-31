import type { SidebarThreadsState } from "@get-bb/plugin/ui";
import { useOptionalService } from "@get-bb/plugin/app";
import { NavigationHeader } from "bb-plugin-navigation/contract";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useCallback,
  type ReactNode,
} from "react";
import { useAtom } from "jotai";
import { ArchiveActionContext } from "./ThreadListVisibility.js";
import { SidebarVisibilityActionContent } from "./SidebarVisibilityControls.js";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
} from "@/components/ui/context-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import {
  buildProjectThreadGroups,
  type ProjectThreadItem,
  type ThreadComparator,
} from "../model/project-thread-groups.js";
import { useSidebarArchivedThreads } from "../model/use-sidebar-data.js";
import {
  sidebarShowArchivedAtom,
  sidebarHiddenGroupsAtom,
} from "../preferences/atoms.js";
import { SidebarStickyTier, useSidebarScrollArea } from "../ui/sidebar.js";
import {
  ProjectThreadTree,
  type ProjectThreadListState,
} from "./ProjectRow.js";

export function ThreadListViews({
  children,
  archive,
}: {
  children: ReactNode;
  archive?: ReactNode;
}) {
  const [open, setOpen] = useAtom(sidebarShowArchivedAtom);
  const [hidden, setHidden] = useAtom(sidebarHiddenGroupsAtom);
  const area = useSidebarScrollArea();
  const scroll = area.kind === "sidebar" ? area.element : null;
  const activeScroll = useRef(0);
  const button = useRef<HTMLButtonElement>(null);
  const switching = useRef(false);
  const switchView = useCallback(() => {
    if (!open) activeScroll.current = scroll?.scrollTop ?? 0;
    switching.current = true;
    setOpen(!open);
  }, [open, scroll, setOpen]);
  useLayoutEffect(() => {
    if (!switching.current) return;
    switching.current = false;
    scroll?.scrollTo({
      top: open ? 0 : activeScroll.current,
      behavior: "instant",
    });
    button.current?.focus({ preventScroll: true });
  }, [open, scroll]);

  if (!archive) return children;
  if (!open) {
    return (
      <ArchiveActionContext.Provider value={switchView}>
        {children}
        {!hidden.includes("archived") && (
          <div className="[[data-sidebar-sticky-stack]:has([data-customizing-list])_&]:hidden sticky bottom-0 z-[65] mt-auto bg-sidebar py-1 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-4 before:bg-gradient-to-t before:from-sidebar before:to-transparent">
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <Button
                  ref={button}
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start gap-2 px-2 text-sm font-normal text-muted-foreground max-md:pointer-coarse:h-11"
                  onClick={switchView}
                >
                  <Icon name="Archive" aria-hidden="true" className="size-4" />
                  Archived
                  <Icon
                    name="ChevronRight"
                    aria-hidden="true"
                    className="ml-auto size-3.5"
                  />
                </Button>
              </ContextMenuTrigger>
              <ContextMenuContent aria-label="Archived options">
                <ContextMenuItem
                  onSelect={() =>
                    setHidden((ids) =>
                      ids.includes("archived") ? ids : [...ids, "archived"],
                    )
                  }
                >
                  <SidebarVisibilityActionContent
                    visible
                    label="Hide from list"
                  />
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          </div>
        )}
      </ArchiveActionContext.Provider>
    );
  }
  return (
    <section
      aria-label="Archived threads"
      data-testid="sidebar-archived-section"
      data-sidebar-overflow="true"
      className="text-sm"
    >
      <ArchiveBack onBack={switchView} />
      {archive}
    </section>
  );
}

const archiveHeader = { title: "Archived", backLabel: "Back to threads" };

function ArchiveBack({ onBack }: { onBack: () => void }) {
  const header = useOptionalService(NavigationHeader);
  const [visibleInHeader, setVisibleInHeader] = useState(false);
  useLayoutEffect(
    () =>
      header?.showBack({
        ...archiveHeader,
        onBack,
        onVisibleChange: setVisibleInHeader,
      }),
    [header, onBack],
  );
  if (visibleInHeader) return null;
  return (
    <SidebarStickyTier
      tier="label"
      data-sidebar-back-header=""
      className="min-h-7 items-center px-0 text-sidebar-foreground max-md:pointer-coarse:min-h-11"
    >
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label={archiveHeader.backLabel}
              className="h-7 w-8 shrink-0 max-md:pointer-coarse:-mx-1 max-md:pointer-coarse:size-11 max-md:pointer-coarse:[&_[data-icon-root]]:size-5"
              onClick={onBack}
            >
              <Icon name="ArrowLeft" className="size-4" aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{archiveHeader.backLabel}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <h2 className="pointer-events-none min-w-0 flex-1 truncate text-sm font-medium">
        {archiveHeader.title}
      </h2>
    </SidebarStickyTier>
  );
}

const monthDay = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});
const fullDate = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

function groupByArchiveDate(items: readonly ProjectThreadItem[]) {
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const groups = new Map<string, ProjectThreadItem[]>();
  for (const item of items) {
    if (item.kind !== "thread" || item.node.thread.parentThreadId !== null)
      continue;
    const timestamp = item.node.thread.archivedAt;
    const date = timestamp === null ? null : new Date(timestamp);
    let label: string;
    if (!date) label = "Earlier";
    else if (date.toDateString() === today.toDateString()) label = "Today";
    else if (date.toDateString() === yesterday.toDateString())
      label = "Yesterday";
    else if (date.getFullYear() === today.getFullYear())
      label = monthDay.format(date);
    else label = fullDate.format(date);
    const group = groups.get(label);
    if (group) group.push(item);
    else groups.set(label, [item]);
  }
  return groups;
}

const compareByArchivedAtDescending: ThreadComparator = (left, right) =>
  (right.archivedAt ?? 0) - (left.archivedAt ?? 0) ||
  right.id.localeCompare(left.id);

interface ArchivedThreadsSectionProps {
  selectedThreadId?: string;
  collapsedEnvironmentIds: Set<string>;
  onProjectSelect?: () => void;
  onToggleEnvironmentCollapsed: (environmentId: string) => void;
}

export function ArchivedThreads(props: ArchivedThreadsSectionProps) {
  const { status, threads, archived } = useSidebarArchivedThreads();
  const [expandedIds, setExpandedIds] = useState(() => new Set<string>());
  const collapsedThreadIds = useMemo(() => {
    const ids = new Set<string>();
    for (const { parentThreadId } of threads) {
      if (parentThreadId !== null && !expandedIds.has(parentThreadId)) {
        ids.add(parentThreadId);
      }
    }
    return ids;
  }, [threads, expandedIds]);
  const onToggleThreadCollapsed = useCallback((id: string) => {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);
  const rootItems = useMemo(
    () =>
      buildProjectThreadGroups(threads, compareByArchivedAtDescending, false),
    [threads],
  );
  const threadListState: ProjectThreadListState =
    status === "ready"
      ? { status, threads: [...threads] }
      : { status: status === "error" ? "unavailable" : "loading" };
  const treeProps = {
    ...props,
    collapsedThreadIds,
    onToggleThreadCollapsed,
    threadListState,
    compareThreads: compareByArchivedAtDescending,
  };
  if (status !== "ready") return <ProjectThreadTree {...treeProps} />;
  const groups = groupByArchiveDate(rootItems);
  return (
    <>
      {groups.size === 0 ? (
        <p className="px-2 py-1.5 text-xs text-subtle-foreground">
          {rootItems.length
            ? "No archived top-level threads"
            : "No archived threads"}
        </p>
      ) : null}
      {Array.from(groups, ([day, items]) => (
        <div key={day} className="mb-3">
          <h3 className="px-2 py-1 text-xs font-normal leading-5 text-muted-foreground">
            {day}
          </h3>
          <ProjectThreadTree {...treeProps} rootItems={items} />
        </div>
      ))}
      <ArchivedThreadsPager archived={archived} />
    </>
  );
}

export function ArchivedThreadsPager({
  archived,
}: {
  archived: SidebarThreadsState["archived"];
}) {
  if (!archived?.hasNextPage) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      className="[[data-sidebar-sticky-stack]:has([data-customizing-list])_&]:hidden w-full justify-start gap-2 px-2 text-muted-foreground"
      disabled={archived.isFetchingNextPage}
      onClick={() => void archived.fetchNextPage()}
      aria-label="Show more archived threads"
    >
      <Icon name="ChevronDown" className="size-4" aria-hidden="true" />
      {archived.isFetchingNextPage
        ? "Loading…"
        : archived.isFetchNextPageError
          ? "Retry loading"
          : "Show more"}
    </Button>
  );
}
