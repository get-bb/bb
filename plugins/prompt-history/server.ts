import { People, Threads } from "@get-bb/plugin";
import { PromptHistory } from "@get-bb/plugin/experimental";
import { definePlugin } from "@get-bb/plugin/server";
import { Database, ThreadWrites } from "@get-bb/plugin/bb-only/tables";
import { createHistory } from "./history.js";
import { HistoryStore } from "./store.js";
import { entries } from "./table.js";

export default definePlugin({
  inject: [Database, People, Threads, ThreadWrites],
  provides: [PromptHistory],
  apply(ctx) {
    const history = createHistory(
      new HistoryStore(ctx.database.open(entries)),
      async (threadId) => {
        try {
          return await ctx.threads.queue.list(threadId);
        } catch (error) {
          ctx.log.warn(`could not read the waiting messages: ${String(error)}`);
          return [];
        }
      },
      async () => {
        // A plugin that asks on its own works for the owner.
        const person =
          (await ctx.people.me()) ??
          (await ctx.people.list()).find(({ isOwner }) => isOwner);
        if (person === undefined) throw new Error("This bb has no owner");
        return person;
      },
    );
    ctx.on("thread-writes/messageSent", history.record);
    ctx.on("thread-writes/rewound", history.rewind);
    ctx.provide(PromptHistory, history.service);
  },
});
