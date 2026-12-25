import {
  isDecision,
  listenDecision,
  type DecisionOwner,
} from "../decision-events.js";
import type { BbPluginApi, PluginThreadEventName } from "@get-bb/plugin-sdk";
import { pluginEvents, type Subscribe } from "../plugin-events.js";
import { createRemote, serverTransport } from "../remote.js";
import { mountServices, type Namespaces, type Clients } from "../service.js";
import type { definePlugin } from "../next.js";
export type Products = NonNullable<
  Parameters<ReturnType<typeof definePlugin>["apply"]>[1]["products"]
>;
import {
  scoped,
  streamTag,
  resolveOwners,
  projectService,
  wireName,
  wireInput,
  type ServiceDefinition,
} from "../service.js";
import { createWatch, type Watch } from "./stream-owner.js";
import { checkGroup, readTags } from "./read-tags.js";

import { eventChannel } from "./channels.js";
type EventKey<K> = K extends `experimental_${infer Name}` ? Name : K;
const events: { [K in PluginThreadEventName as EventKey<K>]: K } = {
  "environment.removed": "experimental_environment.removed",
  "thread.events": "experimental_thread.events",
  "thread.parentChanged": "experimental_thread.parentChanged",
  "thread.read": "experimental_thread.read",
  "terminal.input": "experimental_terminal.input",
  "host.deleted": "experimental_host.deleted",
  "thread.settled": "experimental_thread.settled",
  "thread.created": "thread.created",
  "thread.active": "thread.active",
  "thread.idle": "thread.idle",
  "thread.failed": "thread.failed",
  "thread.archived": "thread.archived",
  "thread.unarchived": "thread.unarchived",
  "thread.deleted": "thread.deleted",
  "interaction.pending": "interaction.pending",
  "message.queued": "message.queued",
  "message.dispatched": "message.dispatched",
  "turn.failed": "turn.failed",
  "message.cancelled": "message.cancelled",
};
const installEvent = "plugin.install";
const routes = {
  "thread.changed": ["@bb/threads", "onChange"],
  "environment.changed": ["@bb/environments", "onChange"],
  "host.changed": ["@bb/hosts", "onChange"],
  "project.changed": ["@bb/projects", "onChange"],
  "system.changed": ["@bb/system", "onChange"],
  "system.configChanged": ["@bb/system", "onConfigChange"],
  "connection.changed": ["@bb/realtime", "onConnection"],
} as const;
type Listener = (event: unknown) => unknown;
function resource<T extends { onChange: unknown; onConfigChange?: unknown }>({
  onChange: _,
  onConfigChange: _config,
  ...rest
}: T) {
  return rest;
}
export function createContextRuntime(
  bb: BbPluginApi,
  signal: AbortSignal,
  products: Products,
  inject: Readonly<Record<string, string>>,
  owner: DecisionOwner,
  listen?: Subscribe,
) {
  for (const [alias, grant] of Object.entries(inject)) {
    if (alias.includes("/") && (!isDecision(alias) || grant !== "@bb/" + alias))
      throw Error("Invalid event grant: " + alias);
  }
  const published = new Map<string, ServiceDefinition>();
  const handlers = new Map<string, Set<Listener>>();
  const watch = createWatch(bb.rpc, signal);
  const consumers = new Map<string, Set<Listener>>();
  function owned(service: ServiceDefinition, method: string) {
    signal.throwIfAborted();
    const member = published.get(service.key)?.methods[method];
    if (
      member?.kind !== "remote" ||
      !member.live ||
      published.get(service.key) !== service
    )
      throw new Error("Expected an owned stream");
    return member;
  }
  function channel(service: ServiceDefinition, name: string) {
    signal.throwIfAborted();
    if (published.get(service.key) !== service)
      throw new Error("Expected an owned service");
    return eventChannel(bb.pluginId, service, name);
  }
  function subscribe(
    key: string,
    fn: Listener,
    lifetime: AbortSignal,
    map = handlers,
  ) {
    lifetime.throwIfAborted();
    const set = map.get(key) ?? new Set<Listener>();
    map.set(key, set);
    const listener: Listener = (payload) => {
      if (!lifetime.aborted && set.has(listener)) return fn(payload);
    };
    set.add(listener);
    function stop() {
      set.delete(listener);
      lifetime.removeEventListener("abort", stop);
    }
    lifetime.addEventListener("abort", stop, { once: true });
    return stop;
  }
  return {
    bindPlugin(
      services: Namespaces,
      declared: Namespaces,
      remotes?: Namespaces,
    ): {
      provides: Namespaces;
      hooks: ReturnType<typeof pluginEvents>;
      remote: Readonly<ReturnType<typeof createRemote>>;
      clients: Clients<Namespaces>;
    } {
      const provides = resolveOwners(declared, bb.pluginId);
      for (const bindings of [services, provides]) {
        for (const [alias, service] of Object.entries(bindings)) {
          for (const event of Object.keys(service.options.events ?? {})) {
            const name = alias + "." + event;
            if (
              name === installEvent ||
              isDecision(alias + "/" + event) ||
              Object.hasOwn(events, name) ||
              Object.hasOwn(routes, name)
            )
              throw Error("Reserved Context event: " + alias + "/" + event);
          }
        }
      }
      return {
        provides,
        hooks: pluginEvents(
          signal,
          services,
          (service, name, fn, options) => {
            if (Object.values(services).includes(service)) {
              if (!listen || !Object.values(inject).includes(service.key))
                throw Error("Missing service event source: " + service.key);
              return listen(service, name, fn, options);
            }
            return subscribe(
              channel(service, name).name,
              fn,
              scoped(signal, options),
            );
          },
          (name, fn, options) => {
            if (
              name === installEvent ||
              Object.hasOwn(routes, name) ||
              isDecision(name.replace(".", "/"))
            )
              return this.on(name, fn, options);
            if (!Object.hasOwn(events, name))
              throw Error("Undeclared event: " + name);
            return this.on(events[name as keyof typeof events], fn, options);
          },
          provides,
          (service, name, value) => this.emit(service, name, value),
        ),
        remote: Object.freeze(createRemote(bb, signal)),
        clients: mountServices(remotes, serverTransport(bb, signal)),
      };
    },
    receive(
      key: string,
      name: string,
      handler: Listener,
      lifetime: AbortSignal,
    ) {
      const service = published.get(key);
      if (!service) throw Error("Missing service event source: " + key);
      return subscribe(
        key + "/" + name,
        handler,
        AbortSignal.any([signal, lifetime]),
        consumers,
      );
    },
    get products() {
      const { "@bb/realtime": _legacy, ...visible } = products;
      return {
        ...visible,
        "@bb/threads": resource(visible["@bb/threads"]),
        "@bb/hosts": resource(visible["@bb/hosts"]),
        "@bb/projects": resource(visible["@bb/projects"]),
        "@bb/environments": resource(visible["@bb/environments"]),
        "@bb/system": resource(visible["@bb/system"]),
      };
    },
    prepare(service: ServiceDefinition, implementation: object) {
      const readers = new Map<string, (...args: never[]) => unknown>();
      const watches = new Map<string, Parameters<Watch>[2]>();
      const sources = new Map<
        string,
        import("../client.js").Observable<unknown>
      >();
      for (const [name, member] of Object.entries(service.methods)) {
        if (member.kind !== "remote" || !member.live || !member.state) continue;
        checkGroup(member);
        const value: unknown = Reflect.get(implementation, name);
        if (!value || typeof value !== "object")
          throw new TypeError("Expected state source: " + name);
        if ("read" in value && typeof value.read === "function") {
          readers.set(name, value.read.bind(value));
          if ("watch" in value) {
            if (typeof value.watch !== "function")
              throw new TypeError("Expected state watch: " + name);
            watches.set(name, value.watch.bind(value));
          }
        } else if (
          !member.keyed &&
          "getSnapshot" in value &&
          typeof value.getSnapshot === "function" &&
          "subscribe" in value &&
          typeof value.subscribe === "function"
        ) {
          const source = value as import("../client.js").Observable<unknown>;
          readers.set(name, () => source.getSnapshot());
          sources.set(name, source);
        } else throw new TypeError("Expected state source: " + name);
      }
      return {
        ...projectService(service, implementation, readers),
        commit: () => {
          published.set(service.key, service);
          for (const [method, start] of watches)
            this.whileObserved(service, method, start);
          for (const [method, source] of sources) {
            const stop = source.subscribe(() => {
              if (!signal.aborted) this.invalidate(service, method);
            });
            if (signal.aborted) stop();
            else signal.addEventListener("abort", stop, { once: true });
          }
          return {
            refresh: (method: string, input?: unknown) =>
              this.invalidate(service, method, input),
          };
        },
      };
    },
    whileObserved(
      service: ServiceDefinition,
      method: string,
      start: Parameters<Watch>[2],
    ) {
      const member = owned(service, method);
      watch(wireName(service.key, method, member), member, start);
    },
    invalidate(service: ServiceDefinition, method: string, input?: unknown) {
      const member = owned(service, method);
      bb.rpc.experimental_invalidate(
        input === undefined
          ? [streamTag(service.key, method, member)]
          : readTags(wireName(service.key, method, member), member, input),
      );
    },
    on(
      event: string | ServiceDefinition,
      handler: Listener | string,
      options?: { signal?: AbortSignal } | Listener,
    ) {
      signal.throwIfAborted();
      if (typeof event !== "string") {
        if (typeof handler !== "string" || typeof options !== "function")
          throw new TypeError("Expected service event and listener");
        const key = channel(event, handler).name;
        return subscribe(key, options, signal);
      }
      if (typeof handler !== "function" || typeof options === "function")
        throw new TypeError("Expected event listener");
      if (Object.hasOwn(routes, event)) {
        const [token, method] = routes[event as keyof typeof routes];
        if (token !== "@bb/realtime" && !Object.values(inject).includes(token))
          throw new Error("Missing event dependency: " + token);
        const product = products[token];
        return Reflect.apply(Reflect.get(product, method), product, [
          handler,
          options,
        ]) as () => void;
      }
      const lifetime = scoped(signal, options);
      const decision = event.replace(".", "/");
      if (isDecision(decision)) {
        if (!Object.values(inject).includes("@bb/" + decision))
          throw Error("Missing event dependency: " + decision);
        return listenDecision(
          owner,
          signal,
          lifetime,
          decision,
          handler,
          bb,
          options,
        );
      }
      let active = true;
      const listener = (...args: unknown[]) => {
        if (active && !lifetime.aborted)
          return Reflect.apply(handler, undefined, args);
      };
      if (event === installEvent) {
        bb.onInstall(async () => {
          await listener();
        });
      } else {
        Reflect.apply(bb.events.on, bb.events, [event, listener]);
      }
      return () => {
        active = false;
      };
    },
    async emit(service: ServiceDefinition, name: string, value: unknown) {
      const desc = channel(service, name);
      const raw = wireInput(value, name);
      const parsed = await desc.schema["~standard"].validate(
        wireInput(raw, name),
      );
      signal.throwIfAborted();
      if (parsed.issues) throw new TypeError("Invalid event for " + name);
      bb.realtime.publish(desc.name, raw);
      for (const callback of [...(handlers.get(desc.name) ?? [])])
        if (!signal.aborted) await callback(parsed.value);
      for (const callback of [
        ...(consumers.get(service.key + "/" + name) ?? []),
      ])
        if (!signal.aborted) await callback(wireInput(raw, name));
    },
  };
}
