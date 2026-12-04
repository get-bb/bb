import { readdir, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { environments, hosts } from "@bb/db";
import {
  completedTurns,
  createServerPlacedThread,
  getThread,
  send,
  storedRows,
  waitFor,
  waitForStatus,
  waitForTimeline,
  type StoredRow,
} from "../helpers/server-placed.js";
import { setToolMode, turnOnBbHarness } from "../helpers/bb-harness.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const PLUGIN_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../plugins/bb-harness",
);
const PLUGIN_ID = "bb-harness";
const PROVIDER_ID = "bb-harness";
const SLOW = 30_000;
const THREADS_AT_ONCE = 50;
const WAIT_SECONDS = 3;

interface TestSeam {
  crashOnClose?: boolean;
  opened?: (harness: { fail(error: unknown): void }) => void;
}

function seam(): TestSeam {
  const holder = globalThis as Record<string, unknown>;
  holder.__bbHarnessTestSeam ??= {};
  return holder.__bbHarnessTestSeam as TestSeam;
}

function resetSeam(): void {
  (globalThis as Record<string, unknown>).__bbHarnessTestSeam = {};
}

function createThread(harness: TestAppHarness, prompt: string) {
  return createServerPlacedThread(harness, PROVIDER_ID, prompt);
}

async function installBbHarness(harness: TestAppHarness): Promise<void> {
  turnOnBbHarness(harness);
  const entry = await harness.pluginService.installPath(PLUGIN_ROOT);
  expect(entry.statusDetail ?? entry.status).toBe("running");
  await setToolMode(harness, "direct");
}

function storageDirectory(harness: TestAppHarness): string {
  return join(harness.config.dataDir, "plugins", PLUGIN_ID, "files");
}

async function pluginLog(harness: TestAppHarness): Promise<string> {
  return (
    (await harness.pluginService.readLogTail(PLUGIN_ID, 1_000)) ?? []
  ).join("\n");
}

function identities(rows: StoredRow[]): string[] {
  return rows
    .filter((row) => row.type === "thread/identity")
    .map((row) => String(row.data.providerThreadId));
}

function progressOf(rows: StoredRow[]): string[] {
  return rows
    .filter((row) => row.type === "item/toolCall/progress")
    .map((row) => String(row.data.message));
}

function agentText(rows: StoredRow[]): string {
  return rows
    .filter((row) => row.type === "item/completed")
    .map((row) => row.data.item as { type?: string; text?: string })
    .filter((item) => item.type === "agentMessage")
    .map((item) => item.text ?? "")
    .join("\n");
}

function expectOneOfEach(rows: StoredRow[]): void {
  const counts = new Map<string, { started: number; completed: number }>();
  for (const row of rows) {
    if (row.type !== "item/started" && row.type !== "item/completed") {
      continue;
    }
    const id = String((row.data.item as { id?: string }).id);
    const count = counts.get(id) ?? { started: 0, completed: 0 };
    count[row.type === "item/started" ? "started" : "completed"] += 1;
    counts.set(id, count);
  }
  expect(counts.size).toBeGreaterThan(0);
  for (const [itemId, count] of counts) {
    expect({ itemId, ...count }).toEqual({ itemId, started: 1, completed: 1 });
  }
  const types = rows.map((row) => row.type);
  expect(types.filter((type) => type === "turn/started")).toHaveLength(1);
  expect(types.filter((type) => type === "turn/input/accepted")).toHaveLength(
    1,
  );
}

describe("bb harness: one harness for every thread", () => {
  let harness: TestAppHarness;

  beforeEach(async () => {
    resetSeam();
    harness = await createTestAppHarness({ seedFirstPartyProviders: false });
    await installBbHarness(harness);
  }, 60_000);

  afterEach(async () => {
    resetSeam();
    await harness.cleanup();
    expect(harness.db.select().from(hosts).all()).toEqual([]);
    expect(harness.db.select().from(environments).all()).toEqual([]);
  });

  async function restart(kind: "a clean stop" | "a crash"): Promise<void> {
    seam().crashOnClose = kind === "a crash";
    await harness.shutdown();
    seam().crashOnClose = false;
    const first = harness;
    harness = await createTestAppHarness({
      seedFirstPartyProviders: false,
      restartOn: { dataDir: first.config.dataDir, db: first.db },
    });
    await harness.pluginService.reload();
  }

  it("C1: threads are conversations of one storage file, each with its own identity", async () => {
    const threads = await Promise.all(
      ["one", "two", "three"].map((word) => createThread(harness, word)),
    );
    for (const thread of threads) {
      await waitForStatus(harness, thread.id, "idle", SLOW);
    }
    const ids = threads.flatMap((thread) =>
      identities(storedRows(harness, thread.id)),
    );
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) {
      expect(id).toMatch(/^pi-conversation:\d+$/u);
    }
    const files = await readdir(storageDirectory(harness));
    expect(files).toContain("harness.sqlite");
    expect(files.filter((name) => !name.startsWith("harness.sqlite"))).toEqual(
      [],
    );
  });

  it(`C1: ${THREADS_AT_ONCE} threads' turns run at the same time and none waits for another`, async () => {
    const startedAt = Date.now();
    const threads = await Promise.all(
      Array.from({ length: THREADS_AT_ONCE }, () =>
        createThread(harness, `/tool wait {"seconds":${WAIT_SECONDS}}`),
      ),
    );
    await waitFor(
      "every thread's tool to be running",
      () =>
        threads.every((thread) =>
          progressOf(storedRows(harness, thread.id)).includes(
            `waited 1s of ${WAIT_SECONDS}s`,
          ),
        ),
      SLOW,
    );
    const allRunningAfterMs = Date.now() - startedAt;
    expect(
      threads.filter((thread) => completedTurns(harness, thread.id).length > 0),
    ).toEqual([]);

    for (const thread of threads) {
      await waitForStatus(harness, thread.id, "idle", SLOW);
    }
    const allDoneAfterMs = Date.now() - startedAt;
    expect(allRunningAfterMs).toBeLessThan(WAIT_SECONDS * 1000 + 2_000);
    expect(allDoneAfterMs).toBeLessThan(WAIT_SECONDS * 1000 * 4);
    expect(allDoneAfterMs).toBeLessThan(
      (THREADS_AT_ONCE * WAIT_SECONDS * 1000) / 10,
    );
    for (const thread of threads) {
      const rows = storedRows(harness, thread.id);
      expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
      expect(agentText(rows)).toContain(`Waited ${WAIT_SECONDS} seconds.`);
      expectOneOfEach(rows);
    }
    expect(
      new Set(
        threads.flatMap((thread) => identities(storedRows(harness, thread.id))),
      ).size,
    ).toBe(THREADS_AT_ONCE);
    expect(await pluginLog(harness)).not.toContain("server bridge");
  }, 120_000);

  for (const kind of ["a clean stop", "a crash"] as const) {
    it(`C1: six threads in flight carry on after ${kind}, each from where it was`, async () => {
      const prompts = [
        '/tool wait {"seconds":4}',
        "/long 240",
        '/tool wait {"seconds":5}',
        "/long 300",
        '/tool wait {"seconds":6}',
        "/long 200",
      ];
      const threads = await Promise.all(
        prompts.map((prompt) => createThread(harness, prompt)),
      );
      await waitFor(
        "every turn to be in flight",
        () =>
          threads.every((thread, index) => {
            const rows = storedRows(harness, thread.id);
            return prompts[index]?.startsWith("/tool")
              ? progressOf(rows).length > 0
              : rows.some((row) => row.type === "item/agentMessage/delta");
          }),
        SLOW,
      );
      const before = threads.map(
        (thread) => storedRows(harness, thread.id).length,
      );
      for (const thread of threads) {
        expect(completedTurns(harness, thread.id)).toEqual([]);
      }

      await restart(kind);

      for (const thread of threads) {
        expect(await getThread(harness, thread.id)).toMatchObject({
          status: "active",
        });
      }
      for (const thread of threads) {
        await waitForStatus(harness, thread.id, "idle", 60_000);
      }
      threads.forEach((thread, index) => {
        const rows = storedRows(harness, thread.id);
        expect(rows.length).toBeGreaterThan(before[index] ?? 0);
        expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
        expectOneOfEach(rows);
        const types = rows.map((row) => row.type);
        expect(types).not.toContain("system/thread/interrupted");
        expect(types).not.toContain("system/error");
        const prompt = prompts[index] ?? "";
        const text = agentText(rows);
        if (prompt.startsWith("/tool")) {
          const seconds = /"seconds":(\d+)/u.exec(prompt)?.[1];
          expect(text).toContain(`Waited ${seconds} seconds.`);
          const progress = progressOf(rows);
          expect(new Set(progress).size).toBe(progress.length);
        } else {
          const words = prompt.split(" ")[1];
          expect(text).toMatch(
            new RegExp(
              `^word1 word2 .*word${words}\\nend of the long reply$`,
              "su",
            ),
          );
        }
      });
      expect(await pluginLog(harness)).not.toContain("server bridge");

      await send(harness, threads[0]?.id ?? "", "after the restart");
      await waitForTimeline(
        harness,
        threads[0]?.id ?? "",
        "echo: after the restart",
        SLOW,
      );
    }, 120_000);
  }

  it("C1: a storage failure reopens the harness and the running turns of every thread finish", async () => {
    let failing: { fail(error: unknown): void } | null = null;
    seam().opened = (opened) => {
      failing = opened;
    };
    await restart("a clean stop");
    const threads = await Promise.all([
      createThread(harness, '/tool wait {"seconds":3}'),
      createThread(harness, "/long 120"),
      createThread(harness, '/tool wait {"seconds":4}'),
    ]);
    await waitFor(
      "every turn to be in flight",
      () =>
        threads.every((thread) =>
          storedRows(harness, thread.id).some(
            (row) =>
              row.type === "item/toolCall/progress" ||
              row.type === "item/agentMessage/delta",
          ),
        ),
      SLOW,
    );
    expect(failing).not.toBeNull();

    (failing as { fail(error: unknown): void } | null)?.fail(
      new Error("disk I/O error"),
    );

    for (const thread of threads) {
      await waitForStatus(harness, thread.id, "idle", 60_000);
      const rows = storedRows(harness, thread.id);
      expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
      expectOneOfEach(rows);
      const progress = progressOf(rows);
      expect(new Set(progress).size).toBe(progress.length);
    }
    expect(agentText(storedRows(harness, threads[0]?.id ?? ""))).toContain(
      "Waited 3 seconds.",
    );
    expect(agentText(storedRows(harness, threads[1]?.id ?? ""))).toMatch(
      /^word1 word2 .*word120\nend of the long reply$/su,
    );
    expect(await pluginLog(harness)).toContain(
      "the agent's storage failed and is being reopened: disk I/O error",
    );
    await send(harness, threads[0]?.id ?? "", "after the failure");
    await waitForTimeline(
      harness,
      threads[0]?.id ?? "",
      "echo: after the failure",
      SLOW,
    );
  }, 120_000);

  it("C1: deleting a thread stops its work and unmaps its conversation; the file keeps the rows and other threads go on", async () => {
    const doomed = await createThread(harness, '/tool wait {"seconds":30}');
    const kept = await createThread(harness, '/tool wait {"seconds":3}');
    await waitFor(
      "both tools to be running",
      () =>
        [doomed, kept].every(
          (thread) => progressOf(storedRows(harness, thread.id)).length > 0,
        ),
      SLOW,
    );
    const file = join(storageDirectory(harness), "harness.sqlite");
    const sizeBefore = (await stat(file)).size;

    const response = await harness.app.request(`/api/v1/threads/${doomed.id}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ childThreadsConfirmed: false }),
    });
    expect(response.status).toBe(200);

    await waitFor(
      "the plugin to carry the deletion out",
      async () =>
        (await pluginLog(harness)).includes(
          `thread ${doomed.id} was deleted: its work was stopped`,
        ),
      SLOW,
    );
    expect(await pluginLog(harness)).toContain(
      "pi-durable cannot delete a conversation",
    );
    expect((await stat(file)).size).toBeGreaterThanOrEqual(sizeBefore);

    await waitForStatus(harness, kept.id, "idle", SLOW);
    expect(completedTurns(harness, kept.id)).toEqual(["completed"]);
    expect(agentText(storedRows(harness, kept.id))).toContain(
      "Waited 3 seconds.",
    );

    await restart("a clean stop");
    await send(harness, kept.id, "after the deletion");
    await waitForTimeline(harness, kept.id, "echo: after the deletion", SLOW);
    expect(await pluginLog(harness)).not.toContain("no longer waits for");
  }, 120_000);
});
