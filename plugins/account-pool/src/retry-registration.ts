import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  retryAvailabilityContract,
  retryAvailabilityMethod,
} from "./retry-contract.js";
import { routedAvailability, type RoutingHub } from "./retry-routing.js";

const failedRequestSchema = z.object({
  requestId: z.string(),
  execution: z.object({ model: z.string() }),
});

export function registerRetryRouting(bb: BbPluginApi, hub: RoutingHub) {
  const retryAvailability = routedAvailability(
    bb.storage.kv,
    async (threadId, { requestId }) => {
      const events = await bb.sdk.threads.events.list({
        threadId,
        types: ["client/turn/requested"],
        order: "desc",
        limit: "1",
      });
      const request = failedRequestSchema.safeParse(events[0]?.data);
      return request.success && request.data.requestId === requestId
        ? request.data.execution.model
        : null;
    },
    hub,
  );
  bb.rpc.register(
    retryAvailabilityContract,
    { [retryAvailabilityMethod]: retryAvailability },
    {
      experimental_discoverable: true,
      experimental_description:
        "Account Pooler retry availability for routed failed turns.",
    },
  );
}
