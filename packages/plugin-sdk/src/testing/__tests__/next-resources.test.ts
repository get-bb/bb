import { expect, it, vi } from "vitest";
import { definePlugin, hosts, testFactory, type Hosts } from "../../next.js";
import { createFakePluginHost } from "../index.js";

it("binds host reads and lifecycle commands to the owner and rejects stale work", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "machines" });
  const { sdk } = harness;
  let service: Hosts | undefined;
  await testFactory(
    definePlugin({
      inject: { machines: hosts },
      apply(ctx) {
        expect(ctx).not.toHaveProperty("legacy");
        expect(ctx).not.toHaveProperty("hosts");
        service = ctx.machines;
      },
    }),
  )(bb);
  if (!service) throw new Error("Missing hosts");
  expect(() => service?.byId(" ")).toThrow();
  const ref = service.byId("one");
  expect(sdk.calls).toHaveLength(0);
  for (const name of [
    "list",
    "get",
    "experimental_resume",
    "experimental_suspend",
    "experimental_providerCliInstallJobs.wait",
    "experimental_reconnect",
  ])
    sdk.stub("hosts." + name, async () => null);
  await service.list({ includeCreating: true });
  const controller = new AbortController();
  await ref.get({ includeRemoved: true, signal: controller.signal });
  await ref.suspend();
  await ref.resume();
  await ref.providerCli.jobs.wait({ jobId: "install" });
  expect(sdk.calls.map((c) => c.args[0])).toMatchObject([
    { includeCreating: true },
    { hostId: "one", includeRemoved: true },
    { hostId: "one" },
    { hostId: "one" },
    { hostId: "one", jobId: "install" },
  ]);
  controller.abort();
  await expect(
    ref.reconnect({ signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  await harness.dispose();
  await expect(ref.resume()).rejects.toMatchObject({ name: "AbortError" });
  expect(sdk.calls).toHaveLength(5);
});

it("folds reconnects into host invalidation and unsubscribes exactly once on unload", async () => {
  const unsubscribe = vi.fn();
  const callbacks: Array<() => void> = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "machines",
    sdk: {
      subscribe(args) {
        if (args.event === "host:changed")
          callbacks.push(() =>
            args.callback({
              entity: "host",
              type: "changed",
              id: "one",
              changes: ["host-connected"],
            }),
          );
        if (args.event === "realtime:connection")
          callbacks.push(() =>
            args.callback({
              state: "connected",
              reconnectDelayMs: null,
              reconnected: true,
            }),
          );
        return unsubscribe;
      },
    },
  });
  const listen = vi.fn();
  let off = () => {};
  await testFactory(
    definePlugin({
      inject: { hosts },
      apply(ctx) {
        off = ctx.hosts.onChange(listen);
      },
    }),
  )(bb);
  callbacks.forEach((call) => call());
  expect(listen.mock.calls).toMatchObject([
    [{ type: "changed", id: "one" }],
    [{ type: "reconnected" }],
  ]);
  await harness.dispose();
  off();
  callbacks.forEach((call) => call());
  expect(listen).toHaveBeenCalledTimes(2);
  expect(unsubscribe).toHaveBeenCalledTimes(2);
});
