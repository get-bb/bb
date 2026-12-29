import { useId, useMemo, useState } from "react";
import { useAtom } from "jotai";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { COARSE_POINTER_ROW_HEIGHT_CLASS } from "@/components/ui/coarse-pointer-sizing";
import {
  SIDEBAR_GROUP_TEXT_CLASS,
  SIDEBAR_STANDARD_ROW_PADDING_CLASS,
} from "@/components/ui/sidebar-row-classes";
import { cn } from "@/lib/utils";
import {
  buildProjectThreadGroups,
  type ThreadComparator,
} from "../model/project-thread-groups.js";
import { useSidebarArchivedThreads } from "../model/use-sidebar-data.js";
import { sidebarShowArchivedAtom } from "../preferences/atoms.js";
import { ThreadRowNavigationProvider } from "../rows/threadRowNavigation.js";
import { SidebarScrollAreaProvider } from "../ui/sidebar.js";
import { ProjectThreadTree } from "./ProjectRow.js";

const compareByArchivedAtDescending: ThreadComparator = (left, right) =>
  (right.archivedAt ?? 0) - (left.archivedAt ?? 0) ||
  right.id.localeCompare(left.id);

interface ArchivedThreadsDrawerProps {
  selectedThreadId?: string;
  collapsedThreadIds: Set<string>;
  collapsedEnvironmentIds: Set<string>;
  onProjectSelect?: () => void;
  onToggleThreadCollapsed: (threadId: string) => void;
  onToggleEnvironmentCollapsed: (environmentId: string) => void;
}

export function ArchivedThreadsDrawer(props: ArchivedThreadsDrawerProps) {
  const [open, setOpen] = useAtom(sidebarShowArchivedAtom);
  const contentId = useId();
  return (
    <section
      aria-label="Archived threads"
      data-testid="sidebar-archived-drawer"
      className="sticky bottom-0 z-[70] mt-auto shrink-0 border-t border-border-hairline bg-sidebar py-1 pl-2 pr-[max(0px,calc(0.5rem-var(--bb-sidebar-scrollbar-lane,0px)))]"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? contentId : undefined}
        onClick={() => setOpen(!open)}
        className={cn(
          "flex w-full cursor-pointer items-center gap-2 rounded-md pr-2 text-left text-sm outline-none ring-sidebar-ring transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-inset",
          COARSE_POINTER_ROW_HEIGHT_CLASS,
          SIDEBAR_GROUP_TEXT_CLASS,
          SIDEBAR_STANDARD_ROW_PADDING_CLASS,
        )}
      >
        <Icon name="Archive" className="size-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">Archived</span>
        <Icon
          name="ChevronRight"
          className={cn(
            "size-3 shrink-0 transition-transform duration-150",
            open ? "rotate-90" : "-rotate-90",
          )}
          aria-hidden="true"
        />
      </button>
      {open ? <ArchivedThreads id={contentId} {...props} /> : null}
    </section>
  );
}

function ArchivedThreads({
  id,
  ...tree
}: ArchivedThreadsDrawerProps & { id: string }) {
  const { status, threads, archived } = useSidebarArchivedThreads();
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const rootItems = useMemo(
    () =>
      buildProjectThreadGroups(threads, compareByArchivedAtDescending, false),
    [threads],
  );
  return (
    <div
      ref={setScrollElement}
      id={id}
      className="mt-1 max-h-[40svh] overflow-y-auto overscroll-contain"
    >
      {status === "ready" && rootItems.length === 0 ? (
        <p className="px-2 py-1.5 text-xs text-subtle-foreground">
          No archived threads
        </p>
      ) : scrollElement === null ? null : (
        <SidebarScrollAreaProvider scrollElement={scrollElement}>
          <ThreadRowNavigationProvider>
            <ProjectThreadTree
              {...tree}
              rootItems={rootItems}
              threadListState={
                status === "ready"
                  ? { status, threads: [...threads] }
                  : { status: status === "error" ? "unavailable" : "loading" }
              }
              compareThreads={compareByArchivedAtDescending}
            />
          </ThreadRowNavigationProvider>
        </SidebarScrollAreaProvider>
      )}
      {archived?.hasNextPage ? (
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start px-2 text-muted-foreground"
          disabled={archived.isFetchingNextPage}
          onClick={() => void archived.fetchNextPage()}
          aria-label="Show more archived threads"
        >
          {archived.isFetchingNextPage
            ? "Loading…"
            : archived.isFetchNextPageError
              ? "Retry loading"
              : "Show more"}
        </Button>
      ) : null}
    </div>
  );
}
