import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { definePlugin } from "../next.js";
type Products = NonNullable<
  Parameters<ReturnType<typeof definePlugin>["apply"]>[1]["products"]
>;
import {
  streamTag,
  wireName,
  wireInput,
  type ServiceDefinition,
} from "../service.js";
import { createWatch, type Watch } from "./stream-owner.js";
import { readTags } from "./read-tags.js";

import { scoped } from "../service.js";

import { eventChannel } from "./channels.js";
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
export function createContextRuntime(
  bb: BbPluginApi,
  signal: AbortSignal,
  products: Products,
  inject: Readonly<Record<string, string>>,
) {
  const published = new Map<string, ServiceDefinition>();
  const handlers = new Map<string, Set<Listener>>();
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
  return {
    register(service: ServiceDefinition) {
      published.set(service.key, service);
    },
    whileObserved(
      service: ServiceDefinition,
      method: string,
      start: Parameters<Watch>[2],
    ) {
      const member = owned(service, method);
      createWatch(bb.rpc, signal)(
        wireName(service.key, method, member),
        member,
        start,
      );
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
        const set = handlers.get(key) ?? new Set<Listener>();
        handlers.set(key, set);
        const listener: Listener = (payload) => options(payload);
        set.add(listener);
        function stop() {
          set.delete(listener);
          signal.removeEventListener("abort", stop);
        }
        signal.addEventListener("abort", stop, { once: true });
        return stop;
      }
      if (typeof handler !== "function" || typeof options === "function")
        throw new TypeError("Expected event listener");
      if (Object.hasOwn(routes, event)) {
        const [token, method] = routes[event as keyof typeof routes];
        if (!Object.values(inject).includes(token))
          throw new Error("Missing event dependency: " + token);
        const product = products[token];
        return Reflect.apply(Reflect.get(product, method), product, [
          handler,
          options,
        ]);
      }
      const lifetime = scoped(signal, options);
      let active = true;
      const name = event;
      Reflect.apply(bb.events.on, bb.events, [
        name,
        (...args: unknown[]) => {
          if (active && !lifetime.aborted)
            return Reflect.apply(handler, undefined, args);
        },
      ]);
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
    },
  };
}
