import type {
  ClientBinding,
  AppThreads,
  AppProducts,
  ClientService,
  Observable,
  StreamRead,
  StreamSnapshot,
} from "../client.js";

import { canonicalPluginReadInput } from "@bb/domain";
import { pluginEvents } from "../plugin-events.js";
import { mountServices, resolveOwners } from "../service.js";
import { eventChannel } from "./channels.js";
type Listener = () => void;
type Watch = (
  read: StreamRead,
  signal: AbortSignal,
  publish: (value: StreamSnapshot<unknown>) => void,
) => Promise<void>;

function notify(listeners: Set<Listener> | undefined) {
  for (const listener of [...(listeners ?? [])]) {
    try {
      listener();
    } catch (error) {
      console.error("Client service listener failed", error);
    }
  }
}

const REMEMBERED_VALUES = 100;
const REMEMBERED_MS = 5 * 60_000;
type Remembered = Map<
  string,
  { snapshot: StreamSnapshot<unknown>; at: number }
>;
/** The last value of a read that nobody follows any more. */
function memory(values: Remembered, id: string) {
  return {
    recall(): StreamSnapshot<unknown> | undefined {
      const kept = values.get(id);
      return kept && Date.now() - kept.at < REMEMBERED_MS
        ? kept.snapshot
        : undefined;
    },
    keep(snapshot: StreamSnapshot<unknown>) {
      values.delete(id);
      if (snapshot.status !== "ready") return;
      values.set(id, { snapshot, at: Date.now() });
      for (const oldest of values.keys()) {
        if (values.size <= REMEMBERED_VALUES) break;
        values.delete(oldest);
      }
    },
  };
}

function streamStore(
  read: StreamRead,
  lifetime: AbortSignal,
  watch: Watch,
  past?: ReturnType<typeof memory>,
): Observable<StreamSnapshot<unknown>> {
  const initial = (): StreamSnapshot<unknown> =>
    past?.recall() ?? { status: "loading" };
  let snapshot = initial();
  const listeners = new Set<Listener>();
  let current: AbortController | undefined;
  function stop() {
    lifetime.removeEventListener("abort", stop);
    listeners.clear();
    current?.abort();
    current = undefined;
    past?.keep(snapshot);
    snapshot = initial();
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      if (lifetime.aborted) return () => {};
      const entry = () => listener();
      listeners.add(entry);
      if (!current) {
        current = new AbortController();
        lifetime.addEventListener("abort", stop, { once: true });
        const signal = current.signal;
        function publish(value: StreamSnapshot<unknown>) {
          if (signal.aborted) return;
          snapshot = value;
          notify(listeners);
        }
        void watch(read, signal, publish).catch((error: unknown) =>
          publish({
            status: "error",
            error: error instanceof Error ? error : new Error(String(error)),
          }),
        );
      }
      return () => {
        if (listeners.delete(entry) && !listeners.size) stop();
      };
    },
  };
}

export function createClientRegistry() {
  const models = new Map<string, { model: object; signal: AbortSignal }>();
  const listeners = new Map<string, Set<Listener>>();
  return {
    stage(
      pluginId: string,
      signal: AbortSignal,
      watch: Watch,
      threads?: AppThreads,
      products: Partial<AppProducts> = {},
    ) {
      const projections = new WeakMap<
        object,
        Map<string, Observable<StreamSnapshot<unknown>>>
      >();
      const remembered: Remembered = new Map();
      function observe(read: StreamRead) {
        let active = projections.get(read.schema.output);
        if (!active) {
          active = new Map();
          projections.set(read.schema.output, active);
        }
        const id = canonicalPluginReadInput({
          pluginId: read.pluginId,
          method: read.method,
          input: read.input,
        });
        const existing = active.get(id);
        if (existing) return existing;
        const store = streamStore(
          read,
          signal,
          watch,
          read.remember ? memory(remembered, id) : undefined,
        );
        let refs = 0;
        const shared: Observable<StreamSnapshot<unknown>> = {
          getSnapshot: () => {
            const source = active.get(id);
            return source && source !== shared
              ? source.getSnapshot()
              : store.getSnapshot();
          },
          subscribe(listener) {
            if (signal.aborted) return () => {};
            const current = active.get(id);
            if (current && current !== shared)
              return current.subscribe(listener);
            if (refs === 0) active.set(id, shared);
            refs++;
            const release = store.subscribe(listener);
            let released = false;
            return () => {
              if (released) return;
              released = true;
              release();
              refs--;
              if (!refs) active.delete(id);
            };
          },
        };
        return shared;
      }

      const staged = new Map<string, object>();
      function provide(owner: string, key: string, model: object) {
        signal.throwIfAborted();
        if (
          !/^[a-z0-9-]+:[a-zA-Z0-9_.-]+$/.test(key) ||
          !key.startsWith(owner + ":")
        )
          throw new Error("Expected an owned client service: " + key);
        if (staged.has(key))
          throw new Error("Duplicate client service: " + key);
        if (!model || typeof model !== "object")
          throw new TypeError("Expected a client model: " + key);
        staged.set(key, model);
      }
      const binding: ClientBinding = {
        products,
        bindPlugin(declared, transport, ready) {
          const services = resolveOwners(declared, pluginId);
          return {
            hooks: pluginEvents(
              signal,
              services,
              (service, name, fn, options) =>
                binding.events!(service)(name, fn, options),
            ),
            clients: mountServices(services, transport, ready, binding),
          };
        },
        events: (service) => (name, handler, options) => {
          const events = products["@bb/realtime"];
          if (!events) throw Error("Missing plugin event transport");
          return events.on(
            eventChannel(pluginId, service, name),
            handler,
            options,
          );
        },
        get threads() {
          if (!threads) throw new Error("Missing app threads service");
          return threads;
        },
        provide: ({ key }, model) => provide(pluginId, key, model),
        provideFor: (owner, { key }, model) => provide(owner, key, model),
        service<T extends object>({ key }: ClientService<T>) {
          return {
            getSnapshot: () =>
              signal.aborted
                ? undefined
                : (models.get(key)?.model as T | undefined),
            subscribe(listener: Listener) {
              if (signal.aborted) return () => {};
              const group = listeners.get(key) ?? new Set<Listener>();
              listeners.set(key, group);
              const entry = () => listener();
              group.add(entry);
              function unsubscribe() {
                signal.removeEventListener("abort", unsubscribe);
                if (group.delete(entry) && !group.size) listeners.delete(key);
              }
              signal.addEventListener("abort", unsubscribe, { once: true });
              return unsubscribe;
            },
          };
        },
        observe,
      };
      return {
        binding,
        /** Drop remembered values, so the next reader starts from nothing. */
        forget: () => remembered.clear(),
        commit() {
          if (signal.aborted || !staged.size) return;
          for (const [key, model] of staged) models.set(key, { model, signal });
          signal.addEventListener(
            "abort",
            () => {
              const removed = [];
              for (const key of staged.keys()) {
                if (models.get(key)?.signal === signal) {
                  models.delete(key);
                  removed.push(key);
                }
              }
              for (const key of removed) notify(listeners.get(key));
            },
            { once: true },
          );
          for (const key of staged.keys()) notify(listeners.get(key));
        },
      };
    },
  };
}
