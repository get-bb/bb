import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { definePlugin, type ServerApi } from "@bb-box/agents-plugin";
import {
  defineTool,
  GenerationTask,
  hook,
  section,
  Type,
} from "@bb-box/agents-plugin/agent";
import type { ThreadState, ThreadSummary } from "@bb-box/agents-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until(
  what: () => boolean | Promise<boolean>,
  ms = 10_000,
): Promise<void> {
  const end = Date.now() + ms;
  while (!(await what())) {
    if (Date.now() > end) throw new Error("Waited too long");
    await sleep(20);
  }
}

/** What the plugin below holds the run up with, let go of when a test is over. */
const held = {
  gate: Promise.withResolvers<void>(),
  sections: 0,
  hooks: 0,
  on: false,
};

/**
 * A plugin whose part in a run never ends, while `held.on` says so: its prompt section and its
 * hook after a round of tools wait for good, as a plugin's call to another actor or a machine was
 * seen to.
 */
const stuck = definePlugin({
  manifest: { id: "stuck-between", name: "stuck between", core: true },
  server(bb: ServerApi) {
    bb.agent.extend({
      sections: [
        section("stuck", async () => {
          if (!held.on) return "nothing to say";
          held.sections++;
          await held.gate.promise;
          return "let go";
        }),
      ],
      hooks: [
        hook(GenerationTask, {
          async afterTools() {
            if (!held.on) return;
            held.hooks++;
            await held.gate.promise;
          },
        }),
      ],
      tools: [
        defineTool({
          name: "quick",
          description: "Answers at once",
          parameters: Type.Object({}),
          execute: async () => ({
            output: [{ type: "text" as const, text: "quick answer" }],
          }),
        }),
      ],
    });
  },
});

let bb: TestDeployment | undefined;
afterEach(async () => {
  held.gate.resolve();
  await bb?.close();
  bb = undefined;
  held.gate = Promise.withResolvers<void>();
  held.sections = 0;
  held.hooks = 0;
  held.on = false;
});

async function deployment(
  env: Record<string, string>,
): Promise<TestDeployment> {
  bb = await createTestDeployment({
    plugins: [stuck],
    dataDir: mkdtempSync(join(tmpdir(), "agents-hung-")),
    env,
  });
  await bb.person("sawyer");
  return bb;
}

const state = (threadId: string) =>
  bb!.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`);
const start = (text: string) =>
  bb!.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", { text });
const settled = async (threadId: string, ms: number) => {
  await until(async () => {
    const found = await state(threadId);
    const last = found.messages.at(-1);
    return (
      !found.busy && last?.role === "assistant" && last.status !== "streaming"
    );
  }, ms);
  return state(threadId);
};

describe("a request to the model that nothing ever comes of", () => {
  it("is given up on and tried again, and the run goes on to its answer", async () => {
    await deployment({ AGENTS_MODEL_IDLE_MS: "300" });
    const thread = await start("/hang 1");
    const after = await settled(thread.id, 15_000);
    const replies = after.messages.filter(
      (message) => message.role === "assistant",
    );
    // The try that was given up on is kept as a failed reply, and the next one answered.
    expect(replies.map((reply) => reply.status)).toEqual(["error", "done"]);
    expect(replies[0]!.error).toBe(
      "The request to the model timed out: nothing came of it for 300 ms.",
    );
    expect(JSON.stringify(replies[1]!.parts)).toContain("You said: /hang 1");
  }, 30_000);

  // On a busy machine the runtime's timer for an alarm goes off late, and the thread, looked at
  // meanwhile, decides its wake-up again: its backoff over, the retry is live work, which is
  // worth only the keep-alive (20 s). The wake-up that is due is left to go off.
  it("is tried again when its backoff is over, though the wake-up for it goes off late", async () => {
    const real = globalThis.setTimeout;
    globalThis.setTimeout = ((
      fn: (...args: unknown[]) => void,
      ms?: number,
      ...args: unknown[]
    ) => {
      const alarm = /packages[\\/]runtime[\\/]src[\\/]node[\\/]/.test(
        new Error().stack ?? "",
      );
      return real(() => fn(...args), alarm ? (ms ?? 0) + 500 : ms);
    }) as typeof setTimeout;
    try {
      await deployment({ AGENTS_MODEL_IDLE_MS: "300" });
      const thread = await start("/hang 1");
      // Looked at every 20 ms throughout, as the thread's page does.
      const after = await settled(thread.id, 10_000);
      const replies = after.messages.filter(
        (message) => message.role === "assistant",
      );
      expect(replies.map((reply) => reply.status)).toEqual(["error", "done"]);
    } finally {
      globalThis.setTimeout = real;
    }
  }, 30_000);

  it("ends the run in words once its tries are spent, and the next message runs", async () => {
    await deployment({ AGENTS_MODEL_IDLE_MS: "300" });
    const thread = await start("/hang");
    // Four tries, two, four and eight seconds apart.
    const after = await settled(thread.id, 30_000);
    const replies = after.messages.filter(
      (message) => message.role === "assistant",
    );
    expect(replies).toHaveLength(4);
    expect(replies.every((reply) => reply.status === "error")).toBe(true);
    expect(replies.at(-1)!.error).toMatch(/timed out/);
    expect(after.busy).toBe(false);
    await bb!.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "hello again",
      requestId: crypto.randomUUID(),
    });
    const again = await settled(thread.id, 10_000);
    expect(JSON.stringify(again.messages.at(-1)?.parts)).toContain(
      "hello again",
    );
  }, 60_000);
});

describe("a plugin whose part in a run never ends", () => {
  it("does not hold the run up after a round of tools", async () => {
    await deployment({ AGENTS_PREPARE_WAIT_MS: "300" });
    held.on = true;
    const thread = await start("/tool quick {}");
    const after = await settled(thread.id, 15_000);
    expect(held.hooks).toBeGreaterThan(0);
    expect(held.sections).toBeGreaterThan(0);
    const last = after.messages.at(-1)!;
    expect(last.status).toBe("done");
    expect(JSON.stringify(last.parts)).toContain("quick answer");
  }, 30_000);
});
