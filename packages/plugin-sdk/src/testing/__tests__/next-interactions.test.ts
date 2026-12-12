import { it, vi, expect } from "vitest";
import * as v from "valibot";
import { definePlugin, testFactory } from "../../next.js";
import {
  defineInteraction,
  interactions,
  type Interactions,
} from "../../slot-contracts.js";
import { createFakePluginHost } from "../index.js";
const form = defineInteraction({
  id: "one",
  input: v.object({ name: v.string() }),
  output: v.pipeAsync(
    v.string(),
    v.transformAsync(async (value) => Number(value)),
  ),
});
async function setup() {
  const { bb, harness } = createFakePluginHost({ pluginId: "forms" });
  let ui: Interactions | undefined;
  await testFactory(
    definePlugin({
      inject: { ui: interactions },
      apply(ctx) {
        ui = ctx.ui;
        expect(ctx).not.toHaveProperty("legacy");
      },
    }),
  )(bb);
  if (!ui) throw new Error("Missing ui");
  return { ui, harness };
}
const options = { threadId: "t", title: "Choose" };
it("validates immutable wire inputs and exposes typed submitted output and description", async () => {
  const { ui, harness } = await setup();
  expect(() => defineInteraction({ ...form, id: "/" })).toThrow();
  const input = { name: "original" };
  const result = ui.request(form, input, {
    ...options,
    describeSubmission: (value) => ({ title: value.toFixed(2) }),
  });
  input.name = "changed";
  await vi.waitFor(() => expect(harness.pendingInteractions).toHaveLength(1));
  const pending = harness.pendingInteractions[0]!;
  expect(pending.payload).toEqual({ name: "original" });
  expect(await pending.describeSubmission?.("4")).toEqual({ title: "4.00" });
  expect(await pending.describeSubmission?.(4)).toEqual({});
  harness.submitInteraction(pending.id, "4");
  expect(await result).toEqual({ outcome: "submitted", value: 4 });
  await harness.dispose();
});
it("rejects malformed values and preserves request versus owner cancellation", async () => {
  const { ui, harness } = await setup();
  await expect(
    ui.request(form, { name: 1 } as unknown as { name: string }, options),
  ).rejects.toThrow(/input/);
  const request = (signal?: AbortSignal) =>
    ui.request(form, { name: "ok" }, { ...options, signal });
  const invalid = request();
  await vi.waitFor(() => expect(harness.pendingInteractions).toHaveLength(1));
  harness.submitInteraction(harness.pendingInteractions[0]!.id, false);
  await expect(invalid).rejects.toMatchObject({
    name: "InteractionResponseError",
  });
  const scope = new AbortController();
  const waiting = request(scope.signal);
  await vi.waitFor(() => expect(harness.pendingInteractions).toHaveLength(1));
  scope.abort();
  expect(await waiting).toEqual({
    outcome: "cancelled",
    reason: "request-aborted",
  });
  await harness.dispose();
  expect(await request()).toEqual({
    outcome: "cancelled",
    reason: "plugin-disposed",
  });
  expect(harness.pendingInteractions).toHaveLength(0);
});
