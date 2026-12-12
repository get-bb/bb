import { expect, it } from "vitest";
import {
  testFactory,
  defineComponent,
  system,
  type System,
} from "../../next.js";
import { createFakePluginHost } from "../index.js";
it("binds scoped system reads without an ambient SDK or settings access", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "config" });
  const { sdk } = harness;
  let client: System | undefined;
  await testFactory(
    defineComponent({
      inject: { info: system },
      apply(ctx) {
        client = ctx.info;
        expect(ctx).not.toHaveProperty("legacy");
        expect(ctx).not.toHaveProperty("system");
        expect(ctx.info).not.toHaveProperty("updateGeneralSettings");
      },
    }),
  )(bb);
  if (!client) throw new Error("Missing system");
  expect(sdk.calls).toHaveLength(0);
  sdk.stub("system.config", async () => ({ primaryHostId: null }));
  sdk.stub("system.version", async () => ({ version: "demo" }));
  sdk.stub("system.attention", async () => ({ hasAttention: true }));
  expect((await client.config()).primaryHostId).toBeNull();
  const controller = new AbortController();
  await client.version({ force: true, signal: controller.signal });
  controller.abort();
  await expect(
    client.config({ signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(await client.attention()).toEqual({ hasAttention: true });
  expect(sdk.calls.map((c) => c.args[0])).toMatchObject([
    { signal: { aborted: false } },
    { force: true, signal: { aborted: true } },
    { signal: { aborted: false } },
  ]);
  await harness.dispose();
  expect(sdk.calls[0]?.args[0]).toMatchObject({ signal: { aborted: true } });
  await expect(client.version()).rejects.toMatchObject({ name: "AbortError" });
  expect(sdk.calls).toHaveLength(3);
});
