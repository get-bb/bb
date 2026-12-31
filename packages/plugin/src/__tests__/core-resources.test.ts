import { describe, expect, it, vi } from "vitest";
import { createFakePluginHost, startPlugin } from "../bb-only/testing/index.js";
import {
  Environments,
  Files,
  Hosts,
  Projects,
  System,
  Threads,
  type Client,
} from "../index.js";
import { definePlugin } from "../server.js";
import { cancellable, proveCalls, startWith } from "./core-calls.js";

describe("machines", () => {
  it("sends every call about one machine with its ID", async () => {
    await proveCalls([Hosts], {
      byId({ hosts }, id) {
        const hostId = id;
        const of = (more: object = {}) => [{ hostId, ...more }];
        const read = (more: object = {}) => [cancellable({ hostId, ...more })];
        const install = { provider: "codex", actionKind: "install" } as const;
        const job = { jobId: "job" };
        const { providerCli } = hosts;
        return [
          [
            "hosts.get",
            read({ includeRemoved: true }),
            () => hosts.get(id, { includeRemoved: true }),
          ],
          [
            "hosts.update",
            of({ notifyWhenOffline: false }),
            () => hosts.update(id, { notifyWhenOffline: false }),
          ],
          [
            "hosts.delete",
            of({ force: true }),
            () => hosts.delete(id, { force: true }),
          ],
          ["hosts.experimental_suspend", of(), () => hosts.suspend(id)],
          ["hosts.experimental_resume", of(), () => hosts.resume(id)],
          ["hosts.experimental_reconnect", read(), () => hosts.reconnect(id)],
          ["hosts.experimental_reconcile", of(), () => hosts.reconcile(id)],
          [
            "hosts.experimental_retryCleanup",
            of(),
            () => hosts.retryCleanup(id),
          ],
          ["hosts.retryUpdate", of(), () => hosts.retryUpdate(id)],
          [
            "hosts.experimental_getEnrollmentCommand",
            read(),
            () => hosts.enrollmentCommand(id),
          ],
          [
            "hosts.directory",
            read({ path: "/repo" }),
            () => hosts.directory(id, { path: "/repo" }),
          ],
          [
            "hosts.experimental_discoverRepos",
            read(),
            () => hosts.discoverRepos(id),
          ],
          [
            "hosts.pathsExist",
            read({ paths: ["/repo"] }),
            () => hosts.pathsExist(id, { paths: ["/repo"] }),
          ],
          [
            "hosts.cloneDefaultPath",
            read({ projectId: "p" }),
            () => hosts.cloneDefaultPath(id, { projectId: "p" }),
          ],
          [
            "hosts.providerCliStatus",
            read({ refresh: true }),
            () => providerCli.status(id, { refresh: true }),
          ],
          [
            "hosts.installProviderCli",
            read(install),
            () => providerCli.install(id, install),
          ],
          [
            "hosts.experimental_startProviderCliInstall",
            read(install),
            () => providerCli.start(id, install),
          ],
          [
            "hosts.experimental_providerCliInstallJobs.list",
            read(),
            () => providerCli.jobs.list(id),
          ],
          [
            "hosts.experimental_providerCliInstallJobs.get",
            read(job),
            () => providerCli.jobs.get(id, job),
          ],
          [
            "hosts.experimental_providerCliInstallJobs.wait",
            read(job),
            () => providerCli.jobs.wait(id, job),
          ],
        ];
      },
      others({ hosts }) {
        const create = {
          machineProviderId: "vm",
          inputs: null,
          ownerThreadId: "t",
        };
        return [
          [
            "hosts.list",
            [cancellable({ includeCreating: true })],
            () => hosts.list({ includeCreating: true }),
          ],
          [
            "hosts.experimental_listProviders",
            [cancellable()],
            () => hosts.listProviders(),
          ],
          [
            "hosts.experimental_create",
            [cancellable(create)],
            () => hosts.create(create),
          ],
          ["hosts.createJoinCode", [], () => hosts.createJoinCode()],
        ];
      },
    });
  });

  it("shares ports of a machine through the plugin's own bb", async () => {
    const tunnel = { tunnelId: "tunnel", slug: "desk" } as never;
    const { ctx, harness } = await startWith([Hosts], {
      sharedPortTunnelIdentities: { h: tunnel },
    });
    expect(await ctx.hosts.ensureSharedPortTunnel("h")).toEqual(tunnel);
    ctx.hosts.declareSharedPorts("h", [4000, 3000]);
    expect(harness.sharedPortDeclarations).toEqual([
      { hostId: "h", ports: [3000, 4000] },
    ]);
  });
});

it("sends every call about environments", async () => {
  await proveCalls([Environments], {
    byId({ environments }, id) {
      const environmentId = id;
      const of = (more: object = {}) => [{ environmentId, ...more }];
      const read = (more: object = {}) => [
        cancellable({ environmentId, ...more }),
      ];
      const paths = { includeFiles: true, includeDirectories: true };
      return [
        ["environments.get", read(), () => environments.get(id)],
        [
          "environments.update",
          of({ name: "New" }),
          () => environments.update(id, { name: "New" }),
        ],
        [
          "environments.experimental_repos",
          read(),
          () => environments.repos(id),
        ],
        [
          "environments.paths",
          read(paths),
          () => environments.paths(id, paths),
        ],
        ["environments.commit", of(), () => environments.commit(id)],
        [
          "environments.archiveThreads",
          of(),
          () => environments.archiveThreads(id),
        ],
        [
          "environments.experimental_cleanup",
          of({ recover: true }),
          () => environments.cleanup(id, { recover: true }),
        ],
        ["environments.delete", of(), () => environments.delete(id)],
      ];
    },
    others({ environments }) {
      const list = { limit: 5, offset: 10, heldBy: "plugin:reader" } as const;
      const route = { projectId: "p", hostId: "h" };
      const own = { projectId: "p", hold: "plugin" } as const;
      const forUser = { projectId: "p", hold: "user" } as const;
      return [
        [
          "environments.list",
          [cancellable(list)],
          () => environments.list(list),
        ],
        [
          "environments.listProviders",
          [cancellable(route)],
          () => environments.listProviders(route),
        ],
        [
          "environments.experimental_create",
          [cancellable({ ...own, pluginId: "reader" })],
          () => environments.create(own),
        ],
        [
          "environments.experimental_create",
          [cancellable(forUser)],
          () => environments.create(forUser),
        ],
      ];
    },
  });
  const { ctx, sdk } = await startWith([Environments]);
  await expect(
    Reflect.apply(ctx.environments.create, null, [
      { projectId: "p", hold: "thread" },
    ]),
  ).rejects.toThrow("user or plugin hold");
  expect(sdk.calls).toEqual([]);
});

describe("projects", () => {
  it("sends every call about one project with its ID", async () => {
    await proveCalls([Projects], {
      byId({ projects }, id) {
        const projectId = id;
        const of = (more: object = {}) => [{ projectId, ...more }];
        const read = (more: object = {}) => [
          cancellable({ projectId, ...more }),
        ];
        const order = { previousProjectId: null, nextProjectId: "other" };
        const commands = { provider: "codex", environmentId: "e" };
        const route = { environmentId: "checkout", parentThreadId: "parent" };
        const paths = { includeDirectories: true, includeFiles: false };
        const file = { path: "notes.md", hostId: "h" };
        return [
          ["projects.get", read(), () => projects.get(id)],
          [
            "projects.update",
            of({ name: "New" }),
            () => projects.update(id, { name: "New" }),
          ],
          ["projects.delete", of(), () => projects.delete(id)],
          ["projects.reorder", of(order), () => projects.reorder(id, order)],
          [
            "projects.branches",
            read({ hostId: "h" }),
            () => projects.branches(id, { hostId: "h" }),
          ],
          [
            "projects.commands",
            read(commands),
            () => projects.commands(id, commands),
          ],
          [
            "projects.defaultExecutionOptions",
            read(),
            () => projects.defaultExecutionOptions(id),
          ],
          [
            "projects.newThreadExecution",
            read(route),
            () => projects.newThreadExecution(id, route),
          ],
          [
            "projects.files",
            read({ hostId: "h" }),
            () => projects.files(id, { hostId: "h" }),
          ],
          [
            "projects.fileContent",
            read(file),
            () => projects.fileContent(id, file),
          ],
          ["projects.paths", read(paths), () => projects.paths(id, paths)],
          [
            "projects.promptHistory",
            read({ limit: 5 }),
            () => projects.promptHistory(id, { limit: 5 }),
          ],
        ];
      },
      others({ projects }) {
        const create = {
          name: "Project",
          source: { type: "local_path", hostId: "h", path: "/repo" },
        } as const;
        return [
          [
            "projects.list",
            [cancellable({ includePersonal: true })],
            () => projects.list({ includePersonal: true }),
          ],
          ["projects.create", [create], () => projects.create(create)],
          [
            "projects.sidebarBootstrap",
            [cancellable({ view: "compact", limit: 3 })],
            () => projects.sidebarBootstrap({ view: "compact", limit: 3 }),
          ],
        ];
      },
    });
  });

  it("keeps attachments, sources and variables on the project", async () => {
    await proveCalls([Projects], {
      byId({ projects }, id) {
        const projectId = id;
        const of = (more: object = {}) => [{ projectId, ...more }];
        const read = (more: object = {}) => [
          cancellable({ projectId, ...more }),
        ];
        const { attachments, machineEnvironment, sources } = projects;
        const copy = { sourceProjectId: "from", paths: ["note.md"] };
        const upload = {
          filename: "note.md",
          clientFile: new Uint8Array([42]),
        };
        const source = {
          type: "clone",
          hostId: "h",
          targetPath: "/clone",
        } as const;
        const change = {
          sourceId: "s",
          type: "local_path",
          isDefault: true,
        } as const;
        const add = { sourceId: "s", path: "/docs" };
        const folder = { sourceId: "s", folderId: "f" };
        const variable = { name: "COLOR", value: "green", note: null };
        return [
          [
            "projects.attachments.copy",
            of(copy),
            () => attachments.copy(id, copy),
          ],
          [
            "projects.attachments.read",
            read({ path: "upload" }),
            () => attachments.read(id, { path: "upload" }),
          ],
          [
            "projects.attachments.upload",
            of(upload),
            () => attachments.upload(id, upload),
          ],
          ["projects.sources.add", of(source), () => sources.add(id, source)],
          [
            "projects.sources.delete",
            of({ sourceId: "s" }),
            () => sources.delete(id, { sourceId: "s" }),
          ],
          [
            "projects.sources.update",
            of(change),
            () => sources.update(id, change),
          ],
          [
            "projects.sources.experimental_folders.add",
            of(add),
            () => sources.folders.add(id, add),
          ],
          [
            "projects.sources.experimental_folders.list",
            read({ sourceId: "s" }),
            () => sources.folders.list(id, { sourceId: "s" }),
          ],
          [
            "projects.sources.experimental_folders.remove",
            of(folder),
            () => sources.folders.remove(id, folder),
          ],
          [
            "projects.sources.experimental_folders.update",
            of({ ...folder, path: "/notes" }),
            () => sources.folders.update(id, { ...folder, path: "/notes" }),
          ],
          [
            "projects.machineEnvironment",
            of(),
            () => machineEnvironment.list(id),
          ],
          [
            "projects.replaceMachineEnvironment",
            of({ variables: [] }),
            () => machineEnvironment.replace(id, { variables: [] }),
          ],
          [
            "projects.setMachineEnvironmentVariable",
            of(variable),
            () => machineEnvironment.set(id, variable),
          ],
          [
            "projects.deleteMachineEnvironmentVariable",
            of({ name: "COLOR" }),
            () => machineEnvironment.delete(id, { name: "COLOR" }),
          ],
        ];
      },
    });
  });

  it("keeps the project it was given when the options name another", async () => {
    const { ctx, sdk } = await startWith([Projects]);
    sdk.stub("projects.update", async () => null);
    const patch = { projectId: "other", name: "New" };
    await ctx.projects.update("p", patch);
    expect(sdk.calls[0]!.args).toEqual([{ projectId: "p", name: "New" }]);
  });
});

describe("files", () => {
  const file = { path: "/r/a", rootPath: "/r" };

  it("sends every call to the machine it was asked for", async () => {
    const calls = (
      on: () => ReturnType<Client<typeof Files>["defaultHost"]>,
      hostId: string | undefined,
    ) => {
      const read = (more: object) => [cancellable({ hostId, ...more })];
      const write = {
        ...file,
        content: "YQ==",
        contentEncoding: "base64",
        expectedSha256: null,
        createParents: true,
        mode: 384,
      } as const;
      const move = {
        rootPath: "/r",
        sourcePath: "/r/a",
        destinationPath: "/r/b",
      };
      const paths = {
        path: "/r",
        includeFiles: true,
        includeDirectories: false,
      };
      return [
        ["files.write", [{ hostId, ...write }], () => on().write(write)],
        [
          "files.mkdir",
          [{ hostId, ...file, recursive: true }],
          () => on().mkdir({ ...file, recursive: true }),
        ],
        ["files.move", [{ hostId, ...move }], () => on().move(move)],
        ["files.remove", [{ hostId, ...file }], () => on().remove(file)],
        [
          "files.createPreview",
          read({ rootPath: "/r", ttlMs: 5000 }),
          () => on().createPreview({ rootPath: "/r", ttlMs: 5000 }),
        ],
        [
          "files.read",
          read({ ...file, ref: "HEAD" }),
          () => on().read({ ...file, ref: "HEAD" }),
        ],
        [
          "files.list",
          read({ path: "/r", query: "test", excludeNames: ["dist"] }),
          () =>
            on().list({ path: "/r", query: "test", excludeNames: ["dist"] }),
        ],
        ["files.listPaths", read(paths), () => on().listPaths(paths)],
      ] as const;
    };
    await proveCalls([Files], {
      byId: ({ files }, id) => calls(() => files.onHost(id), id),
      others: ({ files }) => calls(() => files.defaultHost(), undefined),
    });
  });

  it("keeps the machine when the options name another, and needs a root for a revision", async () => {
    const { ctx, sdk } = await startWith([Files]);
    const conflict = { outcome: "conflict", currentSha256: "changed" };
    sdk.stub("files.write", async () => conflict);
    const files = ctx.files.onHost("one");
    const write = { ...file, hostId: "other", content: "new" };
    expect(await files.write(write as never)).toEqual(conflict);
    expect(sdk.calls[0]!.args).toEqual([{ ...write, hostId: "one" }]);
    await expect(
      files.read({ path: "/r/a", ref: "HEAD" } as never),
    ).rejects.toThrow("rootPath");
    expect(sdk.calls).toHaveLength(1);
  });

  it("ends a read when the caller gives up", async () => {
    const { ctx, sdk } = await startWith([Files]);
    sdk.stub("files.read", async () => null);
    const caller = new AbortController();
    const read = () =>
      ctx.files.defaultHost().read({ ...file, signal: caller.signal });
    await read();
    caller.abort();
    expect(sdk.calls[0]!.args[0]).toMatchObject({ signal: { aborted: true } });
    await expect(read()).rejects.toMatchObject({ name: "AbortError" });
    expect(sdk.calls).toHaveLength(1);
  });
});

describe("changes", () => {
  const connection = (state: string, reconnected: boolean) => ({
    state,
    reconnected,
    reconnectDelayMs: null,
  });
  function follow() {
    const listeners: { event: string; callback(event: object): void }[] = [];
    const release = vi.fn();
    const host = createFakePluginHost({
      sdk: {
        subscribe(args) {
          listeners.push(args as never);
          return release;
        },
      },
    });
    const tell = (event: string, payload: object) => {
      for (const listener of listeners)
        if (listener.event === event) listener.callback(payload);
    };
    return { ...host, release, tell };
  }

  it("asks only for the resource it names, and is quiet after each way to stop", async () => {
    const { bb, harness, release, tell } = follow();
    const heard = vi.fn();
    const caller = new AbortController();
    const plugin = await startPlugin(
      definePlugin({
        inject: [Environments, Hosts, Projects, System, Threads],
        apply(ctx) {
          const off = ctx.on("threads/changed", heard, { threadId: "t" });
          ctx.on("environments/changed", heard, { environmentId: "e" });
          ctx.on("projects/changed", heard, { projectId: "p" });
          ctx.on("system/changed", heard);
          ctx.on("system/configChanged", heard);
          ctx.on("hosts/changed", heard, {
            hostId: "one",
            signal: caller.signal,
          });
          ctx.on("hosts/changed", heard);
          off();
          off();
          expect(release).toHaveBeenCalledTimes(1);
          expect(() =>
            ctx.on("projects/changed", heard, { projectId: " " }),
          ).toThrow("resource id");
        },
      }),
      { bb },
    );
    const callback = expect.any(Function);
    expect(harness.sdk.callsTo("subscribe")).toEqual([
      [{ event: "thread:changed", threadId: "t", callback }],
      [{ event: "environment:changed", environmentId: "e", callback }],
      [{ event: "project:changed", projectId: "p", callback }],
      [{ event: "system:changed", callback }],
      [{ event: "system:config-changed", callback }],
      [{ event: "host:changed", hostId: "one", callback }],
      [{ event: "realtime:connection", callback }],
      [{ event: "host:changed", callback }],
      [{ event: "realtime:connection", callback }],
    ]);
    tell("thread:changed", { id: "t" });
    expect(heard).not.toHaveBeenCalled();
    tell("host:changed", { id: "one" });
    expect(heard).toHaveBeenCalledTimes(2);
    caller.abort();
    tell("host:changed", { id: "one" });
    expect(heard).toHaveBeenCalledTimes(3);
    await plugin.stop();
    tell("host:changed", { id: "one" });
    tell("project:changed", { id: "p" });
    expect(heard).toHaveBeenCalledTimes(3);
    expect(release).toHaveBeenCalledTimes(9);
  });

  it("tells a machine listener to read again after a reconnect", async () => {
    const { bb, tell } = follow();
    const heard = vi.fn();
    await startPlugin(
      definePlugin({
        inject: [Hosts],
        apply: (ctx) => void ctx.on("hosts/changed", heard),
      }),
      { bb },
    );
    tell("realtime:connection", connection("connected", false));
    tell("realtime:connection", connection("disconnected", false));
    expect(heard).not.toHaveBeenCalled();
    tell("realtime:connection", connection("connected", true));
    expect(heard.mock.calls).toEqual([[{ type: "reconnected" }]]);
  });

  it("passes every change of the connection on until the signal ends", async () => {
    const { bb, release, tell } = follow();
    const heard = vi.fn();
    const caller = new AbortController();
    await startPlugin(
      definePlugin({
        inject: [System],
        apply: (ctx) =>
          void ctx.on("system/connectionChanged", heard, {
            signal: caller.signal,
          }),
      }),
      { bb },
    );
    const events = [
      connection("connected", false),
      connection("disconnected", false),
      connection("connected", true),
    ];
    for (const event of events) tell("realtime:connection", event);
    caller.abort();
    for (const event of events) tell("realtime:connection", event);
    expect(heard.mock.calls).toEqual(events.map((event) => [event]));
    expect(release).toHaveBeenCalledOnce();
  });

  it("lets go of the first subscription when the second one fails", async () => {
    const release = vi.fn();
    const { bb } = createFakePluginHost({
      sdk: {
        subscribe({ event }) {
          if (event === "realtime:connection") throw new Error("No connection");
          return release;
        },
      },
    });
    await startPlugin(
      definePlugin({
        inject: [Hosts],
        apply(ctx) {
          expect(() => ctx.on("hosts/changed", () => {})).toThrow(
            "No connection",
          );
          expect(release).toHaveBeenCalledOnce();
        },
      }),
      { bb },
    );
  });
});
