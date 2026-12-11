import { homedir } from "node:os";
import { join } from "node:path";
import { experimental_readProcessIdentity } from "@get-bb/plugin-sdk/host";
import { experimental_hostToolchain as toolchain } from "@get-bb/plugin-sdk/process";
import { createStdioHostEntry } from "./src/stdio/host-entry.js";
import { createHostRuntime } from "./src/stdio/host-runtime.js";
import type { HostRuntime } from "./src/stdio/host-runtime.js";

let runtime: HostRuntime | null = null;

export default createStdioHostEntry(
  (dataDir) => {
    runtime ??= createHostRuntime({
      baseEnv: () => toolchain.environment(),
      resolve: (command, cwd) => toolchain.resolve(command, { cwd }),
      home: homedir(),
      pidFile: join(dataDir, "stdio", "processes.json"),
      readIdentity: experimental_readProcessIdentity,
    });
    return runtime;
  },
  async () => {
    await runtime?.dispose();
    runtime = null;
  },
);
