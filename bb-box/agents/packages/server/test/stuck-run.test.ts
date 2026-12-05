import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { definePlugin, type ServerApi } from "@bb-box/agents-plugin";
import { defineTool, Type } from "@bb-box/agents-plugin/agent";
import type { ThreadFlight } from "@bb-box/agents-plugin";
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
    await sleep(10);
  }
}

/** `gate` is let go of only when a test is over, so that its deployment can close. */
const held = { holding: 0, gate: Promise.withResolvers<void>() };
const plugin = definePlugin({
  manifest: { id: "stuck", name: "stuck", core: true },
  server(bb: ServerApi) {
    bb.agent.extend({
      tools: [
        defineTool({
          name: "hang",
          description: "Never answers, and does not listen for being stopped",
          parameters: Type.Object({}),
          execute: async () => {
            held.holding++;
            await held.gate.promise;
            return { output: [{ type: "text", text: "let go" }] };
          },
        }),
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
  held.gate = Promise.withResolvers<void>();
  bb = undefined;
  held.holding = 0;
});

const state = (threadId: string) =>
  bb!.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`);
const send = (threadId: string, text: string) =>
  bb!.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
    text,
    requestId: crypto.randomUUID(),
  });

async function deployment(
  env: Record<string, string> = {},
): Promise<TestDeployment> {
  bb = await createTestDeployment({
    plugins: [plugin],
    dataDir: mkdtempSync(join(tmpdir(), "agents-stuck-")),
    env,
  });
  await bb.person("sawyer");
  return bb;
}

describe("a run held by a tool call that never ends and does not listen for a stop", () => {
  it("is ended by Stop, which answers, and the next message runs", async () => {
    await deployment({ AGENTS_STOP_WAIT_MS: "300" });
    const thread = await bb!.api<ThreadSummary>(
      "sawyer",
      "POST",
      "/api/v1/threads",
      {
        text: "/tool hang {}",
      },
    );
    await until(() => held.holding === 1);
    const before = await state(thread.id);
    expect(before.busy).toBe(true);
    expect(before.status).toBe("working");
    // The stop answers although the call never does.
    await bb!.api("sawyer", "POST", `/api/v1/threads/${thread.id}/stop`);
    await until(async () => {
      const found = await state(thread.id);
      return !found.busy && found.status !== "working";
    });
    const stopped = await state(thread.id);
    const reply = stopped.messages.findLast(
      (message) => message.role === "assistant",
    );
    expect(reply?.status).toBe("aborted");
    // The call was not run again by the actor that took over.
    expect(held.holding).toBe(1);
    // The thread is usable: the next message starts a run of its own and is answered.
    await send(thread.id, "hello again");
    await until(async () => {
      const found = await state(thread.id);
      const last = found.messages.at(-1);
      return (
        !found.busy && last?.role === "assistant" && last.status === "done"
      );
    });
    const after = await state(thread.id);
    expect(JSON.stringify(after.messages.at(-1)?.parts)).toContain(
      "hello again",
    );
    expect(held.holding).toBe(1);
  }, 30_000);

  it("says what is unfinished and how its latest tasks ended, and nothing that was said", async () => {
    await deployment({ AGENTS_STOP_WAIT_MS: "300" });
    const thread = await bb!.api<ThreadSummary>(
      "sawyer",
      "POST",
      "/api/v1/threads",
      {
        text: "/tool hang {}",
        private: true,
      },
    );
    await until(() => held.holding === 1);
    const flight = () =>
      bb!.api<ThreadFlight>(
        "sawyer",
        "GET",
        `/api/v1/threads/${thread.id}/flight`,
      );
    const during = await flight();
    expect(during).toMatchObject({
      scheduling: "running",
      live: true,
      running: true,
      stall: null,
    });
    // The tool call is a task of its own that is running, and the model's step waits on it.
    expect(during.tasks.join("\n")).toMatch(/pi\.tool running/);
    expect(during.tasks.join("\n")).toMatch(/pi\.generation waiting>\d+/);
    expect(during.submissions).toMatchObject([
      { status: "placed", type: "input" },
    ]);
    expect(during.recent[0]).toMatchObject({
      kind: "pi.tool",
      status: "running",
    });
    expect(JSON.stringify(during)).not.toContain("/tool hang");

    await bb!.api("sawyer", "POST", `/api/v1/threads/${thread.id}/stop`);
    await until(async () => !(await state(thread.id)).busy);
    const after = await flight();
    expect(after).toMatchObject({
      live: false,
      running: false,
      tasks: [],
      submissions: [],
    });
    expect(after.recent.every((task) => task.status === "terminal")).toBe(true);
    // The message that started the run is among the inputs, settled now.
    const input = after.inputs.find((one) => one.type === "input");
    expect(input?.status).not.toBe("placed");
    expect(input?.status).not.toBe("queued");
    // Somebody who may not read the thread is told nothing of it.
    await bb!.person("mallory");
    const refused = await bb!.request(
      "mallory",
      "GET",
      `/api/v1/threads/${thread.id}/flight`,
    );
    expect(refused.status).toBeGreaterThanOrEqual(403);
  }, 30_000);
});

describe("a message that arrives while a reply is being written, when that reply then fails", () => {
  it("is not left waiting for a run that is over: it starts the next one", async () => {
    // At the pace a person sees, so that the reply is still being written when the next arrives.
    await deployment({ AGENTS_ECHO_TOKENS_PER_SECOND: "60" });
    const thread = await bb!.api<ThreadSummary>(
      "sawyer",
      "POST",
      "/api/v1/threads",
      {
        text: "/tool quick {}\n/then-fail The provider broke off",
      },
    );
    const flight = () =>
      bb!.api<ThreadFlight>(
        "sawyer",
        "GET",
        `/api/v1/threads/${thread.id}/flight`,
      );
    // The reply after the tool's result is being written: it takes a second or two to fail.
    await until(async () => {
      const found = await state(thread.id);
      const last = found.messages.at(-1);
      return (
        last?.role === "assistant" &&
        last.status === "streaming" &&
        last.parts.some((part) => part.type === "thinking")
      );
    });
    await send(thread.id, "and another thing");
    await until(async () =>
      (await state(thread.id)).messages.some(
        (message) => message.error === "The provider broke off",
      ),
    );
    const seen: string[] = [];
    for (let n = 0; n < 20; n++) {
      await sleep(250);
      const found = await state(thread.id);
      const now = await flight();
      const line = `busy=${found.busy} status=${found.status} live=${now.live} running=${now.running} tasks=${now.tasks.length} submissions=${JSON.stringify(now.submissions)} last=${found.messages.at(-1)?.role}:${found.messages.at(-1)?.status}`;
      if (seen.at(-1) !== line) seen.push(line);
    }
    console.log(
      `after the failed reply:\n  ${seen.join("\n  ")}\n  inputs ${JSON.stringify((await flight()).inputs)}`,
    );
    // The message that waited is answered by a run of its own.
    const after = await state(thread.id);
    expect(after.busy).toBe(false);
    expect(JSON.stringify(after.messages.at(-1)?.parts)).toContain(
      "and another thing",
    );
    expect(await flight()).toMatchObject({
      live: false,
      tasks: [],
      submissions: [],
    });
  }, 30_000);
});
