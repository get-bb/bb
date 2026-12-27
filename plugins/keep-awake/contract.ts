import { defineService, method } from "@get-bb/plugin";
import * as v from "valibot";

export const Machine = defineService(
  "keep-awake/machine",
  {
    setEnabled: method({
      input: v.strictObject({ enabled: v.boolean() }),
      output: v.strictObject({ enabled: v.boolean(), supported: v.boolean() }),
    }),
  },
  { on: "host" },
);
