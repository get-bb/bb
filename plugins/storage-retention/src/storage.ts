import { openPluginDatabase } from "./database.js";
import { randomUUID } from "node:crypto";
import { ARCHIVE_UNDO_GRACE_MS } from "@bb/domain";
import {
  experimental_getHostPathComparisonKey as getHostPathComparisonKey,
  experimental_BbHttpError,
  experimental_getRelativeHostPath as getRelativeHostPath,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  diskCapacitySchema,
  hostStorageContract,
  type MeasuredTarget,
} from "./host-contract.js";
import { readThreadsById, readThreadsInEnvironments } from "./sdk-data.js";
import { LARGE_FILE_MIN_BYTES } from "./rules.js";
import {
  describeLeftoverCleanup,
  summarizeLeftoverRetry,
} from "./leftover-cleanup.js";
import {
  developerStorageScanSchema,
  externalWorktreeScanSchema,
} from "./storage-types.js";
import type {
  CleanupInput,
  EntryCleanup,
  EntryCleanupInput,
  EntryCleanupStatus,
  HostStorageLeftoverWorktree,
  ExternalWorktreeRemoval,
  ExternalWorktreeSkipReason,
  HostStorageRemoveExternalWorktreesResponse,
  MaintenanceKind,
  HostStorageReport,
  HostStorageResponse,
  HostStorageScanStatus,
  LargeFileCleanupStatus,
  ArchivedFileCleanupStatus,
  MaintenanceStatus,
} from "./storage-types.js";

type Thread = Awaited<
  ReturnType<BbPluginApi["sdk"]["threads"]["list"]>
>[number];
type Environment = Awaited<
  ReturnType<BbPluginApi["sdk"]["environments"]["list"]>
>[number];
type Project = Awaited<
  ReturnType<BbPluginApi["sdk"]["projects"]["list"]>
>[number];
const cachedScanSchema = z.object({
  scannedAt: z.number(),
  developerStorage: developerStorageScanSchema.nullable().default(null),
  disk: diskCapacitySchema.nullable().default(null),
  largeFiles: z
    .array(
      z.object({
        name: z.string(),
        sizeBytes: z.number().int().nonnegative(),
        count: z.number().int().nonnegative(),
      }),
    )
    .default([]),
  entries: z.array(
    z.object({
      name: z.string(),
      sizeBytes: z.number().int().nonnegative(),
      empty: z.boolean().default(false),
    }),
  ),
  worktrees: z.array(
    z.object({
      environmentId: z.string(),
      path: z.string(),
      sizeBytes: z.number().int().nonnegative(),
    }),
  ),
  externalWorktrees: z.array(externalWorktreeScanSchema).default([]),
});
type Scan = z.infer<typeof cachedScanSchema>;
type Removal = {
  entries: Set<string>;
  largeFiles: Set<string>;
  developer: Set<string>;
  externalWorktrees: Set<string>;
};
function withoutRemoved(scan: Scan, removal: Removal): Scan {
  const largeBytes = new Map(
    scan.largeFiles.map((entry) => [entry.name, entry.sizeBytes]),
  );
  const developer = scan.developerStorage;
  const developerBytes = (developer?.entries ?? [])
    .filter((entry) => removal.developer.has(entry.name))
    .reduce((total, entry) => total + entry.sizeBytes, 0);
  return {
    ...scan,
    entries: scan.entries
      .filter((entry) => !removal.entries.has(entry.name))
      .map((entry) =>
        removal.largeFiles.has(entry.name)
          ? {
              ...entry,
              sizeBytes: Math.max(
                0,
                entry.sizeBytes - (largeBytes.get(entry.name) ?? 0),
              ),
            }
          : entry,
      ),
    largeFiles: scan.largeFiles.filter(
      (entry) =>
        !removal.entries.has(entry.name) && !removal.largeFiles.has(entry.name),
    ),
    developerStorage: developer && {
      ...developer,
      sizeBytes: Math.max(0, developer.sizeBytes - developerBytes),
      entries: developer.entries.filter(
        (entry) => !removal.developer.has(entry.name),
      ),
    },
    externalWorktrees: scan.externalWorktrees.filter(
      (worktree) => !removal.externalWorktrees.has(worktree.path),
    ),
  };
}
const clearableArchived = (
  thread: Pick<Thread, "archivedAt" | "pinnedAt" | "status">,
) =>
  thread.archivedAt !== null &&
  thread.archivedAt + ARCHIVE_UNDO_GRACE_MS <= Date.now() &&
  thread.pinnedAt === null &&
  !["starting", "active", "stopping"].includes(thread.status);
const hostPath = (value: string) => getHostPathComparisonKey(value);
function ownedByBb(owned: Set<string>, path: string): boolean {
  const key = hostPath(path);
  return key === null || owned.has(key);
}
const liveEnvironment = (
  env: Environment,
): env is Environment & { path: string } =>
  env.path !== null &&
  env.status !== "destroyed" &&
  env.lifecycle.teardown?.status !== "removed";
const environmentPaths = (env: Environment) =>
  env.path === null
    ? []
    : [env.path, ...env.additionalPaths.map((entry) => entry.path)];
function bbOwnedPathList(
  hostId: string,
  environments: Environment[],
  projects: Project[],
) {
  return [
    ...environments.flatMap((env) =>
      liveEnvironment(env) ? environmentPaths(env) : [],
    ),
    ...projects.flatMap((project) =>
      project.sources
        .filter((source) => source.hostId === hostId)
        .map((source) => source.path),
    ),
  ];
}
function bbOwnedPaths(
  hostId: string,
  environments: Environment[],
  projects: Project[],
) {
  return new Set(
    bbOwnedPathList(hostId, environments, projects).flatMap(
      (path) => hostPath(path) ?? [],
    ),
  );
}
type ThreadLink = { environmentIds: Set<string>; threadId: string | null };
function threadLink(path: string, environments: Environment[]): ThreadLink {
  const sourcePath = hostPath(path);
  if (sourcePath === null) return { environmentIds: new Set(), threadId: null };
  return {
    environmentIds: new Set(
      environments
        .filter((env) => env.path !== null && hostPath(env.path) === sourcePath)
        .map((env) => env.id),
    ),
    threadId:
      sourcePath
        .replaceAll("\\", "/")
        .match(
          /\/(?:worktrees|thread-storage)\/(thr_[a-zA-Z0-9]+)(?:-[^/]*)?\//,
        )?.[1] ?? null,
  };
}
function linkedThreads(link: ThreadLink, threads: Thread[]) {
  return threads
    .filter(
      (thread) =>
        (thread.environmentId !== null &&
          link.environmentIds.has(thread.environmentId)) ||
        thread.id === link.threadId,
    )
    .sort(
      (a, b) =>
        b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
    )
    .map((thread) => ({
      threadId: thread.id,
      title: thread.title ?? thread.titleFallback ?? thread.id,
      archived: thread.archivedAt !== null,
    }));
}
type WorkspaceHold = { path: string; environments: Environment[] };
function entriesHoldingWorkspaces(
  rootPath: string,
  environments: Environment[],
) {
  const holds = new Map<string, WorkspaceHold>();
  const key = (name: string) => hostPath(`${rootPath}/${name}`);
  for (const env of environments) {
    if (!liveEnvironment(env)) continue;
    const relative = getRelativeHostPath({ rootPath, candidatePath: env.path });
    const name = relative?.split("/")[0];
    const entryKey = name ? key(name) : null;
    if (entryKey === null) continue;
    const hold = holds.get(entryKey);
    if (hold === undefined)
      holds.set(entryKey, { path: env.path, environments: [env] });
    else hold.environments.push(env);
  }
  return {
    holds: [...holds.values()],
    get: (name: string) => {
      const entryKey = key(name);
      return entryKey === null ? undefined : holds.get(entryKey);
    },
  };
}
function heldWorkspace(
  hold: (WorkspaceHold & { threads: Thread[]; inUse: boolean }) | undefined,
) {
  return hold?.inUse === true
    ? {
        path: hold.path,
        threadTitles: hold.threads.map(
          (thread) => thread.title ?? thread.titleFallback ?? thread.id,
        ),
      }
    : null;
}
const threadHoldsEnvironment = (thread: Thread) =>
  (thread.archivedAt === null && thread.deletedAt === null) ||
  thread.status === "active" ||
  thread.status === "stopping";
const retiredEnvironments = (environments: Environment[]) =>
  environments.filter(
    (env) =>
      env.managed &&
      env.path !== null &&
      env.status !== "destroyed" &&
      env.lifecycle.teardown?.status !== "removed" &&
      (env.lifecycle.teardown?.status === "failed" ||
        (env.lifecycle.retireAt !== null &&
          env.lifecycle.retireAt < Date.now() - 10 * 60_000)),
  );
function leftoverEnvironments(retired: Environment[], threads: Thread[]) {
  const occupied = new Set(
    threads
      .filter(threadHoldsEnvironment)
      .map((thread) => thread.environmentId),
  );
  return retired.filter((env) => !occupied.has(env.id));
}
const needsRecoveryCleanup = (env: Environment) =>
  env.lifecycle.teardown?.needsRecovery === true;
const isInterruptedTeardownMessage = (message: string | undefined) =>
  message !== undefined &&
  /after interruption|cleanup did not complete/iu.test(message);
const interruptedCleanup = (env: Environment) =>
  needsRecoveryCleanup(env) &&
  isInterruptedTeardownMessage(env.lifecycle.teardown?.message);
type LeftoverCleanup = HostStorageLeftoverWorktree["cleanup"];
function leftoverFailure(error: unknown): LeftoverCleanup {
  const text = error instanceof Error ? error.message : String(error);
  if (text.includes("process inspection"))
    return { state: "recoveryUnsupported" };
  if (
    text.includes("workspace processes remain") ||
    text.includes("cannot inspect same-user processes") ||
    text.includes("setup or a hook is still running")
  )
    return { state: "processesRunning" };
  if (
    error instanceof experimental_BbHttpError &&
    error.code === "environment_needs_recovery"
  )
    return { state: "interrupted" };
  return { state: "failed", message: text.replace(/^HTTP \d+: /, "") };
}
const isStorageEntry = (name: string) =>
  /^(thr_[a-zA-Z0-9]+|\.bb-trash-[a-zA-Z0-9_-]+)$/.test(name);

const FINISHED_ENTRY_CLEANUP_RETENTION_MS = 10 * 60_000;
const plural = (count: number, noun: string) =>
  `${count.toLocaleString()} ${count === 1 ? noun : `${noun}s`}`;
class StorageLocationUnavailable extends Error {
  constructor() {
    super(
      "Scan the machine to identify a unique storage location for this thread",
    );
  }
}

export function createStorage(
  bb: BbPluginApi,
  devCleanupEnabled: () => Promise<boolean>,
  archiveCleanupEnabled: () => Promise<boolean>,
) {
  const db = openPluginDatabase(bb);
  const worker = bb.hosts.experimental_client({
    contract: hostStorageContract,
  });
  const lifecycle = new AbortController();
  const busy = new Set<string>();
  const pendingDevelopmentCleanups = new Set<string>();
  const waiters = new Map<string, Array<() => void>>();
  const maintenanceJobs = new Map<
    string,
    Map<MaintenanceKind, MaintenanceStatus>
  >();
  const maintenance = new Map<string, MaintenanceStatus>();
  const scans = new Map<string, HostStorageScanStatus>();
  const archivedFileCleanups = new Map<string, ArchivedFileCleanupStatus>();
  const largeFileCleanups = new Map<string, LargeFileCleanupStatus>();
  const worktreeRemovals = new Map<
    string,
    Map<string, ExternalWorktreeRemoval>
  >();
  const jobs = new Set<Promise<void>>();
  const entryJobs = new Map<
    string,
    EntryCleanup & { finishedAt: number | null }
  >();
  const pendingEntries = new Map<string, string>();
  bb.onDispose(async () => {
    lifecycle.abort();
    await Promise.allSettled(jobs);
  });
  const changed = () => {
    if (!lifecycle.signal.aborted) bb.realtime.publish("changed", null);
  };
  function read(hostId: string): Scan | null {
    const row = db
      .prepare<[string], { result_json: string }>(
        "SELECT result_json FROM scans WHERE host_id = ?",
      )
      .get(hostId);
    return row ? cachedScanSchema.parse(JSON.parse(row.result_json)) : null;
  }
  function store(hostId: string, scan: Scan) {
    db.prepare(
      "INSERT INTO scans (host_id, result_json) VALUES (?, ?) ON CONFLICT(host_id) DO UPDATE SET result_json = excluded.result_json",
    ).run(hostId, JSON.stringify(scan));
    changed();
  }
  const leftoverCleanups = new Map<string, LeftoverCleanup>();
  async function readWorkspaces(rootPath: string, environments: Environment[]) {
    const workspaces = entriesHoldingWorkspaces(rootPath, environments);
    const users = (
      await readThreadsInEnvironments(
        bb,
        workspaces.holds.flatMap((hold) =>
          hold.environments.map((env) => env.id),
        ),
        lifecycle.signal,
      )
    ).filter(threadHoldsEnvironment);
    return (name: string) => {
      const hold = workspaces.get(name);
      if (hold === undefined) return undefined;
      const ids = new Set(hold.environments.map((env) => env.id));
      const threads = users.filter(
        (thread) =>
          thread.environmentId !== null && ids.has(thread.environmentId),
      );
      return {
        ...hold,
        threads,
        inUse:
          threads.length > 0 ||
          hold.environments.some((env) => env.heldBy !== null),
      };
    };
  }
  async function releaseWorkspace(hold: WorkspaceHold) {
    for (const env of hold.environments)
      await bb.sdk.environments.delete({ environmentId: env.id });
    for (const env of hold.environments) {
      const current = await bb.sdk.environments.get({
        environmentId: env.id,
        signal: lifecycle.signal,
      });
      if (current.status !== "destroyed")
        throw new Error(
          `The environment using ${hold.path} is still being removed. Clear the files again once it finishes`,
        );
    }
  }
  const scanRemovals = new Map<string, Removal>();
  const removedTargets = new Map<
    string,
    {
      developer: Set<string>;
      externalWorktrees: Set<string>;
      entries: Set<string>;
    }
  >();
  function forget(hostId: string, removed: Partial<Removal>) {
    const removal = {
      entries: removed.entries ?? new Set<string>(),
      largeFiles: removed.largeFiles ?? new Set<string>(),
      developer: removed.developer ?? new Set<string>(),
      externalWorktrees: removed.externalWorktrees ?? new Set<string>(),
    };
    const completed = removedTargets.get(hostId) ?? {
      developer: new Set<string>(),
      externalWorktrees: new Set<string>(),
      entries: new Set<string>(),
    };
    for (const key of ["developer", "externalWorktrees", "entries"] as const)
      for (const target of removal[key]) completed[key].add(target);
    removedTargets.set(hostId, completed);
    const pending = scanRemovals.get(hostId);
    if (pending)
      for (const key of [
        "entries",
        "largeFiles",
        "developer",
        "externalWorktrees",
      ] as const)
        for (const name of removal[key]) pending[key].add(name);
    const cached = read(hostId);
    if (cached) store(hostId, withoutRemoved(cached, removal));
  }
  async function requireHost(hostId: string, online = false) {
    lifecycle.signal.throwIfAborted();
    const host = await bb.sdk.hosts.get({ hostId });
    if (host.type !== "persistent")
      throw new Error("Storage is only tracked for persistent machines");
    if (online && host.status !== "connected")
      throw new Error("The machine must be online");
  }
  async function storageRoot(hostId: string) {
    const host = await bb.sdk.hosts.get({ hostId });
    if (host.threadStorageRootPath === null)
      throw new Error("The machine has not reported its filesystem locations");
    return host.threadStorageRootPath;
  }
  async function acquire(hostId: string, started?: () => void) {
    lifecycle.signal.throwIfAborted();
    if (busy.has(hostId)) {
      await new Promise<void>((resolve) => {
        const queued = waiters.get(hostId) ?? [];
        queued.push(resolve);
        waiters.set(hostId, queued);
      });
    } else busy.add(hostId);
    const release = () => {
      const queued = waiters.get(hostId);
      const next = queued?.shift();
      if (next) next();
      else {
        waiters.delete(hostId);
        busy.delete(hostId);
        if (pendingDevelopmentCleanups.has(hostId))
          void cleanDevelopmentStorage(hostId);
      }
    };
    if (lifecycle.signal.aborted) {
      release();
      lifecycle.signal.throwIfAborted();
    }
    started?.();
    return release;
  }
  function setMaintenance(
    hostId: string,
    status: MaintenanceStatus & { kind: MaintenanceKind },
  ) {
    const statuses = maintenanceJobs.get(hostId) ?? new Map();
    statuses.set(status.kind, status);
    maintenanceJobs.set(hostId, statuses);
    maintenance.set(hostId, status);
    changed();
  }
  function isCurrentInstance(developerPath: string, name: string) {
    const entry = hostPath(`${developerPath}/${name}`);
    return entry !== null && entry === hostPath(bb.server.experimental_dataDir);
  }
  async function readEnvironments(hostId: string) {
    const environments: Environment[] = [];
    for (let offset = 0; ; offset += 500) {
      const page = await bb.sdk.environments.list({
        hostId,
        limit: 500,
        offset,
        signal: lifecycle.signal,
      });
      environments.push(...page);
      if (page.length < 500) break;
    }
    return environments;
  }
  async function workspaceEntries(hostId: string, rootPath: string) {
    return readWorkspaces(rootPath, await readEnvironments(hostId));
  }
  async function readLeftoverEnvironments(environments: Environment[]) {
    const retired = retiredEnvironments(environments);
    return leftoverEnvironments(
      retired,
      await readThreadsInEnvironments(
        bb,
        retired.map((env) => env.id),
        lifecycle.signal,
      ),
    );
  }
  const readProjects = () => bb.sdk.projects.list({ signal: lifecycle.signal });
  function sharedProjects() {
    let pending: ReturnType<typeof readProjects> | null = null;
    return () => (pending ??= readProjects());
  }
  async function report(
    hostId: string,
    scan: Scan,
    projectsOnce: () => ReturnType<typeof readProjects>,
  ): Promise<HostStorageReport> {
    const [projects, allEnvironments, machine] = await Promise.all([
      projectsOnce(),
      readEnvironments(hostId),
      bb.sdk.hosts.get({ hostId }),
    ]);
    const bbPaths = bbOwnedPaths(hostId, allEnvironments, projects);
    const unownedWorktrees = scan.externalWorktrees.filter(
      (worktree) => !ownedByBb(bbPaths, worktree.path),
    );
    const links = new Map(
      [
        ...unownedWorktrees.map((worktree) => worktree.path),
        ...(scan.developerStorage?.entries ?? []).flatMap((entry) =>
          entry.sourcePath === null ? [] : [entry.sourcePath],
        ),
      ].map((path) => [path, threadLink(path, allEnvironments)]),
    );
    const retired = retiredEnvironments(allEnvironments);
    const entries = scan.entries.filter((entry) => !entry.empty);
    const [threadsById, environmentThreads] = await Promise.all([
      readThreadsById(
        bb,
        [
          ...new Set([
            ...entries.map((entry) => entry.name),
            ...scan.largeFiles.map((entry) => entry.name),
            ...[...links.values()].flatMap((link) =>
              link.threadId === null ? [] : [link.threadId],
            ),
          ]),
        ],
        lifecycle.signal,
      ),
      readThreadsInEnvironments(
        bb,
        [
          ...new Set([
            ...retired.map((env) => env.id),
            ...[...links.values()].flatMap((link) => [...link.environmentIds]),
          ]),
        ],
        lifecycle.signal,
      ),
    ]);
    const byId = new Map(threadsById);
    for (const thread of environmentThreads) byId.set(thread.id, thread);
    const threads = [...byId.values()];
    const linked = (path: string) => linkedThreads(links.get(path)!, threads);
    const workspace =
      machine.threadStorageRootPath === null
        ? () => undefined
        : await readWorkspaces(machine.threadStorageRootPath, allEnvironments);
    const held = (name: string) => workspace(name)?.inUse === true;
    const environments = new Map(
      leftoverEnvironments(retired, threads).map((env) => [env.id, env]),
    );
    const projectCounts = new Map<
      string,
      { paths: Set<string>; pendingPaths: Set<string> }
    >();
    for (const env of allEnvironments) {
      if (
        !env.managed ||
        (!env.isWorktree && !environments.has(env.id)) ||
        env.path === null ||
        env.status === "destroyed" ||
        env.lifecycle.teardown?.status === "removed"
      )
        continue;
      const counts = projectCounts.get(env.projectId) ?? {
        paths: new Set<string>(),
        pendingPaths: new Set<string>(),
      };
      counts.paths.add(env.path);
      if (environments.has(env.id)) counts.pendingPaths.add(env.path);
      projectCounts.set(env.projectId, counts);
    }
    const environmentIds = new Set(allEnvironments.map((env) => env.id));
    const externalWorktrees = unownedWorktrees
      .map((worktree) => {
        const threadsUsing = linked(worktree.path);
        const threadActivity = threadsUsing.map(
          (thread) => byId.get(thread.threadId)?.updatedAt ?? 0,
        );
        const latest = Math.max(
          worktree.lastActivityAt ?? 0,
          ...threadActivity,
        );
        const removedEnvironment = worktree.path
          .replaceAll("\\", "/")
          .match(/\/worktrees\/(env_[a-zA-Z0-9]+)\//)?.[1];
        return {
          ...worktree,
          threads: threadsUsing,
          lastUsedAt: latest > 0 ? latest : null,
          origin:
            removedEnvironment !== undefined &&
            !environmentIds.has(removedEnvironment)
              ? ("removedEnvironment" as const)
              : ("outsideBb" as const),
        };
      })
      .sort(
        (a, b) =>
          (a.lastUsedAt ?? 0) - (b.lastUsedAt ?? 0) ||
          b.sizeBytes - a.sizeBytes,
      );
    const externalCounts = new Map<string, { count: number; bytes: number }>();
    for (const worktree of externalWorktrees) {
      const counts = externalCounts.get(worktree.projectId) ?? {
        count: 0,
        bytes: 0,
      };
      counts.count++;
      counts.bytes += worktree.sizeBytes;
      externalCounts.set(worktree.projectId, counts);
    }
    const owned = entries.flatMap((entry) => {
      const thread = byId.get(entry.name);
      return thread ? [{ ...entry, thread }] : [];
    });
    const orphans = entries.filter(
      (entry) => !byId.has(entry.name) && !held(entry.name),
    );
    const worktrees = scan.worktrees.flatMap((entry) => {
      const env = environments.get(entry.environmentId);
      return env && env.path === entry.path
        ? [
            {
              ...entry,
              projectId: env.projectId,
              teardownMessage: env.lifecycle.teardown?.message ?? null,
              cleanup:
                leftoverCleanups.get(env.id) ??
                (interruptedCleanup(env)
                  ? { state: "interrupted" as const }
                  : needsRecoveryCleanup(env)
                    ? {
                        state: "failed" as const,
                        message:
                          env.lifecycle.teardown?.message ??
                          "Environment cleanup failed",
                      }
                    : { state: "retrying" as const }),
            },
          ]
        : [];
    });
    const sum = (entries: { sizeBytes: number }[]) =>
      entries.reduce((total, entry) => total + entry.sizeBytes, 0);
    const archived = owned.filter((entry) => entry.thread.archivedAt !== null);
    const hiddenActive = owned.filter(
      (entry) =>
        entry.thread.visibility === "hidden" &&
        entry.thread.archivedAt === null,
    );
    const hiddenArchived = archived.filter(
      (entry) => entry.thread.visibility === "hidden",
    );
    const clearable = scan.largeFiles.filter((entry) => {
      const thread = byId.get(entry.name);
      return (
        thread !== undefined &&
        clearableArchived(thread) &&
        workspace(entry.name) === undefined
      );
    });
    const largest = owned
      .sort((a, b) => b.sizeBytes - a.sizeBytes)
      .slice(0, 20);
    const clearableOwned = owned.filter(
      (entry) => clearableArchived(entry.thread) && !held(entry.name),
    );
    return {
      hostId,
      scannedAt: scan.scannedAt,
      disk: scan.disk,
      activeThreadBytes: sum(
        owned.filter((entry) => entry.thread.archivedAt === null),
      ),
      archivedThreadBytes: sum(archived),
      orphanBytes: sum(orphans),
      leftoverWorktreeBytes: sum(worktrees),
      threadsWithStorageCount: owned.length,
      archivedThreadCount: archived.length,
      orphanCount: orphans.length,
      hiddenThreads: {
        activeCount: hiddenActive.length,
        activeBytes: sum(hiddenActive),
        archivedCount: hiddenArchived.length,
        archivedBytes: sum(hiddenArchived),
      },
      archivedFiles: {
        threadCount: clearableOwned.length,
        bytes: sum(clearableOwned),
      },
      archivedLargeFiles: {
        threadCount: clearable.length,
        fileCount: clearable.reduce((total, entry) => total + entry.count, 0),
        bytes: sum(clearable),
      },
      largestThreads: largest.map(({ thread, sizeBytes }) => ({
        threadId: thread.id,
        projectId: thread.projectId,
        title: thread.title ?? thread.titleFallback ?? thread.id,
        archivedAt: thread.archivedAt,
        updatedAt: thread.updatedAt,
        hidden: thread.visibility === "hidden",
        pinned: thread.pinnedAt !== null,
        running: ["starting", "active", "stopping"].includes(thread.status),
        sizeBytes,
        heldWorkspace: heldWorkspace(workspace(thread.id)),
      })),
      leftoverWorktrees: worktrees,
      projectWorktrees: projects
        .filter(
          (project) =>
            project.sources.some((source) => source.hostId === hostId) ||
            projectCounts.has(project.id) ||
            externalCounts.has(project.id),
        )
        .map((project) => ({
          projectId: project.id,
          projectName: project.name,
          worktreeCount: projectCounts.get(project.id)?.paths.size ?? 0,
          cleanupPendingCount:
            projectCounts.get(project.id)?.pendingPaths.size ?? 0,
          externalCount: externalCounts.get(project.id)?.count ?? 0,
          externalBytes: externalCounts.get(project.id)?.bytes ?? 0,
        }))
        .sort(
          (a, b) =>
            b.worktreeCount +
              b.externalCount -
              (a.worktreeCount + a.externalCount) ||
            a.projectName.localeCompare(b.projectName),
        ),
      externalWorktrees,
      developerStorage: scan.developerStorage
        ? {
            ...scan.developerStorage,
            entries: scan.developerStorage.entries.map((entry) => ({
              ...entry,
              current: isCurrentInstance(
                scan.developerStorage!.path,
                entry.name,
              ),
              threads:
                entry.sourcePath === null ? [] : linked(entry.sourcePath),
            })),
          }
        : null,
    };
  }
  async function host({
    hostId,
  }: {
    hostId: string;
  }): Promise<HostStorageResponse> {
    await requireHost(hostId);
    return hostResponse(hostId, sharedProjects());
  }
  async function hostResponse(
    hostId: string,
    projectsOnce: () => ReturnType<typeof readProjects>,
  ): Promise<HostStorageResponse> {
    const cached = read(hostId);
    return {
      maintenance: maintenance.get(hostId) ?? { state: "idle" },
      maintenanceJobs: [...(maintenanceJobs.get(hostId)?.values() ?? [])],
      report: cached ? await report(hostId, cached, projectsOnce) : null,
      scan: scans.get(hostId) ?? { state: "idle" },
      largeFileCleanup: largeFileCleanups.get(hostId) ?? { state: "idle" },
      archivedFileCleanup: archivedFileCleanups.get(hostId) ?? {
        state: "idle",
      },
      externalWorktreeRemovals: [
        ...(worktreeRemovals.get(hostId)?.values() ?? []),
      ],
    };
  }
  async function hosts() {
    lifecycle.signal.throwIfAborted();
    const machines = await bb.sdk.hosts.list({ type: "persistent" });
    const projectsOnce = sharedProjects();
    return {
      hosts: await Promise.all(
        machines.map(async (machine) => ({
          hostId: machine.id,
          ...(await hostResponse(machine.id, projectsOnce)),
        })),
      ),
      entryCleanups: entryCleanups(),
    };
  }
  function developerCandidatePaths(
    hostId: string,
    environments: Environment[],
    projects: Project[],
  ) {
    return [
      ...new Set([
        ...environments.flatMap((env) => (env.path === null ? [] : [env.path])),
        ...projects.flatMap((project) =>
          project.sources
            .filter((source) => source.hostId === hostId)
            .map((source) => source.path),
        ),
      ]),
    ];
  }
  async function measureDeveloperStorage(
    hostId: string,
    homeDirectory: string,
    environments: Environment[],
    projects: Project[],
  ): Promise<Scan["developerStorage"]> {
    const developerRoot = `${homeDirectory.replace(/[\\/]$/, "")}/.bb-dev`;
    const result = await worker.call(
      "measure",
      {
        targets: [{ path: developerRoot, perChild: true }],
        largeFileMinBytes: null,
        timeoutMs: 29 * 60_000,
      },
      { hostId, timeoutMs: 30 * 60_000, signal: lifecycle.signal },
    );
    lifecycle.signal.throwIfAborted();
    const developer = result.targets.find(
      (target) => target.path === developerRoot,
    );
    if (developer?.outcome !== "measured") return null;
    const developerEntries = (developer.children ?? []).filter(
      (entry) => !entry.name.startsWith(".bb-trash-"),
    );
    const inspected = new Map<
      string,
      z.infer<
        typeof hostStorageContract.inspectDeveloperEntries.output
      >["entries"][number]
    >();
    const candidatePaths = developerCandidatePaths(
      hostId,
      environments,
      projects,
    );
    for (let offset = 0; offset < developerEntries.length; offset += 500) {
      const inspection = await worker.call(
        "inspectDeveloperEntries",
        {
          rootPath: developerRoot,
          names: developerEntries
            .slice(offset, offset + 500)
            .map((entry) => entry.name),
          candidatePaths,
        },
        { hostId, signal: lifecycle.signal },
      );
      for (const entry of inspection.entries) inspected.set(entry.name, entry);
    }
    return {
      path: developer.path,
      sizeBytes: developer.sizeBytes,
      entries: developerEntries
        .map((entry) => ({
          ...entry,
          sourcePath: inspected.get(entry.name)?.sourcePath ?? null,
          sourcePathState:
            inspected.get(entry.name)?.sourcePathState ?? "unknown",
          running: inspected.get(entry.name)?.running ?? false,
        }))
        .sort((a, b) => b.sizeBytes - a.sizeBytes),
    };
  }
  async function discoverExternalWorktrees(
    hostId: string,
    environments: Environment[],
    projects: Project[],
  ) {
    const projectByRepository = new Map<string, string>();
    for (const project of projects)
      for (const source of project.sources)
        if (source.hostId === hostId && !projectByRepository.has(source.path))
          projectByRepository.set(source.path, project.id);
    const repositoryPaths = [...projectByRepository.keys()];
    const ownedPaths = bbOwnedPathList(hostId, environments, projects);
    const owned = bbOwnedPaths(hostId, environments, projects);
    const found = new Map<
      string,
      Omit<Scan["externalWorktrees"][number], "sizeBytes">
    >();
    for (let offset = 0; offset < repositoryPaths.length; offset += 100) {
      const result = await worker.call(
        "listGitWorktrees",
        {
          repositoryPaths: repositoryPaths.slice(offset, offset + 100),
          ownedPaths,
        },
        { hostId, timeoutMs: 10 * 60_000, signal: lifecycle.signal },
      );
      for (const repository of result.repositories)
        for (const worktree of repository.worktrees) {
          if (ownedByBb(owned, worktree.path) || found.has(worktree.path))
            continue;
          found.set(worktree.path, {
            projectId: projectByRepository.get(repository.repositoryPath)!,
            repositoryPath: repository.repositoryPath,
            path: worktree.path,
            branch: worktree.branch,
            locked: worktree.locked,
            changedFileCount: worktree.changedFileCount,
            unsavedCommitCount: worktree.unsavedCommitCount,
            lastActivityAt: worktree.lastActivityAt,
          });
        }
    }
    return [...found.values()];
  }
  async function scanHost({ hostId }: { hostId: string }) {
    await startScan(hostId);
    return host({ hostId });
  }
  async function startScan(hostId: string) {
    await requireHost(hostId, true);
    if (scans.get(hostId)?.state === "scanning") return;
    const removal: Removal = {
      entries: new Set(),
      largeFiles: new Set(),
      developer: new Set(),
      externalWorktrees: new Set(),
    };
    scanRemovals.set(hostId, removal);
    scans.set(hostId, { state: "scanning", startedAt: Date.now() });
    changed();
    const job = (async () => {
      let completed = false;
      try {
        const [rootPath, allEnvironments, projects] = await Promise.all([
          storageRoot(hostId),
          readEnvironments(hostId),
          readProjects(),
        ]);
        const environments = await readLeftoverEnvironments(allEnvironments);
        const homeDirectory = await worker.call("homeDirectory", null, {
          hostId,
          signal: lifecycle.signal,
        });
        const disk = await worker.call(
          "capacity",
          { path: rootPath },
          { hostId, signal: lifecycle.signal },
        );
        const measured = new Map<string, MeasuredTarget>();
        const largeFiles = new Map<
          string,
          { sizeBytes: number; count: number }
        >();
        const batches: {
          targets: { path: string; perChild: boolean }[];
          largeFileMinBytes: number | null;
        }[] = [
          {
            targets: [{ path: rootPath, perChild: true }],
            largeFileMinBytes: LARGE_FILE_MIN_BYTES,
          },
        ];
        const externals = await discoverExternalWorktrees(
          hostId,
          allEnvironments,
          projects,
        );
        const worktreeTargets = [
          ...environments.flatMap((env) =>
            environmentPaths(env).map((path) => ({ path, perChild: false })),
          ),
          ...externals.map((worktree) => ({
            path: worktree.path,
            perChild: false,
          })),
        ];
        for (let offset = 0; offset < worktreeTargets.length; offset += 500)
          batches.push({
            targets: worktreeTargets.slice(offset, offset + 500),
            largeFileMinBytes: null,
          });
        for (const batch of batches) {
          const result = await worker.call(
            "measure",
            { ...batch, timeoutMs: 29 * 60_000 },
            { hostId, timeoutMs: 30 * 60_000, signal: lifecycle.signal },
          );
          lifecycle.signal.throwIfAborted();
          for (const target of result.targets)
            measured.set(target.path, target);
          for (const file of result.largeFiles) {
            const name = getRelativeHostPath({
              rootPath,
              candidatePath: file.path,
            })?.split("/")[0];
            if (name === undefined || !isStorageEntry(name)) continue;
            const total = largeFiles.get(name) ?? { sizeBytes: 0, count: 0 };
            total.sizeBytes += file.sizeBytes;
            total.count++;
            largeFiles.set(name, total);
          }
        }
        const root = measured.get(rootPath);
        const developerStorage = await measureDeveloperStorage(
          hostId,
          homeDirectory,
          allEnvironments,
          projects,
        );
        scans.delete(hostId);
        const scan: Scan = {
          scannedAt: Date.now(),
          developerStorage,
          disk,
          largeFiles: [...largeFiles].map(([name, total]) => ({
            name,
            ...total,
          })),
          entries:
            root?.outcome === "measured"
              ? (root.children ?? []).filter((entry) =>
                  isStorageEntry(entry.name),
                )
              : [],
          worktrees: environments.flatMap((env) => {
            const entry =
              env.path === null ? undefined : measured.get(env.path);
            if (entry?.outcome !== "measured") return [];
            const additionalBytes = env.additionalPaths.reduce(
              (total, additional) => {
                const measuredAdditional = measured.get(additional.path);
                return measuredAdditional?.outcome === "measured"
                  ? total + measuredAdditional.sizeBytes
                  : total;
              },
              0,
            );
            return [
              {
                environmentId: env.id,
                path: entry.path,
                sizeBytes: entry.sizeBytes + additionalBytes,
              },
            ];
          }),
          externalWorktrees: externals.flatMap((worktree) => {
            const entry = measured.get(worktree.path);
            return entry?.outcome === "measured"
              ? [{ ...worktree, sizeBytes: entry.sizeBytes }]
              : [];
          }),
        };
        store(hostId, withoutRemoved(scan, removal));
        completed = true;
        void backfillArchivedStorage();
      } catch (error) {
        if (!lifecycle.signal.aborted) {
          scans.set(hostId, {
            state: "failed",
            failedAt: Date.now(),
            message: error instanceof Error ? error.message : String(error),
          });
          changed();
        }
      } finally {
        if (scanRemovals.get(hostId) === removal) scanRemovals.delete(hostId);
        if (completed) void cleanDevelopmentStorage(hostId);
      }
    })();
    jobs.add(job);
    void job.finally(() => jobs.delete(job));
  }
  async function discard(
    hostId: string,
    rootPath: string,
    entries: Scan["entries"],
    progress: ((count: number, bytes: number) => void) | null = null,
    eligibility: "archived" | "orphan" = "orphan",
  ) {
    let count = 0;
    let bytes = 0;
    const filled = entries.filter((entry) => !entry.empty);
    for (let offset = 0; offset < filled.length; offset += 100) {
      lifecycle.signal.throwIfAborted();
      const candidates = filled.slice(offset, offset + 100);
      const [byId, workspaces] = await Promise.all([
        readThreadsById(
          bb,
          candidates.map((entry) => entry.name),
          lifecycle.signal,
        ),
        workspaceEntries(hostId, rootPath),
      ]);
      const batch = candidates.filter((entry) => {
        if (workspaces(entry.name)?.inUse === true) return false;
        const thread = byId.get(entry.name);
        return eligibility === "orphan"
          ? thread === undefined
          : thread !== undefined && clearableArchived(thread);
      });
      if (batch.length === 0) continue;
      for (const entry of batch) {
        const hold = workspaces(entry.name);
        if (hold !== undefined) await releaseWorkspace(hold);
      }
      await worker.call(
        "discard",
        {
          rootPath,
          names: batch.map((entry) => entry.name),
          recreate: false,
        },
        { hostId, timeoutMs: 30 * 60_000, signal: lifecycle.signal },
      );
      forget(hostId, {
        entries: new Set(batch.map((entry) => entry.name)),
      });
      count += batch.length;
      bytes += batch.reduce((total, entry) => total + entry.sizeBytes, 0);
      progress?.(count, bytes);
    }
    return { count, bytes };
  }
  async function removeOrphans(
    { hostId }: { hostId: string },
    reserved: (() => void) | null = null,
  ) {
    const release = reserved ?? (await acquire(hostId));
    try {
      await requireHost(hostId, true);
      const cached = read(hostId);
      if (!cached)
        throw new Error("Scan the machine before removing orphaned storage");
      const removed = await discard(
        hostId,
        await storageRoot(hostId),
        cached.entries,
      );
      return {
        removedCount: removed.count,
        removedBytes: removed.bytes,
        report: await report(hostId, read(hostId) ?? cached, readProjects),
      };
    } finally {
      release();
    }
  }
  async function clearLargeFilesOn(
    hostId: string,
    reserved: (() => void) | null = null,
  ) {
    const release = reserved ?? (await acquire(hostId));
    try {
      await requireHost(hostId, true);
      const cached = read(hostId);
      if (!cached)
        throw new Error("Scan the machine before clearing large files");
      const rootPath = await storageRoot(hostId);
      const names = cached.largeFiles.map((entry) => entry.name);
      let fileCount = 0;
      let bytes = 0;
      for (let offset = 0; offset < names.length; offset += 100) {
        lifecycle.signal.throwIfAborted();
        const candidates = names.slice(offset, offset + 100);
        const [byId, workspaces] = await Promise.all([
          readThreadsById(bb, candidates, lifecycle.signal),
          workspaceEntries(hostId, rootPath),
        ]);
        const batch = candidates.filter((name) => {
          const thread = byId.get(name);
          return (
            thread !== undefined &&
            clearableArchived(thread) &&
            workspaces(name) === undefined
          );
        });
        if (batch.length === 0) continue;
        const { removed } = await worker.call(
          "discardLargeFiles",
          {
            rootPath,
            names: batch,
            minBytes: LARGE_FILE_MIN_BYTES,
          },
          { hostId, timeoutMs: 30 * 60_000, signal: lifecycle.signal },
        );
        forget(hostId, {
          largeFiles: new Set(removed.map((entry) => entry.name)),
        });
        for (const entry of removed) {
          fileCount += entry.count;
          bytes += entry.sizeBytes;
        }
      }
      return { fileCount, bytes };
    } finally {
      release();
    }
  }
  async function clearArchivedFiles({ hostId }: { hostId: string }) {
    await requireHost(hostId, true);
    return clearArchivedFilesOn(hostId, await acquire(hostId), null);
  }
  async function startClearArchivedFiles({ hostId }: { hostId: string }) {
    await requireHost(hostId, true);
    if (!read(hostId))
      throw new Error("Scan the machine before clearing archived thread files");
    const existing = archivedFileCleanups.get(hostId)?.state;
    if (existing === "queued" || existing === "running") return null;
    const reservation = acquire(hostId);
    let clearedThreads = 0;
    let clearedBytes = 0;
    archivedFileCleanups.set(hostId, {
      state: "queued",
      clearedThreads,
      clearedBytes,
    });
    changed();
    const job = (async () => {
      try {
        const release = await reservation;
        archivedFileCleanups.set(hostId, {
          state: "running",
          clearedThreads,
          clearedBytes,
        });
        changed();
        const result = await clearArchivedFilesOn(
          hostId,
          release,
          (count, bytes) => {
            clearedThreads = count;
            clearedBytes = bytes;
            archivedFileCleanups.set(hostId, {
              state: "running",
              clearedThreads,
              clearedBytes,
            });
          },
        );
        archivedFileCleanups.set(hostId, { state: "completed", ...result });
      } catch (error) {
        if (!lifecycle.signal.aborted)
          archivedFileCleanups.set(hostId, {
            state: "failed",
            clearedThreads,
            clearedBytes,
            message: error instanceof Error ? error.message : String(error),
          });
      } finally {
        changed();
      }
    })();
    jobs.add(job);
    void job.finally(() => jobs.delete(job));
    return null;
  }
  async function clearArchivedFilesOn(
    hostId: string,
    release: () => void,
    progress: ((count: number, bytes: number) => void) | null,
  ) {
    try {
      const cached = read(hostId);
      if (!cached)
        throw new Error(
          "Scan the machine before clearing archived thread files",
        );
      const removed = await discard(
        hostId,
        await storageRoot(hostId),
        cached.entries,
        progress,
        "archived",
      );
      return { clearedThreads: removed.count, clearedBytes: removed.bytes };
    } finally {
      release();
    }
  }
  async function removeDevInstances(
    input:
      | { hostId: string; names: null }
      | { hostId: string; names: string[]; stopRunning: boolean },
    reserved: (() => void) | null = null,
    started?: () => void,
  ) {
    const { hostId, names } = input;
    const release = reserved ?? (await acquire(hostId, started));
    try {
      await requireHost(hostId, true);
      const developer = read(hostId)?.developerStorage;
      if (!developer)
        throw new Error(
          "Scan the machine before removing development instances",
        );
      const [environments, projects] = await Promise.all([
        readEnvironments(hostId),
        bb.sdk.projects.list({ signal: lifecycle.signal }),
      ]);
      const candidatePaths = developerCandidatePaths(
        hostId,
        environments,
        projects,
      );
      if (names?.some((name) => isCurrentInstance(developer.path, name)))
        throw new Error(
          "Cannot remove the development instance this BB is running from",
        );
      const targets = developer.entries.filter(
        (entry) =>
          !isCurrentInstance(developer.path, entry.name) &&
          (names === null
            ? entry.sourcePathState === "missing"
            : names.includes(entry.name)),
      );
      const unknown = (names ?? []).filter(
        (name) =>
          !targets.some((entry) => entry.name === name) &&
          !removedTargets.get(hostId)?.developer.has(name),
      );
      if (unknown.length > 0)
        throw new Error(
          `Not a development instance in the last scan: ${unknown.join(", ")}`,
        );
      const running: string[] = [];
      let removedCount = 0;
      let removedBytes = 0;
      let stoppedProcessCount = 0;
      for (let offset = 0; offset < targets.length; offset += 100) {
        lifecycle.signal.throwIfAborted();
        const result = await worker.call(
          "removeDeveloperEntries",
          {
            rootPath: developer.path,
            names: targets
              .slice(offset, offset + 100)
              .map((entry) => entry.name),
            candidatePaths,
            mode:
              input.names === null
                ? { condition: "checkoutMissing" }
                : { condition: "any", stopRunning: input.stopRunning },
          },
          { hostId, timeoutMs: 30 * 60_000, signal: lifecycle.signal },
        );
        const removed = new Set(result.removed);
        const bytes = developer.entries
          .filter((entry) => removed.has(entry.name))
          .reduce((total, entry) => total + entry.sizeBytes, 0);
        forget(hostId, { developer: removed });
        removedCount += removed.size;
        removedBytes += bytes;
        stoppedProcessCount += result.stoppedProcessCount;
        running.push(...result.running);
      }
      return {
        removedCount,
        removedBytes,
        skippedCount: targets.length - removedCount - running.length,
        stoppedProcessCount,
        running,
      };
    } finally {
      release();
    }
  }
  async function largeFileTargets(hostId: string | null) {
    lifecycle.signal.throwIfAborted();
    return hostId === null
      ? (await bb.sdk.hosts.list({ type: "persistent" }))
          .filter(
            (machine) =>
              machine.status === "connected" && read(machine.id) !== null,
          )
          .map((machine) => machine.id)
      : [hostId];
  }
  async function startClearLargeFiles({ hostId }: { hostId: string | null }) {
    const candidates = await largeFileTargets(hostId);
    const targets: string[] = [];
    for (const target of candidates) {
      const names = (read(target)?.largeFiles ?? []).map((entry) => entry.name);
      const byId = await readThreadsById(bb, names, lifecycle.signal);
      if (
        names.some((name) => {
          const thread = byId.get(name);
          return thread !== undefined && clearableArchived(thread);
        })
      )
        targets.push(target);
    }
    for (const target of candidates) {
      await requireHost(target, true);
      if (!read(target))
        throw new Error("Scan the machine before clearing large files");
    }
    for (const target of targets) {
      const existing = largeFileCleanups.get(target)?.state;
      if (existing === "queued" || existing === "running") continue;
      const reservation = acquire(target);
      largeFileCleanups.set(target, {
        state: "queued",
        startedAt: Date.now(),
      });
      const job = (async () => {
        try {
          const release = await reservation;
          largeFileCleanups.set(target, {
            state: "running",
            startedAt: Date.now(),
          });
          changed();
          const result = await clearLargeFilesOn(target, release);
          largeFileCleanups.set(target, {
            state: "completed",
            clearedFiles: result.fileCount,
            clearedBytes: result.bytes,
          });
        } catch (error) {
          if (!lifecycle.signal.aborted) {
            largeFileCleanups.set(target, {
              state: "failed",
              message: error instanceof Error ? error.message : String(error),
            });
          }
        } finally {
          changed();
        }
      })();
      jobs.add(job);
      void job.finally(() => jobs.delete(job));
    }
    changed();
    return null;
  }
  async function clearLargeFiles({ hostId }: { hostId: string | null }) {
    const targets = await largeFileTargets(hostId);
    let clearedFiles = 0;
    let clearedBytes = 0;
    for (const target of targets) {
      const cleared = await clearLargeFilesOn(target);
      clearedFiles += cleared.fileCount;
      clearedBytes += cleared.bytes;
    }
    return { clearedFiles, clearedBytes };
  }
  let cleaningDevelopment = false;
  function cleanDevelopmentStorage(hostId: string) {
    pendingDevelopmentCleanups.add(hostId);
    if (cleaningDevelopment || lifecycle.signal.aborted)
      return Promise.resolve();
    cleaningDevelopment = true;
    const job = (async () => {
      try {
        for (;;) {
          if (lifecycle.signal.aborted) return;
          if (!(await devCleanupEnabled())) {
            pendingDevelopmentCleanups.clear();
            return;
          }
          const next = [...pendingDevelopmentCleanups].find(
            (id) => !busy.has(id),
          );
          if (next === undefined) return;
          pendingDevelopmentCleanups.delete(next);
          try {
            if (read(next) === null) await startScan(next);
            else await removeMissingDevelopment(next, await acquire(next));
          } catch (error) {
            if (!lifecycle.signal.aborted)
              bb.log.warn(
                `Could not clean development storage on ${next}: ${error instanceof Error ? error.message : String(error)}`,
              );
          }
        }
      } finally {
        cleaningDevelopment = false;
      }
    })();
    jobs.add(job);
    void job.finally(() => jobs.delete(job));
    return job;
  }
  async function removeMissingDevelopment(hostId: string, release: () => void) {
    let handedOff = false;
    try {
      await requireHost(hostId, true);
      const [homeDirectory, environments, projects] = await Promise.all([
        worker.call("homeDirectory", null, {
          hostId,
          signal: lifecycle.signal,
        }),
        readEnvironments(hostId),
        bb.sdk.projects.list({ signal: lifecycle.signal }),
      ]);
      const developerStorage = await measureDeveloperStorage(
        hostId,
        homeDirectory,
        environments,
        projects,
      );
      const cached = read(hostId);
      if (cached === null) return;
      store(hostId, { ...cached, developerStorage });
      changed();
      if (
        !developerStorage?.entries.some(
          (entry) => entry.sourcePathState === "missing",
        )
      )
        return;
      handedOff = true;
      await removeDevInstances({ hostId, names: null }, release);
    } finally {
      if (!handedOff) release();
    }
  }
  async function reconcileHostDevelopmentStorage(hostId: string) {
    try {
      if (lifecycle.signal.aborted || !(await devCleanupEnabled())) return;
      await startScan(hostId);
    } catch (error) {
      if (!lifecycle.signal.aborted)
        bb.log.warn(
          `Could not reconcile development storage on ${hostId}: ${error instanceof Error ? error.message : String(error)}`,
        );
    }
  }
  let reconcilingDevelopment = false;
  function reconcileDevelopmentStorage() {
    if (reconcilingDevelopment || lifecycle.signal.aborted)
      return Promise.resolve();
    reconcilingDevelopment = true;
    const job = (async () => {
      try {
        if (await devCleanupEnabled()) await scanAll();
      } catch (error) {
        if (!lifecycle.signal.aborted)
          bb.log.warn(
            `Could not reconcile development storage: ${error instanceof Error ? error.message : String(error)}`,
          );
      } finally {
        reconcilingDevelopment = false;
      }
    })();
    jobs.add(job);
    void job.finally(() => jobs.delete(job));
    return job;
  }
  async function scanAll() {
    lifecycle.signal.throwIfAborted();
    const machines = await bb.sdk.hosts.list({ type: "persistent" });
    for (const machine of machines)
      if (
        machine.status === "connected" &&
        scans.get(machine.id)?.state !== "scanning"
      )
        await startScan(machine.id);
    return hosts();
  }
  async function clearThread({ threadId }: { threadId: string }) {
    return clearThreadStorage(threadId, null);
  }
  async function clearThreadStorage(
    threadId: string,
    archivedAt: number | null,
    started?: () => void,
  ) {
    lifecycle.signal.throwIfAborted();
    const thread = await bb.sdk.threads.get({ threadId });
    if (["starting", "active", "stopping"].includes(thread.status))
      throw new Error("Stop the thread before clearing its storage");
    let hostId: string;
    if (thread.environmentId !== null) {
      hostId = (await bb.sdk.threads.storageLocation({ threadId })).hostId;
    } else {
      const matches = db
        .prepare<[string], { host_id: string }>(
          "SELECT host_id FROM scans WHERE EXISTS (SELECT 1 FROM json_each(scans.result_json, '$.entries') WHERE json_extract(value, '$.name') = ?)",
        )
        .all(threadId);
      const match = matches[0];
      if (
        matches.length === 0 &&
        [...removedTargets.values()].some((removed) =>
          removed.entries.has(threadId),
        )
      )
        return { ok: true as const };
      if (matches.length !== 1 || match === undefined)
        throw new StorageLocationUnavailable();
      hostId = match.host_id;
    }
    await requireHost(hostId, true);
    const release = await acquire(hostId, started);
    try {
      const rootPath = await storageRoot(hostId);
      const current = await bb.sdk.threads.get({ threadId });
      if (["starting", "active", "stopping"].includes(current.status))
        throw new Error("Stop the thread before clearing its storage");
      if (archivedAt !== null) {
        if (
          current.archivedAt !== archivedAt ||
          current.deletedAt !== null ||
          current.pinnedAt !== null ||
          current.archivedAt + ARCHIVE_UNDO_GRACE_MS > Date.now()
        )
          return { ok: true as const };
        if (["starting", "active", "stopping"].includes(current.status))
          throw new Error("Stop the thread before clearing its storage");
      }
      const workspace = (await workspaceEntries(hostId, rootPath))(threadId);
      if (workspace?.inUse === true) {
        if (archivedAt !== null) return { ok: true as const };
        throw new Error(
          `This thread’s storage contains the workspace ${workspace.path}, which an environment still uses`,
        );
      }
      if (workspace !== undefined) await releaseWorkspace(workspace);
      const removedBytes =
        archivedAt === null
          ? null
          : await measureThreadStorage(hostId, rootPath, threadId);
      await worker.call(
        "discard",
        { rootPath, names: [threadId], recreate: true },
        { hostId, signal: lifecycle.signal },
      );
      forget(hostId, { entries: new Set([threadId]) });
      if (archivedAt !== null)
        bb.log.info(
          `Cleared archived storage for thread ${threadId} (archived_at ${new Date(archivedAt).toISOString()}): removed ${removedBytes} bytes`,
        );
      return { ok: true as const };
    } finally {
      release();
    }
  }
  async function measureThreadStorage(
    hostId: string,
    rootPath: string,
    threadId: string,
  ) {
    const directory = `${rootPath.replace(/[\\/]$/, "")}/${threadId}`;
    const result = await worker.call(
      "measure",
      {
        targets: [{ path: directory, perChild: false }],
        largeFileMinBytes: null,
        timeoutMs: 29 * 60_000,
      },
      { hostId, timeoutMs: 30 * 60_000, signal: lifecycle.signal },
    );
    const measured = result.targets.find((target) => target.path === directory);
    return measured?.outcome === "measured" ? measured.sizeBytes : 0;
  }
  let cleaningArchives = false;
  function queueArchivedStorage(threadId: string, archivedAt: number) {
    db.prepare(
      "INSERT INTO archive_cleanup (thread_id, archived_at) VALUES (?, ?) ON CONFLICT(thread_id) DO UPDATE SET archived_at = excluded.archived_at, failure_count = 0, next_attempt_at = 0 WHERE archive_cleanup.archived_at != excluded.archived_at",
    ).run(threadId, archivedAt);
  }
  function cancelArchivedStorage(threadId: string) {
    db.prepare("DELETE FROM archive_cleanup WHERE thread_id = ?").run(threadId);
  }
  function clearPendingArchives(enabled: () => Promise<boolean>) {
    if (cleaningArchives || lifecycle.signal.aborted) return Promise.resolve();
    cleaningArchives = true;
    const job = drainPendingArchives(enabled).finally(() => {
      cleaningArchives = false;
    });
    jobs.add(job);
    void job.then(
      () => jobs.delete(job),
      () => jobs.delete(job),
    );
    return job;
  }
  async function drainPendingArchives(enabled: () => Promise<boolean>) {
    if (!(await enabled())) {
      db.prepare("DELETE FROM archive_cleanup").run();
      return;
    }
    const pending = db
      .prepare<
        [number],
        { thread_id: string; archived_at: number; failure_count: number }
      >(
        "SELECT thread_id, archived_at, failure_count FROM archive_cleanup WHERE next_attempt_at <= ? ORDER BY archived_at",
      )
      .all(Date.now());
    for (const entry of pending) {
      if (lifecycle.signal.aborted) return;
      if (!(await enabled())) {
        db.prepare("DELETE FROM archive_cleanup").run();
        return;
      }
      try {
        const thread = await bb.sdk.threads.get({
          threadId: entry.thread_id,
        });
        if (
          thread.archivedAt !== entry.archived_at ||
          thread.deletedAt !== null ||
          thread.pinnedAt !== null
        ) {
          cancelArchivedStorage(entry.thread_id);
          continue;
        }
        if (!clearableArchived(thread)) continue;
        await clearThreadStorage(thread.id, entry.archived_at);
        db.prepare(
          "DELETE FROM archive_cleanup WHERE thread_id = ? AND archived_at = ?",
        ).run(entry.thread_id, entry.archived_at);
      } catch (error) {
        if (error instanceof experimental_BbHttpError && error.status === 404) {
          cancelArchivedStorage(entry.thread_id);
          continue;
        }
        const missingLocation = error instanceof StorageLocationUnavailable;
        const delay = missingLocation
          ? 3_600_000
          : Math.min(3_600_000, 60_000 * 2 ** Math.min(entry.failure_count, 6));
        db.prepare(
          "UPDATE archive_cleanup SET failure_count = ?, next_attempt_at = ? WHERE thread_id = ? AND archived_at = ?",
        ).run(
          missingLocation ? 0 : Math.min(entry.failure_count + 1, 7),
          Date.now() + delay,
          entry.thread_id,
          entry.archived_at,
        );
        if (missingLocation) continue;
        bb.log.warn(
          `Could not clear archived storage for ${entry.thread_id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
  async function backfillArchivedStorage() {
    try {
      if (lifecycle.signal.aborted || !(await archiveCleanupEnabled())) return;
      const names = db
        .prepare<[], { name: string }>(
          "SELECT DISTINCT json_extract(entry.value, '$.name') AS name FROM scans, json_each(scans.result_json, '$.entries') AS entry WHERE COALESCE(json_extract(entry.value, '$.empty'), 0) = 0",
        )
        .all()
        .map((row) => row.name)
        .filter((name) => /^thr_[a-zA-Z0-9]+$/.test(name));
      const threads = await readThreadsById(bb, names, lifecycle.signal);
      for (const thread of threads.values())
        if (
          thread.archivedAt !== null &&
          thread.pinnedAt === null &&
          thread.deletedAt === null
        )
          queueArchivedStorage(thread.id, thread.archivedAt);
      await clearPendingArchives(archiveCleanupEnabled);
    } catch (error) {
      if (!lifecycle.signal.aborted)
        bb.log.warn(
          `Could not clear storage of already archived threads: ${error instanceof Error ? error.message : String(error)}`,
        );
    }
  }
  async function retryWorktreeCleanup(
    {
      hostId,
      includeUncommitted,
      interruptedOnly,
    }: {
      hostId: string;
      includeUncommitted: boolean;
      interruptedOnly: boolean;
    },
    reserved: (() => void) | null = null,
  ) {
    const release = reserved ?? (await acquire(hostId));
    try {
      await requireHost(hostId, true);
      const environments = (
        await readLeftoverEnvironments(await readEnvironments(hostId))
      ).filter((env) => !interruptedOnly || interruptedCleanup(env));
      const recoveryPaths = environments.flatMap((env) =>
        needsRecoveryCleanup(env) ? environmentPaths(env) : [],
      );
      const changes = new Map<string, number>();
      for (let offset = 0; offset < recoveryPaths.length; offset += 100) {
        const { checkouts } = await worker.call(
          "inspectCheckouts",
          { paths: recoveryPaths.slice(offset, offset + 100) },
          { hostId, signal: lifecycle.signal },
        );
        for (const checkout of checkouts)
          if (checkout.state === "changed")
            changes.set(checkout.path, checkout.changedFileCount);
      }
      let retriedCount = 0;
      const kept: { environmentId: string; message: string }[] = [];
      const failed: { environmentId: string; message: string }[] = [];
      for (const env of environments) {
        lifecycle.signal.throwIfAborted();
        const recover = needsRecoveryCleanup(env);
        const changedCounts = recover
          ? environmentPaths(env).flatMap((path) => {
              const count = changes.get(path);
              return count === undefined ? [] : [count];
            })
          : [];
        const changedFileCount =
          changedCounts.length === 0
            ? undefined
            : changedCounts.reduce((total, count) => total + count, 0);
        if (changedFileCount !== undefined && !includeUncommitted) {
          const cleanup = {
            state: "uncommittedChanges" as const,
            changedFileCount,
          };
          leftoverCleanups.set(env.id, cleanup);
          kept.push({
            environmentId: env.id,
            message: describeLeftoverCleanup(cleanup),
          });
          continue;
        }
        try {
          await bb.sdk.environments.experimental_cleanup({
            environmentId: env.id,
            recover,
          });
          leftoverCleanups.delete(env.id);
          retriedCount++;
        } catch (error) {
          lifecycle.signal.throwIfAborted();
          const cleanup = leftoverFailure(error);
          leftoverCleanups.set(env.id, cleanup);
          (cleanup.state === "failed" ? failed : kept).push({
            environmentId: env.id,
            message: describeLeftoverCleanup(cleanup),
          });
        }
      }
      changed();
      return { retriedCount, kept, failed };
    } finally {
      release();
    }
  }
  async function recoverInterruptedWorktrees() {
    lifecycle.signal.throwIfAborted();
    const machines = await bb.sdk.hosts.list({ type: "persistent" });
    for (const machine of machines) {
      if (machine.status !== "connected") continue;
      try {
        await retryWorktreeCleanup({
          hostId: machine.id,
          includeUncommitted: false,
          interruptedOnly: true,
        });
      } catch (error) {
        if (lifecycle.signal.aborted) return;
        bb.log.warn(
          `Could not recover interrupted worktree cleanup on ${machine.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
  async function externalWorktreeTargets(
    hostId: string,
    paths: string[] | null,
  ) {
    await requireHost(hostId, true);
    const scanned = read(hostId)?.externalWorktrees;
    if (!scanned) throw new Error("Scan the machine before removing worktrees");
    const targets = scanned.filter(
      (worktree) => paths === null || paths.includes(worktree.path),
    );
    const unknown = (paths ?? []).filter(
      (target) =>
        !targets.some((worktree) => worktree.path === target) &&
        !removedTargets.get(hostId)?.externalWorktrees.has(target),
    );
    if (unknown.length > 0)
      throw new Error(
        `Not a worktree created outside BB in the last scan: ${unknown.join(", ")}`,
      );
    const [environments, projects] = await Promise.all([
      readEnvironments(hostId),
      bb.sdk.projects.list({ signal: lifecycle.signal }),
    ]);
    return { targets, owned: bbOwnedPaths(hostId, environments, projects) };
  }
  function setWorktreeRemoval(
    hostId: string,
    removal: ExternalWorktreeRemoval,
  ) {
    const removals = worktreeRemovals.get(hostId) ?? new Map();
    removals.set(removal.path, removal);
    worktreeRemovals.set(hostId, removals);
    changed();
  }
  async function startRemoveExternalWorktree({
    hostId,
    path: target,
    force,
  }: {
    hostId: string;
    path: string;
    force: boolean;
  }) {
    const existing = worktreeRemovals.get(hostId)?.get(target);
    if (existing?.state === "queued" || existing?.state === "running")
      return { state: "started" as const };
    const { targets, owned } = await externalWorktreeTargets(hostId, [target]);
    const worktree = targets[0];
    if (!worktree) {
      setWorktreeRemoval(hostId, {
        path: target,
        state: "completed",
        removedBytes: 0,
      });
      return { state: "started" as const };
    }
    const reasons: ExternalWorktreeSkipReason[] = ownedByBb(owned, target)
      ? ["inUseByBb"]
      : force
        ? []
        : busy.has(hostId)
          ? [
              ...(worktree.locked ? ["locked" as const] : []),
              ...((worktree.changedFileCount ?? 0) > 0
                ? ["uncommittedChanges" as const]
                : []),
              ...((worktree.unsavedCommitCount ?? 0) > 0
                ? ["unsavedCommits" as const]
                : []),
            ]
          : (
              await worker.call(
                "inspectGitWorktree",
                {
                  repositoryPath: worktree.repositoryPath,
                  path: target,
                },
                { hostId, signal: lifecycle.signal },
              )
            ).reasons;
    if (reasons.length > 0) return { state: "skipped" as const, reasons };
    const latest = worktreeRemovals.get(hostId)?.get(target)?.state;
    if (latest === "queued" || latest === "running")
      return { state: "started" as const };
    const reservation = acquire(hostId);
    setWorktreeRemoval(hostId, { path: target, state: "queued" });
    const job = (async () => {
      try {
        const release = await reservation;
        setWorktreeRemoval(hostId, { path: target, state: "running" });
        const remains = read(hostId)?.externalWorktrees.some(
          (entry) => entry.path === target,
        );
        if (!remains) {
          release();
          setWorktreeRemoval(hostId, {
            path: target,
            state: "completed",
            removedBytes: 0,
          });
          return;
        }
        const result = await removeExternalWorktrees(
          { hostId, paths: [target], force },
          release,
        );
        const skipped = result.skipped[0];
        const failed = result.failed[0];
        setWorktreeRemoval(
          hostId,
          skipped
            ? { path: target, state: "skipped", reasons: skipped.reasons }
            : failed
              ? { path: target, state: "failed", message: failed.message }
              : {
                  path: target,
                  state: "completed",
                  removedBytes: result.removedBytes,
                },
        );
      } catch (error) {
        if (!lifecycle.signal.aborted)
          setWorktreeRemoval(hostId, {
            path: target,
            state: "failed",
            message: error instanceof Error ? error.message : String(error),
          });
      }
    })();
    jobs.add(job);
    void job.finally(() => jobs.delete(job));
    return { state: "started" as const };
  }
  async function removeExternalWorktrees(
    input:
      | { hostId: string; paths: null }
      | { hostId: string; paths: string[]; force: boolean },
    reserved: (() => void) | null = null,
  ): Promise<HostStorageRemoveExternalWorktreesResponse> {
    const { hostId, paths } = input;
    const force = input.paths !== null && input.force;
    const release = reserved ?? (await acquire(hostId));
    try {
      const { targets, owned } = await externalWorktreeTargets(hostId, paths);
      const response: HostStorageRemoveExternalWorktreesResponse = {
        removedCount: 0,
        removedBytes: 0,
        skipped: [],
        failed: [],
      };
      const byRepository = new Map<string, typeof targets>();
      for (const worktree of targets) {
        if (ownedByBb(owned, worktree.path)) {
          response.skipped.push({
            path: worktree.path,
            reasons: ["inUseByBb"],
          });
          continue;
        }
        const group = byRepository.get(worktree.repositoryPath) ?? [];
        group.push(worktree);
        byRepository.set(worktree.repositoryPath, group);
      }
      for (const [repositoryPath, group] of byRepository)
        for (let offset = 0; offset < group.length; offset += 100) {
          lifecycle.signal.throwIfAborted();
          const batch = group.slice(offset, offset + 100);
          const { results } = await worker.call(
            "removeGitWorktrees",
            {
              repositoryPath,
              paths: batch.map((worktree) => worktree.path),
              force,
            },
            { hostId, timeoutMs: 30 * 60_000, signal: lifecycle.signal },
          );
          const removed = new Set<string>();
          for (const result of results) {
            if (result.outcome === "removed") removed.add(result.path);
            else if (result.outcome === "skipped")
              response.skipped.push({
                path: result.path,
                reasons: result.reasons,
              });
            else
              response.failed.push({
                path: result.path,
                message: result.message,
              });
          }
          response.removedCount += removed.size;
          response.removedBytes += batch
            .filter((worktree) => removed.has(worktree.path))
            .reduce((total, worktree) => total + worktree.sizeBytes, 0);
          forget(hostId, { externalWorktrees: removed });
        }
      return response;
    } finally {
      release();
    }
  }
  async function startCleanup(input: CleanupInput) {
    const { hostId, kind } = input;
    await requireHost(hostId, true);
    if (!read(hostId))
      throw new Error("Scan the machine before cleaning up storage");
    const existing = maintenanceJobs.get(hostId)?.get(kind)?.state;
    if (existing === "queued" || existing === "running") return null;
    const reservation = acquire(hostId);
    setMaintenance(hostId, { state: "queued", kind });
    changed();
    const job = (async () => {
      try {
        const release = await reservation;
        setMaintenance(hostId, { state: "running", kind });
        let message: string;
        let freedBytes: number | null = null;
        if (input.kind === "orphans") {
          const result = await removeOrphans({ hostId }, release);
          message = `Removed ${plural(result.removedCount, "orphaned storage folder")}`;
          freedBytes = result.removedBytes;
        } else if (input.kind === "development") {
          const result = await removeDevInstances(
            { hostId, names: null },
            release,
          );
          message = `Removed ${plural(result.removedCount, "development instance")}; ${result.skippedCount} skipped`;
          freedBytes = result.removedBytes;
        } else if (input.kind === "externalWorktrees") {
          const result = await removeExternalWorktrees(
            input.paths === null
              ? { hostId, paths: null }
              : { hostId, paths: input.paths, force: input.force },
            release,
          );
          const kept = result.skipped.length + result.failed.length;
          message = `Removed ${plural(result.removedCount, "worktree")}${kept > 0 ? `; ${kept} kept` : ""}`;
          freedBytes = result.removedBytes;
        } else {
          const result = await retryWorktreeCleanup(
            {
              hostId,
              includeUncommitted: input.includeUncommitted,
              interruptedOnly: false,
            },
            release,
          );
          const summary = summarizeLeftoverRetry(result);
          if (summary.state === "failed") throw new Error(summary.message);
          message = summary.message;
        }
        setMaintenance(hostId, {
          state: "completed",
          kind,
          message,
          freedBytes,
        });
      } catch (error) {
        if (!lifecycle.signal.aborted)
          setMaintenance(hostId, {
            state: "failed",
            kind,
            message: error instanceof Error ? error.message : String(error),
          });
      } finally {
        changed();
      }
    })();
    jobs.add(job);
    void job.finally(() => jobs.delete(job));
    return null;
  }
  function setEntryCleanup(
    id: string,
    target: EntryCleanupInput,
    status: EntryCleanupStatus,
  ) {
    entryJobs.set(id, {
      id,
      target,
      status,
      finishedAt:
        status.state === "completed" || status.state === "failed"
          ? Date.now()
          : null,
    });
    changed();
  }
  function entryCleanups(): EntryCleanup[] {
    const cutoff = Date.now() - FINISHED_ENTRY_CLEANUP_RETENTION_MS;
    for (const [id, entry] of entryJobs)
      if (entry.finishedAt !== null && entry.finishedAt < cutoff)
        entryJobs.delete(id);
    return [...entryJobs.values()].map(({ id, target, status }) => ({
      id,
      target,
      status,
    }));
  }
  function startEntryCleanup(input: EntryCleanupInput) {
    const key = JSON.stringify(
      input.kind === "development"
        ? { ...input, names: [...new Set(input.names)].sort() }
        : input,
    );
    const current = pendingEntries.get(key);
    if (current) return { id: current };
    const id = randomUUID();
    pendingEntries.set(key, id);
    setEntryCleanup(id, input, { state: "queued" });
    const started = () => setEntryCleanup(id, input, { state: "running" });
    const job = (async () => {
      try {
        const result =
          input.kind === "thread"
            ? {
                kind: input.kind,
                ...(await clearThreadStorage(input.threadId, null, started)),
              }
            : {
                kind: input.kind,
                ...(await removeDevInstances(input, null, started)),
              };
        setEntryCleanup(id, input, { state: "completed", result });
      } catch (error) {
        setEntryCleanup(id, input, {
          state: "failed",
          message: error instanceof Error ? error.message : String(error),
        });
      } finally {
        pendingEntries.delete(key);
      }
    })();
    jobs.add(job);
    void job.finally(() => jobs.delete(job));
    return { id };
  }
  return {
    startEntryCleanup,
    startCleanup,
    host,
    hosts,
    scanHost,
    scanAll,
    reconcileDevelopmentStorage,
    reconcileHostDevelopmentStorage,
    cleanDevelopmentStorage,
    removeOrphans,
    clearLargeFiles,
    startClearLargeFiles,
    clearArchivedFiles,
    startClearArchivedFiles,
    removeDevInstances,
    removeExternalWorktrees,
    startRemoveExternalWorktree,
    clearThread,
    queueArchivedStorage,
    cancelArchivedStorage,
    clearPendingArchives,
    retryWorktreeCleanup,
    recoverInterruptedWorktrees,
    backfillArchivedStorage,
  };
}
export type Storage = ReturnType<typeof createStorage>;
