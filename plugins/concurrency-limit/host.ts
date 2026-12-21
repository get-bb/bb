import { availableParallelism } from "node:os";
import { definePlugin } from "@get-bb/plugin-sdk/next";
import { concurrencyLimitHostContract } from "./contract.js";

export default definePlugin({
  runtime: "host",
  contract: concurrencyLimitHostContract,
  apply: () => ({
    getCapacity() {
      return { availableParallelism: availableParallelism() };
    },
  }),
});
