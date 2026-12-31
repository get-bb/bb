import { defineService, method } from "@get-bb/plugin";
import {
  nativeRootsResolveInputSchema,
  nativeRootsResolveOutputSchema,
} from "@get-bb/plugin/host";
import { acpAgentProbeSchema } from "@get-bb/plugin/provider-bridge/acp";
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
      output: acpAgentProbeSchema,
    }),
    resolveNativeRoots: method({
      input: nativeRootsResolveInputSchema,
      output: nativeRootsResolveOutputSchema,
      alias: "resolveNativeRoots",
    }),
  },
  { on: "host" },
);
