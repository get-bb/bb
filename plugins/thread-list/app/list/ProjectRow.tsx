import {
  ThreadCreationPlacementScope,
  useThreadCreationPlacement,
} from "./ThreadCreationPlacement.js";
import {
  ThreadListVisibility,
  ThreadListMore,
  ThreadListVisibilityGroupScope,
  ThreadListVisibilityMenuItems,
  type ThreadListVisibilityGroup,
} from "./ThreadListVisibility.js";
import {
  SidebarHeaderControls,
  SidebarSectionMenuItems,
} from "./SidebarHeaderControls.js";
import {
  SidebarRowControls,
  SidebarControlButton,
} from "../rows/SidebarRowControls.js";
import {
  SIDEBAR_CONTROL_BUTTON_CLASS,
  SIDEBAR_CONTROL_PAIR_SIZE_CLASS,
  SIDEBAR_GROUP_TEXT_CLASS,
} from "@/components/ui/sidebar-row-classes";
import {
  Fragment,
  memo,
  useCallback,
  useMemo,
  useState,
  type CSSProperties,
  type MouseEventHandler,
  type ReactNode,
} from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { DndContext, DragOverlay, useDroppable } from "@dnd-kit/core";
import { useComposedRefs } from "@radix-ui/react-compose-refs";
import {
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { createPortal } from "react-dom";
import type { SidebarThread } from "../model/sidebar-thread.js";
import { toast } from "sonner";
import {
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_resolveThreadStatus,
  experimental_useArchiveEnvironmentThreads,
  useBbNavigate,
  useEnvironmentProviders,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import { NO_HIDDEN_THREADS, useHiddenThreadsStatus } from "./groupRollups.js";
import {
  findEnvironmentDisplayProvider,
  getEnvironmentLabelIconName,
  resolveEnvironmentDisplayName,
  UNNAMED_ENVIRONMENT_LABEL,
} from "../ui/environment-workspace-display.js";
import type { SidebarProject } from "../model/use-sidebar-data.js";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@/components/ui/confirm-delete-dialog";
import { getMutationErrorMessage } from "../ui/mutation-errors.js";
import {
  useSidebarRename,
  useSidebarRenameState,
} from "../rows/SidebarInlineRename.js";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { ThreadListEmptyState } from "@/components/ui/thread-list-empty-state";
import {
  SidebarMenuSkeleton,
  SidebarStickyGroup,
  SidebarStickyTier,
} from "../ui/sidebar.js";
import {
  ProjectActionsContextMenu,
  ProjectActionsMenuItems,
} from "./ProjectActionsMenu.js";
import {
  COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS,
  COARSE_POINTER_GLYPH_BOX_CLASS,
  COARSE_POINTER_ICON_SIZE_CLASS,
  COARSE_POINTER_ROW_ACTION_SIZE_CLASS,
  COARSE_POINTER_ROW_HEIGHT_CLASS,
} from "@/components/ui/coarse-pointer-sizing";
import {
  SIDEBAR_HOVER_ACTIONS_CLASS,
  SIDEBAR_HOVER_ACTIONS_FADE_CLASS,
  SIDEBAR_HOVER_ACTIONS_MOBILE_ALWAYS_VALUE,
  SIDEBAR_HOVER_ACTIONS_ROW_CLASS,
} from "@/components/ui/sidebar-hover-actions";
import type {
  CollapsibleSidebarSectionId,
  SidebarSectionId,
} from "../model/sidebar-section-id.js";
import { cn } from "@/lib/utils";
import {
  REORDER_PLACEMENT_CLASS,
  ThreadRow,
  type ThreadRowOptions,
} from "../rows/ThreadRow.js";
import {
  buildSectionThreadList,
  buildProjectThreadGroups,
  CHRONOLOGICAL_CONTAINER_ID,
  collectProjectThreadItemNavigationEntries,
  countProjectThreadItemRows,
  getProjectThreadItemDescendants,
  getSidebarDndItemId,
  isSidebarProjectThread,
  projectThreadItemContainsThread,
  selectedThreadIdWithin,
  type EnvironmentThreadGroup,
  type ProjectThreadItem,
  type ProjectThreadItemRowCountContext,
  type ProjectThreadNode,
  type SidebarSectionDefinition,
  type SidebarSectionGroup,
  type ThreadComparator,
} from "../model/project-thread-groups.js";
import { buildSidebarEntitySectionId } from "../model/sidebar-section-order.js";
import { SidebarWindowedItems } from "./SidebarWindowedItems.js";
import { SidebarSectionRow } from "./SidebarSectionRow.js";
import { TopLevelSidebarSection } from "./TopLevelSidebarSection.js";
import {
  sidebarCollapsedThreadSectionsAtom,
  sidebarGroupThreadLimitAtom,
  sidebarGroupThreadsByEnvironmentAtom,
} from "../preferences/atoms.js";
import {
  SIDEBAR_ROW_BASE_CLASS,
  getSidebarThreadGroupLineLeft,
  getSidebarThreadRowPaddingLeft,
} from "@/components/ui/sidebar-row-classes";
import {
  resolveSectionDropTargetState,
  SectionDropTargetOverlay,
} from "../dnd/useSectionDropTargetState.js";
import {
  useSidebarSortable,
  type SidebarSortableDragBindings,
} from "@/components/ui/sortable-motion";
import type { ConsumeDragClickSuppression } from "@/components/ui/use-drag-click-suppression";
import type { NeighborReorderRequest } from "../model/neighbor-reorder.js";
import { SidebarChildToggleChevron } from "../rows/SidebarChildToggleChevron.js";
import { SidebarSectionOrderList } from "./SidebarSectionOrderList.js";
import {
  useSectionThreadDnd,
  type SectionThreadDndState,
} from "../dnd/useSectionThreadDnd.js";
import {
  getSidebarThreadRowDroppableId,
  type ThreadRowNestDrop,
} from "../rows/sidebarThreadRowDroppable.js";
import { getSidebarItemKey } from "../rows/sidebarItemKeys.js";
import { useNestDropPreview } from "../dnd/useNestDropPreview.js";
import { useChronologicalSectionThreadDnd } from "../dnd/SectionThreadDndContext.js";
import {
  renderBuiltInSidebarSection,
  type BuiltInSidebarSectionOptions,
  type BuiltInSidebarSectionOptionsById,
} from "./BuiltInSidebarSection.js";
import { SectionThreadDndProvider } from "../dnd/SectionThreadDndContext.js";
import {
  useSidebarThreadDragOverlayModifiers,
  SidebarThreadDragChip,
} from "../dnd/sidebarThreadDragChip.js";
import { useSortableItemIds } from "../dnd/useStableItemIds.js";

const SIDEBAR_STICKY_PARENT_DEPTH_CAP = 4;

export type ProjectThreadListState =
  | {
      status: "loading";
    }
  | {
      status: "ready";
      threads: SidebarThread[];
    }
  | {
      status: "unavailable";
    };

export interface ProjectRowProps {
  project: SidebarProject;
  threadListState: ProjectThreadListState;
  rootItems?: readonly ProjectThreadItem[];
  selectedThreadId?: string;
  isActive: boolean;
  isCollapsed: boolean;
  compareThreads: ThreadComparator;
  collapsedThreadIds: Set<string>;
  collapsedEnvironmentIds: Set<string>;
  onProjectSelect?: () => void;
  onCreateProjectThread?: (projectId: string, split: boolean) => void;
  onToggleProjectCollapsed: (projectId: string) => void;
  onToggleThreadCollapsed: (threadId: string) => void;
  onToggleEnvironmentCollapsed: (environmentId: string) => void;
  consumeProjectClickSuppression?: ConsumeDragClickSuppression;
  projectDragBindings?: SidebarSortableDragBindings;
  projectRowRef?: (element: HTMLDivElement | null) => void;
  projectRowStyle?: CSSProperties;
}

interface ProjectThreadTreeProps {
  projectId?: string;
  dndParentKey?: string;
  rootItems?: readonly ProjectThreadItem[];
  threadListState: ProjectThreadListState;
  compareThreads: ThreadComparator;
  selectedThreadId?: string;
  collapsedThreadIds: Set<string>;
  collapsedEnvironmentIds: Set<string>;
  onProjectSelect?: () => void;
  onToggleThreadCollapsed: (threadId: string) => void;
  onToggleEnvironmentCollapsed: (environmentId: string) => void;
}

interface SectionThreadTreeProps {
  threadListState: ProjectThreadListState;
  compareThreads: ThreadComparator;
  sections?: readonly SidebarSectionDefinition[];
  selectedThreadId?: string;
  collapsedThreadIds: Set<string>;
  collapsedEnvironmentIds: Set<string>;
  onProjectSelect?: () => void;
  onCreateThreadInSection?: (sectionId: string, split: boolean) => void;
  onRemoveSection?: (section: SidebarSectionDefinition) => void;
  onToggleThreadCollapsed: (threadId: string) => void;
  onToggleEnvironmentCollapsed: (environmentId: string) => void;
}

interface ChronologicalBuiltInSidebarSections {
  collapsedSectionIds: ReadonlySet<CollapsibleSidebarSectionId>;
  onToggleCollapsed: (id: CollapsibleSidebarSectionId) => void;
  pinned: BuiltInSidebarSectionOptions;
  threads: Omit<BuiltInSidebarSectionOptions, "content">;
}

interface ChronologicalSectionThreadSectionsProps extends SectionThreadTreeProps {
  builtInSections: ChronologicalBuiltInSidebarSections;
  onCreateThread?: (split: boolean) => void;
  topLevelSectionOrder: readonly SidebarSectionId[];
  fullSectionOrder: readonly SidebarSectionId[];
  onTopLevelSectionOrderChange: (order: SidebarSectionId[]) => void;
  pinnedReorderPending: boolean;
  pinnedRootItems?: readonly ProjectThreadItem[];
  pinnedRootNodes?: readonly ProjectThreadNode[];
  pinnedThreads: readonly SidebarThread[];
  onReorderPinnedThread: (
    request: NeighborReorderRequest,
    callbacks: { onSettled: () => void },
  ) => void;
}

type ProjectThreadListClickCaptureHandler = MouseEventHandler<HTMLDivElement>;

const EMPTY_PROJECT_THREADS: SidebarThread[] = [];
const EMPTY_PINNED_ROOT_NODES: readonly ProjectThreadNode[] = [];
const EMPTY_THREAD_SECTIONS: readonly SidebarSectionDefinition[] = [];
const PROJECT_THREAD_TREE_EMPTY_STATE_CLASS = "py-0.5 px-2";

interface ProjectThreadTreeGroupProps {
  children: ReactNode;
  onClickCapture?: ProjectThreadListClickCaptureHandler;
}

interface ThreadTreeNodeRowProps {
  projectId: string;
  node: ProjectThreadNode;
  depthOffset: number;
  isEnvGrouped: boolean;
  selectedThreadId?: string;
  collapsedThreadIds: Set<string>;
  collapsedEnvironmentIds: Set<string>;
  onProjectSelect?: () => void;
  onToggleThreadCollapsed: (threadId: string) => void;
  onToggleEnvironmentCollapsed: (environmentId: string) => void;
  consumeClickSuppression?: ConsumeDragClickSuppression;
  dragBindings?: SidebarSortableDragBindings;
  sectionDnd?: SectionThreadDndState | null;
  sortableRef?: (element: HTMLDivElement | null) => void;
  sortableStyle?: CSSProperties;
}

interface ThreadTreeItemRowProps {
  isEnvGrouped?: boolean;
  projectId: string | null;
  item: ProjectThreadItem;
  depthOffset: number;
  selectedThreadId?: string;
  collapsedThreadIds: Set<string>;
  collapsedEnvironmentIds: Set<string>;
  onProjectSelect?: () => void;
  onCreateThreadInSection?: (sectionId: string, split: boolean) => void;
  onRemoveSection?: (section: SidebarSectionDefinition) => void;
  onToggleThreadCollapsed: (threadId: string) => void;
  onToggleEnvironmentCollapsed: (environmentId: string) => void;
  consumeClickSuppression?: ConsumeDragClickSuppression;
  dragBindings?: SidebarSortableDragBindings;
  isDropTargetActive?: boolean;
  sectionDnd?: SectionThreadDndState;
  sortableRef?: (element: HTMLDivElement | null) => void;
  sortableStyle?: CSSProperties;
}

interface SectionTreeItemRowProps {
  section: SidebarSectionGroup;
  depthOffset: number;
  selectedThreadId?: string;
  collapsedThreadIds: Set<string>;
  collapsedEnvironmentIds: Set<string>;
  onProjectSelect?: () => void;
  onCreateThreadInSection?: (sectionId: string, split: boolean) => void;
  onRemoveSection?: (section: SidebarSectionDefinition) => void;
  onToggleThreadCollapsed: (threadId: string) => void;
  onToggleEnvironmentCollapsed: (environmentId: string) => void;
  consumeClickSuppression?: ConsumeDragClickSuppression;
  dragBindings?: SidebarSortableDragBindings;
  isDropTargetActive?: boolean;
  sectionDnd?: SectionThreadDndState;
  sortableRef?: (element: HTMLDivElement | null) => void;
  sortableStyle?: CSSProperties;
}

function getItemProjectId(item: ProjectThreadItem): string | null {
  switch (item.kind) {
    case "thread":
      return item.node.thread.projectId;
    case "environment":
      return item.group.nodes[0].thread.projectId;
    case "section": {
      const [firstItem] = item.group.items;
      return firstItem === undefined ? null : getItemProjectId(firstItem);
    }
  }
}

interface EnvironmentThreadGroupRowProps {
  sectionDnd?: SectionThreadDndState;
  dragBindings?: SidebarSortableDragBindings;
  sortableRef?: (element: HTMLDivElement | null) => void;
  sortableStyle?: CSSProperties;
  projectId: string;
  environmentThreadGroup: EnvironmentThreadGroup;
  depthOffset: number;
  selectedThreadId?: string;
  isCollapsed: boolean;
  collapsedThreadIds: Set<string>;
  collapsedEnvironmentIds: Set<string>;
  onProjectSelect?: () => void;
  onToggleThreadCollapsed: (threadId: string) => void;
  onToggleEnvironmentCollapsed: (environmentId: string) => void;
}

interface ThreadTreeGroupLineProps {
  parentRowDepth: number;
}

interface ThreadTreeLineContinuationProps {
  parentRowDepth: number;
}

interface GetThreadNodeStickyLevelArgs {
  depthOffset: number;
  node: ProjectThreadNode;
}

interface EnvironmentThreadGroupHeaderProps {
  dragBindings?: SidebarSortableDragBindings;
  environmentId: string;
  environmentProviderId: string | null;
  representativeThread: SidebarThread;
  rowDepth: number;
  stickyLevel?: number;
  parentLineDepth?: number;
  hiddenThreads: readonly SidebarThread[];
  isCollapsed: boolean;
  archiveThreadsPending: boolean;
  onArchiveThreads: () => void;
  onCreateNewThread: (split: boolean) => void;
  onToggleCollapsed: (environmentId: string) => void;
}

interface EnvironmentThreadGroupHeaderActionsProps {
  archiveThreadsPending: boolean;
  onArchiveThreads: () => void;
  onCreateNewThread: (split: boolean) => void;
  onRenameEnvironment: () => void;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
}

interface UseArchiveEnvironmentThreadGroupActionArgs {
  environmentId: string;
}

interface UseArchiveEnvironmentThreadGroupActionResult {
  archiveThreadsPending: boolean;
  onArchiveThreads: () => void;
}

function getThreadRowDepth({
  depthOffset,
  nodeDepth,
}: GetThreadRowDepthArgs): number {
  return nodeDepth + depthOffset;
}

function getThreadRowOptions({
  hiddenThreads,
  childCount,
  consumeClickSuppression,
  dragBindings,
  depthOffset,
  isCollapsed,
  isEnvGrouped,
  isParent,
  nestDrop,
  nodeDepth,
  onToggleThreadCollapsed,
  stickyLevel,
}: GetThreadRowOptionsArgs): ThreadRowOptions {
  const depth = getThreadRowDepth({ depthOffset, nodeDepth });
  const baseOptions = {
    depth,
    isCompact: nodeDepth > 0 || isEnvGrouped,
    ...(consumeClickSuppression ? { consumeClickSuppression } : {}),
    ...(dragBindings ? { dragBindings } : {}),
    ...(nestDrop ? { nestDrop } : {}),
  };

  if (!isParent) {
    return {
      ...baseOptions,
      kind: "default",
    };
  }

  return {
    ...baseOptions,
    kind: "parent",
    isCollapsed,
    childCount,
    hiddenThreads,
    ...(stickyLevel !== undefined ? { stickyLevel } : {}),
    onToggleCollapsed: onToggleThreadCollapsed,
  };
}

interface GetThreadRowOptionsArgs {
  hiddenThreads: readonly SidebarThread[];
  childCount: number;
  consumeClickSuppression?: ConsumeDragClickSuppression;
  dragBindings?: SidebarSortableDragBindings;
  isCollapsed: boolean;
  isEnvGrouped: boolean;
  isParent: boolean;
  depthOffset: number;
  nestDrop?: ThreadRowNestDrop;
  nodeDepth: number;
  onToggleThreadCollapsed: (threadId: string) => void;
  stickyLevel?: number;
}

interface GetThreadRowDepthArgs {
  depthOffset: number;
  nodeDepth: number;
}

function getThreadNodeStickyLevel({
  depthOffset,
  node,
}: GetThreadNodeStickyLevelArgs): number | undefined {
  const level = node.depth + depthOffset;
  return level < SIDEBAR_STICKY_PARENT_DEPTH_CAP ? level : undefined;
}

function ThreadTreeGroupLine({ parentRowDepth }: ThreadTreeGroupLineProps) {
  return (
    <span
      className="pointer-events-none absolute bottom-0 top-0 z-30 w-px bg-border-hairline opacity-70"
      style={{ left: getSidebarThreadGroupLineLeft(parentRowDepth) }}
      aria-hidden="true"
    />
  );
}

function ThreadTreeLineContinuation({
  parentRowDepth,
}: ThreadTreeLineContinuationProps) {
  return (
    <span
      className="pointer-events-none absolute -bottom-0.5 top-0 z-[1] w-px bg-border-hairline opacity-70"
      style={{ left: getSidebarThreadGroupLineLeft(parentRowDepth) }}
      aria-hidden="true"
    />
  );
}

function ProjectThreadTreeGroup({
  children,
  onClickCapture,
}: ProjectThreadTreeGroupProps) {
  return (
    <div
      data-sidebar-sticky-section=""
      className="relative space-y-0.5"
      onClickCapture={onClickCapture}
    >
      {children}
    </div>
  );
}

function SectionDndSortableList({
  children,
  sectionDnd,
  parentKey,
}: {
  children: ReactNode;
  sectionDnd?: SectionThreadDndState | null;
  parentKey: string;
}) {
  const itemIds = sectionDnd?.itemIdsByParentKey.get(parentKey);
  const items = useMemo(() => [...(itemIds ?? [])], [itemIds]);
  if (!sectionDnd) {
    return <>{children}</>;
  }

  return (
    <SortableContext items={items} strategy={verticalListSortingStrategy}>
      {children}
    </SortableContext>
  );
}

function SectionDndDroppableParent({
  children,
  sectionDnd,
  parentKey,
}: {
  children: ReactNode;
  sectionDnd?: SectionThreadDndState | null;
  parentKey: string;
}) {
  const { setNodeRef } = useDroppable({
    id: parentKey,
    disabled: !sectionDnd,
  });

  return <div ref={setNodeRef}>{children}</div>;
}

const SectionDndItemRow = memo(function SectionDndItemRow({
  sectionDnd,
  ...props
}: ThreadTreeItemRowProps) {
  if (!sectionDnd) {
    return <ThreadTreeItemRow sectionDnd={sectionDnd} {...props} />;
  }

  if (props.item.kind === "section") {
    return <DroppableSectionItemRow {...props} sectionDnd={sectionDnd} />;
  }

  return <DraggableSectionThreadItemRow {...props} sectionDnd={sectionDnd} />;
});

const DraggableSectionThreadItemRow = memo(
  function DraggableSectionThreadItemRow({
    sectionDnd,
    ...props
  }: ThreadTreeItemRowProps & { sectionDnd: SectionThreadDndState }) {
    const itemId = getSidebarDndItemId(props.item);
    const { dragBindings, setNodeRef, style } = useSidebarSortable({
      id: itemId,
      disabled: false,
      displace: false,
    });
    const isActive =
      sectionDnd.activeItemId === itemId ||
      (sectionDnd.draggedThreadIds?.has(itemId) ?? false);

    return (
      <ThreadTreeItemRow
        {...props}
        consumeClickSuppression={sectionDnd.consumeClickSuppression}
        dragBindings={dragBindings}
        sectionDnd={sectionDnd}
        sortableRef={setNodeRef}
        sortableStyle={
          isActive ? { ...style, opacity: 0.35, pointerEvents: "none" } : style
        }
      />
    );
  },
);

const DroppableSectionItemRow = memo(function DroppableSectionItemRow({
  sectionDnd,
  ...props
}: ThreadTreeItemRowProps & { sectionDnd: SectionThreadDndState }) {
  const itemId = getSidebarDndItemId(props.item);
  const isTopLevelSection = props.depthOffset === 0;
  const topLevelSectionId =
    props.item.kind === "section"
      ? buildSidebarEntitySectionId("section", props.item.group.id)
      : itemId;
  const sortable = useSidebarSortable({
    id: topLevelSectionId,
    disabled: !isTopLevelSection,
  });
  const droppable = useDroppable({ id: itemId, disabled: isTopLevelSection });

  return (
    <ThreadTreeItemRow
      {...props}
      consumeClickSuppression={sectionDnd.consumeClickSuppression}
      dragBindings={isTopLevelSection ? sortable.dragBindings : undefined}
      isDropTargetActive={
        isTopLevelSection && sectionDnd.activeThread === null
          ? sortable.isOver
          : false
      }
      sectionDnd={sectionDnd}
      sortableRef={
        isTopLevelSection ? sortable.setNodeRef : droppable.setNodeRef
      }
      sortableStyle={isTopLevelSection ? sortable.style : undefined}
    />
  );
});

function useArchiveEnvironmentThreadGroupAction({
  environmentId,
}: UseArchiveEnvironmentThreadGroupActionArgs): UseArchiveEnvironmentThreadGroupActionResult {
  const archiveEnvironmentThreads = experimental_useArchiveEnvironmentThreads();
  const [archiveThreadsPending, setArchiveThreadsPending] = useState(false);
  const onArchiveThreads = useCallback(() => {
    setArchiveThreadsPending(true);
    void archiveEnvironmentThreads(environmentId)
      .catch(() => {})
      .finally(() => setArchiveThreadsPending(false));
  }, [archiveEnvironmentThreads, environmentId]);

  return { archiveThreadsPending, onArchiveThreads };
}

function EnvironmentThreadGroupHeaderActions({
  archiveThreadsPending,
  onArchiveThreads,
  onCreateNewThread,
  onRenameEnvironment,
  onOpenChange,
  onCloseAutoFocus,
}: EnvironmentThreadGroupHeaderActionsProps) {
  return (
    <SidebarRowControls
      primaryAction={
        <SidebarControlButton
          label="New thread in environment"
          icon="MessageSquarePlus"
          onClick={(event) => onCreateNewThread(event.metaKey || event.ctrlKey)}
        />
      }
    >
      <DropdownMenu onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Environment actions"
            data-sidebar-rename-anchor=""
            className={SIDEBAR_CONTROL_BUTTON_CLASS}
          >
            <Icon
              name="MoreHorizontal"
              className={COARSE_POINTER_ICON_SIZE_CLASS}
            />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="right"
          align="start"
          sideOffset={8}
          mobileTitle="Environment actions"
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <DropdownMenuItem
            onSelect={() => {
              onRenameEnvironment();
            }}
          >
            <Icon name="Edit" aria-hidden="true" />
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={archiveThreadsPending}
            onSelect={(event) => {
              if (archiveThreadsPending) {
                event.preventDefault();
                return;
              }
              onArchiveThreads();
            }}
          >
            <Icon name="Archive" aria-hidden="true" />
            Archive
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarRowControls>
  );
}

function EnvironmentThreadGroupHeader({
  dragBindings,
  environmentId,
  environmentProviderId,
  representativeThread,
  rowDepth,
  stickyLevel,
  parentLineDepth,
  hiddenThreads,
  isCollapsed,
  archiveThreadsPending,
  onArchiveThreads,
  onCreateNewThread,
  onToggleCollapsed,
}: EnvironmentThreadGroupHeaderProps) {
  const [isActionsOpen, setIsActionsOpen] = useState(false);
  const environmentProviders = useEnvironmentProviders();
  const providerLookup = findEnvironmentDisplayProvider(
    environmentProviders.status === "ready"
      ? environmentProviders.providers
      : undefined,
    environmentProviderId,
  );
  const displayName =
    resolveEnvironmentDisplayName(
      {
        name: representativeThread.environment?.name ?? null,
        branchName: representativeThread.environment?.branchName ?? null,
        path: representativeThread.environment?.path ?? null,
        environmentProviderId,
      },
      providerLookup,
    ) ?? UNNAMED_ENVIRONMENT_LABEL;
  const sdk = useSdk();
  const updateEnvironment = useCallback(
    (name: string | null) => sdk.environments.update({ environmentId, name }),
    [environmentId, sdk],
  );
  const rename = useSidebarRename({
    kind: "environment",
    id: environmentId,
    ownerKey: `environment:${environmentId}:${representativeThread.id}`,
    name: representativeThread.environment?.name ?? "",
    label: "Environment name",
    placeholder:
      resolveEnvironmentDisplayName(
        {
          name: null,
          branchName: representativeThread.environment?.branchName ?? null,
          path: representativeThread.environment?.path ?? null,
          environmentProviderId,
        },
        providerLookup,
      ) ?? UNNAMED_ENVIRONMENT_LABEL,
    maxLength: 80,
    onSave: (name) => updateEnvironment(name),
    onClear:
      representativeThread.environment?.name != null
        ? () => updateEnvironment(null)
        : undefined,
  });
  const iconName = getEnvironmentLabelIconName(providerLookup);
  const rollup = useHiddenThreadsStatus(
    isCollapsed ? hiddenThreads : NO_HIDDEN_THREADS,
    null,
  );
  const showRollupGlyph = isCollapsed && rollup.indicator !== "none";
  const className = cn(
    SIDEBAR_HOVER_ACTIONS_ROW_CLASS,
    stickyLevel === undefined && "relative",
    SIDEBAR_ROW_BASE_CLASS,
    COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS,
  );
  const style = {
    paddingLeft: getSidebarThreadRowPaddingLeft(rowDepth),
  };
  const content = (
    <>
      {parentLineDepth === undefined ? null : (
        <ThreadTreeLineContinuation parentRowDepth={parentLineDepth} />
      )}
      <span
        className={cn(
          "pointer-events-none relative z-10 inline-flex shrink-0 items-center justify-center",
          SIDEBAR_GROUP_TEXT_CLASS,
          COARSE_POINTER_GLYPH_BOX_CLASS,
        )}
        aria-hidden="true"
      >
        <Icon
          name={iconName}
          className={COARSE_POINTER_ICON_SIZE_CLASS}
          aria-hidden="true"
        />
      </span>
      <span
        className={cn(
          "relative z-10 flex min-w-0 flex-1 items-center gap-1.5 text-left",
          SIDEBAR_GROUP_TEXT_CLASS,
        )}
      >
        {rename.editor ?? (
          <span
            className="min-w-0 truncate"
            onDoubleClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              rename.startEditingFromDoubleClick();
            }}
          >
            {displayName}
          </span>
        )}
        <SidebarChildToggleChevron
          disabled={rename.isEditing}
          className={rename.isEditing ? "hidden" : undefined}
          isCollapsed={isCollapsed}
          expandLabel={`Expand ${displayName} threads`}
          collapseLabel={`Collapse ${displayName} threads`}
          onToggle={() => onToggleCollapsed(environmentId)}
          revealOnHover={!isCollapsed}
        />
      </span>
      <span
        className={cn(
          "relative z-10 inline-flex shrink-0 items-center",
          rename.isEditing && "hidden",
        )}
      >
        {showRollupGlyph ? (
          <span
            data-sidebar-hover-actions-open={isActionsOpen ? "true" : undefined}
            className={cn(
              SIDEBAR_HOVER_ACTIONS_FADE_CLASS,
              COARSE_POINTER_ROW_ACTION_SIZE_CLASS,
              "pointer-events-none absolute right-0 flex items-center justify-center text-subtle-foreground [@media(hover:none)]:static [@media(hover:none)]:shrink-0",
            )}
          >
            <ThreadStatusGlyph indicator={rollup.indicator} />
          </span>
        ) : null}
        <div
          data-sidebar-hover-actions-open={isActionsOpen ? "true" : undefined}
          data-sidebar-hover-actions-mobile={
            SIDEBAR_HOVER_ACTIONS_MOBILE_ALWAYS_VALUE
          }
          className={cn(
            SIDEBAR_HOVER_ACTIONS_CLASS,
            SIDEBAR_CONTROL_PAIR_SIZE_CLASS,
            "relative flex items-center justify-end",
            rename.isEditing && "hidden",
            isCollapsed && "[@media(hover:none)]:hidden",
          )}
        >
          <EnvironmentThreadGroupHeaderActions
            archiveThreadsPending={archiveThreadsPending}
            onArchiveThreads={onArchiveThreads}
            onCreateNewThread={onCreateNewThread}
            onRenameEnvironment={rename.startEditingFromMenu}
            onCloseAutoFocus={rename.onCloseAutoFocus}
            onOpenChange={setIsActionsOpen}
          />
        </div>
      </span>
    </>
  );

  if (stickyLevel !== undefined) {
    return (
      <SidebarStickyTier
        {...dragBindings?.attributes}
        {...dragBindings?.listeners}
        ref={dragBindings?.setActivatorNodeRef}
        tier="parent"
        data-sidebar-rename-row=""
        level={stickyLevel}
        className={className}
        style={style}
      >
        {content}
      </SidebarStickyTier>
    );
  }

  return (
    <div
      {...dragBindings?.attributes}
      {...dragBindings?.listeners}
      ref={dragBindings?.setActivatorNodeRef}
      data-sidebar-rename-row=""
      className={className}
      style={style}
    >
      {content}
    </div>
  );
}

const EnvironmentThreadGroupRow = memo(function EnvironmentThreadGroupRow({
  sectionDnd,
  dragBindings,
  sortableRef,
  sortableStyle,
  projectId,
  environmentThreadGroup,
  depthOffset,
  selectedThreadId,
  isCollapsed,
  onProjectSelect,
  collapsedThreadIds,
  collapsedEnvironmentIds,
  onToggleThreadCollapsed,
  onToggleEnvironmentCollapsed,
}: EnvironmentThreadGroupRowProps) {
  const { environmentId, environmentProviderId, nodes, stats } =
    environmentThreadGroup;
  const representativeNode = nodes[0];
  const representativeThread = representativeNode.thread;
  const nodeDepth = representativeNode.depth;
  const rowDepth = getThreadRowDepth({
    depthOffset,
    nodeDepth,
  });
  const parentLineDepth =
    nodeDepth > 0
      ? getThreadRowDepth({
          depthOffset,
          nodeDepth: nodeDepth - 1,
        })
      : undefined;
  const navigate = useBbNavigate();
  const sectionWhenUnpinned = nodes.every(
    (node) => node.thread.sectionId === representativeThread.sectionId,
  )
    ? representativeThread.sectionId
    : null;
  const { sectionId, pinned } = useThreadCreationPlacement(sectionWhenUnpinned);
  const { archiveThreadsPending, onArchiveThreads } =
    useArchiveEnvironmentThreadGroupAction({ environmentId });
  const handleCreateNewThread = useCallback(
    (split: boolean) => {
      onProjectSelect?.();
      navigate.toCompose({
        projectId,
        environmentId,
        placement: { sectionId, pinned },
        focusPrompt: true,
        ...(split ? { split: true } : {}),
      });
    },
    [environmentId, navigate, onProjectSelect, projectId, sectionId, pinned],
  );
  const nodeItems = useMemo<ProjectThreadItem[]>(
    () => nodes.map((node) => ({ kind: "thread", node })),
    [nodes],
  );
  const { itemKeys, estimateRows, getNavigationEntries, alwaysMountedKeys } =
    useWindowedThreadItems({
      items: nodeItems,
      collapsedThreadIds,
      collapsedEnvironmentIds,
      selectedThreadId,
    });

  return (
    <>
      <SidebarStickyGroup
        ref={sortableRef}
        style={sortableStyle}
        className="space-y-0.5"
      >
        <EnvironmentThreadGroupHeader
          dragBindings={dragBindings}
          environmentId={environmentId}
          environmentProviderId={environmentProviderId}
          representativeThread={representativeThread}
          rowDepth={rowDepth}
          stickyLevel={getThreadNodeStickyLevel({
            depthOffset,
            node: representativeNode,
          })}
          parentLineDepth={parentLineDepth}
          hiddenThreads={stats.hiddenThreads}
          isCollapsed={isCollapsed}
          archiveThreadsPending={archiveThreadsPending}
          onArchiveThreads={onArchiveThreads}
          onCreateNewThread={handleCreateNewThread}
          onToggleCollapsed={onToggleEnvironmentCollapsed}
        />
        {!isCollapsed ? (
          <div className="relative space-y-px">
            <ThreadTreeGroupLine parentRowDepth={rowDepth} />
            <SidebarWindowedItems
              itemKeys={itemKeys}
              estimateRows={estimateRows}
              getNavigationEntries={getNavigationEntries}
              alwaysMountedKeys={alwaysMountedKeys}
              renderItem={(index) => {
                const node = nodes[index];
                if (!node) {
                  return null;
                }
                return (
                  <SectionDndItemRow
                    key={node.thread.id}
                    projectId={projectId}
                    item={nodeItems[index]}
                    sectionDnd={sectionDnd}
                    depthOffset={depthOffset + 1}
                    isEnvGrouped
                    selectedThreadId={selectedThreadIdWithin(
                      nodeItems[index],
                      selectedThreadId,
                    )}
                    collapsedThreadIds={collapsedThreadIds}
                    collapsedEnvironmentIds={collapsedEnvironmentIds}
                    onProjectSelect={onProjectSelect}
                    onToggleThreadCollapsed={onToggleThreadCollapsed}
                    onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
                  />
                );
              }}
            />
          </div>
        ) : null}
      </SidebarStickyGroup>
    </>
  );
});

interface PinnedEnvironmentThreadGroupRowProps {
  group: EnvironmentThreadGroup;
  selectedThreadId?: string;
  collapsedThreadIds: Set<string>;
  collapsedEnvironmentIds: Set<string>;
  onProjectSelect?: () => void;
  onToggleThreadCollapsed: (threadId: string) => void;
  onToggleEnvironmentCollapsed: (environmentId: string) => void;
}

export const PinnedEnvironmentThreadGroupRow = memo(
  function PinnedEnvironmentThreadGroupRow({
    group,
    selectedThreadId,
    collapsedThreadIds,
    collapsedEnvironmentIds,
    onProjectSelect,
    onToggleThreadCollapsed,
    onToggleEnvironmentCollapsed,
  }: PinnedEnvironmentThreadGroupRowProps) {
    const sectionDnd = useChronologicalSectionThreadDnd();
    const itemId = getSidebarDndItemId({ kind: "environment", group });
    const { dragBindings, setNodeRef, style } = useSidebarSortable({
      id: itemId,
      disabled: sectionDnd === null,
      displace: false,
    });
    return (
      <EnvironmentThreadGroupRow
        projectId={group.nodes[0].thread.projectId}
        environmentThreadGroup={group}
        sectionDnd={sectionDnd ?? undefined}
        dragBindings={dragBindings}
        sortableRef={setNodeRef}
        sortableStyle={
          sectionDnd?.activeItemId === itemId
            ? { ...style, opacity: 0.35, pointerEvents: "none" }
            : style
        }
        depthOffset={0}
        selectedThreadId={selectedThreadId}
        isCollapsed={collapsedEnvironmentIds.has(group.environmentId)}
        collapsedThreadIds={collapsedThreadIds}
        collapsedEnvironmentIds={collapsedEnvironmentIds}
        onProjectSelect={onProjectSelect}
        onToggleThreadCollapsed={onToggleThreadCollapsed}
        onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
      />
    );
  },
);

const ThreadTreeItemRow = memo(function ThreadTreeItemRow({
  isEnvGrouped = false,
  projectId,
  item,
  depthOffset,
  selectedThreadId,
  collapsedThreadIds,
  collapsedEnvironmentIds,
  onProjectSelect,
  onCreateThreadInSection,
  onRemoveSection,
  onToggleThreadCollapsed,
  onToggleEnvironmentCollapsed,
  consumeClickSuppression,
  dragBindings,
  isDropTargetActive,
  sectionDnd,
  sortableRef,
  sortableStyle,
}: ThreadTreeItemRowProps) {
  if (item.kind === "section") {
    return (
      <SectionTreeItemRow
        section={item.group}
        depthOffset={depthOffset}
        selectedThreadId={selectedThreadId}
        collapsedThreadIds={collapsedThreadIds}
        collapsedEnvironmentIds={collapsedEnvironmentIds}
        onProjectSelect={onProjectSelect}
        onCreateThreadInSection={onCreateThreadInSection}
        onRemoveSection={onRemoveSection}
        onToggleThreadCollapsed={onToggleThreadCollapsed}
        onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
        consumeClickSuppression={consumeClickSuppression}
        dragBindings={dragBindings}
        isDropTargetActive={isDropTargetActive}
        sectionDnd={sectionDnd}
        sortableRef={sortableRef}
        sortableStyle={sortableStyle}
      />
    );
  }

  if (item.kind === "thread") {
    return (
      <ThreadTreeNodeRow
        projectId={projectId ?? item.node.thread.projectId}
        node={item.node}
        depthOffset={depthOffset}
        isEnvGrouped={isEnvGrouped}
        selectedThreadId={selectedThreadId}
        collapsedThreadIds={collapsedThreadIds}
        collapsedEnvironmentIds={collapsedEnvironmentIds}
        onProjectSelect={onProjectSelect}
        onToggleThreadCollapsed={onToggleThreadCollapsed}
        onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
        consumeClickSuppression={consumeClickSuppression}
        dragBindings={dragBindings}
        sectionDnd={sectionDnd}
        sortableRef={sortableRef}
        sortableStyle={sortableStyle}
      />
    );
  }

  return (
    <EnvironmentThreadGroupRow
      projectId={projectId ?? item.group.nodes[0].thread.projectId}
      environmentThreadGroup={item.group}
      sectionDnd={sectionDnd}
      dragBindings={dragBindings}
      sortableRef={sortableRef}
      sortableStyle={sortableStyle}
      depthOffset={depthOffset}
      selectedThreadId={selectedThreadId}
      isCollapsed={collapsedEnvironmentIds.has(item.group.environmentId)}
      collapsedThreadIds={collapsedThreadIds}
      collapsedEnvironmentIds={collapsedEnvironmentIds}
      onProjectSelect={onProjectSelect}
      onToggleThreadCollapsed={onToggleThreadCollapsed}
      onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
    />
  );
});

function getNestDropPreviewRowStyle(depth: number): CSSProperties {
  const indent =
    getSidebarThreadRowPaddingLeft(depth) - getSidebarThreadRowPaddingLeft(0);
  return {
    paddingLeft: getSidebarThreadRowPaddingLeft(0),
    marginLeft: indent > 0 ? indent : undefined,
    width: indent > 0 ? `calc(100% - ${indent}px)` : undefined,
  };
}

export function NestDropPreviewRow({
  depth,
  thread,
}: {
  depth: number;
  thread: SidebarThread;
}) {
  return (
    <div
      aria-hidden="true"
      data-sidebar-nest-drop-preview="true"
      style={getNestDropPreviewRowStyle(depth)}
      className={cn(
        SIDEBAR_ROW_BASE_CLASS,
        COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS,
        "pointer-events-none overflow-hidden text-sidebar-foreground opacity-50",
      )}
    >
      <span className="min-w-0 flex-1 truncate">{thread.displayTitle}</span>
    </div>
  );
}

export function SectionThreadDragOverlayPortal({
  activeThread,
}: {
  activeThread: SidebarThread | null;
}) {
  const modifiers = useSidebarThreadDragOverlayModifiers();
  return createPortal(
    <DragOverlay
      className="cursor-grabbing"
      dropAnimation={null}
      modifiers={modifiers}
    >
      {activeThread ? <SectionThreadDragOverlay thread={activeThread} /> : null}
    </DragOverlay>,
    document.body,
  );
}

export function SectionThreadDragOverlay({
  thread,
}: {
  thread: SidebarThread;
}) {
  return <SidebarThreadDragChip title={thread.displayTitle} />;
}

const EMPTY_PROJECT_THREAD_ITEMS: readonly ProjectThreadItem[] = [];
const EMPTY_REVEALED_ITEM_KEYS: ReadonlySet<string> = new Set();
const THREAD_DISCLOSURE_CONTROL_CLASS = cn(
  "cursor-pointer rounded-sm pr-2 text-left text-sm font-normal text-subtle-foreground/70 outline-none transition-colors hover:text-subtle-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring",
  COARSE_POINTER_ROW_HEIGHT_CLASS,
);

function isAttentionProjectThreadItem(
  item: ProjectThreadItem,
  selectedThreadId: string | undefined,
): boolean {
  const threads = getProjectThreadItemDescendants([item]);
  if (
    threads.some(
      (thread) => thread.id === selectedThreadId || thread.status === "active",
    )
  ) {
    return true;
  }
  return (
    experimental_resolveThreadStatus({
      thread: null,
      hiddenThreads: threads,
      hasUnsubmittedDraft: false,
      rowStatus: null,
    }).indicator !== "none"
  );
}

function useProjectThreadDisclosure(
  allItems: readonly ProjectThreadItem[],
  selectedThreadId: string | undefined,
) {
  const groupThreadLimit = useAtomValue(sidebarGroupThreadLimitAtom);
  const [revealedState, setRevealedState] = useState<{
    limit: number | null;
    keys: ReadonlySet<string>;
  }>(() => ({ limit: groupThreadLimit, keys: EMPTY_REVEALED_ITEM_KEYS }));
  const revealedItemKeys =
    revealedState.limit === groupThreadLimit
      ? revealedState.keys
      : EMPTY_REVEALED_ITEM_KEYS;
  const [focusItemKey, setFocusItemKey] = useState<string>();
  const baseVisibleItemKeys = useMemo(() => {
    if (groupThreadLimit === null) {
      return null;
    }
    const keys = new Set<string>();
    allItems.forEach((item, index) => {
      if (
        index < groupThreadLimit ||
        isAttentionProjectThreadItem(item, selectedThreadId)
      ) {
        keys.add(getSidebarItemKey(item));
      }
    });
    return keys;
  }, [allItems, groupThreadLimit, selectedThreadId]);
  const items = useMemo(() => {
    if (baseVisibleItemKeys === null) {
      return allItems;
    }
    return allItems.filter((item) => {
      const key = getSidebarItemKey(item);
      return baseVisibleItemKeys.has(key) || revealedItemKeys.has(key);
    });
  }, [allItems, baseVisibleItemKeys, revealedItemKeys]);
  const visibleItemKeys = new Set(items.map(getSidebarItemKey));
  const hiddenItems =
    groupThreadLimit === null
      ? EMPTY_PROJECT_THREAD_ITEMS
      : allItems.filter(
          (item) => !visibleItemKeys.has(getSidebarItemKey(item)),
        );
  const hasMoreItems = hiddenItems.length > 0;
  const canShowLess =
    baseVisibleItemKeys !== null && items.length > baseVisibleItemKeys.size;
  const handleShowMore: MouseEventHandler<HTMLButtonElement> = (event) => {
    if (groupThreadLimit === null) return;
    const nextItems = hiddenItems.slice(0, groupThreadLimit);
    setRevealedState({
      limit: groupThreadLimit,
      keys: new Set([
        ...revealedItemKeys,
        ...visibleItemKeys,
        ...nextItems.map(getSidebarItemKey),
      ]),
    });
    setFocusItemKey(
      event.detail === 0 && nextItems[0]
        ? getSidebarItemKey(nextItems[0])
        : undefined,
    );
  };
  const handleShowLess: MouseEventHandler<HTMLButtonElement> = () => {
    setRevealedState({
      limit: groupThreadLimit,
      keys: EMPTY_REVEALED_ITEM_KEYS,
    });
    setFocusItemKey(undefined);
  };
  return {
    items,
    focusItemKey,
    hasMoreItems,
    canShowLess,
    handleShowMore,
    handleShowLess,
  };
}

function ThreadDisclosureControls({
  depth = 0,
  hasMoreItems,
  canShowLess,
  onShowMore,
  onShowLess,
}: {
  depth?: number;
  hasMoreItems: boolean;
  canShowLess: boolean;
  onShowMore: MouseEventHandler<HTMLButtonElement>;
  onShowLess: MouseEventHandler<HTMLButtonElement>;
}) {
  if (!hasMoreItems && !canShowLess) {
    return null;
  }
  return (
    <div
      className="flex items-center gap-2"
      style={{
        marginLeft: getSidebarThreadRowPaddingLeft(depth),
      }}
    >
      {hasMoreItems ? (
        <button
          type="button"
          onClick={onShowMore}
          className={THREAD_DISCLOSURE_CONTROL_CLASS}
        >
          Show more
        </button>
      ) : null}
      {canShowLess ? (
        <button
          type="button"
          onClick={onShowLess}
          className={THREAD_DISCLOSURE_CONTROL_CLASS}
        >
          Show less
        </button>
      ) : null}
    </div>
  );
}

interface SectionTreeItemChildrenProps {
  section: SidebarSectionGroup;
  depthOffset: number;
  headerDepth: number;
  selectedThreadId?: string;
  collapsedThreadIds: Set<string>;
  collapsedEnvironmentIds: Set<string>;
  onProjectSelect?: () => void;
  onCreateThreadInSection?: (sectionId: string, split: boolean) => void;
  onRemoveSection?: (section: SidebarSectionDefinition) => void;
  onToggleThreadCollapsed: (threadId: string) => void;
  onToggleEnvironmentCollapsed: (environmentId: string) => void;
  sectionDnd?: SectionThreadDndState;
}

function SectionTreeItemChildren({
  section,
  depthOffset,
  headerDepth,
  selectedThreadId,
  collapsedThreadIds,
  collapsedEnvironmentIds,
  onProjectSelect,
  onCreateThreadInSection,
  onRemoveSection,
  onToggleThreadCollapsed,
  onToggleEnvironmentCollapsed,
  sectionDnd,
}: SectionTreeItemChildrenProps) {
  const {
    items,
    focusItemKey,
    hasMoreItems,
    canShowLess,
    handleShowMore,
    handleShowLess,
  } = useProjectThreadDisclosure(section.items, selectedThreadId);
  const { itemKeys, estimateRows, getNavigationEntries, alwaysMountedKeys } =
    useWindowedThreadItems({
      items,
      collapsedThreadIds,
      collapsedEnvironmentIds,
      selectedThreadId,
    });
  const childDepthOffset = depthOffset === 0 ? 0 : depthOffset + 1;

  return (
    <div className="relative space-y-px">
      {depthOffset > 0 ? (
        <ThreadTreeGroupLine parentRowDepth={headerDepth} />
      ) : null}
      <SectionDndSortableList sectionDnd={sectionDnd} parentKey={section.key}>
        <SidebarWindowedItems
          itemKeys={itemKeys}
          focusItemKey={focusItemKey}
          estimateRows={estimateRows}
          getNavigationEntries={getNavigationEntries}
          alwaysMountedKeys={alwaysMountedKeys}
          renderItem={(index) => {
            const item = items[index];
            if (!item) {
              return null;
            }
            const itemKey = getSidebarItemKey(item);
            return (
              <Fragment key={itemKey}>
                <SectionDndItemRow
                  projectId={getItemProjectId(item)}
                  item={item}
                  depthOffset={childDepthOffset}
                  selectedThreadId={selectedThreadIdWithin(
                    item,
                    selectedThreadId,
                  )}
                  collapsedThreadIds={collapsedThreadIds}
                  collapsedEnvironmentIds={collapsedEnvironmentIds}
                  onProjectSelect={onProjectSelect}
                  onCreateThreadInSection={onCreateThreadInSection}
                  onRemoveSection={onRemoveSection}
                  onToggleThreadCollapsed={onToggleThreadCollapsed}
                  onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
                  sectionDnd={sectionDnd}
                />
              </Fragment>
            );
          }}
        />
      </SectionDndSortableList>
      <ThreadDisclosureControls
        depth={childDepthOffset}
        hasMoreItems={hasMoreItems}
        canShowLess={canShowLess}
        onShowMore={handleShowMore}
        onShowLess={handleShowLess}
      />
    </div>
  );
}

const SectionTreeItemRow = memo(function SectionTreeItemRow({
  section,
  depthOffset,
  selectedThreadId,
  collapsedThreadIds,
  collapsedEnvironmentIds,
  onProjectSelect,
  onCreateThreadInSection,
  onRemoveSection,
  onToggleThreadCollapsed,
  onToggleEnvironmentCollapsed,
  consumeClickSuppression,
  dragBindings,
  isDropTargetActive = false,
  sectionDnd,
  sortableRef,
  sortableStyle,
}: SectionTreeItemRowProps) {
  const sdk = useSdk();
  const sectionName = section.name;
  const rename = useSidebarRename({
    kind: "section",
    id: section.id,
    ownerKey: `section:${section.id}:section:${depthOffset}`,
    name: sectionName,
    label: "Section name",
    onSave: (name) => sdk.threadSections.update({ id: section.id, name }),
  });
  const [isTopLevelActionsOpen, setIsTopLevelActionsOpen] = useState(false);
  const collapsedSections = useAtomValue(sidebarCollapsedThreadSectionsAtom);
  const setCollapsedSections = useSetAtom(sidebarCollapsedThreadSectionsAtom);
  const sectionKey = section.key;
  const isCollapsed = collapsedSections.includes(sectionKey);
  const handleToggleCollapsed = useCallback(() => {
    setCollapsedSections((current) =>
      current.includes(sectionKey)
        ? current.filter((key) => key !== sectionKey)
        : [...current, sectionKey],
    );
  }, [sectionKey, setCollapsedSections]);

  const headerDepth = getThreadRowDepth({ depthOffset, nodeDepth: 0 });
  const stickyLevel =
    depthOffset < SIDEBAR_STICKY_PARENT_DEPTH_CAP ? depthOffset : undefined;
  const threadDropState = resolveSectionDropTargetState(
    sectionDnd ?? null,
    sectionKey,
  );
  const showChildren = !isCollapsed && section.items.length > 0;
  const sectionThreads = useMemo(
    () => getProjectThreadItemDescendants(section.items),
    [section.items],
  );

  const childrenArea = showChildren ? (
    <SectionTreeItemChildren
      section={section}
      depthOffset={depthOffset}
      headerDepth={headerDepth}
      selectedThreadId={selectedThreadId}
      collapsedThreadIds={collapsedThreadIds}
      collapsedEnvironmentIds={collapsedEnvironmentIds}
      onProjectSelect={onProjectSelect}
      onCreateThreadInSection={onCreateThreadInSection}
      onRemoveSection={onRemoveSection}
      onToggleThreadCollapsed={onToggleThreadCollapsed}
      onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
      sectionDnd={sectionDnd}
    />
  ) : null;

  if (depthOffset === 0) {
    const topLevelActions = (
      <SidebarHeaderControls
        label={`${sectionName} section`}
        sectionId={buildSidebarEntitySectionId("section", section.id)}
        onNewThread={
          onCreateThreadInSection
            ? (split: boolean) => onCreateThreadInSection(section.id, split)
            : undefined
        }
        onOpenChange={setIsTopLevelActionsOpen}
        onCloseAutoFocus={rename.onCloseAutoFocus}
      >
        <SidebarSectionMenuItems
          onRename={rename.startEditingFromMenu}
          onRemove={
            onRemoveSection ? () => onRemoveSection(section) : undefined
          }
        />
      </SidebarHeaderControls>
    );
    return (
      <TopLevelSidebarSection
        label={sectionName}
        labelEditor={rename.editor}
        onRename={rename.startEditingFromDoubleClick}
        sectionId={section.id}
        actions={topLevelActions}
        actionsOpen={isTopLevelActionsOpen}
        actionsMobileAlways
        collapseControl={{
          isCollapsed,
          onToggleCollapsed: handleToggleCollapsed,
        }}
        collapsedThreads={sectionThreads}
        consumeClickSuppression={consumeClickSuppression}
        dragBindings={rename.isEditing ? undefined : dragBindings}
        dropParentKey={sectionKey}
        isDropTargetActive={isDropTargetActive}
        sectionRef={sortableRef}
        sectionStyle={sortableStyle}
      >
        <ThreadCreationPlacementScope group={`section:${section.id}`}>
          {childrenArea}
        </ThreadCreationPlacementScope>
      </TopLevelSidebarSection>
    );
  }

  return (
    <SidebarStickyGroup
      ref={sortableRef}
      style={sortableStyle}
      data-sidebar-section-id={section.id}
      className="relative space-y-0.5 rounded-md transition-colors"
    >
      {threadDropState ? (
        <SectionDropTargetOverlay state={threadDropState} />
      ) : null}
      <SidebarSectionRow
        name={sectionName}
        label={sectionName}
        sectionId={buildSidebarEntitySectionId("section", section.id)}
        labelEditor={rename.editor}
        onRename={rename.startEditingFromDoubleClick}
        onRenameFromMenu={rename.startEditingFromMenu}
        depth={headerDepth}
        onCloseAutoFocus={rename.onCloseAutoFocus}
        collapsedThreads={sectionThreads}
        consumeClickSuppression={consumeClickSuppression}
        dragBindings={rename.isEditing ? undefined : dragBindings}
        isCollapsed={isCollapsed}
        onCreateThread={
          onCreateThreadInSection
            ? (split: boolean) => onCreateThreadInSection(section.id, split)
            : undefined
        }
        onRemove={onRemoveSection ? () => onRemoveSection(section) : undefined}
        onToggleCollapsed={handleToggleCollapsed}
        stickyLevel={stickyLevel}
      />
      <ThreadCreationPlacementScope group={`section:${section.id}`}>
        {childrenArea}
      </ThreadCreationPlacementScope>
    </SidebarStickyGroup>
  );
});

export const ThreadTreeNodeRow = memo(function ThreadTreeNodeRow({
  projectId,
  node,
  depthOffset,
  isEnvGrouped,
  selectedThreadId,
  collapsedThreadIds,
  collapsedEnvironmentIds,
  onProjectSelect,
  onToggleThreadCollapsed,
  onToggleEnvironmentCollapsed,
  consumeClickSuppression,
  dragBindings,
  sectionDnd,
  sortableRef,
  sortableStyle,
}: ThreadTreeNodeRowProps) {
  const isCollapsed = collapsedThreadIds.has(node.thread.id);
  const hasChildren = node.children.length > 0;
  const isParent = hasChildren;
  const nestDropEnabled = Boolean(sectionDnd);
  const { setNodeRef: setNestDropNodeRef } = useDroppable({
    id: getSidebarThreadRowDroppableId(node.thread.id),
    disabled: !nestDropEnabled,
    resizeObserverConfig: { disabled: !nestDropEnabled },
  });
  const rowNodeRef = useComposedRefs<HTMLDivElement>(
    setNestDropNodeRef,
    sortableRef,
  );
  const nestTargetState =
    sectionDnd?.nestTarget?.threadId === node.thread.id
      ? sectionDnd.nestTarget.state
      : null;
  const nestPreviewThread =
    nestTargetState === "valid" && (!hasChildren || !isCollapsed)
      ? (sectionDnd?.activeThread ?? null)
      : null;
  const nestPreviewBeforeKey = nestPreviewThread
    ? (sectionDnd?.nestPreviewBeforeKey ?? null)
    : null;
  const reorderPlacement =
    sectionDnd?.reorderTarget?.threadId === node.thread.id
      ? sectionDnd.reorderTarget.placement
      : null;
  const showChildren = !isCollapsed && hasChildren;
  const afterSubtree = showChildren && reorderPlacement === "after";
  const nestDrop = useMemo<ThreadRowNestDrop | undefined>(
    () =>
      nestDropEnabled
        ? {
            setNodeRef: rowNodeRef,
            state: nestTargetState,
            reorderPlacement: afterSubtree ? null : reorderPlacement,
          }
        : undefined,
    [
      afterSubtree,
      nestDropEnabled,
      nestTargetState,
      reorderPlacement,
      rowNodeRef,
    ],
  );
  const parentRowDepth = getThreadRowDepth({
    depthOffset,
    nodeDepth: node.depth,
  });
  const options = useMemo<ThreadRowOptions>(
    () =>
      getThreadRowOptions({
        hiddenThreads: node.stats.hiddenThreads,
        childCount: node.stats.childCount,
        consumeClickSuppression,
        dragBindings,
        depthOffset,
        isCollapsed,
        isEnvGrouped,
        isParent,
        nestDrop,
        nodeDepth: node.depth,
        onToggleThreadCollapsed,
        stickyLevel: hasChildren
          ? getThreadNodeStickyLevel({ depthOffset, node })
          : undefined,
      }),
    [
      consumeClickSuppression,
      depthOffset,
      dragBindings,
      isCollapsed,
      isEnvGrouped,
      isParent,
      hasChildren,
      nestDrop,
      node,
      onToggleThreadCollapsed,
    ],
  );
  const rowProjectId = node.thread.projectId;
  const crossProjectId = rowProjectId !== projectId ? rowProjectId : null;
  const { itemKeys, estimateRows, getNavigationEntries, alwaysMountedKeys } =
    useWindowedThreadItems({
      items: node.children,
      collapsedThreadIds,
      collapsedEnvironmentIds,
      selectedThreadId,
    });
  const row = (
    <ThreadRow
      thread={node.thread}
      crossProjectId={crossProjectId}
      isActive={selectedThreadId === node.thread.id}
      onProjectSelect={onProjectSelect}
      options={options}
    />
  );

  if (!hasChildren && !sortableRef && nestPreviewThread === null) {
    return row;
  }

  return (
    <SidebarStickyGroup
      style={sortableStyle}
      className={cn(
        "relative space-y-0.5",
        afterSubtree && REORDER_PLACEMENT_CLASS.after,
      )}
    >
      {row}
      {showChildren || nestPreviewThread !== null ? (
        <div className="relative space-y-px">
          <ThreadTreeGroupLine parentRowDepth={parentRowDepth} />
          {showChildren ? (
            <SidebarWindowedItems
              itemKeys={itemKeys}
              estimateRows={estimateRows}
              getNavigationEntries={getNavigationEntries}
              alwaysMountedKeys={alwaysMountedKeys}
              renderItem={(index) => {
                const item = node.children[index];
                if (!item) {
                  return null;
                }
                const itemKey = getSidebarItemKey(item);
                return (
                  <Fragment key={itemKey}>
                    {nestPreviewThread !== null &&
                    nestPreviewBeforeKey === itemKey ? (
                      <NestDropPreviewRow
                        depth={parentRowDepth + 1}
                        thread={nestPreviewThread}
                      />
                    ) : null}
                    <SectionDndItemRow
                      projectId={rowProjectId}
                      item={item}
                      depthOffset={depthOffset}
                      selectedThreadId={selectedThreadIdWithin(
                        item,
                        selectedThreadId,
                      )}
                      collapsedThreadIds={collapsedThreadIds}
                      collapsedEnvironmentIds={collapsedEnvironmentIds}
                      onProjectSelect={onProjectSelect}
                      onToggleThreadCollapsed={onToggleThreadCollapsed}
                      onToggleEnvironmentCollapsed={
                        onToggleEnvironmentCollapsed
                      }
                      sectionDnd={sectionDnd ?? undefined}
                    />
                  </Fragment>
                );
              }}
            />
          ) : null}
          {nestPreviewThread !== null && nestPreviewBeforeKey === null ? (
            <NestDropPreviewRow
              depth={parentRowDepth + 1}
              thread={nestPreviewThread}
            />
          ) : null}
        </div>
      ) : null}
    </SidebarStickyGroup>
  );
});

function ThreadTreeLoadingSkeleton() {
  return (
    <div>
      <SidebarMenuSkeleton />
    </div>
  );
}

interface SectionThreadTreeItemsProps {
  items: readonly ProjectThreadItem[];
  focusItemKey?: string;
  sectionDnd: SectionThreadDndState | null;
  projectId?: string;
  depthOffset?: number;
  sortableParentKey?: string;
  selectedThreadId?: string;
  collapsedThreadIds: Set<string>;
  collapsedEnvironmentIds: Set<string>;
  onProjectSelect?: () => void;
  onToggleThreadCollapsed: (threadId: string) => void;
  onToggleEnvironmentCollapsed: (environmentId: string) => void;
  onCreateThreadInSection?: (sectionId: string, split: boolean) => void;
  onRemoveSection?: (section: SidebarSectionDefinition) => void;
}

function itemContainsRename(
  item: ProjectThreadItem,
  rename: NonNullable<ReturnType<typeof useSidebarRenameState>>,
): boolean {
  switch (item.kind) {
    case "thread":
      return (
        (rename.kind === "thread" && item.node.thread.id === rename.id) ||
        item.node.children.some((child) => itemContainsRename(child, rename))
      );
    case "environment":
      return (
        (rename.kind === "environment" &&
          item.group.environmentId === rename.id) ||
        item.group.nodes.some((node) =>
          itemContainsRename({ kind: "thread", node }, rename),
        )
      );
    case "section":
      return (
        (rename.kind === "section" && item.group.id === rename.id) ||
        item.group.items.some((child) => itemContainsRename(child, rename))
      );
  }
}

function useWindowedThreadItems({
  items,
  collapsedThreadIds,
  collapsedEnvironmentIds,
  selectedThreadId,
}: {
  items: readonly ProjectThreadItem[];
  collapsedThreadIds: Set<string>;
  collapsedEnvironmentIds: Set<string>;
  selectedThreadId?: string;
}) {
  const rename = useSidebarRenameState();
  const collapsedSectionKeyList = useAtomValue(
    sidebarCollapsedThreadSectionsAtom,
  );
  const itemKeys = useMemo(() => items.map(getSidebarItemKey), [items]);
  const rowCountContext = useMemo<ProjectThreadItemRowCountContext>(
    () => ({
      collapsedThreadIds,
      collapsedEnvironmentIds,
      collapsedSectionKeys: new Set(collapsedSectionKeyList),
    }),
    [collapsedThreadIds, collapsedEnvironmentIds, collapsedSectionKeyList],
  );
  const estimateRows = useCallback(
    (index: number) => {
      const item = items[index];
      return item ? countProjectThreadItemRows(item, rowCountContext) : 1;
    },
    [items, rowCountContext],
  );
  const getNavigationEntries = useCallback(
    (index: number) => {
      const item = items[index];
      return item
        ? collectProjectThreadItemNavigationEntries(item, rowCountContext)
        : [];
    },
    [items, rowCountContext],
  );
  const alwaysMountedKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const item of items) {
      if (
        (selectedThreadId &&
          projectThreadItemContainsThread(item, selectedThreadId)) ||
        (rename && itemContainsRename(item, rename))
      ) {
        keys.add(getSidebarItemKey(item));
      }
    }
    return keys.size > 0 ? keys : undefined;
  }, [items, selectedThreadId, rename]);
  return { itemKeys, estimateRows, getNavigationEntries, alwaysMountedKeys };
}

function SectionThreadTreeItems({
  items,
  focusItemKey,
  sectionDnd,
  projectId,
  depthOffset = 0,
  sortableParentKey,
  selectedThreadId,
  collapsedThreadIds,
  collapsedEnvironmentIds,
  onProjectSelect,
  onToggleThreadCollapsed,
  onToggleEnvironmentCollapsed,
  onCreateThreadInSection,
  onRemoveSection,
}: SectionThreadTreeItemsProps) {
  const { itemKeys, estimateRows, getNavigationEntries, alwaysMountedKeys } =
    useWindowedThreadItems({
      items,
      collapsedThreadIds,
      collapsedEnvironmentIds,
      selectedThreadId,
    });
  const rows = (
    <SidebarWindowedItems
      itemKeys={itemKeys}
      focusItemKey={focusItemKey}
      estimateRows={estimateRows}
      getNavigationEntries={getNavigationEntries}
      alwaysMountedKeys={alwaysMountedKeys}
      renderItem={(index) => {
        const item = items[index];
        if (!item) {
          return null;
        }
        const itemKey = getSidebarItemKey(item);
        return (
          <Fragment key={itemKey}>
            <SectionDndItemRow
              projectId={projectId ?? getItemProjectId(item)}
              item={item}
              depthOffset={depthOffset}
              selectedThreadId={selectedThreadIdWithin(item, selectedThreadId)}
              collapsedThreadIds={collapsedThreadIds}
              collapsedEnvironmentIds={collapsedEnvironmentIds}
              onProjectSelect={onProjectSelect}
              onToggleThreadCollapsed={onToggleThreadCollapsed}
              onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
              onCreateThreadInSection={onCreateThreadInSection}
              onRemoveSection={onRemoveSection}
              sectionDnd={sectionDnd ?? undefined}
            />
          </Fragment>
        );
      }}
    />
  );

  return (
    <ProjectThreadTreeGroup onClickCapture={sectionDnd?.onClickCapture}>
      {sortableParentKey !== undefined ? (
        <SectionDndSortableList
          sectionDnd={sectionDnd}
          parentKey={sortableParentKey}
        >
          {rows}
        </SectionDndSortableList>
      ) : (
        rows
      )}
    </ProjectThreadTreeGroup>
  );
}

export const ProjectThreadTree = memo(function ProjectThreadTree({
  projectId,
  dndParentKey,
  rootItems: providedRootItems,
  threadListState,
  compareThreads,
  selectedThreadId,
  collapsedThreadIds,
  collapsedEnvironmentIds,
  onProjectSelect,
  onToggleThreadCollapsed,
  onToggleEnvironmentCollapsed,
}: ProjectThreadTreeProps) {
  const projectThreads =
    threadListState.status === "ready"
      ? threadListState.threads
      : EMPTY_PROJECT_THREADS;
  const sectionDnd = useChronologicalSectionThreadDnd();
  const groupThreadsByEnvironment = useAtomValue(
    sidebarGroupThreadsByEnvironmentAtom,
  );
  const allRootItems = useMemo(
    () =>
      providedRootItems ??
      buildProjectThreadGroups(
        projectThreads,
        compareThreads,
        groupThreadsByEnvironment,
      ),
    [
      compareThreads,
      groupThreadsByEnvironment,
      projectThreads,
      providedRootItems,
    ],
  );
  const {
    items: rootItems,
    focusItemKey,
    hasMoreItems,
    canShowLess,
    handleShowMore,
    handleShowLess,
  } = useProjectThreadDisclosure(allRootItems, selectedThreadId);

  if (threadListState.status === "loading") {
    return <ThreadTreeLoadingSkeleton />;
  }

  if (allRootItems.length === 0) {
    return (
      <ThreadListEmptyState
        message={
          threadListState.status === "unavailable"
            ? "Threads unavailable"
            : undefined
        }
        className={PROJECT_THREAD_TREE_EMPTY_STATE_CLASS}
      />
    );
  }

  return (
    <>
      <SectionThreadTreeItems
        items={rootItems}
        focusItemKey={focusItemKey}
        sectionDnd={dndParentKey !== undefined ? sectionDnd : null}
        projectId={projectId}
        sortableParentKey={projectId}
        selectedThreadId={selectedThreadId}
        collapsedThreadIds={collapsedThreadIds}
        collapsedEnvironmentIds={collapsedEnvironmentIds}
        onProjectSelect={onProjectSelect}
        onToggleThreadCollapsed={onToggleThreadCollapsed}
        onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
      />
      <ThreadDisclosureControls
        hasMoreItems={hasMoreItems}
        canShowLess={canShowLess}
        onShowMore={handleShowMore}
        onShowLess={handleShowLess}
      />
    </>
  );
});

function ChronologicalLooseThreadTree({
  looseItems,
  renderedSectionDnd,
  selectedThreadId,
  collapsedThreadIds,
  collapsedEnvironmentIds,
  onProjectSelect,
  onToggleThreadCollapsed,
  onToggleEnvironmentCollapsed,
  onCreateThreadInSection,
  onRemoveSection,
}: {
  looseItems: readonly ProjectThreadItem[];
  renderedSectionDnd: SectionThreadDndState | null;
  selectedThreadId?: string;
  collapsedThreadIds: Set<string>;
  collapsedEnvironmentIds: Set<string>;
  onProjectSelect?: () => void;
  onToggleThreadCollapsed: (threadId: string) => void;
  onToggleEnvironmentCollapsed: (environmentId: string) => void;
  onCreateThreadInSection?: (sectionId: string, split: boolean) => void;
  onRemoveSection?: (section: SidebarSectionDefinition) => void;
}) {
  const {
    items,
    focusItemKey,
    hasMoreItems,
    canShowLess,
    handleShowMore,
    handleShowLess,
  } = useProjectThreadDisclosure(looseItems, selectedThreadId);
  const looseItemIds = useSortableItemIds(
    useMemo(() => items.map(getSidebarDndItemId), [items]),
    renderedSectionDnd?.isDragging === true,
  );
  return (
    <>
      <SortableContext
        items={looseItemIds}
        strategy={verticalListSortingStrategy}
      >
        <SectionThreadTreeItems
          items={items}
          focusItemKey={focusItemKey}
          sectionDnd={renderedSectionDnd}
          selectedThreadId={selectedThreadId}
          collapsedThreadIds={collapsedThreadIds}
          collapsedEnvironmentIds={collapsedEnvironmentIds}
          onProjectSelect={onProjectSelect}
          onToggleThreadCollapsed={onToggleThreadCollapsed}
          onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
          onCreateThreadInSection={onCreateThreadInSection}
          onRemoveSection={onRemoveSection}
        />
      </SortableContext>
      <ThreadDisclosureControls
        hasMoreItems={hasMoreItems}
        canShowLess={canShowLess}
        onShowMore={handleShowMore}
        onShowLess={handleShowLess}
      />
    </>
  );
}

export const ChronologicalSectionThreadSections = memo(
  function ChronologicalSectionThreadSections({
    threadListState,
    compareThreads,
    sections = EMPTY_THREAD_SECTIONS,
    selectedThreadId,
    collapsedThreadIds,
    collapsedEnvironmentIds,
    onProjectSelect,
    onCreateThread,
    onCreateThreadInSection,
    onRemoveSection,
    onToggleThreadCollapsed,
    onToggleEnvironmentCollapsed,
    builtInSections,
    topLevelSectionOrder,
    fullSectionOrder,
    onTopLevelSectionOrderChange,
    pinnedReorderPending,
    pinnedRootItems,
    pinnedRootNodes = EMPTY_PINNED_ROOT_NODES,
    pinnedThreads,
    onReorderPinnedThread,
  }: ChronologicalSectionThreadSectionsProps) {
    const threads =
      threadListState.status === "ready"
        ? threadListState.threads
        : EMPTY_PROJECT_THREADS;
    const expandThread = useCallback(
      (threadId: string) => {
        if (collapsedThreadIds.has(threadId)) {
          onToggleThreadCollapsed(threadId);
        }
      },
      [collapsedThreadIds, onToggleThreadCollapsed],
    );
    const groupThreadsByEnvironment = useAtomValue(
      sidebarGroupThreadsByEnvironmentAtom,
    );
    const rootItems = useMemo(
      () =>
        buildSectionThreadList(
          threads,
          compareThreads,
          sections,
          groupThreadsByEnvironment,
        ),
      [threads, compareThreads, sections, groupThreadsByEnvironment],
    );
    const sectionDnd = useSectionThreadDnd({
      containerId: CHRONOLOGICAL_CONTAINER_ID,
      enabled: true,
      rootItems,
      topLevelSectionOrder,
      onTopLevelSectionOrderChange,
      onExpandThread: expandThread,
      pinnedReorderPending,
      pinnedThreads,
      pinnedRootItems,
      pinnedRootNodes,
      onReorderPinnedThread,
    });
    const renderedSectionDnd = useNestDropPreview({
      compareThreads,
      pinnedRootNodes,
      sectionDnd,
      sections,
      threads,
    });
    const sectionItems = rootItems.filter((item) => item.kind === "section");
    const looseItems = useMemo(
      () => rootItems.filter((item) => item.kind !== "section"),
      [rootItems],
    );
    const looseThreads = getProjectThreadItemDescendants(looseItems);

    const renderItems = (items: readonly ProjectThreadItem[]) => (
      <SectionThreadTreeItems
        items={items}
        sectionDnd={renderedSectionDnd}
        selectedThreadId={selectedThreadId}
        collapsedThreadIds={collapsedThreadIds}
        collapsedEnvironmentIds={collapsedEnvironmentIds}
        onProjectSelect={onProjectSelect}
        onToggleThreadCollapsed={onToggleThreadCollapsed}
        onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
        onCreateThreadInSection={onCreateThreadInSection}
        onRemoveSection={onRemoveSection}
      />
    );

    const looseEmptyState = (
      <ThreadListEmptyState
        message={
          threadListState.status === "unavailable"
            ? "Threads unavailable"
            : undefined
        }
        className={PROJECT_THREAD_TREE_EMPTY_STATE_CLASS}
      />
    );
    const threadsListContent =
      threadListState.status === "loading" ? (
        <ThreadTreeLoadingSkeleton />
      ) : looseItems.length > 0 ? (
        <ChronologicalLooseThreadTree
          looseItems={looseItems}
          renderedSectionDnd={renderedSectionDnd}
          selectedThreadId={selectedThreadId}
          collapsedThreadIds={collapsedThreadIds}
          collapsedEnvironmentIds={collapsedEnvironmentIds}
          onProjectSelect={onProjectSelect}
          onToggleThreadCollapsed={onToggleThreadCollapsed}
          onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
          onCreateThreadInSection={onCreateThreadInSection}
          onRemoveSection={onRemoveSection}
        />
      ) : (
        looseEmptyState
      );
    const threadsContent = renderedSectionDnd ? (
      <SectionDndDroppableParent
        sectionDnd={renderedSectionDnd}
        parentKey={CHRONOLOGICAL_CONTAINER_ID}
      >
        {threadsListContent}
      </SectionDndDroppableParent>
    ) : (
      threadsListContent
    );

    const sectionItemsBySectionId = new Map(
      sectionItems.map((item) => [
        buildSidebarEntitySectionId("section", item.group.id),
        item,
      ]),
    );
    const consumeClickSuppression = renderedSectionDnd?.consumeClickSuppression;
    const configuredBuiltInSections: BuiltInSidebarSectionOptionsById = {
      pinned: builtInSections.pinned,
      threads: {
        ...builtInSections.threads,
        collapsedThreads: looseThreads,
        content: threadsContent,
      },
    };

    const visibilityGroups: ThreadListVisibilityGroup[] = [
      {
        id: "threads",
        title: "Threads",
        threads: looseThreads,
        onNewThread: onCreateThread,
        renderContent: (close: () => void) => (
          <ProjectThreadTree
            rootItems={looseItems}
            threadListState={
              threadListState.status === "ready"
                ? { status: "ready", threads: looseThreads }
                : threadListState
            }
            compareThreads={compareThreads}
            selectedThreadId={selectedThreadId}
            collapsedThreadIds={collapsedThreadIds}
            collapsedEnvironmentIds={collapsedEnvironmentIds}
            onProjectSelect={() => {
              close();
              onProjectSelect?.();
            }}
            onToggleThreadCollapsed={onToggleThreadCollapsed}
            onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
          />
        ),
      },
      ...sectionItems.map((item) => ({
        id: buildSidebarEntitySectionId("section", item.group.id),
        title: item.group.name,
        threads: getProjectThreadItemDescendants(item.group.items),
        onNewThread: onCreateThreadInSection
          ? (split: boolean) => onCreateThreadInSection(item.group.id, split)
          : undefined,
        renderContent: (close: () => void) => (
          <ProjectThreadTree
            rootItems={item.group.items}
            threadListState={{
              status: "ready",
              threads: getProjectThreadItemDescendants(item.group.items),
            }}
            compareThreads={compareThreads}
            selectedThreadId={selectedThreadId}
            collapsedThreadIds={collapsedThreadIds}
            collapsedEnvironmentIds={collapsedEnvironmentIds}
            onProjectSelect={() => {
              close();
              onProjectSelect?.();
            }}
            onToggleThreadCollapsed={onToggleThreadCollapsed}
            onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
          />
        ),
      })),
    ];
    const orderedSections = (
      <SidebarSectionOrderList order={topLevelSectionOrder}>
        {(sectionId) => {
          const builtInSection = renderBuiltInSidebarSection({
            sectionId,
            sections: configuredBuiltInSections,
            disabled: topLevelSectionOrder.length < 2,
            collapsedSectionIds: builtInSections.collapsedSectionIds,
            onToggleCollapsed: builtInSections.onToggleCollapsed,
            consumeClickSuppression,
            showPinnedSection: topLevelSectionOrder.includes("pinned"),
          });
          if (builtInSection !== undefined) {
            return sectionId === "threads" ? (
              <ThreadListVisibilityGroupScope key={sectionId} id={sectionId}>
                {builtInSection}
              </ThreadListVisibilityGroupScope>
            ) : (
              <div key={sectionId}>{builtInSection}</div>
            );
          }
          const sectionItem = sectionItemsBySectionId.get(sectionId);
          return sectionItem ? (
            <ThreadListVisibilityGroupScope key={sectionId} id={sectionId}>
              {renderItems([sectionItem])}
            </ThreadListVisibilityGroupScope>
          ) : null;
        }}
      </SidebarSectionOrderList>
    );

    return (
      <ThreadListVisibility
        groups={visibilityGroups}
        order={fullSectionOrder}
        onOrderChange={onTopLevelSectionOrderChange}
        label="Sections"
        selectedThreadId={selectedThreadId}
      >
        {sectionDnd ? (
          <DndContext {...sectionDnd.dndContextProps}>
            <SectionThreadDndProvider value={renderedSectionDnd}>
              {orderedSections}
              <SectionThreadDragOverlayPortal
                activeThread={sectionDnd.activeThread}
              />
            </SectionThreadDndProvider>
          </DndContext>
        ) : (
          orderedSections
        )}
        <ThreadListMore />
      </ThreadListVisibility>
    );
  },
);

function ProjectRowComponent({
  project,
  threadListState,
  rootItems,
  selectedThreadId,
  isCollapsed,
  compareThreads,
  collapsedThreadIds,
  collapsedEnvironmentIds,
  onProjectSelect,
  onCreateProjectThread,
  onToggleProjectCollapsed,
  onToggleThreadCollapsed,
  onToggleEnvironmentCollapsed,
  consumeProjectClickSuppression,
  projectDragBindings,
  projectRowRef,
  projectRowStyle,
}: ProjectRowProps) {
  const sdk = useSdk();
  const rename = useSidebarRename({
    kind: "project",
    id: project.id,
    ownerKey: `project:${project.id}`,
    name: project.name,
    label: "Project name",
    onSave: (name) => sdk.projects.update({ projectId: project.id, name }),
  });
  const [isDropdownActionsOpen, setIsDropdownActionsOpen] = useState(false);
  const [isContextActionsOpen, setIsContextActionsOpen] = useState(false);
  const [isRemoveDialogOpen, setIsRemoveDialogOpen] = useState(false);
  const [isRemovePending, setIsRemovePending] = useState(false);
  const isActionsOpen = isDropdownActionsOpen || isContextActionsOpen;
  const projectThreads = useMemo(
    () =>
      isCollapsed && threadListState.status === "ready"
        ? threadListState.threads.filter(isSidebarProjectThread)
        : EMPTY_PROJECT_THREADS,
    [isCollapsed, threadListState],
  );
  const handleProjectRowToggle = useCallback(() => {
    onToggleProjectCollapsed(project.id);
  }, [onToggleProjectCollapsed, project.id]);
  const handleCreateThread = useCallback(
    (split: boolean) => {
      onCreateProjectThread?.(project.id, split);
    },
    [onCreateProjectThread, project.id],
  );
  const requestRemove = useCallback(() => setIsRemoveDialogOpen(true), []);
  const confirmRemove = useCallback(() => {
    setIsRemovePending(true);
    void sdk.projects
      .delete({ projectId: project.id })
      .then(() => setIsRemoveDialogOpen(false))
      .catch((error: unknown) => {
        toast.error(
          getMutationErrorMessage({
            error,
            fallbackMessage: "Failed to remove project.",
          }),
        );
      })
      .finally(() => setIsRemovePending(false));
  }, [project.id, sdk]);
  const projectActions = (
    <SidebarHeaderControls
      label={project.name}
      sectionId={buildSidebarEntitySectionId("project", project.id)}
      onNewThread={onCreateProjectThread ? handleCreateThread : undefined}
      onOpenChange={setIsDropdownActionsOpen}
      onCloseAutoFocus={rename.onCloseAutoFocus}
    >
      <ProjectActionsMenuItems
        project={project}
        surface="dropdown"
        onRename={rename.startEditingFromMenu}
        onRemove={requestRemove}
        extraActions={(surface) => (
          <ThreadListVisibilityMenuItems surface={surface} />
        )}
      />
    </SidebarHeaderControls>
  );

  return (
    <>
      <ProjectActionsContextMenu
        extraActions={(surface) => (
          <ThreadListVisibilityMenuItems surface={surface} />
        )}
        project={project}
        disabled={rename.isEditing}
        onRename={rename.startEditingFromMenu}
        onRemove={requestRemove}
        onCloseAutoFocus={rename.onCloseAutoFocus}
        onOpenChange={setIsContextActionsOpen}
      >
        <div
          data-sidebar-sticky-project-item=""
          data-sidebar-project-id={project.id}
        >
          <TopLevelSidebarSection
            label={project.name}
            dropParentKey={buildSidebarEntitySectionId("project", project.id)}
            labelEditor={rename.editor}
            onRename={rename.startEditingFromDoubleClick}
            actions={projectActions}
            actionsMobileAlways
            actionsOpen={isActionsOpen}
            collapseControl={{
              isCollapsed,
              onToggleCollapsed: handleProjectRowToggle,
            }}
            collapsedThreads={projectThreads}
            consumeClickSuppression={consumeProjectClickSuppression}
            dragBindings={rename.isEditing ? undefined : projectDragBindings}
            sectionRef={projectRowRef}
            sectionStyle={projectRowStyle}
          >
            <ProjectThreadTree
              projectId={project.id}
              dndParentKey={buildSidebarEntitySectionId("project", project.id)}
              rootItems={rootItems}
              threadListState={threadListState}
              selectedThreadId={selectedThreadId}
              collapsedThreadIds={collapsedThreadIds}
              collapsedEnvironmentIds={collapsedEnvironmentIds}
              compareThreads={compareThreads}
              onProjectSelect={onProjectSelect}
              onToggleThreadCollapsed={onToggleThreadCollapsed}
              onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
            />
          </TopLevelSidebarSection>
        </div>
      </ProjectActionsContextMenu>
      <ConfirmDeleteDialog
        open={isRemoveDialogOpen}
        onOpenChange={setIsRemoveDialogOpen}
      >
        <ConfirmDeleteDialogContent
          title={`Remove ${project.name}?`}
          description="The project and its threads are removed from bb. This cannot be undone."
          confirmLabel="Remove project"
          pending={isRemovePending}
          onConfirm={confirmRemove}
          onCancel={() => setIsRemoveDialogOpen(false)}
        />
      </ConfirmDeleteDialog>
    </>
  );
}

interface ProjectRowPropsComparisonArgs {
  prev: ProjectRowProps;
  next: ProjectRowProps;
}

function getThreadIdsWithChildren(
  threads: readonly SidebarThread[],
): Set<string> {
  const threadIds = new Set(threads.map((thread) => thread.id));
  const threadIdsWithChildren = new Set<string>();

  for (const thread of threads) {
    if (thread.parentThreadId === null) continue;
    if (!threadIds.has(thread.parentThreadId)) continue;

    threadIdsWithChildren.add(thread.parentThreadId);
  }

  return threadIdsWithChildren;
}

function hasCollapsedThreadStateChanged({
  prev,
  next,
}: ProjectRowPropsComparisonArgs): boolean {
  if (prev.collapsedThreadIds === next.collapsedThreadIds) {
    return false;
  }
  if (prev.threadListState.status !== "ready") {
    return false;
  }

  const threadIdsWithChildren = getThreadIdsWithChildren(
    prev.threadListState.threads,
  );
  for (const threadId of threadIdsWithChildren) {
    if (
      prev.collapsedThreadIds.has(threadId) !==
      next.collapsedThreadIds.has(threadId)
    ) {
      return true;
    }
  }

  return false;
}

function hasCollapsedEnvironmentStateChanged({
  prev,
  next,
}: ProjectRowPropsComparisonArgs): boolean {
  if (prev.collapsedEnvironmentIds === next.collapsedEnvironmentIds) {
    return false;
  }
  if (prev.threadListState.status !== "ready") {
    return false;
  }

  for (const thread of prev.threadListState.threads) {
    const environmentId = thread.environment?.id ?? null;
    if (environmentId === null) continue;
    if (
      prev.collapsedEnvironmentIds.has(environmentId) !==
      next.collapsedEnvironmentIds.has(environmentId)
    ) {
      return true;
    }
  }

  return false;
}

function areProjectRowPropsEqual(
  prev: ProjectRowProps,
  next: ProjectRowProps,
): boolean {
  if (
    prev.project !== next.project ||
    prev.threadListState !== next.threadListState ||
    prev.rootItems !== next.rootItems ||
    prev.isActive !== next.isActive ||
    prev.isCollapsed !== next.isCollapsed ||
    prev.compareThreads !== next.compareThreads ||
    prev.onProjectSelect !== next.onProjectSelect ||
    prev.onCreateProjectThread !== next.onCreateProjectThread ||
    prev.onToggleProjectCollapsed !== next.onToggleProjectCollapsed ||
    prev.onToggleThreadCollapsed !== next.onToggleThreadCollapsed ||
    prev.onToggleEnvironmentCollapsed !== next.onToggleEnvironmentCollapsed ||
    prev.consumeProjectClickSuppression !==
      next.consumeProjectClickSuppression ||
    prev.projectDragBindings !== next.projectDragBindings ||
    prev.projectRowRef !== next.projectRowRef ||
    prev.projectRowStyle !== next.projectRowStyle
  ) {
    return false;
  }
  if (prev.selectedThreadId !== next.selectedThreadId) {
    if (prev.threadListState.status !== "ready") {
      return false;
    }
    for (const thread of prev.threadListState.threads) {
      if (
        thread.id === prev.selectedThreadId ||
        thread.id === next.selectedThreadId
      ) {
        return false;
      }
    }
  }
  if (prev.threadListState.status !== "ready") {
    return true;
  }
  return (
    !hasCollapsedThreadStateChanged({ prev, next }) &&
    !hasCollapsedEnvironmentStateChanged({ prev, next })
  );
}

export const ProjectRow = memo(ProjectRowComponent, areProjectRowPropsEqual);
