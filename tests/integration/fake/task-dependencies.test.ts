import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import { describeServices } from "@get-bb/plugin";
import { appCatalogSchema } from "@bb/domain/plugin-app-services";
import { getPluginKvValue } from "@bb/db";
import { createNodeBbSdk } from "@bb/sdk";
import { taskSummary, Tasks } from "@get-bb/tasks-api";
import * as v from "valibot";
import { expect, it } from "vitest";
import { z } from "zod";
import { INTEGRATION_APP_VERSION } from "../helpers/builtin-plugin-fixture.js";
import { createIntegrationFetch } from "../helpers/fetch.js";
import { withHarness } from "../helpers/harness.js";
import { buildTasksPair } from "../helpers/task-dependencies.js";

async function failingReader(root: string) {
  const dir = join(root, "unavailable");
  await mkdir(dir);
  const serviceManifest = describeServices({ provides: [Tasks] });
  const meta = {
    name: "bb-plugin-unavailable",
    version: "0.1.0",
    type: "module",
    bb: {
      name: "Unavailable",
      description: "Fail all reads",
      branding: { icon: "Zap" },
      server: "./server.ts",
    },
  };
  await writeFile(join(dir, "package.json"), JSON.stringify(meta));
  await writeFile(
    join(dir, "server.ts"),
    `
     function fail(){throw Error("Temporary read failure")}
     export default {
       services:${JSON.stringify(serviceManifest)},
       apply(ctx){ctx.provide("tasks",{get:fail,getByKey:fail,list:fail,projects:fail,openCount:fail})}
     }
   `,
  );
  const toolchain = await resolvePluginBuildToolchain(dir, {
    onFetchStart() {
      throw Error("Expected local tools");
    },
  });
  await buildPluginServer(dir, INTEGRATION_APP_VERSION, toolchain, {
    serviceManifest,
  });
  meta.bb.server = "./dist/server.js";
  await writeFile(join(dir, "package.json"), JSON.stringify(meta));
  return "path:" + dir;
}

it("runs Task Dependencies from a clean project, persists links and reconciles missed changes without Tasks writes", async () => {
  await withHarness(async (harness) => {
    const { plugins } = createNodeBbSdk({
      baseUrl: harness.serverUrl,
      fetch: createIntegrationFetch(harness.server.localAuthorization),
    });
    const dir = join(harness.server.config.dataDir, "independent");
    const { tasks, links, serviceManifest, appManifest } = await buildTasksPair(
      dir,
      INTEGRATION_APP_VERSION,
    );
    for (const root of [tasks, links])
      expect((await readdir(root)).sort()).toEqual(["dist", "package.json"]);
    expect(serviceManifest.inject.map(({ contract }) => contract.id)).toEqual([
      "tasks",
      "storage/kv",
    ]);
    expect(serviceManifest.provides.map((c) => c.id)).toEqual([
      "task-dependencies",
    ]);
    expect(appManifest.inject.map(({ contract }) => contract.id)).toEqual([
      "tasks/view",
      "task-dependencies",
    ]);
    expect(appManifest.provides).toEqual([]);
    const request = createIntegrationFetch(harness.server.localAuthorization);
    const post = (body: object) =>
      request(harness.serverUrl + "/api/v1/plugins/services/apps", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const install = () => plugins.install({ source: "path:" + links });
    const extension = await install();
    expect(
      extension.context?.state,
      extension.statusDetail ?? "before Tasks",
    ).toBe("waiting");
    const pluginId = extension.id;
    const stored = () =>
      JSON.parse(
        getPluginKvValue(harness.db, pluginId, "dependencies.v1") ?? "null",
      ) as unknown;
    const call = (member: string, id: string, input?: Record<string, string>) =>
      plugins.experimental_callService({
        providerId: pluginId,
        contractId: "task-dependencies",
        member,
        id,
        input,
      });
    const blockers = async (id: string) =>
      v.parse(v.array(taskSummary), await call("blockers", id));
    const blocks = async (id: string) =>
      v.parse(v.array(taskSummary), await call("blocks", id));
    const link = (id: string, blockerId: string) =>
      call("link", id, { blockerId });
    const unlink = (id: string, blockerId: string) =>
      call("unlink", id, { blockerId });
    const missing = "00000000000000000000000000";
    await expect(blockers(missing)).rejects.toThrow();
    expect(stored()).toBeNull();
    const owner = await plugins.install({ source: "path:" + tasks });
    expect(owner.status, owner.statusDetail ?? "install Tasks").toBe("running");
    const catalog = appCatalogSchema.parse(
      await (await post({ kind: "describe" })).json(),
    );
    const app = catalog.find((item) => item.pluginId === pluginId)!;
    expect(app.declaration).toEqual({ serviceManifest: appManifest });
    expect(app.servers).toHaveLength(1);
    expect(app.servers[0]).toMatchObject({
      providerId: pluginId,
      contract: serviceManifest.provides[0],
    });
    const { binding } = app.servers[0];
    const edit = (method: string, input: Record<string, string>) =>
      plugins.callRpc({
        pluginId: owner.id,
        method,
        input,
        outputSchema: z.unknown(),
      });
    const read = (member: string, id?: string) =>
      plugins.experimental_callService({
        contractId: Tasks.id,
        providerId: owner.id,
        member,
        id,
      });
    const lookup = async (key: string) =>
      v.parse(taskSummary, await read("getByKey", key));
    for (const prefix of ["API", "WEB"])
      await edit("createProject", { name: prefix, prefix, color: "red" });
    const [api, web] = v.parse(
      Tasks.members.projects.output,
      await read("projects"),
    );
    for (const [projectId, title] of [
      [api.id, "Ship"],
      [web.id, "Test"],
      [web.id, "Review"],
    ]) {
      await edit("createTask", { projectId, title, status: "todo" });
    }
    const ship = await lookup("API-1");
    const test = await lookup("WEB-1");
    const review = await lookup("WEB-2");
    const before = await edit("getTask", { taskId: ship.id });
    expect(await blockers(ship.id)).toEqual([]);
    await expect(link(ship.id, missing)).rejects.toThrow();
    await expect(link(ship.id, ship.id)).rejects.toThrow();
    await expect(
      call("link", ship.id, { blockerId: test.id, label: "blocked" }),
    ).rejects.toThrow();
    expect(stored()).toBeNull();
    expect(
      await Promise.all([
        link(ship.id, test.id),
        post({
          kind: "method",
          binding,
          member: "link",
          args: [ship.id, { blockerKey: review.key }],
        }).then(async (response) => {
          expect(response.status).toBe(200);
          return z.object({ result: z.boolean() }).parse(await response.json())
            .result;
        }),
      ]),
    ).toEqual([true, true]);
    expect(await link(ship.id, test.id)).toBe(false);
    expect((await blockers(ship.id)).map((t) => t.key).sort()).toEqual([
      "WEB-1",
      "WEB-2",
    ]);
    expect(await blocks(review.id)).toEqual([ship]);
    expect(await edit("getTask", { taskId: ship.id })).toEqual(before);
    expect(
      getPluginKvValue(harness.db, owner.id, "dependencies.v1"),
    ).toBeUndefined();
    expect(await unlink(ship.id, review.id)).toBe(true);
    expect(await unlink(ship.id, review.id)).toBe(false);
    expect(await link(test.id, review.id)).toBe(true);
    await expect(link(review.id, ship.id)).rejects.toThrow();
    expect(await blocks(review.id)).toEqual([test]);
    await edit("updateTask", { taskId: test.id, status: "done" });
    expect(await blockers(ship.id)).toEqual([{ ...test, status: "done" }]);
    await edit("moveTaskToProject", { taskId: test.id, projectId: api.id });
    expect(await blockers(ship.id)).toEqual([
      { ...test, status: "done", key: "API-2", projectId: api.id },
    ]);
    await plugins.disable({ pluginId });
    expect(
      (
        await post({
          kind: "method",
          binding,
          member: "unlink",
          args: [ship.id, { blockerId: test.id }],
        })
      ).status,
    ).toBe(422);
    await edit("deleteTask", { taskId: review.id });
    expect(stored()).toHaveLength(2);
    await plugins.enable({ pluginId });
    expect(await blockers(test.id)).toEqual([]);
    expect(stored()).toEqual([{ taskId: ship.id, blockerId: test.id }]);
    await plugins.disable({ pluginId: owner.id });
    await expect(blockers(ship.id)).rejects.toThrow();
    expect(stored()).toHaveLength(1);
    await plugins.enable({ pluginId: owner.id });
    expect(await blocks(test.id)).toEqual([ship]);
    await plugins.experimental_useServiceProvider({
      contractId: Tasks.id,
      pluginId: owner.id,
    });
    const unavailable = await plugins.install({
      source: await failingReader(dir),
    });
    await plugins.experimental_useServiceProvider({
      contractId: Tasks.id,
      pluginId: unavailable.id,
    });
    await expect(blockers(ship.id)).rejects.toThrow();
    expect(stored()).toEqual([{ taskId: ship.id, blockerId: test.id }]);
    await plugins.experimental_useServiceProvider({
      contractId: Tasks.id,
      pluginId: owner.id,
    });
    expect(await blocks(test.id)).toEqual([ship]);
    await plugins.reload({ pluginId });
    expect(await blocks(test.id)).toEqual([ship]);
    await plugins.remove({ pluginId });
    await expect(blockers(ship.id)).rejects.toThrow();
    const installed = await install();
    expect(installed.id).toBe(pluginId);
    expect(await blocks(test.id)).toEqual([ship]);
    await edit("deleteTask", { taskId: test.id });
    expect(await blockers(ship.id)).toEqual([]);
    expect(stored()).toEqual([]);
    expect(await edit("getTask", { taskId: ship.id })).toEqual(before);
  });
}, 90000);
