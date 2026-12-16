import { definePlugin } from "@get-bb/plugin/server";
import { RetryDecisions } from "@bb/plugin-pilots/retry-api";

export default definePlugin({
  provides: [RetryDecisions],
  apply(ctx) {
    ctx.provide(RetryDecisions, {
      async get() {
        const refused: unknown = Reflect.get(
          globalThis,
          "__bbTestWorkflowRefusal",
        );
        if (typeof refused === "function") refused();
        throw Error("Decision reader unavailable");
      },
    });
  },
});
