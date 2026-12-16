import type { ServiceMethods } from "@bb/plugin-runtime";
import { normalizePluginThreadRowStatus } from "@get-bb/plugin-sdk/internal/composer-customization-validation";
import {
  clearPluginThreadRowStatusesByOwner,
  setPluginThreadRowStatus,
} from "./plugin-thread-row-status";

export function builtinDecorations(): ServiceMethods {
  const owners = new WeakMap<AbortSignal, symbol>();
  return {
    set(caller, ...args) {
      if ("userId" in caller || !caller.committed)
        throw Error("Expected an active contributor");
      const { signal, pluginId } = caller;
      const [id, value] = args;
      if (
        args.length !== 2 ||
        typeof id !== "string" ||
        !id.trim() ||
        id !== id.trim()
      )
        throw Error("Expected a thread ID and a badge");
      const status = normalizePluginThreadRowStatus(value, (reason) => {
        throw Error(reason);
      });
      if (status === undefined) throw Error("Expected a row badge or null");
      signal.throwIfAborted();
      let owner = owners.get(signal);
      if (!owner) {
        const key = Symbol(pluginId);
        owners.set(signal, key);
        signal.addEventListener(
          "abort",
          () => clearPluginThreadRowStatusesByOwner(key),
          { once: true },
        );
        owner = key;
      }
      setPluginThreadRowStatus(id, pluginId, status, owner);
    },
  };
}
