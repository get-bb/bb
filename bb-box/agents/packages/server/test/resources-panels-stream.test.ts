import {
  definePlugin,
  type ServerApi,
  threadHost,
} from "@bb-box/agents-plugin";
import type {
  Resource,
  ThreadPanel,
  ThreadSummary,
} from "@bb-box/agents-protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

/**
 * What a stream of a thread says of its resources and of its panels is what they are: also of
 * one that came or went while the stream was being opened, and whatever order two readings of
 * them finish in. A plugin here stands for the resources list and the pinned pages: each list
 * is the test's.
 */
const resource = (id: string): Resource => ({
  id,
  kind: "folder",
  ownership: "referenced",
  title: `Folder ${id}`,
  data: null,
  addedBy: { type: "agent" },
  addedAt: 1,
});
const panel = (id: string): ThreadPanel => ({
  id,
  title: `Panel ${id}`,
  bytes: 1,
  openedAt: 1,
  updatedAt: 1,
  by: { type: "agent", toolCallId: "call_1" },
});

/** A list a test holds: what it is, who listens, and each reading of it. */
function shelf<Item extends { id: string }>() {
  const held = {
    items: [] as Item[],
    listeners: new Set<() => void>(),
    /** Called as a stream begins to watch, before it is listening: where a change can be missed. */
    watching: () => {},
    /** Each reading of the list, in the order they were begun: the test lets them finish. */
    readings: [] as { finish: () => void }[],
    slow: false,
    change(next: Item[]) {
      held.items = next;
      for (const listener of [...held.listeners]) listener();
    },
    service: {
      list: async () => {
        const value = held.items;
        if (held.slow)
          await new Promise<void>((finish) => held.readings.push({ finish }));
        return value;
      },
      watch: async (listener: () => void) => {
        held.watching();
        held.listeners.add(listener);
        return () => void held.listeners.delete(listener);
      },
    },
  };
  return held;
}
const folders = shelf<Resource>();
const pinned = shelf<ThreadPanel>();

const shelfPlugin = definePlugin({
  manifest: { id: "shelf", name: "Shelf", core: true },
  server(bb: ServerApi) {
    if (bb.realm !== "thread") return;
    bb.add(threadHost.resources, folders.service);
    bb.add(threadHost.panels, pinned.service);
  },
});

let bb: TestDeployment;
let thread: ThreadSummary;

/**
 * Follow the thread as a page does, from a new view of it (the actor is let go first, so the
 * next one begins one): every list of one kind it shows, in order, the first being the read.
 */
async function open(kind: "resources" | "panels") {
  await vi.waitFor(async () =>
    expect(await bb.evictThread(thread.id)).toBe(true),
  );
  const view = await bb.view("sawyer", thread.id);
  const said = () =>
    view.states().map((state) => state[kind].map((one) => one.id));
  return {
    get said() {
      return said();
    },
    stop: () => {},
  };
}

beforeAll(async () => {
  bb = await createTestDeployment({ plugins: [shelfPlugin] });
  await bb.person("sawyer");
  thread = await bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
    title: "Shelf",
  });
});
afterAll(() => bb?.close());

const cases = [
  {
    kind: "resources" as const,
    held: folders as ReturnType<typeof shelf<{ id: string }>>,
    make: resource as (id: string) => { id: string },
  },
  {
    kind: "panels" as const,
    held: pinned as ReturnType<typeof shelf<{ id: string }>>,
    make: panel as (id: string) => { id: string },
  },
];

describe.each(cases)(
  "a thread's stream and its $kind",
  ({ kind, held, make }) => {
    it("says one that was added between its snapshot and its watch being set", async () => {
      held.items = [];
      // Added after the snapshot was read and before anything listens: nobody is told.
      held.watching = () => {
        held.watching = () => {};
        held.items = [make("a1")];
      };
      const stream = await open(kind);
      await vi.waitFor(() => expect(stream.said.at(-1)).toEqual(["a1"]));
      stream.stop();
    });

    it("says that one was taken away between its snapshot and its watch being set", async () => {
      held.items = [make("a2")];
      held.watching = () => {
        held.watching = () => {};
        held.items = [];
      };
      const stream = await open(kind);
      await vi.waitFor(() => expect(stream.said.at(-1)).toEqual([]));
      stream.stop();
    });

    it("ends on the list as it is when an older reading of it finishes last", async () => {
      held.items = [];
      const stream = await open(kind);
      held.slow = true;
      held.readings.length = 0;
      try {
        // Added, then taken away at once: two changes, and two readings unless they take turns.
        held.change([make("a3")]);
        held.change([]);
        // Whatever was begun is finished newest first, for as long as readings are begun.
        for (let quiet = 0; quiet < 20;) {
          const reading = held.readings.pop();
          if (reading === undefined) quiet += 1;
          else quiet = 0;
          reading?.finish();
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      } finally {
        held.slow = false;
        for (const reading of held.readings.splice(0)) reading.finish();
      }
      expect(stream.said.at(-1)).toEqual([]);
      stream.stop();
    });
  },
);
