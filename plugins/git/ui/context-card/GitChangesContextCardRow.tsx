import {
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  experimental_useAppPanel as useAppPanel,
  type ExperimentalThreadContextCardProps,
} from "@get-bb/plugin-sdk/app";
import { DiffStatsTally } from "@bb/shared-ui/diff-stats-tally";
import {
  formatChangeSummary,
  workspaceChangeTotal,
} from "../workspace-change-summary.js";
import { GIT_DIFF_TAB_ID } from "../../contract.js";
import { useGitStatus, useShowGitChanges } from "../queries.js";
import {
  ThreadWorktrees,
  useOpenWorktreeDiff,
  useWorktreeTallies,
  WorktreeIcon,
  WorktreeLabel,
  WorktreeState,
  worktreeTitle,
  type ChangeTally,
  type Worktree,
} from "../worktrees.js";

function ChangesRow({ tally, title }: { tally: ChangeTally; title: string }) {
  const panel = useAppPanel();
  return (
    <ThreadContextCardRow
      icon="FileDiff"
      label="Changes"
      title={title}
      trailing={
        <DiffStatsTally
          insertions={tally.insertions}
          deletions={tally.deletions}
        />
      }
      onClick={() => {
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

function OnlyWorktreeRow({
  threadId,
  worktree,
}: {
  threadId: string;
  worktree: Worktree;
}) {
  const tallies = useWorktreeTallies([worktree]);
  const openDiff = useOpenWorktreeDiff(threadId);
  return (
    <ThreadContextCardRow
      leading={<WorktreeIcon worktree={worktree} />}
      label={<WorktreeLabel worktree={worktree} />}
      title={worktreeTitle(worktree)}
      trailing={
        <WorktreeState worktree={worktree} tally={tallies.get(worktree.id)} />
      }
      onClick={() => openDiff(worktree.id)}
    />
  );
}

function OnlyWorktreeCardRow({ threadId }: { threadId: string }) {
  return (
    <ThreadWorktrees
      threadId={threadId}
      render={(worktrees) => {
        const [only] = worktrees;
        return worktrees.length === 1 && only !== undefined ? (
          <OnlyWorktreeRow threadId={threadId} worktree={only} />
        ) : null;
      }}
    />
  );
}

export function GitChangesContextCardRow({
  threadId,
  environment,
}: ExperimentalThreadContextCardProps) {
  const environmentId = useShowGitChanges() ? (environment?.id ?? null) : null;
  const { workspace } = useGitStatus(environmentId);
  if (environment === null) return <OnlyWorktreeCardRow threadId={threadId} />;
  if (environmentId === null || !workspace) return null;
  if (workspace.allChanges.fileCount === 0) return null;
  const tally = workspaceChangeTotal(workspace);
  return (
    <ChangesRow
      tally={tally}
      title={`All changes: ${formatChangeSummary(tally)}`}
    />
  );
}
