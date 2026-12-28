import { createDeferredPromise } from "@bb/test-helpers";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  writeFile,
  symlink,
} from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  archiveThread,
  createThread,
  getThread,
  insertThreadPluginMetadata,
  setExperiments,
  setRequireSignIn,
  type DbConnection,
  getOwnerUserId,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import { PERSONAL_PROJECT_ID, type JsonValue } from "@bb/domain";
import type { Logger } from "@bb/logger";
import { createAiServices } from "../../../src/services/ai/ai-services.js";
import {
  createPluginService,
  type PluginServiceDeps,
  type PluginService,
} from "../../../src/services/plugins/plugin-service.js";
import type { BbPluginApi } from "../../../src/services/plugins/plugin-api.js";
import {
  seedHostSession,
  seedEnvironment,
  seedPrimaryHost,
  seedProjectWithSource,
  seedThreadRuntimeState,
} from "../../helpers/seed.js";
import {
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../../helpers/commands.js";
import { PluginHostArtifactRegistry } from "../../../src/services/plugins/plugin-host-artifact-registry.js";
import { NotificationHub } from "../../../src/ws/hub.js";
import { createMockHubSocket } from "../../helpers/mock-hub-socket.js";
import { startTestServer, testLogger } from "../../helpers/test-app.js";
import { installDefaultEnvironmentProviders } from "../../helpers/environment-provider.js";
import type * as core from "@get-bb/plugin";
import type { Client } from "@get-bb/plugin";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { createNoopTelemetryService } from "../../../src/services/system/telemetry.js";

const logger = testLogger as unknown as Logger;

async function writePlugin(
  dir: string,
  options: {
    name: string;
    serverSource: string;
    hostSource?: string;
    sdkVersion?: string;
  },
): Promise<string> {
  const rootDir = join(dir, options.name);
  await mkdir(rootDir, { recursive: true });
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({
      ...(options.sdkVersion
        ? { engines: { bbPluginSdk: options.sdkVersion } }
        : {}),
      name: options.name,
      version: "0.1.0",
      bb: {
        name: "SDK fixture",
        description: "Plugin SDK fixture.",
        branding: { icon: "Zap" },
        server: "./server.ts",
        ...(options.hostSource === undefined ? {} : { host: "./host.ts" }),
      },
    }),
  );
  await writeFile(join(rootDir, "server.ts"), options.serverSource);
  if (options.hostSource !== undefined) {
    await writeFile(join(rootDir, "host.ts"), options.hostSource);
  }
  return rootDir;
}

function requireApi(service: PluginService, pluginId: string): BbPluginApi {
  const api = service.getApi(pluginId);
  if (!api) throw new Error(`plugin ${pluginId} is not running`);
  return api;
}

function agentConfigurationContext(
  threadId: string,
): Parameters<PluginService["resolveAgentConfiguration"]>[0]["context"] {
  return {
    thread: {
      id: threadId,
      title: null,
      parentThreadId: null,
      sourceThreadId: null,
    },
    project: {
      id: "project-configure",
      kind: "standard",
      name: "Configure fixture",
      gitRemoteUrl: null,
    },
    environment: {
      id: "environment-configure",
      name: null,
      path: null,
      branchName: null,
      workspaceProvisionType: null,
    },
    host: { id: "host-configure", name: "Configure host" },
    provider: {
      id: "codex",
      model: "gpt-5",
      capabilities: { supportsNativeUserQuestion: false },
    },
    origin: { kind: null, pluginId: null },
  };
}

describe("plugin bb.sdk bind gate", () => {
  let db: DbConnection;
  let workDir: string;
  let service: PluginService;
  let pluginHostArtifacts: PluginHostArtifactRegistry;
  let appUrl: string | null;
  const notifyPluginSignal = vi.fn(() => 0);
  const requestQueueDrain = vi.fn<() => void>();
  const notifyPluginChanged =
    vi.fn<PluginServiceDeps["hub"]["notifyPluginChanged"]>();
  const onWatchedTargets = vi.fn<PluginServiceDeps["hub"]["onWatchedTargets"]>(
    () => () => {},
  );
  const sharedPorts = {
    declareSharedPorts: vi.fn(),
    validateSharedPortDeclaration: vi.fn(
      (_hostId: string, ports: readonly number[]) => [...ports],
    ),
    replaceDeclarationsForOwner: vi.fn(),
    clearDeclarationsForOwner: vi.fn(),
  };
  const ensureSharedPortTunnel = vi.fn().mockResolvedValue({
    label: "sawyer-air",
    baseDomain: "getbb.app",
  });
  const callPluginHost = vi.fn(
    async (
      _args: Parameters<NonNullable<PluginServiceDeps["callPluginHost"]>>[0],
    ) => ({ pong: true }),
  );
  const disposePluginHost = vi.fn(async () => undefined);
  it("discovers only published methods from live implementations and removes them on disable", async () => {
    for (const id of ["usage-a", "usage-b"]) {
      const rootDir = await writePlugin(workDir, {
        name: `bb-plugin-${id}`,
        serverSource: `export default function plugin() {}`,
      });
      await service.installPath(rootDir);
      requireApi(service, id).rpc.register(
        defineRpcContract({
          "usage.v1.get": {
            input: z.null(),
            output: z.object({ percent: z.number() }),
            experimental_description: "Current usage",
          },
        }),
        { "usage.v1.get": () => ({ percent: 42 }) },
        {
          experimental_discoverable: true,
          experimental_description: "Usage source",
        },
      );
      requireApi(service, id).rpc.register(
        { internal: { input: z.null(), output: z.null() } },
        { internal: () => null },
      );
    }
    expect(
      service
        .discoverRpc({ method: "usage.v1.get" })
        .map((item) => item.pluginId),
    ).toEqual(["usage-a", "usage-b"]);
    expect(service.discoverRpc({ method: "internal" })).toEqual([]);
    expect(service.discoverRpc({ pluginId: "usage-a" })).toHaveLength(1);
    await service.setEnabled("usage-a", false);
    expect(service.discoverRpc({}).map((item) => item.pluginId)).toEqual([
      "usage-b",
    ]);
  });

  beforeEach(async () => {
    db = createMigratedConnection();
    workDir = await mkdtemp(join(tmpdir(), "bb-plugin-sdk-test-"));
    notifyPluginSignal.mockClear();
    notifyPluginChanged.mockClear();
    requestQueueDrain.mockClear();
    onWatchedTargets.mockClear();
    sharedPorts.declareSharedPorts.mockClear();
    sharedPorts.validateSharedPortDeclaration.mockClear();
    sharedPorts.replaceDeclarationsForOwner.mockClear();
    sharedPorts.clearDeclarationsForOwner.mockClear();
    ensureSharedPortTunnel.mockClear();
    callPluginHost.mockClear();
    disposePluginHost.mockClear();
    appUrl = "https://bb.example.test";
    pluginHostArtifacts = new PluginHostArtifactRegistry();
    service = createPluginService({
      aiServices: createAiServices({ changed: () => {} }),
      telemetry: createNoopTelemetryService(),
      db,
      pluginHostArtifacts,
      requestQueueDrain,
      sharedPorts,
      ensureSharedPortTunnel,
      hub: {
        getDaemonSessionIdForHost: () => null,
        notifyPluginChanged,
        onWatchedTargets,
        notifyPluginSignal,
        notifySystem: () => {},
      },
      logger,
      dataDir: join(workDir, "data"),
      appVersion: "0.9.0",
      getAppUrl: () => appUrl,
      loadTimeoutMs: 2000,
      callPluginHost,
      disposePluginHost,
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await service.stop();
    await rm(workDir, { recursive: true, force: true });
  });

  describe("server entries of @get-bb/plugin", () => {
    const trace: string[] = [];
    const entry = (body: string, options = "") => `
      import { z } from "zod";
      import * as core from "@get-bb/plugin";
      import { definePlugin } from "@get-bb/plugin/server";
      const text = (id) => core.defineService(id, { read: core.method({ output: z.string() }) });
      const trace = globalThis.__bbTrace;
      export default definePlugin({ ${options} async apply(ctx) { ${body} } });
    `;
    async function install(id: string, serverSource: string) {
      return service.installPath(
        await writePlugin(workDir, { name: "bb-plugin-" + id, serverSource }),
      );
    }
    async function update(id: string, source: string) {
      await writeFile(join(workDir, "bb-plugin-" + id, "server.ts"), source);
      return service.reload(id);
    }
    const writer = (version: string) =>
      entry(
        `
        ctx.provide(text("writer"), { read: () => "${version}" });
        ctx.effect(() => () => void trace.push("stop ${version}"));
      `,
        'provides: [text("writer")],',
      );
    beforeEach(async () => {
      trace.length = 0;
      vi.stubGlobal("__bbTrace", trace);
      const modules = join(workDir, "node_modules");
      await mkdir(join(modules, "@get-bb"), { recursive: true });
      for (const name of ["@get-bb/plugin", "@get-bb/plugin-sdk", "zod"])
        await symlink(
          fileURLToPath(
            new URL("../../../node_modules/" + name, import.meta.url),
          ),
          join(modules, name),
          "junction",
        );
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("publishes only committed hook decisions and revokes stale rechecks", async () => {
      const save = vi.fn<(wake: () => Promise<void>) => void>();
      vi.stubGlobal("__bbSave", save);
      const gate = (action: string, extra = "") =>
        entry(
          `
        ctx.on("threads/beforePurge", ({ threadId }) => {
          trace.push(threadId);
          return { action: "${action}" };
        });
        const wake = () => ctx.threads.recheckQueue();
        globalThis.__bbSave(wake);
        ${extra}
      `,
          "inject: [core.Threads],",
        );
      await install(
        "earlier",
        `export default (bb) => {
        bb.experimental_hooks.on("thread.delete_finalize", () => ({ action: "proceed" }));
      }`,
      );
      await install("gate", gate("wait"));
      const list = () => service.hooks.listHooks("thread.delete_finalize");
      const ask = async () => {
        const records = list();
        expect(records.map((record) => record.pluginId)).toEqual([
          "earlier",
          "gate",
        ]);
        const record = records[1]!;
        return service.hooks.invokeHook(record, "finalize", async () =>
          record.handler({ threadId: "thread", projectId: "project" }),
        );
      };
      expect(await ask()).toEqual({ ok: true, value: { action: "wait" } });
      const wake = save.mock.calls[0]![0];
      const old = list()[1]!.handler;
      expect(
        await update("gate", gate("proceed", "await wake()")),
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining("not active"),
      });
      await expect(save.mock.calls[1]![0]()).rejects.toThrow();
      expect(requestQueueDrain).not.toHaveBeenCalled();
      expect(await ask()).toEqual({ ok: true, value: { action: "wait" } });
      await wake();
      expect(requestQueueDrain).toHaveBeenCalledOnce();
      expect(await update("gate", gate("proceed"))).toMatchObject({ ok: true });
      await expect(wake()).rejects.toThrow();
      expect(() => old({ threadId: "stale", projectId: "project" })).toThrow();
      expect(await ask()).toEqual({ ok: true, value: { action: "proceed" } });
      expect(trace).toEqual(["thread", "thread", "thread"]);
      const latest = save.mock.calls[2]![0];
      await latest();
      await service.setEnabled("gate", false);
      await expect(latest()).rejects.toThrow();
      expect(requestQueueDrain).toHaveBeenCalledTimes(2);
      expect(list().map((record) => record.pluginId)).toEqual(["earlier"]);
    });

    it("runs install handlers only after a fresh install", async () => {
      const source = entry(
        `
        ctx.lifecycle.onInstall(async () => {
          await Promise.resolve();
          trace.push("first");
        });
        ctx.lifecycle.onInstall(() => { throw new Error("ignored failure"); });
        ctx.lifecycle.onInstall(() => void trace.push("last"));
      `,
        "inject: [core.Lifecycle],",
      );
      expect(await install("installed", source)).toMatchObject({
        status: "running",
      });
      expect(trace).toEqual(["first", "last"]);
      await install("installed", source);
      await service.reload("installed");
      await service.setEnabled("installed", false);
      await service.setEnabled("installed", true);
      expect(trace).toEqual(["first", "last"]);
      await service.remove("installed");
      await install("installed", source);
      expect(trace).toEqual(["first", "last", "first", "last"]);
    });

    it("keeps agent selection and instructions on the version that is running", async () => {
      expect(
        await install(
          "guide",
          entry(
            `
        ctx.on("agents/configure", ({ project }) => ({ instructions: project.name }));
        ctx.on("agents/instructions", () => "Guide");
      `,
            "inject: [core.Agents],",
          ),
        ),
      ).toMatchObject({ status: "running" });
      const resolve = () =>
        service.resolveAgentConfiguration({
          context: agentConfigurationContext("example"),
          skillIdsByPlugin: new Map(),
        });
      expect((await resolve()).dynamicInstructions).toContainEqual({
        pluginId: "guide",
        text: "Configure fixture",
      });
      expect(service.listInstructionContributions()).toHaveLength(1);
      await service.setEnabled("guide", false);
      expect((await resolve()).dynamicInstructions).toEqual([]);
      expect(service.listInstructionContributions()).toHaveLength(0);
    });

    it("publishes a typed tool and refuses old handles after disable", async () => {
      expect(
        await install(
          "typed",
          entry(
            `
        ctx.agents.tool({
          name: "lookup",
          description: "Lookup",
          input: z.object({ id: z.number() }).transform(({ id }) => id),
          execute(value, call) { trace.push(value + ":" + call.callId); return "ok"; },
        });
      `,
            "inject: [core.Agents],",
          ),
        ),
      ).toMatchObject({ status: "running" });
      const found = service.findAgentTool("lookup");
      if (!found) throw new Error("Missing tool");
      expect(found.record.inputSchema).toMatchObject({
        properties: { id: { type: "number" } },
      });
      const invoke = (input: unknown) =>
        service.invokeAgentTool({
          ...found,
          input,
          ctx: {
            threadId: "t",
            projectId: "p",
            callId: "call",
            signal: new AbortController().signal,
          },
        });
      expect((await invoke({})).success).toBe(false);
      expect((await invoke({ id: 7 })).success).toBe(true);
      await service.setEnabled("typed", false);
      expect((await invoke({ id: 9 })).success).toBe(false);
      expect(trace).toEqual(["7:call"]);
    });

    it("uses the same model discovery request for bound and unbound execution options", async () => {
      expect(
        await install(
          "models",
          entry(
            `ctx.effect(() => {
          globalThis.__bbRead = () =>
            ctx.providers.models("codex", { environmentId: "env", selectedModel: "saved" });
        });`,
            "inject: [core.Providers],",
          ),
        ),
      ).toMatchObject({ status: "running" });
      service.bindSdk({ baseUrl: "http://127.0.0.1:9" });
      const requests: string[] = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        requests.push(String(input));
        return Response.json({ models: [] });
      });
      const { sdk } = requireApi(service, "models");
      const route = {
        environmentId: "env",
        providerId: "codex",
        selectedModel: "saved",
      };
      await sdk.system.executionOptions(route);
      await sdk.providers.models(route);
      await (Reflect.get(globalThis, "__bbRead") as () => Promise<unknown>)();
      Reflect.deleteProperty(globalThis, "__bbRead");
      expect(requests).toHaveLength(3);
      expect(new Set(requests).size).toBe(1);
      expect(requests[0]).toContain("selectedModel=saved");
    });
    it("keeps server information live without reading the loopback address at activation", async () => {
      let read: () => {
        appUrl: string | null;
        loopbackBaseUrl: string;
      } = () => {
        throw Error("Missing service");
      };
      vi.stubGlobal("__captureServerInfo", (getter: typeof read) => {
        read = getter;
      });
      expect(
        await install(
          "server-info",
          entry(
            "globalThis.__captureServerInfo(() => ({ appUrl: ctx.server.appUrl, loopbackBaseUrl: ctx.server.loopbackBaseUrl }));",
            "inject: [core.Server],",
          ),
        ),
      ).toMatchObject({ status: "running" });
      expect(read).toThrow(/not available until the server is listening/);
      service.bindSdk({ baseUrl: "http://127.0.0.1:9" });
      expect(read()).toEqual({ appUrl, loopbackBaseUrl: "http://127.0.0.1:9" });
      appUrl = null;
      expect(read().appUrl).toBeNull();
      await service.setEnabled("server-info", false);
      expect(read).toThrow();
    });

    it("sends the same requests as the V1 SDK, and none before the server listens or after a stop", async () => {
      type Services = {
        readonly [
          K in
            | "environments"
            | "files"
            | "hosts"
            | "preferences"
            | "projects"
            | "system"
            | "threads"
        ]: Client<(typeof core)[Capitalize<K>]>;
      };
      let bound: Services | undefined;
      vi.stubGlobal("__bbCapture", (ctx: Services) => {
        bound = ctx;
      });
      expect(
        await install(
          "resources",
          entry(
            "globalThis.__bbCapture(ctx);",
            "inject: [core.Environments, core.Files, core.Hosts, core.Preferences, core.Projects, core.System, core.Threads],",
          ),
        ),
      ).toMatchObject({ status: "running" });
      if (!bound) throw new Error("Services not available");
      const ctx = bound;
      await expect(ctx.hosts.get("host_test")).rejects.toThrow(
        /not available until the server is listening/,
      );
      await expect(ctx.threads.queue.list()).rejects.toThrow(
        /not available until the server is listening/,
      );
      service.bindSdk({ baseUrl: "http://127.0.0.1:9" });
      const { sdk } = requireApi(service, "resources");
      const requests: unknown[] = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        requests.push([String(input), init?.method, init?.body]);
        return Response.json(
          init?.method === "GET"
            ? []
            : { id: "created", ok: true, delivery: "sent" },
        );
      });
      const hostId = "host_test";
      const threadId = "thread";
      const row = { threadId, id: "row" };
      const queued = { threadId, queuedMessageId: "row" };
      const create = {
        projectId: PERSONAL_PROJECT_ID,
        hold: "plugin",
      } as const;
      const read = { path: "/repo/a", rootPath: "/repo", ref: "HEAD" };
      const preference = {
        key: "sidebar.sectionOrder" as const,
        value: ["proj_a"],
        expectedRevision: 4,
      };
      const retry = {
        turnRequestId: "creq_aaaaaaaaaa",
        sendAt: 123,
        reason: "reset",
      };
      const spawn = {
        projectId: "project",
        environment: { type: "project-default" as const },
        prompt: "work",
      };
      const events = { order: "asc", limit: 10 } as const;
      const metadata = { set: { flag: true } };
      const pairs: [() => Promise<unknown>, () => Promise<unknown>][] = [
        [
          () => sdk.hosts.list({ includeCreating: true }),
          () => ctx.hosts.list({ includeCreating: true }),
        ],
        [
          () => sdk.environments.experimental_create(create),
          () => ctx.environments.create(create),
        ],
        [
          () =>
            sdk.projects.branches({ hostId, projectId: PERSONAL_PROJECT_ID }),
          () => ctx.projects.branches(PERSONAL_PROJECT_ID, { hostId }),
        ],
        [
          () => sdk.files.read({ ...read, hostId }),
          () => ctx.files.onHost(hostId).read(read),
        ],
        [() => sdk.system.config(), () => ctx.system.config()],
        [
          () => sdk.system.version({ force: true }),
          () => ctx.system.version({ force: true }),
        ],
        [
          () => sdk.system.uiPreferences.set(preference),
          () => ctx.preferences.set(preference),
        ],
        [
          () => sdk.system.updateExperiments({ sidebarPagination: false }),
          () =>
            ctx.system.settings.updateExperiments({ sidebarPagination: false }),
        ],
        [
          () => sdk.threads.retry({ threadId, ...retry }),
          () => ctx.threads.retry(threadId, retry),
        ],
        [
          () => sdk.threads.queue.list({ threadId }),
          () => ctx.threads.queue.list({ threadId }),
        ],
        [
          () => sdk.threads.queuedMessages.send({ ...queued, mode: "auto" }),
          () => ctx.threads.queue.send(row),
        ],
        [
          () => sdk.threads.queuedMessages.delete(queued),
          () => ctx.threads.queue.cancel(row),
        ],
        [() => sdk.threads.spawn(spawn), () => ctx.threads.spawn(spawn)],
        [
          () => sdk.threads.fork({ sourceThreadId: threadId }),
          () => ctx.threads.fork(threadId),
        ],
        [() => sdk.threads.get({ threadId }), () => ctx.threads.get(threadId)],
        [
          () =>
            sdk.threads.send({
              threadId,
              input: [{ type: "text", text: "work", mentions: [] }],
              mode: "auto",
            }),
          () => ctx.threads.send(threadId, "work"),
        ],
        [
          () => sdk.threads.updatePluginMetadata({ threadId, ...metadata }),
          () => ctx.threads.metadata.update(threadId, metadata),
        ],
        [
          () => sdk.threads.interactions.list({ threadId }),
          () => ctx.threads.interactions.list(threadId),
        ],
        [
          () => sdk.threads.events.list({ threadId, ...events }),
          () => ctx.threads.events.list(threadId, events),
        ],
        [
          () =>
            sdk.threads.experimental_listDescendants({ threadIds: [threadId] }),
          () => ctx.threads.relationships.descendants(threadId),
        ],
      ];
      const sent = async (call: () => Promise<unknown>) => {
        await call().catch(() => {});
        return requests.splice(0);
      };
      for (const [v1, now] of pairs) {
        const expected = await sent(v1);
        expect(expected, String(v1)).toHaveLength(1);
        expect(await sent(now), String(now)).toEqual(expected);
      }
      expect(JSON.stringify(await sent(pairs[1]![1]))).toContain(
        "plugin:resources",
      );
      expect(
        JSON.stringify(await sent(() => ctx.threads.spawn(spawn))),
      ).toContain('\\"originPluginId\\":\\"resources\\"');
      const files = ctx.files.onHost(hostId);
      await service.setEnabled("resources", false);
      await expect(ctx.threads.send(threadId, "late")).rejects.toMatchObject({
        name: "AbortError",
      });
      for (const late of [
        () => files.read(read),
        ...pairs.map(([, now]) => now),
      ])
        await expect((async () => late())(), String(late)).rejects.toThrow();
      expect(requests).toEqual([]);
    });

    it("keeps the whole diamond serving until every replacement is ready and rolls back a failed leaf", async () => {
      const gate = createDeferredPromise<void>();
      const entered = createDeferredPromise<void>();
      const stops: string[] = [];
      vi.stubGlobal("__diamond", {
        gate: gate.promise,
        entered: () => entered.resolve(),
        stops,
      });
      const source = (version: string, sides = ["left", "right"]) =>
        entry(
          `
        ctx.effect(() => () => void globalThis.__diamond.stops.push("source:${version}"));
        ${sides.map((side) => `ctx.provide(text("source/${side}"), { read: () => "${version}" });`).join("")}
      `,
          `provides: [${sides.map((side) => `text("source/${side}")`).join()}],`,
        );
      await install("source", source("one"));
      for (const [side, from] of [
        ["left", "sourceLeft"],
        ["right", "sourceRight"],
      ] as const)
        await install(
          side,
          entry(
            `
        const version = await ctx.${from}.read();
        ctx.effect(() => () => void globalThis.__diamond.stops.push("${side}:" + version));
        ctx.provide(text("${side}/pass"), { read: () => ctx.${from}.read() });
      `,
            `inject: [text("source/${side}")], provides: [text("${side}/pass")],`,
          ),
        );
      await install(
        "sink",
        entry(
          `
        const state = globalThis.__diamond;
        const pair = async () => (await ctx.leftPass.read()) + "/" + (await ctx.rightPass.read());
        const initial = await pair();
        ctx.cli.register({ name: "pair", summary: "Read both", run: async () => ({ exitCode: 0, stdout: await pair() }) });
        ctx.effect(() => () => void state.stops.push("sink:" + initial));
        if (initial === "bad/bad") throw new Error("leaf rejected pair");
        if (initial === "two/two") { state.entered(); await state.gate; }
      `,
          'inject: [core.Cli, text("left/pass"), text("right/pass")],',
        ),
      );
      await install(
        "unrelated",
        entry(
          'ctx.effect(() => { trace.push("on"); return () => void trace.push("off"); });',
        ),
      );
      const ids = ["source", "left", "right", "sink"];
      const current = () => ids.map((id) => requireApi(service, id));
      const old = current();
      const unrelated = requireApi(service, "unrelated");
      const read = () => service.runCliCommand("sink", ["pair"], {});
      const unchanged = async () => {
        current().forEach((api, i) => expect(api === old[i]).toBe(true));
        expect(await read()).toMatchObject({ stdout: "one/one" });
        expect(stops).toEqual([]);
      };
      await unchanged();
      for (const [broken, error] of [
        [source("bad"), "leaf rejected pair"],
        [source("partial", ["left"]), "source/right"],
        [entry("", 'inject: [text("left/pass")],'), ""],
        [
          entry(
            "",
            'inject: [text("left/pass")], provides: [text("source/left")],',
          ),
          "Cyclic dependency",
        ],
      ] as const) {
        expect(await update("source", broken)).toMatchObject({
          ok: false,
          error: expect.stringContaining(error),
        });
        await unchanged();
      }
      const pending = update("source", source("two"));
      try {
        await entered.promise;
        await unchanged();
      } finally {
        gate.resolve();
      }
      expect(await pending).toMatchObject({ ok: true });
      current().forEach((api, i) => expect(api === old[i]).toBe(false));
      expect(await read()).toMatchObject({ stdout: "two/two" });
      expect(stops[0]).toBe("sink:one/one");
      expect(stops.slice(1, 3).sort()).toEqual(["left:one", "right:one"]);
      expect(stops.slice(3)).toEqual(["source:one"]);
      expect(requireApi(service, "unrelated") === unrelated).toBe(true);
      expect(trace).toEqual(["on"]);
    });

    it("serializes overlapping reloads against the latest committed inputs", async () => {
      const gate = createDeferredPromise<void>();
      const ready = createDeferredPromise<void>();
      vi.stubGlobal("__group", {
        paused: gate.promise,
        entered: () => ready.resolve(),
      });
      const source = (name: string, n: number) =>
        entry(
          `ctx.provide(text("${name}"), { read: () => "${n}" });`,
          `provides: [text("${name}")],`,
        );
      for (const name of ["a", "b"]) await install(name, source(name, 1));
      await install(
        "pair",
        entry(
          `
        const value = (await ctx.a.read()) + (await ctx.b.read());
        trace.push(value);
        if (value === "21") { globalThis.__group.entered(); await globalThis.__group.paused; }
        if (value === "22") throw new Error("unavailable pair");
        ctx.cli.register({ name: "value", summary: "Read pair", run: () => ({ exitCode: 0, stdout: value }) });
      `,
          'inject: [text("a"), text("b"), core.Cli],',
        ),
      );
      const read = async () =>
        (await service.runCliCommand("pair", ["value"], {})).stdout;
      const change = (name: string, n: number) => update(name, source(name, n));
      const first = change("a", 2);
      await ready.promise;
      const second = change("b", 2);
      try {
        expect(await read()).toBe("11");
      } finally {
        gate.resolve();
      }
      expect(await first).toMatchObject({ ok: true });
      expect(await second).toMatchObject({
        ok: false,
        error: expect.stringContaining("unavailable pair"),
      });
      expect(await read()).toBe("21");
      expect(await change("b", 3)).toMatchObject({ ok: true });
      expect(await read()).toBe("23");
      expect(trace).toEqual(["11", "21", "22", "23"]);
    });

    it("sends one frame per subscribed client per refresh burst across reconnects", async () => {
      const save = vi.fn<(refresh: () => void) => void>();
      vi.stubGlobal("__bbSave", save);
      await install(
        "source",
        entry(
          `
        const view = ctx.provide(Jobs, { rows: () => 1 });
        globalThis.__bbSave(() => view.refresh("rows", "selected"));
      `,
          "provides: [Jobs],",
        ).replace(
          "export default",
          'const Jobs = core.defineService("source", { rows: core.state({ id: z.string(), output: z.number() }) }); export default',
        ),
      );
      const refresh = save.mock.calls[0]![0];
      const hub = new NotificationHub();
      notifyPluginChanged.mockImplementation((id, tags) =>
        hub.notifyPluginChanged(id, tags),
      );
      const clients = Array.from({ length: 8 }, () => createMockHubSocket());
      const target = { kind: "plugin", pluginId: "source" } as const;
      for (const socket of clients) hub.subscribe(socket, target);
      try {
        for (const socket of clients) {
          hub.unregisterClient(socket);
          for (let n = 0; n < 64; n++) refresh();
          await new Promise<void>((resolve) => setImmediate(resolve));
          for (const client of clients) {
            const frames = client.messages.splice(0);
            expect(frames).toHaveLength(client === socket ? 0 : 1);
            if (client !== socket)
              expect(JSON.parse(frames[0]!)).toMatchObject({
                entity: "plugin",
                pluginId: "source",
                tags: [expect.stringMatching(/^read:svc\.source\.rows:/)],
              });
          }
          hub.subscribe(socket, target);
        }
      } finally {
        for (const socket of clients) hub.unregisterClient(socket);
        notifyPluginChanged.mockReset();
      }
    });

    it("does not expose staged watches, signals or background work from a dependent", async () => {
      await install("writer", writer("one"));
      const old = requireApi(service, "writer");
      await install(
        "listener",
        entry(
          `
        const value = await ctx.writer.read();
        const view = ctx.provide(Snapshot, { value: { read: () => value, watch: () => {} } });
        if (value === "rejected") {
          await view.emit("changed", value);
          throw new Error("reject after registration");
        }
        if (value === "exclusive") ctx.background.service("work", () => void trace.push("started"));
        ctx.cli.register({ name: "notice", summary: "Notify", async run() {
          await view.emit("changed", value);
          return { exitCode: 0, stdout: value };
        } });
      `,
          'inject: [text("writer"), core.Cli, core.Background], provides: [Snapshot],',
        ).replace(
          "export default",
          'const Snapshot = core.defineService("listener", { value: core.state({ output: z.string() }), changed: core.event(z.string(), { alias: "change" }) }); export default',
        ),
      );
      const listener = requireApi(service, "listener");
      const watching = onWatchedTargets.mock.calls.length;
      expect(watching).toBeGreaterThan(0);
      expect(await update("writer", writer("rejected"))).toMatchObject({
        ok: false,
        error: expect.stringContaining("reject after registration"),
      });
      expect(requireApi(service, "writer") === old).toBe(true);
      expect(requireApi(service, "listener") === listener).toBe(true);
      expect(onWatchedTargets).toHaveBeenCalledTimes(watching);
      expect(notifyPluginSignal).not.toHaveBeenCalled();
      const notice = () => service.runCliCommand("listener", ["notice"], {});
      expect(await notice()).toMatchObject({ stdout: "one" });
      expect(notifyPluginSignal).toHaveBeenCalledWith(
        "listener",
        "change",
        "one",
        expect.any(Function),
      );
      expect(await update("writer", writer("two"))).toMatchObject({ ok: true });
      expect(onWatchedTargets).toHaveBeenCalledTimes(watching * 2);
      expect(await notice()).toMatchObject({ stdout: "two" });
      expect(trace).not.toContain("started");
      expect(await update("writer", writer("exclusive"))).toMatchObject({
        ok: true,
      });
      await vi.waitFor(() => expect(trace).toContain("started"));
    });

    it("finishes a suspended consumer's activation before withdrawing its provider", async () => {
      const gate = createDeferredPromise<void>();
      vi.stubGlobal("__bbGate", gate.promise);
      await install(
        "reader",
        entry(
          `
        trace.push("start");
        await globalThis.__bbGate;
        trace.push(await ctx.writer.read());
        ctx.effect(() => () => void trace.push("first"));
        ctx.effect(() => () => void trace.push("second"));
      `,
          'inject: [text("writer")],',
        ),
      );
      await install("writer", writer("one"));
      await vi.waitFor(() => expect(trace).toEqual(["start"]));
      const disabled = service.setEnabled("writer", false);
      gate.resolve();
      await disabled;
      expect(trace).toEqual(["start", "one", "second", "first", "stop one"]);
      expect(service.getApi("reader")).toBeUndefined();
    });

    it("rejects retained calls from a disposed consumer even while the provider remains live", async () => {
      const save = vi.fn();
      vi.stubGlobal("__bbSave", save);
      await install("writer", writer("one"));
      await install(
        "observer",
        entry(
          "globalThis.__bbSave(ctx.writer.read);",
          'inject: [text("writer")],',
        ),
      );
      const read = save.mock.calls[0][0];
      expect(await read()).toBe("one");
      await service.setEnabled("observer", false);
      await expect(read()).rejects.toThrow();
      expect(service.getApi("writer")).toBeDefined();
    });

    it("can upgrade and roll back a live V1 entry without changing its storage identity", async () => {
      const v1 = `export default async function plugin(bb) {
        const trace = globalThis.__bbTrace;
        trace.push("v1 " + (await bb.storage.kv.get("value") ?? "initial"));
        await bb.storage.kv.set("value", "existing");
        bb.onDispose(() => trace.push("stop v1"));
      }`;
      await install("writer", v1);
      await install(
        "reader",
        entry(
          `
        const value = await ctx.writer.read();
        ctx.effect(() => { trace.push("read " + value); return () => void trace.push("stop reader"); });
      `,
          'inject: [text("writer")],',
        ),
      );
      const previous = service.getApi("writer");
      expect(
        await update("writer", entry("", 'inject: [text("absent")],')),
      ).toMatchObject({ ok: false });
      expect(service.getApi("writer")).toBe(previous);
      expect(trace).toEqual(["v1 initial"]);
      const upgraded = entry(
        `
        ctx.provide(text("writer"), { read: () => ctx.storage.kv.get("value") });
        ctx.effect(() => () => void trace.push("stop upgraded"));
      `,
        'inject: [core.Storage], provides: [text("writer")],',
      );
      expect(await update("writer", upgraded)).toMatchObject({ ok: true });
      await vi.waitFor(() =>
        expect(trace).toEqual(["v1 initial", "stop v1", "read existing"]),
      );
      expect(await update("writer", v1)).toMatchObject({ ok: true });
      expect(service.getApi("reader")).toBeUndefined();
      expect(trace.slice(3)).toEqual([
        "v1 existing",
        "stop reader",
        "stop upgraded",
      ]);
    });
  });

  it("throws a descriptive error before bindSdk and resolves after", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-gate",
      serverSource: `export default function plugin() {}`,
    });
    await service.installPath(rootDir);
    const api = requireApi(service, "gate");

    expect(() => api.sdk).toThrow(
      /bb\.sdk is not available until the server is listening/,
    );

    service.bindSdk({ baseUrl: "http://127.0.0.1:9" });
    expect(typeof api.sdk.threads.fork).toBe("function");
    expect(typeof api.sdk.threads.spawn).toBe("function");
  });

  it("rejects unsafe plugin metadata before transport serialization", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-metadata-boundary",
      serverSource: `export default function plugin() {}`,
    });
    await service.installPath(rootDir);
    service.bindSdk({ baseUrl: "http://127.0.0.1:9" });
    const api = requireApi(service, "metadata-boundary");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const invalidValues: Array<{
      value: unknown;
      error: Record<string, unknown>;
    }> = [
      {
        value: Number.NaN,
        error: { message: "pluginMetadata must be a plain JSON object" },
      },
      { value: { missing: undefined }, error: { name: "ZodError" } },
    ];
    const operations = [
      (pluginMetadata: unknown) =>
        api.sdk.threads.spawn({
          projectId: "project-1",
          environment: { type: "project-default" },
          prompt: "invalid",
          pluginMetadata,
        } as never),
      (pluginMetadata: unknown) =>
        api.sdk.threads.fork({
          sourceThreadId: "source-1",
          pluginMetadata,
        } as never),
      (set: unknown) =>
        api.sdk.threads.updatePluginMetadata({
          threadId: "thread-1",
          set,
        } as never),
    ];

    for (const operation of operations) {
      for (const invalidValue of invalidValues) {
        await expect(operation(invalidValue.value)).rejects.toMatchObject(
          invalidValue.error,
        );
      }
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("attributes no-context spawns and forks to the calling plugin, even when they name another", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-metadata-attribution",
      serverSource: `export default function plugin() {}`,
    });
    await service.installPath(rootDir);
    service.bindSdk({ baseUrl: "https://bb.example.test" });
    const api = requireApi(service, "metadata-attribution");
    const requests: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)));
      return new Response(
        JSON.stringify({
          id: "thread-1",
          projectId: "project-1",
          title: null,
          status: "pending",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const operations = [
      (overrides: Record<string, unknown>) =>
        api.sdk.threads.spawn({
          projectId: "project-1",
          environment: { type: "project-default" },
          prompt: "compatibility",
          ...overrides,
        } as never),
      (overrides: Record<string, unknown>) =>
        api.sdk.threads.fork({
          sourceThreadId: "source-1",
          ...overrides,
        } as never),
    ];

    for (const operation of operations) {
      requests.length = 0;
      await operation({});
      expect(requests[0]).toMatchObject({
        origin: "plugin",
        originPluginId: "metadata-attribution",
      });

      await operation({
        origin: "plugin",
        originPluginId: "legacy-plugin",
      });
      expect(requests[1]).toMatchObject({
        origin: "plugin",
        originPluginId: "metadata-attribution",
      });

      await operation({ origin: "sdk" });
      expect(requests[2]).toMatchObject({ origin: "sdk" });
      expect(requests[2]).not.toHaveProperty("originPluginId");
    }
  });

  it("binds typed host calls and ignores worker exits from stale generations", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-host-client",
      serverSource: `export default function plugin() {}`,
      hostSource: `
        const schema = { "~standard": { validate(value) { return { value }; } } };
        export default {
          experimental_apiVersion: 1,
          contract: { ping: { input: schema, output: schema } },
          experimental_signals: { changed: { payload: schema } },
          handlers: { ping: (input) => input },
        };
      `,
    });
    await service.installPath(rootDir);
    const api = requireApi(service, "host-client");
    const contract = defineRpcContract({
      ping: {
        input: z.object({ value: z.string() }).strict(),
        output: z.object({ pong: z.boolean() }).strict(),
      },
    });
    const experimental_signals = {
      changed: {
        payload: z.object({ sequence: z.number().int() }).strict(),
      },
    };
    const client = api.hosts.experimental_client({
      contract,
      experimental_signals,
    });

    await expect(
      client.call("ping", { value: "hello" }, { hostId: "host-1" }),
    ).resolves.toEqual({ pong: true });
    expect(callPluginHost).toHaveBeenCalledWith(
      expect.objectContaining({
        pluginId: "host-client",
        method: "ping",
        input: { value: "hello" },
        hostId: "host-1",
        artifact: expect.objectContaining({
          digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
          byteLength: expect.any(Number),
          generation: expect.any(String),
        }),
      }),
    );

    const workerExitHandler = vi.fn();
    const signalHandler = vi.fn();
    client.experimental_onWorkerExit(workerExitHandler);
    client.experimental_onSignal("changed", signalHandler);
    const artifact = callPluginHost.mock.calls[0]?.[0].artifact;
    if (artifact === undefined) throw new Error("missing host artifact call");
    const servedArtifact = pluginHostArtifacts.get("host-client");
    if (servedArtifact === undefined)
      throw new Error("missing served artifact");
    expect(servedArtifact.digest).toBe(artifact.digest);
    expect(servedArtifact.byteLength).toBe(artifact.byteLength);
    expect(
      createHash("sha256")
        .update(await readFile(servedArtifact.path))
        .digest("hex"),
    ).toBe(artifact.digest);
    service.handleHostWorkerExit({
      authenticatedHostId: "host-1",
      pluginId: "host-client",
      generation: "stale-generation",
      reason: "host plugin worker exited (1)",
    });
    service.handleHostSignal({
      authenticatedHostId: "host-1",
      pluginId: "host-client",
      generation: "stale-generation",
      signal: "changed",
      payload: { sequence: 1 },
    });
    service.handleHostSignal({
      authenticatedHostId: "host-1",
      pluginId: "host-client",
      generation: artifact.generation,
      signal: "changed",
      payload: { sequence: 2 },
    });
    service.handleHostWorkerExit({
      authenticatedHostId: "host-1",
      pluginId: "host-client",
      generation: artifact.generation,
      reason: "host plugin worker exited (1)",
    });
    await vi.waitFor(() => expect(workerExitHandler).toHaveBeenCalledOnce());
    expect(workerExitHandler).toHaveBeenCalledWith({ hostId: "host-1" });
    await vi.waitFor(() => expect(signalHandler).toHaveBeenCalledOnce());
    expect(signalHandler).toHaveBeenCalledWith({
      hostId: "host-1",
      payload: { sequence: 2 },
    });
    expect(service.listHostArtifactGenerations()).toEqual([
      { pluginId: "host-client", generation: artifact.generation },
    ]);
  });

  it("rejects host calls during candidate factory registration", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-eager-host-client",
      serverSource: `
        import { defineRpcContract } from "@get-bb/plugin-sdk";
        const schema = { "~standard": { validate(value: unknown) { return { value }; } } };
        const contract = defineRpcContract({ ping: { input: schema, output: schema } });
        export default async function plugin(bb: any) {
          await bb.hosts.experimental_client({ contract }).call(
            "ping",
            {},
            { hostId: "host-1" },
          );
        }
      `,
      hostSource: `
        const schema = { "~standard": { validate(value) { return { value }; } } };
        export default {
          experimental_apiVersion: 1,
          contract: { ping: { input: schema, output: schema } },
          handlers: { ping: (input) => input },
        };
      `,
    });

    const entry = await service.installPath(rootDir);
    expect(entry.status).toBe("error");
    expect(entry.statusDetail).toContain(
      "host plugin calls are unavailable during factory registration",
    );
    expect(callPluginHost).not.toHaveBeenCalled();
  });

  it("does not publish candidate host declarations when reload fails", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-atomic-shares",
      serverSource: `
        export default function plugin(bb: any) {
          bb.hosts.declareSharedPorts("host-1", [3000]);
        }
      `,
    });
    await service.installPath(rootDir);
    const previousApi = requireApi(service, "atomic-shares");
    expect(sharedPorts.replaceDeclarationsForOwner).toHaveBeenCalledWith(
      "atomic-shares",
      [{ hostId: "host-1", ports: [3000] }],
    );
    sharedPorts.replaceDeclarationsForOwner.mockClear();

    await writeFile(
      join(rootDir, "server.ts"),
      `
        export default function plugin(bb: any) {
          bb.hosts.declareSharedPorts("host-1", [4000]);
          throw new Error("candidate failed");
        }
      `,
    );
    await service.reload("atomic-shares");

    expect(service.getApi("atomic-shares")).toBe(previousApi);
    expect(sharedPorts.replaceDeclarationsForOwner).not.toHaveBeenCalled();
  });
});

describe("plugin bb.sdk against a running server", () => {
  it("returns the server-side Standard Schema output after the host JSON wire", async () => {
    const server = await startTestServer();
    const workDir = await mkdtemp(join(tmpdir(), "bb-plugin-host-transform-"));
    try {
      const { host } = seedHostSession(server.deps, {
        id: "host-plugin-transform",
      });
      const rootDir = await writePlugin(workDir, {
        name: "bb-plugin-host-transform",
        serverSource: `export default function plugin() {}`,
        hostSource: `
          const schema = { "~standard": { validate(value) { return { value }; } } };
          export default {
            experimental_apiVersion: 1,
            contract: { parseDate: { input: schema, output: schema } },
            handlers: { parseDate: (input) => input },
          };
        `,
      });
      await server.pluginService.installPath(rootDir);
      const inputDate = z.string().transform((value) => new Date(value));
      const outputDate = z.string().transform((value) => new Date(value));
      const contract = defineRpcContract({
        parseDate: {
          input: z.object({ when: inputDate }).strict(),
          output: outputDate,
        },
      });
      const client = requireApi(
        server.pluginService,
        "host-transform",
      ).hosts.experimental_client({ contract });
      const iso = "2026-08-16T12:34:56.000Z";

      const resultPromise = client.call(
        "parseDate",
        { when: iso },
        { hostId: host.id },
      );
      const command = await waitForQueuedCommand(
        server,
        ({ command }) =>
          command.type === "plugin.host.call" &&
          command.pluginId === "host-transform" &&
          command.method === "parseDate",
      );
      expect(command.command).toMatchObject({
        input: { when: iso },
        timeoutMs: 30_000,
      });
      expect(command.command).not.toHaveProperty("deadlineUnixMs");
      await reportQueuedCommandSuccess(server, command, { output: iso });

      await expect(resultPromise).resolves.toEqual(new Date(iso));
    } finally {
      await server.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await server.close();
    }
  });

  it("covers live plugin metadata routes, namespace validation, and lifecycle guards", async () => {
    const server = await startTestServer();
    const workDir = await mkdtemp(join(tmpdir(), "bb-plugin-metadata-live-"));
    try {
      const { host } = seedHostSession(server.deps);
      seedPrimaryHost(server.deps, host.id);
      const { project } = seedProjectWithSource(server.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(server.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      server.pluginService.bindSdk({ baseUrl: server.baseUrl });
      const rootDir = await writePlugin(workDir, {
        name: "bb-plugin-meta-owner",
        serverSource: `export default function plugin() {}`,
      });
      await server.pluginService.installPath(rootDir);
      const api = requireApi(server.pluginService, "meta-owner");
      const thread = createThread(server.db, server.deps.hub, {
        createdByUserId: getOwnerUserId(server.db),
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
        status: "idle",
        originPluginId: "meta-owner",
      });
      await expect(
        api.sdk.threads.getPluginMetadata({ threadId: thread.id }),
      ).resolves.toEqual({});
      await expect(
        api.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          set: { a: 1, nested: { old: true } },
        }),
      ).resolves.toEqual({ a: 1, nested: { old: true } });
      await expect(
        api.sdk.threads.getPluginMetadata({
          threadId: thread.id,
          pluginId: "cross",
        }),
      ).resolves.toEqual({});
      await expect(
        api.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          pluginId: "cross",
          set: { b: 2 },
        }),
      ).resolves.toEqual({ b: 2 });
      await expect(
        api.sdk.threads.getPluginMetadata({ threadId: thread.id }),
      ).resolves.toEqual({ a: 1, nested: { old: true } });
      await expect(
        api.sdk.threads.experimental_listPluginMetadata({
          threadIds: [thread.id],
        }),
      ).resolves.toEqual({
        threads: [
          { threadId: thread.id, metadata: { a: 1, nested: { old: true } } },
        ],
      });
      await expect(
        api.sdk.threads.experimental_listPluginMetadata({
          threadIds: [thread.id],
          pluginId: "cross",
        }),
      ).resolves.toEqual({
        threads: [{ threadId: thread.id, metadata: { b: 2 } }],
      });
      await expect(
        api.sdk.threads.getPluginMetadata({
          threadId: thread.id,
          pluginId: "cross",
        }),
      ).resolves.toEqual({ b: 2 });
      await expect(
        api.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          set: { nested: { next: true } },
          remove: ["a"],
        }),
      ).resolves.toEqual({ nested: { next: true } });
      await expect(
        api.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          set: { nullable: null },
        }),
      ).resolves.toEqual({ nested: { next: true }, nullable: null });
      await expect(
        api.sdk.threads.updatePluginMetadata({ threadId: thread.id }),
      ).resolves.toEqual({ nested: { next: true }, nullable: null });
      await expect(
        api.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          remove: ["nested", "nullable"],
        }),
      ).resolves.toEqual({});
      await expect(
        api.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          set: { toJSON: "data", nested: { toJSON: 1 } },
        }),
      ).resolves.toEqual({ toJSON: "data", nested: { toJSON: 1 } });
      await expect(
        api.sdk.threads.getPluginMetadata({ threadId: thread.id }),
      ).resolves.toEqual({ toJSON: "data", nested: { toJSON: 1 } });
      await expect(
        api.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          remove: ["toJSON", "nested"],
        }),
      ).resolves.toEqual({});
      await expect(
        api.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          set: { x: 1 },
          remove: ["x"],
        }),
      ).rejects.toMatchObject({
        name: "BbHttpError",
        status: 400,
        code: "invalid_request",
        message: expect.stringContaining("set and remove overlap"),
      });
      for (const status of ["active", "stopping"] as const) {
        const candidate = createThread(server.db, server.deps.hub, {
          createdByUserId: getOwnerUserId(server.db),
          projectId: project.id,
          environmentId: environment.id,
          providerId: "codex",
          status,
          originPluginId: "meta-owner",
        });
        await expect(
          api.sdk.threads.updatePluginMetadata({
            threadId: candidate.id,
            set: { status },
          }),
        ).resolves.toEqual({ status });
      }
      const archived = createThread(server.db, server.deps.hub, {
        createdByUserId: getOwnerUserId(server.db),
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
        status: "idle",
        originPluginId: "meta-owner",
      });
      archiveThread(server.db, server.deps.hub, archived.id);
      await expect(
        api.sdk.threads.updatePluginMetadata({
          threadId: archived.id,
          set: { status: "archived" },
        }),
      ).resolves.toEqual({ status: "archived" });
    } finally {
      await server.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await server.close();
    }
  });

  it("fans out frozen metadata without restarting an active turn", async () => {
    const server = await startTestServer();
    const workDir = await mkdtemp(
      join(tmpdir(), "bb-plugin-metadata-configure-"),
    );
    const observationGlobal = globalThis as typeof globalThis & {
      __bbMetadataSeen?: Record<string, unknown>[];
    };
    const takeObservations = () => {
      const observations = observationGlobal.__bbMetadataSeen ?? [];
      delete observationGlobal.__bbMetadataSeen;
      return observations;
    };
    try {
      const { host } = seedHostSession(server.deps);
      const { project } = seedProjectWithSource(server.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(server.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      server.pluginService.bindSdk({ baseUrl: server.baseUrl });
      const thread = createThread(server.db, server.deps.hub, {
        createdByUserId: getOwnerUserId(server.db),
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
        status: "active",
      });
      const context = agentConfigurationContext(thread.id);
      const make = (name: string) =>
        writePlugin(workDir, {
          name: `bb-plugin-${name}`,
          serverSource: `
            function deepFrozen(value) {
              return value === null || typeof value !== "object" || (Object.isFrozen(value) && Object.values(value).every(deepFrozen));
            }
            export default function plugin(bb) {
              bb.agents.configure((context) => {
                globalThis.__bbMetadataSeen = globalThis.__bbMetadataSeen || [];
                globalThis.__bbMetadataSeen.push({ plugin: "${name}", metadata: context.pluginMetadata, deepFrozen: deepFrozen(context.pluginMetadata) });
                return { tools: [], skills: [] };
              });
            }
          `,
        });
      await server.pluginService.installPath(await make("alpha"));
      await server.pluginService.installPath(await make("beta"));
      await server.pluginService.installPath(await make("gamma"));
      await server.pluginService.installPath(
        await writePlugin(workDir, {
          name: "bb-plugin-delta",
          serverSource: `export default function plugin() {}`,
        }),
      );
      const alphaMetadata = {
        alpha: {
          own: true,
          levels: { deeper: { items: [{ leaf: "value" }, ["nested"]] } },
        },
      };
      insertThreadPluginMetadata(server.db, {
        threadId: thread.id,
        pluginId: "alpha",
        metadata: alphaMetadata,
      });
      insertThreadPluginMetadata(server.db, {
        threadId: thread.id,
        pluginId: "beta",
        metadata: { beta: { own: true } },
      });
      const result = await server.pluginService.resolveAgentConfiguration({
        context,
        skillIdsByPlugin: new Map(),
      });
      expect(result.tools).toEqual([]);
      const seen = takeObservations();
      expect(seen).toEqual([
        { plugin: "alpha", metadata: alphaMetadata, deepFrozen: true },
        {
          plugin: "beta",
          metadata: { beta: { own: true } },
          deepFrozen: true,
        },
        { plugin: "gamma", metadata: {}, deepFrozen: true },
      ]);
      const activeTurnSnapshot = seen[0]?.metadata;

      const alphaApi = requireApi(server.pluginService, "alpha");
      await expect(
        alphaApi.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          set: { alpha: { own: false }, updated: true },
        }),
      ).resolves.toEqual({ alpha: { own: false }, updated: true });
      expect(observationGlobal.__bbMetadataSeen).toBeUndefined();
      expect(getThread(server.db, thread.id)?.status).toBe("active");
      expect(activeTurnSnapshot).toEqual(alphaMetadata);

      await server.pluginService.resolveAgentConfiguration({
        context,
        skillIdsByPlugin: new Map(),
      });
      expect(takeObservations()).toEqual(
        expect.arrayContaining([
          {
            plugin: "alpha",
            metadata: { alpha: { own: false }, updated: true },
            deepFrozen: true,
          },
        ]),
      );

      const secretMarker = "sk-live-SECRET-token-value";
      const writeCorruptRow = server.db.$client.prepare(
        "INSERT INTO thread_plugin_metadata (thread_id, plugin_id, metadata_json) VALUES (?, ?, ?) ON CONFLICT (thread_id, plugin_id) DO UPDATE SET metadata_json = excluded.metadata_json",
      );
      for (const pluginId of ["alpha", "delta", "not-loaded"]) {
        writeCorruptRow.run(thread.id, pluginId, secretMarker);
      }
      const warn = vi.spyOn(server.deps.logger, "warn");
      try {
        const afterCorruption =
          await server.pluginService.resolveAgentConfiguration({
            context,
            skillIdsByPlugin: new Map(),
          });
        expect(afterCorruption).toEqual(result);
        expect(takeObservations()).toEqual([
          { plugin: "alpha", metadata: {}, deepFrozen: true },
          {
            plugin: "beta",
            metadata: { beta: { own: true } },
            deepFrozen: true,
          },
          { plugin: "gamma", metadata: {}, deepFrozen: true },
        ]);
        expect(warn.mock.calls).toEqual([
          [
            `Ignoring corrupt plugin metadata for thread ${thread.id}, plugin alpha`,
          ],
        ]);
        expect(JSON.stringify(warn.mock.calls)).not.toContain("sk-live");
      } finally {
        warn.mockRestore();
      }

      await expect(
        alphaApi.sdk.threads.getPluginMetadata({ threadId: thread.id }),
      ).resolves.toEqual({});
      await expect(
        alphaApi.sdk.threads.updatePluginMetadata({
          threadId: thread.id,
          set: { repaired: true },
        }),
      ).resolves.toEqual({ repaired: true });
    } finally {
      delete observationGlobal.__bbMetadataSeen;
      await server.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await server.close();
    }
  });

  it("defers a configure provider registered during a pass to the next pass with its stored metadata", async () => {
    const server = await startTestServer();
    const workDir = await mkdtemp(
      join(tmpdir(), "bb-plugin-metadata-late-configure-"),
    );
    const lateGlobal = globalThis as typeof globalThis & {
      __bbLateConfigureSeen?: unknown[];
      __bbRegisterLateConfigure?: () => void;
    };
    try {
      const { host } = seedHostSession(server.deps);
      const { project } = seedProjectWithSource(server.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(server.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const thread = createThread(server.db, server.deps.hub, {
        createdByUserId: getOwnerUserId(server.db),
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
        status: "idle",
      });
      await server.pluginService.installPath(
        await writePlugin(workDir, {
          name: "bb-plugin-aaa-trigger",
          serverSource: `
            export default function plugin(bb) {
              bb.agents.configure(() => {
                Promise.resolve().then(() => globalThis.__bbRegisterLateConfigure?.());
                return { tools: [], skills: [] };
              });
            }
          `,
        }),
      );
      await server.pluginService.installPath(
        await writePlugin(workDir, {
          name: "bb-plugin-bbb-late",
          serverSource: `
            export default function plugin(bb) {
              globalThis.__bbRegisterLateConfigure = () => {
                delete globalThis.__bbRegisterLateConfigure;
                bb.agents.configure((context) => {
                  globalThis.__bbLateConfigureSeen = globalThis.__bbLateConfigureSeen || [];
                  globalThis.__bbLateConfigureSeen.push(context.pluginMetadata);
                  return { tools: [], skills: [] };
                });
              };
            }
          `,
        }),
      );
      insertThreadPluginMetadata(server.db, {
        threadId: thread.id,
        pluginId: "bbb-late",
        metadata: { own: true },
      });
      const context = agentConfigurationContext(thread.id);

      await server.pluginService.resolveAgentConfiguration({
        context,
        skillIdsByPlugin: new Map(),
      });
      expect(lateGlobal.__bbRegisterLateConfigure).toBeUndefined();
      expect(lateGlobal.__bbLateConfigureSeen).toBeUndefined();

      await server.pluginService.resolveAgentConfiguration({
        context,
        skillIdsByPlugin: new Map(),
      });
      expect(lateGlobal.__bbLateConfigureSeen).toEqual([{ own: true }]);
    } finally {
      delete lateGlobal.__bbLateConfigureSeen;
      delete lateGlobal.__bbRegisterLateConfigure;
      await server.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await server.close();
    }
  });

  it("keeps V1 calls to archived RPC and migrated services working across reload", async () => {
    const server = await startTestServer({ seedFirstPartyProviders: false });
    const workDir = await mkdtemp(join(tmpdir(), "bb-plugin-v1-interop-"));
    const plugins = server.pluginService;
    try {
      plugins.bindSdk({ baseUrl: server.baseUrl });
      const archive = await writePlugin(workDir, {
        name: "bb-plugin-archive",
        sdkVersion: "0.6.304",
        serverSource:
          'import { activate } from "./archive.mjs"; export default (bb) => activate(bb, () => {});',
      });
      await copyFile(
        new URL(
          "../../../../../packages/plugin-sdk/scripts/regression/archive/0.6.304.bundle",
          import.meta.url,
        ),
        join(archive, "archive.mjs"),
      );
      const client = await writePlugin(workDir, {
        name: "bb-plugin-caller",
        sdkVersion: "0.6.304",
        serverSource: "export default function plugin() {}",
      });
      for (const path of [archive, client]) {
        expect(await plugins.installPath(path)).toMatchObject({
          status: "running",
        });
      }
      const limits = await plugins.installOfficialPlugin("concurrency-limit");
      const push = await plugins.installOfficialPlugin("push-notifications");
      const rpc = requireApi(plugins, "caller").sdk.plugins;
      const call = (pluginId: string, method: string, input: JsonValue) =>
        rpc.callRpc({ pluginId, method, input, outputSchema: z.unknown() });
      const exercise = async (globalLimit: number) => {
        expect(await call("archive", "echo", "from V1")).toBe("from V1");
        await expect(call("archive", "echo", 123)).rejects.toMatchObject({
          code: "invalid_input",
        });
        const settings = { globalLimit, hostOverrides: [] };
        expect(
          await call(limits.id, "setConfiguration", settings),
        ).toMatchObject(settings);
        expect(await call(limits.id, "getConfiguration", null)).toMatchObject(
          settings,
        );
        expect(await call(push.id, "pushSubscriptions.list", {})).toEqual({
          subscriptions: [],
        });
        const published = await rpc.experimental_discoverRpc({
          method: "notifications.send",
        });
        expect(published.map((owner) => owner.pluginId)).toEqual([push.id]);
        expect(
          await call(push.id, "notifications.send", { title: "Local test" }),
        ).toMatchObject({ ok: true, channels: expect.any(Array) });
      };
      await exercise(2);
      for (const id of ["archive", limits.id, push.id]) {
        expect(await plugins.reload(id)).toMatchObject({ ok: true });
      }
      await exercise(3);
    } finally {
      await plugins.stop();
      await server.close();
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it("reads the v1 inventory of all four unchanged usage providers through Provider Usage", async () => {
    const server = await startTestServer({ seedFirstPartyProviders: false });
    const plugins = server.pluginService;
    try {
      plugins.bindSdk({ baseUrl: server.baseUrl });
      const ids = [
        "account-pool",
        "provider-acp",
        "provider-claude-code",
        "provider-codex",
      ];
      for (const name of ["provider-usage", ...ids]) {
        expect(await plugins.installOfficialPlugin(name), name).toMatchObject({
          status: name === "account-pool" ? "needs-configuration" : "running",
        });
      }
      for (const method of [
        "provider-usage.v1.listResources",
        "provider-usage.v1.getResource",
      ]) {
        const published = plugins.discoverRpc({ method });
        expect(published.map((item) => item.pluginId)).toEqual(ids);
        for (const item of published.slice(1)) {
          expect(item.inputSchema).toEqual(published[0].inputSchema);
          expect(item.outputSchema).toEqual(published[0].outputSchema);
        }
      }
      const result = await requireApi(
        plugins,
        "provider-codex",
      ).sdk.plugins.callRpc({
        pluginId: "bb--provider-usage",
        method: "getUsage",
        input: { force: false, machineIds: null, providerIds: [], maxAgeMs: 0 },
        outputSchema: z.object({
          machines: z.array(z.object({ id: z.string(), error: z.null() })),
        }),
      });
      expect(result.machines).toContainEqual({
        id: "source:account-pool",
        error: null,
      });
    } finally {
      await plugins.stop();
      await server.close();
    }
  });

  it("isolates incompatible usage sources without losing caller identity or stale readings", async () => {
    const server = await startTestServer();
    const plugins = server.pluginService;
    const dir = await mkdtemp(join(tmpdir(), "bb-usage-"));
    try {
      plugins.bindSdk({ baseUrl: server.baseUrl });
      expect(
        await plugins.installOfficialPlugin("provider-usage"),
      ).toMatchObject({ status: "running" });
      const list = "provider-usage.v1.listResources";
      const get = "provider-usage.v1.getResource";
      const usage = "bb--provider-usage";
      const calls: unknown[] = [];
      let incompatible = false;
      for (const id of ["quota", "partial"]) {
        await plugins.installPath(
          await writePlugin(dir, {
            name: "bb-plugin-" + id,
            serverSource: "export default function plugin() {}",
          }),
        );
        const api = requireApi(plugins, id);
        api.rpc.register(
          defineRpcContract({
            [list]: { input: z.object({}), output: z.json() },
          }),
          {
            [list]: (_, call) => {
              calls.push(call.experimental_caller);
              if (incompatible && id === "quota")
                return { label: id, resources: "wrong version" };
              return {
                label: id,
                resources: [
                  {
                    id: "main",
                    label: "Main",
                    providerId: "test",
                    scope: { kind: "shared" },
                  },
                ],
              };
            },
          },
          { experimental_discoverable: true },
        );
        if (id === "quota")
          api.rpc.register(
            defineRpcContract({
              [get]: {
                input: z.object({
                  resourceId: z.string(),
                  refresh: z.boolean(),
                }),
                output: z.json(),
              },
            }),
            {
              [get]: (_, call) => {
                calls.push(call.experimental_caller);
                if (incompatible) return { observedAt: null, usage: null };
                return {
                  observedAt: 1,
                  usage: {
                    status: "ok",
                    accountEmail: null,
                    planLabel: "Standard",
                    windows: [],
                  },
                };
              },
            },
            { experimental_discoverable: true },
          );
      }
      const read = () =>
        requireApi(plugins, "quota").sdk.plugins.callRpc({
          pluginId: usage,
          method: "getUsage",
          input: {
            force: true,
            machineIds: null,
            providerIds: ["test"],
            maxAgeMs: 0,
          },
          outputSchema: z.object({
            machines: z.array(
              z.object({
                id: z.string(),
                error: z.string().nullable(),
                providers: z.array(z.json()),
              }),
            ),
          }),
        });
      const first = await read();
      expect(first.machines.find((m) => m.id === "source:quota")).toMatchObject(
        { error: null, providers: [{ usage: { planLabel: "Standard" } }] },
      );
      expect(
        first.machines.find((m) => m.id === "source:partial"),
      ).toMatchObject({
        providers: [
          {
            usage: {
              status: "error",
              message: "Usage could not be refreshed.",
            },
          },
        ],
      });
      expect(calls).toEqual(Array(3).fill({ kind: "plugin", pluginId: usage }));
      incompatible = true;
      await plugins.setEnabled("partial", false);
      const second = await read();
      expect(second.machines.some((m) => m.id === "source:partial")).toBe(
        false,
      );
      expect(
        second.machines.find((m) => m.id === "source:quota"),
      ).toMatchObject({
        error: "Usage resources could not be listed.",
        providers: [
          {
            usage: { planLabel: "Standard" },
            refreshError: "Usage could not be refreshed.",
          },
        ],
      });
    } finally {
      await plugins.stop();
      await rm(dir, { recursive: true, force: true });
      await server.close();
    }
  });

  it("tells rpc handlers which plugin called them and treats every other caller as a client", async () => {
    const server = await startTestServer();
    setExperiments(server.db, { serverRoutes: true });
    setRequireSignIn(server.db, true);
    const workDir = await mkdtemp(join(tmpdir(), "bb-plugin-rpc-caller-"));
    try {
      server.pluginService.bindSdk({ baseUrl: server.baseUrl });
      for (const name of ["callee", "caller"]) {
        const rootDir = await writePlugin(workDir, {
          name: `bb-plugin-${name}`,
          serverSource: `export default function plugin() {}`,
        });
        expect((await server.pluginService.installPath(rootDir)).status).toBe(
          "running",
        );
      }
      const callerSchema = z.union([
        z.object({ kind: z.literal("plugin"), pluginId: z.string() }),
        z.object({ kind: z.literal("client") }),
      ]);
      const whoami = vi.fn(
        (
          _input: null,
          context: { experimental_caller: z.infer<typeof callerSchema> },
        ) => context.experimental_caller,
      );
      requireApi(server.pluginService, "callee").rpc.register(
        defineRpcContract({
          whoami: { input: z.null(), output: callerSchema },
        }),
        { whoami },
      );
      const callerSdk = requireApi(server.pluginService, "caller").sdk;
      const callWhoami = () =>
        callerSdk.plugins.callRpc({
          pluginId: "callee",
          method: "whoami",
          input: null,
          outputSchema: callerSchema,
        });

      await expect(callWhoami()).resolves.toEqual({
        kind: "plugin",
        pluginId: "caller",
      });

      const cli = await fetch(
        `${server.baseUrl}/api/v1/plugins/callee/rpc/whoami`,
        {
          method: "POST",
          headers: {
            authorization: server.localAuthorization,
            "content-type": "application/json",
          },
          body: "null",
        },
      );
      expect(await cli.json()).toEqual({
        ok: true,
        result: { kind: "client" },
      });

      const callsBeforeSpoof = whoami.mock.calls.length;
      const spoofed = await fetch(
        `${server.baseUrl}/api/v1/plugins/callee/rpc/whoami`,
        {
          method: "POST",
          headers: {
            authorization: server.localAuthorization,
            "content-type": "application/json",
            "x-bb-plugin-caller": "not-a-real-token",
          },
          body: "null",
        },
      );
      expect(spoofed.status).toBe(403);
      expect(whoami.mock.calls.length).toBe(callsBeforeSpoof);

      await server.pluginService.reload("caller");
      await expect(callWhoami()).rejects.toMatchObject({ status: 401 });
      await expect(
        requireApi(server.pluginService, "caller").sdk.plugins.callRpc({
          pluginId: "callee",
          method: "whoami",
          input: null,
          outputSchema: callerSchema,
        }),
      ).resolves.toEqual({ kind: "plugin", pluginId: "caller" });
      expect(whoami.mock.calls.length).toBe(callsBeforeSpoof + 1);
    } finally {
      await server.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await server.close();
    }
  });

  it("sends a plugin's retired environment pull request calls with its caller token, so they are not served stale viewer rows", async () => {
    const server = await startTestServer();
    const workDir = await mkdtemp(join(tmpdir(), "bb-plugin-retired-pr-"));
    try {
      server.pluginService.bindSdk({ baseUrl: server.baseUrl });
      const rootDir = await writePlugin(workDir, {
        name: "bb-plugin-caller",
        serverSource: `export default function plugin() {}`,
      });
      expect((await server.pluginService.installPath(rootDir)).status).toBe(
        "running",
      );
      const callerTokens: (string | null)[] = [];
      const realFetch = globalThis.fetch;
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (!url.includes("/api/v1/plugins/bb--github-pr-status/rpc/")) {
            return realFetch(input, init);
          }
          callerTokens.push(
            new Headers(init?.headers).get("x-bb-plugin-caller"),
          );
          return Response.json({
            ok: true,
            result: url.endsWith("/pullRequests")
              ? { env_1: { outcome: "absent" } }
              : { message: "Pull request marked ready" },
          });
        },
      );
      const environments: object = requireApi(server.pluginService, "caller")
        .sdk.environments;
      const call = (name: string) => {
        const member: unknown = Reflect.get(environments, name);
        if (typeof member !== "function") throw new Error(`${name} is missing`);
        return Reflect.apply(member, environments, [
          { environmentId: "env_1" },
        ]);
      };

      await expect(call("pullRequest")).resolves.toEqual({ outcome: "absent" });
      await expect(call("markPullRequestReady")).resolves.toMatchObject({
        action: "pull_request_ready",
      });
      expect(callerTokens).toHaveLength(2);
      expect(
        callerTokens.every((token) => token !== null && token !== ""),
      ).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      await server.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await server.close();
    }
  });

  it('holds environments a plugin creates with hold "plugin" for that plugin, whatever plugin id it passes', async () => {
    const server = await startTestServer();
    const workDir = await mkdtemp(join(tmpdir(), "bb-plugin-hold-"));
    try {
      server.pluginService.bindSdk({ baseUrl: server.baseUrl });
      const rootDir = await writePlugin(workDir, {
        name: "bb-plugin-holder",
        serverSource: `export default function plugin() {}`,
      });
      expect((await server.pluginService.installPath(rootDir)).status).toBe(
        "running",
      );
      const heldBy: string[] = [];
      const realFetch = globalThis.fetch;
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          if (
            !String(input).endsWith("/api/v1/environments") ||
            init?.method !== "POST"
          )
            return realFetch(input, init);
          heldBy.push(
            z
              .object({ heldBy: z.string() })
              .parse(JSON.parse(String(init.body))).heldBy,
          );
          return Response.json({ message: "refused" }, { status: 409 });
        },
      );
      const { sdk } = requireApi(server.pluginService, "holder");
      await expect(
        sdk.environments.experimental_create({
          projectId: PERSONAL_PROJECT_ID,
          hold: "plugin",
          // @ts-expect-error a plugin cannot name another plugin as the holder
          pluginId: "other",
        }),
      ).rejects.toThrow();
      await expect(
        sdk.environments.experimental_create({
          projectId: PERSONAL_PROJECT_ID,
          hold: "plugin",
        }),
      ).rejects.toThrow();
      expect(heldBy).toEqual(["plugin:holder", "plugin:holder"]);
    } finally {
      vi.unstubAllGlobals();
      await server.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await server.close();
    }
  });

  it("keeps hidden plugin threads attributed and directly operable by id", async () => {
    const server = await startTestServer();
    const workDir = await mkdtemp(join(tmpdir(), "bb-plugin-sdk-live-"));
    try {
      const { host } = seedHostSession(server.deps);
      seedPrimaryHost(server.deps, host.id);
      const { project } = seedProjectWithSource(server.deps, {
        hostId: host.id,
        path: "/tmp/plugin-sdk-live-source",
      });
      const environment = seedEnvironment(server.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/plugin-sdk-live-source",
      });

      installDefaultEnvironmentProviders();
      server.pluginService.bindSdk({ baseUrl: server.baseUrl });
      const rootDir = await writePlugin(workDir, {
        name: "bb-plugin-spawner",
        serverSource: `export default function plugin() {}`,
      });
      const entry = await server.pluginService.installPath(rootDir);
      expect(entry.status).toBe("running");
      const api = requireApi(server.pluginService, "spawner");

      const projects = await api.sdk.projects.list();
      expect(projects.map((p) => p.id)).toContain(project.id);
      expect(projects.map((p) => p.id)).not.toContain(PERSONAL_PROJECT_ID);
      const projectsWithoutPersonal = await api.sdk.projects.list({
        includePersonal: false,
      });
      expect(projectsWithoutPersonal.map((p) => p.id)).toEqual([project.id]);

      const projectsWithPersonal = await api.sdk.projects.list({
        includePersonal: true,
      });
      expect(projectsWithPersonal.map((p) => p.id)).toEqual([
        PERSONAL_PROJECT_ID,
        project.id,
      ]);
      expect(
        await api.sdk.projects.get({ projectId: PERSONAL_PROJECT_ID }),
      ).toEqual(projectsWithPersonal[0]);
      const projectsWithThreadsAndPersonal = await api.sdk.projects.list({
        include: "threads",
        includePersonal: true,
      });
      expect(projectsWithThreadsAndPersonal.map((p) => p.id)).toEqual([
        PERSONAL_PROJECT_ID,
        project.id,
      ]);
      expect(projectsWithThreadsAndPersonal).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: PERSONAL_PROJECT_ID, threads: [] }),
          expect.objectContaining({ id: project.id, threads: [] }),
        ]),
      );

      const launchMarker = "plugin-metadata-private-marker";
      const thread = await api.sdk.threads.spawn({
        projectId: project.id,
        prompt: "spawned from a plugin",
        environment: {
          type: "host",
          hostId: host.id,
          workspace: { type: "unmanaged", path: "/tmp/plugin-sdk-live-source" },
        },
        origin: "sdk",
        originPluginId: "forged-plugin",
        pluginMetadata: {
          marker: launchMarker,
          nested: { attempt: 1 },
        },
        visibility: "hidden",
      });
      expect(thread.originPluginId).toBe("spawner");
      expect(thread.visibility).toBe("hidden");
      expect(thread).not.toHaveProperty("pluginMetadata");
      expect(getThread(server.db, thread.id)).toMatchObject({
        originPluginId: "spawner",
        visibility: "hidden",
      });
      await expect(
        api.sdk.threads.getPluginMetadata({ threadId: thread.id }),
      ).resolves.toEqual({ marker: launchMarker, nested: { attempt: 1 } });
      const pluginThread = await api.sdk.threads.get({ threadId: thread.id });
      expect(pluginThread).toMatchObject({
        id: thread.id,
        visibility: "hidden",
      });
      expect(JSON.stringify(pluginThread)).not.toContain(launchMarker);
      await expect(
        api.sdk.threads.wait({
          threadId: thread.id,
          status: "starting",
          timeoutMs: 100,
        }),
      ).resolves.toMatchObject({ matched: true, threadId: thread.id });
      await expect(
        api.sdk.threads.list({ limit: 10, projectId: project.id }),
      ).resolves.not.toContainEqual(expect.objectContaining({ id: thread.id }));
      const allThreads = await api.sdk.threads.list({
        projectId: project.id,
        includeHidden: true,
        limit: 10,
      });
      expect(allThreads).toContainEqual(
        expect.objectContaining({ id: thread.id }),
      );
      expect(JSON.stringify(allThreads)).not.toContain(launchMarker);

      const operable = createThread(server.db, server.deps.hub, {
        createdByUserId: getOwnerUserId(server.db),
        environmentId: environment.id,
        originPluginId: "spawner",
        pluginMetadata: {
          pluginId: "spawner",
          metadata: { marker: "source-plugin-metadata" },
        },
        projectId: project.id,
        providerId: "codex",
        status: "idle",
        visibility: "hidden",
      });
      seedThreadRuntimeState(server.deps, {
        environmentId: environment.id,
        inputText: "Initial turn",
        providerThreadId: "provider-hidden-plugin-thread",
        threadId: operable.id,
      });
      const forkMarker = "plugin-fork-context-private-marker";
      const fork = await api.sdk.threads.fork({
        sourceThreadId: operable.id,
        origin: "sdk",
        originPluginId: "forged-plugin",
        pluginMetadata: { marker: forkMarker, nested: { attempt: 2 } },
      });
      expect(fork).toMatchObject({
        originKind: "fork",
        originPluginId: "spawner",
        sourceThreadId: operable.id,
      });
      expect(fork).not.toHaveProperty("pluginMetadata");
      await expect(
        api.sdk.threads.getPluginMetadata({ threadId: fork.id }),
      ).resolves.toEqual({ marker: forkMarker, nested: { attempt: 2 } });
      const forkWithoutContext = await api.sdk.threads.fork({
        sourceThreadId: operable.id,
      });
      await expect(
        api.sdk.threads.getPluginMetadata({ threadId: forkWithoutContext.id }),
      ).resolves.toEqual({});
      await expect(
        api.sdk.threads.wait({
          threadId: operable.id,
          status: "idle",
          timeoutMs: 100,
        }),
      ).resolves.toMatchObject({ matched: true });
      await expect(
        api.sdk.threads.send({
          threadId: operable.id,
          mode: "auto",
          input: [{ type: "text", text: "Continue", mentions: [] }],
        }),
      ).resolves.toEqual({
        ok: true,
        delivery: "sent",
        messageSequence: expect.any(Number),
      });
      const stopPromise = api.sdk.threads.stop({ threadId: operable.id });
      const stop = await waitForQueuedCommand(
        server,
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === operable.id,
      );
      await reportQueuedCommandSuccess(server, stop, {
        providerCheckpointId: null,
      });
      await expect(stopPromise).resolves.toEqual({
        ok: true,
        progress: "complete",
        status: "idle",
      });
    } finally {
      await server.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await server.close();
    }
  });
});
