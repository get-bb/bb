/**
 * Do Code's own: the workspace's worktrees as the git plugin lists them
 * (`plugins/git/contract.ts`: `GET /worktrees`, `POST /worktrees/remove`, `PUT /worktrees/rules`,
 * `POST /worktrees/sweep`). The shapes are copied: the web app cannot import the plugin's.
 */
import { api } from "./api";

export interface WorktreeRules {
  readonly threadDeleted: boolean;
  readonly archivedDays: number | null;
  readonly prMerged: boolean;
  readonly idleDays: number | null;
  readonly keepAtMost: number | null;
}

export interface Worktree {
  readonly machineId: string;
  readonly machine: string;
  readonly path: string;
  readonly repository: string | null;
  readonly branch: string | null;
  readonly threadId: string | null;
  readonly threadGoneAt?: number;
  readonly kept?: boolean;
  readonly pr?: {
    url: string;
    number: number;
    state: "open" | "closed" | "merged";
  };
  readonly thread: {
    readonly id: string;
    readonly title: string | null;
    readonly status: string;
    readonly archivedAt: number | null;
    readonly settledAt: number | null;
  } | null;
  readonly dirty: number;
  readonly ahead: number | null;
  readonly size: number | null;
  readonly lastActivity: number | null;
  readonly inUse: boolean;
}

export interface WorktreeOutcome {
  readonly machineId: string;
  readonly machine: string;
  readonly path: string;
  readonly branch: string | null;
  readonly outcome: "removed" | "kept" | "failed";
  readonly reason: string;
  readonly bytes?: number;
}

export interface WorktreeReport {
  readonly at: number;
  readonly by: "sweep" | "now";
  readonly results: ReadonlyArray<WorktreeOutcome>;
}

export interface WorktreeList {
  readonly worktrees: ReadonlyArray<Worktree>;
  /** Computers that could not be asked, with why: their worktrees are listed as last known. */
  readonly unreachable: ReadonlyArray<{
    machineId: string;
    machine: string;
    reason: string;
  }>;
  /** The owner's alone: absent from a member's answer. */
  readonly rules?: WorktreeRules;
  /** The last sweep or removal by the rules, the owner's alone like them. */
  readonly lastRun?: WorktreeReport | null;
}

export const worktreesApi = {
  list: (sizes: boolean, signal?: AbortSignal) =>
    api.get<WorktreeList>("/worktrees", {
      query: sizes ? { sizes: true } : {},
      ...(signal ? { signal } : {}),
    }),
  remove: (worktrees: ReadonlyArray<{ machineId: string; path: string }>) =>
    api.post<{ results: WorktreeOutcome[] }>("/worktrees/remove", {
      worktrees,
    }),
  setRules: (rules: WorktreeRules) =>
    api.put<WorktreeRules>("/worktrees/rules", { rules }),
  sweep: () => api.post<WorktreeReport>("/worktrees/sweep", {}),
};

export const keyOf = (worktree: { machineId: string; path: string }) =>
  `${worktree.machineId}\u0000${worktree.path}`;

/** No thread made it, or the one that did is gone. */
export const isOrphaned = (worktree: Worktree) => worktree.thread === null;

/**
 * What "Remove merged and orphaned" picks: a merged branch's, or one with no thread, that has
 * nothing uncommitted and nothing working in it. The server checks again before it removes.
 */
export const mergedOrOrphaned = (
  worktrees: ReadonlyArray<Worktree>,
): Worktree[] =>
  worktrees.filter(
    (one) =>
      (one.pr?.state === "merged" || isOrphaned(one)) &&
      one.dirty === 0 &&
      !one.inUse,
  );

/**
 * The worktrees by computer, computers and worktrees in a steady order. A computer is its id (two
 * people's can have one name); its name, kept current, is for showing.
 */
export function byMachine(
  worktrees: ReadonlyArray<Worktree>,
): { machineId: string; machine: string; worktrees: Worktree[] }[] {
  const groups = new Map<string, Worktree[]>();
  for (const one of worktrees) {
    groups.set(one.machineId, [...(groups.get(one.machineId) ?? []), one]);
  }
  return [...groups]
    .map(([machineId, list]) => ({
      machineId,
      machine: list[0]!.machine,
      worktrees: list.sort((a, b) => a.path.localeCompare(b.path)),
    }))
    .sort(
      (a, b) =>
        a.machine.localeCompare(b.machine) ||
        a.machineId.localeCompare(b.machineId),
    );
}

/** The repository's name: the last part of its path. */
export const repositoryName = (worktree: Worktree): string =>
  (worktree.repository ?? worktree.path).split("/").filter(Boolean).at(-1) ??
  worktree.path;

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function formatAgo(at: number, now: number = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 60) return minutes <= 0 ? "now" : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** "3 removed (1.2 GB), 1 kept": what a run or a removal came to, in a line. */
export function summarize(results: ReadonlyArray<WorktreeOutcome>): string {
  if (results.length === 0) return "Nothing to remove";
  const removed = results.filter((one) => one.outcome === "removed");
  const kept = results.filter((one) => one.outcome === "kept").length;
  const failed = results.filter((one) => one.outcome === "failed").length;
  const bytes = removed.reduce((sum, one) => sum + (one.bytes ?? 0), 0);
  return [
    removed.length > 0
      ? `${removed.length} removed${bytes > 0 ? ` (${formatBytes(bytes)})` : ""}`
      : null,
    kept > 0 ? `${kept} kept` : null,
    failed > 0 ? `${failed} failed` : null,
  ]
    .filter((part) => part !== null)
    .join(", ");
}
