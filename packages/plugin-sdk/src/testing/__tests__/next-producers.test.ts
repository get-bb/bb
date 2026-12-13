import { it, expect, vi, expectTypeOf } from "vitest";
import * as v from "valibot";
import {
  definePlugin,
  defineService,
  testFactory,
  stream,
} from "../../next.js";
import { createFakePluginHost } from "../index.js";
const service = defineService("source:stats", {
  count: stream({
    method: "count",
    input: v.pipe(
      v.string(),
      v.transform((x) => x.length),
    ),
    output: v.number(),
  }),
  rows: stream({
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
        expect(() => ctx.whileObserved(service, "count", () => {})).toThrow(
          "owned stream",
        );
        ctx.provide(service, { count: async (n) => n, rows: async () => ({}) });
        ctx.whileObserved(service, "count", ({ input, signal }) => {
          expectTypeOf(input).toEqualTypeOf<number>();
          start(input, signal);
          return cleanup;
        });
        expect(() => ctx.whileObserved(service, "count", () => {})).toThrow(
          "already registered",
        );
        ctx.whileObserved(service, "rows", ({ key, signal }) => {
          start(key, signal);
          return cleanup;
        });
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
