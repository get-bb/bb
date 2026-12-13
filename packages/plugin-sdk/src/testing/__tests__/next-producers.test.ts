import { it, expect, vi, expectTypeOf } from "vitest";
import * as v from "valibot";
import { definePlugin, defineService, testFactory, state } from "../../next.js";
import { createFakePluginHost } from "../index.js";
import { readTag } from "../../internal/read-tags.js";
const service = defineService("source:stats", {
  count: state({
    method: "count",
    input: v.pipe(
      v.string(),
      v.transform((x) => x.length),
    ),
    output: v.number(),
  }),
  rows: state({
    keyed: true,
    input: v.object({ keys: v.array(v.pipe(v.string(), v.nonEmpty())) }),
    output: v.record(v.string(), v.number()),
  }),
});
it("starts only owned streams on validated input, passes transformed values and cleans up exactly once", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "source" });
  const start = vi.fn(),
    cleanup = vi.fn();
  await testFactory(
    definePlugin({
      apply(ctx) {
        ctx.provide(service, {
          count: {
            read: async (n) => n,
            watch({ input, signal }) {
              expectTypeOf(input).toEqualTypeOf<number>();
              start(input, signal);
              return cleanup;
            },
          },
          rows: {
            read: async () => ({}),
            watch({ key, signal }) {
              start(key, signal);
              return cleanup;
            },
          },
        });
        expect(() =>
          Reflect.apply(ctx.provide, ctx, [service, { count: () => 1 }]),
        ).toThrow();
      },
    }),
  )(bb);
  const watch = harness.experimental_watchRpc;
  expect(start).not.toHaveBeenCalled();
  watch("count", { input: 3 })();
  watch("count", { key: "invalid" });
  watch("stats.rows", { key: "" });
  watch("count", { input: "cancelled" })();
  const second = watch("count", { input: "123" });
  const stop = watch("count", { input: "123" });
  watch("stats.rows", { key: "env" });
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
  expect(start.mock.calls).toMatchObject([
    [3, { aborted: false }],
    ["env", { aborted: false }],
  ]);
  stop();
  stop();
  expect(cleanup).not.toHaveBeenCalled();
  second();
  expect(cleanup).toHaveBeenCalledTimes(1);
  await harness.dispose();
  expect(cleanup).toHaveBeenCalledTimes(2);
  expect(start.mock.calls).toMatchObject([
    [3, { aborted: true }],
    ["env", { aborted: true }],
  ]);
});

it("repairs after setup and scopes refresh to wire input or key until the exact watch is released", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "source" });
  const updates: (() => void)[] = [];
  await testFactory(
    definePlugin({
      apply(ctx) {
        ctx.provide(service, {
          count: {
            read: async (n) => n,
            watch({ input, refresh }) {
              expect(input).toBe(3);
              updates.push(refresh);
            },
          },
          rows: {
            read: async () => ({}),
            watch({ refresh }) {
              updates.push(refresh);
            },
          },
        });
      },
    }),
  )(bb);
  const release = harness.experimental_watchRpc("count", { input: "123" });
  const remove = harness.experimental_watchRpc("stats.rows", { key: "a" });
  const waitForUpdates = async (n: number) =>
    vi.waitFor(() => expect(updates).toHaveLength(n));
  await waitForUpdates(2);
  const tags = () => harness.experimental_rpcInvalidations.splice(0);
  const count = readTag("count", "123"),
    row = readTag("stats.rows", "a");
  expect(tags().flat().sort()).toEqual([count, row].sort());
  updates[0]!();
  updates[0]!();
  updates[1]!();
  await Promise.resolve();
  expect(tags()).toEqual([[count, row]]);
  updates[0]!();
  release();
  remove();
  harness.experimental_watchRpc("count", { input: "123" });
  await waitForUpdates(3);
  expect(tags()).toEqual([[count]]);
  updates[0]!();
  updates[1]!();
  await Promise.resolve();
  expect(tags()).toEqual([]);
  updates[2]!();
  await Promise.resolve();
  expect(tags()).toEqual([[count]]);
  await harness.dispose();
  updates[2]!();
  await Promise.resolve();
  expect(tags()).toEqual([]);
});
