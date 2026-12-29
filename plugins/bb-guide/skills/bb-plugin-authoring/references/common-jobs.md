# Common jobs with `@get-bb/plugin`

These are for the preview of the new API, not for a plugin on
`@get-bb/plugin-sdk`. One short example for each. Read
[plugin-api.md](plugin-api.md) first for how a plugin is put together. The
types in `node_modules/@get-bb/plugin/dist/` have every option.

## On the server

### Give agents a tool

```ts
import { Agents } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import { z } from "zod";

export default definePlugin({
  inject: [Agents],
  apply(ctx) {
    ctx.agents.tool({
      name: "roll_dice",
      description: "Roll a die and return the number.",
      input: z.object({ sides: z.number().int().min(2).max(100) }),
      async execute({ sides }, { threadId }) {
        ctx.log.info(`rolled in ${threadId}`);
        return String(1 + Math.floor(Math.random() * sides));
      },
    });
  },
});
```

Return text, or `{ content, isError: true }` when it fails.

### Add a command

```ts
import { Cli } from "@get-bb/plugin";
import { cliCommand, defineCli, definePlugin } from "@get-bb/plugin/server";

export default definePlugin({
  inject: [Cli],
  apply(ctx) {
    ctx.cli.register(
      defineCli({
        name: "notes",
        summary: "Read and write notes",
        commands: {
          add: cliCommand({
            summary: "Add a note",
            positionals: [
              { name: "text", description: "The note", required: true },
            ],
            options: {
              pinned: { type: "boolean", description: "Keep it on top" },
            },
            async run({ positionals, options }) {
              const where = options.pinned ? "on top" : "to the list";
              return {
                exitCode: 0,
                stdout: `Added "${positionals.text}" ${where}`,
              };
            },
          }),
        },
      }),
    );
  },
});
```

People and agents run `bb notes add "Ship it"`.

### Store data

```ts
import { Storage } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";

export default definePlugin({
  inject: [Storage],
  async apply(ctx) {
    await ctx.storage.kv.set("last-start", Date.now());

    const db = ctx.storage.sqlite();
    ctx.storage.migrate(db, [
      "CREATE TABLE notes (id TEXT PRIMARY KEY, text TEXT NOT NULL)",
    ]);
    db.prepare("INSERT OR REPLACE INTO notes VALUES (?, ?)").run("a", "Hello");
  },
});
```

`kv` holds JSON values up to 256 KB each. For more, use SQLite. Add new
statements to the end of the list in `migrate`, and never change an old one.

### Do something later, or all the time

```ts
import { Background } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";

export default definePlugin({
  inject: [Background],
  apply(ctx) {
    ctx.background.schedule("tidy", "0 3 * * *", async () => {
      ctx.log.info("Every night at three");
    });
    ctx.background.service("poll", async ({ signal }) => {
      while (!signal.aborted) {
        await fetch("https://example.com/feed", { signal });
        await new Promise((resolve) => setTimeout(resolve, 60_000));
      }
    });
  },
});
```

bb starts a service again when it throws.

### Hold or refuse a message

```ts
import { Threads } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";

export default definePlugin({
  inject: [Threads],
  settings: {
    paused: { type: "boolean", label: "Hold messages", default: false },
  },
  apply(ctx) {
    ctx.on("threads/beforeDispatch", () =>
      ctx.settings.paused
        ? { action: "wait", reason: "Messages are on hold" }
        : { action: "proceed" },
    );
    void ctx.threads.recheckQueue();
  },
});
```

`{ action: "reject", message }` refuses it. bb asks again when you call
`ctx.threads.recheckQueue()`.

To keep a copy of a deleted thread, answer `threads/beforePurge`. bb keeps the
thread's rows while you return `{ action: "wait" }`, and asks again by itself.

### Set something up once

`ctx.lifecycle.onInstall(handler)` of `Lifecycle` runs after a person installs the
plugin, not after an update or a restart.

## In the app

Each `add` takes an `id` that is unique in your plugin.

```tsx
import { Shell, ThreadsView } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";

const Page = () => <p>Notes</p>;
const Tab = () => <p>Notes for this thread</p>;
const About = () => <p>Notes are kept for 30 days.</p>;

export default definePlugin({
  inject: [Shell, ThreadsView],
  apply(ctx) {
    // A page, with a link in the left sidebar
    ctx.shell.navPanel.add({
      id: "notes",
      title: "Notes",
      icon: "FileText",
      path: "notes",
      component: Page,
    });
    // A tab in a thread's side panel, opened from New tab
    ctx.shell.tab.add({
      id: "notes",
      title: "Notes",
      icon: "FileText",
      context: { kind: "thread" },
      availability: "action",
      component: Tab,
    });
    // A section on the plugin's own settings page
    ctx.shell.settingsSection.add({
      id: "about",
      title: "About",
      component: About,
    });
    // A command in the palette, with a shortcut
    ctx.shell.command.add({
      id: "hello",
      title: "Say hello",
      defaultShortcut: { key: "h", mod: true, alt: true },
      run: () => ctx.log.info("Hello"),
    });
    // An entry in each thread's menu
    ctx.threadsView.action.add({
      id: "log",
      title: "Log this thread",
      icon: "FileText",
      group: "organize",
      item: ({ thread }) => ({
        label: "Log this thread",
        icon: "FileText",
        run: () => ctx.log.info(thread.id),
      }),
    });
  },
});
```

### Show a value that stays current

`useObserve` returns the same shape for every value: a state of a plugin, and
what `observe` of a bb service gives. `useEnvironment` and `useThreadStorageFiles`
return it too.

```tsx
import { Threads } from "@get-bb/plugin";
import { useObserve, useService } from "@get-bb/plugin/app";

function ThreadTitle({ threadId }: { threadId: string }) {
  const thread = useObserve(useService(Threads).observe(threadId));
  if (thread.status === "loading") return <p>Loading</p>;
  if (thread.status === "notFound") return <p>This thread is gone</p>;
  if (thread.status === "error") return <p>{thread.error.message}</p>;
  return <p>{thread.data.title}</p>;
}
```

`data` is undefined while there is no value. A state of a plugin keeps its last
value next to an `error`. The type of a snapshot is `Snapshot<T>`.

## Test a page against its server

```tsx
// @vitest-environment jsdom
import { Shell, defineService, method, state } from "@get-bb/plugin";
import * as App from "@get-bb/plugin/app";
import * as Server from "@get-bb/plugin/server";
import { startPlugin } from "@get-bb/plugin/testing";
import { addedTo, loadPluginApp, renderSlot } from "@get-bb/plugin/testing/app";
import { fireEvent } from "@testing-library/react";
import { expect, it } from "vitest";
import { z } from "zod";

// In a plugin these three are in contract.ts, server.ts and app.tsx.
const Counter = defineService("counter", {
  value: state({ output: z.number() }),
  add: method({}),
});
const server = Server.definePlugin({
  provides: [Counter],
  apply(ctx) {
    let value = 0;
    const counter = ctx.provide(Counter, {
      value: async () => value,
      async add() {
        value += 1;
        counter.refresh("value");
      },
    });
  },
});
function Page() {
  const counter = App.useService(Counter);
  const value = App.useObserve(counter.value());
  return (
    <button onClick={() => counter.add()}>{value.data ?? "Loading"}</button>
  );
}
const app = App.definePlugin({
  inject: [Shell, Counter],
  apply: ({ shell }) =>
    shell.navPanel.add({
      id: "counter",
      title: "Counter",
      icon: "Zap",
      path: "counter",
      component: Page,
    }),
});

it("counts", async () => {
  const started = await startPlugin(server);
  const loaded = await loadPluginApp(app, { pluginId: "counter" });
  const page = renderSlot(
    addedTo(loaded, Shell, "navPanel")[0]!,
    { subPath: "" },
    { services: started.services },
  );
  fireEvent.click(await page.findByText("0"));
  expect(await page.findByText("1")).toBeTruthy();
  await started.stop();
});
```

Pass `services: [fakeService(Counter, { value: () => 3 })]` to test the page
alone. A fake checks values like the real service, so an ID needs the right form.

`addedTo` returns the entries of a slot as your app wrote them. It also finds
what your app adds to another plugin's page:

```ts
import { fakeService } from "@get-bb/plugin/testing";
import { addedTo, loadPluginApp, renderSlot } from "@get-bb/plugin/testing/app";
import { Tasks, TasksView } from "@get-bb/plugins/tasks";
import app from "./app";

const loaded = await loadPluginApp(app, { pluginId: "my-plugin" });
renderSlot(
  addedTo(loaded, TasksView, "detailSection")[0]!,
  { taskId: "01HZZZZZZZZZZZZZZZZZZZZZZ1" },
  { services: [fakeService(Tasks, { get: () => null })] },
);
```

More helpers from the same import:

- `loadPluginApp(app, { core: [fakeInApp(Navigate, { toThread })] })` stands in
  for one of bb's own services.
- `rendererOf(loaded, question)` finds how your app shows an interaction.
- `startEffects(loaded, { pluginId })` runs what you passed to `ctx.effect`.

`bb plugin new --preview-api` writes a page test and the
`vitest.config.ts` that it needs.

## Test a command, a route or a schedule

`started.host` does what a person, an agent or bb would do, and shows the result.

```ts
import { Background, Cli, Storage } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import { createFakeHost, startPlugin } from "@get-bb/plugin/testing";
import { expect, it } from "vitest";

const plugin = definePlugin({
  inject: [Background, Cli, Storage],
  apply({ background, cli, storage }) {
    background.schedule("tidy", "0 * * * *", () => storage.kv.delete("notes"));
    cli.register({
      name: "notes",
      summary: "Show the notes",
      run: async () => ({
        exitCode: 0,
        stdout: (await storage.kv.get<string>("notes")) ?? "none",
      }),
    });
  },
});

it("shows and tidies the notes", async () => {
  const host = createFakeHost();
  await host.storage.kv.set("notes", "Ship it");
  await startPlugin(plugin, { host });
  expect(await host.behavior.runCli([])).toMatchObject({ stdout: "Ship it" });
  await host.behavior.runSchedule("tidy");
  expect(await host.behavior.runCli([])).toMatchObject({ stdout: "none" });
  await host.dispose();
});
```

`host.behavior` also has `fetchHttp`, `callAgentTool`, `setSettings`,
`submitInteraction` and more. `host.inspection` has the log, what the plugin
registered, and the interactions that wait for an answer.
