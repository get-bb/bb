import { definePlugin, type ServerApi, threadHost } from "@do-code/plugin";
import type { PendingRequest, ThreadSummary } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

/**
 * What a stream of a thread says of its pending requests is what they are: also of one that
 * came or went while the stream was being opened, and whatever order two readings of them
 * finish in. A plugin here stands for the approvals and the questions: its list is the test's.
 */
const request = (id: string): PendingRequest => ({
  id,
  plugin: "desk",
  kind: "question",
  title: `Question ${id}`,
  createdAt: 1,
});

const desk = {
  pending: [] as PendingRequest[],
  listeners: new Set<() => void>(),
  /** Called as a stream begins to watch, before it is listening: where a change can be missed. */
  watching: () => {},
  /** Each reading of the list, in the order they were begun: the test lets them finish. */
  readings: [] as { value: PendingRequest[]; finish: () => void }[],
  slow: false,
  change(next: PendingRequest[]) {
    desk.pending = next;
    for (const listener of [...desk.listeners]) listener();
  },
};
const deskPlugin = definePlugin({
  manifest: { id: "desk", name: "Desk", core: true },
  server(bb: ServerApi) {
    if (bb.realm !== "thread") return;
    bb.add(threadHost.requests, {
      id: "desk",
      list: async () => {
        const value = desk.pending;
        if (desk.slow) await new Promise<void>((finish) => desk.readings.push({ value, finish }));
        return value;
      },
      watch: async (listener) => {
        desk.watching();
        desk.listeners.add(listener);
        return () => void desk.listeners.delete(listener);
      },
    });
  },
});

let bb: TestDeployment;
let thread: ThreadSummary;

type Frame = { type: string; state?: { requests: PendingRequest[] }; requests?: PendingRequest[] };
/** Open the thread's stream and keep every list of requests it says, in order. */
async function open() {
  const response = await bb.request("sawyer", "GET", `/api/v1/threads/${thread.id}/events`);
  expect(response.status).toBe(200);
  const said: string[][] = [];
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  void (async () => {
    let pending = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      pending += value;
      const parts = pending.split("\n\n");
      pending = parts.pop()!;
      for (const part of parts) {
        if (!part.startsWith("data: ")) continue;
        const frame = JSON.parse(part.slice(6)) as Frame;
        const list =
          frame.type === "snapshot"
            ? frame.state!.requests
            : frame.type === "requests"
              ? frame.requests!
              : undefined;
        if (list !== undefined) said.push(list.map((one) => one.id));
      }
    }
  })().catch(() => undefined);
  await vi.waitFor(() => expect(said.length).toBeGreaterThan(0));
  return { said, stop: () => void reader.cancel().catch(() => undefined) };
}

beforeAll(async () => {
  bb = await createTestDeployment({ plugins: [deskPlugin] });
  await bb.person("sawyer");
  thread = await bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", { title: "Requests" });
});
afterAll(() => bb?.close());

describe("a thread's stream and its pending requests", () => {
  it("says a request that was raised between its snapshot and its watch being set", async () => {
    desk.pending = [];
    // Raised after the snapshot was read and before anything listens: nobody is told.
    desk.watching = () => {
      desk.watching = () => {};
      desk.pending = [request("q1")];
    };
    const stream = await open();
    expect(stream.said[0]).toEqual([]);
    await vi.waitFor(() => expect(stream.said.at(-1)).toEqual(["q1"]));
    stream.stop();
  });

  it("says that a request was answered between its snapshot and its watch being set", async () => {
    desk.pending = [request("q2")];
    desk.watching = () => {
      desk.watching = () => {};
      desk.pending = [];
    };
    const stream = await open();
    expect(stream.said[0]).toEqual(["q2"]);
    await vi.waitFor(() => expect(stream.said.at(-1)).toEqual([]));
    stream.stop();
  });

  it("ends on the requests as they are when an older reading of them finishes last", async () => {
    desk.pending = [];
    const stream = await open();
    desk.slow = true;
    desk.readings.length = 0;
    try {
      // Raised, then answered at once: two changes, and two readings unless they take turns.
      desk.change([request("q3")]);
      desk.change([]);
      // Whatever was begun is finished newest first, for as long as readings are begun.
      for (let quiet = 0; quiet < 20;) {
        const reading = desk.readings.pop();
        if (reading === undefined) quiet += 1;
        else quiet = 0;
        reading?.finish();
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    } finally {
      desk.slow = false;
      for (const reading of desk.readings.splice(0)) reading.finish();
    }
    expect(stream.said.at(-1)).toEqual([]);
    stream.stop();
  });
});
