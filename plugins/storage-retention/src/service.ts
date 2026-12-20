import type { RetentionContext } from "./server.js";
import { readThreads } from "./sdk-data.js";
import { policySchema, runSchema, type Policy, type Run } from "./contract.js";
import type { ColdStorage } from "./cold-storage.js";
import { selectCandidates } from "./policy.js";

const DEFAULT_POLICY: Policy = {
  archiveAfterDays: null,
  coldStoreAfterDays: null,
  deleteAfterDays: null,
  deleteStorageOnArchive: false,
  deleteDevDataOnCheckoutRemoval: false,
};
const BATCH_LIMIT = 50;

export function createService(
  ctx: Pick<RetentionContext, "signal" | "threads" | "storage" | "logger">,
  coldStorage: ColdStorage,
  updated: (policyChanged: boolean) => void,
) {
  let running = false;
  function requireActive() {
    if (ctx.signal.aborted)
      throw new Error("Storage & retention plugin is disabled.");
  }
  async function readPolicy() {
    const stored = await ctx.storage.kv.get("policy");
    return stored === null || stored === undefined
      ? DEFAULT_POLICY
      : policySchema.parse(stored);
  }
  async function state() {
    const [policy, lastRun] = await Promise.all([
      readPolicy(),
      ctx.storage.kv.get("lastRun"),
    ]);
    return {
      policy,
      lastRun: lastRun == null ? null : runSchema.parse(lastRun),
    };
  }
  async function candidates(policy: Policy, signal?: AbortSignal) {
    const threads = await readThreads(ctx, signal);
    signal?.throwIfAborted();
    return selectCandidates(threads, policy, Date.now());
  }
  async function preview(policy: Policy, signal?: AbortSignal) {
    requireActive();
    const result = await candidates(policy, signal);
    const count = (groups: typeof result.archive) =>
      new Set(groups.flatMap((group) => group.memberIds)).size;
    return {
      archiveCount: count(result.archive),
      coldStoreCount: count(result.coldStore),
      deleteCount: count(result.delete),
    };
  }
  async function configure(policy: Policy) {
    requireActive();
    await ctx.storage.kv.set("policy", policySchema.parse(policy));
    updated(true);
    return state();
  }
  async function sweep() {
    if (running || ctx.signal.aborted) return;
    running = true;
    try {
      await coldStorage.reconcile();
      const policy = await readPolicy();
      if (
        policy.archiveAfterDays === null &&
        policy.coldStoreAfterDays === null &&
        policy.deleteAfterDays === null
      )
        return;
      const selected = await candidates(policy);
      const run: Run = {
        ranAt: Date.now(),
        archivedCount: 0,
        coldStoredCount: 0,
        deletedCount: 0,
        failedCount: 0,
      };
      for (const action of ["archive", "coldStore", "delete"] as const) {
        for (const candidate of selected[action].slice(0, BATCH_LIMIT)) {
          if (ctx.signal.aborted) return;
          const current = await readPolicy();
          if (ctx.signal.aborted) return;
          if (
            current.archiveAfterDays !== policy.archiveAfterDays ||
            current.coldStoreAfterDays !== policy.coldStoreAfterDays ||
            current.deleteAfterDays !== policy.deleteAfterDays
          )
            break;
          try {
            const threads = await readThreads(ctx);
            const fresh = selectCandidates(threads, current, Date.now())[
              action
            ].find((entry) => entry.rootId === candidate.rootId);
            if (ctx.signal.aborted) return;
            if (fresh === undefined) continue;
            if (action === "archive") {
              const result = await ctx.threads.archive(candidate.rootId);
              run.archivedCount += result.archivedThreadIds.length;
            } else if (action === "coldStore") {
              const thread = threads.find(
                (entry) => entry.id === candidate.rootId,
              );
              if (thread === undefined) continue;
              await coldStorage.store(thread, threads);
              run.coldStoredCount += 1;
            } else {
              await ctx.threads.delete(candidate.rootId, {
                childThreadsConfirmed: true,
              });
              run.deletedCount += fresh.memberIds.length;
            }
          } catch (error) {
            if (ctx.signal.aborted) return;
            run.failedCount++;
            ctx.logger.warn(
              `Could not ${action === "coldStore" ? "move to cold storage" : action} ${candidate.rootId}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
      if (!ctx.signal.aborted) {
        await ctx.storage.kv.set("lastRun", run);
        updated(false);
      }
    } finally {
      running = false;
    }
  }
  return { state, preview, configure, sweep };
}
export type Service = ReturnType<typeof createService>;
