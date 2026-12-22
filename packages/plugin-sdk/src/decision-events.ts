import type {
  MessageDispatchHookContext,
  PluginHookHandler,
  PluginHookName,
} from "@get-bb/plugin-sdk";

import type {
  PluginAgents,
  PluginProviders,
  BbPluginApi,
} from "@get-bb/plugin-sdk";
import type { AgentSession, AgentConfiguration } from "./agents.js";
type ProviderEnv = Parameters<PluginProviders["experimental_contributeEnv"]>[1];
type ProviderHealth = Parameters<
  PluginProviders["experimental_contributeEnvHealth"]
>[1];
export interface Contributions {
  agentConfigurationProvider: Parameters<PluginAgents["configure"]>[0] | null;
  instructionProvider:
    | Parameters<PluginAgents["contributeInstructions"]>[0]
    | null;
  workspaceSourcesProvider:
    | Parameters<PluginAgents["experimental_contributeWorkspaceSources"]>[0]
    | null;
  mcpServersProvider:
    | Parameters<PluginAgents["experimental_contributeMcpServers"]>[0]
    | null;
  providerEnvResolvers: Map<string, ProviderEnv>;
  providerEnvHealthResolvers: Map<string, ProviderHealth>;
}

type Dispatch = Omit<MessageDispatchHookContext, "experimental_submission"> & {
  submission: MessageDispatchHookContext["experimental_submission"];
};

export interface DecisionEvents {
  "agent/configure": (session: AgentSession) => AgentConfiguration;
  "agent/instructions": NonNullable<Contributions["instructionProvider"]>;
  "agent/workspaceSources": NonNullable<
    Contributions["workspaceSourcesProvider"]
  >;
  "agent/mcpServers": NonNullable<Contributions["mcpServersProvider"]>;
  "provider/environment": ProviderEnv;
  "provider/environmentHealth": ProviderHealth;
  "message/beforeDispatch": (
    context: Dispatch,
  ) => ReturnType<PluginHookHandler<"message.dispatch">>;
  "thread/beforePurge": PluginHookHandler<"thread.delete_finalize">;
}
export type DecisionGrant = `@bb/${keyof DecisionEvents}`;
export const decisionEvents = {
  "agent/configure": "agentConfigurationProvider",
  "agent/instructions": "instructionProvider",
  "agent/workspaceSources": "workspaceSourcesProvider",
  "agent/mcpServers": "mcpServersProvider",
  "provider/environment": "providerEnvResolvers",
  "provider/environmentHealth": "providerEnvHealthResolvers",
  "message/beforeDispatch": "message.dispatch",
  "thread/beforePurge": "thread.delete_finalize",
} as const satisfies Record<
  keyof DecisionEvents,
  PluginHookName | keyof Contributions
>;

export interface DecisionOwner {
  contributions: Contributions;
  records: { [K in PluginHookName]: PluginHookHandler<K> | null };
  registering(): boolean;
  current(): boolean;
  api: import("@get-bb/plugin-sdk").PluginHooks;
}

export function isDecision(name: string): name is keyof DecisionEvents {
  return Object.hasOwn(decisionEvents, name);
}

export function listenDecision(
  owner: DecisionOwner,
  signal: AbortSignal,
  lifetime: AbortSignal,
  name: keyof DecisionEvents,
  handler: (...args: unknown[]) => unknown,
  bb: BbPluginApi,
  options?: { signal?: AbortSignal },
) {
  if (!owner.registering()) throw Error("Decision registration closed");
  function check() {
    signal.throwIfAborted();
    if (!owner.current()) throw Error("Decision owner is not active");
  }
  let attached = true;
  const records = owner.contributions;
  function detach(remove: () => void) {
    function stop() {
      if (!attached) return;
      attached = false;
      remove();
      lifetime.removeEventListener("abort", stop);
    }
    lifetime.addEventListener("abort", stop, { once: true });
    return stop;
  }
  function ask<T>(fn: () => T) {
    check();
    if (!attached) throw Error("Detached decision listener");
    return fn();
  }
  if (name === "agent/configure") {
    const select = handler as DecisionEvents[typeof name];
    bb.agents.configure((session) =>
      ask(() => {
        const { tools = [], skills = [], instructions } = select(session);
        return { tools, skills, instructions };
      }),
    );
    return detach(() => {
      records.agentConfigurationProvider = null;
    });
  }
  if (name === "agent/instructions") {
    const select = handler as DecisionEvents[typeof name];
    bb.agents.contributeInstructions((session) => ask(() => select(session)));
    return detach(() => {
      records.instructionProvider = null;
    });
  }
  if (name === "agent/workspaceSources") {
    const select = handler as DecisionEvents[typeof name];
    bb.agents.experimental_contributeWorkspaceSources((context) =>
      decide(() => select(context)),
    );
    return detach(() => {
      records.workspaceSourcesProvider = null;
    });
  }
  if (name === "agent/mcpServers") {
    const select = handler as DecisionEvents[typeof name];
    bb.agents.experimental_contributeMcpServers((session) =>
      ask(() => select(session)),
    );
    return detach(() => {
      records.mcpServersProvider = null;
    });
  }
  if (
    name === "provider/environment" ||
    name === "provider/environmentHealth"
  ) {
    if (
      !options ||
      !("providerId" in options) ||
      typeof options.providerId !== "string"
    )
      throw TypeError("Expected providerId for " + name);
    const { providerId } = options;
    if (name === "provider/environment") {
      const resolve = handler as ProviderEnv;
      bb.providers.experimental_contributeEnv(providerId, (ctx) =>
        ask(() => resolve(ctx)),
      );
    } else {
      const resolve = handler as ProviderHealth;
      bb.providers.experimental_contributeEnvHealth(providerId, (ctx) =>
        ask(() => resolve(ctx)),
      );
    }
    return detach(() => records[decisionEvents[name]].delete(providerId));
  }
  const hook = decisionEvents[name];
  function decide<T extends object | null>(run: () => T | Promise<T>) {
    const answer = ask(run);
    if (answer && typeof answer === "object" && "then" in answer)
      return Promise.resolve(answer).then((value) => {
        check();
        return value;
      });
    return answer;
  }
  if (name === "message/beforeDispatch") {
    const notify = handler as DecisionEvents[typeof name];
    owner.api.on(
      decisionEvents[name],
      ({ experimental_submission: submission, ...context }) =>
        decide(() => notify({ ...context, submission })),
    );
  } else {
    const notify = handler as DecisionEvents[typeof name];
    owner.api.on(decisionEvents[name], (context) =>
      decide(() => notify(context)),
    );
  }
  return detach(() => {
    owner.records[hook] = null;
  });
}
