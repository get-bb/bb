import { definePlugin, type Context } from "@get-bb/plugin-sdk/next";
import { limits } from "./configuration.js";
import { concurrencyLimitHostContract } from "./contract.js";
import { createCapacityPolicy } from "./policy.js";
export { MAX_REASON_LENGTH } from "./policy.js";

const CAPACITY_FREED_EVENTS = [
  "thread/idle",
  "thread/failed",
  "thread/archived",
  "thread/deleted",
] as const;

const inject = [
  "storage",
  "logger",
  "cli",
  "background",
  "hosts",
  "threads",
  "message/beforeDispatch",
] as const;
const provides = { limits };
export default definePlugin({ inject, provides, apply: register });
async function register(ctx: Context<typeof inject, typeof provides>) {
  const hostClient = ctx.remote.host(concurrencyLimitHostContract);
  const policy = await createCapacityPolicy({
    kv: ctx.storage.kv,
    cli: ctx.cli,
    list: () => ctx.hosts.list(),
    lifecycle: (signal) => ctx.hosts.list({ signal }),
    capacity: (hostId, signal) =>
      hostClient.getCapacity(null, { hostId, signal }),
    changed: () => {
      publication.refresh("configuration");
      return ctx.emit("limits/changed", {});
    },
    running: () => ctx.threads.listRunning(),
    recheck: () => ctx.threads.queue.recheck(),
    warn: (message) => ctx.logger.warn(message),
  });
  const publication = ctx.provide("limits", {
    configuration: { read: policy.readConfiguration },
    update: policy.update,
  });

  ctx.background.service("capacity-detector", async ({ signal }) => {
    const unsubscribe = ctx.on(
      "host/changed",
      (event) => {
        if (event.type === "reconnected") {
          policy.hostChanged(signal);
          return;
        }
        if (
          !event.changes.some(
            (change) =>
              change === "host-connected" || change === "host-disconnected",
          )
        )
          return;
        policy.hostChanged(signal, event.id);
      },
      { signal },
    );
    try {
      await policy.run(signal);
    } finally {
      unsubscribe();
    }
  });
  for (const event of CAPACITY_FREED_EVENTS) {
    ctx.on(event, async () => {
      await ctx.threads.queue.recheck();
    });
  }

  ctx.on("message/beforeDispatch", policy.dispatch);
}
