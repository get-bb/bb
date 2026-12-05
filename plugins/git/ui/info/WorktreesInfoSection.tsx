import { useState } from "react";
import {
  experimental_InfoSection as InfoSection,
  type ExperimentalThreadInfoProps,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  ResumeMachineButton,
  StateDot,
  ThreadWorktrees,
  WorktreeState,
  machineStateOf,
  useOpenWorktreeDiff,
  useWorktreeTallies,
  type Worktree,
  type WorktreeTallies,
} from "../worktrees.js";
import {
  BranchInfoRow,
  GitStatusInfoRow,
  MergeBaseInfoRow,
} from "./GitInfoRows.js";

interface MachineGroup {
  key: string;
  name: string | null;
  hostId: string | null;
  worktrees: Worktree[];
}

export function groupWorktreesByMachine(
  worktrees: readonly Worktree[],
): readonly MachineGroup[] {
  const groups = new Map<string, MachineGroup>();
  for (const worktree of worktrees) {
    const key = worktree.host?.id ?? "";
    const group = groups.get(key) ?? {
      key,
      name: worktree.host?.name ?? null,
      hostId: worktree.host?.id ?? null,
      worktrees: [],
    };
    group.worktrees.push(worktree);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function MachineLine({ group }: { group: MachineGroup }) {
  const state = machineStateOf(group.worktrees);
  if (group.name === null) return null;
  return (
    <div
      className="flex min-w-0 items-center gap-1.5 py-1 text-xs"
      data-worktree-machine={group.name}
    >
      <Icon
        name="Laptop"
        className="size-3.5 shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
      <span className="min-w-0 truncate font-medium">{group.name}</span>
      <StateDot state={state} />
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        {state ?? "Online"}
      </span>
      {state === "Paused" && group.hostId !== null ? (
        <ResumeMachineButton hostId={group.hostId} />
      ) : null}
    </div>
  );
}

function WorktreeRow({
  threadId,
  projectId,
  worktree,
  tallies,
  onShowDiff,
}: {
  threadId: string;
  projectId: string;
  worktree: Worktree;
  tallies: WorktreeTallies;
  onShowDiff: (environmentId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const usable = worktree.unavailable === null;
  const removed = worktree.unavailable === "Removed";
  return (
    <li className="list-none" data-worktree={worktree.id}>
      <button
        type="button"
        aria-expanded={usable ? open : undefined}
        disabled={!usable}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          "flex w-full min-w-0 items-start gap-1.5 rounded py-1 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          usable && "hover:bg-state-hover",
        )}
      >
        <Icon
          name="ChevronDown"
          className={cn(
            "mt-0.5 size-3 shrink-0 text-muted-foreground transition-transform",
            !open && "-rotate-90",
            !usable && "opacity-0",
          )}
          aria-hidden="true"
        />
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className={cn(
              "truncate",
              !usable && "text-muted-foreground",
              removed && "line-through",
            )}
          >
            {worktree.name}
          </span>
          {worktree.path === null ? null : (
            <span
              className="truncate font-mono text-2xs text-muted-foreground [direction:rtl] [text-align:left]"
              title={worktree.path}
            >
              <bdi>{worktree.path}</bdi>
            </span>
          )}
        </span>
        <WorktreeState
          worktree={worktree}
          tally={tallies.get(worktree.id)}
          showFiles
        />
      </button>
      {open && usable ? (
        <div className="pb-2 pl-[18px]" data-worktree-details={worktree.id}>
          <BranchInfoRow
            threadId={threadId}
            projectId={projectId}
            environment={{ id: worktree.id }}
          />
          <MergeBaseInfoRow
            threadId={threadId}
            projectId={projectId}
            environment={{ id: worktree.id }}
          />
          <GitStatusInfoRow
            threadId={threadId}
            projectId={projectId}
            environment={{ id: worktree.id }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-1 h-6 gap-1 px-2 text-xs"
            onClick={() => onShowDiff(worktree.id)}
          >
            <Icon name="FileDiff" className="size-3" aria-hidden="true" />
            Show diff
          </Button>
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
  const groups = groupWorktreesByMachine(worktrees);
  const machines = groups.filter((group) => group.name !== null).length;
  return (
    <InfoSection
      label="Worktrees"
      count={worktrees.length}
      trailing={
        machines > 1 ? (
          <span className="text-xs text-muted-foreground">
            on {machines} machines
          </span>
        ) : undefined
      }
    >
      {groups.map((group) => (
        <div key={group.key}>
          <MachineLine group={group} />
          <ul>
            {group.worktrees.map((worktree) => (
              <WorktreeRow
                key={worktree.id}
                threadId={threadId}
                projectId={projectId}
                worktree={worktree}
                tallies={tallies}
                onShowDiff={openDiff}
              />
            ))}
          </ul>
        </div>
      ))}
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
