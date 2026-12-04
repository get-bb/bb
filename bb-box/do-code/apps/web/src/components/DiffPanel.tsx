import { RefreshIcon } from "~/components/common/RefreshIcon";
import type { FileDiffContentsLoader, FileDiffMetadata } from "@pierre/diffs";
import type { ScopedThreadRef, RunId } from "@do-code/shared/types";
import type { TurnDiffSummary } from "../types";
import {
  ArrowRightIcon,
  Columns2Icon,
  EllipsisIcon,
  Rows3Icon,
} from "~/lib/icons";
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
} from "~/lib/iconNodes";
import * as Schema from "effect/Schema";
import { useEffect, useRef, useState } from "react";
import { useCodeViewFileReveal } from "./diffs/useCodeViewFileReveal";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { type DraftId } from "../composerDraftStore";
import { openDiffFilePrimaryAction } from "../diffFileActions";
import type { CheckpointDiffState } from "~/model/state/threads";
import { cn } from "~/lib/utils";
import {
  selectThreadDiffPanelSelection,
  useDiffPanelSessionStore,
  useDiffPanelStore,
} from "../diffPanelStore";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useRenderedAppearance } from "../hooks/useTheme";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  buildFileDiffContentVersion,
  buildFileDiffIdentityKey,
  getDiffCollapseIconClassName,
  getDiffLineStat,
  resolveDiffThemeName,
  resolveFileDiffPath,
} from "../lib/diffRendering";
import { getRenderablePatch } from "../lib/renderablePatch";
import { PREFERRED_HIGHLIGHTER } from "../lib/syntaxHighlighting";
import {
  areAllDiffFilesCollapsed,
  toggleAllDiffFiles,
} from "../lib/diffCollapse";
import { useWorkspaceMutationRefresh } from "../hooks/useWorkspaceMutationRefresh";
import { useProject, useQuietThreadShell } from "../state/entities";
import { useClientSettings, updateClientSettings } from "../hooks/useSettings";
import { formatShortTimestamp } from "../timestampFormat";
import { DiffFilePathCopyButton } from "./DiffFilePathCopyButton";
import { useWarmDiffWorkerPool } from "./DiffWorkerPoolProvider"; // do-code
import {
  DiffPanelLoadingState,
  DiffPanelShell,
  type DiffPanelMode,
} from "./DiffPanelShell";
import { DiffStatLabel } from "./chat/DiffStatLabel";
import {
  AnnotatableCodeView,
  type AnnotatableCodeViewHandle,
} from "./diffs/AnnotatableCodeView";
import { DiffFileTree } from "./diffs/DiffFileTree";
import { diffFileTreeEntries } from "./diffs/diffFileTree.logic";
import { MorphIcon } from "~/components/MorphIcon";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuDivider,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSubMenu,
} from "@astryxdesign/core/DropdownMenu";
import { Banner } from "@astryxdesign/core/Banner";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { IconButton } from "@astryxdesign/core/IconButton";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Toolbar } from "@astryxdesign/core/Toolbar";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { useEnvironmentQuery } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import { diffFileContents, placeDiffsAtom } from "../state/review";
import { repositoryStatusAtom } from "../state/vcs";
import {
  buildBaseRefChoices,
  filterBaseRefChoices,
} from "../lib/baseRefChoices";
import { createGitDiffFileContentsLoader } from "../lib/diffFileContents";

import { useReviewFilePatches } from "./diffs/useReviewFilePatches";
import { DiffFileLoadingBoundary } from "./diffs/DiffFileLoadingBoundary";
import { DiffFileStatus } from "./diffs/DiffFileStatus";
import { useThreadRouteRef } from "../hooks/useThreadRouteTarget";

const NO_CHECKPOINT_DIFF: CheckpointDiffState = {
  data: null,
  error: null,
  isPending: false,
};

type DiffThemeType = "light" | "dark";
const AUTOMATIC_BASE_REF = "__automatic_base_ref__";
const NO_TURN_DIFF_SUMMARIES: ReadonlyArray<TurnDiffSummary> = [];
const DIFF_FILE_TREE_STORAGE_KEY = "do-code:diff-file-tree-open";
const fileEntryCache = new WeakMap<
  FileDiffMetadata,
  { fileDiff: FileDiffMetadata; fileKey: string; fileVersion: number }
>();

function getCachedFileEntry(fileDiff: FileDiffMetadata) {
  const cached = fileEntryCache.get(fileDiff);
  if (cached) return cached;
  const entry = {
    fileDiff,
    fileKey: buildFileDiffIdentityKey(fileDiff),
    fileVersion: buildFileDiffContentVersion(fileDiff),
  };
  fileEntryCache.set(fileDiff, entry);
  return entry;
}

const EMPTY_COLLAPSED_DIFF_FILE_KEYS: ReadonlySet<string> = new Set();

function DiffFileCollapseToggle({
  filePath,
  fileKey,
  collapsed,
  unavailable,
  iconClassName,
  onToggle,
}: {
  filePath: string;
  fileKey: string;
  collapsed: boolean;
  unavailable: boolean;
  iconClassName: string;
  onToggle: (fileKey: string) => void;
}) {
  return (
    <IconButton
      label={collapsed ? `Expand ${filePath}` : `Collapse ${filePath}`}
      tooltip={collapsed ? "Expand diff" : "Collapse diff"}
      size="sm"
      variant="ghost"
      aria-expanded={!collapsed}
      isDisabled={unavailable}
      onClick={(event) => {
        event.stopPropagation();
        onToggle(fileKey);
      }}
      icon={
        <MorphIcon
          className={cn("size-4", iconClassName)}
          icon={collapsed ? ChevronRight : ChevronDown}
        />
      }
    />
  );
}

function DiffFileHeaderSuffix({
  filePath,
  hasStat,
  error,
  truncated,
  onRetry,
}: {
  filePath: string;
  hasStat: boolean;
  error: boolean;
  truncated: boolean;
  onRetry: (path: string) => void;
}) {
  return (
    <>
      <DiffFilePathCopyButton filePath={filePath} />
      {hasStat ? (
        <DiffFileStatus
          error={error}
          truncated={truncated}
          retry={() => onRetry(filePath)}
        />
      ) : null}
    </>
  );
}

function DiffPanelEmpty({ title }: { title: string }) {
  return (
    <div className="flex flex-1 items-center justify-center px-5">
      <EmptyState isCompact title={title} />
    </div>
  );
}

interface DiffPanelProps {
  mode?: DiffPanelMode;
  composerDraftTarget: ScopedThreadRef | DraftId;
  workspaceMutationId: string | null;
  visible: boolean;
}

export default function DiffPanel({
  mode = "inline",
  composerDraftTarget,
  workspaceMutationId,
  visible,
}: DiffPanelProps) {
  const resolvedTheme = useRenderedAppearance();
  const settings = useClientSettings((settings) => ({
    diffFilesCollapsed: settings.diffFilesCollapsed,
    diffIgnoreWhitespace: settings.diffIgnoreWhitespace,
    diffLayout: settings.diffLayout,
    timestampFormat: settings.timestampFormat,
    wordWrap: settings.wordWrap,
  }));
  const diffLayout = settings.diffLayout;
  const [wordWrap, setWordWrap] = useState(settings.wordWrap);
  const [diffIgnoreWhitespace, setDiffIgnoreWhitespace] = useState(
    settings.diffIgnoreWhitespace,
  );
  const [fileTreeOpen, setFileTreeOpen] = useLocalStorage(
    DIFF_FILE_TREE_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const [baseRefQuery, setBaseRefQuery] = useState("");
  const [codeViewRevision, setCodeViewRevision] = useState(0);
  const [codeView, setCodeView] = useState<AnnotatableCodeViewHandle | null>(
    null,
  );

  const routeThreadRef = useThreadRouteRef();
  const activeThread = useQuietThreadShell(routeThreadRef);
  const fileAccess = useFilesystemReadAccess();
  const { canReadFiles } = fileAccess;
  const workspaceProject = useProject();
  const activeProject = activeThread ? workspaceProject : null;
  const activeCwd = activeThread?.worktreePath ?? activeProject?.workspaceRoot;
  const activeRepositoryRoot = activeThread?.worktreePath
    ? undefined
    : activeProject?.repositoryIdentity?.rootPath;
  // do-code: the highlighter's code and its workers are started when Diff opens, not after the diff has come.
  useWarmDiffWorkerPool();
  const getDiffFileContents = useAtomCommand(diffFileContents);
  const gitStatusQuery = useEnvironmentQuery(
    activeThread !== null && activeThread !== undefined && activeCwd != null
      ? repositoryStatusAtom(activeCwd, "panel")
      : null,
  );
  const diffSelection = useDiffPanelStore((state) =>
    selectThreadDiffPanelSelection(state.byThreadKey, routeThreadRef),
  );
  const isGitRepo = gitStatusQuery.data?.repository ?? true;
  // do-code: a thread keeps no checkpoints, so no run has a diff of its own.
  const orderedTurnDiffSummaries = NO_TURN_DIFF_SUMMARIES;

  useEffect(() => {
    if (!routeThreadRef || diffSelection.kind !== "turn") return;
    useDiffPanelStore.getState().reconcileTurnSelection(
      routeThreadRef,
      orderedTurnDiffSummaries.map((summary) => summary.runId),
    );
  }, [diffSelection, orderedTurnDiffSummaries, routeThreadRef]);

  const selectedRunId =
    diffSelection.kind === "turn" ? diffSelection.turnId : null;
  const selectedGitScope =
    diffSelection.kind === "unstaged" ? "unstaged" : "branch";
  const selectedBaseRef =
    diffSelection.kind === "branch" ? diffSelection.baseRef : null;
  const selectedFilePath =
    diffSelection.kind === "turn" ? diffSelection.filePath : null;
  const selectedFileRevealRequestId =
    diffSelection.kind === "turn" ? diffSelection.revealRequestId : 0;
  const selectedTurn =
    selectedRunId === null
      ? undefined
      : (orderedTurnDiffSummaries.find(
          (summary) => summary.runId === selectedRunId,
        ) ?? orderedTurnDiffSummaries[0]);
  const selectedCheckpointTurnCount = selectedTurn?.checkpointTurnCount;
  const latestTurn = orderedTurnDiffSummaries[0];
  const selectedScopeLabel =
    selectedRunId === null
      ? selectedGitScope === "unstaged"
        ? "Uncommitted"
        : "Changes"
      : selectedTurn?.runId === latestTurn?.runId
        ? "Latest turn"
        : `Turn ${selectedCheckpointTurnCount ?? "?"}`;
  const reviewSectionId = selectedTurn
    ? `turn:${selectedTurn.runId}`
    : selectedGitScope;
  const collapseScopeKey = routeThreadRef
    ? `${routeThreadRef.threadId}:${reviewSectionId}`
    : null;
  const codeViewMountKey = `${collapseScopeKey ?? reviewSectionId}:${codeViewRevision}`;
  const reviewSectionTitle = selectedTurn
    ? `Turn ${selectedCheckpointTurnCount ?? "?"}`
    : selectedGitScope === "unstaged"
      ? "Uncommitted"
      : "Changes";
  // do-code: the server keeps no checkpoints, so a turn has no diff of its own to load.
  const activeCheckpointDiff = NO_CHECKPOINT_DIFF;
  const branchDiffPreview = useEnvironmentQuery(
    canReadFiles && selectedRunId === null && activeThread && activeCwd
      ? placeDiffsAtom({ place: activeCwd })
      : null,
  );
  const canRefreshGitDiff =
    isGitRepo &&
    selectedRunId === null &&
    activeThread != null &&
    activeCwd != null;
  const activeThreadRefreshKey = routeThreadRef
    ? `${routeThreadRef.threadId}`
    : null;

  const selectedGitSource = branchDiffPreview.data?.diffs.find(
    (source) =>
      source.kind ===
      (selectedGitScope === "unstaged" ? "working-tree" : "branch-range"),
  );
  const refreshPreviewQuery = branchDiffPreview.refresh;
  const refreshDiffFromUserAction = refreshPreviewQuery;

  const preview = branchDiffPreview.data;
  const gitDiff = selectedGitSource?.patch;

  const selectedPatch = selectedTurn
    ? activeCheckpointDiff.data?.diff
    : gitDiff;
  const isSelectedPatchTruncated =
    !selectedTurn && selectedGitSource?.truncated === true;
  const selectedPatchQuery = selectedTurn
    ? activeCheckpointDiff
    : branchDiffPreview;
  const isLoadingSelectedPatch =
    selectedPatchQuery.isPending && selectedPatchQuery.data === null;
  const selectedPatchError = selectedTurn
    ? activeCheckpointDiff.error
    : branchDiffPreview.error;
  const hasResolvedPatch = typeof selectedPatch === "string";
  const hasNoNetChanges = hasResolvedPatch && selectedPatch.trim().length === 0;
  const lazySource =
    !selectedTurn && selectedGitSource?.truncated && selectedGitSource.files
      ? selectedGitSource
      : null;
  const renderablePatch = getRenderablePatch(
    lazySource ? undefined : selectedPatch,
    `diff-panel:${resolvedTheme}`,
    { compactPartialHunkOffsets: selectedRunId === null },
  );
  const fileStats = new Map(
    lazySource?.files?.map((file) => [file.path, file]),
  );
  const sourceLineStat =
    !selectedTurn && selectedGitSource?.files
      ? selectedGitSource.files.reduce(
          (total, file) => ({
            additions: total.additions + file.additions,
            deletions: total.deletions + file.deletions,
          }),
          { additions: 0, deletions: 0 },
        )
      : null;
  const currentLoadDiffFiles =
    selectedRunId === null &&
    activeThread &&
    preview &&
    selectedGitSource &&
    canReadFiles
      ? createGitDiffFileContentsLoader(getDiffFileContents, {
          place: preview.place,
          kind: selectedGitSource.kind,
          cacheKey: selectedGitSource.hash,
        })
      : undefined;
  // The code view keeps one loader for its lifetime; a new identity would remount it.
  const loadDiffFiles: FileDiffContentsLoader = useStableCallback(
    async (fileDiff) => {
      if (!currentLoadDiffFiles) {
        throw new Error(
          "Diff file contents are unavailable for this selection.",
        );
      }
      return currentLoadDiffFiles(fileDiff);
    },
  );
  // do-code: the machine lists no refs to compare against: "Automatic" is the one choice.
  const baseRefChoices = buildBaseRefChoices([], []);
  const matchingBaseRefChoices = filterBaseRefChoices(
    baseRefChoices,
    baseRefQuery,
  );
  const {
    scope: filePatchScope,
    isPending: areFilePatchesPending,
    fileStates,
    retry,
    requestFile,
    readyFilePaths,
    renderableFiles,
    settledFileCount,
    loadNextFiles,
  } = useReviewFilePatches({
    place: branchDiffPreview.data?.place,
    source: lazySource,
    theme: resolvedTheme,
    revision: branchDiffPreview.data
      ? String(branchDiffPreview.data.at)
      : undefined,
    preview: renderablePatch,
  });
  const refreshBranchDiffPreview = refreshPreviewQuery;
  const previewOpenHandledRef = useRef(false);
  const refreshDiffForWorkspaceMutation = useStableCallback(() => {
    previewOpenHandledRef.current = true;
    refreshBranchDiffPreview();
  });

  // A mutation refresh also satisfies revalidation for the current opening.
  useWorkspaceMutationRefresh({
    enabled: canRefreshGitDiff,
    // do-code: the first diff, asked for as the panel mounts, is not asked for a second time.
    loadingAfresh:
      branchDiffPreview.isPending && branchDiffPreview.data === null,
    mutationId: workspaceMutationId,
    refresh: refreshDiffForWorkspaceMutation,
    resourceKey: `diff:${activeThreadRefreshKey ?? ""}`,
  });

  useEffect(() => {
    if (!visible || !canReadFiles || !canRefreshGitDiff) {
      previewOpenHandledRef.current = false;
      return;
    }
    if (previewOpenHandledRef.current) return;
    previewOpenHandledRef.current = true;
    if (branchDiffPreview.data !== null && !branchDiffPreview.isPending) {
      refreshBranchDiffPreview();
    }
  }, [
    branchDiffPreview.data,
    branchDiffPreview.isPending,
    canReadFiles,
    canRefreshGitDiff,
    refreshBranchDiffPreview,
    visible,
  ]);

  useEffect(() => {
    if (!canRefreshGitDiff) return;
    const refreshOnFocus = () => refreshBranchDiffPreview();
    window.addEventListener("focus", refreshOnFocus);
    return () => window.removeEventListener("focus", refreshOnFocus);
  }, [canRefreshGitDiff, refreshBranchDiffPreview]);

  const isRefreshingDiff = branchDiffPreview.isPending || areFilePatchesPending;
  const renderableFileEntries = renderableFiles.map(getCachedFileEntry);
  const diffFileKeys = renderableFileEntries.map((file) => file.fileKey);
  const defaultCollapsedDiffFileKeys = settings.diffFilesCollapsed
    ? new Set(diffFileKeys)
    : EMPTY_COLLAPSED_DIFF_FILE_KEYS;
  const storedCollapsedDiffFileKeys = useDiffPanelSessionStore((state) =>
    collapseScopeKey
      ? state.collapsedFileKeysByScopeKey[collapseScopeKey]
      : undefined,
  );
  const collapsedDiffFileKeys =
    storedCollapsedDiffFileKeys ?? defaultCollapsedDiffFileKeys;
  const updateCollapsedDiffFiles = (
    update: (current: ReadonlySet<string>) => ReadonlySet<string>,
  ) => {
    if (!collapseScopeKey) return;
    useDiffPanelSessionStore
      .getState()
      .updateCollapsedFileKeys(
        collapseScopeKey,
        defaultCollapsedDiffFileKeys,
        update,
      );
  };
  const renderLoadingBoundary = () =>
    settledFileCount < renderableFiles.length ? (
      <DiffFileLoadingBoundary
        load={loadNextFiles}
        count={renderableFiles.length - settledFileCount}
      />
    ) : null;
  const codeViewFiles = renderableFileEntries
    .filter(
      ({ fileDiff }) =>
        !lazySource ||
        !readyFilePaths ||
        readyFilePaths.has(resolveFileDiffPath(fileDiff)),
    )
    .map(({ fileDiff, fileKey, fileVersion }) => ({
      fileDiff,
      filePath: resolveFileDiffPath(fileDiff),
      fileKey,
      fileVersion,
      collapsed:
        collapsedDiffFileKeys.has(fileKey) ||
        fileDiff.cacheKey?.endsWith(":pending") === true,
    }));
  const codeViewFileKeys = codeViewFiles.map((file) => file.fileKey);
  const pendingFiles = renderableFiles.filter((file) =>
    file.cacheKey?.endsWith(":pending"),
  );
  const allDiffFilesCollapsed = areAllDiffFilesCollapsed(
    diffFileKeys,
    collapsedDiffFileKeys,
  );
  const diffLineStat = sourceLineStat ?? getDiffLineStat(renderableFiles);
  const fileTreeEntries = diffFileTreeEntries(renderableFiles);
  const treeRevealScope = { collapseScopeKey, diffSelection };
  const requestTreeReveal = useCodeViewFileReveal(
    codeView,
    treeRevealScope,
    codeViewFileKeys,
  );
  const revealDiffFile = (filePath: string) => {
    const index = renderableFileEntries.findIndex(
      (candidate) => resolveFileDiffPath(candidate.fileDiff) === filePath,
    );
    const file = renderableFileEntries[index];
    if (!file) return false;
    updateCollapsedDiffFiles((current) => {
      const next = new Set(current);
      next.delete(file.fileKey);
      return next;
    });
    if (lazySource && index >= settledFileCount) {
      requestFile(index);
    }
    requestTreeReveal(file.fileKey);
    return true;
  };

  const externalRevealRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedFilePath) {
      externalRevealRef.current = null;
      return;
    }
    const key = JSON.stringify([
      collapseScopeKey,
      selectedFilePath,
      selectedFileRevealRequestId,
    ]);
    if (externalRevealRef.current === key) return;
    if (revealDiffFile(selectedFilePath)) {
      externalRevealRef.current = key;
    }
  }, [
    collapseScopeKey,
    selectedFilePath,
    selectedFileRevealRequestId,
    revealDiffFile,
  ]);

  const openDiffFile = (filePath: string) => {
    openDiffFilePrimaryAction({
      threadRef: routeThreadRef,
      filePath,
      activeCwd,
      repositoryRoot: activeRepositoryRoot,
    });
  };
  // Every file header holds these; a new identity per collapse change would redraw them all.
  const toggleDiffFileCollapsed = useStableCallback((fileKey: string) => {
    updateCollapsedDiffFiles((current) => {
      const next = new Set(current);
      if (next.has(fileKey)) {
        next.delete(fileKey);
      } else {
        next.add(fileKey);
      }
      return next;
    });
  });
  // Find can ask again before the unfolded file reaches the viewer, so this must never fold.
  const unfoldDiffFile = useStableCallback((fileKey: string) => {
    updateCollapsedDiffFiles((current) => {
      if (!current.has(fileKey)) return current;
      const next = new Set(current);
      next.delete(fileKey);
      return next;
    });
  });

  const toggleDiffFileCollapse = () => {
    setCodeViewRevision((current) => current + 1);
    updateCollapsedDiffFiles((current) =>
      toggleAllDiffFiles(diffFileKeys, current),
    );
  };

  const selectTurn = (runId: RunId) => {
    if (!routeThreadRef) return;
    useDiffPanelStore.getState().selectTurn(routeThreadRef, runId);
  };
  const selectGitScope = (scope: "branch" | "unstaged") => {
    if (!routeThreadRef) return;
    useDiffPanelStore.getState().selectGitScope(routeThreadRef, scope);
  };
  const selectBranchBaseRef = (baseRef: string | null) => {
    if (!routeThreadRef) return;
    useDiffPanelStore.getState().selectBranchBaseRef(routeThreadRef, baseRef);
  };
  const selectedTurnValue = selectedTurn ? `turn:${selectedTurn.runId}` : "";
  const selectedScopeValue =
    selectedRunId === null
      ? selectedGitScope
      : selectedTurn?.runId === latestTurn?.runId
        ? "latest"
        : selectedTurnValue;
  const selectScopeValue = (value: string) => {
    if (value === "unstaged" || value === "branch") {
      selectGitScope(value);
    } else if (value === "latest") {
      if (latestTurn) selectTurn(latestTurn.runId);
    } else {
      const turn = orderedTurnDiffSummaries.find(
        (summary) => `turn:${summary.runId}` === value,
      );
      if (turn) selectTurn(turn.runId);
    }
  };

  const localBaseRefChoices = matchingBaseRefChoices.filter(
    (choice) => choice.local !== null,
  );
  const remoteBaseRefChoices = matchingBaseRefChoices.filter(
    (choice) => choice.remote !== null,
  );
  const selectedBaseRefValue = selectedBaseRef ?? AUTOMATIC_BASE_REF;

  const headerRow = (
    <Toolbar
      label="Changes"
      size="sm"
      className="w-full min-w-0"
      startContent={
        <div
          className={cn(
            "flex min-w-0 items-center gap-2",
            mode === "embedded" && "-ms-2",
          )}
        >
          <DropdownMenu
            button={{
              label: selectedScopeLabel,
              size: "sm",
              // do-code: a quiet label with a chevron; filled, it outweighed the thread's title.
              variant: "ghost",
              "aria-label": `Which changes: ${selectedScopeLabel}`,
            }}
          >
            <DropdownMenuRadioGroup
              label="Which changes"
              value={selectedScopeValue}
              onChange={selectScopeValue}
            >
              <DropdownMenuRadioItem value="branch" label="Changes" />
              <DropdownMenuRadioItem value="unstaged" label="Uncommitted" />
              {/* do-code: no checkpoints, so no turns to compare: the choices are git's. */}
              {orderedTurnDiffSummaries.length > 0 ? (
                <DropdownMenuRadioItem value="latest" label="Latest turn" />
              ) : null}
            </DropdownMenuRadioGroup>
            {orderedTurnDiffSummaries.length === 0 ? null : (
              <DropdownMenuSubMenu label="Turn">
                <DropdownMenuRadioGroup
                  label="Turn"
                  value={selectedTurnValue}
                  onChange={selectScopeValue}
                >
                  {orderedTurnDiffSummaries.map((summary) => (
                    <DropdownMenuRadioItem
                      key={summary.runId}
                      value={`turn:${summary.runId}`}
                      label={`Turn ${summary.checkpointTurnCount}`}
                      endContent={
                        <span className="text-xs tabular-nums text-muted-foreground">
                          {formatShortTimestamp(
                            summary.completedAt,
                            settings.timestampFormat,
                          )}
                        </span>
                      }
                    />
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubMenu>
            )}
          </DropdownMenu>
          {selectedRunId === null &&
            selectedGitScope === "branch" &&
            selectedGitSource?.baseRef && (
              <div
                className="flex min-w-0 items-center gap-1 overflow-hidden text-xs text-muted-foreground"
                aria-label={`Comparing ${selectedGitSource.headRef ?? "HEAD"} against ${selectedGitSource.baseRef}`}
              >
                <Tooltip
                  content={`${selectedGitSource.headRef ?? "HEAD"} → ${selectedGitSource.baseRef}`}
                >
                  <span className="flex min-w-[min(3rem,calc(100%-2.75rem))] items-center gap-1 overflow-hidden">
                    <span className="min-w-0 max-w-48 truncate">
                      {selectedGitSource.headRef ?? "HEAD"}
                    </span>
                    <ArrowRightIcon className="size-3.5 shrink-0" />
                  </span>
                </Tooltip>
                <DropdownMenu
                  button={{
                    label: selectedGitSource.baseRef,
                    size: "sm",
                    variant: "ghost",
                    "aria-label": `Change comparison target. Currently ${selectedGitSource.baseRef}`,
                  }}
                  menuWidth={288}
                  onOpenChange={(open) => {
                    if (!open) setBaseRefQuery("");
                  }}
                  header={
                    <TextInput
                      label="Search refs"
                      isLabelHidden
                      size="sm"
                      hasAutoFocus
                      placeholder="Search refs..."
                      value={baseRefQuery}
                      onChange={setBaseRefQuery}
                    />
                  }
                >
                  <DropdownMenuRadioGroup
                    label="Comparison target"
                    value={selectedBaseRefValue}
                    onChange={(value) =>
                      selectBranchBaseRef(
                        value === AUTOMATIC_BASE_REF ? null : value,
                      )
                    }
                  >
                    {baseRefQuery.trim().length === 0 ? (
                      <DropdownMenuRadioItem
                        value={AUTOMATIC_BASE_REF}
                        label="Automatic"
                      />
                    ) : null}
                  </DropdownMenuRadioGroup>
                  {localBaseRefChoices.length > 0 ? (
                    <DropdownMenuGroup title="Branches">
                      <DropdownMenuRadioGroup
                        label="Branches"
                        value={selectedBaseRefValue}
                        onChange={selectBranchBaseRef}
                      >
                        {localBaseRefChoices.map((choice) => (
                          <DropdownMenuRadioItem
                            key={choice.id}
                            value={choice.local!.name}
                            label={choice.local!.name}
                          />
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuGroup>
                  ) : null}
                  {remoteBaseRefChoices.length > 0 ? (
                    <DropdownMenuGroup title="Remote">
                      <DropdownMenuRadioGroup
                        label="Remote"
                        value={selectedBaseRefValue}
                        onChange={selectBranchBaseRef}
                      >
                        {remoteBaseRefChoices.map((choice) => (
                          <DropdownMenuRadioItem
                            key={choice.id}
                            value={choice.remote!.name}
                            label={choice.remote!.name}
                          />
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuGroup>
                  ) : null}
                  {matchingBaseRefChoices.length === 0 &&
                  baseRefQuery.trim().length > 0 ? (
                    <div className="px-3 py-2 text-xs text-muted-foreground">
                      No matching refs.
                    </div>
                  ) : null}
                </DropdownMenu>
              </div>
            )}
        </div>
      }
      endContent={
        // do-code: three things lead the bar and no more: the totals, refresh, and how the
        // diff is laid out. What is set once and left (wrapping, whitespace, the file tree,
        // folding every file) is in one menu at the bar's end, each with its name.
        <div data-quiet-toggles className="flex shrink-0 items-center gap-2">
          {codeViewFiles.length > 0 ||
          (!selectedTurn && selectedGitSource?.files?.length) ? (
            <DiffStatLabel
              additions={diffLineStat.additions}
              deletions={diffLineStat.deletions}
              className="pe-1 text-xs"
              layout="inline"
            />
          ) : null}
          {canRefreshGitDiff && (
            <IconButton
              label={isRefreshingDiff ? "Refreshing diff" : "Refresh diff"}
              tooltip={isRefreshingDiff ? "Refreshing diff…" : "Refresh diff"}
              size="sm"
              variant="ghost"
              icon={<RefreshIcon size="sm" refreshing={isRefreshingDiff} />}
              onClick={refreshDiffFromUserAction}
            />
          )}
          <SegmentedControl
            label="Diff layout"
            size="sm"
            value={diffLayout}
            onChange={(next) => {
              if (next === "stacked" || next === "split") {
                updateClientSettings({ diffLayout: next });
              }
            }}
          >
            <SegmentedControlItem
              value="stacked"
              label="Stacked diff view"
              isLabelHidden
              icon={<Rows3Icon className="size-3.5" />}
            />
            <SegmentedControlItem
              value="split"
              label="Split diff view"
              isLabelHidden
              icon={<Columns2Icon className="size-3.5" />}
            />
          </SegmentedControl>
          <DropdownMenu
            alignment="end"
            menuWidth={224}
            renderTrigger={(triggerProps) => (
              <IconButton
                {...triggerProps}
                label="Diff view options"
                tooltip="View options"
                size="sm"
                variant="ghost"
                data-diff-view-options
                icon={<EllipsisIcon className="size-4" />}
              />
            )}
          >
            <DropdownMenuCheckboxItem
              label="Wrap lines"
              value={wordWrap}
              onChange={(checked) => setWordWrap(checked)}
            />
            <DropdownMenuCheckboxItem
              label="Hide whitespace changes"
              value={diffIgnoreWhitespace}
              onChange={(checked) => setDiffIgnoreWhitespace(checked)}
            />
            {diffFileKeys.length > 0 ? (
              <DropdownMenuCheckboxItem
                label="File tree"
                value={fileTreeOpen}
                onChange={(checked) => setFileTreeOpen(checked)}
              />
            ) : null}
            {diffFileKeys.length > 0 ? (
              <>
                <DropdownMenuDivider />
                <DropdownMenuItem
                  label={
                    allDiffFilesCollapsed
                      ? "Expand all files"
                      : "Collapse all files"
                  }
                  icon={
                    <MorphIcon
                      className="size-4"
                      icon={
                        allDiffFilesCollapsed ? ChevronsUpDown : ChevronsDownUp
                      }
                    />
                  }
                  onClick={toggleDiffFileCollapse}
                />
              </>
            ) : null}
          </DropdownMenu>
        </div>
      }
    />
  );

  return (
    <DiffPanelShell mode={mode} header={headerRow}>
      {!activeThread ? (
        <DiffPanelEmpty title="Select a thread to inspect turn diffs." />
      ) : !isGitRepo ? (
        <DiffPanelEmpty title="Turn diffs are unavailable because this project is not a git repository." />
      ) : selectedRunId !== null && orderedTurnDiffSummaries.length === 0 ? (
        <DiffPanelEmpty title="No completed turns yet." />
      ) : selectedRunId === null && !canReadFiles ? (
        fileAccess.isPending ? (
          <DiffPanelLoadingState label="Checking file access..." />
        ) : (
          <DiffPanelEmpty
            title={
              fileAccess.error ?? "This connection cannot read local diffs."
            }
          />
        )
      ) : (
        <>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
            {isSelectedPatchTruncated && !lazySource && (
              <Banner
                container="section"
                status="warning"
                title={`This preview exceeds the size limit. Changes shown are incomplete.${selectedGitSource?.files ? " Totals include all changes." : ""}`}
              />
            )}
            {selectedPatchError && !renderablePatch && (
              <Banner
                container="section"
                status="error"
                title={selectedPatchError}
              />
            )}
            {!renderablePatch && !lazySource ? (
              isLoadingSelectedPatch ? (
                <DiffPanelLoadingState
                  label={
                    selectedTurn
                      ? "Loading checkpoint diff..."
                      : selectedGitScope === "unstaged"
                        ? "Loading uncommitted changes..."
                        : "Loading changes..."
                  }
                />
              ) : (
                <DiffPanelEmpty
                  title={
                    hasNoNetChanges
                      ? "No net changes in this selection."
                      : "No patch available for this selection."
                  }
                />
              )
            ) : lazySource || renderablePatch?.kind === "files" ? (
              <div className="flex min-h-0 flex-1 overflow-hidden">
                <div
                  className="min-h-0 min-w-0 flex-1"
                  onClickCapture={(event) => {
                    const composedPath =
                      event.nativeEvent.composedPath?.() ?? [];
                    for (const node of composedPath) {
                      if (!(node instanceof HTMLElement)) continue;
                      // Header controls keep their own actions. In particular, the chevron must
                      // not also trigger the row handler or the two toggles cancel each other.
                      if (
                        node instanceof HTMLButtonElement ||
                        node instanceof HTMLAnchorElement
                      ) {
                        return;
                      }
                    }
                    const title = composedPath.find(
                      (node): node is HTMLElement =>
                        node instanceof HTMLElement &&
                        node.hasAttribute("data-title"),
                    );
                    const filePath = title?.textContent;
                    if (filePath) {
                      openDiffFile(filePath);
                      return;
                    }
                    const header = composedPath.find(
                      (node): node is HTMLElement =>
                        node instanceof HTMLElement &&
                        node.hasAttribute("data-diffs-header"),
                    );
                    const headerFilePath =
                      header?.querySelector("[data-title]")?.textContent;
                    if (!headerFilePath) return;
                    const file = codeViewFiles.find(
                      (candidate) => candidate.filePath === headerFilePath,
                    );
                    if (file) toggleDiffFileCollapsed(file.fileKey);
                  }}
                >
                  <AnnotatableCodeView
                    key={collapseScopeKey ?? reviewSectionId}
                    viewerRef={setCodeView}
                    codeViewKey={`${codeViewMountKey}:${lazySource ? filePatchScope : "preview"}`}
                    className="h-full min-h-0 overflow-auto"
                    files={codeViewFiles}
                    pendingFiles={pendingFiles}
                    renderCodeViewFooter={renderLoadingBoundary}
                    sectionId={reviewSectionId}
                    sectionTitle={reviewSectionTitle}
                    composerDraftTarget={composerDraftTarget}
                    renderHeaderFilenameSuffix={(fileDiff) => {
                      const path = resolveFileDiffPath(fileDiff);
                      const state = fileStates.get(path);
                      return (
                        <DiffFileHeaderSuffix
                          filePath={path}
                          hasStat={fileStats.has(path)}
                          error={state?.error ?? false}
                          truncated={state?.truncated ?? false}
                          onRetry={retry}
                        />
                      );
                    }}
                    {...(lazySource
                      ? {
                          unsafeCSSExtra:
                            "[data-additions-count], [data-deletions-count] { display: none; }",
                          renderHeaderMetadata: (
                            fileDiff: FileDiffMetadata,
                          ) => {
                            const stat = fileStats.get(
                              resolveFileDiffPath(fileDiff),
                            );
                            return stat ? (
                              <DiffStatLabel
                                additions={stat.additions}
                                deletions={stat.deletions}
                              />
                            ) : null;
                          },
                        }
                      : {})}
                    onRevealSearchMatch={unfoldDiffFile}
                    renderHeaderPrefix={(fileDiff, fileKey) => {
                      const unavailable =
                        fileDiff.cacheKey?.endsWith(":pending") === true;
                      return (
                        <DiffFileCollapseToggle
                          filePath={resolveFileDiffPath(fileDiff)}
                          fileKey={fileKey}
                          collapsed={
                            unavailable || collapsedDiffFileKeys.has(fileKey)
                          }
                          unavailable={unavailable}
                          iconClassName={getDiffCollapseIconClassName(fileDiff)}
                          onToggle={toggleDiffFileCollapsed}
                        />
                      );
                    }}
                    options={{
                      diffStyle: diffLayout === "split" ? "split" : "unified",
                      lineDiffType: "none",
                      overflow: wordWrap ? "wrap" : "scroll",
                      theme: resolveDiffThemeName(resolvedTheme),
                      preferredHighlighter: PREFERRED_HIGHLIGHTER,
                      themeType: resolvedTheme as DiffThemeType,
                      stickyHeaders: true,
                      ...(currentLoadDiffFiles ? { loadDiffFiles } : {}),
                    }}
                  />
                </div>
                {fileTreeOpen ? (
                  <aside className="flex w-[min(16rem,40%)] min-w-40 shrink-0 border-l border-border">
                    <DiffFileTree
                      ariaLabel={`${reviewSectionTitle} files`}
                      entries={fileTreeEntries}
                      selectedPath={selectedFilePath}
                      revealRequestId={selectedFileRevealRequestId}
                      onSelectFile={revealDiffFile}
                    />
                  </aside>
                ) : null}
              </div>
            ) : (
              <div className="min-h-0 flex-1 overflow-auto p-2">
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">
                    {renderablePatch?.kind === "raw"
                      ? renderablePatch.reason
                      : null}
                  </p>
                  <pre
                    className={cn(
                      "max-h-[72vh] rounded-md border border-border bg-background p-3 font-mono text-xs leading-relaxed text-muted-foreground",
                      wordWrap
                        ? "overflow-auto whitespace-pre-wrap wrap-break-word"
                        : "overflow-auto",
                    )}
                  >
                    {renderablePatch?.kind === "raw"
                      ? renderablePatch.text
                      : null}
                  </pre>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </DiffPanelShell>
  );
}
