import path from "node:path";
import type { DiscoveredWorkspaceProperties } from "@bb/domain";
import {
  provisionWorkspace,
  type HostWorkspace,
  type LocalStateSnapshot,
  type ProvisionWorkspaceArgs,
  type SharedGitRefsSnapshot,
} from "@bb/host-workspace";
import type {
  HostDaemonEnvironmentChange,
  HostDaemonWatchSet,
  HostDaemonWatchSetThreadStorageTarget,
  HostDaemonWatchSetWorkspaceTarget,
} from "@bb/host-daemon-contract";
import type {
  HostWatcher,
  ThreadStorageWatchError,
  WorkspaceStatusWatchChangeKind,
  WorkspaceWatchError,
} from "@bb/host-watcher";
import { userExecutableProcessOptions } from "./user-executable-env.js";

type StopWatching = () => void | Promise<void>;

const STOP_WATCHING: StopWatching = () => undefined;
const SHARED_GIT_REFS_JOIN_MS = 25;
const LOCAL_WORKSPACE_WATCH_CHANGE_KINDS: readonly WorkspaceStatusWatchChangeKind[] =
  [
    "workspace-content-changed",
    "workspace-git-changed",
    "workspace-git-repository-created",
  ];

interface WorkspaceWatchState {
  lastBranchName: string | null | undefined;
  lastDefaultBranch: string | null | undefined;
  lastLocalFingerprint: string | null;
  lastSharedRefsFingerprint: string | null;
  lastBranchNamesFingerprint: string | null;
  pendingKinds: Set<WorkspaceStatusWatchChangeKind>;
  processing: Promise<void> | null;
}

/**
 * One watched folder of an environment: its main folder, or one of the extra
 * folders the project or the environment adds. Each folder may be its own Git
 * repository, so each keeps its own workspace and change fingerprints.
 */
interface FolderWatch {
  main: boolean;
  path: string;
  stopWatchingStatus: StopWatching;
  watchState: WorkspaceWatchState;
  workspace: HostWorkspace;
}

interface WorkspaceWatchEntry {
  /** The main folder first, then the extra folders that could be watched. */
  folders: FolderWatch[];
  target: HostDaemonWatchSetWorkspaceTarget;
}

interface ThreadStorageWatchEntry {
  stopWatching: StopWatching;
  target: HostDaemonWatchSetThreadStorageTarget;
}

interface RefreshWorkspaceArgs {
  environmentId: string;
  provision: ProvisionWorkspaceArgs;
  workspacePath: string;
}

export interface WatchManagerOptions {
  hostWatcher?: HostWatcher;
  provisionWorkspace?: (
    options: ProvisionWorkspaceArgs,
  ) => Promise<HostWorkspace>;
  refreshWorkspace?: (args: RefreshWorkspaceArgs) => Promise<HostWorkspace>;
  shellEnv?: () => NodeJS.ProcessEnv;
  threadStorageRootPath?: string | null;
  onThreadStorageChanged?: (args: { threadId: string }) => void;
  onThreadStorageWatchError?: (args: {
    error: ThreadStorageWatchError;
  }) => void;
  onWorkspaceStatusChanged?: (args: {
    changeKinds: HostDaemonEnvironmentChange[];
    environmentId: string;
  }) => void;
  onWorkspaceMetadataChanged?: (args: {
    environmentId: string;
    workspace: DiscoveredWorkspaceProperties;
  }) => void;
  onWorkspaceStatusWatchError?: (args: { error: WorkspaceWatchError }) => void;
}

function toErrorMessage(error: Error): string {
  return error.message.trim().length > 0
    ? error.message
    : "Unknown folder watch error";
}

function workspaceWatchKindsIncludeLocalState(
  changeKinds: readonly WorkspaceStatusWatchChangeKind[],
): boolean {
  return changeKinds.some((changeKind) =>
    LOCAL_WORKSPACE_WATCH_CHANGE_KINDS.includes(changeKind),
  );
}

function sameWorkspaceTarget(
  current: HostDaemonWatchSetWorkspaceTarget,
  next: HostDaemonWatchSetWorkspaceTarget,
): boolean {
  return (
    current.environmentId === next.environmentId &&
    current.workspaceContext.workspacePath ===
      next.workspaceContext.workspacePath &&
    current.extraFolderPaths.length === next.extraFolderPaths.length &&
    current.extraFolderPaths.every(
      (folderPath, index) => folderPath === next.extraFolderPaths[index],
    )
  );
}

function createWorkspaceWatchState(): WorkspaceWatchState {
  return {
    lastBranchName: undefined,
    lastDefaultBranch: undefined,
    lastLocalFingerprint: null,
    lastSharedRefsFingerprint: null,
    lastBranchNamesFingerprint: null,
    pendingKinds: new Set(),
    processing: null,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? toErrorMessage(error)
    : "Unknown folder watch error";
}

export class WatchManager {
  private readonly hostWatcher;
  private readonly provisionWorkspace;
  private readonly refreshWorkspace;
  private readonly threadStorageEntries = new Map<
    string,
    ThreadStorageWatchEntry
  >();
  private readonly workspaceEntries = new Map<string, WorkspaceWatchEntry>();
  private readonly pendingSharedGitRefsReads = new Map<
    string,
    { reader: HostWorkspace; snapshot: Promise<SharedGitRefsSnapshot> }
  >();
  private latestAppliedWatchSetGeneration = -1;
  private watchSetMutationTail: Promise<void> = Promise.resolve();

  constructor(private readonly options: WatchManagerOptions = {}) {
    this.hostWatcher = options.hostWatcher;
    const provision = options.provisionWorkspace ?? provisionWorkspace;
    this.provisionWorkspace = (args: ProvisionWorkspaceArgs) =>
      provision({
        ...args,
        ...userExecutableProcessOptions(options.shellEnv?.() ?? {}),
      });
    this.refreshWorkspace =
      options.refreshWorkspace ??
      ((args: RefreshWorkspaceArgs) => this.provisionWorkspace(args.provision));
  }

  async replaceWatchSet(watchSet: HostDaemonWatchSet): Promise<void> {
    await this.enqueueWatchSetMutation(async () => {
      if (watchSet.generation <= this.latestAppliedWatchSetGeneration) {
        return;
      }
      await this.applyWatchSet(watchSet);
    });
  }

  async replaceAuthoritativeWatchSet(
    watchSet: HostDaemonWatchSet,
  ): Promise<void> {
    await this.enqueueWatchSetMutation(async () => {
      await this.applyWatchSet(watchSet);
    });
  }

  async shutdown(): Promise<void> {
    await this.enqueueWatchSetMutation(async () => {
      const entries = [...this.workspaceEntries.values()];
      const threadStorageEntries = [...this.threadStorageEntries.values()];
      this.workspaceEntries.clear();
      this.threadStorageEntries.clear();
      await Promise.all([
        ...entries.map((entry) => this.stopWorkspaceWatch(entry)),
        ...threadStorageEntries.map((entry) => entry.stopWatching()),
      ]);
    });
  }

  workspaceWatchCount(): number {
    return this.workspaceEntries.size;
  }

  threadStorageWatchTargetCount(): number {
    return this.threadStorageEntries.size;
  }

  private async replaceWorkspaceTargets(
    targets: readonly HostDaemonWatchSetWorkspaceTarget[],
  ): Promise<void> {
    const nextTargets = new Map<string, HostDaemonWatchSetWorkspaceTarget>();
    for (const target of targets) {
      nextTargets.set(target.environmentId, target);
    }

    const stops: Promise<void>[] = [];
    for (const [environmentId, entry] of this.workspaceEntries) {
      const nextTarget = nextTargets.get(environmentId);
      if (nextTarget && sameWorkspaceTarget(entry.target, nextTarget)) {
        nextTargets.delete(environmentId);
        if (entry.target.mergeBaseBranch !== nextTarget.mergeBaseBranch) {
          entry.target = nextTarget;
          const mainFolder = entry.folders.find((folder) => folder.main);
          if (mainFolder) {
            this.queueWorkspaceWatchChange({
              changeKinds: ["shared-git-refs-changed"],
              entry,
              folder: mainFolder,
            });
          }
        }
        continue;
      }
      this.workspaceEntries.delete(environmentId);
      stops.push(this.stopWorkspaceWatch(entry));
    }
    await Promise.all(stops);

    for (const target of nextTargets.values()) {
      await this.startWorkspaceWatch(target);
    }
  }

  private async replaceThreadStorageTargets(
    targets: readonly HostDaemonWatchSetThreadStorageTarget[],
  ): Promise<void> {
    const nextTargets = new Map<
      string,
      HostDaemonWatchSetThreadStorageTarget
    >();
    for (const target of targets) {
      nextTargets.set(target.threadId, target);
    }

    const stops: Promise<void>[] = [];
    for (const [threadId, entry] of this.threadStorageEntries) {
      const nextTarget = nextTargets.get(threadId);
      if (nextTarget) {
        entry.target = nextTarget;
        nextTargets.delete(threadId);
        continue;
      }
      this.threadStorageEntries.delete(threadId);
      stops.push(Promise.resolve(entry.stopWatching()));
    }
    await Promise.all(stops);

    for (const target of nextTargets.values()) {
      this.startThreadStorageWatch(target);
    }
  }

  private enqueueWatchSetMutation(work: () => Promise<void>): Promise<void> {
    const next = this.watchSetMutationTail.then(work, work);
    this.watchSetMutationTail = next.catch(() => undefined);
    return next;
  }

  private async applyWatchSet(watchSet: HostDaemonWatchSet): Promise<void> {
    await this.replaceWorkspaceTargets(watchSet.workspaceTargets);
    await this.replaceThreadStorageTargets(watchSet.threadStorageTargets);
    this.latestAppliedWatchSetGeneration = watchSet.generation;
  }

  private async startWorkspaceWatch(
    target: HostDaemonWatchSetWorkspaceTarget,
  ): Promise<void> {
    if (!this.hostWatcher) {
      return;
    }

    const entry: WorkspaceWatchEntry = { folders: [], target };
    try {
      const workspace = await this.provisionWorkspace({
        path: target.workspaceContext.workspacePath,
      });
      this.workspaceEntries.set(target.environmentId, entry);
      this.startFolderWatch(entry, {
        main: true,
        path: target.workspaceContext.workspacePath,
        workspace,
      });
    } catch (error) {
      this.workspaceEntries.delete(target.environmentId);
      this.reportFolderWatchError({
        environmentId: target.environmentId,
        error,
        rootPath: target.workspaceContext.workspacePath,
      });
      return;
    }

    const extraFolders = await Promise.all(
      target.extraFolderPaths.map(async (folderPath) => {
        try {
          return {
            path: folderPath,
            workspace: await this.provisionWorkspace({ path: folderPath }),
          };
        } catch (error) {
          this.reportFolderWatchError({
            environmentId: target.environmentId,
            error,
            rootPath: folderPath,
          });
          return null;
        }
      }),
    );
    if (this.workspaceEntries.get(target.environmentId) !== entry) {
      return;
    }
    for (const extraFolder of extraFolders) {
      if (extraFolder === null) continue;
      try {
        this.startFolderWatch(entry, { main: false, ...extraFolder });
      } catch (error) {
        this.reportFolderWatchError({
          environmentId: target.environmentId,
          error,
          rootPath: extraFolder.path,
        });
      }
    }
  }

  private startFolderWatch(
    entry: WorkspaceWatchEntry,
    args: { main: boolean; path: string; workspace: HostWorkspace },
  ): void {
    const hostWatcher = this.hostWatcher;
    if (!hostWatcher) {
      return;
    }
    const folder: FolderWatch = {
      main: args.main,
      path: args.path,
      stopWatchingStatus: STOP_WATCHING,
      watchState: createWorkspaceWatchState(),
      workspace: args.workspace,
    };
    entry.folders.push(folder);
    try {
      folder.stopWatchingStatus = hostWatcher.watchWorkspace({
        environmentId: entry.target.environmentId,
        workspacePath: folder.workspace.path,
        onChange: (event) => {
          this.queueWorkspaceWatchChange({
            changeKinds: event.changeKinds,
            entry,
            folder,
          });
        },
        onReady: () => {
          this.queueWorkspaceWatchChange({
            changeKinds: ["workspace-content-changed"],
            entry,
            folder,
          });
        },
        onWatchError: (error) => {
          this.options.onWorkspaceStatusWatchError?.({ error });
        },
      });
    } catch (error) {
      entry.folders.splice(entry.folders.indexOf(folder), 1);
      throw error;
    }
  }

  private isLiveFolder(entry: WorkspaceWatchEntry, folder: FolderWatch) {
    return (
      this.workspaceEntries.get(entry.target.environmentId) === entry &&
      entry.folders.includes(folder)
    );
  }

  private reportFolderWatchError(args: {
    environmentId: string;
    error: unknown;
    rootPath: string;
  }): void {
    this.options.onWorkspaceStatusWatchError?.({
      error: {
        environmentId: args.environmentId,
        kind: "workspace-watch-error",
        message: errorMessage(args.error),
        rootPath: args.rootPath,
      },
    });
  }

  private queueWorkspaceWatchChange(args: {
    changeKinds: readonly WorkspaceStatusWatchChangeKind[];
    entry: WorkspaceWatchEntry;
    folder: FolderWatch;
  }): void {
    if (!this.isLiveFolder(args.entry, args.folder)) {
      return;
    }
    if (args.changeKinds.includes("workspace-content-changed")) {
      this.options.onWorkspaceStatusChanged?.({
        changeKinds: ["work-status-changed"],
        environmentId: args.entry.target.environmentId,
      });
    }
    for (const changeKind of args.changeKinds) {
      args.folder.watchState.pendingKinds.add(changeKind);
    }
    if (args.folder.watchState.processing) {
      return;
    }
    this.flushWorkspaceWatchChanges(args);
  }

  private flushWorkspaceWatchChanges(args: {
    entry: WorkspaceWatchEntry;
    folder: FolderWatch;
  }): void {
    const { watchState } = args.folder;
    const processing = this.processWorkspaceWatchChanges(args).finally(() => {
      if (watchState.processing === processing) {
        watchState.processing = null;
      }
      if (watchState.pendingKinds.size > 0) {
        this.flushWorkspaceWatchChanges(args);
      }
    });
    watchState.processing = processing;
  }

  private async processWorkspaceWatchChanges(args: {
    entry: WorkspaceWatchEntry;
    folder: FolderWatch;
  }): Promise<void> {
    const { entry, folder } = args;
    const { watchState } = folder;
    const pendingKinds = Array.from(watchState.pendingKinds);
    watchState.pendingKinds.clear();
    // The merge base belongs to the main folder; extra folders compare their
    // refs without one.
    const mergeBaseBranch = () =>
      folder.main ? entry.target.mergeBaseBranch : null;

    try {
      const changeKinds: HostDaemonEnvironmentChange[] = [];
      let localState: LocalStateSnapshot | undefined;
      let sharedRefs: SharedGitRefsSnapshot | undefined;
      if (
        folder.workspace.isGitRepo &&
        watchState.lastBranchName === undefined
      ) {
        [localState, sharedRefs] = await Promise.all([
          folder.workspace.getLocalStateSnapshot(),
          this.readSharedGitRefs(folder.workspace),
        ]);
        if (!this.isLiveFolder(entry, folder)) return;
        watchState.lastLocalFingerprint = localState.fingerprint;
        watchState.lastSharedRefsFingerprint = sharedRefs.fingerprintFor({
          branchName: localState.branchName,
          mergeBaseBranch: mergeBaseBranch(),
        });
        watchState.lastBranchNamesFingerprint =
          sharedRefs.branchNamesFingerprint;
      }
      if (workspaceWatchKindsIncludeLocalState(pendingKinds)) {
        if (
          pendingKinds.includes("workspace-git-repository-created") &&
          !folder.workspace.isGitRepo
        ) {
          await this.refreshGitWorkspaceMetadata(entry, folder);
        }
        const workspaceContentChanged = pendingKinds.includes(
          "workspace-content-changed",
        );
        if (folder.workspace.isGitRepo && !workspaceContentChanged) {
          localState ??= await folder.workspace.getLocalStateSnapshot();
          const nextLocalFingerprint = localState.fingerprint;
          if (watchState.lastLocalFingerprint !== nextLocalFingerprint) {
            watchState.lastLocalFingerprint = nextLocalFingerprint;
            changeKinds.push("work-status-changed");
          }
        }
      }
      if (
        folder.workspace.isGitRepo &&
        pendingKinds.includes("shared-git-refs-changed")
      ) {
        sharedRefs ??= await this.readSharedGitRefs(folder.workspace);
        const nextSharedRefsFingerprint = sharedRefs.fingerprintFor({
          branchName:
            localState?.branchName ?? watchState.lastBranchName ?? null,
          mergeBaseBranch: mergeBaseBranch(),
        });
        if (
          watchState.lastSharedRefsFingerprint !== nextSharedRefsFingerprint
        ) {
          watchState.lastSharedRefsFingerprint = nextSharedRefsFingerprint;
          changeKinds.push("git-refs-changed");
        }
        if (
          watchState.lastBranchNamesFingerprint !==
          sharedRefs.branchNamesFingerprint
        ) {
          watchState.lastBranchNamesFingerprint =
            sharedRefs.branchNamesFingerprint;
          changeKinds.push("git-branches-changed");
        }
      }
      if (!this.isLiveFolder(entry, folder)) return;
      if (changeKinds.length > 0) {
        this.options.onWorkspaceStatusChanged?.({
          changeKinds,
          environmentId: entry.target.environmentId,
        });
      }
      if (
        folder.workspace.isGitRepo &&
        (watchState.lastBranchName === undefined ||
          pendingKinds.includes("workspace-git-changed") ||
          pendingKinds.includes("shared-git-refs-changed"))
      ) {
        await this.reportCurrentBranch(
          entry,
          folder,
          pendingKinds.includes("workspace-git-changed"),
          sharedRefs,
          localState,
        );
      }
    } catch (error) {
      this.reportFolderWatchError({
        environmentId: entry.target.environmentId,
        error,
        rootPath: folder.path,
      });
    }
  }

  private async reportCurrentBranch(
    entry: WorkspaceWatchEntry,
    folder: FolderWatch,
    localGitChanged: boolean,
    sharedRefs: SharedGitRefsSnapshot | undefined,
    localState: LocalStateSnapshot | undefined,
  ): Promise<void> {
    const { watchState, workspace } = folder;
    const [branchName, resolvedDefaultBranch] = await Promise.all([
      localState !== undefined
        ? localState.branchName
        : localGitChanged || watchState.lastBranchName === undefined
          ? workspace.getCurrentBranch()
          : watchState.lastBranchName,
      sharedRefs === undefined
        ? workspace.getDefaultBranch()
        : sharedRefs.defaultBranch,
    ]);
    const defaultBranch = resolvedDefaultBranch ?? branchName;
    if (
      !this.isLiveFolder(entry, folder) ||
      (watchState.lastBranchName === branchName &&
        watchState.lastDefaultBranch === defaultBranch)
    )
      return;
    watchState.lastBranchName = branchName;
    watchState.lastDefaultBranch = defaultBranch;
    // The environment's branch is its main folder's branch.
    if (!folder.main) return;
    this.options.onWorkspaceMetadataChanged?.({
      environmentId: entry.target.environmentId,
      workspace: {
        path: workspace.path,
        isGitRepo: true,
        isWorktree: workspace.isWorktree,
        branchName,
        defaultBranch,
      },
    });
  }

  private async refreshGitWorkspaceMetadata(
    entry: WorkspaceWatchEntry,
    folder: FolderWatch,
  ): Promise<void> {
    if (folder.workspace.isGitRepo) {
      return;
    }
    const workspace = folder.main
      ? await this.refreshWorkspace({
          environmentId: entry.target.environmentId,
          provision: { path: folder.path },
          workspacePath: folder.path,
        })
      : await this.provisionWorkspace({ path: folder.path });
    if (!workspace.isGitRepo) {
      return;
    }

    const [branchName, resolvedDefaultBranch, sharedRefs] = await Promise.all([
      workspace.getCurrentBranch(),
      workspace.getDefaultBranch(),
      this.readSharedGitRefs(workspace),
    ]);
    if (!this.isLiveFolder(entry, folder)) return;
    folder.workspace = workspace;
    folder.watchState.lastBranchName = branchName;
    folder.watchState.lastDefaultBranch = resolvedDefaultBranch ?? branchName;
    folder.watchState.lastSharedRefsFingerprint = sharedRefs.fingerprintFor({
      branchName,
      mergeBaseBranch: folder.main ? entry.target.mergeBaseBranch : null,
    });
    folder.watchState.lastBranchNamesFingerprint =
      sharedRefs.branchNamesFingerprint;
    if (!folder.main) return;
    this.options.onWorkspaceMetadataChanged?.({
      environmentId: entry.target.environmentId,
      workspace: {
        path: workspace.path,
        isGitRepo: true,
        isWorktree: workspace.isWorktree,
        branchName,
        defaultBranch: resolvedDefaultBranch ?? branchName,
      },
    });
  }

  private readSharedGitRefs(
    workspace: HostWorkspace,
  ): Promise<SharedGitRefsSnapshot> {
    const commonDir = workspace.gitCommonDir;
    if (commonDir === null) return workspace.getSharedGitRefsSnapshot();
    const pending = this.pendingSharedGitRefsReads.get(commonDir);
    if (pending !== undefined) {
      return pending.reader === workspace
        ? pending.snapshot
        : pending.snapshot.catch(() => workspace.getSharedGitRefsSnapshot());
    }
    const read = {
      reader: workspace,
      snapshot: new Promise<void>((resolve) => {
        setTimeout(resolve, SHARED_GIT_REFS_JOIN_MS);
      }).then(() => {
        if (this.pendingSharedGitRefsReads.get(commonDir) === read)
          this.pendingSharedGitRefsReads.delete(commonDir);
        return workspace.getSharedGitRefsSnapshot();
      }),
    };
    this.pendingSharedGitRefsReads.set(commonDir, read);
    return read.snapshot;
  }

  private async stopWorkspaceWatch(entry: WorkspaceWatchEntry): Promise<void> {
    await Promise.all(
      entry.folders.map(async (folder) => {
        const stopWatchingStatus = folder.stopWatchingStatus;
        folder.stopWatchingStatus = STOP_WATCHING;
        await stopWatchingStatus();
      }),
    );
  }

  private startThreadStorageWatch(
    target: HostDaemonWatchSetThreadStorageTarget,
  ): void {
    const entry: ThreadStorageWatchEntry = {
      stopWatching: STOP_WATCHING,
      target,
    };
    this.threadStorageEntries.set(target.threadId, entry);

    const threadStorageRootPath = this.options.threadStorageRootPath;
    if (!this.hostWatcher || !threadStorageRootPath) {
      return;
    }
    const threadStoragePath = path.resolve(
      threadStorageRootPath,
      target.threadId,
    );
    if (
      path.dirname(threadStoragePath) !== path.resolve(threadStorageRootPath)
    ) {
      return;
    }

    entry.stopWatching = this.hostWatcher.watchThreadStorage({
      threadStoragePath,
      onChange: () => {
        if (this.threadStorageEntries.get(entry.target.threadId) !== entry) {
          return;
        }
        this.options.onThreadStorageChanged?.({
          threadId: entry.target.threadId,
        });
      },
      onWatchError: (error) => {
        this.options.onThreadStorageWatchError?.({
          error,
        });
      },
    });
  }
}
