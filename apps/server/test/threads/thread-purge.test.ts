import { describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { createDeferredPromise } from "@bb/test-helpers";
import { ThreadRetention } from "@get-bb/plugin/lifecycle";
import { definePlugin } from "@get-bb/plugin/server";
import { installServiceEntry } from "../helpers/service-reader.js";
import { setPluginHookProvider } from "../../src/services/plugins/plugin-hook-registry.js";
import { sql } from "drizzle-orm";
import { getThread, listSweepItemFailures } from "@bb/db";
import { threadScope } from "@bb/domain";
import { threadPurgeSweep } from "../../src/services/threads/thread-purge.js";
import {
  seedHostSession,
  seedProjectWithSource,
  seedStoredEvent,
  seedThread,
} from "../helpers/seed.js";
import { type TestAppHarness, withTestHarness } from "../helpers/test-app.js";

const API = "/api/v1";

function seedThreadWithEvents(harness: TestAppHarness, count: number) {
  const { host } = seedHostSession(harness.deps);
  const { project } = seedProjectWithSource(harness.deps, { hostId: host.id });
  const thread = seedThread(harness.deps, { projectId: project.id });
  for (let sequence = 1; sequence <= count; sequence++) {
    seedStoredEvent(harness.deps, {
      data: { text: `event ${sequence}` },
      scope: threadScope(),
      sequence,
      threadId: thread.id,
      type: "thread/identity",
    });
  }
  return thread;
}

function countEvents(harness: TestAppHarness, threadId: string): number {
  return (
    harness.db.get<{ count: number }>(
      sql`SELECT count(*) AS count FROM events WHERE thread_id = ${threadId}`,
    )?.count ?? 0
  );
}

function deleteThreadRequest(harness: TestAppHarness, threadId: string) {
  return harness.app.request(`${API}/threads/${threadId}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ childThreadsConfirmed: false }),
  });
}

async function installLegacy(harness: TestAppHarness) {
  const old = join(harness.config.dataDir, "bb-plugin-old-retention");
  const plugins = harness.pluginService;
  await mkdir(old);
  await writeFile(
    join(old, "package.json"),
    JSON.stringify({
      name: "bb-plugin-old-retention",
      version: "1.0.0",
      bb: {
        name: "Old observer",
        description: "Purge fixture",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
  );
  await writeFile(
    join(old, "server.ts"),
    'export default bb=>bb.experimental_hooks.on("thread.delete_finalize",globalThis.__oldRetention)',
  );
  const row = await plugins.installPath(old);
  expect(row.status, row.statusDetail ?? "V1").toBe("running");
}
describe("paced thread deletion", () => {
  it("asks both generations before removing any rows and retries only on a later sweep", async () => {
    await withTestHarness(async (harness) => {
      const plugins = harness.pluginService;
      const thread = seedThreadWithEvents(harness, 4);
      const context = { threadId: thread.id, projectId: thread.projectId };
      const trace: string[] = [];
      const slow = createDeferredPromise<{ action: "proceed" }>();
      const stop = new AbortController();
      let answer = "wait";
      let legacyWait = false;
      const sweep = async () => {
        trace.length = 0;
        await threadPurgeSweep(harness.deps).run(harness.deps, Date.now());
        return [...trace];
      };
      const kept = () => {
        expect(getThread(harness.db, thread.id)?.deletedAt).toEqual(
          expect.any(Number),
        );
        expect(countEvents(harness, thread.id)).toBe(4);
      };
      const record = vi.fn();
      const v1 = vi.fn((input: unknown) => {
        trace.push("old");
        record(input);
        return { action: legacyWait ? "wait" : "proceed" };
      });
      vi.stubGlobal("__oldRetention", v1);
      try {
        await installServiceEntry(
          harness,
          "retention",
          definePlugin({
            inject: [ThreadRetention],
            apply(ctx) {
              expect(ctx).not.toHaveProperty("threads");
              expect(ctx).not.toHaveProperty("threadsDeletion");
              expect(Object.keys(ctx.threadsRetention)).toEqual([]);
              ctx.on(
                "threads/retention/beforePurge",
                (input) => {
                  trace.push("first");
                  record(input);
                  if (answer === "error") throw Error("unavailable");
                  if (answer === "invalid")
                    return JSON.parse('{"action":"proceed","also":"wait"}');
                  if (answer === "timeout") return slow.promise;
                  if (answer === "deny")
                    return JSON.parse('{"action":"reject"}');
                  return answer === "wait"
                    ? { action: "wait" }
                    : { action: "proceed" };
                },
                { signal: stop.signal },
              );
            },
          }),
        );
        await installLegacy(harness);
        await installServiceEntry(
          harness,
          "later",
          definePlugin({
            inject: [ThreadRetention],
            apply(ctx) {
              ctx.on("threads/retention/beforePurge", (input) => {
                record(input);
                trace.push("last");
                return { action: "proceed" };
              });
            },
          }),
        );
        const hooks = () => plugins.hooks.listHooks("thread.delete_finalize");
        expect(hooks().map((r) => r.pluginId)).toEqual([
          "retention",
          "old-retention",
          "later",
        ]);
        expect(plugins.hooks.listHooks("message.dispatch")).toEqual([]);
        const stale = hooks()[0]!;
        setPluginHookProvider({ ...plugins.hooks, decisionTimeoutMs: 50 });
        expect((await deleteThreadRequest(harness, thread.id)).status).toBe(
          200,
        );
        expect(record).not.toHaveBeenCalled();
        for (const mode of ["wait", "error", "deny", "invalid", "timeout"]) {
          answer = mode;
          expect(await sweep()).toEqual(["first", "old", "last"]);
          kept();
          expect(record.mock.calls).toEqual([[context], [context], [context]]);
          record.mockClear();
        }
        slow.resolve({ action: "proceed" });
        await slow.promise;
        kept();
        answer = "proceed";
        legacyWait = true;
        expect(await sweep()).toEqual(["first", "old", "last"]);
        kept();
        stop.abort();
        expect(stale.detached?.()).toBe(true);
        await expect(stale.handler(context)).rejects.toThrow();
        expect(hooks().map((r) => r.pluginId)).toEqual([
          "old-retention",
          "later",
        ]);
        const saved = hooks()[1]!;
        await plugins.setEnabled("later", false);
        await expect(saved.handler(context)).rejects.toThrow();
        expect(await sweep()).toEqual(["old"]);
        kept();
        await plugins.setEnabled("later", true);
        legacyWait = false;
        expect(await sweep()).toEqual(["old", "last"]);
        expect(getThread(harness.db, thread.id)).toBeNull();
        expect(countEvents(harness, thread.id)).toBe(0);
        expect(await sweep()).toEqual([]);
      } finally {
        slow.resolve({ action: "proceed" });
        setPluginHookProvider(plugins.hooks);
        vi.unstubAllGlobals();
      }
    });
  });
  it.each(["replace", "add", "reload V1"])(
    "defers physical removal when voters change mid-pass: %s",
    async (scenario) => {
      await withTestHarness(async (harness) => {
        const plugins = harness.pluginService;
        const thread = seedThreadWithEvents(harness, 2);
        const entered = createDeferredPromise<void>();
        const release = createDeferredPromise<void>();
        const votes = vi.fn();
        let hold = true;
        try {
          if (scenario === "reload V1") {
            let initial = true;
            vi.stubGlobal("__oldRetention", () => {
              if (initial) {
                initial = false;
                return { action: "proceed" };
              }
              votes();
              return { action: hold ? "wait" : "proceed" };
            });
            await installLegacy(harness);
          }
          await installServiceEntry(
            harness,
            "first-vote",
            definePlugin({
              inject: [ThreadRetention],
              apply(ctx) {
                ctx.on("threads/retention/beforePurge", async () => {
                  entered.resolve();
                  await release.promise;
                  return { action: "proceed" };
                });
              },
            }),
          );
          const second = () =>
            installServiceEntry(
              harness,
              "second-vote",
              definePlugin({
                inject: [ThreadRetention],
                apply(ctx) {
                  ctx.on("threads/retention/beforePurge", () => {
                    votes();
                    return hold ? { action: "wait" } : { action: "proceed" };
                  });
                },
              }),
            );
          if (scenario === "replace") await second();
          const sweep = () =>
            threadPurgeSweep(harness.deps).run(harness.deps, Date.now());
          expect((await deleteThreadRequest(harness, thread.id)).status).toBe(
            200,
          );
          const attempt = sweep();
          try {
            await entered.promise;
            if (scenario === "add") await second();
            else
              expect(
                (
                  await plugins.reload(
                    scenario === "replace" ? "second-vote" : "old-retention",
                  )
                ).ok,
              ).toBe(true);
          } finally {
            release.resolve();
            await attempt;
          }
          expect(votes).not.toHaveBeenCalled();
          expect(countEvents(harness, thread.id)).toBe(2);
          await sweep();
          expect(votes).toHaveBeenCalledOnce();
          expect(countEvents(harness, thread.id)).toBe(2);
          hold = false;
          await sweep();
          expect(votes).toHaveBeenCalledTimes(2);
          expect(getThread(harness.db, thread.id)).toBeNull();
        } finally {
          release.resolve();
          vi.unstubAllGlobals();
        }
      });
    },
  );
  it("keeps a deleted thread hidden until the purge sweep deletes its rows", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedThreadWithEvents(harness, 200);

      expect((await deleteThreadRequest(harness, thread.id)).status).toBe(200);
      expect(getThread(harness.db, thread.id)?.deletedAt).toEqual(
        expect.any(Number),
      );
      expect(countEvents(harness, thread.id)).toBe(200);
      expect(
        (await harness.app.request(`${API}/threads/${thread.id}`)).status,
      ).toBe(404);

      await threadPurgeSweep(harness.deps).run(harness.deps, Date.now());
      expect(getThread(harness.db, thread.id)).toBeNull();
      expect(countEvents(harness, thread.id)).toBe(0);
    });
  });

  it("moves past a thread whose purge fails and retries it after the runner's backoff", async () => {
    await withTestHarness(async (harness) => {
      const failing = seedThreadWithEvents(harness, 3);
      const next = seedThreadWithEvents(harness, 3);
      harness.db.run(
        sql.raw(
          `CREATE TEMP TRIGGER fail_purge BEFORE DELETE ON events WHEN old.thread_id = '${failing.id}' BEGIN SELECT RAISE(ABORT, 'simulated purge failure'); END`,
        ),
      );
      expect((await deleteThreadRequest(harness, failing.id)).status).toBe(200);
      expect((await deleteThreadRequest(harness, next.id)).status).toBe(200);
      const now = Date.now();

      await threadPurgeSweep(harness.deps).run(harness.deps, now);
      expect(getThread(harness.db, next.id)).toBeNull();
      expect(countEvents(harness, failing.id)).toBe(3);
      expect(listSweepItemFailures(harness.db, "thread-purge")).toMatchObject([
        {
          attempts: 1,
          itemKey: failing.id,
          lastError: expect.stringContaining("simulated purge failure"),
          retryAt: now + 60_000,
        },
      ]);

      harness.db.run(sql`DROP TRIGGER fail_purge`);
      await threadPurgeSweep(harness.deps).run(harness.deps, now + 59_999);
      expect(countEvents(harness, failing.id)).toBe(3);
      await threadPurgeSweep(harness.deps).run(harness.deps, now + 60_000);
      expect(getThread(harness.db, failing.id)).toBeNull();
      expect(listSweepItemFailures(harness.db, "thread-purge")).toEqual([]);
    });
  });
});
