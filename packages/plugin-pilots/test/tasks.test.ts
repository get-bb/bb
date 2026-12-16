import {
  ServiceGraph,
  readServiceEntry,
  type ServiceSource,
} from "@bb/plugin-runtime";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { definePlugin, type Definition } from "@get-bb/plugin/server";
import type { ServiceClient } from "@get-bb/plugin";
import { createStore } from "../../../plugins/tasks/api/index.js";
import { watchTasks } from "../tasks/store.js";
import pilot from "../tasks/server.js";
import { Tasks, type TaskChange } from "@get-bb/tasks-api";
import { expect, it, vi } from "vitest";

it("discards changes from rolled back SQLite transactions including nested releases", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "tasks-pilot" });
  const committed = vi.fn();
  try {
    const store = watchTasks(createStore(bb), committed);
    const project = store.tasks.createProject({
      name: "Release",
      prefix: "REL",
      color: "green",
    });
    committed.mockClear();
    const create = () =>
      store.tasks.createTask({ projectId: project.id, title: "Release" });
    expect(() =>
      store.transaction(() => {
        store.transaction(create);
        expect(committed).not.toHaveBeenCalled();
        throw Error("cancel batch");
      }),
    ).toThrow("cancel batch");
    expect(store.tasks.listTasks()).toEqual([]);
    expect(committed).not.toHaveBeenCalled();
    const kept = store.transaction(() => {
      const task = create();
      expect(() =>
        store.transaction(() => {
          store.tasks.deleteTask(task.id);
          throw Error("cancel deletion");
        }),
      ).toThrow("cancel deletion");
      return task;
    });
    expect(store.tasks.listTasks()).toEqual([kept]);
    expect(committed).toHaveBeenCalledExactlyOnceWith([
      {
        kind: "task",
        count: true,
        event: { kind: "created", projectId: project.id, id: kept.id },
      },
    ]);
  } finally {
    await harness.dispose();
  }
});

it("publishes only committed changes to scoped readers, including nested moves, CLI renames and cascade deletes", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "tasks-pilot" });
  const failure = vi.fn();
  const graph = new ServiceGraph(failure);
  const origin = (pluginId: string) => ({
    pluginId,
    coreNames: new Set<string>(),
    runtime: "server" as const,
  });
  function source(id: string, definition: Definition): ServiceSource {
    return {
      ...readServiceEntry(definition.services, origin(id)),
      async apply(scope) {
        if (!("apply" in definition) || typeof definition.apply !== "function")
          throw Error("Missing entry");
        await definition.apply(scope);
      },
    };
  }
  const changes: TaskChange[] = [];
  const paths: string[] = [];
  let tasks!: ServiceClient<typeof Tasks>;
  const reader = definePlugin({
    inject: [Tasks],
    apply(ctx) {
      tasks = ctx.tasks;
      ctx.on("tasks/changed", (change) => {
        changes.push(change);
      });
    },
  });
  const reset = () => {
    paths.length = 0;
    changes.length = 0;
  };
  try {
    const owner = await pilot(bb);
    await graph.install(
      source("tasks-pilot", owner),
      source("reader", reader),
      {
        ...readServiceEntry(reader.services, origin("view")),
        apply(ctx) {
          for (const name of ["get", "list", "openCount", "projects"])
            ctx.on("tasks", name, (id) => {
              paths.push(typeof id === "string" ? name + "/" + id : name);
            });
        },
      },
    );
    const write = (name: string, input: Record<string, string | boolean>) =>
      harness.callRpc(name, input);
    await write("createProject", {
      name: "Alpha",
      prefix: "ALP",
      color: "red",
    });
    await write("createProject", {
      name: "Beta",
      prefix: "BET",
      color: "blue",
    });
    const [a, b] = await tasks.projects();
    expect(paths).toEqual(["projects", "projects"]);
    reset();
    await write("createTask", { projectId: a.id, title: "Parent" });
    const parent = (await tasks.getByKey("ALP-1"))!;
    await write("createTask", {
      projectId: a.id,
      title: "Child",
      parentTaskId: parent.id,
    });
    const child = (await tasks.getByKey("ALP-2"))!;
    expect(changes).toEqual(
      [parent, child].map(({ id, projectId }) => ({
        id,
        projectId,
        kind: "created",
      })),
    );
    expect(paths).toEqual(
      [parent, child].flatMap((t) => [
        "openCount",
        "get/" + t.id,
        "list/" + a.id,
      ]),
    );
    reset();
    await write("moveTaskToProject", { taskId: parent.id, projectId: b.id });
    expect(changes).toEqual(
      [parent, child].map(({ id }) => ({
        id,
        kind: "moved",
        projectId: b.id,
        previousProjectId: a.id,
      })),
    );
    expect(paths).toEqual([
      "get/" + parent.id,
      "list/" + b.id,
      "list/" + a.id,
      "get/" + child.id,
    ]);
    expect(await tasks.getByKey(parent.key)).toMatchObject({
      id: parent.id,
      key: "BET-1",
    });
    expect((await tasks.list(a.id, {})).tasks).toEqual([]);
    reset();
    await write("moveTaskToProject", { taskId: parent.id, projectId: b.id });
    expect(await write("deleteProject", { projectId: b.id })).toMatchObject({
      ok: false,
    });
    expect(paths).toEqual([]);
    expect(changes).toEqual([]);
    const rename = await harness.runCli([
      "project",
      "update",
      "BET",
      "--rename-prefix",
      "NEXT",
    ]);
    expect(rename.exitCode, rename.stderr).toBe(0);
    expect(await tasks.get(child.id)).toMatchObject({ key: "NEXT-2" });
    expect(paths.sort()).toEqual(
      [
        "projects",
        "get/" + child.id,
        "get/" + parent.id,
        "list/" + b.id,
      ].sort(),
    );
    expect(changes.map((c) => c.kind)).toEqual(["updated", "updated"]);
    reset();
    await write("boardMove", { taskId: parent.id, status: "done" });
    expect(paths).toEqual(["openCount", "get/" + parent.id, "list/" + b.id]);
    expect(await tasks.openCount()).toBe(1);
    reset();
    await write("deleteTask", { taskId: parent.id });
    expect(changes).toEqual([
      { id: parent.id, kind: "deleted", projectId: b.id },
      { id: child.id, kind: "updated", projectId: b.id },
    ]);
    expect(paths).toEqual([
      "get/" + parent.id,
      "list/" + b.id,
      "get/" + child.id,
    ]);
    expect(await tasks.get(child.id)).toMatchObject({ parentTaskId: null });
    reset();
    await write("deleteProject", { projectId: b.id, force: true });
    expect(changes).toEqual([
      { id: child.id, kind: "deleted", projectId: b.id },
    ]);
    expect(paths).toEqual([
      "projects",
      "openCount",
      "get/" + child.id,
      "list/" + b.id,
    ]);
    expect(await tasks.get(child.id)).toBeNull();
    expect(await tasks.openCount()).toBe(0);
    expect(failure).not.toHaveBeenCalled();
    await graph.remove("reader", "view");
    reset();
    await write("createTask", { projectId: a.id, title: "After removal" });
    expect(changes).toEqual([]);
    expect(paths).toEqual([]);
  } finally {
    await graph.stop();
    await harness.dispose();
  }
});
