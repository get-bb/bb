import type { System } from "../system.js";
import { scopedRequest, type ResolveSdk } from "./resources.js";
export function systemService(
  resolve: ResolveSdk,
  signal: AbortSignal,
): System {
  const read = scopedRequest(signal);
  function api() {
    signal.throwIfAborted();
    return resolve().system;
  }
  return {
    async config(options) {
      return api().config(read(options));
    },
    async version(options) {
      return api().version(read(options));
    },
    async attention(options) {
      return api().attention(read(options));
    },
  };
}

export function preferenceService(
  resolve: ResolveSdk,
  signal: AbortSignal,
): import("../preferences.js").Preferences {
  const read = scopedRequest(signal);
  function api() {
    signal.throwIfAborted();
    return resolve().system.uiPreferences;
  }
  return {
    async list(options) {
      return api().list(read(options));
    },
    async set(input) {
      return api().set(input);
    },
    async reset(input) {
      return api().reset(input);
    },
  };
}
