import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { listAutomationRuns, migrations } from "./data.js";
import * as files from "./script-files.js";
import { createScriptRunScope } from "./script-runner.js";
import { createAutomationService } from "./service.js";
import { sweepDueAutomations } from "./sweep.js";

it
  .skipIf(process.platform === "win32")
  .each(["before claim", "after path resolution", "during manual setup"])(
  "executes the claimed script when replaced %s",
  async (timing) => {
    const db = new Database(":memory:");
    for (const migration of migrations) db.exec(migration);
    const pluginDataDir = await mkdtemp(join(tmpdir(), "bb-script-update-"));
    const scriptRuns = createScriptRunScope();
    const unused = (): never => {
      throw new Error("Unexpected agent operation");
    };
    const threads = {
      get: unused,
      spawn: unused,
      send: unused,
      queue: { list: unused },
      events: { list: unused },
    };
    const projects = {
      list: unused,
      get: async (id: string) => ({
        id,
        name: "Test",
        kind: "personal" as const,
        gitRemoteUrl: null,
        createdAt: 1,
        updatedAt: 1,
        deletedAt: null,
        sources: [],
      }),
    };
    const bb = {
      threads,
      projects,
      changed: () => {},
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      server: {
        loopbackBaseUrl: "http://127.0.0.1:49001",
        dataDir: pluginDataDir,
      },
      hosts: { list: async () => [] },
    };
    const system = { config: async () => ({ primaryHostId: null }) };
    const service = createAutomationService({
      bb,
      db,
      projects,
      threads,
      pluginDataDir,
      scriptRuns,
      system,
      providers: { list: unused },
    });
    try {
      const projectId = "proj_test";
      const automation = await service.create({
        projectId,
        name: "Version check",
        enabled: true,
        origin: "human",
        trigger: {
          triggerType: "schedule",
          cron: "* * * * *",
          timezone: "UTC",
        },
        execution: {
          mode: "script",
          script: "echo initial\n",
          interpreter: "sh",
          timeoutMs: 10000,
        },
      });
      const automationId = automation.id;
      const replace = (script: string) =>
        service.update({ projectId, automationId, script: { script } });
      await replace("echo claimed\n");
      const update = () => replace("echo replacement\n");
      if (timing === "before claim") {
        vi.spyOn(bb.hosts, "list").mockImplementationOnce(async () => {
          await update();
          return [];
        });
      } else if (timing === "during manual setup") {
        vi.spyOn(system, "config").mockImplementationOnce(async () => {
          await update();
          return { primaryHostId: null };
        });
      } else {
        const resolve = files.resolveAutomationScriptPath;
        vi.spyOn(files, "resolveAutomationScriptPath").mockImplementationOnce(
          async (args) => {
            const path = await resolve(args);
            await update();
            return path;
          },
        );
      }
      const sweep = (now: number) =>
        sweepDueAutomations(bb, db, {
          threads,
          pluginDataDir,
          scriptRuns,
          readDecision: unused,
          serverHostId: null,
          now,
        });
      if (timing === "during manual setup") {
        await service.run({ projectId, automationId });
      } else {
        await sweep(Date.now() + 180_000);
      }
      const latest = () =>
        listAutomationRuns(db, { automationId, limit: 1 })[0];
      await vi.waitFor(() => expect(latest()?.status).not.toBe("running"), {
        timeout: 5000,
      });
      expect(latest()).toMatchObject({
        status: "succeeded",
        exitCode: 0,
        error: null,
        output: expect.stringContaining(
          timing === "before claim" ? "replacement\n" : "claimed\n",
        ),
      });
      await vi.waitFor(async () =>
        expect(
          await readdir(files.automationScriptDir(pluginDataDir, automationId)),
        ).toHaveLength(1),
      );
      await sweep(Date.now() + 240_000);
      await vi.waitFor(
        () => expect(latest()?.output).toContain("replacement\n"),
        { timeout: 5000 },
      );
    } finally {
      vi.restoreAllMocks();
      await scriptRuns.stop();
      db.close();
      await rm(pluginDataDir, { recursive: true, force: true });
    }
  },
);
