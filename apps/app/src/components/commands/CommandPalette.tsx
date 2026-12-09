import { isImeComposing } from "@bb/shared-ui/lib/ime-keyboard";
import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";
import { defineSplit } from "@/lib/define-split";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  pluginCommandId,
  pluginCommandIdSchema,
  type KeyboardCommandId,
} from "@bb/domain";
import { Dialog, DialogContent, DialogTitle } from "@bb/shared-ui/dialog";
import {
  useAppCommandHandler,
  useIndexedAppCommandHandlers,
  useAppCommandRunner,
  useAppCommandShortcuts,
} from "./AppCommandProvider";
import type { PaletteAction } from "@/lib/command-palette/palette-action";
import {
  buildAppCommandActions,
  PALETTE_COMMAND_IDS,
  paletteActionIdForCommand,
} from "@/lib/command-palette/palette-app-commands";
import {
  readPaletteRecents,
  recordPaletteRecent,
} from "@/lib/command-palette/palette-recents";
import {
  buildPluginComposerCommandActions,
  buildFocusedSurfacePaletteActions,
} from "@/lib/command-palette/palette-plugin-actions";
import { usePluginSlotKind } from "@/lib/plugin-slots";
import { useAppNavigationHost } from "@/lib/app-navigation-host";
import { isEditableKeyboardTarget } from "@/lib/app-keybindings";
import { useBindPluginActionContext } from "@/lib/plugin-action-context-provider";
import { pluginShellSummaryQueryOptions } from "@/hooks/queries/plugin-shell-summary-queries";
import type { PluginSettingsCandidate } from "@/components/settings/plugin-settings-entries";
import { appQueryClient } from "@/lib/app-query-client";
import { LazyCommandPaletteBody } from "./LazyCommandPaletteBody";
import { ThreadSearchPalettePlaceholder } from "./ThreadSearchPalettePlaceholder";

const ThreadSearchPaletteMode = defineSplit({
  id: "thread-search-palette-mode",
  load: () =>
    import("./ThreadSearchPaletteMode").then(
      (module) => module.ThreadSearchPaletteMode,
    ),
  loading: (props) => <ThreadSearchPalettePlaceholder {...props} />,
  tier: "preload",
});

const THREAD_SEARCH_ACTION_ID = paletteActionIdForCommand("thread.search");

type PaletteKeyDownAction =
  | { kind: "ignore" }
  | { kind: "type-in-search"; character: string }
  | { kind: "match-shortcut" };

function isInteractiveNonEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.closest('button, [role="button"], a[href]') !== null
  );
}

function classifyPaletteKeyDown(event: {
  altKey: boolean;
  ctrlKey: boolean;
  defaultPrevented: boolean;
  isComposing: boolean;
  key: string;
  metaKey: boolean;
  target: EventTarget | null;
}): PaletteKeyDownAction {
  if (event.defaultPrevented || event.isComposing) {
    return { kind: "ignore" };
  }
  if (!event.ctrlKey && !event.metaKey && !event.altKey) {
    if (
      event.key.length !== 1 ||
      isEditableKeyboardTarget(event.target) ||
      (event.key === " " && isInteractiveNonEditableTarget(event.target))
    ) {
      return { kind: "ignore" };
    }
    return { kind: "type-in-search", character: event.key };
  }
  return { kind: "match-shortcut" };
}

function invocationTarget(invocation: {
  target: EventTarget | null;
}): EventTarget | null {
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
  const isCompact = useIsCompactViewport();
  const runner = useAppCommandRunner();
  const shortcuts = useAppCommandShortcuts(PALETTE_COMMAND_IDS);
  const bindPluginActionContext = useBindPluginActionContext();
  const navigationHost = useAppNavigationHost();

  const [open, setOpen] = useState(false);
  const [openCount, setOpenCount] = useState(0);
  const [query, setQuery] = useState("");
  const [actions, setActions] = useState<readonly PaletteAction[]>([]);
  const [searchingThreads, setSearchingThreads] = useState(false);
  const [installedPlugins, setInstalledPlugins] = useState<
    readonly PluginSettingsCandidate[]
  >([]);
  const [recents, setRecents] = useState<readonly string[]>(() =>
    readPaletteRecents(),
  );
  const pluginSlotsCommandPaletteActions = usePluginSlotKind(
    "commandPaletteActions",
  );
  const pluginCommandIds = useMemo(
    () =>
      pluginSlotsCommandPaletteActions.map((command) =>
        pluginCommandId(command.pluginId, command.id),
      ),
    [pluginSlotsCommandPaletteActions],
  );
  const pluginShortcuts = useAppCommandShortcuts(pluginCommandIds);
  const appPluginCommands = useMemo(
    () =>
      pluginSlotsCommandPaletteActions.filter(
        (command) => command.target === "app",
      ),
    [pluginSlotsCommandPaletteActions],
  );
  const composerPluginCommands = useMemo(
    () =>
      pluginSlotsCommandPaletteActions.filter(
        (command) => command.target === "composer",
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
  const openTargetRef = useRef<EventTarget | null>(null);
  const pendingRunRef = useRef<(() => void) | null>(null);

  const buildActions = useCallback(
    (target: EventTarget | null) => [
      ...buildAppCommandActions({
        target,
        isCommandAvailable: runner.isCommandAvailable,
        dispatch: runner.dispatch,
        shortcuts,
      }),
      ...[
        ...buildFocusedSurfacePaletteActions({
          slots: appPluginCommands,
          threadId,
          projectId,
          bind: bindPluginActionContext,
          host: navigationHost,
        }),
        ...buildPluginComposerCommandActions({
          slots: composerPluginCommands,
          target,
          isCommandAvailable: runner.isCommandAvailable,
          dispatch: runner.dispatch,
        }),
      ].map((action) => ({
        ...action,
        shortcut:
          pluginShortcuts.get(pluginCommandIdSchema.parse(action.id)) ?? null,
      })),
    ],
    [
      appPluginCommands,
      bindPluginActionContext,
      composerPluginCommands,
      navigationHost,
      projectId,
      pluginShortcuts,
      runner.dispatch,
      runner.isCommandAvailable,
      shortcuts,
      threadId,
    ],
  );

  const prepareOpen = useCallback(
    (target: EventTarget | null) => {
      if (!open) openTargetRef.current = target;
      setActions(buildActions(openTargetRef.current));
      setQuery("");
      setOpenCount((count) => count + 1);
      void appQueryClient
        .fetchQuery(pluginShellSummaryQueryOptions())
        .then(setInstalledPlugins, () => {});
    },
    [buildActions, open],
  );

  useAppCommandHandler("palette.open", (invocation) => {
    const target = invocationTarget(invocation);
    prepareOpen(target);
    setSearchingThreads(false);
    setOpen(true);
    return true;
  });

  useAppCommandHandler(
    "thread.search",
    (invocation) => {
      const target = invocationTarget(invocation);
      prepareOpen(target);
      setSearchingThreads(true);
      setOpen(true);
      return true;
    },
    100,
  );

  const shortcutActions = useMemo(() => {
    const byId = new Map(actions.map((action) => [action.id, action]));
    const byCommand = new Map<KeyboardCommandId, PaletteAction>();
    for (const command of PALETTE_COMMAND_IDS) {
      const action = byId.get(paletteActionIdForCommand(command));
      if (action) byCommand.set(command, action);
    }
    for (const command of pluginCommandIds) {
      const action = byId.get(command);
      if (action) byCommand.set(command, action);
    }
    return byCommand;
  }, [actions, pluginCommandIds]);

  const chooseAction = useCallback((action: PaletteAction) => {
    setRecents((current) => recordPaletteRecent(current, action.id));
    if (action.id === THREAD_SEARCH_ACTION_ID) {
      action.run();
      return;
    }
    pendingRunRef.current = action.run;
    setOpen(false);
  }, []);

  const runAfterClose = useCallback((run: () => void) => {
    pendingRunRef.current = run;
    setOpen(false);
  }, []);

  const handleAfterCloseAutoFocus = useCallback(() => {
    const pending = pendingRunRef.current;
    pendingRunRef.current = null;
    const target = openTargetRef.current;
    if (target instanceof HTMLElement && target.isConnected) {
      target.focus({ preventScroll: true });
    }
    pending?.();
  }, []);

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setSearchingThreads(false);
      setQuery("");
    }
  }, []);

  const exitMode = () => {
    setSearchingThreads(false);
    setQuery("");
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        hideCloseButton
        aria-describedby={undefined}
        compactContentClassName="h-[min(32rem,80dvh)]"
        className={`top-[12%] max-w-[640px] translate-y-0 gap-0 p-0 shadow-lg sm:rounded-xl ${isCompact ? "min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)]" : ""}`}
        onAfterCloseAutoFocus={handleAfterCloseAutoFocus}
        onKeyDownCapture={(event) => {
          if (
            !open ||
            !(event.target instanceof Node) ||
            !event.currentTarget.contains(event.target)
          ) {
            return;
          }
          const keyAction = classifyPaletteKeyDown({
            altKey: event.altKey,
            ctrlKey: event.ctrlKey,
            defaultPrevented: event.defaultPrevented,
            isComposing: isImeComposing(event),
            key: event.key,
            metaKey: event.metaKey,
            target: event.target,
          });
          if (keyAction.kind === "ignore") return;
          if (keyAction.kind === "type-in-search") {
            event.preventDefault();
            event.stopPropagation();
            const searchInput =
              event.currentTarget.querySelector<HTMLInputElement>(
                "[data-palette-input-band] input",
              );
            searchInput?.focus();
            setQuery((current) => current + keyAction.character);
            return;
          }
          const command = runner.getShortcutCommand(
            event.nativeEvent,
            ["palette.open", ...shortcutActions.keys()],
            {
              target: openTargetRef.current,
              overrides: { modalOpen: false, editableFocus: true },
            },
          );
          if (command === null) return;
          event.preventDefault();
          event.stopPropagation();
          if (command === "palette.open") {
            runner.dispatch(command, openTargetRef.current);
            return;
          }
          const action = shortcutActions.get(command);
          if (action) chooseAction(action);
        }}
        onEscapeKeyDown={(event) => {
          if (searchingThreads) {
            event.preventDefault();
            exitMode();
          }
        }}
        data-testid="command-palette"
      >
        <DialogTitle className="sr-only">Quick palette</DialogTitle>
        {!searchingThreads ? (
          <LazyCommandPaletteBody
            key={openCount}
            actions={actions}
            installedPlugins={installedPlugins}
            recents={recents}
            query={query}
            onQueryChange={setQuery}
            onChoose={chooseAction}
          />
        ) : (
          <ThreadSearchPaletteMode
            query={query}
            onQueryChange={setQuery}
            onExit={exitMode}
            runAfterClose={runAfterClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
