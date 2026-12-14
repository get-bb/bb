import { useGitNavigation } from "../navigation.js";
import type { AppOutlet } from "@get-bb/plugin-sdk/next";
import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  experimental_useFixedTabTarget as useFixedTabTarget,
  experimental_useTabVisible as useTabVisible,
  type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb/shared-ui/button";
import { EmptyStatePanel } from "@bb/shared-ui/empty-state";
import { useMeasuredValue } from "@bb/shared-ui/hooks/use-measured-value";
import type { DiffPresentation } from "@bb/shared-ui/git-diff/renderers";
import type { DiffFileEntry } from "../../contract.js";
import { resolveGitFileTarget } from "../file-target.js";
import { GIT_DIFF_TAB_REFERENCE } from "../diff-tab-target.js";
import { useMergeBase } from "../merge-base.js";
import {
  useEnvironmentDetails,
  useGitRepoCount,
  useGitStatus,
} from "../queries.js";
import {
  DEFAULT_DIFF_FILE_FILTERS,
  diffExtensionCounts,
  diffFileExtension,
  filterDiffFiles,
  type DiffFileFilters,
} from "./diff-file-filters.js";
import { useDiffFiles, useDiffViewedRevisions } from "./diff-data.js";
import {
  summarizeDiffFileEntries,
  useDiffFilesCollapseControls,
} from "./diffFilesStore.js";
import {
  useGitDiffIgnoreWhitespacePreference,
  useGitDiffLineOverflowModePreference,
} from "./git-diff-view-preferences.js";
import {
  ALL_GIT_DIFF_SELECTION,
  UNCOMMITTED_GIT_DIFF_SELECTION,
  buildGitDiffIdentity,
  buildGitDiffSelectionOptions,
} from "./gitDiffPanelHelpers.js";
import { GitDiffToolbar } from "./GitDiffToolbar.js";
import {
  GitDiffLoadingSkeleton,
  GitDiffTabContent,
} from "./GitDiffTabContent.js";
import { DIFF_TOOLBAR_CHROME_CLASS } from "./panel-chrome.js";
import { useGitDiffPanelState } from "./useGitDiffPanelState.js";
import { useResponsiveGitDiffPanelDisplay } from "./useResponsiveGitDiffPanelDisplay.js";
import {
  DiffToolbarLeadingProvider,
  DiffToolbarLeadingRow,
  WorktreeSelector,
} from "./WorktreeSelector.js";
import {
  pickWorktree,
  resolveShownWorktree,
  ResumeMachineButton,
  ThreadWorktrees,
  usePickedWorktree,
  useWorktreeTallies,
  type Worktree,
  useThreadUsesWorktrees,
} from "../worktrees.js";

const EMPTY_DIFF_FILES: readonly DiffFileEntry[] = [];
const REPOS_ONLY_TARGET = { type: "uncommitted" } as const;
const REPOS_ONLY_SELECT_OPTIONS = [
  { value: UNCOMMITTED_GIT_DIFF_SELECTION, label: "Uncommitted changes" },
];

function readBorderBoxWidth(element: HTMLElement): number {
  return element.getBoundingClientRect().width;
}

const diffFiltersByEnvironment = new Map<string, DiffFileFilters>();

type DiffActions = AppOutlet<{ environmentId: string }>;
const DiffActionsContext = createContext<
  (environmentId: string) => React.ReactNode
>(() => null);

export function createDiffTab(Actions: DiffActions) {
  const renderActions = (environmentId: string) => (
    <Actions input={{ environmentId }} />
  );
  return function GitDiffTab(props: ExperimentalThreadTabProps) {
    return (
      <DiffActionsContext.Provider value={renderActions}>
        <DiffTab {...props} />
      </DiffActionsContext.Provider>
    );
  };
}

export function DiffTab({ threadId, environment }: ExperimentalThreadTabProps) {
  const usesWorktrees = useThreadUsesWorktrees(threadId, environment);
  if (usesWorktrees || environment === null) {
    return <WorktreesDiffTab key={threadId} threadId={threadId} />;
  }
  return (
    <EnvironmentDiffTabGate
      key={environment.id}
      environmentId={environment.id}
    />
  );
}

function WorktreesDiffTab({ threadId }: { threadId: string }) {
  return (
    <ThreadWorktrees
      threadId={threadId}
      render={(worktrees, loading) => (
        <WorktreesDiff
          threadId={threadId}
          worktrees={worktrees}
          loading={loading}
        />
      )}
    />
  );
}

function WorktreesDiff({
  threadId,
  worktrees,
  loading,
}: {
  threadId: string;
  worktrees: readonly Worktree[];
  loading: boolean;
}) {
  const tallies = useWorktreeTallies(worktrees);
  const picked = usePickedWorktree(threadId);
  const shown = resolveShownWorktree(worktrees, tallies, picked);
  const shownId = shown?.id ?? null;
  const settled =
    !loading &&
    worktrees.every(
      (worktree) => worktree.unavailable !== null || tallies.has(worktree.id),
    );
  useEffect(() => {
    if (picked === null && settled && shownId !== null) {
      pickWorktree(threadId, shownId);
    }
  }, [picked, settled, shownId, threadId]);
  const pick = useCallback(
    (environmentId: string) => pickWorktree(threadId, environmentId),
    [threadId],
  );
  if (shown === null) {
    return loading ? (
      <DiffTabLoading filters={DEFAULT_DIFF_FILE_FILTERS} />
    ) : null;
  }
  return (
    <DiffToolbarLeadingProvider
      value={
        worktrees.length > 1 ? (
          <WorktreeSelector
            worktrees={worktrees}
            tallies={tallies}
            value={shown}
            onChange={pick}
          />
        ) : null
      }
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <WorktreeDiff key={shown.id} worktree={shown} />
      </div>
    </DiffToolbarLeadingProvider>
  );
}

function WorktreeDiff({ worktree }: { worktree: Worktree }) {
  if (worktree.unavailable === null) {
    return <EnvironmentDiffTabGate environmentId={worktree.id} worktree />;
  }
  const paused = worktree.unavailable === "Paused" && worktree.host !== null;
  return (
    <>
      <DiffToolbarLeadingRow />
      <EmptyStatePanel className="m-4 rounded-lg" role="status">
        <div className="flex flex-col items-center gap-2 text-center">
          <span>
            {paused && worktree.host !== null
              ? `${worktree.host.name} is paused`
              : worktree.unavailable}
          </span>
          <span className="text-muted-foreground">
            {paused
              ? "bb reads this worktree's changes once the machine is resumed."
              : "bb reads this worktree's changes once it is available."}
          </span>
          {paused && worktree.host !== null ? (
            <ResumeMachineButton hostId={worktree.host.id} />
          ) : null}
        </div>
      </EmptyStatePanel>
    </>
  );
}

function EnvironmentDiffTabGate({
  environmentId,
  worktree = false,
}: {
  environmentId: string;
  worktree?: boolean;
}) {
  const status = useGitStatus(environmentId);
  const notApplicable = status.result?.outcome === "not_applicable";
  const repoCount = useGitRepoCount(environmentId, notApplicable);
  const savedFilters =
    diffFiltersByEnvironment.get(environmentId) ?? DEFAULT_DIFF_FILE_FILTERS;
  if (
    status.workspace !== undefined ||
    (notApplicable && (repoCount ?? 0) > 0)
  ) {
    return (
      <EnvironmentDiffTab
        environmentId={environmentId}
        reposOnly={status.workspace === undefined}
        initialFilters={savedFilters}
      />
    );
  }
  if (notApplicable) {
    if (repoCount === undefined) {
      return <DiffTabLoading filters={savedFilters} />;
    }
    return !worktree ? null : (
      <>
        <DiffToolbarLeadingRow />
        <EmptyStatePanel className="m-4 rounded-lg" role="status">
          No git repository in this worktree.
        </EmptyStatePanel>
      </>
    );
  }
  const message =
    status.errorMessage ??
    (status.failure === undefined ? null : status.failure.message);
  if (message === null) {
    return <DiffTabLoading filters={savedFilters} />;
  }
  return (
    <>
      <DiffToolbarLeadingRow />
      <EmptyStatePanel className="m-4 rounded-lg" role="status">
        <div className="flex flex-col items-center gap-3 text-center">
          <span>{message}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={status.retry}
          >
            Retry
          </Button>
        </div>
      </EmptyStatePanel>
    </>
  );
}

const LOADING_SELECT_OPTIONS = buildGitDiffSelectionOptions([], {
  hasUncommittedChanges: false,
});
const LOADING_DIFF_STATS = summarizeDiffFileEntries(EMPTY_DIFF_FILES);
const NO_EXTENSION_COUNTS: readonly (readonly [string, number])[] = [];
function ignoreLoadingInput(): void {}

function DiffTabLoading({ filters }: { filters: DiffFileFilters }) {
  const rootRef = useRef<HTMLDivElement>(null!);
  const width = useMeasuredValue<HTMLDivElement, number | undefined>(
    rootRef,
    readBorderBoxWidth,
    undefined,
  );
  const { gitDiffDisplayMode } = useResponsiveGitDiffPanelDisplay(width);
  const [lineOverflowMode] = useGitDiffLineOverflowModePreference();
  const [ignoreWhitespace] = useGitDiffIgnoreWhitespacePreference();
  return (
    <div ref={rootRef} className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className={DIFF_TOOLBAR_CHROME_CLASS} inert>
        <GitDiffToolbar
          selectionValue={ALL_GIT_DIFF_SELECTION}
          selectionOptions={LOADING_SELECT_OPTIONS}
          onSelectionChange={ignoreLoadingInput}
          isSelectorDisabled
          stats={LOADING_DIFF_STATS}
          isStatsLoading
          totalFilesCount={0}
          isTruncated={false}
          fileFilter={null}
          filters={filters}
          onFiltersChange={ignoreLoadingInput}
          extensionCounts={NO_EXTENSION_COUNTS}
          onFileFilterChange={ignoreLoadingInput}
          areAllFilesCollapsed={false}
          isCollapseAllDisabled
          collapseAllDisabledReason={null}
          onToggleAllCollapsed={ignoreLoadingInput}
          displayMode={gitDiffDisplayMode}
          onDisplayModeChange={ignoreLoadingInput}
          lineOverflowMode={lineOverflowMode}
          onLineOverflowModeChange={ignoreLoadingInput}
          ignoreWhitespace={ignoreWhitespace}
          onIgnoreWhitespaceChange={ignoreLoadingInput}
        />
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <GitDiffLoadingSkeleton />
      </div>
    </div>
  );
}

function EnvironmentDiffTab({
  environmentId,
  reposOnly,
  initialFilters,
}: {
  environmentId: string;
  reposOnly: boolean;
  initialFilters: DiffFileFilters;
}) {
  const rootRef = useRef<HTMLDivElement>(null!);
  const width = useMeasuredValue<HTMLDivElement, number | undefined>(
    rootRef,
    readBorderBoxWidth,
    undefined,
  );
  const { gitDiffDisplayMode, handleGitDiffDisplayModeChange } =
    useResponsiveGitDiffPanelDisplay(width);
  const navigate = useGitNavigation();
  const status = useGitStatus(environmentId);
  const isLive = useTabVisible();
  const renderActions = useContext(DiffActionsContext);
  const environment = useEnvironmentDetails(environmentId);
  const workspacePath = environment?.path ?? null;
  const mergeBase = useMergeBase(environmentId, status.workspace, {
    loadOptions: isLive,
  });
  const requestedMergeBaseBranch = mergeBase.effectiveMergeBaseBranch;
  const tabTarget = useFixedTabTarget(GIT_DIFF_TAB_REFERENCE);
  const clearTabTarget = tabTarget?.clear;
  const clearPendingIntent = useCallback(() => {
    clearTabTarget?.();
  }, [clearTabTarget]);
  const pendingScrollPath =
    tabTarget?.target.kind === "file" ? tabTarget.target.path : null;
  const pendingCommitSha =
    tabTarget?.target.kind === "commit" ? tabTarget.target.sha : null;

  const panelState = useGitDiffPanelState({
    environmentId,
    requestedMergeBaseBranch,
    workspaceStatus: status.workspace,
    pendingScrollPath,
    pendingCommitSha,
    pendingSequence: tabTarget?.sequence ?? null,
    onClearPendingIntent: clearPendingIntent,
  });
  const { gitDiffFileFilter, onGitDiffSelectionChange, setGitDiffFileFilter } =
    panelState;
  const gitDiffTarget = reposOnly
    ? REPOS_ONLY_TARGET
    : panelState.gitDiffTarget;
  const gitDiffSelectOptions = reposOnly
    ? REPOS_ONLY_SELECT_OPTIONS
    : panelState.gitDiffSelectOptions;
  const gitDiffSelectValue = reposOnly
    ? UNCOMMITTED_GIT_DIFF_SELECTION
    : panelState.gitDiffSelectValue;
  const [gitDiffIgnoreWhitespace, setGitDiffIgnoreWhitespace] =
    useGitDiffIgnoreWhitespacePreference();
  const filesQuery = useDiffFiles({
    environmentId,
    target: gitDiffTarget,
    ignoreWhitespace: gitDiffIgnoreWhitespace,
    enabled: isLive,
  });
  const shownFiles = filesQuery.shown;
  const diffFilesResponse = filesQuery.shown?.result;
  const diffRepos = useMemo(
    () =>
      diffFilesResponse?.outcome === "available" ? diffFilesResponse.repos : [],
    [diffFilesResponse],
  );
  const resolveFileTarget = useCallback(
    (path: string) =>
      resolveGitFileTarget({
        environmentId,
        path,
        repos: diffRepos,
        environment,
      }),
    [diffRepos, environment, environmentId],
  );
  const openFileInEditor = useCallback(
    (path: string) => {
      navigate.openFileExternally({
        target: resolveFileTarget(path),
        location: null,
      });
    },
    [navigate, resolveFileTarget],
  );
  const openFilePreview = useCallback(
    (path: string) => {
      navigate.openFilePreview({
        target: resolveFileTarget(path),
        location: null,
      });
    },
    [navigate, resolveFileTarget],
  );
  const isPendingPathSettled =
    pendingScrollPath !== null &&
    isLive &&
    gitDiffSelectValue === ALL_GIT_DIFF_SELECTION &&
    !filesQuery.isFetching &&
    !filesQuery.isPlaceholder &&
    shownFiles !== null &&
    shownFiles.target === gitDiffTarget;
  useEffect(() => {
    if (!isPendingPathSettled || pendingScrollPath === null || !shownFiles) {
      return;
    }
    const result = shownFiles.result;
    if (result.outcome === "unavailable") return;
    if (
      result.outcome === "available" &&
      result.files.some((file) => file.path === pendingScrollPath)
    ) {
      return;
    }
    clearPendingIntent();
    openFilePreview(pendingScrollPath);
  }, [
    clearPendingIntent,
    isPendingPathSettled,
    openFilePreview,
    pendingScrollPath,
    shownFiles,
  ]);
  const shownTarget = filesQuery.shown?.target ?? gitDiffTarget;
  const shownIgnoreWhitespace =
    filesQuery.shown?.ignoreWhitespace ?? gitDiffIgnoreWhitespace;
  const isDiffFilesLoading = filesQuery.isLoading;
  const diffFiles =
    diffFilesResponse?.outcome === "available"
      ? diffFilesResponse.files
      : EMPTY_DIFF_FILES;
  const diffMergeBaseRef =
    diffFilesResponse?.outcome === "available"
      ? diffFilesResponse.mergeBaseRef
      : null;
  const isGitDiffTruncated =
    diffFilesResponse?.outcome === "available" && diffFilesResponse.truncated;
  const diffIdentity = useMemo(
    () =>
      buildGitDiffIdentity({
        environmentId,
        mergeBaseRef: diffMergeBaseRef,
        target: shownTarget,
      }),
    [diffMergeBaseRef, environmentId, shownTarget],
  );
  const diffPaths = useMemo(
    () => diffFiles.map((file) => file.path),
    [diffFiles],
  );
  const { viewedRevisionByPath } = useDiffViewedRevisions({
    environmentId,
    target: shownTarget,
    paths: diffPaths,
    enabled: isLive,
  });
  const [visitFilters, setVisitFilters] = useState(initialFilters);
  const scrollPath =
    reposOnly || gitDiffSelectValue === ALL_GIT_DIFF_SELECTION
      ? pendingScrollPath
      : null;
  const gitDiffFilters = useMemo(() => {
    if (!scrollPath || filesQuery.isPlaceholder) return visitFilters;
    const file = diffFiles.find((entry) => entry.path === scrollPath);
    if (!file) return visitFilters;
    const { selectedExtensions, showDeleted, showViewed } = visitFilters;
    const extension = diffFileExtension(file.path);
    return {
      selectedExtensions:
        selectedExtensions.length > 0 && !selectedExtensions.includes(extension)
          ? [...selectedExtensions, extension]
          : selectedExtensions,
      showDeleted: showDeleted || file.changeKind === "deleted",
      showViewed:
        showViewed || viewedRevisionByPath.get(file.path) === file.revision,
    };
  }, [
    scrollPath,
    filesQuery.isPlaceholder,
    diffFiles,
    visitFilters,
    viewedRevisionByPath,
  ]);
  const extensionCounts = useMemo(
    () => diffExtensionCounts(diffFiles),
    [diffFiles],
  );
  const filteredDiffFiles = useMemo(
    () =>
      filterDiffFiles(
        diffFiles,
        gitDiffFileFilter ?? "",
        gitDiffFilters,
        viewedRevisionByPath,
      ),
    [diffFiles, gitDiffFileFilter, gitDiffFilters, viewedRevisionByPath],
  );
  const gitDiffStats = useMemo(
    () => summarizeDiffFileEntries(filteredDiffFiles),
    [filteredDiffFiles],
  );
  const { areAllCollapsed, toggleAllCollapsed, hasFiles } =
    useDiffFilesCollapseControls(
      diffIdentity,
      filteredDiffFiles,
      diffFiles.length,
    );
  const [gitDiffLineOverflowMode, setGitDiffLineOverflowMode] =
    useGitDiffLineOverflowModePreference();
  const gitDiffPresentation = useMemo<DiffPresentation>(
    () => ({
      view: gitDiffDisplayMode,
      overflow: gitDiffLineOverflowMode,
      showLineNumbers: true,
    }),
    [gitDiffDisplayMode, gitDiffLineOverflowMode],
  );

  return (
    <div ref={rootRef} className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className={DIFF_TOOLBAR_CHROME_CLASS}>
        <GitDiffToolbar
          actions={isLive ? renderActions(environmentId) : null}
          selectionValue={gitDiffSelectValue}
          selectionOptions={gitDiffSelectOptions}
          onSelectionChange={onGitDiffSelectionChange}
          isSelectorDisabled={isDiffFilesLoading || gitDiffTarget === undefined}
          stats={gitDiffStats}
          isStatsLoading={isDiffFilesLoading || gitDiffTarget === undefined}
          totalFilesCount={diffFiles.length}
          isTruncated={isGitDiffTruncated}
          fileFilter={gitDiffFileFilter}
          filters={gitDiffFilters}
          onFiltersChange={(update) => {
            if (pendingScrollPath) clearPendingIntent();
            const saved =
              diffFiltersByEnvironment.get(environmentId) ??
              DEFAULT_DIFF_FILE_FILTERS;
            diffFiltersByEnvironment.set(environmentId, update(saved));
            setVisitFilters(update(gitDiffFilters));
          }}
          extensionCounts={extensionCounts}
          onFileFilterChange={(query) => {
            if (pendingScrollPath) clearPendingIntent();
            setGitDiffFileFilter(query);
          }}
          areAllFilesCollapsed={areAllCollapsed}
          isCollapseAllDisabled={!hasFiles || isDiffFilesLoading}
          collapseAllDisabledReason={
            isDiffFilesLoading
              ? null
              : diffFiles.length === 0
                ? "No changes"
                : !hasFiles
                  ? "No files match filter"
                  : null
          }
          onToggleAllCollapsed={toggleAllCollapsed}
          displayMode={gitDiffDisplayMode}
          onDisplayModeChange={handleGitDiffDisplayModeChange}
          lineOverflowMode={gitDiffLineOverflowMode}
          onLineOverflowModeChange={setGitDiffLineOverflowMode}
          ignoreWhitespace={gitDiffIgnoreWhitespace}
          onIgnoreWhitespaceChange={setGitDiffIgnoreWhitespace}
        />
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <GitDiffTabContent
          environmentId={environmentId}
          target={shownTarget}
          diffIdentity={diffIdentity}
          files={{
            result: diffFilesResponse,
            error: filesQuery.error,
            isLoading: isDiffFilesLoading,
            isPlaceholder: filesQuery.isPlaceholder,
          }}
          gitDiffPresentation={gitDiffPresentation}
          ignoreWhitespace={shownIgnoreWhitespace}
          isLive={isLive}
          fileFilter={gitDiffFileFilter ?? ""}
          filters={gitDiffFilters}
          onClearPendingGitDiffIntent={() => {
            setVisitFilters(gitDiffFilters);
            clearPendingIntent();
          }}
          onOpenFileInEditor={
            workspacePath === null ? undefined : openFileInEditor
          }
          onOpenFilePreview={openFilePreview}
          pendingGitDiffScrollPath={scrollPath}
          workspaceRootPath={workspacePath}
          resolveFileTarget={resolveFileTarget}
        />
      </div>
    </div>
  );
}
