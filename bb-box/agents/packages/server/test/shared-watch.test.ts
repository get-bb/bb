import type {
  WatchCall,
  WatchEnd,
  WatchHandle,
} from "@earendil-works/chord/watch";
import { expect, it } from "vitest";
import { SharedWatch } from "../src/thread/shared-watch.ts";

type View = { head: number; entries: number[] };

/** A watch whose values the test pushes, and that says whether it was stopped. */
function fakeWatch(first: View) {
  let listener: ((call: WatchCall<View>) => Promise<void>) | undefined;
  let end!: (value: WatchEnd) => void;
  const closed = new Promise<WatchEnd>((resolve) => (end = resolve));
  const state = { stopped: false, value: first };
  const handle: WatchHandle<View> = {
    get value() {
      return state.value;
    },
    start: (given) => void (listener = given as never),
    stop: async () => {
      state.stopped = true;
      end({ kind: "stopped" } as unknown as WatchEnd);
      return { kind: "stopped" } as unknown as WatchEnd;
    },
    closed,
  };
  const push = async (value: View) => {
    state.value = value;
    await listener?.({ kind: "value", value, ops: [], retired: false });
  };
  return { handle, state, push };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

it("opens one watch for every follower, and stops it when the last one leaves", async () => {
  const opened: ReturnType<typeof fakeWatch>[] = [];
  const shared = new SharedWatch<View>(
    async () => {
      const one = fakeWatch({ head: 0, entries: [1, 2] });
      opened.push(one);
      return one.handle;
    },
    (first, now) => first.head !== now.head,
    (error) => {
      throw error;
    },
  );
  const a = await shared.join();
  const b = await shared.join();
  const c = await shared.join();
  expect(opened).toHaveLength(1);
  expect(a.value.entries).toEqual([1, 2]);
  const seen: Record<string, number[][]> = { a: [], b: [], c: [] };
  for (const [name, follower] of Object.entries({ a, b, c })) {
    follower.listen(async (value) => void seen[name]!.push(value.entries));
  }
  await opened[0]!.push({ head: 0, entries: [1, 2, 3] });
  await settle();
  expect(seen).toEqual({ a: [[1, 2, 3]], b: [[1, 2, 3]], c: [[1, 2, 3]] });
  a.release();
  b.release();
  expect(opened[0]!.state.stopped).toBe(false);
  c.release();
  expect(opened[0]!.state.stopped).toBe(true);
  // A follower after that starts a new one.
  const d = await shared.join();
  expect(opened).toHaveLength(2);
  d.release();
});

it("starts a fresh window for the next follower once a new head leaves the old one behind", async () => {
  const opened: ReturnType<typeof fakeWatch>[] = [];
  let head = 0;
  const shared = new SharedWatch<View>(
    async () => {
      const one = fakeWatch({ head, entries: [head] });
      opened.push(one);
      return one.handle;
    },
    (first, now) => first.head !== now.head,
    (error) => {
      throw error;
    },
  );
  const old = await shared.join();
  old.listen(async () => {});
  head = 1;
  await opened[0]!.push({ head: 1, entries: [0, 1] });
  const fresh = await shared.join();
  expect(opened).toHaveLength(2);
  expect(fresh.value).toEqual({ head: 1, entries: [1] });
  // The old one still serves who follows it, until they leave.
  expect(opened[0]!.state.stopped).toBe(false);
  old.release();
  expect(opened[0]!.state.stopped).toBe(true);
  fresh.release();
});

it("folds what passes while one follower is slow, without holding up the others", async () => {
  const opened: ReturnType<typeof fakeWatch>[] = [];
  const shared = new SharedWatch<View>(
    async () => {
      const one = fakeWatch({ head: 0, entries: [] });
      opened.push(one);
      return one.handle;
    },
    () => false,
    (error) => {
      throw error;
    },
  );
  const slow = await shared.join();
  const quick = await shared.join();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const slowSeen: number[] = [];
  const quickSeen: number[] = [];
  slow.listen(async (value) => {
    slowSeen.push(value.entries.length);
    await gate;
  });
  quick.listen(async (value) => void quickSeen.push(value.entries.length));
  for (let n = 1; n <= 5; n++)
    await opened[0]!.push({
      head: 0,
      entries: Array.from({ length: n }, (_, i) => i),
    });
  await settle();
  expect(quickSeen).toEqual([1, 2, 3, 4, 5]);
  expect(slowSeen).toEqual([1]);
  release();
  await settle();
  await settle();
  // The slow one is told the newest, not every one it missed.
  expect(slowSeen).toEqual([1, 5]);
  slow.release();
  quick.release();
});
