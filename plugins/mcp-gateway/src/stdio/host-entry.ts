import { definePlugin } from "@get-bb/plugin/host";
import { StdioHost } from "./contract.js";
import type { HostRuntime } from "./host-runtime.js";

export function createStdioHostEntry(
  runtimeIn: (dataDir: string) => HostRuntime,
  dispose?: () => Promise<void>,
) {
  return definePlugin({
    provides: [StdioHost],
    apply(ctx) {
      const { dataDir } = ctx.paths;
      if (dispose !== undefined) ctx.effect(() => dispose);
      ctx.provide(StdioHost, {
        resolve: (input) => runtimeIn(dataDir).resolve(input),
        start: (input, call) =>
          runtimeIn(dataDir).start(input, () => call.retainWorker()),
        write: (input) => runtimeIn(dataDir).write(input),
        read: (input) => runtimeIn(dataDir).read(input),
        stop: (input) => runtimeIn(dataDir).stop(input),
      });
    },
  });
}
