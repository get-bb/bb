// @vitest-environment jsdom

import type { ComponentType } from "react";
import {
  MachineInputView,
  EnvironmentInputView,
  type EnvironmentInputProps,
  type MachineInputProps,
} from "@get-bb/plugin/provider-inputs";
import { useMachineProviderInputs } from "@/components/pickers/machine-provider-inputs";
import {
  Pages,
  NewThreadPanels,
  BrowserToolbar,
  type PageProps,
  type NewThreadProps,
  type ToolbarProps,
} from "@get-bb/plugin/app-panels";
import {
  ThreadLists,
  ThreadRows,
  SidebarNavigation,
  type NavigationProps,
  type RowMetadataProps,
  type ThreadListProps,
} from "@get-bb/plugin/sidebar-views";
import type {
  ExperimentalSidebarNavigationState,
  PluginSidebarThread,
} from "@get-bb/plugin-sdk";
import { settleLazyModules } from "@/test/lazy-modules";
import * as sidebarNavigation from "@/lib/plugin-sidebar-navigation";
import {
  ThreadContext,
  type ItemProps,
  type SegmentProps,
} from "@get-bb/plugin/thread-context-view";
import { ThreadDetails } from "@get-bb/plugin/app-views";
import {
  TimelineViews,
  type TimelineProps,
} from "@get-bb/plugin/timeline-view";
import { resolveTimelineRenderer } from "@/lib/plugin-slot-resolvers";
import {
  ThreadMenus,
  MessageMenus,
  type ThreadTarget,
  type MessageSelection,
} from "@get-bb/plugin/app-menus";
import { SidebarFooter } from "@get-bb/plugin/app-footer";
import { SettingsView } from "@get-bb/plugin/settings-view";
import {
  FileOpeners,
  CodeRenderers,
  DiffRenderers,
  FenceRenderers,
  type FileProps,
} from "@get-bb/plugin/app-renderers";
import { builtinViews, appCoreNames } from "@/lib/builtin-views";
import {
  getPluginSlotSnapshot,
  setPluginSlotRegistrations,
  removePluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { PluginMobileSettingsSections } from "./PluginSettingsSections";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  defineService,
  slot,
  state,
  local,
  describeService,
  method,
  event,
  type Provider,
} from "@get-bb/plugin";
import {
  definePlugin,
  Outlet,
  useObserve,
  useService,
  type Definition,
} from "@get-bb/plugin/app";
import { AppServiceClient } from "@/lib/app-service-client";
import { projectAppServices } from "@/lib/app-service-projections";
import type { AppRequest } from "@bb/domain/plugin-app-services";
import { ServiceApps, ServiceRoot } from "./ServiceApps";
import { PluginContext, usePluginId } from "./plugin-context";
import { resetAllCrashedPluginSlotsForTest } from "./PluginSlotMount";

type Props = { taskId: string };
const TasksView = defineService(
  "tasks/view",
  {
    rowBadge: slot<Props>(),
    detailSection: slot<Props>(),
  },
  { on: "app" },
);
const Links = defineService(
  "task-links",
  {
    blockers: state({ id: z.string(), output: z.string() }),
    owner: local<() => string>(),
  },
  { on: "app" },
);
const view = definePlugin({
  provides: [TasksView],
  apply(ctx) {
    ctx.provide(TasksView, {});
  },
});
function Extras() {
  return (
    <>
      <p>Owner: {usePluginId()}</p>
      <Outlet of={TasksView} slot="rowBadge" props={{ taskId: "t1" }} />
      <Outlet of={TasksView} slot="detailSection" props={{ taskId: "t2" }} />
    </>
  );
}
function Blockers({ taskId }: Props) {
  const model = useService(Links);
  const result = useObserve(model.blockers(taskId));
  const id = usePluginId();
  if (result.status !== "ready") return null;
  return (
    <span>
      {id} {model.owner()} {taskId} {result.data}
    </span>
  );
}
function root(apps: ServiceApps) {
  return (
    <ServiceRoot apps={apps} pluginId="tasks">
      <Extras />
    </ServiceRoot>
  );
}
function mount() {
  const report = vi.fn();
  const apps = new ServiceApps(new Set(["threads"]), report);
  const source = (id: string, def: Definition) =>
    apps.source(id, def.services, async () => def);
  return { apps, graph: apps.graph, source, report };
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetAllCrashedPluginSlotsForTest();
});

it("binds outlet children to the contributor, not the owner, and releases state on withdrawal", async () => {
  const { apps, graph, source, report } = mount();
  const reads: string[] = [];
  let links!: Provider<typeof Links>;
  let data = "initial";
  const provider = definePlugin({
    provides: [Links],
    apply(ctx) {
      const handle = ctx.provide(Links, {
        blockers(id) {
          reads.push(this.pluginId + ":" + id);
          return data;
        },
        owner() {
          return this.pluginId;
        },
      });
      ctx.effect(() => {
        links = handle;
      });
    },
  });
  let stale!: () => void;
  const consumer = definePlugin({
    inject: [TasksView, Links],
    apply(ctx) {
      expect(Object.keys(ctx.tasksView).sort()).toEqual([
        "detailSection",
        "rowBadge",
      ]);
      expect("refresh" in ctx.taskLinks).toBe(false);
      stale = () =>
        ctx.tasksView.rowBadge.add({ id: "late", component: Blockers });
      ctx.tasksView.rowBadge.add({ id: "blockers", component: Blockers });
      ctx.tasksView.detailSection.add({ id: "blockers", component: Blockers });
    },
  });
  await graph.install(source("tasks", view), source("extension", consumer));
  render(root(apps));
  expect(screen.getByText("Owner: tasks")).toBeDefined();
  expect(reads).toEqual([]);
  await act(() => graph.install(source("model", provider)));
  expect(
    await screen.findByText("extension extension t1 initial"),
  ).toBeDefined();
  expect(
    await screen.findByText("extension extension t2 initial"),
  ).toBeDefined();
  expect(reads.splice(0).sort()).toEqual(["extension:t1", "extension:t2"]);
  data = "changed";
  await act(async () => links.refresh("blockers/t2"));
  expect(
    await screen.findByText("extension extension t2 changed"),
  ).toBeDefined();
  expect(reads.splice(0)).toEqual(["extension:t2"]);
  await act(async () => apps.reconnect());
  expect(
    await screen.findByText("extension extension t1 changed"),
  ).toBeDefined();
  expect(reads.splice(0).sort()).toEqual(["extension:t1", "extension:t2"]);
  await act(() => graph.remove("extension"));
  expect(screen.queryByText(/extension/)).toBeNull();
  expect(stale).toThrow();
  await act(async () => {
    links.refresh("blockers");
    apps.reconnect();
  });
  expect(reads).toEqual([]);
  expect(screen.getByText("Owner: tasks")).toBeDefined();
  await act(() => graph.stop());
  expect(screen.queryByText("Owner: tasks")).toBeNull();
  expect(report).not.toHaveBeenCalled();
});

it("keeps siblings mounted through a bad render and never publishes failed draft contributions", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { apps, graph, source } = mount();
  function add(id: string, text: string, duplicate = false) {
    return source(
      id,
      definePlugin({
        inject: [TasksView],
        apply(ctx) {
          const addOne = () =>
            ctx.tasksView.rowBadge.add({
              id: "same",
              component: () => {
                if (text === "boom") throw Error("render error");
                return <p>{text}</p>;
              },
            });
          addOne();
          if (duplicate) addOne();
        },
      }),
    );
  }
  await graph.install(
    source("tasks", view),
    add("first", "one"),
    add("second", "two"),
    add("third", "boom"),
  );
  render(root(apps));
  expect(screen.getByText("one")).toBeDefined();
  expect(screen.getByText("two")).toBeDefined();
  expect(screen.queryByText(/crashed/)).toBeNull();
  await expect(graph.install(add("first", "draft", true))).rejects.toThrow(
    "Duplicate",
  );
  expect(screen.queryByText("draft")).toBeNull();
  expect(screen.getByText("one")).toBeDefined();
  await act(() => graph.install(add("third", "repaired")));
  expect(screen.getByText("repaired")).toBeDefined();
  await act(() => graph.stop());
});

it("rebinds optional contributions and refuses a forged manifest before applying it", async () => {
  const { apps, graph, source } = mount();
  const applied = vi.fn();
  const optional = definePlugin({
    optional: [TasksView],
    apply(ctx) {
      applied();
      expect("tasksView" in ctx).toBe(false);
      ctx.inject([TasksView], (child) => {
        child.tasksView.detailSection.add({
          id: "optional",
          component: ({ taskId }) => <span>optional {taskId}</span>,
        });
      });
    },
  });
  await expect(
    graph.install(apps.source("forged", view.services, async () => optional)),
  ).rejects.toThrow("manifest");
  expect(applied).not.toHaveBeenCalled();
  await graph.install(source("extra", optional), source("tasks", view));
  render(root(apps));
  expect(screen.getByText("optional t2")).toBeDefined();
  await act(() => graph.remove("tasks"));
  expect(screen.queryByText("optional t2")).toBeNull();
  await act(() => graph.install(source("tasks", view)));
  await waitFor(() =>
    expect(screen.getAllByText("optional t2")).toHaveLength(1),
  );
  expect(applied).toHaveBeenCalledTimes(1);
  await act(() => graph.stop());
});

it("checks untyped outlet access against the selected owner and discards unpublished roots", async () => {
  const { apps, graph, source } = mount();
  const viewer = definePlugin({ inject: [TasksView], apply() {} });
  const native = source("viewer", viewer);
  let attack!: () => void;
  const other = source("other", view);
  await graph.install(source("tasks", view));
  await graph.install(other, {
    ...native,
    apply(scope) {
      attack = () => scope.outlet(TasksView.id, "rowBadge");
      expect(() =>
        scope.contribute("not-injected", "rowBadge", "bad", () => null),
      ).toThrow("Undeclared");
      expect(() =>
        scope.contribute(TasksView.id, "unknown", "bad", () => null),
      ).toThrow("Unknown");
    },
  });
  expect(attack).toThrow("owner");
  const failed = definePlugin({
    inject: [TasksView],
    apply() {
      throw Error("refused");
    },
  });
  await expect(graph.install(source("bad", failed))).rejects.toThrow("refused");
  expect(apps.root("bad")).toBeUndefined();
  expect(apps.root("other")).toBeUndefined();
  expect(apps.root("tasks")).toBeDefined();
  await graph.stop();
  expect(attack).toThrow();
});

const Feed = defineService("project-feed", {
  list: state({ id: z.string(), input: z.string(), output: z.string() }),
  update: method({ input: z.string(), output: z.string() }),
  changed: event(z.string()),
  secret: local<() => string>(),
});
const remote = (binding: string) => ({
  binding,
  providerId: "feed",
  contract: describeService(Feed),
});
function transport() {
  const reads: Extract<AppRequest, { kind: "state" }>["reads"] = [];
  const commands: Extract<AppRequest, { kind: "method" }>[] = [];
  const streams: {
    controller: ReadableStreamDefaultController<Uint8Array>;
    signal: AbortSignal;
    request: Extract<AppRequest, { kind: "watch" }>;
  }[] = [];
  let revision = 0;
  const reconcile = vi.fn();
  const client = new AppServiceClient(reconcile, async (request, signal) => {
    switch (request.kind) {
      case "describe":
        return Response.json([]);
      case "state":
        reads.push(...request.reads);
        return Response.json(
          request.reads
            .map(({ key, args }) => ({
              key,
              data: args.join("-") + ":" + revision,
            }))
            .reverse(),
        );
      case "method":
        commands.push(request);
        return Response.json({ result: request.args[0] });
      case "watch":
        return new Response(
          new ReadableStream({
            start(controller) {
              streams.push({ controller, signal, request });
              signal.addEventListener("abort", () => controller.close(), {
                once: true,
              });
            },
          }),
        );
    }
  });
  const send = (...messages: object[]) => {
    const { controller } = streams.at(-1)!;
    const data = new TextEncoder().encode(
      messages.map((item) => JSON.stringify(item) + "\n").join(""),
    );
    for (let i = 0; i < data.length; i += 11)
      controller.enqueue(data.slice(i, i + 11));
  };
  return {
    client,
    streams,
    reads,
    commands,
    reconcile,
    send,
    advance: () => {
      revision++;
    },
  };
}
function Listing() {
  const { list } = useService(Feed);
  const id = usePluginId();
  const a = useObserve(list("p", "open")),
    b = useObserve(list("p", "all")),
    c = useObserve(list("pp", "all"));
  return (
    <>
      {[a, b, c].map((item) =>
        item.status === "ready" ? (
          <span key={item.data}>
            {id} {item.data}
          </span>
        ) : null,
      )}
    </>
  );
}
it("streams updates to the right app generation and rereads only the matching filtered pages", async () => {
  const { apps, graph, source, report } = mount();
  const { client, streams, reads, commands, reconcile, send, advance } =
    transport();
  const events: string[] = [];
  const updates = new Map<string, (input: string) => Promise<string>>();
  const app = definePlugin({
    inject: [Feed],
    apply(ctx) {
      expect("secret" in ctx.projectFeed).toBe(false);
      ctx.on("project-feed/changed", (value) => {
        events.push(ctx.pluginId + ":" + value);
      });
      ctx.effect(() => {
        updates.set(ctx.pluginId, ctx.projectFeed.update);
      });
    },
  });
  const a = crypto.randomUUID(),
    b = crypto.randomUUID();
  const install = (id: string, binding: string) => {
    const { source: entry, providers } = projectAppServices(
      client,
      source(id, app),
      [remote(binding)],
    );
    return [entry, ...providers.map((p) => p.source)];
  };
  await graph.install(...install("left", a), ...install("right", b));
  const tree = (pluginId: string) => (
    <ServiceRoot apps={apps} pluginId={pluginId}>
      <Listing />
    </ServiceRoot>
  );
  render(
    <>
      {tree("left")}
      {tree("right")}
    </>,
  );
  await screen.findByText("left p-open:0");
  await screen.findByText("right pp-all:0");
  expect(reads.splice(0)).toHaveLength(6);
  const targets = streams.at(-1)!.request.targets;
  expect(targets).toHaveLength(4);
  const ready = { kind: "ready" };
  const update = {
    kind: "update",
    binding: a,
    member: "changed",
    value: "héllo",
  };
  advance();
  await act(async () => send(ready, update));
  await screen.findByText("right pp-all:1");
  expect(events).toEqual(["left:héllo"]);
  expect(reads.splice(0)).toHaveLength(6);
  advance();
  await act(async () => send({ ...update, member: "list", value: "p" }));
  await screen.findByText("left p-open:2");
  expect(screen.getByText("left p-all:2")).toBeDefined();
  expect(screen.getByText("left pp-all:1")).toBeDefined();
  expect(screen.getByText("right p-open:1")).toBeDefined();
  expect(
    reads
      .splice(0)
      .map((r) => [r.binding, ...r.args])
      .sort(),
  ).toEqual([
    [a, "p", "all"],
    [a, "p", "open"],
  ]);
  const old = updates.get("left")!;
  const peer = updates.get("right")!;
  await expect(Reflect.apply(old, null, [false])).rejects.toThrow(
    "Invalid service input",
  );
  await expect(old("save")).resolves.toBe("save");
  expect(commands).toEqual([
    { kind: "method", binding: a, member: "update", args: ["save"] },
  ]);
  const replacement = crypto.randomUUID();
  await act(() => graph.install(...install("left", replacement)));
  expect(updates.get("right")).toBe(peer);
  await expect(old("stale")).rejects.toThrow();
  await updates.get("left")!("new");
  expect(commands.map((c) => c.binding)).toEqual([a, replacement]);
  await act(() => graph.stop());
  expect(streams.every((s) => s.signal.aborted)).toBe(true);
  expect(report).not.toHaveBeenCalled();
  expect(reconcile).not.toHaveBeenCalled();
});

it("leaves missing readers cold, scopes optional watches and discards failed drafts before publishing", async () => {
  const { graph, source, report } = mount();
  const { client, streams, commands } = transport();
  const imported = vi.fn(),
    cleanup = vi.fn();
  const app = definePlugin({ inject: [Feed], apply: imported });
  const missing = projectAppServices(client, source("missing", app), []);
  await graph.install(missing.source);
  expect(imported).not.toHaveBeenCalled();
  const binding = remote(crypto.randomUUID());
  const extra = definePlugin({
    optional: [Feed],
    apply(ctx) {
      ctx.inject([Feed], (child) => {
        child.on("project-feed/changed", () => {});
        return cleanup;
      });
    },
  });
  const optional = projectAppServices(client, source("extra", extra), [
    binding,
  ]);
  await graph.install(optional.source);
  expect(streams).toEqual([]);
  const provider = optional.providers[0].source;
  await graph.install(provider);
  expect(streams).toHaveLength(1);
  await graph.remove(provider.pluginId);
  expect(streams[0].signal.aborted).toBe(true);
  expect(cleanup).toHaveBeenCalledOnce();
  const draft = definePlugin({
    inject: [Feed],
    apply(ctx) {
      ctx.on("project-feed/changed", () => {});
      return ctx.projectFeed.update("not committed").then(() => {});
    },
  });
  const failed = projectAppServices(client, source("draft", draft), [binding]);
  await expect(
    graph.install(failed.source, failed.providers[0].source),
  ).rejects.toThrow("active caller");
  expect(streams).toHaveLength(1);
  expect(commands).toEqual([]);
  expect(imported).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
  expect(() =>
    projectAppServices(client, source("missing", app), [binding, binding]),
  ).toThrow("Duplicate");
  expect(() =>
    projectAppServices(client, source("tasks", view), [binding]),
  ).toThrow("Undeclared");
  await graph.stop();
});

function display() {
  const report = vi.fn();
  const apps = new ServiceApps(appCoreNames, report);
  const views = builtinViews(vi.fn());
  const graph = apps.graph;
  const install = (id: string, definition: Definition) =>
    graph.install(apps.source(id, definition.services, async () => definition));
  return { report, graph, install, views };
}

it("checks renderer choices and language reservations before switching, preserving originals and repeated line targets", async () => {
  const { report, graph, install, views } = display();
  const id = "editors";
  const seen = new Map<string, object>();
  const capture = (key: string) =>
    function Render(props: { Original: ComponentType }) {
      useService(FileOpeners);
      seen.set(key, props);
      return <props.Original />;
    };
  const labels = { title: "Example", description: "Outline" };
  const source = {
    kind: "workspace" as const,
    threadId: null,
    projectId: "p",
    environmentId: "e",
    experimental_hostId: "host",
  };
  const request = { startLineNumber: 2, endLineNumber: 3 };
  const row = { id: "m", threadId: "t", projectId: "p", turnId: null };
  const path = "index.ts";
  const files = {
    old: { path, content: "old" },
    new: { path, content: "new" },
  };
  const make = (mode: string) =>
    definePlugin({
      inject: [FileOpeners, CodeRenderers, DiffRenderers, FenceRenderers],
      apply(ctx) {
        const files = {
          title: "Editor",
          extensions: ["ts"],
          filenames: [mode === "filename" ? "../file" : "BUILD.*"],
        };
        ctx.filesOpeners.file.add({
          id: "edit",
          options: files,
          component: capture("file"),
        });
        files.extensions[0] = "mutated";
        ctx.filesCode.code.add({
          id: "code",
          options: mode === "title" ? { title: "" } : labels,
          component: capture("code"),
        });
        ctx.filesDiff.diff.add({
          id: "diff",
          options: labels,
          component: capture("diff"),
        });
        ctx.threadsFences.fence.add({
          id: "chart",
          options: { languages: ["dot", "c++"] },
          component: capture("fence"),
        });
        const language =
          mode === "duplicate"
            ? "dot"
            : mode === "language"
              ? "BAD"
              : "mermaid";
        ctx.threadsFences.fence.add({
          id: "other",
          options: { languages: [language] },
          component: capture("other"),
        });
      },
    });
  try {
    await graph.install(views.source);
    await install(id, make("ok"));
    const first = views.collect(id)!;
    const set = first.registrations!;
    expect(set.fileOpeners[0]).toMatchObject({
      title: "Editor",
      extensions: ["ts"],
      filenames: ["build.*"],
    });
    expect(set.sourceCodeRenderers[0]).toMatchObject(labels);
    expect(set.diffRenderers[0]).toMatchObject(labels);
    expect(set.codeFenceRenderers.map((item) => item.languages)).toEqual([
      ["dot", "c++"],
      ["mermaid"],
    ]);
    const File = set.fileOpeners[0]!.component;
    const Code = set.sourceCodeRenderers[0]!.component;
    const Diff = set.diffRenderers[0]!.component;
    const Fence = set.codeFenceRenderers[0]!.component;
    const Original = () => <span>Original</span>;
    const show = (range: typeof request | null) => (
      <>
        <File
          source={source}
          path={path}
          experimental_lineRange={range}
          Original={Original}
        />
        <Code
          path={path}
          overflow="wrap"
          highlightedLines={{ start: 2, end: 4 }}
          content="source"
          Original={Original}
        />
        <Diff
          path={path}
          overflow="scroll"
          patch="@@"
          showLineNumbers={true}
          view="split"
          experimental_fullFileContents={files}
          Original={Original}
        />
        <Fence
          language="dot"
          status="streaming"
          code="graph"
          index={3}
          message={row}
          Original={Original}
        />
      </>
    );
    const view = render(show(request));
    expect(screen.getAllByText("Original")).toHaveLength(4);
    expect(seen.get("file")).toEqual({
      Original,
      path,
      source: {
        kind: "workspace",
        projectId: "p",
        environmentId: "e",
        threadId: null,
        hostId: "host",
      },
      lineRange: request,
    });
    expect(seen.get("code")).toEqual({
      Original,
      path,
      content: "source",
      highlightedLines: { start: 2, end: 4 },
      overflow: "wrap",
    });
    expect(seen.get("diff")).toEqual({
      Original,
      path,
      overflow: "scroll",
      patch: "@@",
      showLineNumbers: true,
      view: "split",
      fullFileContents: files,
    });
    expect(seen.get("fence")).toEqual({
      Original,
      language: "dot",
      status: "streaming",
      code: "graph",
      index: 3,
      message: row,
    });
    const range = () => (seen.get("file") as FileProps).lineRange;
    const initial = range();
    view.rerender(show(request));
    expect(range()).toBe(initial);
    view.rerender(show({ ...request }));
    expect(range()).not.toBe(initial);
    view.rerender(show(null));
    expect(range()).toBeNull();
    for (const bad of ["filename", "language", "duplicate", "title"]) {
      await expect(install(id, make(bad))).rejects.toThrow();
      expect(views.collect(id, first.contributions)).toBeUndefined();
    }
    await install("other", make("ok"));
    expect(
      views.collect("other")?.registrations?.codeFenceRenderers,
    ).toHaveLength(2);
    await install(id, make("ok"));
    expect(
      views.collect(id, first.contributions)?.registrations?.fileOpeners,
    ).toHaveLength(1);
    expect(report).not.toHaveBeenCalled();
  } finally {
    await graph.stop();
  }
});

it("keeps section-only consumers working, renders mobile headings and rejects a panel with an existing section ID", async () => {
  const { report, graph, install, views } = display();
  const old = defineService(
    "settings/view",
    { section: slot<Record<string, never>>() },
    { on: "app" },
  );
  const id = "display";
  const make = (mode: string) =>
    definePlugin({
      inject: [SettingsView],
      apply(ctx) {
        ctx.settingsView.section.add({
          id: "base",
          component: () => <span>Standard</span>,
        });
        ctx.settingsView.panel.add({
          id: mode === "duplicate" ? "base" : "compact",
          options: {
            title: "Compact",
            description: "Phone",
            page: mode === "page" ? ("wrong" as never) : "mobile",
          },
          component: () => <span>Mobile</span>,
        });
      },
    });
  try {
    await graph.install(views.source);
    await install(
      "previous",
      definePlugin({
        inject: [old],
        apply(ctx) {
          ctx.settingsView.section.add({ id: "base", component: () => null });
        },
      }),
    );
    expect(
      views.collect("previous")?.registrations?.settingsSections,
    ).toHaveLength(1);
    await install(id, make("ok"));
    const first = views.collect(id)!;
    setPluginSlotRegistrations(id, first.registrations!);
    const view = render(<PluginMobileSettingsSections pluginId={id} />);
    expect(await screen.findByText("Mobile")).toBeDefined();
    expect(screen.getByRole("heading", { name: "Compact" })).toBeDefined();
    expect(screen.getByText("Phone")).toBeDefined();
    expect(screen.queryByText("Standard")).toBeNull();
    view.unmount();
    await expect(install(id, make("duplicate"))).rejects.toThrow(
      "Duplicate contribution",
    );
    await expect(install(id, make("page"))).rejects.toThrow();
    expect(views.collect(id, first.contributions)).toBeUndefined();
    expect(report).not.toHaveBeenCalled();
  } finally {
    removePluginSlotRegistrations(id);
    await graph.stop();
  }
});

it("releases language reservations with the optional child instead of poisoning later attempts", async () => {
  const { report, graph, install, views } = display();
  const id = "conditional";
  const feature = defineService(
    "feature",
    { status: local<() => string>() },
    { on: "app" },
  );
  const provider = definePlugin({
    provides: [feature],
    apply(ctx) {
      ctx.provide(feature, { status: () => "ready" });
    },
  });
  try {
    await graph.install(views.source);
    await install(
      id,
      definePlugin({
        optional: [feature, FenceRenderers],
        apply(ctx) {
          ctx.inject([feature, FenceRenderers], (child) => {
            child.threadsFences.fence.add({
              id: "flow",
              options: { languages: ["dot"] },
              component: () => null,
            });
          });
        },
      }),
    );
    await install("provider", provider);
    const before = views.collect(id)!;
    expect(before.registrations?.codeFenceRenderers).toHaveLength(1);
    await graph.remove("provider");
    expect(views.collect(id, before.contributions)).toEqual({
      contributions: [],
      registrations: undefined,
    });
    await install("provider", provider);
    expect(views.collect(id)?.registrations?.codeFenceRenderers).toHaveLength(
      1,
    );
    expect(report).not.toHaveBeenCalled();
  } finally {
    await graph.stop();
  }
});

it("keeps machine and environment controls on the selected owner and revokes old changes", async () => {
  const { graph, views, install, report } = display();
  const id = "inputs";
  let machine: MachineInputProps | undefined;
  let environment: EnvironmentInputProps | undefined;
  const make = () =>
    definePlugin({
      inject: [MachineInputView, EnvironmentInputView],
      apply(ctx) {
        ctx.machinesInputView.machineInputs.add({
          id: "demo",
          component: (props) => {
            machine = props;
            return <span>Machine</span>;
          },
        });
        ctx.environmentsInputView.environmentInputs.add({
          id: "demo",
          component: (props) => {
            environment = props;
            return <span>Environment</span>;
          },
        });
      },
    });
  const provider = {
    id: "demo",
    pluginId: id,
    displayName: "Machine",
    inputs: { type: "object" },
    acceptsEmptyInputs: false,
  };
  function Picker({ owner }: { owner: string }) {
    const { value, blockedReason, control } = useMachineProviderInputs({
      provider: { ...provider, pluginId: owner },
      instanceId: "one",
    });
    return (
      <>
        {control}
        <span>{blockedReason ?? JSON.stringify(value)}</span>
      </>
    );
  }
  try {
    await graph.install(views.source);
    await install(id, make());
    const registered = views.collect(id)!.registrations!;
    setPluginSlotRegistrations(id, registered);
    const view = render(<Picker owner="other" />);
    expect(machine).toBeUndefined();
    expect(screen.getByText(/needs its plugin/)).toBeDefined();
    view.rerender(<Picker owner={id} />);
    expect(screen.getByText("Configure Machine.")).toBeDefined();
    expect(machine!.value).toBeNull();
    act(() =>
      machine!.onChange({ status: "blocked", reason: "Choose a region" }),
    );
    expect(screen.getByText("Choose a region")).toBeDefined();
    const settings = { region: "east" };
    act(() => machine!.onChange({ status: "ready", value: settings }));
    settings.region = "west";
    expect(machine!.value).toEqual({ region: "east" });
    expect(screen.getByText(JSON.stringify({ region: "east" }))).toBeDefined();
    expect(() =>
      machine!.onChange({ status: "ready", value: Infinity }),
    ).toThrow();
    const saved = machine!.onChange;
    view.unmount();
    expect(() => saved({ status: "ready", value: null })).toThrow();
    const Environment = registered.environmentProviderInputs[0]!.component;
    const update = vi.fn();
    const show = (owner: string, hostId?: string) => (
      <PluginContext.Provider value={owner}>
        <Environment
          projectId={hostId ? "p" : null}
          target={
            hostId ? { kind: "existing-host", hostId } : { kind: "new-host" }
          }
          onChange={update}
          value={null}
        />
      </PluginContext.Provider>
    );
    const form = render(show("other", "existing"));
    expect(environment).toBeUndefined();
    form.rerender(show(id, "existing"));
    const first = environment!;
    expect(first).toMatchObject({
      projectId: "p",
      target: { kind: "existing-host", hostId: "existing" },
      value: null,
    });
    const readReason = vi.fn(() => "Missing branch");
    first.onChange({
      status: "blocked",
      get reason() {
        return readReason();
      },
    });
    expect(readReason).toHaveBeenCalledOnce();
    form.rerender(show(id));
    expect(() => first.onChange({ status: "ready", value: {} })).toThrow();
    const next = environment!;
    expect(next).toMatchObject({
      projectId: null,
      target: { kind: "new-host" },
    });
    expect(() => next.onChange({ status: "blocked", reason: " " })).toThrow();
    next.onChange({ status: "ready", value: { branch: "work" } });
    await install(id, make());
    expect(() => next.onChange({ status: "ready", value: null })).toThrow();
    expect(update.mock.calls).toEqual([
      [{ status: "blocked", reason: "Missing branch" }],
      [{ status: "ready", value: { branch: "work" } }],
    ]);
    expect(report).not.toHaveBeenCalled();
  } finally {
    cleanup();
    removePluginSlotRegistrations(id);
    await graph.stop();
  }
});

it("binds page regions to one URL segment, projects new-thread params and omits the browser page", async () => {
  const { graph, views, install, report } = display();
  const pluginId = "pages";
  const parts = new Map<string, PageProps>();
  let target!: NewThreadProps;
  let toolbar!: ToolbarProps;
  const options = {
    title: "Notes",
    icon: "File",
    path: "notes",
    sidebar: true,
    header: true,
    headerTitle: true,
    hideFromNavigation: true,
  };
  const make = (mode: string) =>
    definePlugin({
      inject: [Pages, NewThreadPanels, BrowserToolbar],
      apply(ctx) {
        const page = {
          id: "notes",
          options: mode === "path" ? { ...options, path: "bad/path" } : options,
          component: function Page(props: PageProps) {
            useService(Pages);
            parts.set(props.part, props);
            return <span>{props.part}</span>;
          },
        };
        ctx.pluginPages.page.add(page);
        if (mode === "duplicate")
          ctx.pluginPages.page.add({ ...page, id: "other" });
        ctx.threadsNewPanels.newPanel.add({
          id: "new",
          options: { title: "New", layout: "flush" },
          component: (props) => {
            target = props;
            return null;
          },
        });
        ctx.pluginBrowserToolbar.toolbarItem.add({
          id: "action",
          options: { title: mode === "invalid" ? "" : "Inspect" },
          component: (props) => {
            toolbar = props;
            return null;
          },
        });
      },
    });
  try {
    await graph.install(views.source);
    await install(pluginId, make("ready"));
    const first = views.collect(pluginId)!;
    const set = first.registrations!;
    const page = set.navPanels[0]!;
    expect(page).toMatchObject({
      title: "Notes",
      icon: "File",
      path: "notes",
      experimental_hideFromNavigation: true,
    });
    const regions = [
      page.component,
      page.experimental_sidebar!,
      page.headerContent!,
      page.experimental_headerTitle!,
    ];
    const New = set.newThreadPanelActions[0]!.component;
    const Tool = set.browserToolbarActions[0]!.component;
    const params = { message: "seed" };
    const location = {
      threadId: "thread",
      tabId: "tab",
      url: "https://example.invalid/",
      isCompactViewport: false,
    };
    const view = render(
      <>
        {regions.map((Part, index) => (
          <Part key={index} subPath="item" experimental_search="?mode=edit" />
        ))}
        <New projectId={null} params={params} />
        <Tool {...location} experimental_page={null} />
      </>,
    );
    expect([...parts.keys()]).toEqual([
      "page",
      "sidebar",
      "header",
      "headerTitle",
    ]);
    for (const [part, value] of parts)
      expect(value).toEqual({ part, subPath: "item", search: "?mode=edit" });
    expect(target).toEqual({ projectId: null, params });
    expect(target.params).not.toBe(params);
    expect(toolbar).toEqual(location);
    expect(toolbar).not.toHaveProperty("experimental_page");
    view.rerender(<New projectId="project" params={null} />);
    expect(target).toEqual({ projectId: "project", params: null });
    for (const bad of ["duplicate", "invalid", "path"]) {
      await expect(install(pluginId, make(bad))).rejects.toThrow();
      expect(views.collect(pluginId, first.contributions)).toBeUndefined();
    }
    await graph.remove(pluginId);
    expect(
      views.collect(pluginId, first.contributions)?.registrations,
    ).toBeUndefined();
    expect(report).not.toHaveBeenCalled();
  } finally {
    await graph.stop();
  }
});

it("projects sidebar regions and revokes drawer and item actions when the destination leaves", async () => {
  const { graph, views, install, report } = display();
  const id = "nav";
  let list!: ThreadListProps;
  let header!: NavigationProps;
  let nav!: Extract<NavigationProps, { part: "items" }>;
  let metadata!: RowMetadataProps;
  const navigate = vi.fn(),
    activate = vi.fn();
  const item = {
    id: "projects",
    label: "Projects",
    pluginId: "pilot",
    isDisabled: false,
    isVisible: true,
    isLoading: false,
    shortcut: null,
  };
  const state = {
    items: [{ ...item, extra: "private" }],
    activeItemId: "projects",
    isHomeActive: false,
    isShortcutModifierHeld: true,
    actions: { activate },
  } as unknown as ExperimentalSidebarNavigationState;
  const read = vi
    .spyOn(sidebarNavigation, "useSidebarNavigation")
    .mockReturnValue(state);
  const definition = definePlugin({
    inject: [ThreadLists, SidebarNavigation, ThreadRows],
    apply(ctx) {
      ctx.threadsLists.threadList.add({
        id: "tasks",
        options: { title: "Tasks" },
        component: (props) => {
          list = props;
          return null;
        },
      });
      ctx.pluginNavigation.navigation.add({
        id: "rail",
        options: { title: "Projects", header: true, placement: "rail" },
        component: (props) => {
          if (props.part === "header") {
            header = props;
            return null;
          }
          nav = props;
          return <props.Original />;
        },
      });
      ctx.threadsRows.rowMetadata.add({
        id: "origin",
        options: { order: 7 },
        component: (props) => {
          metadata = props;
          return null;
        },
      });
    },
  });
  try {
    await graph.install(views.source);
    await install(id, definition);
    const ui = views.collect(id)!.registrations!;
    const List = ui.threadLists[0]!.component;
    const Meta = ui.threadRowMetadata[0]!.component;
    const entry = ui.experimentalSidebarNavigations[0]!;
    expect(entry.placement).toBe("rail");
    const Nav = entry.component,
      Header = entry.headerComponent!;
    const scroll = document.createElement("div");
    const thread = {
      id: "t",
      projectId: "p",
      providerId: "fake",
      displayTitle: "Thread",
      sectionId: null,
      parentThreadId: null,
      other: "private",
    } as unknown as PluginSidebarThread;
    const Original = () => <span>Host items</span>;
    const show = (compact: boolean) => (
      <>
        <Header width={104} controlSize={20} isCompactViewport={compact} />
        <List
          activeThreadId="t"
          activeProjectId="p"
          isCompactViewport={compact}
          onNavigate={navigate}
          experimental_scrollElement={scroll}
          searchQuery=""
        />
        <Nav
          placement="rail"
          isCompactViewport={compact}
          experimental_Original={Original}
        />
        <Meta thread={thread} data={undefined} />
      </>
    );
    const view = render(show(true));
    await settleLazyModules();
    expect(await screen.findByText("Host items")).toBeDefined();
    expect(header).toEqual({
      part: "header",
      width: 104,
      controlSize: 20,
      isCompactViewport: true,
    });
    expect(metadata).toEqual({
      threadId: "t",
      projectId: "p",
      providerId: "fake",
      displayTitle: "Thread",
      sectionId: null,
      parentThreadId: null,
    });
    expect(list.scrollElement).toBe(scroll);
    expect(list.activeThreadId).toBe("t");
    expect(list).not.toHaveProperty("searchQuery");
    expect(nav.items).toEqual([item]);
    expect(nav).not.toHaveProperty("actions");
    list.onNavigate();
    expect(navigate).toHaveBeenCalledOnce();
    const saved = nav.activate;
    saved("projects", "tab");
    expect(activate).toHaveBeenCalledExactlyOnceWith("projects", {
      target: "tab",
    });
    expect(() => saved("missing", "current")).toThrow();
    expect(() => saved("projects", "window" as never)).toThrow();
    for (const update of [
      { isVisible: false },
      { isDisabled: true },
      { isLoading: true },
    ]) {
      read.mockReturnValue({
        ...state,
        items: [{ ...state.items[0]!, ...update }],
      });
      view.rerender(show(true));
      expect(() => saved("projects", "current")).toThrow();
    }
    read.mockReturnValue({ ...state, items: [] });
    view.rerender(show(false));
    expect(list.isCompactViewport).toBe(false);
    expect(() => saved("projects", "tab")).toThrow();
    expect(activate).toHaveBeenCalledOnce();
    const close = list.onNavigate;
    read.mockReturnValue(state);
    view.rerender(show(false));
    await graph.remove(id);
    expect(() => saved("projects", "current")).toThrow();
    expect(close).toThrow();
    view.unmount();
    expect(close).toThrow();
    expect(navigate).toHaveBeenCalledOnce();
    expect(report).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
    await graph.stop();
  }
});

it("places grouped banners and cards, guards focus refs and checks item IDs across all surfaces", async () => {
  const { graph, views, install, report } = display();
  const id = "context";
  const parts = new Map<string, ItemProps>();
  const renderPart = (props: ItemProps) => {
    parts.set(props.part, props);
    if (props.part === "summary")
      return (
        <button ref={props.toggleRef} onClick={props.onToggle}>
          More
        </button>
      );
    if (props.part === "details")
      return <button ref={props.collapseRef}>Less</button>;
    return <span>{props.part}</span>;
  };
  const group = { group: "work", order: 2, title: "Build" };
  const make = (bad = "") =>
    definePlugin({
      inject: [ThreadContext, ThreadDetails],
      apply(ctx) {
        const row = {
          id: "build",
          options: { group: "work" },
          component: () => null,
        };
        if (bad === "row") ctx.threadsDetails.cardRow.add(row);
        ctx.threadsContextView.contextItem.add({
          id: "build",
          options:
            bad === "empty"
              ? group
              : {
                  ...group,
                  banner: { details: true, action: true },
                  card: "row",
                },
          component: renderPart,
        });
        if (bad === "section") ctx.threadsDetails.cardSection.add(row);
        ctx.threadsContextView.segment.add({
          id: bad === "segment" ? "build" : "bare",
          options: group,
          component: renderPart,
        });
      },
    });
  try {
    await graph.install(views.source);
    await install(id, make());
    const first = views.collect(id)!;
    const ui = first.registrations!;
    const item = ui.threadContextItems[0]!;
    expect(item).toMatchObject({
      group: "work",
      order: 2,
      banner: { title: "Build" },
      card: { kind: "row" },
    });
    expect(ui.threadContextSegments[0]!.details).toBeUndefined();
    const Summary = item.banner!.summary,
      Details = item.banner!.details!,
      Action = item.banner!.action!,
      Row = item.card!.component;
    const input = { threadId: "one", projectId: "p", environment: { id: "e" } };
    const toggle = vi.fn();
    const release = vi.fn();
    const toggleRef = vi.fn(() => release),
      collapseRef = vi.fn(() => release);
    const props = {
      ...input,
      onToggle: toggle,
      isExpanded: true,
      segments: [{ key: "context/build", pluginId: id }],
      toggleRef,
      collapseRef,
    };
    const view = render(
      <>
        <Summary {...props} />
        <Action {...props} />
        <Details {...props} />
        <Row {...input} />
      </>,
    );
    expect(toggleRef).toHaveBeenCalledWith(screen.getByText("More"));
    expect(collapseRef).toHaveBeenCalledWith(screen.getByText("Less"));
    expect([...parts.keys()]).toEqual(["summary", "action", "details", "row"]);
    expect(parts.get("row")).toEqual({
      threadId: "one",
      projectId: "p",
      environmentId: "e",
      part: "row",
    });
    const current = parts.get("summary") as SegmentProps;
    expect(current.segments).toEqual(props.segments);
    expect(current.segments[0]).not.toBe(props.segments[0]);
    screen.getByText("More").click();
    expect(toggle).toHaveBeenCalledOnce();
    for (const bad of ["row", "section", "segment", "empty"]) {
      await expect(install(id, make(bad))).rejects.toThrow();
      expect(views.collect(id, first.contributions)).toBeUndefined();
    }
    const assign = vi.fn((_node: HTMLElement | null) => {});
    view.rerender(<Summary {...props} threadId="two" toggleRef={assign} />);
    expect(assign).toHaveBeenCalledWith(screen.getByText("More"));
    expect(release).toHaveBeenCalledTimes(2);
    expect(() => current.onToggle()).toThrow();
    expect(() => current.toggleRef(null)).toThrow();
    const saved = parts.get("summary") as SegmentProps;
    await graph.remove(id);
    expect(() => saved.onToggle()).toThrow();
    view.unmount();
    expect(release).toHaveBeenCalledTimes(2);
    expect(assign).toHaveBeenLastCalledWith(null);
    expect(toggle).toHaveBeenCalledOnce();
    expect(report).not.toHaveBeenCalled();
  } finally {
    await graph.stop();
  }
});

it("selects namespaced timeline renderers without sharing payloads or retaining tool claims", async () => {
  const { graph, views, install, report } = display();
  const id = "timeline";
  const seen: TimelineProps[] = [];
  const View = (props: TimelineProps) => {
    seen.push(props);
    return <props.Original />;
  };
  const make = (mode = "") =>
    definePlugin({
      inject: [TimelineViews],
      apply(ctx) {
        const rows = ctx.threadsTimelineView.timeline;
        rows.add({
          id: mode === "foreign" ? "other/receipt" : "receipt",
          options: { kind: "extension" },
          component: View,
        });
        rows.add({
          id: "provider",
          options: { kind: "provider" },
          component: View,
        });
        const names = mode === "repeat" ? ["lookup", "lookup"] : ["lookup"];
        rows.add({
          id: "search",
          options: { kind: "tools", names },
          component: View,
        });
        names.push("unknown");
        if (mode === "duplicate")
          rows.add({
            id: "also",
            options: { kind: "tools", names },
            component: View,
          });
      },
    });
  try {
    await graph.install(views.source);
    await install(id, make());
    const first = views.collect(id)!;
    const ui = first.registrations!;
    setPluginSlotRegistrations(id, ui);
    const slots = getPluginSlotSnapshot().timelineRenderers;
    const ext = resolveTimelineRenderer(slots, {
      kind: "extension",
      extensionKind: "timeline/receipt",
    });
    const find = (providerPluginId: string | null, toolName: string) =>
      resolveTimelineRenderer(slots, {
        kind: "tool",
        providerPluginId,
        toolName,
      });
    expect(ext?.pluginId).toBe(id);
    expect(find(null, "unknown")).toBeNull();
    expect(find(id, "unknown")?.ownsTool).toBeUndefined();
    expect(find(id, "unknown")?.pluginId).toBe(id);
    expect(find("other", "bb:lookup")?.pluginId).toBe(id);
    expect(find("other", "external:lookup")).toBeNull();
    const Render = ext!.component;
    const props = {
      thread: { id: "one", providerId: null },
      row: {
        id: "r",
        threadId: "one",
        turnId: "t",
        kind: "timeline/receipt",
        toolName: null,
        callId: null,
        status: "pending" as const,
        startedAt: 12,
        completedAt: null,
      },
      presentation: {
        label: { pending: "Processing", completed: "Ready" },
        icon: { glyph: "File" },
      },
      payload: { items: ["first"] },
      Original: () => <span>Original</span>,
    };
    const view = render(<Render {...props} />);
    expect(screen.getByText("Original")).toBeDefined();
    const firstRead = seen[0]!;
    expect(firstRead).toEqual(props);
    expect(firstRead.presentation?.label).not.toBe(props.presentation.label);
    expect(firstRead.row).not.toBe(props.row);
    props.payload.items.push("second");
    expect(firstRead.payload).toEqual({ items: ["first"] });
    for (const bad of ["duplicate", "repeat", "foreign"]) {
      await expect(install(id, make(bad))).rejects.toThrow();
      expect(views.collect(id, first.contributions)).toBeUndefined();
    }
    await graph.remove(id);
    expect(find("other", "bb:lookup")).toBeNull();
    view.rerender(<Render {...props} presentation={null} />);
    expect(seen).toHaveLength(1);
    expect(screen.getByText("Original")).toBeDefined();
    expect(report).not.toHaveBeenCalled();
  } finally {
    removePluginSlotRegistrations(id);
    await graph.stop();
  }
});

it("preflights menus, restricts rename to the selected threads and expires edit and confirmation callbacks", async () => {
  const { graph, views, install, report } = display();
  const id = "menus";
  const rename = vi.fn(),
    edit = vi.fn(),
    confirm = vi.fn();
  let target!: ThreadTarget;
  let selected!: MessageSelection;
  let savedRename!: (threadId: string) => void;
  let savedConfirm!: () => void;
  let savedEdit!: () => void;
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const make = (bad = "") =>
    definePlugin({
      inject: [ThreadMenus, MessageMenus],
      apply(ctx) {
        const meta = {
          id: "rename",
          title: "Rename",
          group: "edit",
          icon: "File",
        };
        ctx.threadsMenus.register({
          ...meta,
          placement: "header",
          item(current) {
            target = current;
            return {
              label: "Rename",
              icon: "File",
              run({ requestRename }) {
                savedRename = requestRename;
                expect(() => requestRename("other")).toThrow();
                requestRename(current.threadId);
              },
            };
          },
          bulkItem(threads) {
            return {
              label: "Choose",
              icon: "File",
              choices: {
                items: threads.map(({ threadId }, i) => ({
                  id: threadId,
                  label: threadId,
                  disabled: i === 0,
                })),
              },
              run({ requestRename, value }) {
                requestRename(value!);
              },
            };
          },
        });
        if (bad === "duplicate")
          ctx.threadsMenus.register({ ...meta, item: () => null });
        ctx.threadsMessageMenus.register({
          ...meta,
          placement: "menu",
          surfaces: ["thread-view", "embedded-chat"],
          order: bad === "invalid" ? Infinity : 3,
          item(message) {
            if (!message.canEdit) return null;
            return {
              label: "Edit",
              run({ requestEdit, confirm }) {
                savedEdit = requestEdit!;
                savedConfirm = confirm;
                requestEdit!();
                confirm();
              },
            };
          },
          selectionItem(input) {
            selected = input;
            return {
              label: "Save selection",
              run({ confirm }) {
                savedConfirm = confirm;
                return pending;
              },
            };
          },
        });
      },
    });
  try {
    await graph.install(views.source);
    await install(id, make());
    const first = views.collect(id)!;
    const ui = first.registrations!;
    const menu = ui.threadActions[0]!;
    const messages = ui.messageActions[0]!;
    expect(menu.placement).toBe("header");
    expect(messages.experimental_placement).toBe("menu");
    const thread = {
      id: "one",
      projectId: "p",
      environment: { id: "e", path: "private" },
      parentThreadId: null,
      sectionId: null,
      pinnedAt: null,
      archivedAt: null,
      isHidden: false,
      isUnread: true,
    };
    const action = menu.item({ thread } as never)!;
    expect(target).toMatchObject({
      threadId: "one",
      projectId: "p",
      environmentId: "e",
    });
    expect(target).not.toHaveProperty("environment");
    const invoked = action.run({ requestRename: rename });
    expect(() => savedRename("one")).toThrow();
    await invoked;
    const bulk = menu.experimental_bulkItem!({
      threads: [thread, { ...thread, id: "two" }],
    } as never)!;
    await expect(
      bulk.run({ value: "one", requestRename: rename }),
    ).rejects.toThrow();
    await expect(
      bulk.run({ value: "other", requestRename: rename }),
    ).rejects.toThrow();
    await bulk.run({ value: "two", requestRename: rename });
    expect(rename.mock.calls).toEqual([["one"], ["two"]]);
    const message = {
      id: "m",
      threadId: "one",
      role: "user",
      text: "source",
      sourceSeqEnd: 8,
      experimental_messageSeq: 6,
      experimental_settled: true,
      experimental_attachments: ["private"],
    };
    expect(
      messages.experimental_item!({ message, requestEdit: null } as never),
    ).toBeNull();
    const item = messages.experimental_item!({
      message,
      requestEdit: edit,
    } as never)!;
    const running = item.run({ invokedFrom: "menu", confirm });
    expect(savedEdit).toThrow();
    expect(savedConfirm).toThrow();
    await running;
    for (const bad of ["invalid", "duplicate"]) {
      await expect(install(id, make(bad))).rejects.toThrow();
      expect(views.collect(id, first.contributions)).toBeUndefined();
    }
    const selection = { text: "source", markdown: "**source**" };
    const selectedAction = messages.experimental_selectionItem!({
      message,
      requestEdit: null,
      selection,
    } as never)!;
    expect(selected).toMatchObject({
      threadId: "one",
      messageId: "m",
      messageSeq: 6,
      sourceSeqEnd: 8,
      selection,
      canEdit: false,
    });
    expect(selected.selection).not.toBe(selection);
    expect(selected).not.toHaveProperty("experimental_attachments");
    const promise = selectedAction.run({ invokedFrom: "selection", confirm });
    await install(id, make());
    expect(savedConfirm).toThrow();
    finish();
    await expect(promise).rejects.toThrow();
    expect(menu.item({ thread } as never)).toBeNull();
    await expect(
      item.run({ invokedFrom: "button", confirm }),
    ).rejects.toThrow();
    expect(edit).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledOnce();
    expect(report).not.toHaveBeenCalled();
  } finally {
    finish();
    await graph.stop();
  }
});

it("shares one footer ID space and retires controls, openers and mounted dismissals", async () => {
  const { graph, views, install, report } = display();
  const id = "footer";
  const details = vi.fn(),
    dismiss = vi.fn();
  let savedDetails!: () => void;
  let savedDismiss!: () => void;
  let control!: (id: string, command: "open" | "toggle" | "close") => void;
  const make = (bad = "") =>
    definePlugin({
      inject: [SidebarFooter],
      apply({ pluginFooter: footer, effect }) {
        const options = { label: "Status", icon: "File" };
        const action = () =>
          footer.register({
            ...options,
            id: bad ? "status" : "details",
            run({ openPluginDetails }) {
              savedDetails = openPluginDetails;
              openPluginDetails();
            },
          });
        if (bad !== "after") action();
        footer.disclosure.add({
          id: "status",
          options,
          component: function Status({ dismiss }) {
            useService(SidebarFooter);
            savedDismiss = dismiss;
            return <button onClick={dismiss}>Done</button>;
          },
        });
        if (bad === "after") action();
        effect(() => {
          control = footer.control;
          footer.control("status", "open");
        });
      },
    });
  try {
    await graph.install(views.source);
    await install(id, make());
    const first = views.collect(id)!;
    setPluginSlotRegistrations(id, first.registrations!);
    const entries = getPluginSlotSnapshot().sidebarFooterItems.filter(
      (row) => row.pluginId === id,
    );
    const button = entries.find((row) => row.kind === "action")!;
    const panel = entries.find((row) => row.kind === "disclosure")!;
    const command = () => panel.runtime.getSnapshot().command;
    expect(command()?.kind).toBe("open");
    let foreign!: (id: string, command: "open" | "close" | "toggle") => void;
    await install(
      "second",
      definePlugin({
        inject: [SidebarFooter],
        apply(ctx) {
          foreign = ctx.pluginFooter.control;
        },
      }),
    );
    expect(() => foreign("status", "close")).toThrow();
    const sequence = command()!.sequence;
    control("status", "toggle");
    panel.runtime.acknowledgeCommand(sequence);
    expect(command()?.kind).toBe("toggle");
    expect(() => control("details", "open")).toThrow();
    expect(() => control("status", "other" as never)).toThrow();
    const pending = button.onActivate({ openPluginDetails: details } as never);
    expect(savedDetails).toThrow();
    await pending;
    const Panel = panel.component;
    const view = render(<Panel dismiss={dismiss} />);
    screen.getByText("Done").click();
    view.unmount();
    expect(savedDismiss).toThrow();
    for (const bad of ["before", "after"]) {
      await expect(install(id, make(bad))).rejects.toThrow();
      expect(views.collect(id, first.contributions)).toBeUndefined();
    }
    control("status", "close");
    expect(command()?.kind).toBe("close");
    const previous = control;
    await install(id, make());
    expect(() => previous("status", "open")).toThrow();
    await expect(
      button.onActivate({ openPluginDetails: details } as never),
    ).rejects.toThrow();
    expect(details).toHaveBeenCalledOnce();
    expect(dismiss).toHaveBeenCalledOnce();
    expect(report).not.toHaveBeenCalled();
  } finally {
    removePluginSlotRegistrations(id);
    await graph.stop();
  }
});
