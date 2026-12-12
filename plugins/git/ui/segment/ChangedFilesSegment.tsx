import { useMemo, type ReactNode } from "react";
import type { AppOutlet } from "@get-bb/plugin-sdk/next";
import {
  type ExperimentalThreadContextSegmentInput,
  type ExperimentalThreadContextSegmentProps,
} from "@get-bb/plugin-sdk/app";
import { BranchPicker } from "@bb/shared-ui/branch-picker";
import { Icon } from "@bb/shared-ui/icon";
import { getMergeBaseBranchCandidateGroups } from "../merge-base-branch-candidates";
import { BannerActionSlot } from "@bb/shared-ui/prompt-banner-actions";
import {
  AnimatedDisclosureBody,
  SectionToggleButton,
} from "@bb/shared-ui/prompt-stack-disclosure";
import {
  formatChangeSummary,
  renderChangeSummary,
  selectWorkspaceChangedFilesSection,
  sectionChangeTally,
  type WorkspaceChangedFilesSection,
} from "../workspace-change-summary.js";
import { WorkspaceChangesList } from "../workspace-changes-list.js";
import { useChangedFileActions } from "../changed-files.js";
import { useMergeBase, type MergeBaseState } from "../merge-base.js";
import {
  useGitOtherRepoChanges,
  useGitStatus,
  useGitStatusRows,
  useGitWorkspaces,
  useShowGitChanges,
} from "../queries.js";
import {
  pickWorktree,
  sumWorktreeChanges,
  ThreadWorktrees,
  useOpenWorktreeDiff,
  useThreadWorktreeIds,
  useWorktreeTallies,
  WorktreeIcon,
  WorktreeLabel,
  spansMachines,
  WorktreeState,
  worktreeChangeTally,
  worktreeTitle,
  type Worktree,
  type WorktreeTallies,
} from "../worktrees.js";
import {
  type WorkspaceFileStatus,
  type WorkspaceStatus,
} from "../../contract.js";

const TOGGLE_ID = "thread-prompt-banner-git-toggle";
const BODY_ID = "thread-prompt-banner-git-body";

type SegmentPart = "summary" | "action" | "details";

function useWorktreesHaveChanges(threadId: string, enabled: boolean): boolean {
  const environmentIds = useThreadWorktreeIds(threadId, enabled);
  const workspaces = useGitWorkspaces(environmentIds);
  const statusRows = useGitStatusRows(environmentIds);
  const otherRepos = useGitOtherRepoChanges(
    environmentIds.filter((environmentId) => {
      const outcome = statusRows?.[environmentId]?.outcome;
      return outcome === "available" || outcome === "not_applicable";
    }),
  );
  return environmentIds.some(
    (environmentId) =>
      (worktreeChangeTally(
        workspaces.get(environmentId),
        otherRepos?.[environmentId]?.repos ?? null,
      )?.filesCount ?? 0) > 0,
  );
}

export function useChangedFilesSegmentVisible({
  threadId,
  environment,
}: ExperimentalThreadContextSegmentInput): boolean {
  const show = useShowGitChanges();
  const environmentId = show ? (environment?.id ?? null) : null;
  const { workspace } = useGitStatus(environmentId);
  const worktreesHaveChanges = useWorktreesHaveChanges(
    threadId,
    show && environment === null,
  );
  if (environment === null) return worktreesHaveChanges;
  return (
    environmentId !== null &&
    selectWorkspaceChangedFilesSection(workspace) !== null
  );
}

export function MergeBaseActionView({
  mergeBase,
}: {
  mergeBase: MergeBaseState;
}) {
  const branch = mergeBase.effectiveMergeBaseBranch;
  const candidates = useMemo(
    () =>
      getMergeBaseBranchCandidateGroups({
        mergeBaseBranch: branch,
        mergeBaseBranchRef: mergeBase.selectedBranchRef,
        mergeBaseBranchOptions: mergeBase.options,
        remoteMergeBaseBranchOptions: mergeBase.remoteOptions,
      }),
    [
      branch,
      mergeBase.options,
      mergeBase.remoteOptions,
      mergeBase.selectedBranchRef,
    ],
  );
  if (!mergeBase.showMergeBase || !branch) return null;
  return (
    <BannerActionSlot hideInCompact>
      <Icon name="GitMerge" className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="shrink-0">Merge base</span>
      <BranchPicker
        value={branch}
        options={candidates.options}
        remoteOptions={candidates.remoteOptions}
        variant="minimal"
        emphasizeTriggerValue={false}
        loading={mergeBase.optionsLoading}
        onChange={mergeBase.onChange}
        onOpenChange={mergeBase.onPickerOpenChange}
        onSearchQueryChange={mergeBase.onSearchQueryChange}
        className="max-w-[10rem]"
        muted
        popoverAlign="end"
      />
    </BannerActionSlot>
  );
}

function MergeBaseAction({
  environmentId,
  workspace,
}: {
  environmentId: string;
  workspace: WorkspaceStatus;
}) {
  return (
    <MergeBaseActionView mergeBase={useMergeBase(environmentId, workspace)} />
  );
}

export function ChangedFilesSegmentView({
  part,
  segments,
  isExpanded,
  onToggle,
  toggleRef,
  collapseRef,
  section,
  action,
  onFileClick,
}: Pick<
  ExperimentalThreadContextSegmentProps,
  "segments" | "isExpanded" | "onToggle" | "toggleRef" | "collapseRef"
> & {
  part: SegmentPart;
  section: WorkspaceChangedFilesSection<WorkspaceFileStatus>;
  action: ReactNode;
  onFileClick: (file: WorkspaceFileStatus) => void;
}) {
  if (part === "summary") {
    const tally = sectionChangeTally(section);
    const prefix = section.label;
    return (
      <SectionToggleButton
        buttonRef={toggleRef}
        fillRow
        id={TOGGLE_ID}
        controlsId={BODY_ID}
        icon={
          <Icon
            name="FileDiff"
            className="size-3.5 shrink-0"
            aria-hidden="true"
          />
        }
        label={
          <>
            {prefix} · {renderChangeSummary(tally)}
          </>
        }
        compactLabel={renderChangeSummary(tally)}
        hideLabelInCompact={segments.length > 2}
        ariaLabel={`Changed files: ${prefix}, ${formatChangeSummary(tally)}`}
        isExpanded={isExpanded}
        onToggle={onToggle}
      />
    );
  }
  if (part === "action") return segments.length === 1 ? action : null;
  return (
    <AnimatedDisclosureBody
      collapsedBorder="reserve"
      id={BODY_ID}
      labelledBy={TOGGLE_ID}
      isExpanded={isExpanded}
      collapseLabel="Collapse changed files"
      collapseRef={collapseRef}
      onCollapse={onToggle}
    >
      <WorkspaceChangesList
        files={section.files}
        fileCount={section.stats.fileCount}
        className="max-h-32 px-3 pb-2 pt-1"
        onFileClick={onFileClick}
      />
    </AnimatedDisclosureBody>
  );
}

function SegmentContent({
  environmentId,
  onOpen,
  ...props
}: ExperimentalThreadContextSegmentProps & {
  environmentId: string;
  part: SegmentPart;
  onOpen?: () => void;
}) {
  const { workspace } = useGitStatus(environmentId);
  const actions = useChangedFileActions(environmentId);
  const section = selectWorkspaceChangedFilesSection(workspace);
  if (workspace === undefined || section === null) return null;
  return (
    <ChangedFilesSegmentView
      {...props}
      section={section}
      action={
        props.part === "action" ? (
          <MergeBaseAction
            environmentId={environmentId}
            workspace={workspace}
          />
        ) : null
      }
      onFileClick={(file) => {
        onOpen?.();
        actions.onChangedFileClick({ file, section });
      }}
    />
  );
}

export function summarizeWorktreeChanges(
  worktrees: readonly Worktree[],
  tallies: WorktreeTallies,
) {
  const changed = worktrees.filter(
    (worktree) => (tallies.get(worktree.id)?.filesCount ?? 0) > 0,
  );
  const paused = worktrees.filter(
    (worktree) => worktree.unavailable === "Paused",
  );
  const total = sumWorktreeChanges(
    changed.flatMap((worktree) => {
      const tally = tallies.get(worktree.id);
      return tally === undefined ? [] : [{ worktree, tally }];
    }),
  );
  const count = `${changed.length} ${changed.length === 1 ? "worktree" : "worktrees"}`;
  const pausedSuffix = paused.length === 0 ? "" : ` · ${paused.length} paused`;
  return { changed, paused, total, count, pausedSuffix };
}

export type WorktreeBadges = AppOutlet<{ environmentId: string }>;

function WorktreesSegmentView({
  part,
  worktrees,
  Badges,
  ...props
}: ExperimentalThreadContextSegmentProps & {
  part: SegmentPart;
  worktrees: readonly Worktree[];
  Badges: WorktreeBadges | undefined;
}) {
  const { threadId } = props;
  const tallies = useWorktreeTallies(worktrees);
  const openDiff = useOpenWorktreeDiff(threadId);
  const { changed, paused, total, count, pausedSuffix } =
    summarizeWorktreeChanges(worktrees, tallies);
  const [only] = changed;
  if (only === undefined) return null;
  if (changed.length === 1 && paused.length === 0 && only.otherRepos === null) {
    return (
      <SegmentContent
        {...props}
        part={part}
        environmentId={only.id}
        onOpen={() => pickWorktree(threadId, only.id)}
      />
    );
  }
  if (part === "action") return null;
  if (part === "summary") {
    return (
      <SectionToggleButton
        buttonRef={props.toggleRef}
        fillRow
        id={TOGGLE_ID}
        controlsId={BODY_ID}
        icon={
          <Icon
            name="FileDiff"
            className="size-3.5 shrink-0"
            aria-hidden="true"
          />
        }
        label={
          <>
            {count} · {renderChangeSummary(total)}
            {pausedSuffix}
          </>
        }
        compactLabel={renderChangeSummary(total)}
        hideLabelInCompact={props.segments.length > 2}
        ariaLabel={`Changed files: ${count}, ${formatChangeSummary(total)}${
          paused.length === 0 ? "" : `, ${paused.length} paused`
        }`}
        isExpanded={props.isExpanded}
        onToggle={props.onToggle}
      />
    );
  }
  return (
    <AnimatedDisclosureBody
      collapsedBorder="reserve"
      id={BODY_ID}
      labelledBy={TOGGLE_ID}
      isExpanded={props.isExpanded}
      collapseLabel="Collapse changed files"
      collapseRef={props.collapseRef}
      onCollapse={props.onToggle}
    >
      <ul className="max-h-40 overflow-y-auto px-2 py-1.5">
        {[...changed, ...paused].map((worktree) => (
          <li key={worktree.id}>
            <button
              type="button"
              data-worktree-changes={worktree.id}
              title={worktreeTitle(worktree)}
              className="flex h-6.5 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-xs transition-colors hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:h-9"
              onClick={() => openDiff(worktree.id)}
            >
              <WorktreeIcon worktree={worktree} />
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <WorktreeLabel
                  worktree={worktree}
                  showMachine={spansMachines([...changed, ...paused])}
                />
                {Badges === undefined ? null : (
                  <Badges input={{ environmentId: worktree.id }} />
                )}
              </span>
              <WorktreeState
                worktree={worktree}
                tally={tallies.get(worktree.id)}
                showFiles
              />
            </button>
          </li>
        ))}
      </ul>
      {paused.length === 0 ? null : (
        <p className="px-4 pb-2 text-2xs text-muted-foreground">
          The total counts the worktrees bb can read now. A paused machine is
          listed, not counted.
        </p>
      )}
    </AnimatedDisclosureBody>
  );
}

function WorktreesSegmentContent({
  part,
  Badges,
  ...props
}: ExperimentalThreadContextSegmentProps & {
  part: SegmentPart;
  Badges: WorktreeBadges | undefined;
}) {
  const show = useShowGitChanges();
  return (
    <ThreadWorktrees
      threadId={props.threadId}
      enabled={show}
      render={(worktrees) => (
        <WorktreesSegmentView
          {...props}
          part={part}
          worktrees={worktrees}
          Badges={Badges}
        />
      )}
    />
  );
}

export function changedFilesSegmentPart(
  part: SegmentPart,
  Badges?: WorktreeBadges,
) {
  return function ChangedFilesSegmentPart(
    props: ExperimentalThreadContextSegmentProps,
  ) {
    return props.environment === null ? (
      <WorktreesSegmentContent {...props} part={part} Badges={Badges} />
    ) : (
      <SegmentContent
        {...props}
        part={part}
        environmentId={props.environment.id}
      />
    );
  };
}
