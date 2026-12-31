import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@bb/shared-ui/button";
import { invalidateTerminals } from "@/hooks/cache-owners/terminal-cache-owner";
import type { MarkdownPreviewLinkHandler } from "@/components/ui/markdown-link";
import {
  SHORT_LIVED_STATUS_DELAY_MS,
  useSustainedFlag,
} from "@/hooks/useSustainedFlag";
import { usePluginShellSummary } from "@/hooks/queries/plugin-shell-summary-queries";
import {
  TerminalHost,
  TerminalMissing,
  TERMINALS_PLUGIN_ID,
} from "./TerminalHost";
import type { ThreadTerminalController } from "./useThreadTerminalController";

interface ThreadTerminalContentProps {
  autoFocus?: boolean;
  controller: ThreadTerminalController;
  onAutoFocusHandled?: () => void;
  onCloseStart: () => void;
  onOpenLink?: MarkdownPreviewLinkHandler;
  onRetryStart: () => void;
  onSelectionAddToChat?: (text: string) => void;
}

function TerminalsFailed() {
  const isOff = usePluginShellSummary().data?.some(
    ({ id, enabled }) => id === TERMINALS_PLUGIN_ID && !enabled,
  );
  const queryClient = useQueryClient();
  useEffect(
    () => (isOff ? () => invalidateTerminals(queryClient) : undefined),
    [isOff, queryClient],
  );
  if (isOff) return <TerminalMissing />;
  return (
    <div className="flex h-full items-center justify-center px-4 text-center text-sm text-destructive-text">
      Failed to load terminals.
    </div>
  );
}

export function ThreadTerminalContent({
  autoFocus = false,
  controller,
  onAutoFocusHandled,
  onCloseStart,
  onOpenLink,
  onRetryStart,
  onSelectionAddToChat,
}: ThreadTerminalContentProps) {
  if (!controller.shouldMountTerminalView) {
    return null;
  }

  if (!controller.activeSession && controller.start !== null) {
    if (controller.start.error === null) {
      return <TerminalStarting />;
    }
    return (
      <div
        role="alert"
        className="flex h-full flex-col items-center justify-center gap-3 px-4 text-center text-sm"
      >
        <div className="space-y-1">
          <p className="font-medium text-foreground">Couldn't start terminal</p>
          <p className="text-muted-foreground">{controller.start.error}</p>
        </div>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRetryStart}
          >
            Retry
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onCloseStart}
          >
            Close
          </Button>
        </div>
      </div>
    );
  }

  if (controller.hasTerminalQueryError) {
    return <TerminalsFailed />;
  }

  if (!controller.activeSession) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-sm text-muted-foreground">
        {controller.terminalBodyMessage}
      </div>
    );
  }

  const status = controller.activeSession.status;
  if (status === "starting") {
    return <TerminalStarting />;
  }
  if (status === "exited") {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-sm">
        <p className="font-medium text-foreground">Terminal exited</p>
      </div>
    );
  }

  return (
    <TerminalHost
      autoFocus={autoFocus}
      isPanelOpen={controller.isPanelOpen}
      onAutoFocusHandled={onAutoFocusHandled}
      onOpenLink={onOpenLink}
      onSelectionAddToChat={onSelectionAddToChat}
      onSessionChange={controller.handleActiveTerminalSessionChange}
      onTitleChange={controller.handleActiveTerminalTitleChange}
      session={controller.activeSession}
    />
  );
}

function TerminalStarting() {
  const isSlow = useSustainedFlag(true, SHORT_LIVED_STATUS_DELAY_MS);
  return (
    <div
      aria-busy="true"
      aria-label="Starting terminal"
      className="flex h-full items-center justify-center px-4 text-center text-sm text-muted-foreground"
    >
      {isSlow ? "Starting terminal…" : null}
    </div>
  );
}
