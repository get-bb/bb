import { expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import { defineComponent, defineRemote, testFactory } from "../../next.js";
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
const files = defineRemote(contract, {
  read: "files.v1.read",
  count: "files.v1.count",
});

it("rejects aliases that would shadow discovery metadata or make a client thenable", () => {
  for (const name of ["then", "pluginId", "displayName"]) {
    expect(() => defineRemote(contract, { [name]: "files.v1.count" })).toThrow(
      "Reserved remote method",
    );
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
      defineComponent({
        async apply(ctx) {
          const [disk, old] = await ctx.remote.discover(files, "read");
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

it("rejects lossy or cyclic JSON and snapshots shared inputs before async validation", async () => {
  const pass = defineRemote(
    defineRpcContract({ send: { input: z.unknown(), output: z.null() } }),
    { send: "send" },
  );
  const call = vi.fn(async () => null);
  const host = createFakePluginHost({ sdk: { plugins: { callRpc: call } } });
  try {
    await testFactory(
      defineComponent({
        async apply(ctx) {
          const client = ctx.remote.connect("store", pass);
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
    defineComponent({
      async apply(ctx) {
        const client = ctx.remote.connect("disk", files);
        const caller = new AbortController();
        const first = client.read({ path: "a" }, { signal: caller.signal });
        await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(1));
        caller.abort();
        await expect(first).rejects.toMatchObject({ name: "AbortError" });
        const remaining = Promise.allSettled([
          client.count(),
          ctx.remote.discover(files, "read"),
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
        await expect(ctx.remote.discover(files, "read")).rejects.toMatchObject({
          name: "AbortError",
        });
        expect(started).toHaveBeenCalledTimes(3);
      },
    }),
  )(bb);
});
