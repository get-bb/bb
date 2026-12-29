import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useAtom } from "jotai";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { CHROME_SECTION_LABEL_CLASS } from "@/components/ui/chrome-style-tokens";
import { OverflowFade } from "@/components/ui/overflow-fade";
import {
  SIDEBAR_GROUP_TEXT_CLASS,
  SIDEBAR_STANDARD_ROW_PADDING_CLASS,
} from "@/components/ui/sidebar-row-classes";
import { usePortalScopeProps } from "@/lib/portal-scope";
import { cn } from "@/lib/utils";
import {
  buildProjectThreadGroups,
  type ThreadComparator,
} from "../model/project-thread-groups.js";
import { useSidebarArchivedThreads } from "../model/use-sidebar-data.js";
import { sidebarShowArchivedAtom } from "../preferences/atoms.js";
import { ThreadRowNavigationProvider } from "../rows/threadRowNavigation.js";
import {
  SidebarScrollAreaProvider,
  useSidebarScrollArea,
} from "../ui/sidebar.js";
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

function BelowScrollArea({ children }: { children: ReactNode }) {
  const scrollArea = useSidebarScrollArea();
  const scrollElement =
    scrollArea.kind === "sidebar" ? scrollArea.element : null;
  const scopeProps = usePortalScopeProps();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (scrollElement === null) return;
    const element = scrollElement.ownerDocument.createElement("div");
    element.className = "contents";
    scrollElement.after(element);
    setSlot(element);
    return () => element.remove();
  }, [scrollElement]);
  return slot === null
    ? null
    : createPortal(
        <div {...scopeProps} className="contents">
          {children}
        </div>,
        slot,
      );
}

export function ArchivedThreadsDrawer(props: ArchivedThreadsDrawerProps) {
  const [open, setOpen] = useAtom(sidebarShowArchivedAtom);
  const contentId = useId();
  return (
    <BelowScrollArea>
      <section
        aria-label="Archived threads"
        data-testid="sidebar-archived-drawer"
        data-sidebar-overflow="true"
        className="relative z-[70] shrink-0 bg-sidebar pb-1 text-sm"
      >
        <OverflowFade placement="above" tone="sidebar" />
        <div className="px-2">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? contentId : undefined}
            onClick={() => setOpen(!open)}
            className={cn(
              "flex h-7 w-full cursor-pointer items-center gap-2 rounded-md text-left outline-none ring-sidebar-ring transition-colors hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset max-md:pointer-coarse:h-9",
              CHROME_SECTION_LABEL_CLASS,
              SIDEBAR_GROUP_TEXT_CLASS,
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
        </div>
        {open ? <ArchivedThreads id={contentId} {...props} /> : null}
      </section>
    </BelowScrollArea>
  );
}

function ArchivedThreads({
  id,
  ...tree
}: ArchivedThreadsDrawerProps & { id: string }) {
  const { status, threads, archived } = useSidebarArchivedThreads();
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const attachScroller = useCallback((element: HTMLElement | null) => {
    element?.style.setProperty(
      "--bb-sidebar-scrollbar-lane",
      `${element.offsetWidth - element.clientWidth}px`,
    );
    setScrollElement(element);
  }, []);
  const rootItems = useMemo(
    () =>
      buildProjectThreadGroups(threads, compareByArchivedAtDescending, false),
    [threads],
  );
  return (
    <div
      ref={attachScroller}
      id={id}
      className="mt-1 max-h-[40svh] overflow-y-auto overscroll-contain pl-2 pr-[max(0px,calc(0.5rem-var(--bb-sidebar-scrollbar-lane,0px)))] [scrollbar-gutter:stable] [&_.bb-thread-title]:text-muted-foreground [&_[data-sidebar-thread-provider]]:opacity-60 [@media(hover:none)_and_(pointer:coarse)]:[scrollbar-width:none]"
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
