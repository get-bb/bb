import type { InferOutput } from "valibot";
import {
  defineService,
  local,
  describeServices,
  type Member,
  type Service,
  type Manifest,
} from "./contract.js";
import type { Cleanup, ReadBase } from "./context.js";
import { canonical } from "./canonical.js";
import type {
  Caller,
  ServiceImplementation,
  ServiceClient,
} from "./surface.js";
import { validateArguments } from "./execute.js";
import { machineMethod, machineRequest, machineSignature } from "./machine.js";
import type { Schema, Input } from "./schema.js";

export interface WorkerLease {
  dispose(): Promise<void>;
}
export interface WatchOptions {
  readonly rootPath: string;
  readonly ignoredPaths?: readonly string[];
  readonly debounceMs?: number;
  readonly maxWaitMs?: number;
}
export type WatchEvent =
  | {
      readonly kind: "changed";
      readonly changes: readonly {
        readonly path: string;
        readonly type: "create" | "update" | "delete";
      }[];
    }
  | { readonly kind: "rescan-required" }
  | { readonly kind: "watch-error"; readonly message: string };
export type WatchListener = (event: WatchEvent) => void | Promise<void>;
export interface HostCaller extends Caller {
  watch(options: WatchOptions, listener: WatchListener): Promise<WorkerLease>;
  retainWorker(): WorkerLease;
}
type Operation = Extract<Member, { kind: "method" | "state" }>;
type EventName<S extends Service> = Exclude<
  {
    [K in keyof S["members"]]: S["members"][K] extends { kind: "event" }
      ? K
      : never;
  }[keyof S["members"]] &
    string,
  "exited"
>;
type Emitter<S extends Service> =
  EventName<S> extends never
    ? void
    : {
        emit<K extends EventName<S>>(
          name: K,
          value: S["members"][K] extends { input: infer D extends Schema }
            ? Input<D>
            : never,
        ): Promise<void>;
      };
type Machine = Service<
  string,
  Readonly<Record<string, Operation | Extract<Member, { kind: "event" }>>>,
  "host"
>;
export const WorkerPaths = defineService(
  "storage/paths",
  {
    data: local<() => string>(),
    temp: local<() => string>(),
  },
  { on: "host" },
);
type Imports = readonly [] | readonly [typeof WorkerPaths];
type Bindings<I extends Imports> = I extends readonly []
  ? {}
  : { readonly storagePaths: ServiceClient<typeof WorkerPaths> };
export type Context<
  P extends readonly Machine[],
  I extends Imports = readonly [],
> = Pick<ReadBase<[]>, "signal" | "pluginId" | "log"> &
  Bindings<I> & {
    provide<S extends P[number]>(
      service: S,
      implementation: ServiceImplementation<NoInfer<S>, HostCaller>,
    ): Emitter<S>;
    effect(start: () => Cleanup | void): void;
  };
export interface Definition {
  readonly services: Manifest;
}

interface Invocation {
  readonly signal: AbortSignal;
  readonly lifecycle: { readonly signal: AbortSignal };
  readonly experimental_paths: {
    readonly dataDir: string;
    readonly tempDir: string;
  };
  experimental_watch: HostCaller["watch"];
  experimental_emitSignal(name: string, payload: unknown): Promise<void>;
  experimental_retainWorker(): WorkerLease;
}
type Handler = (
  request: InferOutput<typeof machineRequest>,
  call: Invocation,
) => Promise<unknown>;
type Method = (this: HostCaller, ...args: unknown[]) => unknown;

function wireOutput(schema: Schema): Schema {
  return {
    "~standard": {
      version: 1,
      vendor: "bb",
      async validate(value) {
        const result = await schema["~standard"].validate(value);
        return result.issues ? { issues: result.issues } : { value };
      },
    },
  };
}

export function definePlugin<
  const P extends readonly Machine[],
  const I extends Imports = readonly [],
>(definition: {
  readonly provides: P;
  readonly inject?: I;
  apply(ctx: Context<P, I>): void;
}): Definition {
  const { apply } = definition;
  const provides = [...definition.provides];
  if (
    !provides.length ||
    new Set(provides.map((service) => service.id)).size !== provides.length
  )
    throw Error("Expected distinct machine services");
  const services = describeServices({ provides, inject: definition.inject });
  const pathsRequested = services.inject.length > 0;
  if (
    pathsRequested &&
    canonical(services.inject) !==
      canonical(describeServices({ inject: [WorkerPaths] }).inject)
  )
    throw Error("Expected only worker-local imports");
  const signature = machineSignature(services);
  const controller = new AbortController();
  const cleanups: Cleanup[] = [];
  const leases = new Set<WorkerLease>();
  let owner: string | undefined;
  let closing: Promise<void> | undefined;
  const methods = new Map<string, Method>();

  function dispose() {
    return (closing ??= Promise.resolve().then(async () => {
      controller.abort();
      const errors: unknown[] = [];
      for (const release of [
        ...cleanups.reverse(),
        ...Array.from(leases, (lease) => () => lease.dispose()),
      ]) {
        try {
          await release();
        } catch (error) {
          errors.push(error);
        }
      }
      methods.clear();
      if (errors.length)
        throw new AggregateError(errors, "Worker cleanup failed");
    }));
  }

  function mount(
    pluginId: string,
    signal: AbortSignal,
    invocation: Invocation,
  ) {
    const paths = invocation.experimental_paths;
    const publish = invocation.experimental_emitSignal;
    const starts: Array<() => Cleanup | void> = [];
    let preparing = true;
    const check = () => {
      signal.throwIfAborted();
      if (!preparing) throw Error("Worker setup is closed");
    };
    try {
      const get = (path: string, args: unknown[]) => {
        signal.throwIfAborted();
        if (args.length) throw Error("Unexpected worker path arguments");
        return path;
      };
      const bindings = pathsRequested
        ? {
            storagePaths: Object.freeze({
              data: (...args: unknown[]) => get(paths.dataDir, args),
              temp: (...args: unknown[]) => get(paths.tempDir, args),
            }),
          }
        : {};
      const core: Context<P> = {
        pluginId,
        signal,
        log: Object.freeze({
          debug: (message: string) => console.debug(message),
          info: (message: string) => console.info(message),
          warn: (message: string) => console.warn(message),
          error: (message: string) => console.error(message),
        }),
        effect(start: () => Cleanup | void) {
          check();
          starts.push(start);
        },
        provide<S extends Machine>(
          service: S,
          implementation: object,
        ): Emitter<S> {
          check();
          const item = provides.find((entry) => entry.id === service.id);
          if (!item) throw Error("Undeclared machine service: " + service.id);
          for (const name of Object.keys(implementation)) {
            const fn: unknown = Reflect.get(implementation, name);
            const key = machineMethod(item.id, name);
            if (
              !Object.hasOwn(item.members, name) ||
              item.members[name].kind === "event" ||
              typeof fn !== "function" ||
              methods.has(key)
            )
              throw Error("Invalid machine implementation: " + key);
            methods.set(key, function (...args) {
              return Reflect.apply(fn, this, args);
            });
          }
          if (
            !Object.entries(item.members).some(
              ([name, m]) => name !== "exited" && m.kind === "event",
            )
          )
            return undefined as Emitter<S>;
          return Object.freeze({
            async emit(name: string, value: unknown) {
              signal.throwIfAborted();
              if (preparing || closing)
                throw Error("Machine event emitter is not active");
              if (
                typeof name !== "string" ||
                name === "exited" ||
                !Object.hasOwn(item.members, name) ||
                item.members[name].kind !== "event"
              )
                throw Error("Undeclared machine event");
              await publish(machineMethod(item.id, name), value);
            },
          }) as Emitter<S>;
        },
      };
      const context = Object.assign(core, bindings as Bindings<I>);
      Object.freeze(context);
      const result: unknown = apply(context);
      if (result !== undefined) {
        if (result instanceof Promise) void result.catch(() => {});
        throw Error("Worker setup must be synchronous and return nothing");
      }
    } finally {
      preparing = false;
    }
    for (const key of Object.keys(handlers))
      if (!methods.has(key))
        throw Error("Missing machine implementation: " + key);
    for (const start of starts) {
      const cleanup = start();
      if (cleanup) cleanups.push(cleanup);
    }
    owner = pluginId;
  }

  const contract: Record<
    string,
    { input: typeof machineRequest; output: Schema }
  > = Object.create(null);
  const signals: Record<string, { payload: Schema }> = Object.create(null);
  const handlers: Record<string, Handler> = Object.create(null);
  for (const service of provides) {
    if (service.runtime !== "host") throw Error("Expected a machine service");
    for (const [name, member] of Object.entries(service.members)) {
      if (member.kind === "event") {
        if (name !== "exited")
          signals[machineMethod(service.id, name)] = {
            payload: wireOutput(member.input),
          };
        continue;
      }
      if (member.kind !== "method" && member.kind !== "state")
        throw Error("Expected a machine operation");
      const key = machineMethod(service.id, name);
      contract[key] = {
        input: machineRequest,
        output: wireOutput(member.output),
      };
      handlers[key] = async (request, call) => {
        if (request.signature !== (await signature))
          throw Error(
            "Machine service declarations differ from the built manifest",
          );
        const lifetime = AbortSignal.any([
          controller.signal,
          call.lifecycle.signal,
        ]);
        const signal = AbortSignal.any([lifetime, call.signal]);
        signal.throwIfAborted();
        const args = await validateArguments(member, request.args);
        signal.throwIfAborted();
        if (closing) throw Error("Worker is closing");
        if (!owner) {
          try {
            mount(request.ownerId, lifetime, call);
          } catch (error) {
            await dispose();
            throw error;
          }
        }
        if (owner !== request.ownerId)
          throw Error("Machine service owner changed");
        let active = true;
        const caller = Object.freeze({
          pluginId: request.pluginId,
          signal,
          async watch(options: WatchOptions, listener: WatchListener) {
            signal.throwIfAborted();
            if (!active || closing) throw Error("Worker call is closed");
            if (typeof listener !== "function")
              throw Error("Expected a watch listener");
            let ready = false;
            const subscription = await call.experimental_watch(
              options,
              (event) => {
                if (ready && !lifetime.aborted && !closing)
                  return listener(event);
              },
            );
            if (signal.aborted || !active || closing) {
              await subscription.dispose();
              signal.throwIfAborted();
              throw Error("Worker call is closed");
            }
            const lease = Object.freeze({
              async dispose() {
                ready = false;
                if (leases.delete(lease)) await subscription.dispose();
              },
            });
            leases.add(lease);
            ready = true;
            return lease;
          },
          retainWorker() {
            signal.throwIfAborted();
            if (!active || closing) throw Error("Worker call is closed");
            const handle = call.experimental_retainWorker();
            const lease = Object.freeze({
              async dispose() {
                if (leases.delete(lease)) await handle.dispose();
              },
            });
            leases.add(lease);
            return lease;
          },
        });
        try {
          signal.throwIfAborted();
          const result = await methods.get(key)!.call(caller, ...args);
          signal.throwIfAborted();
          return result;
        } finally {
          active = false;
        }
      };
    }
  }
  return Object.freeze({
    services,
    experimental_apiVersion: 1,
    experimental_signals: signals,
    contract,
    handlers,
    dispose,
  });
}
