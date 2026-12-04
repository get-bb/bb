import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { definePlugin, type ServerApi } from "@do-code/plugin";
import type { ThreadState, ThreadSummary } from "@do-code/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { OVERDUE_WAKE_MS } from "../src/overdue-wake.ts";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until(what: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> {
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

let bb: TestDeployment | undefined;
let dataDir = "";
afterEach(async () => {
  stuck.due = null;
  stuck.ticks = 0;
  await bb?.close();
  bb = undefined;
});

function alarmOf(threadId: string): number | null {
  const index = new DatabaseSync(join(dataDir, "threads", "_alarms.sqlite"), { readOnly: true });
  try {
    const row = index.prepare("SELECT at FROM alarms WHERE name = ?").get(threadId) as
      | { at: number }
      | undefined;
    return row?.at ?? null;
  } finally {
    index.close();
  }
}

describe("a plugin that asks to be woken at a time already passed", () => {
  it("is woken once and then a while later, not again and again", async () => {
    dataDir = mkdtempSync(join(tmpdir(), "docode-overdue-"));
    bb = await createTestDeployment({ plugins: [plugin], dataDir });
    await bb.person("sawyer");
    const thread = await bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", { text: "hi" });
    const state = () => bb!.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${thread.id}/state`);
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
