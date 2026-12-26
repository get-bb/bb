import { defineService, method } from "@get-bb/plugin";
import { z } from "zod";

export const Machine = defineService(
  "concurrency-limit/machine",
  {
    capacity: method({
      output: z
        .object({ availableParallelism: z.number().int().positive() })
        .strict(),
    }),
  },
  { on: "host" },
);
