import {
  Background,
  Cli,
  Environments,
  Hosts,
  Projects,
  Server,
  Storage,
  Threads,
} from "@get-bb/plugin";
import { definePlugin, type ServerContext } from "@get-bb/plugin/server";
import { createStorage } from "./storage.js";

import { Retention, type Policy } from "./contract.js";
import { Machine } from "./host-contract.js";
import { createColdStorage } from "./cold-storage.js";
import { createService } from "./service.js";
import { registerCli } from "./cli.js";

const inject = [
  Background,
  Cli,
  Environments,
  Hosts,
  Machine,
  Projects,
  Server,
  Storage,
  Threads,
] as const;
const provides = [Retention] as const;
export type RetentionContext = ServerContext<typeof inject, typeof provides>;
export default definePlugin({ inject, provides, apply: register });
function register(ctx: RetentionContext) {
  function notify(event: "changed" | "policyChanged" | "coldChanged") {
    if (ctx.signal.aborted) return;
    void publication.emit(event, null).catch((error: unknown) => {
      if (!ctx.signal.aborted)
        ctx.log.warn(
          "Could not publish retention/" + event + ": " + String(error),
        );
    });
  }
  const changed = () => notify("changed");
  const coldStorage = createColdStorage(ctx, () => notify("coldChanged"));
  const service = createService(ctx, coldStorage, (policyChanged) => {
    if (ctx.signal.aborted) return;
    publication.refresh("policy");
    notify(policyChanged ? "policyChanged" : "changed");
  });
  ctx.on("threads/beforePurge", coldStorage.beforeDeleteFinalize);
  const devCleanupEnabled = async () =>
    (await service.state()).policy.deleteDevDataOnCheckoutRemoval;
  const cleanupEnabled = async () =>
    (await service.state()).policy.deleteStorageOnArchive;
  const storage = createStorage(
    ctx,
    changed,
    devCleanupEnabled,
    cleanupEnabled,
  );
  const configure = async (policy: Policy) => {
    const before = (await service.state()).policy.deleteStorageOnArchive;
    const state = await service.configure(policy);
    if (!before && state.policy.deleteStorageOnArchive)
      void storage.backfillArchivedStorage();
    return state;
  };
  ctx.on("environments/removed", ({ removal }) =>
    removal.hostId === null
      ? undefined
      : storage.cleanDevelopmentStorage(removal.hostId),
  );
  ctx.background.schedule(
    "development-storage-cleanup",
    "0 * * * *",
    storage.reconcileDevelopmentStorage,
  );
  ctx.background.service(
    "development-storage-recovery",
    async ({ signal, sleep }) => {
      const unsubscribe = ctx.on(
        "hosts/changed",
        (event) => {
          if (event.type === "reconnected") {
            void storage.reconcileDevelopmentStorage();
            return;
          }
          if (event.changes.includes("host-connected"))
            void (event.id === undefined
              ? storage.reconcileDevelopmentStorage()
              : storage.reconcileHostDevelopmentStorage(event.id));
          if (
            event.changes.includes("host-connected") ||
            event.changes.includes("host-disconnected")
          )
            changed();
        },
        { signal },
      );
      try {
        await storage.reconcileDevelopmentStorage();
        await sleep();
      } finally {
        unsubscribe();
      }
    },
  );
  ctx.on("threads/archived", async ({ thread }) => {
    if (
      thread.archivedAt === null ||
      thread.pinnedAt !== null ||
      !(await cleanupEnabled())
    )
      return;
    storage.queueArchivedStorage(thread.id, thread.archivedAt);
    await storage.clearPendingArchives(cleanupEnabled);
  });
  for (const event of ["threads/idle", "threads/failed"] as const)
    ctx.on(event, () => storage.clearPendingArchives(cleanupEnabled));
  for (const event of ["threads/unarchived", "threads/deleted"] as const)
    ctx.on(event, ({ thread }) => storage.cancelArchivedStorage(thread.id));
  ctx.background.schedule("archive-storage-cleanup", "* * * * *", () =>
    storage.clearPendingArchives(cleanupEnabled),
  );
  const publication = ctx.provide(Retention, {
    startEntryCleanup: async (input) => storage.startEntryCleanup(input),
    startCleanup: storage.startCleanup,
    hosts: () => storage.hosts(),
    host: storage.host,
    scanHost: storage.scanHost,
    scanAll: () => storage.scanAll(),
    removeOrphans: (input) => storage.removeOrphans(input),
    clearLargeFiles: storage.clearLargeFiles,
    startClearLargeFiles: storage.startClearLargeFiles,
    retryWorktreeCleanup: (input) =>
      storage.retryWorktreeCleanup({ ...input, interruptedOnly: false }),
    clearThread: storage.clearThread,
    clearArchivedFiles: storage.clearArchivedFiles,
    startClearArchivedFiles: storage.startClearArchivedFiles,
    removeDevInstances: (input) => storage.removeDevInstances(input),
    removeExternalWorktrees: (input) => storage.removeExternalWorktrees(input),
    startRemoveExternalWorktree: storage.startRemoveExternalWorktree,
    coldThreads: async (input) => coldStorage.list(input),
    restoreColdThread: ({ threadId }) => coldStorage.restore(threadId),
    deleteColdThread: ({ threadId }) => coldStorage.remove(threadId),
    policy: () => service.state(),
    preview: (policy, call) => service.preview(policy, call.signal),
    configure,
  });
  registerCli(ctx, { ...service, configure }, storage, coldStorage);
  ctx.background.schedule("retention", "0 * * * *", () => service.sweep());
  ctx.background.schedule("leftover-worktree-recovery", "15 * * * *", () =>
    storage.recoverInterruptedWorktrees(),
  );
  ctx.background.schedule("archived-storage-backfill", "30 * * * *", () =>
    storage.backfillArchivedStorage(),
  );
}
