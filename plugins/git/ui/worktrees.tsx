import {
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  experimental_useAppPanel as useAppPanel,
  experimental_useEnvironment as useEnvironment,
  experimental_useThread as useThread,
  useSdk,
  type ExperimentalEnvironmentState,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb/shared-ui/button";
import { DiffStatsTally } from "@bb/shared-ui/diff-stats-tally";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import { GIT_DIFF_TAB_ID } from "../contract.js";
import { useGitWorkspaces } from "./queries.js";
import {
  formatChangeSummary,
  selectWorkspaceChangedFilesSection,
  toChangeTally,
} from "./workspace-change-summary.js";

export type ChangeTally = ReturnType<typeof toChangeTally>;

export interface Worktree {
  id: string;
  machine: string | null;
  name: string;
  path: string | null;
  host: { id: string; name: string } | null;
  unavailable: string | null;
}

export type WorktreeTallies = ReadonlyMap<string, ChangeTally>;

const NO_IDS: readonly string[] = [];
const NO_WORKTREES: readonly Worktree[] = [];
const MACHINE_STATES = new Set([
  "Paused",
  "Pausing",
  "Resuming",
  "Offline",
  "Removing",
  "Cleanup failed",
  "Machine removed",
]);
const pickedByThread = new Map<string, string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function pickWorktree(threadId: string, environmentId: string): void {
  if (pickedByThread.get(threadId) === environmentId) return;
  pickedByThread.set(threadId, environmentId);
  for (const listener of listeners) listener();
}

export function usePickedWorktree(threadId: string): string | null {
  return useSyncExternalStore(
    subscribe,
    () => pickedByThread.get(threadId) ?? null,
  );
}

export function useThreadWorktreeIds(
  threadId: string,
  enabled: boolean,
): readonly string[] {
  return (
    useThread(enabled ? threadId : "").thread?.workEnvironmentIds ?? NO_IDS
  );
}

function toWorktree(
  id: string,
  state: ExperimentalEnvironmentState,
): Worktree | null {
  if (state.status === "loading") return null;
  const { environment } = state;
  if (environment === null) {
    return {
      id,
      machine: null,
      name: id,
      path: null,
      host: null,
      unavailable: "Removed",
    };
  }
  const { host, workspaceTag } = environment;
  const prefix = host?.named === true ? `${host.name}:` : null;
  const tagged = prefix !== null && workspaceTag.startsWith(prefix);
  return {
    id,
    machine: tagged && host !== null ? host.name : null,
    name: tagged ? workspaceTag.slice(prefix.length) : workspaceTag,
    path: environment.path,
    host: host === null ? null : { id: host.id, name: host.name },
    unavailable: environment.unavailableLabel,
  };
}

export function sortWorktrees(
  worktrees: readonly Worktree[],
): readonly Worktree[] {
  return [
    ...worktrees.filter((worktree) => worktree.unavailable === null),
    ...worktrees.filter((worktree) => worktree.unavailable !== null),
  ];
}

interface CollectProps {
  ids: readonly string[];
  index: number;
  collected: readonly Worktree[];
  render: (worktrees: readonly Worktree[], loading: boolean) => ReactNode;
  loading: boolean;
}

function CollectWorktrees({
  ids,
  index,
  collected,
  render,
  loading,
}: CollectProps) {
  const id = ids[index] ?? "";
  const state = useEnvironment(id);
  const worktree = useMemo(() => toWorktree(id, state), [id, state]);
  const next = useMemo(
    () => (worktree === null ? collected : [...collected, worktree]),
    [collected, worktree],
  );
  const sorted = useMemo(() => sortWorktrees(next), [next]);
  const nextLoading = loading || worktree === null;
  const nextId = ids[index + 1];
  if (nextId !== undefined) {
    return (
      <CollectWorktrees
        key={nextId}
        ids={ids}
        index={index + 1}
        collected={next}
        render={render}
        loading={nextLoading}
      />
    );
  }
  return <>{render(sorted, nextLoading)}</>;
}

export function ThreadWorktrees({
  threadId,
  enabled = true,
  render,
}: {
  threadId: string;
  enabled?: boolean;
  render: (worktrees: readonly Worktree[], loading: boolean) => ReactNode;
}) {
  const ids = useThreadWorktreeIds(threadId, enabled);
  const firstId = ids[0];
  if (firstId === undefined) return <>{render(NO_WORKTREES, false)}</>;
  return (
    <CollectWorktrees
      key={firstId}
      ids={ids}
      index={0}
      collected={NO_WORKTREES}
      render={render}
      loading={false}
    />
  );
}

export function useWorktreeTallies(
  worktrees: readonly Worktree[],
): WorktreeTallies {
  const usableIds = useMemo(
    () =>
      worktrees
        .filter((worktree) => worktree.unavailable === null)
        .map((worktree) => worktree.id),
    [worktrees],
  );
  const workspaces = useGitWorkspaces(usableIds);
  return useMemo(() => {
    const tallies = new Map<string, ChangeTally>();
    for (const id of usableIds) {
      const workspace = workspaces.get(id);
      if (workspace === undefined) continue;
      const section = selectWorkspaceChangedFilesSection(workspace);
      tallies.set(
        id,
        section === null
          ? {
              filesCount: 0,
              insertions: 0,
              deletions: 0,
              lineStatsComplete: true,
            }
          : toChangeTally(section.stats),
      );
    }
    return tallies;
  }, [usableIds, workspaces]);
}

export function resolveShownWorktree(
  worktrees: readonly Worktree[],
  tallies: WorktreeTallies,
  picked: string | null,
): Worktree | null {
  const usable = worktrees.filter((worktree) => worktree.unavailable === null);
  return (
    worktrees.find((worktree) => worktree.id === picked) ??
    usable.find(
      (worktree) => (tallies.get(worktree.id)?.filesCount ?? 0) > 0,
    ) ??
    usable[0] ??
    worktrees[0] ??
    null
  );
}

export function useOpenWorktreeDiff(
  threadId: string,
): (environmentId: string) => void {
  const panel = useAppPanel();
  return useCallback(
    (environmentId) => {
      pickWorktree(threadId, environmentId);
      panel.openTab({
        tab: {
          id: GIT_DIFF_TAB_ID,
          context: { kind: "thread" },
          availability: "fixed",
        },
      });
    },
    [panel, threadId],
  );
}

export function worktreeTag(worktree: Worktree): string {
  return worktree.machine === null
    ? worktree.name
    : `${worktree.machine}:${worktree.name}`;
}

export function worktreeTitle(worktree: Worktree): string {
  const tag = worktreeTag(worktree);
  return worktree.path === null ? tag : `${tag}\n${worktree.path}`;
}

export function machineStateOf(worktrees: readonly Worktree[]): string | null {
  for (const worktree of worktrees) {
    if (
      worktree.unavailable !== null &&
      MACHINE_STATES.has(worktree.unavailable)
    ) {
      return worktree.unavailable;
    }
  }
  return null;
}

export function StateDot({
  state,
  className,
}: {
  state: string | null;
  className?: string;
}) {
  if (state === "Setting up") {
    return (
      <Icon
        name="Spinner"
        className={cn("size-3 shrink-0 animate-spin", className)}
        aria-hidden="true"
      />
    );
  }
  if (state === "Removed" || state === "Machine removed") {
    return (
      <Icon
        name="FolderMinus"
        className={cn("size-3 shrink-0", className)}
        aria-hidden="true"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      data-worktree-dot={state ?? "Online"}
      className={cn(
        "mx-[3px] size-1.5 shrink-0 rounded-full",
        state === null
          ? "bg-success"
          : state === "Offline"
            ? "border border-current text-muted-foreground"
            : state === "Failed"
              ? "bg-destructive"
              : "border border-current text-warning-text",
        className,
      )}
    />
  );
}

export function WorktreeLabel({ worktree }: { worktree: Worktree }) {
  const removed =
    worktree.unavailable === "Removed" ||
    worktree.unavailable === "Machine removed";
  return (
    <span
      className={cn(
        "min-w-0 truncate",
        worktree.unavailable !== null && "text-muted-foreground",
        removed && "line-through",
      )}
    >
      {worktree.machine === null ? null : (
        <span className="text-muted-foreground">{worktree.machine}:</span>
      )}
      {worktree.name}
    </span>
  );
}

export function WorktreeState({
  worktree,
  tally,
  showFiles = false,
}: {
  worktree: Worktree;
  tally: ChangeTally | undefined;
  showFiles?: boolean;
}) {
  if (worktree.unavailable !== null) {
    return (
      <span className="shrink-0 text-muted-foreground">
        {worktree.unavailable}
      </span>
    );
  }
  if (tally === undefined || tally.filesCount === 0) return null;
  if (!tally.lineStatsComplete) {
    return (
      <span className="shrink-0 text-muted-foreground">
        {formatChangeSummary(tally)}
      </span>
    );
  }
  return (
    <span className="shrink-0 whitespace-nowrap">
      {showFiles ? (
        <span className="text-muted-foreground">
          {tally.filesCount} {tally.filesCount === 1 ? "file" : "files"}{" "}
        </span>
      ) : null}
      <DiffStatsTally
        insertions={tally.insertions}
        deletions={tally.deletions}
      />
    </span>
  );
}

export function ResumeMachineButton({ hostId }: { hostId: string }) {
  const sdk = useSdk();
  const [state, setState] = useState<"idle" | "resuming" | "failed">("idle");
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-6 shrink-0 gap-1 px-2 text-xs"
      disabled={state === "resuming"}
      onClick={() => {
        setState("resuming");
        sdk.hosts.experimental_resume({ hostId }).then(
          () => setState("idle"),
          () => setState("failed"),
        );
      }}
    >
      <Icon name="Play" className="size-3" aria-hidden="true" />
      {state === "resuming"
        ? "Resuming"
        : state === "failed"
          ? "Retry resume"
          : "Resume"}
    </Button>
  );
}
