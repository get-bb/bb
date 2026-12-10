import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { stdioHostContract } from "./contract.js";
import type { HostRuntime } from "./host-runtime.js";

export function createStdioHostEntry(
  runtimeIn: (dataDir: string) => HostRuntime,
  dispose?: () => Promise<void>,
) {
  return experimental_defineHostEntry({
    ...(dispose === undefined ? {} : { dispose }),
    contract: stdioHostContract,
    handlers: {
      "stdio.resolve": (input, context) =>
        runtimeIn(context.experimental_paths.dataDir).resolve(input),
      "stdio.start": (input, context) =>
        runtimeIn(context.experimental_paths.dataDir).start(input, () =>
          context.experimental_retainWorker(),
        ),
      "stdio.write": (input, context) =>
        runtimeIn(context.experimental_paths.dataDir).write(input),
      "stdio.read": (input, context) =>
        runtimeIn(context.experimental_paths.dataDir).read(input),
      "stdio.stop": (input, context) =>
        runtimeIn(context.experimental_paths.dataDir).stop(input),
    },
  });
}
