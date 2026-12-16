import { definePlugin } from "@get-bb/plugin/server";
import { createCapacityPolicy } from "../../../plugins/concurrency-limit/policy.js";
import { Limits, serverServices } from "./api.js";

export default definePlugin({
  ...serverServices,
  async apply(ctx) {
    const policy = await createCapacityPolicy({
      kv: ctx.storageKv,
      cli: ctx.cli,
      list: ctx.hosts.list,
      lifecycle: () => ctx.hosts.lifecycle(),
      capacity: (hostId, signal) =>
        ctx.concurrencyLimitCapacity.getCapacity(hostId, { signal }),
      changed: () => {
        published.refresh("configuration");
        return published.emit("changed", {});
      },
      running: ctx.threads.listRunning,
      recheck: ctx.threads.recheckQueue,
      warn: ctx.log.warn,
    });
    const published = ctx.provide(Limits, {
      configuration: policy.readConfiguration,
      update: policy.update,
    });
    for (const name of [
      "threads/idle",
      "threads/failed",
      "threads/archived",
      "threads/deleted",
    ] as const) {
      ctx.on(name, async () => {
        await ctx.threads.recheckQueue();
      });
    }
    ctx.on("threads/beforeDispatch", policy.dispatch);
    ctx.background.service("capacity-detector", async (run) => {
      run.effect(() =>
        ctx.on("hosts/changed", (event) => {
          if (event.type !== "updated")
            policy.hostChanged(run.signal, event.hostId);
        }),
      );
      await policy.run(run.signal);
    });
  },
});
