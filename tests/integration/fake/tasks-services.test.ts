import { join } from "node:path";
import { buildTasks } from "@bb/plugin-pilots/tasks";
import { createNodeBbSdk } from "@bb/sdk";
import { appCatalogSchema } from "@bb/domain/plugin-app-services";
import { describeServices } from "@get-bb/plugin";
import { Tasks, TasksView } from "@get-bb/tasks-api";
import { expect, it } from "vitest";
import * as v from "valibot";
import { z } from "zod";
import { INTEGRATION_APP_VERSION } from "../helpers/builtin-plugin-fixture.js";
import { withHarness } from "../helpers/harness.js";
import { createIntegrationFetch } from "../helpers/fetch.js";

it("shares Tasks records between installed V1 commands and typed reads across moves and reactivation", async () => {
  await withHarness(async (harness) => {
    const { plugins } = createNodeBbSdk({
      baseUrl: harness.serverUrl,
      fetch: createIntegrationFetch(harness.server.localAuthorization),
    });
    const dir = join(harness.server.config.dataDir, "tasks-pilot");
    await buildTasks(dir, INTEGRATION_APP_VERSION);
    const owner = await plugins.install({ source: "path:" + dir });
    expect(owner.status, owner.statusDetail ?? "install").toBe("running");
    const pluginId = owner.id;
    const bundle = owner.app.bundle!;
    expect(bundle.jsUrl).toContain("bb_services=1");
    const request = createIntegrationFetch(harness.server.localAuthorization);
    const catalog = await request(
      harness.serverUrl + "/api/v1/plugins/services/apps",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "describe" }),
      },
    );
    expect(catalog.status).toBe(200);
    const installed = appCatalogSchema
      .parse(await catalog.json())
      .find((item) => item.pluginId === pluginId);
    expect(installed).toEqual({
      hash: bundle.hash,
      pluginId,
      declaration: {
        serviceManifest: describeServices({ provides: [TasksView] }),
        v1Owner: true,
      },
      servers: [],
    });
    const css = await request(harness.serverUrl + bundle.cssUrl);
    expect(css.status).toBe(200);
    expect(await css.text()).toContain("tasks-pilot");
    const js = await request(harness.serverUrl + bundle.jsUrl);
    expect(js.status).toBe(200);
    expect(await js.text()).toContain("v1App");
    const write = (method: string, input: Record<string, string | boolean>) =>
      plugins.callRpc({ pluginId, method, input, outputSchema: z.unknown() });
    const read = (
      member: string,
      id?: string,
      input?: Record<string, string | number | string[]>,
    ) =>
      plugins.experimental_callService({
        contractId: Tasks.id,
        providerId: pluginId,
        member,
        id,
        input,
      });
    const projects = async () =>
      v.parse(Tasks.members.projects.output, await read("projects"));
    const get = async (id: string) =>
      v.parse(Tasks.members.get.output, await read("get", id));
    const page = async (id: string, cursor?: string) =>
      v.parse(
        Tasks.members.list.output,
        await read("list", id, {
          limit: 1,
          search: "Ticket",
          statuses: ["todo"],
          ...(cursor ? { cursor } : {}),
        }),
      );
    await write("createProject", {
      name: "Alpha",
      prefix: "APP",
      color: "blue",
    });
    await write("createProject", {
      name: "Beta",
      prefix: "APP1",
      color: "red",
    });
    const [a, b] = await projects();
    expect(a.prefix).toBe("APP");
    expect(b.prefix).toBe("APP1");
    for (const projectId of [a.id, a.id, b.id]) {
      await write("createTask", {
        projectId,
        title: "Ticket",
        description: "Not a public field",
        status: "todo",
      });
    }
    const first = await page(a.id);
    expect(first.tasks).toHaveLength(1);
    expect(first.nextCursor).toBeTruthy();
    const second = await page(a.id, first.nextCursor!);
    expect(second.nextCursor).toBeNull();
    expect(second.tasks).toHaveLength(1);
    const [task] = first.tasks;
    expect(second.tasks[0].id).not.toBe(task.id);
    expect(await read("get", task.id)).toEqual(task);
    expect(await read("getByKey", task.key)).toEqual(task);
    expect(await read("openCount")).toBe(3);
    await expect(page(b.id, first.nextCursor!)).rejects.toThrow();
    await expect(read("get", task.key)).rejects.toThrow();
    await expect(read("list", a.id, { projectId: b.id })).rejects.toThrow();
    await write("updateTask", {
      taskId: task.id,
      status: "done",
      title: "Shipped",
    });
    expect(await read("openCount")).toBe(2);
    expect(await get(task.id)).toMatchObject({
      status: "done",
      title: "Shipped",
    });
    await write("moveTaskToProject", { taskId: task.id, projectId: b.id });
    const moved = await get(task.id);
    expect(moved).toMatchObject({
      id: task.id,
      key: "APP1-2",
      projectId: b.id,
    });
    expect(await read("getByKey", task.key)).toEqual(moved);
    expect((await page(a.id)).tasks).toEqual(second.tasks);
    expect(await read("list", b.id, { search: "Shipped" })).toEqual({
      tasks: [moved],
      nextCursor: null,
    });
    await plugins.disable({ pluginId });
    await expect(get(task.id)).rejects.toThrow();
    await plugins.enable({ pluginId });
    expect(await get(task.id)).toEqual(moved);
    await write("deleteTask", { taskId: task.id });
    expect(await get(task.id)).toBeNull();
    expect(await read("getByKey", task.key)).toBeNull();
    expect(await read("openCount")).toBe(2);
  });
});
