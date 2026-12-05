import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { definePlugin, type ServerApi } from "@bb-box/agents-plugin";
import type { ThreadState, ThreadSummary } from "@bb-box/agents-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { OVERDUE_WAKE_MS } from "../src/overdue-wake.ts";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until(
  what: () => boolean | Promise<boolean>,
  ms = 10_000,
): Promise<void> {
  const end = Date.now() + ms;
  while (!(await what())) {
    if (Date.now() > end) throw new Error("Waited too long");
    await sleep(10);
  }
}

/**
 * A plugin that, once a test says so, always asks a thread to be woken at a time already passed.
 * Only in a thread: a store is woken for its own reasons (the server's, to let go of old uploads),
 * and each of its wake-ups would count here.
 */
const stuck = { due: null as number | null, ticks: 0 };
const plugin = definePlugin({
  manifest: { id: "stuck", name: "stuck", core: true },
  server(bb: ServerApi) {
    if (bb.realm !== "thread") return;
    bb.wake({
      tick: () => {
        stuck.ticks++;
      },
      next: () => stuck.due,
    });
  },
});

/**
 * Two wake-ups of one plugin, woken in this order by the same alarm. The first looks when it is
 * due. The second does what comes after the first's tick in that alarm: it makes the first due
 * (a pull request tracked meanwhile), or it takes longer than the wait the first asked for (the
 * rest of a busy alarm).
 */
const late = {
  due: null as number | null,
  looked: 0,
  again: false,
  track: false,
  slow: false,
  /** The second wake-up's tick makes the end of the alarm slow, after the thread tried to settle. */
  holdEnd: false,
  slowEnd: false,
};
const looks = definePlugin({
  manifest: { id: "looks", name: "looks", core: true },
  server(bb: ServerApi) {
    if (bb.realm !== "thread") return;
    bb.wake({
      tick: () => {
        if (late.due === null || late.due > Date.now()) return;
        late.looked++;
        // Once more in a second, as a plugin that looks every so often asks.
        late.due = late.again ? Date.now() + 1_000 : null;
        late.again = false;
      },
      next: () => late.due,
    });
    bb.wake({
      tick: async () => {
        if (late.track) {
          late.track = false;
          late.due = Date.now();
        }
        if (late.slow) await sleep(1_500);
        if (late.holdEnd) {
          late.holdEnd = false;
          late.slowEnd = true;
        }
      },
      next: () => (late.track ? Date.now() : null),
      // Asked as the alarm is set again, after the thread tried to settle.
      working: async () => {
        if (late.slowEnd) {
          late.slowEnd = false;
          await sleep(3_000);
        }
        return false;
      },
    });
  },
});

let bb: TestDeployment | undefined;
let dataDir = "";
afterEach(async () => {
  stuck.due = null;
  stuck.ticks = 0;
  Object.assign(late, {
    due: null,
    looked: 0,
    again: false,
    track: false,
    slow: false,
    holdEnd: false,
    slowEnd: false,
  });
  await bb?.close();
  bb = undefined;
});

function alarmOf(threadId: string): number | null {
  const index = new DatabaseSync(join(dataDir, "threads", "_alarms.sqlite"), {
    readOnly: true,
  });
  try {
    const row = index
      .prepare("SELECT at FROM alarms WHERE name = ?")
      .get(threadId) as { at: number } | undefined;
    return row?.at ?? null;
  } finally {
    index.close();
  }
}

describe("a plugin that asks to be woken at a time already passed", () => {
  it("is woken once and then a while later, not again and again", async () => {
    dataDir = mkdtempSync(join(tmpdir(), "agents-overdue-"));
    bb = await createTestDeployment({ plugins: [plugin, looks], dataDir });
    await bb.person("sawyer");
    const thread = await bb.api<ThreadSummary>(
      "sawyer",
      "POST",
      "/api/v1/threads",
      { text: "hi" },
    );
    const state = () =>
      bb!.api<ThreadState>(
        "sawyer",
        "GET",
        `/api/v1/threads/${thread.id}/state`,
      );
    await until(async () => {
      const found = await state();
      return !found.busy && found.status !== "working";
    });

    // Due now, and never dealt with: what a record of a machine the thread no longer has did.
    stuck.due = Date.now() - 1_000;
    await state();
    await until(() => stuck.ticks > 0);
    await sleep(500);
    expect(stuck.ticks).toBe(1);
    const at = alarmOf(thread.id);
    expect(at).not.toBeNull();
    expect(at!).toBeGreaterThan(Date.now() + OVERDUE_WAKE_MS - 5_000);

    // Asked by a request rather than just after a tick, a time already passed still wakes it.
    await state();
    await until(() => stuck.ticks > 1);
  });
});

describe("what comes due while an alarm goes on, after it was looked at", () => {
  const restingThread = async (env: Record<string, string> = {}) => {
    dataDir = mkdtempSync(join(tmpdir(), "agents-overdue-"));
    bb = await createTestDeployment({ plugins: [plugin, looks], dataDir, env });
    await bb.person("sawyer");
    const thread = await bb.api<ThreadSummary>(
      "sawyer",
      "POST",
      "/api/v1/threads",
      { text: "hi" },
    );
    const state = () =>
      bb!.api<ThreadState>(
        "sawyer",
        "GET",
        `/api/v1/threads/${thread.id}/state`,
      );
    await until(async () => {
      const found = await state();
      return !found.busy && found.status !== "working";
    });
    return { thread, state };
  };

  it("wakes a plugin at once that was made due after its tick", async () => {
    const { state } = await restingThread();
    // The second wake-up makes the first due after the first was woken and had nothing to do:
    // what was asked for is new, and is looked at at once, not in half a minute.
    late.track = true;
    await state();
    await until(() => late.looked === 1);
    expect(late.due).toBeNull();
  });

  it("wakes a plugin at once whose later time went by while the alarm went on", async () => {
    const { state } = await restingThread();
    // The first looks and asks to look again in a second; the rest of the alarm takes longer.
    late.due = Date.now();
    late.again = true;
    late.slow = true;
    await state();
    await until(() => late.looked === 1);
    late.slow = false;
    await until(() => late.looked === 2);
    expect(late.due).toBeNull();
  });

  it("settles the thread at once when its time went by while the alarm went on", async () => {
    // Due to settle by itself three seconds after its last run, as a thread whose pull request
    // was closed a moment from now is.
    const { thread, state } = await restingThread({
      AGENTS_AUTO_SETTLE_MS: "3000",
    });
    const summary = () =>
      bb!.api<ThreadSummary>("sawyer", "GET", `/api/v1/threads/${thread.id}`);
    // Woken a second from now, when the settling is not yet due; the alarm then takes longer.
    late.due = Date.now() + 1_000;
    late.holdEnd = true;
    await state();
    await until(() => late.looked === 1);
    expect((await summary()).settledAt).toBeNull();
    await until(async () => (await summary()).settledBy === "auto");
  });
});
