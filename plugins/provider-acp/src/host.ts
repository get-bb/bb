import os from "node:os";
import { definePlugin } from "@get-bb/plugin/host";
import { experimental_probeAcpAgent } from "@get-bb/plugin-sdk/provider-bridge/acp";
import { AcpMachine } from "./contract.js";
import { resolveAcpNativeRoots } from "./native-roots/index.js";

export { experimental_acpProviderBridge as experimental_providerBridge } from "@get-bb/plugin-sdk/provider-bridge/acp";

export default definePlugin({
  provides: [AcpMachine],
  apply(ctx) {
    ctx.provide(AcpMachine, {
      probeAgent: (input) =>
        experimental_probeAcpAgent({
          command: input.command,
          args: input.args,
          env: input.env,
          cwd: ctx.paths.tempDir,
        }),
      resolveNativeRoots: (input) =>
        resolveAcpNativeRoots({
          agentId: input.providerId,
          cwd: input.cwd,
          homeDir: os.homedir(),
          env: process.env,
        }),
    });
  },
});
