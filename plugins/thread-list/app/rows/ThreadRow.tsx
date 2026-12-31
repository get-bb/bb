import {
  memo,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEventHandler,
  type PointerEventHandler,
  type ReactNode,
} from "react";
import { useComposedRefs } from "@radix-ui/react-compose-refs";
import { useAtomValue } from "jotai";
import { Icon } from "@/components/ui/icon";
import { useIsCompactViewport } from "@/components/ui/hooks/use-compact-viewport";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS,
  COARSE_POINTER_ROW_ACTION_SIZE_CLASS,
  COARSE_POINTER_ROW_HEIGHT_CLASS,
} from "@/components/ui/coarse-pointer-sizing";
import { cn } from "@/lib/utils";
import { LIST_HOVER_TRANSITION } from "@/components/ui/motion";
import {
  resolveThreadStatus,
  THREAD_ACTION_GROUPS,
  type ThreadActionsContextMenuProps,
  type ThreadActionsInlineItem,
  type ThreadActionsTriggerProps,
  type ProvidersState,
  type ThreadStatus,
} from "@get-bb/plugin/ui";
import { Ui, ThreadsView, Threads } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import type { SidebarThread } from "../model/sidebar-thread.js";
import { useThreadsHaveDraft } from "../list/sidebarDraftPresence.js";
import { NO_HIDDEN_THREADS } from "../list/groupRollups.js";
import { useSidebarProjectName } from "../model/use-sidebar-data.js";
import {
  sidebarShowArchivedAtom,
  sidebarShowProviderIconsAtom,
  sidebarShowRowMetadataAtom,
  threadRowActionsAtom,
} from "../preferences/atoms.js";
import { ShortcutPill } from "@/components/ui/shortcut-pill";
import { SidebarStickyTier } from "../ui/sidebar.js";
import {
  SIDEBAR_HOVER_ACTIONS_CLASS,
  SIDEBAR_HOVER_ACTIONS_FADE_CLASS,
  SIDEBAR_HOVER_ACTIONS_INSET_CLASS,
  SIDEBAR_HOVER_ACTIONS_ROW_CLASS,
} from "@/components/ui/sidebar-hover-actions";
import type { ConsumeDragClickSuppression } from "@/components/ui/use-drag-click-suppression";
import { SidebarChildToggleChevron } from "./SidebarChildToggleChevron.js";
import { useSidebarRename } from "./SidebarInlineRename.js";
import { SidebarRowControls } from "./SidebarRowControls.js";
import {
  SIDEBAR_CONTROL_BUTTON_CLASS,
  SIDEBAR_ROW_BASE_CLASS,
  SIDEBAR_ROW_GLYPH_SLOT_CLASS,
  SIDEBAR_ROW_ACCENT_STATE_CLASS,
  SIDEBAR_ROW_INTERACTIVE_STATE_CLASS,
  SIDEBAR_ROW_OPEN_IN_SPLIT_STATE_CLASS,
  SIDEBAR_ROW_SELECTED_STATE_CLASS,
  SIDEBAR_STATUS_GLYPH_BOX_CLASS,
  getSidebarThreadGroupLineLeft,
  getSidebarThreadRowPaddingLeft,
} from "@/components/ui/sidebar-row-classes";
import type {
  SidebarNestTargetState,
  SidebarReorderPlacement,
  ThreadRowNestDrop,
} from "./sidebarThreadRowDroppable.js";
import type { SidebarSortableDragBindings } from "@/components/ui/sortable-motion";
import { SidebarThreadDragChip } from "../dnd/sidebarThreadDragChip.js";
import { SplitPaneMiniMap } from "@/components/ui/split-pane-mini-map";
import { ThreadRowQuickActions } from "./ThreadRowQuickActions.js";
import {
  useIsSelectionHidingActiveRow,
  useIsThreadSelected,
  useMultiSelectionContaining,
  useThreadSelectionStore,
} from "../selection/threadSelection.js";
import { useThreadSelectionMenu } from "../selection/useThreadSelectionMenu.js";
import { useOpenThreadInSplit } from "./threadRowNavigation.js";
import { Button } from "@/components/ui/button";
import { COARSE_POINTER_ICON_SIZE_CLASS } from "@/components/ui/coarse-pointer-sizing";
import {
  useCustomizeThreadRowActions,
  useThreadRowActionsCustomizing,
} from "../list/customizeRowActionsContext.js";
import {
  ThreadRowActionsEditor,
  focusFirstRowActionSlot,
} from "../list/ThreadRowActionsCustomize.js";

const SIDEBAR_TITLE_DOUBLE_CLICK_MS = 400;

export const SidebarProvidersContext = createContext<
  ProvidersState["providers"]
>([]);

let lastSidebarTitleClick: { at: number; threadId: string } | null = null;

function consumeSidebarTitleDoubleClick(threadId: string): boolean {
  const now = Date.now();
  const previous = lastSidebarTitleClick;
  lastSidebarTitleClick = { at: now, threadId };
  return (
    previous !== null &&
    previous.threadId === threadId &&
    now - previous.at < SIDEBAR_TITLE_DOUBLE_CLICK_MS
  );
}

export function resetSidebarTitleDoubleClickForTest(): void {
  lastSidebarTitleClick = null;
}

interface ThreadRowBaseOptions {
  depth: number;
  isCompact: boolean;
  consumeClickSuppression?: ConsumeDragClickSuppression;
  dragBindings?: SidebarSortableDragBindings;
  nestDrop?: ThreadRowNestDrop;
}

export type ThreadRowOptions =
  | (ThreadRowBaseOptions & {
      kind: "default";
    })
  | (ThreadRowBaseOptions & {
      kind: "parent";
      isCollapsed: boolean;
      childCount: number;
      hiddenThreads: readonly SidebarThread[];
      stickyLevel?: number;
      onToggleCollapsed: (threadId: string) => void;
    });

interface ThreadRowProps {
  thread: SidebarThread;
  crossProjectId: string | null;
  isActive: boolean;
  onProjectSelect?: () => void;
  options: ThreadRowOptions;
}

type ThreadRowClickCaptureHandler = MouseEventHandler<HTMLDivElement>;

interface ThreadRowContainerArgs {
  children: ReactNode;
  className: string;
  containerRef: (element: HTMLDivElement | null) => void;
  dragBindings?: SidebarSortableDragBindings;
  nestTargetState: SidebarNestTargetState | null;
  reorderPlacement: SidebarReorderPlacement | null;
  selected: boolean;
  onClick?: MouseEventHandler<HTMLDivElement>;
  onClickCapture?: ThreadRowClickCaptureHandler;
  onSplitDragPointerDown?: PointerEventHandler<HTMLElement>;
  stickyLevel?: number;
  style: CSSProperties;
}

const NEST_TARGET_STATE_CLASS: Record<SidebarNestTargetState, string> = {
  valid:
    "bg-sidebar-accent text-sidebar-accent-foreground ring-1 ring-inset ring-sidebar-ring",
  blocked: "ring-1 ring-inset ring-destructive/60",
  unchanged: "ring-1 ring-inset ring-sidebar-border",
};

export const REORDER_PLACEMENT_CLASS: Record<SidebarReorderPlacement, string> =
  {
    before:
      "before:pointer-events-none before:absolute before:inset-x-1 before:-top-px before:h-0.5 before:rounded-full before:bg-sidebar-ring before:content-['']",
    after:
      "after:pointer-events-none after:absolute after:inset-x-1 after:-bottom-px after:h-0.5 after:rounded-full after:bg-sidebar-ring after:content-['']",
  };

const QUICK_ACTION_LIMITS =
  "@max-[13rem]/thread-row:[--bb-row-action-limit:2] @max-[11rem]/thread-row:[--bb-row-action-limit:1] @max-[9rem]/thread-row:[--bb-row-action-limit:0]";
const QUICK_ACTION_VISIBILITY =
  "@max-[13rem]/thread-row:[&_[data-thread-action]:nth-child(n+3)]:hidden @max-[11rem]/thread-row:[&_[data-thread-action]:nth-child(n+2)]:hidden @max-[9rem]/thread-row:[&_[data-thread-action]]:hidden";

function getHoverActionsInsetStyle(actionCount: number): CSSProperties {
  return {
    "--bb-sidebar-hover-actions-inset": `calc(var(--spacing) * 7.5 * min(${actionCount}, var(--bb-row-action-limit, 3)))`,
  } as CSSProperties;
}

function getThreadRowStyle(depth: number): CSSProperties {
  return {
    paddingLeft: getSidebarThreadRowPaddingLeft(depth),
  };
}

function renderThreadRowContainer({
  children,
  className,
  containerRef,
  dragBindings,
  nestTargetState,
  onClick,
  onClickCapture,
  onSplitDragPointerDown,
  reorderPlacement,
  selected,
  stickyLevel,
  style,
}: ThreadRowContainerArgs) {
  const containerProps = {
    "data-sidebar-rename-row": "",
    className,
    style,
    "data-sidebar-nest-target": nestTargetState ?? undefined,
    "data-sidebar-reorder-placement": reorderPlacement ?? undefined,
    "data-sidebar-thread-selected": selected ? "" : undefined,
    ...dragBindings?.attributes,
    ...(dragBindings?.listeners ?? {}),
    onClick,
    onClickCapture,
    onPointerDown: onSplitDragPointerDown,
  };
  if (stickyLevel !== undefined) {
    return (
      <SidebarStickyTier
        ref={containerRef}
        tier="parent"
        level={stickyLevel}
        {...containerProps}
      >
        {children}
      </SidebarStickyTier>
    );
  }

  return (
    <div ref={containerRef} {...containerProps}>
      {children}
    </div>
  );
}

function ThreadTrailingIndicator({
  status,
  hideIdleDraftLabel,
}: {
  status: ThreadStatus;
  hideIdleDraftLabel: boolean;
}) {
  if (status.indicator === "none" && status.rowStatus === null) {
    return null;
  }

  return (
    <span
      data-sidebar-thread-trailing-indicator=""
      className={cn(
        SIDEBAR_ROW_GLYPH_SLOT_CLASS,
        SIDEBAR_STATUS_GLYPH_BOX_CLASS,
      )}
    >
      <ThreadsView.ThreadStatusGlyph
        indicator={status.indicator}
        rowStatus={status.rowStatus}
        hideIdleDraftLabel={hideIdleDraftLabel}
      />
    </span>
  );
}

const ARCHIVED_ROW_ACTION_KEYS = ["bb--core/archive"];
const CUSTOMIZE_ROW_ACTIONS_KEY = "thread-list/customizeRowActions";

function renderThreadActionsTrigger(props: ThreadActionsTriggerProps) {
  return (
    <Button
      {...props}
      type="button"
      variant="ghost"
      size="icon"
      className={cn(
        props.className,
        "rounded-md p-0",
        "data-[state=open]:bg-state-active data-[state=open]:text-foreground",
        SIDEBAR_CONTROL_BUTTON_CLASS,
      )}
      aria-label="Thread actions"
      data-thread-actions-trigger=""
      onClick={(event) => {
        props.onClick?.(event);
        event.stopPropagation();
      }}
    >
      <Icon name="MoreHorizontal" className={COARSE_POINTER_ICON_SIZE_CLASS} />
    </Button>
  );
}

function ThreadRowProviderIcon({
  threadId,
  provider,
  model,
  onSelect,
}: {
  provider: ProvidersState["providers"][number];
  threadId: string;
  model: SidebarThread["model"];
  onSelect: () => void;
}) {
  const label = Ui.useProviderLabel({
    providerKind: "agent",
    provider,
    model,
  });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-sidebar-thread-provider={provider.id}
          role="img"
          aria-label={label}
          className="pointer-events-auto relative z-[31] flex size-4 shrink-0 items-center justify-center mr-2 text-muted-foreground"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onSelect();
          }}
        >
          <Ui.ProviderIcon
            threadId={threadId}
            providerKind="agent"
            provider={provider}
            model={model}
            className="size-3.5"
          />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

function ThreadRowComponent({
  thread,
  crossProjectId,
  isActive,
  onProjectSelect,
  options,
}: ThreadRowProps) {
  const [isDropdownActionsOpen, setIsDropdownActionsOpen] = useState(false);
  const [isContextActionsOpen, setIsContextActionsOpen] = useState(false);
  const threads = useService(Threads);
  const openThreadInSplit = useOpenThreadInSplit();
  const selectionStore = useThreadSelectionStore();
  const isSelected = useIsThreadSelected(thread.id);
  const selectionHidesActive = useIsSelectionHidingActiveRow(isActive);
  const multiSelection = useMultiSelectionContaining(thread.id);
  const selectionMenu = useThreadSelectionMenu(multiSelection);
  const showProviderIcons = useAtomValue(sidebarShowProviderIconsAtom);
  const showRowMetadata = useAtomValue(sidebarShowRowMetadataAtom);
  const providers = useContext(SidebarProvidersContext);
  const provider = showProviderIcons
    ? providers.find((candidate) => candidate.id === thread.providerId)
    : undefined;
  const shortcut = ThreadsView.useShortcut(thread.id);
  const pluginThreadRowStatus = ThreadsView.useRowStatus(thread.id);
  const { hasUnsubmittedDraft: hasComposerDraft } = ThreadsView.useDraft(
    thread.id,
  );
  const showActive = isSelected || (isActive && !selectionHidesActive);
  const inArchiveView = useAtomValue(sidebarShowArchivedAtom);
  const showArchiveIcon = thread.archivedAt !== null && !inArchiveView;
  const labelTitle = thread.displayTitle;
  const crossProjectName = useSidebarProjectName(crossProjectId);
  const crossProjectLabel =
    crossProjectId === null
      ? null
      : crossProjectName
        ? `In project ${crossProjectName}`
        : "In another project";
  const handleRename = useCallback(
    async (nextTitle: string) => {
      await threads.update(thread.id, { title: nextTitle });
    },
    [thread.id, threads],
  );
  const rename = useSidebarRename({
    kind: "thread",
    id: thread.id,
    name: labelTitle,
    label: "Thread name",
    onSave: handleRename,
  });
  const { editor, isEditing, startEditing, startEditingFromDoubleClick } =
    rename;
  const finishCustomizingActions = useThreadRowActionsCustomizing(thread.id);
  const isCustomizingActions = finishCustomizingActions !== null;
  const startTitleEditing = useCallback(
    (event: { preventDefault: () => void; stopPropagation: () => void }) => {
      event.preventDefault();
      event.stopPropagation();
      startEditingFromDoubleClick();
    },
    [startEditingFromDoubleClick],
  );
  const split = ThreadsView.useSplitDrag(
    thread.id,
    multiSelection === null ? undefined : { dragThreadIds: multiSelection },
  );
  const miniMap = split.layout?.panes ?? null;
  const isOpenInSplit = miniMap !== null;
  const onSplitDragPointerDown = split.splitProps.onPointerDown;
  const splitAvailable = split.isAvailable;
  const openInSplit = useCallback(() => {
    openThreadInSplit(thread.id);
  }, [openThreadInSplit, thread.id]);
  const rowActionKeys = useAtomValue(threadRowActionsAtom);
  const quickActions = ThreadsView.useActions(thread, {
    keys: thread.archivedAt !== null ? ARCHIVED_ROW_ACTION_KEYS : rowActionKeys,
    requestRename: () => {
      startEditing();
    },
  });
  const customizeRowActions = useCustomizeThreadRowActions();
  const isCompactViewport = useIsCompactViewport();
  const pendingMenuCustomize = useRef<(() => void) | null>(null);
  const inlineMenuActions: ThreadActionsInlineItem[] =
    customizeRowActions === null
      ? []
      : [
          {
            key: CUSTOMIZE_ROW_ACTIONS_KEY,
            group: THREAD_ACTION_GROUPS.settings,
            action: {
              label: "Customize actions",
              icon: "FilterHorizontal",
              run: () => {
                const begin = () => customizeRowActions(thread.id);
                if (isCompactViewport) begin();
                else pendingMenuCustomize.current = begin;
              },
            },
          },
        ];
  const requestRenameFromMenu = () => {
    rename.startEditingFromMenu();
  };
  const parentOptions = options.kind === "parent" ? options : null;
  const stickyLevel = inArchiveView ? undefined : parentOptions?.stickyLevel;
  const isParentRow = parentOptions !== null;
  const isParentCollapsed = parentOptions?.isCollapsed ?? false;
  const childCount = parentOptions?.childCount ?? 0;
  const hasChildren = childCount > 0;
  const hasHiddenChildren = isParentRow && isParentCollapsed && hasChildren;
  const hiddenThreads =
    hasHiddenChildren && parentOptions
      ? parentOptions.hiddenThreads
      : NO_HIDDEN_THREADS;
  const hiddenChildrenHaveDraft = useThreadsHaveDraft(hiddenThreads);
  const trailingStatus = resolveThreadStatus({
    thread,
    hiddenThreads,
    hasUnsubmittedDraft: hasComposerDraft || hiddenChildrenHaveDraft,
    rowStatus: pluginThreadRowStatus,
  });
  const splitIndicatorLabel = trailingStatus.label
    ? `${labelTitle} — open in split; ${trailingStatus.label}`
    : `${labelTitle} — open in split`;
  const linkLabel = hasComposerDraft
    ? `Open ${labelTitle} (unsubmitted draft)`
    : `Open ${labelTitle}`;
  const rowDragBindings =
    isEditing || isCustomizingActions ? undefined : options.dragBindings;
  const nestTargetState = options.nestDrop?.state ?? null;
  const reorderPlacement = options.nestDrop?.reorderPlacement ?? null;
  const containerRef = useComposedRefs<HTMLDivElement>(
    rowDragBindings?.setActivatorNodeRef,
    options.nestDrop?.setNodeRef,
  );
  const isActionsOpen = isDropdownActionsOpen || isContextActionsOpen;
  const rowClassName = cn(
    SIDEBAR_HOVER_ACTIONS_ROW_CLASS,
    "group/thread-row cursor-pointer",
    thread.archivedAt === null &&
      quickActions.length > 0 &&
      "@container/thread-row",
    SIDEBAR_ROW_BASE_CLASS,
    LIST_HOVER_TRANSITION,
    stickyLevel === undefined && "relative",
    options.isCompact
      ? COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS
      : COARSE_POINTER_ROW_HEIGHT_CLASS,
    showRowMetadata &&
      "has-[[data-thread-row-metadata][data-has-items]]:h-auto has-[[data-thread-row-metadata][data-has-items]]:min-h-[var(--bb-sidebar-row-height)] max-md:pointer-coarse:has-[[data-thread-row-metadata][data-has-items]]:min-h-[var(--bb-sidebar-row-height-coarse)]",
    showActive
      ? SIDEBAR_ROW_SELECTED_STATE_CLASS
      : SIDEBAR_ROW_INTERACTIVE_STATE_CLASS,
    !showActive && isOpenInSplit && SIDEBAR_ROW_OPEN_IN_SPLIT_STATE_CLASS,
    !showActive && SIDEBAR_ROW_ACCENT_STATE_CLASS,
    rowDragBindings && !rowDragBindings.disabled && "select-none",
    !isActionsOpen && "data-[sidebar-touch-armed=true]:!bg-transparent",
    nestTargetState && NEST_TARGET_STATE_CLASS[nestTargetState],
    reorderPlacement && REORDER_PLACEMENT_CLASS[reorderPlacement],
    isCustomizingActions && "@container/row-actions bg-sidebar-accent",
  );
  const rowStyle = getThreadRowStyle(options.depth);
  const parentGuideLeft =
    options.depth > 0 ? getSidebarThreadGroupLineLeft(options.depth - 1) : null;
  const handleRowClickCapture = useCallback<ThreadRowClickCaptureHandler>(
    (event) => {
      if (!options.consumeClickSuppression?.()) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    },
    [options],
  );

  const rowLinkRef = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (isCustomizingActions) {
      focusFirstRowActionSlot(
        rowLinkRef.current?.closest("[data-sidebar-rename-row]"),
      );
    }
  }, [isCustomizingActions]);
  const handleRowClick = useCallback<MouseEventHandler<HTMLDivElement>>(
    (event) => {
      if (event.target !== event.currentTarget) {
        if (!(event.target instanceof Element)) return;
        if (
          !event.target.closest(
            "[data-sidebar-thread-trailing], [data-thread-row-metadata]",
          )
        )
          return;
        if (event.target.closest("a, button")) return;
      }
      if (selectionStore.handleClick(thread.id, event, event.currentTarget)) {
        return;
      }
      rowLinkRef.current?.click();
    },
    [selectionStore, thread.id],
  );
  const handleActionsMenuCloseAutoFocus = (event: Event) => {
    const begin = pendingMenuCustomize.current;
    if (begin) {
      pendingMenuCustomize.current = null;
      event.preventDefault();
      begin();
      return;
    }
    rename.onCloseAutoFocus(event);
  };

  const rowContent = (
    <>
      {stickyLevel !== undefined && parentGuideLeft !== null ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-0.5 top-0 z-[1] w-px bg-border-hairline opacity-70"
          style={{ left: parentGuideLeft }}
        />
      ) : null}
      <span
        className={cn(
          "relative flex min-w-0 flex-1 items-center gap-1.5 self-stretch",
          isCustomizingActions && "@max-[14rem]/row-actions:hidden",
          showRowMetadata &&
            "has-[[data-thread-row-metadata][data-has-items]]:flex-wrap has-[[data-thread-row-metadata][data-has-items]]:content-center has-[[data-thread-row-metadata][data-has-items]]:gap-y-0 has-[[data-thread-row-metadata][data-has-items]]:py-1.25 has-[[data-thread-row-metadata][data-has-items]]:[&_.bb-thread-title]:leading-4",
          !isActionsOpen &&
            "group-data-[sidebar-touch-armed=true]/thread-row:hidden",
          thread.archivedAt === null && QUICK_ACTION_LIMITS,
          !shortcut &&
            !isEditing &&
            !isCustomizingActions &&
            (hasHiddenChildren
              ? "pr-(--bb-sidebar-hover-actions-inset) [@media(hover:none)]:pr-0"
              : SIDEBAR_HOVER_ACTIONS_INSET_CLASS),
        )}
        style={getHoverActionsInsetStyle(quickActions.length)}
      >
        <a
          ref={rowLinkRef}
          href={thread.href}
          draggable={false}
          data-sidebar-thread-shortcut-target=""
          data-sidebar-thread-id={thread.id}
          data-sidebar-rename-anchor=""
          onClick={(event) => {
            if (isEditing) {
              event.preventDefault();
              event.stopPropagation();
              return;
            }
            if (
              selectionStore.handleClick(thread.id, event, event.currentTarget)
            ) {
              event.preventDefault();
              event.stopPropagation();
              return;
            }
            if (splitAvailable && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              openInSplit();
              return;
            }
            if (
              event.detail > 0 &&
              consumeSidebarTitleDoubleClick(thread.id) &&
              startEditingFromDoubleClick()
            ) {
              event.preventDefault();
              event.stopPropagation();
              return;
            }
            onProjectSelect?.();
          }}
          onDoubleClick={isEditing ? undefined : startTitleEditing}
          aria-label={linkLabel}
          aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
          className="absolute inset-0 rounded-md outline-none"
        />
        <span
          className={
            showRowMetadata
              ? "flex min-w-0 basis-full items-center gap-1.5 self-stretch"
              : "contents"
          }
        >
          <span
            className={cn(
              "pointer-events-none relative flex min-w-0 items-center self-stretch",
              ((crossProjectLabel === null &&
                (!parentOptions || !hasChildren)) ||
                isEditing) &&
                "flex-1",
            )}
          >
            {showArchiveIcon ? (
              <Icon
                name="Archive"
                aria-label="Archived"
                className="mr-2 size-4 shrink-0 text-muted-foreground"
              />
            ) : provider ? (
              <ThreadRowProviderIcon
                threadId={thread.id}
                provider={provider}
                model={thread.model}
                onSelect={() => rowLinkRef.current?.click()}
              />
            ) : null}
            {isEditing ? (
              <span className="pointer-events-auto relative z-10 min-w-0 flex-1 overflow-visible">
                {editor}
              </span>
            ) : (
              <span
                className={cn(
                  "bb-thread-title",
                  showArchiveIcon && "text-muted-foreground",
                  crossProjectLabel !== null && "min-w-0 truncate",
                )}
                title={labelTitle}
                onDoubleClick={startTitleEditing}
              >
                <ThreadsView.ThreadTitle threadId={thread.id} />
              </span>
            )}
          </span>
          {crossProjectLabel !== null ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  data-sidebar-thread-cross-project=""
                  role="img"
                  aria-label={crossProjectLabel}
                  className="relative z-[31] flex size-5 shrink-0 items-center justify-center text-muted-foreground"
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    rowLinkRef.current?.click();
                  }}
                >
                  <Icon name="FolderExport" className="size-3.5" aria-hidden />
                </span>
              </TooltipTrigger>
              <TooltipContent side="top">{crossProjectLabel}</TooltipContent>
            </Tooltip>
          ) : null}
          {parentOptions && hasChildren ? (
            <SidebarChildToggleChevron
              disabled={isEditing}
              className={cn("-my-0.5", isEditing && "hidden")}
              isCollapsed={isParentCollapsed}
              expandLabel={`Expand ${labelTitle} threads`}
              collapseLabel={`Collapse ${labelTitle} threads`}
              onToggle={() => parentOptions.onToggleCollapsed(thread.id)}
              revealOnHover={!isParentCollapsed}
              collapseAtRest={!isParentCollapsed}
            />
          ) : null}
        </span>
        {!showRowMetadata || isEditing || isCustomizingActions ? null : (
          <span
            className={cn(
              "mt-px hidden min-w-0 basis-full has-[[data-thread-row-metadata][data-has-items]]:flex",
              provider !== undefined && "pl-6",
            )}
          >
            <ThreadsView.ThreadRowMetadata thread={thread} />
          </span>
        )}
      </span>
      {rowDragBindings && !rowDragBindings.disabled && !isActionsOpen ? (
        <SidebarThreadDragChip
          title={labelTitle}
          visualOnly
          className="hidden group-data-[sidebar-touch-armed=true]/thread-row:flex"
        />
      ) : null}
      <span
        data-sidebar-thread-trailing=""
        className={cn(
          "flex shrink-0 items-center gap-0.5",
          !isActionsOpen &&
            "group-data-[sidebar-touch-armed=true]/thread-row:hidden",
          (isEditing || isCustomizingActions) && "hidden",
        )}
      >
        {thread.archivedAt !== null ? (
          <span className="relative flex items-center [@media(hover:none)]:hidden">
            <div
              data-sidebar-hover-actions-open={
                isActionsOpen ? "true" : undefined
              }
              className={cn(
                SIDEBAR_HOVER_ACTIONS_CLASS,
                "absolute right-full z-10 [@media(hover:none)]:hidden",
              )}
            >
              <ThreadsView.ThreadActionsMenu
                thread={thread}
                trigger={renderThreadActionsTrigger}
                inline={inlineMenuActions}
                requestRename={requestRenameFromMenu}
                side="right"
                align="start"
                sideOffset={8}
                onOpenChange={setIsDropdownActionsOpen}
                onCloseAutoFocus={handleActionsMenuCloseAutoFocus}
              />
            </div>
            <span
              className="relative z-10 pointer-events-auto"
              onPointerDown={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <ThreadRowQuickActions
                entries={quickActions}
                className={SIDEBAR_CONTROL_BUTTON_CLASS}
              />
            </span>
          </span>
        ) : shortcut ? (
          <ShortcutPill shortcut={shortcut} />
        ) : (
          <span
            className={cn(
              "flex shrink-0 items-center justify-end [@media(hover:none)]:pointer-events-none",
              COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS,
            )}
          >
            <span
              className={cn(
                "relative shrink-0",
                COARSE_POINTER_ROW_ACTION_SIZE_CLASS,
              )}
            >
              <span
                data-sidebar-hover-actions-open={
                  isActionsOpen ? "true" : undefined
                }
                className={cn(
                  SIDEBAR_HOVER_ACTIONS_FADE_CLASS,
                  "absolute inset-0 flex items-center justify-center",
                )}
              >
                {miniMap ? (
                  <span
                    data-sidebar-thread-trailing-indicator=""
                    className={cn(
                      SIDEBAR_ROW_GLYPH_SLOT_CLASS,
                      SIDEBAR_STATUS_GLYPH_BOX_CLASS,
                    )}
                  >
                    <SplitPaneMiniMap
                      slots={miniMap}
                      label={splitIndicatorLabel}
                      isWorking={trailingStatus.isWorking}
                    />
                  </span>
                ) : (
                  <ThreadTrailingIndicator
                    status={trailingStatus}
                    hideIdleDraftLabel={
                      !hasHiddenChildren && trailingStatus.indicator === "draft"
                    }
                  />
                )}
              </span>
              <div
                data-sidebar-hover-actions-open={
                  isActionsOpen ? "true" : undefined
                }
                className={cn(
                  SIDEBAR_HOVER_ACTIONS_CLASS,
                  "absolute inset-y-0 right-0 z-10 flex items-center justify-end [@media(hover:none)]:hidden",
                  QUICK_ACTION_VISIBILITY,
                  isEditing && "invisible pointer-events-none",
                )}
              >
                <SidebarRowControls
                  primaryAction={
                    <ThreadRowQuickActions
                      entries={quickActions}
                      className={SIDEBAR_CONTROL_BUTTON_CLASS}
                      onMenuOpenChange={setIsDropdownActionsOpen}
                    />
                  }
                >
                  <ThreadsView.ThreadActionsMenu
                    thread={thread}
                    trigger={renderThreadActionsTrigger}
                    inline={inlineMenuActions}
                    requestRename={requestRenameFromMenu}
                    side="right"
                    align="start"
                    sideOffset={8}
                    onOpenChange={setIsDropdownActionsOpen}
                    onCloseAutoFocus={handleActionsMenuCloseAutoFocus}
                  />
                </SidebarRowControls>
              </div>
            </span>
          </span>
        )}
      </span>
      {finishCustomizingActions ? (
        <ThreadRowActionsEditor onDone={finishCustomizingActions} />
      ) : null}
    </>
  );

  const row = renderThreadRowContainer({
    children: rowContent,
    className: rowClassName,
    containerRef,
    dragBindings: rowDragBindings,
    nestTargetState,
    reorderPlacement,
    selected: isSelected,
    onClick: isEditing ? undefined : handleRowClick,
    onClickCapture:
      !isEditing && options.consumeClickSuppression
        ? handleRowClickCapture
        : undefined,
    onSplitDragPointerDown: isEditing ? undefined : onSplitDragPointerDown,
    stickyLevel,
    style: rowStyle,
  });

  const bulkMenuProps: Pick<
    ThreadActionsContextMenuProps,
    "bulkThreads" | "onEscapeKeyDown"
  > =
    selectionMenu === null
      ? {}
      : {
          bulkThreads: selectionMenu.selection,
          onEscapeKeyDown: selectionMenu.onEscapeKeyDown,
        };

  return (
    <ThreadsView.ThreadActionsContextMenu
      thread={thread}
      inline={selectionMenu?.inline ?? inlineMenuActions}
      requestRename={requestRenameFromMenu}
      onOpenChange={setIsContextActionsOpen}
      onCloseAutoFocus={
        selectionMenu?.onCloseAutoFocus ?? handleActionsMenuCloseAutoFocus
      }
      disabled={isEditing}
      dragging={rowDragBindings?.isDragging ?? false}
      {...bulkMenuProps}
    >
      {row}
    </ThreadsView.ThreadActionsContextMenu>
  );
}

export const ThreadRow = memo(ThreadRowComponent);
