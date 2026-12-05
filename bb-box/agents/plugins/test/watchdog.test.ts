import { definePlugin, type ServerApi } from "@bb-box/agents-plugin";
import {
  defineTool,
  GenerationTask,
  hook,
  Type,
} from "@bb-box/agents-plugin/agent";
import type { ThreadState, ThreadSummary } from "@bb-box/agents-protocol";
import type { ActorHost } from "@bb-box/agents-runtime";
import {
  createTestDeployment,
  type TestDeployment,
} from "@bb-box/agents-server/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { builtinPlugins } from "../index.ts";
import { standInComputerPlugin } from "./stand-in-computer.ts";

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

const STALLED = "This run stopped making progress. Send a message to continue.";
const held = {
  /** Let go of only when a test is over, so that its deployment can close. */
  gate: Promise.withResolvers<void>(),
  holding: 0,
  model: undefined as PromiseWithResolvers<void> | undefined,
  asked: 0,
};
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
      ],
      hooks: [
        // A model that takes its time: the request to it waits here for as long as the test says.
        hook(GenerationTask, {
          beforeRequest: async () => {
            held.asked++;
            await held.model?.promise;
            return undefined;
          },
        }),
      ],
    });
  },
});

/** The threads' clock, which a test moves, and each thread's host as its runtime made it. */
const clock = { offset: 0 };
const hosts = new Map<string, ActorHost>();
let bb: TestDeployment | undefined;
const log = vi.spyOn(console, "log");
const stalledLines = () =>
  log.mock.calls
    .map((call) => String(call[0]))
    .filter((line) => line.startsWith("[thread] stalled"));

afterEach(async () => {
  held.model?.resolve();
  held.gate.resolve();
  await bb?.close();
  held.gate = Promise.withResolvers<void>();
  bb = undefined;
  held.holding = 0;
  held.asked = 0;
  held.model = undefined;
  clock.offset = 0;
  hosts.clear();
  log.mockClear();
});

async function deployment(): Promise<TestDeployment> {
  bb = await createTestDeployment({
    plugins: [...builtinPlugins, standInComputerPlugin, plugin],
    env: { AGENTS_SANDBOX: "stand-in" },
    threadHost: (host) => {
      hosts.set(host.name, host);
      return {
        ...host,
        now: () => host.now() + clock.offset,
        setAlarm: (at) => host.setAlarm(at === null ? null : at - clock.offset),
        getAlarm: async () => {
          const at = await host.getAlarm();
          return at === null ? null : at + clock.offset;
        },
      };
    },
  });
  await bb.person("sawyer");
  return bb;
}

const state = (threadId: string) =>
  bb!.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`);
const send = (
  threadId: string,
  text: string,
  more: Record<string, unknown> = {},
) =>
  bb!.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
    text,
    requestId: crypto.randomUUID(),
    ...more,
  });
const start = (text: string) =>
  bb!.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", { text });

/** Move the thread's clock on, waking the thread every twenty seconds of it as its alarm does. */
async function pass(threadId: string, ms: number): Promise<void> {
  const threads = bb!.platform.threads as unknown as {
    wake(name: string): Promise<void>;
  };
  await threads.wake(threadId);
  for (let gone = 0; gone < ms; gone += 20_000) {
    clock.offset += 20_000;
    await threads.wake(threadId);
  }
}

describe("a thread that is looked at on every wake-up for a run that stopped making progress", () => {
  it("leaves a tool call alone that has been running for ten minutes", async () => {
    await deployment();
    const thread = await start("/tool hang {}");
    await until(() => held.holding === 1);
    await pass(thread.id, 10 * 60_000);
    const found = await state(thread.id);
    expect(found.busy).toBe(true);
    expect(JSON.stringify(found.messages.at(-1)?.parts)).toContain(
      '"status":"running"',
    );
    expect(JSON.stringify(found.messages)).not.toContain(STALLED);
    // Not replaced either: the call was made once.
    expect(held.holding).toBe(1);
    expect(stalledLines()).toEqual([]);
  }, 60_000);

  it("leaves a question alone that has waited an hour for a person", async () => {
    await deployment();
    const thread = await start(
      `/tool ask_user ${JSON.stringify({ question: "Which one?", choices: ["This", "That"] })}`,
    );
    await until(async () => (await state(thread.id)).requests.length === 1);
    await until(async () => !(await state(thread.id)).busy);
    const before = await state(thread.id);
    await pass(thread.id, 60 * 60_000);
    const found = await state(thread.id);
    expect(found.requests).toEqual(before.requests);
    expect(found.messages).toEqual(before.messages);
    expect(stalledLines()).toEqual([]);
  }, 60_000);

  it("leaves a model alone that takes minutes to answer", async () => {
    await deployment();
    held.model = Promise.withResolvers<void>();
    const thread = await start("hello there");
    await until(() => held.asked === 1);
    await pass(thread.id, 5 * 60_000);
    const waiting = await state(thread.id);
    expect(waiting.busy).toBe(true);
    expect(JSON.stringify(waiting.messages)).not.toContain(STALLED);
    expect(held.asked).toBe(1);
    held.model.resolve();
    await until(async () => {
      const found = await state(thread.id);
      return !found.busy && found.messages.at(-1)?.role === "assistant";
    });
    const found = await state(thread.id);
    expect(found.messages.at(-1)?.status).toBe("done");
    expect(JSON.stringify(found.messages.at(-1)?.parts)).toContain(
      "hello there",
    );
    expect(stalledLines()).toEqual([]);
  }, 60_000);

  it("leaves a message alone that waits in the queue behind a run that is going", async () => {
    await deployment();
    const thread = await start("/tool hang {}");
    await until(() => held.holding === 1);
    await send(thread.id, "after that", {
      delivery: "queue",
      messageId: "q-1",
    });
    await pass(thread.id, 10 * 60_000);
    const found = await state(thread.id);
    expect(found.busy).toBe(true);
    expect(found.queued.map((queued) => queued.text)).toEqual(["after that"]);
    expect(JSON.stringify(found.messages)).not.toContain(STALLED);
    expect(held.holding).toBe(1);
    expect(stalledLines()).toEqual([]);
  }, 60_000);

  it("takes up once a run that has nothing running, then ends it in words, and the next message runs", async () => {
    await deployment();
    const thread = await start("/tool hang {}");
    await until(() => held.holding === 1);
    // The run's tool call becomes a task that nothing in the next actor can run, and the actor
    // is replaced as a restart replaces it: the run is live, waits for that task, and has
    // nothing running.
    const host = hosts.get(thread.id)!;
    const task = await host.sql.get<{ id: number }>(
      "SELECT id FROM tasks WHERE status != 'terminal' ORDER BY id DESC LIMIT 1",
    );
    await host.sql.run(
      "UPDATE tasks SET kind = 'gone', record = json_set(record, '$.kind', 'gone') WHERE id = ?",
      task!.id,
    );
    await host.reset();
    // Under the time: only noted.
    await pass(thread.id, 80_000);
    expect(stalledLines()).toEqual([]);
    expect((await state(thread.id)).busy).toBe(true);
    // Past it: taken up again, once, and said in the log with what the run was on.
    await pass(thread.id, 40_000);
    expect(stalledLines()).toHaveLength(1);
    expect(stalledLines()[0]).toContain("taken up again");
    expect(stalledLines()[0]).toContain("gone blocked(missing_task)");
    expect(stalledLines()[0]).toContain("hang:");
    await pass(thread.id, 60_000);
    expect(stalledLines()).toHaveLength(1);
    expect(JSON.stringify((await state(thread.id)).messages)).not.toContain(
      STALLED,
    );
    // A whole time after that with nothing running still: ended, and the thread says so.
    await pass(thread.id, 60_000);
    expect(stalledLines()).toHaveLength(2);
    expect(stalledLines()[1]).toContain("ended");
    await until(async () => !(await state(thread.id)).busy);
    const ended = await state(thread.id);
    expect(ended.status).not.toBe("working");
    expect(ended.messages.at(-1)).toMatchObject({
      role: "assistant",
      status: "error",
      error: STALLED,
    });
    // The call that hung was not made again, and the thread is usable.
    expect(held.holding).toBe(1);
    await send(thread.id, "hello again");
    await until(async () => {
      const found = await state(thread.id);
      const last = found.messages.at(-1);
      return (
        !found.busy && last?.role === "assistant" && last.status === "done"
      );
    });
    expect(
      JSON.stringify((await state(thread.id)).messages.at(-1)?.parts),
    ).toContain("hello again");
    // And it is not ended a second time.
    await pass(thread.id, 5 * 60_000);
    expect(stalledLines()).toHaveLength(2);
  }, 60_000);
});
