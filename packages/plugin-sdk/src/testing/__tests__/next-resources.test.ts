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
        off = ctx.on("host.changed", listen);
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

it("routes machine lifecycle, CLI installs and jobs through the same caller SDK", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "owner" });
  const { sdk } = harness;
  await testFactory(
    definePlugin({
      inject: { hosts, environments },
      async apply(ctx) {
        const host = ctx.hosts.byId("h");
        const env = ctx.environments.byId("e");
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
          () =>
            ctx.environments.listProviders({ projectId: "p", hostId: host.id }),
        );
        await check("environments.get", { environmentId: "e" }, () =>
          env.get(),
        );
        const machine = (
          name: string,
          run: () => Promise<unknown>,
          input: object = {},
        ) => check("hosts." + name, { hostId: "h", ...input }, run);
        await machine(
          "experimental_getEnrollmentCommand",
          host.enrollmentCommand,
        );
        await machine("experimental_reconnect", host.reconnect);
        await machine("experimental_reconcile", host.reconcile);
        await machine("experimental_retryCleanup", host.retryCleanup);
        await machine("retryUpdate", host.retryUpdate);
        await machine(
          "update",
          () => host.update({ notifyWhenOffline: false }),
          { notifyWhenOffline: false },
        );
        await machine("directory", () => host.directory({ path: "/repo" }), {
          path: "/repo",
        });
        await machine("experimental_discoverRepos", host.discoverRepos);
        await machine(
          "pathsExist",
          () => host.pathsExist({ paths: ["/repo"] }),
          { paths: ["/repo"] },
        );
        await machine(
          "cloneDefaultPath",
          () => host.cloneDefaultPath({ projectId: "p" }),
          { projectId: "p" },
        );
        const cli = host.providerCli;
        await machine(
          "providerCliStatus",
          () => cli.status({ refresh: true }),
          { refresh: true },
        );
        await machine(
          "installProviderCli",
          () => cli.install(install),
          install,
        );
        await machine(
          "experimental_startProviderCliInstall",
          () => cli.start(install),
          install,
        );
        await machine(
          "experimental_providerCliInstallJobs.list",
          cli.jobs.list,
        );
        await machine(
          "experimental_providerCliInstallJobs.get",
          () => cli.jobs.get({ jobId: "job" }),
          { jobId: "job" },
        );
        await machine("delete", () => host.delete({ force: true }), {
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
      inject: { projects },
      async apply(ctx) {
        const project = ctx.projects.byId("p");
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
        await bound("reorder", order, () => project.reorder(order));
        const commands = { provider: "codex", environmentId: "e" };
        await bound("commands", commands, () => project.commands(commands));
        await bound("files", { hostId: "h" }, () =>
          project.files({ hostId: "h" }),
        );
        const paths = { includeDirectories: true, includeFiles: false };
        await bound("paths", paths, () => project.paths(paths));
        await bound("promptHistory", { limit: 5 }, () =>
          project.promptHistory({ limit: 5 }),
        );
        const copy = { sourceProjectId: "from", paths: ["note.md"] };
        await bound("attachments.copy", copy, () =>
          project.attachments.copy(copy),
        );
        const file = { filename: "note.md", clientFile: new Uint8Array([42]) };
        await bound("attachments.upload", file, () =>
          project.attachments.upload(file),
        );
        const source = {
          type: "clone",
          hostId: "h",
          targetPath: "/clone",
        } as const;
        await bound("sources.add", source, () => project.sources.add(source));
        const update = {
          sourceId: "s",
          type: "local_path",
          isDefault: true,
        } as const;
        await bound("sources.update", update, () =>
          project.sources.update(update),
        );
        const folders = project.sources.folders;
        const add = { sourceId: "s", path: "/docs" };
        const folder = { ...add, folderId: "f", path: "/notes" };
        await bound("sources.experimental_folders.add", add, () =>
          folders.add(add),
        );
        await bound("sources.experimental_folders.update", folder, () =>
          folders.update(folder),
        );
        await bound(
          "sources.experimental_folders.remove",
          { sourceId: "s", folderId: "f" },
          () => folders.remove({ sourceId: "s", folderId: "f" }),
        );
        const settings = project.machineEnvironment;
        const setting = { name: "COLOR", value: "green", note: null };
        await bound("setMachineEnvironmentVariable", setting, () =>
          settings.set(setting),
        );
        await bound("deleteMachineEnvironmentVariable", { name: "COLOR" }, () =>
          settings.delete({ name: "COLOR" }),
        );
        await bound("replaceMachineEnvironment", { variables: [] }, () =>
          settings.replace({ variables: [] }),
        );
        await bound("delete", {}, project.delete);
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
      inject: { hosts },
      apply(ctx) {
        expect(() => ctx.on("host.changed", vi.fn())).toThrow("No connection");
        expect(stop).toHaveBeenCalledOnce();
      },
    }),
  )(bb);
  await harness.dispose();
  expect(stop).toHaveBeenCalledOnce();
});
