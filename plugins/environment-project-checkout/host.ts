import { definePlugin } from "@get-bb/plugin/host";
import { createHostProgress } from "bb-environment-provider-host/progress";
import { ProjectCheckout } from "./contract.js";
import { attachCheckout, inspectCheckout } from "./host/checkout.js";

export function createCheckoutHostEntry() {
  return definePlugin({
    provides: [ProjectCheckout],
    apply(ctx) {
      const provided = ctx.provide(ProjectCheckout, {
        async attach(input, { signal }) {
          try {
            const attached = await attachCheckout({
              path: input.path,
              branch: input.branch,
              onProgress: createHostProgress({
                operationId: input.operationId,
                emit: (payload) => provided.emit("progress", payload),
              }),
              signal,
            });
            return { status: "attached", ...attached } as const;
          } catch (error) {
            if (signal.aborted) throw error;
            return {
              status: "failed",
              message: error instanceof Error ? error.message : String(error),
            } as const;
          }
        },
        async inspectCheckout(input) {
          return await inspectCheckout({ path: input.path });
        },
      });
    },
  });
}

export default createCheckoutHostEntry();
