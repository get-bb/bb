// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import {
  definePlugin,
  Outlet,
  useMutation,
  useObserve,
  useEvent,
  useObserveKeys,
  useRefresh,
  useOptionalService,
  useService,
} from "../app.js";
import {
  Composer,
  defineService,
  event,
  Files,
  hook,
  Hosts,
  method,
  Providers,
  Shell,
  slot,
  state,
  System,
  type Client,
  type Snapshot,
  Threads,
  ThreadsView,
  Workspace,
  Projects,
} from "../index.js";
import type { PluginComposerApi } from "@get-bb/plugin-sdk";
import {
  Access,
  AiServices,
  DesktopBrowsers,
  PromptHistory,
  ServerMove,
  Theme,
  ThreadSections,
} from "../services.js";
import { slot as dataSlot } from "../bb-only/index.js";
import { useSlotEntries, type SlotEntry } from "../bb-only/app.js";
import { experimental_makeActionContext } from "../bb-only/testing/index.js";
import { fakeService } from "../testing/index.js";
import type {
  ComposerApi,
  ThreadActionItemInput,
  ThreadTabActionContext,
} from "../ui.js";
import { loadPluginApp, renderSlot } from "../bb-only/testing/app.js";
import { addedTo } from "../testing/app.js";

const Notes = defineService("notes", {
  title: state({ id: z.string(), output: z.string() }),
  rename: method({ id: z.string(), input: z.string(), output: z.null() }),
});
const NotesView = defineService(
  "notes/view",
  { footer: slot<{ noteId: string }>() },
  { on: "app" },
);

function Title() {
  const notes = useService(Notes);
  const title = useObserve(notes.title("n1"));
  const { refresh } = useRefresh();
  const rename = useMutation(notes.rename, {
    optimistic(predict, noteId, next) {
      predict(notes.title(noteId), () => next);
    },
  });
  return (
    <>
      <h1>{"data" in title ? title.data : "Loading"}</h1>
      {title.status === "error" ? <p>{title.error.message}</p> : null}
      <p>{`${rename.pending.length} pending`}</p>
      {rename.error ? <p>{rename.error.message}</p> : null}
      <button
        onClick={() => void rename.run("n1", "Predicted").catch(() => {})}
      >
        Rename
      </button>
      <button onClick={() => void refresh(notes.title("n1"))}>Refresh</button>
      <Outlet of={NotesView} slot="footer" props={{ noteId: "n1" }}>
        No footer
      </Outlet>
    </>
  );
}
function Page() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button onClick={() => setOpen(!open)}>Toggle</button>
      {open ? <Title /> : null}
    </>
  );
}
const app = await loadPluginApp(
  definePlugin({
    inject: [Shell, Notes],
    provides: [NotesView],
    apply({ shell }) {
      shell.homepageSection.add({
        id: "notes",
        title: "Notes",
        component: Page,
      });
    },
  }),
  { pluginId: "notes" },
);
const render = (notes: ReturnType<typeof fakeService<typeof Notes>>) =>
  renderSlot(
    app.homepageSections[0]!,
    { projectId: null },
    { services: [notes] },
  );

afterEach(cleanup);

describe("app services", () => {
  it("shows a state, reads it again on refresh, and draws the slot's fallback", async () => {
    let title = "First";
    const notes = fakeService(Notes, { title: () => title });
    const view = render(notes);
    await screen.findByText("First");
    screen.getByText("No footer");
    title = "Second";
    notes.refresh("title", "n1");
    await view.settled();
    await screen.findByText("Second");
    title = "Third";
    fireEvent.click(screen.getByText("Refresh"));
    await screen.findByText("Third");
  });

  it("keeps the last value when a later read fails", async () => {
    const title = vi.fn(() => "First");
    const notes = fakeService(Notes, { title });
    const view = render(notes);
    await screen.findByText("First");
    title.mockImplementation(() => {
      throw new Error("Offline");
    });
    notes.refresh("title", "n1");
    await view.settled();
    await screen.findByText("Offline");
    screen.getByText("First");
  });

  it("shows the last value at once when a view comes back", async () => {
    const reads: ((title: string) => void)[] = [];
    render(
      fakeService(Notes, {
        title: () => new Promise<string>((resolve) => reads.push(resolve)),
      }),
    );
    await waitFor(() => expect(reads).toHaveLength(1));
    reads[0]!("First");
    await screen.findByText("First");
    fireEvent.click(screen.getByText("Toggle"));
    fireEvent.click(screen.getByText("Toggle"));
    screen.getByText("First");
    await waitFor(() => expect(reads).toHaveLength(2));
    reads[1]!("Second");
    await screen.findByText("Second");
  });

  it("predicts a change and takes it back when the call fails", async () => {
    let fail!: (error: Error) => void;
    render(
      fakeService(Notes, {
        title: () => "First",
        rename: () => new Promise<null>((_resolve, reject) => (fail = reject)),
      }),
    );
    await screen.findByText("First");
    fireEvent.click(screen.getByText("Rename"));
    await screen.findByText("Predicted");
    screen.getByText("1 pending");
    fail(new Error("Not allowed"));
    await screen.findByText("First");
    await screen.findByText("Not allowed");
    screen.getByText("0 pending");
  });

  it("names the field when a fake breaks the contract", async () => {
    render(fakeService(Notes, { title: () => 1 as never }));
    await screen.findByText(/output validation failed: .*string/u);
  });
});

it("calls bb's services the way a server entry does", async () => {
  const results: unknown[] = [];
  let threads!: Client<typeof Threads, "app">;
  const plugin = await loadPluginApp(
    definePlugin({
      inject: [Shell, Threads, Files, ThreadSections, Providers],
      apply(ctx) {
        threads = ctx.threads;
        ctx.shell.homepageSection.add({
          id: "calls",
          title: "Calls",
          component: () => (
            <button
              onClick={() =>
                void (async () => {
                  await ctx.threads.send("t1", "Continue");
                  const fork = await ctx.threads.fork("t1");
                  results.push(fork.id);
                  await ctx.threads.queue.cancel("t1", "q1");
                  const file = ctx.files.onHost("h1");
                  await file.read({ path: "/a" });
                  await ctx.threadSections.delete("s1");
                  results.push(await ctx.providers.setEnabled("codex", false));
                  results.push("done");
                })()
              }
            >
              Go
            </button>
          ),
        });
      },
    }),
    { pluginId: "notes" },
  );
  const answer = (value: unknown) => async () => value as never;
  const { inspection } = renderSlot(
    plugin.homepageSections[0]!,
    { projectId: null },
    {
      sdk: {
        threads: {
          send: answer({}),
          fork: answer({ id: "t2" }),
          queuedMessages: { delete: answer({}) },
        },
        files: { read: answer({}) },
        threadSections: { delete: answer({}) },
        providers: { setEnabled: answer("off") },
      },
    },
  );
  fireEvent.click(screen.getByText("Go"));
  await waitFor(() => expect(results).toEqual(["t2", "off", "done"]));
  expect(inspection.sdkCalls).toMatchObject([
    {
      args: [
        {
          threadId: "t1",
          mode: "auto",
          input: [{ type: "text", text: "Continue", mentions: [] }],
        },
      ],
    },
    { args: [{ sourceThreadId: "t1" }] },
    { args: [{ threadId: "t1", queuedMessageId: "q1" }] },
    { args: [{ hostId: "h1", path: "/a" }] },
    { args: [{ id: "s1" }] },
    { args: [{ providerId: "codex", enabled: false }] },
  ]);
  expectTypeOf(threads).not.toHaveProperty("recheckQueue");
  expectTypeOf(threads.queue).not.toHaveProperty("recheck");
  expectTypeOf(threads.events).not.toHaveProperty("follow");
  expect(threads).not.toHaveProperty("onChange");
  expect(threads.queue).not.toHaveProperty("recheck");
  expect(threads.events).not.toHaveProperty("follow");
});

it("does in the app what V1's `useSdk()` could", async () => {
  const results: unknown[] = [];
  const plugin = await loadPluginApp(
    definePlugin({
      inject: [
        Access,
        AiServices,
        DesktopBrowsers,
        Hosts,
        Projects,
        PromptHistory,
        ServerMove,
        Shell,
        System,
        Theme,
        Workspace,
      ],
      apply(ctx) {
        const thread = ctx.workspace.thread("t1");
        expect(thread.tabs.observe).toBeTypeOf("function");
        expect(ctx.system).not.toHaveProperty("guide");
        const calls: (() => Promise<unknown>)[] = [
          () => ctx.access.session(),
          () => ctx.aiServices.list(),
          () => ctx.desktopBrowsers.listInstances({ threadId: "t1" } as never),
          () => ctx.hosts.createJoinCode(),
          () => ctx.system.machineEnvironment.list(),
          () => ctx.system.updates.status(),
          () => ctx.promptHistory.ofThread("t1"),
          () => ctx.serverMove.deleteOldCopy("h1"),
          () => ctx.serverMove.moveStatus(),
          () => ctx.projects.sidebarBootstrap(),
          () => ctx.system.status(),
          () => ctx.system.recordTelemetryEvent({} as never),
          () => ctx.system.settings.reload(),
          () => ctx.theme.get(),
          () => thread.pane("maximize" as never),
          () => thread.tabs.get(),
        ];
        ctx.shell.homepageSection.add({
          id: "go",
          title: "Go",
          component: () => (
            <button
              onClick={() =>
                void Promise.all(calls.map((call) => call())).then((all) =>
                  results.push(...all),
                )
              }
            >
              Go
            </button>
          ),
        });
      },
    }),
    { pluginId: "notes" },
  );
  const say = (name: string) => async () => name as never;
  const { inspection } = renderSlot(
    plugin.homepageSections[0]!,
    { projectId: null },
    {
      sdk: {
        experimental_access: { session: say("access") },
        experimental_desktopBrowsers: { listInstances: say("browsers") },
        experimental_server: { moveStatus: say("move") },
        hosts: {
          createJoinCode: say("join"),
          experimental_deleteOldServerCopy: say("old copy"),
        },
        projects: { sidebarBootstrap: say("sidebar") },
        status: { get: say("status") },
        system: {
          aiServices: say("ai"),
          appUpdate: say("updates"),
          experimental_recordTelemetryEvent: say("telemetry"),
          machineEnvironment: say("environment"),
          reloadConfig: say("settings"),
        },
        theme: { get: say("theme") },
        threads: {
          paneAction: say("pane"),
          promptHistory: say("history"),
          tabs: { get: say("tabs") },
        },
      },
    },
  );
  fireEvent.click(screen.getByText("Go"));
  await waitFor(() =>
    expect(results).toEqual([
      "access",
      "ai",
      "browsers",
      "join",
      "environment",
      "updates",
      "history",
      "old copy",
      "move",
      "sidebar",
      "status",
      "telemetry",
      "settings",
      "theme",
      "pane",
      "tabs",
    ]),
  );
  expect(inspection.sdkCalls).toContainEqual({
    method: "hosts.experimental_deleteOldServerCopy",
    args: [{ hostId: "h1" }],
  });
});

it("follows a provider's usage, or reads it once", async () => {
  const usage = { status: "ready", data: { rows: ["followed"] } };
  const reads: string[] = [];
  const plugin = await loadPluginApp(
    definePlugin({
      inject: [Shell, Providers],
      apply({ shell }) {
        shell.homepageSection.add({
          id: "usage",
          title: "Usage",
          component: () => {
            const providers = useService(Providers);
            const shown = useObserve(providers.usage("codex"));
            return (
              <button
                onClick={() =>
                  void providers
                    .usage("codex")
                    .then((value) => reads.push(JSON.stringify(value)))
                }
              >
                {JSON.stringify(shown.data)}
              </button>
            );
          },
        });
      },
    }),
    {
      pluginId: "notes",
      providers: {
        usage: () => ({ getSnapshot: () => usage, subscribe: () => () => {} }),
      } as never,
    },
  );
  const { inspection } = renderSlot(
    plugin.homepageSections[0]!,
    { projectId: null },
    {
      sdk: {
        system: { usageLimits: async () => ({ rows: ["read"] }) as never },
      },
    },
  );
  fireEvent.click(screen.getByText('{"rows":["followed"]}'));
  await waitFor(() => expect(reads).toEqual(['{"rows":["read"]}']));
  expect(inspection.sdkCalls).toHaveLength(1);
});

it("knows the plugin by the services it provides", async () => {
  const plugin = await loadPluginApp(
    definePlugin({
      inject: [Shell],
      provides: [NotesView],
      apply(ctx) {
        ctx.provide(NotesView, {});
        ctx.shell.homepageSection.add({
          id: "notes",
          title: ctx.pluginId,
          component: () => (
            <Outlet of={NotesView} slot="footer" props={{ noteId: "n1" }}>
              No footer
            </Outlet>
          ),
        });
      },
    }),
  );
  expect(plugin.homepageSections[0]!.title).toBe("notes");
  renderSlot(plugin.homepageSections[0]!, { projectId: null });
  screen.getByText("No footer");
});

describe("an action", () => {
  const native = {
    key: "thread:t1",
    text: "Hello",
    selection: null,
    submit: vi.fn(async () => {}),
    setInputLock: vi.fn(),
    experimental_openPopup: vi.fn(() => true),
  } as unknown as PluginComposerApi;
  const context = experimental_makeActionContext({ composer: native });
  const seen: Record<string, object> = {};
  const active: Record<string, ComposerApi | null> = {};
  const actions = loadPluginApp(
    definePlugin({
      inject: [Composer, Shell, ThreadsView],
      apply(ctx) {
        const see = (name: string) => (input: object) => {
          seen[name] = input;
          active[name] = ctx.composer.active();
        };
        ctx.shell.tab.add({
          context: { kind: "thread" },
          availability: "action",
          id: "notes",
          title: "Notes",
          icon: "File",
          component: () => null,
          run: (input: ThreadTabActionContext) => see("tab")(input),
        });
        ctx.shell.command.add({
          id: "note",
          title: "Note",
          run: see("command"),
        });
        ctx.shell.sidebarFooter.add({
          kind: "action",
          id: "note",
          label: "Note",
          icon: "File",
          onActivate: see("footer"),
        });
        ctx.composer.command.add({
          id: "note-here",
          title: "Note here",
          run: see("composer"),
        });
        ctx.threadsView.action.add({
          id: "note",
          title: "Note",
          icon: "File",
          group: "notes",
          item(input) {
            see("thread")(input);
            return null;
          },
        });
      },
    }),
    { pluginId: "notes", composer: native },
  );
  async function run() {
    const app = await actions;
    const call = (registration: object | undefined, name: string, more = {}) =>
      (Reflect.get(registration!, name) as (context: object) => unknown)({
        ...context,
        ...more,
      });
    call(app.tabs[0], "run", { threadId: "t1", environment: null });
    call(app.commands[0], "run", { threadId: "t1", projectId: null });
    call(app.experimentalSidebarFooterItems[0], "onActivate");
    call(app.composerCommands[0], "run");
    call(app.threadActions[0], "item", { thread: { id: "t1" } });
    return seen;
  }

  it("finds the whole composer on ctx, in every kind of action", async () => {
    await run();
    expect(Object.keys(active).sort()).toEqual([
      "command",
      "composer",
      "footer",
      "tab",
      "thread",
    ]);
    const composers = new Set(Object.values(active));
    expect(seen.composer).toHaveProperty("composer", active.composer);
    expect(composers.size).toBe(1);
    const [composer] = composers;
    expect(composer).toMatchObject({ key: "thread:t1", text: "Hello" });
    expect(composer!.openPopup("picker")).toBe(true);
    composer!.setInputLock(true);
    expect(native.setInputLock).toHaveBeenCalledWith(true);
  });

  it("gets its own input and the panel, not bb's whole SDK", async () => {
    for (const input of Object.values(await run())) {
      expect(input).toHaveProperty("panel", context.panel);
      for (const name of ["sdk", "navigate", "threadRequests"])
        expect(input).not.toHaveProperty(name);
    }
    for (const name of ["tab", "command", "footer", "thread"])
      expect(seen[name]).not.toHaveProperty("composer");
    expect(seen.tab).toMatchObject({ threadId: "t1", environment: null });
    expectTypeOf<ThreadTabActionContext>().not.toHaveProperty("sdk");
    expectTypeOf<ThreadActionItemInput<null>>().not.toHaveProperty("sdk");
  });
});

it("asks to archive and delete from an action and from a component", async () => {
  function Row() {
    const view = useService(ThreadsView);
    return (
      <button onClick={() => void view.requestDelete(["t2"])}>Delete</button>
    );
  }
  const threadRequests = {
    requestArchive: vi.fn(async () => {}),
    requestDelete: vi.fn(async () => {}),
  };
  const app = await loadPluginApp(
    definePlugin({
      inject: [Shell, ThreadsView],
      apply(ctx) {
        ctx.shell.homepageSection.add({
          id: "row",
          title: "Row",
          component: Row,
        });
        ctx.shell.command.add({
          id: "tidy",
          title: "Tidy",
          run: () => ctx.threadsView.requestArchive(["t1"]),
        });
      },
    }),
    { pluginId: "tidy", threadRequests },
  );
  await app.commands[0]!.run({
    ...experimental_makeActionContext(),
    threadId: null,
    projectId: null,
  });
  expect(threadRequests.requestArchive).toHaveBeenCalledWith(["t1"]);

  const { inspection } = renderSlot(app.homepageSections[0]!, {
    projectId: null,
  });
  fireEvent.click(screen.getByText("Delete"));
  expect(inspection.experimental_threadRequestCalls).toEqual([
    { method: "requestDelete", threadIds: ["t2"] },
  ]);
});

it("adds to an optional service when it is there", async () => {
  function Row() {
    const notes = useOptionalService(NotesView);
    return <p>{notes ? "with notes" : "alone"}</p>;
  }
  const entry = definePlugin({
    inject: [Shell],
    optional: [NotesView],
    apply(ctx) {
      ctx.shell.homepageSection.add({
        id: "row",
        title: "Row",
        component: Row,
      });
      ctx.inject([NotesView], (child) => {
        expect(child.notesView).toBeDefined();
        ctx.shell.homepageSection.add({
          id: "more",
          title: "More",
          component: () => null,
        });
      });
    },
  });
  const found = await loadPluginApp(entry, { pluginId: "rows" });
  expect(found.homepageSections).toHaveLength(2);
  const alone = await loadPluginApp(entry, {
    pluginId: "rows",
    without: [NotesView.id],
  });
  expect(alone.homepageSections).toHaveLength(1);
  renderSlot(alone.homepageSections[0]!, { projectId: null });
  expect(screen.getByText("alone")).toBeDefined();

  const unlisted = loadPluginApp(
    definePlugin({
      apply: (ctx) => ctx.inject([NotesView] as never, () => {}),
    }),
    { pluginId: "rows" },
  );
  await expect(unlisted).rejects.toThrow(
    'Cannot follow "notes/view". Add it to this entry\'s optional.',
  );
});

it("says which list a service is missing from", async () => {
  const load = loadPluginApp(
    definePlugin({
      apply: (ctx) => ctx.provide(NotesView as never, {} as never),
    }),
    { pluginId: "notes" },
  );
  await expect(load).rejects.toThrow(
    'Cannot provide "notes/view". Add it to this entry\'s provides.',
  );
});

it("only listens to the events of plugins", async () => {
  const Jobs = defineService("jobs", {
    done: event(z.string()),
    allow: hook({ input: z.string(), output: z.boolean() }),
  });
  const load = loadPluginApp(
    definePlugin({
      inject: [Jobs, Threads],
      apply(ctx) {
        ctx.on("jobs/done", (id) => {
          expectTypeOf(id).toEqualTypeOf<string>();
        });
        ctx.once("jobs/done", (id) => {
          expectTypeOf(id).toEqualTypeOf<string>();
        })();
        expect(() => {
          // @ts-expect-error: a hook is asked on the server.
          ctx.on("jobs/allow", () => {});
        }).toThrow("useObserve");
        // @ts-expect-error: bb's own events go to server entries.
        ctx.on("threads/idle", () => {});
      },
    }),
  );
  await expect(load).rejects.toThrow(
    'Cannot listen to "threads/idle" in an app entry. It gets the events of plugins.',
  );
});

it("types a snapshot's value in every state", () => {
  const check = (title: Snapshot<string>) => {
    if (title.data === undefined)
      expectTypeOf(title.status).toEqualTypeOf<
        "loading" | "notFound" | "error"
      >();
    else expectTypeOf(title.data).toEqualTypeOf<string>();
  };
  expect(check).toBeTypeOf("function");
});

it("keeps the name that a slot had before", async () => {
  const Diff = defineService(
    "git/diff",
    { actions: slot({ alias: "diff-actions" }) },
    { on: "app" },
  );
  const plugin = await loadPluginApp(
    definePlugin({
      inject: [Diff],
      apply({ gitDiff }) {
        gitDiff.actions.add({ id: "link", component: () => null });
      },
    }),
    { pluginId: "links" },
  );
  expect(addedTo(plugin, Diff, "actions")).toMatchObject([
    { id: "link", target: "git:diff-actions" },
  ]);
});

it("reads only new keys when the list of keys changes", async () => {
  const Git = defineService("git", {
    status: state({
      input: z.object({ keys: z.array(z.string()) }),
      output: z.record(z.string(), z.string()),
      keyTags: () => [],
    }),
    set: method({ id: z.string(), input: z.string() }),
    pushed: event(z.object({ branch: z.string() })),
  });
  function Rows() {
    const [keys, setKeys] = useState(["a"]);
    const { status } = useService(Git);
    const { data } = useObserveKeys(status, keys);
    const { data: count } = useObserveKeys(status, keys, {
      select: (entries) => Object.keys(entries).length,
    });
    const set = useMutation(useService(Git).set, {
      optimistic(predict, id, value) {
        predict(status({ keys: [id] }), () => ({ [id]: value }));
      },
    });
    useEvent(Git, "pushed", ({ branch }) => setKeys([branch]));
    const { refresh, refreshing } = useRefresh(status({ keys: ["a"] }));
    return (
      <>
        <p>{keys.map((key) => data[key] ?? "none").join(" ")}</p>
        <p>{`${count} rows`}</p>
        <button onClick={() => void set.run("a", "soon").catch(() => {})}>
          Set
        </button>
        <button onClick={() => setKeys(["a", "b"])}>More</button>
        <button onClick={() => void refresh()}>
          {refreshing ? "Reading" : "Read a"}
        </button>
      </>
    );
  }
  const plugin = await loadPluginApp(
    definePlugin({
      inject: [Shell, Git],
      apply({ shell }) {
        shell.homepageSection.add({
          id: "git",
          title: "Git",
          component: Rows,
        });
      },
    }),
    { pluginId: "git" },
  );
  const reads: string[][] = [];
  let refuse!: (error: Error) => void;
  const git = fakeService(Git, {
    set: () => new Promise<void>((_, reject) => (refuse = reject)),
    status({ keys }) {
      reads.push(keys);
      return Object.fromEntries(keys.map((key) => [key, key + reads.length]));
    },
  });
  const view = renderSlot(
    plugin.homepageSections[0]!,
    { projectId: null },
    { services: [git] },
  );
  await screen.findByText("a1");
  screen.getByText("1 rows");
  fireEvent.click(screen.getByText("More"));
  await screen.findByText("a1 b2");
  git.refresh("status", { keys: ["b"] });
  await screen.findByText("a1 b3");
  git.refresh("status");
  await screen.findByText("a4 b4");
  fireEvent.click(await screen.findByText("Read a"));
  await screen.findByText("Reading");
  await screen.findByText("a5 b4");
  await screen.findByText("Read a");
  fireEvent.click(screen.getByText("Set"));
  await screen.findByText("soon b4");
  refuse(new Error("Not allowed"));
  await screen.findByText("a5 b4");
  await view.emitRealtime("svc.git.pushed", { branch: "b" });
  await screen.findByText("b4");
  screen.getByText("1 rows");
  expect(reads).toEqual([["a"], ["b"], ["b"], ["a", "b"], ["a"]]);
});

it("gives a replacement the owner's props and the original part", async () => {
  const Board = defineService(
    "board/view",
    {
      card: slot<{ taskId: string }>({ replaceable: { title: "Card" } }),
    },
    { on: "app" },
  );
  const replacing = await loadPluginApp(
    definePlugin({
      inject: [Board],
      apply({ boardView }) {
        boardView.card.add({
          id: "card",
          title: "Compact card",
          component: ({ taskId, Original }) => (
            <p>
              {taskId}: <Original />
            </p>
          ),
        });
        expect(() =>
          // @ts-expect-error Settings needs a title
          boardView.card.add({ id: "b", component: () => null }),
        ).toThrow("needs a title");
      },
    }),
  );
  const [card] = addedTo(replacing, Board, "card");
  renderSlot(card!, { taskId: "T-1", Original: () => <b>original</b> });
  expect(screen.getByText("original").parentElement?.textContent).toBe(
    "T-1: original",
  );
});

it("types an entry's data, and shows it to a test", async () => {
  const Book = defineService(
    "book",
    { chapter: dataSlot<{ page: number }, { label: string }>() },
    { on: "app" },
  );
  const plugin = await loadPluginApp(
    definePlugin({
      inject: [Book],
      apply({ book }) {
        book.chapter.add({
          id: "one",
          data: { label: "One" },
          component: ({ page }) => <p>{`Page ${page}`}</p>,
        });
        expect(() =>
          // @ts-expect-error The slot asks for data
          book.chapter.add({ id: "two", component: () => null }),
        ).toThrow('"book.chapter" entry "two" needs data');
      },
    }),
  );
  const [chapter] = addedTo(plugin, Book, "chapter");
  expect(chapter!.data).toEqual({ label: "One" });
  expectTypeOf(chapter!.data).toEqualTypeOf<{ label: string }>();
  expectTypeOf(useSlotEntries<typeof Book, "chapter">).returns.toEqualTypeOf<
    readonly SlotEntry<{ label: string }>[]
  >();
  renderSlot(chapter!, { page: 4 });
  screen.getByText("Page 4");
});
