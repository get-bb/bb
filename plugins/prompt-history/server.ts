import { Threads } from "@get-bb/plugin";
import { PromptHistory } from "@get-bb/plugin/experimental";
import { definePlugin } from "@get-bb/plugin/server";
import { Database, ThreadWrites } from "@get-bb/plugin/tables";
import { createHistory } from "./history.js";
import { HistoryStore } from "./store.js";
import { entries } from "./table.js";

export default definePlugin({
  inject: [Database, Threads, ThreadWrites],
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
    );
    ctx.on("thread-writes/messageSent", history.record);
    ctx.on("thread-writes/rewound", history.rewind);
    ctx.provide(PromptHistory, history.service);
  },
});
