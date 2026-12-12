import { useMemo } from "react";
import {
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  experimental_useAppPanel as useAppPanel,
  type ExperimentalThreadContextCardProps,
} from "@get-bb/plugin-sdk/app";
import { DiffStatsTally } from "@bb/shared-ui/diff-stats-tally";
import {
  formatChangeSummary,
  toChangeTally,
} from "../workspace-change-summary.js";
import { GIT_DIFF_TAB_ID } from "../../contract.js";
import {
  useGitStatus,
  useGitWorkspaces,
  useShowGitChanges,
} from "../queries.js";
import {
  addTallies,
  NO_CHANGES,
  pickWorktree,
  sumRepoChanges,
  sumWorktreeChanges,
  ThreadWorktrees,
  type ChangeTally,
  type Worktree,
  useThreadUsesWorktrees,
} from "../worktrees.js";

function ChangesRow({
  label = "Changes",
  tally,
  title,
  onOpen,
}: {
  label?: string;
  tally: ChangeTally;
  title: string;
  onOpen?: () => void;
}) {
  const panel = useAppPanel();
  return (
    <ThreadContextCardRow
      icon="FileDiff"
      label={label}
      title={title}
      trailing={
        <DiffStatsTally
          insertions={tally.insertions}
          deletions={tally.deletions}
        />
      }
      onClick={() => {
        onOpen?.();
        panel.openTab({
          tab: {
            id: GIT_DIFF_TAB_ID,
            context: { kind: "thread" },
            availability: "fixed",
          },
        });
      }}
    />
  );
}

function WorktreesChangesTotal({
  threadId,
  worktrees,
}: {
  threadId: string;
  worktrees: readonly Worktree[];
}) {
  const usable = useMemo(
    () => worktrees.filter((worktree) => worktree.unavailable === null),
    [worktrees],
  );
  const workspaces = useGitWorkspaces(
    useMemo(() => usable.map((worktree) => worktree.id), [usable]),
  );
  const changed = usable.flatMap((worktree) => {
    const workspace = workspaces.get(worktree.id);
    const tally = addTallies(
      workspace === undefined
        ? NO_CHANGES
        : toChangeTally(workspace.allChanges),
      sumRepoChanges(worktree.otherRepos),
    );
    return tally.filesCount === 0 ? [] : [{ worktree, tally }];
  });
  const [first] = changed;
  if (first === undefined) return null;
  const total = sumWorktreeChanges(changed);
  return (
    <ChangesRow
      label={
        changed.length === 1
          ? "Changes"
          : `Changes · ${changed.length} worktrees`
      }
      tally={total}
      title={
        changed.length === 1
          ? `All changes: ${formatChangeSummary(total)}`
          : `All changes in ${changed.length} worktrees: ${formatChangeSummary(total)}`
      }
      onOpen={
        changed.length === 1
          ? () => pickWorktree(threadId, first.worktree.id)
          : undefined
      }
    />
  );
}

function WorktreesChangesRow({ threadId }: { threadId: string }) {
  const show = useShowGitChanges();
  return (
    <ThreadWorktrees
      threadId={threadId}
      enabled={show}
      render={(worktrees) => (
        <WorktreesChangesTotal threadId={threadId} worktrees={worktrees} />
      )}
    />
  );
}

export function GitChangesContextCardRow({
  threadId,
  environment,
}: ExperimentalThreadContextCardProps) {
  const environmentId = useShowGitChanges() ? (environment?.id ?? null) : null;
  const { workspace } = useGitStatus(environmentId);
  const usesWorktrees = useThreadUsesWorktrees(threadId, environment);
  if (usesWorktrees) return <WorktreesChangesRow threadId={threadId} />;
  if (environmentId === null || !workspace) return null;
  if (workspace.allChanges.fileCount === 0) return null;
  const tally = toChangeTally(workspace.allChanges);
  return (
    <ChangesRow
      tally={tally}
      title={`All changes: ${formatChangeSummary(tally)}`}
    />
  );
}
