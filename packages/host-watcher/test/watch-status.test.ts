import { execFile } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import parcelWatcher from "@parcel/watcher";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeferredPromise, initRepo, makeTempDir } from "@bb/test-helpers";
import { EVENTS_DROPPED_MESSAGE } from "../src/watch-recovery.js";
import { watchWorkspaceStatus as watchWorkspaceStatusImpl } from "../src/watch-status.js";

type WatchWorkspaceStatus = typeof watchWorkspaceStatusImpl;
type WatchWorkspaceStatusArgs = Parameters<WatchWorkspaceStatus>[1];
type WorkspaceStatusChangeEvent = Parameters<
  WatchWorkspaceStatusArgs["onChange"]
>[0];
type ParcelWatcherSubscribe = (typeof import("@parcel/watcher"))["subscribe"];
type ParcelWatcherCallback = Parameters<ParcelWatcherSubscribe>[1];
type ParcelWatcherSubscribeArgs = Parameters<ParcelWatcherSubscribe>;
type ParcelWatcherSubscribeOptions = ParcelWatcherSubscribeArgs[2];
type ParcelWatcherEventBatch = Parameters<ParcelWatcherCallback>[1];
type ParcelWatcherSubscribeResult = Awaited<ReturnType<ParcelWatcherSubscribe>>;

interface PersistentWorkspaceSubscriptionFailureImport {
  getWorkspaceSubscriptionAttemptCount: () => number;
  ready: Promise<void>;
  watchWorkspaceStatus: WatchWorkspaceStatus;
}

interface RunGitArgs {
  args: string[];
  cwd: string;
}

interface WatchSetupSignalImportArgs {
  expectedRootPaths: string[];
  workspaceRootPath: string;
}

interface WatchWorkspaceStatusImport {
  ready: Promise<void>;
  watchWorkspaceStatus: WatchWorkspaceStatus;
}

interface ManualWorkspaceEventsImport extends WatchWorkspaceStatusImport {
  emitWorkspaceRootError: (error: Error) => void;
  emitWorkspaceRootEvents: (events: ParcelWatcherEventBatch) => void;
  getWorkspaceRootSubscribeOptions: () => ParcelWatcherSubscribeOptions;
  getWorkspaceRootSubscriptionCount: () => number;
}

type Sleep = (durationMs: number) => Promise<void>;

const execFileAsync = promisify(execFile);
const WATCH_READY_SETTLE_MS = 100;
const WATCH_TEST_TIMEOUT_MS = 2_000;
const FSEVENTS_DROPPED_EVENTS_ERROR_MESSAGE =
  "Events were dropped by the FSEvents client. File system must be re-scanned.";
const sleep: Sleep = (durationMs) =>
  new Promise((resolve) => {
    setTimeout(() => {
      resolve();
    }, durationMs);
  });

async function settleAsyncWatchWork(): Promise<void> {
  await Promise.resolve();
  await sleep(0);
  await Promise.resolve();
}

function ignoreWatchError(): void {}

async function runGit(
  args: RunGitArgs,
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync("git", args.args, {
    cwd: args.cwd,
    encoding: "utf8",
  });
}

async function addDetachedWorktree(repoPath: string): Promise<string> {
  const worktreeParent = await fs.realpath(
    await makeTempDir("bb-workspace-worktree-"),
  );
  const worktreePath = path.join(worktreeParent, "env");
  await runGit({
    args: ["worktree", "add", "--detach", worktreePath, "HEAD"],
    cwd: repoPath,
  });
  return worktreePath;
}

async function replaceDotGitWithSymlink(repoPath: string): Promise<void> {
  const originalDotGitPath = path.join(repoPath, ".git");
  const gitDirParent = await fs.realpath(
    await makeTempDir("bb-workspace-gitdir-"),
  );
  const movedGitDirPath = path.join(gitDirParent, "gitdir");
  await fs.rename(originalDotGitPath, movedGitDirPath);
  await fs.symlink(movedGitDirPath, originalDotGitPath, "dir");
}

async function waitForCallCount(
  getCallCount: () => number,
  expectedCount: number,
  timeoutMs = 1_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (getCallCount() >= expectedCount) {
      return;
    }
    await sleep(20);
  }
  throw new Error("Timed out waiting for watcher callback");
}

async function ensureCallCountStays(
  getCallCount: () => number,
  expectedCount: number,
  durationMs = 200,
): Promise<void> {
  const deadline = Date.now() + durationMs;
  while (Date.now() < deadline) {
    if (getCallCount() !== expectedCount) {
      throw new Error("Watcher callback count changed unexpectedly");
    }
    await sleep(20);
  }
}

function isWorkspaceRootSubscription(
  watchArgs: ParcelWatcherSubscribeArgs,
  workspaceRootPath: string,
): boolean {
  const [rootPath, _callback, options] = watchArgs;
  return (
    normalizeWatchPath(rootPath) === normalizeWatchPath(workspaceRootPath) &&
    options?.ignore?.includes(".git") === true
  );
}

function normalizeWatchPath(inputPath: string): string {
  try {
    return fsSync.realpathSync.native(inputPath);
  } catch {
    return path.resolve(inputPath);
  }
}

function trimOutput(value: string): string {
  return value.trim().replace(/\n+$/u, "");
}

function normalizeEventBatch(
  events: ParcelWatcherEventBatch,
): ParcelWatcherEventBatch {
  return events.map((event) => ({
    ...event,
    path: path.isAbsolute(event.path)
      ? normalizeWatchPath(event.path)
      : event.path,
  }));
}

async function resolveExpectedWatchRootPaths(cwd: string): Promise<string[]> {
  const gitDir = trimOutput(
    (
      await runGit({
        args: ["rev-parse", "--git-dir"],
        cwd,
      })
    ).stdout,
  );
  const commonDir = trimOutput(
    (
      await runGit({
        args: ["rev-parse", "--git-common-dir"],
        cwd,
      })
    ).stdout,
  );
  return Array.from(
    new Set([
      normalizeWatchPath(cwd),
      normalizeWatchPath(path.resolve(cwd, gitDir)),
      normalizeWatchPath(path.resolve(cwd, commonDir)),
    ]),
  );
}

async function importWatchWorkspaceStatusWithTransientWorkspaceSubscriptionFailure(
  workspaceRootPath: string,
): Promise<ManualWorkspaceEventsImport> {
  let failedWorkspaceSubscription = false;
  let workspaceRootCallback: ParcelWatcherCallback | null = null;
  let workspaceRootSubscribeOptions: ParcelWatcherSubscribeOptions;
  let workspaceRootSubscriptionCount = 0;
  const ready = createDeferredPromise<void>();
  let readyScheduled = false;
  const mockSubscribe = async (
    ...watchArgs: ParcelWatcherSubscribeArgs
  ): Promise<ParcelWatcherSubscribeResult> => {
    const [_rootPath, callback] = watchArgs;
    const isWorkspaceRoot = isWorkspaceRootSubscription(
      watchArgs,
      workspaceRootPath,
    );
    if (isWorkspaceRoot && !failedWorkspaceSubscription) {
      failedWorkspaceSubscription = true;
      throw new Error("workspace subscription unavailable");
    }
    if (isWorkspaceRoot) {
      workspaceRootSubscribeOptions = watchArgs[2];
      workspaceRootSubscriptionCount += 1;
      workspaceRootCallback = callback;
      if (!readyScheduled) {
        readyScheduled = true;
        setTimeout(() => {
          ready.resolve(undefined);
        }, WATCH_READY_SETTLE_MS);
      }
    }
    return createMockWatcherSubscription();
  };
  vi.spyOn(parcelWatcher, "subscribe").mockImplementation(mockSubscribe);
  return {
    emitWorkspaceRootError: (error) => {
      if (!workspaceRootCallback) {
        throw new Error("Workspace root watcher has not been installed");
      }
      workspaceRootCallback(error, []);
    },
    emitWorkspaceRootEvents: (events) => {
      if (!workspaceRootCallback) {
        throw new Error("Workspace root watcher has not been installed");
      }
      workspaceRootCallback(null, normalizeEventBatch(events));
    },
    getWorkspaceRootSubscribeOptions: () => workspaceRootSubscribeOptions,
    getWorkspaceRootSubscriptionCount: () => workspaceRootSubscriptionCount,
    ready: ready.promise,
    watchWorkspaceStatus: watchWorkspaceStatusImpl,
  };
}

async function importWatchWorkspaceStatusWithPersistentWorkspaceSubscriptionFailure(
  workspaceRootPath: string,
): Promise<PersistentWorkspaceSubscriptionFailureImport> {
  let workspaceSubscriptionAttemptCount = 0;
  const ready = createDeferredPromise<void>();
  const mockSubscribe = (
    ...watchArgs: ParcelWatcherSubscribeArgs
  ): Promise<ParcelWatcherSubscribeResult> => {
    if (isWorkspaceRootSubscription(watchArgs, workspaceRootPath)) {
      workspaceSubscriptionAttemptCount += 1;
      ready.resolve(undefined);
      throw new Error("workspace subscription unavailable");
    }
    return Promise.resolve(createMockWatcherSubscription());
  };
  vi.spyOn(parcelWatcher, "subscribe").mockImplementation(mockSubscribe);
  return {
    getWorkspaceSubscriptionAttemptCount: () =>
      workspaceSubscriptionAttemptCount,
    ready: ready.promise,
    watchWorkspaceStatus: watchWorkspaceStatusImpl,
  };
}

function createMockWatcherSubscription(): ParcelWatcherSubscribeResult {
  return {
    unsubscribe: async () => undefined,
  };
}

async function importWatchWorkspaceStatusWithManualWorkspaceEvents(
  workspaceRootPath: string,
): Promise<ManualWorkspaceEventsImport> {
  let workspaceRootCallback: ParcelWatcherCallback | null = null;
  let workspaceRootSubscribeOptions: ParcelWatcherSubscribeOptions;
  let workspaceRootSubscriptionCount = 0;
  const ready = createDeferredPromise<void>();
  const mockSubscribe = (
    ...watchArgs: ParcelWatcherSubscribeArgs
  ): Promise<ParcelWatcherSubscribeResult> =>
    new Promise<ParcelWatcherSubscribeResult>((resolve) => {
      const [_rootPath, callback] = watchArgs;
      const isWorkspaceRoot = isWorkspaceRootSubscription(
        watchArgs,
        workspaceRootPath,
      );
      if (isWorkspaceRoot) {
        workspaceRootSubscribeOptions = watchArgs[2];
        workspaceRootSubscriptionCount += 1;
        workspaceRootCallback = callback;
        ready.resolve(undefined);
      }
      resolve(createMockWatcherSubscription());
    });
  vi.spyOn(parcelWatcher, "subscribe").mockImplementation(mockSubscribe);
  return {
    emitWorkspaceRootError: (error) => {
      if (!workspaceRootCallback) {
        throw new Error("Workspace root watcher has not been installed");
      }
      workspaceRootCallback(error, []);
    },
    emitWorkspaceRootEvents: (events) => {
      if (!workspaceRootCallback) {
        throw new Error("Workspace root watcher has not been installed");
      }
      workspaceRootCallback(null, normalizeEventBatch(events));
    },
    getWorkspaceRootSubscribeOptions: () => workspaceRootSubscribeOptions,
    getWorkspaceRootSubscriptionCount: () => workspaceRootSubscriptionCount,
    ready: ready.promise,
    watchWorkspaceStatus: watchWorkspaceStatusImpl,
  };
}

async function importWatchWorkspaceStatusWithManualRootEvents(
  args: WatchSetupSignalImportArgs,
): Promise<{
  emitEvents: (rootPath: string, events: ParcelWatcherEventBatch) => void;
  ready: Promise<void>;
  watchWorkspaceStatus: WatchWorkspaceStatus;
}> {
  const callbacksByRootPath = new Map<string, ParcelWatcherCallback>();
  const ready = createDeferredPromise<void>();
  const expectedRootPaths = args.expectedRootPaths.map(normalizeWatchPath);
  const seenRootPaths = new Set<string>();
  const mockSubscribe = async (
    ...watchArgs: ParcelWatcherSubscribeArgs
  ): Promise<ParcelWatcherSubscribeResult> => {
    const [rootPath, callback] = watchArgs;
    const normalizedRootPath = normalizeWatchPath(rootPath);
    callbacksByRootPath.set(normalizedRootPath, callback);
    seenRootPaths.add(normalizedRootPath);
    if (
      expectedRootPaths.every((expectedRootPath) =>
        seenRootPaths.has(expectedRootPath),
      )
    ) {
      ready.resolve(undefined);
    }
    return createMockWatcherSubscription();
  };
  vi.spyOn(parcelWatcher, "subscribe").mockImplementation(mockSubscribe);
  return {
    emitEvents: (rootPath, events) => {
      const callback = callbacksByRootPath.get(normalizeWatchPath(rootPath));
      if (!callback) {
        throw new Error(`Watcher has not been installed for ${rootPath}`);
      }
      callback(null, normalizeEventBatch(events));
    },
    ready: ready.promise,
    watchWorkspaceStatus: watchWorkspaceStatusImpl,
  };
}

afterEach(async () => {
  await settleAsyncWatchWork();
  vi.restoreAllMocks();
});

describe("watchWorkspaceStatus", () => {
  it("starts watching before git init and promotes the repository watch", async () => {
    const workspacePath = await fs.realpath(
      await makeTempDir("bb-workspace-plain-"),
    );
    const workspaceRootCallbacks: ParcelWatcherCallback[] = [];
    const workspaceRootOptions: ParcelWatcherSubscribeOptions[] = [];
    const ready = createDeferredPromise<void>();
    vi.spyOn(parcelWatcher, "subscribe").mockImplementation(
      async (...watchArgs: ParcelWatcherSubscribeArgs) => {
        const [rootPath, callback, options] = watchArgs;
        if (
          normalizeWatchPath(rootPath) === normalizeWatchPath(workspacePath)
        ) {
          workspaceRootCallbacks.push(callback);
          workspaceRootOptions.push(options);
          ready.resolve(undefined);
        }
        return createMockWatcherSubscription();
      },
    );
    const calls: WorkspaceStatusChangeEvent[] = [];
    const stopWatching = watchWorkspaceStatusImpl(workspacePath, {
      onChange: (event) => calls.push(event),
      onWatchError: ignoreWatchError,
    });

    try {
      await ready.promise;
      expect(workspaceRootOptions[0]?.ignore).not.toContain(".git");
      expect(workspaceRootOptions[0]?.ignore).toContain("*/**/.git/**");

      await runGit({ args: ["init", "-b", "main"], cwd: workspacePath });
      const canonicalWorkspacePath = await fs.realpath(workspacePath);
      workspaceRootCallbacks[0]?.(null, [
        {
          path: path.join(canonicalWorkspacePath, ".git"),
          type: "create",
        },
      ]);

      await waitForCallCount(() => calls.length, 1, WATCH_TEST_TIMEOUT_MS);
      await waitForCallCount(
        () => workspaceRootCallbacks.length,
        2,
        WATCH_TEST_TIMEOUT_MS,
      );
      expect(calls[0]).toEqual({
        changedPaths: [path.join(canonicalWorkspacePath, ".git")],
        changeKinds: [
          "workspace-content-changed",
          "workspace-git-repository-created",
        ],
      });
      expect(workspaceRootOptions[1]?.ignore).toContain(".git");
    } finally {
      await stopWatching();
    }
  });

  it("watches workspace status changes without duplicate callbacks for the same burst", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    const { emitWorkspaceRootEvents, ready, watchWorkspaceStatus } =
      await importWatchWorkspaceStatusWithManualWorkspaceEvents(repoPath);
    const calls: number[] = [];
    const onReady = vi.fn();
    const stopWatching = watchWorkspaceStatus(repoPath, {
      onChange: () => {
        calls.push(Date.now());
      },
      onReady,
      onWatchError: ignoreWatchError,
    });

    try {
      await ready;
      await vi.waitFor(() => {
        expect(onReady).toHaveBeenCalledTimes(1);
      });
      emitWorkspaceRootEvents([
        {
          path: path.join(repoPath, "README.md"),
          type: "update",
        },
        {
          path: path.join(repoPath, "README.md"),
          type: "update",
        },
      ]);
      await waitForCallCount(() => calls.length, 1, WATCH_TEST_TIMEOUT_MS);
      expect(calls).toHaveLength(1);
    } finally {
      await stopWatching();
    }
  });

  it("reports change callback failures and continues watching", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    const { emitWorkspaceRootEvents, ready, watchWorkspaceStatus } =
      await importWatchWorkspaceStatusWithManualWorkspaceEvents(repoPath);
    let callbackCount = 0;
    const watchErrors: string[] = [];
    const stopWatching = watchWorkspaceStatus(repoPath, {
      onChange: () => {
        callbackCount += 1;
        if (callbackCount === 1) {
          throw new Error("boom");
        }
      },
      onWatchError: (error) => {
        watchErrors.push(`${error.rootPath}:${error.message}`);
      },
    });

    try {
      await ready;
      emitWorkspaceRootEvents([
        {
          path: path.join(repoPath, "README.md"),
          type: "update",
        },
      ]);
      await waitForCallCount(() => callbackCount, 1, WATCH_TEST_TIMEOUT_MS);
      expect(callbackCount).toBe(1);
      expect(watchErrors).toHaveLength(1);
      expect(watchErrors[0]).toContain(repoPath);
      expect(watchErrors[0]).toContain("Folder status callback failed: boom");

      emitWorkspaceRootEvents([
        {
          path: path.join(repoPath, "README.md"),
          type: "update",
        },
      ]);
      await waitForCallCount(() => callbackCount, 2, WATCH_TEST_TIMEOUT_MS);
      expect(callbackCount).toBe(2);
      expect(watchErrors).toHaveLength(1);
    } finally {
      await stopWatching();
    }
  });

  it("rescans after dropped FSEvents errors and after watcher recovery", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    const {
      emitWorkspaceRootError,
      getWorkspaceRootSubscriptionCount,
      ready,
      watchWorkspaceStatus,
    } = await importWatchWorkspaceStatusWithManualWorkspaceEvents(repoPath);
    const calls: WorkspaceStatusChangeEvent[] = [];
    const watchErrors: string[] = [];
    const stopWatching = watchWorkspaceStatus(repoPath, {
      onChange: (event) => {
        calls.push(event);
      },
      onWatchError: (error) => {
        watchErrors.push(`${error.rootPath}:${error.message}`);
      },
    });

    try {
      await ready;
      await sleep(20);
      expect(getWorkspaceRootSubscriptionCount()).toBe(1);
      emitWorkspaceRootError(new Error(FSEVENTS_DROPPED_EVENTS_ERROR_MESSAGE));
      await waitForCallCount(() => calls.length, 1, WATCH_TEST_TIMEOUT_MS);

      expect(watchErrors).toHaveLength(0);
      const expectedChange: WorkspaceStatusChangeEvent = {
        changedPaths: [normalizeWatchPath(repoPath)],
        changeKinds: [
          "workspace-content-changed",
          "workspace-git-changed",
          "workspace-git-repository-created",
          "shared-git-refs-changed",
        ],
      };
      expect(calls[0]).toEqual(expectedChange);

      await waitForCallCount(
        getWorkspaceRootSubscriptionCount,
        2,
        WATCH_TEST_TIMEOUT_MS,
      );
      await waitForCallCount(() => calls.length, 2, WATCH_TEST_TIMEOUT_MS);
      expect(watchErrors).toHaveLength(0);
      expect(calls).toEqual([expectedChange, expectedChange]);
    } finally {
      await stopWatching();
    }
  });

  it.each([
    { message: EVENTS_DROPPED_MESSAGE, refreshes: 1 },
    { message: FSEVENTS_DROPPED_EVENTS_ERROR_MESSAGE, refreshes: 2 },
  ])(
    "rechecks late directories after $message",
    async ({ message, refreshes }) => {
      const repoPath = await initRepo(
        await fs.realpath(await makeTempDir("bb-workspace-repo-")),
      );
      const rules = path.join(repoPath, ".gitignore");
      await fs.writeFile(rules, "dist/\n");
      const {
        emitWorkspaceRootError,
        emitWorkspaceRootEvents,
        ready,
        watchWorkspaceStatus,
      } = await importWatchWorkspaceStatusWithManualWorkspaceEvents(repoPath);
      const changes: WorkspaceStatusChangeEvent[] = [];
      const stopWatching = watchWorkspaceStatus(repoPath, {
        onChange: (change) => {
          changes.push(change);
        },
        onWatchError: ignoreWatchError,
      });

      try {
        await ready;
        const dist = path.join(repoPath, "dist", "a.js");
        const out = path.join(repoPath, "out", "a.js");
        for (const file of [dist, out]) {
          await fs.mkdir(path.dirname(file));
          await fs.writeFile(file, "a\n");
        }
        emitWorkspaceRootEvents([
          { path: dist, type: "create" },
          { path: out, type: "create" },
        ]);
        await waitForCallCount(() => changes.length, 1, WATCH_TEST_TIMEOUT_MS);
        expect(changes[0]?.changedPaths).toEqual([out]);

        await fs.writeFile(rules, "out/\n");
        emitWorkspaceRootError(new Error(message));
        await waitForCallCount(
          () => changes.length,
          1 + refreshes,
          WATCH_TEST_TIMEOUT_MS,
        );

        await fs.appendFile(dist, "edit\n");
        await fs.appendFile(out, "edit\n");
        emitWorkspaceRootEvents([
          { path: dist, type: "update" },
          { path: out, type: "update" },
        ]);
        await waitForCallCount(
          () => changes.length,
          2 + refreshes,
          WATCH_TEST_TIMEOUT_MS,
        );
        expect(changes.at(-1)?.changedPaths).toEqual([dist]);
      } finally {
        await stopWatching();
      }
    },
  );

  it("does not retry workspace subscriptions after Parcel inotify poll interruptions", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    const {
      emitWorkspaceRootError,
      getWorkspaceRootSubscriptionCount,
      ready,
      watchWorkspaceStatus,
    } = await importWatchWorkspaceStatusWithManualWorkspaceEvents(repoPath);
    const watchErrors: string[] = [];
    const stopWatching = watchWorkspaceStatus(repoPath, {
      onChange: () => undefined,
      onWatchError: (error) => {
        watchErrors.push(`${error.rootPath}:${error.message}`);
      },
    });

    try {
      await ready;
      expect(getWorkspaceRootSubscriptionCount()).toBe(1);

      emitWorkspaceRootError(
        new Error("Unable to poll: Interrupted system call"),
      );

      await waitForCallCount(
        () => watchErrors.length,
        1,
        WATCH_TEST_TIMEOUT_MS,
      );
      await ensureCallCountStays(getWorkspaceRootSubscriptionCount, 1, 600);

      expect(watchErrors).toEqual([
        `${normalizeWatchPath(repoPath)}:Unable to poll: Interrupted system call`,
      ]);
    } finally {
      await stopWatching();
    }
  });

  it("does not emit callbacks when a clean workspace watch starts", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    const { ready, watchWorkspaceStatus } =
      await importWatchWorkspaceStatusWithManualWorkspaceEvents(repoPath);
    const calls: number[] = [];
    const stopWatching = watchWorkspaceStatus(repoPath, {
      onChange: () => {
        calls.push(Date.now());
      },
      onWatchError: ignoreWatchError,
    });

    try {
      await ready;
      await ensureCallCountStays(() => calls.length, 0);
    } finally {
      await stopWatching();
    }
  });

  it("uses Git ignored directories for workspace root subscription ignores", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    await fs.writeFile(
      path.join(repoPath, ".gitignore"),
      "node_modules/\n.turbo/\ncoverage/\n",
      "utf8",
    );
    await fs.mkdir(path.join(repoPath, "node_modules", "pkg"), {
      recursive: true,
    });
    await fs.mkdir(path.join(repoPath, ".turbo", "cache"), {
      recursive: true,
    });
    await fs.mkdir(path.join(repoPath, "coverage", "tmp"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(repoPath, "node_modules", "pkg", "tracked.txt"),
      "tracked\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(repoPath, ".turbo", "cache", "output.txt"),
      "ignored\n",
      "utf8",
    );
    await runGit({ args: ["add", ".gitignore"], cwd: repoPath });
    await runGit({
      args: ["add", "-f", "node_modules/pkg/tracked.txt"],
      cwd: repoPath,
    });
    await runGit({
      args: ["commit", "-m", "Add ignored directory fixtures"],
      cwd: repoPath,
    });

    const { getWorkspaceRootSubscribeOptions, ready, watchWorkspaceStatus } =
      await importWatchWorkspaceStatusWithManualWorkspaceEvents(repoPath);
    const stopWatching = watchWorkspaceStatus(repoPath, {
      onChange: () => undefined,
      onWatchError: ignoreWatchError,
    });

    try {
      await ready;
      expect(getWorkspaceRootSubscribeOptions()?.ignore).toEqual([
        ".git",
        "*/**/.git/**",
        "**/node_modules/**",
        "**/.cache/**",
        "**/__pycache__/**",
        ".turbo",
        "coverage",
      ]);
    } finally {
      await stopWatching();
    }
  });

  it("uses only the Git ignored directories inside a repository subfolder", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    await fs.writeFile(
      path.join(repoPath, ".gitignore"),
      "node_modules/\n",
      "utf8",
    );
    for (const folder of ["app", "other"]) {
      await fs.mkdir(path.join(repoPath, folder, "node_modules", "pkg"), {
        recursive: true,
      });
      await fs.writeFile(path.join(repoPath, folder, "a.ts"), "a\n", "utf8");
    }
    await runGit({ args: ["add", "."], cwd: repoPath });
    await runGit({ args: ["commit", "-m", "Add folders"], cwd: repoPath });
    const workspacePath = path.join(repoPath, "app");
    const subscribedOptions = new Map<
      string,
      ParcelWatcherSubscribeOptions | undefined
    >();
    vi.spyOn(parcelWatcher, "subscribe").mockImplementation(
      async (...watchArgs: ParcelWatcherSubscribeArgs) => {
        subscribedOptions.set(normalizeWatchPath(watchArgs[0]), watchArgs[2]);
        return createMockWatcherSubscription();
      },
    );
    const stopWatching = watchWorkspaceStatusImpl(workspacePath, {
      onChange: () => undefined,
      onWatchError: ignoreWatchError,
    });

    try {
      await vi.waitFor(
        () => {
          expect(subscribedOptions.has(workspacePath)).toBe(true);
        },
        { timeout: WATCH_TEST_TIMEOUT_MS },
      );
      expect(subscribedOptions.get(workspacePath)?.ignore).toEqual([
        "*/**/.git/**",
        "**/node_modules/**",
        "**/.cache/**",
        "**/__pycache__/**",
        "node_modules",
      ]);
    } finally {
      await stopWatching();
    }
  });

  it("finds nested repositories in a subfolder that the parent repository does not track", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    const workspacePath = path.join(repoPath, "umbrella");
    const childPath = path.join(workspacePath, "apps", "child");
    await fs.mkdir(path.join(childPath, "dist"), { recursive: true });
    await initRepo(childPath);
    await fs.writeFile(path.join(childPath, ".gitignore"), "dist/\n", "utf8");
    const subscribedOptions = new Map<
      string,
      ParcelWatcherSubscribeOptions | undefined
    >();
    vi.spyOn(parcelWatcher, "subscribe").mockImplementation(
      async (...watchArgs: ParcelWatcherSubscribeArgs) => {
        subscribedOptions.set(normalizeWatchPath(watchArgs[0]), watchArgs[2]);
        return createMockWatcherSubscription();
      },
    );
    const stopWatching = watchWorkspaceStatusImpl(workspacePath, {
      onChange: () => undefined,
      onWatchError: ignoreWatchError,
    });

    try {
      await vi.waitFor(
        () => {
          expect(subscribedOptions.has(workspacePath)).toBe(true);
        },
        { timeout: WATCH_TEST_TIMEOUT_MS },
      );
      expect(subscribedOptions.get(workspacePath)?.ignore).toContain(
        "apps/child/dist",
      );
    } finally {
      await stopWatching();
    }
  });

  it("keeps events in a subfolder that the parent repository ignores", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    await fs.writeFile(path.join(repoPath, ".gitignore"), "build/\n", "utf8");
    await runGit({ args: ["add", ".gitignore"], cwd: repoPath });
    await runGit({ args: ["commit", "-m", "Ignore build"], cwd: repoPath });
    const workspacePath = path.join(repoPath, "build", "site");
    const pagePath = path.join(workspacePath, "pages", "index.html");
    await fs.mkdir(path.dirname(pagePath), { recursive: true });
    const workspaceRootCallback =
      createDeferredPromise<ParcelWatcherCallback>();
    vi.spyOn(parcelWatcher, "subscribe").mockImplementation(
      async (...watchArgs: ParcelWatcherSubscribeArgs) => {
        if (
          normalizeWatchPath(watchArgs[0]) === normalizeWatchPath(workspacePath)
        ) {
          workspaceRootCallback.resolve(watchArgs[1]);
        }
        return createMockWatcherSubscription();
      },
    );
    const changes: WorkspaceStatusChangeEvent[] = [];
    const stopWatching = watchWorkspaceStatusImpl(workspacePath, {
      onChange: (change) => {
        changes.push(change);
      },
      onWatchError: ignoreWatchError,
    });

    try {
      const emitWorkspaceRootEvents = await workspaceRootCallback.promise;
      await fs.writeFile(pagePath, "x\n", "utf8");
      emitWorkspaceRootEvents(null, [{ path: pagePath, type: "create" }]);
      await waitForCallCount(() => changes.length, 1, WATCH_TEST_TIMEOUT_MS);
      expect(changes).toEqual([
        {
          changedPaths: [pagePath],
          changeKinds: ["workspace-content-changed"],
        },
      ]);
    } finally {
      await stopWatching();
    }
  });

  it("watches the parent repository when a subfolder has an empty .git directory", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    const workspacePath = path.join(repoPath, "app");
    await fs.mkdir(path.join(workspacePath, ".git"), { recursive: true });
    const subscribedRootPaths: string[] = [];
    vi.spyOn(parcelWatcher, "subscribe").mockImplementation(
      async (...watchArgs: ParcelWatcherSubscribeArgs) => {
        subscribedRootPaths.push(normalizeWatchPath(watchArgs[0]));
        return createMockWatcherSubscription();
      },
    );
    const stopWatching = watchWorkspaceStatusImpl(workspacePath, {
      onChange: () => undefined,
      onWatchError: ignoreWatchError,
    });

    try {
      await vi.waitFor(
        () => {
          expect(subscribedRootPaths).toContain(
            normalizeWatchPath(path.join(repoPath, ".git")),
          );
        },
        { timeout: WATCH_TEST_TIMEOUT_MS },
      );
      expect(subscribedRootPaths).not.toContain(
        normalizeWatchPath(path.join(workspacePath, ".git")),
      );
    } finally {
      await stopWatching();
    }
  });

  it("switches to a repository created inside a repository subfolder", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    const workspacePath = path.join(repoPath, "app");
    await fs.mkdir(workspacePath);
    const parentGitDirPath = normalizeWatchPath(path.join(repoPath, ".git"));
    const nestedGitDirPath = normalizeWatchPath(
      path.join(workspacePath, ".git"),
    );
    const workspaceRootCallbacks: ParcelWatcherCallback[] = [];
    const workspaceRootOptions: ParcelWatcherSubscribeOptions[] = [];
    const subscribedRootPaths: string[] = [];
    const unsubscribedRootPaths: string[] = [];
    vi.spyOn(parcelWatcher, "subscribe").mockImplementation(
      async (...watchArgs: ParcelWatcherSubscribeArgs) => {
        const [rootPath, callback, options] = watchArgs;
        const normalizedRootPath = normalizeWatchPath(rootPath);
        subscribedRootPaths.push(normalizedRootPath);
        if (normalizedRootPath === normalizeWatchPath(workspacePath)) {
          workspaceRootCallbacks.push(callback);
          workspaceRootOptions.push(options);
        }
        return {
          unsubscribe: async () => {
            unsubscribedRootPaths.push(normalizedRootPath);
          },
        };
      },
    );
    const calls: WorkspaceStatusChangeEvent[] = [];
    const stopWatching = watchWorkspaceStatusImpl(workspacePath, {
      onChange: (event) => calls.push(event),
      onWatchError: ignoreWatchError,
    });

    try {
      await vi.waitFor(
        () => {
          expect(workspaceRootCallbacks).toHaveLength(1);
          expect(subscribedRootPaths).toContain(parentGitDirPath);
        },
        { timeout: WATCH_TEST_TIMEOUT_MS },
      );
      expect(workspaceRootOptions[0]?.ignore).not.toContain(".git");

      await runGit({ args: ["init", "-b", "main"], cwd: workspacePath });
      workspaceRootCallbacks[0]?.(null, [
        { path: path.join(workspacePath, ".git"), type: "create" },
      ]);

      await vi.waitFor(
        () => {
          expect(workspaceRootCallbacks).toHaveLength(2);
          expect(subscribedRootPaths).toContain(nestedGitDirPath);
        },
        { timeout: WATCH_TEST_TIMEOUT_MS },
      );
      await waitForCallCount(() => calls.length, 1, WATCH_TEST_TIMEOUT_MS);
      expect(unsubscribedRootPaths).toContain(parentGitDirPath);
      expect(workspaceRootOptions[1]?.ignore).toContain(".git");
      expect(calls[0]?.changeKinds).toContain(
        "workspace-git-repository-created",
      );
    } finally {
      await stopWatching();
    }
  });

  it("drops events under Git ignored directories created after the watch started", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    await fs.writeFile(path.join(repoPath, ".gitignore"), "dist/\n", "utf8");
    await runGit({ args: ["add", ".gitignore"], cwd: repoPath });
    await runGit({ args: ["commit", "-m", "Ignore dist"], cwd: repoPath });
    const { emitWorkspaceRootEvents, ready, watchWorkspaceStatus } =
      await importWatchWorkspaceStatusWithManualWorkspaceEvents(repoPath);
    const changes: WorkspaceStatusChangeEvent[] = [];
    const stopWatching = watchWorkspaceStatus(repoPath, {
      onChange: (change) => {
        changes.push(change);
      },
      onWatchError: ignoreWatchError,
    });

    try {
      await ready;
      for (let write = 0; write < 10; write += 1) {
        const outputPath = path.join(repoPath, "dist", "chunks", "a.js");
        await fs.mkdir(path.dirname(outputPath), { recursive: true });
        await fs.writeFile(outputPath, `${write}\n`, "utf8");
        emitWorkspaceRootEvents([
          { path: path.join(repoPath, "dist"), type: "create" },
          { path: outputPath, type: "update" },
        ]);
        await sleep(100);
      }
      await fs.mkdir(path.join(repoPath, "src"));
      await fs.writeFile(path.join(repoPath, "src", "new.ts"), "x\n", "utf8");
      await fs.appendFile(path.join(repoPath, "README.md"), "edit\n", "utf8");
      emitWorkspaceRootEvents([
        { path: path.join(repoPath, "src", "new.ts"), type: "create" },
        { path: path.join(repoPath, "README.md"), type: "update" },
      ]);
      await vi.waitFor(
        () => {
          expect(changes.at(-1)?.changedPaths).toContain(
            path.join(repoPath, "README.md"),
          );
        },
        { timeout: WATCH_TEST_TIMEOUT_MS },
      );
      await ensureCallCountStays(() => changes.length, changes.length);
      expect(changes).toEqual([
        {
          changedPaths: [
            path.join(repoPath, "README.md"),
            path.join(repoPath, "src", "new.ts"),
          ],
          changeKinds: ["workspace-content-changed"],
        },
      ]);
    } finally {
      await stopWatching();
    }
  });

  it("classifies late directories with the ignore rules of their own nested repository", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    await fs.writeFile(path.join(repoPath, ".gitignore"), "dist/\n", "utf8");
    await runGit({ args: ["add", ".gitignore"], cwd: repoPath });
    await runGit({ args: ["commit", "-m", "Ignore dist"], cwd: repoPath });
    const childPath = path.join(repoPath, "vendor", "child");
    await fs.mkdir(childPath, { recursive: true });
    await initRepo(childPath);
    await fs.writeFile(path.join(childPath, ".gitignore"), "out/\n", "utf8");
    await runGit({ args: ["add", ".gitignore"], cwd: childPath });
    await runGit({ args: ["commit", "-m", "Ignore out"], cwd: childPath });
    const { emitWorkspaceRootEvents, ready, watchWorkspaceStatus } =
      await importWatchWorkspaceStatusWithManualWorkspaceEvents(repoPath);
    const changes: WorkspaceStatusChangeEvent[] = [];
    const stopWatching = watchWorkspaceStatus(repoPath, {
      onChange: (change) => {
        changes.push(change);
      },
      onWatchError: ignoreWatchError,
    });

    try {
      await ready;
      const childDistPath = path.join(childPath, "dist", "a.js");
      const childOutPath = path.join(childPath, "out", "a.js");
      for (const filePath of [childDistPath, childOutPath]) {
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        await fs.writeFile(filePath, "x\n", "utf8");
      }
      emitWorkspaceRootEvents([
        { path: childDistPath, type: "create" },
        { path: childOutPath, type: "create" },
      ]);
      await waitForCallCount(() => changes.length, 1, WATCH_TEST_TIMEOUT_MS);
      await ensureCallCountStays(() => changes.length, 1);
      expect(changes).toEqual([
        {
          changedPaths: [childDistPath],
          changeKinds: ["workspace-content-changed"],
        },
      ]);
    } finally {
      await stopWatching();
    }
  });

  it.each([
    {
      name: "a .gitignore edit stops ignoring it",
      ignoreFile: ".gitignore",
      changeRules: async (repoPath: string) => {
        await fs.writeFile(path.join(repoPath, ".gitignore"), "\n", "utf8");
        return { rootPath: repoPath, changedPath: ".gitignore" };
      },
    },
    {
      name: "an info/exclude edit stops ignoring it",
      ignoreFile: ".git/info/exclude",
      changeRules: async (repoPath: string) => {
        await fs.writeFile(
          path.join(repoPath, ".git", "info", "exclude"),
          "\n",
          "utf8",
        );
        return {
          rootPath: path.join(repoPath, ".git"),
          changedPath: "info/exclude",
        };
      },
    },
    {
      name: "a file inside it is force-added to the index",
      ignoreFile: ".gitignore",
      changeRules: async (repoPath: string) => {
        await runGit({
          args: ["add", "-f", "dist/chunks/a.js"],
          cwd: repoPath,
        });
        return { rootPath: path.join(repoPath, ".git"), changedPath: "index" };
      },
    },
  ])(
    "watches a late ignored directory again after $name",
    async ({ changeRules, ignoreFile }) => {
      const repoPath = await initRepo(
        await fs.realpath(await makeTempDir("bb-workspace-repo-")),
      );
      await fs.writeFile(path.join(repoPath, ignoreFile), "dist/\n", "utf8");
      if (ignoreFile === ".gitignore") {
        await runGit({ args: ["add", ".gitignore"], cwd: repoPath });
        await runGit({ args: ["commit", "-m", "Ignore dist"], cwd: repoPath });
      }
      const { emitEvents, ready, watchWorkspaceStatus } =
        await importWatchWorkspaceStatusWithManualRootEvents({
          expectedRootPaths: await resolveExpectedWatchRootPaths(repoPath),
          workspaceRootPath: repoPath,
        });
      const changes: WorkspaceStatusChangeEvent[] = [];
      const stopWatching = watchWorkspaceStatus(repoPath, {
        onChange: (change) => {
          changes.push(change);
        },
        onWatchError: ignoreWatchError,
      });

      try {
        await ready;
        const ignoredOutputPath = path.join(repoPath, "dist", "chunks", "a.js");
        await fs.mkdir(path.dirname(ignoredOutputPath), { recursive: true });
        await fs.writeFile(ignoredOutputPath, "a\n", "utf8");
        emitEvents(repoPath, [{ path: ignoredOutputPath, type: "create" }]);
        await ensureCallCountStays(() => changes.length, 0);

        const rulesChange = await changeRules(repoPath);
        emitEvents(rulesChange.rootPath, [
          {
            path: path.join(rulesChange.rootPath, rulesChange.changedPath),
            type: "update",
          },
        ]);
        await waitForCallCount(() => changes.length, 1, WATCH_TEST_TIMEOUT_MS);
        await fs.appendFile(ignoredOutputPath, "edit\n", "utf8");
        emitEvents(repoPath, [{ path: ignoredOutputPath, type: "update" }]);
        await waitForCallCount(() => changes.length, 2, WATCH_TEST_TIMEOUT_MS);
        expect(changes.at(-1)).toEqual({
          changedPaths: [ignoredOutputPath],
          changeKinds: ["workspace-content-changed"],
        });
      } finally {
        await stopWatching();
      }
    },
  );

  it("falls back to a live root watch when Git ignored directory discovery fails", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    await fs.rm(path.join(repoPath, ".git"), { force: true, recursive: true });
    await fs.writeFile(
      path.join(repoPath, ".git"),
      "gitdir: /missing\n",
      "utf8",
    );
    const subscribedRoots: string[] = [];
    const subscribedOptions: Array<ParcelWatcherSubscribeOptions | undefined> =
      [];
    const mockSubscribe = async (
      ...watchArgs: ParcelWatcherSubscribeArgs
    ): Promise<ParcelWatcherSubscribeResult> => {
      subscribedRoots.push(watchArgs[0]);
      subscribedOptions.push(watchArgs[2]);
      return createMockWatcherSubscription();
    };
    vi.spyOn(parcelWatcher, "subscribe").mockImplementation(mockSubscribe);
    const watchErrors: string[] = [];
    const stopWatching = watchWorkspaceStatusImpl(repoPath, {
      onChange: () => undefined,
      onWatchError: (error) => {
        watchErrors.push(`${error.rootPath}:${error.message}`);
      },
    });

    try {
      await waitForCallCount(
        () => watchErrors.length,
        1,
        WATCH_TEST_TIMEOUT_MS,
      );
      await waitForCallCount(
        () => subscribedRoots.length,
        1,
        WATCH_TEST_TIMEOUT_MS,
      );

      const ignoreDiscoveryErrors = watchErrors.filter((error) =>
        error.includes("Folder root ignore discovery failed:"),
      );
      expect(ignoreDiscoveryErrors).toHaveLength(1);
      expect(ignoreDiscoveryErrors[0]).toContain(normalizeWatchPath(repoPath));
      expect(subscribedRoots).toEqual([normalizeWatchPath(repoPath)]);
      expect(subscribedOptions[0]?.ignore).toEqual([
        ".git",
        "*/**/.git/**",
        "**/node_modules/**",
        "**/.cache/**",
        "**/__pycache__/**",
      ]);
    } finally {
      await stopWatching();
    }
  });

  it("keeps workspace root watching when git metadata watch resolution fails", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    await replaceDotGitWithSymlink(repoPath);
    const { emitWorkspaceRootEvents, ready, watchWorkspaceStatus } =
      await importWatchWorkspaceStatusWithManualWorkspaceEvents(repoPath);
    const calls: number[] = [];
    const stopWatching = watchWorkspaceStatus(repoPath, {
      onChange: () => {
        calls.push(Date.now());
      },
      onWatchError: ignoreWatchError,
    });

    try {
      await ready;
      emitWorkspaceRootEvents([
        {
          path: path.join(repoPath, "README.md"),
          type: "update",
        },
      ]);
      await waitForCallCount(() => calls.length, 1, WATCH_TEST_TIMEOUT_MS);
    } finally {
      await stopWatching();
    }
  });

  it("detects branch-ref updates through metadata watches", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    const gitDirPath = normalizeWatchPath(
      path.resolve(
        repoPath,
        trimOutput(
          (
            await runGit({
              args: ["rev-parse", "--git-dir"],
              cwd: repoPath,
            })
          ).stdout,
        ),
      ),
    );
    const { emitEvents, ready, watchWorkspaceStatus } =
      await importWatchWorkspaceStatusWithManualRootEvents({
        expectedRootPaths: await resolveExpectedWatchRootPaths(repoPath),
        workspaceRootPath: repoPath,
      });
    const calls: number[] = [];
    const stopWatching = watchWorkspaceStatus(repoPath, {
      onChange: () => {
        calls.push(Date.now());
      },
      onWatchError: ignoreWatchError,
    });

    try {
      await ready;
      await runGit({ args: ["checkout", "-b", "feature"], cwd: repoPath });
      emitEvents(gitDirPath, [
        {
          path: path.join(gitDirPath, "HEAD"),
          type: "update",
        },
      ]);
      await waitForCallCount(() => calls.length, 1, WATCH_TEST_TIMEOUT_MS);
      const branchOutput = await runGit({
        args: ["branch", "--show-current"],
        cwd: repoPath,
      });
      expect(branchOutput.stdout.trim()).toBe("feature");
    } finally {
      await stopWatching();
    }
  });

  it.each([
    {
      layout: "repository",
      createCheckout: async (repoPath: string) => repoPath,
    },
    { layout: "linked worktree", createCheckout: addDetachedWorktree },
  ])(
    "watches the Git index from a subfolder of a $layout",
    async ({ createCheckout }) => {
      const repoPath = await initRepo(
        await fs.realpath(await makeTempDir("bb-workspace-repo-")),
      );
      await fs.mkdir(path.join(repoPath, "app"));
      await fs.writeFile(path.join(repoPath, "app", "a.ts"), "a\n", "utf8");
      await runGit({ args: ["add", "app/a.ts"], cwd: repoPath });
      await runGit({ args: ["commit", "-m", "Add app"], cwd: repoPath });
      const workspacePath = path.join(await createCheckout(repoPath), "app");
      const gitDirPath = normalizeWatchPath(
        trimOutput(
          (
            await runGit({
              args: ["rev-parse", "--absolute-git-dir"],
              cwd: workspacePath,
            })
          ).stdout,
        ),
      );
      const { emitEvents, ready, watchWorkspaceStatus } =
        await importWatchWorkspaceStatusWithManualRootEvents({
          expectedRootPaths: await resolveExpectedWatchRootPaths(workspacePath),
          workspaceRootPath: workspacePath,
        });
      const changes: WorkspaceStatusChangeEvent[] = [];
      const stopWatching = watchWorkspaceStatus(workspacePath, {
        onChange: (change) => {
          changes.push(change);
        },
        onWatchError: ignoreWatchError,
      });

      try {
        await ready;
        emitEvents(gitDirPath, [
          { path: path.join(gitDirPath, "index"), type: "update" },
        ]);
        await waitForCallCount(() => changes.length, 1, WATCH_TEST_TIMEOUT_MS);
        expect(changes).toEqual([
          {
            changedPaths: [path.join(gitDirPath, "index")],
            changeKinds: ["workspace-git-changed"],
          },
        ]);
      } finally {
        await stopWatching();
      }
    },
  );

  it("retries workspace subscriptions when setup fails", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    const { emitWorkspaceRootEvents, ready, watchWorkspaceStatus } =
      await importWatchWorkspaceStatusWithTransientWorkspaceSubscriptionFailure(
        repoPath,
      );
    const calls: number[] = [];
    const stopWatching = watchWorkspaceStatus(repoPath, {
      onChange: () => {
        calls.push(Date.now());
      },
      onWatchError: ignoreWatchError,
    });

    try {
      await ready;
      const initialCallCount = calls.length;
      await fs.writeFile(
        path.join(repoPath, "README.md"),
        "retried edit\n",
        "utf8",
      );
      emitWorkspaceRootEvents([
        {
          path: path.join(repoPath, "README.md"),
          type: "update",
        },
      ]);
      await waitForCallCount(
        () => calls.length,
        initialCallCount + 1,
        WATCH_TEST_TIMEOUT_MS,
      );
    } finally {
      await stopWatching();
    }
  });

  it("reports persistent workspace watch startup failures once while retries continue", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    const {
      getWorkspaceSubscriptionAttemptCount,
      ready,
      watchWorkspaceStatus,
    } =
      await importWatchWorkspaceStatusWithPersistentWorkspaceSubscriptionFailure(
        repoPath,
      );
    const calls: number[] = [];
    const watchErrors: string[] = [];
    const stopWatching = watchWorkspaceStatus(repoPath, {
      onChange: () => {
        calls.push(Date.now());
      },
      onWatchError: (error) => {
        watchErrors.push(`${error.rootPath}:${error.message}`);
      },
    });

    try {
      await ready;
      await waitForCallCount(
        () => watchErrors.length,
        1,
        WATCH_TEST_TIMEOUT_MS,
      );
      await waitForCallCount(
        getWorkspaceSubscriptionAttemptCount,
        2,
        WATCH_TEST_TIMEOUT_MS,
      );
      expect(watchErrors).toHaveLength(1);
      expect(watchErrors[0]).toContain(repoPath);
      expect(watchErrors[0]).toContain("workspace subscription unavailable");
      expect(getWorkspaceSubscriptionAttemptCount()).toBeGreaterThan(1);
    } finally {
      await stopWatching();
    }
  });

  it("settles stop and cleans up a late workspace subscription", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    const rootPaths: string[] = [];
    const subscriptionDeferred =
      createDeferredPromise<ParcelWatcherSubscribeResult>();
    const unsubscribeDeferred = createDeferredPromise<void>();
    const unsubscribe = vi.fn<() => Promise<void>>(
      async () => unsubscribeDeferred.promise,
    );
    const mockSubscribe = async (
      ...watchArgs: ParcelWatcherSubscribeArgs
    ): Promise<ParcelWatcherSubscribeResult> => {
      if (isWorkspaceRootSubscription(watchArgs, repoPath)) {
        rootPaths.push(watchArgs[0]);
        return subscriptionDeferred.promise;
      }
      return createMockWatcherSubscription();
    };
    vi.spyOn(parcelWatcher, "subscribe").mockImplementation(mockSubscribe);
    const stopWatching = watchWorkspaceStatusImpl(repoPath, {
      onChange: () => undefined,
      onWatchError: ignoreWatchError,
    });

    await waitForCallCount(() => rootPaths.length, 1, WATCH_TEST_TIMEOUT_MS);
    let stopResolved = false;
    const stopPromise = stopWatching().then(() => {
      stopResolved = true;
    });
    await stopPromise;
    expect(stopResolved).toBe(true);

    subscriptionDeferred.resolve({ unsubscribe });
    await waitForCallCount(
      () => unsubscribe.mock.calls.length,
      1,
      WATCH_TEST_TIMEOUT_MS,
    );

    unsubscribeDeferred.resolve(undefined);

    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("ignores shared common-dir index updates for detached worktree environments", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    const worktreePath = await addDetachedWorktree(repoPath);
    const expectedRootPaths = await resolveExpectedWatchRootPaths(worktreePath);
    const commonDirPath = path.resolve(
      worktreePath,
      trimOutput(
        (
          await runGit({
            args: ["rev-parse", "--git-common-dir"],
            cwd: worktreePath,
          })
        ).stdout,
      ),
    );
    const { emitEvents, ready, watchWorkspaceStatus } =
      await importWatchWorkspaceStatusWithManualRootEvents({
        expectedRootPaths,
        workspaceRootPath: worktreePath,
      });
    const calls: number[] = [];
    const stopWatching = watchWorkspaceStatus(worktreePath, {
      onChange: () => {
        calls.push(Date.now());
      },
      onWatchError: ignoreWatchError,
    });

    try {
      await ready;
      emitEvents(commonDirPath, [
        {
          path: path.join(commonDirPath, "index"),
          type: "update",
        },
      ]);
      await ensureCallCountStays(() => calls.length, 0);
    } finally {
      await stopWatching();
    }
  });

  it("detects namespaced branch ref updates for detached worktree environments", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    const initialHead = (
      await runGit({ args: ["rev-parse", "HEAD"], cwd: repoPath })
    ).stdout.trim();
    await fs.writeFile(
      path.join(repoPath, "README.md"),
      "second commit\n",
      "utf8",
    );
    await runGit({ args: ["add", "README.md"], cwd: repoPath });
    await runGit({ args: ["commit", "-m", "Second commit"], cwd: repoPath });
    const nextHead = (
      await runGit({ args: ["rev-parse", "HEAD"], cwd: repoPath })
    ).stdout.trim();
    const worktreePath = await addDetachedWorktree(repoPath);
    const commonDirPath = path.resolve(
      worktreePath,
      trimOutput(
        (
          await runGit({
            args: ["rev-parse", "--git-common-dir"],
            cwd: worktreePath,
          })
        ).stdout,
      ),
    );
    const { emitEvents, ready, watchWorkspaceStatus } =
      await importWatchWorkspaceStatusWithManualRootEvents({
        expectedRootPaths: await resolveExpectedWatchRootPaths(worktreePath),
        workspaceRootPath: worktreePath,
      });
    const calls: number[] = [];
    const stopWatching = watchWorkspaceStatus(worktreePath, {
      onChange: () => {
        calls.push(Date.now());
      },
      onWatchError: ignoreWatchError,
    });

    try {
      await ready;
      await runGit({
        args: ["update-ref", "refs/heads/feature/foo", initialHead],
        cwd: repoPath,
      });
      emitEvents(commonDirPath, [
        {
          path: path.join(commonDirPath, "refs", "heads", "feature", "foo"),
          type: "update",
        },
      ]);
      await waitForCallCount(() => calls.length, 1, WATCH_TEST_TIMEOUT_MS);

      await runGit({
        args: ["update-ref", "refs/heads/feature/foo", nextHead],
        cwd: repoPath,
      });
      emitEvents(commonDirPath, [
        {
          path: path.join(commonDirPath, "refs", "heads", "feature", "foo"),
          type: "update",
        },
      ]);
      await waitForCallCount(() => calls.length, 2, WATCH_TEST_TIMEOUT_MS);
    } finally {
      await stopWatching();
    }
  });

  it("classifies direct checkout ref updates as shared git ref changes", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    const gitDirPath = normalizeWatchPath(
      path.resolve(
        repoPath,
        trimOutput(
          (
            await runGit({
              args: ["rev-parse", "--git-dir"],
              cwd: repoPath,
            })
          ).stdout,
        ),
      ),
    );
    const { emitEvents, ready, watchWorkspaceStatus } =
      await importWatchWorkspaceStatusWithManualRootEvents({
        expectedRootPaths: await resolveExpectedWatchRootPaths(repoPath),
        workspaceRootPath: repoPath,
      });
    const calls: Array<{ changeKinds: string[]; changedPaths: string[] }> = [];
    const stopWatching = watchWorkspaceStatus(repoPath, {
      onChange: (event) => {
        calls.push(event);
      },
      onWatchError: ignoreWatchError,
    });

    try {
      await ready;
      emitEvents(gitDirPath, [
        {
          path: path.join(gitDirPath, "refs/heads/feature"),
          type: "update",
        },
      ]);
      await waitForCallCount(() => calls.length, 1, WATCH_TEST_TIMEOUT_MS);
      expect(calls[0]?.changeKinds).toEqual(
        expect.arrayContaining([
          "shared-git-refs-changed",
          "workspace-git-changed",
        ]),
      );
    } finally {
      await stopWatching();
    }
  });

  it("stops emitting callbacks after watch teardown", async () => {
    const repoPath = await initRepo(
      await fs.realpath(await makeTempDir("bb-workspace-repo-")),
    );
    const { emitWorkspaceRootEvents, ready, watchWorkspaceStatus } =
      await importWatchWorkspaceStatusWithManualWorkspaceEvents(repoPath);
    const calls: number[] = [];
    const stopWatching = watchWorkspaceStatus(repoPath, {
      onChange: () => {
        calls.push(Date.now());
      },
      onWatchError: ignoreWatchError,
    });

    await ready;
    await stopWatching();
    await fs.writeFile(
      path.join(repoPath, "README.md"),
      "no callbacks\n",
      "utf8",
    );
    emitWorkspaceRootEvents([
      {
        path: path.join(repoPath, "README.md"),
        type: "update",
      },
    ]);
    await ensureCallCountStays(() => calls.length, 0);

    expect(calls).toHaveLength(0);
  });
});
