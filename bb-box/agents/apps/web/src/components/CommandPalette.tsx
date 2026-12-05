"use client";
import { useCommandPaletteOpen } from "../commandPaletteBus";
import { peoplePlaceName } from "./agents/people/hooks"; // agents
import { shownPullRequest } from "@bb-box/agents-protocol";
import { threadReferenceCopyTarget } from "../pullRequests";

import { scopeThreadRef } from "~/model/environment";
import { type ClientSettings } from "@bb-box/agents-shared/types";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  LinkIcon,
  MessageSquareIcon,
  MonitorIcon,
  MoonIcon,
  PaletteIcon,
  SettingsIcon,
  SquarePenIcon,
  SunIcon,
} from "~/lib/icons";
import {
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { LegendListRef } from "@legendapp/list/react";
import { useAtomValue } from "@effect/atom-react";

import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { writeTextToClipboard } from "../hooks/useCopyToClipboard";
import { useClientSettings } from "../hooks/useSettings";
import { useStableCallback } from "../hooks/useStableCallback";
import { useTheme } from "../hooks/useTheme";
import { useCustomThemes } from "../hooks/useCustomThemes";
import { useEnvironmentThemeDefinitions } from "../hooks/useEnvironmentTheme";
import { BUILT_IN_THEMES } from "@bb-box/agents-shared/themePalettes";
import { getThemeDefinition } from "../themePalette";
import {
  STANDARD_THEME_CARDS,
  getThemeCardDefinition,
  ThemePreviewCircle,
} from "./settings/ThemePreviewCircles";
import {
  type EnvironmentPresentation,
  useEnvironment,
} from "../state/environments";
import { useProject, useThreadShells } from "../state/entities";
import { useThreadSearch } from "../state/queries";
import { startNewThreadFromContext } from "../lib/chatThreadActions";
import { isTerminalFocused } from "../lib/terminalFocus";
import { useRightPanelStore } from "../rightPanelStore";
import {
  selectThreadTerminalUiState,
  useTerminalUiStateStore,
} from "../terminalUiStateStore";
import { buildThreadRouteParams } from "../threadRoutes";
import { useAvailableSettingsSearchItems } from "./settings/useAvailableSettingsSearchItems";
import {
  ADDON_ICON_CLASS,
  buildRootGroups,
  buildThreadActionItems,
  buildCommandPaletteRows,
  findHighlightedCommandPaletteItem,
  type CommandPaletteActionItem,
  type CommandPaletteOpenIntent,
  type CommandPaletteSubmenuItem,
  type CommandPaletteView,
  filterCommandPaletteGroups,
  getCommandPaletteInputPlaceholder,
  getCommandPaletteMode,
  ITEM_ICON_CLASS,
  RECENT_THREAD_LIMIT,
  reduceCommandPaletteUiState,
  createCommandPaletteSearchState,
  reduceCommandPaletteSearchState,
  type SearchOverlayMode,
} from "./CommandPalette.logic";
import { CommandPaletteContent } from "./CommandPaletteContent";
import {
  CommandPaletteVirtualizedResults,
  scrollCommandPaletteRowIntoView,
} from "./CommandPaletteResults";
import { ProjectFilePicker } from "./files/ProjectFilePicker";
import { openLinkPullRequestDialog } from "./pullRequest/LinkPullRequestDialog";
import { toggleThemeEditorForTheme } from "./settings/themeEditorStore";
import {
  searchSettings,
  SETTINGS_SECTION_LABELS,
} from "./settings/settingsSearch";
import { ThreadCommandSubtitle } from "./ThreadCommandSubtitle";
import {
  ThreadRowLeadingStatus,
  ThreadRowTrailingStatus,
  ThreadSearchPullRequestNumber,
} from "./ThreadStatusIndicators";
import { keybindingsAtom } from "../state/server";
import { AGENTS_PROVIDER_NAME } from "../models";
import { modelCatalogAtom } from "../state/appSettings";
import {
  resolveShortcutCommand,
  threadJumpIndexFromCommand,
} from "../keybindings";
import { Dialog } from "@astryxdesign/core/Dialog";
import { IconButton } from "@astryxdesign/core/IconButton";
import { stackedThreadToast, toastManager } from "~/toasts";
import { ComposerHandleContext } from "../composerHandleContext";
import type { ChatComposerHandle } from "./chat/ChatComposer";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";

const OVERLAY_MODE_BY_COMMAND = {
  "commandPalette.toggle": "command",
  "filePicker.toggle": "files",
} as const satisfies Partial<Record<string, SearchOverlayMode>>;

function overlayModeForCommand(
  command: string | null,
): SearchOverlayMode | null {
  if (command === null) return null;
  return command in OVERLAY_MODE_BY_COMMAND
    ? OVERLAY_MODE_BY_COMMAND[command as keyof typeof OVERLAY_MODE_BY_COMMAND]
    : null;
}

const APPEARANCE_OPTIONS = [
  { mode: "system", label: "System", icon: MonitorIcon },
  { mode: "light", label: "Light", icon: SunIcon },
  { mode: "dark", label: "Dark", icon: MoonIcon },
] as const;

function notifyThemeSaveFailure(): void {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: "Couldn't save theme selection",
      description: "Try again.",
    }),
  );
}

// Each helper reads its own source hook so the compiler caches the derived value on that
// source. Taking the source as an argument instead leaves the helper hook-free, and the
// compiler then treats it as a plain function and caches nothing.
function useThemeCards() {
  const customThemes = useCustomThemes();
  const environmentThemes = useEnvironmentThemeDefinitions();
  const seen = new Set<string>();
  return [
    ...STANDARD_THEME_CARDS.map((card) => ({ ...card, id: null })),
    ...[...BUILT_IN_THEMES, ...customThemes, ...environmentThemes]
      .filter((definition) => {
        if (seen.has(definition.id)) return false;
        seen.add(definition.id);
        return true;
      })
      .map(getThemeCardDefinition),
  ];
}

function useThreadSearchWithContentMatches(connected: boolean, query: string) {
  const threadSearch = useThreadSearch(connected, query);
  const contentMatchByKey = new Map(
    threadSearch.matches.flatMap((match) =>
      match.source === "user" || match.source === "assistant"
        ? [[match.threadId, match] as const]
        : [],
    ),
  );
  return { threadSearch, contentMatchByKey };
}

/** How thread rows name where they run. */
function environmentLocationLabel(
  environment: EnvironmentPresentation | null,
): string {
  return environment === null ? "Remote" : "Local";
}

function useProjectLookups() {
  const project = useProject();
  return { project };
}

const selectCommandPaletteClientSettings = (settings: ClientSettings) => ({
  sidebarProjectSortOrder: settings.sidebarProjectSortOrder,
  sidebarThreadSortOrder: settings.sidebarThreadSortOrder,
});

export function CommandPalette({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const [state, dispatch] = useReducer(reduceCommandPaletteUiState, {
    open: false,
    mode: "command",
    openIntent: null,
  });
  useCommandPaletteOpen(state.open);
  const setOpen = (open: boolean) => dispatch({ _tag: "SetOpen", open });
  const toggleMode = (mode: SearchOverlayMode) =>
    dispatch({ _tag: "ToggleMode", mode });
  const clearOpenIntent = () => dispatch({ _tag: "ClearOpenIntent" });
  const keybindings = useAtomValue(keybindingsAtom);
  const {
    theme,
    themeHalves,
    resolvedTheme,
    appearanceMode,
    setAppearanceMode,
  } = useTheme();
  const composerHandleRef = useRef<ChatComposerHandle | null>(null);
  const routeTarget = useThreadRouteTarget();
  const routeThreadRef =
    routeTarget?.kind === "server" ? routeTarget.threadRef : null;
  const terminalOpen = useTerminalUiStateStore((state) =>
    routeThreadRef
      ? selectThreadTerminalUiState(
          state.terminalUiStateByThreadKey,
          routeThreadRef,
        ).terminalOpen
      : false,
  );

  useEffect(() => {
    if (!state.open || state.mode === "command") return;
    const onEscapeKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dispatch({ _tag: "BackToCommand" });
    };
    window.addEventListener("keydown", onEscapeKeyDown, true);
    return () => window.removeEventListener("keydown", onEscapeKeyDown, true);
  }, [state.mode, state.open]);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const command = resolveShortcutCommand(event, keybindings, {
        context: {
          terminalFocus: isTerminalFocused(),
          terminalOpen,
          previewFocus: false,
          previewOpen: false,
          modelPickerOpen:
            composerHandleRef.current?.isModelPickerOpen() ?? false,
        },
      });
      if (command === "appearance.cycle") {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        const nextMode =
          appearanceMode === "system"
            ? "light"
            : appearanceMode === "light"
              ? "dark"
              : "system";
        if (!setAppearanceMode(nextMode)) {
          notifyThemeSaveFailure();
        } else {
          toastManager.add({
            id: "appearance-cycle",
            title: `Appearance: ${APPEARANCE_OPTIONS.find((option) => option.mode === nextMode)?.label}`,
            timeout: 1500,
          });
        }
        return;
      }
      if (command === "theme.select") {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        dispatch({ _tag: "OpenChangeTheme" });
        return;
      }
      if (command === "themeEditor.toggle") {
        event.preventDefault();
        event.stopPropagation();
        toggleThemeEditorForTheme({
          theme,
          themeHalves,
          initialAppearance: resolvedTheme,
        });
        return;
      }
      const mode = overlayModeForCommand(command);
      if (mode === null) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      toggleMode(mode);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    appearanceMode,
    keybindings,
    navigate,
    resolvedTheme,
    setAppearanceMode,
    setOpen,
    terminalOpen,
    theme,
    themeHalves,
    toggleMode,
  ]);

  return (
    <ComposerHandleContext value={composerHandleRef}>
      {children}
      <Dialog
        isOpen={state.open}
        onOpenChange={(open) => {
          // Escape in the file picker goes back to the commands (the window listener above).
          setOpen(open);
          if (!open) {
            // Back to the composer once the dialog has returned focus to its opener.
            requestAnimationFrame(() =>
              composerHandleRef.current?.focusAtEnd(),
            );
          }
        }}
        width={640}
        padding={0}
        aria-label={state.mode === "files" ? "File picker" : "Command palette"}
        className="overflow-hidden"
        {...(state.open
          ? {
              "data-command-palette": "true",
              "data-palette-mode": state.mode,
              "data-testid": "command-palette",
            }
          : {})}
      >
        {state.open ? (
          <CommandPaletteDialog
            mode={state.mode}
            openIntent={state.openIntent}
            setOpen={setOpen}
            clearOpenIntent={clearOpenIntent}
          />
        ) : null}
      </Dialog>
    </ComposerHandleContext>
  );
}

function CommandPaletteDialog(props: {
  readonly mode: SearchOverlayMode;
  readonly openIntent: CommandPaletteOpenIntent | null;
  readonly setOpen: (open: boolean) => void;
  readonly clearOpenIntent: () => void;
}) {
  return props.mode === "files" ? (
    <ProjectFilePicker setOpen={props.setOpen} />
  ) : (
    <OpenCommandPaletteDialog
      openIntent={props.openIntent}
      setOpen={props.setOpen}
      clearOpenIntent={props.clearOpenIntent}
    />
  );
}

function OpenCommandPaletteDialog(props: {
  readonly openIntent: CommandPaletteOpenIntent | null;
  readonly setOpen: (open: boolean) => void;
  readonly clearOpenIntent: () => void;
}) {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { clearOpenIntent, openIntent, setOpen } = props;
  const [searchState, dispatchSearch] = useReducer(
    reduceCommandPaletteSearchState,
    "",
    createCommandPaletteSearchState,
  );
  const { query, views: viewStack } = searchState;
  const setQuery = (query: string) => dispatchSearch({ type: "query", query });
  const deferredQuery = useDeferredValue(query);
  const isActionsOnly = deferredQuery.startsWith(">");
  const [highlightedItemValue, setHighlightedItemValue] = useState<
    string | null
  >(null);
  const resultListRef = useRef<LegendListRef | null>(null);
  const clientSettings = useClientSettings(selectCommandPaletteClientSettings);
  const environment = useEnvironment();
  const availableSettingsSearchItems = useAvailableSettingsSearchItems();
  const { activeThread, hasProject, handleNewThread } = useHandleNewThread();
  const referenceThreadRef = activeThread
    ? scopeThreadRef(activeThread.id)
    : null;
  const activeThreadReferenceCopyTarget =
    referenceThreadRef === null
      ? null
      : threadReferenceCopyTarget({
          threadId: referenceThreadRef.threadId,
          pullRequests: activeThread?.pullRequests ?? [],
          linkedPullRequestUrl:
            shownPullRequest(activeThread?.pullRequests ?? [])?.url ?? null,
        });
  const copyActiveThreadReference = async () => {
    const target = activeThreadReferenceCopyTarget;
    if (target === null) return;
    try {
      const didCopy = await writeTextToClipboard(
        target.value,
        target.clipboardTarget,
      );
      if (!didCopy) return;
      toastManager.add({
        type: "success",
        title: target.successTitle,
        description: target.value,
      });
    } catch (error) {
      console.error(error);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: target.failureTitle,
          description:
            error instanceof Error ? error.message : "An error occurred.",
        }),
      );
    }
  };
  const threads = useThreadShells();
  const keybindings = useAtomValue(keybindingsAtom);
  const {
    theme,
    themeHalves,
    resolvedTheme,
    appearanceMode,
    setAppearanceMode,
    setTheme,
    setThemeHalf,
  } = useTheme();
  const themeCards = useThemeCards();
  const modelsKnown = useAtomValue(modelCatalogAtom) !== null;
  const currentView = viewStack.at(-1)?.view ?? null;
  const searchConnected = environment?.connection.phase === "connected";
  const threadSearchQuery =
    currentView === null && !isActionsOnly ? deferredQuery : "";
  const { threadSearch, contentMatchByKey: threadContentMatchByKey } =
    useThreadSearchWithContentMatches(searchConnected, threadSearchQuery);
  const [browseGeneration] = useState(0);
  const cloneLookupGeneration = useRef(0);
  const [, setIsRemoteProjectLookingUp] = useState(false);

  const paletteMode = getCommandPaletteMode({ currentView, isBrowsing: false });

  const { project } = useProjectLookups();

  const activeThreadId = activeThread?.id;

  const allThreadItems = buildThreadActionItems({
    threads,
    ...(activeThreadId ? { activeThreadId } : {}),
    projectTitle: project?.title,
    sortOrder: clientSettings.sidebarThreadSortOrder,
    icon: <MessageSquareIcon className={ITEM_ICON_CLASS} />,
    renderLeadingContent: (thread) => (
      <ThreadRowLeadingStatus thread={thread} />
    ),
    renderTrailingContent: (thread) => (
      <>
        <ThreadSearchPullRequestNumber
          thread={thread}
          query={threadSearchQuery}
          settled={thread.settledOverride === "settled"}
        />
        <ThreadRowTrailingStatus thread={thread} />
      </>
    ),
    renderDescription: (thread, { projectTitle }) => {
      return (
        <ThreadCommandSubtitle
          project={project}
          projectTitle={
            peoplePlaceName(
              thread.id,
              thread.worktreePath,
            ) /* agents: not "No project" */
          }
          environmentLabel={environmentLocationLabel(environment)}
          branch={thread.branch}
          worktreePath={thread.worktreePath}
          isCurrent={thread.id === activeThreadId}
          harnessName={
            modelsKnown && environment !== null ? AGENTS_PROVIDER_NAME : null
          }
        />
      );
    },
    getContentMatch: (thread) => {
      const match = threadContentMatchByKey.get(thread.id);
      return match && (match.source === "user" || match.source === "assistant")
        ? {
            source: match.source,
            snippet: match.snippet,
            query: threadSearch.query,
          }
        : undefined;
    },
    runThread: async (thread) => {
      await navigate({
        to: "/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(thread.id)),
      });
    },
  });
  const recentThreadItems = allThreadItems.slice(0, RECENT_THREAD_LIMIT);

  // Stable so the item builders that capture it during render never see the
  // highlight ref it writes.
  const pushPaletteView = useStableCallback(
    (view: CommandPaletteView): void => {
      dispatchSearch({ type: "push", view });
      setHighlightedItemValue(null);
    },
  );

  function popView(): void {
    if (viewStack.length <= 1) {
    }
    dispatchSearch({ type: "back" });
    setHighlightedItemValue(null);
  }

  function handleQueryChange(nextQuery: string): void {
    setHighlightedItemValue(null);
    setQuery(nextQuery);
    if (nextQuery === "" && currentView?.initialQuery) {
      popView();
    }
  }

  const actionItems: Array<
    CommandPaletteActionItem | CommandPaletteSubmenuItem
  > = [];

  // agents: every thread goes in the server's one project, so once it is known there is
  // always a place for a new thread.
  if (project !== null) {
    actionItems.push({
      kind: "action",
      value: "action:new-thread",
      searchTerms: ["new thread", "chat", "create", "draft"],
      // agents: the one scratch project is never named.
      title: "New thread",
      icon: <SquarePenIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "chat.newLocal",
      run: async () => {
        await startNewThreadFromContext({
          hasProject,
          handleNewThread,
        });
      },
    });
  }

  if (activeThreadReferenceCopyTarget !== null) {
    actionItems.push({
      kind: "action",
      value: "action:copy-thread-reference",
      searchTerms: [
        "copy",
        "pull request",
        "pr link",
        "thread id",
        "reference",
      ],
      title:
        activeThreadReferenceCopyTarget.kind === "pull-request"
          ? "Copy PR link"
          : "Copy thread ID",
      description: activeThreadReferenceCopyTarget.value,
      icon: <LinkIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "thread.copyReference",
      run: copyActiveThreadReference,
    });
  }

  if (activeThread !== null) {
    const threadRef = scopeThreadRef(activeThread.id);
    actionItems.push({
      kind: "action",
      value: "action:link-pull-request",
      searchTerms: ["link", "pull request", "pr", "attach", "stack"],
      title: "Link pull request to thread",
      icon: <PullRequestGlyph.link className={ITEM_ICON_CLASS} />,
      run: async () => {
        openLinkPullRequestDialog(threadRef);
      },
    });
    actionItems.push({
      kind: "action",
      value: "action:open-thread-pull-requests",
      searchTerms: ["pull requests", "linked", "stack", "prs"],
      title: "Show linked pull requests",
      disabled: activeThread.pullRequests.length === 0,
      icon: <PullRequestGlyph.link className={ITEM_ICON_CLASS} />,
      run: async () => {
        useRightPanelStore.getState().open(threadRef, "pull-requests");
      },
    });
  }

  if (activeThread !== null) {
  }

  const changeThemeItem: CommandPaletteSubmenuItem = {
    kind: "submenu",
    value: "action:change-theme",
    searchTerms: ["change theme", "appearance", "colors", "palette"],
    title: "Change theme",
    icon: <PaletteIcon className={ITEM_ICON_CLASS} />,
    addonIcon: <PaletteIcon className={ADDON_ICON_CLASS} />,
    shortcutCommand: "theme.select",
    groups: [
      {
        value: "themes",
        label: "Change theme",
        items: themeCards.map(({ id, label, previews }) => ({
          kind: "action",
          value: id === null ? "theme:standard" : `theme:palette:${id}`,
          title: label,
          description:
            previews.length === 1 ? `For ${previews[0]!.mode} mode` : undefined,
          searchTerms: [label, "theme", "appearance"],
          icon: <PaletteIcon className={ITEM_ICON_CLASS} />,
          titleTrailingContent: (
            <span className="flex shrink-0 items-center gap-2">
              {(themeHalves?.[resolvedTheme] ??
                getThemeDefinition(theme)?.id ??
                null) === id ? (
                <span className="text-xs text-muted-foreground">Current</span>
              ) : null}
              <span className="flex items-center gap-1" aria-hidden>
                {previews.map((preview) => (
                  <ThemePreviewCircle
                    key={preview.mode}
                    colors={preview.colors}
                    mode={preview.mode}
                    className="size-3 border-0"
                  />
                ))}
              </span>
            </span>
          ),
          run: async () => {
            const saved =
              previews.length === 1 && id !== null
                ? setThemeHalf(previews[0]!.mode, id)
                : setTheme(id ?? appearanceMode);
            if (!saved) notifyThemeSaveFailure();
          },
        })),
      },
    ],
  };
  actionItems.push(changeThemeItem);

  const changeAppearanceItem: CommandPaletteSubmenuItem = {
    kind: "submenu",
    value: "action:change-appearance",
    searchTerms: [
      "change appearance",
      "light",
      "dark",
      "system",
      "mode",
      "toggle",
    ],
    title: "Change appearance",
    icon: <MonitorIcon className={ITEM_ICON_CLASS} />,
    addonIcon: <MonitorIcon className={ADDON_ICON_CLASS} />,
    shortcutCommand: "appearance.cycle",
    groups: [
      {
        value: "appearance",
        label: "Change appearance",
        items: APPEARANCE_OPTIONS.map(({ mode, label, icon: Icon }) => ({
          kind: "action",
          value: `appearance:${mode}`,
          title: label,
          searchTerms: [label, "appearance", "mode"],
          icon: <Icon className={ITEM_ICON_CLASS} />,
          titleTrailingContent:
            appearanceMode === mode ? (
              <span className="text-xs text-muted-foreground">Current</span>
            ) : undefined,
          run: async () => {
            if (!setAppearanceMode(mode)) notifyThemeSaveFailure();
          },
        })),
      },
    ],
  };
  actionItems.push(changeAppearanceItem);

  // The parent pushes an intent into this mounted dialog; applying it clears the
  // parent's intent and may navigate, so it runs after commit but before paint.
  const applyOpenIntent = useEffectEvent((intent: CommandPaletteOpenIntent) => {
    clearOpenIntent();
    cloneLookupGeneration.current += 1;
    setIsRemoteProjectLookingUp(false);
    dispatchSearch({ type: "reset", query: "" });
    switch (intent.kind) {
      case "change-theme":
        pushPaletteView({
          addonIcon: <PaletteIcon className={ADDON_ICON_CLASS} />,
          groups: [{ value: "themes", label: "Change theme", items: [] }],
        });
        return;
    }
  });
  useLayoutEffect(() => {
    if (openIntent === null) return;
    // oxlint-disable-next-line react/set-state-in-effect -- applying the intent dispatches to the parent reducer and can navigate, neither of which may run during render.
    applyOpenIntent(openIntent);
  }, [openIntent]);

  actionItems.push({
    kind: "action",
    value: "action:theme-editor",
    searchTerms: ["theme", "appearance", "colors", "palette", "customize"],
    title: "Toggle theme editor",
    icon: <PaletteIcon className={ITEM_ICON_CLASS} />,
    shortcutCommand: "themeEditor.toggle",
    run: async () => {
      toggleThemeEditorForTheme({
        theme,
        themeHalves,
        initialAppearance: resolvedTheme,
      });
    },
  });

  actionItems.push({
    kind: "action",
    value: "action:settings",
    searchTerms: ["settings", "preferences", "configuration", "keybindings"],
    title: "Open settings",
    icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      await navigate({ to: "/settings" });
    },
  });

  // agents: actions for projects, local files, usage and prompt links are left out.
  const rootGroups = buildRootGroups({
    actionItems,
    recentThreadItems,
  });
  const settingsSearchItems: CommandPaletteActionItem[] = searchSettings(
    deferredQuery,
    availableSettingsSearchItems,
  ).map((item) => ({
    kind: "action",
    value: `setting:${item.id}`,
    searchTerms: [
      item.title,
      SETTINGS_SECTION_LABELS[item.to],
      ...(item.searchTerms ?? []),
    ],
    title: item.title,
    description: `Settings / ${SETTINGS_SECTION_LABELS[item.to]}`,
    ...(item.secondary ? { secondary: true } : {}),
    icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      await navigate({
        to: item.to,
        hash: item.targetId ?? item.id,
        replace: pathname === item.to,
        hashScrollIntoView: false,
      });
    },
  }));
  const activeGroups =
    currentView?.groups[0]?.value === "themes"
      ? changeThemeItem.groups
      : currentView?.groups[0]?.value === "appearance"
        ? changeAppearanceItem.groups
        : (currentView?.groups ?? rootGroups);

  const filteredGroups = filterCommandPaletteGroups({
    activeGroups,
    query: deferredQuery,
    isInSubmenu: currentView !== null,
    projectSearchItems: [],
    settingsSearchItems,
    threadSearchItems: allThreadItems,
  });

  let displayedGroups: CommandPaletteView["groups"] = filteredGroups;
  const resultRows = buildCommandPaletteRows(displayedGroups);

  const inputPlaceholder = getCommandPaletteInputPlaceholder(paletteMode);
  const isSubmenu =
    paletteMode === "submenu" || paletteMode === "submenu-browse";

  function executeItem(
    item: CommandPaletteActionItem | CommandPaletteSubmenuItem,
  ): void {
    if (item.disabled) {
      return;
    }

    if (item.kind === "submenu") {
      pushPaletteView(item);
      return;
    }

    if (!item.keepOpen) {
      setOpen(false);
    }

    void item.run().catch((error: unknown) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Unable to run command",
          description:
            error instanceof Error
              ? error.message
              : "An unexpected error occurred.",
        }),
      );
    });
  }
  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    const command = resolveShortcutCommand(event, keybindings, {
      platform: navigator.platform,
      context: { modelPickerOpen: false, editableFocus: true },
    });
    // Global new-thread handlers ignore shortcuts while the palette is open.
    const isJump = threadJumpIndexFromCommand(command ?? "") !== null;
    const isNewThread =
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229 &&
      (command === "chat.new" ||
        command === "chat.newLocal" ||
        command === "chat.newWithoutProject");
    const matchingItem =
      isJump || isNewThread
        ? displayedGroups
            .flatMap((group) => group.items)
            .find((item) => item.shortcutCommand === command)
        : undefined;
    if (isJump || matchingItem) {
      event.preventDefault();
      event.stopPropagation();
      if (matchingItem) {
        executeItem(matchingItem);
      }
      return;
    }
    if (command === "thread.copyReference") {
      event.preventDefault();
      event.stopPropagation();
      if (activeThreadReferenceCopyTarget === null) return;
      setOpen(false);
      void copyActiveThreadReference();
      return;
    }

    if (event.key === "Backspace" && query === "" && isSubmenu) {
      event.preventDefault();
      popView();
      return;
    }
  }

  const footerActionLabel = "Select";

  return (
    <CommandPaletteContent
      key={`${viewStack.length}-${browseGeneration}`}
      label="Command palette"
      placeholder={inputPlaceholder}
      query={query}
      onQueryChange={handleQueryChange}
      onInputKeyDown={handleKeyDown}
      inputStart={
        isSubmenu ? (
          <IconButton
            label="Back"
            variant="ghost"
            size="sm"
            icon={<ArrowLeftIcon className="size-4" />}
            onClick={popView}
          />
        ) : null
      }
      itemValues={resultRows.itemValues}
      highlightedValue={highlightedItemValue}
      onHighlight={(value, reason) => {
        setHighlightedItemValue(value);
        const itemIndex = resultRows.itemValues.indexOf(value);
        const rowIndex = resultRows.rowIndexByItemIndex[itemIndex];
        if (reason === "keyboard" && rowIndex !== undefined) {
          scrollCommandPaletteRowIntoView(resultListRef.current, rowIndex);
        }
      }}
      onExecute={(value) => {
        const item = findHighlightedCommandPaletteItem(displayedGroups, value);
        if (item) executeItem(item);
      }}
      footerActionLabel={footerActionLabel}
      showBackHint={isSubmenu}
      listLayout="fill"
    >
      <CommandPaletteVirtualizedResults
        rows={resultRows.rows}
        listRef={resultListRef}
        isActionsOnly={isActionsOnly}
        keybindings={keybindings}
        {...(threadSearch.isPending
          ? { emptyStateMessage: "Searching thread messages…" }
          : {})}
      />
    </CommandPaletteContent>
  );
}
