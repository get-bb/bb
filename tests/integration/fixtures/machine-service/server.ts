import { definePlugin } from "@get-bb/plugin/server";
import { Hosts } from "@get-bb/plugin/hosts";
import { Machine, Meter } from "./api.js";

export default definePlugin({
  inject: [Machine, Hosts],
  provides: [Meter],
  apply(ctx) {
    const instance = crypto.randomUUID();
    const running = new Map<string, AbortController>();
    const progress: { hostId: string; job: string }[] = [];
    ctx.on("meter/machine/progress", ({ hostId, payload }) => {
      progress.push({ hostId, job: payload.job });
    });
    const exits: string[] = [];
    const reconnected: string[] = [];
    ctx.on("meter/machine/exited", ({ hostId }) => {
      exits.push(hostId);
    });
    ctx.on("hosts/changed", (event) => {
      if (event.type === "connected") reconnected.push(event.hostId);
    });
    ctx.provide(Meter, {
      async inspect(hostId) {
        return {
          snapshot: await ctx.meterMachine.snapshot(hostId, {
            signal: this.signal,
          }),
          progress,
          exits,
          reconnected,
          connected: (await ctx.hosts.list())
            .filter((host) => host.status === "connected")
            .map((host) => host.id),
          instance,
        };
      },
      async run(hostId, { job, mode }) {
        const request = new AbortController();
        running.set(job, request);
        try {
          return await ctx.meterMachine.write(hostId, job, mode, {
            signal: AbortSignal.any([this.signal, request.signal]),
            timeoutMs: mode === "timeout" ? 500 : 10_000,
          });
        } catch (error) {
          if (error instanceof Error && error.name === "AbortError")
            return "cancelled";
          if (error instanceof Error && "code" in error && "hostId" in error)
            return String(error.code) + ":" + String(error.hostId);
          throw error;
        } finally {
          running.delete(job);
        }
      },
      cancel(job) {
        running.get(job)?.abort();
        return null;
      },
    });
  },
});
