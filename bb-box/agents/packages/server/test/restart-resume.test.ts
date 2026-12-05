// A run that was under way when its server stopped carries on as the next server starts, and
// not when its keep-alive wake-up comes due (20 s after it was set) or someone opens the thread.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadState, ThreadSummary } from "@bb-box/agents-protocol";
import { afterAll, describe, expect, it } from "vitest";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const dataDir = mkdtempSync(join(tmpdir(), "agents-restart-resume-"));
// A reply that takes a while to write: about 1,000 words at 100 tokens a second.
const env = { AGENTS_ECHO_TOKENS_PER_SECOND: "100" };
const opened: TestDeployment[] = [];
afterAll(async () => {
  for (const bb of opened) await bb.close();
});

async function server(): Promise<TestDeployment> {
  const bb = await createTestDeployment({ dataDir, env });
  opened.push(bb);
  await bb.person("sawyer");
  return bb;
}

describe("a server that starts again", () => {
  it("carries on the runs that were under way at once", async () => {
    const first = await server();
    const thread = await first.api<ThreadSummary>(
      "sawyer",
      "POST",
      "/api/v1/threads",
      {},
    );
    await first.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "word ".repeat(1_000),
      requestId: "long",
    });
    await first.follow("sawyer", thread.id, (state) =>
      state.messages.some(
        (message) => message.role === "assistant" && message.status !== "done",
      ),
    );
    await first.close();

    const second = await server();
    const back = Date.now();
    // Nothing asks about the thread meanwhile.
    await sleep(2_000);
    const state = await second.api<ThreadState>(
      "sawyer",
      "GET",
      `/api/v1/threads/${thread.id}/state`,
    );
    const after = state.messages.filter(
      (message) => (message.createdAt ?? 0) >= back,
    );
    expect(after.length).toBeGreaterThan(0);
    expect(after[0]!.role).toBe("assistant");
    // Begun before anything asked for the thread.
    expect(after[0]!.createdAt).toBeLessThan(back + 1_500);
  }, 30_000);
});
