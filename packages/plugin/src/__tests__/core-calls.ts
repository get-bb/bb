// Shared by the core-*.test.ts files: start an entry that keeps its ctx, and
// prove what each call of a service of bb sends to the V1 SDK.
import { expect } from "vitest";
import { createFakePluginHost, startPlugin } from "../bb-only/testing/index.js";
import type { Service } from "../contract.js";
import { definePlugin, type ServerContext } from "../server.js";

type HostOptions = Parameters<typeof createFakePluginHost>[0];

export async function startWith<const D extends readonly Service[]>(
  inject: D,
  options: HostOptions = {},
) {
  const { bb, harness } = createFakePluginHost({
    pluginId: "reader",
    ...options,
  });
  let ctx: ServerContext<D> | undefined;
  const { stop } = await startPlugin(
    definePlugin({
      inject,
      apply(given) {
        ctx = given as unknown as ServerContext<D>;
      },
    }),
    { bb },
  );
  if (!ctx) throw new Error("apply did not run");
  return { bb, harness, sdk: harness.sdk, ctx, stop };
}

/** The arguments of a call that ends with the plugin. */
export const cancellable = (args: object = {}) => ({
  ...args,
  signal: expect.any(AbortSignal) as AbortSignal,
});

export type CoreCall = readonly [
  path: string,
  sent: readonly unknown[],
  call: () => unknown,
];

/**
 * Each call sends exactly these arguments and returns the answer of the SDK.
 * Stopping the plugin ends the running ones, and refuses every later one.
 * `byId` lists the calls that take an ID, which cannot be blank.
 */
export async function proveCalls<const D extends readonly Service[]>(
  inject: D,
  {
    byId = () => [],
    others = () => [],
  }: {
    byId?: (ctx: ServerContext<D>, id: string) => readonly CoreCall[];
    others?: (ctx: ServerContext<D>) => readonly CoreCall[];
  },
) {
  const { ctx, sdk, stop } = await startWith(inject);
  const run = async (call: () => unknown) => call();
  const calls = [...byId(ctx, "id"), ...others(ctx)];
  expect(sdk.calls).toEqual([]);
  for (const [path, sent, call] of calls) {
    const answer = { path };
    const before = sdk.calls.length;
    sdk.stub(path, () => answer);
    expect(await run(call), path).toBe(answer);
    expect(sdk.calls.slice(before), path).toEqual([{ path, args: sent }]);
  }
  for (const [path, , call] of byId(ctx, " "))
    await expect(run(call), path).rejects.toThrow("resource id");

  const signals = sdk.calls.flatMap(({ args }) =>
    args.flatMap((arg) =>
      typeof arg === "object" && arg !== null && "signal" in arg
        ? [arg.signal as AbortSignal]
        : [],
    ),
  );
  expect(signals.filter(({ aborted }) => aborted)).toEqual([]);
  await stop();
  expect(signals.filter(({ aborted }) => !aborted)).toEqual([]);
  for (const [path, , call] of calls)
    await expect(run(call), path).rejects.toMatchObject({ name: "AbortError" });
  expect(sdk.calls).toHaveLength(calls.length);
}
