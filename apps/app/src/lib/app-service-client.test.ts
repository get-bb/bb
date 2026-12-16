import { afterEach, expect, it, vi } from "vitest";
import { createDeferredPromise } from "@bb/test-helpers";
import {
  appRequestSchema,
  type AppRequest,
} from "@bb/domain/plugin-app-services";
import { AppServiceClient } from "./app-service-client";

const binding = crypto.randomUUID();
const member = "list";
const signal = new AbortController().signal;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("posts private, surface-attributed requests without retrying commands as a user", async () => {
  const client = new AppServiceClient(vi.fn());
  const send = vi
    .fn()
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(
      Response.json({ error: "provider declined" }, { status: 422 }),
    )
    .mockResolvedValueOnce(Response.json({ result: 1 }))
    .mockResolvedValueOnce(Response.json({ result: true, extra: true }));
  vi.stubGlobal("fetch", send);
  expect(await client.describe(signal)).toEqual([]);
  const save = () => client.call(binding, "save", "method", ["item"], signal);
  await expect(save()).rejects.toThrow("provider declined");
  expect(send).toHaveBeenCalledTimes(2);
  const [url, init] = send.mock.calls[1];
  expect(url).toBe("/api/v1/plugins/services/apps");
  expect(init).toMatchObject({ method: "POST", cache: "no-store", signal });
  expect(init.headers.has("x-bb-plugin-caller")).toBe(false);
  expect(appRequestSchema.parse(JSON.parse(init.body))).toEqual({
    kind: "method",
    binding,
    member: "save",
    args: ["item"],
  });
  await expect(save()).resolves.toBe(1);
  await expect(save()).rejects.toThrow();
  await expect(
    client.call(binding, member, "method", [], AbortSignal.abort()),
  ).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(4);
});

it("batches reads in bounded groups per binding, isolates errors and rejects invalid keys", async () => {
  const sizes: number[] = [];
  let duplicate = false;
  const client = new AppServiceClient(vi.fn(), async (request) => {
    if (request.kind !== "state") throw Error("Unexpected request");
    const { reads } = request;
    expect(new Set(reads.map((r) => r.binding)).size).toBe(1);
    sizes.push(reads.length);
    return Response.json(
      reads
        .map(({ key, args }) =>
          args[0] === "bad"
            ? { key, error: "bad query" }
            : { key: duplicate ? "0" : key, data: args[0] },
        )
        .reverse(),
    );
  });
  const read = (id: number | string, owner = binding) =>
    client.call(owner, member, "state", [id], signal);
  const ids = Array.from({ length: 129 }, (_, i) => i);
  const results = await Promise.allSettled([
    ...ids.map((id) => read(id)),
    read("bad"),
    read("peer", crypto.randomUUID()),
  ]);
  expect(sizes).toEqual([128, 2, 1]);
  expect(results.slice(0, 129)).toEqual(
    ids.map((value) => ({ status: "fulfilled", value })),
  );
  expect(results[129]).toMatchObject({
    status: "rejected",
    reason: Error("bad query"),
  });
  expect(results[130]).toMatchObject({ status: "fulfilled", value: "peer" });
  duplicate = true;
  await expect(Promise.all([read(1), read(2)])).rejects.toThrow("reply keys");
});

it("cancels the last interested read and never accepts a late write result", async () => {
  const pending = createDeferredPromise<Response>();
  const save = createDeferredPromise<Response>();
  const sent: AbortSignal[] = [];
  const client = new AppServiceClient(vi.fn(), (request, signal) => {
    sent.push(signal);
    return request.kind === "method" ? save.promise : pending.promise;
  });
  const a = new AbortController(),
    b = new AbortController();
  const replies = Promise.allSettled(
    [a, b].map(({ signal }) =>
      client.call(binding, member, "state", [], signal),
    ),
  );
  await Promise.resolve();
  const command = client.call(binding, "save", "method", [], b.signal);
  a.abort();
  expect(sent[0].aborted).toBe(false);
  b.abort();
  expect(sent.map((s) => s.aborted)).toEqual([true, true]);
  pending.resolve(
    Response.json([
      { key: "0", data: 1 },
      { key: "1", data: 2 },
    ]),
  );
  save.resolve(Response.json({ result: "late" }));
  expect((await replies).every((r) => r.status === "rejected")).toBe(true);
  await expect(command).rejects.toThrow();
});

it("refreshes after a disconnect but never replays events and rejects unrequested targets", async () => {
  vi.useFakeTimers();
  const reconcile = vi.fn();
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  const client = new AppServiceClient(
    reconcile,
    async (request: AppRequest) => {
      if (request.kind !== "watch") throw Error("Unexpected request");
      return new Response(
        new ReadableStream({
          start(controller) {
            streams.push(controller);
          },
        }),
      );
    },
  );
  const push = (message: object) =>
    streams
      .at(-1)!
      .enqueue(new TextEncoder().encode(JSON.stringify(message) + "\n"));
  const state = vi.fn(),
    event = vi.fn();
  const off = client.watch(binding, member, "state", state);
  const remove = client.watch(binding, "changed", "event", event);
  await vi.advanceTimersByTimeAsync(0);
  const ready = { kind: "ready" };
  const update = { kind: "update", binding, member: "changed", value: "one" };
  push(ready);
  push(update);
  await vi.advanceTimersByTimeAsync(0);
  expect(event).toHaveBeenCalledExactlyOnceWith("one");
  streams[0].close();
  await vi.advanceTimersByTimeAsync(251);
  expect(reconcile).toHaveBeenCalledOnce();
  expect(streams).toHaveLength(2);
  push(ready);
  push({ ...update, binding: crypto.randomUUID() });
  await vi.advanceTimersByTimeAsync(0);
  expect(reconcile).toHaveBeenCalledTimes(2);
  expect(state).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(event).toHaveBeenCalledOnce();
  remove();
  off();
  await vi.advanceTimersByTimeAsync(20000);
  expect(streams).toHaveLength(2);
});

it("separates two filtered change channels on the same binding without replaying old events", async () => {
  vi.useFakeTimers();
  const first = vi.fn(),
    second = vi.fn(),
    reconcile = vi.fn();
  let push = (_value: object) => {};
  const streams: AbortSignal[] = [];
  const client = new AppServiceClient(reconcile, async (request, signal) => {
    if (request.kind !== "watch") throw Error("expected watch");
    streams.push(signal);
    return new Response(
      new ReadableStream({
        start(controller) {
          push = (message) =>
            controller.enqueue(
              new TextEncoder().encode(JSON.stringify(message) + "\n"),
            );
          push({ kind: "ready" });
          for (const target of request.targets) {
            const id = target.query?.args[0];
            push({
              kind: "update",
              binding: target.binding,
              member: target.member,
              key: target.query?.key,
              value: { id },
            });
          }
        },
      }),
    );
  });
  expect(() =>
    client.watch(binding, "changed", "event", first, [" "]),
  ).toThrow();
  const off = client.watch(binding, "changed", "event", first, ["one"]);
  const release = client.watch(binding, "changed", "event", second, ["two"]);
  await vi.advanceTimersByTimeAsync(0);
  expect(first).toHaveBeenCalledExactlyOnceWith({ id: "one" });
  expect(second).toHaveBeenCalledExactlyOnceWith({ id: "two" });
  off();
  expect(streams[0]?.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(first).toHaveBeenCalledOnce();
  expect(second).toHaveBeenCalledTimes(2);
  push({
    kind: "update",
    binding,
    member: "changed",
    value: { id: "unknown" },
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(reconcile).toHaveBeenCalledOnce();
  expect(first).toHaveBeenCalledOnce();
  expect(second).toHaveBeenCalledTimes(2);
  release();
  await vi.advanceTimersByTimeAsync(500);
});
it("keeps distinct state reads sharing one connection and hands off continuous demand before closing it", async () => {
  vi.useFakeTimers();
  const reconcile = vi.fn();
  const streams: {
    signal: AbortSignal;
    targets: Extract<AppRequest, { kind: "watch" }>["targets"];
    push: (message: object) => void;
  }[] = [];
  const client = new AppServiceClient(reconcile, async (request, signal) => {
    if (request.kind !== "watch") throw Error("only watches");
    return new Response(
      new ReadableStream({
        start(controller) {
          signal.addEventListener("abort", () => controller.close(), {
            once: true,
          });
          streams.push({
            signal,
            targets: request.targets,
            push: (message) =>
              controller.enqueue(
                new TextEncoder().encode(JSON.stringify(message) + "\n"),
              ),
          });
        },
      }),
    );
  });
  const a = vi.fn(),
    b = vi.fn(),
    c = vi.fn();
  const input = { open: true, page: 1 };
  const one = client.watch(binding, member, "state", a, ["p", input]);
  const two = client.watch(binding, member, "state", b, [
    "p",
    { page: 1, open: true },
  ]);
  input.page = 2;
  const tick = () => vi.advanceTimersByTimeAsync(0);
  await tick();
  const ready = { kind: "ready" };
  const first = streams[0]!;
  expect(first.targets).toHaveLength(1);
  expect(first.targets[0].query?.args).toEqual(["p", { page: 1, open: true }]);
  first.push(ready);
  const update = {
    kind: "update",
    binding,
    member,
    key: first.targets[0].query?.key,
    value: "p",
  };
  first.push(update);
  await tick();
  expect(a).toHaveBeenCalledExactlyOnceWith("p");
  expect(b).toHaveBeenCalledExactlyOnceWith("p");
  one();
  await tick();
  expect(streams).toHaveLength(1);
  const three = client.watch(binding, member, "state", c, ["p", input]);
  await tick();
  const next = streams[1]!;
  expect(next.targets).toHaveLength(2);
  expect(first.signal.aborted).toBe(false);
  first.push(update);
  await tick();
  expect(b).toHaveBeenCalledOnce();
  next.push(ready);
  next.push({ ...update, key: next.targets[1].query?.key });
  await tick();
  expect(first.signal.aborted).toBe(true);
  expect(b.mock.calls).toEqual([["p"], [undefined]]);
  expect(c).toHaveBeenCalledExactlyOnceWith("p");
  two();
  await tick();
  expect(streams[2].targets).toHaveLength(1);
  expect(next.signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(5000);
  expect(next.signal.aborted).toBe(true);
  three();
  await tick();
  expect(streams[2].signal.aborted).toBe(true);
  expect(reconcile).not.toHaveBeenCalled();
});
