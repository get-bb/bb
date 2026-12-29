import { useId, useMemo, useState } from "react";
import { useAtom } from "jotai";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { CHROME_SECTION_LABEL_CLASS } from "@/components/ui/chrome-style-tokens";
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
import { SidebarStickyGroup, SidebarStickyTier } from "../ui/sidebar.js";
import { ProjectThreadTree } from "./ProjectRow.js";

const INITIAL_ROW_COUNT = 10;
const MORE_ROW_COUNT = 25;

const compareByArchivedAtDescending: ThreadComparator = (left, right) =>
  (right.archivedAt ?? 0) - (left.archivedAt ?? 0) ||
  right.id.localeCompare(left.id);

interface ArchivedThreadsSectionProps {
  selectedThreadId?: string;
  collapsedThreadIds: Set<string>;
  collapsedEnvironmentIds: Set<string>;
  onProjectSelect?: () => void;
  onToggleThreadCollapsed: (threadId: string) => void;
  onToggleEnvironmentCollapsed: (environmentId: string) => void;
}

export function ArchivedThreadsSection(props: ArchivedThreadsSectionProps) {
  const [open, setOpen] = useAtom(sidebarShowArchivedAtom);
  const contentId = useId();
  return (
    <section
      aria-label="Archived threads"
      data-testid="sidebar-archived-section"
      data-sidebar-overflow="true"
      className="mt-auto pt-4 text-sm max-md:pointer-coarse:pt-8"
    >
      <SidebarStickyGroup className="relative min-w-0">
        <SidebarStickyTier
          tier="label"
          className={cn(
            CHROME_SECTION_LABEL_CLASS,
            SIDEBAR_GROUP_TEXT_CLASS,
            "p-0",
          )}
        >
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? contentId : undefined}
            onClick={() => setOpen(!open)}
            className={cn(
              "flex size-full cursor-pointer items-center gap-2 rounded-md text-left outline-none ring-sidebar-ring transition-colors hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset",
              SIDEBAR_STANDARD_ROW_PADDING_CLASS,
            )}
          >
            Archived
            <Icon
              name="ChevronRight"
              className={cn(
                "size-3 shrink-0 transition-transform duration-150",
                open && "rotate-90",
              )}
              aria-hidden="true"
            />
          </button>
        </SidebarStickyTier>
        {open ? <ArchivedThreads id={contentId} {...props} /> : null}
      </SidebarStickyGroup>
    </section>
  );
}

function ArchivedThreads({
  id,
  ...tree
}: ArchivedThreadsSectionProps & { id: string }) {
  const { status, threads, archived } = useSidebarArchivedThreads();
  const [rowCount, setRowCount] = useState(INITIAL_ROW_COUNT);
  const rootItems = useMemo(
    () =>
      buildProjectThreadGroups(threads, compareByArchivedAtDescending, false),
    [threads],
  );
  const hasNextPage = archived?.hasNextPage === true;
  const showMore = () => {
    const nextRowCount = rowCount + MORE_ROW_COUNT;
    if (hasNextPage && rootItems.length < nextRowCount) {
      void archived.fetchNextPage();
    }
    if (!archived?.isFetchNextPageError) setRowCount(nextRowCount);
  };
  return (
    <div
      id={id}
      className="mt-1 [&_.bb-thread-title]:text-muted-foreground [&_[data-sidebar-thread-provider]]:opacity-60"
    >
      {status === "ready" && rootItems.length === 0 ? (
        <p className="px-2 py-1.5 text-xs text-subtle-foreground">
          No archived threads
        </p>
      ) : (
        <ProjectThreadTree
          {...tree}
          rootItems={rootItems.slice(0, rowCount)}
          threadListState={
            status === "ready"
              ? { status, threads: [...threads] }
              : { status: status === "error" ? "unavailable" : "loading" }
          }
          compareThreads={compareByArchivedAtDescending}
        />
      )}
      {hasNextPage || rootItems.length > rowCount ? (
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start gap-2 px-2 text-muted-foreground"
          disabled={archived?.isFetchingNextPage}
          onClick={showMore}
          aria-label="Show more archived threads"
        >
          <Icon name="ChevronDown" className="size-4" aria-hidden="true" />
          {archived?.isFetchingNextPage
            ? "Loading…"
            : archived?.isFetchNextPageError
              ? "Retry loading"
              : "Show more"}
        </Button>
      ) : null}
    </div>
  );
}
