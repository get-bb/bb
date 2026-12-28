// Runs @get-bb/plugin server entries. The bb server and the test host both use
// this file, so a plugin behaves the same in both.
import { canonicalPluginReadInput, type JsonValue } from "@bb/domain";
import {
  failedSnapshot,
  type Observable,
  type StreamSnapshot,
} from "../client.js";
import {
  experimental_PluginRpcCallError as RpcError,
  type PluginAccess,
  type PluginRpcContract,
} from "../rpc-contract.js";
import { scoped, wireInput } from "../service.js";
import {
  aliased,
  contextKey,
  envelope,
  onceOf,
  rpcContract,
  stateTag,
  valueTags,
  wireMethod,
  type GraphMember,
  type GraphService,
} from "./graph-contract.js";
import { publishedSchema } from "./published-schema.js";
import { readTags, streamKeys } from "./read-tags.js";
import { describeRpcError, validateRpcValue } from "./rpc-validation.js";

export interface GraphEntry {
  readonly apiVersion: "plugin.1";
  readonly runtime: "server";
  readonly inject: readonly GraphService[];
  readonly optional: readonly GraphService[];
  readonly provides: readonly GraphService[];
  readonly settings: Readonly<Record<string, unknown>>;
  /** The bb experiment that has to be on for the entry to run. */
  readonly experiment?: string;
  apply(ctx: object): void | Promise<void>;
}

/** What bb runs in place of an entry whose experiment is off: a plugin that adds nothing. */
export function withoutExperiment(entry: GraphEntry): GraphEntry {
  return {
    apiVersion: entry.apiVersion,
    runtime: entry.runtime,
    inject: [],
    optional: [],
    provides: [],
    settings: {},
    apply() {},
  };
}

export function isGraphEntry(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    "apiVersion" in value &&
    typeof value.apiVersion === "string" &&
    value.apiVersion.startsWith("plugin.")
  );
}
function isService(value: unknown): value is GraphService {
  return (
    value !== null &&
    typeof value === "object" &&
    "id" in value &&
    typeof value.id === "string" &&
    "on" in value &&
    (!("version" in value) || typeof value.version === "string") &&
    "members" in value &&
    value.members !== null &&
    typeof value.members === "object"
  );
}
export function parseGraphEntry(value: unknown, runtime: string): GraphEntry {
  const entry = value as Record<string, unknown>;
  if (entry.apiVersion !== "plugin.1")
    throw new Error(
      `This plugin needs a newer version of bb (${String(entry.apiVersion)})`,
    );
  if (entry.runtime !== runtime)
    throw new Error(
      `Expected a ${runtime} entry. Import definePlugin from "@get-bb/plugin/${runtime}".`,
    );
  for (const key of ["inject", "optional", "provides"])
    if (!Array.isArray(entry[key]) || !entry[key].every(isService))
      throw new Error(`Invalid plugin definition: ${key}`);
  if (typeof entry.apply !== "function")
    throw new Error("Invalid plugin definition: apply");
  if (entry.experiment !== undefined && typeof entry.experiment !== "string")
    throw new Error("Invalid plugin definition: experiment");
  return value as GraphEntry;
}

/** Stops waiting when the signal ends, even for a provider that does not watch it. */
async function untilAborted<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T | undefined> {
  let stop = () => {};
  const ended = new Promise<undefined>((resolve) => {
    stop = () => resolve(undefined);
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([work, ended]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export interface GraphCaller {
  readonly plugin: string;
  readonly signal: AbortSignal;
}
type Run = (label: string, run: () => unknown) => Promise<unknown>;
/** Whoever holds a client: a plugin, or one optional setup inside it. */
export interface Consumer extends GraphCaller {
  /** Sorts hook listeners: install time, then plugin id. */
  readonly order: string;
  /** Whether this version is the one in use. Nothing is delivered before that. */
  live(): boolean;
  invoke: Run;
  /** Subscribes to an event or hook that core still dispatches itself. */
  native?(
    service: GraphService,
    member: string,
    listener: Listener,
    options: object | undefined,
    signal: AbortSignal,
  ): () => void;
}
type Listener = (...args: never[]) => unknown;

export interface GraphProvider {
  readonly service: GraphService;
  client(consumer: Consumer): object;
  listen(
    member: string,
    consumer: Consumer,
    listener: Listener,
    options: object | undefined,
    signal: AbortSignal,
  ): () => void;
}
/** Whom running code works for. Nobody when a plugin works on its own. */
export interface GraphActor {
  readonly user: string | null;
  readonly thread: string | null;
}
export interface RpcCall extends GraphCaller, GraphActor {}
const nobody: GraphActor = { user: null, thread: null };
export interface GraphPublication {
  readonly description?: string;
  readonly contract: PluginRpcContract;
  /** V1 methods that other plugins find by name instead of by plugin. */
  readonly discoverable: ReadonlySet<string>;
  readonly handlers: Readonly<
    Record<string, (input: unknown, call: RpcCall) => Promise<unknown>>
  >;
  /** Work that runs only while somebody follows a value, by RPC method. */
  readonly watches: Readonly<
    Record<
      string,
      {
        readonly input: Endpoint["input"];
        /** Followed one key at a time. */
        readonly keyed: boolean;
        initialRefresh(): boolean;
        start(packed: unknown, scope: WatchScope): void | (() => void);
      }
    >
  >;
}
interface WatchScope {
  readonly signal: AbortSignal;
  refresh(): void;
}
interface WatchedState {
  read: Listener;
  initialRefresh?: boolean;
  watch(...args: unknown[]): void | (() => void);
}
function watched(value: unknown): value is WatchedState {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof Reflect.get(value, "read") === "function" &&
    typeof Reflect.get(value, "watch") === "function"
  );
}
export interface ProviderEnv {
  readonly plugin: string;
  readonly signal: AbortSignal;
  live(): boolean;
  invoke: Run;
  /** Runs now if this version is live, else once it is. Never if it was replaced. */
  whenLive(run: () => void): void;
  /** Tell remote followers of these tags to read again. */
  invalidate(tags: string[]): void;
  /** Send an event to the app. Only the owner of the bb gets it without `access`. */
  publish(channel: string, payload: JsonValue, access?: PluginAccess): void;
  /** Whom the running code works for. */
  actor?(): GraphActor;
  /** Run something as the plugin's own work, not for whoever called it. */
  own?<T>(run: () => T): T;
}

export function serviceStopped(id: string): Error {
  return new Error(`"${id}" stopped`);
}
function check(id: string, signals: readonly AbortSignal[]) {
  if (signals.some((signal) => signal.aborted)) throw serviceStopped(id);
}
async function validate(
  service: GraphService,
  member: string,
  schema: Parameters<typeof validateRpcValue>[0],
  value: unknown,
  phase: "input" | "output",
) {
  return validateRpcValue(schema, value, phase, (error) => {
    throw new RpcError({
      ...error,
      message: `${service.id}.${member}: ${describeRpcError(error)}`,
    });
  });
}

function idKey(id: unknown, name: string) {
  return canonicalPluginReadInput(wireInput({ id }, name));
}

function followed(
  read: () => Promise<unknown>,
  watch: (changed: () => void) => () => void,
  lifetime: AbortSignal,
): Observable<StreamSnapshot<unknown>> & PromiseLike<unknown> {
  let snapshot: StreamSnapshot<unknown> = { status: "loading" };
  const listeners = new Set<() => void>();
  let session: AbortController | undefined;
  let release: (() => void) | undefined;
  let reading = false;
  let again = false;
  function stop() {
    lifetime.removeEventListener("abort", stop);
    release?.();
    release = undefined;
    session?.abort();
    session = undefined;
    listeners.clear();
    snapshot = { status: "loading" };
  }
  async function load(current: AbortController) {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      do {
        again = false;
        let next: StreamSnapshot<unknown>;
        try {
          next = { status: "ready", data: await read() };
        } catch (error) {
          next = failedSnapshot(
            error instanceof Error ? error : new Error(String(error)),
            snapshot,
          );
        }
        if (current.signal.aborted) break;
        snapshot = next;
        for (const listener of [...listeners]) listener();
      } while (again);
    } finally {
      reading = false;
    }
    // A new session started while the old one was still reading.
    if (session && session !== current) void load(session);
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      if (lifetime.aborted) return () => {};
      const entry = () => listener();
      listeners.add(entry);
      if (!session) {
        const current = (session = new AbortController());
        lifetime.addEventListener("abort", stop, { once: true });
        release = watch(() => void load(current));
        void load(current);
      }
      return () => {
        if (listeners.delete(entry) && !listeners.size) stop();
      };
    },
    then: (resolve, reject) => read().then(resolve, reject),
  };
}

/** The JSON Schemas of what a caller passes and gets, where the validator has them. */
export function publishedMember({ input, output, payload }: GraphMember) {
  const json = (
    schema: Endpoint["input"] | undefined,
    direction: "input" | "output",
  ) => {
    if (schema === undefined) return null;
    try {
      return publishedSchema(schema, direction);
    } catch {
      return null;
    }
  };
  return {
    input: json(input, "input"),
    output: json(output ?? payload, "output"),
  };
}

type Endpoint = PluginRpcContract[string];
const aliasOf = (alias: NonNullable<GraphMember["alias"]>) =>
  typeof alias === "string" ? alias : alias.method;

/** Turn an implementation into something other plugins can call and follow. */
export function createProvider(
  service: GraphService,
  implementation: unknown,
  env: ProviderEnv,
) {
  const followers = new Map<
    string,
    Set<{
      key: string;
      id: string | undefined;
      keys: readonly string[] | undefined;
      tags: readonly string[];
      changed(): void;
    }>
  >();
  const listeners = new Map<
    string,
    Set<{ consumer: Consumer; listener: Listener; signal: AbortSignal }>
  >();
  const callers = new Map<string, object>();
  const own = <T>(run: () => T): T => (env.own ? env.own(run) : run());
  const answersV1 = Object.values(service.members).some(
    ({ alias }) => alias !== undefined,
  );

  function accept(value: unknown): object {
    if (value === null || typeof value !== "object")
      throw new TypeError(`"${service.id}" needs an object of its members`);
    if (service.core) return value;
    for (const [name, member] of Object.entries(service.members)) {
      const own: unknown = Reflect.get(value, name);
      const missing =
        member.kind === "local"
          ? own === undefined
          : (member.kind === "method" || member.kind === "state") &&
            typeof own !== "function" &&
            !(member.kind === "state" && watched(own));
      if (missing)
        throw new TypeError(`"${service.id}.${name}" is not implemented`);
    }
    return value;
  }
  const shared =
    typeof implementation === "function" ? undefined : accept(implementation);
  function implementationFor(caller: GraphCaller) {
    return (
      shared ??
      accept(Reflect.apply(implementation as Listener, undefined, [caller]))
    );
  }

  async function run(
    target: object,
    name: string,
    member: GraphMember,
    value: unknown,
    call: RpcCall,
  ) {
    const answer: unknown = Reflect.get(target, name);
    const [fn, self] = watched(answer)
      ? [answer.read, answer]
      : [answer as Listener, target];
    return env.invoke(`${service.id}.${name}`, () =>
      Reflect.apply(fn, self, [...envelope(member).unpack(value), call]),
    );
  }
  function startWatch(
    target: object,
    name: string,
    member: GraphMember,
    packed: unknown,
    scope: WatchScope,
  ) {
    const state: unknown = Reflect.get(target, name);
    if (!watched(state)) return undefined;
    // Its followers can be different people.
    if (!member.keyTags)
      return own(() =>
        state.watch(...envelope(member).unpack(packed), scope),
      );
    const stops = streamKeys(packed as JsonValue).map((key) =>
      own(() => state.watch(key, scope)),
    );
    return () => {
      for (const stop of stops) stop?.();
    };
  }
  async function call(
    target: object,
    name: string,
    member: GraphMember,
    args: readonly unknown[],
    consumer: Consumer,
    seen?: (packed: unknown, value: unknown) => void,
  ) {
    const { input, output, arity, pack } = envelope(member);
    const lifetimes = [consumer.signal, env.signal];
    check(service.id, lifetimes);
    const signal = scoped(
      AbortSignal.any(lifetimes),
      args[arity] as { signal?: AbortSignal } | undefined,
    );
    const value = await validate(service, name, input, pack(args), "input");
    signal.throwIfAborted();
    const result = await untilAborted(
      run(target, name, member, value, {
        plugin: consumer.plugin,
        signal,
        ...(env.actor?.() ?? nobody),
      }),
      signal,
    );
    check(service.id, lifetimes);
    signal.throwIfAborted();
    const checked = await validate(service, name, output, result, "output");
    seen?.(value, checked);
    return member.output ? checked : undefined;
  }

  function client(consumer: Consumer): object {
    const target = implementationFor({
      plugin: consumer.plugin,
      signal: consumer.signal,
    });
    if (service.core) return target;
    const members: Record<string, unknown> = {};
    for (const [name, member] of Object.entries(service.members)) {
      if (member.kind === "method")
        members[name] = (...args: unknown[]) =>
          call(target, name, member, args, consumer);
      else if (member.kind === "state")
        members[name] = (...args: unknown[]) => {
          const { arity, input, pack } = envelope(member);
          const key = canonicalPluginReadInput(wireInput(pack(args), name));
          const id = arity > 1 ? idKey(args[0], name) : undefined;
          const entry = {
            key,
            id,
            keys: member.keyTags && streamKeys(wireInput(pack(args), name)),
            tags: [] as readonly string[],
            changed: () => {},
          };
          return followed(
            () =>
              call(target, name, member, args, consumer, (packed, value) => {
                entry.tags = [
                  ...valueTags(member, packed, value),
                  ...(entry.keys ?? []).flatMap((key) => [
                    ...member.keyTags!(key),
                  ]),
                ];
              }),
            (changed) => {
              entry.changed = changed;
              const group = followers.get(name) ?? new Set();
              followers.set(name, group.add(entry));
              const watching = new AbortController();
              if (watched(Reflect.get(target, name)))
                void validate(service, name, input, pack(args), "input")
                  .then((packed) => {
                    const { signal } = watching;
                    if (signal.aborted) return;
                    const scope = { signal, refresh: changed };
                    const cleanup = startWatch(
                      target,
                      name,
                      member,
                      packed,
                      scope,
                    );
                    if (cleanup)
                      signal.addEventListener("abort", cleanup, { once: true });
                  })
                  // The read reports a wrong input. A watch that fails is a missing refresh.
                  .catch(() => {});
              return () => {
                group.delete(entry);
                watching.abort();
              };
            },
            AbortSignal.any([consumer.signal, env.signal]),
          );
        };
      else if (member.kind === "local") {
        const own: unknown = Reflect.get(target, name);
        members[name] = typeof own === "function" ? own.bind(target) : own;
      }
    }
    return Object.freeze(members);
  }

  function owned(name: string, kind: GraphMember["kind"]): GraphMember {
    const member = Object.hasOwn(service.members, name)
      ? service.members[name]
      : undefined;
    if (member?.kind !== kind)
      throw new Error(`"${service.id}" has no ${kind} named "${name}"`);
    return member;
  }
  function active(name: string) {
    return [...(listeners.get(name) ?? [])]
      .filter(({ consumer, signal }) => !signal.aborted && consumer.live())
      .sort((a, b) =>
        a.consumer.order < b.consumer.order
          ? -1
          : a.consumer.order > b.consumer.order
            ? 1
            : 0,
      );
  }

  type Answering = ReturnType<typeof active>[number];
  const id = (name: string) => `${service.id}/${name}`;
  function asked(name: string, waterfall: boolean): GraphMember {
    const member = owned(name, "hook");
    if ((member.waterfall ?? false) !== waterfall)
      throw new Error(
        waterfall
          ? `"${id(name)}" is not a waterfall. Declare it with hook({ waterfall: true, … }).`
          : `"${id(name)}" is a waterfall, so ask it with waterfall().`,
      );
    return member;
  }
  /** Whether the listener stopped since the question started. */
  const gone = ({ consumer, signal }: Answering) =>
    signal.aborted || !consumer.live();
  const answerOf = (name: string, member: GraphMember, answer: unknown) =>
    member.output
      ? validate(service, name, member.output, answer, "output")
      : answer;
  async function ask(
    name: string,
    member: GraphMember,
    { consumer, listener }: Answering,
    input: unknown,
    ...next: (() => Promise<unknown>)[]
  ): Promise<unknown> {
    const value = member.input
      ? await validate(service, name, member.input, input, "input")
      : input;
    const answer = await consumer.invoke(id(name), () =>
      Reflect.apply(listener, undefined, [value, ...next]),
    );
    return answerOf(name, member, answer);
  }

  const provider: GraphProvider = {
    service,
    client,
    listen(name, consumer, listener, _options, signal) {
      const entry = { consumer, listener, signal };
      const group = listeners.get(name) ?? new Set();
      listeners.set(name, group.add(entry));
      const stop = () => {
        group.delete(entry);
        signal.removeEventListener("abort", stop);
      };
      signal.addEventListener("abort", stop, { once: true });
      return stop;
    },
  };
  /** What `ctx.provide` returns to the author. */
  const provided = Object.freeze({
    async emit(name: string, payload: unknown) {
      const member = owned(name, "event");
      if (env.signal.aborted) return;
      let value = payload;
      let raw: JsonValue | undefined;
      if (member.payload) {
        raw = wireInput(payload, name);
        value = await validate(service, name, member.payload, raw, "input");
      }
      const deliver = async () => {
        if (raw !== undefined) {
          env.publish(wireMethod(service.id, name), raw, member.access);
          if (typeof member.alias === "string")
            env.publish(member.alias, raw, member.access);
        }
        await Promise.allSettled(
          active(name).map(({ consumer, listener }) =>
            own(() =>
              consumer.invoke(`${service.id}/${name}`, () =>
                Reflect.apply(listener, undefined, [value]),
              ),
            ),
          ),
        );
      };
      if (env.live()) return deliver();
      // Too early: sent once this version is live. Replaced: never sent.
      env.whenLive(() => void deliver());
    },
    listeners(name: string) {
      const member = asked(name, false);
      return Object.freeze(
        active(name).map(({ consumer, listener }) =>
          Object.assign(
            async (input: unknown) => {
              const value = member.input
                ? await validate(service, name, member.input, input, "input")
                : input;
              const answer = await own(() =>
                consumer.invoke(`${service.id}/${name}`, () =>
                  Reflect.apply(listener, undefined, [value]),
                ),
              );
              return member.output
                ? validate(service, name, member.output, answer, "output")
                : answer;
            },
            { plugin: consumer.plugin },
          ),
        ),
      );
    },
    async serial(name: string, input: unknown) {
      const member = asked(name, false);
      for (const entry of active(name)) {
        if (gone(entry)) continue;
        const answer = await ask(name, member, entry, input);
        if (answer !== null && answer !== undefined) return answer;
      }
      return undefined;
    },
    async parallel(name: string, input: unknown) {
      const member = asked(name, false);
      const results = await Promise.allSettled(
        active(name).map((entry) => ask(name, member, entry, input)),
      );
      const errors = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason as unknown] : [],
      );
      if (errors.length)
        throw new AggregateError(
          errors,
          `${errors.length} of ${results.length} listeners of "${id(name)}" failed`,
        );
      return results.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      );
    },
    async waterfall(name: string, input: unknown, last: () => unknown) {
      const member = asked(name, true);
      const entries = active(name);
      async function from(place: number): Promise<unknown> {
        const entry = entries[place];
        if (!entry) return answerOf(name, member, await last());
        if (gone(entry)) return from(place + 1);
        let called = false;
        return ask(name, member, entry, input, async () => {
          if (called) throw new Error(`"${id(name)}": next() ran twice`);
          called = true;
          return from(place + 1);
        });
      }
      return from(0);
    },
    refresh(name: string, ...at: unknown[]) {
      const member = owned(name, "state");
      // Followers read again when a version goes live, so there is nobody to tell yet.
      if (env.signal.aborted || !env.live()) return;
      const wire = wireMethod(service.id, name);
      const { arity, pack } = envelope(member);
      // An id without an input stands for every value under that id.
      const one =
        arity > 0 && at[0] !== undefined
          ? wireInput(pack(at.slice(0, arity)), name)
          : undefined;
      const followed = [...(followers.get(name) ?? [])];
      if (member.keyTags && one !== undefined) {
        const keys = streamKeys(one);
        const methods = [
          wire,
          ...(member.alias ? [aliasOf(member.alias)] : []),
        ];
        env.invalidate(
          methods.flatMap((method) => readTags(method, { keyed: true }, one)),
        );
        for (const follower of followed)
          if (follower.keys?.some((key) => keys.includes(key)))
            follower.changed();
        return;
      }
      env.invalidate(
        one === undefined ? ["stream:" + wire] : readTags(wire, {}, one),
      );
      const key = one === undefined ? undefined : canonicalPluginReadInput(one);
      for (const follower of followed)
        if (key === undefined || follower.key === key || follower.id === key)
          follower.changed();
    },
    refreshTags(tags: readonly string[]) {
      if (env.signal.aborted || !env.live() || !tags.length) return;
      const names = new Set(tags);
      // V1 clients follow the plain names from their own copy of the contract.
      env.invalidate(
        [...names].flatMap((tag) =>
          answersV1
            ? [stateTag(service.id, tag), tag]
            : stateTag(service.id, tag),
        ),
      );
      for (const group of followers.values())
        for (const follower of [...group])
          if (follower.tags.some((tag) => names.has(tag))) follower.changed();
    },
  });

  const contract: Record<string, Endpoint> = {};
  const discoverable = new Set<string>();
  const handlers: Record<
    string,
    (input: unknown, call: RpcCall) => Promise<unknown>
  > = {};
  const watches: Record<string, GraphPublication["watches"][string]> = {};
  if (!service.core)
    for (const [wire, endpoint] of Object.entries(rpcContract(service))) {
      const name = wire.slice(wire.lastIndexOf(".") + 1);
      const member = service.members[name]!;
      const targetFor = (plugin: string) => {
        let target = shared ?? callers.get(plugin);
        if (!target) {
          target = implementationFor({ plugin, signal: env.signal });
          callers.set(plugin, target);
        }
        return target;
      };
      const handle = async (value: unknown, call: RpcCall) => {
        const target = targetFor(call.plugin);
        const result = await run(target, name, member, value, call);
        return member.output ? result : null;
      };
      const publish = (method: string, answers: Endpoint) => {
        contract[method] = answers;
        handlers[method] = handle;
        // A provider made for each caller is asked when the first follower arrives.
        if (
          member.kind === "state" &&
          (!shared || watched(Reflect.get(shared, name)))
        )
          watches[method] = {
            input: answers.input,
            keyed: member.keyTags !== undefined,
            initialRefresh: () => {
              const own: unknown = Reflect.get(targetFor("bb"), name);
              return !watched(own) || own.initialRefresh !== false;
            },
            start: (packed, scope) =>
              startWatch(targetFor("bb"), name, member, packed, scope),
          };
      };
      publish(wire, endpoint);
      if (member.alias !== undefined) {
        const alias =
          typeof member.alias === "string"
            ? { method: member.alias }
            : member.alias;
        publish(
          alias.method,
          aliased(alias, member, endpoint, publishedSchema),
        );
        if (alias.discoverable) discoverable.add(alias.method);
      }
    }
  return {
    provider,
    provided,
    publication: {
      ...(service.description === undefined
        ? {}
        : { description: service.description }),
      contract,
      discoverable,
      handlers,
      watches,
    },
  };
}

export interface ServerEnv extends ProviderEnv, Consumer {
  readonly log: object;
  readonly settings: object;
  saveSettings(values: Readonly<Record<string, unknown>>): Promise<void>;
  onSettingsChange(listener: () => void | Promise<void>): () => void;
  /** The active provider, seen from the version that is being prepared. */
  resolve(service: GraphService): GraphProvider;
  /** Run a setup each time every service is available. The signal ends when one goes. */
  observe(
    services: readonly GraphService[],
    run: (
      signal: AbortSignal,
      resolve: (service: GraphService) => GraphProvider,
    ) => void,
  ): () => void;
  publishService(provider: GraphProvider, publication: GraphPublication): void;
  onStop(cleanup: () => void | Promise<void>): void;
}
type Cleanup = () => void | Promise<void>;

function bindServices(
  services: readonly GraphService[],
  consumer: Consumer,
  resolve: (service: GraphService) => GraphProvider,
) {
  const clients: Record<string, object> = {};
  const events = new Map<string, { provider: GraphProvider; member: string }>();
  for (const service of services) {
    const provider = resolve(service);
    clients[contextKey(service.id)] = provider.client(consumer);
    for (const [name, { kind }] of Object.entries(service.members))
      if (kind === "event" || kind === "hook")
        events.set(`${service.id}/${name}`, { provider, member: name });
    if (service.on === "host")
      events.set(`${service.id}/exited`, { provider, member: "exited" });
  }
  function on(name: string, listener: unknown, options?: unknown) {
    if (consumer.signal.aborted)
      throw new Error(`ctx.on("${name}") ran after this version stopped`);
    const event = events.get(name);
    if (!event)
      throw new Error(
        `Cannot listen to "${name}". Add the service that declares it to inject.`,
      );
    if (typeof listener !== "function")
      throw new TypeError(`ctx.on("${name}") needs a function`);
    const { signal: given, ...rest } = (options ?? {}) as {
      signal?: AbortSignal;
    };
    const stop = new AbortController();
    const signal = AbortSignal.any([
      consumer.signal,
      stop.signal,
      ...(given ? [given] : []),
    ]);
    const release = event.provider.listen(
      event.member,
      consumer,
      listener as Listener,
      Object.keys(rest).length ? rest : undefined,
      signal,
    );
    return () => {
      release();
      stop.abort();
    };
  }
  return { clients, on, once: onceOf(on) };
}

const inspected = new Set(["then", "toJSON", "constructor", "nodeType"]);
function strict<T extends object>(ctx: T): T {
  return new Proxy(Object.freeze(ctx), {
    get(target, key) {
      if (typeof key === "string" && !(key in target) && !inspected.has(key))
        throw new Error(
          `ctx.${key} is not available. Add its contract to inject.`,
        );
      return Reflect.get(target, key);
    },
  });
}

export async function applyGraphEntry(
  entry: GraphEntry,
  env: ServerEnv,
): Promise<void> {
  let registering = true;
  const provided = new Set<string>();
  function effect(start: () => Cleanup | void, signal: AbortSignal) {
    if (typeof start !== "function")
      throw new TypeError("ctx.effect needs a function");
    env.whenLive(() => {
      if (signal.aborted) return;
      const cleanup: unknown = start();
      if (cleanup instanceof Promise) {
        void cleanup.catch(() => {});
        throw new TypeError(
          "ctx.effect must return its cleanup right away, not a promise",
        );
      }
      if (typeof cleanup !== "function") return;
      let done = false;
      const once = async () => {
        if (done) return;
        done = true;
        await (cleanup as Cleanup)();
      };
      env.onStop(once);
      // An optional setup can end long before the plugin does.
      if (signal !== env.signal)
        signal.addEventListener(
          "abort",
          () => void env.invoke("effect cleanup", once).catch(() => {}),
          { once: true },
        );
    });
  }
  const { clients, on, once } = bindServices(entry.inject, env, env.resolve);
  const optional = new Set(entry.optional.map(({ id }) => id));
  const ctx = {
    ...clients,
    pluginId: env.plugin,
    signal: env.signal,
    log: env.log,
    settings: env.settings,
    saveSettings: env.saveSettings,
    onSettingsChange: env.onSettingsChange,
    on,
    once,
    provide(service: GraphService, implementation: unknown) {
      if (!registering)
        throw new Error(`"${service.id}" must be provided during apply`);
      if (!entry.provides.some(({ id }) => id === service.id))
        throw new Error(`"${service.id}" is not listed in provides`);
      if (provided.has(service.id))
        throw new Error(`"${service.id}" is already provided`);
      const made = createProvider(service, implementation, env);
      env.publishService(made.provider, made.publication);
      provided.add(service.id);
      return made.provided;
    },
    effect: (start: () => Cleanup | void) => effect(start, env.signal),
    ownWork(run: () => unknown) {
      if (typeof run !== "function")
        throw new TypeError("ctx.ownWork needs a function");
      return env.own ? env.own(run) : run();
    },
    inject(services: readonly GraphService[], setup: Listener) {
      for (const { id } of services)
        if (!optional.has(id))
          throw new Error(`"${id}" is not listed in optional`);
      return env.observe(services, (signal, resolve) => {
        const child = bindServices(
          services,
          {
            plugin: env.plugin,
            order: env.order,
            signal,
            live: () => env.live(),
            invoke: env.invoke,
            ...(env.native ? { native: env.native.bind(env) } : {}),
          },
          resolve,
        );
        const cleanup: unknown = Reflect.apply(setup, undefined, [
          strict({
            ...child.clients,
            signal,
            on: child.on,
            once: child.once,
            effect: (start: () => Cleanup | void) => effect(start, signal),
          }),
        ]);
        if (cleanup instanceof Promise) {
          void cleanup.catch(() => {});
          throw new TypeError("ctx.inject needs a synchronous setup");
        }
        if (typeof cleanup === "function") {
          const stop = () =>
            void env
              .invoke("optional service cleanup", () => cleanup())
              .catch(() => {});
          if (signal.aborted) stop();
          else signal.addEventListener("abort", stop, { once: true });
        }
      });
    },
  };
  try {
    await entry.apply(strict(ctx));
  } finally {
    registering = false;
  }
  const missing = entry.provides.find(({ id }) => !provided.has(id));
  if (missing)
    throw new Error(
      `"${missing.id}" is listed in provides, but apply never provided it`,
    );
}
