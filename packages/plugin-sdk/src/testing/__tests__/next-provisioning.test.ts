import { expect, it } from "vitest";
import { definePlugin, testFactory } from "../../next.js";
import { createFakePluginHost } from "../index.js";

const metadata = {
  id: "sample",
  displayName: "Sample",
  description: "Provision an isolated sample.",
  icon: "Terminal",
};

it("keeps environment composition and rechecks separate from machine and resource access", async () => {
  const { bb, harness } = createFakePluginHost();
  let recheck: () => Promise<void> = async () => {};
  await testFactory(
    definePlugin({
      inject: ["environmentProviders"],
      apply(ctx) {
        expect(ctx).not.toHaveProperty("environments");
        expect(ctx).not.toHaveProperty("machineProviders");
        const env = ctx.environmentProviders;
        env.register({
          ...metadata,
          machineProviderId: "sample",
          environmentProviderId: "project-checkout",
        });
        recheck = env.recheck;
      },
    }),
  )(bb);
  expect(
    harness.registrations.environmentCompositions.get("sample"),
  ).toMatchObject({
    machineProviderId: "sample",
    environmentProviderId: "project-checkout",
  });
  await recheck();
  expect(harness.recheckCount).toBe(1);
  await harness.dispose();
  await expect(recheck()).rejects.toThrow();
  expect(harness.recheckCount).toBe(1);
});

it("registers machine providers through core and cancels bootstrap with either owner", async () => {
  const signals: AbortSignal[] = [];
  const { bb, harness } = createFakePluginHost({
    machineResource: async (hostId) => ({ hostId }),
    machineBootstrap: {
      bootstrap: async ({ signal }) => {
        signals.push(signal);
        return new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          }),
        );
      },
    },
  });
  let start: (signal: AbortSignal) => Promise<unknown> = async () => {};
  let late = () => {};
  await testFactory(
    definePlugin({
      inject: ["machineProviders"],
      async apply(ctx) {
        expect(ctx).not.toHaveProperty("hosts");
        expect(ctx).not.toHaveProperty("environmentProviders");
        const { register, getResource, bootstrap } = ctx.machineProviders;
        late = () =>
          register({
            ...metadata,
            create: async () => ({
              status: "created",
              name: "Example",
              resource: {},
            }),
            reconcileCleanup: async () => ({ status: "removed" }),
            remove: async () => ({ status: "removed" }),
          });
        late();
        expect(await getResource("h")).toEqual({ hostId: "h" });
        start = (signal) =>
          bootstrap({
            signal,
            key: "demo",
            report: { step() {}, log() {} },
            executor: { exec: async () => ({ exitCode: 0 }) },
          });
      },
    }),
  )(bb);
  expect(harness.registrations.machineProviders.has("sample")).toBe(true);
  const task = new AbortController();
  const first = start(task.signal);
  task.abort();
  await expect(first).rejects.toThrow();
  const second = expect(start(new AbortController().signal)).rejects.toThrow();
  await harness.dispose();
  await second;
  expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
  expect(late).toThrow();
  await expect(start(new AbortController().signal)).rejects.toThrow();
  expect(signals).toHaveLength(2);
});
