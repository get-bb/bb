import { defineService, method } from "@get-bb/plugin";
import { z } from "zod";
import { secretNameSchema } from "./secret-request.js";

export const Secrets = defineService("secrets", {
  request: method({
    input: z.strictObject({
      threadId: z.string().min(1),
      names: z.array(secretNameSchema).min(1),
      host: z.string().min(1).optional(),
      writeEnv: z.string().min(1),
      cwd: z.string().min(1).optional(),
      purpose: z.string().optional(),
      describe: z.record(secretNameSchema, z.string().min(1)).optional(),
    }),
    output: z.strictObject({
      path: z.string(),
      names: z.array(z.string()),
      added: z.number().int().nonnegative(),
      updated: z.number().int().nonnegative(),
      unchanged: z.number().int().nonnegative(),
    }),
    alias: "request",
  }),
});
