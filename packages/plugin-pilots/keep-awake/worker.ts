import { definePlugin } from "@get-bb/plugin/host";
import {
  createAwakeController,
  type KeepAwakeHostDependencies,
} from "../../../plugins/keep-awake/controller.js";
import { Awake, hostServices } from "./api.js";

export function awakeWorker(deps: KeepAwakeHostDependencies) {
  return definePlugin({
    ...hostServices,
    apply(ctx) {
      const controller = createAwakeController(ctx.signal, deps);
      ctx.effect(() => controller.dispose);
      ctx.provide(Awake, {
        inspect: controller.inspect,
        setEnabled(input) {
          if (this.pluginId !== ctx.pluginId)
            throw Error("Only the Keep Awake server may control this worker");
          return controller.setEnabled(input, this);
        },
      });
    },
  });
}
