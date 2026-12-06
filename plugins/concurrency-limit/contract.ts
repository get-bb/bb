import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const hostMemorySchema = z
  .object({
    totalBytes: z.number().int().positive(),
    availableBytes: z.number().int().nonnegative(),
  })
  .strict();

export const concurrencyLimitHostContract = defineRpcContract({
  getCapacity: {
    input: z.null(),
    output: z
      .object({
        availableParallelism: z.number().int().positive(),
      })
      .strict(),
  },
  getMemory: {
    input: z.null(),
    output: hostMemorySchema.nullable(),
    experimental_retryable: true,
  },
});
