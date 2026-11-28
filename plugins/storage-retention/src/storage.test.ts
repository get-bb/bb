import { experimental_BbHttpError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  makeHostResponse,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { resolveDevInstanceConfig } from "../../../packages/config/src/runtime.js";
import hostEntry from "./host.js";
import plugin from "./server.js";
import { hostStorageContract } from "./host-contract.js";
import { storageRpc } from "./contract.js";
import {
  hostStorageListResponseSchema,
  hostStorageResponseSchema,
} from "./storage-types.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((dir) =>
      fs.rm(dir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      }),
    ),
  );
});
async function directory() {
  const dir = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "bb-storage-plugin-")),
  );
  directories.push(dir);
  return dir;
}

it("queues thread cleanup and bulk maintenance in order and continues after a failure", async () => {
  const threads = ["thr_one", "thr_two"].map((id) =>
    makeThreadResponse({ id, status: "idle", environmentId: "env_test" }),
  );
  const pending = new Map<
    string,
    { resolve: () => void; reject: () => void }
  >();
  let hold = true;
  const host = createFakePluginHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "homeDirectory") return "/missing-home";
      if (call.method === "capacity")
        return { totalBytes: 10000, freeBytes: 5000 };
      if (call.method === "measure")
        return {
          targets: [
            {
              outcome: "measured",
              path: "/storage",
              sizeBytes: 2000,
              children: threads.map((thread) => ({
                name: thread.id,
                sizeBytes: 1000,
                empty: false,
              })),
            },
          ],
          largeFiles: [],
        };
      if (call.method === "discard") {
        const { names } = hostStorageContract.discard.input.parse(call.input);
        const name = names[0]!;
        if (hold)
          await new Promise<void>((resolve, reject) =>
            pending.set(name, {
              resolve,
              reject: () => reject(new Error("host disconnected")),
            }),
          );
        return { removed: names };
      }
      throw new Error("Unexpected host method");
    },
    sdk: {
      projects: { list: async () => [] },
      hosts: {
        list: async () => [],
        get: async ({ hostId }) => ({
          ...makeHostResponse({ id: hostId, status: "connected" }),
          threadStorageRootPath: "/storage",
        }),
      },
      threads: {
        list: async () => threads,
        get: async ({ threadId }) =>
          makeThreadResponse({
            id: threadId,
            status: "idle",
            environmentId: "env_test",
          }),
        storageLocation: async ({ threadId }) => ({
          hostId: threadId === "thr_other" ? "host_other" : "host_test",
          storageRootPath: `/storage/${threadId}`,
        }),
      },
      environments: { list: async () => [] },
    },
  });
  try {
    plugin(host.bb);
    await host.harness.callRpc("scanHost", { hostId: "host_test" });
    await expect
      .poll(
        async () =>
          hostStorageResponseSchema.parse(
            await host.harness.callRpc("host", { hostId: "host_test" }),
          ).report?.threadsWithStorageCount,
      )
      .toBe(2);
    const first = host.harness.callRpc("clearThread", { threadId: "thr_one" });
    await expect.poll(() => pending.size).toBe(1);
    const other = host.harness.callRpc("clearThread", {
      threadId: "thr_other",
    });
    await expect.poll(() => pending.has("thr_other")).toBe(true);
    pending.get("thr_other")!.resolve();
    await other;
    const queued = { kind: "thread", threadId: "thr_two" };
    const second = storageRpc.startEntryCleanup.output.parse(
      await host.harness.callRpc("startEntryCleanup", queued),
    );
    await expect(
      host.harness.callRpc("startEntryCleanup", queued),
    ).resolves.toEqual(second);
    const entryCleanup = async () =>
      hostStorageListResponseSchema
        .parse(await host.harness.callRpc("hosts", null))
        .entryCleanups.find((cleanup) => cleanup.id === second.id);
    await expect(entryCleanup()).resolves.toEqual({
      id: second.id,
      target: queued,
      status: { state: "queued" },
    });
    const notices = host.harness.inspection.realtimeSignals.length;
    await host.harness.callRpc("startCleanup", {
      hostId: "host_test",
      kind: "orphans",
    });
    expect(
      hostStorageResponseSchema.parse(
        await host.harness.callRpc("host", { hostId: "host_test" }),
      ).maintenance,
    ).toEqual({ state: "queued", kind: "orphans" });
    expect(pending.has("thr_two")).toBe(false);
    pending.get("thr_one")!.resolve();
    await first;
    expect(
      hostStorageResponseSchema
        .parse(await host.harness.callRpc("host", { hostId: "host_test" }))
        .report?.largestThreads.map((thread) => thread.threadId),
    ).toEqual(["thr_two"]);
    await expect.poll(() => pending.has("thr_two")).toBe(true);
    pending.get("thr_two")!.reject();
    await expect
      .poll(async () => (await entryCleanup())?.status)
      .toEqual({ state: "failed", message: "host disconnected" });
    expect(
      host.harness.inspection.realtimeSignals
        .slice(notices)
        .filter((event) => event.channel === "changed").length,
    ).toBeGreaterThanOrEqual(2);
    await expect
      .poll(
        async () =>
          hostStorageResponseSchema.parse(
            await host.harness.callRpc("host", { hostId: "host_test" }),
          ).maintenance.state,
      )
      .toBe("completed");
    hold = false;
    await host.harness.callRpc("clearThread", { threadId: "thr_two" });
    expect(
      hostStorageResponseSchema.parse(
        await host.harness.callRpc("host", { hostId: "host_test" }),
      ).report?.threadsWithStorageCount,
    ).toBe(0);
    await host.harness.callRpc("scanHost", { hostId: "host_test" });
    await expect
      .poll(
        async () =>
          hostStorageResponseSchema.parse(
            await host.harness.callRpc("host", { hostId: "host_test" }),
          ).scan.state,
      )
      .toBe("idle");
  } finally {
    for (const work of pending.values()) work.resolve();
    await host.harness.dispose();
  }
});

it.each([
  "failure",
  "unarchive",
  "pin",
  "active",
  "rearchive",
  "orphans",
] as const)(
  "starts archived cleanup without waiting and handles %s between batches",
  async (change) => {
    const threads = Array.from({ length: 101 }, (_, i) =>
      makeThreadResponse({ id: `thr_${i}`, status: "idle", archivedAt: 1 }),
    );
    const gate: {
      pending: { resolve: () => void; reject: () => void } | null;
    } = { pending: null };
    let hold = true;
    const host = createFakePluginHost({
      pluginId: "storage-retention",
      experimental_hostEntry: true,
      experimental_callHostRpc: async (call) => {
        if (call.method === "homeDirectory") return "/missing-home";
        if (call.method === "capacity")
          return { totalBytes: 10000, freeBytes: 5000 };
        if (call.method === "measure")
          return {
            targets: [
              {
                outcome: "measured",
                path: "/storage",
                sizeBytes: 1010,
                children: threads.map((thread) => ({
                  name: thread.id,
                  sizeBytes: 10,
                  empty: false,
                })),
              },
            ],
            largeFiles: [],
          };
        if (call.method === "discard") {
          const { names } = hostStorageContract.discard.input.parse(call.input);
          if (hold)
            await new Promise<void>((resolve, reject) => {
              gate.pending = {
                resolve,
                reject: () => reject(new Error("host disconnected")),
              };
            });
          return { removed: names };
        }
        throw new Error("Unexpected host method");
      },
      sdk: {
        projects: { list: async () => [] },
        hosts: {
          get: async () => ({
            ...makeHostResponse({ id: "host_test", status: "connected" }),
            threadStorageRootPath: "/storage",
          }),
        },
        threads: { list: async () => (change === "orphans" ? [] : threads) },
        environments: { list: async () => [] },
      },
    });
    const status = async () =>
      hostStorageResponseSchema.parse(
        await host.harness.callRpc("host", { hostId: "host_test" }),
      );
    try {
      plugin(host.bb);
      await host.harness.callRpc("scanHost", { hostId: "host_test" });
      await expect
        .poll(async () =>
          change === "orphans"
            ? (await status()).report?.orphanCount
            : (await status()).report?.threadsWithStorageCount,
        )
        .toBe(101);
      if (change === "orphans") {
        const input = { hostId: "host_test", kind: "orphans" };
        await expect(
          host.harness.callRpc("startCleanup", input),
        ).resolves.toBeNull();
        await expect.poll(() => gate.pending !== null).toBe(true);
        expect((await status()).maintenance).toEqual({
          state: "running",
          kind: "orphans",
        });
        await expect(
          host.harness.callRpc("startCleanup", input),
        ).resolves.toBeNull();
        gate.pending!.reject();
        await expect
          .poll(async () => (await status()).maintenance)
          .toEqual({
            state: "failed",
            kind: "orphans",
            message: "host disconnected",
          });
        hold = false;
        const result = await host.harness.runCli([
          "cleanup",
          "--machine",
          "host_test",
          "--kind",
          "orphans",
          "--yes",
        ]);
        expect(result.exitCode).toBe(0);
        await expect
          .poll(async () => (await status()).maintenance.state)
          .toBe("completed");
        expect((await status()).report?.orphanCount).toBe(0);
        return;
      }
      await expect(
        host.harness.callRpc("startClearArchivedFiles", {
          hostId: "host_test",
        }),
      ).resolves.toBeNull();
      await expect.poll(() => gate.pending !== null).toBe(true);
      expect((await status()).archivedFileCleanup).toEqual({
        state: "running",
        clearedThreads: 0,
        clearedBytes: 0,
      });
      await expect(
        host.harness.callRpc("startClearArchivedFiles", {
          hostId: "host_test",
        }),
      ).resolves.toBeNull();
      if (change === "unarchive") threads[100]!.archivedAt = null;
      if (change === "pin") threads[100]!.pinnedAt = Date.now();
      if (change === "active") threads[100]!.status = "active";
      if (change === "rearchive") threads[100]!.archivedAt = Date.now();
      gate.pending!.resolve();
      gate.pending = null;
      if (change !== "failure") {
        await expect
          .poll(async () => (await status()).archivedFileCleanup)
          .toEqual({
            state: "completed",
            clearedThreads: 100,
            clearedBytes: 1000,
          });
        expect((await status()).report?.threadsWithStorageCount).toBe(1);
        return;
      }
      await expect.poll(() => gate.pending !== null).toBe(true);
      expect((await status()).archivedFileCleanup).toEqual({
        state: "running",
        clearedThreads: 100,
        clearedBytes: 1000,
      });
      gate.pending!.reject();
      await expect
        .poll(async () => (await status()).archivedFileCleanup)
        .toEqual({
          state: "failed",
          clearedThreads: 100,
          clearedBytes: 1000,
          message: "host disconnected",
        });
      expect((await status()).report?.archivedFiles.threadCount).toBe(1);
      hold = false;
      await host.harness.callRpc("startClearArchivedFiles", {
        hostId: "host_test",
      });
      await expect
        .poll(async () => (await status()).archivedFileCleanup)
        .toEqual({ state: "completed", clearedThreads: 1, clearedBytes: 10 });
      expect((await status()).report?.archivedFiles.threadCount).toBe(0);
    } finally {
      gate.pending?.resolve();
      await host.harness.dispose();
    }
  },
);

it.each([false, true])(
  "scans through the host entry, preserves live storage, cleans orphans and clears only stopped threads (detached: %s)",
  async (detached) => {
    const root = await directory();
    const fakeHome = await directory();
    if (!detached) {
      await fs.mkdir(path.join(fakeHome, ".bb-dev", "checkout-a"), {
        recursive: true,
      });
      await fs.writeFile(
        path.join(fakeHome, ".bb-dev", "checkout-a", "bb.db"),
        Buffer.alloc(32768),
      );
    }
    if (!detached)
      await fs.writeFile(
        path.join(fakeHome, ".bb-dev", "checkout-a", "bb-dev-instance.json"),
        JSON.stringify({
          repoRoot: path.join(fakeHome, "worktrees", "thr_live-1", "bb"),
        }),
      );
    const size = 11 * 1024 * 1024;
    await fs.mkdir(path.join(root, "thr_live"));
    await fs.writeFile(path.join(root, "thr_live", "data"), Buffer.alloc(size));
    await fs.writeFile(path.join(root, "thr_live", "small.txt"), "keep me");
    await fs.mkdir(path.join(root, ".bb-trash-orphan"));
    await fs.writeFile(
      path.join(root, ".bb-trash-orphan", "data"),
      Buffer.alloc(32768),
    );
    const worker = experimental_createHostEntryHarness(hostEntry);
    let active = true;
    const host = createFakePluginHost({
      pluginId: "storage-retention",
      experimental_hostEntry: true,
      experimental_callHostRpc: async (call) => {
        if (call.method === "homeDirectory") return fakeHome;
        if (call.method === "inspectDeveloperEntries")
          return worker.experimental_call(
            "inspectDeveloperEntries",
            hostStorageContract.inspectDeveloperEntries.input.parse(call.input),
          );
        if (call.method === "measure")
          return worker.experimental_call(
            "measure",
            hostStorageContract.measure.input.parse(call.input),
          );
        if (call.method === "capacity")
          return worker.experimental_call(
            "capacity",
            hostStorageContract.capacity.input.parse(call.input),
          );
        if (call.method === "discardLargeFiles")
          return worker.experimental_call(
            "discardLargeFiles",
            hostStorageContract.discardLargeFiles.input.parse(call.input),
          );
        if (call.method === "discard")
          return worker.experimental_call(
            "discard",
            hostStorageContract.discard.input.parse(call.input),
          );
        throw new Error("Unexpected host method");
      },
      sdk: {
        projects: { list: async () => [] },
        hosts: {
          get: async () => ({
            ...makeHostResponse({ id: "host_test", status: "connected" }),
            threadStorageRootPath: root,
          }),
        },
        environments: { list: async () => [] },
        threads: {
          list: async () => [
            makeThreadResponse({
              id: "thr_live",
              status: active ? "active" : "idle",
              archivedAt: 1,
              visibility: "hidden",
            }),
          ],
          get: async () =>
            makeThreadResponse({
              id: "thr_live",
              status: active ? "active" : "idle",
              environmentId: detached ? null : "env_test",
            }),
          storageLocation: async () => {
            if (detached) throw new Error("Thread environment is unavailable");
            return {
              hostId: "host_test",
              storageRootPath: path.join(root, "thr_live"),
            };
          },
        },
      },
    });
    try {
      plugin(host.bb);
      expect(
        await host.harness.callRpc("host", { hostId: "host_test" }),
      ).toEqual({
        report: null,
        scan: { state: "idle" },
        largeFileCleanup: { state: "idle" },
        archivedFileCleanup: { state: "idle" },
        maintenance: { state: "idle" },
        maintenanceJobs: [],
        externalWorktreeRemovals: [],
      });
      await expect(
        host.harness.callRpc("clearThread", { threadId: "thr_live" }),
      ).rejects.toThrow("Stop the thread");
      if (detached) {
        active = false;
        await expect(
          host.harness.callRpc("clearThread", { threadId: "thr_live" }),
        ).rejects.toThrow("Scan the machine");
        expect((await fs.stat(path.join(root, "thr_live", "data"))).size).toBe(
          size,
        );
        active = true;
      }
      await host.harness.callRpc("scanHost", { hostId: "host_test" });
      await expect
        .poll(
          async () =>
            hostStorageResponseSchema.parse(
              await host.harness.callRpc("host", { hostId: "host_test" }),
            ).scan.state,
        )
        .toBe("idle");
      const scanned = hostStorageResponseSchema.parse(
        await host.harness.callRpc("host", { hostId: "host_test" }),
      );
      expect(scanned.report).toMatchObject({
        threadsWithStorageCount: 1,
        orphanCount: 1,
        hiddenThreads: { activeCount: 0, archivedCount: 1 },
        largestThreads: [{ threadId: "thr_live", hidden: true }],
      });
      if (detached) expect(scanned.report!.developerStorage).toBeNull();
      else {
        expect(path.normalize(scanned.report!.developerStorage!.path)).toBe(
          path.join(fakeHome, ".bb-dev"),
        );
        expect(scanned.report!.developerStorage).toMatchObject({
          entries: [
            {
              name: "checkout-a",
              sourcePath: path.join(fakeHome, "worktrees", "thr_live-1", "bb"),
              sourcePathState: "missing",
              threads: [{ threadId: "thr_live", archived: true }],
            },
          ],
        });
        expect(
          scanned.report!.developerStorage!.sizeBytes,
        ).toBeGreaterThanOrEqual(32768);
        expect(
          scanned.report!.developerStorage!.entries[0]!.sizeBytes,
        ).toBeGreaterThanOrEqual(32768);
      }
      expect(scanned.report!.orphanBytes).toBeGreaterThanOrEqual(32768);
      expect(scanned.report!.disk!.totalBytes).toBeGreaterThan(
        scanned.report!.disk!.freeBytes,
      );
      await host.harness.callRpc("removeOrphans", { hostId: "host_test" });
      await expect
        .poll(async () =>
          fs.stat(path.join(root, ".bb-trash-orphan")).catch(() => null),
        )
        .toBeNull();
      expect((await fs.stat(path.join(root, "thr_live", "data"))).size).toBe(
        size,
      );
      active = false;
      await host.harness.callRpc("clearThread", { threadId: "thr_live" });
      expect(await fs.readdir(path.join(root, "thr_live"))).toEqual([]);
      expect(
        hostStorageResponseSchema.parse(
          await host.harness.callRpc("host", { hostId: "host_test" }),
        ).report,
      ).toMatchObject({
        orphanCount: 0,
        threadsWithStorageCount: 0,
        archivedLargeFiles: { threadCount: 0, fileCount: 0, bytes: 0 },
      });
      await expect
        .poll(() => worker.experimental_getRetainedWorkerLeaseCount())
        .toBe(0);
    } finally {
      await host.harness.dispose();
      await worker.experimental_dispose();
    }
  },
);

it("reads only the threads a report needs: non-empty storage entries by id and threads in retired worktrees", async () => {
  type Environment = Awaited<
    ReturnType<BbPluginApi["sdk"]["environments"]["list"]>
  >[number];
  const root = await directory();
  const worktrees = await directory();
  await fs.mkdir(path.join(root, "thr_kept"));
  await fs.writeFile(path.join(root, "thr_kept", "notes.md"), "kept");
  for (const name of ["thr_cleared", "thr_ghost"])
    await fs.mkdir(path.join(root, name));
  for (const name of ["busy", "free"])
    await fs.mkdir(path.join(worktrees, name));
  const retired = (id: string, name: string): Environment => ({
    id,
    name: null,
    projectId: "proj_work",
    hostId: "host_test",
    path: path.join(worktrees, name),
    additionalPaths: [],
    isGitRepo: true,
    isWorktree: true,
    branchName: name,
    baseBranch: "main",
    defaultBranch: "main",
    mergeBaseBranch: "main",
    status: "ready",
    environmentProviderId: "bb--environment-git-worktree",
    environmentProviderSelection: null,
    environmentProviderInstanceKey: null,
    lifecycle: { phase: "retiring", retireAt: 1, teardown: null },
    hostLifecycle: "active",
    managed: true,
    heldBy: null,
    statusMessage: null,
    workspaceProvisionType: "managed-worktree",
    createdAt: 0,
    updatedAt: 0,
  });
  const threads = [
    makeThreadResponse({ id: "thr_kept" }),
    makeThreadResponse({ id: "thr_cleared", archivedAt: 1 }),
    makeThreadResponse({ id: "thr_busy", environmentId: "env_busy" }),
    makeThreadResponse({
      id: "thr_done",
      environmentId: "env_free",
      archivedAt: 1,
    }),
  ];
  const requestedThreadIds = new Set<string>();
  const worker = experimental_createHostEntryHarness(hostEntry);
  const host = createFakePluginHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "homeDirectory") return "/missing-home";
      if (call.method === "measure")
        return worker.experimental_call(
          "measure",
          hostStorageContract.measure.input.parse(call.input),
        );
      if (call.method === "capacity")
        return worker.experimental_call(
          "capacity",
          hostStorageContract.capacity.input.parse(call.input),
        );
      if (call.method === "listGitWorktrees")
        return { repositories: [], failures: [] };
      throw new Error("Unexpected host method");
    },
    sdk: {
      projects: { list: async () => [] },
      hosts: {
        list: async () => [
          makeHostResponse({ id: "host_test", status: "connected" }),
        ],
        get: async () => ({
          ...makeHostResponse({ id: "host_test", status: "connected" }),
          threadStorageRootPath: root,
        }),
      },
      environments: {
        list: async () => [
          retired("env_busy", "busy"),
          retired("env_free", "free"),
        ],
      },
      threads: {
        list: async (input) => {
          if (
            input?.threadIds === undefined &&
            input?.environmentId === undefined
          )
            throw new Error("Unfiltered thread listing");
          for (const threadId of input.threadIds ?? [])
            requestedThreadIds.add(threadId);
          return threads.filter(
            (thread) =>
              (input.threadIds === undefined ||
                input.threadIds.includes(thread.id)) &&
              (input.environmentId === undefined ||
                thread.environmentId === input.environmentId),
          );
        },
      },
    },
  });
  try {
    plugin(host.bb);
    await host.harness.callRpc("scanAll", null);
    await expect
      .poll(async () => {
        const report = hostStorageListResponseSchema.parse(
          await host.harness.callRpc("hosts", null),
        ).hosts[0]?.report;
        return (
          report && {
            threadsWithStorageCount: report.threadsWithStorageCount,
            archivedThreadCount: report.archivedThreadCount,
            orphanCount: report.orphanCount,
            leftoverWorktrees: report.leftoverWorktrees.map(
              (worktree) => worktree.environmentId,
            ),
          }
        );
      })
      .toEqual({
        threadsWithStorageCount: 1,
        archivedThreadCount: 0,
        orphanCount: 0,
        leftoverWorktrees: ["env_free"],
      });
    expect([...requestedThreadIds]).toEqual(["thr_kept"]);
  } finally {
    await host.harness.dispose();
    await worker.experimental_dispose();
  }
});

it("rescans only the machine that reconnected when development cleanup is on", async () => {
  const fakeHome = await directory();
  const machineIds = ["host_a", "host_b", "host_c"];
  const scannedHostIds: string[] = [];
  const subscriptions = new Set<
    Parameters<BbPluginApi["sdk"]["subscribe"]>[0]
  >();
  const options = {
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call: {
      hostId: string;
      method: string;
    }) => {
      if (call.method === "homeDirectory") return fakeHome;
      if (call.method === "capacity") {
        scannedHostIds.push(call.hostId);
        return { totalBytes: 10000, freeBytes: 5000 };
      }
      if (call.method === "measure") return [];
      if (call.method === "inspectDeveloperEntries") return [];
      throw new Error("Unexpected host method");
    },
    sdk: {
      subscribe: (
        subscription: Parameters<BbPluginApi["sdk"]["subscribe"]>[0],
      ) => {
        subscriptions.add(subscription);
        return () => subscriptions.delete(subscription);
      },
      projects: { list: async () => [] },
      environments: { list: async () => [] },
      threads: { list: async () => [] },
      hosts: {
        list: async () =>
          machineIds.map((id) => makeHostResponse({ id, status: "connected" })),
        get: async ({ hostId }: { hostId: string }) => ({
          ...makeHostResponse({ id: hostId, status: "connected" }),
          threadStorageRootPath: path.join(fakeHome, "storage"),
        }),
      },
    },
  } satisfies Parameters<typeof createFakePluginHost>[0];
  let host = createFakePluginHost(options);
  try {
    plugin(host.bb);
    const saved = await host.harness.behavior.runCli([
      "retention",
      "--delete-dev-data-on-checkout-removal",
      "true",
      "--save",
      "--yes",
    ]);
    expect(saved.exitCode).toBe(0);
    host = await host.harness.lifecycle.reload(plugin);
    host.harness.behavior.runService("development-storage-recovery");
    await expect.poll(() => [...scannedHostIds].sort()).toEqual(machineIds);
    scannedHostIds.length = 0;

    for (const subscription of subscriptions)
      if (subscription.event === "host:changed")
        subscription.callback({
          type: "changed",
          entity: "host",
          id: "host_b",
          changes: ["host-connected"],
        });

    await expect.poll(() => scannedHostIds).toEqual(["host_b"]);
  } finally {
    await host.harness.dispose();
  }
});

it("deletes only large files from archived threads on scanned online machines, keeping small files, pinned and live threads", async () => {
  const root = await directory();
  const large = 11 * 1024 * 1024;
  for (const [name, file, size] of [
    ["thr_live", "dump.db", large],
    ["thr_small", "report.md", 16384],
    ["thr_old", "dump.db", large],
    ["thr_old", "report.md", 16384],
    ["thr_pinned", "dump.db", large],
    ["thr_running", "dump.db", large],
  ] as const) {
    await fs.mkdir(path.join(root, name), { recursive: true });
    await fs.writeFile(path.join(root, name, file), Buffer.alloc(size, 1));
  }
  let pendingCleanup: {
    resolve: () => void;
    reject: (error: Error) => void;
  } | null = null;
  const worker = experimental_createHostEntryHarness(hostEntry);
  const threads = [
    makeThreadResponse({ id: "thr_live", status: "idle" }),
    makeThreadResponse({ id: "thr_small", status: "idle", archivedAt: 1 }),
    makeThreadResponse({ id: "thr_old", status: "idle", archivedAt: 1 }),
    makeThreadResponse({
      id: "thr_pinned",
      status: "idle",
      archivedAt: 1,
      pinnedAt: 1,
    }),
    makeThreadResponse({ id: "thr_running", status: "active", archivedAt: 1 }),
  ];
  const host = createFakePluginHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "homeDirectory") return "/missing-home";
      if (call.method === "measure")
        return worker.experimental_call(
          "measure",
          hostStorageContract.measure.input.parse(call.input),
        );
      if (call.method === "capacity")
        return worker.experimental_call(
          "capacity",
          hostStorageContract.capacity.input.parse(call.input),
        );
      if (call.method === "discardLargeFiles") {
        await new Promise<void>((resolve, reject) => {
          pendingCleanup = { resolve, reject };
        });
        return worker.experimental_call(
          "discardLargeFiles",
          hostStorageContract.discardLargeFiles.input.parse(call.input),
        );
      }
      if (call.method === "discard")
        return worker.experimental_call(
          "discard",
          hostStorageContract.discard.input.parse(call.input),
        );
      throw new Error("Unexpected host method");
    },
    sdk: {
      projects: { list: async () => [] },
      hosts: {
        list: async () => [
          makeHostResponse({ id: "host_test", status: "connected" }),
        ],
        get: async () => ({
          ...makeHostResponse({ id: "host_test", status: "connected" }),
          threadStorageRootPath: root,
        }),
      },
      environments: { list: async () => [] },
      threads: { list: async () => threads },
    },
  });
  try {
    plugin(host.bb);
    await expect(
      host.harness.callRpc("clearArchivedFiles", { hostId: "host_test" }),
    ).rejects.toThrow("Scan the machine");
    await host.harness.callRpc("scanAll", null);
    await expect
      .poll(
        async () =>
          hostStorageResponseSchema.parse(
            await host.harness.callRpc("host", { hostId: "host_test" }),
          ).report?.archivedLargeFiles,
      )
      .toEqual({ threadCount: 1, fileCount: 1, bytes: large });
    await expect(
      host.harness.callRpc("startClearLargeFiles", { hostId: null }),
    ).resolves.toBeNull();
    await expect.poll(() => pendingCleanup).not.toBeNull();
    expect(
      hostStorageResponseSchema.parse(
        await host.harness.callRpc("host", { hostId: "host_test" }),
      ).largeFileCleanup.state,
    ).toBe("running");
    await expect(
      host.harness.callRpc("startClearLargeFiles", { hostId: "host_test" }),
    ).resolves.toBeNull();
    pendingCleanup!.reject(new Error("host disconnected"));
    await expect
      .poll(
        async () =>
          hostStorageResponseSchema.parse(
            await host.harness.callRpc("host", { hostId: "host_test" }),
          ).largeFileCleanup,
      )
      .toEqual({ state: "failed", message: "host disconnected" });
    pendingCleanup = null;
    await host.harness.callRpc("startClearLargeFiles", { hostId: "host_test" });
    await expect.poll(() => pendingCleanup).not.toBeNull();
    pendingCleanup!.resolve();
    await expect
      .poll(
        async () =>
          hostStorageResponseSchema.parse(
            await host.harness.callRpc("host", { hostId: "host_test" }),
          ).largeFileCleanup,
      )
      .toEqual({ state: "completed", clearedFiles: 1, clearedBytes: large });
    pendingCleanup = null;
    await host.harness.callRpc("startClearLargeFiles", { hostId: null });
    expect(pendingCleanup).toBeNull();
    expect(
      hostStorageResponseSchema.parse(
        await host.harness.callRpc("host", { hostId: "host_test" }),
      ).largeFileCleanup,
    ).toEqual({ state: "completed", clearedFiles: 1, clearedBytes: large });
    expect(
      await host.harness.callRpc("clearLargeFiles", { hostId: null }),
    ).toEqual({ clearedFiles: 0, clearedBytes: 0 });
    expect(await fs.readdir(path.join(root, "thr_old"))).toEqual(["report.md"]);
    expect(await fs.readdir(path.join(root, "thr_pinned"))).toEqual([
      "dump.db",
    ]);
    expect(await fs.readdir(path.join(root, "thr_small"))).toEqual([
      "report.md",
    ]);
    expect(await fs.readdir(path.join(root, "thr_live"))).toEqual(["dump.db"]);
    expect(
      hostStorageResponseSchema.parse(
        await host.harness.callRpc("host", { hostId: "host_test" }),
      ).report,
    ).toMatchObject({
      threadsWithStorageCount: 5,
      archivedThreadCount: 4,
      archivedLargeFiles: { threadCount: 0, fileCount: 0, bytes: 0 },
    });
    expect(
      await host.harness.callRpc("clearArchivedFiles", { hostId: "host_test" }),
    ).toMatchObject({ clearedThreads: 2 });
    await expect
      .poll(async () => fs.stat(path.join(root, "thr_old")).catch(() => null))
      .toBeNull();
    await expect
      .poll(async () => fs.stat(path.join(root, "thr_small")).catch(() => null))
      .toBeNull();
    for (const name of ["thr_live", "thr_pinned", "thr_running"]) {
      expect((await fs.stat(path.join(root, name, "dump.db"))).size).toBe(
        large,
      );
    }
    expect(
      hostStorageResponseSchema.parse(
        await host.harness.callRpc("host", { hostId: "host_test" }),
      ).report,
    ).toMatchObject({
      threadsWithStorageCount: 3,
      archivedFiles: { threadCount: 0, bytes: 0 },
      archivedLargeFiles: { threadCount: 0, fileCount: 0, bytes: 0 },
    });
    await expect
      .poll(() => worker.experimental_getRetainedWorkerLeaseCount())
      .toBe(0);
  } finally {
    await host.harness.dispose();
    await worker.experimental_dispose();
  }
});

it.runIf(process.platform !== "win32")(
  "clears large files with newlines and tabs without deleting truncated paths or symlink targets",
  async () => {
    const root = await directory();
    const outside = await directory();
    const target = path.join(root, "thr_test");
    const size = 32768;
    const names = ["large\n20480\tvictim", "tab\tfile"];
    await fs.mkdir(target);
    await fs.writeFile(path.join(target, "large"), "keep");
    await fs.writeFile(path.join(outside, "data"), Buffer.alloc(size, 1));
    await fs.symlink(outside, path.join(target, "directory-link"));
    await fs.symlink(
      path.join(outside, "data"),
      path.join(target, "file-link"),
    );
    for (const name of names)
      await fs.writeFile(path.join(target, name), Buffer.alloc(size, 1));
    const worker = experimental_createHostEntryHarness(hostEntry);
    try {
      const result = await worker.experimental_call("discardLargeFiles", {
        rootPath: root,
        names: ["thr_test"],
        minBytes: 16384,
      });
      expect(await fs.readFile(path.join(target, "large"), "utf8")).toBe(
        "keep",
      );
      expect((await fs.stat(path.join(outside, "data"))).size).toBe(size);
      expect(
        (await fs.lstat(path.join(target, "file-link"))).isSymbolicLink(),
      ).toBe(true);
      expect(await fs.readdir(target)).toEqual([
        "directory-link",
        "file-link",
        "large",
      ]);
      expect(result).toEqual({
        removed: [
          {
            name: "thr_test",
            sizeBytes: size * names.length,
            count: names.length,
          },
        ],
      });
    } finally {
      await worker.experimental_dispose();
    }
  },
);

it.skipIf(process.platform === "win32")(
  "stops processes working inside thread storage before discarding it and leaves neighbors running",
  async () => {
    const root = await directory();
    await fs.mkdir(path.join(root, "thr_busy", "checkout"), {
      recursive: true,
    });
    await fs.mkdir(path.join(root, "thr_neighbor"));
    const run = (cwd: string) => {
      const child = spawn(
        process.execPath,
        ["-e", "setInterval(() => {}, 1000)"],
        { cwd, stdio: "ignore" },
      );
      return {
        child,
        exited: new Promise<void>((resolve) =>
          child.once("exit", () => resolve()),
        ),
      };
    };
    const busy = run(path.join(root, "thr_busy", "checkout"));
    const neighbor = run(path.join(root, "thr_neighbor"));
    const worker = experimental_createHostEntryHarness(hostEntry);
    try {
      await once(busy.child, "spawn");
      expect(
        await worker.experimental_call("discard", {
          rootPath: root,
          names: ["thr_busy"],
          recreate: true,
        }),
      ).toEqual({ removed: ["thr_busy"] });
      await busy.exited;
      expect(neighbor.child.exitCode).toBeNull();
      expect(await fs.readdir(path.join(root, "thr_busy"))).toEqual([]);
    } finally {
      busy.child.kill("SIGKILL");
      neighbor.child.kill("SIGKILL");
      await worker.experimental_dispose();
    }
  },
);

it("rejects traversal and symlinks without deleting their targets", async () => {
  const root = await directory();
  const outside = await directory();
  await fs.writeFile(path.join(outside, "keep"), "keep");
  await fs.symlink(outside, path.join(root, "thr_link"));
  const worker = experimental_createHostEntryHarness(hostEntry);
  try {
    await expect(
      worker.experimental_call("discard", {
        rootPath: root,
        names: ["../escape"],
        recreate: false,
      }),
    ).rejects.toThrow("Invalid storage entry");
    await expect(
      worker.experimental_call("discard", {
        rootPath: root,
        names: ["thr_link"],
        recreate: false,
      }),
    ).rejects.toThrow("symbolic link");
    expect(await fs.readFile(path.join(outside, "keep"), "utf8")).toBe("keep");
    expect(
      await worker.experimental_call("discard", {
        rootPath: root,
        names: ["thr_gone"],
        recreate: false,
      }),
    ).toEqual({ removed: [] });
  } finally {
    await worker.experimental_dispose();
  }
});

it("keeps cleanup available during a scan and leaves cleared storage out of its result", async () => {
  const threads = [
    makeThreadResponse({ id: "thr_old", status: "idle", archivedAt: 1 }),
    makeThreadResponse({ id: "thr_live", status: "idle" }),
  ];
  let gate: Promise<void> | null = null;
  let release = () => {};
  const host = createFakePluginHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "homeDirectory") return "/missing-home";
      if (call.method === "capacity")
        return { totalBytes: 10000, freeBytes: 5000 };
      if (call.method === "measure") {
        await gate;
        return {
          targets: [
            {
              outcome: "measured",
              path: "/storage",
              sizeBytes: 2000,
              children: threads.map((thread) => ({
                name: thread.id,
                sizeBytes: 1000,
                empty: false,
              })),
            },
          ],
          largeFiles: [{ path: "/storage/thr_old/dump.db", sizeBytes: 600 }],
        };
      }
      if (call.method === "discardLargeFiles")
        return { removed: [{ name: "thr_old", sizeBytes: 600, count: 1 }] };
      if (call.method === "discard")
        return {
          removed: hostStorageContract.discard.input.parse(call.input).names,
        };
      throw new Error("Unexpected host method");
    },
    sdk: {
      projects: { list: async () => [] },
      hosts: {
        get: async () => ({
          ...makeHostResponse({ id: "host_test", status: "connected" }),
          threadStorageRootPath: "/storage",
        }),
      },
      threads: {
        list: async () => threads,
        get: async ({ threadId }) =>
          threads.find((thread) => thread.id === threadId)!,
        storageLocation: async () => ({
          hostId: "host_test",
          storageRootPath: "/storage/thr_live",
        }),
      },
      environments: { list: async () => [] },
    },
  });
  const status = async () =>
    hostStorageResponseSchema.parse(
      await host.harness.callRpc("host", { hostId: "host_test" }),
    );
  try {
    plugin(host.bb);
    await host.harness.callRpc("scanHost", { hostId: "host_test" });
    await expect
      .poll(async () => (await status()).report?.threadsWithStorageCount)
      .toBe(2);
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await host.harness.callRpc("scanHost", { hostId: "host_test" });
    expect((await status()).scan.state).toBe("scanning");
    await host.harness.callRpc("startClearLargeFiles", {
      hostId: "host_test",
    });
    await expect
      .poll(async () => (await status()).largeFileCleanup)
      .toEqual({ state: "completed", clearedFiles: 1, clearedBytes: 600 });
    await host.harness.callRpc("clearThread", { threadId: "thr_live" });
    expect((await status()).scan.state).toBe("scanning");
    release();
    await expect.poll(async () => (await status()).scan.state).toBe("idle");
    expect((await status()).report).toMatchObject({
      threadsWithStorageCount: 1,
      archivedLargeFiles: { threadCount: 0, fileCount: 0, bytes: 0 },
      largestThreads: [{ threadId: "thr_old", sizeBytes: 400 }],
    });
  } finally {
    release();
    await host.harness.dispose();
  }
});

it("fails a scan visibly so it can be retried", async () => {
  let root: string | null = null;
  let fail = true;
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const host = createFakePluginHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "homeDirectory") return "/missing-home";
      await blocked;
      if (fail) throw new Error("machine disconnected");
      if (call.method === "capacity")
        return { totalBytes: 2048, freeBytes: 1024 };
      return { targets: [], largeFiles: [] };
    },
    sdk: {
      projects: { list: async () => [] },
      hosts: {
        get: async () => ({
          ...makeHostResponse({ id: "host_test", status: "connected" }),
          threadStorageRootPath: root,
        }),
      },
      threads: { list: async () => [] },
      environments: { list: async () => [] },
    },
  });
  try {
    plugin(host.bb);
    await host.harness.callRpc("scanHost", { hostId: "host_test" });
    await expect
      .poll(
        async () =>
          hostStorageResponseSchema.parse(
            await host.harness.callRpc("host", { hostId: "host_test" }),
          ).scan,
      )
      .toMatchObject({
        state: "failed",
        message: "The machine has not reported its filesystem locations",
      });
    root = "/unused";
    await host.harness.callRpc("scanHost", { hostId: "host_test" });
    release();
    await expect
      .poll(
        async () =>
          hostStorageResponseSchema.parse(
            await host.harness.callRpc("host", { hostId: "host_test" }),
          ).scan.state,
      )
      .toBe("failed");
    fail = false;
    await host.harness.callRpc("scanHost", { hostId: "host_test" });
    await expect
      .poll(
        async () =>
          hostStorageResponseSchema.parse(
            await host.harness.callRpc("host", { hostId: "host_test" }),
          ).scan.state,
      )
      .toBe("idle");
  } finally {
    release();
    await host.harness.dispose();
  }
});

it("counts distinct live managed worktrees for machine projects, including empty projects and pending cleanup", async () => {
  type Environment = Awaited<
    ReturnType<
      import("@get-bb/plugin-sdk").BbPluginApi["sdk"]["environments"]["list"]
    >
  >[number];
  const base: Environment = {
    id: "env_live",
    name: null,
    projectId: "proj_work",
    hostId: "host_test",
    path: "/work/live",
    additionalPaths: [],
    isGitRepo: true,
    isWorktree: true,
    branchName: "feature",
    baseBranch: "main",
    defaultBranch: "main",
    mergeBaseBranch: "main",
    status: "ready",
    environmentProviderId: "bb--environment-git-worktree",
    environmentProviderSelection: null,
    environmentProviderInstanceKey: null,
    lifecycle: { phase: "active", retireAt: null, teardown: null },
    hostLifecycle: "active",
    managed: true,
    heldBy: null,
    statusMessage: null,
    workspaceProvisionType: "managed-worktree",
    createdAt: 0,
    updatedAt: 0,
  };
  const environments: Environment[] = [
    base,
    { ...base, id: "env_duplicate" },
    {
      ...base,
      id: "env_pending",
      path: "/work/pending",
      lifecycle: {
        phase: "teardown",
        retireAt: 1,
        teardown: {
          status: "failed",
          attempt: 1,
          needsRecovery: false,
          message: "Permission denied",
        },
      },
    },
    {
      ...base,
      id: "env_destroyed",
      path: "/work/destroyed",
      status: "destroyed",
    },
    {
      ...base,
      id: "env_removed",
      path: "/work/removed",
      lifecycle: {
        phase: "destroyed",
        retireAt: 1,
        teardown: { status: "removed", attempt: 1, needsRecovery: false },
      },
    },
    { ...base, id: "env_checkout", path: "/work/checkout", isWorktree: false },
    { ...base, id: "env_unmanaged", path: "/work/unmanaged", managed: false },
  ];
  const projects = ["work", "empty", "other"].map((name) => ({
    id: `proj_${name}`,
    name,
    kind: "standard" as const,
    gitRemoteUrl: null,
    createdAt: 0,
    updatedAt: 0,
    sources: [
      {
        id: `src_${name}`,
        projectId: `proj_${name}`,
        type: "local_path" as const,
        hostId: name === "other" ? "host_other" : "host_test",
        path: `/projects/${name}`,
        isDefault: true,
        createdAt: 0,
        updatedAt: 0,
      },
    ],
  }));
  const host = createFakePluginHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "homeDirectory") return "/missing-home";
      if (call.method === "capacity")
        return { totalBytes: 2048, freeBytes: 1024 };
      if (call.method === "listGitWorktrees")
        return { repositories: [], failures: [] };
      return { targets: [], largeFiles: [] };
    },
    sdk: {
      hosts: {
        get: async () => ({
          ...makeHostResponse({ id: "host_test", status: "connected" }),
          threadStorageRootPath: "/storage",
        }),
      },
      threads: { list: async () => [] },
      projects: { list: async () => projects },
      environments: { list: async () => environments },
    },
  });
  try {
    plugin(host.bb);
    await host.harness.callRpc("scanHost", { hostId: "host_test" });
    await expect
      .poll(
        async () =>
          hostStorageResponseSchema.parse(
            await host.harness.callRpc("host", { hostId: "host_test" }),
          ).report?.projectWorktrees,
      )
      .toEqual([
        {
          projectId: "proj_work",
          projectName: "work",
          worktreeCount: 2,
          cleanupPendingCount: 1,
          externalCount: 0,
          externalBytes: 0,
        },
        {
          projectId: "proj_empty",
          projectName: "empty",
          worktreeCount: 0,
          cleanupPendingCount: 0,
          externalCount: 0,
          externalBytes: 0,
        },
      ]);
  } finally {
    await host.harness.dispose();
  }
});

it("finds worktrees created outside BB, removes only safe ones in bulk, and force-removes the rest one at a time", async () => {
  type Environment = Awaited<
    ReturnType<
      import("@get-bb/plugin-sdk").BbPluginApi["sdk"]["environments"]["list"]
    >
  >[number];
  const root = await directory();
  const repository = path.join(root, "repo");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    });
  await fs.mkdir(repository);
  git(repository, "init", "-q", "-b", "main");
  await fs.writeFile(path.join(repository, ".gitignore"), "node_modules\n");
  git(repository, "add", ".");
  git(repository, "commit", "-q", "-m", "init");
  const worktree = (name: string, ...args: string[]) => {
    const target = path.join(root, name);
    git(repository, "worktree", "add", "-q", ...args, target);
    return target;
  };
  const managed = worktree("managed", "-b", "managed");
  const managedFolder = worktree("managed-folder", "-b", "managed-folder");
  const clean = worktree("clean", "-b", "clean");
  await fs.mkdir(path.join(clean, "node_modules"));
  await fs.writeFile(
    path.join(clean, "node_modules", "dep.js"),
    Buffer.alloc(64 * 1024, 1),
  );
  const dirty = worktree("dirty", "-b", "dirty");
  await fs.writeFile(path.join(dirty, "draft.ts"), "unsaved");
  const detached = worktree("detached", "--detach");
  await fs.writeFile(path.join(detached, "note.md"), "note");
  git(detached, "add", ".");
  git(detached, "commit", "-q", "-m", "detached work");
  const locked = worktree("locked", "-b", "locked");
  git(repository, "worktree", "lock", locked);
  await fs.writeFile(path.join(locked, "draft.ts"), "unsaved");
  const environment: Environment = {
    id: "env_managed",
    name: null,
    projectId: "proj_work",
    hostId: "host_test",
    path: managed,
    additionalPaths: [
      { path: managedFolder, replaces: path.join(root, "other-repo") },
    ],
    isGitRepo: true,
    isWorktree: true,
    branchName: "managed",
    baseBranch: "main",
    defaultBranch: "main",
    mergeBaseBranch: "main",
    status: "ready",
    environmentProviderId: "bb--environment-git-worktree",
    environmentProviderSelection: null,
    environmentProviderInstanceKey: null,
    lifecycle: { phase: "active", retireAt: null, teardown: null },
    hostLifecycle: "active",
    managed: true,
    heldBy: null,
    statusMessage: null,
    workspaceProvisionType: "managed-worktree",
    createdAt: 0,
    updatedAt: 0,
  };
  const worker = experimental_createHostEntryHarness(hostEntry);
  let removalGate: Promise<void> | null = null;
  let releaseRemoval = () => {};
  let removalCompleted = (_paths: string[]) => {};
  let scanMeasured = () => {};
  const hostListedPaths: string[] = [];
  const host = createFakePluginHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "homeDirectory") return "/missing-home";
      if (call.method === "measure") {
        const input = hostStorageContract.measure.input.parse(call.input);
        const result = await worker.experimental_call("measure", input);
        if (
          input.targets.some(
            (target) => target.path === "/missing-home/.bb-dev",
          )
        )
          scanMeasured();
        return result;
      }
      if (call.method === "removeGitWorktrees") {
        await removalGate;
        const input = hostStorageContract.removeGitWorktrees.input.parse(
          call.input,
        );
        const result = await worker.experimental_call(
          "removeGitWorktrees",
          input,
        );
        removalCompleted(input.paths);
        return result;
      }
      if (call.method === "listGitWorktrees") {
        const result = await worker.experimental_call(
          "listGitWorktrees",
          hostStorageContract.listGitWorktrees.input.parse(call.input),
        );
        hostListedPaths.push(
          ...result.repositories.flatMap((repository) =>
            repository.worktrees.map((entry) => entry.path),
          ),
        );
        return result;
      }
      for (const method of ["capacity", "inspectGitWorktree"] as const)
        if (call.method === method)
          return worker.experimental_call(
            method,
            hostStorageContract[method].input.parse(call.input),
          );
      throw new Error("Unexpected host method");
    },
    sdk: {
      hosts: {
        get: async () => ({
          ...makeHostResponse({ id: "host_test", status: "connected" }),
          threadStorageRootPath: path.join(root, "storage"),
        }),
      },
      threads: { list: async () => [] },
      projects: {
        list: async () => [
          {
            id: "proj_work",
            name: "work",
            kind: "standard" as const,
            gitRemoteUrl: null,
            createdAt: 0,
            updatedAt: 0,
            sources: [
              {
                id: "src_work",
                projectId: "proj_work",
                type: "local_path" as const,
                hostId: "host_test",
                path: repository,
                isDefault: true,
                createdAt: 0,
                updatedAt: 0,
              },
            ],
          },
        ],
      },
      environments: { list: async () => [environment] },
    },
  });
  const report = async () =>
    hostStorageResponseSchema.parse(
      await host.harness.callRpc("host", { hostId: "host_test" }),
    ).report;
  try {
    plugin(host.bb);
    await host.harness.callRpc("scanHost", { hostId: "host_test" });
    await expect
      .poll(async () => (await report()) !== null, { timeout: 30_000 })
      .toBe(true);
    const scanned = (await report())!;
    expect(
      scanned.externalWorktrees.map(
        ({
          path: target,
          branch,
          locked,
          changedFileCount,
          unsavedCommitCount,
        }) => ({
          target,
          branch,
          locked,
          changedFileCount,
          unsavedCommitCount,
        }),
      ),
    ).toEqual(
      expect.arrayContaining([
        {
          target: clean,
          branch: "clean",
          locked: false,
          changedFileCount: 0,
          unsavedCommitCount: 0,
        },
        {
          target: dirty,
          branch: "dirty",
          locked: false,
          changedFileCount: 1,
          unsavedCommitCount: 0,
        },
        {
          target: detached,
          branch: null,
          locked: false,
          changedFileCount: 0,
          unsavedCommitCount: 1,
        },
        {
          target: locked,
          branch: "locked",
          locked: true,
          changedFileCount: 1,
          unsavedCommitCount: 0,
        },
      ]),
    );
    expect(scanned.externalWorktrees).toHaveLength(4);
    expect(hostListedPaths.sort()).toEqual(
      [clean, detached, dirty, locked].sort(),
    );
    expect(
      scanned.externalWorktrees.find((entry) => entry.path === clean)!
        .sizeBytes,
    ).toBeGreaterThanOrEqual(64 * 1024);
    expect(scanned.projectWorktrees).toEqual([
      expect.objectContaining({
        projectId: "proj_work",
        worktreeCount: 1,
        externalCount: 4,
      }),
    ]);
    const result = await host.harness.callRpc("removeExternalWorktrees", {
      hostId: "host_test",
      paths: null,
    });
    expect(result).toMatchObject({ removedCount: 1, failed: [] });
    expect(
      Object.fromEntries(
        (
          result as { skipped: { path: string; reasons: string[] }[] }
        ).skipped.map((entry) => [entry.path, entry.reasons]),
      ),
    ).toEqual({
      [dirty]: ["uncommittedChanges"],
      [detached]: ["unsavedCommits"],
      [locked]: ["locked", "uncommittedChanges"],
    });
    await expect(fs.stat(clean)).rejects.toThrow();
    for (const kept of [managed, dirty, detached, locked])
      await expect(fs.stat(kept)).resolves.toBeTruthy();
    expect(git(repository, "branch", "--list", "clean").trim()).toBe("clean");
    expect(
      (await report())!.externalWorktrees.map((entry) => entry.path).sort(),
    ).toEqual([detached, dirty, locked].sort());
    await expect(
      host.harness.callRpc("removeExternalWorktrees", {
        hostId: "host_test",
        paths: [managed],
        force: true,
      }),
    ).rejects.toThrow("Not a worktree created outside BB");
    await expect(
      host.harness.callRpc("startRemoveExternalWorktree", {
        hostId: "host_test",
        path: dirty,
        force: false,
      }),
    ).resolves.toEqual({ state: "skipped", reasons: ["uncommittedChanges"] });
    removalGate = new Promise((resolve) => {
      releaseRemoval = resolve;
    });
    await expect(
      host.harness.callRpc("startRemoveExternalWorktree", {
        hostId: "host_test",
        path: dirty,
        force: true,
      }),
    ).resolves.toEqual({ state: "started" });
    const removals = async () =>
      hostStorageResponseSchema.parse(
        await host.harness.callRpc("host", { hostId: "host_test" }),
      ).externalWorktreeRemovals;
    expect(await removals()).toEqual([{ path: dirty, state: "running" }]);
    await expect(
      host.harness.callRpc("startRemoveExternalWorktree", {
        hostId: "host_test",
        path: dirty,
        force: true,
      }),
    ).resolves.toEqual({ state: "started" });
    await expect(
      host.harness.callRpc("startCleanup", {
        hostId: "host_test",
        kind: "externalWorktrees",
        paths: null,
        force: false,
      }),
    ).resolves.toBeNull();
    expect(
      hostStorageResponseSchema.parse(
        await host.harness.callRpc("host", { hostId: "host_test" }),
      ).maintenance,
    ).toEqual({ state: "queued", kind: "externalWorktrees" });
    const bulkRemoval = new Promise<void>((resolve) => {
      removalCompleted = (paths) => {
        if (
          paths.length === 2 &&
          paths.includes(detached) &&
          paths.includes(locked)
        )
          resolve();
      };
    });
    releaseRemoval();
    await bulkRemoval;
    await expect
      .poll(removals)
      .toEqual([
        { path: dirty, state: "completed", removedBytes: expect.any(Number) },
      ]);
    await expect
      .poll(
        async () =>
          hostStorageResponseSchema.parse(
            await host.harness.callRpc("host", { hostId: "host_test" }),
          ).maintenance.state,
      )
      .toBe("completed");
    await expect(
      host.harness.callRpc("removeExternalWorktrees", {
        hostId: "host_test",
        paths: [detached, locked],
        force: true,
      }),
    ).resolves.toMatchObject({ removedCount: 2, skipped: [], failed: [] });
    for (const removed of [dirty, detached, locked])
      await expect(fs.stat(removed)).rejects.toThrow();
    await expect(fs.stat(managed)).resolves.toBeTruthy();
    expect((await report())!.externalWorktrees).toEqual([]);
    const queuedClean = worktree("queued-clean", "-b", "queued-clean");
    const queuedDirty = worktree("queued-dirty", "-b", "queued-dirty");
    const rescanned = new Promise<void>((resolve) => {
      scanMeasured = resolve;
    });
    await host.harness.callRpc("scanHost", { hostId: "host_test" });
    await rescanned;
    await expect
      .poll(async () => (await report())?.externalWorktrees.length)
      .toBe(2);
    removalGate = new Promise((resolve) => {
      releaseRemoval = resolve;
    });
    await host.harness.callRpc("startCleanup", {
      hostId: "host_test",
      kind: "externalWorktrees",
      paths: null,
      force: false,
    });
    await expect
      .poll(
        async () =>
          hostStorageResponseSchema.parse(
            await host.harness.callRpc("host", { hostId: "host_test" }),
          ).maintenance.state,
      )
      .toBe("running");
    for (const target of [queuedClean, queuedDirty]) {
      await expect(
        host.harness.callRpc("startRemoveExternalWorktree", {
          hostId: "host_test",
          path: target,
          force: false,
        }),
      ).resolves.toEqual({ state: "started" });
      expect(
        (await removals()).find((entry) => entry.path === target)?.state,
      ).toBe("queued");
    }
    await fs.writeFile(
      path.join(queuedDirty, "new-work.txt"),
      "keep this work created while queued",
    );
    const queuedDirtyRemoval = new Promise<void>((resolve) => {
      removalCompleted = (paths) => {
        if (paths.length === 1 && paths[0] === queuedDirty) resolve();
      };
    });
    releaseRemoval();
    await queuedDirtyRemoval;
    await expect
      .poll(async () =>
        (await removals()).filter((entry) =>
          [queuedClean, queuedDirty].includes(entry.path),
        ),
      )
      .toEqual([
        { path: queuedClean, state: "completed", removedBytes: 0 },
        {
          path: queuedDirty,
          state: "skipped",
          reasons: ["uncommittedChanges"],
        },
      ]);
    await expect(fs.stat(queuedClean)).rejects.toThrow();
    expect(
      await fs.readFile(path.join(queuedDirty, "new-work.txt"), "utf8"),
    ).toBe("keep this work created while queued");
  } finally {
    releaseRemoval();
    await host.harness.dispose();
  }
}, 60_000);

it("recovers developer checkout paths from launch records, old runtime records, known paths and verified managed names", async () => {
  const homeDir = await directory();
  const rootPath = path.join(homeDir, ".bb-dev");
  const managed = path.join(
    homeDir,
    ".bb",
    "plugins",
    "environment-git-worktree",
    "host-data",
    "worktrees",
    "thr_gone-1",
    "bb",
  );
  const known = path.join(homeDir, "Mixed Case", "bb");
  const existing = path.join(homeDir, "checkout");
  await fs.mkdir(existing);
  await fs.mkdir(known, { recursive: true });
  const managedName = resolveDevInstanceConfig({
    homeDir,
    repoRoot: managed,
  }).instanceId;
  const knownName = resolveDevInstanceConfig({
    homeDir,
    repoRoot: known,
  }).instanceId;
  const names = [
    "launch",
    "runtime",
    managedName,
    knownName,
    "unidentified",
    managedName.replace(/.$/, "z"),
  ];
  for (const name of names)
    await fs.mkdir(path.join(rootPath, name), { recursive: true });
  await fs.writeFile(
    path.join(rootPath, "launch", "bb-dev-instance.json"),
    JSON.stringify({ repoRoot: existing }),
  );
  await fs.writeFile(
    path.join(rootPath, "runtime", "bb-app-runtime.json"),
    JSON.stringify({
      entryPath: path.join(existing, "scripts", "start-bb.mjs"),
    }),
  );
  await fs.writeFile(
    path.join(rootPath, "unidentified", "bb-dev-instance.json"),
    "{bad json",
  );
  const staleLock = path.join(rootPath, "launch", "daemon.lock.lock");
  await fs.mkdir(staleLock);
  await fs.utimes(staleLock, new Date(0), new Date(0));
  await fs.mkdir(path.join(rootPath, "runtime", "daemon.lock.lock"));
  const worker = experimental_createHostEntryHarness(hostEntry);
  try {
    const result = await worker.experimental_call("inspectDeveloperEntries", {
      rootPath,
      names,
      candidatePaths: [known],
    });
    expect(result.entries).toEqual([
      {
        name: "launch",
        sourcePath: existing,
        sourcePathState: "exists",
        running: false,
      },
      {
        name: "runtime",
        sourcePath: existing,
        sourcePathState: "exists",
        running: true,
      },
      {
        name: managedName,
        sourcePath: managed,
        sourcePathState: "missing",
        running: false,
      },
      {
        name: knownName,
        sourcePath: known,
        sourcePathState: "exists",
        running: false,
      },
      {
        name: "unidentified",
        sourcePath: null,
        sourcePathState: "unknown",
        running: false,
      },
      {
        name: names[5],
        sourcePath: null,
        sourcePathState: "unknown",
        running: false,
      },
    ]);
    await expect(
      worker.experimental_call("inspectDeveloperEntries", {
        rootPath,
        names: ["../checkout"],
        candidatePaths: [],
      }),
    ).rejects.toThrow("Invalid developer storage path");
  } finally {
    await worker.experimental_dispose();
  }
});

it.skipIf(process.platform === "win32")(
  "does not signal a recorded launcher PID that now belongs to another process",
  async () => {
    const fakeHome = await directory();
    const rootPath = path.join(fakeHome, ".bb-dev");
    const checkout = path.join(fakeHome, "checkout", "bb");
    await fs.mkdir(checkout, { recursive: true });
    await fs.mkdir(path.join(rootPath, "reused", "daemon.lock.lock"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(rootPath, "reused", "bb-dev-instance.json"),
      JSON.stringify({ repoRoot: checkout }),
    );
    const unrelated = spawn(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      { stdio: "ignore" },
    );
    await fs.writeFile(
      path.join(rootPath, "reused", "bb-app-runtime.json"),
      JSON.stringify({
        pid: unrelated.pid,
        entryPath: path.join(fakeHome, "bb-app-launcher.mjs"),
        startedAt: new Date().toISOString(),
      }),
    );
    const worker = experimental_createHostEntryHarness(hostEntry);
    try {
      expect(
        await worker.experimental_call("removeDeveloperEntries", {
          rootPath,
          names: ["reused"],
          candidatePaths: [],
          mode: { condition: "any", stopRunning: true },
        }),
      ).toMatchObject({ removed: ["reused"], stoppedProcessCount: 0 });
      expect(unrelated.exitCode).toBeNull();
      expect(unrelated.signalCode).toBeNull();
    } finally {
      unrelated.kill("SIGKILL");
      await worker.experimental_dispose();
    }
  },
);

it.skipIf(process.platform === "win32")(
  "removes development instances whose checkout is gone, stopping their servers and keeping revived or existing checkouts",
  async () => {
    const fakeHome = await directory();
    const rootPath = path.join(fakeHome, ".bb-dev");
    const checkouts = {
      gone: path.join(fakeHome, "gone", "bb"),
      revived: path.join(fakeHome, "revived", "bb"),
      kept: path.join(fakeHome, "kept", "bb"),
      spare: path.join(fakeHome, "spare", "bb"),
      extra: path.join(fakeHome, "extra", "bb"),
      idle: path.join(fakeHome, "idle", "bb"),
      busy: path.join(fakeHome, "busy", "bb"),
      self: path.join(fakeHome, "self", "bb"),
    };
    await fs.mkdir(checkouts.gone, { recursive: true });
    await fs.mkdir(checkouts.kept, { recursive: true });
    await fs.mkdir(checkouts.busy, { recursive: true });
    await fs.mkdir(checkouts.idle, { recursive: true });
    for (const [name, repoRoot] of Object.entries(checkouts)) {
      await fs.mkdir(path.join(rootPath, name), { recursive: true });
      await fs.writeFile(
        path.join(rootPath, name, "bb-dev-instance.json"),
        JSON.stringify({ repoRoot }),
      );
      await fs.writeFile(
        path.join(rootPath, name, "bb.db"),
        Buffer.alloc(32768),
      );
    }
    await fs.mkdir(path.join(rootPath, ".bb-trash-stale"));
    await fs.mkdir(path.join(rootPath, "busy", "daemon.lock.lock"));
    const launcherPath = path.join(fakeHome, "bb-app-launcher.mjs");
    await fs.writeFile(launcherPath, "setInterval(() => {}, 1000);\n");
    const server = (checkout: string) => {
      const child = spawn(process.execPath, [launcherPath], {
        cwd: checkout,
        stdio: "ignore",
      });
      return {
        child,
        exited: new Promise<void>((resolve) =>
          child.once("exit", () => resolve()),
        ),
      };
    };
    const goneServer = server(checkouts.gone);
    const keptServer = server(checkouts.kept);
    const busyServer = server(checkouts.busy);
    await fs.writeFile(
      path.join(rootPath, "busy", "bb-app-runtime.json"),
      JSON.stringify({
        pid: busyServer.child.pid,
        entryPath: launcherPath,
        startedAt: new Date().toISOString(),
      }),
    );
    await fs.rm(path.join(fakeHome, "gone"), { recursive: true });
    const worker = experimental_createHostEntryHarness(hostEntry);
    const host = createFakePluginHost({
      pluginId: "storage-retention",
      dataDir: path.join(rootPath, "self"),
      experimental_hostEntry: true,
      experimental_callHostRpc: async (call) => {
        if (call.method === "homeDirectory") return fakeHome;
        if (call.method === "capacity")
          return { totalBytes: 10000, freeBytes: 5000 };
        if (call.method === "inspectDeveloperEntries")
          return worker.experimental_call(
            "inspectDeveloperEntries",
            hostStorageContract.inspectDeveloperEntries.input.parse(call.input),
          );
        if (call.method === "removeDeveloperEntries")
          return worker.experimental_call(
            "removeDeveloperEntries",
            hostStorageContract.removeDeveloperEntries.input.parse(call.input),
          );
        if (call.method === "measure")
          return worker.experimental_call(
            "measure",
            hostStorageContract.measure.input.parse(call.input),
          );
        throw new Error("Unexpected host method");
      },
      sdk: {
        projects: { list: async () => [] },
        hosts: {
          get: async () => ({
            ...makeHostResponse({ id: "host_test", status: "connected" }),
            threadStorageRootPath: path.join(fakeHome, "storage"),
          }),
        },
        environments: { list: async () => [] },
        threads: { list: async () => [] },
      },
    });
    try {
      plugin(host.bb);
      await host.harness.callRpc("scanHost", { hostId: "host_test" });
      await expect
        .poll(
          async () =>
            hostStorageResponseSchema.parse(
              await host.harness.callRpc("host", { hostId: "host_test" }),
            ).scan.state,
        )
        .toBe("idle");
      const scanned = hostStorageResponseSchema.parse(
        await host.harness.callRpc("host", { hostId: "host_test" }),
      ).report!.developerStorage!;
      expect(
        scanned.entries
          .map((entry) => [entry.name, entry.sourcePathState, entry.running])
          .sort(),
      ).toEqual([
        ["busy", "exists", true],
        ["extra", "missing", false],
        ["gone", "missing", false],
        ["idle", "exists", false],
        ["kept", "exists", false],
        ["revived", "missing", false],
        ["self", "missing", false],
        ["spare", "missing", false],
      ]);
      expect(
        scanned.entries.filter((entry) => entry.current).map((e) => e.name),
      ).toEqual(["self"]);
      await expect(
        host.harness.callRpc("removeDevInstances", {
          hostId: "host_test",
          names: ["self", "spare"],
          stopRunning: true,
        }),
      ).rejects.toThrow("this BB is running from");
      await expect(
        host.harness.callRpc("removeDevInstances", {
          hostId: "host_test",
          names: ["unscanned"],
          stopRunning: false,
        }),
      ).rejects.toThrow("Not a development instance in the last scan");
      expect(
        await host.harness.callRpc("removeDevInstances", {
          hostId: "host_test",
          names: ["busy"],
          stopRunning: false,
        }),
      ).toEqual({
        removedCount: 0,
        removedBytes: 0,
        skippedCount: 0,
        stoppedProcessCount: 0,
        running: ["busy"],
      });
      expect(busyServer.child.exitCode).toBeNull();
      expect(
        await host.harness.callRpc("removeDevInstances", {
          hostId: "host_test",
          names: ["busy"],
          stopRunning: true,
        }),
      ).toEqual({
        removedCount: 1,
        removedBytes: scanned.entries.find((entry) => entry.name === "busy")!
          .sizeBytes,
        skippedCount: 0,
        stoppedProcessCount: 1,
        running: [],
      });
      await busyServer.exited;
      const single = (name: string) => ({
        removedCount: 1,
        removedBytes: scanned.entries.find((entry) => entry.name === name)!
          .sizeBytes,
        skippedCount: 0,
        stoppedProcessCount: 0,
        running: [],
      });
      expect(
        await Promise.all(
          ["spare", "extra", "idle"].map((name) =>
            host.harness.callRpc("removeDevInstances", {
              hostId: "host_test",
              names: [name],
              stopRunning: false,
            }),
          ),
        ),
      ).toEqual([single("spare"), single("extra"), single("idle")]);
      expect(
        hostStorageResponseSchema
          .parse(await host.harness.callRpc("host", { hostId: "host_test" }))
          .report!.developerStorage!.entries.map((entry) => entry.name)
          .sort(),
      ).toEqual(["gone", "kept", "revived", "self"]);
      expect(goneServer.child.exitCode).toBeNull();
      await expect
        .poll(async () => (await fs.readdir(rootPath)).sort())
        .toEqual(["gone", "kept", "revived", "self"]);
      await fs.mkdir(checkouts.revived, { recursive: true });
      expect(
        await host.harness.callRpc("removeDevInstances", {
          hostId: "host_test",
          names: null,
        }),
      ).toEqual({
        removedCount: 1,
        removedBytes: scanned.entries.find((entry) => entry.name === "gone")!
          .sizeBytes,
        skippedCount: 1,
        stoppedProcessCount: 1,
        running: [],
      });
      await goneServer.exited;
      expect(keptServer.child.exitCode).toBeNull();
      await expect
        .poll(async () => (await fs.readdir(rootPath)).sort())
        .toEqual(["kept", "revived", "self"]);
      expect(
        hostStorageResponseSchema
          .parse(await host.harness.callRpc("host", { hostId: "host_test" }))
          .report!.developerStorage!.entries.map((entry) => entry.name)
          .sort(),
      ).toEqual(["kept", "revived", "self"]);
      await expect
        .poll(() => worker.experimental_getRetainedWorkerLeaseCount())
        .toBe(0);
    } finally {
      goneServer.child.kill("SIGKILL");
      keptServer.child.kill("SIGKILL");
      busyServer.child.kill("SIGKILL");
      await host.harness.dispose();
      await worker.experimental_dispose();
    }
  },
);

it.skipIf(process.platform === "win32")(
  "removes a symlinked development instance as a link and keeps its target",
  async () => {
    const fakeHome = await directory();
    const rootPath = path.join(fakeHome, ".bb-dev");
    const target = path.join(fakeHome, "elsewhere", "data");
    await fs.mkdir(target, { recursive: true });
    await fs.writeFile(
      path.join(target, "bb-dev-instance.json"),
      JSON.stringify({ repoRoot: path.join(fakeHome, "linked", "bb") }),
    );
    await fs.mkdir(path.join(rootPath, "plain"), { recursive: true });
    await fs.writeFile(
      path.join(rootPath, "plain", "bb-dev-instance.json"),
      JSON.stringify({ repoRoot: path.join(fakeHome, "plain", "bb") }),
    );
    await fs.symlink(target, path.join(rootPath, "linked"));
    const worker = experimental_createHostEntryHarness(hostEntry);
    try {
      expect(
        await worker.experimental_call("removeDeveloperEntries", {
          rootPath,
          names: ["linked", "plain"],
          candidatePaths: [],
          mode: { condition: "checkoutMissing" },
        }),
      ).toEqual({
        removed: ["linked", "plain"],
        running: [],
        stoppedProcessCount: 0,
      });
      await expect
        .poll(async () => (await fs.readdir(rootPath)).sort())
        .toEqual([]);
      expect(await fs.readdir(target)).toEqual(["bb-dev-instance.json"]);
    } finally {
      await worker.experimental_dispose();
    }
  },
);

it("only clears opted-in archives, retries stopped and offline threads after reload, and cancels restored or pinned threads", async () => {
  const root = await directory();
  const ids = [
    "thr_default",
    "thr_old",
    "thr_wait",
    "thr_restore",
    "thr_pin",
    "thr_recent",
  ];
  const threads = new Map(
    ids.map((id) => [
      id,
      makeThreadResponse({
        id,
        status: "idle",
        environmentId: "env_test",
        archivedAt: 1,
      }),
    ]),
  );
  for (const id of ids) {
    await fs.mkdir(path.join(root, id));
    await fs.writeFile(
      path.join(root, id, "artifact.txt"),
      "keep until archived",
    );
  }
  const worker = experimental_createHostEntryHarness(hostEntry);
  let online = true;
  let host = createFakePluginHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "measure")
        return worker.experimental_call(
          "measure",
          hostStorageContract.measure.input.parse(call.input),
        );
      if (call.method !== "discard") throw new Error("Unexpected host method");
      return worker.experimental_call(
        "discard",
        hostStorageContract.discard.input.parse(call.input),
      );
    },
    sdk: {
      hosts: {
        get: async () => ({
          ...makeHostResponse({
            id: "host_test",
            status: online ? "connected" : "disconnected",
          }),
          threadStorageRootPath: root,
        }),
      },
      environments: { list: async () => [] },
      threads: {
        get: async ({ threadId }) => threads.get(threadId)!,
        storageLocation: async ({ threadId }) => ({
          hostId: "host_test",
          storageRootPath: path.join(root, threadId),
        }),
      },
    },
  });
  try {
    await host.bb.storage.kv.set("policy", {
      archiveAfterDays: null,
      deleteAfterDays: null,
    });
    plugin(host.bb);
    await host.harness.behavior.emitThreadEvent("thread.archived", {
      thread: threads.get("thr_default")!,
    });
    expect(await fs.readdir(path.join(root, "thr_default"))).toEqual([
      "artifact.txt",
    ]);
    const saved = await host.harness.behavior.runCli([
      "retention",
      "--delete-storage-on-archive",
      "true",
      "--save",
      "--yes",
    ]);
    expect(saved.exitCode).toBe(0);
    for (const id of ["thr_wait", "thr_restore", "thr_pin"]) {
      const thread = threads.get(id)!;
      thread.status = "active";
      await host.harness.behavior.emitThreadEvent("thread.archived", {
        thread,
      });
      expect(await fs.readdir(path.join(root, id))).toEqual(["artifact.txt"]);
      thread.status = "idle";
      online = false;
    }
    threads.get("thr_restore")!.archivedAt = null;
    await host.harness.behavior.emitThreadEvent("thread.unarchived", {
      thread: threads.get("thr_restore")!,
    });
    threads.get("thr_pin")!.pinnedAt = 2;
    host = await host.harness.lifecycle.reload(plugin);
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(await fs.readdir(path.join(root, "thr_wait"))).toEqual([
      "artifact.txt",
    ]);
    online = true;
    const retryClock = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.now() + 60_000);
    try {
      await host.harness.behavior.runSchedule("archive-storage-cleanup");
    } finally {
      retryClock.mockRestore();
    }
    expect(await fs.readdir(path.join(root, "thr_wait"))).toEqual([]);
    expect(
      host.harness.inspection.logEntries.filter((entry) =>
        entry.message.startsWith("Cleared archived storage"),
      ),
    ).toEqual([
      {
        level: "info",
        message: expect.stringMatching(
          /^Cleared archived storage for thread thr_wait \(archived_at 1970-01-01T00:00:00\.001Z\): removed [1-9]\d* bytes$/,
        ),
      },
    ]);
    for (const id of ids.filter((id) => id !== "thr_wait"))
      expect(await fs.readdir(path.join(root, id))).toEqual(["artifact.txt"]);
    const recent = threads.get("thr_recent")!;
    recent.archivedAt = Date.now();
    await host.harness.behavior.emitThreadEvent("thread.archived", {
      thread: recent,
    });
    expect(await fs.readdir(path.join(root, recent.id))).toEqual([
      "artifact.txt",
    ]);
    const clock = vi.spyOn(Date, "now");
    try {
      clock.mockReturnValue(recent.archivedAt! + 29_999);
      await host.harness.behavior.runSchedule("archive-storage-cleanup");
      expect(await fs.readdir(path.join(root, recent.id))).toEqual([
        "artifact.txt",
      ]);
      clock.mockReturnValue(recent.archivedAt! + 30_000);
      await host.harness.behavior.runSchedule("archive-storage-cleanup");
      expect(await fs.readdir(path.join(root, recent.id))).toEqual([]);
    } finally {
      clock.mockRestore();
    }
    expect(host.harness.inspection.sdk.callsTo("threads.delete")).toHaveLength(
      0,
    );
  } finally {
    await host.harness.lifecycle.dispose();
    await expect
      .poll(() => worker.experimental_getRetainedWorkerLeaseCount())
      .toBe(0);
    await worker.experimental_dispose();
  }
});

it("waits for storage inventory for detached archives and persists backoff for failed cleanup", async () => {
  const thread = makeThreadResponse({
    id: "thr_detached",
    status: "idle",
    environmentId: null,
    archivedAt: 1,
  });
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  let failing = true;
  const discard = vi.fn(async () => {
    if (failing) throw new Error("host unavailable");
    return { removed: [thread.id] };
  });
  let host = createFakePluginHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "measure")
        return {
          targets: [{ outcome: "missing", path: "/storage/thr_detached" }],
          largeFiles: [],
        };
      if (call.method === "discard") return discard();
      throw new Error("Unexpected host method");
    },
    sdk: {
      threads: { get: async () => thread },
      environments: { list: async () => [] },
      hosts: {
        get: async () => ({
          ...makeHostResponse({ id: "host_test", status: "connected" }),
          threadStorageRootPath: "/storage",
        }),
      },
    },
  });
  try {
    await host.bb.storage.kv.set("policy", {
      archiveAfterDays: null,
      deleteAfterDays: null,
      deleteStorageOnArchive: true,
      deleteDevDataOnCheckoutRemoval: false,
    });
    plugin(host.bb);
    await host.harness.behavior.emitThreadEvent("thread.archived", { thread });
    const calls = host.harness.inspection.sdk.callsTo("threads.get").length;
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(host.harness.inspection.sdk.callsTo("threads.get")).toHaveLength(
      calls,
    );
    host.bb.storage
      .database()
      .prepare("INSERT INTO scans (host_id, result_json) VALUES (?, ?)")
      .run(
        "host_test",
        JSON.stringify({
          scannedAt: now,
          entries: [{ name: thread.id, sizeBytes: 1 }],
          worktrees: [],
        }),
      );
    now += 3_600_000;
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(discard).toHaveBeenCalledTimes(1);
    for (const delay of [
      60_000, 120_000, 240_000, 480_000, 960_000, 1_920_000, 3_600_000,
      3_600_000,
    ]) {
      host = await host.harness.lifecycle.reload(plugin);
      const attempts = discard.mock.calls.length;
      now += delay - 1;
      await host.harness.behavior.runSchedule("archive-storage-cleanup");
      expect(discard).toHaveBeenCalledTimes(attempts);
      now++;
      await host.harness.behavior.runSchedule("archive-storage-cleanup");
      expect(discard).toHaveBeenCalledTimes(attempts + 1);
    }
    failing = false;
    now += 3_600_000;
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    const attempts = discard.mock.calls.length;
    now += 3_600_000;
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(discard).toHaveBeenCalledTimes(attempts);
  } finally {
    clock.mockRestore();
    await host.harness.lifecycle.dispose();
  }
});

it("stops retrying archive storage cleanup once its thread no longer exists", async () => {
  const thread = makeThreadResponse({
    id: "thr_gone",
    status: "active",
    environmentId: "env_test",
    archivedAt: 1,
  });
  let exists = true;
  const host = createFakePluginHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    sdk: {
      threads: {
        get: async () => {
          if (exists) return thread;
          throw new experimental_BbHttpError({
            status: 404,
            code: null,
            message: "Thread not found",
            body: null,
          });
        },
      },
    },
  });
  try {
    await host.bb.storage.kv.set("policy", {
      archiveAfterDays: null,
      deleteAfterDays: null,
      deleteStorageOnArchive: true,
      deleteDevDataOnCheckoutRemoval: false,
    });
    plugin(host.bb);
    await host.harness.behavior.emitThreadEvent("thread.archived", { thread });
    exists = false;
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    const lookups = host.harness.inspection.sdk.callsTo("threads.get").length;
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(host.harness.inspection.sdk.callsTo("threads.get")).toHaveLength(
      lookups,
    );
  } finally {
    await host.harness.lifecycle.dispose();
  }
});

it("clears a thread's workspace and deletes its environment once no live thread or hold uses it", async () => {
  type Environment = Awaited<
    ReturnType<
      import("@get-bb/plugin-sdk").BbPluginApi["sdk"]["environments"]["list"]
    >
  >[number];
  const root = await directory();
  const large = 11 * 1024 * 1024;
  for (const [file, size] of [
    ["thr_owner/HANDOFF.md", 16],
    ["thr_owner/repair/src.ts", 16],
    ["thr_owner/repair/fixture.bin", large],
    ["thr_done/notes.md", 16],
    ["thr_done/checkout/src.ts", 16],
    ["thr_kept/scratch/src.ts", 16],
    ["thr_gone/worktrees/issue/src.ts", 16],
    ["thr_lonely/notes.md", 16],
  ] as const) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), Buffer.alloc(size, 1));
  }
  const base: Environment = {
    id: "env_repair",
    name: null,
    projectId: "proj_work",
    hostId: "host_test",
    path: path.join(root, "thr_owner", "repair"),
    additionalPaths: [],
    isGitRepo: true,
    isWorktree: true,
    branchName: "feature",
    baseBranch: null,
    defaultBranch: "main",
    mergeBaseBranch: "origin/main",
    status: "ready",
    environmentProviderId: null,
    environmentProviderSelection: null,
    environmentProviderInstanceKey: null,
    lifecycle: { phase: "active", retireAt: null, teardown: null },
    hostLifecycle: "active",
    managed: false,
    heldBy: null,
    statusMessage: null,
    workspaceProvisionType: null,
    createdAt: 0,
    updatedAt: 0,
  };
  const environments = new Map<string, Environment>(
    (
      [
        base,
        {
          ...base,
          id: "env_done",
          path: path.join(root, "thr_done", "checkout"),
        },
        {
          ...base,
          id: "env_kept",
          path: path.join(root, "thr_kept", "scratch"),
          heldBy: "user",
        },
        {
          ...base,
          id: "env_orphaned",
          path: `${path.join(root, "thr_gone", "worktrees", "issue")}/`,
        },
      ] satisfies Environment[]
    ).map((env) => [env.id, env]),
  );
  const threads = new Map(
    [
      makeThreadResponse({
        id: "thr_owner",
        environmentId: "env_repair",
        archivedAt: 1,
      }),
      makeThreadResponse({
        id: "thr_live",
        title: "Still working",
        environmentId: "env_repair",
      }),
      makeThreadResponse({
        id: "thr_done",
        environmentId: "env_done",
        archivedAt: 1,
      }),
      makeThreadResponse({
        id: "thr_reader",
        environmentId: "env_done",
        archivedAt: 1,
      }),
      makeThreadResponse({ id: "thr_kept", archivedAt: 1 }),
    ].map((thread) => [thread.id, thread]),
  );
  const deleted: string[] = [];
  const worker = experimental_createHostEntryHarness(hostEntry);
  const host = createFakePluginHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "homeDirectory") return "/missing-home";
      if (call.method === "measure")
        return worker.experimental_call(
          "measure",
          hostStorageContract.measure.input.parse(call.input),
        );
      if (call.method === "capacity")
        return worker.experimental_call(
          "capacity",
          hostStorageContract.capacity.input.parse(call.input),
        );
      if (call.method === "discardLargeFiles")
        return worker.experimental_call(
          "discardLargeFiles",
          hostStorageContract.discardLargeFiles.input.parse(call.input),
        );
      if (call.method === "discard")
        return worker.experimental_call(
          "discard",
          hostStorageContract.discard.input.parse(call.input),
        );
      throw new Error("Unexpected host method");
    },
    sdk: {
      projects: { list: async () => [] },
      hosts: {
        list: async () => [
          makeHostResponse({ id: "host_test", status: "connected" }),
        ],
        get: async () => ({
          ...makeHostResponse({ id: "host_test", status: "connected" }),
          threadStorageRootPath: root,
        }),
      },
      environments: {
        list: async () =>
          [...environments.values()].filter(
            (env) => env.status !== "destroyed",
          ),
        get: async ({ environmentId }) => environments.get(environmentId)!,
        delete: async ({ environmentId }) => {
          const live = [...threads.values()].some(
            (thread) =>
              thread.environmentId === environmentId &&
              thread.archivedAt === null,
          );
          if (live) throw new Error("Environment still has live threads");
          deleted.push(environmentId);
          environments.set(environmentId, {
            ...environments.get(environmentId)!,
            status: "destroyed",
          });
          return { ok: true };
        },
      },
      threads: {
        list: async ({ environmentId }) =>
          [...threads.values()].filter(
            (thread) =>
              environmentId === undefined ||
              thread.environmentId === environmentId,
          ),
        get: async ({ threadId }) => threads.get(threadId)!,
        storageLocation: async ({ threadId }) => ({
          hostId: "host_test",
          storageRootPath: path.join(root, threadId),
        }),
      },
    },
  });
  const files = async (name: string) =>
    (await fs.readdir(path.join(root, name), { recursive: true }))
      .map(String)
      .sort();
  const expectedOwnerFiles = [
    "HANDOFF.md",
    "repair",
    path.join("repair", "fixture.bin"),
    path.join("repair", "src.ts"),
  ];
  try {
    await host.bb.storage.kv.set("policy", {
      archiveAfterDays: null,
      deleteAfterDays: null,
      deleteStorageOnArchive: true,
      deleteDevDataOnCheckoutRemoval: false,
    });
    plugin(host.bb);
    for (const id of ["thr_owner", "thr_done", "thr_reader"])
      await host.harness.behavior.emitThreadEvent("thread.archived", {
        thread: threads.get(id)!,
      });
    await expect.poll(() => files("thr_done")).toEqual([]);
    expect(deleted).toEqual(["env_done"]);
    expect(await files("thr_owner")).toEqual(expectedOwnerFiles);
    await host.harness.behavior.runSchedule("archive-storage-cleanup");
    expect(await files("thr_owner")).toEqual(expectedOwnerFiles);
    await expect(
      host.harness.callRpc("clearThread", { threadId: "thr_owner" }),
    ).rejects.toThrow(
      `contains the workspace ${path.join(root, "thr_owner", "repair")}`,
    );

    await expect
      .poll(() => worker.experimental_getRetainedWorkerLeaseCount())
      .toBe(0);
    await host.harness.callRpc("scanAll", null);
    await expect
      .poll(
        async () =>
          hostStorageResponseSchema.parse(
            await host.harness.callRpc("host", { hostId: "host_test" }),
          ).scan.state,
      )
      .toBe("idle");
    const report = hostStorageResponseSchema.parse(
      await host.harness.callRpc("host", { hostId: "host_test" }),
    ).report!;
    expect(
      Object.fromEntries(
        report.largestThreads.map((thread) => [
          thread.threadId,
          thread.heldWorkspace,
        ]),
      ),
    ).toEqual({
      thr_owner: {
        path: path.join(root, "thr_owner", "repair"),
        threadTitles: ["Still working"],
      },
      thr_kept: {
        path: path.join(root, "thr_kept", "scratch"),
        threadTitles: [],
      },
    });
    await expect(
      host.harness.callRpc("clearThread", { threadId: "thr_kept" }),
    ).rejects.toThrow(
      `contains the workspace ${path.join(root, "thr_kept", "scratch")}`,
    );
    expect(report.archivedFiles.threadCount).toBe(0);
    expect(report.orphanCount).toBe(2);
    expect(report.archivedLargeFiles.threadCount).toBe(0);

    await expect(
      host.harness.callRpc("clearArchivedFiles", { hostId: "host_test" }),
    ).resolves.toMatchObject({ clearedThreads: 0 });
    await host.harness.callRpc("clearLargeFiles", { hostId: "host_test" });
    await host.harness.callRpc("removeOrphans", { hostId: "host_test" });
    expect(await files("thr_owner")).toEqual(expectedOwnerFiles);
    expect(await files("thr_kept")).toEqual([
      "scratch",
      path.join("scratch", "src.ts"),
    ]);
    for (const name of ["thr_gone", "thr_lonely"])
      await expect(fs.stat(path.join(root, name))).rejects.toThrow("ENOENT");
    expect(deleted).toEqual(["env_done", "env_orphaned"]);

    threads.set(
      "thr_live",
      makeThreadResponse({
        id: "thr_live",
        environmentId: "env_repair",
        archivedAt: 1,
      }),
    );
    await host.harness.callRpc("clearThread", { threadId: "thr_owner" });
    expect(await files("thr_owner")).toEqual([]);
    expect(deleted).toEqual(["env_done", "env_orphaned", "env_repair"]);
  } finally {
    await host.harness.lifecycle.dispose();
    await expect
      .poll(() => worker.experimental_getRetainedWorkerLeaseCount())
      .toBe(0);
    await worker.experimental_dispose();
  }
});

it("refreshes the storage page only for host changes it shows", async () => {
  const subscriptions = new Set<
    Parameters<BbPluginApi["sdk"]["subscribe"]>[0]
  >();
  const host = createFakePluginHost({
    pluginId: "storage-retention",
    sdk: {
      subscribe: (subscription) => {
        subscriptions.add(subscription);
        return () => subscriptions.delete(subscription);
      },
    },
  });
  try {
    plugin(host.bb);
    host.harness.behavior.runService("development-storage-recovery");
    const emit = (
      changes: Parameters<
        Extract<
          Parameters<BbPluginApi["sdk"]["subscribe"]>[0],
          { event: "host:changed" }
        >["callback"]
      >[0]["changes"],
    ) => {
      for (const subscription of subscriptions)
        if (subscription.event === "host:changed")
          subscription.callback({
            type: "changed",
            entity: "host",
            id: "host_test",
            changes,
          });
    };
    const refreshes = () =>
      host.harness.inspection.realtimeSignals.filter(
        (signal) => signal.channel === "changed",
      ).length;
    emit(["provider-model-catalog-changed", "provider-commands-changed"]);
    expect(refreshes()).toBe(0);
    emit(["host-connected"]);
    expect(refreshes()).toBe(1);
    emit(["host-disconnected"]);
    expect(refreshes()).toBe(2);
  } finally {
    await host.harness.lifecycle.dispose();
  }
});

it("automatically removes missing-checkout data only when enabled and online, retrying failures and keeping existing or unidentified sources", async () => {
  const fakeHome = await directory();
  const root = path.join(fakeHome, ".bb-dev");
  const checkout = path.join(fakeHome, "checkout");
  await fs.mkdir(checkout);
  for (const name of ["gone", "kept", "unknown"]) {
    await fs.mkdir(path.join(root, name), { recursive: true });
    await fs.writeFile(path.join(root, name, "bb.db"), "development data");
    if (name !== "unknown")
      await fs.writeFile(
        path.join(root, name, "bb-dev-instance.json"),
        JSON.stringify({
          repoRoot: name === "kept" ? checkout : path.join(fakeHome, "missing"),
        }),
      );
  }
  const worker = experimental_createHostEntryHarness(hostEntry);
  const subscriptions = new Set<
    Parameters<BbPluginApi["sdk"]["subscribe"]>[0]
  >();
  let online = false;
  let hostCalls = 0;
  let failRemoval = true;
  let inspectionGate: Promise<void> | null = null;
  const measuredPaths: string[] = [];
  let host = createFakePluginHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      hostCalls++;
      if (call.method === "homeDirectory") return fakeHome;
      if (call.method === "capacity")
        return { totalBytes: 10000, freeBytes: 5000 };
      if (call.method === "measure") {
        const input = hostStorageContract.measure.input.parse(call.input);
        measuredPaths.push(
          ...input.targets.map((target) => target.path.replaceAll("\\", "/")),
        );
        return worker.experimental_call("measure", input);
      }
      if (call.method === "inspectDeveloperEntries") {
        await inspectionGate;
        return worker.experimental_call(
          "inspectDeveloperEntries",
          hostStorageContract.inspectDeveloperEntries.input.parse(call.input),
        );
      }
      if (call.method === "removeDeveloperEntries") {
        if (failRemoval) throw new Error("temporary removal failure");
        return worker.experimental_call(
          "removeDeveloperEntries",
          hostStorageContract.removeDeveloperEntries.input.parse(call.input),
        );
      }
      throw new Error("Unexpected host method");
    },
    sdk: {
      subscribe: (subscription) => {
        subscriptions.add(subscription);
        return () => subscriptions.delete(subscription);
      },
      projects: { list: async () => [] },
      environments: { list: async () => [] },
      threads: { list: async () => [] },
      hosts: {
        list: async () => [
          makeHostResponse({
            id: "host_test",
            status: online ? "connected" : "disconnected",
          }),
        ],
        get: async () => ({
          ...makeHostResponse({
            id: "host_test",
            status: online ? "connected" : "disconnected",
          }),
          threadStorageRootPath: path.join(fakeHome, "storage"),
        }),
      },
    },
  });
  try {
    plugin(host.bb);
    await host.harness.behavior.runSchedule("development-storage-cleanup");
    expect(host.harness.inspection.sdk.callsTo("hosts.list")).toHaveLength(0);
    const saved = await host.harness.behavior.runCli([
      "retention",
      "--delete-dev-data-on-checkout-removal",
      "true",
      "--save",
      "--yes",
    ]);
    expect(saved.exitCode).toBe(0);
    host = await host.harness.lifecycle.reload(plugin);
    host.harness.behavior.runService("development-storage-recovery");
    await host.harness.behavior.runSchedule("development-storage-cleanup");
    expect(await fs.readdir(root)).toEqual(
      expect.arrayContaining(["gone", "kept", "unknown"]),
    );
    expect(hostCalls).toBe(0);
    online = true;
    for (const subscription of subscriptions)
      if (subscription.event === "host:changed")
        subscription.callback({
          type: "changed",
          entity: "host",
          id: "host_test",
          changes: ["host-connected"],
        });
    await expect
      .poll(() =>
        host.harness.inspection.logEntries.some((entry) =>
          entry.message.includes("temporary removal failure"),
        ),
      )
      .toBe(true);
    expect(await fs.readFile(path.join(root, "gone", "bb.db"), "utf8")).toBe(
      "development data",
    );
    failRemoval = false;
    await host.harness.behavior.runSchedule("development-storage-cleanup");
    await expect
      .poll(async () =>
        (await fs.readdir(root))
          .filter((name) => !name.startsWith(".bb-trash-"))
          .sort(),
      )
      .toEqual(["kept", "unknown"]);
    const recreateMissing = async () => {
      await fs.mkdir(path.join(root, "gone"), { recursive: true });
      await fs.writeFile(
        path.join(root, "gone", "bb-dev-instance.json"),
        JSON.stringify({ repoRoot: path.join(fakeHome, "missing") }),
      );
    };
    const expectCleaned = async () => {
      await expect
        .poll(async () => (await fs.readdir(root)).includes("gone"))
        .toBe(false);
    };
    await recreateMissing();
    host = await host.harness.lifecycle.reload(plugin);
    host.harness.behavior.runService("development-storage-recovery");
    await expectCleaned();
    const emitRemoval = () =>
      host.harness.behavior.emitThreadEvent(
        "experimental_environment.removed",
        {
          removal: {
            environmentId: "env_gone",
            hostId: "host_test",
            path: path.join(fakeHome, "missing"),
            providerOwnedPath: true,
            removedAt: Date.now(),
          },
        },
      );
    await recreateMissing();
    measuredPaths.length = 0;
    await emitRemoval();
    await expectCleaned();
    const developerRoot = root.replaceAll("\\", "/");
    expect(new Set(measuredPaths)).toEqual(new Set([developerRoot]));
    let openGate!: () => void;
    inspectionGate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    await host.harness.behavior.callRpc("scanHost", { hostId: "host_test" });
    await expect
      .poll(
        () => measuredPaths.filter((entry) => entry === developerRoot).length,
      )
      .toBe(2);
    await recreateMissing();
    const removal = emitRemoval();
    inspectionGate = null;
    openGate();
    await removal;
    await expectCleaned();
    await recreateMissing();
    for (const subscription of subscriptions)
      if (subscription.event === "realtime:connection")
        subscription.callback({
          state: "connected",
          reconnected: true,
          reconnectDelayMs: null,
        });
    await expectCleaned();
    for (const name of ["kept", "unknown"])
      expect(await fs.readFile(path.join(root, name, "bb.db"), "utf8")).toBe(
        "development data",
      );
    expect(
      (
        await host.harness.behavior.runCli([
          "retention",
          "--delete-dev-data-on-checkout-removal",
          "false",
          "--save",
          "--yes",
        ])
      ).exitCode,
    ).toBe(0);
    await fs.rm(checkout, { recursive: true });
    await host.harness.behavior.runSchedule("development-storage-cleanup");
    expect(await fs.readFile(path.join(root, "kept", "bb.db"), "utf8")).toBe(
      "development data",
    );
  } finally {
    await host.harness.lifecycle.dispose();
    await worker.experimental_dispose();
  }
});

it.each([
  [["C:/Work/Repo"], "c:\\work\\repo\\"],
  [["//SERVER/SHARE/Repo"], "\\\\server\\share\\repo"],
  [["relative/repo", "C:/Work/Repo"], "c:\\work\\repo"],
])(
  "protects a checkout acquired after scanning: %s",
  async (ownedPaths, scannedPath) => {
    const remove = vi.fn(async () => {
      throw new Error("Must not remove a live checkout");
    });
    const host = createFakePluginHost({
      pluginId: "storage-retention",
      experimental_hostEntry: true,
      experimental_callHostRpc: remove,
      sdk: {
        hosts: {
          get: async () =>
            makeHostResponse({
              id: "host_test",
              type: "persistent",
              status: "connected",
            }),
        },
        environments: { list: async () => [] },
        projects: {
          list: async () => [
            {
              sources: ownedPaths.map((path) => ({
                hostId: "host_test",
                path,
              })),
            },
          ],
        },
      },
    });
    plugin(host.bb);
    try {
      host.bb.storage
        .database()
        .prepare("INSERT INTO scans (host_id, result_json) VALUES (?, ?)")
        .run(
          "host_test",
          JSON.stringify({
            scannedAt: Date.now(),
            entries: [],
            worktrees: [],
            externalWorktrees: [
              {
                projectId: "project",
                repositoryPath: "C:\\repo",
                path: scannedPath,
                branch: "feature",
                locked: false,
                lastActivityAt: null,
                sizeBytes: 1,
              },
            ],
          }),
        );
      expect(
        await host.harness.callRpc("startRemoveExternalWorktree", {
          hostId: "host_test",
          path: scannedPath,
          force: true,
        }),
      ).toEqual({ state: "skipped", reasons: ["inUseByBb"] });
      expect(remove).not.toHaveBeenCalled();
    } finally {
      await host.harness.lifecycle.dispose();
    }
  },
);

it("refuses to clear storage containing a live Windows workspace with different casing", async () => {
  const worker = vi.fn(async () => {
    throw new Error("Must not discard a live workspace");
  });
  const host = createFakePluginHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: worker,
    sdk: {
      hosts: {
        get: async () => ({
          ...makeHostResponse({
            id: "host_test",
            type: "persistent",
            status: "connected",
          }),
          threadStorageRootPath: "C:\\Storage",
        }),
      },
      threads: {
        get: async () =>
          makeThreadResponse({
            id: "thr_owner",
            status: "idle",
            environmentId: "env_live",
          }),
        list: async () => [
          makeThreadResponse({
            id: "thr_owner",
            status: "idle",
            environmentId: "env_live",
          }),
        ],
        storageLocation: async () => ({ hostId: "host_test" }),
      },
      environments: {
        list: async () => [
          {
            id: "env_live",
            heldBy: null,
            path: "c:/storage/THR_OWNER/repo",
            status: "ready",
            lifecycle: { teardown: null },
          },
        ],
      },
    },
  });
  plugin(host.bb);
  try {
    await expect(
      host.harness.callRpc("clearThread", { threadId: "thr_owner" }),
    ).rejects.toThrow("contains the workspace");
    expect(worker).not.toHaveBeenCalled();
  } finally {
    await host.harness.lifecycle.dispose();
  }
});

it("recovers interrupted checkouts without uncommitted changes and explains the ones it keeps", async () => {
  type Environment = Awaited<
    ReturnType<BbPluginApi["sdk"]["environments"]["list"]>
  >[number];
  const interrupted = {
    needsRecovery: true,
    message:
      "Needs recovery: Environment hook outcome is unknown after interruption.",
  };
  const leftover = (
    id: string,
    teardown: { needsRecovery: boolean; message: string },
    additionalPaths: Environment["additionalPaths"] = [],
  ): Environment => ({
    id,
    name: null,
    projectId: "proj_work",
    hostId: "host_test",
    path: `/worktrees/${id}`,
    additionalPaths,
    isGitRepo: true,
    isWorktree: false,
    branchName: id,
    baseBranch: "main",
    defaultBranch: "main",
    mergeBaseBranch: "main",
    status: "error",
    environmentProviderId: "bb--environment-git-worktree",
    environmentProviderSelection: null,
    environmentProviderInstanceKey: null,
    lifecycle: {
      phase: "teardown",
      retireAt: 1,
      teardown: {
        status: "failed",
        attempt: teardown.needsRecovery ? 5 : 1,
        ...teardown,
      },
    },
    hostLifecycle: "active",
    managed: true,
    heldBy: null,
    statusMessage: null,
    workspaceProvisionType: "managed-worktree",
    createdAt: 0,
    updatedAt: 0,
  });
  const cleaned: { environmentId: string; recover: boolean | undefined }[] = [];
  const host = createFakePluginHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method !== "inspectCheckouts")
        throw new Error("Unexpected host method");
      const { paths } = hostStorageContract.inspectCheckouts.input.parse(
        call.input,
      );
      return {
        checkouts: paths.map((path) =>
          path.endsWith("env_dirty")
            ? { path, state: "changed", changedFileCount: 2 }
            : path.endsWith("/api")
              ? { path, state: "changed", changedFileCount: 3 }
              : { path, state: "clean" },
        ),
      };
    },
    sdk: {
      hosts: {
        get: async () =>
          makeHostResponse({ id: "host_test", status: "connected" }),
      },
      environments: {
        list: async () => [
          leftover("env_clean", interrupted),
          leftover("env_dirty", interrupted),
          leftover("env_dirty_folder", interrupted, [
            { path: "/worktrees/env_dirty_folder/api", replaces: "/code/api" },
          ]),
          leftover("env_old_daemon", interrupted),
          leftover("env_failed", {
            needsRecovery: false,
            message: "git worktree remove failed",
          }),
          leftover("env_raced", {
            needsRecovery: false,
            message: "git worktree remove failed",
          }),
        ],
        experimental_cleanup: async ({ environmentId, recover }) => {
          cleaned.push({ environmentId, recover });
          if (environmentId === "env_old_daemon")
            throw new Error(
              "HTTP 409: Recovery refused: process inspection is unavailable on this host",
            );
          if (environmentId === "env_raced")
            throw new experimental_BbHttpError({
              status: 409,
              code: "environment_needs_recovery",
              message:
                "Needs recovery. Inspect the workspace, then run bb environment cleanup env_raced --recover.",
              body: null,
            });
          return null;
        },
      },
      threads: { list: async () => [] },
    },
  });
  try {
    plugin(host.bb);
    await expect(
      host.harness.callRpc("retryWorktreeCleanup", {
        hostId: "host_test",
        includeUncommitted: false,
      }),
    ).resolves.toEqual({
      retriedCount: 2,
      failed: [],
      kept: [
        {
          environmentId: "env_dirty",
          message: "Kept because it has 2 uncommitted changes",
        },
        {
          environmentId: "env_dirty_folder",
          message: "Kept because it has 3 uncommitted changes",
        },
        {
          environmentId: "env_old_daemon",
          message:
            "Kept because this machine’s BB can’t check for running programs yet; update BB on this machine",
        },
        {
          environmentId: "env_raced",
          message:
            "Cleanup was interrupted. BB removes it once nothing is running in it and it has no uncommitted changes",
        },
      ],
    });
    expect(cleaned).toEqual([
      { environmentId: "env_clean", recover: true },
      { environmentId: "env_old_daemon", recover: true },
      { environmentId: "env_failed", recover: false },
      { environmentId: "env_raced", recover: false },
    ]);
    cleaned.length = 0;
    await host.harness.callRpc("retryWorktreeCleanup", {
      hostId: "host_test",
      includeUncommitted: true,
    });
    expect(cleaned.map((call) => call.environmentId)).toContain("env_dirty");
  } finally {
    await host.harness.dispose();
  }
});

it("limits scheduled leftover-worktree-recovery to interrupted cleanups and skips permanent needs-recovery failures", async () => {
  type Environment = Awaited<
    ReturnType<BbPluginApi["sdk"]["environments"]["list"]>
  >[number];
  const makeLeftover = (
    id: string,
    teardown: { needsRecovery: boolean; message: string },
  ): Environment => ({
    id,
    name: null,
    projectId: "proj_work",
    hostId: "host_test",
    path: `/worktrees/${id}`,
    additionalPaths: [],
    isGitRepo: false,
    isWorktree: false,
    branchName: null,
    baseBranch: null,
    defaultBranch: null,
    mergeBaseBranch: null,
    status: "error",
    environmentProviderId: "bb--environment-personal-workspace",
    environmentProviderSelection: null,
    environmentProviderInstanceKey: null,
    lifecycle: {
      phase: "teardown",
      retireAt: null,
      teardown: {
        status: "failed",
        attempt: 5,
        ...teardown,
      },
    },
    hostLifecycle: "active",
    managed: true,
    heldBy: null,
    statusMessage: null,
    workspaceProvisionType: "personal",
    createdAt: 0,
    updatedAt: 0,
  });
  const cleaned: { environmentId: string; recover: boolean | undefined }[] = [];
  const host = createFakePluginHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method !== "inspectCheckouts")
        throw new Error(`Unexpected host method ${call.method}`);
      const { paths } = hostStorageContract.inspectCheckouts.input.parse(
        call.input,
      );
      return {
        checkouts: paths.map((path) => ({ path, state: "clean" })),
      };
    },
    sdk: {
      hosts: {
        list: async () => [
          makeHostResponse({ id: "host_test", status: "connected" }),
        ],
        get: async () =>
          makeHostResponse({ id: "host_test", status: "connected" }),
      },
      environments: {
        list: async () => [
          makeLeftover("env_interrupted", {
            needsRecovery: true,
            message:
              "Needs recovery: Environment hook outcome is unknown after interruption. Inspect the workspace, then run bb environment cleanup env_interrupted --recover.",
          }),
          makeLeftover("env_eacces", {
            needsRecovery: true,
            message:
              "Needs recovery: EACCES: permission denied, unlink '/workspaces/thr_x/.module-cache/go.mod'. Inspect the workspace, then run bb environment cleanup env_eacces --recover.",
          }),
        ],
        experimental_cleanup: async ({ environmentId, recover }) => {
          cleaned.push({ environmentId, recover });
          return null;
        },
      },
      threads: { list: async () => [] },
    },
  });
  try {
    plugin(host.bb);
    await host.harness.behavior.runSchedule("leftover-worktree-recovery");
    expect(cleaned).toEqual([
      { environmentId: "env_interrupted", recover: true },
    ]);

    cleaned.length = 0;
    await host.harness.callRpc("retryWorktreeCleanup", {
      hostId: "host_test",
      includeUncommitted: false,
    });
    expect(cleaned).toEqual([
      { environmentId: "env_interrupted", recover: true },
      { environmentId: "env_eacces", recover: true },
    ]);
  } finally {
    await host.harness.dispose();
  }
});

it("clears already archived threads when deleting storage on archive is turned on", async () => {
  const threads = [
    makeThreadResponse({ id: "thr_archived", status: "idle", archivedAt: 1 }),
    makeThreadResponse({
      id: "thr_pinned",
      status: "idle",
      archivedAt: 1,
      pinnedAt: 1,
    }),
    makeThreadResponse({ id: "thr_active", status: "idle" }),
  ];
  const discarded: string[] = [];
  const host = createFakePluginHost({
    pluginId: "storage-retention",
    experimental_hostEntry: true,
    experimental_callHostRpc: async (call) => {
      if (call.method === "homeDirectory") return "/missing-home";
      if (call.method === "capacity")
        return { totalBytes: 10000, freeBytes: 5000 };
      if (call.method === "measure")
        return {
          targets: [
            {
              outcome: "measured",
              path: "/storage",
              sizeBytes: 3000,
              children: threads.map((thread) => ({
                name: thread.id,
                sizeBytes: 1000,
                empty: false,
              })),
            },
          ],
          largeFiles: [],
        };
      if (call.method === "discard") {
        const { names } = hostStorageContract.discard.input.parse(call.input);
        discarded.push(...names);
        return { removed: names };
      }
      throw new Error(`Unexpected host method ${call.method}`);
    },
    sdk: {
      projects: { list: async () => [] },
      hosts: {
        list: async () => [
          makeHostResponse({ id: "host_test", status: "connected" }),
        ],
        get: async ({ hostId }) => ({
          ...makeHostResponse({ id: hostId, status: "connected" }),
          threadStorageRootPath: "/storage",
        }),
      },
      threads: {
        list: async (input) =>
          threads.filter(
            (thread) =>
              input?.threadIds === undefined ||
              input.threadIds.includes(thread.id),
          ),
        get: async ({ threadId }) =>
          threads.find((thread) => thread.id === threadId)!,
      },
      environments: { list: async () => [] },
    },
  });
  try {
    plugin(host.bb);
    await host.harness.callRpc("scanHost", { hostId: "host_test" });
    await expect
      .poll(
        async () =>
          hostStorageResponseSchema.parse(
            await host.harness.callRpc("host", { hostId: "host_test" }),
          ).report?.threadsWithStorageCount,
      )
      .toBe(3);
    expect(discarded).toEqual([]);
    await host.harness.callRpc("configure", {
      archiveAfterDays: null,
      deleteAfterDays: null,
      deleteStorageOnArchive: true,
      deleteDevDataOnCheckoutRemoval: false,
    });
    await expect.poll(() => discarded).toEqual(["thr_archived"]);
  } finally {
    await host.harness.dispose();
  }
});
