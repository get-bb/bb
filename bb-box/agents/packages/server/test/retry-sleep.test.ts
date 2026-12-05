import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadState, ThreadSummary } from "@bb-box/agents-protocol";
import type { NodeActorNamespace } from "@bb-box/agents-runtime/node";
import { afterEach, describe, expect, it } from "vitest";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until(
  what: () => boolean | Promise<boolean>,
  ms = 15_000,
): Promise<void> {
  const end = Date.now() + ms;
  while (!(await what())) {
    if (Date.now() > end) throw new Error("Waited too long");
    await sleep(10);
  }
}

let bb: TestDeployment | undefined;
afterEach(async () => {
  await bb?.close();
  bb = undefined;
});

/**
 * When the thread is next woken, as the namespace has it. Not as its index has it: a wake-up
 * that keeps work going is written down once, and a server that starts again fires it at once
 * whatever time was written, so the index is not written again as the time moves.
 */
function alarmOf(threadId: string): number | null {
  const threads = bb!.platform.threads as NodeActorNamespace;
  return threads.alarmAt(threadId);
}

describe("a reply that failed and is tried again after a while", () => {
  it("wakes the thread when it is due, without keeping it loaded meanwhile", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "agents-retry-"));
    bb = await createTestDeployment({ dataDir });
    await bb.person("sawyer");
    const faux = bb.platform.models.faux!;
    const thread = await bb.api<ThreadSummary>(
      "sawyer",
      "POST",
      "/api/v1/threads",
      {
        text: "/fail 529 overloaded",
      },
    );
    // The first try failed, and the next waits for its backoff (two seconds and more).
    await until(() => faux.state.callCount >= 1);
    await sleep(100);
    const tries = faux.state.callCount;
    const at = alarmOf(thread.id);
    // Woken for the backoff's end, and not every keep-alive meanwhile.
    expect(at).not.toBeNull();
    expect(at!).toBeGreaterThan(Date.now());
    expect(at!).toBeLessThan(Date.now() + 10_000);
    // Nothing of it is held in memory: the thread can be unloaded during the wait, and it is the
    // alarm that brings it back to try again.
    expect(await bb.evictThread(thread.id)).toBe(true);
    await until(() => faux.state.callCount > tries);
    const state = await bb.api<ThreadState>(
      "sawyer",
      "GET",
      `/api/v1/threads/${thread.id}/state`,
    );
    expect(state.status).toBe("working");
  }, 30_000);
});
