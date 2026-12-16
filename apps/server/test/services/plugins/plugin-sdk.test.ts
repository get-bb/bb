import { createDeferredPromise } from "@bb/test-helpers";
import { createHash } from "node:crypto";
import {
  stat,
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
  setPluginSettingsValues,
  setExperiments,
  setRequireSignIn,
  type DbConnection,
  getOwnerUserId,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import {
  PERSONAL_PROJECT_ID,
  PLUGIN_SDK_MAJOR,
  PLUGIN_SDK_VERSION,
  type JsonValue,
} from "@bb/domain";
import {
  appCatalogSchema,
  appUpdateSchema,
} from "@bb/domain/plugin-app-services";
import type { Logger } from "@bb/logger";
import {
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import {
  describeServices,
  type Service,
  type Provider,
  type ServiceClient,
} from "@get-bb/plugin";
import { HostDirectory } from "@get-bb/plugin/locations";
import {
  ServerUrls,
  definePlugin as serverPlugin,
} from "@get-bb/plugin/server";
import {
  EnvironmentChanges,
  HostChanges,
  ProjectChanges,
  ServerConnection,
  SystemChanges,
  ThreadChanges,
} from "@get-bb/plugin/changes";
import {
  StorageFiles,
  Storage,
  type PluginSqlite,
} from "@get-bb/plugin/storage";
import { Skills, SkillRegistry } from "@get-bb/plugin/skills";
import { Providers } from "@get-bb/plugin/providers";
import {
  Environments,
  Files,
  FileBrowser,
  FileEdits,
} from "@get-bb/plugin/workspace";
import * as v from "valibot";
import { Agents } from "@get-bb/plugin/agents";
import { Background } from "@get-bb/plugin/background";
import * as commands from "../../../src/services/plugins/plugin-commands-skill.js";
import { PluginLifecycle } from "@get-bb/plugin/lifecycle";
import { Cli } from "@get-bb/plugin/cli";
import { AiServices } from "@get-bb/plugin/ai-services";
import { createNodeBbSdk } from "@bb/sdk";
import { Gate } from "../../fixtures/dispatch-contract.js";
import { storageKv } from "../../../src/services/plugins/builtin-service-sources.js";
import { createAiServiceRegistry } from "../../../src/services/ai/ai-service-registry.js";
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
      aiServices: createAiServiceRegistry(),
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

  describe("installed service contracts", () => {
    const tasks = {
      id: "tasks",
      runtime: "server",
      version: "2.0.0",
      members: { read: { kind: "method", schema: {} } },
    };
    const provides = { format: 1, provides: [tasks], inject: [], optional: [] };
    const consumes = {
      format: 1,
      provides: [],
      inject: [{ contract: tasks, range: "^2" }],
      optional: [],
    };
    async function artifact(id: string, manifest: unknown, source: string) {
      const dir = join(workDir, "bb-plugin-" + id);
      const dist = join(dir, "dist");
      await mkdir(dist, { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "bb-plugin-" + id,
          version: "7.1.0",
          type: "module",
          bb: {
            name: id,
            description: "Service fixture",
            branding: { icon: "Zap" },
            server: "./dist/server.js",
          },
        }),
      );
      await writeFile(
        join(dist, "server.meta.json"),
        JSON.stringify({
          sdkMajor: PLUGIN_SDK_MAJOR,
          sdkVersion: PLUGIN_SDK_VERSION,
          artifactFormatVersion: 1,
          pluginId: id,
          pluginVersion: "7.1.0",
          builtWith: {
            bbVersion: "0.9.0",
            pluginSdkVersion: PLUGIN_SDK_VERSION,
          },
          serviceManifest: manifest,
        }),
      );
      await writeFile(
        join(dist, "server.js"),
        `export const services=${JSON.stringify(manifest)};
        const state=globalThis.__serviceGraph;
        state.loaded.push("${id}");
        export async function apply(ctx){ ${source} }
      `,
      );
      return dir;
    }
    const provider = (version: string) =>
      artifact(
        "acme",
        provides,
        `
      ctx.provide("tasks",{read:({pluginId})=>pluginId+":${version}"});
      ctx.effect(()=>()=>{state.stops.push("provider")});
    `,
      );
    const consumer = () =>
      artifact(
        "reader",
        consumes,
        `
      const tasks=ctx.get("tasks");
      if(state.fail) throw Error("reader refused update");
      ctx.effect(()=>{
        state.read=tasks.read;
        return ()=>{state.stops.push("reader")};
      });
    `,
      );
    afterEach(() => {
      vi.unstubAllGlobals();
    });
    it("publishes a V1 owner and its read service as one generation without handing consumers V1", async () => {
      const state = {
        loaded: [] as string[],
        stops: [] as string[],
        read: () => "",
        fail: false,
      };
      vi.stubGlobal("__serviceGraph", state);
      const owner = async (version: string, extra = "") => {
        const dir = await artifact("owner", provides, "");
        const dist = join(dir, "dist");
        const file = join(dist, "server.meta.json");
        await writeFile(
          file,
          JSON.stringify({
            ...JSON.parse(await readFile(file, "utf8")),
            v1Owner: true,
          }),
        );
        await writeFile(
          join(dist, "server.js"),
          `
          const state=globalThis.__serviceGraph;
          import {defineRpcContract} from "@get-bb/plugin-sdk";
          export default async function owner(bb){
            const version=${JSON.stringify(version)};
            state.loaded.push(version);
            bb.onDispose(()=>{state.stops.push(version)});
            const schema={"~standard":{version:1,vendor:"fixture",validate(value){return {value}}}};
            bb.rpc.register(defineRpcContract({snapshot:{input:schema,output:schema}}),{snapshot:()=>version});
            ${extra}
            return {services:${JSON.stringify(provides)},apply(scope){
              if ("legacy" in scope || "rpc" in scope) throw Error("unexpected grants");
              scope.provide("tasks",{read:({pluginId})=>pluginId+":"+version});
            }};
          }`,
        );
        return dir;
      };
      async function snapshot() {
        const handler = service.getRpcHandler("owner", "snapshot");
        if (handler.outcome !== "found") throw Error("missing V1 handler");
        return service.invokeRpcHandler(
          handler.owner,
          "snapshot",
          handler.value,
          null,
          { kind: "plugin", pluginId: "existing" },
          { id: getOwnerUserId(db) },
          null,
        );
      }
      await service.installPath(await consumer());
      expect((await service.installPath(await owner("first"))).status).toBe(
        "running",
      );
      const first = state.read;
      expect(first()).toBe("reader:first");
      expect(await snapshot()).toEqual({ ok: true, result: "first" });
      await owner("failed");
      state.fail = true;
      expect(await service.reload("owner")).toMatchObject({
        ok: false,
        error: expect.stringContaining("reader refused update"),
      });
      expect(state.stops).toEqual(["failed"]);
      expect(first()).toBe("reader:first");
      expect(await snapshot()).toEqual({ ok: true, result: "first" });
      state.fail = false;
      await owner(
        "exclusive",
        'bb.background.service("job",{async start(){state.loaded.push("started")}});',
      );
      expect(await service.reload("owner")).toMatchObject({
        ok: false,
        error: expect.stringContaining("exclusive host registrations"),
      });
      expect(state.loaded).not.toContain("started");
      expect(first()).toBe("reader:first");
      expect(await snapshot()).toEqual({ ok: true, result: "first" });
      await owner("second");
      expect((await service.reload("owner")).ok).toBe(true);
      expect(first).toThrow();
      expect(state.read()).toBe("reader:second");
      expect(await snapshot()).toEqual({ ok: true, result: "second" });
      const next = state.read;
      await service.setSafeMode(true);
      expect(next).toThrow();
      expect(service.getRpcHandler("owner", "snapshot").outcome).not.toBe(
        "found",
      );
      await service.setSafeMode(false);
      expect(state.read()).toBe("reader:second");
      expect(await snapshot()).toEqual({ ok: true, result: "second" });
    });
    it("refuses undeclared V1 factories and rejects widened owner grants before loading", async () => {
      const state = { loaded: [] as string[] };
      vi.stubGlobal("__serviceGraph", state);
      const plain = await artifact("plain", provides, "");
      await writeFile(
        join(plain, "dist", "server.js"),
        'export default bb=>{globalThis.__serviceGraph.loaded.push("legacy")}',
      );
      expect((await service.installPath(plain)).status).toBe("error");
      for (const [id, manifest] of [
        ["reader-owner", consumes],
        [
          "config-owner",
          {
            ...provides,
            settings: { mode: { type: "string", label: "Mode" } },
          },
        ],
        [
          "local-owner",
          {
            ...provides,
            provides: [
              { ...tasks, members: { get: { kind: "local", schema: {} } } },
            ],
          },
        ],
      ] as const) {
        const dir = await artifact(id, manifest, "");
        const file = join(dir, "dist", "server.meta.json");
        await writeFile(
          file,
          JSON.stringify({
            ...JSON.parse(await readFile(file, "utf8")),
            v1Owner: true,
          }),
        );
        expect(await service.installPath(dir)).toMatchObject({
          status: "error",
          statusDetail: expect.stringContaining("V1 owner"),
        });
      }
      expect(state.loaded).toEqual([]);
    });
    it("publishes a renamed contract owner only after the reader accepts and withdraws both on disable", async () => {
      const state = {
        loaded: [] as string[],
        stops: [] as string[],
        fail: false,
        read: () => "",
      };
      vi.stubGlobal("__serviceGraph", state);
      expect(await service.installPath(await consumer())).toMatchObject({
        status: "degraded",
        statusDetail: expect.stringContaining("Missing service: tasks"),
      });
      expect(state.loaded).toEqual([]);
      expect(await service.installPath(await provider("v1"))).toMatchObject({
        status: "running",
      });
      expect(state.loaded).toEqual(["acme", "reader"]);
      expect(
        service.list().find((row) => row.id === "reader")?.context,
      ).toEqual({
        state: "active",
        provides: [],
        requires: ["tasks"],
        missing: [],
      });
      const original = state.read;
      expect(original()).toBe("reader:v1");
      state.fail = true;
      await provider("v2");
      expect(await service.reload("acme")).toMatchObject({ ok: false });
      expect(state.stops).toEqual([]);
      expect(state.read()).toBe("reader:v1");
      state.fail = false;
      expect(await service.reload("acme")).toMatchObject({ ok: true });
      expect(original).toThrow();
      expect(state.read()).toBe("reader:v2");
      expect(state.stops).toEqual(["reader", "provider"]);
      await service.setEnabled("acme", false);
      expect(state.read).toThrow();
      expect(service.getApi("reader")).toBeUndefined();
      expect(
        service.list().find((row) => row.id === "reader")?.context?.missing,
      ).toEqual(["tasks"]);
      await service.setEnabled("acme", true);
      expect(state.read()).toBe("reader:v2");
      await service.setSafeMode(true);
      expect(state.read).toThrow();
      expect(service.getApi("acme")).toBeUndefined();
      await service.setSafeMode(false);
      expect(state.read()).toBe("reader:v2");
    });
    async function restart() {
      const next = createPluginService({
        aiServices: createAiServiceRegistry(),
        telemetry: createNoopTelemetryService(),
        bundledPlugins: [],
        db,
        pluginHostArtifacts,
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
      });
      await next.start();
      return next;
    }
    it("keeps competing offers cold on restart and isolates an unrelated failure", async () => {
      const state = {
        loaded: [] as string[],
        stops: [] as string[],
        fail: false,
        read: () => "",
      };
      vi.stubGlobal("__serviceGraph", state);
      await service.installPath(await consumer());
      await service.installPath(await provider("v1"));
      await service.installPath(
        await artifact("alternative", provides, "throw Error('standby ran')"),
      );
      expect(state.loaded).not.toContain("alternative");
      const idle = { ...provides, provides: [] };
      await service.installPath(
        await artifact("bad", idle, "throw Error('broken')"),
      );
      await service.installPath(
        await artifact(
          "good",
          idle,
          "ctx.effect(()=>{state.loaded.push('good effect')})",
        ),
      );
      await service.stop();
      state.loaded.length = 0;
      service = await restart();
      const status = (id: string) =>
        service.list().find((row) => row.id === id);
      expect(status("reader")).toMatchObject({
        status: "degraded",
        statusDetail: expect.stringContaining("Choose a provider for tasks"),
      });
      expect(status("bad")?.status).toBe("error");
      expect(status("good")?.status).toBe("running");
      expect(state.loaded).toEqual(["good effect"]);
      expect(service.getApi("acme")).toBeUndefined();
      await service.setSafeMode(true);
      expect(state.loaded).toEqual(["good effect"]);
      await service.setSafeMode(false);
      expect(status("reader")?.statusDetail).toContain(
        "Choose a provider for tasks",
      );
      expect(state.loaded).toEqual(["good effect", "good effect"]);
    });
    it("keeps the background registrar reserved and private to declared server entries", async () => {
      const state = { loaded: [] as string[] };
      vi.stubGlobal("__serviceGraph", state);
      const spoof = await service.installPath(
        await artifact(
          "spoof",
          describeServices({ provides: [Background] }),
          "",
        ),
      );
      expect(spoof.status).toBe("error");
      expect(state.loaded).toEqual([]);
      const undeclared = await service.installPath(
        await artifact(
          "cli-reader",
          describeServices({ inject: [Cli] }),
          'ctx.get("background").service("borrowed",()=>{})',
        ),
      );
      expect(undeclared.statusDetail).toContain(
        "Undeclared service: background",
      );
      expect(undeclared.services).toEqual([]);
    });

    it("delivers plugin/install only to the fresh service generation, in order after commit", async () => {
      const state = { loaded: [] as string[], trace: [] as string[] };
      vi.stubGlobal("__serviceGraph", state);
      const manifest = describeServices({ inject: [PluginLifecycle, Storage] });
      const entry = (id: string, extra = "") =>
        artifact(
          id,
          manifest,
          `
       const db=ctx.get("storage").sqlite([]);
       const record=label=>state.trace.push(ctx.pluginId+":"+label);
       const listen=fn=>ctx.on("plugin","install",fn);
       let release;
       listen(async event=>{
        if(event.pluginId!==ctx.pluginId)throw Error("Install of another plugin");
        db.prepare("CREATE TABLE IF NOT EXISTS first_run (label TEXT)").run();
        await Promise.resolve();
        record("first");
        release();
       });
       release=listen(()=>record("detached"));
       listen(()=>{throw Error("isolated install error")});
       listen(()=>record("last"));
       ctx.effect(()=>{record("published")});
       ${extra}
      `,
        );
      const installed = async (id: string) => {
        const row = await service.installPath(await entry(id));
        expect(row.status, row.statusDetail ?? id).toBe("running");
      };
      await installed("alpha");
      expect(state.trace).toEqual([
        "alpha:published",
        "alpha:first",
        "alpha:last",
      ]);
      state.trace.length = 0;
      await installed("beta");
      expect(state.trace).toEqual([
        "beta:published",
        "beta:first",
        "beta:last",
      ]);
      state.trace.length = 0;
      await installed("alpha");
      expect(await service.reload("alpha")).toMatchObject({ ok: true });
      await service.setEnabled("alpha", false);
      await service.setEnabled("alpha", true);
      await service.stop();
      service = await restart();
      expect(
        state.trace.filter((item) => !item.endsWith(":published")),
      ).toEqual([]);
      await service.remove("alpha");
      state.trace.length = 0;
      await installed("alpha");
      expect(state.trace).toEqual([
        "alpha:published",
        "alpha:first",
        "alpha:last",
      ]);
      state.trace.length = 0;
      const rejected = await service.installPath(
        await entry("rejected", 'throw Error("no install")'),
      );
      expect(rejected.status).not.toBe("running");
      const denied = await service.installPath(
        await artifact(
          "denied",
          describeServices({}),
          'ctx.on("plugin","install",()=>{})',
        ),
      );
      expect(denied.statusDetail).toContain("Undeclared");
      const spoof = await service.installPath(
        await artifact(
          "spoof",
          describeServices({ provides: [PluginLifecycle] }),
          'ctx.provide("plugin",{})',
        ),
      );
      expect(spoof.statusDetail).toContain("Reserved core service");
      expect(state.trace).toEqual([]);
    });

    it("does not replay a fresh install when a missing provider later becomes available", async () => {
      const state = {
        loaded: [] as string[],
        trace: [] as string[],
        stops: [] as string[],
      };
      vi.stubGlobal("__serviceGraph", state);
      const request = describeServices({ inject: [PluginLifecycle] });
      const reader = await artifact(
        "waiting",
        { ...consumes, inject: [...consumes.inject, ...request.inject] },
        `
        ctx.on("plugin","install",()=>state.trace.push("unexpected install"));
        ctx.effect(()=>{state.trace.push("active")});
      `,
      );
      expect((await service.installPath(reader)).status).toBe("degraded");
      expect(state.loaded).toEqual([]);
      expect((await service.installPath(await provider("v1"))).status).toBe(
        "running",
      );
      expect(state.trace).toEqual(["active"]);
    });

    it("never forwards a first install to a replacement loaded during CLI sync", async () => {
      const state = { loaded: [] as string[], trace: [] as string[] };
      vi.stubGlobal("__serviceGraph", state);
      const entry = (label: string) =>
        artifact(
          "delayed",
          describeServices({ inject: [PluginLifecycle] }),
          `
       ctx.effect(()=>{state.trace.push("active:${label}")});
       ctx.on("plugin","install",()=>state.trace.push("install:${label}"));
      `,
        );
      const path = await entry("first");
      let resume!: () => void;
      const wait = new Promise<void>((resolve) => {
        resume = resolve;
      });
      const paused = vi
        .spyOn(commands, "syncPluginCommandsSkill")
        .mockImplementationOnce(() => wait);
      const installing = service.installPath(path);
      try {
        await vi.waitFor(() => expect(paused).toHaveBeenCalled(), {
          timeout: 5000,
        });
        expect(state.trace).toEqual(["active:first"]);
        await entry("second");
        expect(await service.reload("delayed")).toMatchObject({ ok: true });
      } finally {
        resume();
      }
      expect((await installing).status).toBe("running");
      expect(state.trace).toEqual(["active:first", "active:second"]);
    });

    it("stages CLI contributions on the installed caller and keeps the old command through rejected reloads", async () => {
      const state = {
        loaded: [] as string[],
        saved: new Map<string, () => void>(),
      };
      vi.stubGlobal("__serviceGraph", state);
      const registration = describeServices({ inject: [Cli] });
      const entry = (id: string, version: string, extra = "") =>
        artifact(
          id,
          registration,
          `
        const cli=ctx.get("cli");
        function register(){
          cli.register({name:ctx.pluginId,summary:"Installed command",commands:[{name:"read",summary:"show the value",usage:"read"}],run(argv,call){
            return {exitCode:0,stdout:[ctx.pluginId,"${version}",argv[0],call.projectId,call.signal.aborted].join(":")};
          }});
        }
        register();
        ${extra}
        ctx.effect(()=>{state.saved.set(ctx.pluginId,register)});
      `,
        );
      for (const id of ["first", "second"]) {
        const installed = await service.installPath(await entry(id, "one"));
        expect(installed.status, installed.statusDetail ?? id).toBe("running");
      }
      const read = (id: string) =>
        service.runCliCommand(id, ["read"], { projectId: "project" });
      expect(await read("first")).toMatchObject({
        exitCode: 0,
        stdout: "first:one:read:project:false",
      });
      const old = state.saved.get("first")!;
      expect(old).toThrow("during activation");
      await entry("first", "two", "register();");
      expect(await service.reload("first")).toMatchObject({ ok: false });
      expect(await read("first")).toMatchObject({
        stdout: "first:one:read:project:false",
      });
      await entry("first", "two");
      expect(await service.reload("first")).toMatchObject({ ok: true });
      expect(old).toThrow();
      expect(await read("first")).toMatchObject({
        stdout: "first:two:read:project:false",
      });
      await service.setEnabled("first", false);
      expect((await read("first")).exitCode).not.toBe(0);
      expect(await read("second")).toMatchObject({
        stdout: "second:one:read:project:false",
      });
      expect(
        service
          .listCliContributions()
          .filter((row) => row.pluginId === "first"),
      ).toEqual([]);
      const missing = await service.installPath(
        await artifact(
          "missing",
          { ...consumes, inject: [] },
          'ctx.get("cli")',
        ),
      );
      expect(missing.statusDetail).toContain("Undeclared");
    });

    it("binds tool calls and per-session selections to one installed service generation", async () => {
      const state = {
        loaded: [] as string[],
        trace: [] as string[],
        late: () => {},
        mode: "ready",
        off: () => {},
        release: () => {},
      };
      vi.stubGlobal("__serviceGraph", state);
      const manifest = describeServices({ inject: [Agents] });
      const selector = `
       const schema=()=>({type:"object",properties:{id:{type:"number"}}});
       const tool={name:"service_lookup",description:"Service lookup",input:{
         "~standard":{version:1,vendor:"fixture",jsonSchema:{input:schema,output:schema},validate:async value=>typeof value.id==="number"?{value:value.id}:{issues:[{message:"Expected id"}]}}
       },execute(value,call){state.trace.push(value+":"+call.callId);return "accepted"}};
       const agents=ctx.get("agents");
       agents.tool(tool);
       state.late=()=>agents.tool({...tool,name:"too_late"});
       state.off=ctx.on("agents","configure",async input=>{
         state.trace.push(Object.keys(input).sort().join(","));
         if(state.mode==="held")await new Promise(resolve=>{state.release=resolve});
         if(state.mode==="bad")return {tools:["not_mine"],skills:[]};
         if(state.mode==="invalid")return {tools:["service_lookup"],skills:[],extra:1};
         if(state.mode==="schema")return {tools:[{name:"service_lookup",parameters:{type:"number"}}],skills:[]};
         if(state.mode==="skill")return {tools:["service_lookup"],skills:["elsewhere"]};
         if(input.origin.pluginId==="service-tools")return {tools:[],skills:[]};
         return {tools:["service_lookup"],skills:["test-skill"],instructions:"Select "+input.thread.id};
       });
      `;
      const install = async (id: string, body: string) =>
        service.installPath(await artifact(id, manifest, body));
      const row = await install("service-tools", selector);
      expect(row.status, row.statusDetail ?? "tools").toBe("running");
      const resolve = (pluginId: string | null = null) =>
        service.resolveAgentConfiguration({
          context: {
            ...agentConfigurationContext("testing"),
            origin: { kind: null, pluginId },
          },
          skillIdsByPlugin: new Map([[row.id, ["test-skill"]]]),
        });
      const selected = await resolve();
      expect(selected.tools.map(({ tool }) => tool.name)).toEqual([
        "service_lookup",
      ]);
      expect(selected.dynamicInstructions).toEqual([
        { pluginId: row.id, text: "Select testing" },
      ]);
      expect(selected.selectedSkillIdsByPlugin.get(row.id)).toEqual(
        new Set(["test-skill"]),
      );
      expect(state.trace).toEqual(["origin,project,thread"]);
      expect((await resolve(row.id)).tools).toEqual([]);
      expect(state.late).toThrow(/activation/);
      const found = service.findAgentTool("service_lookup");
      if (!found) throw Error("Missing service tool");
      expect(found.record.inputSchema).toMatchObject({
        properties: { id: { type: "number" } },
      });
      const invoke = (input: unknown, signal = new AbortController().signal) =>
        service.invokeAgentTool({
          ...found,
          input,
          ctx: {
            threadId: "testing",
            projectId: "project",
            callId: "call",
            signal,
          },
        });
      expect((await invoke({})).success).toBe(false);
      expect((await invoke({ id: 2 }, AbortSignal.abort())).success).toBe(
        false,
      );
      expect((await invoke({ id: 3 })).success).toBe(true);
      expect(state.trace.slice(2)).toEqual(["3:call"]);
      for (const mode of ["bad", "invalid", "schema", "skill"]) {
        state.mode = mode;
        const denied = await resolve();
        expect(denied.tools).toEqual([]);
        expect(denied.dynamicInstructions).toEqual([]);
        expect(denied.selectedSkillIdsByPlugin.get(row.id)).toEqual(new Set());
      }
      state.mode = "ready";
      await artifact(
        row.id,
        manifest,
        'ctx.get("agents").tool({name:"bad",input:{},execute(){}})',
      );
      expect((await service.reload(row.id)).ok).toBe(false);
      expect((await invoke({ id: 4 })).success).toBe(true);
      state.mode = "held";
      const previous = state.release;
      const held = resolve();
      await vi.waitFor(() => expect(state.release).not.toBe(previous));
      state.off();
      state.release();
      expect((await held).tools).toEqual([]);
      await service.setEnabled(row.id, false);
      expect((await invoke({ id: 5 })).success).toBe(false);
      expect((await resolve()).tools).toEqual([]);
      expect(service.findAgentTool("service_lookup")).toBeUndefined();
    });

    it("isolates slow or duplicate selectors without losing another plugin's tools", async () => {
      const state = {
        loaded: [] as string[],
        input: v.strictObject({ text: v.optional(v.string(), "brief") }),
        release: () => {},
        single: () => {},
      };
      vi.stubGlobal("__serviceGraph", state);
      const manifest = describeServices({ inject: [Agents] });
      async function install(id: string, body: string) {
        const dir = await artifact(
          id,
          manifest,
          `
          ctx.get("agents").tool({name:"lookup_${id}",description:"Lookup",alwaysListed:true,
            input:state.input,execute:input=>input.text});
          ${body}
        `,
        );
        const row = await service.installPath(dir);
        expect(row.status, row.statusDetail ?? id).toBe("running");
      }
      await install("first", "");
      await install(
        "second",
        `
        const delayed=()=>new Promise(resolve=>{state.release=()=>resolve({tools:["lookup_second"],skills:[]})});
        ctx.on("agents","configure",delayed);
        state.single=ctx.on("agents","configure",delayed);
      `,
      );
      const selection = () =>
        service.resolveAgentConfiguration({
          context: agentConfigurationContext("read"),
          skillIdsByPlugin: new Map(),
        });
      const expected = [
        {
          pluginId: "first",
          tool: {
            name: "lookup_first",
            alwaysListed: true,
            inputSchema: { properties: { text: { type: "string" } } },
          },
        },
      ];
      expect((await selection()).tools).toMatchObject(expected);
      const tool = service.findAgentTool("lookup_first");
      if (!tool) throw Error("Missing first tool");
      expect(
        await service.invokeAgentTool({
          ...tool,
          input: {},
          ctx: {
            threadId: "read",
            projectId: "project",
            callId: "call",
            signal: new AbortController().signal,
          },
        }),
      ).toEqual({
        success: true,
        contentItems: [{ type: "inputText", text: "brief" }],
      });
      state.single();
      const expiry = new AbortController();
      const timeout = vi
        .spyOn(AbortSignal, "timeout")
        .mockReturnValueOnce(expiry.signal);
      try {
        const initial = state.release;
        const pending = selection();
        await vi.waitFor(() => expect(state.release).not.toBe(initial));
        expect(timeout).toHaveBeenCalledWith(5000);
        expiry.abort();
        expect((await pending).tools).toMatchObject(expected);
      } finally {
        timeout.mockRestore();
        state.release();
      }
      const missing = await service.installPath(
        await artifact(
          "undeclared",
          describeServices({}),
          'ctx.on("agents","configure",()=>({tools:[],skills:[]}))',
        ),
      );
      expect(missing.statusDetail).toContain("Undeclared");
    });

    it("separates workspace skills from registry access and validates local calls before I/O", async () => {
      const state: {
        loaded: string[];
        denied?: string;
        draft?: string;
        registry?: ServiceClient<typeof SkillRegistry>;
        skills?: ServiceClient<typeof Skills>;
      } = { loaded: [] };
      vi.stubGlobal("__serviceGraph", state);
      service.bindSdk({ baseUrl: "http://127.0.0.1:9" });
      const reader = await service.installPath(
        await artifact(
          "notes",
          describeServices({ inject: [Skills] }),
          `
        try{ctx.get("skills/registry")}catch(error){state.denied=error.message}
        const skills=ctx.get("skills");
        try{await skills.list("project",{environmentId:null})}catch(error){state.draft=error.message}
        ctx.effect(()=>{state.skills=skills});
      `,
        ),
      );
      expect(reader.status, reader.statusDetail ?? "notes").toBe("running");
      expect(state.denied).toBeTruthy();
      expect(state.draft).toContain("active plugin");
      const row = await service.installPath(
        await artifact(
          "catalog",
          describeServices({ inject: [SkillRegistry] }),
          `
        const registry=ctx.get("skills/registry");
        ctx.effect(()=>{state.registry=registry});
      `,
        ),
      );
      expect(row.status, row.statusDetail ?? "catalog").toBe("running");
      const { registry, skills } = state;
      if (!registry || !skills) throw Error("Expected two active bindings");
      const api = requireApi(service, "notes").sdk.skills;
      const catalog = requireApi(service, "catalog").sdk.skills.registry;
      const source = "sample/repo",
        skillId = "notes",
        id = "sample/repo/notes";
      const data = {
        id,
        source,
        skillId,
        name: "Notes",
        installs: 1,
        stars: null,
        installUrl: null,
        url: "https://example.invalid/notes",
        topic: null,
        summary: null,
      };
      const page = {
        skills: [data],
        ranking: "all-time" as const,
        pagination: { page: 0, perPage: 12, total: 1, hasMore: false },
      };
      const detail = {
        id,
        source,
        skillId,
        hash: null,
        files: [{ path: "SKILL.md", contents: "Notes" }],
      };
      const search = vi.spyOn(catalog, "search").mockResolvedValue(page);
      const extended = { ...data, extra: "private" };
      const one = vi.spyOn(catalog, "get").mockResolvedValue(extended);
      const many = vi
        .spyOn(catalog, "entries")
        .mockResolvedValue({ entries: [data] });
      const files = vi.spyOn(catalog, "detail").mockResolvedValue(detail);
      const stars = vi
        .spyOn(catalog, "repositoryStars")
        .mockResolvedValue({ stars: 7 });
      const install = vi
        .spyOn(catalog, "install")
        .mockResolvedValue({ ok: true, filePath: "skill/SKILL.md" });
      const save = vi
        .spyOn(api, "update")
        .mockRejectedValue(Error("unexpected call"));
      const skill = "skill_" + "a".repeat(64);
      const input = {
        projectId: "sample",
        environmentId: null,
        content: "text",
        revision: "1".repeat(64),
      };
      for (const call of [
        () => skills.update("invalid", input),
        () => skills.update(skill, { ...input, revision: "old" }),
        () =>
          Reflect.apply(skills.update, null, [
            skill,
            { ...input, skillId: skill },
          ]),
        () => Reflect.apply(skills.update, null, [skill, input, "extra"]),
        () => registry.search({ perPage: 0 }),
        () => registry.get("", AbortSignal.abort()),
        () => registry.entries([]),
        () => registry.entries(Array.from({ length: 201 }, () => id)),
        () =>
          Reflect.apply(registry.detail, null, [skillId, { source, skillId }]),
        () => Reflect.apply(registry.get, null, [id, {}]),
        () => Reflect.apply(registry.install, null, [id, undefined]),
        () => registry.repositoryStars(source, AbortSignal.abort()),
      ])
        await expect(call()).rejects.toThrow();
      for (const operation of [save, search, one, many, files, stars, install])
        expect(operation).not.toHaveBeenCalled();
      expect(
        await registry.search({ query: "notes", page: 0, perPage: 12 }),
      ).toEqual(page);
      expect(search).toHaveBeenCalledWith({
        query: "notes",
        page: 0,
        perPage: 12,
        signal: expect.any(AbortSignal),
      });
      expect(await registry.get(id)).toEqual(data);
      expect(one).toHaveBeenCalledWith({
        registrySkillId: id,
        signal: expect.any(AbortSignal),
      });
      expect(await registry.entries([id])).toEqual({ entries: [data] });
      expect(many).toHaveBeenCalledWith({
        registrySkillIds: [id],
        signal: expect.any(AbortSignal),
      });
      expect(await registry.detail(skillId, { source })).toEqual(detail);
      expect(files).toHaveBeenCalledWith({
        source,
        skillId,
        signal: expect.any(AbortSignal),
      });
      expect(await registry.repositoryStars(source)).toEqual({ stars: 7 });
      expect(stars).toHaveBeenCalledWith({
        source,
        signal: expect.any(AbortSignal),
      });
      stars.mockResolvedValueOnce({ stars: -1 });
      await expect(registry.repositoryStars(source)).rejects.toThrow();
      expect(await registry.install(id)).toEqual({
        ok: true,
        filePath: "skill/SKILL.md",
      });
      expect(install).toHaveBeenCalledExactlyOnceWith({ registrySkillId: id });
      install.mockRejectedValueOnce(Error("install refused"));
      await expect(registry.install(id)).rejects.toThrow("install refused");
      expect(install).toHaveBeenCalledTimes(2);
      const signals: AbortSignal[] = [];
      one.mockImplementation(async ({ signal }) => {
        if (!signal) throw Error("Missing signal");
        signals.push(signal);
        return new Promise<never>((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          }),
        );
      });
      const controller = new AbortController();
      const first = expect(registry.get(id, controller.signal)).rejects.toThrow(
        "stop reading",
      );
      controller.abort(Error("stop reading"));
      await first;
      const second = expect(registry.get(id)).rejects.toThrow();
      expect(signals.map((s) => s.aborted)).toEqual([true, false]);
      await service.setEnabled("catalog", false);
      await second;
      expect(signals.map((s) => s.aborted)).toEqual([true, true]);
      expect(() => registry.install(id)).toThrow();
      expect(install).toHaveBeenCalledTimes(2);
      await service.setEnabled("notes", false);
      expect(() => skills.update(skill, input)).toThrow();
      expect(save).not.toHaveBeenCalled();
    });

    it("keeps workflow reads, browsing, previews and edits separate and never repeats an ambiguous write", async () => {
      type Operation = (...args: unknown[]) => Promise<unknown>;
      const state: {
        loaded: string[];
        draft?: string;
        write?: Operation;
        read?: Operation;
      } = { loaded: [] };
      vi.stubGlobal("__serviceGraph", state);
      service.bindSdk({ baseUrl: "http://127.0.0.1:9" });
      for (const [id, grant, other] of [
        ["limited", Files, "files/browse"],
        ["reader", FileBrowser, "files/edits"],
        ["editor", FileEdits, "files/previews"],
      ] as const) {
        const row = await service.installPath(
          await artifact(
            id,
            describeServices({ inject: [grant] }),
            'ctx.get("' + other + '")',
          ),
        );
        expect(row.statusDetail).toContain("Undeclared");
      }
      const row = await service.installPath(
        await artifact(
          "changes",
          describeServices({ inject: [FileBrowser, FileEdits] }),
          `
        const {write}=ctx.get("files/edits");
        const {read}=ctx.get("files/browse");
        try{await write("test",{path:"draft",content:"blocked"})}catch(error){state.draft=error.message}
        ctx.effect(()=>{state.write=write;state.read=read});
      `,
        ),
      );
      expect(row.status, row.statusDetail ?? "changes").toBe("running");
      expect(state.draft).toContain("active plugin");
      const { read, write } = state;
      if (!read || !write) throw Error("Missing file clients");
      const { sdk } = requireApi(service, "changes");
      const refusal = vi
        .spyOn(sdk.files, "write")
        .mockRejectedValue(Error("Unknown outcome"));
      const lookup = vi.spyOn(sdk.files, "read");
      const input = { path: "report", content: "change", expectedSha256: null };
      for (const call of [
        () => read("test", { path: "report", ref: "HEAD" }),
        () => read("test", { path: "report" }, {}),
        () => write("test", { ...input, hostId: "other" }),
        () => write("test", { ...input, signal: AbortSignal.abort() }),
        () => write("test", input, undefined),
      ])
        await expect(call()).rejects.toThrow();
      expect(refusal).not.toHaveBeenCalled();
      expect(lookup).not.toHaveBeenCalled();
      await expect(write("test", input)).rejects.toThrow("Unknown outcome");
      expect(refusal).toHaveBeenCalledExactlyOnceWith({
        ...input,
        hostId: "test",
      });
    });

    it("checks local workspace reads before I/O, forwards cancellation and revokes retained callers", async () => {
      interface Calls {
        models: (...args: unknown[]) => Promise<unknown>;
        read: (...args: unknown[]) => Promise<unknown>;
        location: (...args: unknown[]) => Promise<unknown>;
      }
      const state: { loaded: string[]; draft?: string; calls?: Calls } = {
        loaded: [],
      };
      vi.stubGlobal("__serviceGraph", state);
      const manifest = describeServices({
        inject: [Providers, Files, Environments],
      });
      service.bindSdk({ baseUrl: "http://127.0.0.1:9" });
      const row = await service.installPath(
        await artifact(
          "inputs",
          manifest,
          `
         const {models,list}=ctx.get("providers");
         const {read}=ctx.get("files");
         const {location}=ctx.get("environments");
         try{await list("folder")}catch(error){state.draft=error.message}
         ctx.effect(()=>{state.calls={models,read,location}});
      `,
        ),
      );
      expect(row.status, row.statusDetail ?? "inputs").toBe("running");
      expect(state.draft).toContain("active plugin");
      if (!state.calls) throw Error("Missing read bindings");
      const { models, location, read } = state.calls;
      const { sdk } = requireApi(service, "inputs");
      const outstanding: AbortSignal[] = [];
      const catalog = vi
        .spyOn(sdk.providers, "models")
        .mockImplementation(async (input) => {
          const signal = input?.signal;
          if (!signal) throw Error("Expected signal");
          outstanding.push(signal);
          return new Promise<never>((_, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            }),
          );
        });
      const file = vi.spyOn(sdk.files, "read");
      const environment = vi.spyOn(sdk.environments, "get");
      const query = { environmentId: "folder", selectedModel: "test" };
      const target = { rootPath: "/project", path: "/project/check.js" };
      for (const call of [
        () => location("folder", "extra"),
        () => read("bee", { path: "check.js" }),
        () => read("bee", { ...target, hostId: "other" }),
        () => read("bee", target, null),
        () => models("fake", { ...query, providerId: "override" }),
        () => models("fake", query, {}),
        () => models("fake", query, undefined, {}),
        () => models("fake", query, AbortSignal.abort()),
      ])
        await expect(call()).rejects.toThrow();
      expect(catalog).not.toHaveBeenCalled();
      expect(file).not.toHaveBeenCalled();
      expect(environment).not.toHaveBeenCalled();
      const cancel = new AbortController();
      const first = expect(
        models("fake", query, cancel.signal),
      ).rejects.toThrow("cancelled read");
      cancel.abort(Error("cancelled read"));
      await first;
      const second = expect(models("fake", query)).rejects.toThrow();
      expect(outstanding.map((signal) => signal.aborted)).toEqual([
        true,
        false,
      ]);
      await service.setEnabled("inputs", false);
      await second;
      expect(outstanding[1]?.aborted).toBe(true);
      expect(() => models("fake", query)).toThrow();
      expect(catalog).toHaveBeenCalledTimes(2);
    });

    it("keeps SQLite separate from KV, rejects malformed declarations and late opens", async () => {
      const state = { loaded: [] as string[], late: () => {} };
      vi.stubGlobal("__serviceGraph", state);
      const owner = describeServices({ inject: [Storage] });
      for (const [id, inject, call, reason] of [
        [
          "only-kv",
          [{ contract: storageKv, range: "^1" }],
          'ctx.get("storage").sqlite()',
          "Undeclared",
        ],
        ["only-sql", owner.inject, 'ctx.get("storage/kv")', "Undeclared"],
        [
          "wrong-sql",
          owner.inject,
          'ctx.get("storage").sqlite([{}])',
          "string",
        ],
        [
          "extra-sql",
          owner.inject,
          'ctx.get("storage").sqlite([],"other")',
          "Expected",
        ],
      ] as const) {
        const row = await service.installPath(
          await artifact(id, { ...owner, inject }, call),
        );
        expect(row.status).toBe("error");
        expect(row.statusDetail).toContain(reason);
      }
      const row = await service.installPath(
        await artifact(
          "late-sql",
          owner,
          'const sql=ctx.get("storage");ctx.effect(()=>{state.late=()=>sql.sqlite()})',
        ),
      );
      expect(row.status).toBe("running");
      expect(state.late).toThrow("during activation");
    });

    it("keeps owner-tagged logs through a reload but revokes the captured writer", async () => {
      const state = {
        loaded: [] as string[],
        write: (_level: string, _message: unknown) => {},
      };
      vi.stubGlobal("__serviceGraph", state);
      const id = "service-log";
      const root = await artifact(
        id,
        describeServices({}),
        "ctx.effect(()=>{state.write=ctx.log})",
      );
      expect((await service.installPath(root)).status).toBe("running");
      const legacyId = "original-log";
      const row = await service.installPath(
        await writePlugin(workDir, {
          name: "bb-plugin-" + legacyId,
          serverSource: "export default function(){}",
        }),
      );
      expect(row.status).toBe("running");
      const logs = requireApi(service, legacyId).log;
      const expected: { level: string; message: string }[] = [];
      for (const level of ["info", "debug", "warn", "error"] as const) {
        const message = "fixture: " + level + "\nsecond line";
        logs[level](message);
        state.write(level, message);
        expected.push({ level, message });
      }
      const entries = async (pluginId: string) =>
        ((await service.readLogTail(pluginId, 50)) ?? [])
          .map((line) => JSON.parse(line) as { level: string; message: string })
          .filter((line) => line.message.startsWith("fixture:"))
          .map(({ level, message }) => ({ level, message }));
      expect(await entries(legacyId)).toEqual(expected);
      expect(await entries(id)).toEqual(expected);
      expect(() => state.write("trace", "fixture: extra")).toThrow(
        "Invalid plugin log",
      );
      expect(() => state.write("info", { pluginId: legacyId })).toThrow(
        "Invalid plugin log",
      );
      const old = state.write;
      expect((await service.reload(id)).ok).toBe(true);
      expect(() => old("warn", "fixture: old")).toThrow();
      state.write("info", "fixture: new");
      expect(await entries(id)).toEqual([
        ...expected,
        { level: "info", message: "fixture: new" },
      ]);
      expect(await entries(legacyId)).toEqual(expected);
      await service.setEnabled(id, false);
      expect(() => state.write("warn", "fixture: disabled")).toThrow();
    });

    it("keeps management and contributions out of a machine directory grant", async () => {
      const state = {
        loaded: [] as string[],
        blocked: [] as string[],
        grants: [] as string[],
      };
      vi.stubGlobal("__serviceGraph", state);
      const row = await service.installPath(
        await artifact(
          "roster",
          describeServices({ inject: [HostDirectory] }),
          `const hosts=ctx.get("hosts/directory");
       if (["sdk","experimental_serverAccess","experimental_machines","experimental_desktopBrowsers"].some(name=>name in ctx || name in hosts))throw Error("unexpected legacy surface");
       state.grants=Object.keys(hosts).sort();
       for(const forbidden of ["hosts/provisioning","hosts/force","ai-services/models","interactions/mentions"]){
        try{ctx.get(forbidden)}catch(e){if(e.message.includes("Undeclared"))state.blocked.push(forbidden)}
       }`,
        ),
      );
      expect(row.status, row.statusDetail ?? "roster").toBe("running");
      expect(state.grants).toEqual(["get", "list"]);
      expect(state.blocked).toEqual([
        "hosts/provisioning",
        "hosts/force",
        "ai-services/models",
        "interactions/mentions",
      ]);
    });

    it("scopes file directories to the caller and resolves server addresses only while live", async () => {
      const folders = new Map<string, () => string>();
      const state = {
        loaded: [] as string[],
        errors: [] as string[],
        folders,
        urls: null as null | {
          app: () => string | null;
          loopback: () => string;
        },
      };
      vi.stubGlobal("__serviceGraph", state);
      const entry = (id: string) =>
        artifact(
          id,
          describeServices({ inject: [StorageFiles] }),
          `
 const {directory}=ctx.get("storage/files");
 for(const check of [directory,()=>ctx.get("system/urls"),()=>ctx.get("storage")]){
 try{check()}catch(e){state.errors.push(e.message)}
 }
 ctx.effect(()=>{state.folders.set(ctx.pluginId,directory)});
 `,
        );
      for (const id of ["files-a", "files-b"]) {
        const row = await service.installPath(await entry(id));
        expect(row.status, row.statusDetail ?? id).toBe("running");
        expect(state.errors.splice(0)).toEqual([
          expect.stringContaining("active plugin"),
          expect.stringContaining("Undeclared"),
          expect.stringContaining("Undeclared"),
        ]);
        const dir = folders.get(id)!;
        const own = join(workDir, "data", "plugins", id, "files");
        await expect(stat(own)).rejects.toMatchObject({ code: "ENOENT" });
        expect(() => Reflect.apply(dir, null, ["other"])).toThrow();
        expect(dir()).toBe(own);
        await writeFile(join(own, "note"), id);
        expect(dir()).toEqual(
          requireApi(service, id).storage.experimental_directory(),
        );
      }
      const stale = folders.get("files-a")!;
      expect((await service.reload("files-a")).ok).toBe(true);
      expect(stale).toThrow();
      for (const id of ["files-a", "files-b"])
        expect(await readFile(join(folders.get(id)!(), "note"), "utf8")).toBe(
          id,
        );
      const row = await service.installPath(
        await artifact(
          "addresses",
          describeServices({ inject: [ServerUrls] }),
          'const urls=ctx.get("system/urls");ctx.effect(()=>{state.urls=urls})',
        ),
      );
      expect(row.status, row.statusDetail ?? "urls").toBe("running");
      const urls = state.urls!;
      expect(Object.keys(urls).sort()).toEqual(["app", "loopback"]);
      expect(urls.app()).toBe(appUrl);
      expect(urls.loopback).toThrow("not available until");
      service.bindSdk({ baseUrl: "http://127.0.0.1:9" });
      expect(urls.loopback()).toBe("http://127.0.0.1:9");
      appUrl = null;
      expect(urls.app()).toBeNull();
      await service.setEnabled("addresses", false);
      expect(urls.app).toThrow();
      expect(urls.loopback).toThrow();
      expect(folders.get("files-b")!()).toBe(
        requireApi(service, "files-b").storage.experimental_directory(),
      );
    });

    it("scopes SQLite statements and transactions to the installed generation, keeping rejected migrations out", async () => {
      const stores = new Map<string, PluginSqlite>();
      const errors: string[] = [];
      const state = { loaded: [] as string[], stores, errors };
      vi.stubGlobal("__serviceGraph", state);
      const open = (id: string, changes: string[] = [], extra = "") =>
        artifact(
          id,
          describeServices({ inject: [Storage] }),
          `
        const changes=${JSON.stringify(changes)};
        const db=ctx.get("storage").sqlite(changes);
        changes.push("DROP TABLE history");
        for(const operation of [()=>db.prepare("SELECT 1"),()=>db.transaction(()=>{})()]){
          try{operation()}catch(error){state.errors.push(error.message)}
        }
        ${extra}
        ctx.effect(()=>{state.stores.set(ctx.pluginId,db)});
      `,
        );
      const initial = "CREATE TABLE history (item TEXT PRIMARY KEY)";
      const use = (id: string) => {
        const db = stores.get(id);
        if (!db) throw Error("Missing store: " + id);
        return db;
      };
      for (const id of ["left", "right"]) {
        const row = await service.installPath(await open(id, [initial]));
        expect(row.status, row.statusDetail ?? id).toBe("running");
        const db = use(id);
        expect(Object.keys(db).sort()).toEqual(["prepare", "transaction"]);
        expect(db.prepare("SELECT * FROM history").all()).toEqual([]);
        const statement = db.prepare("INSERT INTO history VALUES (?)");
        expect(statement).not.toHaveProperty("database");
        expect(statement.run(id).changes).toBe(1);
      }
      expect(errors).toHaveLength(4);
      for (const error of errors) expect(error).toContain("committed");
      const left = use("left"),
        right = use("right");
      const insert = left.prepare("INSERT INTO history VALUES (?)");
      const read = left.prepare("SELECT item FROM history ORDER BY item");
      const inner = left.transaction(() => insert.run("two"));
      const outer = left.transaction(() => {
        insert.run("one");
        inner();
        throw Error("rollback");
      });
      expect(outer).not.toHaveProperty("database");
      const asyncWork = left.transaction(async () => insert.run("async"));
      expect(asyncWork).toThrow("cannot return a promise");
      expect(outer).toThrow("rollback");
      expect(read.all()).toEqual([{ item: "left" }]);
      expect(right.prepare("SELECT item FROM history").get()).toEqual({
        item: "right",
      });
      const second = "ALTER TABLE history ADD COLUMN note TEXT";
      for (const [changes, extra] of [
        [[initial, second], "throw Error('bad draft')"],
        [[initial + " "], ""],
        [[initial, second, "INVALID SQL"], ""],
        [[initial], 'ctx.get("storage").sqlite([])'],
      ] as const) {
        await open("left", [...changes], extra);
        expect((await service.reload("left")).ok).toBe(false);
        expect(use("left")).toBe(left);
        expect(read.all()).toEqual([{ item: "left" }]);
        expect(() => left.prepare("SELECT note FROM history")).toThrow();
      }
      await open("left", [initial, second]);
      expect((await service.reload("left")).ok).toBe(true);
      for (const op of [
        () => left.prepare("SELECT 1"),
        () => read.all(),
        () => insert.run("stale"),
        inner,
      ])
        expect(op).toThrow();
      expect(use("left").prepare("SELECT * FROM history").get()).toEqual({
        item: "left",
        note: null,
      });
      expect(right.prepare("SELECT item FROM history").get()).toEqual({
        item: "right",
      });
      const retained = use("left").prepare("SELECT item FROM history");
      await service.stop();
      expect(() => retained.get()).toThrow();
      service = await restart();
      expect(use("left").prepare("SELECT item FROM history").all()).toEqual([
        { item: "left" },
      ]);
      expect(use("right").prepare("SELECT item FROM history").all()).toEqual([
        { item: "right" },
      ]);
    });
    it("does not migrate a service database if a dependent rejects its draft", async () => {
      const state = {
        loaded: [] as string[],
        stops: [] as string[],
        fail: false,
        read: () => "",
        store: null as PluginSqlite | null,
      };
      vi.stubGlobal("__serviceGraph", state);
      const entry = (v: string) =>
        artifact(
          "owner",
          {
            ...provides,
            inject: describeServices({ inject: [Storage] }).inject,
          },
          `
        const db=ctx.get("storage").sqlite(["CREATE TABLE sample (id INTEGER)"${v === "2" ? ',"ALTER TABLE sample ADD COLUMN name TEXT"' : ""}]);
        ctx.provide("tasks",{read:()=>"${v}"});
        ctx.effect(()=>{state.store=db});
      `,
        );
      await service.installPath(await entry("1"));
      await service.installPath(await consumer());
      expect(state.read()).toBe("1");
      state.fail = true;
      await entry("2");
      expect((await service.reload("owner")).ok).toBe(false);
      expect(state.read()).toBe("1");
      const current = state.store;
      if (!current) throw Error("Missing first database");
      expect(() => current.prepare("SELECT name FROM sample")).toThrow();
      state.fail = false;
      expect((await service.reload("owner")).ok).toBe(true);
      expect(state.read()).toBe("2");
      expect(state.store?.prepare("SELECT name FROM sample").all()).toEqual([]);
    });

    it("resolves private built-in storage with installed entries and isolates failed peers", async () => {
      type Kv = {
        get(key: string): Promise<unknown>;
        set(key: string, value: unknown): Promise<void>;
        list(prefix?: string): Promise<string[]>;
        delete(key: string): Promise<void>;
      };
      const state = { loaded: [] as string[], stores: new Map<string, Kv>() };
      vi.stubGlobal("__serviceGraph", state);
      const usesStorage = {
        ...consumes,
        inject: [{ contract: storageKv, range: "^1" }],
      };
      for (const id of ["first", "second"]) {
        const row = await service.installPath(
          await artifact(
            id,
            usesStorage,
            `
          const storage=ctx.get("storage/kv");
          if ("coreDeps" in ctx || "db" in storage)throw Error("private access");
          ctx.effect(()=>{state.stores.set(ctx.pluginId,storage)});
        `,
          ),
        );
        expect(row.status).toBe("running");
      }
      await expect(
        service.useServiceProvider({
          contractId: "storage/kv",
          pluginId: "@bb/storage",
        }),
      ).rejects.toThrow("installed provider");
      const first = state.stores.get("first")!;
      const second = state.stores.get("second")!;
      await first.set("cursor", "a");
      await second.set("cursor", "b");
      expect(await first.get("cursor")).toBe("a");
      expect(await second.get("cursor")).toBe("b");
      expect(await requireApi(service, "second").storage.kv.get("cursor")).toBe(
        "b",
      );
      await second.delete("cursor");
      expect(await second.get("cursor")).toBeUndefined();
      expect(await first.get("cursor")).toBe("a");
      expect(() => first.set("cursor", () => {})).toThrow();
      await expect(first.set("cursor", "x".repeat(256 * 1024))).rejects.toThrow(
        "256KB",
      );
      const bad = await service.installPath(
        await artifact(
          "bad",
          usesStorage,
          'await ctx.get("storage/kv").set("cursor","draft");',
        ),
      );
      expect(bad.statusDetail).toContain("committed service");
      const unauthorized = await service.installPath(
        await artifact(
          "other",
          { ...provides, provides: [] },
          'ctx.get("storage/kv")',
        ),
      );
      expect(unauthorized.statusDetail).toContain("Undeclared service");
      await service.stop();
      expect(() => first.get("cursor")).toThrow();
      state.stores.clear();
      service = await restart();
      expect(await state.stores.get("first")!.get("cursor")).toBe("a");
      expect(await state.stores.get("second")!.list()).toEqual([]);
      expect(await state.stores.get("first")!.list()).toEqual(["cursor"]);
      expect(service.list().find((row) => row.id === "bad")?.status).toBe(
        "error",
      );
      const active = state.stores.get("first")!;
      await service.setSafeMode(true);
      expect(() => active.get("cursor")).toThrow();
      expect(() => active.delete("cursor")).toThrow();
      await service.setSafeMode(false);
      expect(await state.stores.get("first")!.get("cursor")).toBe("a");
    });

    it("keeps both branches and the optional child live until a leaf accepts the new owner", async () => {
      const state = {
        loaded: [] as string[],
        stops: [] as string[],
        fail: false,
        read: () => "",
        optional: () => "",
        follows: 0,
      };
      vi.stubGlobal("__serviceGraph", state);
      await service.installPath(await provider("first"));
      const sides = ["left", "right"];
      for (const id of sides)
        await service.installPath(
          await artifact(
            id,
            { ...consumes, provides: [{ ...tasks, id }] },
            `
         const {read}=ctx.get("tasks");
         ctx.provide(ctx.pluginId,{read:()=>read()});
        `,
          ),
        );
      await service.installPath(
        await artifact(
          "leaf",
          {
            ...consumes,
            inject: sides.map((id) => ({
              contract: { ...tasks, id },
              range: "^2",
            })),
          },
          `
        const left=ctx.get("left"),right=ctx.get("right");
        if(state.fail)throw Error("leaf refused");
        ctx.effect(()=>{state.read=()=>left.read()+"/"+right.read()});
      `,
        ),
      );
      await service.installPath(
        await artifact(
          "observer",
          { ...consumes, inject: [], optional: consumes.inject },
          `
        ctx.follow(["tasks"],function(child){
          if(this!==undefined)throw Error("unexpected host receiver");
          state.follows++;
          state.optional=child.get("tasks").read;
          return ()=>{state.stops.push("observer")};
        });
      `,
        ),
      );
      await service.installPath(
        await artifact(
          "next",
          provides,
          'ctx.provide("tasks",{read:({pluginId})=>pluginId+":next"})',
        ),
      );
      const swap = () =>
        service.useServiceProvider({ contractId: "tasks", pluginId: "next" });
      const { read, optional } = state;
      expect(read()).toBe("left:first/right:first");
      state.fail = true;
      await expect(swap()).rejects.toThrow("leaf refused");
      expect(optional()).toBe("observer:first");
      expect(read()).toBe("left:first/right:first");
      expect(state.follows).toBe(1);
      state.fail = false;
      await swap();
      expect(read).toThrow();
      expect(optional).toThrow();
      expect(state.read()).toBe("left:next/right:next");
      expect(state.optional()).toBe("observer:next");
      expect(state.follows).toBe(2);
      await service.setEnabled("next", false);
      expect(state.optional).toThrow();
      expect(state.stops.filter((id) => id === "observer")).toHaveLength(2);
    });
    it("persists only accepted provider switches, never a failed candidate", async () => {
      const state = {
        loaded: [] as string[],
        stops: [] as string[],
        fail: false,
        read: () => "",
      };
      vi.stubGlobal("__serviceGraph", state);
      await service.installPath(await consumer());
      await service.installPath(await provider("original"));
      await service.installPath(
        await artifact(
          "other",
          provides,
          'ctx.provide("tasks",{read:({pluginId})=>pluginId+":other"});',
        ),
      );
      const choose = (pluginId: string) =>
        service.useServiceProvider({ contractId: "tasks", pluginId });
      await choose("other");
      expect(state.read()).toBe("reader:other");
      expect(
        service.list().find((row) => row.id === "other")?.context?.offers,
      ).toEqual([{ id: "tasks", version: "2.0.0", selected: true }]);
      state.fail = true;
      await expect(choose("acme")).rejects.toThrow("reader refused update");
      expect(state.read()).toBe("reader:other");
      state.fail = false;
      await service.stop();
      service = await restart();
      expect(state.read()).toBe("reader:other");
      await service.setSafeMode(true);
      await expect(choose("acme")).rejects.toThrow("safe mode");
      await service.setSafeMode(false);
      expect(state.read()).toBe("reader:other");
    });
    async function installDefinition(
      id: string,
      owner: boolean,
      body: string,
      settings?: ReturnType<typeof describeServices>["settings"],
      target = service,
    ) {
      const toolchain = await resolvePluginBuildToolchain(workDir, {
        onFetchStart() {
          throw Error("Expected workspace toolchain");
        },
      });
      const declaration = owner ? { provides: [Gate] } : { inject: [Gate] };
      const manifest = describeServices({ ...declaration, settings });
      const dir = await artifact(id, manifest, "");
      const source = join(dir, "server.ts");
      await writeFile(
        source,
        `
          import {definePlugin} from "@get-bb/plugin/server";
          import {Gate} from "fixture/dispatch";
          const state=globalThis.__serviceGraph;
          state.evaluated?.push(${JSON.stringify(id)});
          export default definePlugin({
            settings:${JSON.stringify(settings)},
            ${owner ? "provides" : "inject"}:[Gate],
            apply(ctx){
              if(["get","rpc","status","coreDeps"].some(key=>key in ctx))throw Error("extra grants");
              ${body}
            }
          })
        `,
      );
      const author = fileURLToPath(
        new URL("../../../../../packages/plugin/src/", import.meta.url),
      );
      await buildPluginServer(dir, "0.9.0", toolchain, {
        validatedConfig: {
          serverEntry: source,
          packageName: "bb-plugin-" + id,
          pluginVersion: "7.1.0",
        },
        serviceManifest: manifest,
        runtimeImports: {
          "@get-bb/plugin": { path: join(author, "index.ts") },
          "@get-bb/plugin/server": { path: join(author, "server.ts") },
          "fixture/dispatch": {
            path: fileURLToPath(
              new URL("../../fixtures/dispatch-contract.ts", import.meta.url),
            ),
          },
        },
      });
      return target.installPath(dir);
    }

    it("delivers a declared occurrence once to a live listener, never to a late or detached one", async () => {
      const dir = await writePlugin(workDir, {
        name: "bb-plugin-legacy-signal",
        serverSource: "export default function(){}",
      });
      expect((await service.installPath(dir)).status).toBe("running");
      const before = requireApi(service, "legacy-signal");
      before.realtime.publish("idle", "notice");
      expect(notifyPluginSignal).toHaveBeenCalledExactlyOnceWith(
        "legacy-signal",
        "idle",
        "notice",
      );
      const state = {
        loaded: [],
        seen: [] as string[],
        send: async (_key: string, _data: unknown) => {},
        stop: () => {},
      };
      vi.stubGlobal("__serviceGraph", state);
      const provider = await installDefinition(
        "source",
        true,
        `
        const owner=ctx.provide(Gate,{running:()=>0,recheck:id=>id});
        ctx.effect(()=>{state.send=(key,value)=>owner.emit(key,value)});
      `,
      );
      expect(provider.status).toBe("running");
      await state.send("idle", "missed");
      const consumer = await installDefinition(
        "receiver",
        false,
        `
        if("emit" in ctx.dispatchGate)throw Error("not the owner");
        state.stop=ctx.on("dispatch/gate/idle",value=>{state.seen.push(value)});
      `,
      );
      expect(consumer.status).toBe("running");
      await expect(state.send("recheck", "wrong")).rejects.toThrow(
        "Not an event",
      );
      await expect(state.send("unknown", "wrong")).rejects.toThrow();
      await expect(state.send("idle", 123)).rejects.toThrow();
      await state.send("idle", "notice");
      state.stop();
      await state.send("idle", "detached");
      expect(state.seen).toEqual(["notice"]);
      expect(notifyPluginSignal).toHaveBeenCalledOnce();
      await service.setEnabled("source", false);
      await expect(state.send("idle", "retired")).rejects.toThrow();
    });
    it("keeps a required subscriber cold before SDK bind and activates it on the next graph load", async () => {
      const server = await startTestServer({ seedFirstPartyProviders: false });
      const state = { loaded: [] as string[] };
      vi.stubGlobal("__serviceGraph", state);
      const target = server.pluginService;
      try {
        const id = "prebind";
        const dir = await artifact(
          id,
          describeServices({ inject: [HostChanges] }),
          'ctx.on("hosts/changes","changed",()=>{})',
        );
        expect(await target.installPath(dir)).toMatchObject({
          status: "degraded",
          statusDetail: expect.stringContaining("hosts/changes"),
        });
        expect(state.loaded).toEqual([]);
        target.bindSdk({ baseUrl: server.baseUrl });
        expect((await target.reload(id)).ok).toBe(true);
        expect(target.list().find((row) => row.id === id)?.status).toBe(
          "running",
        );
        expect(state.loaded).toEqual([id]);
      } finally {
        await target.stop();
        await server.close();
      }
    });
    it("matches scoped SDK changes without a product command grant and closes the shorter subscription first", async () => {
      const server = await startTestServer({ seedFirstPartyProviders: false });
      const target = server.pluginService;
      const hub = server.hub;
      const subscriptions = vi.spyOn(hub, "subscribe");
      const changes: unknown[] = [],
        legacy: unknown[] = [],
        connections: unknown[] = [],
        configs: unknown[] = [];
      const stop = new AbortController();
      const releases: (() => void)[] = [];
      let remove = () => {};
      const id = "resource-reader";
      const definition = serverPlugin({
        inject: [
          ThreadChanges,
          ProjectChanges,
          EnvironmentChanges,
          HostChanges,
          SystemChanges,
          ServerConnection,
        ],
        apply(ctx) {
          const save = (value: unknown) => {
            changes.push(value);
          };
          expect(ctx).not.toHaveProperty("threads");
          expect(ctx).not.toHaveProperty("sdk");
          expect(() =>
            ctx.on("hosts/changes/changed", save, { id: " " }),
          ).toThrow("listener ID");
          ctx.on("system/connection/changed", (event) => {
            connections.push(event);
          });
          remove = ctx.on("threads/changes/changed", save, { id: "t" });
          ctx.on("projects/changes/changed", save, { id: "p" });
          ctx.on("environments/changes/changed", save, { id: "e" });
          ctx.on("hosts/changes/changed", save, {
            id: "h",
            signal: stop.signal,
          });
          ctx.on("hosts/changes/changed", save, {
            id: "excluded",
            signal: AbortSignal.abort(),
          });
          ctx.on("system/changes/changed", save);
          ctx.on("system/changes/configChanged", (value) => {
            configs.push(value);
          });
        },
      });
      vi.stubGlobal("__serviceGraph", { loaded: [], definition });
      try {
        target.bindSdk({ baseUrl: server.baseUrl });
        const original = await writePlugin(workDir, {
          name: "bb-plugin-was-listening",
          serverSource: "export default function(){}",
        });
        expect((await target.installPath(original)).status).toBe("running");
        const row = await target.installPath(
          await artifact(
            id,
            definition.services,
            "await state.definition.apply(ctx)",
          ),
        );
        expect(row.status, row.statusDetail ?? id).toBe("running");
        await vi.waitFor(() =>
          expect(connections).toContainEqual({
            state: "connected",
            reconnected: false,
            reconnectDelayMs: null,
          }),
        );
        const targets = () => subscriptions.mock.calls.map(([, item]) => item);
        await vi.waitFor(() =>
          expect(targets()).toEqual(
            expect.arrayContaining([
              { kind: "thread-detail", threadId: "t" },
              { kind: "project-detail", projectId: "p" },
              { kind: "environment-detail", environmentId: "e" },
              { kind: "host-detail", hostId: "h" },
              { kind: "system" },
            ]),
          ),
        );
        expect(targets()).not.toContainEqual({
          kind: "host-detail",
          hostId: "excluded",
        });
        const sdk = requireApi(target, "was-listening").sdk;
        const callback = (value: unknown) => {
          legacy.push(value);
        };
        for (const interest of [
          { event: "thread:changed", threadId: "t" },
          { event: "project:changed", projectId: "p" },
          { event: "environment:changed", environmentId: "e" },
          { event: "host:changed", hostId: "h" },
          { event: "system:changed" },
        ] as const)
          releases.push(sdk.subscribe({ ...interest, callback }));
        await vi.waitFor(() =>
          expect(targets().filter((t) => t.kind === "system")).toHaveLength(2),
        );
        expect(
          new Set(subscriptions.mock.calls.map(([socket]) => socket)).size,
        ).toBe(2);
        changes.length = 0;
        configs.length = 0;
        hub.notifyThread("t2", ["tabs-changed"]);
        hub.notifyThread("t", ["tabs-changed"], {
          projectId: "p",
          timelineSequence: 9,
        });
        hub.notifyProject("p", ["threads-changed"]);
        hub.notifyEnvironment("e", ["metadata-changed"]);
        hub.notifyHost("h", ["host-connected"]);
        hub.notifySystem(["ui-preferences-changed"]);
        hub.notifySystem(["config-changed"]);
        await vi.waitFor(() => expect(configs).toHaveLength(1));
        await vi.waitFor(() => expect(legacy).toHaveLength(6));
        expect(changes).toEqual(legacy);
        expect(changes).toMatchObject([
          {
            entity: "thread",
            id: "t",
            metadata: { projectId: "p", timelineSequence: 9 },
          },
          { entity: "project", id: "p" },
          { entity: "environment", id: "e" },
          { entity: "host", id: "h" },
          { entity: "system", changes: ["ui-preferences-changed"] },
          { entity: "system", changes: ["config-changed"] },
        ]);
        remove();
        remove();
        stop.abort();
        hub.notifyThread("t", ["tabs-changed"]);
        hub.notifyHost("h", ["host-disconnected"]);
        hub.notifySystem(["config-changed"]);
        await vi.waitFor(() => expect(configs).toHaveLength(2));
        await vi.waitFor(() => expect(legacy).toHaveLength(9));
        expect(changes).toHaveLength(7);
        await target.setEnabled(id, false);
        const before = changes.length;
        hub.notifyProject("p", ["threads-changed"]);
        await vi.waitFor(() =>
          expect(legacy.at(-1)).toMatchObject({ entity: "project", id: "p" }),
        );
        expect(changes).toHaveLength(before);
      } finally {
        for (const release of releases) release();
        subscriptions.mockRestore();
        await target.stop();
        await server.close();
      }
    });
    it("keeps the V1 silent producer baseline for concrete keys and inputs", async () => {
      const id = "old-observation";
      const records: { read: unknown; signal: AbortSignal }[] = [];
      vi.stubGlobal("__legacyObserved", records);
      const root = await writePlugin(workDir, {
        name: "bb-plugin-" + id,
        serverSource: `
        export default function(bb){
          const schema={"~standard":{version:1,vendor:"fixture",validate(value){return {value}}}};
          bb.rpc.register({rows:{input:schema,output:schema}},{rows:()=>1});
          bb.rpc.experimental_whileWatched("rows",(read,signal)=>{globalThis.__legacyObserved.push({read,signal})});
        }`,
      });
      expect((await service.installPath(root)).status).toBe("running");
      const notify = onWatchedTargets.mock.calls[0]![1];
      const target = {
        kind: "plugin-read",
        pluginId: id,
        method: "rows",
      } as const;
      const keyed = { ...target, read: { key: "p" } };
      const filtered = { ...target, read: { input: { page: 1, open: true } } };
      notifyPluginChanged.mockClear();
      notify({ started: [keyed, filtered], stopped: [] });
      await vi.waitFor(() =>
        expect(records.map((r) => r.read)).toEqual([keyed.read, filtered.read]),
      );
      expect(notifyPluginChanged).not.toHaveBeenCalled();
      notify({ started: [], stopped: [keyed] });
      expect(records.map((r) => r.signal.aborted)).toEqual([true, false]);
      await service.setEnabled(id, false);
      expect(records.map((r) => r.signal.aborted)).toEqual([true, true]);
    });
    it("binds app requests to the installed consumer, checks keyed reads and retires scoped streams", async () => {
      const server = await startTestServer({ seedFirstPartyProviders: false });
      const target = server.pluginService;
      const state = {
        loaded: [] as string[],
        calls: [] as unknown[],
        refresh: () => {},
        producers: [] as { id: string; signal: AbortSignal }[],
        event: async () => {},
      };
      vi.stubGlobal("__serviceGraph", state);
      const post = (body: object, headers: Record<string, string> = {}) =>
        fetch(server.baseUrl + "/api/v1/plugins/services/apps", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify(body),
        });
      async function catalog() {
        const response = await post({ kind: "describe" });
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toContain("no-store");
        return appCatalogSchema.parse(await response.json());
      }
      const install = async (id: string, inject: Service[] = [Gate]) => {
        const dir = await artifact(id, describeServices({}), "");
        const file = join(dir, "package.json");
        const pkg = JSON.parse(await readFile(file, "utf8"));
        pkg.bb.app = "./dist/app.js";
        await writeFile(file, JSON.stringify(pkg));
        const dist = join(dir, "dist");
        const meta = JSON.parse(
          await readFile(join(dist, "server.meta.json"), "utf8"),
        );
        await writeFile(
          join(dist, "app.js"),
          'throw Error("not browser startup")',
        );
        await writeFile(
          join(dist, "app.meta.json"),
          JSON.stringify({
            ...meta,
            serviceManifest: describeServices({ inject }),
          }),
        );
        const row = await target.installPath(dir);
        expect(row.status, row.statusDetail ?? id).toBe("running");
        expect(row.app.bundle).not.toHaveProperty("serviceApp");
        return row.app.bundle!.hash;
      };
      try {
        const hash = await install("dashboard");
        expect(await catalog()).toMatchObject([
          { hash, pluginId: "dashboard", servers: [] },
        ]);
        const provider = await installDefinition(
          "remote",
          true,
          `
           const owner=ctx.provide(Gate,{
             running:id=>id.length,
             recheck(input){
               state.calls.push({caller:this.pluginId,user:this.userId,input});
               if(input==="bad-output")return 7;
               return input;
             }
           });
           owner.whileObserved("running",(id,signal)=>{state.producers.push({id,signal})});
           ctx.effect(()=>{
             state.refresh=()=>owner.refresh("running/project_1");
             state.event=()=>owner.emit("idle","live");
           });
        `,
          undefined,
          target,
        );
        expect(provider.status, provider.statusDetail ?? "provider").toBe(
          "running",
        );
        const [app] = await catalog();
        expect(app).toMatchObject({
          pluginId: "dashboard",
          hash,
          servers: [{ providerId: "remote", contract: { id: Gate.id } }],
        });
        expect(app.servers[0].producers).toEqual(["running"]);
        const { binding } = app.servers[0];
        const method = {
          kind: "method" as const,
          binding,
          member: "recheck",
          args: ["once"],
        };
        expect((await post({ ...method, pluginId: "forged" })).status).toBe(
          400,
        );
        expect(
          (await post(method, { "x-bb-plugin-caller": "forged" })).status,
        ).toBe(403);
        expect(
          (await post({ ...method, binding: crypto.randomUUID() })).status,
        ).toBe(422);
        expect((await post({ ...method, member: "running" })).status).toBe(422);
        await expect(
          target.appServices(
            method,
            "different-user",
            new AbortController().signal,
          ),
        ).rejects.toThrow("Stale");
        const read = {
          binding,
          member: "running",
          key: "one",
          args: ["project_1"],
        };
        const batch = await post({
          kind: "state",
          reads: [
            read,
            { ...read, key: "bad", args: ["wrong"] },
            { ...read, key: "two", args: ["project_10"] },
            { ...read, key: "not-read", member: "recheck" },
          ],
        });
        expect(await batch.json()).toEqual([
          { key: "one", data: 9 },
          { key: "bad", error: expect.any(String) },
          { key: "two", data: 10 },
          { key: "not-read", error: expect.any(String) },
        ]);
        expect(
          (await post({ kind: "state", reads: [read, read] })).status,
        ).toBe(422);
        expect(state.calls).toEqual([]);
        expect(await (await post(method)).json()).toEqual({ result: "once" });
        expect(state.calls).toEqual([
          { caller: "dashboard", user: undefined, input: "once" },
        ]);
        expect((await post({ ...method, args: ["bad-output"] })).status).toBe(
          422,
        );
        const watch = {
          kind: "watch",
          targets: [
            { binding, member: "running" },
            { binding, member: "idle" },
          ],
        };
        expect(
          (
            await post({
              ...watch,
              targets: [...watch.targets, { binding, member: "before" }],
            })
          ).status,
        ).toBe(422);
        const cancelled = await target.appServices(
          { kind: "watch", targets: watch.targets },
          getOwnerUserId(server.db),
          new AbortController().signal,
        );
        if (!(cancelled instanceof ReadableStream))
          throw Error("Expected a stream");
        await cancelled.cancel();
        expect(state.producers).toEqual([]);
        const scoped = {
          binding,
          member: "running",
          query: { key: "item-1", args: ["project_1"] },
        };
        const keyed = { kind: "watch" as const, targets: [scoped] };
        expect(
          (await post({ kind: "watch", targets: [scoped, scoped] })).status,
        ).toBe(422);
        expect(
          (
            await post({
              kind: "watch",
              targets: [{ ...scoped, member: "idle" }],
            })
          ).status,
        ).toBe(422);
        const secondStream = await target.appServices(
          keyed,
          getOwnerUserId(server.db),
          new AbortController().signal,
        );
        if (!(secondStream instanceof ReadableStream))
          throw Error("Expected a stream");
        const stream = await post({
          ...watch,
          targets: [scoped, watch.targets[1]],
        });
        expect(stream.status).toBe(200);
        expect(stream.headers.get("content-type")).toContain("ndjson");
        const reader = stream
          .body!.pipeThrough(new TextDecoderStream())
          .getReader();
        let buffer = "";
        const next = async () => {
          while (!buffer.includes("\n")) {
            const result = await reader.read();
            if (result.done) throw Error("Unexpected end of app stream");
            buffer += result.value;
          }
          const index = buffer.indexOf("\n");
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 1);
          return appUpdateSchema.parse(JSON.parse(line));
        };
        try {
          expect(await next()).toEqual({ kind: "ready" });
          await vi.waitFor(() =>
            expect(state.producers.map((p) => p.id)).toEqual(["project_1"]),
          );
          await secondStream.cancel();
          expect(state.producers[0]!.signal.aborted).toBe(false);
          state.refresh();
          expect(await next()).toEqual({
            kind: "update",
            ...watch.targets[0],
            key: scoped.query.key,
            value: "project_1",
          });
          await state.event();
          expect(await next()).toEqual({
            kind: "update",
            ...watch.targets[1],
            value: "live",
          });
          expect((await target.reload("dashboard")).ok).toBe(true);
          expect(state.producers[0]!.signal.aborted).toBe(true);
          expect((await reader.read()).done).toBe(true);
        } finally {
          await reader.cancel();
        }
        expect((await post(method)).status).toBe(422);
        expect((await post(watch)).status).toBe(422);
        const again = (await catalog())[0].servers[0];
        expect(again.binding).not.toBe(binding);
        expect((await catalog())[0].servers[0].binding).toBe(again.binding);
        const second = await install("second-panel");
        expect(second).not.toBe(hash);
        const peer = (await catalog()).find(
          (item) => item.pluginId === "second-panel",
        )!.servers[0];
        expect(peer.binding).not.toBe(again.binding);
        expect((await post({ ...method, binding: peer.binding })).status).toBe(
          200,
        );
        expect(state.calls.at(-1)).toMatchObject({ caller: "second-panel" });
        await target.setEnabled("remote", false);
        expect((await post({ ...method, binding: peer.binding })).status).toBe(
          422,
        );
        expect(
          (await catalog()).every((item) => item.servers.length === 0),
        ).toBe(true);
        target.bindSdk({ baseUrl: server.baseUrl });
        await install("watching", [ServerConnection, HostChanges]);
        const active = (await catalog()).find(
          (x) => x.pluginId === "watching",
        )!;
        const listen = (id: string) => ({
          member: "changed",
          binding: active.servers.find((s) => s.contract.id === id)!.binding,
        });
        const connection = listen(ServerConnection.id);
        const host = listen(HostChanges.id);
        const query = { key: "host-one", args: ["h1"] };
        expect(
          (await post({ kind: "watch", targets: [{ ...connection, query }] }))
            .status,
        ).toBe(422);
        const subscribed = vi.spyOn(server.hub, "subscribe");
        const stream2 = await target.appServices(
          { kind: "watch", targets: [connection, { ...host, query }] },
          getOwnerUserId(server.db),
          new AbortController().signal,
        );
        if (!(stream2 instanceof ReadableStream)) throw Error("Missing stream");
        const events = stream2.getReader();
        const message = async () =>
          appUpdateSchema.parse(
            JSON.parse(new TextDecoder().decode((await events.read()).value)),
          );
        try {
          expect(await message()).toEqual({ kind: "ready" });
          expect(await message()).toMatchObject({
            ...connection,
            value: { state: "connecting" },
          });
          expect(await message()).toMatchObject({
            ...connection,
            value: { state: "connected" },
          });
          await vi.waitFor(() =>
            expect(
              subscribed.mock.calls.map(([, item]) => item),
            ).toContainEqual({ kind: "host-detail", hostId: "h1" }),
          );
          server.hub.notifyHost("h2", ["host-connected"]);
          server.hub.notifyHost("h1", ["host-connected"]);
          expect(await message()).toEqual({
            kind: "update",
            ...host,
            key: query.key,
            value: {
              type: "changed",
              entity: "host",
              id: "h1",
              changes: ["host-connected"],
            },
          });
          await target.setEnabled("watching", false);
          expect((await events.read()).done).toBe(true);
        } finally {
          await events.cancel();
          subscribed.mockRestore();
        }
        await target.setSafeMode(true);
        expect((await post({ kind: "describe" })).status).toBe(422);
        expect(state.calls).toHaveLength(3);
      } finally {
        await target.stop();
        await server.close();
      }
    });
    it("validates installed service calls once with the authenticated owner, never a supplied caller", async () => {
      const server = await startTestServer({ seedFirstPartyProviders: false });
      const state = { calls: [] as unknown[] };
      vi.stubGlobal("__serviceGraph", state);
      const sdk = createNodeBbSdk({ baseUrl: server.baseUrl });
      try {
        const entry = await installDefinition(
          "user-gate",
          true,
          `
          ctx.provide(Gate,{
            running:id=>id.length,
            recheck(input){
              state.calls.push({input,user:this.userId,plugin:this.pluginId});
              if(input==="fail")throw Error("project denied");
              if(input==="invalid")return 123;
              return input;
            },
          });
        `,
          undefined,
          server.pluginService,
        );
        expect(entry.status).toBe("running");
        expect(entry.context?.offers?.[0].calls).toEqual(
          expect.arrayContaining([
            { name: "recheck", kind: "method", input: true, id: false },
            { name: "running", kind: "state", id: true, input: false },
          ]),
        );
        const request = {
          contractId: "dispatch/gate",
          member: "recheck",
          input: "ok",
        };
        const call = sdk.plugins.experimental_callService;
        await expect(call({ ...request, providerId: entry.id })).resolves.toBe(
          "ok",
        );
        expect(state.calls).toEqual([
          { input: "ok", user: getOwnerUserId(server.db), plugin: undefined },
        ]);
        await expect(
          call({
            contractId: request.contractId,
            member: "running",
            id: "project_1",
          }),
        ).resolves.toBe(9);
        for (const patch of [
          { providerId: "changed" },
          { id: "unexpected" },
          { input: false },
          { member: "before" },
          { member: "idle" },
          { contractId: Agents.id, member: "tool" },
          { contractId: Agents.id, member: "configure" },
          { contractId: Providers.id, member: "models" },
          { contractId: Files.id, member: "read" },
          { contractId: Storage.id, member: "sqlite" },
          { contractId: Background.id, member: "service" },
          { contractId: Background.id, member: "schedule" },
          { contractId: "storage/kv", member: "get" },
        ])
          await expect(call({ ...request, ...patch })).rejects.toThrow();
        const post = (body: object, headers: Record<string, string> = {}) =>
          fetch(server.baseUrl + "/api/v1/plugins/services/call", {
            method: "POST",
            headers: { "content-type": "application/json", ...headers },
            body: JSON.stringify(body),
          });
        expect((await post({ ...request, userId: "forged" })).status).toBe(400);
        expect(
          (await post(request, { "x-bb-plugin-caller": "attributed" })).status,
        ).toBe(403);
        expect(state.calls).toHaveLength(1);
        await expect(call({ ...request, input: "fail" })).rejects.toThrow(
          "project denied",
        );
        await expect(call({ ...request, input: "invalid" })).rejects.toThrow(
          "output",
        );
        expect(state.calls).toHaveLength(3);
        await server.pluginService.setSafeMode(true);
        await expect(call(request)).rejects.toThrow("safe mode");
        expect(state.calls).toHaveLength(3);
      } finally {
        await server.pluginService.stop();
        await server.close();
      }
    });
    it("checks integer limits before import, repairs stored values and rejects a whole invalid patch", async () => {
      const state = {
        evaluated: [] as string[],
        starts: 0,
        events: [] as number[],
        read: () => 0,
      };
      vi.stubGlobal("__serviceGraph", state);
      const max = {
        type: "number" as const,
        label: "Maximum active runs",
        integer: { min: 1, max: 32 },
        default: 4,
      };
      const field = { type: "number" as const, label: "Factor", default: 0.5 };
      const row = await installDefinition(
        "runs",
        true,
        `
        const {settings}=ctx;
        ctx.provide(Gate,{running:()=>settings.max,recheck:()=>"ok"});
        ctx.effect(()=>{state.starts++;state.read=()=>settings.max});
        settings.onChange(next=>{state.events.push(next.max)});
      `,
        { max, factor: field },
      );
      expect(row.status, row.statusDetail ?? "runs").toBe("running");
      expect(state.read()).toBe(4);
      const patch = (max: unknown) =>
        service.updateSettings("runs", { max, factor: 0.75 });
      await expect(patch(4.5)).rejects.toThrow("must be a whole number");
      await expect(patch(33)).rejects.toThrow(
        "Maximum active runs must be from 1 through 32",
      );
      await expect(patch(0)).rejects.toThrow("1 through 32");
      expect(state.events).toEqual([]);
      expect(await service.getSettings("runs")).toEqual({
        schema: {
          max: {
            type: "number",
            label: max.label,
            description: "Whole number from 1 through 32.",
            default: 4,
          },
          factor: field,
        },
        values: { max: 4, factor: 0.5 },
      });
      await patch(1);
      await patch(32);
      expect(state.read()).toBe(32);
      expect(state.events).toEqual([1, 32]);
      await service.stop();
      setPluginSettingsValues(db, "runs", { max: "33" });
      service = await restart();
      expect(service.list().find((item) => item.id === "runs")).toMatchObject({
        status: "needs-configuration",
        statusDetail: expect.stringContaining("setting: max"),
      });
      expect(state.evaluated).toEqual(["runs"]);
      expect(state.starts).toBe(1);
      expect(state.read).toThrow();
      expect((await service.getSettings("runs"))?.values).toEqual({
        max: 33,
        factor: 0.75,
      });
      await expect(patch(3.5)).rejects.toThrow("whole number");
      expect(await patch(null)).toMatchObject({ ok: true });
      expect(state.starts).toBe(2);
      expect(service.list().find((item) => item.id === "runs")?.status).toBe(
        "running",
      );
      expect(state.read()).toBe(4);
    });

    it("preserves the retry wait selector across live changes, restart, rejection and reset", async () => {
      const state = {
        evaluated: [] as string[],
        events: [] as string[],
        read: () => "",
      };
      vi.stubGlobal("__serviceGraph", state);
      const field = {
        type: "select" as const,
        label: "Maximum automatic wait",
        options: ["6 hours", "24 hours", "No limit"],
        default: "6 hours",
      };
      const row = await installDefinition(
        "selector",
        true,
        `
        const {settings}=ctx;
        ctx.provide(Gate,{running:()=>0,recheck:()=>settings.maximumWait});
        ctx.effect(()=>{state.read=()=>settings.maximumWait});
        settings.onChange((next,previous)=>{
          state.events.push(previous.maximumWait+" -> "+next.maximumWait);
        });
      `,
        { maximumWait: field },
      );
      expect(row.status, row.statusDetail ?? "selector").toBe("running");
      expect(await service.getSettings("selector")).toMatchObject({
        schema: { maximumWait: field },
        values: { maximumWait: field.default },
      });
      const update = (maximumWait: unknown) =>
        service.updateSettings("selector", { maximumWait });
      const read = state.read;
      expect(read()).toBe("6 hours");
      await expect(update("12 hours")).rejects.toThrow("must be one of");
      expect(read()).toBe("6 hours");
      expect(state.events).toEqual([]);
      await update("24 hours");
      await update("24 hours");
      expect(read()).toBe("24 hours");
      expect(state.events).toEqual(["6 hours -> 24 hours"]);
      expect(state.evaluated).toEqual(["selector"]);
      await service.stop();
      expect(read).toThrow();
      service = await restart();
      expect(state.read()).toBe("24 hours");
      await update("No limit");
      expect(state.read()).toBe("No limit");
      await update(null);
      expect(state.read()).toBe(field.default);
      expect(state.events.slice(-2)).toEqual([
        "24 hours -> No limit",
        "No limit -> 6 hours",
      ]);
    });

    it("waits for setup before import and stages activation-sensitive settings with consumers", async () => {
      const state = {
        loaded: [] as string[],
        evaluated: [] as string[],
        events: [] as string[],
        fail: false,
        read: () => 0,
      };
      vi.stubGlobal("__serviceGraph", state);
      const row = await installDefinition(
        "limits",
        true,
        `
        const {settings}=ctx;
        const gate=ctx.provide(Gate,{
          running:()=>settings.max,
          recheck:()=>settings.region,
        });
        settings.onChange((next,previous)=>{
          state.events.push(previous.max+" -> "+next.max);
        });
        ctx.effect(()=>{
          state.events.push("started "+settings.region);
          state.read=()=>settings.max;
          return ()=>{state.events.push("stopped")};
        });
      `,
        {
          region: {
            type: "string",
            label: "Region",
            required: true,
            restart: true,
          },
          max: { type: "number", label: "Capacity", default: 4 },
        },
      );
      expect(row).toMatchObject({
        status: "needs-configuration",
        hasSettings: true,
        context: {
          state: "waiting",
          waitingReason: "Waiting for setting: region",
          restartSettings: ["region"],
        },
        statusDetail: expect.stringContaining("setting: region"),
      });
      expect(state.evaluated).toEqual([]);
      expect(await service.getSettings("limits")).toMatchObject({
        values: { max: 4 },
        schema: {
          region: { description: expect.stringContaining("restarts") },
        },
      });
      const update = (patch: Record<string, unknown>) =>
        service.updateSettings("limits", patch);
      await expect(update({ region: " " })).rejects.toThrow("Required setting");
      expect(state.evaluated).toEqual([]);
      expect(await update({ region: "first" })).toMatchObject({ ok: true });
      const graph = () =>
        service.list().find((item) => item.id === "limits")?.context;
      expect(graph()).toMatchObject({
        state: "active",
        restartSettings: ["region"],
      });
      expect(graph()).not.toHaveProperty("waitingReason");
      expect(state.evaluated).toEqual(["limits"]);
      await installDefinition(
        "observer",
        false,
        `
        if(state.fail)throw Error("observer refused");
        ctx.effect(()=>{state.events.push("observing")});
      `,
      );
      const original = state.read;
      expect(original()).toBe(4);
      await expect(update({ max: "3", region: "second" })).rejects.toThrow(
        "finite number",
      );
      expect(original()).toBe(4);
      await update({ max: 3 });
      await update({ max: 3 });
      expect(original()).toBe(3);
      expect(state.events.splice(0)).toEqual([
        "started first",
        "observing",
        "4 -> 3",
      ]);
      state.fail = true;
      expect(await update({ max: 7, region: "second" })).toMatchObject({
        ok: false,
        error: expect.stringContaining("observer refused"),
        view: { values: { region: "first", max: 3 } },
      });
      expect(graph()).toMatchObject({
        state: "active",
        restartSettings: ["region"],
      });
      expect(graph()).not.toHaveProperty("waitingReason");
      expect(original()).toBe(3);
      expect(state.events).toEqual([]);
      state.fail = false;
      await update({ region: "second" });
      expect(original).toThrow();
      expect(state.events.splice(0)).toEqual([
        "started second",
        "observing",
        "stopped",
      ]);
      await update({ max: null });
      expect(state.read()).toBe(4);
      expect(state.events).toEqual(["3 -> 4"]);
      await service.stop();
      service = await restart();
      expect(await service.getSettings("limits")).toMatchObject({
        values: { region: "second", max: 4 },
      });
    });

    it("loads separately bundled server definitions and keeps decisions and event delivery scoped", async () => {
      const state = {
        loaded: [] as string[],
        calls: [] as string[],
        clients: new Map<string, ServiceClient<typeof Gate>>(),
        owners: new Map<string, Provider<typeof Gate>>(),
        invalid: false,
      };
      vi.stubGlobal("__serviceGraph", state);
      const bundle = async (id: string, owner: boolean, body: string) => {
        const row = await installDefinition(id, owner, body);
        expect(row.status, row.statusDetail ?? id).toBe(
          owner && id === "replacement" ? "degraded" : "running",
        );
      };
      const provider = `
        const owner=ctx.provide(Gate,{
          running:id=>id.length,
          recheck(input){
            state.calls.push(this.pluginId+":"+input);
            return ctx.pluginId;
          },
        });
        ctx.effect(()=>{state.owners.set(ctx.pluginId,owner)});
      `;
      await bundle("gate", true, provider);
      for (const id of ["one", "two", "three"])
        await bundle(
          id,
          false,
          `
        const gate=ctx.dispatchGate;
        if("emit" in gate||"listeners" in gate||"refresh" in gate)throw Error("provider grant");
        ctx.on("dispatch/gate/before",input=>{
          state.calls.push(ctx.pluginId+":"+input);
          if(state.invalid)return "bad";
          return input===ctx.pluginId?"reject":"wait";
        });
        ctx.on("dispatch/gate/idle",id=>gate.recheck(id));
        ctx.effect(()=>{state.clients.set(ctx.pluginId,gate)});
      `,
        );
      const dispatch = async (input: string) => {
        const decisions = [];
        for (const ask of state.owners.get("gate")!.listeners("before")) {
          const result = await ask(input);
          decisions.push(result);
          if (result === "reject") break;
        }
        return decisions;
      };
      const owner = state.owners.get("gate")!;
      const original = state.clients.get("one")!;
      await expect(original.running("bad")).rejects.toThrow("ID");
      expect(await original.running("project_1")).toBe(9);
      expect(await dispatch("none")).toEqual(["wait", "wait", "wait"]);
      expect(await dispatch("two")).toEqual(["wait", "reject"]);
      expect(state.calls.splice(0)).toEqual([
        "one:none",
        "two:none",
        "three:none",
        "one:two",
        "two:two",
      ]);
      state.invalid = true;
      await expect(dispatch("one")).rejects.toThrow("output");
      state.invalid = false;
      expect(state.calls.splice(0)).toEqual(["one:one"]);
      await owner.emit("idle", "ready");
      expect(state.calls.splice(0)).toEqual([
        "one:ready",
        "two:ready",
        "three:ready",
      ]);
      expect(() => owner.refresh("running/bad")).toThrow("ID");
      const saved = owner.listeners("before")[1];
      await service.setEnabled("two", false);
      await expect(saved("stale")).rejects.toThrow("active");
      expect(await dispatch("none")).toEqual(["wait", "wait"]);
      expect(state.calls.splice(0)).toEqual(["one:none", "three:none"]);
      await bundle("replacement", true, provider);
      await service.useServiceProvider({
        contractId: "dispatch/gate",
        pluginId: "replacement",
      });
      expect(() => original.running("project_1")).toThrow();
      expect(() => owner.listeners("before")).toThrow();
      expect(() => owner.refresh("running")).toThrow();
      await expect(owner.emit("idle", "stale")).rejects.toThrow();
      expect(await state.clients.get("one")!.recheck("new")).toBe(
        "replacement",
      );
      expect(state.calls.splice(0)).toEqual(["one:new"]);
    });

    it("injects the committed model catalog without giving a reader its callbacks or registration handle", async () => {
      const state: {
        loaded: string[];
        client?: ServiceClient<typeof AiServices>;
        calls: string[];
      } = { loaded: [], calls: [] };
      vi.stubGlobal("__serviceGraph", state);
      for (const name of ["second", "first"]) {
        const dir = await writePlugin(workDir, {
          name: "bb-plugin-" + name,
          serverSource: `export default function plugin(bb){
             bb.experimental_aiServices.register({
               id:"helper",displayName:"${name} model",
               complete:async prompt=>{
                 globalThis.__serviceGraph.calls.push("${name}:"+prompt);
                 return 'Title: "${name}"';
               },
             });
          }`,
        });
        expect((await service.installPath(dir)).status).toBe("running");
      }
      const dir = await artifact(
        "ai-reader",
        describeServices({ inject: [AiServices] }),
        'state.client=ctx.get("ai-services");',
      );
      const row = await service.installPath(dir);
      expect(row.status, row.statusDetail ?? "reader").toBe("running");
      const ai = state.client!;
      expect(Object.keys(ai).sort()).toEqual([
        "available",
        "complete",
        "list",
        "select",
        "transcribe",
      ]);
      expect((await ai.list()).services.map((model) => model.pluginId)).toEqual(
        ["first", "second"],
      );
      const task = "thread-title";
      const input = { task, prompt: "sample" } as const;
      expect(ai.available(task)).toBe(true);
      const reply = await ai.complete(input);
      expect(reply).toMatchObject({ ok: true, value: "first" });
      if (!reply.ok) throw Error(reply.message);
      expect(reply.service).toEqual({
        id: "helper",
        pluginId: "first",
        displayName: "first model",
      });
      const selection = {
        mode: "service",
        pluginId: "second",
        serviceId: "helper",
      } as const;
      expect((await ai.select({ task, selection })).selections[task]).toEqual(
        selection,
      );
      expect(await ai.complete(input)).toMatchObject({
        ok: true,
        value: "second",
      });
      await service.setEnabled("second", false);
      expect(await ai.complete(input)).toMatchObject({
        ok: false,
        reason: "unavailable",
      });
      await ai.select({ task, selection: { mode: "off" } });
      expect(ai.available(task)).toBe(false);
      expect(await ai.complete(input)).toMatchObject({
        ok: false,
        reason: "off",
      });
      expect(state.calls).toEqual(["first:sample", "second:sample"]);
      await service.setEnabled("ai-reader", false);
      expect(() => ai.available(task)).toThrow();
    });

    it("rejects an unknown service API before import instead of falling back to a factory", async () => {
      const state = { loaded: [] };
      vi.stubGlobal("__serviceGraph", state);
      const root = await provider("new");
      const path = join(root, "dist", "server.meta.json");
      const meta = JSON.parse(await readFile(path, "utf8"));
      await writeFile(
        path,
        JSON.stringify({ ...meta, serviceApiVersion: "services.2" }),
      );
      expect(await service.installPath(root)).toMatchObject({
        status: "error",
        statusDetail: expect.stringContaining("Unsupported server service API"),
      });
      expect(state.loaded).toEqual([]);
      await writeFile(
        path,
        JSON.stringify({ ...meta, serviceApiVersion: "services.1" }),
      );
      expect(await service.reload("acme")).toMatchObject({ ok: true });
      expect(state.loaded).toEqual(["acme"]);
      await writeFile(
        path,
        JSON.stringify({
          ...meta,
          serviceApiVersion: "services.1",
          serviceManifest: undefined,
        }),
      );
      expect(await service.reload("acme")).toMatchObject({
        ok: false,
        error: expect.stringContaining("serviceManifest"),
      });
      expect(state.loaded).toEqual(["acme"]);
    });
    it("does not evaluate a package claiming a reserved core contract", async () => {
      const state = { loaded: [] };
      vi.stubGlobal("__serviceGraph", state);
      const claims = { ...provides, provides: [{ ...tasks, id: "threads" }] };
      const root = await artifact(
        "copy",
        claims,
        "throw Error('must not run');",
      );
      expect(await service.installPath(root)).toMatchObject({
        status: "error",
        statusDetail: expect.stringContaining("Reserved core"),
      });
      expect(state.loaded).toEqual([]);
    });
  });

  describe("server Context preview", () => {
    const trace: string[] = [];
    const next = (body: string, inject = "{}") => `
      import { definePlugin,legacy,storage,cli } from "@get-bb/plugin-sdk/next";
      export default definePlugin({
        inject: ${inject},
        async apply(ctx) {
          const trace = globalThis.__bbContextTrace;
          ${body}
        }
      });
    `;
    async function install(id: string, serverSource: string) {
      const dir = await writePlugin(workDir, {
        name: "bb-plugin-" + id,
        serverSource,
      });
      return service.installPath(dir);
    }
    const writer = (version: string, extra = "") =>
      next(`
      ctx.provide("writer:text", { async read() { return "${version}" } });
      ctx.effect(() => () => { trace.push("stop ${version}"); });
      ${extra}
    `);
    const reader = next(
      `
      trace.push("read " + await ctx.text.read());
      ctx.effect(() => () => { trace.push("stop reader"); });
      ctx.provide("reader:copy", { async read() {return ctx.text.read()} });
    `,
      '{text: "writer:text"}',
    );
    beforeEach(async () => {
      trace.length = 0;
      vi.stubGlobal("__bbContextTrace", trace);
      const modules = join(workDir, "node_modules", "@get-bb");
      await mkdir(modules, { recursive: true });
      await symlink(
        fileURLToPath(
          new URL("../../../node_modules/@get-bb/plugin-sdk", import.meta.url),
        ),
        join(modules, "plugin-sdk"),
        "junction",
      );
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("publishes only committed hook decisions and revokes stale rechecks", async () => {
      const save = vi.fn<(wake: () => Promise<void>) => void>();
      vi.stubGlobal("__bbSave", save);
      const body = (action: string, extra = "") =>
        next(
          `
        ctx.on("thread/beforePurge",({threadId})=>{
          trace.push(threadId+":"+ctx.pluginId);
          return {action:"${action}"};
        });
        const wake=()=>ctx.threads.queue.recheck();
        globalThis.__bbSave(wake);
        ${extra}
      `,
          '["threads","thread/beforePurge"]',
        );
      await install(
        "earlier",
        `export default bb=>{
        bb.experimental_hooks.on("thread.delete_finalize",()=>({action:"proceed"}));
      }`,
      );
      await install("gate", body("wait"));
      const list = () => service.hooks.listHooks("thread.delete_finalize");
      const ask = async () => {
        const records = list();
        expect(records.map((r) => r.pluginId)).toEqual(["earlier", "gate"]);
        const record = records[1]!;
        return service.hooks.invokeHook(record, "finalize", async () =>
          record.handler({ threadId: "thread", projectId: "project" }),
        );
      };
      expect(await ask()).toEqual({ ok: true, value: { action: "wait" } });
      const wake = save.mock.calls[0]![0];
      const old = list()[1]!.handler;
      const reload = async (source: string) => {
        await writeFile(join(workDir, "bb-plugin-gate", "server.ts"), source);
        return service.reload("gate");
      };
      expect(await reload(body("proceed", "await wake()"))).toMatchObject({
        ok: false,
        error: expect.stringContaining("not active"),
      });
      await expect(save.mock.calls[1]![0]()).rejects.toThrow();
      expect(requestQueueDrain).not.toHaveBeenCalled();
      expect(await ask()).toEqual({ ok: true, value: { action: "wait" } });
      await wake();
      expect(requestQueueDrain).toHaveBeenCalledOnce();
      expect(await reload(body("proceed"))).toMatchObject({ ok: true });
      await expect(wake()).rejects.toThrow();
      expect(() => old({ threadId: "stale", projectId: "project" })).toThrow();
      expect(await ask()).toEqual({ ok: true, value: { action: "proceed" } });
      expect(trace).toEqual(["thread:gate", "thread:gate", "thread:gate"]);
      const latest = save.mock.calls[2]![0];
      await latest();
      await service.setEnabled("gate", false);
      await expect(latest()).rejects.toThrow();
      expect(requestQueueDrain).toHaveBeenCalledTimes(2);
      expect(list().map((r) => r.pluginId)).toEqual(["earlier"]);
    });

    it("runs Context install hooks only after a fresh install, in order with V1 handlers", async () => {
      const source = next(
        `
        const record = label => trace.push(ctx.pluginId + ":" + label);
        ctx.on("plugin/install", async () => {
          await Promise.resolve();
          record("first");
        });
        ctx.legacy.onInstall(() => record("v1"));
        ctx.on("plugin/install", () => record("detached"))();
        ctx.once("plugin/install", () => { throw new Error("ignored failure"); });
        ctx.on("plugin/install", () => record("last"));
      `,
        '["legacy"]',
      );
      const expected = ["installed:first", "installed:v1", "installed:last"];
      expect(await install("installed", source)).toMatchObject({
        id: "installed",
        status: "running",
      });
      expect(trace).toEqual(expected);
      await install("installed", source);
      await service.reload("installed");
      await service.setEnabled("installed", false);
      await service.setEnabled("installed", true);
      expect(trace).toEqual(expected);
      await service.remove("installed");
      await install("installed", source);
      expect(trace).toEqual([...expected, ...expected]);
    });

    it("keeps agent selection and instructions on the owning plugin generation", async () => {
      expect(
        await install(
          "guide",
          next(
            `
        ctx.on("agent/configure",({project})=>({instructions:project.name}));
        ctx.on("agent/instructions",()=> "Guide");
      `,
            '{"agent/configure":"@bb/agent/configure","agent/instructions":"@bb/agent/instructions"}',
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
          next(
            `
        const schema=()=>({type:"object",properties:{id:{type:"number"}}});
        ctx.agents.tool({name:"lookup",description:"Lookup",
          input:{"~standard":{version:1,vendor:"fixture",jsonSchema:{input:schema,output:schema},
            validate(value){return typeof value.id==="number"?{value:value.id}:{issues:[{message:"missing id"}]}}}},
          execute(value,call){trace.push(value+":"+call.callId);return "ok";}
        });
      `,
            '{agents:"@bb/agents"}',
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
          next(
            `
        ctx.provide("models:catalog",{async read(){return ctx.providers.models("codex",{environmentId:"env",selectedModel:"saved"})}});
      `,
            '{providers:"@bb/providers"}',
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
      expect(
        await install(
          "model-reader",
          next("await ctx.catalog.read()", '{catalog:"models:catalog"}'),
        ),
      ).toMatchObject({ status: "running" });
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
          next(
            "globalThis.__captureServerInfo(()=>({appUrl:ctx.server.appUrl,loopbackBaseUrl:ctx.server.loopbackBaseUrl}));",
            '["server"]',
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

    it("binds caller resources before startup without loading an ambient SDK", async () => {
      type Resources = Pick<
        import("@get-bb/plugin-sdk/next").Context<{
          edit: "@bb/systemSettings";
          preferences: "@bb/preferences";
          system: "@bb/system";
          terminals: "@bb/terminals";
          files: "@bb/files";
          hosts: "@bb/hosts";
          projects: "@bb/projects";
          environments: "@bb/environments";
        }>,
        | "edit"
        | "preferences"
        | "system"
        | "terminals"
        | "files"
        | "hosts"
        | "environments"
        | "projects"
      >;
      let bound: Resources | undefined;
      vi.stubGlobal("__captureResources", (ctx: Resources) => {
        bound = ctx;
      });
      expect(
        await install(
          "resources",
          `
        import {systemSettings} from "@get-bb/plugin-sdk/next/system";
        import {definePlugin,preferences,system,terminals,files,hosts,environments,projects} from "@get-bb/plugin-sdk/next";
        export default definePlugin({
          inject:{edit:systemSettings,preferences,system,terminals,files,hosts,environments,projects},
          apply(ctx){globalThis.__captureResources(ctx)}
        });
      `,
        ),
      ).toMatchObject({ status: "running" });
      if (!bound) throw new Error("Resources not available");
      expect(bound).not.toHaveProperty("legacy");
      await expect(bound.hosts.get("host_test")).rejects.toThrow(
        /not available until the server is listening/,
      );
      service.bindSdk({ baseUrl: "http://127.0.0.1:9" });
      const stable = requireApi(service, "resources").sdk;
      const requests: unknown[] = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        requests.push([String(input), init?.method, init?.body]);
        return init?.method === "POST"
          ? Response.json({ message: "refused" }, { status: 409 })
          : Response.json([]);
      });
      await stable.hosts.list({ includeCreating: true });
      await bound.hosts.list({ includeCreating: true });
      const create = {
        projectId: PERSONAL_PROJECT_ID,
        hold: "plugin" as const,
      };
      await expect(
        stable.environments.experimental_create(create),
      ).rejects.toThrow();
      await expect(bound.environments.create(create)).rejects.toThrow();
      expect(requests[2]).toEqual(requests[3]);
      expect(JSON.stringify(requests[2])).toContain("plugin:resources");
      await stable.projects.branches({
        hostId: "host_test",
        projectId: PERSONAL_PROJECT_ID,
      });
      await bound.projects.branches(PERSONAL_PROJECT_ID, {
        hostId: "host_test",
      });
      expect(requests[4]).toEqual(requests[5]);
      const fs = bound.files.onHost("host_test");
      const read = { path: "/repo/a", rootPath: "/repo", ref: "HEAD" };
      await expect(
        stable.files.read({ ...read, hostId: "host_test" }),
      ).rejects.toThrow();
      await expect(fs.read(read)).rejects.toThrow();
      expect(requests[6]).toEqual(requests[7]);
      await stable.terminals.output({
        terminalId: "term_1",
        sinceSeq: 42,
        limitChunks: 8,
      });
      await bound.terminals.output("term_1", { sinceSeq: 42, limitChunks: 8 });
      expect(requests[8]).toEqual(requests[9]);
      await stable.system.config();
      await bound.system.config();
      await stable.system.version({ force: true });
      await bound.system.version({ force: true });
      expect(requests[10]).toEqual(requests[11]);
      expect(requests[12]).toEqual(requests[13]);
      const update = {
        key: "sidebar.sectionOrder" as const,
        value: ["proj_a"],
        expectedRevision: 4,
      };
      await stable.system.uiPreferences.set(update);
      await bound.preferences.set(update);
      await stable.system.updateExperiments({ sidebarPagination: false });
      await bound.edit.updateExperiments({ sidebarPagination: false });
      expect(requests[14]).toEqual(requests[15]);
      expect(requests[16]).toEqual(requests[17]);
      expect(requests).toHaveLength(18);
      expect(requests[1]).toEqual(requests[0]);
      await service.setEnabled("resources", false);
      await expect(bound.hosts.get("host_test")).rejects.toThrow();
      await expect(bound.projects.get(PERSONAL_PROJECT_ID)).rejects.toThrow();
      await expect(fs.read(read)).rejects.toThrow();
      await expect(bound.terminals.restart("term_1")).rejects.toThrow();
      await expect(bound.system.config()).rejects.toThrow();
      await expect(bound.edit.reload()).rejects.toThrow();
      expect(requests).toHaveLength(18);
    });

    it("injects lazy thread access and sends the same requests as the stable SDK", async () => {
      let work: import("@get-bb/plugin-sdk/next").Threads | undefined;
      vi.stubGlobal(
        "__captureThreads",
        (value: import("@get-bb/plugin-sdk/next").Threads) => {
          work = value;
        },
      );
      expect(
        await install(
          "retry-service",
          `
        import {definePlugin,threads} from "@get-bb/plugin-sdk/next";
        export default definePlugin({
          inject:{work:threads},
          apply(ctx){globalThis.__captureThreads(ctx.work)}
        });
      `,
        ),
      ).toMatchObject({ status: "running" });
      if (!work) throw new Error("not bound");
      expect(work).not.toHaveProperty("byId");
      const api = work;
      expect(
        service.list().find((p) => p.id === "retry-service")?.context,
      ).toMatchObject({
        requires: ["@bb/threads"],
        missing: [],
        state: "active",
      });
      await expect(api.queue.list()).rejects.toThrow(
        /not available until the server is listening/,
      );
      service.bindSdk({ baseUrl: "http://127.0.0.1:9" });
      const stable = requireApi(service, "retry-service").sdk.threads;
      const requests: unknown[] = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        requests.push([String(input), init?.method, init?.body]);
        return Response.json(
          init?.method === "GET"
            ? []
            : { id: "created", ok: true, delivery: "sent" },
        );
      });
      const threadId = "thread";
      const options = {
        turnRequestId: "creq_aaaaaaaaaa",
        sendAt: 123,
        reason: "reset",
      };
      const target = { threadId, queuedMessageId: "row" };
      const row = { threadId, id: "row" };
      await stable.retry({ threadId, ...options });
      await stable.queue.list({ threadId });
      await stable.queuedMessages.send({ ...target, mode: "auto" });
      await stable.queuedMessages.delete(target);
      await api.retry(threadId, options);
      await api.queue.list({ threadId });
      await api.queue.send(row);
      await api.queue.cancel(row);
      expect(requests).toHaveLength(8);
      expect(requests.slice(4)).toEqual(requests.slice(0, 4));
      requests.length = 0;
      const spawn = {
        projectId: "project",
        environment: { type: "project-default" as const },
        prompt: "work",
      };
      await stable.spawn(spawn);
      await stable.fork({ sourceThreadId: threadId });
      await stable.get({ threadId });
      await stable.send({
        threadId,
        input: [{ type: "text", text: "work", mentions: [] }],
        mode: "auto",
      });
      await stable.updatePluginMetadata({ threadId, set: { flag: true } });
      await stable.queuedMessages.list({ threadId });
      await stable.interactions.list({ threadId });
      await stable.events.list({ threadId, order: "asc", limit: 10 });
      await stable.experimental_listDescendants({ threadIds: [threadId] });
      const expected = requests.splice(0);
      expect((await api.spawn(spawn)).id).toBe("created");
      expect((await api.fork(threadId)).initial.id).toBe("created");
      await api.get(threadId);
      await api.send(threadId, "work");
      await api.metadata.update(threadId, { set: { flag: true } });
      await api.queue.list(threadId);
      await api.interactions.list(threadId);
      await api.events.list(threadId, { order: "asc", limit: 10 });
      await api.relationships.descendants(threadId);
      expect(requests).toEqual(expected);
      expect(requests[3]).toEqual([
        expect.any(String),
        "POST",
        expect.stringContaining('"originPluginId":"retry-service"'),
      ]);
      requests.length = 0;
      await service.setEnabled("retry-service", false);
      await expect(api.retry(threadId)).rejects.toMatchObject({
        name: "AbortError",
      });
      await expect(api.send(threadId, "late")).rejects.toMatchObject({
        name: "AbortError",
      });
      expect(requests).toHaveLength(0);
    });

    it("waits without blocking boot, unwinds transitively, and remounts once per generation", async () => {
      expect(await install("reader", reader)).toMatchObject({
        status: "degraded",
        statusDetail: expect.stringContaining("writer:text"),
      });
      expect(service.getApi("reader")).toBeUndefined();
      const context = (id: string) =>
        service.list().find((row) => row.id === id)?.context;
      expect(context("reader")).toEqual({
        state: "waiting",
        requires: ["writer:text"],
        missing: ["writer:text"],
        provides: [],
      });
      expect(
        await install(
          "child",
          next(
            `
        trace.push("child "+await ctx.copy.read());
        ctx.effect(() => () => { trace.push("stop child") });
      `,
            '{copy:"reader:copy"}',
          ),
        ),
      ).toMatchObject({ status: "degraded" });
      expect(await install("writer", writer("one"))).toMatchObject({
        status: "running",
      });
      await vi.waitFor(() => expect(trace).toEqual(["read one", "child one"]));
      expect(context("writer")).toEqual({
        state: "active",
        provides: ["writer:text"],
        requires: [],
        missing: [],
      });
      expect(context("reader")).toEqual({
        state: "active",
        provides: ["reader:copy"],
        requires: ["writer:text"],
        missing: [],
      });
      await service.setEnabled("writer", false);
      expect(service.getApi("reader")).toBeUndefined();
      expect(trace.slice(2)).toEqual(["stop child", "stop reader", "stop one"]);
      expect(context("writer")).toBeUndefined();
      expect(context("child")?.missing).toEqual(["reader:copy"]);
      await service.setEnabled("writer", true);
      await vi.waitFor(() =>
        expect(trace.slice(5)).toEqual(["read one", "child one"]),
      );
      await writeFile(
        join(workDir, "bb-plugin-writer", "server.ts"),
        writer("two"),
      );
      expect(await service.reload("writer")).toMatchObject({ ok: true });
      expect(trace.slice(7)).toEqual([
        "read two",
        "child two",
        "stop child",
        "stop reader",
        "stop one",
      ]);
      await service.stop();
      expect(trace.slice(12)).toEqual([
        "stop child",
        "stop reader",
        "stop two",
      ]);
    });

    it("keeps the whole diamond serving until every replacement is ready and rolls back a failed leaf", async () => {
      const gate = createDeferredPromise<void>();
      const entered = createDeferredPromise<void>();
      const probe = {
        gate: gate.promise,
        entered: () => entered.resolve(),
        stops: [] as string[],
      };
      vi.stubGlobal("__diamond", probe);
      const source = (version: string, includeRight = true) =>
        next(`
        const state=globalThis.__diamond;
        ctx.effect(()=>()=>state.stops.push("source:${version}"));
        ctx.provide("source:left",{async read(){return "${version}"}});
        ${includeRight ? 'ctx.provide("source:right",{async read(){return "' + version + '"}});' : ""}
      `);
      await install("source", source("one"));
      for (const side of ["left", "right"])
        await install(
          side,
          next(
            `
        const state=globalThis.__diamond;
        const version=await ctx.input.read();
        ctx.effect(()=>()=>state.stops.push("${side}:"+version));
        ctx.provide("${side}:pass",{async read(){return ctx.input.read()}});
      `,
            `{input:"source:${side}"}`,
          ),
        );
      await install(
        "sink",
        next(
          `
        const state=globalThis.__diamond;
        if("legacy" in ctx || "storage" in ctx || "registry" in ctx || "fiber" in ctx) throw Error("unexpected capability");
        const pair=async()=>[await ctx.a.read(),await ctx.b.read()].join("/");
        const initial=await pair();
        ctx.cli.register({name:"pair",summary:"Read both",async run(){return {exitCode:0,stdout:await pair()}}});
        ctx.effect(()=>()=>state.stops.push("sink:"+initial));
        if(initial==="bad/bad")throw Error("leaf rejected pair");
        if(initial==="two/two"){state.entered();await state.gate}
      `,
          '{a:"left:pass",b:"right:pass",cli}',
        ),
      );
      await install(
        "unrelated",
        next(
          'trace.push("unrelated");ctx.effect(()=>()=>trace.push("stopped"));',
        ),
      );
      const ids = ["source", "left", "right", "sink"];
      const current = () => ids.map((id) => requireApi(service, id));
      const old = current();
      const unrelated = requireApi(service, "unrelated");
      const read = () => service.runCliCommand("sink", ["pair"], {});
      const reload = async (body: string) => {
        await writeFile(join(workDir, "bb-plugin-source", "server.ts"), body);
        return service.reload("source");
      };
      const unchanged = async () => {
        current().forEach((api, i) => expect(api === old[i]).toBe(true));
        expect(await read()).toMatchObject({ stdout: "one/one" });
      };
      await unchanged();
      expect(await reload(source("bad"))).toMatchObject({
        ok: false,
        error: expect.stringContaining("leaf rejected pair"),
      });
      await unchanged();
      expect(probe.stops[0]).toBe("sink:bad/bad");
      expect(probe.stops.slice(1, 3).sort()).toEqual(["left:bad", "right:bad"]);
      expect(probe.stops[3]).toBe("source:bad");
      expect(await reload(source("partial", false))).toMatchObject({
        ok: false,
        error: expect.stringContaining("source:right"),
      });
      await unchanged();
      expect(await reload(next("", '{input:"left:pass"}'))).toMatchObject({
        ok: false,
        error: expect.stringContaining("Cyclic Context"),
      });
      await unchanged();
      const pending = reload(source("two"));
      try {
        await entered.promise;
        await unchanged();
      } finally {
        gate.resolve();
      }
      expect(await pending).toMatchObject({ ok: true });
      current().forEach((api, i) => expect(api === old[i]).toBe(false));
      expect(await read()).toMatchObject({ stdout: "two/two" });
      expect(probe.stops.slice(-4)[0]).toBe("sink:one/one");
      expect(probe.stops.at(-1)).toBe("source:one");
      expect(requireApi(service, "unrelated") === unrelated).toBe(true);
      expect(trace).toEqual(["unrelated"]);
    });

    it("serializes overlapping reloads against the latest committed inputs", async () => {
      const gate = createDeferredPromise<void>();
      const ready = createDeferredPromise<void>();
      vi.stubGlobal("__group", {
        paused: gate.promise,
        entered: () => ready.resolve(),
      });
      const source = (name: string, n: number) =>
        next(`ctx.provide("${name}:count",{async get(){return ${n}}});`);
      for (const name of ["a", "b"]) await install(name, source(name, 1));
      await install(
        "pair",
        next(
          `
        const value=String(await ctx.a.get())+String(await ctx.b.get());
        trace.push(value);
        if(value==="21"){globalThis.__group.entered();await globalThis.__group.paused}
        if(value==="22")throw Error("unavailable pair");
        ctx.cli.register({name:"value",summary:"Read pair",run:()=>({exitCode:0,stdout:value})});
      `,
          '{a:"a:count",b:"b:count",cli}',
        ),
      );
      const read = async () =>
        (await service.runCliCommand("pair", ["value"], {})).stdout;
      const update = async (name: string, n: number) => {
        await writeFile(
          join(workDir, "bb-plugin-" + name, "server.ts"),
          source(name, n),
        );
        return service.reload(name);
      };
      const first = update("a", 2);
      await ready.promise;
      const second = update("b", 2);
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
      expect(await update("b", 3)).toMatchObject({ ok: true });
      expect(await read()).toBe("23");
      expect(trace).toEqual(["11", "21", "22", "23"]);
    });

    it("tracks only committed optional services without remounting or requiring the parent", async () => {
      const contract = `
        import {definePlugin,defineService,local} from "@get-bb/plugin-sdk/next";
        const text={"~standard":{version:1,vendor:"fixture",validate(value){return {value}}}};
        const notices=defineService("source:notices",{read:local()},{events:{changed:text}});
        const trace=globalThis.__bbContextTrace;
      `;
      const source = (version: string) =>
        contract +
        `
        export default definePlugin({inject:["cli"],provides:{notices},apply(ctx){
          ctx.provide("notices",{async read(){return "${version}"}});
          ctx.cli.register({name:"send",summary:"Send",async run(){
            await ctx.emit("notices/changed","sent");
            return {exitCode:0,stdout:"ok"};
          }});
          if("${version}"==="bad")throw Error("rollback");
        }});
      `;
      const save = vi.fn();
      vi.stubGlobal("__bbSave", save);
      await install(
        "observer",
        contract +
          `
        export default definePlugin({apply(ctx){
          trace.push("parent");
          const stop=ctx.inject([notices],child=>{
            trace.push("start");
            globalThis.__bbSave(child.notices.read);
            child.on("notices/changed",async value=>trace.push(value+":"+await child.notices.read()));
            child.once("notices/changed",()=>trace.push("once"));
            return ()=>trace.push("stop:"+child.signal.aborted);
          });
          globalThis.__bbSave(stop);
        }});
      `,
      );
      const parent = requireApi(service, "observer");
      expect(trace).toEqual(["parent"]);
      await install("source", source("one"));
      const send = () => service.runCliCommand("source", ["send"], {});
      const reload = async (version: string) => {
        await writeFile(
          join(workDir, "bb-plugin-source", "server.ts"),
          source(version),
        );
        return service.reload("source");
      };
      const read = save.mock.calls[1][0];
      expect(await read()).toBe("one");
      await send();
      expect(await reload("bad")).toMatchObject({ ok: false });
      await send();
      expect(trace).toEqual([
        "parent",
        "start",
        "sent:one",
        "once",
        "sent:one",
      ]);
      expect(await reload("two")).toMatchObject({ ok: true });
      await expect(read()).rejects.toThrow();
      await send();
      await service.setEnabled("source", false);
      expect(requireApi(service, "observer")).toBe(parent);
      await service.setEnabled("source", true);
      expect(trace.slice(5)).toEqual([
        "stop:true",
        "start",
        "sent:two",
        "once",
        "stop:true",
        "start",
      ]);
      save.mock.calls[0][0]();
      await send();
      await reload("three");
      expect(trace.slice(11)).toEqual(["stop:true"]);
      await service.reload("observer");
      await service.setEnabled("observer", false);
      await send();
      expect(trace.slice(12)).toEqual(["parent", "start", "stop:true"]);
    });

    it("retains exactly one optional binding through repeated reload, rollback and withdrawal", async () => {
      const contract = `
        import {definePlugin,defineService,local} from "@get-bb/plugin-sdk/next";
        const schema={"~standard":{version:1,vendor:"fixture",validate(value){return {value}}}};
        const jobs=defineService("source:jobs",{read:local()},{events:{notice:schema}});
        const hooks=globalThis.__bbStress;
      `;
      const source = (version: number) =>
        contract +
        `
        export default definePlugin({provides:{jobs},apply(ctx){
          ctx.effect(()=>hooks.start("provider",ctx.signal));
          ctx.provide(jobs,{async read(wait){if(wait)await wait;return ${version}}});
          if(${version}<0)throw Error("rejected draft");
          hooks.send=()=>ctx.emit("jobs/notice",${version});
        }});
      `;
      type Read = (wait?: Promise<void>) => Promise<number>;
      const active = new Map<AbortSignal, string>();
      const violations: string[] = [];
      const saved: Read[] = [];
      const notices: number[] = [];
      let unblock: (() => void) | undefined;
      const hooks = {
        start(kind: string, signal: AbortSignal) {
          if (active.has(signal) || signal.aborted)
            violations.push("duplicate start");
          active.set(signal, kind);
          return () => {
            if (kind === "child") unblock?.();
            if (!signal.aborted || !active.delete(signal))
              violations.push("bad teardown");
          };
        },
        save: (read: Read) => saved.push(read),
        notice: (value: number) => notices.push(value),
        send: async () => {
          throw Error("no live source");
        },
      };
      vi.stubGlobal("__bbStress", hooks);
      await install(
        "observer",
        contract +
          `
        export default definePlugin({apply(ctx){
          ctx.effect(()=>hooks.start("observer",ctx.signal));
          ctx.inject([jobs],child=>{
            hooks.save(child.jobs.read);
            child.on("jobs/notice",value=>{hooks.notice(value)});
            return hooks.start("child",child.signal);
          });
        }});
      `,
      );
      let current = 1;
      await install("source", source(current));
      const file = join(workDir, "bb-plugin-source", "server.ts");
      let seed = 0x821;
      const choices = ["replace", "rollback", "withdraw", "consumer"] as const;
      for (let round = 0; round < 6; round++) {
        const actions = [...choices];
        while (actions.length) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          const action = actions.splice((seed >>> 16) % actions.length, 1)[0]!;
          const label = round + ":" + action;
          const count = saved.length;
          const read = saved.at(-1)!;
          const previousSend = hooks.send;
          const gate = createDeferredPromise<void>();
          unblock = () => gate.resolve();
          const pending = read(gate.promise).catch(() => "retired");
          try {
            if (action === "withdraw" || action === "consumer") {
              const id = action === "withdraw" ? "source" : "observer";
              await service.setEnabled(id, false);
              expect([...active.values()], label).toEqual([
                id === "source" ? "observer" : "provider",
              ]);
              await service.setEnabled(id, true);
            } else {
              const version = action === "rollback" ? -1 : current + 1;
              await writeFile(file, source(version));
              expect(await service.reload("source"), label).toMatchObject({
                ok: version > 0,
              });
              if (version > 0) current = version;
              else await writeFile(file, source(current));
            }
          } finally {
            gate.resolve();
            unblock = undefined;
          }
          if (action === "rollback") {
            await expect(pending).resolves.toBe(current);
            expect(saved, label).toHaveLength(count);
            expect(hooks.send).toBe(previousSend);
          } else {
            expect(await pending, label).toBe("retired");
            await expect(read()).rejects.toThrow();
            expect(saved, label).toHaveLength(count + 1);
          }
          expect([...active.values()].sort(), label).toEqual([
            "child",
            "observer",
            "provider",
          ]);
          expect(await saved.at(-1)!(), label).toBe(current);
          await hooks.send();
          expect(notices.splice(0), label).toEqual([current]);
          expect(violations, label).toEqual([]);
        }
      }
      await service.setEnabled("observer", false);
      await hooks.send();
      expect(notices).toEqual([]);
      await service.setEnabled("source", false);
      for (const read of saved) await expect(read()).rejects.toThrow();
      expect(active.size).toBe(0);
      expect(violations).toEqual([]);
    }, 30_000);

    it("routes declared plugin notices only to the committed reader and drops its previous generation", async () => {
      const contract = `
        import {definePlugin,defineService,local} from "@get-bb/plugin-sdk/next";
        const text={"~standard":{version:1,vendor:"fixture",validate(value){return typeof value==="string"?{value}:{issues:[{message:"text required"}]}}}};
        const notices=defineService("source:notices",{read:local()},{events:{changed:text}});
      `;
      const source = (version: string) =>
        contract +
        `
        export default definePlugin({inject:["cli"],provides:{notices},apply(ctx){
          ctx.provide("notices",{async read(){return "${version}"}});
          ctx.cli.register({name:"notice",summary:"Publish",async run(){
            await ctx.emit("notices/changed","${version}");
            return {exitCode:0,stdout:"sent"};
          }});
        }});
      `;
      const reader =
        contract +
        `
        export default definePlugin({inject:[notices],async apply(ctx){
          const value=await ctx.notices.read();
          ctx.on("notices/changed",async input=>globalThis.__bbContextTrace.push(value+":"+input));
          ctx.once("notices/changed",async input=>globalThis.__bbContextTrace.push("once:"+input));
          if(value==="bad")throw Error("failed reader");
        }});
      `;
      await install("source", source("one"));
      await install("reader", reader);
      const send = async () =>
        expect(
          await service.runCliCommand("source", ["notice"], {}),
        ).toMatchObject({ stdout: "sent" });
      await send();
      const reload = async (version: string) => {
        await writeFile(
          join(workDir, "bb-plugin-source", "server.ts"),
          source(version),
        );
        return service.reload("source");
      };
      expect(await reload("bad")).toMatchObject({ ok: false });
      await send();
      expect(await reload("two")).toMatchObject({ ok: true });
      await send();
      await send();
      expect(trace).toEqual([
        "one:one",
        "once:one",
        "one:one",
        "two:two",
        "once:two",
        "two:two",
      ]);
    });

    it("sends one change for exact reads and legacy aliases and ignores a released watch", async () => {
      const save = vi.fn<(refresh: () => void) => void>();
      vi.stubGlobal("__bbSave", save);
      await install(
        "catalog",
        `
        import {definePlugin,defineService,state} from "@get-bb/plugin-sdk/next";
        const schema={"~standard":{version:1,vendor:"fixture",validate(value){return {value}}}};
        const catalog=defineService("catalog:data",{rows:state({method:"rows",input:schema,output:schema})});
        export default definePlugin({apply(ctx){
          ctx.provide(catalog,{rows:{read:async()=>1,watch({refresh}){globalThis.__bbSave(refresh)}}});
        }});
      `,
      );
      const notify = onWatchedTargets.mock.calls[0]![1];
      const target = {
        kind: "plugin-read",
        pluginId: "catalog",
        method: "rows",
        read: { input: "one" },
      } as const;
      notifyPluginChanged.mockClear();
      notify({ started: [target], stopped: [] });
      await vi.waitFor(() =>
        expect(notifyPluginChanged).toHaveBeenCalledExactlyOnceWith("catalog", [
          expect.stringMatching(/^read:rows:/),
        ]),
      );
      const refresh = save.mock.calls[0]![0];
      const tag = notifyPluginChanged.mock.calls[0]![1]![0];
      notifyPluginChanged.mockClear();
      const rpc = requireApi(service, "catalog").rpc;
      refresh();
      rpc.experimental_invalidate(["legacy", "other"]);
      rpc.experimental_invalidate(["legacy"]);
      await vi.waitFor(() =>
        expect(notifyPluginChanged).toHaveBeenCalledExactlyOnceWith("catalog", [
          "legacy",
          "other",
          tag,
        ]),
      );
      notifyPluginChanged.mockClear();
      notify({ started: [], stopped: [target] });
      refresh();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(notifyPluginChanged).not.toHaveBeenCalled();
      rpc.experimental_invalidate(["legacy"]);
      rpc.experimental_invalidateAll();
      await vi.waitFor(() =>
        expect(notifyPluginChanged).toHaveBeenCalledExactlyOnceWith(
          "catalog",
          null,
        ),
      );
    });

    it("sends one frame per subscribed client per refresh burst across reconnects", async () => {
      const save = vi.fn<(refresh: () => void) => void>();
      vi.stubGlobal("__bbSave", save);
      await install(
        "source",
        `
        import {definePlugin,defineService,state} from "@get-bb/plugin-sdk/next";
        const schema={"~standard":{version:1,vendor:"fixture",validate(value){return {value}}}};
        const jobs=defineService("source:jobs",{rows:state({input:schema,output:schema})});
        export default definePlugin({apply(ctx){
          const view=ctx.provide(jobs,{rows:{read:async()=>1}});
          globalThis.__bbSave(()=>view.refresh("rows","selected"));
        }});
      `,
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
                tags: [expect.stringMatching(/^read:jobs.rows:/)],
              });
          }
          hub.subscribe(socket, target);
        }
      } finally {
        for (const socket of clients) hub.unregisterClient(socket);
        notifyPluginChanged.mockReset();
      }
    });

    it("does not expose staged watches, signals or exclusive services from a dependent", async () => {
      await install("writer", writer("one"));
      const old = requireApi(service, "writer");
      await install(
        "listener",
        next(
          `
        const bb=ctx.legacy;
        const schema={"~standard":{version:1,vendor:"fixture",validate(value){return {value}}}};
        const value=await ctx.text.read();
        bb.rpc.register({snapshot:{input:schema,output:schema}},{snapshot:()=>value});
        bb.rpc.experimental_whileWatched("snapshot",async()=>{});
        if(value==="rejected"){
          bb.realtime.publish("change",value);
          throw Error("reject after registration");
        }
        if(value==="exclusive")bb.background.service("work",{async start(){trace.push("started")}});
        ctx.cli.register({name:"notice",summary:"Notify",run(){
          bb.realtime.publish("change",value);
          return {exitCode:0,stdout:value};
        }});
      `,
          '{text:"writer:text",legacy,cli}',
        ),
      );
      const listener = requireApi(service, "listener");
      const path = join(workDir, "bb-plugin-writer", "server.ts");
      expect(onWatchedTargets).toHaveBeenCalledOnce();
      for (const [version, reason] of [
        ["rejected", "reject after registration"],
        ["exclusive", "exclusive host registrations"],
      ] as const) {
        await writeFile(path, writer(version));
        expect(await service.reload("writer")).toMatchObject({
          ok: false,
          error: expect.stringContaining(reason),
        });
        expect(requireApi(service, "writer") === old).toBe(true);
        expect(requireApi(service, "listener") === listener).toBe(true);
        expect(onWatchedTargets).toHaveBeenCalledOnce();
        expect(notifyPluginSignal).not.toHaveBeenCalled();
      }
      expect(trace).not.toContain("started");
      expect(
        await service.runCliCommand("listener", ["notice"], {}),
      ).toMatchObject({ stdout: "one" });
      expect(notifyPluginSignal).toHaveBeenCalledExactlyOnceWith(
        "listener",
        "change",
        "one",
      );
      await writeFile(path, writer("two"));
      expect(await service.reload("writer")).toMatchObject({ ok: true });
      expect(onWatchedTargets).toHaveBeenCalledTimes(2);
      expect(
        await service.runCliCommand("listener", ["notice"], {}),
      ).toMatchObject({ stdout: "two" });
    });

    it("rejects a result that finishes after the Context service changes hands", async () => {
      const saved = vi.fn();
      const gate = createDeferredPromise<void>();
      vi.stubGlobal("__bbSave", saved);
      vi.stubGlobal("__bbGate", gate.promise);
      await install(
        "writer",
        next(`
        ctx.provide("writer:text",{async read(){await globalThis.__bbGate;return "old"}})
      `),
      );
      await install(
        "observer",
        next('globalThis.__bbSave(()=>ctx.get("writer:text")?.read());'),
      );
      const read = saved.mock.calls[0][0];
      const previous = requireApi(service, "writer");
      const result = read().then(
        () => false,
        () => true,
      );
      await writeFile(
        join(workDir, "bb-plugin-writer", "server.ts"),
        writer("new"),
      );
      const change = service.reload("writer");
      try {
        await vi.waitFor(() =>
          expect(requireApi(service, "writer") !== previous).toBe(true),
        );
        expect(await read()).toBe("new");
      } finally {
        gate.resolve();
      }
      expect(await result).toBe(true);
      expect(await change).toMatchObject({ ok: true });
      expect(saved).toHaveBeenCalledOnce();
    });

    it("finishes a suspended consumer's activation before withdrawing its provider", async () => {
      const gate = createDeferredPromise<void>();
      vi.stubGlobal("__bbGate", gate.promise);
      await install(
        "reader",
        next(
          `
        trace.push("start");
        await globalThis.__bbGate;
        trace.push(await ctx.text.read());
        ctx.effect(() => () => trace.push("first"));
        ctx.effect(() => () => trace.push(ctx.signal.aborted ? "second" : "live"));
      `,
          '{text:"writer:text"}',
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
        next('globalThis.__bbSave(ctx.get("writer:text").read);'),
      );
      const read = save.mock.calls[0][0];
      expect(await read()).toBe("one");
      await service.setEnabled("observer", false);
      await expect(read()).rejects.toThrow();
      expect(service.getApi("writer")).toBeDefined();
    });

    it("can upgrade and roll back a live legacy entry without changing its storage identity", async () => {
      const legacy = `export default async function plugin(bb) {
        const trace = globalThis.__bbContextTrace;
        trace.push("legacy " + (await bb.storage.kv.get("value") ?? "initial"));
        await bb.storage.kv.set("value","existing");
        bb.onDispose(() => trace.push("stop legacy"));
      }`;
      await install("writer", legacy);
      await install("reader", reader);
      const previous = service.getApi("writer");
      const path = join(workDir, "bb-plugin-writer", "server.ts");
      await writeFile(path, next("", '{input:"absent:text"}'));
      expect(await service.reload("writer")).toMatchObject({ ok: false });
      expect(service.getApi("writer")).toBe(previous);
      expect(trace).toEqual(["legacy initial"]);
      await writeFile(
        path,
        next(
          `
        ctx.provide("writer:text", { async read() {return ctx.storage.kv.get("value")} });
        ctx.effect(() => () => trace.push("stop preview"));
      `,
          "{storage}",
        ),
      );
      expect(await service.reload("writer")).toMatchObject({ ok: true });
      await vi.waitFor(() =>
        expect(trace).toEqual([
          "legacy initial",
          "stop legacy",
          "read existing",
        ]),
      );
      await writeFile(path, legacy);
      expect(await service.reload("writer")).toMatchObject({ ok: true });
      expect(service.getApi("reader")).toBeUndefined();
      expect(trace.slice(3)).toEqual([
        "legacy existing",
        "stop reader",
        "stop preview",
      ]);
    });

    it("does not expose failed candidates or revive stale service handles", async () => {
      await install("writer", writer("one"));
      await install("reader", reader);
      const observer = await install(
        "observer",
        next(
          `
        const first = ctx.get("writer:text");
        ctx.cli.register({name:"observe",summary:"Observe changes",async run() {
          let before;
          try { before = await first.read() } catch { before = "stale" }
          return {exitCode:0,stdout:before+":"+(await ctx.get("writer:text")?.read() ?? "missing")};
        }});
      `,
          "{cli}",
        ),
      );
      expect(observer.status).toBe("running");
      const run = () => service.runCliCommand("observer", ["observe"], {});
      const path = join(workDir, "bb-plugin-writer", "server.ts");
      await writeFile(
        path,
        writer("bad", 'ctx.provide("writer:text", {async read() {}})'),
      );
      expect(await service.reload("writer")).toMatchObject({
        ok: false,
        error: expect.stringContaining("Duplicate Context"),
      });
      expect(trace).toEqual(["read one", "stop bad"]);
      expect(await run()).toMatchObject({ stdout: "one:one" });
      await writeFile(path, writer("new"));
      await service.reload("writer");
      expect(await run()).toMatchObject({ stdout: "stale:new" });
      await service.setEnabled("writer", false);
      expect(await run()).toMatchObject({ stdout: "stale:missing" });
      expect(service.getApi("observer")).toBeDefined();
    });

    it("uses one service for local injection and explicit RPC, preserving caller and rollback", async () => {
      const server = await startTestServer();
      const plugins = server.pluginService;
      const declaration = `
        import { definePlugin,defineService,local,remote,legacy } from "@get-bb/plugin-sdk/next";
        const schema={"~standard":{version:1,vendor:"fixture",validate(value){return {value}}}};
        const docs=defineService("author:docs",{
          secret:local(), read:remote({input:schema,output:schema,method:"v1.read"})
        });
      `;
      const writerSource =
        declaration +
        `
        export default definePlugin({inject:{legacy},apply(ctx){
          ctx.provide(docs,{
            async secret(){return "private"},
            async read(input,call){
              return call.kind==="local" ? "local:"+input : call.caller;
            }
          });
        }});
      `;
      try {
        plugins.bindSdk({ baseUrl: server.baseUrl });
        const writerDir = await writePlugin(workDir, {
          name: "bb-plugin-author",
          serverSource: writerSource,
        });
        const readerDir = await writePlugin(workDir, {
          name: "bb-plugin-consumer",
          serverSource:
            declaration +
            `
          export default definePlugin({inject:{docs,bb:legacy},apply(ctx){
            const records=ctx.remote.connect(docs);
            ctx.bb.rpc.register({both:{input:schema,output:schema}},{
              async both(){
                return [await ctx.docs.secret(),await ctx.docs.read("a"),await records.read("b")];
              }
            });
          }});
        `,
        });
        expect(await plugins.installPath(readerDir)).toMatchObject({
          status: "degraded",
        });
        const graph = () =>
          plugins.list().find((row) => row.id === "consumer")?.context;
        expect(graph()).toMatchObject({
          requires: ["@bb/legacy", "author:docs"],
          missing: ["author:docs"],
        });
        expect(await plugins.installPath(writerDir)).toMatchObject({
          status: "running",
        });
        await vi.waitFor(() =>
          expect(plugins.getApi("consumer")).toBeDefined(),
        );
        expect(graph()).toMatchObject({
          requires: ["@bb/legacy", "author:docs"],
          missing: [],
        });
        const call = () =>
          requireApi(plugins, "consumer").sdk.plugins.callRpc({
            pluginId: "consumer",
            method: "both",
            input: null,
            outputSchema: z.unknown(),
          });
        expect(await call()).toEqual([
          "private",
          "local:a",
          { kind: "plugin", pluginId: "consumer" },
        ]);
        expect(plugins.getRpcHandler("author", "docs.secret").outcome).not.toBe(
          "found",
        );
        expect(plugins.discoverRpc({ pluginId: "author" })).toEqual([]);
        await writeFile(
          join(writerDir, "server.ts"),
          writerSource.replace(
            "ctx.provide(docs,",
            `
          ctx.legacy.rpc.register({"v1.read":{input:schema,output:schema}},{"v1.read":async()=>"wrong"});
          ctx.provide(docs,
        `,
          ),
        );
        expect(await plugins.reload("author")).toMatchObject({
          ok: false,
          error: expect.stringContaining("already registered"),
        });
        expect(await call()).toEqual([
          "private",
          "local:a",
          { kind: "plugin", pluginId: "consumer" },
        ]);
        await plugins.setEnabled("author", false);
        expect(plugins.getApi("consumer")).toBeUndefined();
        expect(plugins.getRpcHandler("author", "v1.read").outcome).not.toBe(
          "found",
        );
      } finally {
        await server.close();
      }
    });

    it("keeps the forkable Automations contract in sync with Provider Retry", async () => {
      const source = (path: string) =>
        readFile(
          new URL("../../../../../plugins/" + path, import.meta.url),
          "utf8",
        );
      expect(
        await source("automations/src/provider-retry-contract.ts"),
      ).toEqual(await source("provider-retry/src/service-contract.ts"));
    });

    it("profiles installed Provider Retry and keeps a single endpoint after reloads", async () => {
      const id = "provider-retry";
      const start = performance.now();
      const plugin = await service.installOfficialPlugin(id);
      const installMs = performance.now() - start;
      expect(plugin.status).toBe("running");
      const heap = async () => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        globalThis.gc?.();
        return process.memoryUsage().heapUsed;
      };
      const reload = async () => {
        const previous = requireApi(service, id);
        const t = performance.now();
        const result = await service.reload(id);
        const duration = performance.now() - t;
        expect(result).toMatchObject({ ok: true });
        expect(requireApi(service, id) === previous).toBe(false);
        expect(
          service.discoverRpc({ pluginId: id }).map((row) => row.method),
        ).toEqual(["decision.get"]);
        return duration;
      };
      const firstReloadMs = await reload();
      const before = await heap();
      const reloads: number[] = [];
      for (let round = 0; round < 12; round++) reloads.push(await reload());
      const after = await heap();
      const idleStart = performance.now();
      const cpu = process.cpuUsage();
      await new Promise<void>((resolve) => setTimeout(resolve, 200));
      const { user, system } = process.cpuUsage(cpu);
      const idleMs = performance.now() - idleStart;
      reloads.sort((a, b) => a - b);
      console.log(
        "Provider Retry profile",
        JSON.stringify({
          installMs,
          firstReloadMs,
          warmReloads: reloads.length,
          medianReloadMs: (reloads[5]! + reloads[6]!) / 2,
          forcedGc: typeof globalThis.gc === "function",
          maxReloadMs: reloads.at(-1),
          heapBeforeBytes: before,
          heapAfterBytes: after,
          idleMs,
          idleCpuMs: (user + system) / 1000,
        }),
      );
    }, 30_000);

    it("serves the same stored Provider Retry decision through Context, the legacy RPC and CLI", async () => {
      const id = "provider-retry";
      expect(await service.installOfficialPlugin(id)).toMatchObject({
        status: "running",
      });
      const diagnostic = {
        requestId: "request",
        observedAt: 123,
        availability: { kind: "not-routed" },
        decision: { kind: "decline", reason: "not-retryable" },
      };
      await requireApi(service, id).storage.kv.set(
        "decision:thread",
        diagnostic,
      );
      expect(
        await install(
          "local-reader",
          next(`
        trace.push((await ctx.get("provider-retry:decisions").getDecision("thread")).requestId)
      `),
        ),
      ).toMatchObject({ status: "running" });
      expect(trace).toEqual(["request"]);
      const optional = requireApi(service, "local-reader");
      expect(
        await install(
          "retry-client",
          next(
            `
        const request=(await ctx.retry.getDecision("thread")).requestId;
        trace.push("required "+request);
      `,
            '{retry:"provider-retry:decisions"}',
          ),
        ),
      ).toMatchObject({ status: "running" });
      const required = requireApi(service, "retry-client");
      expect(await service.reload(id)).toMatchObject({ ok: true });
      expect(requireApi(service, "retry-client") === required).toBe(false);
      expect(requireApi(service, "local-reader") === optional).toBe(true);
      expect(trace).toEqual([
        "request",
        "required request",
        "required request",
      ]);
      expect(service.discoverRpc({ pluginId: id })).toMatchObject([
        {
          method: "decision.get",
          inputSchema: {
            properties: { threadId: { type: "string", minLength: 1 } },
          },
          outputSchema: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
          },
        },
      ]);
      const rpc = service.getRpcHandler(id, "decision.get");
      if (rpc.outcome !== "found") throw new Error("Missing decision.get");
      expect(
        await service.invokeRpcHandler(
          rpc.owner,
          "decision.get",
          rpc.value,
          { threadId: "thread" },
          { kind: "plugin", pluginId: "workflows" },
          { id: getOwnerUserId(db) },
          null,
        ),
      ).toEqual({ ok: true, result: diagnostic });
      const result = await service.runCliCommand(
        id,
        ["explain", "thread", "--json"],
        {},
      );
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        threadId: "thread",
        diagnostic,
      });
    });

    it("rejects cycles and foreign namespaces, and never restarts a disabled waiter", async () => {
      await install("reader", reader);
      expect(
        await install("writer", next("", '{text:"reader:copy"}')),
      ).toMatchObject({
        status: "error",
        statusDetail: expect.stringContaining("Cyclic Context"),
      });
      expect(await install("other", writer("bad"))).toMatchObject({
        status: "error",
        statusDetail: expect.stringContaining("another plugin"),
      });
      await service.setEnabled("reader", false);
      await writeFile(
        join(workDir, "bb-plugin-writer", "server.ts"),
        writer("only"),
      );
      await service.reload("writer");
      await service.stop();
      expect(trace).toEqual(["stop only"]);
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
      expect(requireApi(plugins, "caller").sdk.plugins).not.toHaveProperty(
        "experimental_useServiceProvider",
      );
      expect(requireApi(plugins, "caller").sdk.plugins).not.toHaveProperty(
        "experimental_callService",
      );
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
