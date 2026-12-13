import { expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import {
  definePlugin,
  defineService,
  local,
  remote,
  testFactory,
  type ServiceClient,
  type ServiceInstance,
} from "../../next.js";
import { createFakePluginHost } from "../index.js";
import { loadPluginApp } from "../app.js";

const notes = defineService(
  "owner:notes",
  {
    copy: local<(index: number) => Promise<string>>(),
    read: remote({
      method: "getNote",
      input: z.object({ id: z.number().int() }),
      output: z.string(),
    }),
    count: remote({ input: z.null(), output: z.number() }),
  },
  { discoverable: true, description: "Read notes" },
);

it("projects only declared endpoints and preserves the RPC caller, aliases and wire validation", async () => {
  const host = createFakePluginHost({ pluginId: "owner" });
  const seen = vi.fn();
  await testFactory(
    definePlugin({
      apply(ctx) {
        ctx.provide(notes, {
          async copy(index) {
            return String(index);
          },
          async read(input, call) {
            expectTypeOf(input.id).toEqualTypeOf<number>();
            seen(call);
            return String(input.id);
          },
          async count() {
            return 2;
          },
        });
      },
    }),
  )(host.bb);
  const { harness } = host;
  try {
    expect(harness.inspection.registrations.rpcMethods).toEqual([
      "getNote",
      "notes.count",
    ]);
    expect(
      await harness.behavior.callRpc(
        "getNote",
        { id: 4 },
        { experimental_caller: { kind: "plugin", pluginId: "caller" } },
      ),
    ).toBe("4");
    expect(seen).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "remote",
        caller: { kind: "plugin", pluginId: "caller" },
        user: { id: "usr_fake_owner" },
        signal: expect.any(AbortSignal),
      }),
    );
    await expect(
      harness.behavior.callRpc("getNote", { id: "4" }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      harness.behavior.callRpc("notes.copy", null),
    ).rejects.toMatchObject({ code: "unknown_method" });
    expect(seen).toHaveBeenCalledTimes(1);
  } finally {
    await harness.dispose();
  }
});

it("keeps required local edges distinct from explicit RPC, even for one service", async () => {
  const call = vi.fn(async ({ method }: { method: string }) =>
    method === "getNote" ? "remote" : "not a count",
  );
  const host = createFakePluginHost({ sdk: { plugins: { callRpc: call } } });
  let retained: ServiceClient<typeof notes> | undefined;
  const consumer = definePlugin({
    inject: { store: notes },
    async apply(ctx) {
      const client = ctx.remote.connect(notes);
      expectTypeOf(ctx.store).toEqualTypeOf<ServiceInstance<typeof notes>>();
      expectTypeOf(client).toEqualTypeOf<ServiceClient<typeof notes>>();
      expectTypeOf(client).not.toHaveProperty("copy");
      expectTypeOf(client.read).returns.toEqualTypeOf<Promise<string>>();
      expect(client).not.toHaveProperty("copy");
      expect(ctx.get(notes)).toBe(ctx.store);
      expect(await ctx.store.copy(1)).toBe("private");
      retained = client;
      const caller = new AbortController();
      await expect(
        retained.read({ id: 2 }, { signal: caller.signal }),
      ).resolves.toBe("remote");
      expect(call).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "getNote",
          pluginId: "owner",
          input: { id: 2 },
        }),
      );
      caller.abort();
      await expect(
        retained.read({ id: 2 }, { signal: caller.signal }),
      ).rejects.toMatchObject({ name: "AbortError" });
      await expect(retained.read({ id: 2.5 })).rejects.toMatchObject({
        code: "invalid_input",
      });
      await expect(retained.count()).rejects.toMatchObject({
        code: "invalid_output",
      });
    },
  });
  expect(consumer.inject).toEqual({ store: "owner:notes" });
  const doubles = {
    "owner:notes": {
      copy: async () => "private",
      read: async () => "local",
      count: async () => 2,
    },
  };
  await testFactory(consumer, doubles)(host.bb);
  await host.harness.dispose();
  await expect(retained?.read({ id: 8 })).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(call).toHaveBeenCalledTimes(2);
});

it("rejects collisions, private-only projections and publication by another owner", async () => {
  const host = createFakePluginHost({ pluginId: "other" });
  try {
    expect(() =>
      defineService("owner:other", {
        first: notes.methods.read,
        second: notes.methods.read,
      }),
    ).toThrow(/Duplicate/);
    expect(() =>
      defineService("owner:other", { then: notes.methods.read }),
    ).toThrow(/Reserved/);
    const hidden = defineService("owner:internal", {
      copy: notes.methods.copy,
    });
    expect(() =>
      Reflect.apply(definePlugin, undefined, [
        { remotes: { notes }, apply() {} },
      ]),
    ).toThrow(/ctx.remote.connect/);
    await expect(
      testFactory(
        definePlugin({
          apply(ctx) {
            ctx.remote.connect(hidden);
          },
        }),
      )(host.bb),
    ).rejects.toThrow(/no remote/);
    await expect(
      testFactory(
        definePlugin({
          apply(ctx) {
            ctx.provide(hidden, {
              async copy() {
                return "no";
              },
            });
          },
        }),
      )(host.bb),
    ).rejects.toThrow(/another plugin/);
  } finally {
    await host.harness.dispose();
  }
});

it("makes app namespaces generation-owned and forbids calls during collection", async () => {
  const controller = new AbortController();
  const call = vi.fn(async () => "result");
  let read: ServiceClient<typeof notes>["read"] | undefined;
  let early: Promise<string> | undefined;
  await loadPluginApp(
    definePlugin({
      runtime: "app",
      inject: { notes },
      apply(ctx) {
        read = ctx.notes.read;
        early = read({ id: 1 });
      },
    }),
    { remote: { signal: controller.signal, call } },
  );
  await expect(early).rejects.toThrow(/collection/);
  expect(await read?.({ id: 2 })).toBe("result");
  expect(call).toHaveBeenCalledWith(
    "owner",
    "getNote",
    { id: 2 },
    controller.signal,
  );
  controller.abort();
  await expect(read?.({ id: 2 })).rejects.toMatchObject({ name: "AbortError" });
  expect(call).toHaveBeenCalledTimes(1);
});
