import { homedir } from "node:os";
import { join } from "node:path";
import { readProcessIdentity } from "@get-bb/plugin/host";
import { hostToolchain as toolchain } from "@get-bb/plugin/process";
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
      readIdentity: readProcessIdentity,
    });
    return runtime;
  },
  async () => {
    await runtime?.dispose();
    runtime = null;
  },
);
