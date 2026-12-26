import { defineService, method } from "@get-bb/plugin";
import {
  experimental_nativeRootsResolveInputSchema,
  experimental_nativeRootsResolveOutputSchema,
} from "@get-bb/plugin-sdk/host";
import { experimental_acpAgentProbeSchema } from "@get-bb/plugin-sdk/provider-bridge/acp";
import { z } from "zod";

export const AcpMachine = defineService(
  "provider-acp/machine",
  {
    probeAgent: method({
      input: z
        .object({
          command: z.string().min(1),
          args: z.array(z.string()),
          env: z.record(z.string(), z.string()),
        })
        .strict(),
      output: experimental_acpAgentProbeSchema,
    }),
    resolveNativeRoots: method({
      input: experimental_nativeRootsResolveInputSchema,
      output: experimental_nativeRootsResolveOutputSchema,
      alias: "resolveNativeRoots",
    }),
  },
  { on: "host" },
);
