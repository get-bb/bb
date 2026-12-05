import type {
  ContextMenuItem,
  ResolvedKeybindingsConfig,
} from "@bb-box/agents-shared/types";
import { getTerminalLabel } from "@bb-box/agents-shared/terminalLabels";
import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  restrictToFirstScrollableAncestor,
  restrictToHorizontalAxis,
} from "@dnd-kit/modifiers";
import {
  horizontalListSortingStrategy,
  SortableContext,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ChevronLeft,
  ChevronRight,
  FileDiff,
  Files,
  Plus,
  TerminalSquare,
} from "~/lib/icons";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

import type { RightPanelSurface } from "~/rightPanelStore";
import { cn } from "~/lib/utils";
import {
  resolveShortcutCommand,
  type ShortcutMatchContext,
} from "~/keybindings";
import { readLocalApi } from "~/localApi";
import { useStableCallback } from "~/hooks/useStableCallback";
import { DropdownMenu } from "@astryxdesign/core/DropdownMenu";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Kbd } from "@astryxdesign/core/Kbd";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { LazyTooltip } from "./common/LazyTooltip";
import { PanelTabCloseButton } from "~/components/common/PanelTabCloseButton";
import { useTheme } from "~/hooks/useTheme";
import type { PreviewPanelInlineSize } from "~/hooks/usePreviewPanelInlineSize";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";

import {
  PreviewPanelShell,
  type PreviewPanelMode,
} from "./preview/PreviewPanelShell";
import { PierreEntryIcon } from "./chat/PierreEntryIcon";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { observeResize } from "~/lib/observeResize";

interface RightPanelTabsProps {
  mode: PreviewPanelMode;
  maximized?: boolean;
  open?: boolean;
  keybindings: ResolvedKeybindingsConfig;
  getShortcutContext: () => ShortcutMatchContext;
  widthStorageKey?: string;
  defaultWidth?: number;
  inlineSize?: PreviewPanelInlineSize;
  layoutControls?: ReactNode;
  surfaces: readonly RightPanelSurface[];
  activeSurfaceId: string | null;
  pendingSurfaceIds: ReadonlySet<string>;
  terminalLabelsById: ReadonlyMap<string, string>;
  onActivate: (surface: RightPanelSurface) => void;
  onCloseSurface: (surface: RightPanelSurface) => void;
  onCloseOtherSurfaces: (surface: RightPanelSurface) => void;
  onCloseSurfacesToRight: (surface: RightPanelSurface) => void;
  onCloseAllSurfaces: () => void;
  onMoveSurface?: (surfaceId: string, toIndex: number) => void;
  onCopyFilePath: (relativePath: string) => void;
  onAddTerminal: () => void;
  onAddDiff: () => void;
  onAddFiles: () => void;
  onAddPullRequests: () => void;
  terminalAvailable: boolean;
  diffAvailable: boolean;
  filesAvailable: boolean;
  pullRequestsAvailable: boolean;
  // agents: what else can be opened here, listed under the app's own surfaces in the launcher
  // and in the "+" menu: the thread's pages whose tab a person closed (AgentsPanels.tsx).
  extraSurfaceActions?: ReadonlyArray<ExtraSurfaceAction> | undefined;
  children: ReactNode;
}

// agents: one such entry. It has no letter of its own.
export interface ExtraSurfaceAction {
  readonly id: string;
  readonly label: string;
  readonly icon: (className?: string) => ReactNode;
  readonly onClick: () => void;
}

export function shouldOpenDefaultBrowserProfileFromMenuClick(
  pointerType: string | undefined,
): boolean {
  return pointerType !== "touch";
}

const SURFACE_DISABLED_REASONS = {
  terminal: "Terminal surfaces are only available from a project thread.",
  files: "Files are only available when a project is open.",
  diff: "Changes are only shown for threads in Git repositories.",
  pullRequests: "No linked pull requests are available for this thread.",
} as const;

// Layers that take the launcher's shortcuts while open: Astryx's menus, listboxes and popover
// dialogs (top-layer popovers), and a modal dialog this panel is not inside.
const LAUNCHER_SHORTCUT_BLOCKING_LAYERS = [
  ':popover-open:has([role="menu"], [role="listbox"], [role="dialog"])',
  'dialog[open][aria-modal="true"]:not(:has([data-right-panel-tabbar]))',
].join(",");

const SURFACE_UNAVAILABLE_HINTS = {
  terminal: "Available when a project is open.",
  files: "Available when a project is open.",
  diff: "Available for Git repositories.",
  pullRequests: "No linked pull requests available.",
} as const;

type TabContextMenuAction =
  | "copy-path"
  | "close"
  | "close-others"
  | "close-to-right"
  | "close-all";

const TAB_SCROLL_EDGE_TOLERANCE = 1;
const TAB_DRAG_MODIFIERS = [
  restrictToHorizontalAxis,
  restrictToFirstScrollableAncestor,
];

/** The tab strip's scroller (the list's own element). */
function tabScrollViewport(root: HTMLDivElement | null): HTMLDivElement | null {
  return root;
}

type SurfaceShortcutEvent = Pick<
  KeyboardEvent,
  "altKey" | "ctrlKey" | "defaultPrevented" | "isComposing" | "key" | "metaKey"
>;

export function surfaceShortcutActionForKey<
  const Action extends { available: boolean; shortcut: string },
>(actions: readonly Action[], event: SurfaceShortcutEvent): Action | null {
  if (event.defaultPrevented || event.isComposing) return null;
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  return (
    actions.find(
      (action) =>
        action.available &&
        action.shortcut.toLowerCase() === event.key.toLowerCase(),
    ) ?? null
  );
}

/**
 * The `:not` clause lets `closest` see past non-editable islands
 * (`contenteditable="false"`) to an editable host around them, matching
 * ComposerPendingUserInputPanel's typing guard.
 */
export function surfaceShortcutTargetsTypingContext(
  target: { closest(selectors: string): unknown } | null,
): boolean {
  return (
    target?.closest(
      'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
    ) != null
  );
}

function DisabledReasonTooltip(props: {
  reason: string;
  children: ReactElement;
}) {
  return (
    <Tooltip content={props.reason} placement="above">
      {props.children}
    </Tooltip>
  );
}

function RightPanelEmptyState(props: {
  onAddTerminal: () => void;
  onAddDiff: () => void;
  onAddFiles: () => void;
  onAddPullRequests: () => void;
  terminalAvailable: boolean;
  diffAvailable: boolean;
  filesAvailable: boolean;
  pullRequestsAvailable: boolean;
  extraActions: ReadonlyArray<ExtraSurfaceAction>; // agents: see RightPanelTabsProps
}) {
  const [highlight, setHighlight] = useState(-1);

  const everyAction = [
    {
      label: "Terminal",
      icon: TerminalSquare,
      shortcut: "T",
      available: props.terminalAvailable,
      disabledReason: SURFACE_UNAVAILABLE_HINTS.terminal,
      onClick: props.onAddTerminal,
    },
    {
      label: "Files",
      icon: Files,
      shortcut: "F",
      available: props.filesAvailable,
      disabledReason: SURFACE_UNAVAILABLE_HINTS.files,
      onClick: props.onAddFiles,
    },
    {
      label: "Changes",
      icon: FileDiff,
      shortcut: "D",
      available: props.diffAvailable,
      disabledReason: SURFACE_UNAVAILABLE_HINTS.diff,
      onClick: props.onAddDiff,
    },
    {
      label: "Linked pull requests",
      icon: PullRequestGlyph.link,
      shortcut: "L",
      available: props.pullRequestsAvailable,
      disabledReason: SURFACE_UNAVAILABLE_HINTS.pullRequests,
      onClick: props.onAddPullRequests,
    },
  ] as const;
  // agents: only what this thread's machine can show is offered; nothing is listed greyed
  // out.
  const actions = everyAction.filter((action) => action.available);

  type SurfaceAction = (typeof actions)[number];

  const availableActions = actions.filter((action) => action.available);
  const highlightIndex =
    availableActions.length === 0
      ? -1
      : Math.min(highlight, availableActions.length - 1);

  const handleShortcut = useEffectEvent((event: KeyboardEvent) => {
    const action = surfaceShortcutActionForKey(availableActions, event);
    if (!action) return;
    if (document.querySelector(LAUNCHER_SHORTCUT_BLOCKING_LAYERS)) return;
    const target = event.composedPath()[0] ?? event.target;
    if (
      target instanceof Element &&
      surfaceShortcutTargetsTypingContext(target)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    action.onClick();
  });
  useEffect(() => {
    const handler = (event: KeyboardEvent) => handleShortcut(event);
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, []);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    )
      return;
    if (availableActions.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      event.preventDefault();
      setHighlight((highlightIndex + 1) % availableActions.length);
      return;
    }
    if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      event.preventDefault();
      setHighlight(
        highlightIndex === -1
          ? availableActions.length - 1
          : (highlightIndex - 1 + availableActions.length) %
              availableActions.length,
      );
      return;
    }
    if (event.key === "Enter") {
      if (event.target !== event.currentTarget) return;
      const action = availableActions[highlightIndex];
      if (!action) return;
      event.preventDefault();
      action.onClick();
    }
  };

  const isHighlighted = (action: SurfaceAction) =>
    highlightIndex !== -1 && availableActions[highlightIndex] === action;

  const actionIcon = (action: SurfaceAction, iconClassName = "size-4") => {
    const Icon = action.icon;
    return (
      <span className="relative inline-flex shrink-0">
        <Icon className={iconClassName} />
      </span>
    );
  };

  return (
    <div
      ref={focusOnMount}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      aria-label="Open in this panel"
      data-surface-launcher-keys={availableActions
        .map((action) => action.shortcut)
        .join("")}
      className={cn(
        "scrollbar-gutter-both flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 outline-none",
        "pb-(--workspace-topbar-height)",
      )}
    >
      <div className="w-full max-w-xs py-6">
        <h3 className="mb-3 text-center font-medium text-foreground text-sm">
          Open in this panel
        </h3>
        <div className="flex flex-col gap-0.5">
          {actions.map((action) =>
            action.available ? (
              <div
                key={action.label}
                className="group relative"
                onMouseEnter={() =>
                  setHighlight(availableActions.indexOf(action))
                }
                onMouseLeave={() =>
                  setHighlight((current) =>
                    current === availableActions.indexOf(action) ? -1 : current,
                  )
                }
              >
                <button
                  type="button"
                  onClick={action.onClick}
                  className={cn(
                    "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-sm transition-colors group-hover:bg-accent/60",
                    isHighlighted(action) && "bg-accent/60",
                  )}
                >
                  {actionIcon(action, "size-4")}
                  <span className={cn("min-w-0 flex-1 truncate")}>
                    {action.label}
                  </span>
                  <Kbd keys={action.shortcut} />
                </button>
              </div>
            ) : (
              <DisabledReasonTooltip
                key={action.label}
                reason={action.disabledReason}
              >
                <div
                  tabIndex={0}
                  aria-disabled="true"
                  className="flex h-8 w-full cursor-default items-center gap-2.5 rounded-lg px-2.5 text-left text-sm opacity-50"
                >
                  {actionIcon(action, "size-4")}
                  <span className="min-w-0 flex-1 truncate">
                    {action.label}
                  </span>
                  <Kbd keys={action.shortcut} />
                </div>
              </DisabledReasonTooltip>
            ),
          )}
          {/* agents: the thread's closed pages, as rows of the same list without a letter. */}
          {props.extraActions.map((action) => (
            <button
              key={action.id}
              type="button"
              onClick={action.onClick}
              className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-sm transition-colors hover:bg-accent/60"
            >
              <span className="relative inline-flex shrink-0">
                {action.icon("size-4")}
              </span>
              <span className="min-w-0 flex-1 truncate">{action.label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function surfaceTitle(
  surface: RightPanelSurface,
  terminalLabelsById: ReadonlyMap<string, string>,
): string {
  switch (surface.kind) {
    case "diff":
      return "Changes";
    case "files":
      return "Files";
    case "file":
      return surface.relativePath.slice(
        Math.max(
          surface.relativePath.lastIndexOf("/"),
          surface.relativePath.lastIndexOf("\\"),
        ) + 1,
      );
    case "terminal":
      return (
        terminalLabelsById.get(surface.activeTerminalId) ??
        getTerminalLabel(surface.activeTerminalId)
      );
    case "pull-requests":
      return "Pull requests";
  }
}

function SurfaceIcon({
  surface,
  theme,
}: {
  surface: RightPanelSurface;
  theme: "light" | "dark";
}) {
  switch (surface.kind) {
    case "diff":
      return <FileDiff className="size-3 shrink-0" />;
    case "files":
      return <Files className="size-3 shrink-0" />;
    case "file":
      return (
        <PierreEntryIcon
          pathValue={surface.relativePath}
          kind="file"
          theme={theme}
          className="size-3"
        />
      );
    case "terminal":
      return <TerminalSquare className="size-3 shrink-0" />;
    case "pull-requests":
      return <PullRequestGlyph.link className="size-3 shrink-0" />;
  }
}

// Module-level so React only runs this callback ref on mount and unmount;
// a fresh function would re-attach and re-focus on every render.
function focusOnMount(node: HTMLDivElement | null) {
  node?.focus();
}

function SortableTabList(props: {
  surfaces: readonly RightPanelSurface[];
  onMove: ((surfaceId: string, toIndex: number) => void) | undefined;
  children: ReactNode;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );
  const surfaceIds = props.surfaces.map((surface) => surface.id);
  const { onMove, surfaces } = props;
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const toIndex = surfaces.findIndex((surface) => surface.id === over.id);
    if (toIndex >= 0) onMove?.(String(active.id), toIndex);
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={TAB_DRAG_MODIFIERS}
      onDragEnd={handleDragEnd}
    >
      <SortableContext
        items={surfaceIds}
        strategy={horizontalListSortingStrategy}
      >
        {props.children}
      </SortableContext>
    </DndContext>
  );
}

interface RightPanelTabHandlers {
  onActivate: (surface: RightPanelSurface) => void;
  onClose: (surface: RightPanelSurface) => void;
  onAuxClick: (event: ReactMouseEvent, surface: RightPanelSurface) => void;
  onContextMenu: (event: ReactMouseEvent, surface: RightPanelSurface) => void;
}

// Chromium on Linux only suppresses primary-selection paste when mouseup is cancelled.
function preventTabMiddleButtonDefault(event: ReactMouseEvent) {
  if (event.button !== 1) return;
  event.preventDefault();
}

// One tab owns its sortable state and receives only its own values, so the
// compiled subtree is reused unless this tab's surface, title or state changed.
// The handlers must be stable: the tab list re-renders on every parent render.
function RightPanelTab(
  props: RightPanelTabHandlers & {
    surface: RightPanelSurface;
    dragDisabled: boolean;
    active: boolean;
    pending: boolean;
    title: string;
    theme: "light" | "dark";
  },
) {
  const { surface, title, onActivate, onClose, onAuxClick, onContextMenu } =
    props;
  const { listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({
      id: surface.id,
      disabled: props.dragDisabled,
    });
  const content = (
    <>
      <PanelTabCloseButton
        label={`Close ${title}`}
        onClick={() => onClose(surface)}
      >
        <SurfaceIcon surface={surface} theme={props.theme} />
        {props.pending ? (
          <span
            className="absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full bg-current"
            aria-hidden
          />
        ) : null}
      </PanelTabCloseButton>
      {/* Mounted on hover/focus only: an Astryx tooltip keeps its text in the DOM, and every
          tab would carry its title twice. */}
      <LazyTooltip content={title} placement="below">
        <button
          type="button"
          className="flex min-w-0 cursor-pointer items-center"
          onClick={() => onActivate(surface)}
        >
          <span className="truncate">{title}</span>
        </button>
      </LazyTooltip>
    </>
  );
  return (
    <div
      data-active-tab={props.active}
      onMouseDown={preventTabMiddleButtonDefault}
      onMouseUp={preventTabMiddleButtonDefault}
      onAuxClick={(event) => onAuxClick(event, surface)}
      onContextMenu={(event) => onContextMenu(event, surface)}
      {...listeners}
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "cursor-pointer group/tab flex h-6 max-w-36 shrink-0 items-center gap-0.5 rounded-md pr-2 pl-1.5 text-xs",
        props.active
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
        isDragging && "relative z-10",
      )}
    >
      {content}
    </div>
  );
}

export function RightPanelTabs(props: RightPanelTabsProps) {
  const { resolvedTheme } = useTheme();
  const tabListRef = useRef<HTMLDivElement>(null);
  const addSurfaceTriggerRef = useRef<HTMLButtonElement>(null);
  const [addSurfaceMenuOpen, setAddSurfaceMenuOpen] = useState(false);
  const [tabScrollState, setTabScrollState] = useState({
    hasOverflow: false,
    canScrollLeft: false,
    canScrollRight: false,
  });

  if (props.open === false && addSurfaceMenuOpen) setAddSurfaceMenuOpen(false);

  const onNewSurfaceKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (
      resolveShortcutCommand(event, props.keybindings, {
        context: { ...props.getShortcutContext(), rightPanelOpen: true },
      }) !== "rightPanel.new"
    )
      return;
    if (
      !addSurfaceMenuOpen &&
      document.querySelector(LAUNCHER_SHORTCUT_BLOCKING_LAYERS)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) {
      addSurfaceTriggerRef.current?.focus();
      setAddSurfaceMenuOpen(true);
    }
  });
  useEffect(() => {
    if (props.open === false) return;
    document.addEventListener("keydown", onNewSurfaceKeyDown, true);
    return () =>
      document.removeEventListener("keydown", onNewSurfaceKeyDown, true);
  }, [props.open]);

  const updateTabScrollState = () => {
    const viewport = tabScrollViewport(tabListRef.current);
    if (!viewport) return;

    const hasOverflow =
      viewport.scrollWidth - viewport.clientWidth > TAB_SCROLL_EDGE_TOLERANCE;
    const canScrollLeft =
      hasOverflow && viewport.scrollLeft > TAB_SCROLL_EDGE_TOLERANCE;
    const canScrollRight =
      hasOverflow &&
      viewport.scrollLeft + viewport.clientWidth <
        viewport.scrollWidth - TAB_SCROLL_EDGE_TOLERANCE;
    setTabScrollState((current) => {
      if (
        current.hasOverflow === hasOverflow &&
        current.canScrollLeft === canScrollLeft &&
        current.canScrollRight === canScrollRight
      ) {
        return current;
      }
      return { hasOverflow, canScrollLeft, canScrollRight };
    });
  };

  const scrollTabs = (direction: -1 | 1) => {
    const viewport = tabScrollViewport(tabListRef.current);
    if (!viewport) return;
    const reduceMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    viewport.scrollBy({
      left: direction * Math.max(120, viewport.clientWidth * 0.75),
      behavior: reduceMotion ? "auto" : "smooth",
    });
  };

  const everyAddSurfaceAction = [
    {
      label: "Terminal",
      icon: TerminalSquare,
      shortcut: "T",
      available: props.terminalAvailable,
      disabledReason: SURFACE_DISABLED_REASONS.terminal,
      onClick: props.onAddTerminal,
    },
    {
      label: "Files",
      icon: Files,
      shortcut: "F",
      available: props.filesAvailable,
      disabledReason: SURFACE_DISABLED_REASONS.files,
      onClick: props.onAddFiles,
    },
    {
      label: "Changes",
      icon: FileDiff,
      shortcut: "D",
      available: props.diffAvailable,
      disabledReason: SURFACE_DISABLED_REASONS.diff,
      onClick: props.onAddDiff,
    },
    {
      label: "Linked pull requests",
      icon: PullRequestGlyph.link,
      shortcut: "L",
      available: props.pullRequestsAvailable,
      disabledReason: SURFACE_DISABLED_REASONS.pullRequests,
      onClick: props.onAddPullRequests,
    },
  ] as const;
  // agents: as in the launcher, only the surfaces that work for this thread.
  const addSurfaceActions = everyAddSurfaceAction.filter(
    (action) => action.available,
  );

  // While the menu is open, a surface's letter opens it, ahead of the menu's own type-ahead.
  const onAddSurfaceMenuKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const action = surfaceShortcutActionForKey(addSurfaceActions, event);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    setAddSurfaceMenuOpen(false);
    action.onClick();
  });
  useEffect(() => {
    if (!addSurfaceMenuOpen) return;
    const listener = (event: KeyboardEvent) => onAddSurfaceMenuKeyDown(event);
    document.addEventListener("keydown", listener, true);
    return () => document.removeEventListener("keydown", listener, true);
  }, [addSurfaceMenuOpen]);

  const handleTabContextMenu = async (
    event: ReactMouseEvent,
    surface: RightPanelSurface,
  ) => {
    event.preventDefault();
    event.stopPropagation();

    const api = readLocalApi();
    if (!api) return;

    const surfaceIndex = props.surfaces.findIndex(
      (entry) => entry.id === surface.id,
    );
    if (surfaceIndex < 0) return;

    const items: ContextMenuItem<TabContextMenuAction>[] = [];
    if (surface.kind === "file" && surface.attachment === undefined) {
      items.push({ id: "copy-path", label: "Copy path" });
    }
    items.push(
      { id: "close", label: "Close" },
      {
        id: "close-others",
        label: "Close others",
        disabled: props.surfaces.length <= 1,
      },
      {
        id: "close-to-right",
        label: "Close to the right",
        disabled: surfaceIndex >= props.surfaces.length - 1,
      },
      {
        id: "close-all",
        label: "Close all",
        disabled: props.surfaces.length === 0,
      },
    );

    const action = await api.contextMenu.show(items, {
      x: event.clientX,
      y: event.clientY,
    });
    switch (action) {
      case "copy-path":
        if (surface.kind === "file" && surface.attachment === undefined) {
          props.onCopyFilePath(surface.relativePath);
        }
        break;
      case "close":
        props.onCloseSurface(surface);
        break;
      case "close-others":
        props.onCloseOtherSurfaces(surface);
        break;
      case "close-to-right":
        props.onCloseSurfacesToRight(surface);
        break;
      case "close-all":
        props.onCloseAllSurfaces();
        break;
      case null:
        break;
    }
  };
  const handleTabAuxClick = (
    event: ReactMouseEvent,
    surface: RightPanelSurface,
  ) => {
    if (event.button !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    props.onCloseSurface(surface);
  };
  // Every tab receives these. Parents pass fresh closures on each render, so
  // stable forwarders keep a tab's props equal unless its own surface changed.
  const onActivateTab = useStableCallback(props.onActivate);
  const onCloseTab = useStableCallback(props.onCloseSurface);
  const onTabAuxClick = useStableCallback(handleTabAuxClick);
  const onTabContextMenu = useStableCallback(
    (event: ReactMouseEvent, surface: RightPanelSurface) => {
      void handleTabContextMenu(event, surface);
    },
  );

  useEffect(() => {
    if (!props.activeSurfaceId || !tabScrollState.hasOverflow) return;
    const activeTab = tabListRef.current?.querySelector<HTMLElement>(
      "[data-active-tab='true']",
    );
    activeTab?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [props.activeSurfaceId, tabScrollState.hasOverflow]);

  useEffect(() => {
    const viewport = tabScrollViewport(tabListRef.current);
    if (!viewport) return;

    const content = viewport.firstElementChild;
    const stopObserving = observeResize(
      content ? [viewport, content] : viewport,
      updateTabScrollState,
    );
    viewport.addEventListener("scroll", updateTabScrollState, {
      passive: true,
    });
    updateTabScrollState();

    return () => {
      stopObserving();
      viewport.removeEventListener("scroll", updateTabScrollState);
    };
  }, [updateTabScrollState]);

  useEffect(() => {
    const viewport = tabScrollViewport(tabListRef.current);
    if (!viewport) return;

    const handleWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      let delta =
        Math.abs(event.deltaX) > Math.abs(event.deltaY)
          ? event.deltaX
          : event.deltaY;
      if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) delta *= 16;
      if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE)
        delta *= viewport.clientWidth;
      if (delta === 0) return;

      const previousScrollLeft = viewport.scrollLeft;
      viewport.scrollLeft += delta;
      if (viewport.scrollLeft === previousScrollLeft) return;
      event.preventDefault();
      updateTabScrollState();
    };

    viewport.addEventListener("wheel", handleWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", handleWheel);
  }, [updateTabScrollState]);

  return (
    <PreviewPanelShell
      mode={props.mode}
      {...(props.maximized !== undefined ? { maximized: props.maximized } : {})}
      {...(props.open !== undefined ? { open: props.open } : {})}
      {...(props.widthStorageKey !== undefined
        ? { widthStorageKey: props.widthStorageKey }
        : {})}
      {...(props.defaultWidth !== undefined
        ? { defaultWidth: props.defaultWidth }
        : {})}
      {...(props.inlineSize ? { inlineSize: props.inlineSize } : {})}
    >
      <div
        className={cn(
          // The tabs start on the panel's one left inset (16px), with the toolbar's label and
          // the files' chevrons under them.
          "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1.5 pl-4",
          props.mode === "inline" && !props.layoutControls ? "pr-28" : "pr-3",
          props.mode === "inline" &&
            props.maximized &&
            COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
        )}
        data-right-panel-tabbar
      >
        <div
          ref={tabListRef}
          // As wide as its tabs and no wider, so "+" stands beside the last tab it adds to
          // (the strip took the whole row, and "+" was at its far end).
          className="min-w-0 flex-initial overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          data-right-panel-tab-list
        >
          <div className="flex h-full w-max min-w-full items-center gap-1">
            <SortableTabList
              surfaces={props.surfaces}
              onMove={props.onMoveSurface}
            >
              {props.surfaces.map((surface) => {
                return (
                  <RightPanelTab
                    key={surface.id}
                    surface={surface}
                    dragDisabled={!props.onMoveSurface}
                    active={surface.id === props.activeSurfaceId}
                    pending={props.pendingSurfaceIds.has(surface.id)}
                    title={surfaceTitle(surface, props.terminalLabelsById)}
                    theme={resolvedTheme}
                    onActivate={onActivateTab}
                    onClose={onCloseTab}
                    onAuxClick={onTabAuxClick}
                    onContextMenu={onTabContextMenu}
                  />
                );
              })}
            </SortableTabList>
          </div>
        </div>
        {/* Outside the scrolling strip, so the button stays in reach and its menu (drawn in
            place while closed) is no part of the tab list. */}
        {props.open !== false ? (
          <DropdownMenu
            presentation="adaptive"
            isMenuOpen={addSurfaceMenuOpen}
            onOpenChange={setAddSurfaceMenuOpen}
            placement="below"
            alignment="start"
            menuWidth={224}
            renderTrigger={(trigger) => (
              <IconButton
                {...trigger}
                ref={(element: HTMLButtonElement | null) => {
                  trigger.ref(element);
                  addSurfaceTriggerRef.current = element;
                }}
                label="Add panel surface"
                variant="ghost"
                size="sm"
                className="shrink-0"
                icon={<Plus className="size-3.5" />}
              />
            )}
            // Rows only while open: a closed menu stays in the page, and its words would be found
            // among the panel's own.
            items={
              addSurfaceMenuOpen
                ? [
                    ...addSurfaceActions.map((action) => {
                      const Icon = action.icon;
                      return {
                        id: action.label,
                        icon: <Icon className="size-4" />,
                        label: action.label,
                        endContent: <Kbd keys={action.shortcut} />,
                        onClick: action.onClick,
                      };
                    }),
                    // agents: the thread's closed pages, under the app's own surfaces.
                    ...(props.extraSurfaceActions ?? []).map((action) => ({
                      id: action.id,
                      icon: action.icon("size-4"),
                      label: action.label,
                      onClick: action.onClick,
                    })),
                  ]
                : []
            }
          />
        ) : null}
        {tabScrollState.hasOverflow ? (
          <div
            className="flex shrink-0 items-center gap-0.5"
            role="group"
            aria-label="Scroll panel tabs"
          >
            <IconButton
              label="Scroll tabs left"
              tooltip="Scroll tabs left"
              variant="ghost"
              size="sm"
              isDisabled={!tabScrollState.canScrollLeft}
              onClick={() => scrollTabs(-1)}
              icon={<ChevronLeft className="size-4" />}
            />
            <IconButton
              label="Scroll tabs right"
              tooltip="Scroll tabs right"
              variant="ghost"
              size="sm"
              isDisabled={!tabScrollState.canScrollRight}
              onClick={() => scrollTabs(1)}
              icon={<ChevronRight className="size-4" />}
            />
          </div>
        ) : null}
        {props.layoutControls}
      </div>
      <div
        className="flex min-h-0 flex-1 flex-col"
        data-right-panel-surface-content
      >
        {props.activeSurfaceId === null ? (
          <RightPanelEmptyState
            onAddTerminal={props.onAddTerminal}
            onAddDiff={props.onAddDiff}
            onAddFiles={props.onAddFiles}
            onAddPullRequests={props.onAddPullRequests}
            terminalAvailable={props.terminalAvailable}
            diffAvailable={props.diffAvailable}
            filesAvailable={props.filesAvailable}
            pullRequestsAvailable={props.pullRequestsAvailable}
            extraActions={props.extraSurfaceActions ?? []} // agents: see RightPanelTabsProps
          />
        ) : (
          props.children
        )}
      </div>
    </PreviewPanelShell>
  );
}
