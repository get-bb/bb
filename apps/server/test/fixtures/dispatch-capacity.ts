import { definePlugin } from "@get-bb/plugin/server";
import { Threads } from "@get-bb/plugin/threads";

export default definePlugin({
  inject: [Threads],
  settings: {
    max: { type: "number", label: "Capacity", default: 0 },
    policy: { type: "string", label: "Policy", default: "capacity" },
  },
  apply(ctx) {
    ctx.on("threads/beforeDispatch", async ({ thread, host, attempt }) => {
      if (
        attempt === "join-turn" ||
        thread.status === "active" ||
        thread.status === "starting"
      )
        return { action: "proceed" };
      if (ctx.settings.policy === "reject")
        return { action: "reject", message: "Not now" };
      if (ctx.settings.policy === "invalid")
        return JSON.parse('{"action":"wait"}');
      const running = await ctx.threads.listRunning();
      const count = running.filter((row) => row.hostId === host?.id).length;
      return count >= ctx.settings.max
        ? {
            action: "wait",
            reason: "Capacity " + count + "/" + ctx.settings.max,
          }
        : { action: "proceed" };
    });
    ctx.settings.onChange((next, previous) => {
      if (next.max !== previous.max) void ctx.threads.recheckQueue();
    });
    ctx.on("threads/idle", async () => {
      await ctx.threads.recheckQueue();
    });
  },
});
