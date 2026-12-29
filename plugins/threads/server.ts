import { AiServices } from "@get-bb/plugin";
import {
  MessageDelivery,
  MessageQueue,
  ThreadTitles,
} from "@get-bb/plugin/bb-only";
import { Database, ThreadWrites } from "@get-bb/plugin/bb-only/tables";
import { definePlugin } from "@get-bb/plugin/server";
import { createContext } from "./queue/context.js";
import { createQueue } from "./queue/queue.js";
import { queuedThreadMessages } from "./queue/table.js";
import { createTitles, type TitleAi } from "./titles.js";

export default definePlugin({
  inject: [Database, MessageDelivery, ThreadWrites],
  optional: [AiServices],
  provides: [MessageQueue, ThreadTitles],
  apply(ctx) {
    const queue = createQueue(
      createContext({
        db: ctx.database.open(queuedThreadMessages),
        delivery: ctx.messageDelivery,
        log: ctx.log,
      }),
    );
    ctx.on("thread-writes/turnRequested", queue.turnRequested);
    ctx.on("thread-writes/rewound", queue.rewound);
    ctx.provide(MessageQueue, queue.service);
    ctx.effect(() => {
      queue.catchUp();
      return queue.showAll;
    });
    let ai: TitleAi | undefined;
    ctx.inject([AiServices], ({ aiServices }) => {
      ai = aiServices;
      return () => (ai = undefined);
    });
    ctx.provide(
      ThreadTitles,
      createTitles(() => ai),
    );
  },
});
