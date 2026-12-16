import type { ServiceActivation, ServiceSource } from "@bb/plugin-runtime";
import { Agents } from "@get-bb/plugin/agents";
import * as v from "valibot";

type Selector = (context: unknown, signal: AbortSignal) => Promise<unknown>;
const { input, output } = Agents.members.configure;
export function sessionSelectors(source: ServiceSource) {
  let owner: ServiceActivation | undefined;
  function selectors() {
    const result = new Map<string, Selector>();
    if (!owner || owner.signal.aborted) return result;
    for (const listener of owner.listeners(Agents.id, "configure", "hook")) {
      const duplicate = result.has(listener.pluginId);
      result.set(listener.pluginId, async (context, signal) => {
        if (duplicate) throw Error("Expected one agent configuration listener");
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
        deadline.throwIfAborted();
        let abort: (() => void) | undefined;
        const cancelled = new Promise<never>((_, reject) => {
          abort = () => reject(deadline.reason);
          deadline.addEventListener("abort", abort, { once: true });
        });
        try {
          const answer = await Promise.race([
            listener(v.parse(input, context)),
            cancelled,
          ]);
          deadline.throwIfAborted();
          return v.parse(output, answer);
        } finally {
          if (abort) deadline.removeEventListener("abort", abort);
        }
      });
    }
    return result;
  }
  return {
    selectors,
    source: {
      ...source,
      async apply(scope: ServiceActivation) {
        await source.apply(scope);
        scope.effect(() => {
          owner = scope;
          return () => {
            if (owner === scope) owner = undefined;
          };
        });
      },
    },
  };
}
