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
  experimental_useRpcQuery as useRpcQuery,
  experimental_useThread as useThread,
  useSdk,
  type ExperimentalEnvironmentState,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb/shared-ui/button";
import { DiffStatsTally } from "@bb/shared-ui/diff-stats-tally";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  GIT_DIFF_TAB_ID,
  locateGitDiffRepoPath,
  type GitFilesResult,
} from "../contract.js";
import { gitRpcContract } from "../rpc-contract.js";
import { useGitRepos, useGitWorkspaces } from "./queries.js";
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
  otherRepos: readonly RepoChanges[] | null;
}

export interface RepoChanges {
  rootPath: string;
  tally: ChangeTally;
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
      otherRepos: null,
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
    otherRepos: null,
  };
}

export const NO_CHANGES: ChangeTally = {
  filesCount: 0,
  insertions: 0,
  deletions: 0,
  lineStatsComplete: true,
};

export function addTallies(left: ChangeTally, right: ChangeTally): ChangeTally {
  return {
    filesCount: left.filesCount + right.filesCount,
    insertions: left.insertions + right.insertions,
    deletions: left.deletions + right.deletions,
    lineStatsComplete: left.lineStatsComplete && right.lineStatsComplete,
  };
}

const UNCOMMITTED = { type: "uncommitted" } as const;

export function computeOtherRepoChanges(
  files: Extract<GitFilesResult, { outcome: "available" }>,
): readonly RepoChanges[] {
  const byRoot = new Map<string, ChangeTally>();
  for (const entry of files.files) {
    const located = locateGitDiffRepoPath(files.repos, entry.path);
    if (located === null || located.repo.source === "main") continue;
    const tally = byRoot.get(located.repo.rootPath) ?? {
      ...NO_CHANGES,
      lineStatsComplete: !files.truncated,
    };
    byRoot.set(located.repo.rootPath, {
      ...tally,
      filesCount: tally.filesCount + 1,
      insertions: tally.insertions + entry.additions,
      deletions: tally.deletions + entry.deletions,
    });
  }
  return [...byRoot].map(([rootPath, tally]) => ({ rootPath, tally }));
}

function useOtherRepoChanges(
  environmentId: string | null,
): readonly RepoChanges[] | null {
  const repos = useGitRepos(environmentId);
  const hasOtherRepos = repos?.some((repo) => repo.source !== "main") === true;
  const files = useRpcQuery({
    contract: gitRpcContract,
    method: "files",
    input: {
      environmentId: environmentId ?? "",
      target: UNCOMMITTED,
      ignoreWhitespace: false,
    },
    enabled: environmentId !== null && hasOtherRepos,
  }).data;
  return useMemo(() => {
    if (!hasOtherRepos || files?.outcome !== "available") return null;
    return computeOtherRepoChanges(files);
  }, [files, hasOtherRepos]);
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
  const read = useMemo(() => toWorktree(id, state), [id, state]);
  const otherRepos = useOtherRepoChanges(
    read !== null && read.unavailable === null ? id : null,
  );
  const worktree = useMemo(
    () =>
      read === null || otherRepos === null ? read : { ...read, otherRepos },
    [otherRepos, read],
  );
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

export function sumRepoChanges(
  repos: readonly RepoChanges[] | null,
): ChangeTally {
  return (repos ?? []).reduce(
    (total, repo) => addTallies(total, repo.tally),
    NO_CHANGES,
  );
}

export function sumWorktreeChanges(
  entries: readonly { worktree: Worktree; tally: ChangeTally }[],
): ChangeTally {
  const counted = new Set<string>();
  let total = NO_CHANGES;
  for (const { worktree, tally } of entries) {
    total = addTallies(total, tally);
    for (const repo of worktree.otherRepos ?? []) {
      const key = `${worktree.host?.id ?? ""}
${repo.rootPath}`;
      if (!counted.has(key)) {
        counted.add(key);
        continue;
      }
      total = {
        ...total,
        filesCount: total.filesCount - repo.tally.filesCount,
        insertions: total.insertions - repo.tally.insertions,
        deletions: total.deletions - repo.tally.deletions,
      };
    }
  }
  return total;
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
    for (const worktree of worktrees) {
      if (worktree.unavailable !== null) continue;
      const workspace = workspaces.get(worktree.id);
      if (workspace === undefined && worktree.otherRepos === null) continue;
      const section =
        workspace === undefined
          ? null
          : selectWorkspaceChangedFilesSection(workspace);
      tallies.set(
        worktree.id,
        addTallies(
          section === null ? NO_CHANGES : toChangeTally(section.stats),
          sumRepoChanges(worktree.otherRepos),
        ),
      );
    }
    return tallies;
  }, [workspaces, worktrees]);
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

export function WorktreeIcon({
  worktree,
  className,
}: {
  worktree: Worktree;
  className?: string;
}) {
  return (
    <Icon
      name="FolderGit"
      className={cn(
        "size-3.5 shrink-0 text-muted-foreground",
        worktree.unavailable !== null && "opacity-60",
        className,
      )}
      aria-hidden="true"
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
