import { availableParallelism } from "node:os";
import { definePlugin } from "@get-bb/plugin/host";
import { Machine } from "./contract.js";

export default definePlugin({
  provides: [Machine],
  apply(ctx) {
    ctx.provide(Machine, {
      capacity: () => ({ availableParallelism: availableParallelism() }),
    });
  },
});
