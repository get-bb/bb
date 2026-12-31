import { defineService, method } from "@get-bb/plugin";
import { z } from "zod";

export const Mcp = defineService("bb--mcp", {
  connection: method({
    id: z.url(),
    output: z.object({
      remoteUrl: z.string().nullable(),
      authorized: z.boolean(),
    }),
  }),
});
