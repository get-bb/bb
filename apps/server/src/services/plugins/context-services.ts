import {
  readTags,
  createContextRuntime,
  createWatch,
  isServerCapability,
} from "@get-bb/plugin-sdk/internal/host-policy";
import type { definePlugin } from "@get-bb/plugin-sdk/next";
import { createKeyedLock } from "../lib/async-deduper.js";
import type { LoadedPlugin } from "./plugin-service-internal.js";

type Entry = ReturnType<typeof definePlugin>;
type Invoke = (
  owner: LoadedPlugin,
  label: string,
  run: () => unknown,
) => Promise<unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function provider(key: string) {
  const match = /^([a-z0-9-]+):[a-zA-Z0-9_.-]+$/.exec(key);
  if (!match) throw new Error("Expected a plugin-id:service key, got " + key);
  return match[1];
}

export function parseContextEntry(value: unknown): Entry {
  if (!isRecord(value) || !("apiVersion" in value)) {
    throw new Error(
      "server entry must default-export a factory (bb) => void or a Context definition",
    );
  }
  if (value.apiVersion !== "context-preview.1") {
    throw new Error(
      "Unsupported server Context version: " + String(value.apiVersion),
    );
  }
  if (
    typeof value.apply !== "function" ||
    !isRecord(value.inject) ||
    !Object.values(value.inject).every((key) => typeof key === "string")
  ) {
    throw new Error("Invalid server Context definition");
  }
  return {
    apiVersion: value.apiVersion,
    inject: { ...value.inject } as Entry["inject"],
    apply: value.apply.bind(value),
  };
}

interface Mount {
  required: string[];
  services: Map<string, (consumer: AbortSignal) => object>;
}

export class ContextServices {
  private readonly active = new Map<string, Mount>();
  private readonly pending = new Map<string, string[]>();
  private readonly lock = createKeyedLock<string>();

  constructor(private readonly invoke: Invoke) {}

  transition<T>(run: () => Promise<T>) {
    return this.lock("graph", run);
  }

  has(id: string) {
    return this.active.has(id) || this.pending.has(id);
  }

  forget(id: string) {
    this.pending.delete(id);
  }

  private lookup(key: string) {
    return this.active.get(provider(key))?.services.get(key);
  }

  private available(key: string) {
    return isServerCapability(key) || this.lookup(key) !== undefined;
  }

  ready(id: string) {
    return this.pending.get(id)?.every((key) => this.available(key)) ?? false;
  }

  describe(id: string) {
    const mount = this.active.get(id);
    const dependencies = mount?.required ?? this.pending.get(id);
    if (!dependencies) return undefined;
    const requires = [...new Set(dependencies)].sort();
    return {
      state: mount ? ("active" as const) : ("waiting" as const),
      provides: mount ? [...mount.services.keys()].sort() : [],
      requires,
      missing: requires.filter((key) => !this.available(key)),
    };
  }

  waiting() {
    return [...this.pending.keys()];
  }

  private checkCycle(id: string, required: string[]) {
    const seen = new Set<string>();
    const visit = (key: string) => {
      if (isServerCapability(key)) return;
      const owner = provider(key);
      if (owner === id)
        throw new Error("Cyclic Context dependency: " + id + " via " + key);
      if (seen.has(owner)) return;
      seen.add(owner);
      const deps = this.active.get(owner)?.required ?? this.pending.get(owner);
      deps?.forEach(visit);
    };
    required.forEach(visit);
  }

  prepare(plugin: LoadedPlugin, entry: Entry) {
    const id = plugin.pluginId;
    const required: string[] = Object.values(entry.inject);
    this.checkCycle(id, required);
    const missing = required.filter((key) => !this.available(key));
    if (missing.length) {
      const message = "Waiting for Context services: " + missing.join(", ");
      if (this.active.has(id)) throw new Error(message);
      this.pending.set(id, required);
      return { pending: message };
    }

    const signal = plugin.stopping.signal;
    const mount: Mount = { required, services: new Map() };
    let registering = true;
    const provide = (key: string, methods: unknown, scoped = false) => {
      if (!registering || signal.aborted)
        throw new Error("Service registration closed: " + key);
      if (provider(key) !== id)
        throw new Error("Cannot provide another plugin's service: " + key);
      if (mount.services.has(key))
        throw new Error("Duplicate Context service: " + key);
      if (!isRecord(methods) || (!scoped && !Object.keys(methods).length))
        throw new Error("Expected service methods: " + key);
      const wrapped = Object.entries(methods).map(([name, method]) => {
        if (typeof method !== "function" || name === "then")
          throw new Error("Invalid service method: " + name);
        return [
          name,
          async (consumer: AbortSignal, ...args: unknown[]) => {
            consumer.throwIfAborted();
            if (signal.aborted || this.active.get(id) !== mount)
              throw new Error("Stale Context service: " + key);
            return this.invoke(plugin, key + "." + name, () =>
              Reflect.apply(
                method,
                methods,
                scoped ? [AbortSignal.any([consumer, signal]), ...args] : args,
              ),
            );
          },
        ] as const;
      });
      mount.services.set(key, (consumer) =>
        Object.freeze(
          Object.fromEntries(
            wrapped.map(([name, method]) => [
              name,
              method.bind(undefined, consumer),
            ]),
          ),
        ),
      );
    };
    const get = (key: string) => {
      signal.throwIfAborted();
      return provider(key) === id ? undefined : this.lookup(key)?.(signal);
    };
    return {
      apply: async () => {
        try {
          const products = plugin.handle.products(signal);
          await entry.apply(plugin.handle.api, {
            signal,
            products,
            runtime: createContextRuntime(
              plugin.handle.api,
              signal,
              products,
              entry.inject,
            ),
            readTags,
            watch: createWatch(plugin.handle.api.rpc, signal),
            get,
            provide,
            publish(key, methods, { contract, handlers, options }) {
              provide(key, methods, true);
              try {
                if (Object.keys(contract).length)
                  plugin.handle.registerRpc(contract, handlers, options);
              } catch (error) {
                mount.services.delete(key);
                throw error;
              }
            },
          });
        } finally {
          registering = false;
        }
      },
      commit: () => {
        this.active.set(id, mount);
      },
    };
  }

  async withdraw(
    id: string,
    suspend: (id: string, detail: string) => Promise<void>,
  ) {
    if (!this.active.has(id)) return;
    for (const [child, { required }] of this.active) {
      const lost = required.find(
        (key) => !isServerCapability(key) && provider(key) === id,
      );
      if (!lost) continue;
      await this.withdraw(child, suspend);
      this.pending.set(child, required);
      await suspend(child, "Waiting for Context service: " + lost);
    }
    this.active.delete(id);
  }
}
