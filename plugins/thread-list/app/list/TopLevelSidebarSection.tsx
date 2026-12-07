import {
  useCallback,
  useRef,
  type CSSProperties,
  type KeyboardEventHandler,
  type MouseEvent,
  type MouseEventHandler,
  type PointerEventHandler,
  type ReactNode,
} from "react";
import { useComposedRefs } from "@radix-ui/react-compose-refs";
import { cn } from "@/lib/utils";
import { Icon } from "@/components/ui/icon";
import { LIST_HOVER_TRANSITION } from "@/components/ui/motion";
import { CHROME_SECTION_LABEL_CLASS } from "@/components/ui/chrome-style-tokens";
import {
  SidebarStickyGroup,
  SidebarStickyTier,
  useSidebarScrollArea,
} from "../ui/sidebar.js";
import {
  SIDEBAR_HOVER_ACTIONS_CLASS,
  SIDEBAR_HOVER_ACTIONS_FADE_CLASS,
  SIDEBAR_HOVER_ACTIONS_GAP_CLASS,
  SIDEBAR_HOVER_ACTIONS_MOBILE_ALWAYS_VALUE,
  SIDEBAR_HOVER_ACTIONS_ROW_CLASS,
} from "@/components/ui/sidebar-hover-actions";
import type { ConsumeDragClickSuppression } from "@/components/ui/use-drag-click-suppression";
import {
  SIDEBAR_STANDARD_ROW_PADDING_CLASS,
  SIDEBAR_CONTROL_STATE_CLASS,
  SIDEBAR_GROUP_TEXT_CLASS,
} from "@/components/ui/sidebar-row-classes";
import {
  SectionDropTargetOverlay,
  useSectionDropTargetState,
} from "../dnd/useSectionDropTargetState.js";
import type { SidebarSortableDragBindings } from "@/components/ui/sortable-motion";
import { experimental_ThreadStatusGlyph as ThreadStatusGlyph } from "@get-bb/plugin-sdk/app";
import type { SidebarThread } from "../model/sidebar-thread.js";
import {
  NO_HIDDEN_THREADS,
  useHiddenThreadsStatus,
  usePluginThreadRowStatusForThreads,
  useThreadGroupSplitIndicator,
} from "./groupRollups.js";
import { SplitPaneMiniMap } from "@/components/ui/split-pane-mini-map";
import { COARSE_POINTER_ROW_ACTION_SIZE_CLASS } from "@/components/ui/coarse-pointer-sizing";
import { isNonImeKey } from "@/lib/ime-keyboard";

function stopActionsClick(event: MouseEvent<HTMLSpanElement>) {
  event.stopPropagation();
}

interface TopLevelSidebarSectionCollapseControl {
  isCollapsed: boolean;
  onToggleCollapsed: () => void;
}

export interface TopLevelSidebarSectionProps {
  label: string;
  labelEditor?: ReactNode;
  onRename?: () => void;
  children: ReactNode;
  dropParentKey?: string;
  sectionId?: string;
  stickyHeader?: boolean;
  status?: ReactNode;
  actions?: ReactNode;
  actionsAlwaysVisible?: boolean;
  actionsMobileAlways?: boolean;
  actionsOpen?: boolean;
  collapseControl?: TopLevelSidebarSectionCollapseControl;
  collapsedThreads?: readonly SidebarThread[];
  dragBindings?: SidebarSortableDragBindings;
  sectionRef?: (element: HTMLDivElement | null) => void;
  sectionStyle?: CSSProperties;
  consumeClickSuppression?: ConsumeDragClickSuppression;
  isDropTargetActive?: boolean;
}

export function TopLevelSidebarSection({
  label,
  labelEditor,
  onRename,
  children,
  dropParentKey,
  sectionId,
  stickyHeader = true,
  status,
  actions,
  actionsAlwaysVisible = false,
  actionsMobileAlways = false,
  actionsOpen = false,
  collapseControl,
  collapsedThreads,
  dragBindings,
  sectionRef,
  sectionStyle,
  consumeClickSuppression,
  isDropTargetActive = false,
}: TopLevelSidebarSectionProps) {
  const scrollArea = useSidebarScrollArea();
  const headerRef = useRef<HTMLDivElement>(null);
  const composedHeaderRef = useComposedRefs<HTMLDivElement>(
    headerRef,
    dragBindings?.setActivatorNodeRef,
  );
  const threadDropState = useSectionDropTargetState(dropParentKey);
  const isCollapsed = collapseControl?.isCollapsed === true;
  const rollupThreads = collapsedThreads ?? NO_HIDDEN_THREADS;
  const collapsedSplitIndicator = useThreadGroupSplitIndicator(
    rollupThreads,
    isCollapsed,
  );
  const pluginStatus = usePluginThreadRowStatusForThreads(rollupThreads);
  const rollup = useHiddenThreadsStatus(
    isCollapsed ? rollupThreads : NO_HIDDEN_THREADS,
    pluginStatus,
  );
  const showCollapsedActivity =
    !status && isCollapsed && collapsedThreads !== undefined;
  const collapsedActivityIndicator = showCollapsedActivity ? (
    <span
      data-sidebar-collapsed-activity-edge=""
      data-sidebar-hover-actions-open={actionsOpen ? "true" : undefined}
      className={cn(
        "pointer-events-none absolute right-0 top-1/2 z-20 inline-flex -translate-y-1/2 items-center justify-center text-subtle-foreground max-md:static max-md:shrink-0 max-md:translate-y-0",
        COARSE_POINTER_ROW_ACTION_SIZE_CLASS,
        actions && SIDEBAR_HOVER_ACTIONS_FADE_CLASS,
      )}
    >
      {collapsedSplitIndicator.miniMap ? (
        <SplitPaneMiniMap
          slots={collapsedSplitIndicator.miniMap}
          label={`${label} — contains a thread open in split`}
          isWorking={rollup.isWorking}
        />
      ) : (
        <ThreadStatusGlyph
          indicator={rollup.indicator}
          rowStatus={rollup.rowStatus}
          unread={rollup.isUnread}
        />
      )}
    </span>
  ) : null;
  const handleClickCapture = useCallback<MouseEventHandler<HTMLDivElement>>(
    (event) => {
      if (labelEditor || !consumeClickSuppression?.()) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    },
    [consumeClickSuppression, labelEditor],
  );
  const handleCollapseControlClick = useCallback<
    MouseEventHandler<HTMLButtonElement>
  >(
    (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!isCollapsed && stickyHeader && scrollArea.kind === "sidebar") {
        const stickyOffset = headerRef.current?.offsetTop ?? 0;
        if (stickyOffset > 0) {
          scrollArea.element.scrollBy(0, -stickyOffset);
        }
      }
      collapseControl?.onToggleCollapsed();
    },
    [collapseControl, isCollapsed, scrollArea, stickyHeader],
  );
  const stopCollapseControlPointerDown = useCallback<
    PointerEventHandler<HTMLButtonElement>
  >((event) => {
    event.stopPropagation();
  }, []);
  const stopCollapseControlKeyDown = useCallback<
    KeyboardEventHandler<HTMLButtonElement>
  >((event) => {
    if (isNonImeKey(event, "Enter") || event.key === " ") {
      event.stopPropagation();
    }
  }, []);

  return (
    <SidebarStickyGroup
      ref={sectionRef}
      style={sectionStyle}
      data-sidebar-section-id={sectionId}
      data-sidebar-drop-target={threadDropState ?? undefined}
      data-sidebar-rename-row=""
      data-sidebar-sticky-header={stickyHeader ? undefined : "false"}
      className={cn(
        "group/sidebar-section relative min-w-0 rounded-md transition-colors",
        isDropTargetActive && "bg-sidebar-accent/60",
      )}
      onClickCapture={handleClickCapture}
    >
      {threadDropState ? (
        <SectionDropTargetOverlay state={threadDropState} />
      ) : null}
      <SidebarStickyTier
        ref={composedHeaderRef}
        tier="label"
        className={cn(
          SIDEBAR_HOVER_ACTIONS_ROW_CLASS,
          CHROME_SECTION_LABEL_CLASS,
          SIDEBAR_GROUP_TEXT_CLASS,
          SIDEBAR_STANDARD_ROW_PADDING_CLASS,
          "rounded-md pr-0 transition-colors",
          !stickyHeader && "relative top-auto",
          dragBindings && !dragBindings.disabled && "select-none",
        )}
        {...dragBindings?.attributes}
        {...(dragBindings?.listeners ?? {})}
      >
        <span className="relative z-10 flex min-w-0 flex-1 items-center gap-1 text-left">
          {labelEditor ?? (
            <span
              className="min-w-0 truncate"
              title={label}
              onDoubleClick={
                onRename
                  ? (event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onRename();
                    }
                  : undefined
              }
            >
              {label}
            </span>
          )}
          {collapseControl ? (
            <button
              type="button"
              disabled={Boolean(labelEditor)}
              data-sidebar-rename-anchor=""
              aria-expanded={!collapseControl.isCollapsed}
              data-sidebar-hover-actions-mobile={
                SIDEBAR_HOVER_ACTIONS_MOBILE_ALWAYS_VALUE
              }
              aria-label={
                collapseControl.isCollapsed
                  ? `Expand ${label} section`
                  : `Collapse ${label} section`
              }
              className={cn(
                !collapseControl.isCollapsed && SIDEBAR_HOVER_ACTIONS_CLASS,
                "relative z-20 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md outline-none ring-sidebar-ring focus-visible:ring-2",
                SIDEBAR_CONTROL_STATE_CLASS,
                LIST_HOVER_TRANSITION,
                labelEditor && "hidden",
              )}
              onClick={handleCollapseControlClick}
              onPointerDown={stopCollapseControlPointerDown}
              onKeyDown={stopCollapseControlKeyDown}
            >
              <Icon
                name="ChevronRight"
                className={cn(
                  "size-3 transition-transform duration-150",
                  !collapseControl.isCollapsed && "rotate-90",
                )}
                aria-hidden="true"
              />
            </button>
          ) : null}
        </span>
        {status || actions || collapsedActivityIndicator ? (
          <span
            data-sidebar-trailing-controls=""
            className={cn(
              "relative z-20 inline-flex h-7 shrink-0 items-center max-md:pointer-coarse:h-9",
              labelEditor && "hidden",
              SIDEBAR_HOVER_ACTIONS_GAP_CLASS,
            )}
            onClick={status || actions ? stopActionsClick : undefined}
          >
            {status}
            {collapsedActivityIndicator}
            {actions ? (
              <span
                data-sidebar-hover-actions-open={
                  actionsOpen ? "true" : undefined
                }
                data-sidebar-hover-actions-mobile={
                  actionsMobileAlways
                    ? SIDEBAR_HOVER_ACTIONS_MOBILE_ALWAYS_VALUE
                    : undefined
                }
                className={cn(
                  "inline-flex shrink-0 items-center",
                  SIDEBAR_HOVER_ACTIONS_GAP_CLASS,
                  !actionsAlwaysVisible && SIDEBAR_HOVER_ACTIONS_CLASS,
                  collapseControl?.isCollapsed && "[@media(hover:none)]:hidden",
                )}
              >
                {actions}
              </span>
            ) : null}
          </span>
        ) : null}
      </SidebarStickyTier>
      {collapseControl?.isCollapsed || children == null ? null : (
        <div className="mt-1">{children}</div>
      )}
    </SidebarStickyGroup>
  );
}
