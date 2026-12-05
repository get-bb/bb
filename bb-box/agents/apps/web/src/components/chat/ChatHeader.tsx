import { usePeopleReads } from "../agents/people/hooks"; // agents
import { ThreadPeople } from "../agents/people/ThreadPeople"; // agents
import { WhoSeesIt } from "../agents/people/WhoSeesIt"; // agents
import {
  AuthOrchestrationOperateScope,
  type ThreadId,
} from "@bb-box/agents-shared/types";
import { scopeThreadRef } from "~/model/environment";
import type { EnvironmentProject } from "~/model/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "~/model/state/atomCommand";
import { MoreHorizontalIcon } from "~/lib/icons";
import {
  memo,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { isTrailingDoubleClick } from "../Sidebar.logic";
import { Text } from "@astryxdesign/core/Text";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { toastManager } from "~/toasts";
import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import * as threadRowCommands from "../../state/threadRowCommands";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { useClientSettings } from "../../hooks/useSettings";

interface ChatHeaderProps {
  activeThreadId: ThreadId;
  activeThreadTitle: string;
  isServerThread: boolean;
  activeProject: EnvironmentProject | null;
  parentThreadLink: { threadId: ThreadId; title: string } | null;
  onOpenThread: (threadId: ThreadId) => void;
  rightPanelOpen: boolean;
  /** agents: how many panel toggles sit over the header's end, so its own end clears them. */
  endControlCount?: number;
  onNewThreadInProject: () => void;
  /** agents: a session on a place's thread: its own buttons, in place of its people. */
  end?: ReactNode;
}

export function resolveRenameCommit(input: {
  readonly title: string;
  readonly originalTitle: string;
}): { action: "commit"; title: string } | { action: "noop" } {
  const trimmed = input.title.trim();
  // agents: an empty title is sent too: the backend refuses it, in its own words.
  if (trimmed === input.originalTitle) return { action: "noop" };
  return { action: "commit", title: trimmed };
}

export const ChatHeader = memo(function ChatHeader({
  activeThreadId,
  activeThreadTitle,
  isServerThread,
  activeProject,
  parentThreadLink,
  onOpenThread,
  rightPanelOpen,
  endControlCount = 3,
  onNewThreadInProject,
  end,
}: ChatHeaderProps) {
  const activeProjectName = activeProject?.isScratch
    ? "No project"
    : activeProject?.title;
  const activeProjectCwd = activeProject?.workspaceRoot ?? null;
  const interfaceFont = useClientSettings(
    (settings) => settings.fontFamilySans,
  );
  const breadcrumbContainerRef = useRef<HTMLDivElement>(null);
  const [collapseParentTitle, setCollapseParentTitle] = useState(false);
  const activeThreadRef = scopeThreadRef(activeThreadId);
  // agents: a reader of a teammate's thread does not rename it.
  const agentsReads = usePeopleReads(activeThreadId);
  const canOperateThread =
    useEnvironmentScope(AuthOrchestrationOperateScope) && !agentsReads;
  const updateThreadMetadata = useOrchestrationCommand(
    threadRowCommands.rename,
    {
      reportFailure: false,
    },
  );
  const [renaming, setRenaming] = useState<{
    threadId: ThreadId;
    title: string;
  } | null>(null);
  if (
    renaming !== null &&
    (renaming.threadId !== activeThreadId || !canOperateThread)
  ) {
    setRenaming(null);
  }
  const renamingTitle =
    canOperateThread && renaming?.threadId === activeThreadId
      ? renaming.title
      : null;
  const isRenamingTitle = renamingTitle !== null;
  useEffect(() => {
    const list = breadcrumbContainerRef.current?.querySelector("ol");
    if (!list || !parentThreadLink) return;
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(list).columnGap) || 0;
      const width = Array.from(list.children).reduce(
        (total, item) => {
          const label = item.querySelector(
            '[data-slot="workspace-breadcrumb-text"]',
          );
          const ellipsis = item.querySelector(
            "[data-parent-breadcrumb-ellipsis]",
          );
          return (
            total +
            (item.firstElementChild?.getBoundingClientRect().width ?? 0) +
            (label && getComputedStyle(label).maxWidth === "none"
              ? label.scrollWidth - label.clientWidth
              : 0) -
            (ellipsis?.getBoundingClientRect().width ?? 0)
          );
        },
        gap * (list.children.length - 1),
      );
      setCollapseParentTitle(width > list.clientWidth);
    };
    measure();
    const frame = requestAnimationFrame(measure);
    document.fonts.addEventListener("loadingdone", measure);
    const stopObserving = observeResize(list, measure);
    return () => {
      cancelAnimationFrame(frame);
      document.fonts.removeEventListener("loadingdone", measure);
      stopObserving();
    };
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Title, font and rename changes resize the breadcrumb text without resizing the list, so it re-measures.
    activeProjectName,
    activeThreadTitle,
    parentThreadLink,
    interfaceFont,
    isRenamingTitle,
  ]);
  const renameCommittedRef = useRef(false);
  const startRename = () => {
    if (!isServerThread || !readEnvironmentScope(AuthOrchestrationOperateScope))
      return;
    renameCommittedRef.current = false;
    setRenaming({
      threadId: activeThreadId,
      title: activeThreadTitle,
    });
  };
  const commitRename = (title: string) => {
    setRenaming(null);
    if (!readEnvironmentScope(AuthOrchestrationOperateScope)) return;
    const resolution = resolveRenameCommit({
      title,
      originalTitle: activeThreadTitle,
    });
    if (resolution.action === "noop") return;
    void updateThreadMetadata({
      threadId: activeThreadId,
      title: resolution.title,
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: "Failed to rename thread",
          description:
            error instanceof Error ? error.message : "An error occurred.",
        });
      }
    });
  };
  const { openMenu, closeMenu } = useThreadActionMenu({
    threadRef: isServerThread ? activeThreadRef : null,
    projectCwd: activeProjectCwd,
    onStartRename: startRename,
  });
  const titleButtonRef = useRef<HTMLButtonElement | null>(null);
  const openTitleMenuNow = () => {
    const rect = titleButtonRef.current?.getBoundingClientRect();
    if (!rect) return;
    openMenu({ x: rect.left, y: rect.bottom + 4 });
  };
  const openMenuFromTitle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (isTrailingDoubleClick(event.detail)) return;
    openTitleMenuNow();
  };
  const handleTitleDoubleClick = (event: ReactMouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    if (
      (event.target as HTMLElement).closest("[data-thread-title-chevron]") !==
      null
    )
      return;
    closeMenu();
    startRename();
  };
  const handleHeaderContextMenu = (event: ReactMouseEvent) => {
    if (renamingTitle !== null) return;
    // agents: a draft's header has no menu.
    if (!isServerThread) return;
    event.preventDefault();
    openMenu({ x: event.clientX, y: event.clientY });
  };
  const handleRenameKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      renameCommittedRef.current = true;
      commitRename(event.currentTarget.value);
    } else if (event.key === "Escape") {
      renameCommittedRef.current = true;
      setRenaming(null);
    }
  };
  return (
    <div
      ref={breadcrumbContainerRef}
      className={cn(
        "flex min-w-0 flex-1 items-center gap-2 sm:gap-3",
        // agents: the gutter keeps clear of the panel toggles, 28px and a 4px gap each; a new
        // thread has none, so its "Shared" or "Private" sits in the top right corner.
        !isServerThread ? "pr-0" : rightPanelOpen ? "pr-10" : null,
      )}
      style={
        isServerThread && !rightPanelOpen
          ? { paddingRight: endControlCount * 32 }
          : undefined
      }
      onContextMenu={handleHeaderContextMenu}
    >
      <WorkspaceBreadcrumb
        ariaLabel="Thread breadcrumb"
        className="flex-1 overflow-clip [overflow-clip-margin:2px]"
      >
        {/* agents: every thread lives in one scratch project that is never named. */}

        {parentThreadLink ? (
          <>
            <WorkspaceBreadcrumbItem>
              <Tooltip placement="below" content={parentThreadLink.title}>
                <button
                  type="button"
                  aria-label={`Open parent thread: ${parentThreadLink.title}`}
                  onClick={() => onOpenThread(parentThreadLink.threadId)}
                  className="inline-flex min-w-0 max-w-full cursor-pointer items-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <WorkspaceBreadcrumbText
                    aria-hidden
                    className={collapseParentTitle ? "w-0" : undefined}
                  >
                    {parentThreadLink.title}
                  </WorkspaceBreadcrumbText>
                  {collapseParentTitle ? (
                    <span aria-hidden data-parent-breadcrumb-ellipsis>
                      ...
                    </span>
                  ) : null}{" "}
                </button>
              </Tooltip>
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator>
              <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbSeparator>
          </>
        ) : null}
        <WorkspaceBreadcrumbItem current className="min-w-10 flex-1 gap-1.5">
          {renamingTitle !== null ? (
            <input
              autoFocus
              aria-label="Thread title"
              className="min-w-0 flex-1 rounded-sm bg-transparent text-sm font-medium text-foreground outline-none ring-1 ring-inset ring-ring/50 focus:ring-ring"
              defaultValue={renamingTitle}
              onBlur={(event) => {
                if (renameCommittedRef.current) return;
                if (
                  event.relatedTarget instanceof HTMLElement &&
                  event.relatedTarget.closest("button")
                ) {
                  setRenaming(null);
                  return;
                }
                commitRename(event.currentTarget.value);
              }}
              onFocus={(event) => event.currentTarget.select()}
              onKeyDown={handleRenameKeyDown}
            />
          ) : isServerThread ? (
            <button
              ref={titleButtonRef}
              type="button"
              aria-label={`Thread actions for ${activeThreadTitle}`}
              aria-haspopup="menu"
              onClick={openMenuFromTitle}
              onDoubleClick={
                canOperateThread ? handleTitleDoubleClick : undefined
              }
              className="group/thread-title inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-sm text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <h2 className="min-w-0">
                {/* agents: BB's header title: 13px, regular, the "..." of its menu after it. */}
                <Text
                  maxLines={1}
                  hasTruncateTooltip="below"
                  className="block py-1.5 text-[13px] font-normal leading-[18px]"
                >
                  {activeThreadTitle}
                </Text>
              </h2>
              <span
                aria-hidden
                data-thread-title-chevron
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground group-hover/thread-title:bg-(--color-overlay-hover) group-hover/thread-title:text-foreground"
              >
                <MoreHorizontalIcon className="size-4" />
              </span>
            </button>
          ) : (
            // agents: a thread that has not begun has no title to show: "New thread" here
            // repeated the sidebar's button a few pixels away. It is still the page's heading.
            <h2 className="sr-only">{activeThreadTitle}</h2>
          )}
        </WorkspaceBreadcrumbItem>
      </WorkspaceBreadcrumb>
      {/* agents: a thread's people, and Share for its owner; for a new thread, who sees it. */}
      {end !== undefined ? (
        end
      ) : isServerThread ? (
        <ThreadPeople threadId={activeThreadId} />
      ) : (
        <WhoSeesIt draftThreadId={activeThreadId} />
      )}
    </div>
  );
});
