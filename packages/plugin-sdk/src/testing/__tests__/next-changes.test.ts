import { it, expect, vi } from "vitest";
import {
  definePlugin,
  testFactory,
  system,
  threads,
  hosts,
  projects,
  environments,
} from "../../next.js";
import { createFakePluginHost } from "../index.js";
it("scopes resource filters and suppresses late changes after manual, signal and owner cleanup", async () => {
  const release = vi.fn(),
    listener = vi.fn(),
    controller = new AbortController();
  const callbacks: (() => void)[] = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "reader",
    sdk: {
      subscribe(args) {
        if (args.event === "host:changed")
          callbacks.push(() =>
            args.callback({
              type: "changed",
              entity: "host",
              id: "one",
              changes: ["host-connected"],
            }),
          );
        return release;
      },
    },
  });
  await testFactory(
    definePlugin({
      inject: { system, threads, hosts, projects, environments },
      apply(ctx) {
        const off = ctx.threads.onChange(listener, { threadId: "t" });
        ctx.environments.onChange(listener, { environmentId: "e" });
        ctx.projects.onChange(listener, { projectId: "p" });
        ctx.system.onChange(listener);
        ctx.system.onConfigChange(listener);
        ctx.hosts.onChange(listener, {
          hostId: "one",
          signal: controller.signal,
        });
        ctx.hosts.onChange(listener);
        off();
        off();
        expect(release).toHaveBeenCalledTimes(1);
        expect(() =>
          ctx.projects.onChange(listener, { projectId: " " }),
        ).toThrow();
      },
    }),
  )(bb);
  expect(harness.sdk.callsTo("subscribe").map((a) => a[0])).toMatchObject([
    { event: "thread:changed", threadId: "t" },
    { event: "environment:changed", environmentId: "e" },
    { event: "project:changed", projectId: "p" },
    { event: "system:changed" },
    { event: "system:config-changed" },
    { event: "host:changed", hostId: "one" },
    { event: "realtime:connection" },
    { event: "host:changed" },
    { event: "realtime:connection" },
  ]);
  for (const call of callbacks) call();
  expect(listener).toHaveBeenCalledTimes(2);
  controller.abort();
  for (const call of callbacks) call();
  expect(listener).toHaveBeenCalledTimes(3);
  await harness.dispose();
  for (const call of callbacks) call();
  expect(listener).toHaveBeenCalledTimes(3);
  expect(release).toHaveBeenCalledTimes(9);
});

it("preserves initial connection, disconnect and reconnect events until the shorter scope ends", async () => {
  const { realtime } = await import("../../next-realtime.js");
  const stop = vi.fn(),
    listen = vi.fn(),
    owner = new AbortController();
  let send = () => {};
  const { bb, harness } = createFakePluginHost({
    pluginId: "links",
    sdk: {
      subscribe(args) {
        if (args.event === "realtime:connection")
          send = () => {
            args.callback({
              state: "connected",
              reconnected: false,
              reconnectDelayMs: null,
            });
            args.callback({
              state: "disconnected",
              reconnected: false,
              reconnectDelayMs: 1000,
            });
            args.callback({
              state: "connected",
              reconnected: true,
              reconnectDelayMs: null,
            });
          };
        return stop;
      },
    },
  });
  await testFactory(
    definePlugin({
      inject: { link: realtime },
      apply(ctx) {
        ctx.link.onConnection(listen, { signal: owner.signal });
      },
    }),
  )(bb);
  send();
  owner.abort();
  send();
  await harness.dispose();
  expect(listen.mock.calls).toMatchObject([
    [{ state: "connected", reconnected: false }],
    [{ state: "disconnected", reconnectDelayMs: 1000 }],
    [{ state: "connected", reconnected: true }],
  ]);
  expect(stop).toHaveBeenCalledOnce();
});
