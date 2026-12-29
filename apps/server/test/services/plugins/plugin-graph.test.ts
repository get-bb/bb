import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import {
  getOwnerUserId,
  installedPlugins,
  setExperiments,
  setPluginSettingsValues,
  type DbConnection,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import type { Logger } from "@bb/logger";
import type { PluginServiceCallRequest } from "@bb/server-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAiServices } from "../../../src/services/ai/ai-services.js";
import {
  createPluginService,
  type PluginService,
  type PluginServiceDeps,
} from "../../../src/services/plugins/plugin-service.js";
import { PluginHostArtifactRegistry } from "../../../src/services/plugins/plugin-host-artifact-registry.js";
import { createNoopTelemetryService } from "../../../src/services/system/telemetry.js";
import { NotificationHub } from "../../../src/ws/hub.js";
import {
  seedHost,
  seedProjectWithSource,
  seedThread,
} from "../../helpers/seed.js";
import { testLogger } from "../../helpers/test-app.js";

const contracts = `
  import { z } from "zod";
  import { defineService, event, hook, local, method, state } from "@get-bb/plugin";
  export const Notes = defineService("notes", {
    get: state({ id: z.string(), output: z.string().nullable() }),
    count: state({ output: z.number() }),
    add: method({ input: z.object({ text: z.string().min(1) }), output: z.number(), alias: "addNote" }),
    whoami: method({ output: z.string() }),
    added: event(z.object({ text: z.string() })),
    beforeAdd: hook({ input: z.object({ text: z.string() }), output: z.object({ ok: z.boolean() }) }),
  });
  export const Clock = defineService("clock", { now: method({ output: z.string() }) });
  export const Gated = defineService("gated", { ping: method({ output: z.string() }) });
  export const Sensor = defineService(
    "clock/sensor",
    { read: method({ id: z.string(), input: z.object({ unit: z.string() }), output: z.number() }) },
    { on: "host" },
  );
`;
const head = `
  import { definePlugin } from "@get-bb/plugin/server";
  import * as core from "@get-bb/plugin";
  import { Clock, Gated, Notes, Sensor } from "./contracts.ts";
  const trace = globalThis.__bbTrace;
`;
const clock = (time: string, extra = "") => `${head}
  export default definePlugin({
    provides: [Clock],
    apply(ctx) {
      ctx.provide(Clock, { now: () => "${time}" });
      ctx.effect(() => { trace.push("start ${time}"); return () => { trace.push("stop ${time}"); }; });
      ${extra}
    },
  });
`;
const at = (version: string, source: string) =>
  source
    .replace(
      "export default",
      `const Versioned = { ...Clock, version: "${version}" }; export default`,
    )
    .replaceAll("[Clock]", "[Versioned]")
    .replace("(Clock,", "(Versioned,");
const clockReader = `${head}
  export default definePlugin({
    inject: [Clock],
    async apply(ctx) {
      trace.push("read " + await ctx.clock.now());
      ctx.effect(() => { globalThis.__bbRead = () => ctx.clock.now(); });
    },
  });
`;
const notes = `${head}
  export default definePlugin({
    provides: [Notes],
    apply(ctx) {
      const list = [];
      const provided = ctx.provide(Notes, (caller) => ({
        get: (id) => list[Number(id)] ?? null,
        count: () => list.length,
        async add({ text }, call) {
          for (const ask of provided.listeners("beforeAdd")) {
            const { ok } = await ask({ text });
            trace.push(ask.plugin + " says " + ok);
            if (!ok) return -1;
          }
          list.push(text);
          trace.push(call.plugin + " added " + text);
          provided.refresh("count");
          provided.refresh("get", String(list.length - 1));
          await provided.emit("added", { text });
          return list.length;
        },
        whoami: () => caller.plugin,
      }));
      globalThis.__bbProvided = provided;
    },
  });
`;

describe("plugin service graph", () => {
  let db: DbConnection;
  let workDir: string;
  let service: PluginService;
  const trace: string[] = [];
  const callPluginHost = vi.fn<
    NonNullable<PluginServiceDeps["callPluginHost"]>
  >(async () => 21);
  const requestQueueDrain = vi.fn<() => void>();

  function start() {
    return createPluginService({
      aiServices: createAiServices({ changed: () => {} }),
      telemetry: createNoopTelemetryService(),
      db,
      pluginHostArtifacts: new PluginHostArtifactRegistry(),
      requestQueueDrain,
      sharedPorts: {
        declareSharedPorts: vi.fn(),
        validateSharedPortDeclaration: (_host, ports) => [...ports],
        replaceDeclarationsForOwner: vi.fn(),
        clearDeclarationsForOwner: vi.fn(),
      },
      ensureSharedPortTunnel: vi.fn(),
      hub: {
        getDaemonSessionIdForHost: () => null,
        notifyPluginChanged: vi.fn(),
        onWatchedTargets: () => () => {},
        notifyPluginSignal: vi.fn(() => 0),
        notifySystem: () => {},
      },
      logger: testLogger as unknown as Logger,
      dataDir: join(workDir, "data"),
      appVersion: "0.9.0",
      bundledPlugins: [],
      getAppUrl: () => "https://bb.example.test",
      loadTimeoutMs: 2000,
      callPluginHost,
      disposePluginHost: vi.fn(async () => undefined),
    });
  }
  async function call(request: PluginServiceCallRequest) {
    const target = service.serviceRequest(request);
    if ("problem" in target) return target.problem;
    const found = service.getRpcHandler("any", target.method);
    if (found.outcome !== "found") return found.outcome;
    const outcome = await service.invokeRpcHandler(
      found.owner,
      target.method,
      found.value,
      target.input,
      { kind: "client" },
      { id: getOwnerUserId(db) },
      null,
    );
    return outcome.ok ? outcome.result : outcome.error.code;
  }
  async function write(
    id: string,
    source: string,
    host?: string,
    packageJson: object = {},
  ) {
    const dir = join(workDir, id);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "bb-plugin-" + id,
        version: "0.1.0",
        type: "module",
        bb: {
          name: id,
          description: "Graph fixture.",
          branding: { icon: "Zap" },
          server: "./server.ts",
          ...(host === undefined ? {} : { host: "./host.ts" }),
        },
        ...packageJson,
      }),
    );
    await writeFile(join(dir, "contracts.ts"), contracts);
    await writeFile(join(dir, "server.ts"), source);
    if (host !== undefined) await writeFile(join(dir, "host.ts"), host);
    return dir;
  }
  async function install(id: string, source: string, host?: string) {
    return service.installPath(await write(id, source, host));
  }
  async function update(id: string, source: string) {
    await write(id, source);
    return service.reload(id);
  }
  const clockService = () =>
    service.listServices().find(({ id }) => id === "clock");
  const status = (id: string) => {
    const plugin = service.list().find((entry) => entry.id === id);
    const state = plugin?.context?.state;
    return [
      plugin?.status !== "error" && state !== undefined && state !== "active"
        ? state
        : plugin?.status,
      plugin?.statusDetail ?? null,
    ];
  };
  const stub = <T>(name: string) =>
    Reflect.get(globalThis, name) as (...args: unknown[]) => T;

  beforeEach(async () => {
    trace.length = 0;
    callPluginHost.mockClear();
    requestQueueDrain.mockClear();
    db = createMigratedConnection();
    workDir = await mkdtemp(join(tmpdir(), "bb-plugin-graph-"));
    for (const name of ["__bbTrace", "__bbRead", "__bbProvided", "__bbCtx"])
      vi.stubGlobal(name, name === "__bbTrace" ? trace : undefined);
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
    service = start();
  });
  afterEach(async () => {
    await service.stop();
    vi.unstubAllGlobals();
    await rm(workDir, { recursive: true, force: true });
  });

  it("waits for a service by name, starts when it arrives and stops when it goes", async () => {
    await install("reader", clockReader);
    expect(status("reader")).toEqual(["waiting", "Waiting for clock"]);
    await install("clock", clock("noon"));
    await vi.waitFor(() => expect(status("reader")[0]).toBe("running"));
    expect(trace).toEqual(["start noon", "read noon"]);
    await service.setEnabled("clock", false);
    expect(status("reader")).toEqual(["waiting", "Waiting for clock"]);
    expect(trace.at(-1)).toBe("stop noon");
  });

  it("lets any plugin provide a service and restarts consumers on the user's choice", async () => {
    await install("sundial", clock("sun"));
    await install("reader", clockReader);
    expect(trace).toEqual(["start sun", "read sun"]);
    await install("hourglass", clock("sand"));
    expect(service.listServices()).toEqual([
      expect.objectContaining({
        id: "clock",
        plugins: ["hourglass", "sundial"],
        active: "sundial",
      }),
    ]);
    expect(status("hourglass")[0]).toBe("standby");
    trace.length = 0;
    expect(await service.useProvider("clock", "hourglass")).toBeNull();
    await vi.waitFor(() => expect(status("reader")[0]).toBe("running"));
    expect(trace).toContain("read sand");
    expect(status("sundial")).toEqual([
      "standby",
      "On standby: clock is provided by hourglass",
    ]);
    await install("clock", clock("official"));
    expect(status("clock")[0]).toBe("standby");
    expect(await service.useProvider("clock", null)).toBeNull();
    await vi.waitFor(async () =>
      expect(await stub<Promise<string>>("__bbRead")()).toBe("official"),
    );
  });

  it("keeps the user's choice after a restart", async () => {
    await install("clock", clock("official"));
    await install("hourglass", clock("sand"));
    expect(status("hourglass")[1]).toBe(
      "On standby: clock is provided by clock",
    );
    await service.useProvider("clock", "hourglass");
    await service.stop();
    service = start();
    await service.start();
    expect(service.listServices().filter(({ id }) => id === "clock")).toEqual([
      {
        id: "clock",
        on: "server",
        version: "1.0",
        plugins: ["clock", "hourglass"],
        description: null,
        core: false,
        active: "hourglass",
        selected: "hourglass",
        members: [
          {
            name: "now",
            kind: "method",
            description: null,
            id: false,
            inputSchema: null,
            outputSchema: expect.objectContaining({ type: "string" }),
          },
        ],
      },
    ]);
  });

  it("keeps every old version when an update breaks a consumer", async () => {
    await install("clock", clock("one"));
    await install("reader", clockReader);
    const before = service.getApi("clock");
    await update(
      "reader",
      clockReader.replace(
        "trace.push(",
        `if (await ctx.clock.now() === "two") throw new Error("cannot read two"); trace.push(`,
      ),
    );
    trace.length = 0;
    await update("clock", clock("two"));
    expect(status("clock")[1]).toContain("cannot read two");
    expect(service.getApi("clock")).toBe(before);
    expect(await stub<Promise<string>>("__bbRead")()).toBe("one");
    expect(trace).toEqual([]);
  });

  it("delivers events and hooks only to injected listeners, in install order", async () => {
    await install("notes", notes);
    const listener = (answer: boolean) => `${head}
      export default definePlugin({ inject: [Notes], apply(ctx) {
        ctx.on("notes/beforeAdd", () => ({ ok: ${answer} }));
        ctx.on("notes/added", ({ text }) => { trace.push(ctx.pluginId + " saw " + text); });
        globalThis.__bbCtx = ctx;
      } });`;
    await install("zeta", listener(true));
    await install("alpha", listener(true));
    await install(
      "loner",
      `${head} export default definePlugin({ apply(ctx) { ctx.on("notes/added", () => {}); } });`,
    );
    expect(status("loner")[1]).toContain(
      'Cannot listen to "notes/added". Add the service that declares it to inject.',
    );
    const ctx = Reflect.get(globalThis, "__bbCtx") as {
      notes: { add(input: { text: string }): Promise<number> };
      storage: unknown;
    };
    expect(await ctx.notes.add({ text: "hi" })).toBe(1);
    expect(trace).toEqual([
      "zeta says true",
      "alpha says true",
      "alpha added hi",
      "zeta saw hi",
      "alpha saw hi",
    ]);
    await expect(ctx.notes.add({ text: "" })).rejects.toThrow("notes.add");
    expect(() => ctx.storage).toThrow(
      "ctx.storage is not available. Add its contract to inject.",
    );
    trace.length = 0;
    await update("zeta", listener(false));
    const current = Reflect.get(globalThis, "__bbCtx") as typeof ctx;
    expect(await current.notes.add({ text: "no" })).toBe(-1);
    expect(trace).toEqual(["zeta says false"]);
  });

  it("holds an event sent during apply until the version is live, and drops one from a replaced version", async () => {
    await install("notes", notes);
    await install(
      "listener",
      `${head} export default definePlugin({ inject: [Notes], apply(ctx) {
        ctx.on("notes/added", ({ text }) => { trace.push("saw " + text); });
      } });`,
    );
    const emitter = () =>
      Reflect.get(globalThis, "__bbProvided") as {
        emit(name: string, payload: { text: string }): Promise<void>;
      };
    const old = emitter();
    await update(
      "notes",
      notes.replace(
        "globalThis.__bbProvided = provided;",
        `globalThis.__bbProvided = provided;
         provided.emit("added", { text: "early" });
         trace.push("applied");`,
      ),
    );
    await vi.waitFor(() => expect(trace).toEqual(["applied", "saw early"]));
    await old.emit("added", { text: "late" });
    await emitter().emit("added", { text: "now" });
    expect(trace).toEqual(["applied", "saw early", "saw now"]);
  });

  it("follows state and tells callers apart", async () => {
    await install("notes", notes);
    await install(
      "reader",
      `${head} export default definePlugin({ inject: [Notes], apply(ctx) { globalThis.__bbCtx = ctx; } });`,
    );
    const { notes: api } = Reflect.get(globalThis, "__bbCtx") as {
      notes: {
        whoami(): Promise<string>;
        count(): {
          getSnapshot(): unknown;
          subscribe(run: () => void): () => void;
        };
        add(input: { text: string }): Promise<number>;
      };
    };
    expect(await api.whoami()).toBe("reader");
    const count = api.count();
    const stop = count.subscribe(() => {});
    await vi.waitFor(() =>
      expect(count.getSnapshot()).toEqual({ status: "ready", data: 0 }),
    );
    await api.add({ text: "a" });
    await vi.waitFor(() =>
      expect(count.getSnapshot()).toEqual({ status: "ready", data: 1 }),
    );
    stop();
  });

  it("routes calls from outside to the active provider, and keeps V1 names", async () => {
    await install("notes", notes);
    expect(await call({ service: "notes", member: "count" })).toBe(0);
    expect(
      await call({ service: "notes", member: "add", input: { text: "x" } }),
    ).toBe(1);
    expect(await call({ service: "notes", member: "get", id: "0" })).toBe("x");
    expect(await call({ service: "notes", member: "whoami" })).toBe("bb");
    expect(
      await call({ service: "notes", member: "add", input: { text: "" } }),
    ).toBe("invalid_input");
    expect(await call({ service: "notes", member: "nope" })).toBe(
      '"notes" has no method or state named "nope". It has: get, count, add, whoami.',
    );
    expect(await call({ service: "notes", member: "count", id: "0" })).toBe(
      '"notes.count" takes no id',
    );
    expect(service.getRpcHandler("notes", "addNote").outcome).toBe("found");
  });

  it("lets a preview plugin pass one object to a member that takes an id now", async () => {
    await install(
      "shelf",
      `${head}
        import { z } from "zod";
        const Shelf = core.defineService("shelf", {
          find: core.state({
            id: z.string(),
            input: z.object({ row: z.number() }),
            output: z.string(),
            alias: { method: "find", id: "bookId" },
          }),
        }, { formerly: { "shelf:reader": { find: "find" } } });
        export default definePlugin({
          provides: [Shelf],
          apply(ctx) {
            ctx.provide(Shelf, { find: (id, { row }) => id + " in row " + row });
          },
        });
      `,
    );
    await install(
      "preview",
      `
        import { definePlugin, defineService, local } from "@get-bb/plugin-sdk/next";
        export default definePlugin({
          inject: { shelf: defineService("shelf:reader", { find: local() }) },
          async apply(ctx) {
            globalThis.__bbTrace.push(await ctx.shelf.find({ bookId: "b1", row: 2 }));
          },
        });
      `,
    );
    expect(status("preview")).toEqual(["running", null]);
    expect(trace).toEqual(["b1 in row 2"]);
  });

  it("waits for a required setting, and applies again when one changes", async () => {
    await install(
      "keyed",
      `${head} export default definePlugin({
        settings: {
          apiKey: { type: "string", label: "Key", required: true },
          size: { type: "number", label: "Size", default: 1 },
        },
        apply(ctx) {
          trace.push(ctx.settings.apiKey + ":" + ctx.settings.size);
          ctx.effect(() => () => { trace.push("stop " + ctx.settings.size); });
          if (ctx.settings.size > 5) throw new Error("too big");
        },
      });`,
    );
    expect(status("keyed")).toEqual(["waiting", "Waiting for setting apiKey"]);
    await service.updateSettings("keyed", { apiKey: "k" });
    expect(status("keyed")[0]).toBe("running");
    await service.updateSettings("keyed", { size: 2 });
    expect(trace).toEqual(["k:1", "k:2", "stop 1"]);
    await service.updateSettings("keyed", { size: 9 });
    expect(status("keyed")).toEqual([
      "running",
      expect.stringContaining("too big"),
    ]);
    expect(trace).toEqual(["k:1", "k:2", "stop 1", "k:9"]);
  });

  it("answers the cleanup of a version that ended, and nothing after it", async () => {
    await install(
      "ends",
      `${head} export default definePlugin({
        inject: [core.Server],
        apply(ctx) {
          const dataDir = () => typeof ctx.server.dataDir;
          globalThis.__bbDataDir = dataDir;
          ctx.effect(() => () => { trace.push("cleanup " + dataDir()); });
        },
      });`,
    );
    const dataDir = stub<string>("__bbDataDir");
    expect(dataDir()).toBe("string");
    await service.setEnabled("ends", false);
    expect(trace).toEqual(["cleanup string"]);
    expect(() => dataDir()).toThrow(/abort/iu);
  });

  it("changes a live setting in place", async () => {
    await install(
      "steady",
      `${head} export default definePlugin({
        settings: {
          limit: { type: "number", label: "Limit", default: 1, live: true },
          mode: { type: "string", label: "Mode", default: "a" },
        },
        apply(ctx) {
          trace.push("apply " + ctx.settings.limit + ctx.settings.mode);
          ctx.effect(() => () => { trace.push("stop " + ctx.settings.limit + ctx.settings.mode); });
        },
      });`,
    );
    await service.updateSettings("steady", { limit: 7 });
    expect(trace).toEqual(["apply 1a"]);
    await service.updateSettings("steady", { mode: "b" });
    expect(trace).toEqual(["apply 1a", "apply 7b", "stop 7a"]);
  });

  it("lets a plugin save its own live settings, and no others", async () => {
    await install(
      "saver",
      `${head} export default definePlugin({
        settings: {
          limit: { type: "number", label: "Limit", default: 1, live: true },
          mode: { type: "string", label: "Mode", default: "a" },
        },
        async apply(ctx) {
          ctx.onSettingsChange(() => trace.push("changed " + ctx.settings.limit));
          await ctx.saveSettings({ limit: 3 });
          trace.push("saved " + ctx.settings.limit);
          await ctx.saveSettings({ limit: null });
          trace.push("reset " + ctx.settings.limit);
          await ctx.saveSettings({ mode: "b" }).catch((error) => trace.push(error.message));
        },
      });`,
    );
    expect(trace).toEqual([
      "changed 3",
      "saved 3",
      "changed 1",
      "reset 1",
      'A plugin can only save its own live settings. Add live: true to "mode".',
    ]);
  });

  it("uses the default for a stored setting that the plugin no longer accepts", async () => {
    setPluginSettingsValues(db, "strict", { limit: "0" });
    await install(
      "strict",
      `${head} export default definePlugin({
        settings: { limit: { type: "number", label: "Limit", default: 3, schema: {
          "~standard": { version: 1, vendor: "test", validate: (value) =>
            value > 0 ? { value } : { issues: [{ message: "too small" }] } },
        } } },
        apply(ctx) { trace.push(ctx.settings.limit); },
      });`,
    );
    expect(trace).toEqual([3]);
  });

  it("starts no plugin that was removed or turned off while bb was starting", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal("__bbGate", () => gate);
    await install(
      "a-slow",
      `${head}
        export default definePlugin({
          async apply() {
            if (globalThis.__bbHold) await globalThis.__bbGate();
          },
        });
      `,
    );
    await install("clock", clock("kept"));
    await install(
      "off",
      clock("off").replaceAll("Clock", "Gated").replaceAll("now:", "ping:"),
    );
    await service.stop();
    trace.length = 0;

    vi.stubGlobal("__bbHold", true);
    service = start();
    const starting = service.start();
    await vi.waitFor(() => expect(status("a-slow")[0]).toBe("starting"));
    await service.remove("clock");
    await service.setEnabled("off", false);
    release();
    await starting;

    expect(trace).toEqual([]);
    expect(clockService()).toBeUndefined();
    expect(status("off")).toEqual(["disabled", null]);
  });

  it("starts nothing of an entry whose experiment is off, running or waiting", async () => {
    const gated = `${head} export default definePlugin({
      experiment: "bbHarness",
      inject: [Clock],
      settings: { limit: { type: "number", label: "Limit", default: 3 } },
      provides: [Gated],
      apply(ctx) { ctx.provide(Gated, { ping: () => "pong" }); trace.push("on"); },
    });`;
    const settings = async () =>
      Object.keys((await service.getSettings("gated"))?.schema ?? {});
    const toggle = async (on: boolean) => {
      setExperiments(db, { bbHarness: on });
      await service.experimentsChanged();
    };
    await install("gated", gated);
    expect(status("gated")).toEqual(["running", null]);
    expect(await settings()).toEqual([]);

    await toggle(true);
    expect(status("gated")[0]).toBe("waiting");
    expect(await settings()).toEqual(["limit"]);

    await toggle(false);
    await install("clock", clock("noon"));
    expect(status("gated")).toEqual(["running", null]);
    expect(trace).not.toContain("on");

    await toggle(true);
    expect(trace.at(-1)).toBe("on");
    await install(
      "uses",
      `${head} export default definePlugin({ inject: [Gated], apply() {} });`,
    );
    expect(status("uses")).toEqual(["running", null]);
    await toggle(false);
    expect(status("uses")[0]).toBe("waiting");
    expect(status("gated")).toEqual(["running", null]);
  });

  it("sets up optional services as they come and go", async () => {
    await install(
      "maybe",
      `${head} export default definePlugin({ optional: [Clock], apply(ctx) {
        ctx.inject([Clock], (child) => {
          trace.push("with clock");
          child.effect(() => () => { trace.push("child effect ends"); });
          return () => { trace.push("without clock"); };
        });
      } });`,
    );
    expect(status("maybe")).toEqual(["running", null]);
    expect(trace).toEqual([]);
    await install("clock", clock("noon"));
    await vi.waitFor(() => expect(trace).toContain("with clock"));
    await service.setEnabled("clock", false);
    await vi.waitFor(() =>
      expect(trace).toEqual(
        expect.arrayContaining(["without clock", "child effect ends"]),
      ),
    );
    expect(status("maybe")).toEqual(["running", null]);
  });

  it("gives core services the same names as plugin services", async () => {
    await install(
      "limit",
      `${head} export default definePlugin({
        inject: [core.Threads, core.Storage, core.Cli],
        apply(ctx) {
          ctx.on("threads/idle", ({ thread }) => { trace.push("idle " + thread.id); ctx.threads.recheckQueue(); });
          ctx.on("threads/beforeDispatch", () => ({ action: "wait", reason: "full" }));
          ctx.storage.kv.set("a", 1);
          ctx.cli.register({ name: "limit", summary: "Limit", run: async () => ({ exitCode: 0, stdout: "ok" }) });
        },
      });`,
    );
    expect(status("limit")).toEqual(["running", null]);
    const deps = { db, hub: new NotificationHub() };
    const { project } = seedProjectWithSource(deps, {
      hostId: seedHost(deps).id,
    });
    const thread = seedThread(deps, {
      projectId: project.id,
      environmentId: null,
      status: "idle",
    });
    service.events.emitThreadIdle(thread as never);
    await vi.waitFor(() => expect(trace).toEqual(["idle " + thread.id]));
    expect(requestQueueDrain).toHaveBeenCalled();
    const [hook] = service.hooks.listHooks("message.dispatch");
    expect(await hook?.handler({} as never)).toEqual({
      action: "wait",
      reason: "full",
    });
    expect(
      await service.runCliCommand("limit", [], { cwd: workDir } as never),
    ).toMatchObject({ stdout: "ok" });
  });

  it("refuses to replace a core service from outside bb", async () => {
    await expect(
      install(
        "coup",
        `${head} export default definePlugin({ provides: [core.Threads], apply(ctx) { ctx.provide(core.Threads, {}); } });`,
      ).then(() => status("coup")[1]),
    ).resolves.toContain(
      'Only a plugin that ships with bb can provide "threads"',
    );
  });

  it("refuses the bb-only parts in a plugin installed from elsewhere", async () => {
    const plugin = (uses: string) => `${head}
      import { PluginUse, Sdk } from "@get-bb/plugin/bb-only";
      export default definePlugin({ ${uses}, apply(ctx) {
        trace.push("applied");
        ctx.inject([PluginUse], () => void trace.push("counted"));
      } });`;
    await install("own", plugin("inject: [Sdk], optional: [PluginUse]"));
    expect(status("own")).toEqual(["running", null]);
    await vi.waitFor(() => expect(trace).toEqual(["applied", "counted"]));

    const publish = (id: string) =>
      db
        .update(installedPlugins)
        .set({ sourceKind: "git" })
        .where(eq(installedPlugins.id, id))
        .run();
    publish("own");
    await service.reload("own").catch(() => {});
    expect(status("own")[1]).toContain(
      '"sdk" is only for plugins that ship with bb',
    );
    trace.length = 0;
    await install("copy", plugin("optional: [PluginUse]"));
    publish("copy");
    trace.length = 0;
    await service.reload("copy");
    expect(status("copy")).toEqual(["running", null]);
    expect(trace).toEqual(["applied"]);
  });

  it("names a dependency cycle instead of waiting forever", async () => {
    await install(
      "clock",
      `${head} export default definePlugin({ inject: [Notes], provides: [Clock], apply(ctx) { ctx.provide(Clock, { now: () => "" }); } });`,
    );
    await install(
      "notes",
      `${head} export default definePlugin({ inject: [Clock], provides: [Notes], apply() {} });`,
    );
    expect(status("notes")[1]).toContain("notes → clock → notes");
  });

  it("calls the owner's machine worker with the machine first", async () => {
    await install(
      "clock",
      `${head} export default definePlugin({ inject: [Sensor], apply(ctx) { globalThis.__bbRead = (...args) => ctx.clockSensor.read(...args); } });`,
      `export default () => {};`,
    );
    expect(status("clock")).toEqual(["running", null]);
    expect(
      await stub<Promise<number>>("__bbRead")("host-1", "cpu", { unit: "C" }),
    ).toBe(21);
    expect(callPluginHost.mock.calls[0]![0]).toMatchObject({
      hostId: "host-1",
      method: "svc.clock.sensor.read",
      input: { id: "cpu", input: { unit: "C" } },
    });
    await expect(
      stub<Promise<number>>("__bbRead")(undefined, "cpu", { unit: "C" }),
    ).rejects.toThrow("needs a machine id first");
    const read = {
      service: "clock/sensor",
      member: "read",
      id: "cpu",
      input: { unit: "F" },
    };
    expect(await call({ ...read, hostId: "host-2" })).toBe(21);
    expect(callPluginHost.mock.calls[1]![0]).toMatchObject({
      hostId: "host-2",
      input: { id: "cpu", input: { unit: "F" } },
    });
    expect(await call(read)).toContain("needs a machine id");
    const gone = service.getRpcHandler("clock", "svc.clock.now");
    if (gone.outcome !== "found") throw new Error(gone.outcome);
    expect(
      await service.invokeRpcHandler(
        gone.owner,
        "svc.clock.now",
        gone.value,
        null,
        { kind: "client" },
        { id: getOwnerUserId(db) },
        null,
      ),
    ).toEqual({
      ok: false,
      error: {
        code: "not_found",
        message: '"clock" is not available right now',
      },
    });
  });

  describe("contract versions", () => {
    it("waits for a version that fits, whichever plugin provides it", async () => {
      await install("sundial", at("2.1", clock("sun")));
      await install("reader", at("2.2", clockReader));
      expect(status("reader")).toEqual([
        "waiting",
        "Waiting for clock ^2.2 (found 2.1)",
      ]);
      await update("reader", at("1.0", clockReader));
      expect(status("reader")[1]).toBe("Waiting for clock ^1.0 (found 2.1)");
      await update("reader", at("2.0", clockReader));
      expect(status("reader")[0]).toBe("running");
      expect(clockService()).toMatchObject({ version: "2.1" });
    });

    it("refuses an update or a choice that would stop a running plugin", async () => {
      await install("clock", at("1.4", clock("one")));
      await install("hourglass", at("1.0", clock("sand")));
      await install("reader", at("1.2", clockReader));
      await update("clock", at("2.0", clock("two")));
      expect(status("clock")[1]).toContain(
        "reader: Waiting for clock ^1.2 (found 2.0)",
      );
      expect(await service.useProvider("clock", "hourglass")).toContain(
        "reader: Waiting for clock ^1.2 (found 1.0)",
      );
      expect(clockService()?.active).toBe("clock");
      expect(await stub<Promise<string>>("__bbRead")()).toBe("one");
    });

    it("leaves an optional service out until its version fits", async () => {
      await install("clock", at("1.0", clock("noon")));
      await install(
        "reader",
        `${head}
          const Newer = { ...Clock, version: "1.1" };
          export default definePlugin({
            optional: [Newer],
            apply(ctx) {
              ctx.inject([Newer], () => { trace.push("with clock"); });
            },
          });`,
      );
      expect(status("reader")).toEqual([
        "running",
        "Not using clock ^1.1 (found 1.0)",
      ]);
      expect(trace).toEqual(["start noon"]);
      await update("clock", at("1.1", clock("noon")));
      await vi.waitFor(() => expect(trace).toContain("with clock"));
      expect(status("reader")).toEqual(["running", null]);
    });
  });

  describe("several providers and no choice", () => {
    async function restart(inUse?: null) {
      await service.stop();
      if (inUse === null)
        setPluginSettingsValues(db, "@bb/services-in-use", { clock: null });
      trace.length = 0;
      service = start();
      await service.start();
    }

    it("waits and asks when the provider in use goes away", async () => {
      await install("clock", clock("official"));
      await install("sundial", clock("sun"));
      await install("hourglass", clock("sand"));
      await install("reader", clockReader);
      await service.setEnabled("clock", false);
      expect(status("reader")).toEqual([
        "waiting",
        "Waiting for clock (choose hourglass or sundial)",
      ]);
      expect(status("sundial")).toEqual([
        "standby",
        "On standby: hourglass and sundial provide clock. Choose one with bb plugin use clock <plugin-id>",
      ]);
      expect(clockService()).toMatchObject({
        active: null,
        plugins: ["hourglass", "sundial"],
      });
      expect(await service.useProvider("clock", "sundial")).toBeNull();
      await vi.waitFor(() => expect(status("reader")[0]).toBe("running"));
      expect(trace.at(-1)).toBe("read sun");
    });

    it("starts the last one left without a choice", async () => {
      await install("clock", clock("official"));
      await install("sundial", clock("sun"));
      await install("hourglass", clock("sand"));
      await install("reader", clockReader);
      await service.setEnabled("clock", false);
      await service.setEnabled("hourglass", false);
      await vi.waitFor(() => expect(status("reader")[0]).toBe("running"));
      expect(trace.at(-1)).toBe("read sun");
    });

    it("keeps the provider in use after a restart, whatever loads first", async () => {
      await install("sundial", clock("sun"));
      await install("hourglass", clock("sand"));
      await install("reader", clockReader);
      await restart();
      expect(trace).toEqual(["start sun", "read sun"]);
      expect(clockService()).toMatchObject({
        active: "sundial",
        selected: null,
      });
    });

    it("never lets the load order choose", async () => {
      await install("sundial", clock("sun"));
      await install("hourglass", clock("sand"));
      await install("reader", clockReader);
      await restart(null);
      expect(trace).toEqual([]);
      expect(status("reader")[1]).toBe(
        "Waiting for clock (choose hourglass or sundial)",
      );
      await service.setEnabled("hourglass", false);
      await restart(null);
      expect(trace).toEqual(["start sun", "read sun"]);
    });

    it("tells the app which services run, and which plugin provides each", async () => {
      const provided = () =>
        Object.fromEntries(
          service
            .shellSummary()
            .plugins.map(({ id, provides }) => [
              id,
              provides?.map(({ id: name, version }) => `${name} ${version}`),
            ]),
        );
      await install("clock", at("1.1", clock("official")));
      await install("sundial", clock("sun"));
      expect(provided()).toEqual({ clock: ["clock 1.1"], sundial: [] });
      await service.useProvider("clock", "sundial");
      expect(provided()).toEqual({ clock: [], sundial: ["clock 1.0"] });
      await service.setEnabled("sundial", false);
      await vi.waitFor(() =>
        expect(provided()).toEqual({ clock: ["clock 1.1"], sundial: [] }),
      );
    });

    it("goes back to the provider that was in use before a choice", async () => {
      await install("sundial", clock("sun"));
      await install("hourglass", clock("sand"));
      await install("reader", clockReader);
      await service.useProvider("clock", "hourglass");
      expect(await service.useProvider("clock", null)).toBeNull();
      expect(clockService()?.active).toBe("sundial");
    });
  });

  describe("failures while the graph changes", () => {
    function failWrites(owner: string) {
      db.$client.exec(
        "CREATE TRIGGER fail_selection BEFORE INSERT ON plugin_settings " +
          "WHEN NEW.plugin_id = '" +
          owner +
          "' " +
          "BEGIN SELECT RAISE(ABORT, 'disk full'); END",
      );
      return () => db.$client.exec("DROP TRIGGER fail_selection");
    }

    it("keeps the provider in use when the user's choice cannot be saved", async () => {
      await install("clock", clock("official"));
      await install("sundial", clock("sun"));
      await install("reader", clockReader);
      trace.length = 0;
      const repair = failWrites("@bb/services");
      expect(await service.useProvider("clock", "sundial")).toContain(
        "disk full",
      );
      expect(clockService()).toMatchObject({ active: "clock", selected: null });
      expect(status("clock")[0]).toBe("running");
      expect(status("reader")[0]).toBe("running");
      expect(await stub<Promise<string>>("__bbRead")()).toBe("official");
      expect(trace).not.toContain("start sun");
      expect(trace).not.toContain("stop official");

      repair();
      expect(await service.useProvider("clock", "sundial")).toBeNull();
      await vi.waitFor(async () =>
        expect(await stub<Promise<string>>("__bbRead")()).toBe("sun"),
      );
      expect(clockService()).toMatchObject({
        active: "sundial",
        selected: "sundial",
      });
    });

    it("runs a plugin even when bb cannot remember that it is in use", async () => {
      const repair = failWrites("@bb/services-in-use");
      await install("clock", clock("noon"));
      await install("reader", clockReader);
      expect(status("clock")[0]).toBe("running");
      expect(status("reader")[0]).toBe("running");
      expect(trace).toEqual(["start noon", "read noon"]);
      repair();
    });

    it("ends a call to a provider that is replaced while it runs", async () => {
      await install(
        "clock",
        clock("slow").replace(
          'now: () => "slow"',
          "now: () => new Promise(() => {})",
        ),
      );
      await install(
        "reader",
        clockReader.replace('trace.push("read " + await ctx.clock.now());', ""),
      );
      const pending = stub<Promise<string>>("__bbRead")();
      const ended = expect(pending).rejects.toThrow();
      await update("clock", clock("fast"));
      await ended;
      await vi.waitFor(async () =>
        expect(await stub<Promise<string>>("__bbRead")()).toBe("fast"),
      );
    });

    it("hears every setting listener when one of them fails", async () => {
      const unhandled = vi.fn();
      process.on("unhandledRejection", unhandled);
      try {
        await install(
          "steady",
          `${head} export default definePlugin({
            settings: { limit: { type: "number", label: "Limit", default: 1, live: true } },
            apply(ctx) {
              ctx.onSettingsChange(() => { throw new Error("bad listener"); });
              ctx.onSettingsChange(async () => { throw new Error("bad async listener"); });
              ctx.onSettingsChange(() => { trace.push("heard " + ctx.settings.limit); });
            },
          });`,
        );
        await service.updateSettings("steady", { limit: 2 });
        await vi.waitFor(() => expect(trace).toEqual(["heard 2"]));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        process.off("unhandledRejection", unhandled);
      }
    });
  });

  describe("random changes", () => {
    const names = ["a", "b", "c"] as const;
    const ids = ["a", "b", "p1", "p2", "p3", "p4"] as const;
    interface Shape {
      provides: string[];
      inject: string[];
      fails: boolean;
    }
    const sourceOf = (id: string, { provides, inject, fails }: Shape) => `
      import { z } from "zod";
      import { defineService, method } from "@get-bb/plugin";
      import { definePlugin } from "@get-bb/plugin/server";
      const make = (id) => defineService(id, { who: method({ output: z.string() }) });
      const services = { a: make("a"), b: make("b"), c: make("c") };
      const world = globalThis.__bbWorld;
      export default definePlugin({
        inject: ${JSON.stringify(inject)}.map((id) => services[id]),
        provides: ${JSON.stringify(provides)}.map((id) => services[id]),
        async apply(ctx) {
          const mine = "${id}#" + ++world.next;
          for (const id of ${JSON.stringify(provides)})
            ctx.provide(services[id], { who: () => mine });
          for (const id of ${JSON.stringify(inject)}) await ctx[id].who();
          if (${fails}) throw new Error("planned failure");
          ctx.effect(() => {
            const entry = {
              id: "${id}",
              mine,
              read: () => Promise.all(${JSON.stringify(inject)}.map((id) => ctx[id].who())),
            };
            world.live.add(entry);
            return () => { world.live.delete(entry); };
          });
        },
      });
    `;

    function generator(seed: number) {
      let state = seed;
      return (limit: number) => {
        state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
        return (state >>> 8) % limit;
      };
    }

    it.each([1, 2, 3, 4, 5, 6])(
      "keeps one live version of each plugin, bound to the active providers (seed %i)",
      async (seed) => {
        const random = generator(seed * 7919);
        const some = <T>(values: readonly T[]) =>
          values[random(values.length)]!;
        const world = {
          next: 0,
          live: new Set<{
            id: string;
            mine: string;
            read(): Promise<string[]>;
          }>(),
        };
        vi.stubGlobal("__bbWorld", world);
        const installed = new Set<string>();
        const log: string[] = [];

        async function settled() {
          const plugins = service.list();
          const state = (id: string) =>
            plugins.find((plugin) => plugin.id === id)?.context?.state;
          const services = service.listServices();
          const active = (name: string) =>
            services.find(({ id }) => id === name)?.active ?? null;
          for (const plugin of plugins) {
            const live = [...world.live].filter(({ id }) => id === plugin.id);
            expect([plugin.id, live.length]).toEqual([
              plugin.id,
              plugin.context?.state === "active" ? 1 : 0,
            ]);
            if (plugin.context?.state === "waiting")
              expect(plugin.context.missing).not.toEqual([]);
          }
          const versionOf = (id: string) =>
            [...world.live].find((entry) => entry.id === id)?.mine;
          for (const entry of world.live) {
            const needs = plugins.find(({ id }) => id === entry.id)!.context!
              .requires;
            for (const name of needs) {
              const provider = active(name);
              expect([entry.id, name, provider && state(provider)]).toEqual([
                entry.id,
                name,
                "active",
              ]);
            }
            expect([entry.id, (await entry.read()).sort()]).toEqual([
              entry.id,
              needs.map((name) => versionOf(active(name)!)!).sort(),
            ]);
          }
          for (const {
            id,
            selected,
            active: provider,
            plugins: offered,
          } of services) {
            if (selected !== null && offered.includes(selected))
              expect([id, provider]).toEqual([id, selected]);
          }
        }

        async function change() {
          const id = some(ids);
          const roll = random(12);
          if (!installed.has(id) || roll < 4) {
            const shape: Shape = {
              provides: [],
              inject: [],
              fails: random(8) === 0,
            };
            for (const name of names) {
              const part = random(5);
              if (part === 0 || id === name) shape.provides.push(name);
              else if (part === 1) shape.inject.push(name);
            }
            log.push("write " + id + " " + JSON.stringify(shape));
            const dir = await write(id, sourceOf(id, shape));
            if (installed.has(id)) await service.reload(id);
            else {
              await service.installPath(dir).catch(() => {});
              if (service.list().some((plugin) => plugin.id === id))
                installed.add(id);
            }
          } else if (roll < 7) {
            const on = random(3) !== 0;
            log.push((on ? "enable " : "disable ") + id);
            await service.setEnabled(id, on);
          } else if (roll < 10) {
            const name = some(names);
            const plugin = random(4) === 0 ? null : id;
            log.push("use " + name + " " + String(plugin));
            await service.useProvider(name, plugin);
          } else if (roll < 11) {
            log.push("reload " + id);
            await service.reload(id);
          } else {
            log.push("restart");
            await service.stop();
            expect(world.live.size).toBe(0);
            service = start();
            await service.start();
          }
        }

        for (let step = 0; step < 60; step++) {
          if (step % 5 === 4) {
            const restartFree = async () => {
              const id = some(ids);
              if (!installed.has(id)) return;
              const on = random(2) === 0;
              log.push("(at once) " + (on ? "enable " : "disable ") + id);
              await service.setEnabled(id, on);
            };
            await Promise.all([restartFree(), restartFree(), restartFree()]);
          } else await change();
          try {
            await vi.waitFor(settled, { timeout: 2000, interval: 5 });
          } catch (error) {
            throw new Error(
              "seed " +
                seed +
                " step " +
                step +
                "\n" +
                log.slice(-12).join("\n") +
                "\n" +
                JSON.stringify(
                  service
                    .list()
                    .map(({ id, status, statusDetail, context }) => ({
                      id,
                      status,
                      statusDetail,
                      context,
                    })),
                  null,
                  1,
                ),
              { cause: error },
            );
          }
        }
      },
      60_000,
    );
  });

  it("explains a service that apply forgot to provide", async () => {
    await install(
      "clock",
      `${head} export default definePlugin({ provides: [Clock], apply() {} });`,
    );
    expect(status("clock")[1]).toContain(
      '"clock" is listed in provides, but apply never provided it',
    );
  });
});
