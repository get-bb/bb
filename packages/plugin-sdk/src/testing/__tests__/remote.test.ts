import { expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import {
  definePlugin,
  defineService,
  remote,
  local,
  testFactory,
} from "../../next.js";
import { defineRpcContract } from "../../rpc-contract.js";
import { createFakePluginHost } from "../index.js";

const contract = defineRpcContract({
  "files.v1.read": {
    input: z.object({
      path: z
        .string()
        .min(1)
        .transform((s) => "/" + s),
    }),
    output: z.object({ size: z.number() }).transform(async (row) => row.size),
  },
  "files.v1.count": { input: z.null(), output: z.number() },
});
const files = defineService("disk:files", {
  read: remote({ ...contract["files.v1.read"], method: "files.v1.read" }),
  count: remote({ ...contract["files.v1.count"], method: "files.v1.count" }),
  copy: local<() => Promise<void>>(),
});

it("requires an exact public endpoint and never sends ambiguous or private discovery", async () => {
  const discover = vi.fn(async () => []);
  const { bb, harness } = createFakePluginHost({
    sdk: { plugins: { experimental_discoverRpc: discover } },
  });
  try {
    await testFactory(
      definePlugin({
        async apply(ctx) {
          for (const by of [undefined, "copy", "unknown", "toString"]) {
            await expect(
              Reflect.apply(ctx.discover, ctx, [files, { by }]),
            ).rejects.toThrow(/projected service method/);
          }
          for (const name of ["pluginId", "displayName"]) {
            const bad = defineService("disk:metadata", {
              [name]: files.methods.read,
            });
            await expect(
              Reflect.apply(ctx.discover, ctx, [bad]),
            ).rejects.toThrow(/Reserved remote method/);
          }
          expect(discover).not.toHaveBeenCalled();
          const source = defineService("files.v1", {
            read: remote(contract["files.v1.read"]),
          });
          expect(() =>
            Reflect.apply(ctx.remote.connect, ctx.remote, [source]),
          ).toThrow(/owner/);
          for (const opts of [{ inject: [source] }, { provides: { source } }]) {
            expect(() =>
              Reflect.apply(definePlugin, undefined, [{ ...opts, apply() {} }]),
            ).toThrow(/owner/);
          }
          expect(() => Reflect.apply(ctx.get, ctx, [source])).toThrow(/owner/);
          expect(() => Reflect.apply(ctx.provide, ctx, [source, {}])).toThrow(
            /owner/,
          );
          await ctx.discover(source);
          expect(discover).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ method: "files.v1.read" }),
          );
        },
      }),
    )(bb);
  } finally {
    await harness.dispose();
  }
});

it("discovers by exact wire name and validates without sending transformed input or retrying failures", async () => {
  const discover = vi.fn(async () => [
    { pluginId: "disk", displayName: "Local disk" },
    { pluginId: "old", displayName: "Older plugin" },
  ]);
  const call = vi.fn(
    async ({ pluginId, method }: { pluginId: string; method: string }) =>
      pluginId === "old"
        ? { bytes: 7 }
        : method === "files.v1.count"
          ? 1
          : { size: 7 },
  );
  const { bb, harness } = createFakePluginHost({
    sdk: { plugins: { experimental_discoverRpc: discover, callRpc: call } },
  });
  try {
    await testFactory(
      definePlugin({
        async apply(ctx) {
          const [disk, old] = await ctx.discover(files, { by: "read" });
          expect(disk).not.toHaveProperty("copy");
          expect(disk.pluginId).toBe("disk");
          expect(disk.displayName).toBe("Local disk");
          expect(discover).toHaveBeenCalledWith(
            expect.objectContaining({ method: "files.v1.read" }),
          );
          expectTypeOf(disk.read)
            .parameter(0)
            .toEqualTypeOf<{ path: string }>();
          expectTypeOf(disk.read).returns.toEqualTypeOf<Promise<number>>();
          expect(await disk.read({ path: "notes" })).toBe(7);
          expect(call).toHaveBeenCalledWith(
            expect.objectContaining({
              pluginId: "disk",
              method: "files.v1.read",
              input: { path: "notes" },
            }),
          );
          await expect(disk.read({ path: "" })).rejects.toMatchObject({
            code: "invalid_input",
          });
          await expect(old.read({ path: "notes" })).rejects.toMatchObject({
            code: "invalid_output",
          });
          expect(await disk.count()).toBe(1);
          expect(call).toHaveBeenCalledTimes(3);
        },
      }),
    )(bb);
  } finally {
    await harness.dispose();
  }
});

it("serves pre-0.6.321 bundled aliases and descriptors on the original binding", async () => {
  const callRpc = vi.fn(async () => ({ size: 7 }));
  const { bb, harness } = createFakePluginHost({
    sdk: {
      plugins: {
        callRpc,
        experimental_discoverRpc: async () => [
          { pluginId: "old", displayName: "Old" },
        ],
      },
    },
  });
  try {
    await testFactory({
      apiVersion: "context-preview.1",
      inject: {},
      async apply(_, binding) {
        const { clients, remote } = binding.runtime!.bindPlugin(
          {},
          {},
          { records: files },
        );
        const descriptor = { read: { contract, method: "files.v1.read" } };
        const [source] = await remote.discover(descriptor, "read");
        for (const client of [
          clients.records,
          remote.connect("named", descriptor),
          source,
        ]) {
          await expect(
            Reflect.get(client, "read")({ path: "a" }),
          ).resolves.toBe(7);
        }
      },
    })(bb);
    expect(callRpc.mock.calls).toMatchObject(
      ["disk", "named", "old"].map((pluginId) => [
        { pluginId, method: "files.v1.read" },
      ]),
    );
  } finally {
    await harness.dispose();
  }
});

it("rejects lossy or cyclic JSON and snapshots shared inputs before async validation", async () => {
  const pass = defineService("store:payloads", {
    send: remote({ method: "send", input: z.unknown(), output: z.null() }),
  });
  const call = vi.fn(async () => null);
  const host = createFakePluginHost({ sdk: { plugins: { callRpc: call } } });
  try {
    await testFactory(
      definePlugin({
        async apply(ctx) {
          const client = ctx.remote.connect(pass);
          const cycle: unknown[] = [];
          cycle.push(cycle);
          for (const bad of [
            NaN,
            Infinity,
            1n,
            new Date(),
            cycle,
            [undefined],
            { bad: () => null },
            { [Symbol()]: true },
          ]) {
            await expect(client.send(bad)).rejects.toMatchObject({
              code: "invalid_input",
            });
          }
          expect(call).not.toHaveBeenCalled();
          const shared = { n: 1 };
          const request = client.send([shared, shared]);
          shared.n = 3;
          await request;
          expect(call).toHaveBeenCalledWith(
            expect.objectContaining({ input: [{ n: 1 }, { n: 1 }] }),
          );
        },
      }),
    )(host.bb);
  } finally {
    await host.harness.dispose();
  }
});

it("cancels the current request independently, and retires clients and discovery on disposal", async () => {
  const started = vi.fn();
  const pending = (args?: { signal?: AbortSignal }) =>
    new Promise<never>((_, reject) => {
      const signal = args?.signal;
      if (!signal) throw new Error("missing signal");
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
      started();
    });
  const { bb, harness } = createFakePluginHost({
    sdk: { plugins: { callRpc: pending, experimental_discoverRpc: pending } },
  });
  await testFactory(
    definePlugin({
      async apply(ctx) {
        const client = ctx.remote.connect(files);
        const caller = new AbortController();
        const first = client.read({ path: "a" }, { signal: caller.signal });
        await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(1));
        caller.abort();
        await expect(first).rejects.toMatchObject({ name: "AbortError" });
        const remaining = Promise.allSettled([
          client.count(),
          ctx.discover(files, { by: "read" }),
        ]);
        await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(3));
        await harness.dispose();
        expect(await remaining).toMatchObject([
          { status: "rejected", reason: { name: "AbortError" } },
          { status: "rejected", reason: { name: "AbortError" } },
        ]);
        await expect(client.count()).rejects.toMatchObject({
          name: "AbortError",
        });
        await expect(ctx.discover(files, { by: "read" })).rejects.toMatchObject(
          {
            name: "AbortError",
          },
        );
        expect(started).toHaveBeenCalledTimes(3);
      },
    }),
  )(bb);
});
