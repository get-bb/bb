import { useState } from "react";
import {
  experimental_DetailRow as DetailRow,
  experimental_InfoSection as InfoSection,
  type ExperimentalThreadInfoProps,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { INFO_LIST_LEADING_CLASS } from "@bb/shared-ui/info-list-row";
import { cn, formatHomePathForDisplay } from "@bb/shared-ui/lib/utils";
import { useFittedPathMiddle } from "@bb/shared-ui/truncate-path-middle";
import {
  ResumeMachineButton,
  ThreadWorktrees,
  WorktreeState,
  machineStateOf,
  useOpenWorktreeDiff,
  useWorktreeTallies,
  worktreeTitle,
  type Worktree,
  type WorktreeTallies,
} from "../worktrees.js";
import {
  BranchInfoRow,
  CopyableValue,
  GitStatusInfoRow,
  MergeBaseInfoRow,
} from "./GitInfoRows.js";

const FALLBACK_MACHINE_ICON = "Laptop";

interface MachineGroup {
  key: string;
  name: string | null;
  hostId: string | null;
  icon: string;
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
      icon: worktree.host?.icon ?? FALLBACK_MACHINE_ICON,
      worktrees: [],
    };
    group.worktrees.push(worktree);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function MachineIcon({ icon }: { icon: string }) {
  return (
    <Icon
      name={icon}
      className="size-3 shrink-0 text-subtle-foreground"
      aria-hidden="true"
    />
  );
}

function MachineLine({ group }: { group: MachineGroup }) {
  const state = machineStateOf(group.worktrees);
  if (group.name === null) return null;
  return (
    <div
      className="flex h-6 min-w-0 items-center gap-1.5 text-xs max-md:pointer-coarse:h-7"
      data-worktree-machine={group.name}
    >
      <span className={INFO_LIST_LEADING_CLASS}>
        <MachineIcon icon={group.icon} />
      </span>
      <span className="min-w-0 truncate font-medium text-foreground">
        {group.name}
      </span>
      {state === null ? null : (
        <span className="min-w-0 flex-1 truncate text-subtle-foreground">
          {state}
        </span>
      )}
      {state === "Paused" && group.hostId !== null ? (
        <ResumeMachineButton hostId={group.hostId} />
      ) : null}
    </div>
  );
}

function measureCopyIconWidth(container: HTMLElement): number {
  const icon = container.querySelector("button svg");
  const label = icon?.closest("button");
  if (!icon || !label) return 0;
  const gap = Number.parseFloat(getComputedStyle(label).columnGap);
  return icon.getBoundingClientRect().width + (Number.isNaN(gap) ? 0 : gap);
}

function DirectoryRow({ path }: { path: string }) {
  const { containerRef, fitted } = useFittedPathMiddle<HTMLDivElement>(
    formatHomePathForDisplay(path),
    measureCopyIconWidth,
  );
  return (
    <DetailRow icon="FolderOpen" label="Directory">
      <div ref={containerRef} className="min-w-0">
        <CopyableValue
          text={path}
          label="Copy directory"
          title={path}
          successMessage="Directory copied"
          errorMessage="Failed to copy directory"
        >
          {fitted}
        </CopyableValue>
      </div>
    </DetailRow>
  );
}

function WorktreeRow({
  threadId,
  projectId,
  worktree,
  tallies,
  machineState,
  onShowDiff,
}: {
  threadId: string;
  projectId: string;
  worktree: Worktree;
  tallies: WorktreeTallies;
  machineState: string | null;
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
        title={worktreeTitle(worktree)}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          "-mx-1 flex h-6 w-[calc(100%+0.5rem)] min-w-0 items-center gap-1.5 rounded px-1 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:h-7",
          usable && "hover:bg-state-hover",
        )}
      >
        <span className={INFO_LIST_LEADING_CLASS}>
          {usable ? (
            <Icon
              name="ChevronDown"
              className={cn(
                "size-3 shrink-0 text-subtle-foreground transition-transform",
                !open && "-rotate-90",
              )}
              aria-hidden="true"
            />
          ) : null}
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            !usable && "text-muted-foreground",
            removed && "line-through",
          )}
        >
          {worktree.label}
        </span>
        {machineState !== null &&
        worktree.unavailable === machineState ? null : (
          <WorktreeState
            worktree={worktree}
            tally={tallies.get(worktree.id)}
            showFiles
          />
        )}
      </button>
      {open && usable ? (
        <div
          className="flex flex-col gap-1.5 pt-1.5 pb-2.5 pl-[18px]"
          data-worktree-details={worktree.id}
        >
          <BranchInfoRow
            threadId={threadId}
            projectId={projectId}
            environment={{ id: worktree.id }}
          />
          {worktree.path === null ? null : (
            <DirectoryRow path={worktree.path} />
          )}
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
          <div>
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
          </div>
        </div>
      ) : null}
    </li>
  );
}

function SingleMachine({ group }: { group: MachineGroup }) {
  return (
    <span
      className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
      data-worktree-machine={group.name}
    >
      <MachineIcon icon={group.icon} />
      <span className="min-w-0 truncate">{group.name}</span>
    </span>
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
  const named = groups.filter((group) => group.name !== null);
  const onlyMachine =
    groups.length === 1 &&
    named.length === 1 &&
    machineStateOf(named[0]!.worktrees) === null
      ? named[0]!
      : null;
  return (
    <InfoSection
      label="Worktrees"
      count={worktrees.length}
      trailing={
        onlyMachine !== null ? (
          <SingleMachine group={onlyMachine} />
        ) : named.length > 1 ? (
          <span className="text-xs text-muted-foreground">
            on {named.length} machines
          </span>
        ) : undefined
      }
    >
      {groups.map((group) => (
        <div key={group.key} className="[&+&]:mt-1.5">
          {onlyMachine === null ? <MachineLine group={group} /> : null}
          <ul className="m-0 p-0">
            {group.worktrees.map((worktree) => (
              <WorktreeRow
                key={worktree.id}
                machineState={
                  onlyMachine === null && group.name !== null
                    ? machineStateOf(group.worktrees)
                    : null
                }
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
