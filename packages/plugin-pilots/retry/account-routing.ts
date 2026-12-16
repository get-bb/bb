import { definePlugin } from "@get-bb/plugin/server";
import { Threads } from "@get-bb/plugin/threads";
import { StorageKv } from "@get-bb/plugin/storage";
import { RetryRouting } from "@bb/plugin-pilots/retry-routing";
import {
  routedAvailability,
  type RoutingHub,
} from "../../../plugins/account-pool/src/retry-routing.js";

export function accountRouting(hub: RoutingHub) {
  return definePlugin({
    inject: [Threads, StorageKv],
    optional: [RetryRouting],
    apply(ctx) {
      ctx.inject([RetryRouting], (routing) => {
        routing.on(
          "provider-retry/routing/availability",
          routedAvailability(
            ctx.storageKv,
            ctx.threads.latestRequestModel,
            hub,
            routing.signal,
          ),
        );
      });
    },
  });
}
