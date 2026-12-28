// Connects a @get-bb/plugin server entry to one plugin's API handle. The bb
// server and the test host both use this file.
import type {
  BbPluginApi,
  ExperimentalPluginRpcHandlerContext,
} from "@get-bb/plugin-sdk";
import { createContextRuntime, type Products } from "./context-runtime.js";
import {
  envelope,
  eventChannelName,
  rpcContract,
  serviceOwner,
  wireMethod,
  type GraphService,
} from "./graph-contract.js";
import { createWatch } from "./stream-owner.js";
import type {
  Consumer,
  GraphEntry,
  GraphProvider,
  GraphPublication,
  ServerEnv,
} from "./graph-runtime.js";

export { testGraph } from "../injection.js";
export { bindBackground } from "../background.js";
export { serverMoveService } from "./server-move.js";
export { moreOfSystem } from "./system.js";
export {
  accessCalls,
  pluginCalls,
  skillCalls,
  themeCalls,
  threadSectionCalls,
} from "./more-services.js";
/** What the test host shares with `startPlugin`. */
export interface TestGraph {
  products(signal: AbortSignal, live: () => boolean): Products;
  readonly hooks: ServerParts["hooks"];
}

/** Core events and hooks, by service and member, with the name core uses for each. */
export type CoreEvents = Readonly<
  Record<string, string | { readonly decision: string }>
>;
type HostClient = ReturnType<BbPluginApi["hosts"]["experimental_client"]>;
type RpcHandlers = Readonly<
  Record<
    string,
    (
      input: unknown,
      context: ExperimentalPluginRpcHandlerContext,
    ) => Promise<unknown>
  >
>;
type RpcRegistration = NonNullable<
  Parameters<BbPluginApi["rpc"]["register"]>[2]
>;

export interface ServerParts extends Pick<
  ServerEnv,
  | "order"
  | "settings"
  | "saveSettings"
  | "onSettingsChange"
  | "invoke"
  | "observe"
  | "whenLive"
  | "onStop"
> {
  readonly api: BbPluginApi;
  readonly signal: AbortSignal;
  readonly products: Products;
  readonly hooks: Omit<
    Parameters<typeof createContextRuntime>[4],
    "registering" | "current"
  >;
  readonly coreEvents: CoreEvents;
  registering(): boolean;
  live(): boolean;
  /** The active provider of a service that runs on the server. */
  provider(service: GraphService): GraphProvider;
  /** The API handle of the plugin that owns a machine service. */
  machineOwner(pluginId: string): BbPluginApi | undefined;
  registerRpc(
    contract: GraphPublication["contract"],
    handlers: RpcHandlers,
    options?: RpcRegistration,
  ): void;
  provided(provider: GraphProvider, publication: GraphPublication): void;
}

function nativeGrants(services: ReadonlySet<string>, coreEvents: CoreEvents) {
  const grants: Record<string, string> = {};
  for (const [event, target] of Object.entries(coreEvents)) {
    const service = serviceOwner(event);
    if (!services.has(service)) continue;
    if (typeof target === "string") grants[service] = "@bb/" + service;
    else grants[target.decision] = "@bb/" + target.decision;
  }
  return grants;
}

export function createServerEnv(
  entry: GraphEntry,
  parts: ServerParts,
): ServerEnv {
  const { api, signal, live } = parts;
  const native = createContextRuntime(
    api,
    signal,
    parts.products,
    nativeGrants(
      new Set([...entry.inject, ...entry.optional].map(({ id }) => id)),
      parts.coreEvents,
    ),
    { ...parts.hooks, registering: parts.registering, current: live },
  );
  return {
    plugin: api.pluginId,
    order: parts.order,
    signal,
    log: api.log,
    settings: parts.settings,
    saveSettings: parts.saveSettings,
    onSettingsChange: parts.onSettingsChange,
    live,
    invoke: parts.invoke,
    observe: parts.observe,
    whenLive: parts.whenLive,
    onStop: parts.onStop,
    invalidate: (tags) => api.rpc.experimental_invalidate(tags),
    publish: (channel, payload) => api.realtime.publish(channel, payload),
    resolve: (service) =>
      service.on === "host"
        ? machineProvider(service, () => {
            const id = serviceOwner(service.id);
            const owner = parts.machineOwner(id);
            if (!owner)
              throw new Error(
                `"${service.id}" is not running: the "${id}" plugin provides it, and that plugin is not running. The ID of a machine service starts with the ID of its plugin.`,
              );
            return hostClient(service, owner);
          })
        : parts.provider(service),
    native(service, member, listener, options, lifetime) {
      const event = parts.coreEvents[`${service.id}/${member}`];
      if (event === undefined)
        throw new Error(`"${service.id}/${member}" is not available`);
      return native.on(
        typeof event === "string" ? event : event.decision.replace("/", "."),
        listener as (event: unknown) => unknown,
        { ...options, signal: lifetime },
      );
    },
    publishService(provider, publication) {
      parts.provided(provider, publication);
      const { contract, description, discoverable, handlers } = publication;
      const register = (
        names: readonly string[],
        options: RpcRegistration = {},
      ) => {
        if (!names.length) return;
        parts.registerRpc(
          Object.fromEntries(names.map((name) => [name, contract[name]!])),
          Object.fromEntries(
            names.map((name) => [
              name,
              (input, context) =>
                handlers[name]!(input, {
                  plugin:
                    context.experimental_caller.kind === "plugin"
                      ? context.experimental_caller.pluginId
                      : "bb",
                  user: context.experimental_user.id,
                  signal: context.experimental_signal,
                }),
            ]),
          ),
          {
            ...options,
            ...(description === undefined
              ? {}
              : { experimental_description: description }),
          },
        );
      };
      const names = Object.keys(contract);
      register(names.filter((name) => !discoverable.has(name)));
      register([...discoverable], { experimental_discoverable: true });
      const watches = Object.entries(publication.watches);
      if (!watches.length) return;
      const watch = createWatch(api.rpc, signal);
      for (const [method, { start, ...member }] of watches)
        watch(method, member, (read) =>
          start("key" in read ? { keys: [read.key] } : read.input, read),
        );
    },
  };
}

function hostClient(service: GraphService, owner: BbPluginApi): HostClient {
  return owner.hosts.experimental_client({
    contract: rpcContract(service),
    experimental_signals: Object.fromEntries(
      Object.entries(service.members).flatMap(([name, member]) =>
        member.kind === "event" && member.payload
          ? [
              [
                eventChannelName(service.id, name),
                { payload: member.payload as never },
              ],
            ]
          : [],
      ),
    ),
  });
}

async function callMachine(
  owner: () => HostClient,
  service: GraphService,
  name: string,
  hostId: string,
  args: readonly unknown[],
  consumer: Consumer,
) {
  const member = service.members[name]!;
  const { arity, pack } = envelope(member);
  if (typeof hostId !== "string" || !hostId)
    throw new TypeError(`${service.id}.${name} needs a machine id first`);
  const options = args[arity] as
    | { signal?: AbortSignal; timeoutMs?: number }
    | undefined;
  const signal = options?.signal
    ? AbortSignal.any([consumer.signal, options.signal])
    : consumer.signal;
  const result: unknown = await owner().call(
    wireMethod(service.id, name),
    pack(args) as never,
    {
      hostId,
      signal,
      ...(options?.timeoutMs === undefined
        ? {}
        : { timeoutMs: options.timeoutMs }),
    },
  );
  return member.output ? result : undefined;
}

function machineProvider(
  service: GraphService,
  owner: () => HostClient,
): GraphProvider {
  return {
    service,
    client(consumer) {
      return Object.freeze(
        Object.fromEntries(
          Object.entries(service.members).flatMap(([name, member]) =>
            member.kind === "method"
              ? [
                  [
                    name,
                    (hostId: string, ...args: unknown[]) =>
                      callMachine(owner, service, name, hostId, args, consumer),
                  ],
                ]
              : [],
          ),
        ),
      );
    },
    listen(member, consumer, listener, _options, signal) {
      if (member === "exited") {
        const stop = owner().experimental_onWorkerExit(async ({ hostId }) => {
          if (signal.aborted || !consumer.live()) return;
          await consumer.invoke(`${service.id}/exited`, () =>
            Reflect.apply(listener, undefined, [{ hostId }]),
          );
        });
        signal.addEventListener("abort", stop, { once: true });
        return stop;
      }
      const stop = owner().experimental_onSignal(
        eventChannelName(service.id, member),
        async ({ hostId, payload }) => {
          if (signal.aborted || !consumer.live()) return;
          await consumer.invoke(`${service.id}/${member}`, () =>
            Reflect.apply(listener, undefined, [payload, { hostId }]),
          );
        },
      );
      signal.addEventListener("abort", stop, { once: true });
      return stop;
    },
  };
}

const plainSettingFields = ["multiline", "schema", "optionLabels"];

/** Split an entry's settings into the descriptors bb stores and what the loader acts on. */
export function readEntrySettings(
  settings: Readonly<Record<string, unknown>>,
): {
  descriptors: Record<string, unknown>;
  required: readonly string[];
  live: readonly string[];
  kept: readonly string[];
} {
  const required: string[] = [];
  const live: string[] = [];
  const kept: string[] = [];
  const descriptors = Object.fromEntries(
    Object.entries(settings).map(([key, descriptor]) => {
      if (typeof descriptor !== "object" || descriptor === null)
        return [key, descriptor];
      const {
        required: needed,
        live: inPlace,
        keepInvalid,
        ...fields
      } = descriptor as Record<string, unknown>;
      if (needed === true) required.push(key);
      if (inPlace === true) live.push(key);
      if (keepInvalid === true) kept.push(key);
      for (const name of plainSettingFields) {
        if (!(name in fields)) continue;
        fields[`experimental_${name}`] = fields[name];
        delete fields[name];
      }
      return [key, fields];
    }),
  );
  return { descriptors, required, live, kept };
}

type Values = Readonly<Record<string, unknown>>;
/** The settings part of `ctx`: a live setting reads its latest value, the others stay as they were. */
export function settingsParts(
  values: Values,
  live: readonly string[],
  stored: {
    onChange(listener: (next: Values) => void): void;
    save(values: Record<string, unknown>): Promise<unknown>;
    invoke: ServerEnv["invoke"];
  },
): Pick<ServerEnv, "settings" | "saveSettings" | "onSettingsChange"> {
  let latest = values;
  const listeners = new Set<() => void | Promise<void>>();
  if (live.length)
    stored.onChange((next) => {
      latest = next;
      // One listener that fails must not keep the others from hearing it.
      for (const listener of listeners)
        void stored.invoke("onSettingsChange", listener).catch(() => {});
    });
  return {
    settings: Object.freeze(
      Object.defineProperties(
        { ...values },
        Object.fromEntries(
          live.map((key) => [
            key,
            { get: () => latest[key], enumerable: true, configurable: true },
          ]),
        ),
      ),
    ),
    // Saving any other setting would stop the version that saves it.
    async saveSettings(next) {
      const fixed = Object.keys(next).find((key) => !live.includes(key));
      if (fixed !== undefined)
        throw new Error(
          `A plugin can only save its own live settings. Add live: true to "${fixed}".`,
        );
      await stored.save({ ...next });
    },
    onSettingsChange(listener) {
      if (!live.length)
        throw new Error("onSettingsChange needs a setting with live: true");
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
