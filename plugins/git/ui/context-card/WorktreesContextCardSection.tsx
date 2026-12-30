import { Ui, ThreadsView } from "@get-bb/plugin";
import { type ThreadContextCardProps } from "@get-bb/plugin/ui";
import {
  ThreadWorktrees,
  WorktreeIcon,
  WorktreeLabel,
  WorktreeState,
  spansMachines,
  useOpenWorktreeDiff,
  useWorktreeTallies,
  worktreeTitle,
  type Worktree,
} from "../worktrees.js";

function Section({
  threadId,
  worktrees,
}: {
  threadId: string;
  worktrees: readonly Worktree[];
}) {
  const tallies = useWorktreeTallies(worktrees);
  const openDiff = useOpenWorktreeDiff(threadId);
  if (worktrees.length === 0) return null;
  const showMachine = spansMachines(worktrees);
  return (
    <Ui.InfoSection label="Worktrees" count={worktrees.length}>
      <Ui.InfoList
        items={worktrees}
        getKey={(worktree) => worktree.id}
        limit={4}
        renderItem={(worktree) => (
          <li className="list-none" data-worktree={worktree.id}>
            <ThreadsView.ThreadContextCardRow
              leading={<WorktreeIcon worktree={worktree} />}
              label={
                <WorktreeLabel worktree={worktree} showMachine={showMachine} />
              }
              title={worktreeTitle(worktree)}
              trailing={
                <WorktreeState
                  worktree={worktree}
                  tally={tallies.get(worktree.id)}
                />
              }
              onClick={() => openDiff(worktree.id)}
            />
          </li>
        )}
      />
    </Ui.InfoSection>
  );
}

export function WorktreesContextCardSection({
  threadId,
  environment,
}: ThreadContextCardProps) {
  if (environment !== null) return null;
  return (
    <ThreadWorktrees
      threadId={threadId}
      render={(worktrees) => (
        <Section threadId={threadId} worktrees={worktrees} />
      )}
    />
  );
}
