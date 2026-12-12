import { Context, type Fiber } from "cordis";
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

type Binding = (consumer: AbortSignal) => object;
interface Mount {
  plugin: LoadedPlugin;
  draft?: Context;
  services: Map<string, Binding>;
}
interface Source {
  entry: Entry;
  create(): LoadedPlugin;
  publish(plugin: LoadedPlugin): void;
}
interface Node {
  source: Source;
  fiber: Fiber;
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

function snapshot(root = new Context()) {
  return { root, nodes: new Map<string, Node>() };
}

function provide(ctx: Context, mount: Mount) {
  for (const [key, bind] of mount.services) ctx.provide(key, bind);
}
type Snapshot = ReturnType<typeof snapshot>;

async function close(graph: Snapshot) {
  await Promise.all(
    Array.from(graph.nodes.values(), (node) => node.fiber.dispose()),
  );
}

function describe(graph: Snapshot, id: string) {
  const node = graph.nodes.get(id);
  if (!node) return;
  const requires = [...new Set(Object.values(node.source.entry.inject))].sort();
  return {
    state: node.mount ? ("active" as const) : ("waiting" as const),
    provides: node.mount ? [...node.mount.services.keys()].sort() : [],
    requires,
    missing: requires.filter(
      (key) => !isServerCapability(key) && !graph.root.get(key),
    ),
  };
}

export class ContextServices {
  private live = snapshot();
  private readonly lock = createKeyedLock<string>();

  constructor(private readonly host: Host) {}

  transition<T>(run: () => Promise<T>) {
    return this.lock("graph", run);
  }

  has(id: string) {
    return this.live.nodes.has(id);
  }

  ids() {
    return this.live.nodes.keys();
  }

  describe(id: string) {
    return describe(this.live, id);
  }

  ready(id: string) {
    const node = this.live.nodes.get(id);
    return !node?.mount && !!node?.fiber.isRunning;
  }

  private checkCycle(id: string, entry: Entry) {
    const seen = new Set<string>();
    const visit = (key: string) => {
      if (isServerCapability(key)) return;
      const owner = provider(key);
      if (owner === id)
        throw new Error("Cyclic Context dependency: " + id + " via " + key);
      if (seen.has(owner)) return;
      seen.add(owner);
      const source = this.live.nodes.get(owner)?.source;
      if (source) Object.values(source.entry.inject).forEach(visit);
    };
    Object.values(entry.inject).forEach(visit);
  }

  async remove(id: string) {
    const node = this.live.nodes.get(id);
    this.live.nodes.delete(id);
    await node?.fiber.dispose();
  }

  private attach(
    graph: Snapshot,
    id: string,
    source: Source,
    prepare: (node: Node, scope: Context, previous?: Mount) => Promise<void>,
  ) {
    const inject = Object.values(source.entry.inject).filter(
      (key) => !isServerCapability(key),
    );
    const node: Node = {
      source,
      fiber: graph.root.use({
        name: id,
        inject,
        apply: async (ctx) => {
          const current = this.live.nodes.get(id);
          if (current === node) {
            this.host.wake(id);
            return;
          }
          await prepare(node, ctx, current?.mount);
        },
      }),
    };
    graph.nodes.set(id, node);
    return node;
  }

  async stage(target: string, request: Source) {
    this.checkCycle(target, request.entry);
    const rebuild = !!this.live.nodes.get(target)?.mount?.services.size;
    const next = snapshot(rebuild ? undefined : this.live.root);
    const changes: Mount[] = [];
    const wake: string[] = [];
    let failure: Error | undefined;
    const register = (id: string, source: Source) =>
      this.attach(next, id, source, async (node, ctx, previous) => {
        if (id !== target && !previous) {
          wake.push(id);
          return;
        }
        const reuse =
          id !== target &&
          previous &&
          Object.values(source.entry.inject).every(
            (key) =>
              isServerCapability(key) ||
              ctx.get(key) === this.live.root.get(key),
          );
        try {
          const mount = reuse
            ? previous
            : {
                plugin: source.create(),
                services: new Map<string, Binding>(),
                draft: ctx,
              };
          node.mount = mount;
          ctx.effect(() => () => this.release(node, mount));
          if (!reuse) {
            await this.host.run(mount.plugin, () =>
              this.apply(mount, source.entry),
            );
            changes.push(mount);
          }
          if (rebuild) provide(ctx, mount);
        } catch (error) {
          failure ??= new Error(
            id +
              ": " +
              (error instanceof Error ? error.message : String(error)),
            { cause: error },
          );
        }
      });
    const targetNode = register(target, request);
    try {
      if (rebuild) {
        for (const [id, node] of this.live.nodes) {
          if (id !== target) register(id, node.source);
        }
      }
      const fibers = Array.from(next.nodes.values(), (node) => node.fiber);
      while (fibers.some((f) => f.isRunning && !f.isReady))
        await Promise.all(fibers);
      if (failure) throw failure;
      for (const [id, node] of next.nodes) {
        if (this.live.nodes.get(id)?.mount && !node.mount) {
          throw new Error(
            id +
              " waiting for Context services: " +
              describe(next, id)?.missing.join(", "),
          );
        }
      }
    } catch (error) {
      await close(next);
      throw error;
    }
    const candidate = targetNode.mount?.plugin;
    return {
      candidate,
      changes: changes.map((m) => m.plugin),
      pending: candidate
        ? undefined
        : "Waiting for Context services: " +
          describe(next, target)?.missing.join(", "),
      rollback: () => close(next),
      commit: async () => {
        const old = this.live;
        const replaced = old.nodes.get(target);
        if (rebuild) this.live = next;
        else {
          this.live.nodes.set(target, targetNode);
          if (targetNode.mount) provide(targetNode.fiber.ctx, targetNode.mount);
        }
        for (const mount of changes) mount.draft = undefined;
        try {
          for (const mount of changes)
            next.nodes.get(mount.plugin.pluginId)?.source.publish(mount.plugin);
          for (const id of wake) this.host.wake(id);
        } finally {
          changes.length = 0;
          if (rebuild) await close(old);
          else await replaced?.fiber.dispose();
        }
      },
    };
  }

  private async release(node: Node, mount: Mount) {
    const { plugin } = mount;
    const id = plugin.pluginId;
    if (mount.draft) {
      mount.draft = undefined;
      return this.host.discard(plugin);
    }
    const current = this.live.nodes.get(id);
    if (current === node) {
      node.mount = undefined;
      await this.host.suspend(
        id,
        "Waiting for Context service: " + this.describe(id)?.missing[0],
      );
    } else if (
      current &&
      current.mount !== mount &&
      !plugin.released.signal.aborted
    ) {
      await this.host.retire(plugin);
    }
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
                (!mount.draft && this.live.nodes.get(id)?.mount !== mount)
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
      const root =
        mount.draft && Object.values(entry.inject).includes(key)
          ? mount.draft
          : this.live.root;
      const bind: Binding | undefined = root.get(key);
      return bind?.(signal);
    };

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
  }
}
