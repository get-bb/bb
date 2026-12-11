import { useState } from "react";
import {
  experimental_InfoSection as InfoSection,
  experimental_ThreadInfoEnvironmentRows as ThreadInfoEnvironmentRows,
  type ExperimentalThreadInfoProps,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { INFO_LIST_LEADING_CLASS } from "@bb/shared-ui/info-list-row";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  ResumeMachineButton,
  ThreadWorktrees,
  WorktreeIcon,
  WorktreeLabel,
  WorktreeState,
  spansMachines,
  useOpenWorktreeDiff,
  useWorktreeTallies,
  worktreeTitle,
  type ChangeTally,
  type Worktree,
} from "../worktrees.js";

function WorktreeActions({
  worktree,
  onShowDiff,
}: {
  worktree: Worktree;
  onShowDiff: (environmentId: string) => void;
}) {
  const pausedHost =
    worktree.unavailable === "Paused" ? (worktree.host?.id ?? null) : null;
  if (worktree.unavailable !== null && pausedHost === null) return null;
  return (
    <div className="flex items-center gap-1.5">
      {worktree.unavailable === null ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-6 gap-1 px-2 text-xs"
          onClick={() => onShowDiff(worktree.id)}
        >
          <Icon name="FileDiff" className="size-3" aria-hidden="true" />
          Show diff
        </Button>
      ) : null}
      {pausedHost === null ? null : <ResumeMachineButton hostId={pausedHost} />}
    </div>
  );
}

function WorktreeRow({
  threadId,
  projectId,
  worktree,
  tally,
  showMachine,
  defaultOpen,
  onShowDiff,
}: {
  threadId: string;
  projectId: string;
  worktree: Worktree;
  tally: ChangeTally | undefined;
  showMachine: boolean;
  defaultOpen: boolean;
  onShowDiff: (environmentId: string) => void;
}) {
  const openable = worktree.unavailable !== "Removed";
  const [open, setOpen] = useState(defaultOpen && openable);
  return (
    <li className="list-none" data-worktree={worktree.id}>
      <button
        type="button"
        aria-expanded={openable ? open : undefined}
        disabled={!openable}
        title={worktreeTitle(worktree)}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          "group/worktree -mx-1 flex h-6 w-[calc(100%+0.5rem)] min-w-0 items-center gap-1.5 rounded px-1 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:h-7",
          openable && "hover:bg-state-hover",
        )}
      >
        <span className={cn(INFO_LIST_LEADING_CLASS, "relative")}>
          <WorktreeIcon
            worktree={worktree}
            className={cn(
              openable &&
                "group-hover/worktree:opacity-0 group-focus-visible/worktree:opacity-0",
            )}
          />
          {openable ? (
            <Icon
              name="ChevronDown"
              className={cn(
                "absolute size-3 shrink-0 text-subtle-foreground opacity-0 transition-transform group-hover/worktree:opacity-100 group-focus-visible/worktree:opacity-100",
                !open && "-rotate-90",
              )}
              aria-hidden="true"
            />
          ) : null}
        </span>
        <WorktreeLabel
          worktree={worktree}
          showMachine={showMachine}
          className="flex-1"
        />
        <WorktreeState worktree={worktree} tally={tally} showFiles />
      </button>
      {open ? (
        <div
          className="flex min-w-0 flex-col gap-1.5 pt-1.5 pb-2.5 pl-[18px]"
          data-worktree-details={worktree.id}
        >
          <ThreadInfoEnvironmentRows
            threadId={threadId}
            projectId={projectId}
            environment={{ id: worktree.id }}
            omitEnvironmentRow
          />
          <WorktreeActions worktree={worktree} onShowDiff={onShowDiff} />
        </div>
      ) : null}
    </li>
  );
}

function Section({
  threadId,
  projectId,
  worktrees,
}: {
  threadId: string;
  projectId: string;
  worktrees: readonly Worktree[];
}) {
  const tallies = useWorktreeTallies(worktrees);
  const openDiff = useOpenWorktreeDiff(threadId);
  if (worktrees.length === 0) return null;
  const machines = new Set(
    worktrees.flatMap((worktree) =>
      worktree.host === null ? [] : [worktree.host.id],
    ),
  ).size;
  const showMachine = spansMachines(worktrees);
  const machineName = !showMachine
    ? (worktrees[0]?.host?.name ?? null)
    : machines > 1
      ? `${machines} machines`
      : null;
  return (
    <InfoSection
      label="Worktrees"
      count={worktrees.length}
      trailing={
        machineName === null ? undefined : (
          <span className="min-w-0 truncate text-xs text-muted-foreground">
            on {machineName}
          </span>
        )
      }
    >
      <ul className="m-0 p-0">
        {worktrees.map((worktree) => (
          <WorktreeRow
            key={worktree.id}
            threadId={threadId}
            projectId={projectId}
            worktree={worktree}
            tally={tallies.get(worktree.id)}
            showMachine={showMachine}
            defaultOpen={worktrees.length === 1}
            onShowDiff={openDiff}
          />
        ))}
      </ul>
    </InfoSection>
  );
}

export function WorktreesInfoSection({
  threadId,
  projectId,
  environment,
}: ExperimentalThreadInfoProps) {
  if (environment !== null) return null;
  return (
    <ThreadWorktrees
      threadId={threadId}
      render={(worktrees) => (
        <Section
          threadId={threadId}
          projectId={projectId}
          worktrees={worktrees}
        />
      )}
    />
  );
}
