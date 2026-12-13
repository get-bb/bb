import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  experimental_useCanOpenFileExternally as useCanOpenFileExternally,
  type ExperimentalLiveFileTarget,
} from "@get-bb/plugin-sdk/app";
import { getDiffShadowRoots } from "@bb/shared-ui/git-diff/patch-text";
import type { DiffPresentation } from "@bb/shared-ui/git-diff/renderers";
import type { RequestDiffFileContents } from "@bb/shared-ui/git-diff/card-body";
import { EmptyStatePanel } from "@bb/shared-ui/empty-state";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  locateGitDiffRepoPath,
  type DiffFileEntry,
  type DiffPatchEntry,
  type GitDiffRepo,
  type WorkspaceDiffTarget,
} from "../../contract.js";
import { type DiffFileFilters, filterDiffFiles } from "./diff-file-filters.js";
import {
  type DiffPatchState,
  useDiffPatchStates,
  useDiffViewedRevisions,
  useSetDiffFileViewed,
} from "./diff-data.js";
import { resolveGitFilePathRoot } from "../file-target.js";
import { DiffFileCard } from "./DiffFileCard.js";
import {
  DIFF_CARD_HEADER_HEIGHT_PX,
  type DiffFileCardUiState,
  estimateCardHeight,
  readDiffFileCardState,
  resolveCardCollapsed,
  resolveDiffFileCardInitialState,
  useDiffFileCardStates,
  writeDiffFileCardStates,
} from "./diffFilesStore.js";

const DIFF_FILES_OVERSCAN = 4;
const DIFF_FILES_GAP_PX = 8;
const DIFF_FILES_SCROLL_SLOT_CLASS =
  "min-h-0 flex-1 overflow-x-hidden overflow-y-auto";

function captureDiffLine(panel: HTMLElement) {
  if (panel.scrollTop === 0) return null;
  const viewport = panel.getBoundingClientRect();
  const top = viewport.top + DIFF_CARD_HEADER_HEIGHT_PX;
  for (const root of getDiffShadowRoots(panel)) {
    const bounds = root.host.getBoundingClientRect();
    if (bounds.top > top || bounds.bottom <= top) continue;
    const row = root.host.closest<HTMLElement>("[data-index]");
    if (!row) continue;
    for (const line of root.querySelectorAll<HTMLElement>(
      "[data-line][data-line-index]",
    )) {
      const lineTop = line.getBoundingClientRect().top;
      if (lineTop >= top && lineTop < viewport.bottom) {
        return { root, row, lineIndex: line.dataset.lineIndex, lineTop };
      }
    }
  }
  return null;
}

interface DiffFilesPanelProps {
  environmentId: string;
  target: WorkspaceDiffTarget;
  diffIdentity: string;
  files: readonly DiffFileEntry[];
  repos: readonly GitDiffRepo[];
  fileFilter: string;
  filters: DiffFileFilters;
  initialPatches: readonly DiffPatchEntry[];
  presentation: DiffPresentation;
  ignoreWhitespace: boolean;
  isPlaceholder: boolean;
  isLive: boolean;
  filePathRoot?: string | null;
  resolveFileTarget: (path: string) => ExperimentalLiveFileTarget;
  scrollToPath?: string | null;
  onScrolledToPath?: () => void;
  onOpenFileInEditor?: (path: string) => void;
  onOpenFilePreview?: (path: string) => void;
  onRequestFileContents?: RequestDiffFileContents;
}

export function DiffFilesPanel({
  environmentId,
  target,
  diffIdentity,
  files,
  repos,
  fileFilter,
  filters,
  initialPatches,
  presentation,
  ignoreWhitespace,
  isPlaceholder,
  isLive,
  filePathRoot,
  resolveFileTarget,
  scrollToPath,
  onScrolledToPath,
  onOpenFileInEditor,
  onOpenFilePreview,
  onRequestFileContents,
}: DiffFilesPanelProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const paths = useMemo(() => files.map((file) => file.path), [files]);
  const {
    viewedRevisionByPath,
    isLoaded: isViewedLoaded,
    isFetching: isViewedFetching,
  } = useDiffViewedRevisions({ environmentId, target, paths, enabled: isLive });

  useEffect(() => {
    if (!isViewedLoaded) return;
    const updates: [string, DiffFileCardUiState][] = [];
    for (const entry of files) {
      const current =
        readDiffFileCardState(diffIdentity, entry.path) ??
        resolveDiffFileCardInitialState({ entry, fileCount: files.length });
      const viewedRevision =
        viewedRevisionByPath.get(entry.path) === entry.revision
          ? entry.revision
          : null;
      if (current.viewedRevision !== viewedRevision) {
        updates.push([
          entry.path,
          {
            collapsed:
              viewedRevision !== null
                ? true
                : current.viewedRevision !== entry.revision
                  ? false
                  : current.collapsed,
            viewedRevision,
          },
        ]);
      }
    }
    writeDiffFileCardStates(diffIdentity, updates);
  }, [diffIdentity, files, isViewedLoaded, viewedRevisionByPath]);

  const setViewed = useSetDiffFileViewed({ environmentId, target, paths });

  const visibleFiles = useMemo(
    () => filterDiffFiles(files, fileFilter, filters, viewedRevisionByPath),
    [files, fileFilter, filters, viewedRevisionByPath],
  );

  const repoHeaders = useMemo(
    () => buildRepoHeaders(repos, visibleFiles),
    [repos, visibleFiles],
  );

  const cardStates = useDiffFileCardStates(diffIdentity);
  const isCardCollapsed = (entry: DiffFileEntry) =>
    resolveCardCollapsed(
      cardStates.get(entry.path) ?? null,
      entry,
      files.length,
    );

  const virtualizer = useVirtualizer({
    count: visibleFiles.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => {
      const entry = visibleFiles[index];
      if (!entry) {
        return 0;
      }
      return (
        estimateCardHeight({ entry, collapsed: isCardCollapsed(entry) }) +
        DIFF_FILES_GAP_PX
      );
    },
    getItemKey: (index) => {
      const entry = visibleFiles[index];
      if (!entry) {
        return index;
      }
      return `${isCardCollapsed(entry) ? "collapsed" : "expanded"}:${entry.path}`;
    },
    overscan: DIFF_FILES_OVERSCAN,
  });

  const virtualItems = virtualizer.getVirtualItems();
  const { startIndex, endIndex } = virtualizer.range ?? {
    startIndex: 0,
    endIndex: -1,
  };
  const visible: string[] = [];
  const overscan: string[] = [];
  for (const item of virtualItems) {
    const entry = visibleFiles[item.index];
    if (!entry || entry.loadMode !== "auto") {
      continue;
    }
    if (item.index >= startIndex && item.index <= endIndex) {
      visible.push(entry.path);
    } else {
      overscan.push(entry.path);
    }
  }
  const requestKey = [...visible, ...overscan].join("\n");
  const requestedPaths = useMemo(
    () => (requestKey === "" ? [] : requestKey.split("\n")),
    [requestKey],
  );

  const { getPatchState, loadPath, retry } = useDiffPatchStates({
    environmentId,
    target,
    ignoreWhitespace,
    files,
    initialPatches,
    requestedPaths,
    enabled: isLive,
  });

  const anchor = useRef<string | ReturnType<typeof captureDiffLine>>(null);
  const previousFilters = useRef({ fileFilter, filters });
  const cancelAlignment = () => {
    anchor.current = null;
    if (scrollToPath) onScrolledToPath?.();
  };

  useLayoutEffect(() => {
    const panel = scrollRef.current;
    return () => {
      if (panel && !anchor.current) anchor.current = captureDiffLine(panel);
    };
  }, [presentation.view]);

  useLayoutEffect(() => {
    const panel = scrollRef.current;
    const before = previousFilters.current;
    previousFilters.current = { fileFilter, filters };
    if (!panel || !isLive || isPlaceholder) {
      anchor.current = null;
      return;
    }

    if (scrollToPath) {
      if (fileFilter || (!filters.showViewed && isViewedFetching)) return;
      anchor.current = scrollToPath;
    } else if (fileFilter !== before.fileFilter || filters !== before.filters) {
      anchor.current = null;
      if (fileFilter !== before.fileFilter) panel.scrollTop = 0;
      return;
    }

    const saved = anchor.current;
    if (!saved) return;
    if (typeof saved === "string") {
      const index = visibleFiles.findIndex((entry) => entry.path === saved);
      if (index < 0) {
        anchor.current = null;
        return;
      }
      const offset = virtualizer.getOffsetForIndex(index, "start")?.[0];
      if (offset === undefined) return;
      if (panel.scrollTop !== offset) panel.scrollTop = offset;
      if (scrollToPath) onScrolledToPath?.();
      return;
    }

    const item = virtualItems.find(
      (item) => item.index === Number(saved.row.dataset.index),
    );
    if (item && item.size !== saved.row.offsetHeight) return;
    anchor.current = null;
    if (!panel.contains(saved.root.host)) return;
    const line = saved.root.querySelector(
      `[data-line][data-line-index="${saved.lineIndex}"]`,
    );
    if (line) {
      panel.scrollTop += line.getBoundingClientRect().top - saved.lineTop;
    }
  });

  const beforeShrink = useCallback(
    (entry: DiffFileEntry, reason: "collapse" | "viewed") => {
      anchor.current = null;
      if (reason === "viewed" && filters.showViewed) return;
      const panel = scrollRef.current;
      const row = virtualizer
        .getVirtualItems()
        .find((item) => visibleFiles[item.index] === entry);
      if (panel && row && row.start < panel.scrollTop) {
        panel.scrollTop = row.start;
      }
    },
    [filters.showViewed, virtualizer, visibleFiles],
  );

  const viewportProps = {
    ref: scrollRef,
    className: cn(DIFF_FILES_SCROLL_SLOT_CLASS, "px-4 pb-3"),
    onWheelCapture: cancelAlignment,
    onPointerDownCapture: cancelAlignment,
    onTouchStartCapture: cancelAlignment,
    onKeyDownCapture: cancelAlignment,
  };
  if (visibleFiles.length === 0) {
    return (
      <div {...viewportProps}>
        <EmptyStatePanel className="rounded-lg">
          No changed files match the current filters.
        </EmptyStatePanel>
      </div>
    );
  }

  return (
    <div {...viewportProps}>
      <div
        className="relative w-full"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {virtualItems.map((item) => {
          const entry = visibleFiles[item.index];
          if (!entry) {
            return null;
          }
          const repoHeader = repoHeaders.get(item.index);
          return (
            <div
              key={entry.path}
              data-index={item.index}
              ref={virtualizer.measureElement}
              className="absolute left-0 w-full"
              style={{
                top: item.start,
                paddingBottom: DIFF_FILES_GAP_PX,
              }}
            >
              {repoHeader === undefined ? null : (
                <DiffRepoHeader header={repoHeader} />
              )}
              <DiffFileRow
                environmentId={environmentId}
                entry={entry}
                repos={repos}
                diffIdentity={diffIdentity}
                fileCount={files.length}
                collapsed={isCardCollapsed(entry)}
                presentation={presentation}
                ignoreWhitespace={ignoreWhitespace}
                isViewed={
                  viewedRevisionByPath.get(entry.path) === entry.revision
                }
                isViewedDisabled={!isViewedLoaded}
                beforeShrink={beforeShrink}
                setViewed={setViewed}
                filePathRoot={filePathRoot}
                resolveFileTarget={resolveFileTarget}
                patchState={getPatchState(entry.path)}
                loadPath={loadPath}
                retry={retry}
                onOpenFileInEditor={onOpenFileInEditor}
                onOpenFilePreview={onOpenFilePreview}
                onRequestFileContents={onRequestFileContents}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface DiffRepoHeaderModel {
  name: string;
  rootPath: string;
  fileCount: number;
}

function repoDisplayName(repo: GitDiffRepo): string {
  if (repo.label.length > 0) return repo.label;
  return repo.rootPath.split(/[\\/]/u).filter(Boolean).at(-1) ?? repo.rootPath;
}

function buildRepoHeaders(
  repos: readonly GitDiffRepo[],
  visibleFiles: readonly DiffFileEntry[],
): Map<number, DiffRepoHeaderModel> {
  const headers = new Map<number, DiffRepoHeaderModel>();
  if (repos.length < 2) return headers;
  const byRepo = new Map<GitDiffRepo, { index: number; count: number }>();
  visibleFiles.forEach((entry, index) => {
    const located = locateGitDiffRepoPath(repos, entry.path);
    if (located === null) return;
    const current = byRepo.get(located.repo);
    if (current === undefined) byRepo.set(located.repo, { index, count: 1 });
    else current.count += 1;
  });
  for (const [repo, { index, count }] of byRepo) {
    headers.set(index, {
      name: repoDisplayName(repo),
      rootPath: repo.rootPath,
      fileCount: count,
    });
  }
  return headers;
}

function DiffRepoHeader({ header }: { header: DiffRepoHeaderModel }) {
  return (
    <div
      className="flex min-w-0 items-baseline gap-2 pt-2 pb-1.5"
      title={header.rootPath}
      data-repo-header={header.rootPath}
    >
      <span className="min-w-0 truncate text-xs font-semibold text-foreground">
        {header.name}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground">
        {header.fileCount === 1 ? "1 file" : `${header.fileCount} files`}
      </span>
    </div>
  );
}

interface DiffFileRowProps {
  environmentId: string;
  entry: DiffFileEntry;
  repos: readonly GitDiffRepo[];
  diffIdentity: string;
  fileCount: number;
  collapsed: boolean;
  presentation: DiffPresentation;
  ignoreWhitespace: boolean;
  isViewed: boolean;
  isViewedDisabled: boolean;
  beforeShrink: (entry: DiffFileEntry, reason: "collapse" | "viewed") => void;
  setViewed: (entry: DiffFileEntry, viewed: boolean) => void;
  filePathRoot?: string | null;
  resolveFileTarget: (path: string) => ExperimentalLiveFileTarget;
  patchState: DiffPatchState;
  loadPath: (path: string) => void;
  retry: (path: string) => void;
  onOpenFileInEditor?: (path: string) => void;
  onOpenFilePreview?: (path: string) => void;
  onRequestFileContents?: RequestDiffFileContents;
}

function DiffFileRow({
  environmentId,
  entry,
  repos,
  diffIdentity,
  fileCount,
  collapsed,
  presentation,
  ignoreWhitespace,
  isViewed,
  isViewedDisabled,
  beforeShrink,
  setViewed,
  filePathRoot,
  resolveFileTarget,
  patchState,
  loadPath,
  retry,
  onOpenFileInEditor,
  onOpenFilePreview,
  onRequestFileContents,
}: DiffFileRowProps) {
  const canOpenFileExternally = useCanOpenFileExternally(
    resolveFileTarget(entry.path),
  );

  const handleToggleCollapsed = useCallback(() => {
    const current =
      readDiffFileCardState(diffIdentity, entry.path) ??
      resolveDiffFileCardInitialState({ entry, fileCount });
    if (!current.collapsed) beforeShrink(entry, "collapse");
    writeDiffFileCardStates(diffIdentity, [
      [entry.path, { ...current, collapsed: !current.collapsed }],
    ]);
  }, [beforeShrink, diffIdentity, entry, fileCount]);

  const handleLoadPatch = useCallback(() => {
    loadPath(entry.path);
  }, [entry.path, loadPath]);

  const handleRetry = useCallback(() => {
    retry(entry.path);
  }, [entry.path, retry]);

  const handleViewedChange = useCallback(
    (viewed: boolean) => {
      if (viewed) beforeShrink(entry, "viewed");
      setViewed(entry, viewed);
    },
    [beforeShrink, entry, setViewed],
  );

  return (
    <DiffFileCard
      entry={entry}
      presentation={presentation}
      ignoreWhitespace={ignoreWhitespace}
      isViewed={isViewed}
      isViewedDisabled={isViewedDisabled}
      onViewedChange={handleViewedChange}
      filePathRoot={resolveGitFilePathRoot({
        path: entry.path,
        repos,
        workspacePath: filePathRoot ?? null,
      })}
      isCollapsed={collapsed}
      onToggleCollapsed={handleToggleCollapsed}
      patchState={patchState}
      onLoadPatch={handleLoadPatch}
      onRetry={handleRetry}
      onOpenFileInEditor={
        canOpenFileExternally ? onOpenFileInEditor : undefined
      }
      onOpenFilePreview={onOpenFilePreview}
      onRequestFileContents={onRequestFileContents}
    />
  );
}
