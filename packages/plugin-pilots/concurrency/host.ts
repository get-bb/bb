import { availableParallelism } from "node:os";
import { definePlugin } from "@get-bb/plugin/host";
import { Capacity, hostServices } from "./api.js";

export default definePlugin({
  ...hostServices,
  apply(ctx) {
    ctx.provide(Capacity, {
      getCapacity() {
        return { availableParallelism: availableParallelism() };
      },
    });
  },
});
