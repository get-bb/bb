import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { canonicalPluginReadInput } from "@bb/domain";
import * as v from "valibot";
import { defineService, state, method } from "../src/index.js";
import {
  projectState,
  type StateBinding,
  type Reply,
  type Observation,
} from "../src/observations.js";

const Tasks = defineService("tasks", {
  get: state({ id: v.string(), output: v.string() }),
  list: state({
    id: v.string(),
    input: v.object({ page: v.number(), open: v.boolean() }),
    output: v.string(),
  }),
  openCount: state({ output: v.number() }),
  add: method({ output: v.string() }),
});

function binding(read: StateBinding["read"]) {
  const controller = new AbortController();
  const watches = new Map<string, (id?: string) => void>();
  const release = vi.fn();
  let reconnect: (() => void) | undefined;
  const client = projectState(Tasks, {
    signal: controller.signal,
    watch(name, invalidate) {
      watches.set(name, invalidate);
      return () => {
        watches.delete(name);
        release(name);
      };
    },
    reconnect(invalidate) {
      reconnect = invalidate;
      return () => {
        reconnect = undefined;
        release("connection");
      };
    },
    read,
  });
  return {
    client,
    watches,
    release,
    controller,
    reconnect: () => reconnect?.(),
  };
}

describe("observable state per caller and generation", () => {
  it("groups exact IDs across filters, deduplicates reads and reacquires snapshots on reconnect", async () => {
    const read = vi.fn<StateBinding["read"]>(async (queries) =>
      queries
        .map(({ key, name }) => ({ key, data: name === "openCount" ? 2 : key }))
        .reverse(),
    );
    const { client, watches, release, reconnect, controller } = binding(read);
    expectTypeOf<keyof typeof client>().toEqualTypeOf<
      "list" | "get" | "openCount"
    >();
    expectTypeOf(client.openCount()).toEqualTypeOf<Observation<number>>();
    const input = { page: 1, open: true };
    const original = client.list("proj_1", input);
    input.page = 2;
    const duplicate = client.list("proj_1", { open: true, page: 1 });
    const stores = [
      original,
      duplicate,
      client.list("proj_1", input),
      client.list("proj_1", { page: 1, open: false }),
      client.list("proj_10", input),
      client.get("task_1"),
      client.get("task_10"),
      client.openCount(),
    ];
    expect(watches.size).toBe(0);
    const unsub = stores.map((store) => store.subscribe(vi.fn()));
    const loaded = async () => {
      await vi.waitFor(() =>
        expect(
          stores.every((store) => store.getSnapshot().status === "ready"),
        ).toBe(true),
      );
    };
    await loaded();
    expect(watches.size).toBe(3);
    expect(read).toHaveBeenCalledTimes(1);
    const first = read.mock.calls[0][0];
    expect(first).toHaveLength(7);
    expect(first[0].key).toBe(
      canonicalPluginReadInput(["list", ["proj_1", { page: 1, open: true }]]),
    );
    expect(original.getSnapshot()).toEqual({
      status: "ready",
      data: first[0].key,
    });
    expect(original.getSnapshot()).toBe(duplicate.getSnapshot());
    async function batch(run: () => void, indices: number[]) {
      read.mockClear();
      run();
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
      expect(read.mock.calls[0][0].map((item) => item.key).sort()).toEqual(
        indices.map((index) => first[index].key).sort(),
      );
    }
    await batch(() => {
      watches.get("list")!("proj_1");
      watches.get("list")!("proj_1");
      watches.get("get")!("task_1");
    }, [0, 1, 2, 4]);
    await batch(() => {
      watches.get("list")!("proj_10");
      watches.get("list")!();
    }, [0, 1, 2, 3]);
    await batch(() => watches.get("openCount")!(), [6]);
    await batch(reconnect, [0, 1, 2, 3, 4, 5, 6]);
    unsub[0]();
    unsub[0]();
    expect(original.getSnapshot().status).toBe("ready");
    unsub[1]();
    expect(duplicate.getSnapshot()).toEqual({ status: "loading" });
    await batch(() => watches.get("list")!("proj_1"), [1, 2]);
    for (const stop of unsub) stop();
    expect(release.mock.calls.flat().sort()).toEqual([
      "connection",
      "get",
      "list",
      "openCount",
    ]);
    controller.abort();
    expect(watches.size).toBe(0);
  });

  it("discards a superseded response, cancels unused batches and never shares a snapshot between callers", async () => {
    const requests: Array<{
      finish(value: string): void;
      signal: AbortSignal;
    }> = [];
    const read: StateBinding["read"] = (queries, signal) =>
      new Promise((resolve) => {
        requests.push({
          signal,
          finish: (data) => resolve(queries.map(({ key }) => ({ key, data }))),
        });
      });
    const a = binding(read),
      b = binding(read);
    const first = a.client.get("task_1"),
      second = b.client.get("task_1");
    const notify = vi.fn();
    first.subscribe(notify);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    a.reconnect();
    second.subscribe(vi.fn());
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    expect(requests[0].signal.aborted).toBe(true);
    requests[1].finish("new");
    requests[2].finish("other");
    await vi.waitFor(() =>
      expect(first.getSnapshot()).toEqual({ status: "ready", data: "new" }),
    );
    requests[0].finish("obsolete");
    await Promise.resolve();
    expect(notify).toHaveBeenCalledTimes(1);
    a.reconnect();
    await vi.waitFor(() => expect(requests).toHaveLength(4));
    a.controller.abort();
    expect(requests[3].signal.aborted).toBe(true);
    requests[3].finish("retired");
    await Promise.resolve();
    expect(first.getSnapshot()).toEqual({ status: "loading" });
    expect(second.getSnapshot()).toEqual({ status: "ready", data: "other" });
    b.controller.abort();
  });

  it("ignores cancelled or malformed keys without losing valid reads in the same batch", async () => {
    const read = vi.fn<StateBinding["read"]>(async (queries) =>
      queries.map(({ key }) => ({ key, data: "ok" })),
    );
    const { client, watches, controller } = binding(read);
    const invalid = client.list("proj_1", {
      open: true,
      page: "bad" as unknown as number,
    });
    const one = client.get("task/1");
    const two = client.get("task%2F1");
    invalid.subscribe(vi.fn());
    client.get("gone").subscribe(vi.fn())();
    one.subscribe(vi.fn());
    two.subscribe(vi.fn());
    await vi.waitFor(() => expect(one.getSnapshot().status).toBe("ready"));
    expect(invalid.getSnapshot().status).toBe("error");
    expect(read.mock.calls[0][0].map((q) => q.args)).toEqual([
      ["task/1"],
      ["task%2F1"],
    ]);
    watches.get("get")!("task/1");
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(read.mock.calls[1][0].map((q) => q.args)).toEqual([["task/1"]]);
    controller.abort();
  });

  it("surfaces mismatched keys and malformed results and recovers on the next refresh", async () => {
    let response: (key: string) => Reply[] = () => [];
    const { client, controller, reconnect } = binding(async ([{ key }]) =>
      response(key),
    );
    const count = client.openCount();
    const listener = vi.fn();
    count.subscribe(listener);
    await vi.waitFor(() =>
      expect(count.getSnapshot()).toMatchObject({
        status: "error",
        error: expect.objectContaining({
          message: expect.stringContaining("Missing"),
        }),
      }),
    );
    response = (key) => [{ key, data: "2" }];
    reconnect();
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(2));
    expect(count.getSnapshot().status).toBe("error");
    response = (key) => [{ key, data: 2 }];
    reconnect();
    await vi.waitFor(() =>
      expect(count.getSnapshot()).toEqual({ status: "ready", data: 2 }),
    );
    controller.abort();
  });
});
