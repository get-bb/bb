import { definePlugin } from "@get-bb/plugin/server";
import type { ServiceClient } from "@get-bb/plugin";
import { RetryDecisions } from "@bb/plugin-pilots/retry-api";
import { providerRetry } from "../../../plugins/provider-retry/server.js";

export function createProvider() {
  let read: ServiceClient<typeof RetryDecisions>["get"] | undefined;
  const preview = providerRetry((get) => {
    read = get;
  });
  const service = definePlugin({
    provides: [RetryDecisions],
    apply(ctx) {
      const get = read;
      if (!get) throw Error("Retry diagnostics have not started");
      ctx.provide(RetryDecisions, { get });
    },
  });
  return { preview, service };
}
