import {
  HostProviders,
  type ProviderOptionsContext,
} from "@get-bb/plugin/providers";
import {
  MachineProviders,
  MachineBootstrap,
} from "@get-bb/plugin/machine-providers";
import { builtinMachineProviders } from "./builtin-machine-providers.js";
import { EnvironmentProviders } from "@get-bb/plugin/environment-providers";
import { builtinEnvironmentProviders } from "./builtin-environment-providers.js";
import { ServerProviders } from "@get-bb/plugin/server-providers";
import { providerClaims } from "./builtin-host-providers.js";
import { Http } from "@get-bb/plugin/http";
import { registerRoute, registerSocket } from "./builtin-http.js";
import { ModelContributions } from "@get-bb/plugin/ai-services";
import { registerModel } from "./builtin-ai.js";
import { Mentions, type MentionProvider } from "@get-bb/plugin/interactions";
import {
  AgentSessions,
  AgentSources,
  Agents,
  type AgentTool,
  type AgentToolSource,
} from "@get-bb/plugin/agents";
import { sessionSelectors } from "./service-agent-selection.js";
import { describeService } from "@get-bb/plugin";
import { PluginLifecycle } from "@get-bb/plugin/lifecycle";
import { Cli, type CliRegistration } from "@get-bb/plugin/cli";
import { Background, type BackgroundWork } from "@get-bb/plugin/background";
import {
  mentionService,
  agentService,
  bindBackground,
} from "@get-bb/plugin-sdk/internal/host-policy";
import type {
  BbPluginApi,
  PluginAgents,
  PluginBackground,
  PluginCli,
} from "@get-bb/plugin-sdk";
import { Storage, StorageKv } from "@get-bb/plugin/storage";
import type { stageSqlite } from "./service-sqlite.js";
import type { DbConnection } from "@bb/db";
import { jsonValueSchema } from "@bb/domain";
import type { PluginServiceContract } from "@bb/domain/plugin-service-contract";
import * as v from "valibot";
import { z } from "zod";
import { createPluginKv } from "./plugin-kv.js";
import { reservedServerRoots } from "./server-service-artifact.js";
import {
  readServiceEntry,
  type ServiceActivation,
  type ServiceCaller,
  type ServiceMethods,
  type ServiceSource,
} from "@bb/plugin-runtime";

export const storageKv: PluginServiceContract = describeService(StorageKv);

const sqlite = describeService(Storage);
function builtinStorage(
  db: DbConnection,
  open: ServiceMethods["sqlite"],
): ServiceSource {
  function storage(caller: ServiceCaller, write = false) {
    if ("userId" in caller) throw Error("Storage requires a plugin caller");
    if (write && !caller.committed)
      throw Error("Storage writes require a committed service");
    return createPluginKv(db, caller.pluginId, () =>
      caller.signal.throwIfAborted(),
    );
  }
  const key = z.string();
  return {
    ...readServiceEntry(
      {
        format: 1,
        provides: [storageKv, sqlite],
        inject: [],
        optional: [],
      },
      {
        runtime: "server",
        pluginId: "@bb/storage",
        coreNames: reservedServerRoots,
        allowedCore: new Set([storageKv.id, sqlite.id]),
      },
    ),
    apply(scope) {
      scope.provide(sqlite.id, { sqlite: open });
      scope.provide(storageKv.id, {
        get: (caller, id) => storage(caller).get(key.parse(id)),
        set: (caller, id, value) =>
          storage(caller, true).set(
            key.parse(id),
            jsonValueSchema.parse(value),
          ),
        delete: (caller, id) => storage(caller, true).delete(key.parse(id)),
        list: (caller, prefix) =>
          storage(caller).list(key.optional().parse(prefix)),
      });
    },
  };
}

export function takeReadSignal(
  caller: ServiceCaller,
  args: unknown[],
  arity: number,
) {
  const request = args.length === arity + 1 ? args.pop() : undefined;
  if (request !== undefined && !(request instanceof AbortSignal))
    throw Error("Expected an optional abort signal");
  const signal = request
    ? AbortSignal.any([caller.signal, request])
    : caller.signal;
  signal.throwIfAborted();
  return signal;
}

export function builtinRead<Api>(api: (caller: ServiceCaller) => Api) {
  return function read<A extends unknown[], R>(
    args: z.ZodType<A> & { def: { items: readonly unknown[] } },
    get: (client: Api, input: A, signal: AbortSignal) => Promise<R>,
    response: z.ZodType<R>,
  ) {
    return async (caller: ServiceCaller, ...values: unknown[]) => {
      const signal = takeReadSignal(caller, values, args.def.items.length);
      const query = args.parse(values);
      const data = await get(api(caller), query, signal);
      signal.throwIfAborted();
      return response.parse(data);
    };
  };
}

export function builtinSource(
  contract: PluginServiceContract,
  methods: ServiceMethods,
  activate?: (scope: ServiceActivation) => () => void,
): ServiceSource {
  return {
    ...readServiceEntry(
      { format: 1, provides: [contract], inject: [], optional: [] },
      {
        runtime: "server",
        pluginId: "@bb/" + contract.id,
        coreNames: reservedServerRoots,
        allowedCore: new Set([contract.id]),
      },
    ),
    apply(scope) {
      scope.provide(contract.id, methods);
      if (activate) scope.effect(() => activate(scope));
    },
  };
}

interface Registrars {
  machines: BbPluginApi["experimental_machines"];
  environments: BbPluginApi["experimental_environments"];
  providers: BbPluginApi["providers"];
  http: BbPluginApi["http"];
  models: BbPluginApi["experimental_aiServices"];
  ui: BbPluginApi["ui"];
  agents: PluginAgents;
  cli: PluginCli;
  background: PluginBackground;
  sqlite: ReturnType<typeof stageSqlite>;
}

export function builtinRegistrations(
  db: DbConnection,
  settings: (id: string) => ProviderOptionsContext["settings"],
  report: (pluginId: string, error: unknown) => void,
) {
  const machines = builtinMachineProviders((caller) => draft(caller).machines);
  const claims = providerClaims(settings, report);
  const hostProviders = builtinSource(describeService(HostProviders), {
    register(caller, ...args) {
      return claims.register(draft(caller).providers, caller, args, "host");
    },
  });
  const serverProviders = builtinSource(describeService(ServerProviders), {
    register(caller, ...args) {
      return claims.register(draft(caller).providers, caller, args, "server");
    },
  });
  const drafts = new Map<string, Registrars>();
  function draft(caller: ServiceCaller) {
    if ("userId" in caller || caller.committed)
      throw Error("Register contributions during activation");
    const api = drafts.get(caller.pluginId);
    if (!api) throw Error("No active registration");
    return api;
  }
  let lifecycle: ServiceActivation | undefined;
  const installation = builtinSource(
    describeService(PluginLifecycle),
    {},
    (scope) => {
      lifecycle = scope;
      return () => {
        if (lifecycle === scope) lifecycle = undefined;
      };
    },
  );
  function installHandlers(pluginId: string) {
    if (!lifecycle || lifecycle.signal.aborted) return [];
    return lifecycle
      .listeners(PluginLifecycle.id, "install", "event")
      .filter((listener) => listener.pluginId === pluginId)
      .map((listener) => async () => {
        if (listener.detached()) return;
        try {
          await listener({ pluginId });
        } catch (error) {
          if (!listener.detached()) throw error;
        }
      });
  }
  const cli = builtinSource(describeService(Cli), {
    register(caller, ...args) {
      const { cli } = draft(caller);
      if (args.length !== 1) throw Error("Expected one CLI registration");
      cli.register(args[0] as CliRegistration);
    },
  });
  const http = builtinSource(describeService(Http), {
    route(caller, ...args) {
      registerRoute(draft(caller).http, caller.signal, args);
    },
    websocket(caller, ...args) {
      registerSocket(draft(caller).http, caller.signal, args);
    },
  });
  const models = builtinSource(describeService(ModelContributions), {
    register(caller, ...args) {
      return registerModel(draft(caller).models, caller.signal, args);
    },
  });
  const mentions = builtinSource(describeService(Mentions), {
    register(caller, ...args) {
      const { ui } = draft(caller);
      if (args.length !== 1) throw Error("Expected one mention provider");
      mentionService(ui, caller.signal).register(args[0] as MentionProvider);
    },
  });
  const agents = sessionSelectors(
    builtinSource(describeService(Agents), {
      tool(caller, ...args) {
        const { agents } = draft(caller);
        if (args.length !== 1) throw Error("Expected one tool declaration");
        agentService(agents, caller.signal, true).tool(
          args[0] as AgentTool<unknown>,
        );
      },
    }),
    (service) => builtinSource(describeService(service), {}),
  );
  const toolSources = builtinSource(describeService(AgentSources), {
    register(caller, ...args) {
      const { agents } = draft(caller);
      const source = args[0] as AgentToolSource;
      if (
        args.length !== 1 ||
        typeof source?.list !== "function" ||
        typeof source.execute !== "function"
      )
        throw Error("Expected a tool source");
      agentService(agents, caller.signal, true).toolSource({
        presentation: source.presentation,
        list(context) {
          return source.list(
            v.parse(AgentSessions.members.configure.input, context),
          );
        },
        execute(name, input, call) {
          return source.execute(name, input, call);
        },
      });
    },
  });
  function jobs(caller: ServiceCaller) {
    const { background } = draft(caller);
    return bindBackground(background, caller.signal, () => !caller.committed);
  }
  const background = builtinSource(describeService(Background), {
    service(caller, ...args) {
      const [name, work] = args;
      if (args.length !== 2 || typeof name !== "string")
        throw Error("Expected service name and callback");
      jobs(caller).service(name, work as BackgroundWork);
    },
    schedule(caller, ...args) {
      const [name, cron, work] = args;
      if (
        args.length !== 3 ||
        typeof name !== "string" ||
        typeof cron !== "string"
      )
        throw Error("Expected schedule name, cron and callback");
      jobs(caller).schedule(name, cron, work as BackgroundWork);
    },
  });
  return {
    storage: builtinStorage(db, (caller, ...args) =>
      draft(caller).sqlite.open(caller, args),
    ),
    sources: [
      cli,
      background,
      ...agents.sources,
      builtinSource(
        describeService(EnvironmentProviders),
        builtinEnvironmentProviders((caller) => draft(caller).environments),
      ),
      builtinSource(describeService(MachineProviders), machines.registration),
      builtinSource(describeService(MachineBootstrap), machines.bootstrap),
      hostProviders,
      serverProviders,
      toolSources,
      mentions,
      models,
      http,
      installation,
    ],
    installHandlers,
    selectors: agents.selectors,
    instructions: agents.instructions,
    servers: agents.servers,
    async stage(
      id: string,
      registrars: Registrars,
      apply: () => Promise<void>,
    ) {
      if (drafts.has(id))
        throw Error("Already preparing registrations for " + id);
      drafts.set(id, registrars);
      try {
        await apply();
      } finally {
        drafts.delete(id);
      }
    },
  };
}
