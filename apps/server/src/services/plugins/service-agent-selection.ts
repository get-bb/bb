import type { ServiceActivation, ServiceSource } from "@bb/plugin-runtime";
import {
  Agents,
  AgentInstructions,
  AgentServers,
  AgentSessions,
} from "@get-bb/plugin/agents";
import type { Service } from "@get-bb/plugin";
import * as v from "valibot";
type Selector<T> = (context: unknown, signal: AbortSignal) => Promise<T>;
type Hook<T> = {
  kind: "hook";
  input: v.GenericSchema;
  output: v.GenericSchema<unknown, T>;
};
function decisions<T, const K extends string>(
  source: ServiceSource,
  service: Service<string, Record<K, Hook<T>>>,
  key: K,
) {
  let owner: ServiceActivation | undefined;
  const { input, output } = service.members[key];
  function selectors(result = new Map<string, Selector<T>>()) {
    if (!owner || owner.signal.aborted) return result;
    for (const listener of owner.listeners(service.id, key, "hook")) {
      const duplicate = result.has(listener.pluginId);
      result.set(listener.pluginId, async (context, signal) => {
        if (duplicate)
          throw Error("Expected one agent contribution per decision");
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
export function sessionSelectors(
  source: ServiceSource,
  offer: (service: Service) => ServiceSource,
) {
  const base = decisions(source, Agents, "configure");
  const full = decisions(offer(AgentSessions), AgentSessions, "configure");
  const instructions = decisions(
    offer(AgentInstructions),
    AgentInstructions,
    "section",
  );
  const servers = decisions(offer(AgentServers), AgentServers, "servers");
  return {
    sources: [base.source, full.source, instructions.source, servers.source],
    selectors: () => full.selectors(base.selectors()),
    instructions: () => instructions.selectors(),
    servers: () => servers.selectors(),
  };
}
