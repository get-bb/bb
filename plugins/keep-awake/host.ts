import { power } from "./power.js";
import {
  definePlugin,
  type HostContext,
  type HostHandlers,
} from "@get-bb/plugin-sdk/next";
import { keepAwakeHostContract } from "./contract.js";
import {
  createAwakeController,
  type KeepAwakeHostDependencies,
} from "./controller.js";

export function keepAwakeHost(
  ctx: Pick<HostContext, "effect" | "signal">,
  deps: KeepAwakeHostDependencies,
): HostHandlers<typeof keepAwakeHostContract> {
  const controller = createAwakeController(ctx.signal, deps);
  ctx.effect(() => controller.dispose);
  return { setEnabled: controller.setEnabled };
}

export default definePlugin({
  runtime: "host",
  contract: keepAwakeHostContract,
  apply: (ctx) => keepAwakeHost(ctx, power),
});
