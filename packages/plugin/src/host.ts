import type { workerExited } from "./hosts.js";
import type { InferOutput } from "valibot";
import {
  describeServices,
  type Member,
  type Service,
  type Manifest,
} from "./contract.js";
import type { Cleanup, ReadBase } from "./context.js";
import type { Caller, ServiceImplementation } from "./surface.js";
import { validateArguments } from "./execute.js";
import { machineMethod, machineRequest, machineSignature } from "./machine.js";
import type { Schema } from "./schema.js";

export interface WorkerLease {
  dispose(): Promise<void>;
}
export interface HostCaller extends Caller {
  retainWorker(): WorkerLease;
}
type Operation = Extract<Member, { kind: "method" | "state" }>;
type Machine = Service<
  string,
  Readonly<Record<string, Operation | typeof workerExited>>,
  "host"
>;
export type Context<P extends readonly Machine[]> = Pick<
  ReadBase<[]>,
  "signal" | "pluginId" | "log"
> & {
  provide<S extends P[number]>(
    service: S,
    implementation: ServiceImplementation<NoInfer<S>, HostCaller>,
  ): void;
  effect(start: () => Cleanup | void): void;
};
export interface Definition {
  readonly services: Manifest;
}

interface Invocation {
  readonly signal: AbortSignal;
  readonly lifecycle: { readonly signal: AbortSignal };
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

export function definePlugin<const P extends readonly Machine[]>(definition: {
  readonly provides: P;
  apply(ctx: Context<P>): void;
}): Definition {
  const { apply } = definition;
  const provides = [...definition.provides];
  if (
    !provides.length ||
    new Set(provides.map((service) => service.id)).size !== provides.length
  )
    throw Error("Expected distinct machine services");
  const services = describeServices({ provides });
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

  function mount(pluginId: string, signal: AbortSignal) {
    const starts: Array<() => Cleanup | void> = [];
    let preparing = true;
    const check = () => {
      signal.throwIfAborted();
      if (!preparing) throw Error("Worker setup is closed");
    };
    try {
      const result: unknown = apply(
        Object.freeze({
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
          provide(service: Machine, implementation: object) {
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
          },
        }),
      );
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
  const handlers: Record<string, Handler> = Object.create(null);
  for (const service of provides) {
    if (service.runtime !== "host") throw Error("Expected a machine service");
    for (const [name, member] of Object.entries(service.members)) {
      if (name === "exited" && member.kind === "event") continue;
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
            mount(request.ownerId, lifetime);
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
    contract,
    handlers,
    dispose,
  });
}
