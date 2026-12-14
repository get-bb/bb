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
    direct: value.direct === true,
    inject: { ...value.inject } as Entry["inject"],
    apply: value.apply.bind(value),
  };
}

type Subscribe = NonNullable<Parameters<typeof createContextRuntime>[5]>;
type Binding = (consumer: AbortSignal) => object;
interface Mount {
  plugin: LoadedPlugin;
  runtime?: ReturnType<typeof createContextRuntime>;
  draft?: Map<string, Node>;
  services: Map<string, Binding>;
}
interface Source {
  entry: Entry;
  create(): LoadedPlugin;
  publish(plugin: LoadedPlugin): void;
}
interface Node {
  source: Source;
  mount?: Mount;
}
interface Host {
  invoke: Invoke;
  run(plugin: LoadedPlugin, factory: () => Promise<void>): Promise<void>;
  discard(plugin: LoadedPlugin): Promise<void>;
  retire(plugin: LoadedPlugin): Promise<void>;
  suspend(id: string, detail: string): Promise<void>;
  wake(id: string): void;
}

function dependencies(source: Source) {
  return Object.values(source.entry.inject).filter(
    (key) => !isServerCapability(key),
  );
}

export class ContextServices {
  private readonly nodes = new Map<string, Node>();
  private readonly consumers = new Map<string, Set<string>>();
  private readonly optional = new Set<() => void>();
  private readonly lock = createKeyedLock<string>();

  constructor(private readonly host: Host) {}

  transition<T>(run: () => Promise<T>) {
    return this.lock("graph", run);
  }

  has(id: string) {
    return this.nodes.has(id);
  }

  ids() {
    return this.nodes.keys();
  }

  private lookup(key: string, draft?: Map<string, Node>) {
    const id = provider(key);
    const node = draft?.get(id) ?? this.nodes.get(id);
    return node?.mount?.services.get(key);
  }

  private missing(source: Source, draft?: Map<string, Node>) {
    return dependencies(source).filter((key) => !this.lookup(key, draft));
  }

  ready(id: string) {
    const node = this.nodes.get(id);
    return !!node && !node.mount && !this.missing(node.source).length;
  }

  describe(id: string) {
    const node = this.nodes.get(id);
    if (!node) return;
    const requires = [
      ...new Set(Object.values(node.source.entry.inject)),
    ].sort();
    return {
      state: node.mount ? ("active" as const) : ("waiting" as const),
      provides: node.mount ? [...node.mount.services.keys()].sort() : [],
      requires,
      missing: requires.filter(
        (key) => !isServerCapability(key) && !this.lookup(key),
      ),
    };
  }

  private refreshOptional() {
    for (const check of [...this.optional]) check();
  }

  private dependents(target: string) {
    const order = new Set<string>();
    const visit = (id: string) => {
      if (order.has(id)) return;
      for (const child of this.consumers.get(id) ?? []) visit(child);
      order.add(id);
    };
    visit(target);
    return order;
  }

  private unlink(id: string) {
    const previous = this.nodes.get(id);
    if (!previous) return;
    for (const key of dependencies(previous.source)) {
      const owner = provider(key);
      const children = this.consumers.get(owner);
      children?.delete(id);
      if (!children?.size) this.consumers.delete(owner);
    }
    this.nodes.delete(id);
  }

  async remove(id: string) {
    const affected = this.dependents(id);
    this.unlink(id);
    const suspend = new Map<string, Source>();
    for (const child of affected) {
      const node = this.nodes.get(child);
      if (!node?.mount) continue;
      node.mount = undefined;
      suspend.set(child, node.source);
    }
    this.refreshOptional();
    for (const [child, source] of suspend) {
      const lost = this.missing(source)[0];
      await this.host.suspend(child, "Waiting for Context service: " + lost);
    }
  }

  async stage(target: string, request: Source) {
    const affected = this.dependents(target);
    for (const key of dependencies(request)) {
      if (affected.has(provider(key)))
        throw new Error("Cyclic Context dependency: " + target + " via " + key);
    }
    const draft = new Map<string, Node>();
    const changes: LoadedPlugin[] = [];
    const replaced: LoadedPlugin[] = [];
    let pending: string | undefined;
    const rollback = async () => {
      for (const { mount } of [...draft.values()].reverse()) {
        if (!mount) continue;
        mount.draft = undefined;
        await this.host.discard(mount.plugin);
      }
    };
    try {
      for (const id of [...affected].reverse()) {
        const previous = this.nodes.get(id);
        const source =
          id === target ? request : previous?.mount && previous.source;
        if (!source) continue;
        const missing = this.missing(source, draft);
        if (missing.length) {
          pending = "Waiting for Context services: " + missing.join(", ");
          if (previous?.mount) throw new Error(id + ": " + pending);
          draft.set(target, { source });
          break;
        }
        const mount: Mount = {
          plugin: source.create(),
          draft,
          services: new Map(),
        };
        draft.set(id, { source, mount });
        changes.push(mount.plugin);
        if (previous?.mount) replaced.push(previous.mount.plugin);
        await this.host.run(mount.plugin, () =>
          this.apply(mount, source.entry),
        );
      }
    } catch (error) {
      await rollback();
      throw error;
    }

    return {
      candidate: draft.get(target)?.mount?.plugin,
      changes,
      pending,
      rollback,
      commit: async () => {
        this.unlink(target);
        for (const key of dependencies(request)) {
          const owner = provider(key);
          const children = this.consumers.get(owner) ?? new Set<string>();
          children.add(target);
          this.consumers.set(owner, children);
        }
        for (const [id, node] of draft) {
          if (node.mount) node.mount.draft = undefined;
          this.nodes.set(id, node);
        }
        try {
          for (const [id, { source, mount }] of draft) {
            if (!mount) continue;
            source.publish(mount.plugin);
            for (const child of this.consumers.get(id) ?? []) {
              if (this.ready(child)) this.host.wake(child);
            }
          }
        } finally {
          this.refreshOptional();
          for (const plugin of replaced.reverse()) {
            if (!plugin.released.signal.aborted) await this.host.retire(plugin);
          }
        }
      },
    };
  }

  private async apply(mount: Mount, entry: Entry) {
    const { plugin } = mount;
    const id = plugin.pluginId;
    const signal = plugin.stopping.signal;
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
            const check = () => {
              if (
                signal.aborted ||
                (!mount.draft && this.nodes.get(id)?.mount !== mount)
              )
                throw new Error("Stale Context service: " + key);
              consumer.throwIfAborted();
            };
            check();
            const value = await this.host.invoke(plugin, key + "." + name, () =>
              Reflect.apply(
                method,
                methods,
                scoped ? [AbortSignal.any([consumer, signal]), ...args] : args,
              ),
            );
            check();
            return value;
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
      if (provider(key) === id) return undefined;
      const staged = mount.draft && Object.values(entry.inject).includes(key);
      return this.lookup(key, staged ? mount.draft : undefined)?.(signal);
    };

    try {
      const current = () =>
        this.nodes.get(id)?.mount === mount && !signal.aborted;
      const products = plugin.handle.products(signal, current, entry.direct);
      const subscribe =
        (keys: readonly string[]): Subscribe =>
        (service, name, listener, options) => {
          signal.throwIfAborted();
          if (!keys.includes(service.key))
            throw Error("Undeclared service: " + service.key);
          const owner = provider(service.key);
          const source = (mount.draft?.get(owner) ?? this.nodes.get(owner))
            ?.mount;
          const schema = service.options.events?.[name];
          if (
            !source?.runtime ||
            !schema ||
            !Object.hasOwn(service.options.events!, name)
          )
            throw Error("Unknown service event: " + name);
          const subscription = new AbortController();
          const lifetime = AbortSignal.any([
            signal,
            subscription.signal,
            ...(options?.signal ? [options.signal] : []),
          ]);
          const active = () =>
            current() &&
            !lifetime.aborted &&
            this.nodes.get(owner)?.mount === source;
          source.runtime.receive(
            service.key,
            name,
            async (value) => {
              if (!active()) return;
              await this.host.invoke(
                plugin,
                service.key + "/" + name,
                async () => {
                  const result = await schema["~standard"].validate(value);
                  if (!result.issues && active()) await listener(result.value);
                },
              );
            },
            lifetime,
          );
          return () => subscription.abort();
        };
      mount.runtime = createContextRuntime(
        plugin.handle.api,
        signal,
        products,
        entry.inject,
        {
          api: plugin.handle.api.experimental_hooks,
          contributions: plugin.handle.contributions,
          records: plugin.handle.hooks,
          registering: () => registering,
          current,
        },
        subscribe(Object.values(entry.inject)),
      );
      await entry.apply(plugin.handle.api, {
        signal,
        products,
        runtime: mount.runtime,
        observe: (keys, run) => {
          if (keys.some((key) => provider(key) === id))
            throw Error("Cannot inject own service");
          let active: AbortController | undefined;
          let previous: (Binding | undefined)[] = [];
          const stop = () => {
            this.optional.delete(check);
            signal.removeEventListener("abort", stop);
            active?.abort();
          };
          const check = () => {
            if (!this.optional.has(check) || mount.draft) return;
            if (!current()) {
              stop();
              return;
            }
            const next = keys.map((key) => this.lookup(key));
            if (next.every((binding, i) => binding === previous[i])) return;
            previous = next;
            active?.abort();
            if (!this.optional.has(check) || next.includes(undefined)) return;
            const child = new AbortController();
            active = child;
            void this.host
              .invoke(plugin, "optional service setup", () => {
                if (!child.signal.aborted)
                  run(
                    child.signal,
                    (key) => next[keys.indexOf(key)]?.(child.signal),
                    subscribe(keys),
                  );
              })
              .catch(() => child.abort());
          };
          this.optional.add(check);
          signal.addEventListener("abort", stop, { once: true });
          check();
          return stop;
        },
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
  }
}
