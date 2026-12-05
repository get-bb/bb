import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_useFixedTabTarget as useFixedTabTarget,
  experimental_useEnvironment as useEnvironment,
  experimental_useTabVisible as useTabVisible,
  experimental_useThread as useThread,
  useBbNavigate,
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
} from "./gitDiffPanelHelpers.js";
import { GitDiffToolbar } from "./GitDiffToolbar.js";
import {
  GitDiffLoadingSkeleton,
  GitDiffTabContent,
} from "./GitDiffTabContent.js";
import { DIFF_TOOLBAR_CHROME_CLASS } from "./panel-chrome.js";
import { useGitDiffPanelState } from "./useGitDiffPanelState.js";
import { useResponsiveGitDiffPanelDisplay } from "./useResponsiveGitDiffPanelDisplay.js";
import { resolveShownWorktree, WorktreeSelector } from "./WorktreeSelector.js";

const EMPTY_DIFF_FILES: readonly DiffFileEntry[] = [];
const REPOS_ONLY_TARGET = { type: "uncommitted" } as const;
const REPOS_ONLY_SELECT_OPTIONS = [
  { value: UNCOMMITTED_GIT_DIFF_SELECTION, label: "Uncommitted changes" },
];

function readBorderBoxWidth(element: HTMLElement): number {
  return element.getBoundingClientRect().width;
}

const diffFiltersByEnvironment = new Map<string, DiffFileFilters>();

const NO_WORK_ENVIRONMENTS: readonly string[] = [];
const pickedWorktreeByThread = new Map<string, string>();

export function DiffTab({ threadId, environment }: ExperimentalThreadTabProps) {
  if (environment === null) {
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
  const environmentIds =
    useThread(threadId).thread?.workEnvironmentIds ?? NO_WORK_ENVIRONMENTS;
  const [picked, setPicked] = useState(
    () => pickedWorktreeByThread.get(threadId) ?? null,
  );
  const pick = useCallback(
    (environmentId: string) => {
      pickedWorktreeByThread.set(threadId, environmentId);
      setPicked(environmentId);
    },
    [threadId],
  );
  const shown = resolveShownWorktree(environmentIds, picked);
  if (shown === null) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {environmentIds.length > 1 ? (
        <WorktreeSelector
          environmentIds={environmentIds}
          value={shown}
          onChange={pick}
        />
      ) : null}
      <WorktreeDiff key={shown} environmentId={shown} />
    </div>
  );
}

function WorktreeDiff({ environmentId }: { environmentId: string }) {
  const { status, environment } = useEnvironment(environmentId);
  if (status === "loading") return <GitDiffLoadingSkeleton />;
  const unavailable =
    environment === null ? "Removed" : environment.unavailableLabel;
  if (unavailable !== null) {
    return (
      <EmptyStatePanel className="m-4 rounded-lg" role="status">
        <div className="flex flex-col items-center gap-1 text-center">
          <span>{unavailable}</span>
          <span className="text-muted-foreground">
            bb reads this worktree's changes once it is available.
          </span>
        </div>
      </EmptyStatePanel>
    );
  }
  return <EnvironmentDiffTabGate environmentId={environmentId} />;
}

function EnvironmentDiffTabGate({ environmentId }: { environmentId: string }) {
  const status = useGitStatus(environmentId);
  const notApplicable = status.result?.outcome === "not_applicable";
  const repoCount = useGitRepoCount(environmentId, notApplicable);
  const [gitDiffFilters, setGitDiffFilters] = useState(
    () =>
      diffFiltersByEnvironment.get(environmentId) ?? DEFAULT_DIFF_FILE_FILTERS,
  );
  const changeGitDiffFilters = useCallback(
    (filters: DiffFileFilters) => {
      diffFiltersByEnvironment.set(environmentId, filters);
      setGitDiffFilters(filters);
    },
    [environmentId],
  );
  if (
    status.workspace !== undefined ||
    (notApplicable && (repoCount ?? 0) > 0)
  ) {
    return (
      <EnvironmentDiffTab
        environmentId={environmentId}
        reposOnly={status.workspace === undefined}
        gitDiffFilters={gitDiffFilters}
        onGitDiffFiltersChange={changeGitDiffFilters}
      />
    );
  }
  if (notApplicable) {
    return repoCount === undefined ? <GitDiffLoadingSkeleton /> : null;
  }
  const message =
    status.errorMessage ??
    (status.failure === undefined ? null : status.failure.message);
  if (message === null) return <GitDiffLoadingSkeleton />;
  return (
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
  );
}

function EnvironmentDiffTab({
  environmentId,
  reposOnly,
  gitDiffFilters,
  onGitDiffFiltersChange: setGitDiffFilters,
}: {
  environmentId: string;
  reposOnly: boolean;
  gitDiffFilters: DiffFileFilters;
  onGitDiffFiltersChange: (filters: DiffFileFilters) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null!);
  const width = useMeasuredValue<HTMLDivElement, number | undefined>(
    rootRef,
    readBorderBoxWidth,
    undefined,
  );
  const { gitDiffDisplayMode, handleGitDiffDisplayModeChange } =
    useResponsiveGitDiffPanelDisplay(width);
  const navigate = useBbNavigate();
  const status = useGitStatus(environmentId);
  const isLive = useTabVisible();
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
      navigate.experimental_openFileExternally({
        target: resolveFileTarget(path),
        location: null,
      });
    },
    [navigate, resolveFileTarget],
  );
  const openFilePreview = useCallback(
    (path: string) => {
      navigate.experimental_openFilePreview({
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
          onFiltersChange={setGitDiffFilters}
          extensionCounts={extensionCounts}
          onFileFilterChange={setGitDiffFileFilter}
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
          onClearPendingGitDiffIntent={clearPendingIntent}
          onOpenFileInEditor={
            workspacePath === null ? undefined : openFileInEditor
          }
          onOpenFilePreview={openFilePreview}
          pendingGitDiffScrollPath={pendingScrollPath}
          workspaceRootPath={workspacePath}
          resolveFileTarget={resolveFileTarget}
        />
      </div>
    </div>
  );
}
