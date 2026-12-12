import { expect, it, vi } from "vitest";
import {
  definePlugin,
  hosts,
  environments,
  projects,
  type Projects,
  testFactory,
  type Hosts,
  type Environments,
} from "../../next.js";
import { createFakePluginHost } from "../index.js";

it("binds host reads and lifecycle commands to the owner and rejects stale work", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "machines" });
  const { sdk } = harness;
  let service: Hosts | undefined;
  await testFactory(
    definePlugin({
      inject: { machines: hosts },
      apply(ctx) {
        expect(ctx).not.toHaveProperty("legacy");
        expect(ctx).not.toHaveProperty("hosts");
        service = ctx.machines;
      },
    }),
  )(bb);
  if (!service) throw new Error("Missing hosts");
  expect(() => service?.byId(" ")).toThrow();
  const ref = service.byId("one");
  expect(sdk.calls).toHaveLength(0);
  for (const name of [
    "list",
    "get",
    "experimental_resume",
    "experimental_suspend",
    "experimental_providerCliInstallJobs.wait",
    "experimental_reconnect",
  ])
    sdk.stub("hosts." + name, async () => null);
  await service.list({ includeCreating: true });
  const controller = new AbortController();
  await ref.get({ includeRemoved: true, signal: controller.signal });
  await ref.suspend();
  await ref.resume();
  await ref.providerCli.jobs.wait({ jobId: "install" });
  expect(sdk.calls.map((c) => c.args[0])).toMatchObject([
    { includeCreating: true },
    { hostId: "one", includeRemoved: true },
    { hostId: "one" },
    { hostId: "one" },
    { hostId: "one", jobId: "install" },
  ]);
  controller.abort();
  await expect(
    ref.reconnect({ signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  await harness.dispose();
  await expect(ref.resume()).rejects.toMatchObject({ name: "AbortError" });
  expect(sdk.calls).toHaveLength(5);
});

it("folds reconnects into host invalidation and unsubscribes exactly once on unload", async () => {
  const unsubscribe = vi.fn();
  const callbacks: Array<() => void> = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "machines",
    sdk: {
      subscribe(args) {
        if (args.event === "host:changed")
          callbacks.push(() =>
            args.callback({
              entity: "host",
              type: "changed",
              id: "one",
              changes: ["host-connected"],
            }),
          );
        if (args.event === "realtime:connection")
          callbacks.push(() =>
            args.callback({
              state: "connected",
              reconnectDelayMs: null,
              reconnected: true,
            }),
          );
        return unsubscribe;
      },
    },
  });
  const listen = vi.fn();
  let off = () => {};
  await testFactory(
    definePlugin({
      inject: { hosts },
      apply(ctx) {
        off = ctx.hosts.onChange(listen);
      },
    }),
  )(bb);
  callbacks.forEach((call) => call());
  expect(listen.mock.calls).toMatchObject([
    [{ type: "changed", id: "one" }],
    [{ type: "reconnected" }],
  ]);
  await harness.dispose();
  off();
  callbacks.forEach((call) => call());
  expect(listen).toHaveBeenCalledTimes(2);
  expect(unsubscribe).toHaveBeenCalledTimes(2);
});

it("retains environment scope, ownership, paging and optimistic update inputs", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "consumer" });
  let area: Environments | undefined;
  await testFactory(
    definePlugin({
      inject: { environments },
      apply(ctx) {
        area = ctx.environments;
      },
    }),
  )(bb);
  if (!area) throw new Error("Missing environment service");
  const sdk = harness.sdk;
  for (const name of [
    "experimental_create",
    "list",
    "update",
    "get",
    "experimental_repos",
    "experimental_cleanup",
    "delete",
    "commit",
    "archiveThreads",
    "listProviders",
    "paths",
  ])
    sdk.stub("environments." + name, async () => null);
  await area.list({ limit: 5, offset: 10, heldBy: "plugin:consumer" });
  await expect(
    Reflect.apply(area.create, area, [
      { projectId: "project", hold: "thread" },
    ]),
  ).rejects.toThrow("hold");
  await area.create({ projectId: "project", hold: "plugin" });
  await area.create({ projectId: "project", hold: "user" });
  const env = area.byId("env");
  await env.update({ name: "renamed" });
  await env.repos();
  await env.cleanup({ recover: true });
  await env.archiveThreads();
  await env.commit();
  await env.paths({ includeFiles: true, includeDirectories: true });
  await env.delete();
  expect(sdk.calls.map((c) => c.args[0])).toMatchObject([
    { limit: 5, offset: 10, heldBy: "plugin:consumer" },
    { hold: "plugin", pluginId: "consumer" },
    { hold: "user" },
    { environmentId: "env", name: "renamed" },
    { environmentId: "env" },
    { environmentId: "env", recover: true },
    { environmentId: "env" },
    { environmentId: "env" },
    { environmentId: "env", includeFiles: true },
    { environmentId: "env" },
  ]);
  expect(sdk.calls[2]?.args[0]).not.toHaveProperty("pluginId");
  await harness.dispose();
  await expect(env.get()).rejects.toMatchObject({ name: "AbortError" });
});

it("keeps nested source and attachment operations on the bound project, including routed reads", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "consumer" });
  let area: Projects | undefined;
  await testFactory(
    definePlugin({
      inject: { projects },
      apply(ctx) {
        area = ctx.projects;
      },
    }),
  )(bb);
  if (!area) throw new Error("Missing project service");
  const sdk = harness.sdk;
  for (const name of [
    "list",
    "newThreadExecution",
    "get",
    "branches",
    "files",
    "fileContent",
    "defaultExecutionOptions",
    "sources.experimental_folders.list",
    "sources.delete",
    "attachments.read",
    "update",
    "machineEnvironment",
  ])
    sdk.stub("projects." + name, async () => null);
  const project = area.byId("p");
  expect(sdk.calls).toHaveLength(0);
  await area.list({ includePersonal: true });
  await project.get();
  await project.newThreadExecution({
    environmentId: "checkout",
    parentThreadId: "parent",
  });
  await project.defaultExecutionOptions();
  await project.branches({ hostId: "host" });
  await project.fileContent({ path: "notes.md", hostId: "host" });
  await project.sources.folders.list({ sourceId: "s" });
  await project.sources.delete({ sourceId: "s" });
  await project.attachments.read({ path: "upload" });
  const update = { projectId: "different", name: "Title" };
  await project.update(update);
  await project.machineEnvironment.list();
  expect(sdk.calls.map((c) => c.args[0])).toMatchObject([
    { includePersonal: true },
    { projectId: "p" },
    { projectId: "p", environmentId: "checkout", parentThreadId: "parent" },
    { projectId: "p" },
    { projectId: "p", hostId: "host" },
    { projectId: "p", path: "notes.md", hostId: "host" },
    { sourceId: "s", projectId: "p" },
    { sourceId: "s", projectId: "p" },
    { path: "upload", projectId: "p" },
    { name: "Title", projectId: "p" },
    { projectId: "p" },
  ]);
  await harness.dispose();
  await expect(project.files()).rejects.toMatchObject({ name: "AbortError" });
});
