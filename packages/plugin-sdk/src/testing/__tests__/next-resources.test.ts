import { expect, it, vi } from "vitest";
import {
  definePlugin,
  hosts,
  type Projects,
  testFactory,
  type Hosts,
  type Environments,
} from "../../next.js";
import { createFakePluginHost, type FakeSdkHarness } from "../index.js";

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
  await expect(service.get(" ")).rejects.toThrow();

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
  await service.get("one", { includeRemoved: true, signal: controller.signal });
  await service.suspend("one");
  await service.resume("one");
  await service.providerCli.jobs.wait("one", { jobId: "install" });
  expect(sdk.calls.map((c) => c.args[0])).toMatchObject([
    { includeCreating: true },
    { hostId: "one", includeRemoved: true },
    { hostId: "one" },
    { hostId: "one" },
    { hostId: "one", jobId: "install" },
  ]);
  controller.abort();
  await expect(
    service.reconnect("one", { signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  await harness.dispose();
  await expect(service.resume("one")).rejects.toMatchObject({
    name: "AbortError",
  });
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
      inject: ["hosts"],
      apply(ctx) {
        off = ctx.on("host/changed", listen);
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
      inject: ["environments"],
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

  await area.update("env", { name: "renamed" });
  await area.repos("env");
  await area.cleanup("env", { recover: true });
  await area.archiveThreads("env");
  await area.commit("env");
  await area.paths("env", { includeFiles: true, includeDirectories: true });
  await area.delete("env");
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
  await expect(area.get("env")).rejects.toMatchObject({ name: "AbortError" });
});

it("keeps nested source and attachment operations on the bound project, including routed reads", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "consumer" });
  let area: Projects | undefined;
  await testFactory(
    definePlugin({
      inject: ["projects"],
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

  expect(sdk.calls).toHaveLength(0);
  await area.list({ includePersonal: true });
  await area.get("p");
  await area.newThreadExecution("p", {
    environmentId: "checkout",
    parentThreadId: "parent",
  });
  await area.defaultExecutionOptions("p");
  await area.branches("p", { hostId: "host" });
  await area.fileContent("p", { path: "notes.md", hostId: "host" });
  await area.sources.folders.list("p", { sourceId: "s" });
  await area.sources.delete("p", { sourceId: "s" });
  await area.attachments.read("p", { path: "upload" });
  const update = { projectId: "different", name: "Title" };
  await area.update("p", update);
  await area.machineEnvironment.list("p");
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
  await expect(area.files("p")).rejects.toMatchObject({ name: "AbortError" });
});

it("routes machine lifecycle, CLI installs and jobs through the same caller SDK", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "owner" });
  const { sdk } = harness;
  await testFactory(
    definePlugin({
      inject: ["hosts", "environments"],
      async apply(ctx) {
        const create = {
          machineProviderId: "provider",
          inputs: null,
          ownerThreadId: "t",
        };
        const install = { provider: "codex", actionKind: "install" } as const;
        const check = dispatch(sdk);
        await check("hosts.experimental_create", create, () =>
          ctx.hosts.create(create),
        );
        await check("hosts.experimental_listProviders", {}, () =>
          ctx.hosts.listProviders(),
        );
        await check(
          "environments.listProviders",
          { projectId: "p", hostId: "h" },
          () => ctx.environments.listProviders({ projectId: "p", hostId: "h" }),
        );
        await check("environments.get", { environmentId: "e" }, () =>
          ctx.environments.get("e"),
        );
        const machine = (
          name: string,
          run: () => Promise<unknown>,
          input: object = {},
        ) => check("hosts." + name, { hostId: "h", ...input }, run);
        await machine("experimental_getEnrollmentCommand", () =>
          ctx.hosts.enrollmentCommand("h"),
        );
        await machine("experimental_reconnect", () => ctx.hosts.reconnect("h"));
        await machine("experimental_reconcile", () => ctx.hosts.reconcile("h"));
        await machine("experimental_retryCleanup", () =>
          ctx.hosts.retryCleanup("h"),
        );
        await machine("retryUpdate", () => ctx.hosts.retryUpdate("h"));
        await machine(
          "update",
          () => ctx.hosts.update("h", { notifyWhenOffline: false }),
          { notifyWhenOffline: false },
        );
        await machine(
          "directory",
          () => ctx.hosts.directory("h", { path: "/repo" }),
          {
            path: "/repo",
          },
        );
        await machine("experimental_discoverRepos", () =>
          ctx.hosts.discoverRepos("h"),
        );
        await machine(
          "pathsExist",
          () => ctx.hosts.pathsExist("h", { paths: ["/repo"] }),
          { paths: ["/repo"] },
        );
        await machine(
          "cloneDefaultPath",
          () => ctx.hosts.cloneDefaultPath("h", { projectId: "p" }),
          { projectId: "p" },
        );
        const cli = ctx.hosts.providerCli;
        await machine(
          "providerCliStatus",
          () => cli.status("h", { refresh: true }),
          { refresh: true },
        );
        await machine(
          "installProviderCli",
          () => cli.install("h", install),
          install,
        );
        await machine(
          "experimental_startProviderCliInstall",
          () => cli.start("h", install),
          install,
        );
        await machine("experimental_providerCliInstallJobs.list", () =>
          cli.jobs.list("h"),
        );
        await machine(
          "experimental_providerCliInstallJobs.get",
          () => cli.jobs.get("h", { jobId: "job" }),
          { jobId: "job" },
        );
        await machine("delete", () => ctx.hosts.delete("h", { force: true }), {
          force: true,
        });
      },
    }),
  )(bb);
  await harness.dispose();
});

function dispatch(sdk: FakeSdkHarness) {
  return async (
    path: string,
    expected: object,
    run: () => Promise<unknown>,
  ) => {
    const response = { path };
    sdk.stub(path, async () => response);
    const before = sdk.calls.length;
    expect(await run(), path).toBe(response);
    expect(sdk.calls.slice(before), path).toMatchObject([
      { path, args: [expected] },
    ]);
  };
}

it("keeps source, folder and configuration writes on the selected project", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "owner" });
  await testFactory(
    definePlugin({
      inject: ["projects"],
      async apply(ctx) {
        const check = dispatch(harness.sdk);
        const create = {
          name: "Project",
          source: { type: "local_path", hostId: "h", path: "/repo" },
        } as const;
        await check("projects.create", create, () =>
          ctx.projects.create(create),
        );
        const bound = (
          name: string,
          input: object,
          run: () => Promise<unknown>,
        ) => check("projects." + name, { projectId: "p", ...input }, run);
        const order = { previousProjectId: null, nextProjectId: "other" };
        await bound("reorder", order, () => ctx.projects.reorder("p", order));
        const commands = { provider: "codex", environmentId: "e" };
        await bound("commands", commands, () =>
          ctx.projects.commands("p", commands),
        );
        await bound("files", { hostId: "h" }, () =>
          ctx.projects.files("p", { hostId: "h" }),
        );
        const paths = { includeDirectories: true, includeFiles: false };
        await bound("paths", paths, () => ctx.projects.paths("p", paths));
        await bound("promptHistory", { limit: 5 }, () =>
          ctx.projects.promptHistory("p", { limit: 5 }),
        );
        const copy = { sourceProjectId: "from", paths: ["note.md"] };
        await bound("attachments.copy", copy, () =>
          ctx.projects.attachments.copy("p", copy),
        );
        const file = { filename: "note.md", clientFile: new Uint8Array([42]) };
        await bound("attachments.upload", file, () =>
          ctx.projects.attachments.upload("p", file),
        );
        const source = {
          type: "clone",
          hostId: "h",
          targetPath: "/clone",
        } as const;
        await bound("sources.add", source, () =>
          ctx.projects.sources.add("p", source),
        );
        const update = {
          sourceId: "s",
          type: "local_path",
          isDefault: true,
        } as const;
        await bound("sources.update", update, () =>
          ctx.projects.sources.update("p", update),
        );
        const folders = ctx.projects.sources.folders;
        const add = { sourceId: "s", path: "/docs" };
        const folder = { ...add, folderId: "f", path: "/notes" };
        await bound("sources.experimental_folders.add", add, () =>
          folders.add("p", add),
        );
        await bound("sources.experimental_folders.update", folder, () =>
          folders.update("p", folder),
        );
        await bound(
          "sources.experimental_folders.remove",
          { sourceId: "s", folderId: "f" },
          () => folders.remove("p", { sourceId: "s", folderId: "f" }),
        );
        const settings = ctx.projects.machineEnvironment;
        const setting = { name: "COLOR", value: "green", note: null };
        await bound("setMachineEnvironmentVariable", setting, () =>
          settings.set("p", setting),
        );
        await bound("deleteMachineEnvironmentVariable", { name: "COLOR" }, () =>
          settings.delete("p", { name: "COLOR" }),
        );
        await bound("replaceMachineEnvironment", { variables: [] }, () =>
          settings.replace("p", { variables: [] }),
        );
        await bound("delete", {}, () => ctx.projects.delete("p"));
      },
    }),
  )(bb);
  await harness.dispose();
});

it("releases the host change listener when reconnect registration fails", async () => {
  const stop = vi.fn();
  const { bb, harness } = createFakePluginHost({
    pluginId: "owner",
    sdk: {
      subscribe(input) {
        if (input.event === "realtime:connection")
          throw new Error("No connection");
        return stop;
      },
    },
  });
  await testFactory(
    definePlugin({
      inject: ["hosts"],
      apply(ctx) {
        expect(() => ctx.on("host/changed", vi.fn())).toThrow("No connection");
        expect(stop).toHaveBeenCalledOnce();
      },
    }),
  )(bb);
  await harness.dispose();
  expect(stop).toHaveBeenCalledOnce();
});
