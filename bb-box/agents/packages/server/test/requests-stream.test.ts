import {
  definePlugin,
  type ServerApi,
  threadHost,
} from "@bb-box/agents-plugin";
import type { PendingRequest, ThreadSummary } from "@bb-box/agents-protocol";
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
        if (desk.slow)
          await new Promise<void>((finish) =>
            desk.readings.push({ value, finish }),
          );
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

/**
 * Follow the thread as a page does, from a new view of it (the actor is let go first, so the
 * next one begins one): every list of requests it shows, in order, the first being the read.
 */
async function open() {
  await vi.waitFor(async () =>
    expect(await bb.evictThread(thread.id)).toBe(true),
  );
  const view = await bb.view("sawyer", thread.id);
  const said = () =>
    view.states().map((state) => state.requests.map((one) => one.id));
  return {
    get said() {
      return said();
    },
    stop: () => {},
  };
}

beforeAll(async () => {
  bb = await createTestDeployment({ plugins: [deskPlugin] });
  await bb.person("sawyer");
  thread = await bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
    title: "Requests",
  });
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
