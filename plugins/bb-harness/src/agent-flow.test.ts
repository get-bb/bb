import { EventEmitter, once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import {
  Harness,
  ROOT_CONVERSATION_ID,
  createRegistry,
  type ConversationId,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentFlow } from "../agent-flow-contract.js";
import { agentFlow } from "./agent-flow.js";
import {
  createEchoModels,
  ECHO_MODEL_ID,
  ECHO_PROVIDER,
} from "./echo-model.js";

let path: string | undefined;
let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close(ctx);
  harness = undefined;
  if (path) rmSync(path, { recursive: true, force: true });
  path = undefined;
});

async function scoped<T>(
  id: ConversationId,
  fn: (thread: string) => T | Promise<T>,
) {
  if (id !== ROOT_CONVERSATION_ID) throw new Error("Unexpected conversation");
  return fn("thr_flow");
}

async function open(flow: AgentFlow) {
  await harness?.close(ctx);
  path ??= mkdtempSync(join(tmpdir(), "bb-agent-flow-"));
  const registry = createRegistry();
  const extension = agentFlow(flow, scoped, new AbortController().signal);
  registry.install(extension);
  harness = await Harness.open(
    await openNodeSqliteStorage(join(path, "session.sqlite")),
    {
      ...createEchoModels(),
      registry,
      settings: { retry: { enabled: false } },
    },
    ctx,
  );
  return harness.root(ctx, {
    agent: {
      model: { provider: ECHO_PROVIDER, modelId: ECHO_MODEL_ID },
      extensions: [extension],
    },
  });
}

it.each([0, -1, 1.5, Infinity, NaN, 33])(
  "rejects a bound of %s",
  (maxContinuations) => {
    expect(() =>
      agentFlow(
        { maxContinuations, onYield: () => undefined },
        scoped,
        new AbortController().signal,
      ),
    ).toThrow();
  },
);

it("bounds same-run continuation, resets on new input and skips failed runs", async () => {
  const seen: string[] = [];
  const root = await open({
    maxContinuations: 1,
    onYield(thread, { text, continuations }) {
      seen.push(`${thread}:${continuations}:${text}`);
      return { continue: "revise" };
    },
    afterRun(thread, { text, reason }) {
      seen.push(`${thread}:${reason}:${text}`);
    },
  });
  for (const content of ["one", "two", "/fail failed"]) {
    await root.submit({ type: "input", content }, ctx);
    await root.waitForIdle(ctx);
  }
  expect(seen).toEqual([
    "thr_flow:0:echo: one",
    "thr_flow:answer:echo: revise",
    "thr_flow:0:echo: two",
    "thr_flow:answer:echo: revise",
  ]);
});

it("replays interrupted reviews and housekeeping with stable keys and the original budget", async () => {
  const reviews: string[] = [];
  const finishes: string[] = [];
  const flow: AgentFlow = {
    maxContinuations: 2,
    async onYield(_thread, { continuations, key, signal }) {
      reviews.push(`${continuations}:${key}`);
      if (reviews.length === 2) await once(signal, "abort");
      return { continue: `review ${continuations + 1}` };
    },
    async afterRun(_thread, { key, text, signal }) {
      finishes.push(`${text}:${key}`);
      if (finishes.length === 1) await once(signal, "abort");
    },
  };
  const root = await open(flow);
  await root.submit({ type: "input", content: "start" }, ctx);
  await vi.waitFor(() => expect(reviews).toHaveLength(2));
  await open({ ...flow, maxContinuations: 4 });
  harness?.resume();
  await vi.waitFor(() => expect(finishes).toHaveLength(1));
  expect(reviews).toHaveLength(3);
  expect(reviews[0]).toMatch(/^0:/u);
  expect(reviews[1]).toMatch(/^1:/u);
  expect(reviews[2]).toBe(reviews[1]);
  expect(finishes[0]).toMatch(/^echo: review 2:/u);
  const recovered = await open(flow);
  await recovered.waitForIdle(ctx);
  expect(finishes).toEqual([finishes[0], finishes[0]]);
  expect(reviews).toHaveLength(3);
});

it("lets queued input win over continuation and keeps both final answers", async () => {
  const answers: string[] = [];
  const gate = new EventEmitter();
  const waiting = once(gate, "waiting");
  const root = await open({
    maxContinuations: 1,
    async onYield(_thread, { text }) {
      if (text !== "echo: first") return;
      gate.emit("waiting");
      await once(gate, "release");
      return { continue: "ignored" };
    },
    afterRun(_thread, { text }) {
      answers.push(text);
    },
  });
  await root.submit({ type: "input", content: "first" }, ctx);
  await waiting;
  await root.submit({ type: "input", content: "second" }, ctx);
  gate.emit("release");
  await root.waitForIdle(ctx);
  expect(answers).toEqual(["echo: first", "echo: second"]);
});

it("aborts a pending review without taking its late continuation", async () => {
  const entered = vi.fn();
  const finished = vi.fn();
  const root = await open({
    maxContinuations: 1,
    async onYield(_thread, { signal }) {
      entered();
      await once(signal, "abort");
      return { continue: "too late" };
    },
    afterRun: finished,
  });
  await root.submit({ type: "input", content: "stop" }, ctx);
  await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
  await root.abort(ctx);
  expect(finished).not.toHaveBeenCalled();
  expect(entered).toHaveBeenCalledOnce();
});
