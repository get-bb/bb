import {
  Composer,
  defineService,
  event,
  Interactions,
  local,
  method,
  Shell,
  state,
  Storage,
  Threads,
  ThreadsView,
} from "@get-bb/plugin";
import {
  definePlugin as defineApp,
  useObserve,
  useService,
} from "@get-bb/plugin/app";
import { definePlugin as defineHost } from "@get-bb/plugin/host";
import { definePlugin } from "@get-bb/plugin/server";
import { z } from "zod";
import * as mini from "zod/mini";

const Tasks = defineService("tasks", {
  read: method({ input: z.number(), output: z.string() }),
  mini: method({
    input: mini.object({ name: mini.string() }),
    output: mini.object({ ok: mini.boolean() }),
  }),
  count: state({ output: z.number() }),
  hidden: local<() => Promise<void>>(),
  changed: event(z.object({ id: z.number() })),
});
const Machine = defineService(
  "tasks/machine",
  { scan: method({ input: z.string(), output: z.number() }) },
  { on: "host" },
);

export const server = definePlugin({
  inject: [Storage, Threads, Machine],
  provides: [Tasks],
  apply(ctx) {
    const id: string = ctx.pluginId;
    const stop = ctx.on(
      "threads/idle",
      ({ thread }) => ctx.log.info(thread.id),
      {
        signal: ctx.signal,
      },
    );
    stop();
    // @ts-expect-error a context is read-only
    ctx.pluginId = "other";
    // @ts-expect-error the listener gets the thread
    ctx.on("threads/idle", (thread: string) => ctx.log.info(thread));
    // @ts-expect-error a machine call starts with the machine
    void ctx.tasksMachine.scan("/");
    const tasks = ctx.provide(Tasks, {
      read: (value) => id + value.toFixed(),
      mini: ({ name }) => ({ ok: name.length > 0 }),
      count: () => 1,
      hidden: async () => {},
    });
    void tasks.emit("changed", { id: 1 });
    // @ts-expect-error the payload is checked
    void tasks.emit("changed", { id: "1" });
  },
});

export const consumer = definePlugin({
  optional: [Tasks],
  apply(ctx) {
    ctx.inject([Tasks], (child) => {
      child.on("tasks/changed", async ({ id }) => {
        const text: string = await child.tasks.read(id);
        const { ok }: { ok: boolean } = await child.tasks.mini({ name: text });
        ctx.log.info(text + String(ok));
      });
      // @ts-expect-error the input is checked
      void child.tasks.read("1");
    });
    // @ts-expect-error an optional service is only on the child
    ctx.log.info(ctx.tasks);
  },
});

export const host = defineHost({
  provides: [Machine],
  apply(ctx) {
    ctx.provide(Machine, { scan: (path) => path.length });
    // @ts-expect-error a machine entry has no database
    ctx.log.info(ctx.storage);
  },
});

const pick = {
  id: "pick",
  input: z.object({ title: z.string() }),
  output: z.object({ picked: z.boolean() }),
};
function Page() {
  const tasks = useService(Tasks);
  const count = useObserve(tasks.count());
  // @ts-expect-error a local member is not there in the app
  tasks.hidden();
  return <p>{count.status === "ready" ? count.data.toFixed() : "-"}</p>;
}
export const app = defineApp({
  inject: [Composer, Interactions, Shell, Tasks, Threads, ThreadsView],
  apply({ composer, interactions, on, shell, threads, threadsView }) {
    on("tasks/changed", ({ id }) => void id.toFixed());
    // @ts-expect-error the app does not hear bb's own events
    on("threads/idle", () => {});
    // @ts-expect-error only a server entry can do this
    threads.recheckQueue();
    shell.navPanel.add({
      id: "tasks",
      path: "tasks",
      title: "Tasks",
      icon: "ListTodo",
      component: Page,
    });
    shell.sidebarFooter
      .add({
        kind: "disclosure",
        id: "notes",
        label: "Notes",
        icon: "Settings",
        component: ({ dismiss }) => <button onClick={dismiss}>Close</button>,
      })
      .toggle();
    const details = shell.sidebarFooter.add({
      kind: "action",
      id: "details",
      label: "Details",
      icon: "Settings",
      onActivate(input) {
        input.openPluginDetails();
        // @ts-expect-error an action injects what it needs
        input.sdk.threads();
      },
    });
    // @ts-expect-error an action has nothing to open
    details.open();
    shell.codeFenceRenderer.add({
      id: "block",
      languages: ["demo"],
      component: ({ status, code }) => (status === "closed" ? code : null),
    });
    composer.command.add({
      id: "find",
      title: "Find",
      run(input) {
        input.composer.openPopup("find");
        // @ts-expect-error the composer has bb's own names
        input.composer.experimental_openPopup("find");
      },
    });
    composer.customization.add({
      id: "add",
      plusMenu: [
        {
          id: "add",
          label: "Add",
          run: (input) => input.composer.replace((draft) => draft),
        },
      ],
    });
    threadsView.action.add({
      id: "open",
      title: "Open",
      group: "links",
      icon: "Bell",
      useData: (input) => new Set(input.threads.map(({ id }) => id)),
      item({ data, thread }) {
        data.has(thread.id);
        // @ts-expect-error the data keeps its type
        data.has(42);
        return null;
      },
    });
    interactions.render(pick, {
      component: ({ interaction, submit }) => (
        <button onClick={() => void submit({ picked: true })}>
          {interaction.payload.title}
        </button>
      ),
    });
  },
});
