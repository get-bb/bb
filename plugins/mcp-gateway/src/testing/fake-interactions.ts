import type { Client, Interactions } from "@get-bb/plugin";
import type {
  InteractionRequest,
  InteractionResult,
} from "@get-bb/plugin/server";

export function fakeInteractions(
  ask: (
    request: InteractionRequest,
    options: { signal?: AbortSignal },
  ) => Promise<InteractionResult>,
): Client<typeof Interactions> {
  return {
    async request(contract, payload, { signal, ...options }) {
      const request = { ...options, rendererId: contract.id, payload };
      return ask(
        request as never,
        signal === undefined ? {} : { signal },
      ) as never;
    },
  };
}
