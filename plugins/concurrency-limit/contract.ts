import { z } from "zod";

export const concurrencyLimitHostContract = {
  getCapacity: {
    input: z.null(),
    output: z
      .object({
        availableParallelism: z.number().int().positive(),
      })
      .strict(),
  },
};
