// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  defineService,
  slot,
  state,
  local,
  type Provider,
} from "@get-bb/plugin";
import {
  definePlugin,
  Outlet,
  useObserve,
  useService,
  type Definition,
} from "@get-bb/plugin/app";
import { ServiceApps, ServiceRoot } from "./ServiceApps";
import { usePluginId } from "./plugin-context";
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
