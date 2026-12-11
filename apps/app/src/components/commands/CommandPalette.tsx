import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pluginCommandId } from "@bb/domain";
import { defineSplit } from "@/lib/define-split";
import { usePluginSlotKind } from "@/lib/plugin-slots";
import { useAppNavigationHost } from "@/lib/app-navigation-host";
import { useBindPluginActionContext } from "@/lib/plugin-action-context-provider";
import { buildFocusedSurfacePaletteActions } from "@/lib/command-palette/palette-plugin-actions";
import {
  useAppCommandHandler,
  useIndexedAppCommandHandlers,
} from "./AppCommandProvider";

interface AppCommandInvocation {
  target: EventTarget | null;
}

export interface CommandPaletteRequest {
  mode: "commands" | "threads";
  target: EventTarget | null;
}

type OpenCommandPalette = (request: CommandPaletteRequest) => void;

export interface CommandPaletteDialogProps {
  threadId: string | null;
  projectId: string | null;
  requests: number;
  attach: (open: OpenCommandPalette) => () => void;
}

const CommandPaletteDialog = defineSplit<CommandPaletteDialogProps>({
  id: "command-palette",
  load: () =>
    import("./CommandPaletteDialog").then(
      (module) => module.CommandPaletteDialog,
    ),
  loading: () => null,
  error: CommandPaletteRetry,
  tier: "preload",
  mountWhen: (props) => props.requests > 0,
});

function CommandPaletteRetry({
  requests,
  retry,
}: CommandPaletteDialogProps & { retry: () => void }) {
  const [failedAt] = useState(requests);
  useEffect(() => {
    if (requests !== failedAt) retry();
  }, [failedAt, requests, retry]);
  return null;
}

export const preloadCommandPaletteDialog = CommandPaletteDialog.preload;

function invocationTarget(
  invocation: AppCommandInvocation,
): EventTarget | null {
  return (
    invocation.target ??
    (typeof document === "undefined" ? null : document.activeElement)
  );
}

export interface CommandPaletteProps {
  threadId: string | null;
  projectId: string | null;
}

export function CommandPalette({ threadId, projectId }: CommandPaletteProps) {
  const bindPluginActionContext = useBindPluginActionContext();
  const navigationHost = useAppNavigationHost();
  const [requests, setRequests] = useState(0);
  const openerRef = useRef<OpenCommandPalette | null>(null);
  const pendingRef = useRef<CommandPaletteRequest | null>(null);

  const request = (
    mode: CommandPaletteRequest["mode"],
    invocation: AppCommandInvocation,
  ) => {
    const next = { mode, target: invocationTarget(invocation) };
    const open = openerRef.current;
    if (open !== null) {
      open(next);
    } else {
      pendingRef.current = next;
      setRequests((count) => count + 1);
    }
    return true;
  };

  const attach = useCallback((open: OpenCommandPalette) => {
    openerRef.current = open;
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (pending !== null) open(pending);
    return () => {
      if (openerRef.current === open) openerRef.current = null;
    };
  }, []);

  useAppCommandHandler("palette.open", (invocation) =>
    request("commands", invocation),
  );
  useAppCommandHandler(
    "thread.search",
    (invocation) => request("threads", invocation),
    100,
  );

  const pluginSlotsCommandPaletteActions = usePluginSlotKind(
    "commandPaletteActions",
  );
  const appPluginCommands = useMemo(
    () =>
      pluginSlotsCommandPaletteActions.filter(
        (command) => command.target === "app",
      ),
    [pluginSlotsCommandPaletteActions],
  );
  const appPluginCommandIds = useMemo(
    () =>
      appPluginCommands.map((command) =>
        pluginCommandId(command.pluginId, command.id),
      ),
    [appPluginCommands],
  );
  useIndexedAppCommandHandlers(appPluginCommandIds, (index) => {
    const slot = appPluginCommands[index];
    if (!slot) return false;
    const action = buildFocusedSurfacePaletteActions({
      slots: [slot],
      threadId,
      projectId,
      bind: bindPluginActionContext,
      host: navigationHost,
    })[0];
    if (!action) return false;
    action.run();
    return true;
  });

  return (
    <CommandPaletteDialog
      threadId={threadId}
      projectId={projectId}
      requests={requests}
      attach={attach}
    />
  );
}
