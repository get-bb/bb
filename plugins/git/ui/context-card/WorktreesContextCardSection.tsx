import {
  experimental_InfoList as InfoList,
  experimental_InfoSection as InfoSection,
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  type ExperimentalThreadContextCardProps,
} from "@get-bb/plugin-sdk/app";
import {
  StateDot,
  ThreadWorktrees,
  WorktreeLabel,
  WorktreeState,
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
  return (
    <InfoSection label="Worktrees" count={worktrees.length}>
      <InfoList
        items={worktrees}
        getKey={(worktree) => worktree.id}
        limit={4}
        renderItem={(worktree) => (
          <li className="list-none" data-worktree={worktree.id}>
            <ThreadContextCardRow
              leading={<StateDot state={worktree.unavailable} />}
              label={<WorktreeLabel worktree={worktree} />}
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
    </InfoSection>
  );
}

export function WorktreesContextCardSection({
  threadId,
  environment,
}: ExperimentalThreadContextCardProps) {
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
