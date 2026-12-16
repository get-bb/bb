import type { Service } from "./contract.js";
import type { ServiceClient } from "./surface.js";
import { validateId } from "./refresh.js";
import { validate, type Schema } from "./schema.js";

export type Snapshot<T> =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly data: T }
  | { readonly status: "error"; readonly error: Error };
type Release = () => void;
export interface Observation<T> {
  getSnapshot(): Snapshot<T>;
  subscribe(listener: () => void): Release;
}

export interface Query {
  readonly key: string;
  readonly name: string;
  readonly args: readonly unknown[];
}
export type Reply =
  | { key: string; data: unknown }
  | { key: string; error: string };
export interface StateBinding {
  readonly signal: AbortSignal;
  watch(name: string, refresh: (id?: string) => void): Release;
  reconnect(refresh: () => void): Release;
  read(
    queries: readonly Query[],
    signal: AbortSignal,
  ): Promise<readonly Reply[]>;
}

type Projection<S extends Service> = Pick<
  ServiceClient<S, "app">,
  {
    [
      K in keyof S["members"] & keyof ServiceClient<S, "app">
    ]: S["members"][K] extends { kind: "state" } ? K : never;
  }[keyof S["members"] & keyof ServiceClient<S, "app">]
>;
const loading = Object.freeze({ status: "loading" as const });

interface Entry {
  query: Query;
  id?: string;
  input?: Schema;
  output: Schema;
  store: Observation<unknown>;
  listeners: Set<() => void>;
  revision: number;
  release?: Release;
  snapshot: Snapshot<unknown>;
}

function canonical(value: unknown): string {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return JSON.stringify(value);
  if (Array.isArray(value))
    return "[" + Array.from(value, canonical).join(",") + "]";
  if (
    typeof value !== "object" ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  )
    throw Error("State arguments must be JSON");
  return (
    "{" +
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, field]) => JSON.stringify(key) + ":" + canonical(field))
      .join(",") +
    "}"
  );
}

function failure(error: unknown): Snapshot<never> {
  return {
    status: "error",
    error: error instanceof Error ? error : new Error(String(error)),
  };
}

function notify(entry: Entry, snapshot: Snapshot<unknown>) {
  entry.snapshot = snapshot;
  for (const listener of [...entry.listeners]) {
    try {
      listener();
    } catch (error) {
      console.error("State observer failed", error);
    }
  }
}

export function projectState<S extends Service>(
  service: S,
  binding: StateBinding,
): Projection<S> {
  const active = new Map<string, Entry>();
  const watches = new Map<string, Release>();
  const pending = new Set<Entry>();
  let disconnect: Release | undefined;

  function invalidate(entry: Entry) {
    entry.revision++;
    entry.release?.();
    if (!pending.size) queueMicrotask(flush);
    pending.add(entry);
  }
  function refresh(name?: string, id?: string) {
    for (const entry of active.values())
      if (
        (name === undefined || entry.query.name === name) &&
        (id === undefined || entry.id === id)
      )
        invalidate(entry);
  }

  function flush() {
    if (!pending.size || binding.signal.aborted) return;
    const entries = [...pending];
    pending.clear();
    const controller = new AbortController();
    const interested = new Set(entries);
    const batch = entries.map((entry) => {
      const revision = entry.revision;
      entry.release = () => {
        if (interested.delete(entry) && !interested.size) controller.abort();
      };
      return { entry, revision };
    });
    const replies = Promise.all(
      entries.map(async (entry) => {
        if (entry.input) {
          try {
            await validate(
              entry.input,
              entry.query.args.at(-1),
              "Invalid state input",
            );
          } catch (error) {
            if (interested.delete(entry)) {
              entry.release = undefined;
              notify(entry, failure(error));
            }
          }
        }
      }),
    ).then(async () => {
      controller.signal.throwIfAborted();
      const queries = entries
        .filter((entry) => interested.has(entry))
        .map((entry) => entry.query);
      const results = queries.length
        ? await binding.read(queries, controller.signal)
        : [];
      const byKey = new Map(results.map((item) => [item.key, item]));
      if (byKey.size !== results.length)
        throw Error("Duplicate state response key");
      return byKey;
    });
    for (const { entry, revision } of batch) {
      const publish = (value: Snapshot<unknown>) => {
        if (revision !== entry.revision || !interested.delete(entry)) return;
        entry.release = undefined;
        notify(entry, value);
      };
      void replies
        .then(async (results) => {
          if (!interested.has(entry)) return;
          const reply = results.get(entry.query.key);
          if (!reply)
            throw Error("Missing state response for " + entry.query.name);
          if ("error" in reply) throw Error(reply.error);
          const data = await validate(
            entry.output,
            reply.data,
            "Invalid state response",
          );
          publish({ status: "ready", data });
        })
        .catch((error) => publish(failure(error)));
    }
  }

  function stop(entry: Entry) {
    active.delete(entry.query.key);
    pending.delete(entry);
    entry.revision++;
    entry.release?.();
    entry.release = undefined;
    const name = entry.query.name;
    if (![...active.values()].some((item) => item.query.name === name)) {
      watches.get(name)?.();
      watches.delete(name);
    }
    if (!active.size) {
      disconnect?.();
      disconnect = undefined;
    }
    notify(entry, loading);
    entry.listeners.clear();
  }
  binding.signal.addEventListener(
    "abort",
    () => {
      for (const entry of [...active.values()]) stop(entry);
    },
    { once: true },
  );

  function observe(
    name: string,
    input: Schema | undefined,
    output: Schema,
    args: unknown[],
    id?: string,
  ): Observation<unknown> {
    const key = canonical([name, args]);
    const existing = active.get(key);
    if (existing) return existing.store;
    const [, snapshot] = JSON.parse(key) as [string, unknown[]];
    const query = { key, name, args: snapshot };
    const store: Observation<unknown> = {
      getSnapshot: () => active.get(key)?.snapshot ?? loading,
      subscribe(listener) {
        if (binding.signal.aborted) return () => {};
        const current = active.get(key);
        if (current && current !== entry)
          return current.store.subscribe(listener);
        const registered = () => listener();
        entry.listeners.add(registered);
        if (!current) {
          active.set(key, entry);
          try {
            disconnect ??= binding.reconnect(() => refresh());
            if (!watches.has(name))
              watches.set(
                name,
                binding.watch(name, (target) => refresh(name, target)),
              );
            invalidate(entry);
          } catch (error) {
            stop(entry);
            throw error;
          }
        }
        return () => {
          if (entry.listeners.delete(registered) && !entry.listeners.size)
            stop(entry);
        };
      },
    };
    const entry: Entry = {
      query,
      input,
      id,
      output,
      store,
      listeners: new Set(),
      revision: 0,
      snapshot: loading,
    };
    return store;
  }

  const projected: Record<
    string,
    (...args: unknown[]) => Observation<unknown>
  > = {};
  for (const [name, member] of Object.entries(service.members)) {
    if (member.kind !== "state") continue;
    projected[name] = (...args) => {
      if (
        args.length !==
        Number(Boolean(member.id)) + Number(Boolean(member.input))
      )
        throw Error("Unexpected number of state arguments");
      const id = member.id ? args[0] : undefined;
      if (member.id) validateId(member.id, id);
      return observe(
        name,
        member.input,
        member.output,
        args,
        typeof id === "string" ? id : undefined,
      );
    };
  }
  return Object.freeze(projected) as unknown as Projection<S>;
}
