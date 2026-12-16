import { fileURLToPath } from "node:url";
import { mkdtemp, mkdir, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import { describeServices } from "@get-bb/plugin";
import { Threads } from "@get-bb/plugin/threads";
import { Storage } from "@get-bb/plugin/storage";
import { Background } from "@get-bb/plugin/background";
import { createDeferredPromise } from "@bb/test-helpers";
import { CronExpressionParser } from "cron-parser";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  claimPluginScheduledRun,
  getInstalledPlugin,
  listPluginSchedules,
  pluginSchedules,
  type DbConnection,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import type { Logger } from "@bb/logger";
import { createAiServiceRegistry } from "../../../src/services/ai/ai-service-registry.js";
import {
  createPluginService,
  type PluginService,
} from "../../../src/services/plugins/plugin-service.js";
import { testLogger } from "../../helpers/test-app.js";
import { createNoopTelemetryService } from "../../../src/services/system/telemetry.js";

const logger = testLogger as unknown as Logger;

function sweepSchedules(
  db: DbConnection,
  service: PluginService,
  now: number,
): Promise<void> {
  return service.dueScheduleSweep(now).run({ db, logger }, now);
}

async function writePlugin(
  dir: string,
  options: {
    name: string;
    serverSource: string;
    jobs?: true;
    checkpoint?: boolean;
  },
): Promise<string> {
  const rootDir = join(dir, options.name);
  await mkdir(rootDir, { recursive: true });
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({
      name: options.name,
      version: "0.1.0",
      bb: {
        name: "Background fixture",
        description: "Background plugin fixture.",
        branding: { icon: "Zap" },
        server: options.jobs ? "./dist/server.js" : "./server.ts",
      },
    }),
  );
  await writeFile(join(rootDir, "server.ts"), options.serverSource);
  if (options.jobs) {
    const toolchain = await resolvePluginBuildToolchain(dir, {
      onFetchStart() {
        throw Error("Expected workspace toolchain");
      },
    });
    await buildPluginServer(rootDir, "0.9.0", toolchain, {
      validatedConfig: {
        serverEntry: join(rootDir, "server.ts"),
        packageName: options.name,
        pluginVersion: "0.1.0",
      },
      serviceManifest: describeServices({
        inject: options.checkpoint
          ? [Background, Storage, Threads]
          : [Background],
      }),
      runtimeImports: Object.fromEntries(
        ["server", "background", "storage", "threads"].map((name) => [
          "@get-bb/plugin/" + name,
          {
            path: fileURLToPath(
              new URL(
                "../../../../../packages/plugin/src/" + name + ".ts",
                import.meta.url,
              ),
            ),
          },
        ]),
      ),
    });
  }
  return rootDir;
}

function setNextRunAt(
  db: DbConnection,
  pluginId: string,
  name: string,
  nextRunAt: number,
): void {
  db.update(pluginSchedules)
    .set({ nextRunAt })
    .where(
      and(
        eq(pluginSchedules.pluginId, pluginId),
        eq(pluginSchedules.name, name),
      ),
    )
    .run();
}

const globals = globalThis as Record<string, unknown>;

describe("plugin background services", () => {
  let db: DbConnection;
  let workDir: string;
  let service: PluginService;

  beforeEach(async () => {
    db = createMigratedConnection();
    workDir = await mkdtemp(join(tmpdir(), "bb-plugin-bg-test-"));
    service = createPluginService({
      aiServices: createAiServiceRegistry(),
      telemetry: createNoopTelemetryService(),
      db,
      hub: {
        getDaemonSessionIdForHost: () => null,
        notifyPluginChanged: () => {},
        onWatchedTargets: () => () => {},
        notifyPluginSignal: () => 0,
        notifySystem: () => {},
      },
      logger,
      dataDir: join(workDir, "data"),
      appVersion: "0.9.0",
      loadTimeoutMs: 2000,
      serviceStopTimeoutMs: 100,
      serviceRestartBaseMs: 5,
    });
  });

  afterEach(async () => {
    await service.stop();
    await rm(workDir, { recursive: true, force: true });
  });

  function jobs(body: string) {
    return writePlugin(workDir, {
      name: "bb-plugin-jobs",
      jobs: true,
      serverSource: `
        import {definePlugin} from "@get-bb/plugin/server";
        import {Background} from "@get-bb/plugin/background";
        export default definePlugin({
          inject:[Background],
          apply(ctx){
            const state=globalThis.__jobs;
            const jobs=ctx.background;
            ${body}
          },
        });
      `,
    });
  }
  it("supervises service graph jobs and a durable non-overlapping schedule without publishing drafts", async () => {
    const state = { starts: 0, trace: [] as string[], late: () => {}, tick: 0 };
    vi.stubGlobal("__jobs", state);
    const declaration = `
      state.late=()=>jobs.service("late",()=>{});
      jobs.service("sync",async run=>{
        const n=++state.starts;
        state.trace.push("start "+n);
        run.effect(()=>async()=>{
          await new Promise(done=>setTimeout(done,5));
          state.trace.push(run.signal.aborted?"stop "+n:"leak");
        });
        if(n===1)throw Error("test crash");
        await run.sleep();
      });
      jobs.schedule("tick","*/5 * * * *",async run=>{
        state.tick++;
        run.effect(()=>()=>{state.trace.push("tick stop")});
        await run.sleep(60000);
      });
   `;
    try {
      const row = await service.installPath(await jobs(declaration));
      expect(row.status, row.statusDetail ?? "jobs").toBe("running");
      await vi.waitFor(() =>
        expect(state.trace).toEqual(["start 1", "stop 1", "start 2"]),
      );
      const active = () => service.list().find((item) => item.id === "jobs");
      expect(active()).toMatchObject({
        services: [{ name: "sync", state: "running" }],
        schedules: [{ name: "tick", cron: "*/5 * * * *" }],
      });
      const next = active()?.schedules[0]?.nextRunAt;
      const late = state.late;
      expect(late).toThrow(/activation/);
      for (const invalid of [
        'jobs.service("sync",()=>{})',
        'jobs.service("not valid",()=>{})',
        'jobs.schedule("extra","not cron",()=>{})',
        'jobs.schedule("bad","0 * * * *",null)',
        'jobs.schedule("bad",null,()=>{})',
        'jobs.schedule("tick","0 * * * *",()=>{})',
        'jobs.service("other",()=>{},null)',
        'jobs.service("other",null)',
        'jobs.schedule("extra","0 * * * *",()=>{});throw Error("refused")',
      ]) {
        await jobs(declaration + invalid);
        expect((await service.reload("jobs")).ok).toBe(false);
        expect(state.trace).toHaveLength(3);
        expect(active()?.schedules.map((item) => item.name)).toEqual(["tick"]);
        expect(active()?.services).toEqual([
          { name: "sync", state: "running" },
        ]);
      }
      await jobs(declaration);
      expect(await service.reload("jobs")).toMatchObject({ ok: true });
      expect(state.trace).toEqual([
        "start 1",
        "stop 1",
        "start 2",
        "stop 2",
        "start 3",
      ]);
      expect(late).toThrow();
      expect(active()?.schedules[0]?.nextRunAt).toBe(next);
      for (let i = 0; i < 2; i++) {
        setNextRunAt(db, "jobs", "tick", Date.now() - 60000);
        await sweepSchedules(db, service, Date.now());
      }
      expect(state.tick).toBe(1);
      await service.setEnabled("jobs", false);
      expect(state.trace.slice(5).sort()).toEqual(["stop 3", "tick stop"]);
      expect(state.late).toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("lets the last live attempt checkpoint synchronously but rejects writes after withdrawal", async () => {
    const state = { trace: [] as string[], write: () => {} };
    vi.stubGlobal("__checkpoint", state);
    const build = (refuse = false) =>
      writePlugin(workDir, {
        name: "bb-plugin-checkpoint",
        jobs: true,
        checkpoint: true,
        serverSource: `
        import {definePlugin} from "@get-bb/plugin/server";
        import {Threads} from "@get-bb/plugin/threads";
        import {Storage} from "@get-bb/plugin/storage";
        import {Background} from "@get-bb/plugin/background";
        export default definePlugin({
          inject:[Background,Storage,Threads],
          apply(ctx){
            const state=globalThis.__checkpoint;
            const db=ctx.storage.sqlite(["CREATE TABLE saved(value INTEGER)"]);
            ctx.background.service("work",async run=>{
              state.trace.push("start "+db.prepare("SELECT count(*) AS n FROM saved").get().n);
              const write=()=>db.prepare("INSERT INTO saved VALUES(1)").run();
              state.write=write;
              run.signal.addEventListener("abort",()=>{
                try{void ctx.threads.stop("child").catch(()=>{});}catch{}
                try{write();state.trace.push("checkpoint")}catch{state.trace.push("lost")}
              },{once:true});
              await run.sleep();
              try{await ctx.threads.stop("late");}catch{}
              try{write();state.trace.push("leak")}catch{state.trace.push("closed")}
            });
            ${refuse ? 'throw Error("refused")' : ""}
          }
        });
      `,
      });
    try {
      const row = await service.installPath(await build());
      expect(row.status, row.statusDetail ?? "checkpoint").toBe("running");
      await vi.waitFor(() => expect(state.trace).toEqual(["start 0"]));
      service.bindSdk({ baseUrl: "http://127.0.0.1:9" });
      const stop = () =>
        vi
          .spyOn(service.getApi("checkpoint")!.sdk.threads, "stop")
          .mockRejectedValue(Error("Fixture stop"));
      const previous = stop();
      const saved = state.write;
      await build(true);
      expect((await service.reload("checkpoint")).ok).toBe(false);
      expect(state.trace).toEqual(["start 0"]);
      await build();
      expect((await service.reload("checkpoint")).ok).toBe(true);
      expect(state.trace).toEqual([
        "start 0",
        "checkpoint",
        "closed",
        "start 1",
      ]);
      expect(previous.mock.calls).toEqual([[{ threadId: "child" }]]);
      const current = stop();
      expect(saved).toThrow();
      await service.setEnabled("checkpoint", false);
      expect(current.mock.calls).toEqual([[{ threadId: "child" }]]);
      expect(state.trace.slice(4)).toEqual(["checkpoint", "closed"]);
      expect(state.write).toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("clears a prior setup failure only on a committed healthy worker reload", async () => {
    const dir = await jobs(`
      jobs.service("sync",()=>{throw Object.assign(new Error("missing setup"),{name:"NeedsConfigurationError"})});
    `);
    await service.installPath(dir);
    const status = () => service.list().find((item) => item.id === "jobs");
    await vi.waitFor(() =>
      expect(status()).toMatchObject({
        status: "needs-configuration",
        statusDetail: "missing setup",
        services: [{ name: "sync", state: "stopped" }],
      }),
    );
    await jobs('jobs.service("sync",run=>run.sleep());');
    expect((await service.reload("jobs")).ok).toBe(true);
    expect(status()).toMatchObject({
      status: "running",
      services: [{ name: "sync", state: "running" }],
    });
  });

  it("does not start a second service graph job when its predecessor refuses to stop", async () => {
    const release = createDeferredPromise<void>();
    const state = { runs: 0, stop: release.promise };
    vi.stubGlobal("__jobs", state);
    try {
      const dir = await jobs(
        'jobs.service("slow",async()=>{state.runs++;await state.stop});',
      );
      expect((await service.installPath(dir)).status).toBe("running");
      expect(state.runs).toBe(1);
      expect(await service.reload("jobs")).toMatchObject({
        ok: false,
        error: expect.stringContaining("service slow did not stop"),
      });
      expect(state.runs).toBe(1);
      expect(service.list().find((item) => item.id === "jobs")?.status).toBe(
        "degraded",
      );
      release.resolve();
      await vi.waitFor(async () =>
        expect((await service.reload("jobs")).ok).toBe(true),
      );
      expect(state.runs).toBe(2);
    } finally {
      release.resolve();
      vi.unstubAllGlobals();
    }
  });
  it("supervises injected attempts through cleanup and cancels a live cron run on disable", async () => {
    const modules = join(workDir, "node_modules", "@get-bb");
    await mkdir(modules, { recursive: true });
    await symlink(
      fileURLToPath(
        new URL("../../../node_modules/@get-bb/plugin-sdk", import.meta.url),
      ),
      join(modules, "plugin-sdk"),
      "junction",
    );
    const trace: string[] = [];
    globals.__bgTrace = trace;
    try {
      const rootDir = await writePlugin(workDir, {
        name: "bb-plugin-scoped",
        serverSource: `
          import {definePlugin,background} from "@get-bb/plugin-sdk/next";
          export default definePlugin({
            inject:{jobs:background},
            apply(ctx){
              const trace=globalThis.__bgTrace;
              let count=0;
              ctx.effect(()=>()=>{trace.push("plugin stop")});
              ctx.jobs.service("sync",async run=>{
                const n=++count;
                trace.push("start "+n);
                run.effect(()=>async()=>{
                  await new Promise(resolve=>setTimeout(resolve,5));
                  trace.push(run.signal.aborted?"stop "+n:"leaked");
                });
                if(n===1)throw new Error("restart");
                await run.sleep();
              });
              ctx.jobs.schedule("tick","*/5 * * * *",async run=>{
                trace.push("tick");
                run.effect(()=>()=>{trace.push("tick stop")});
                await run.sleep(60000);
              });
            },
          });
        `,
      });
      expect(await service.installPath(rootDir)).toMatchObject({
        status: "running",
      });
      await vi.waitFor(() =>
        expect(trace).toEqual(["start 1", "stop 1", "start 2"]),
      );
      expect(service.list().find((p) => p.id === "scoped")).toMatchObject({
        context: { requires: ["@bb/background"], missing: [] },
        services: [{ name: "sync", state: "running" }],
        schedules: [{ name: "tick", cron: "*/5 * * * *" }],
      });
      for (let i = 0; i < 2; i++) {
        setNextRunAt(db, "scoped", "tick", Date.now() - 60_000);
        await sweepSchedules(db, service, Date.now());
      }
      expect(trace.slice(3)).toEqual(["tick"]);
      await service.setEnabled("scoped", false);
      expect(trace.slice(4).sort()).toEqual([
        "plugin stop",
        "stop 2",
        "tick stop",
      ]);
      expect(trace.indexOf("stop 2")).toBeLessThan(
        trace.indexOf("plugin stop"),
      );
    } finally {
      delete globals.__bgTrace;
    }
  });

  it("starts services after load and aborts them on reload", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-connector",
      serverSource: `
        export default function plugin(bb: any) {
          const g = globalThis as any;
          g.__connStarts = (g.__connStarts ?? 0);
          g.__connAborts = (g.__connAborts ?? 0);
          bb.background.service("conn", {
            start(signal: any) {
              g.__connStarts += 1;
              return new Promise<void>((resolve) => {
                signal.addEventListener("abort", () => {
                  g.__connAborts += 1;
                  resolve();
                });
              });
            },
          });
        }
      `,
    });
    const entry = await service.installPath(rootDir);
    expect(entry.status).toBe("running");
    expect(entry.services).toEqual([{ name: "conn", state: "running" }]);
    expect(globals.__connStarts).toBe(1);

    await service.reload("connector");
    expect(globals.__connAborts).toBe(1);
    expect(globals.__connStarts).toBe(2);
    const reloaded = service.list().find((p) => p.id === "connector");
    expect(reloaded?.status).toBe("running");
    expect(reloaded?.services).toEqual([{ name: "conn", state: "running" }]);
  });

  it("suspends every plugin but the kept ones without disabling them, then resumes them", async () => {
    globals.__suspendStarts = {};
    globals.__suspendAborts = {};
    for (const name of ["bb-plugin-suspended", "bb-plugin-kept"]) {
      const rootDir = await writePlugin(workDir, {
        name,
        serverSource: `
          export default function plugin(bb: any) {
            const g = globalThis as any;
            bb.background.service("tick", {
              start(signal: any) {
                g.__suspendStarts[${JSON.stringify(name)}] =
                  (g.__suspendStarts[${JSON.stringify(name)}] ?? 0) + 1;
                return new Promise<void>((resolve) => {
                  signal.addEventListener("abort", () => {
                    g.__suspendAborts[${JSON.stringify(name)}] =
                      (g.__suspendAborts[${JSON.stringify(name)}] ?? 0) + 1;
                    resolve();
                  });
                });
              },
            });
          }
        `,
      });
      await service.installPath(rootDir);
    }

    const suspended = await service.suspendPlugins({
      keep: (plugin) => plugin.id === "kept",
    });

    expect(suspended).toEqual(["suspended"]);
    expect(service.getApi("suspended")).toBeUndefined();
    expect(service.getApi("kept")).toBeDefined();
    expect(service.isPluginExpectedToRun("suspended")).toBe(true);
    expect(service.isPluginExpectedToRun("kept")).toBe(true);
    expect(globals.__suspendAborts).toEqual({ "bb-plugin-suspended": 1 });
    expect(getInstalledPlugin(db, "suspended")?.enabled).toBe(true);
    expect(
      service.list().find((plugin) => plugin.id === "suspended"),
    ).toMatchObject({
      status: "disabled",
      statusDetail: "Paused while the server moves to another machine",
    });

    expect(await service.resumeSuspendedPlugins()).toEqual(["suspended"]);
    expect(service.getApi("suspended")).toBeDefined();
    expect(service.isPluginExpectedToRun("suspended")).toBe(true);
    expect(globals.__suspendStarts).toEqual({
      "bb-plugin-suspended": 2,
      "bb-plugin-kept": 1,
    });
    expect(await service.resumeSuspendedPlugins()).toEqual([]);
  });

  it("rejects new interactions while a plugin is disposing", async () => {
    globals.__disposeRequestErrors = [];
    const requestPluginInteraction = vi.fn(async () => ({
      outcome: "cancelled" as const,
      reason: "plugin-disposed" as const,
    }));
    const interruptPluginInteractions = vi.fn(() => []);
    const local = createPluginService({
      aiServices: createAiServiceRegistry(),
      telemetry: createNoopTelemetryService(),
      db,
      hub: {
        getDaemonSessionIdForHost: () => null,
        notifyPluginChanged: () => {},
        onWatchedTargets: () => () => {},
        notifyPluginSignal: () => 0,
        notifySystem: () => {},
      },
      logger,
      pendingInteractions: {
        requestPluginInteraction,
        interruptPluginInteractions,
        interruptOwnedPluginInteractions: vi.fn(() => []),
        setPluginDirectory: () => {},
      },
      dataDir: join(workDir, "data-dispose-request"),
      appVersion: "0.9.0",
      loadTimeoutMs: 2000,
      serviceStopTimeoutMs: 2000,
    });
    try {
      const rootDir = await writePlugin(workDir, {
        name: "bb-plugin-dispose-request",
        serverSource: `
          export default function plugin(bb: any) {
            const g = globalThis as any;
            g.__disposeRequestErrors = g.__disposeRequestErrors ?? [];
            bb.background.service("request-on-stop", {
              start(signal: any) {
                return new Promise<void>((resolve) => {
                  signal.addEventListener("abort", () => {
                    void bb.ui.requestInput({
                      threadId: "thread-test",
                      rendererId: "form",
                      title: "Form",
                      payload: null,
                    }).then(
                      () => g.__disposeRequestErrors.push("unexpected success"),
                      (error: Error) => g.__disposeRequestErrors.push(error.message),
                    ).finally(resolve);
                  }, { once: true });
                });
              },
            });
          }
        `,
      });
      await local.installPath(rootDir);

      await local.reload("dispose-request");

      expect(requestPluginInteraction).not.toHaveBeenCalled();
      expect(globals.__disposeRequestErrors).toEqual([
        'plugin "dispose-request" is disposing',
      ]);
    } finally {
      await local.stop();
    }
  });

  it("serializes concurrent reloads so a slow-stopping service never double-starts", async () => {
    const local = createPluginService({
      aiServices: createAiServiceRegistry(),
      telemetry: createNoopTelemetryService(),
      db,
      hub: {
        getDaemonSessionIdForHost: () => null,
        notifyPluginChanged: () => {},
        onWatchedTargets: () => () => {},
        notifyPluginSignal: () => 0,
        notifySystem: () => {},
      },
      logger,
      dataDir: join(workDir, "data-serialize"),
      appVersion: "0.9.0",
      loadTimeoutMs: 2000,
      serviceStopTimeoutMs: 2000,
    });
    try {
      const rootDir = await writePlugin(workDir, {
        name: "bb-plugin-slowstop",
        serverSource: `
          export default function plugin(bb: any) {
            const g = globalThis as any;
            g.__slowActive = g.__slowActive ?? 0;
            g.__slowMaxActive = g.__slowMaxActive ?? 0;
            g.__slowStarts = g.__slowStarts ?? 0;
            bb.background.service("slow", {
              start(signal: any) {
                g.__slowStarts += 1;
                g.__slowActive += 1;
                g.__slowMaxActive = Math.max(g.__slowMaxActive, g.__slowActive);
                return new Promise<void>((resolve) => {
                  signal.addEventListener("abort", () => {
                    setTimeout(() => {
                      g.__slowActive -= 1;
                      resolve();
                    }, 300);
                  });
                });
              },
            });
          }
        `,
      });
      const entry = await local.installPath(rootDir);
      expect(entry.status).toBe("running");
      await Promise.all([local.reload("slowstop"), local.reload("slowstop")]);
      const reloaded = local.list().find((p) => p.id === "slowstop");
      expect(reloaded?.status).toBe("running");
      expect(reloaded?.services).toEqual([{ name: "slow", state: "running" }]);
      expect(globals.__slowStarts).toBe(3);
      expect(globals.__slowMaxActive).toBe(1);
    } finally {
      await local.stop();
    }
  });

  it("marks the plugin degraded when a service ignores its abort", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-stubborn",
      serverSource: `
        export default function plugin(bb: any) {
          bb.background.service("socket", {
            start() {
              return new Promise(() => {});
            },
          });
        }
      `,
    });
    await service.installPath(rootDir);
    const outcome = await service.reload("stubborn");
    const entry = service.list().find((p) => p.id === "stubborn");
    expect(entry?.status).toBe("degraded");
    expect(entry?.statusDetail).toContain("service socket did not stop");
    expect(service.getApi("stubborn")).toBeUndefined();
    expect(outcome).toEqual({
      ok: false,
      error: 'plugin "stubborn" reload failed: service socket did not stop',
      plugins: service.list(),
    });

    const again = await service.reload("stubborn");
    expect(service.list().find((p) => p.id === "stubborn")?.status).toBe(
      "degraded",
    );
    expect(again.ok).toBe(false);
  });

  it("reports a failed reload that kept the previous instance", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-keeper",
      serverSource: `
        export default function plugin(bb: any) {
          bb.cli.register({ name: "keeper", summary: "keeper", run() { return { exitCode: 0, stdout: "ok" }; } });
        }
      `,
    });
    const installed = await service.installPath(rootDir);
    expect(installed.status).toBe("running");
    const healthy = await service.reload("keeper");
    expect(healthy.ok).toBe(true);

    await writeFile(
      join(rootDir, "server.ts"),
      `export default function plugin() { throw new Error("boom on load"); }`,
    );
    const outcome = await service.reload("keeper");
    const entry = service.list().find((p) => p.id === "keeper");
    expect(entry?.status).toBe("running");
    expect(entry?.statusDetail).toBe("reload failed: boom on load");
    expect(service.getApi("keeper")).toBeDefined();
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.error).toBe(
      'plugin "keeper" reload failed: boom on load (the previous instance is still running)',
    );

    expect((await service.reload()).ok).toBe(false);
    await writeFile(
      join(rootDir, "server.ts"),
      `export default function plugin(bb: any) { bb.cli.register({ name: "keeper", summary: "keeper", run() { return { exitCode: 0, stdout: "ok" }; } }); }`,
    );
    expect((await service.reload("keeper")).ok).toBe(true);
    expect(
      service.list().find((p) => p.id === "keeper")?.statusDetail,
    ).toBeNull();
  });

  it("restarts a crashed service with backoff", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-crashy",
      serverSource: `
        export default function plugin(bb: any) {
          const g = globalThis as any;
          g.__crashyStarts = 0;
          bb.background.service("flaky", {
            async start(signal: any) {
              g.__crashyStarts += 1;
              if (g.__crashyStarts < 3) throw new Error("crash " + g.__crashyStarts);
              await new Promise<void>((resolve) =>
                signal.addEventListener("abort", () => resolve()));
            },
          });
        }
      `,
    });
    await service.installPath(rootDir);
    await vi.waitFor(
      () => {
        expect(globals.__crashyStarts).toBe(3);
      },
      { timeout: 2000 },
    );
    await vi.waitFor(() => {
      expect(service.list().find((p) => p.id === "crashy")?.services).toEqual([
        { name: "flaky", state: "running" },
      ]);
    });
  });

  it("routes an uncaught exception from a service's async context to the supervisor", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-emitter",
      serverSource: `
        import { EventEmitter } from "node:events";
        export default function plugin(bb: any) {
          const g = globalThis as any;
          g.__emitterStarts = 0;
          g.__emitterAborts = 0;
          bb.background.service("imap", {
            async start(signal: any) {
              g.__emitterStarts += 1;
              if (g.__emitterStarts === 1) {
                const client = new EventEmitter();
                setTimeout(() => client.emit("error", new Error("Socket timeout")), 5);
              }
              await new Promise<void>((resolve) =>
                signal.addEventListener("abort", () => {
                  g.__emitterAborts += 1;
                  resolve();
                }));
            },
          });
        }
      `,
    });
    const vitestListeners = process.listeners("uncaughtException");
    process.removeAllListeners("uncaughtException");
    const unclaimed: unknown[] = [];
    process.on("uncaughtException", (error) => {
      if (!service.handleUncaughtException(error)) unclaimed.push(error);
    });
    try {
      await service.installPath(rootDir);
      await vi.waitFor(
        () => {
          expect(globals.__emitterStarts).toBe(2);
        },
        { timeout: 2000 },
      );
      expect(globals.__emitterAborts).toBe(1);
      await vi.waitFor(() => {
        expect(
          service.list().find((p) => p.id === "emitter")?.services,
        ).toEqual([{ name: "imap", state: "running" }]);
      });
      expect(unclaimed).toEqual([]);
      expect(service.list().find((p) => p.id === "emitter")?.status).toBe(
        "running",
      );
    } finally {
      process.removeAllListeners("uncaughtException");
      for (const listener of vitestListeners) {
        process.on("uncaughtException", listener);
      }
    }
  });

  it("NeedsConfigurationError maps to needs-configuration and stops restarts", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-needy",
      serverSource: `
        export default function plugin(bb: any) {
          const g = globalThis as any;
          g.__needyStarts = (g.__needyStarts ?? 0);
          bb.background.service("bot", {
            async start() {
              g.__needyStarts += 1;
              const error = new Error("api key missing");
              error.name = "NeedsConfigurationError";
              throw error;
            },
          });
        }
      `,
    });
    await service.installPath(rootDir);
    await vi.waitFor(() => {
      expect(service.list().find((p) => p.id === "needy")?.status).toBe(
        "needs-configuration",
      );
    });
    const entry = service.list().find((p) => p.id === "needy");
    expect(entry?.statusDetail).toBe("api key missing");
    expect(entry?.services).toEqual([{ name: "bot", state: "stopped" }]);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(globals.__needyStarts).toBe(1);

    await service.reload("needy");
    await vi.waitFor(() => {
      expect(globals.__needyStarts).toBe(2);
    });
  });

  it("bb.status.needsConfiguration from the factory wins over running", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-unconfigured",
      serverSource: `
        export default function plugin(bb: any) {
          bb.status.needsConfiguration("set the token first");
        }
      `,
    });
    const entry = await service.installPath(rootDir);
    expect(entry.status).toBe("needs-configuration");
    expect(entry.statusDetail).toBe("set the token first");
    expect(service.getApi("unconfigured")).toBeDefined();
  });

  it("rejects an invalid cron at registration", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-badcron",
      serverSource: `
        export default function plugin(bb: any) {
          bb.background.schedule("bad", "not a cron", async () => {});
        }
      `,
    });
    await service.installPath(rootDir);
    const entry = service.list().find((p) => p.id === "badcron");
    expect(entry?.status).toBe("error");
    expect(entry?.statusDetail).toContain('invalid cron "not a cron"');
  });
});

describe("plugin schedules", () => {
  let db: DbConnection;
  let workDir: string;
  let service: PluginService;

  beforeEach(async () => {
    db = createMigratedConnection();
    workDir = await mkdtemp(join(tmpdir(), "bb-plugin-sched-test-"));
    service = createPluginService({
      aiServices: createAiServiceRegistry(),
      telemetry: createNoopTelemetryService(),
      db,
      hub: {
        getDaemonSessionIdForHost: () => null,
        notifyPluginChanged: () => {},
        onWatchedTargets: () => () => {},
        notifyPluginSignal: () => 0,
        notifySystem: () => {},
      },
      logger,
      dataDir: join(workDir, "data"),
      appVersion: "0.9.0",
      loadTimeoutMs: 2000,
    });
  });

  afterEach(async () => {
    await service.stop();
    await rm(workDir, { recursive: true, force: true });
  });

  async function installTicker(): Promise<void> {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-ticker",
      serverSource: `
        export default function plugin(bb: any) {
          const g = globalThis as any;
          g.__tickRuns = 0;
          bb.background.schedule("tick", "*/5 * * * *", async () => {
            g.__tickRuns += 1;
          });
        }
      `,
    });
    await service.installPath(rootDir);
  }

  it("registration upserts the row with a future next_run_at", async () => {
    const before = Date.now();
    await installTicker();
    const rows = listPluginSchedules(db, "ticker");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.name).toBe("tick");
    expect(rows[0]?.cron).toBe("*/5 * * * *");
    expect(rows[0]?.nextRunAt).toBeGreaterThan(before);
    expect(rows[0]?.lastStatus).toBeNull();
    const entry = service.list().find((p) => p.id === "ticker");
    expect(entry?.schedules).toHaveLength(1);
    expect(entry?.schedules[0]?.name).toBe("tick");
  });

  it("runs a due schedule and advances next_run_at per cron", async () => {
    await installTicker();
    setNextRunAt(db, "ticker", "tick", Date.now() - 60_000);
    const now = Date.now();
    await sweepSchedules(db, service, now);
    expect(globals.__tickRuns).toBe(1);
    await vi.waitFor(() =>
      expect(listPluginSchedules(db, "ticker")[0]?.lastStatus).toBe("ok"),
    );
    const row = listPluginSchedules(db, "ticker")[0];
    const expectedNext = CronExpressionParser.parse("*/5 * * * *", {
      currentDate: new Date(now),
    })
      .next()
      .getTime();
    expect(row?.nextRunAt).toBe(expectedNext);
    expect(row?.lastStatus).toBe("ok");
    expect(row?.lastRunAt).toBe(now);
    expect(row?.lastError).toBeNull();
  });

  it("leaves due schedules unclaimed while schedules are paused", async () => {
    await installTicker();
    const past = Date.now() - 60_000;
    setNextRunAt(db, "ticker", "tick", past);
    service.setSchedulesPaused(true);
    await sweepSchedules(db, service, Date.now());
    expect(globals.__tickRuns).toBe(0);
    expect(listPluginSchedules(db, "ticker")[0]?.nextRunAt).toBe(past);
    service.setSchedulesPaused(false);
    await sweepSchedules(db, service, Date.now());
    expect(globals.__tickRuns).toBe(1);
  });

  it("claims with CAS: parallel sweeps run the fn exactly once", async () => {
    await installTicker();
    const past = Date.now() - 60_000;
    setNextRunAt(db, "ticker", "tick", past);
    const now = Date.now();
    await Promise.all([
      sweepSchedules(db, service, now),
      sweepSchedules(db, service, now),
    ]);
    expect(globals.__tickRuns).toBe(1);
    const claimed = claimPluginScheduledRun(db, {
      pluginId: "ticker",
      name: "tick",
      expectedNextRunAt: past,
      newNextRunAt: now + 60_000,
      now,
    });
    expect(claimed).toBe(false);
  });

  it("records last_error on failure and still advances the schedule", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-boomer",
      serverSource: `
        export default function plugin(bb: any) {
          bb.background.schedule("boom", "*/5 * * * *", async () => {
            throw new Error("sync exploded");
          });
        }
      `,
    });
    await service.installPath(rootDir);
    setNextRunAt(db, "boomer", "boom", Date.now() - 60_000);
    const now = Date.now();
    await sweepSchedules(db, service, now);
    await vi.waitFor(() =>
      expect(listPluginSchedules(db, "boomer")[0]?.lastStatus).toBe("error"),
    );
    const row = listPluginSchedules(db, "boomer")[0];
    expect(row?.lastError).toContain("sync exploded");
    expect(row?.nextRunAt).toBeGreaterThan(now);
    const entry = service.list().find((p) => p.id === "boomer");
    expect(entry?.handlerStats.errorCount).toBe(1);
  });

  it("leaves rows unclaimed while the plugin is not loaded; remove deletes them", async () => {
    await installTicker();
    await service.setEnabled("ticker", false);
    expect(listPluginSchedules(db, "ticker")).toHaveLength(1);
    const past = Date.now() - 60_000;
    setNextRunAt(db, "ticker", "tick", past);
    await sweepSchedules(db, service, Date.now());
    expect(globals.__tickRuns).toBe(0);
    expect(listPluginSchedules(db, "ticker")[0]?.nextRunAt).toBe(past);

    await service.setEnabled("ticker", true);
    await service.remove("ticker");
    expect(listPluginSchedules(db, "ticker")).toHaveLength(0);
  });

  it("keeps a due time missed while unloaded across a reload, and catches it up once", async () => {
    await installTicker();
    const missed = Date.now() - 3 * 60 * 60_000;
    setNextRunAt(db, "ticker", "tick", missed);
    await service.reload("ticker");
    expect(listPluginSchedules(db, "ticker")[0]?.nextRunAt).toBe(missed);

    await sweepSchedules(db, service, Date.now());
    await sweepSchedules(db, service, Date.now());
    expect(globals.__tickRuns).toBe(1);
    expect(listPluginSchedules(db, "ticker")[0]?.nextRunAt).toBeGreaterThan(
      Date.now(),
    );
  });

  it("recomputes the due time when a reload changes the cron", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-recron",
      serverSource: `export default function plugin(bb: any) {
        bb.background.schedule("job", "*/5 * * * *", async () => {});
      }`,
    });
    await service.installPath(rootDir);
    setNextRunAt(db, "recron", "job", Date.now() - 60_000);
    await writeFile(
      join(rootDir, "server.ts"),
      `export default function plugin(bb: any) {
        bb.background.schedule("job", "0 3 * * *", async () => {});
      }`,
    );
    const reloadedAt = Date.now();
    await service.reload("recron");
    const row = listPluginSchedules(db, "recron")[0];
    expect(row?.cron).toBe("0 3 * * *");
    expect(row?.nextRunAt).toBeGreaterThan(reloadedAt);
  });

  it("does not hold the sweep or other schedules on a slow run, and never overlaps it", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-slowpoke",
      serverSource: `
        export default function plugin(bb: any) {
          const g = globalThis as any;
          g.__slowStarts = 0;
          g.__fastRuns = 0;
          bb.background.schedule("a-slow", "* * * * *", async () => {
            g.__slowStarts += 1;
            await new Promise((resolve) => { g.__releaseSlow = resolve; });
          });
          bb.background.schedule("z-fast", "* * * * *", async () => {
            g.__fastRuns += 1;
          });
        }
      `,
    });
    await service.installPath(rootDir);
    const due = Date.now() - 60_000;
    setNextRunAt(db, "slowpoke", "a-slow", due);
    setNextRunAt(db, "slowpoke", "z-fast", due);

    const finished = await Promise.race([
      sweepSchedules(db, service, Date.now()).then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 2_000)),
    ]);
    expect(finished).toBe(true);
    expect(globals.__slowStarts).toBe(1);
    expect(globals.__fastRuns).toBe(1);

    setNextRunAt(db, "slowpoke", "a-slow", Date.now() - 1_000);
    await sweepSchedules(db, service, Date.now());
    expect(globals.__slowStarts).toBe(1);

    (globals.__releaseSlow as () => void)();
    await vi.waitFor(() =>
      expect(listPluginSchedules(db, "slowpoke")[0]?.lastStatus).toBe("ok"),
    );
    await sweepSchedules(db, service, Date.now());
    expect(globals.__slowStarts).toBe(2);
    (globals.__releaseSlow as () => void)();
  });

  it("prunes rows for schedule names the plugin no longer registers", async () => {
    const rootDir = await writePlugin(workDir, {
      name: "bb-plugin-renamer",
      serverSource: `
        export default function plugin(bb: any) {
          bb.background.schedule("old-name", "*/5 * * * *", async () => {});
        }
      `,
    });
    await service.installPath(rootDir);
    expect(listPluginSchedules(db, "renamer").map((r) => r.name)).toEqual([
      "old-name",
    ]);
    await writeFile(
      join(rootDir, "server.ts"),
      `export default function plugin(bb: any) {
        bb.background.schedule("new-name", "*/5 * * * *", async () => {});
      }`,
    );
    await service.reload("renamer");
    expect(listPluginSchedules(db, "renamer").map((r) => r.name)).toEqual([
      "new-name",
    ]);
  });
});
