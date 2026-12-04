import { registerEnvConformance } from "@earendil-works/pi-durable/testing";
import { describe, expect, it } from "vitest";
import { SandboxEnv } from "../src/index.ts";
import {
  createLocalProcessSandbox,
  registerSandboxConformance,
} from "../src/testing.ts";

registerSandboxConformance(
  { describe, it, expect },
  "shell (real coreutils)",
  async () => createLocalProcessSandbox(),
);

// pi-durable's own environment suite, less what a sandbox does not offer: it cannot be watched
// for file changes, and it reports what a command printed as one stream.
const offered = (name: string) =>
  !name.startsWith("watch ") &&
  name !== "exec reports the stream of every chunk in both forms";
const environmentRunner = {
  describe,
  expect,
  it: (name: string, test: () => Promise<void>, timeoutMs?: number) =>
    offered(name) ? it(name, test, timeoutMs) : it.skip(name, test),
};

registerEnvConformance(
  environmentRunner,
  "shell (real coreutils): environment",
  async (use) => {
    await use(new SandboxEnv(createLocalProcessSandbox()));
  },
);
