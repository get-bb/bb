import { expect, it } from "vitest";
import {
  defineComponent,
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
    defineComponent({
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

it("uses existing bootstrap, cursor and picker requests and respects cancellation", async () => {
  const { sidebar, dialogs } = await import("../../slot-contracts.js");
  const { bb, harness } = createFakePluginHost({ pluginId: "nav" });
  const { sdk } = harness;
  for (const path of [
    "projects.sidebarBootstrap",
    "threads.sidebarPage",
    "hosts.pickFolder",
  ])
    sdk.stub(path, async () => null);
  await testFactory(
    defineComponent({
      inject: { sidebar, dialogs },
      async apply(ctx) {
        await ctx.sidebar.bootstrap({ view: "compact", limit: 3 });
        await ctx.sidebar.page({ cursor: "two" });
        await ctx.dialogs.pickFolder({ hostId: "h", clientHostId: "client" });
        await expect(
          ctx.sidebar.bootstrap({ signal: AbortSignal.abort() }),
        ).rejects.toMatchObject({ name: "AbortError" });
        expect(sdk.calls.map((c) => c.args[0])).toMatchObject([
          { view: "compact", limit: 3 },
          { cursor: "two" },
          { hostId: "h", clientHostId: "client" },
        ]);
      },
    }),
  )(bb);
  await harness.dispose();
});
