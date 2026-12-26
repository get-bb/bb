import type { Client, Provided } from "@get-bb/plugin";
import type { Plugins } from "@get-bb/plugin/experimental";
import * as v from "valibot";
import {
  retryAvailabilitySchema,
  type ProviderRetry,
  type RetryAvailability,
} from "../contract.js";

export type AvailabilitySource = (request: {
  threadId: string;
  requestId: string;
}) => Promise<RetryAvailability>;

const V1_METHOD = "provider-retry.v1.availability";
const outputSchema = {
  parse: (value: unknown) => v.parse(retryAvailabilitySchema, value),
};

export async function availabilitySources(
  hooks: Pick<Provided<typeof ProviderRetry>, "listeners">,
  plugins: Client<typeof Plugins>,
): Promise<AvailabilitySource[]> {
  const listeners = hooks.listeners("availability");
  const answered = new Set(listeners.map(({ plugin }) => plugin));
  const published = await plugins.experimental_discoverRpc({
    method: V1_METHOD,
  });
  return [
    ...listeners,
    ...published
      .filter(({ pluginId }) => !answered.has(pluginId))
      .map(
        ({ pluginId }): AvailabilitySource =>
          (request) =>
            plugins.callRpc({
              pluginId,
              method: V1_METHOD,
              input: request,
              outputSchema,
              signal: AbortSignal.timeout(5_000),
            }),
      ),
  ];
}

export async function readAvailability(
  sources: readonly AvailabilitySource[],
  request: { threadId: string; requestId: string },
  warn: (message: string) => void,
): Promise<RetryAvailability> {
  let answer: RetryAvailability = { kind: "not-routed" };
  for (const source of sources) {
    try {
      const result = await source(request);
      if (result.kind !== "not-routed") return result;
    } catch (error) {
      warn(
        `Retry availability failed for ${request.threadId}: ${String(error)}`,
      );
      answer = { kind: "unavailable", reason: "source-unavailable" };
    }
  }
  return answer;
}
