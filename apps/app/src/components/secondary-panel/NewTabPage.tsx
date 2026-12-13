import type { ReactNode } from "react";
import { useNewTabActions, type UseNewTabActionsArgs } from "./NewTabActions";
import {
  NewTabFileSearch,
  type NewTabFileSearchProps,
} from "./NewTabFileSearch";

type NewTabPageFileSearchProps = Omit<NewTabFileSearchProps, "actions">;

type NewTabPageProps = NewTabPageFileSearchProps &
  UseNewTabActionsArgs & { header?: ReactNode };

export function NewTabPage({
  autoFocus,
  currentThreadId,
  environmentId,
  header,
  hostId,
  hostPathHostId,
  initialQuery,
  onAutoFocusHandled,
  onOpenBrowser,
  onSelect,
  onStartTerminal,
  pluginActions,
  projectId,
  recentItemsThreadId,
  showFileSearch,
  startTerminalDisabled,
  startTerminalTrailing,
  worktrees,
}: NewTabPageProps) {
  const actions = useNewTabActions({
    onOpenBrowser,
    onStartTerminal,
    pluginActions,
    startTerminalDisabled,
    startTerminalTrailing,
  });

  return (
    <div
      data-panel-new-tab-page=""
      className="flex min-h-full flex-col gap-3 bg-sidebar px-4 pb-3 pt-1"
    >
      {header}
      <NewTabFileSearch
        projectId={projectId}
        environmentId={environmentId}
        hostId={hostId}
        hostPathHostId={hostPathHostId}
        currentThreadId={currentThreadId}
        autoFocus={autoFocus}
        actions={actions}
        initialQuery={initialQuery}
        onAutoFocusHandled={onAutoFocusHandled}
        onSelect={onSelect}
        recentItemsThreadId={recentItemsThreadId}
        showFileSearch={showFileSearch}
        worktrees={worktrees}
      />
    </div>
  );
}
