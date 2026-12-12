import { expect, it, vi, expectTypeOf } from "vitest";
import * as v from "valibot";
import {
  defineComponent,
  defineService,
  hosts,
  testFactory,
} from "../../next.js";
import { createFakePluginHost } from "../index.js";
import {
  createClientRegistry,
  collectPluginAppRegistrations,
} from "../../internal/plugin-app-collector.js";
import { appRealtime, type ReceiveSignal } from "../../internal/channels.js";
const notices = defineService(
  "owner:notifications",
  {},
  {
    events: {
      received: v.pipe(
        v.string(),
        v.transform((s) => s.length),
      ),
    },
    channels: { received: "notification" },
  },
);
it("shares a validated declaration for local and forwarded service events without exposing a publisher to apps", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "owner" });
  const local = vi.fn(),
    app = vi.fn(),
    control = new AbortController();
  let receive!: ReceiveSignal;
  const signal = control.signal;
  const runtime = createClientRegistry().stage(
    "owner",
    signal,
    async () => {},
    undefined,
    {
      "@bb/realtime": appRealtime("owner", signal, (fn) => {
        receive = fn;
        return () => {};
      }),
    },
  );
  const client = defineComponent({
    runtime: "app",
    inject: { notices },
    apply(ctx) {
      expectTypeOf(ctx.notices).not.toHaveProperty("emit");
      ctx.on("notices/received", (n) => {
        expectTypeOf(n).toEqualTypeOf<number>();
        app(n);
      });
    },
  });
  collectPluginAppRegistrations(
    client,
    undefined,
    undefined,
    { signal, call: vi.fn() },
    runtime.binding,
  );
  runtime.commit();
  await testFactory(
    defineComponent({
      provides: { notices },
      apply: async (ctx) => {
        await expect(ctx.emit("notices/received", "not ready")).rejects.toThrow(
          "owned",
        );
        ctx.provide("notices", {});
        const off = ctx.on("notices/received", (n) => {
          expectTypeOf(n).toEqualTypeOf<number>();
          local(n);
        });
        await ctx.emit("notices/received", "abc");
        off();
        await ctx.emit("notices/received", "done");
        await expect(
          Reflect.apply(ctx.emit, ctx, ["notices/received", true]),
        ).rejects.toThrow("Invalid event");
      },
    }),
  )(bb);
  expect(local.mock.calls).toEqual([[3]]);
  for (const event of harness.realtimeSignals)
    receive({
      pluginId: "owner",
      channel: event.channel,
      payload: event.payload,
    });
  await vi.waitFor(() => expect(app.mock.calls).toEqual([[3], [4]]));
  control.abort();
  await harness.dispose();
});
it("uses injected identities rather than aliases and rejects undeclared change events", async () => {
  const { bb, harness } = createFakePluginHost({
    pluginId: "reader",
    sdk: { subscribe: () => () => {} },
  });
  await testFactory(
    defineComponent({
      inject: { machines: hosts },
      apply(ctx) {
        const release = ctx.on("host/changed", () => {}, { hostId: "h" });
        release();
        expect(() =>
          Reflect.apply(ctx.on, ctx, ["thread/changed", vi.fn()]),
        ).toThrow("dependency");
      },
    }),
  )(bb);
  expect(harness.sdk.callsTo("subscribe")[0]?.[0]).toMatchObject({
    event: "host:changed",
    hostId: "h",
  });
  await harness.dispose();
});
