/**
 * A message sent into a run that is going (a steer) is kept in two places: the harness's inbox,
 * and the thread's own note of it (`agents_steers`), which puts it back in the queue when the run
 * ends without taking it. A server that dies between two writes of either keeps the message:
 * each test stops one write from ever finishing, closes the server there, as a process that died
 * would leave it, and starts another over the same data.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { definePlugin, type ServerApi } from "@bb-box/agents-plugin";
import { defineTool, Type } from "@bb-box/agents-plugin/agent";
import type { ThreadState, ThreadSummary } from "@bb-box/agents-protocol";
import { afterEach, expect, it, vi } from "vitest";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";
import { ThreadQueue } from "../src/thread/queue.ts";

/** Gates a test opens by name. A run that called the `gate` tool is going until its gate opens. */
const gates = new Map<string, PromiseWithResolvers<void>>();
const gate = (name: string) => {
  if (!gates.has(name)) gates.set(name, Promise.withResolvers<void>());
  return gates.get(name)!;
};
const gated = definePlugin({
  manifest: { id: "gated", name: "Gated", core: true },
  server(bb: ServerApi) {
    bb.agent.extend({
      tools: [
        defineTool({
          name: "gate",
          description: "Wait until the test opens the gate",
          parameters: Type.Object({ name: Type.String() }),
          execute: async ({ name }, _api, context) => {
            const stopped = new Promise<void>((resolve) =>
              context.abortSignal?.addEventListener("abort", () => resolve(), {
                once: true,
              }),
            );
            await Promise.race([gate(name).promise, stopped]);
            return { output: [{ type: "text", text: `${name} opened` }] };
          },
        }),
      ],
    });
  },
});

const opened: TestDeployment[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const one of gates.values()) one.resolve();
  for (const bb of opened.splice(0)) await bb.close();
});

async function server(dataDir: string): Promise<TestDeployment> {
  const bb = await createTestDeployment({
    plugins: [gated],
    dataDir,
    env: { AGENTS_ECHO_TOKENS_PER_SECOND: "60" },
  });
  opened.push(bb);
  await bb.person("sawyer");
  return bb;
}

const users = (state: ThreadState) =>
  state.messages.filter((message) => message.role === "user");
const atRest = (state: ThreadState) =>
  !state.busy &&
  state.status === "idle" &&
  state.messages.at(-1)?.role === "assistant";
const running = (state: ThreadState) =>
  state.messages.some((message) =>
    message.parts.some(
      (part) => part.type === "tool" && part.status === "running",
    ),
  );

/** A server with a thread whose run waits at the gate `name`. */
async function heldRun(name: string) {
  const dataDir = mkdtempSync(join(tmpdir(), "agents-steer-crash-"));
  const first = await server(dataDir);
  const thread = await first.api<ThreadSummary>(
    "sawyer",
    "POST",
    "/api/v1/threads",
    {},
  );
  const send = (bb: TestDeployment, text: string, more: object = {}) =>
    bb.request("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text,
      requestId: `${name}-${text}`,
      ...more,
    });
  await send(first, `/tool gate ${JSON.stringify({ name })}`);
  await first.follow("sawyer", thread.id, running);
  return { dataDir, first, thread, send };
}

/**
 * Stop the next call of the queue's `method` from ever finishing, as a process that died there
 * would; resolves once a call has got there. `when` picks the call.
 */
function dieAt<K extends "takeBack" | "steered">(
  method: K,
  when: (...args: Parameters<ThreadQueue[K]>) => boolean = () => true,
): Promise<void> {
  const reached = Promise.withResolvers<void>();
  const real = ThreadQueue.prototype[method] as (
    ...args: unknown[]
  ) => Promise<void>;
  const dying = function (this: ThreadQueue, ...args: unknown[]) {
    if (!when(...(args as Parameters<ThreadQueue[K]>)))
      return real.apply(this, args);
    reached.resolve();
    return new Promise<never>(() => {});
  };
  vi.spyOn(ThreadQueue.prototype, method).mockImplementation(dying as never);
  return reached.promise;
}

it("a steer a held stop took out of the run is held after a death before it was back in the queue", async () => {
  const { dataDir, first, thread, send } = await heldRun("k1-hold");
  await send(first, "steer alone", { messageId: "k1-s" });
  await first.follow("sawyer", thread.id, (state) => state.queued.length === 1);
  // The stop takes the steer out of the run, and dies before the queue has it.
  const died = dieAt("takeBack", (_taken, back) => back.length > 0);
  void first
    .request("sawyer", "POST", `/api/v1/threads/${thread.id}/stop`, {
      holdQueue: true,
    })
    .catch(() => undefined);
  await died;
  await first.close();
  vi.restoreAllMocks();

  const second = await server(dataDir);
  gate("k1-hold").resolve();
  const state = await second.follow(
    "sawyer",
    thread.id,
    (state) =>
      atRest(state) &&
      (users(state).length > 1 ||
        state.queued.some((one) => one.held === true)),
  );
  expect(users(state)).toHaveLength(1);
  expect(state.queued).toMatchObject([{ id: "k1-s", held: true }]);

  // Let go, it is sent, once.
  await second.api(
    "sawyer",
    "POST",
    `/api/v1/threads/${thread.id}/queue/resume`,
  );
  const sent = await second.follow(
    "sawyer",
    thread.id,
    (state) =>
      atRest(state) && state.queued.length === 0 && users(state).length === 2,
  );
  expect(users(sent)[1]).toMatchObject({ clientId: "k1-s" });
});

it("a steer taken by the run before a death that kept its note from being written is not lost to a stop", async () => {
  const { dataDir, first, thread, send } = await heldRun("k1-admit");
  // The harness takes the steer, and the server dies before the thread notes it.
  const died = dieAt("steered");
  void send(first, "steer unnoted", { messageId: "k1-t" }).catch(
    () => undefined,
  );
  await died;
  await first.close();
  vi.restoreAllMocks();

  const second = await server(dataDir);
  await second.api("sawyer", "POST", `/api/v1/threads/${thread.id}/stop`, {
    holdQueue: true,
  });
  const state = await second.follow(
    "sawyer",
    thread.id,
    (state) => atRest(state) || (!state.busy && state.queued.length > 0),
  );
  expect(users(state)).toHaveLength(1);
  expect(state.queued).toMatchObject([{ id: "k1-t", held: true }]);
});

it("a steer noted before a death that kept the harness from having it is forgotten, and sent once when sent again", async () => {
  const { dataDir, first, thread, send } = await heldRun("k1-unsent");
  // The thread notes the steer, and the server dies before the harness has it.
  const died = Promise.withResolvers<void>();
  const real = ThreadQueue.prototype.steering;
  const dying = async function (
    this: ThreadQueue,
    ...args: Parameters<ThreadQueue["steering"]>
  ) {
    await real.apply(this, args);
    died.resolve();
    return new Promise<never>(() => {});
  };
  vi.spyOn(ThreadQueue.prototype, "steering").mockImplementation(
    dying as never,
  );
  void send(first, "steer unsent", { messageId: "k1-u" }).catch(
    () => undefined,
  );
  await died.promise;
  await first.close();
  vi.restoreAllMocks();

  const second = await server(dataDir);
  await second.api("sawyer", "POST", `/api/v1/threads/${thread.id}/stop`, {
    holdQueue: true,
  });
  const stopped = await second.follow("sawyer", thread.id, atRest);
  expect(users(stopped)).toHaveLength(1);
  expect(stopped.queued).toEqual([]);
  // Its sender, never answered, sends it again: it is sent, once.
  const again = await send(second, "steer unsent", { messageId: "k1-u" });
  expect(again.status, await again.clone().text()).toBeLessThan(300);
  const state = await second.follow(
    "sawyer",
    thread.id,
    (state) => atRest(state) && users(state).length === 2,
  );
  expect(users(state).map((one) => one.clientId)).toEqual([undefined, "k1-u"]);
});
