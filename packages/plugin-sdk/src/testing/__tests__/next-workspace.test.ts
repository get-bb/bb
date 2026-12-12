import { expect, it } from "vitest";
import {
  definePlugin,
  workspace,
  testFactory,
  type Workspace,
} from "../../next.js";
import { createFakePluginHost } from "../index.js";
it("binds the target once, forwards UI commands and closes on disposal", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "views" });
  const { sdk } = harness;
  let service: Workspace | undefined;
  await testFactory(
    definePlugin({
      inject: { views: workspace },
      apply(ctx) {
        service = ctx.views;
        expect(ctx).not.toHaveProperty("workspace");
      },
    }),
  )(bb);
  if (!service) throw new Error("missing workspace");
  expect(() => service?.thread(" ")).toThrow();
  const thread = service.thread("one");
  expect(sdk.calls).toHaveLength(0);
  for (const name of ["open", "paneAction", "tabs.get", "tabs.update"])
    sdk.stub("threads." + name, async () => null);
  await thread.open({ split: "right" });
  await thread.pane("toggle");
  await thread.tabs.get();
  const input = { expectedRevision: 4, tabs: [], threadId: "other" };
  await thread.tabs.update(input);
  expect(sdk.calls.map((c) => c.args[0])).toMatchObject([
    { threadId: "one", split: "right", file: null },
    { threadId: "one", action: "toggle" },
    { threadId: "one" },
    { ...input, threadId: "one" },
  ]);
  await harness.dispose();
  await expect(thread.open()).rejects.toMatchObject({ name: "AbortError" });
  await expect(thread.tabs.get()).rejects.toMatchObject({ name: "AbortError" });
  expect(sdk.calls).toHaveLength(4);
});
