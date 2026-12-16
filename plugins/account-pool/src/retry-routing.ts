import { z } from "zod";
import type { ModelFamily, PoolProvider } from "./contracts.js";
import { modelFamily } from "./quota.js";
import type { RetryAvailability } from "./retry-contract.js";

export const routedProviderSchema = z.enum(["claude", "codex"]);
export interface RoutingHub {
  retryAvailability(
    provider: PoolProvider,
    family: ModelFamily,
  ): Promise<RetryAvailability>;
}
type FailedTurn = { threadId: string; requestId: string };
export function routedAvailability(
  kv: { get(key: string): Promise<unknown> },
  latestModel: (
    threadId: string,
    input: { requestId: string },
  ) => Promise<string | null>,
  hub: RoutingHub,
  signal?: AbortSignal,
) {
  return async ({
    threadId,
    requestId,
  }: FailedTurn): Promise<RetryAvailability> => {
    signal?.throwIfAborted();
    const provider = routedProviderSchema.safeParse(
      await kv.get("retry-route:" + threadId),
    );
    signal?.throwIfAborted();
    if (!provider.success) return { kind: "not-routed" };
    const model = await latestModel(threadId, { requestId });
    signal?.throwIfAborted();
    if (model === null)
      return { kind: "unavailable", reason: "source-unavailable" };
    return hub.retryAvailability(provider.data, modelFamily(model));
  };
}
