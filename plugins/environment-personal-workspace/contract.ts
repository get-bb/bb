import { defineService, method } from "@get-bb/plugin";
import { z } from "zod";

export const PersonalFolders = defineService(
  "environment-personal-workspace/folders",
  {
    create: method({
      input: z.object({ pathKey: z.string().min(1) }).strict(),
      output: z.object({ path: z.string().min(1) }).strict(),
    }),
    remove: method({
      input: z
        .object({
          pathKey: z.string().min(1),
          path: z.string().min(1).nullable(),
        })
        .strict(),
      output: z.object({ removed: z.boolean() }).strict(),
    }),
  },
  { on: "host" },
);
