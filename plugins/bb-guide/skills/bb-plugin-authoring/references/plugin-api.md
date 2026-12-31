# The new plugin API (preview): `@get-bb/plugin`

This API is a preview and still changes. Use it only when the plugin already
does, or when the user asks for it: `bb plugin new <name> --preview-api`. For
an agent tool, a command, SQLite, a schedule, a thread tab or a page test, copy
from [common-jobs.md](common-jobs.md).

## The idea

A plugin is a function of `ctx`. It names the services it needs, bb puts each
one on `ctx`, and bb removes everything the plugin did when it stops. A plugin
can provide services of its own. Other plugins, its own page and the CLI use
those the same way they use bb's.

| Import                           | Runs          | Put here                                               |
| -------------------------------- | ------------- | ------------------------------------------------------ |
| `@get-bb/plugin`                 | everywhere    | `defineService`, its members, and bb's stable services |
| `@get-bb/plugin/server`          | the bb server | state, rules, commands, agent tools                    |
| `@get-bb/plugin/app`             | the bb app    | `definePlugin` for the page, and the hooks             |
| `@get-bb/plugin/ui`              | the bb app    | types and small functions for your UI                  |
| `@get-bb/plugin/host`            | each machine  | files and processes on that machine                    |
| `@get-bb/plugin/process`         | each machine  | start programs that bb finds on the user's PATH        |
| `@get-bb/plugin/provider-bridge` | each machine  | connect a model provider, also `/acp` and `/testing`   |
| `@get-bb/plugin/testing`         | your tests    | `startPlugin`, `fakeService`                           |

Declare `@get-bb/plugin` in `dependencies`. Git installs leave out
`devDependencies`. Set `engines.bbPluginSdk` to `>=0.6.354` or higher.

## Server entry

```ts
import { Background, Threads } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";

export default definePlugin({
  inject: [Background, Threads],
  settings: {
    message: { type: "string", label: "Message", default: "Continue" },
    token: { type: "string", label: "Token", secret: true, required: true },
  },
  apply(ctx) {
    ctx.on("threads/idle", async ({ thread }) => {
      await ctx.threads.send(thread.id, ctx.settings.message);
    });
    ctx.effect(() => {
      const timer = setInterval(() => ctx.log.info("still here"), 60_000);
      return () => clearInterval(timer);
    });
  },
});
```

- `inject`: bb waits until every service is available, and applies the plugin
  again when a provider changes.
- `settings`: a change applies the plugin again with the new values. Mark a
  setting `live: true` to read the new value from `ctx.settings` without that.
  `ctx.saveSettings({ key: value })` saves this plugin's own live settings,
  and `ctx.onSettingsChange` runs a function each time one changes.
  A plugin waits until every `required: true` setting has a value.
  A stored value that `schema` no longer accepts becomes the default, unless
  you mark the setting `keepInvalid: true`.
- `experiment`: the key of a bb experiment this plugin is part of. While it is
  off, the plugin adds nothing: no settings, services or skills. A change of
  the experiment applies the plugin again.
- `ctx.on` listens to an event or answers a hook of an injected service.
- `ctx.effect` starts work once this version is live. Return the cleanup. By then
  this version has ended. The cleanup can still call bb's own services, such as
  `Threads` and `Hosts`, until it is done. Calls to other plugins fail.
- `ctx.signal` ends when this version stops. Pass it to `fetch`.
- `ctx.log`, `ctx.pluginId`.

`apply` can be async. If it throws, the previous version keeps running.

## Provide a service

Put the contract in its own file, so that the page and other plugins can
import it.

```ts
import { defineService, event, hook, method, state } from "@get-bb/plugin";
import { z } from "zod";

export const Notes = defineService("notes", {
  list: state({ output: z.array(z.string()) }),
  text: state({ id: z.string(), output: z.string().nullable() }),
  write: method({ id: z.string(), input: z.object({ text: z.string() }) }),
  written: event(z.object({ id: z.string() })),
  beforeWrite: hook({
    input: z.object({ id: z.string(), text: z.string() }),
    output: z.object({ refuse: z.string() }).nullable(),
  }),
});
```

| Member   | Callers get                                          |
| -------- | ---------------------------------------------------- |
| `method` | a promise                                            |
| `state`  | a value to `await` once, or follow with `useObserve` |
| `event`  | `ctx.on("notes/written", …)`                         |
| `hook`   | a question they answer before something happens      |
| `slot`   | a place in your UI to add to (`{ on: "app" }`)       |
| `local`  | an in-process call, never validated or sent          |

- The ID is the plugin ID, or the plugin ID and a suffix: `notes/search`.
- `id`, `input` and `output` are optional. A member with an `id` takes it as
  the first argument. Any Standard Schema library works.
- On `ctx` the name is camelCased: `notes/search` is `ctx.notesSearch`.
- Give a member a `description`, and the service one in the third argument:
  `defineService("notes", { … }, { description: "Notes for each project" })`.
  `bb plugin services` shows both to people and agents.
- When you change a published service, change its version:
  `defineService("notes", { … }, { version: "1.1" })`. See
  [Version a service](#version-a-service).

```ts
import {
  Storage,
  defineService,
  event,
  hook,
  method,
  state,
} from "@get-bb/plugin";
import { Refusal, definePlugin } from "@get-bb/plugin/server";
import { z } from "zod";

const Notes = defineService("notes", {
  text: state({ id: z.string(), output: z.string().nullable() }),
  write: method({ id: z.string(), input: z.object({ text: z.string() }) }),
  written: event(z.object({ id: z.string() })),
  beforeWrite: hook({
    input: z.object({ id: z.string(), text: z.string() }),
    output: z.object({ refuse: z.string() }).nullable(),
  }),
});

export default definePlugin({
  inject: [Storage],
  provides: [Notes],
  apply(ctx) {
    const notes = ctx.provide(Notes, {
      text: async (id) => (await ctx.storage.kv.get<string>(id)) ?? null,
      async write(id, { text }) {
        const no = await notes.serial("beforeWrite", { id, text });
        if (no) throw new Refusal({ code: "conflict", message: no.refuse });
        await ctx.storage.kv.set(id, text);
        notes.refresh("text", id);
        await notes.emit("written", { id });
      },
    });
  },
});
```

- `ctx.provide` returns `refresh`, `refreshTags`, `emit` and four ways to
  [ask a hook](ask-plugins.md). To call one of your own members from elsewhere in the plugin, write it as a
  function and use that in both places.
- `refresh(name, …)` tells followers to read again: one value, all values
  under an ID, or every value of that state.
- To refresh every list that contains a changed item, give each state `tags`
  and call `refreshTags`.
- A state that returns a record by key can take `{ keys: string[] }` and list
  names with `keyTags: (key) => […]`. Then each key is followed, refreshed and
  watched by itself, and `watch` gets one key.
- A state that has to poll only while somebody follows it takes
  `{ read, watch }`. Call `refresh()` from `watch` and return a cleanup. bb
  reads the value again once `watch` runs. Set `initialRefresh: false` if that
  read is expensive.
- Throw `Refusal` to say no. The caller gets the code and message, and bb does
  not count it as a crash.
- An event sent while the plugin is still starting is held until it is live.
- `serial` stops at the first plugin that answers.
- Pass a function to `ctx.provide` to give each caller its own implementation:
  `ctx.provide(Notes, (caller) => …)` with `caller.plugin`.

### Version a service

A service starts at `"1.0"`, separate from the version in your `package.json`.

- You add a member, an optional input or an output field: raise the second
  number, `"1.1"`.
- You remove or rename something, or need more input: raise the first number,
  `"2.0"`.

Each plugin carries the contract it was built with. bb starts it only while the
provider's version fits: a plugin built with 1.1 runs with 1.1 and 1.4, but not
with 1.0 or 2.0. It waits with `Waiting for notes ^1.1 (found 1.0)`. bb refuses
an update of the provider that would stop a running plugin. To provide another
plugin's service, import its contract, and you state which version you
implement.

### Keep V1 callers working

When you convert a V1 plugin, give each member the name that callers already
use. Leave these out of a new plugin.

```ts
import { defineService, event, method, state } from "@get-bb/plugin";
import { z } from "zod";

const note = z.object({ id: z.string(), text: z.string() });
export const Notes = defineService("notes", {
  // bb.rpc method "getNote", which took { noteId }
  get: state({
    id: z.string(),
    output: note,
    alias: { method: "getNote", id: "noteId" },
  }),
  // bb.rpc method "addNote"
  add: method({ input: note, output: note, alias: "addNote" }),
  // bb.realtime channel "notes-changed"
  changed: event(z.object({}), { alias: "notes-changed" }),
});
```

## Use another plugin's service

Import its contract and inject it. Bundled plugins have theirs in `@get-bb/plugins`
(`npm install @get-bb/plugins@next`): `/tasks`, `/git`, `/github-pr-status`,
`/provider-retry`, `/provider-usage`, `/skills`, `/connect`, `/mcp`, `/account` and
`/account-pool`. bb checks the [version](#version-a-service) of the contract, so you declare no range.

```ts
import { definePlugin } from "@get-bb/plugin/server";
import { Tasks } from "@get-bb/plugins/tasks";

export default definePlugin({
  optional: [Tasks],
  apply(ctx) {
    ctx.inject([Tasks], (child) => {
      child.on("tasks/changed", async ({ id }) => {
        const task = await child.tasks.get(id);
        ctx.log.info(`${task?.key} is ${task?.status}`);
      });
    });
  },
});
```

`optional` services never make the plugin wait. The setup in `ctx.inject` runs
each time all of them are available, and is cleaned up when one goes away.
An app entry has `optional` too, and bb applies the whole entry again when one comes
or goes. In a component, `useOptionalService(Tasks)` is undefined without it.

Several plugins can provide one service. The plugin the service is named after
is active, and the others stand by. Without that plugin, bb keeps the provider
that is in use. If none is and several plugins offer the service, bb waits
until the user chooses: with `bb plugin use <service> <plugin-id>`, or for a UI
service in Settings → Appearance. `bb plugin services` lists the server's, and
`bb plugin call <service> <member>` calls one from a shell.

When [several people use bb](several-people.md), a plugin is for its owner alone
until you say otherwise.

## App entry

```tsx
import { Navigate, Shell, defineService, method, state } from "@get-bb/plugin";
import {
  definePlugin,
  useMutation,
  useObserve,
  useService,
} from "@get-bb/plugin/app";
import { z } from "zod";

const Notes = defineService("notes", {
  text: state({ id: z.string(), output: z.string().nullable() }),
  write: method({ id: z.string(), input: z.object({ text: z.string() }) }),
});

function Page() {
  const notes = useService(Notes);
  const navigate = useService(Navigate);
  const text = useObserve(notes.text("today"));
  const write = useMutation(notes.write);
  if (text.data === undefined) return <p>{text.status}</p>;
  return (
    <>
      <p>{text.data}</p>
      <button
        disabled={write.pending.length > 0}
        onClick={() => write.run("today", { text: "Hello" })}
      >
        Save
      </button>
      <button onClick={() => navigate.toSettings()}>Settings</button>
      {write.error ? <p role="alert">{write.error.message}</p> : null}
    </>
  );
}

export default definePlugin({
  inject: [Notes, Shell, Navigate],
  apply(ctx) {
    ctx.shell.navPanel.add({
      id: "notes",
      title: "Notes",
      icon: "FileText",
      path: "notes",
      component: Page,
    });
  },
});
```

- A state updates by itself when the server calls `refresh`. After a failed
  read the snapshot still has the last value, so test `snapshot.data`.
- `useMutation(call, { optimistic })` shows a change before the server has
  answered, and takes it back when the call fails.
- `useRefresh()` reads a value again, for a refresh button. Pass it one state
  to follow only that one: `const { refresh, refreshing } =
  useRefresh(notes.title("today"))`.
- `useObserveKeys(notes.titles, keys)` follows a state with `keyTags`. When
  `keys` changes, only the new ones are read. Pass `{ select }` to keep only what
  the component needs from each. `refreshing` is true while any is read again.
- `useEvent(Notes, "added", handler)` runs a function on each event while the
  component is shown. `ctx.on` does so for as long as the app is open.
- To draw bb's composer, thread list or navigation yourself: [replace-parts.md](replace-parts.md).
- UI goes into `Shell`, `ThreadsView` and `Composer`: for example
  `ctx.shell.settingsSection.add` and `ctx.threadsView.action.add`.
- The input of an action, such as a command's `run`, has what the person clicked and
  the side `panel`. For everything else, use the services on `ctx`.
- `ctx.composer.active()` is the composer the person is using, or null: the same object
  as `Composer.useCurrent()`. Actions of a message or composer get their `composer` as input.
- `ctx.threadsView.requestArchive(ids)` and `requestDelete(ids)` do what bb's own
  menus do, with the confirmation and Undo. `ctx.threads.archive(id)` just archives.

### Let other plugins add to your page

```tsx
import { defineService, slot } from "@get-bb/plugin";
import { Outlet, definePlugin } from "@get-bb/plugin/app";

export const NotesView = defineService(
  "notes/view",
  { toolbar: slot<{ noteId: string }>() },
  { on: "app" },
);

export const Toolbar = () => (
  <Outlet of={NotesView} slot="toolbar" props={{ noteId: "today" }} />
);

export default definePlugin({
  provides: [NotesView],
  apply() {},
});
```

Call `ctx.provide(NotesView, …)` only when the service has `local` members or
[components and hooks](ui-parts.md).

If the page had this slot before, `slot({ alias: "toolbar" })` also accepts what
older plugins add under that name.

Another plugin injects `NotesView` in its app entry and calls
`ctx.notesView.toolbar.add({ id, component })`. Its UI waits until yours is there.
Add an `order` to change the place: the lowest comes first, and the default is 0.

To list what other plugins added and draw one at a time, such as for tabs or a
settings page, let the entries carry data. Only the plugins that ship with bb can
rely on this, because it may still change:

```tsx
import { defineService } from "@get-bb/plugin";
import { slot } from "@get-bb/plugin/bb-only";
import { Outlet, useSlotEntries } from "@get-bb/plugin/bb-only/app";

export const NotesTabs = defineService(
  "notes/tabs",
  { tab: slot<{ noteId: string }, { label: string; icon: string }>() },
  { on: "app" },
);

export function Tabs({ open }: { open: string }) {
  const tabs = useSlotEntries(NotesTabs, "tab");
  return (
    <>
      {tabs.map(({ key, data }) => (
        <span key={key}>{data.label}</span>
      ))}
      <Outlet of={NotesTabs} slot="tab" props={{ noteId: "today" }} only={open}>
        This tab is gone.
      </Outlet>
    </>
  );
}
```

The other plugin calls `ctx.notesTabs.tab.add({ id, data, component })`. Data is
plain values only, so an icon is a name. Put anything that runs in the component.
`only` takes an entry's `key`.

## Run code on a machine

A service with `{ on: "host" }` runs in a worker on each connected machine.
Callers pass the machine's ID first. A machine that is offline never makes a
plugin wait: the call fails.

```ts
import { readdir } from "node:fs/promises";
import { defineService, method } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/host";
import { z } from "zod";

export const NotesFiles = defineService(
  "notes/files",
  {
    list: method({
      input: z.object({ path: z.string() }),
      output: z.array(z.string()),
    }),
  },
  { on: "host" },
);

export default definePlugin({
  provides: [NotesFiles],
  apply(ctx) {
    ctx.provide(NotesFiles, { list: ({ path }) => readdir(path) });
  },
});
```

The server entry injects `NotesFiles` and calls
`ctx.notesFiles.list(hostId, { path })`. A call may take 30 seconds. Pass
`{ timeoutMs }` as the last argument for slower work, up to 30 minutes. Mark a
method `retryable: true` when it is safe to run twice, and bb calls again if the
connection drops. When a worker dies, bb emits `notes/files/exited`. Keep rules on the server and return plain data from the
machine.

## Services from bb

From `@get-bb/plugin`: `Access`, `Agents`, `AiServices`, `Background`, `Cli`,
`DesktopBrowsers`, `EnvironmentProviders`, `Environments`, `Files`, `Hosts`, `Http`,
`Interactions`, `Lifecycle`, `MachineProviders`, `Mentions`, `People`, `Plugins`, `Preferences`,
`Projects`, `PromptHistory`, `Providers`, `Server`, `ServerAccess`, `ServerMove`,
`Skills`, `Storage`, `System`, `Terminals`, `Theme`, `ThreadSections`, `Threads` and
`Workspace`. For the app: `Composer`, `Navigate`, `Shell`, `ThreadsView`.

`@get-bb/plugin/bb-only` is for the plugins that ship with bb. It can change in any
release, so bb refuses a plugin that uses it and was installed from npm, Git or a
marketplace.

Their types in `node_modules/@get-bb/plugin/dist/` have the exact calls.
Methods take the ID first: `ctx.threads.send(id, "Continue")`.

An app entry makes the same calls as a server entry. The exceptions are the
services that only make sense on the server: `Agents`, `Background`, `Cli`,
`EnvironmentProviders`, `Http`, `Lifecycle`, `MachineProviders`, `Mentions`, `Server`,
`ServerAccess` and `Storage`. Inject the service, then call
`useService(Threads).send(id, "Continue")`. To show a value that stays current, use
`observe`: `useObserve(useService(Threads).observe(id))`. `Hosts` and `Projects` give
the whole list when you leave out the ID ([what it returns](common-jobs.md#show-a-value-that-stays-current)). Only a server entry
listens to events and hooks, registers a provider, and follows a thread's events.

A hook of bb's answers in the order plugins were installed.
`ctx.on("threads/beforeDispatch", …)` returns proceed, a wait with a reason, or
a rejection with a message.

## Test

```ts
import { defineService, method } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import { fakeService, startPlugin } from "@get-bb/plugin/testing";
import { expect, it } from "vitest";
import { z } from "zod";

const Notes = defineService("notes", {
  count: method({ output: z.number() }),
});
const Report = defineService("report", {
  text: method({ output: z.string() }),
});
const plugin = definePlugin({
  inject: [Notes],
  provides: [Report],
  apply(ctx) {
    ctx.provide(Report, {
      text: async () => `${await ctx.notes.count()} notes`,
    });
  },
});

it("reports the number of notes", async () => {
  const started = await startPlugin(plugin, {
    services: [fakeService(Notes, { count: () => 3 })],
  });
  expect(await started.service(Report).text()).toBe("3 notes");
  await started.stop();
});
```

bb's own services come from a fake bb. Pass `settings` for setting values.
`started.offer(fake)` and `started.withdraw(Notes)` make an optional service
come and go. For a page, see
[Test a page against its server](common-jobs.md#test-a-page-against-its-server).
