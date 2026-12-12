import type { Providers } from "../providers.js";
import { resourceId, scopedRequest, type ResolveSdk } from "./resources.js";
export function providerService(
  resolve: ResolveSdk,
  signal: AbortSignal,
): Providers {
  const read = scopedRequest(signal);
  function sdk() {
    signal.throwIfAborted();
    return resolve();
  }
  return {
    async catalog() {
      return sdk().providers.catalog();
    },
    async list(options) {
      return sdk().providers.list(read(options));
    },
    async models(options) {
      return sdk().providers.models(read(options));
    },
    async states(options) {
      return sdk().system.providerStates(read(options));
    },
    async usage(options) {
      return sdk().system.usageLimits(read(options));
    },
    byId(id) {
      const providerId = resourceId(id);
      return {
        id,
        async models(options) {
          return sdk().providers.models({ ...read(options), providerId });
        },
        async state(options) {
          const { providers } = await sdk().system.providerStates({
            ...read(options),
            providerId,
          });
          return providers.find((row) => row.providerId === providerId) ?? null;
        },
        async usage(options) {
          return sdk().system.usageLimits({ ...read(options), providerId });
        },
        async setEnabled(enabled) {
          return sdk().providers.setEnabled({ providerId, enabled });
        },
      };
    },
  };
}
