import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { directoryFromPath } from "@bb/thread-view";
import { joinHostPath, normalizeHostPath } from "@bb/domain";
import {
  COARSE_POINTER_COMPACT_ICON_SIZE_CLASS,
  COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS,
  COARSE_POINTER_ICON_SIZE_CLASS,
  COARSE_POINTER_TEXT_SM_CLASS,
} from "@bb/shared-ui/coarse-pointer-sizing";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import { Icon } from "@bb/shared-ui/icon";
import { EmptyStatePanel } from "@bb/shared-ui/empty-state";
import { LIST_HOVER_TRANSITION } from "@bb/shared-ui/motion";
import { usePointerCoarse } from "@bb/shared-ui/hooks/use-pointer-coarse";
import { Input } from "@bb/shared-ui/input";
import { TruncateStart } from "@bb/shared-ui/truncate-start";
import {
  useFileSearchSuggestions,
  type FilePathSearchSuggestion,
} from "@/hooks/useFileSearchSuggestions";
import type { FileSearchSelection } from "./useThreadFileTabs";
import {
  threadRecentItemKey,
  threadRecentTarget,
  useThreadRecentItems,
  THREAD_RECENT_ITEMS_VISIBLE_LIMIT,
  type ThreadRecentItem,
} from "./threadRecentItems";
import {
  getFileNameFromPath,
  resolveRightPanelFileIconName,
} from "@bb/shared-ui/right-panel-file-visuals";
import { cn } from "@bb/shared-ui/lib/utils";
import { AppCommandShortcutHint } from "@/components/commands/AppCommandShortcutHint";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import { formatRelativeTime } from "@bb/shared-ui/lib/relative-time";
import type { ThreadWorktree } from "@/lib/thread-worktrees";
import { useHosts } from "@/hooks/queries/host-queries";
import { useHostDirectory } from "@/hooks/queries/host-browse-queries";
import {
  LAUNCHER_ROW_BASE_CLASS,
  LAUNCHER_ROW_ICON_CLASS,
  LauncherRowTrailing,
  LauncherSectionHeader,
} from "./launcherRow";
import {
  matchNewTabActions,
  NewTabActions,
  type NewTabAction,
} from "./NewTabActions";
import { isNonImeKey } from "@bb/shared-ui/lib/ime-keyboard";

export interface NewTabFileSearchProps {
  projectId: string | undefined;
  environmentId: string | null;
  hostId?: string | null;
  hostPathHostId?: string | null;
  currentThreadId: string;
  autoFocus: boolean;
  actions: readonly NewTabAction[];
  initialQuery?: string;
  onAutoFocusHandled: () => void;
  onSelect: (selection: FileSearchSelection) => void;
  recentItemsThreadId?: string | null;
  worktrees?: readonly ThreadWorktree[];
  showFileSearch?: boolean;
}

interface FileResultRowProps {
  id: string;
  suggestion: FilePathSearchSuggestion;
  isActive: boolean;
  onActivate: () => void;
  onSelect: (suggestion: FilePathSearchSuggestion) => void;
}

interface HostPathResultRowProps {
  id: string;
  path: string;
  isActive: boolean;
  onActivate: () => void;
  onSelect: (path: string) => void;
}

interface ActionResultRowProps {
  action: NewTabAction;
  isActive: boolean;
  onActivate: () => void;
}

interface RecentResultRowProps {
  id: string;
  item: ThreadRecentItem;
  scopeLabel: string | null;
  isActive: boolean;
  nowMs: number;
  onActivate: () => void;
  onSelect: (item: ThreadRecentItem) => void;
}

interface FileSearchMessageProps {
  iconName: "AlertCircle" | "File" | "FileQuestion" | "Spinner";
  spinning?: boolean;
  message: string;
}

type FileSearchSectionEntry =
  | { kind: "action"; action: NewTabAction }
  | { kind: "host-path"; path: string }
  | { kind: "suggestion"; suggestion: FilePathSearchSuggestion }
  | { kind: "recent"; item: ThreadRecentItem; scopeLabel: string | null };

interface FileSearchSectionItem {
  entry: FileSearchSectionEntry;
  index: number;
}

interface FileSearchSection {
  kind: FileSearchSectionKind;
  items: FileSearchSectionItem[];
}

type LauncherKeyDownHandler = (event: KeyboardEvent<HTMLElement>) => void;
type FileSearchSource = FilePathSearchSuggestion["source"];
type FileSearchSectionKind = "actions" | "files" | "recent";

interface GroupFileSearchSectionsArgs {
  actions: readonly NewTabAction[];
  hostPath: string | null;
  suggestions: readonly FilePathSearchSuggestion[];
  recentEntries: readonly FileSearchSectionEntry[];
}

interface LauncherTileProps {
  id: string;
  isActive: boolean;
  onActivate: () => void;
  onSelect: () => void;
  title?: string;
  disabled?: boolean;
  children: ReactNode;
}

interface ShowMoreToggleProps {
  isExpanded: boolean;
  onToggle: () => void;
  showMoreCount: number;
}

const FILE_SEARCH_LIMIT = 20;
const FILE_SEARCH_SECTION_ORDER: readonly FileSearchSectionKind[] = [
  "actions",
  "files",
  "recent",
];

const FILE_SEARCH_SECTION_LABELS = {
  actions: "Actions",
  files: "Files",
  recent: "Recent",
} satisfies Record<FileSearchSectionKind, string>;

const FILE_SEARCH_SOURCE_LABELS = {
  workspace: "Folder",
  "thread-storage": "Thread storage",
} satisfies Record<FileSearchSource, string>;

const RECENT_ENTRY_ID_PREFIX = "file-search-result-recent";

function getFileSearchResultId(suggestion: FilePathSearchSuggestion): string {
  return `file-search-result-${suggestion.source}-${encodeURIComponent(
    suggestion.path,
  )}`;
}

function getFileSearchEntryId(entry: FileSearchSectionEntry): string {
  if (entry.kind === "action") {
    return entry.action.id;
  }
  if (entry.kind === "host-path") {
    return `file-search-result-host-${encodeURIComponent(entry.path)}`;
  }
  if (entry.kind === "recent") {
    return `${RECENT_ENTRY_ID_PREFIX}-${encodeURIComponent(threadRecentItemKey(entry.item))}`;
  }
  return getFileSearchResultId(entry.suggestion);
}

function getFileSearchResultTitle(
  suggestion: FilePathSearchSuggestion,
): string {
  return `${FILE_SEARCH_SOURCE_LABELS[suggestion.source]}: ${suggestion.path}`;
}

const HOME_PATH_PREFIX = "~/";

function parseTypedHostPath(
  query: string,
  homeDirectory: string | null,
): string | null {
  if (query.startsWith(HOME_PATH_PREFIX)) {
    const relativePath = query.slice(HOME_PATH_PREFIX.length);
    return homeDirectory === null || relativePath.length === 0
      ? null
      : joinHostPath({ rootPath: homeDirectory, relativePath });
  }
  return normalizeHostPath(query);
}

function isNavigableEntry(entry: FileSearchSectionEntry): boolean {
  return entry.kind !== "action" || !entry.action.disabled;
}

function groupFileSearchSections({
  actions,
  hostPath,
  recentEntries,
  suggestions,
}: GroupFileSearchSectionsArgs): FileSearchSection[] {
  const sectionsByKind = new Map<FileSearchSectionKind, FileSearchSection>();

  const ensureSection = (
    sectionKind: FileSearchSectionKind,
  ): FileSearchSection => {
    const existing = sectionsByKind.get(sectionKind);
    if (existing) {
      return existing;
    }
    const created: FileSearchSection = {
      kind: sectionKind,
      items: [],
    };
    sectionsByKind.set(sectionKind, created);
    return created;
  };

  for (const action of actions) {
    ensureSection("actions").items.push({
      entry: { kind: "action", action },
      index: 0,
    });
  }

  if (hostPath !== null) {
    ensureSection("files").items.push({
      entry: { kind: "host-path", path: hostPath },
      index: 0,
    });
  }

  for (const suggestion of suggestions) {
    ensureSection("files").items.push({
      entry: { kind: "suggestion", suggestion },
      index: 0,
    });
  }

  for (const entry of recentEntries) {
    ensureSection("recent").items.push({ entry, index: 0 });
  }

  let nextIndex = 0;
  return FILE_SEARCH_SECTION_ORDER.flatMap((sectionKind) => {
    const section = sectionsByKind.get(sectionKind);
    if (!section) {
      return [];
    }
    return [
      {
        ...section,
        items: section.items.map(({ entry }) => {
          if (!isNavigableEntry(entry)) {
            return { entry, index: -1 };
          }
          const index = nextIndex;
          nextIndex += 1;
          return { entry, index };
        }),
      },
    ];
  });
}

function FileSearchMessage({
  iconName,
  spinning = false,
  message,
}: FileSearchMessageProps) {
  return (
    <EmptyStatePanel className="flex min-h-24 items-center justify-center">
      <div className="flex max-w-64 items-center justify-center gap-1.5">
        <ActivityMotion
          motion="spin"
          active={spinning}
          icon={iconName}
          iconClassName={cn(COARSE_POINTER_ICON_SIZE_CLASS, "shrink-0")}
        />
        <p className={COARSE_POINTER_TEXT_SM_CLASS}>{message}</p>
      </div>
    </EmptyStatePanel>
  );
}

function LauncherTile({
  id,
  isActive,
  onActivate,
  onSelect,
  title,
  disabled = false,
  children,
}: LauncherTileProps) {
  return (
    <button
      type="button"
      id={id}
      data-panel-new-tab-item=""
      role="option"
      aria-selected={isActive}
      aria-disabled={disabled || undefined}
      disabled={disabled}
      onClick={onSelect}
      onMouseEnter={onActivate}
      onFocus={onActivate}
      title={title}
      className={cn(
        LAUNCHER_ROW_BASE_CLASS,
        "relative scroll-mt-7 disabled:cursor-default",
        isActive && "bg-state-active",
        !isActive && !disabled && "hover:bg-state-hover",
      )}
    >
      {children}
    </button>
  );
}

function FileResultRow({
  id,
  suggestion,
  isActive,
  onActivate,
  onSelect,
}: FileResultRowProps) {
  const handleSelect = useCallback(() => {
    onSelect(suggestion);
  }, [onSelect, suggestion]);
  const directory = directoryFromPath(suggestion.path);
  const secondaryDirectory = directory || null;
  const iconName = resolveRightPanelFileIconName(suggestion.path);

  return (
    <button
      type="button"
      id={id}
      data-panel-new-tab-item=""
      role="option"
      aria-selected={isActive}
      onClick={handleSelect}
      onMouseEnter={onActivate}
      onFocus={onActivate}
      title={getFileSearchResultTitle(suggestion)}
      className={cn(
        "w-full scroll-mt-7 rounded px-2 py-1.5 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        LIST_HOVER_TRANSITION,
        COARSE_POINTER_TEXT_SM_CLASS,
        isActive ? "bg-state-active" : "hover:bg-state-hover",
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <Icon
          name={iconName}
          className={cn(
            COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS,
            "text-muted-foreground",
          )}
          aria-hidden
        />
        <span className="truncate">{suggestion.name}</span>
        {secondaryDirectory !== null ? (
          <TruncateStart className="text-muted-foreground [flex-shrink:9999]">
            {secondaryDirectory}
          </TruncateStart>
        ) : null}
      </div>
    </button>
  );
}

function HostPathResultRow({
  id,
  path,
  isActive,
  onActivate,
  onSelect,
}: HostPathResultRowProps) {
  const handleSelect = useCallback(() => {
    onSelect(path);
  }, [onSelect, path]);
  const directory = directoryFromPath(path);

  return (
    <LauncherTile
      id={id}
      isActive={isActive}
      onActivate={onActivate}
      onSelect={handleSelect}
      title={path}
    >
      <span className={LAUNCHER_ROW_ICON_CLASS}>
        <Icon
          name={resolveRightPanelFileIconName(path)}
          className={COARSE_POINTER_COMPACT_ICON_SIZE_CLASS}
          aria-hidden
        />
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className="truncate text-foreground">
          {getFileNameFromPath({ path })}
        </span>
        {directory ? (
          <TruncateStart className="text-muted-foreground [flex-shrink:9999]">
            {directory}
          </TruncateStart>
        ) : null}
      </span>
    </LauncherTile>
  );
}

function ActionResultRow({
  action,
  isActive,
  onActivate,
}: ActionResultRowProps) {
  return (
    <LauncherTile
      id={action.id}
      isActive={isActive}
      onActivate={onActivate}
      onSelect={action.onSelect}
      disabled={action.disabled}
    >
      <span className={LAUNCHER_ROW_ICON_CLASS}>{action.icon}</span>
      <span className="min-w-0 flex-1 truncate text-foreground">
        {action.label}
      </span>
      <AppCommandShortcutHint shortcut={action.shortcut} />
    </LauncherTile>
  );
}

function RecentResultRow({
  id,
  item,
  scopeLabel,
  isActive,
  nowMs,
  onActivate,
  onSelect,
}: RecentResultRowProps) {
  const handleSelect = useCallback(() => {
    onSelect(item);
  }, [item, onSelect]);
  const iconName = resolveRightPanelFileIconName(item.path);
  const name = getFileNameFromPath({ path: item.path });
  const directory = directoryFromPath(item.path);
  const relativeTime = formatRelativeTime({
    timestamp: item.openedAt,
    now: nowMs,
  });

  return (
    <LauncherTile
      id={id}
      isActive={isActive}
      onActivate={onActivate}
      onSelect={handleSelect}
      title={scopeLabel ? `${scopeLabel}: ${item.path}` : item.path}
    >
      <span className={LAUNCHER_ROW_ICON_CLASS}>
        <Icon
          name={iconName}
          className={COARSE_POINTER_COMPACT_ICON_SIZE_CLASS}
          aria-hidden
        />
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className="truncate text-foreground">{name}</span>
        {scopeLabel ? (
          <span className="max-w-[45%] truncate text-muted-foreground">
            {scopeLabel}
          </span>
        ) : null}
        {directory ? (
          <TruncateStart className="text-muted-foreground [flex-shrink:9999]">
            {directory}
          </TruncateStart>
        ) : null}
      </span>
      <LauncherRowTrailing idle={relativeTime} isActive={isActive} />
    </LauncherTile>
  );
}

function ShowMoreToggle({
  isExpanded,
  onToggle,
  showMoreCount,
}: ShowMoreToggleProps) {
  return (
    <button
      type="button"
      data-panel-new-tab-item=""
      aria-expanded={isExpanded}
      onClick={onToggle}
      className={cn(
        "ml-1.5 mt-0.5 inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground",
        COARSE_POINTER_TEXT_SM_CLASS,
      )}
    >
      <Icon
        name="ChevronDown"
        className={cn(
          COARSE_POINTER_COMPACT_ICON_SIZE_CLASS,
          "transition-transform",
          isExpanded && "rotate-180",
        )}
        aria-hidden
      />
      <span>{isExpanded ? "Show less" : `Show ${showMoreCount} more`}</span>
    </button>
  );
}

export function NewTabFileSearch({
  projectId,
  environmentId,
  hostId,
  hostPathHostId = null,
  currentThreadId,
  autoFocus,
  actions,
  initialQuery = "",
  onAutoFocusHandled,
  onSelect,
  recentItemsThreadId,
  worktrees,
  showFileSearch = true,
}: NewTabFileSearchProps) {
  const quickOpenShortcut = useAppCommandShortcut("file.quickOpen");
  const inputRef = useRef<HTMLInputElement>(null);
  const focusFrameRef = useRef<number | null>(null);
  const listboxId = useId();
  const isPointerCoarse = usePointerCoarse();
  const [query, setQuery] = useState(initialQuery);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [isRecentExpanded, setIsRecentExpanded] = useState(false);
  const [nowMs] = useState(() => Date.now());
  const defaultRecentItemsThreadId =
    currentThreadId.length > 0 ? currentThreadId : null;
  const recentItemsStorageThreadId =
    recentItemsThreadId === undefined
      ? defaultRecentItemsThreadId
      : recentItemsThreadId;
  const storedItems = useThreadRecentItems(recentItemsStorageThreadId);
  const trimmedQuery = query.trim();
  const hasQuery = trimmedQuery.length > 0;
  const {
    suggestions,
    isLoading,
    fileSearchError,
    isDebouncing,
    isUnavailable,
  } = useFileSearchSuggestions({
    projectId,
    query,
    limit: FILE_SEARCH_LIMIT,
    environmentId,
    hostId,
    currentThreadId,
  });
  const homeDirectoryQuery = useHostDirectory(
    trimmedQuery.startsWith(HOME_PATH_PREFIX) ? hostPathHostId : null,
    null,
  );
  const hostPath =
    hostPathHostId === null
      ? null
      : parseTypedHostPath(
          trimmedQuery,
          homeDirectoryQuery.data?.directory ?? null,
        );
  const matchedActions = useMemo(
    () => matchNewTabActions(actions, trimmedQuery),
    [actions, trimmedQuery],
  );
  const searchSuggestions = useMemo(
    () => (hasQuery ? suggestions : []),
    [hasQuery, suggestions],
  );
  const { data: hosts } = useHosts({
    enabled:
      !hasQuery &&
      storedItems.some(
        (item) => item.source === "host" && item.hostId !== null,
      ),
  });
  const recentItems = useMemo(() => {
    const entries: FileSearchSectionEntry[] = [];
    for (const item of storedItems) {
      let scopeLabel = null;
      if (item.source === "workspace" && item.environmentId !== undefined) {
        const worktree = worktrees?.find(
          (candidate) => candidate.id === item.environmentId,
        );
        if (!worktree || worktree.unavailableLabel !== null) continue;
        scopeLabel = worktree.tag;
      } else if (item.source === "host" && item.hostId !== null) {
        scopeLabel =
          hosts?.find((host) => host.id === item.hostId)?.name ?? item.hostId;
      }
      entries.push({ kind: "recent", item, scopeLabel });
    }
    return entries;
  }, [storedItems, worktrees, hosts]);
  const recentEntries = useMemo(() => {
    if (hasQuery) return [];
    return isRecentExpanded
      ? recentItems
      : recentItems.slice(0, THREAD_RECENT_ITEMS_VISIBLE_LIMIT);
  }, [hasQuery, isRecentExpanded, recentItems]);
  const sections = useMemo(
    () =>
      groupFileSearchSections({
        actions: matchedActions,
        hostPath,
        recentEntries,
        suggestions: searchSuggestions,
      }),
    [hostPath, matchedActions, recentEntries, searchSuggestions],
  );
  const navigableEntries = useMemo(
    () =>
      sections.flatMap((section) =>
        section.items.flatMap(({ entry, index }) =>
          index >= 0 ? [entry] : [],
        ),
      ),
    [sections],
  );
  const navigableEntriesKey = navigableEntries
    .map(getFileSearchEntryId)
    .join("\n");
  const [activeIndexEntriesKey, setActiveIndexEntriesKey] = useState<
    string | null
  >(null);
  if (activeIndexEntriesKey !== navigableEntriesKey) {
    setActiveIndexEntriesKey(navigableEntriesKey);
    setActiveIndex(navigableEntriesKey.length > 0 ? 0 : -1);
  }
  const activeEntry = useMemo(
    () =>
      activeIndex >= 0 && activeIndex < navigableEntries.length
        ? (navigableEntries[activeIndex] ?? null)
        : null,
    [activeIndex, navigableEntries],
  );

  useEffect(
    () => () => {
      if (focusFrameRef.current !== null) {
        cancelAnimationFrame(focusFrameRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    if (!autoFocus) return;

    if (focusFrameRef.current !== null) {
      cancelAnimationFrame(focusFrameRef.current);
      focusFrameRef.current = null;
    }

    if (isPointerCoarse) {
      onAutoFocusHandled();
      return;
    }

    inputRef.current?.focus({ preventScroll: true });
    focusFrameRef.current = requestAnimationFrame(() => {
      focusFrameRef.current = null;
      inputRef.current?.focus({ preventScroll: true });
    });
    onAutoFocusHandled();
  }, [autoFocus, isPointerCoarse, onAutoFocusHandled]);

  const handleFileSelect = useCallback(
    (suggestion: FilePathSearchSuggestion) => {
      onSelect({ source: suggestion.source, path: suggestion.path });
    },
    [onSelect],
  );

  const handleHostPathSelect = useCallback(
    (path: string) => {
      onSelect({ source: "host", path });
    },
    [onSelect],
  );

  const handleRecentSelect = useCallback(
    (item: ThreadRecentItem) => {
      onSelect(threadRecentTarget(item));
    },
    [onSelect],
  );

  const handleToggleRecentExpanded = useCallback(() => {
    setIsRecentExpanded((current) => !current);
  }, []);

  const handleLauncherKeyDown = useCallback<LauncherKeyDownHandler>(
    (event) => {
      if (navigableEntries.length === 0) {
        return;
      }

      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((current) => (current + 1) % navigableEntries.length);
        return;
      }

      if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((current) =>
          current <= 0 ? navigableEntries.length - 1 : current - 1,
        );
        return;
      }

      if (isNonImeKey(event, "Enter") && activeEntry) {
        event.preventDefault();
        if (activeEntry.kind === "action") {
          activeEntry.action.onSelect();
          return;
        }
        if (activeEntry.kind === "host-path") {
          handleHostPathSelect(activeEntry.path);
          return;
        }
        if (activeEntry.kind === "recent") {
          handleRecentSelect(activeEntry.item);
          return;
        }
        if (activeEntry.kind === "suggestion") {
          handleFileSelect(activeEntry.suggestion);
        }
      }
    },
    [
      activeEntry,
      handleFileSelect,
      handleHostPathSelect,
      handleRecentSelect,
      navigableEntries.length,
    ],
  );

  const activeEntryId = activeEntry
    ? getFileSearchEntryId(activeEntry)
    : undefined;
  const hasListbox = !isUnavailable && navigableEntries.length > 0;
  const searchLabel =
    actions.length > 0 ? "Search files and actions" : "Search files";

  const idleActions = <NewTabActions actions={actions} />;

  if (!showFileSearch) {
    return <div className="flex min-w-0 flex-col gap-3">{idleActions}</div>;
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="relative min-w-0">
        <Icon
          name="Search"
          className={cn(
            "pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground",
            COARSE_POINTER_ICON_SIZE_CLASS,
          )}
        />
        <Input
          ref={inputRef}
          data-panel-new-tab-item=""
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={handleLauncherKeyDown}
          disabled={isUnavailable}
          role="combobox"
          aria-label={
            quickOpenShortcut
              ? `${searchLabel} (${quickOpenShortcut.label})`
              : searchLabel
          }
          aria-keyshortcuts={quickOpenShortcut?.ariaKeyshortcuts}
          aria-autocomplete="list"
          aria-expanded={hasListbox}
          aria-controls={hasListbox ? listboxId : undefined}
          aria-activedescendant={hasListbox ? activeEntryId : undefined}
          placeholder={isUnavailable ? "No searchable source" : searchLabel}
          className={cn(
            "h-8 pl-8 pr-8 focus-visible:border-input focus-visible:ring-0 max-md:pointer-coarse:h-10",
            COARSE_POINTER_TEXT_SM_CLASS,
          )}
        />
        {isDebouncing ? (
          <ActivityMotion
            motion="spin"
            icon="Spinner"
            className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
            iconClassName={COARSE_POINTER_COMPACT_ICON_SIZE_CLASS}
          />
        ) : null}
      </div>
      {hasQuery ? null : idleActions}
      {isUnavailable ? (
        <FileSearchMessage
          iconName="FileQuestion"
          message="No searchable source is available."
        />
      ) : (
        <NewTabResults
          activeIndex={activeIndex}
          hasQuery={hasQuery}
          searchError={fileSearchError}
          isLoading={isLoading}
          listboxId={listboxId}
          nowMs={nowMs}
          onActivateIndex={setActiveIndex}
          onSuggestionSelect={handleFileSelect}
          onHostPathSelect={handleHostPathSelect}
          onRecentSelect={handleRecentSelect}
          recent={{
            count: recentItems.length,
            showMoreCount: Math.max(
              0,
              recentItems.length - THREAD_RECENT_ITEMS_VISIBLE_LIMIT,
            ),
            isExpanded: isRecentExpanded,
            toggleVisible:
              !hasQuery &&
              recentItems.length > THREAD_RECENT_ITEMS_VISIBLE_LIMIT,
            emptyHintVisible: !hasQuery && recentItems.length === 0,
            onToggleExpanded: handleToggleRecentExpanded,
          }}
          sections={sections}
        />
      )}
    </div>
  );
}

interface NewTabRecentState {
  count: number;
  showMoreCount: number;
  isExpanded: boolean;
  toggleVisible: boolean;
  emptyHintVisible: boolean;
  onToggleExpanded: () => void;
}

interface NewTabResultsProps {
  activeIndex: number;
  hasQuery: boolean;
  searchError: boolean;
  isLoading: boolean;
  listboxId: string;
  nowMs: number;
  onActivateIndex: (index: number) => void;
  onSuggestionSelect: (suggestion: FilePathSearchSuggestion) => void;
  onHostPathSelect: (path: string) => void;
  onRecentSelect: (item: ThreadRecentItem) => void;
  recent: NewTabRecentState;
  sections: readonly FileSearchSection[];
}

function NewTabResults({
  activeIndex,
  hasQuery,
  searchError,
  isLoading,
  listboxId,
  nowMs,
  onActivateIndex,
  onSuggestionSelect,
  onHostPathSelect,
  onRecentSelect,
  recent,
  sections,
}: NewTabResultsProps) {
  const showFilesSection = sections.some((section) => section.kind === "files");
  const showLoading = isLoading && !showFilesSection;
  const showError = searchError && !showFilesSection && !showLoading;
  const showNoSearchResults =
    hasQuery && !showFilesSection && !showLoading && !showError;
  const showSearchMessage = showLoading || showError || showNoSearchResults;
  const hasRecentSectionPredecessor = !hasQuery && showSearchMessage;
  const showEmptyMessage =
    sections.length === 0 &&
    !recent.emptyHintVisible &&
    !showLoading &&
    !showError;

  if (showEmptyMessage) {
    return (
      <FileSearchMessage
        iconName={hasQuery ? "FileQuestion" : "File"}
        message={
          hasQuery ? "No results match your search." : "Type to search files."
        }
      />
    );
  }

  const searchMessage = showSearchMessage ? (
    <FileSearchMessage
      iconName={
        showError ? "AlertCircle" : showLoading ? "Spinner" : "FileQuestion"
      }
      spinning={showLoading}
      message={
        showError
          ? "Search failed."
          : showLoading
            ? "Searching files..."
            : "No files match your search."
      }
    />
  ) : null;

  return (
    <div className="pb-1">
      {hasQuery ? null : searchMessage}

      {sections.length > 0 ? (
        <div id={listboxId} role="listbox" aria-label="Search results">
          {sections.map((section, sectionIndex) => {
            const spaced = sectionIndex > 0 || hasRecentSectionPredecessor;
            return (
              <section
                key={section.kind}
                role="group"
                aria-label={FILE_SEARCH_SECTION_LABELS[section.kind]}
                className={cn(spaced && "mt-3")}
              >
                <LauncherSectionHeader
                  label={FILE_SEARCH_SECTION_LABELS[section.kind]}
                  count={
                    section.kind === "recent" && recent.count > 0
                      ? recent.count
                      : undefined
                  }
                  sticky
                  className={spaced ? "pt-2" : undefined}
                />
                <div className="flex flex-col gap-px">
                  {section.items.map(({ entry, index }) => {
                    const id = getFileSearchEntryId(entry);
                    const isActive = index >= 0 && index === activeIndex;
                    const onActivate = () => onActivateIndex(index);
                    if (entry.kind === "action") {
                      return (
                        <ActionResultRow
                          key={id}
                          action={entry.action}
                          isActive={isActive}
                          onActivate={onActivate}
                        />
                      );
                    }
                    if (entry.kind === "host-path") {
                      return (
                        <HostPathResultRow
                          key={id}
                          id={id}
                          path={entry.path}
                          isActive={isActive}
                          onActivate={onActivate}
                          onSelect={onHostPathSelect}
                        />
                      );
                    }
                    if (entry.kind === "suggestion") {
                      return (
                        <FileResultRow
                          key={id}
                          id={id}
                          suggestion={entry.suggestion}
                          isActive={isActive}
                          onActivate={onActivate}
                          onSelect={onSuggestionSelect}
                        />
                      );
                    }
                    return (
                      <RecentResultRow
                        key={id}
                        id={id}
                        item={entry.item}
                        scopeLabel={entry.scopeLabel}
                        isActive={isActive}
                        nowMs={nowMs}
                        onActivate={onActivate}
                        onSelect={onRecentSelect}
                      />
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      ) : null}

      {hasQuery && searchMessage ? (
        <div className={cn(sections.length > 0 && "mt-3")}>{searchMessage}</div>
      ) : null}

      {recent.emptyHintVisible ? (
        <section className={cn(hasRecentSectionPredecessor && "mt-3")}>
          <LauncherSectionHeader
            label={FILE_SEARCH_SECTION_LABELS.recent}
            sticky
            className={hasRecentSectionPredecessor ? "pt-2" : undefined}
          />
          <EmptyStatePanel className={cn("py-4", COARSE_POINTER_TEXT_SM_CLASS)}>
            Plans, mockups, and files you open will show up here.
          </EmptyStatePanel>
        </section>
      ) : null}

      {recent.toggleVisible ? (
        <ShowMoreToggle
          isExpanded={recent.isExpanded}
          onToggle={recent.onToggleExpanded}
          showMoreCount={recent.showMoreCount}
        />
      ) : null}
    </div>
  );
}
