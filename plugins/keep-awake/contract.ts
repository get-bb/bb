import { defineRpcContract } from "@get-bb/plugin-sdk";
import * as v from "valibot";

export const keepAwakeHostContract = defineRpcContract({
  setEnabled: {
    input: v.strictObject({ enabled: v.boolean() }),
    output: v.strictObject({ enabled: v.boolean(), supported: v.boolean() }),
  },
});
