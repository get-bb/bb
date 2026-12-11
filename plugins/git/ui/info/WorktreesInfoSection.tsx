import { useState } from "react";
import {
  experimental_InfoSection as InfoSection,
  experimental_machineIconName,
  experimental_ThreadInfoEnvironmentRows as ThreadInfoEnvironmentRows,
  type ExperimentalThreadInfoProps,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "@bb/shared-ui/icon";
import { INFO_LIST_LEADING_CLASS } from "@bb/shared-ui/info-list-row";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  ResumeMachineButton,
  ThreadWorktrees,
  WorktreeIcon,
  WorktreeLabel,
  WorktreeState,
  machineState,
  spansMachines,
  useWorktreeTallies,
  worktreeTitle,
  type ChangeTally,
  type Worktree,
} from "../worktrees.js";

const ENVIRONMENT_ONLY = ["environment"] as const;
const ENVIRONMENT_AND_MACHINE = ["environment", "machine"] as const;

interface MachineGroup {
  id: string;
  name: string;
  icon: string;
  hostId: string | null;
  state: string | null;
  worktrees: Worktree[];
}

function groupByMachine(worktrees: readonly Worktree[]): MachineGroup[] {
  const groups = new Map<string, MachineGroup>();
  for (const worktree of worktrees) {
    const id = worktree.host?.id ?? "";
    let group = groups.get(id);
    if (group === undefined) {
      group = {
        id,
        name: worktree.host?.name ?? "Unknown machine",
        icon:
          worktree.host?.icon ??
          experimental_machineIconName({ kind: null, os: null }),
        hostId: worktree.host?.id ?? null,
        state: null,
        worktrees: [],
      };
      groups.set(id, group);
    }
    group.state ??= machineState(worktree);
    group.worktrees.push(worktree);
  }
  return [...groups.values()];
}

function ResumeAction({ worktree }: { worktree: Worktree }) {
  if (worktree.unavailable !== "Paused" || worktree.host === null) return null;
  return (
    <div className="flex items-center">
      <ResumeMachineButton hostId={worktree.host.id} />
    </div>
  );
}

function WorktreeRow({
  threadId,
  projectId,
  worktree,
  tally,
  grouped,
  open,
  onToggle,
}: {
  threadId: string;
  projectId: string;
  worktree: Worktree;
  tally: ChangeTally | undefined;
  grouped: boolean;
  open: boolean;
  onToggle: (environmentId: string) => void;
}) {
  const openable = worktree.unavailable !== "Removed";
  return (
    <li className="list-none" data-worktree={worktree.id}>
      <button
        type="button"
        aria-expanded={openable ? open : undefined}
        disabled={!openable}
        title={worktreeTitle(worktree)}
        onClick={() => onToggle(worktree.id)}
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
        <WorktreeLabel worktree={worktree} className="flex-1" />
        <WorktreeState
          worktree={worktree}
          tally={tally}
          showFiles
          showMachineState={!grouped}
        />
      </button>
      {open ? (
        <div
          className="mt-1 mb-2 ml-[5px] flex min-w-0 flex-col gap-1.5 border-l border-border py-0.5 pl-3"
          data-worktree-details={worktree.id}
        >
          <ThreadInfoEnvironmentRows
            threadId={threadId}
            projectId={projectId}
            environment={{ id: worktree.id }}
            omitRows={grouped ? ENVIRONMENT_AND_MACHINE : ENVIRONMENT_ONLY}
          />
          {grouped ? null : <ResumeAction worktree={worktree} />}
        </div>
      ) : null}
    </li>
  );
}

function MachineHeading({ group }: { group: MachineGroup }) {
  return (
    <div
      className="flex h-6 min-w-0 items-center gap-1.5 text-xs max-md:pointer-coarse:h-7"
      data-machine={group.id}
    >
      <span className={INFO_LIST_LEADING_CLASS}>
        <Icon
          name={group.icon}
          className="size-3.5 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          group.state === null ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {group.name}
      </span>
      {group.state === null ? null : (
        <span className="shrink-0 text-muted-foreground">{group.state}</span>
      )}
      {group.state === "Paused" && group.hostId !== null ? (
        <ResumeMachineButton hostId={group.hostId} />
      ) : null}
    </div>
  );
}

const NO_TOGGLES: ReadonlyMap<string, boolean> = new Map();

function Section({
  threadId,
  projectId,
  worktrees,
  loading,
}: {
  threadId: string;
  projectId: string;
  worktrees: readonly Worktree[];
  loading: boolean;
}) {
  const tallies = useWorktreeTallies(worktrees);
  const [toggled, setToggled] = useState(NO_TOGGLES);
  const openByDefault = !loading && worktrees.length === 1;
  const isOpen = (id: string) => toggled.get(id) ?? openByDefault;
  const toggle = (id: string) =>
    setToggled((current) =>
      new Map(current).set(id, !(current.get(id) ?? openByDefault)),
    );
  if (worktrees.length === 0) return null;
  const rowFor = (worktree: Worktree, grouped: boolean) => (
    <WorktreeRow
      key={worktree.id}
      threadId={threadId}
      projectId={projectId}
      worktree={worktree}
      tally={tallies.get(worktree.id)}
      grouped={grouped}
      open={worktree.unavailable !== "Removed" && isOpen(worktree.id)}
      onToggle={toggle}
    />
  );
  return (
    <InfoSection label="Worktrees" count={worktrees.length}>
      {spansMachines(worktrees) ? (
        <ul className="m-0 flex flex-col gap-1 p-0">
          {groupByMachine(worktrees).map((group) => (
            <li key={group.id} className="list-none">
              <MachineHeading group={group} />
              <ul className="m-0 mt-0.5 ml-[5px] border-l border-border p-0 pl-3">
                {group.worktrees.map((worktree) => rowFor(worktree, true))}
              </ul>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="m-0 p-0">
          {worktrees.map((worktree) => rowFor(worktree, false))}
        </ul>
      )}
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
      render={(worktrees, loading) => (
        <Section
          threadId={threadId}
          projectId={projectId}
          worktrees={worktrees}
          loading={loading}
        />
      )}
    />
  );
}
