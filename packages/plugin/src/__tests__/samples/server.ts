import { z } from "zod";
import {
  defineService,
  Hosts,
  local,
  method,
  Storage,
  Threads,
} from "../../index.js";
import { definePlugin } from "../../server.js";
import { Awake, Links, Tasks, type NewTask, type Task } from "./tasks-api.js";

type TaskRow = z.infer<typeof Task>;
declare function openTasksDb(storage: { sqlite(): unknown }): {
  get(id: string): TaskRow | null;
  countOpen(): number;
  insert(input: z.infer<typeof NewTask>): TaskRow;
};
declare function openLinksDb(): {
  blockers(id: string): string[];
  prune(id: string): void;
};

export const tasks = definePlugin({
  inject: [Storage],
  provides: [Tasks],
  apply(ctx) {
    const db = openTasksDb(ctx.storage);
    const provided = ctx.provide(Tasks, {
      get: (id) => db.get(id),
      openCount: () => db.countOpen(),
      async create(input, call) {
        ctx.log.info(call.plugin);
        const task = db.insert(input);
        provided.refresh("openCount");
        provided.refresh("get", task.id);
        await provided.emit("changed", { id: task.id });
        return task;
      },
    });
    // @ts-expect-error Tasks has no such event
    void provided.emit("removed", { id: "x" });
    // @ts-expect-error the payload is checked
    void provided.emit("changed", { taskId: "x" });
  },
});

export const limit = definePlugin({
  inject: [Threads],
  settings: {
    max: { type: "number", label: "Threads running at once", default: 4 },
    apiKey: { type: "string", label: "Key", required: true },
    note: { type: "string", label: "Note" },
  },
  apply(ctx) {
    ctx.on("threads/beforeDispatch", async () => {
      const running = await ctx.threads.listRunning();
      return running.length < ctx.settings.max
        ? { action: "proceed" }
        : { action: "wait", reason: `${ctx.settings.max} threads running` };
    });
    ctx.on("threads/idle", () => ctx.threads.recheckQueue());
    const key: string = ctx.settings.apiKey;
    // @ts-expect-error a setting without a default can be missing
    const note: string = ctx.settings.note;
    ctx.log.info([key, note].join());
    // @ts-expect-error wrong hook answer
    ctx.on("threads/beforeDispatch", () => ({ action: "nope" }));
    // @ts-expect-error unknown event
    ctx.on("threads/nope", () => {});
    // @ts-expect-error not injected
    ctx.on("tasks/changed", () => {});
    // @ts-expect-error not injected
    ctx.log.info(String(ctx.tasks));
  },
});

export const awake = definePlugin({
  inject: [Hosts, Awake],
  apply(ctx) {
    ctx.on("hosts/changed", async (change) => {
      if (change.type === "reconnected" || change.id === undefined) return;
      const { supported } = await ctx.keepAwakeMachine.setEnabled(change.id, {
        enabled: true,
      });
      ctx.log.info(String(supported));
    });
    ctx.on("keep-awake/machine/changed", ({ enabled }, { hostId }) =>
      ctx.log.info(`${hostId} ${enabled}`),
    );
    // @ts-expect-error a machine call starts with the machine id
    void ctx.keepAwakeMachine.setEnabled({ enabled: true });
  },
});

export const dependencies = definePlugin({
  inject: [Storage, Tasks],
  provides: [Links],
  apply(ctx) {
    const db = openLinksDb();
    const links = ctx.provide(Links, {
      blockers: (taskId) => db.blockers(taskId),
    });
    ctx.on("tasks/changed", async ({ id }) => {
      if ((await ctx.tasks.get(id)) !== null) return;
      db.prune(id);
      links.refresh("blockers");
    });
  },
});

export const optional = definePlugin({
  optional: [Tasks],
  apply(ctx) {
    ctx.inject([Tasks], (child) => {
      void child.tasks.create({ projectId: "p", title: "t" });
      child.on("tasks/changed", ({ id }) => ctx.log.info(id));
    });
    // @ts-expect-error optional services are only on the child
    ctx.log.info(String(ctx.tasks));
    // @ts-expect-error Links is not in optional
    ctx.inject([Links], () => {});
  },
});

export const Usage = defineService("provider-usage", {
  register: local<(source: { id: string; list(): number[] }) => void>(),
  total: method({ output: z.number() }),
});
export const usage = definePlugin({
  provides: [Usage],
  apply(ctx) {
    const sources = new Map<string, () => number[]>();
    ctx.provide(Usage, (caller) => ({
      register(source) {
        sources.set(source.id, source.list);
        caller.signal.addEventListener("abort", () =>
          sources.delete(source.id),
        );
      },
      total: () => [...sources.values()].flatMap((list) => list()).length,
    }));
  },
});
export const pooled = definePlugin({
  inject: [Usage],
  apply(ctx) {
    ctx.providerUsage.register({ id: "pool", list: () => [1] });
  },
});
