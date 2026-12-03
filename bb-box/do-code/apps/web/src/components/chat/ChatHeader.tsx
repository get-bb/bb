import { usePeopleReads } from "../docode/people/hooks"; // do-code
import { ThreadPeople, ThreadPlace } from "../docode/people/ThreadPeople"; // do-code
import { WhereItLives } from "../docode/people/WhereItLives"; // do-code
import { AuthOrchestrationOperateScope, type ThreadId } from "@do-code/shared/types";
import { scopeThreadRef } from "~/model/environment";
import type { EnvironmentProject } from "~/model/state/shell";
import { isAtomCommandInterrupted, squashAtomCommandFailure } from "~/model/state/atomCommand";
import { ChevronDownIcon } from "~/lib/icons";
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
  onNewThreadInProject: () => void;
  /** do-code: a session on a place's thread: its own buttons, in place of its people. */
  end?: ReactNode;
}

export function resolveRenameCommit(input: {
  readonly title: string;
  readonly originalTitle: string;
}): { action: "commit"; title: string } | { action: "reject-empty" } | { action: "noop" } {
  const trimmed = input.title.trim();
  if (trimmed.length === 0) return { action: "reject-empty" };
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
  onNewThreadInProject,
  end,
}: ChatHeaderProps) {
  const activeProjectName = activeProject?.isScratch ? "No project" : activeProject?.title;
  const activeProjectCwd = activeProject?.workspaceRoot ?? null;
  const interfaceFont = useClientSettings((settings) => settings.fontFamilySans);
  const breadcrumbContainerRef = useRef<HTMLDivElement>(null);
  const [collapseParentTitle, setCollapseParentTitle] = useState(false);
  const activeThreadRef = scopeThreadRef(activeThreadId);
  // do-code: a reader of a teammate's thread does not rename it.
  const doCodeReads = usePeopleReads(activeThreadId);
  const canOperateThread = useEnvironmentScope(AuthOrchestrationOperateScope) && !doCodeReads;
  const updateThreadMetadata = useOrchestrationCommand(threadRowCommands.rename, {
    reportFailure: false,
  });
  const [renaming, setRenaming] = useState<{
    threadId: ThreadId;
    title: string;
  } | null>(null);
  if (renaming !== null && (renaming.threadId !== activeThreadId || !canOperateThread)) {
    setRenaming(null);
  }
  const renamingTitle =
    canOperateThread && renaming?.threadId === activeThreadId ? renaming.title : null;
  const isRenamingTitle = renamingTitle !== null;
  useEffect(() => {
    const list = breadcrumbContainerRef.current?.querySelector("ol");
    if (!list || !parentThreadLink) return;
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(list).columnGap) || 0;
      const width = Array.from(list.children).reduce(
        (total, item) => {
          const label = item.querySelector('[data-slot="workspace-breadcrumb-text"]');
          const ellipsis = item.querySelector("[data-parent-breadcrumb-ellipsis]");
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
    if (!isServerThread || !readEnvironmentScope(AuthOrchestrationOperateScope)) return;
    renameCommittedRef.current = false;
    setRenaming({
      threadId: activeThreadId,
      title: activeThreadTitle,
    });
  };
  const commitRename = (title: string) => {
    setRenaming(null);
    if (!readEnvironmentScope(AuthOrchestrationOperateScope)) return;
    const resolution = resolveRenameCommit({ title, originalTitle: activeThreadTitle });
    if (resolution.action === "reject-empty") {
      toastManager.add({ type: "warning", title: "Thread title cannot be empty" });
      return;
    }
    if (resolution.action === "noop") return;
    void updateThreadMetadata({ threadId: activeThreadId, title: resolution.title }).then(
      (result) => {
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add({
            type: "error",
            title: "Failed to rename thread",
            description: error instanceof Error ? error.message : "An error occurred.",
          });
        }
      },
    );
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
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if ((event.target as HTMLElement).closest("[data-thread-title-chevron]") !== null) return;
    closeMenu();
    startRename();
  };
  const handleHeaderContextMenu = (event: ReactMouseEvent) => {
    if (renamingTitle !== null) return;
    // do-code: a draft's header has no menu.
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
        // do-code: the gutter keeps clear of the panel toggles; a new thread has none, so its
        // workspace picker sits in the top right corner.
        !isServerThread ? "pr-0" : rightPanelOpen ? "pr-10" : "pr-24",
      )}
      onContextMenu={handleHeaderContextMenu}
    >
      <WorkspaceBreadcrumb
        ariaLabel="Thread breadcrumb"
        className="flex-1 overflow-clip [overflow-clip-margin:2px]"
      >
        {/* do-code: every thread lives in one scratch project that is never named. */}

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
              onDoubleClick={canOperateThread ? handleTitleDoubleClick : undefined}
              className="group/thread-title inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-sm text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <h2 className="min-w-0">
                <Text
                  maxLines={1}
                  hasTruncateTooltip="below"
                  className="block py-1.5 text-[15px] font-semibold"
                >
                  {activeThreadTitle}
                </Text>
              </h2>
              <ChevronDownIcon
                aria-hidden
                data-thread-title-chevron
                // do-code: no room of its own until it shows, so the place sits by the title.
                className="h-3.5 w-0 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/thread-title:w-3.5 group-hover/thread-title:opacity-100 group-focus-visible/thread-title:w-3.5 group-focus-visible/thread-title:opacity-100"
              />
            </button>
          ) : (
            // do-code: a thread that has not begun has no title to show: "New thread" here
            // repeated the sidebar's button a few pixels away. It is still the page's heading.
            <h2 className="sr-only">{activeThreadTitle}</h2>
          )}
          {/* do-code: where the session lives, after its title. */}
          {isServerThread && renamingTitle === null ? (
            <ThreadPlace threadId={activeThreadId} />
          ) : null}
        </WorkspaceBreadcrumbItem>
      </WorkspaceBreadcrumb>
      {/* do-code: a team thread's people, and Share for its owner; for a new thread, where it lives. */}
      {end !== undefined ? (
        end
      ) : isServerThread ? (
        <ThreadPeople threadId={activeThreadId} />
      ) : (
        <WhereItLives draftThreadId={activeThreadId} />
      )}
    </div>
  );
});
