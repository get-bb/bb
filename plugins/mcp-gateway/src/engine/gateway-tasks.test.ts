import { ProtocolErrorCode } from "@modelcontextprotocol/client";
import type { ElicitResult } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { TASKS_EXTENSION_ID } from "../testing/fake-tasks.js";
import {
  ANONYMOUS,
  createTestRig,
  firstText,
  modernRequest,
} from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";
import type { Principal } from "../tokens.js";
import type { AskUser } from "./interact.js";
import type { View } from "./gateway.js";
import { exposedUri } from "./names.js";

let rig: TestRig | null = null;
afterEach(async () => {
  await rig?.close();
  rig = null;
});

const TASKS = { [TASKS_EXTENSION_ID]: {} };

const THREAD: Principal = {
  tokenId: "token-thread",
  threadId: "thr_tasks",
  projectId: "proj_tasks",
  hostId: null,
};

const OTHER_THREAD: Principal = {
  tokenId: "token-other",
  threadId: "thr_other",
  projectId: "proj_tasks",
  hostId: null,
};

const VIEWS: { label: string; view: View; name: (name: string) => string }[] = [
  {
    label: "aggregate",
    view: { kind: "aggregate" },
    name: (name) => "fake__" + name,
  },
  {
    label: "one connection",
    view: { kind: "connection", slug: "fake" },
    name: (name) => name,
  },
];

const taskSchema = z.looseObject({
  taskId: z.string(),
  status: z.string(),
  statusMessage: z.string().optional(),
  result: z.looseObject({}).optional(),
  inputRequests: z.record(z.string(), z.unknown()).optional(),
});

function start(options: { askUser?: AskUser } = {}): TestRig {
  rig = createTestRig({
    servers: { fake: "modern" },
    tasks: ["fake"],
    gateway: options.askUser === undefined ? {} : { askUser: options.askUser },
  });
  return rig;
}

async function call(
  current: TestRig,
  view: View,
  principal: Principal,
  name: string,
  args: Record<string, unknown>,
  declaresTasks = true,
) {
  return modernRequest(current.gateway, {
    view,
    principal,
    method: "tools/call",
    params: { name, arguments: args },
    ...(declaresTasks ? { extensions: TASKS } : {}),
  });
}

async function task(
  current: TestRig,
  view: View,
  principal: Principal,
  method: "tasks/get" | "tasks/update" | "tasks/cancel",
  params: Record<string, unknown>,
) {
  return modernRequest(current.gateway, {
    view,
    principal,
    method,
    params,
    extensions: TASKS,
  });
}

async function until(
  current: TestRig,
  view: View,
  principal: Principal,
  taskId: string,
  done: (status: string) => boolean,
) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const reply = await task(current, view, principal, "tasks/get", { taskId });
    const parsed = taskSchema.parse(reply.result);
    if (done(parsed.status)) return parsed;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("the task did not reach the expected status");
}

const terminal = (status: string): boolean =>
  ["completed", "failed", "cancelled"].includes(status);

function upstreamTaskCalls(current: TestRig, method: string) {
  return (current.servers.fake?.received ?? []).filter(
    (request) => request.rpcMethod === method,
  );
}

describe.each(VIEWS)("tasks through the $label view", ({ view, name }) => {
  it("hands a client that declared tasks the handle, and routes tasks/get back to its server", async () => {
    const current = start();
    const created = await call(current, view, ANONYMOUS, name("long_job"), {
      delayMs: 30,
    });
    const handle = taskSchema.parse(created.result);
    expect(created.result).toMatchObject({ resultType: "task" });
    const upstreamIds = [...(current.servers.fake?.tasks.tasks.keys() ?? [])];
    expect(upstreamIds).toHaveLength(1);
    expect(handle.taskId).not.toBe(upstreamIds[0]);
    expect(handle.taskId.endsWith("." + upstreamIds[0])).toBe(true);
    if (view.kind === "aggregate") expect(handle.taskId).toMatch(/^fake\./u);

    const done = await until(current, view, ANONYMOUS, handle.taskId, terminal);
    expect(done).toMatchObject({
      taskId: handle.taskId,
      status: "completed",
      result: { content: [{ type: "text", text: "long job done after 30ms" }] },
    });
    expect(current.servers.fake?.tasks.gets).toContain(upstreamIds[0]);
  });

  it("keeps a task handle valid across a restart of bb, since the server holds the task", async () => {
    const current = start();
    const created = await call(current, view, THREAD, name("long_job"), {
      delayMs: 200,
    });
    const { taskId } = taskSchema.parse(created.result);
    current.restart();
    const done = await until(current, view, THREAD, taskId, terminal);
    expect(done).toMatchObject({
      taskId,
      status: "completed",
      result: {
        content: [{ type: "text", text: "long job done after 200ms" }],
      },
    });
  });

  it("refuses a task id that was changed, or that belongs to another thread", async () => {
    const current = start();
    const created = await call(current, view, THREAD, name("long_job"), {
      delayMs: 500,
    });
    const { taskId } = taskSchema.parse(created.result);
    const last = taskId.lastIndexOf(".");
    const macStart = taskId.lastIndexOf(".", last - 1) + 1;
    const forged =
      taskId.slice(0, macStart) + "AAAAAAAAAAAAAAAAAAAAAA" + taskId.slice(last);
    expect(forged).not.toBe(taskId);
    for (const [principal, id] of [
      [THREAD, forged],
      [OTHER_THREAD, taskId],
      [ANONYMOUS, taskId],
    ] as const) {
      const reply = await task(current, view, principal, "tasks/get", {
        taskId: id,
      });
      expect(reply.error?.code).toBe(ProtocolErrorCode.InvalidParams);
    }
    const ok = await task(current, view, THREAD, "tasks/get", { taskId });
    expect(ok.result).toMatchObject({ taskId, status: "working" });
  });

  it("answers -32021 to tasks/get from a client that did not declare tasks", async () => {
    const current = start();
    const created = await call(current, view, ANONYMOUS, name("long_job"), {
      delayMs: 200,
    });
    const { taskId } = taskSchema.parse(created.result);
    const reply = await modernRequest(current.gateway, {
      view,
      principal: ANONYMOUS,
      method: "tasks/get",
      params: { taskId },
    });
    expect(reply.error).toMatchObject({
      code: ProtocolErrorCode.MissingRequiredClientCapability,
      data: { requiredCapabilities: { extensions: TASKS } },
    });
  });

  it("passes tasks/cancel to the server", async () => {
    const current = start();
    const created = await call(current, view, ANONYMOUS, name("long_job"), {
      delayMs: 5_000,
    });
    const { taskId } = taskSchema.parse(created.result);
    const cancelled = await task(current, view, ANONYMOUS, "tasks/cancel", {
      taskId,
    });
    expect(cancelled.error).toBeUndefined();
    expect(current.servers.fake?.tasks.cancels).toHaveLength(1);
    const done = await until(current, view, ANONYMOUS, taskId, terminal);
    expect(done.status).toBe("cancelled");
  });

  it("passes a task's question to a client outside a thread, and its answer back with tasks/update", async () => {
    const current = start();
    const created = await call(
      current,
      view,
      ANONYMOUS,
      name("task_question"),
      {},
    );
    const { taskId } = taskSchema.parse(created.result);
    const asking = await until(
      current,
      view,
      ANONYMOUS,
      taskId,
      (status) => status === "input_required",
    );
    expect(asking.inputRequests).toMatchObject({
      color: {
        method: "elicitation/create",
        params: { _meta: { "test.example/asked": "task" } },
      },
    });
    const answer = {
      action: "accept",
      content: { color: "red" },
      _meta: { "test.example/answered": "task" },
    };
    const updated = await task(current, view, ANONYMOUS, "tasks/update", {
      taskId,
      inputResponses: { color: answer },
    });
    expect(updated.error).toBeUndefined();
    expect(current.servers.fake?.tasks.updates.at(-1)?.inputResponses).toEqual({
      color: answer,
    });
    const done = await until(current, view, ANONYMOUS, taskId, terminal);
    expect(done.result).toMatchObject({
      content: [{ type: "text", text: "colour(task): red" }],
    });
  });

  it("asks a thread's person with bb's card once, however often the client polls", async () => {
    const asked: string[] = [];
    let release: (answer: ElicitResult) => void = () => undefined;
    const answer = new Promise<ElicitResult>((resolve) => {
      release = resolve;
    });
    const current = start({
      askUser: async ({ threadId, params }) => {
        asked.push(threadId + ": " + params.message);
        return answer;
      },
    });
    const created = await call(
      current,
      view,
      THREAD,
      name("task_question"),
      {},
    );
    const { taskId } = taskSchema.parse(created.result);
    for (let poll = 0; poll < 3; poll += 1) {
      const reply = await task(current, view, THREAD, "tasks/get", { taskId });
      expect(reply.result).toMatchObject({
        status: "working",
        statusMessage: "Waiting for the person to answer in bb",
      });
      expect(reply.result).not.toHaveProperty("inputRequests");
    }
    expect(asked).toEqual(["thr_tasks: Which colour, while the task runs?"]);
    release({ action: "accept", content: { color: "green" } });
    const done = await until(current, view, THREAD, taskId, terminal);
    expect(done.result).toMatchObject({
      content: [{ type: "text", text: "colour(task): green" }],
    });
  });

  it("holds the task for a client that did not declare tasks, and answers with the result", async () => {
    const current = start();
    const reply = await call(
      current,
      view,
      ANONYMOUS,
      name("long_job"),
      { delayMs: 30 },
      false,
    );
    expect(reply.result).toMatchObject({
      content: [{ type: "text", text: "long job done after 30ms" }],
    });
    const [upstreamCall] = upstreamTaskCalls(current, "tools/call");
    expect(JSON.stringify(upstreamCall?.body)).toContain(TASKS_EXTENSION_ID);
    expect(upstreamTaskCalls(current, "tasks/get").length).toBeGreaterThan(0);
  });

  it("turns a held task's protocol error into the call's error", async () => {
    const current = start();
    const reply = await call(
      current,
      view,
      ANONYMOUS,
      name("task_failure"),
      {},
      false,
    );
    expect(reply.error).toMatchObject({
      code: ProtocolErrorCode.InternalError,
      message: expect.stringContaining("the job broke"),
    });
  });
});

describe("tasks in the aggregate view", () => {
  it("names a completed task's links after their connection", async () => {
    const current = start();
    const view: View = { kind: "aggregate" };
    const created = await call(current, view, ANONYMOUS, "fake__task_link", {});
    const { taskId } = taskSchema.parse(created.result);
    const done = await until(current, view, ANONYMOUS, taskId, terminal);
    expect(done.result).toMatchObject({
      content: [
        {
          type: "resource_link",
          uri: exposedUri("fake", "fixture://notes/alpha"),
        },
      ],
    });
  });

  it("advertises the extension when a connection offers it", async () => {
    const current = start();
    const reply = await modernRequest(current.gateway, {
      view: { kind: "aggregate" },
      principal: ANONYMOUS,
      method: "server/discover",
      params: {},
    });
    expect(reply.result).toMatchObject({
      capabilities: { extensions: TASKS },
    });
  });
});

describe("tasks bb holds for callers without the extension", () => {
  it("a legacy client gets the result, and the task's question on its own stream", async () => {
    const current = start();
    const asks: unknown[] = [];
    const client = await current.connect({
      era: "legacy",
      view: { kind: "aggregate" },
      answer: (params) => {
        asks.push(params._meta);
        return {
          action: "accept",
          content: { color: "blue" },
          _meta: { "test.example/answered": "task" },
        };
      },
    });
    const quick = await client.callTool({
      name: "fake__long_job",
      arguments: { delayMs: 20 },
    });
    expect(firstText(quick)).toBe("long job done after 20ms");
    const asked = await client.callTool({
      name: "fake__task_question",
      arguments: {},
    });
    expect(firstText(asked)).toBe("colour(task): blue");
    expect(asks).toEqual([{ "test.example/asked": "task" }]);
    expect(current.servers.fake?.tasks.updates.at(-1)?.inputResponses).toEqual({
      color: {
        action: "accept",
        content: { color: "blue" },
        _meta: { "test.example/answered": "task" },
      },
    });
  });

  it("bb_mcp_call_tool's path asks the thread's person with the card", async () => {
    const current = start({
      askUser: async () => ({ action: "accept", content: { color: "teal" } }),
    });
    const result = await current.gateway.callTool({
      name: "fake__task_question",
      arguments: {},
      principal: THREAD,
      signal: new AbortController().signal,
    });
    expect(firstText(result)).toBe("colour(task): teal");
  });

  it("cancels the task on its server when the caller stops", async () => {
    const current = start();
    const stop = new AbortController();
    const pending = current.gateway.callTool({
      name: "fake__long_job",
      arguments: { delayMs: 10_000 },
      principal: THREAD,
      signal: stop.signal,
    });
    await expect.poll(() => current.servers.fake?.tasks.tasks.size).toBe(1);
    stop.abort(new Error("the thread stopped"));
    const result = await pending;
    expect(result.isError).toBe(true);
    await expect.poll(() => current.servers.fake?.tasks.cancels.length).toBe(1);
    expect(
      [...(current.servers.fake?.tasks.tasks.values() ?? [])].map(
        (entry) => entry.status,
      ),
    ).toEqual(["cancelled"]);
  });

  it("cancels a task that asks a question nobody can answer, and says why", async () => {
    const current = start();
    const result = await current.gateway.callTool({
      name: "fake__task_question",
      arguments: {},
      principal: ANONYMOUS,
      signal: new AbortController().signal,
    });
    expect(result.isError).toBe(true);
    expect(firstText(result)).toContain("asked a question during its task");
    await expect.poll(() => current.servers.fake?.tasks.cancels.length).toBe(1);
  });

  it("reports a failed task to an agent as an error result", async () => {
    const current = start();
    const result = await current.gateway.callTool({
      name: "fake__task_failure",
      arguments: {},
      principal: THREAD,
      signal: new AbortController().signal,
    });
    expect(result.isError).toBe(true);
    expect(firstText(result)).toContain("the job broke");
  });
});

describe("tasks of a thread that ends", () => {
  it("cancels the tasks a thread's agent still holds", async () => {
    const current = start();
    const view: View = { kind: "aggregate" };
    await call(current, view, THREAD, "fake__long_job", { delayMs: 10_000 });
    await call(current, view, OTHER_THREAD, "fake__long_job", {
      delayMs: 10_000,
    });
    await current.gateway.threadEnded("thr_tasks");
    expect(current.servers.fake?.tasks.cancels).toHaveLength(1);
    expect(
      [...(current.servers.fake?.tasks.tasks.values() ?? [])]
        .map((entry) => entry.status)
        .sort(),
    ).toEqual(["cancelled", "working"]);
  });
});
