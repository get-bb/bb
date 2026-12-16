import { homedir } from "node:os";
import { definePlugin } from "@get-bb/plugin/host";
import { PiNativeRoots, resolvePiNativeRoots } from "./native-roots.js";

export { experimental_providerBridge } from "./bridge/bridge.js";

export default definePlugin({
  provides: [PiNativeRoots],
  apply(ctx) {
    ctx.provide(PiNativeRoots, {
      resolveNativeRoots: () =>
        resolvePiNativeRoots({ homeDir: homedir(), env: process.env }),
    });
  },
});
