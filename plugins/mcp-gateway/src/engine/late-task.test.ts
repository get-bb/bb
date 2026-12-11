import { afterEach, describe, expect, it } from "vitest";
import { TASKS_EXTENSION_ID } from "../testing/fake-tasks.js";
import type { FakeServer } from "../testing/fake-server.js";
import { createTestRig } from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";
import type { Principal } from "../tokens.js";

let rig: TestRig | null = null;
afterEach(async () => {
  await rig?.close();
  rig = null;
});

const THREAD: Principal = {
  tokenId: "token-thread",
  threadId: "thr_late",
  projectId: "proj_late",
  hostId: null,
};

function gate(): { until: Promise<void>; open(): void } {
  let open = (): void => undefined;
  const until = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { until, open };
}

function start(
  until: Promise<void>,
  options: { lateAnswerMs?: number } = {},
): {
  current: TestRig;
  fake: FakeServer;
  stats: { open: number; aborted: number };
} {
  const stats = { open: 0, aborted: 0 };
  const current = createTestRig({
    servers: { fake: "modern" },
    tasks: ["fake"],
    holdAnswers: { method: "tools/call", until, stats },
    ...(options.lateAnswerMs === undefined
      ? {}
      : { gateway: { lateAnswerMs: options.lateAnswerMs } }),
  });
  rig = current;
  const fake = current.servers.fake;
  if (fake === undefined) throw new Error("no fake server");
  return { current, fake, stats };
}

const statuses = (fake: FakeServer): string[] =>
  [...fake.tasks.tasks.values()].map((task) => task.status);

const stoppedBeforeAnswer = (current: TestRig): number =>
  current.events.filter(
    (entry) => entry.event === "tool-call-stopped-before-answer",
  ).length;

const cancelledLate = (current: TestRig): number =>
  current.events.filter((entry) => entry.event === "task-cancelled-after-stop")
    .length;

describe("a task handle that arrives after the caller stopped", () => {
  it("cancels the task when a thread stops before bb has the handle", async () => {
    const answers = gate();
    const { current, fake } = start(answers.until);
    const stop = new AbortController();
    const pending = current.gateway.callTool({
      name: "fake__long_job",
      arguments: { delayMs: 30_000 },
      principal: THREAD,
      signal: stop.signal,
    });
    await expect.poll(() => fake.tasks.tasks.size).toBe(1);
    stop.abort(new Error("the thread stopped"));
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain('"taskId"');
    answers.open();
    await expect.poll(() => fake.tasks.cancels.length).toBe(1);
    expect(statuses(fake)).toEqual(["cancelled"]);
    expect(cancelledLate(current)).toBe(1);
  });

  it("cancels the task when a modern client withdraws its call before bb has the handle, and gives it no task", async () => {
    const answers = gate();
    const { current, fake } = start(answers.until);
    const withdraw = new AbortController();
    const replied = current.gateway
      .handle(
        new Request("http://gateway.test/mcp", {
          method: "POST",
          signal: withdraw.signal,
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "tools/call",
            "mcp-name": "fake__long_job",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "fake__long_job",
              arguments: { delayMs: 30_000 },
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": {
                  name: "late-client",
                  version: "1.0.0",
                },
                "io.modelcontextprotocol/clientCapabilities": {
                  extensions: { [TASKS_EXTENSION_ID]: {} },
                },
              },
            },
          }),
        }),
        { kind: "aggregate" },
        THREAD,
      )
      .then((response) => response.text())
      .catch((error: unknown) => String(error));
    await expect.poll(() => fake.tasks.tasks.size).toBe(1);
    withdraw.abort(new Error("the client cancelled"));
    expect(await replied).not.toContain('"resultType":"task"');
    answers.open();
    await expect.poll(() => fake.tasks.cancels.length).toBe(1);
    expect(statuses(fake)).toEqual(["cancelled"]);
  });

  it("cancels the task when a legacy client sends notifications/cancelled before bb has the handle", async () => {
    const answers = gate();
    const { current, fake } = start(answers.until);
    const client = await current.connect({
      era: "legacy",
      view: { kind: "aggregate" },
      principal: THREAD,
    });
    const withdraw = new AbortController();
    const called = client
      .callTool(
        { name: "fake__long_job", arguments: { delayMs: 30_000 } },
        { signal: withdraw.signal },
      )
      .then(
        () => "answered",
        () => "cancelled",
      );
    await expect.poll(() => fake.tasks.tasks.size).toBe(1);
    withdraw.abort(new Error("the client cancelled"));
    expect(await called).toBe("cancelled");
    await expect.poll(() => stoppedBeforeAnswer(current)).toBe(1);
    answers.open();
    await expect.poll(() => fake.tasks.cancels.length).toBe(1);
    expect(statuses(fake)).toEqual(["cancelled"]);
  });

  it("leaves nothing open when no answer ever comes", async () => {
    const answers = gate();
    const { current, fake, stats } = start(answers.until, {
      lateAnswerMs: 50,
    });
    const stop = new AbortController();
    const pending = current.gateway.callTool({
      name: "fake__long_job",
      arguments: { delayMs: 30_000 },
      principal: THREAD,
      signal: stop.signal,
    });
    await expect.poll(() => stats.open).toBe(1);
    stop.abort(new Error("the thread stopped"));
    expect((await pending).isError).toBe(true);
    expect(stats.open).toBe(1);
    await expect.poll(() => stats.aborted).toBe(1);
    expect(stats.open).toBe(0);
    expect(fake.tasks.cancels).toEqual([]);
    expect(cancelledLate(current)).toBe(0);
  });

  it("sends no cancel when the late answer is an ordinary result", async () => {
    const answers = gate();
    const { current, fake, stats } = start(answers.until);
    const stop = new AbortController();
    const pending = current.gateway.callTool({
      name: "fake__echo",
      arguments: { text: "late" },
      principal: THREAD,
      signal: stop.signal,
    });
    await expect.poll(() => stats.open).toBe(1);
    stop.abort(new Error("the thread stopped"));
    expect((await pending).isError).toBe(true);
    answers.open();
    await expect.poll(() => stats.open).toBe(0);
    expect(stats.aborted).toBe(0);
    expect(fake.tasks.cancels).toEqual([]);
    expect(cancelledLate(current)).toBe(0);
  });
});
