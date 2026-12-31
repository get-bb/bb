// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import { definePlugin, useObserve, useService } from "../app.js";
import type { Provided } from "../contract.js";
import {
  loadPluginApp,
  renderSlot,
  type LoadPluginAppOptions,
} from "../bb-only/testing/app.js";
import { createFakePluginHost, startPlugin } from "../bb-only/testing/index.js";
import {
  defineService,
  Shell,
  state,
  type Client,
  type Live,
  type Snapshot,
} from "../index.js";
import { definePlugin as defineServer } from "../server.js";

afterEach(cleanup);

const Tasks = defineService("tasks", {
  count: state({ id: z.string().min(1), output: z.number() }),
  matching: state({
    input: z.object({ project: z.string(), done: z.boolean() }),
    output: z.number(),
    tags: ({ input }) => ["project:" + input.project],
  }),
});
type Remote = NonNullable<LoadPluginAppOptions["remote"]>;
type Call = Remote["call"];

async function open(
  call: Call,
  onInvalidate?: NonNullable<Remote["onInvalidate"]>,
) {
  const owner = new AbortController();
  const listeners = new Set<(tags: readonly string[] | null) => void>();
  const released = vi.fn();
  let tasks!: Client<typeof Tasks, "app">;
  const app = await loadPluginApp(
    definePlugin({
      inject: [Shell, Tasks],
      apply(ctx) {
        tasks = ctx.tasks;
        ctx.shell.homepageSection.add({
          id: "counts",
          title: "Counts",
          component: Page,
        });
      },
    }),
    {
      pluginId: "reader",
      remote: {
        signal: owner.signal,
        call,
        onInvalidate:
          onInvalidate ??
          ((_plugin, listener) => {
            listeners.add(listener);
            return () => {
              listeners.delete(listener);
              released();
            };
          }),
      },
    },
  );
  return {
    app,
    tasks,
    released,
    refresh(tags: readonly string[] | null = null) {
      for (const listener of listeners) listener(tags);
    },
    stop: () => owner.abort(),
  };
}
function Page() {
  const [id, setId] = useState("old");
  const [, draw] = useState(0);
  const count = useObserve(useService(Tasks).count(id));
  return (
    <>
      <p>{id + ": " + String(count.data ?? count.status)}</p>
      <button onClick={() => draw((times) => times + 1)}>Draw</button>
      <button onClick={() => setId("new")}>Change</button>
    </>
  );
}
function record<T>(value: Live<T>) {
  const seen: Snapshot<T>[] = [];
  value.subscribe(() => seen.push(value.getSnapshot()));
  return seen;
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const ready = <T,>(data: T) => ({ status: "ready", data });

it("reads once for everybody who follows a value, and stops with the last one", async () => {
  let request: AbortSignal | undefined;
  const call = vi.fn<Call>((_plugin, _method, _input, signal) => {
    request = signal;
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      }),
    );
  });
  const { tasks, released } = await open(call);
  const input = { project: "p1", done: true };
  const first = tasks.matching(input);
  expectTypeOf(first.getSnapshot()).toEqualTypeOf<Snapshot<number>>();
  input.project = "changed later";
  expect(call).not.toHaveBeenCalled();
  const listener = vi.fn();
  const stops = [
    first.subscribe(listener),
    first.subscribe(listener),
    tasks.matching({ done: true, project: "p1" }).subscribe(listener),
  ];
  await waitFor(() => expect(call).toHaveBeenCalled());
  await settle();
  expect(call).toHaveBeenCalledExactlyOnceWith(
    "tasks",
    "svc.tasks.matching",
    { project: "p1", done: true },
    expect.any(AbortSignal),
  );
  stops[0]!();
  stops[0]!();
  stops[1]!();
  expect(request?.aborted).toBe(false);
  expect(released).not.toHaveBeenCalled();
  stops[2]!();
  expect(request?.aborted).toBe(true);
  expect(released).toHaveBeenCalledOnce();
  expect(listener).not.toHaveBeenCalled();
});

it("stops following when the plugin does", async () => {
  const call = vi.fn<Call>(async () => 1);
  const { tasks, refresh, released, stop } = await open(call);
  const count = tasks.count("a");
  const seen = record(count);
  await waitFor(() => expect(seen).toEqual([ready(1)]));
  stop();
  expect(released).toHaveBeenCalledOnce();
  refresh();
  record(count);
  await settle();
  expect(call).toHaveBeenCalledOnce();
  expect(seen).toHaveLength(1);
  await expect(count).rejects.toThrow("aborted");
});

it("skips a value that is out of date, and keeps the last one through a wrong answer", async () => {
  let finish!: (value: number) => void;
  const call = vi
    .fn<Call>()
    .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    .mockResolvedValueOnce(2)
    .mockResolvedValueOnce("bad")
    .mockResolvedValue(3);
  const { tasks, refresh, stop } = await open(call);
  const count = tasks.count("a");
  const seen = record(count);
  await waitFor(() => expect(call).toHaveBeenCalledOnce());
  refresh();
  finish(1);
  await waitFor(() => expect(seen).toEqual([ready(2)]));
  expect(count.getSnapshot()).toBe(seen[0]);
  refresh(["stream:svc.tasks.matching"]);
  await settle();
  expect(call).toHaveBeenCalledTimes(2);
  refresh(["stream:svc.tasks.count"]);
  await waitFor(() =>
    expect(count.getSnapshot()).toMatchObject({
      status: "error",
      error: { code: "invalid_output" },
      data: 2,
    }),
  );
  refresh();
  await waitFor(() => expect(count.getSnapshot()).toEqual(ready(3)));
  expect(seen).toHaveLength(3);
  stop();
});

it("does not show a value whose check ends after a newer one", async () => {
  let finish!: () => void;
  const slow = new Promise<void>((resolve) => (finish = resolve));
  const checking = vi.fn();
  const Slow = defineService("slow", {
    value: state({
      output: z.number().refine(async (value) => {
        checking(value);
        if (value === 1) await slow;
        return true;
      }),
    }),
  });
  let value!: Live<number>;
  let refresh!: (tags: null) => void;
  const call = vi.fn<Call>().mockResolvedValueOnce(1).mockResolvedValue(2);
  await loadPluginApp(
    definePlugin({
      inject: [Slow],
      apply(ctx) {
        value = ctx.slow.value();
      },
    }),
    {
      remote: {
        signal: new AbortController().signal,
        call,
        onInvalidate(_plugin, listener) {
          refresh = listener;
          return () => {};
        },
      },
    },
  );
  const seen = record(value);
  await waitFor(() => expect(checking).toHaveBeenCalledWith(1));
  refresh(null);
  await waitFor(() => expect(seen).toEqual([ready(2)]));
  finish();
  await settle();
  expect(seen).toEqual([ready(2)]);
});

it("refuses a wrong input without asking the server", async () => {
  const call = vi.fn<Call>();
  const { tasks, stop } = await open(call);
  const count = tasks.count("");
  record(count);
  await waitFor(() =>
    expect(count.getSnapshot()).toMatchObject({
      status: "error",
      error: { code: "invalid_input" },
    }),
  );
  await expect(count).rejects.toMatchObject({ code: "invalid_input" });
  expect(() => tasks.count(1n as never)).toThrow("Expected JSON input");
  expect(call).not.toHaveBeenCalled();
  stop();
});

it("reads every followed value again after a reconnect, once for a burst of news", async () => {
  const ids = ["a", "b", "c", "d"];
  let held: (() => void)[] | undefined;
  let answer = 0;
  const call = vi.fn<Call>(async () => {
    if (held) await new Promise<void>((resolve) => held!.push(resolve));
    return answer;
  });
  const { tasks, refresh, stop } = await open(call);
  const seen = ids.flatMap((id) =>
    [1, 2, 3].map(() => record(tasks.count(id))),
  );
  const unfollowed = tasks.count("unfollowed");
  await waitFor(() => expect(seen).toEqual(seen.map(() => [ready(0)])));

  expect(call).toHaveBeenCalledTimes(ids.length);

  held = [];
  refresh();
  await waitFor(() => expect(held).toHaveLength(ids.length));
  for (let news = 0; news < 64; news++) refresh();
  answer = 2;
  const waiting = held;
  held = undefined;
  for (const resolve of waiting) resolve();
  await waitFor(() =>
    expect(seen).toEqual(seen.map(() => [ready(0), ready(2)])),
  );
  await settle();
  expect(call).toHaveBeenCalledTimes(3 * ids.length);
  expect(unfollowed.getSnapshot()).toEqual({ status: "loading" });
  expect(tasks.count("a").getSnapshot()).toBe(seen[0]!.at(-1));
  stop();
});

it("reads again only what the server entry says has changed", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "tasks" });
  const reads: string[] = [];
  let provided!: Provided<typeof Tasks>;
  const server = await startPlugin(
    defineServer({
      provides: [Tasks],
      apply(ctx) {
        provided = ctx.provide(Tasks, {
          count: (id) => reads.push(id),
          matching: ({ project, done }) => reads.push(project + String(done)),
        });
      },
    }),
    { bb },
  );
  const { tasks, stop } = await open(
    (_plugin, method, input) => harness.callRpc(method, input),
    (_plugin, listener) =>
      harness.experimental_onRpcInvalidation(() =>
        listener(harness.experimental_rpcInvalidations.at(-1) ?? null),
      ),
  );
  for (const value of [
    tasks.count("a"),
    tasks.count("b"),
    tasks.matching({ project: "p1", done: true }),
    tasks.matching({ project: "p1", done: false }),
    tasks.matching({ project: "p2", done: true }),
  ])
    record(value);
  await waitFor(() => expect(reads).toHaveLength(5));
  await settle();
  const readAfter = async (change: () => void) => {
    reads.length = 0;
    change();
    await settle();
    return [...reads].sort();
  };
  expect(await readAfter(() => provided.refresh("count", "b"))).toEqual(["b"]);
  expect(await readAfter(() => provided.refresh("count"))).toEqual(["a", "b"]);
  expect(await readAfter(() => provided.refreshTags(["project:p1"]))).toEqual([
    "p1false",
    "p1true",
  ]);
  const other = { done: true, project: "p2" };
  expect(await readAfter(() => provided.refresh("matching", other))).toEqual([
    "p2true",
  ]);
  stop();
  expect(await readAfter(() => provided.refresh("count"))).toEqual([]);
  await server.stop();
});
it("follows another value when a view asks for one, and lets go of the first", async () => {
  const call = vi.fn<Call>(async (_plugin, _method, id) =>
    id === "new" ? 2 : 1,
  );
  const first = await open(call);
  const other = vi.fn<Call>(async () => 3);
  const second = await open(other);
  const view = renderSlot(first.app.homepageSections[0]!, { projectId: null });
  await screen.findByText("old: 1");
  fireEvent.click(screen.getByText("Draw"));
  await settle();
  expect(call).toHaveBeenCalledOnce();
  expect(first.released).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Change"));
  await screen.findByText("new: 2");
  first.refresh();
  await settle();
  expect(call.mock.calls.map(([, , id]) => id)).toEqual(["old", "new", "new"]);
  view.unmount();
  first.refresh();
  await settle();
  expect(call).toHaveBeenCalledTimes(3);
  expect(other).not.toHaveBeenCalled();
  renderSlot(second.app.homepageSections[0]!, { projectId: null });
  await screen.findByText("old: 3");
  expect(call).toHaveBeenCalledTimes(3);
});
