# @get-bb/plugin

> This is a preview of bb's next plugin API, and names still change between
> releases. `bb plugin new` uses
> [`@get-bb/plugin-sdk`](https://github.com/get-bb/bb/tree/main/packages/plugin-sdk);
> add `--preview-api` to try this one.

A plugin is a function. It names the services it needs, bb passes them in on
`ctx`, and bb removes everything it did when it stops. A plugin can also
provide services of its own, and other plugins use those exactly as they use
bb's.

```ts
// contract.ts: what other plugins can use
import { defineService, event, method, state } from "@get-bb/plugin";
import { z } from "zod";

export const Tasks = defineService("tasks", {
  blockers: state({ id: z.string(), output: z.array(z.string()) }),
  close: method({ id: z.string() }),
  closed: event(z.object({ id: z.string() })),
});
```

```ts
// server.ts: provide it
import { Storage } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import { Tasks } from "./contract.js";

export default definePlugin({
  inject: [Storage],
  provides: [Tasks],
  apply(ctx) {
    const tasks = ctx.provide(Tasks, {
      blockers: (id) =>
        ctx.storage.kv.get(`blockers:${id}`).then((b) => b ?? []),
      async close(id) {
        await ctx.storage.kv.delete(`blockers:${id}`);
        tasks.refresh("blockers", id);
        await tasks.emit("closed", { id });
      },
    });
  },
});
```

```ts
// Another plugin: use it
export default definePlugin({
  inject: [Tasks, Threads],
  apply(ctx) {
    ctx.on("tasks/closed", ({ id }) => ctx.log.info(`closed ${id}`));
  },
});
```

```tsx
// app.tsx: draw it
import { Shell } from "@get-bb/plugin";
import { definePlugin, useObserve, useService } from "@get-bb/plugin/app";

function Blockers({ id }: { id: string }) {
  const blockers = useObserve(useService(Tasks).blockers(id));
  return blockers.status === "ready" ? <p>{blockers.data.join(", ")}</p> : null;
}
```

## Entries

| Import                   | Runs          | Put here                                               |
| ------------------------ | ------------- | ------------------------------------------------------ |
| `@get-bb/plugin`         | everywhere    | `defineService`, its members, and bb's stable services |
| `@get-bb/plugin/server`  | the bb server | state, policy, tools, commands                         |
| `@get-bb/plugin/app`     | the bb app    | React components, slots                                |
| `@get-bb/plugin/host`    | each machine  | files and processes on that machine                    |
| `@get-bb/plugin/testing` | your tests    | `startPlugin`, `fakeService`, `createFakeHost`         |

Tests run in Node, so the test helpers need these packages in your plugin:

```sh
npm install --save-dev vitest better-sqlite3 cron-parser hono
npm install --save-dev react react-dom @testing-library/react jsdom # app tests
```

## `ctx`

`ctx` holds the services you inject and eight more names:

| Name              | Use                                                          |
| ----------------- | ------------------------------------------------------------ |
| `provide`         | implement a service listed in `provides`                     |
| `on`              | listen to an event, or answer a hook                         |
| `inject`          | use services from `optional` while they are available        |
| `effect`          | start work once this version is live, and return its cleanup |
| `settings`        | the current values; a change applies the plugin again        |
| `signal`          | ends when this version stops                                 |
| `log`, `pluginId` |                                                              |

A service is on `ctx` under its ID in camel case: `notes/search` is
`ctx.notesSearch`.

## Members of a service

| Member      | Callers get                                            |
| ----------- | ------------------------------------------------------ |
| `method`    | a promise                                              |
| `state`     | a value to `await` once, or follow with `useObserve`   |
| `event`     | `ctx.on("tasks/closed", …)`                            |
| `hook`      | a question they can answer before something happens    |
| `slot`      | a place in your UI to add to                           |
| `local`     | an in-process call that is never sent over the network |
| `component` | a component to draw: `<TasksView.TaskChip />`          |
| `reactHook` | a React hook to call: `TasksView.useTask(id)`          |

bb's own components and hooks come from its services in the same way. Add `Ui`
to `inject` of your app entry, then draw `<Ui.Markdown content={text} />`.

A slot can also be a part of your UI that another plugin draws instead:

```tsx
export const BoardView = defineService(
  "board/view",
  { card: slot<{ taskId: string }>({ replaceable: { title: "Card" } }) },
  { on: "app" },
);

// In your app entry, with your own part inside
<Outlet of={BoardView} slot="card" props={{ taskId }}>
  <Card taskId={taskId} />
</Outlet>;

// In another plugin's app entry
ctx.boardView.card.add({
  id: "compact",
  title: "Compact card",
  component: ({ taskId, Original }) => (
    <Framed>
      <Original />
    </Framed>
  ),
});
```

One replacement is shown at a time, and the person picks it in Settings →
Appearance. Your own part comes back when the replacement crashes, is turned off
or is not picked. `Original` is that part, and it still runs as your plugin.

A service on a machine (`{ on: "host" }`) takes the machine's id first. When
its worker dies, bb emits `<service>/exited`. The ID of a service on a machine
or in the app is the plugin's ID, or that ID and a suffix: `notes/files`.
