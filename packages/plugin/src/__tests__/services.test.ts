import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createFakePluginHost, startPlugin } from "../bb-only/testing/index.js";
import {
  defineService,
  event,
  hook,
  local,
  method,
  state,
  Storage,
  type Provided,
} from "../index.js";
import { definePlugin } from "../server.js";
import { fakeService } from "../testing/index.js";

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("a call from outside the server", () => {
  const Notes = defineService("notes", {
    read: method({
      input: z.object({ id: z.number().int() }),
      output: z.string(),
    }),
    broken: method({ output: z.number() }),
    copy: local<() => string>(),
  });

  it("tells the provider who calls and for whom, after checking the input", async () => {
    const { bb, harness } = createFakePluginHost({ pluginId: "notes" });
    const seen = vi.fn();
    await startPlugin(
      definePlugin({
        provides: [Notes],
        apply(ctx) {
          ctx.provide(Notes, {
            read({ id }, call) {
              seen(call);
              return String(id);
            },
            broken: () => "text" as never,
            copy: () => "private",
          });
        },
      }),
      { bb },
    );
    const read = (id: unknown, options = {}) =>
      harness.callRpc("svc.notes.read", { id }, options);
    const caller = new AbortController();
    expect(
      await read(4, {
        experimental_caller: { kind: "plugin", pluginId: "links" },
        experimental_user: { id: "usr_ann" },
        signal: caller.signal,
      }),
    ).toBe("4");
    const call = { plugin: "links", user: "usr_ann" };
    expect(seen).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ ...call, signal: expect.any(AbortSignal) }),
    );
    const { signal } = seen.mock.calls[0]![0] as { signal: AbortSignal };
    expect(signal.aborted).toBe(false);
    caller.abort();
    expect(signal.aborted).toBe(true);
    for (const id of ["4", 4.5])
      await expect(read(id)).rejects.toMatchObject({ code: "invalid_input" });
    expect(seen).toHaveBeenCalledOnce();
    await expect(
      harness.callRpc("svc.notes.broken", null),
    ).rejects.toMatchObject({ code: "invalid_output" });
    await expect(harness.callRpc("svc.notes.copy", null)).rejects.toMatchObject(
      { code: "unknown_method" },
    );
  });

  it("names the member that got or gave something wrong", async () => {
    const plugin = await startPlugin(
      definePlugin({
        provides: [Notes],
        apply: (ctx) =>
          void ctx.provide(Notes, {
            read: ({ id }) => String(id),
            broken: () => "text" as never,
            copy: () => "private",
          }),
      }),
      { bb: createFakePluginHost({ pluginId: "notes" }).bb },
    );
    const notes = plugin.service(Notes, "links");
    await expect(notes.read({ id: 0.5 })).rejects.toMatchObject({
      code: "invalid_input",
      message: expect.stringContaining("notes.read"),
    });
    await expect(notes.broken()).rejects.toMatchObject({
      code: "invalid_output",
      message: expect.stringContaining("notes.broken"),
    });
    expect(notes.copy()).toBe("private");
  });
});

it("provides each listed service once, and only during apply", async () => {
  const One = defineService("one", { get: method({ output: z.number() }) });
  const Two = defineService("two", { get: method({ output: z.number() }) });
  const get = () => 1;
  let late: (() => void) | undefined;
  await startPlugin(
    definePlugin({
      provides: [One],
      apply(ctx) {
        expect(() => Reflect.apply(ctx.provide, null, [Two, { get }])).toThrow(
          '"two" is not listed in provides',
        );
        expect(() => Reflect.apply(ctx.provide, null, [One, {}])).toThrow(
          '"one.get" is not implemented',
        );
        ctx.provide(One, { get });
        expect(() => ctx.provide(One, { get })).toThrow("already provided");
        late = () => void ctx.provide(One, { get });
      },
    }),
    { bb: createFakePluginHost({ pluginId: "one" }).bb },
  );
  expect(late).toThrow("during apply");
});

describe("an event", () => {
  const Notices = defineService("notices", {
    received: event(z.string().transform((value) => value.length)),
    data: event(z.unknown()),
  });

  it("gives listeners the checked payload, and the app what was sent", async () => {
    const { bb, harness } = createFakePluginHost({ pluginId: "notices" });
    let notices!: Provided<typeof Notices>;
    const plugin = await startPlugin(
      definePlugin({
        provides: [Notices],
        apply(ctx) {
          notices = ctx.provide(Notices, {});
        },
      }),
      { bb },
    );
    const heard = vi.fn();
    const off = plugin.listener(Notices)("notices/received", heard);
    plugin.listener(Notices)("notices/received", () => {
      throw new Error("a broken listener");
    });
    await notices.emit("received", "abc");
    off();
    await notices.emit("received", "done");
    expect(heard.mock.calls).toEqual([[3]]);
    expect(harness.realtimeSignals.map(({ payload }) => payload)).toEqual([
      "abc",
      "done",
    ]);
    await expect(notices.emit("received", true as never)).rejects.toMatchObject(
      { code: "invalid_input" },
    );
    const cycle: unknown[] = [];
    cycle.push(cycle);
    for (const bad of [NaN, 1n, new Date(), cycle, [undefined], { a: () => 1 }])
      await expect(notices.emit("data", bad)).rejects.toMatchObject({
        code: "invalid_input",
      });
    expect(() => Reflect.apply(notices.refresh, null, ["received"])).toThrow(
      'has no state named "received"',
    );
    expect(harness.realtimeSignals).toHaveLength(2);
    await plugin.stop();
    await notices.emit("received", "late");
    expect(harness.realtimeSignals).toHaveLength(2);
  });
});

it("skips a hook listener that stopped while another one answered", async () => {
  const Gate = defineService("gate", {
    find: hook({ input: z.string(), output: z.string().nullable() }),
    render: hook({ waterfall: true, input: z.string(), output: z.string() }),
  });
  const gate = fakeService(Gate, {});
  const off = new Map<string, () => void>();
  const asked: string[] = [];
  for (const pluginId of ["a", "b", "c"])
    await startPlugin(
      definePlugin({
        inject: [Gate],
        apply(ctx) {
          const find = ctx.on("gate/find", async () => {
            asked.push(pluginId);
            await Promise.resolve();
            if (pluginId === "a") off.get("b find")!();
            return pluginId === "c" ? "found" : null;
          });
          const render = ctx.on("gate/render", async (_input, next) => {
            if (pluginId === "a") off.get("b render")!();
            return `${pluginId}(${await next()})`;
          });
          off.set(`${pluginId} find`, find);
          off.set(`${pluginId} render`, render);
        },
      }),
      { bb: createFakePluginHost({ pluginId }).bb, services: [gate] },
    );
  expect(await gate.serial("find", "x")).toBe("found");
  expect(asked).toEqual(["a", "c"]);
  expect(await gate.waterfall("render", "x", () => "page")).toBe("a(c(page))");
});

it("waits for every listener, and gives the failures in install order", async () => {
  const Gate = defineService("gate", {
    check: hook({ input: z.null(), output: z.null() }),
  });
  const gate = fakeService(Gate, {});
  const failures = { a: new Error("slow"), b: new Error("fast") };
  for (const pluginId of ["b", "a"] as const)
    await startPlugin(
      definePlugin({
        inject: [Gate],
        apply: (ctx) =>
          void ctx.on("gate/check", async () => {
            if (pluginId === "a") await settle();
            throw failures[pluginId];
          }),
      }),
      { bb: createFakePluginHost({ pluginId }).bb, services: [gate] },
    );
  await expect(gate.parallel("check", null)).rejects.toMatchObject({
    errors: [failures.a, failures.b],
  });
});

it("gives an optional setup only what it asked for, and ends its calls with it", async () => {
  const Jobs = defineService("jobs", { read: method({ output: z.string() }) });
  const Extra = defineService("extra", { get: method({ output: z.string() }) });
  const absent = vi.fn();
  const cleanup = vi.fn();
  let answer: () => string | Promise<string> = () => "yes";
  let read!: () => Promise<string>;
  let release!: () => void;
  const plugin = await startPlugin(
    definePlugin({
      inject: [Storage],
      optional: [Jobs, Extra],
      apply(ctx) {
        ctx.inject([Jobs, Extra], absent);
        expect(() =>
          Reflect.apply(ctx.inject, null, [[Storage], absent]),
        ).toThrow('"storage" is not listed in optional');
        release = ctx.inject([Jobs], (child) => {
          for (const key of ["storage", "extra", "provide"])
            expect(() => Reflect.get(child, key)).toThrow("not available");
          read = child.jobs.read;
          return cleanup;
        });
      },
    }),
    {
      bb: createFakePluginHost({ pluginId: "links" }).bb,
      services: [fakeService(Jobs, { read: () => answer() })],
    },
  );
  expect(absent).not.toHaveBeenCalled();
  expect(await read()).toBe("yes");
  const running = vi.fn(() => new Promise<string>(() => {}));
  answer = running;
  const pending = expect(read()).rejects.toThrow("stopped");
  await vi.waitFor(() => expect(running).toHaveBeenCalled());
  release();
  release();
  await pending;
  await expect(read()).rejects.toThrow("stopped");
  expect(cleanup).toHaveBeenCalledOnce();
  plugin.offer(fakeService(Extra, { get: () => "more" }));
  expect(absent).toHaveBeenCalledOnce();
  await plugin.stop();
  expect(cleanup).toHaveBeenCalledOnce();
});

describe("a value that another plugin follows", () => {
  const Counts = defineService("counts", {
    all: state({ output: z.number() }),
  });

  it("reads once more for a burst of changes, and goes on after a failure", async () => {
    const answers: ((value: number | Error) => void)[] = [];
    const counts = fakeService(Counts, {
      all: () =>
        new Promise<number>((resolve, reject) =>
          answers.push((value) =>
            value instanceof Error ? reject(value) : resolve(value),
          ),
        ),
    });
    const seen: unknown[] = [];
    let stop!: () => void;
    let follow!: () => () => void;
    const plugin = await startPlugin(
      definePlugin({
        inject: [Counts],
        apply(ctx) {
          const all = ctx.counts.all();
          follow = () => all.subscribe(() => seen.push(all.getSnapshot()));
          ctx.effect(() => {
            stop = follow();
          });
        },
      }),
      {
        bb: createFakePluginHost({ pluginId: "links" }).bb,
        services: [counts],
      },
    );
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    for (let index = 0; index < 5; index++) counts.refresh("all");
    answers[0]!(1);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]!(2);
    await vi.waitFor(() =>
      expect(seen.at(-1)).toEqual({ status: "ready", data: 2 }),
    );
    counts.refresh("all");
    await vi.waitFor(() => expect(answers).toHaveLength(3));
    answers[2]!(new Error("no database"));
    await vi.waitFor(() =>
      expect(seen.at(-1)).toMatchObject({
        status: "error",
        error: expect.objectContaining({ message: "no database" }),
      }),
    );
    counts.refresh("all");
    await vi.waitFor(() => expect(answers).toHaveLength(4));
    answers[3]!(3);
    await vi.waitFor(() =>
      expect(seen.at(-1)).toEqual({ status: "ready", data: 3 }),
    );
    stop();
    counts.refresh("all");
    await plugin.stop();
    follow()();
    await settle();
    expect(answers).toHaveLength(4);
  });
});

describe("a value that somebody follows from outside the server", () => {
  const Stats = defineService("source", {
    count: state({
      input: z.string().transform((value) => value.length),
      output: z.number(),
    }),
    find: state({
      input: z.object({ one: z.boolean(), two: z.number() }),
      output: z.number(),
    }),
    rows: state({
      input: z.object({ keys: z.array(z.string().min(1)) }),
      output: z.record(z.string(), z.number()),
      keyTags: () => [],
    }),
  });
  interface Watch {
    readonly on: unknown;
    readonly signal: AbortSignal;
    readonly refresh: () => void;
    ended: number;
  }
  async function source() {
    const { bb, harness } = createFakePluginHost({ pluginId: "source" });
    const watches: Watch[] = [];
    const start = (
      on: unknown,
      scope: { readonly signal: AbortSignal; refresh(): void },
    ) => {
      const watch = {
        on,
        signal: scope.signal,
        refresh: () => scope.refresh(),
        ended: 0,
      };
      watches.push(watch);
      return () => {
        watch.ended++;
      };
    };
    let provided!: Provided<typeof Stats>;
    const plugin = await startPlugin(
      definePlugin({
        provides: [Stats],
        apply(ctx) {
          provided = ctx.provide(Stats, {
            count: { read: (length) => length, watch: start },
            find: () => 1,
            rows: { read: () => ({}), watch: start },
          });
          provided.refresh("count");
        },
      }),
      { bb },
    );
    const told = async () => {
      await settle();
      return harness.experimental_rpcInvalidations.splice(0);
    };
    return {
      count: (input: string | number) =>
        harness.experimental_watchRpc("svc.source.count", { input }),
      row: (key: string) =>
        harness.experimental_watchRpc("svc.source.rows", { key }),
      harness,
      provided,
      stop: plugin.stop,
      told,
      watches,
    };
  }

  it("starts one watch with the checked input, and ends it after the last follower", async () => {
    const { count, harness, row, stop, watches } = await source();
    count(3);
    row("");
    harness.experimental_watchRpc("svc.source.count", { key: "wrong" });
    count("cancelled")();
    const first = count("123");
    const second = count("123");
    row("env");
    await vi.waitFor(() => expect(watches).toHaveLength(2));
    expect(watches.map(({ on }) => on)).toEqual([3, "env"]);
    first();
    first();
    expect(watches[0]).toMatchObject({ ended: 0, signal: { aborted: false } });
    second();
    expect(watches[0]).toMatchObject({ ended: 1, signal: { aborted: true } });
    expect(watches[1]).toMatchObject({ ended: 0, signal: { aborted: false } });
    await stop();
    expect(watches[1]).toMatchObject({ ended: 1, signal: { aborted: true } });
    expect(watches).toHaveLength(2);
  });

  it("tells only the followers of the value that changed, once for a burst", async () => {
    const { count, provided, row, stop, told, watches } = await source();
    expect(await told()).toEqual([]);
    provided.refresh("count", "123");
    provided.refresh("rows", { keys: ["a"] });
    const [[oneCount], [oneRow]] = (await told()) as [[string], [string]];
    expect(oneCount).not.toContain("123");
    const release = count("123");
    const remove = row("a");
    await vi.waitFor(() => expect(watches).toHaveLength(2));
    expect((await told()).flat().sort()).toEqual([oneCount, oneRow].sort());
    const [a, b] = watches as [Watch, Watch];
    a.refresh();
    a.refresh();
    b.refresh();
    expect(await told()).toEqual([[oneCount, oneRow]]);
    a.refresh();
    release();
    remove();
    expect(await told()).toEqual([]);
    count("123");
    await vi.waitFor(() => expect(watches).toHaveLength(3));
    expect(await told()).toEqual([[oneCount]]);
    a.refresh();
    expect(await told()).toEqual([]);
    provided.refresh("count");
    expect(await told()).toEqual([["stream:svc.source.count"]]);
    await stop();
    watches[2]!.refresh();
    provided.refresh("count");
    provided.refresh("count", "123");
    provided.refreshTags(["any"]);
    expect(await told()).toEqual([]);
  });

  it("knows a value by its input, whatever the order of the fields", async () => {
    const { provided, told } = await source();
    provided.refresh("find", { one: true, two: 2 });
    provided.refresh("find", { two: 2, one: true });
    provided.refresh("find", { one: true, two: 3 });
    const [first, second, third] = await told();
    expect(first).toEqual(second);
    expect(first).not.toEqual(third);
    expect(() => provided.refresh("rows", { keys: [] })).toThrow(
      "nonempty stream keys",
    );
  });

  it("keeps one live watch while followers come and go", async () => {
    const { row, stop, told, watches } = await source();
    const live = () => watches.filter(({ signal }) => !signal.aborted);
    let previous: (() => void)[] = [];
    const gone: (() => void)[] = [];
    for (let wave = 0; wave < 64; wave++) {
      const key = String(wave % 4);
      row("cancelled")();
      const current = Array.from({ length: 8 }, () => row(key));
      const [tags, ...more] = await told();
      expect(tags).toHaveLength(1);
      expect(more).toEqual([]);
      expect(watches).toHaveLength(wave + 1);
      expect(live()).toHaveLength(wave === 0 ? 1 : 2);
      for (const leave of [...previous, ...previous, ...gone]) leave();
      gone.push(...previous);
      previous = current;
      for (const watch of watches) watch.refresh();
      expect(await told()).toEqual([tags]);
      expect(live().map(({ on }) => on)).toEqual([key]);
    }
    await stop();
    for (const leave of [...previous, ...gone]) leave();
    for (const watch of watches) watch.refresh();
    expect(await told()).toEqual([]);
    expect(live()).toEqual([]);
    expect(watches.map(({ ended }) => ended)).toEqual(Array(64).fill(1));
  });
});
