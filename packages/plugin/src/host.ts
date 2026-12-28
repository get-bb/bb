import type {
  ExperimentalHostEntry,
  ExperimentalHostPaths,
  ExperimentalHostRpcContext,
  ExperimentalHostWatchListener,
  ExperimentalHostWatchOptions,
  ExperimentalHostWatchSubscription,
  ExperimentalHostWorkerLease,
} from "@get-bb/plugin-sdk/host";
import type { PluginRpcContract } from "@get-bb/plugin-sdk";
import {
  aliased,
  envelope,
  rpcContract,
  wireMethod,
  type GraphService,
} from "@get-bb/plugin-sdk/internal/graph-contract";
import type { Cleanup, Implementation, Provided, Service } from "./contract.js";
import { checkEntry } from "./entry.js";

/** One call from the server. Its signal ends when the caller gives up. */
export interface HostCall {
  readonly signal: AbortSignal;
  /** Keep this worker running after the call, for work that outlives it. */
  retainWorker(): ExperimentalHostWorkerLease;
  /** Follow file changes for as long as this call lasts. */
  watch(
    options: ExperimentalHostWatchOptions,
    listener: ExperimentalHostWatchListener,
  ): Promise<ExperimentalHostWatchSubscription>;
}
export interface HostContext<
  P extends readonly Service[] = readonly Service[],
> {
  /** Ends when this worker stops. */
  readonly signal: AbortSignal;
  readonly log: Pick<Console, "debug" | "info" | "warn" | "error">;
  /** This plugin's folders on the machine. */
  readonly paths: ExperimentalHostPaths;
  provide<T extends P[number]>(
    service: T,
    implementation: Implementation<NoInfer<T>>,
  ): Pick<Provided<T>, "emit">;
  effect(start: () => Cleanup | void): void;
}

/** What one worker holds. Tests start the same entry in several workers. */
interface Run {
  readonly worker: AbortSignal;
  readonly lifetime: AbortController;
  readonly cleanups: Cleanup[];
  readonly implementations: Map<string, object>;
  mounted: boolean;
  /** Why `apply` failed. Every later call to this worker gets the same reason. */
  failed?: { readonly error: unknown };
  closing?: Promise<void>;
  emit?: ExperimentalHostRpcContext["experimental_emitSignal"];
}

const newRun = (worker: AbortSignal): Run => ({
  worker,
  lifetime: new AbortController(),
  cleanups: [],
  implementations: new Map(),
  mounted: false,
});

type OnHost<S> = S extends Service<string, infer _M, "host"> ? S : never;

/**
 * Define this package's `bb.host` entry: the worker bb runs on each connected
 * machine. `apply` runs on the first call. Do machine-local work here, return
 * plain data, and leave policy to the server entry.
 */
export function definePlugin<const P extends readonly Service[]>(definition: {
  provides: P & { readonly [K in keyof P]: OnHost<P[K]> };
  apply(ctx: HostContext<P>): void;
}): ExperimentalHostEntry & { readonly apiVersion: "plugin.1" } {
  const { provides } = checkEntry("host", definition);
  const services = provides as unknown as readonly GraphService[];
  let run: Run | undefined;

  function mount(run: Run, call: ExperimentalHostRpcContext) {
    if (run.mounted) return;
    run.mounted = true;
    const { cleanups, implementations } = run;
    const signal = AbortSignal.any([run.lifetime.signal, run.worker]);
    const result: unknown = definition.apply({
      signal,
      log: console,
      paths: call.experimental_paths,
      effect(start) {
        signal.throwIfAborted();
        const cleanup = start();
        if (cleanup) cleanups.push(cleanup);
      },
      provide(service, implementation) {
        if (!provides.includes(service))
          throw new Error(`"${service.id}" is not listed in provides`);
        if (implementations.has(service.id))
          throw new Error(`"${service.id}" is already provided`);
        implementations.set(service.id, implementation);
        return {
          async emit(name: string, payload: unknown) {
            signal.throwIfAborted();
            if (!run.emit) throw new Error("This worker is not connected");
            await Reflect.apply(run.emit, undefined, [
              wireMethod(service.id, name),
              payload,
            ]);
          },
        } as Pick<Provided<typeof service>, "emit">;
      },
    });
    if (result instanceof Promise) {
      void result.catch(() => {});
      throw new TypeError("A host entry's apply must be synchronous");
    }
    const missing = services.find(({ id }) => !implementations.has(id));
    if (missing) throw new Error(`"${missing.id}" was never provided`);
  }

  async function release({ lifetime, cleanups }: Run) {
    lifetime.abort();
    const errors: unknown[] = [];
    for (const cleanup of cleanups.splice(0).reverse()) {
      try {
        await cleanup();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "Host cleanup failed");
  }
  const dispose = async () => {
    if (run) await (run.closing ??= release(run));
  };

  const contract: Record<string, PluginRpcContract[string]> = {};
  const signals: Record<string, { payload: never }> = {};
  const handlers: Record<
    string,
    (input: unknown, call: ExperimentalHostRpcContext) => unknown
  > = {};
  for (const service of services) {
    const endpoints = rpcContract(service);
    Object.assign(contract, endpoints);
    for (const [name, member] of Object.entries(service.members)) {
      const wire = wireMethod(service.id, name);
      if (member.kind === "event") {
        signals[wire] = { payload: member.payload as never };
        continue;
      }
      handlers[wire] = async (input, call) => {
        const worker = call.lifecycle.signal;
        worker.throwIfAborted();
        call.signal.throwIfAborted();
        if (!run || (run.closing && run.worker !== worker))
          run = newRun(worker);
        const { lifetime, implementations } = run;
        if (run.failed) throw run.failed.error;
        lifetime.signal.throwIfAborted();
        run.emit = call.experimental_emitSignal;
        try {
          mount(run, call);
        } catch (error) {
          run.failed = { error };
          await dispose();
          throw error;
        }
        const implementation = implementations.get(service.id)!;
        const fn: unknown = Reflect.get(implementation, name);
        if (typeof fn !== "function")
          throw new Error(`"${service.id}.${name}" is not implemented`);
        const scope: HostCall = {
          signal: call.signal,
          watch: call.experimental_watch,
          retainWorker: call.experimental_retainWorker,
        };
        return Reflect.apply(fn, implementation, [
          ...envelope(member).unpack(input),
          scope,
        ]);
      };
      if (member.alias === undefined) continue;
      const alias =
        typeof member.alias === "string"
          ? { method: member.alias }
          : member.alias;
      const old = aliased(alias, member, endpoints[wire]!);
      const field = alias.id;
      if (field === undefined) {
        contract[alias.method] = old;
        handlers[alias.method] = handlers[wire];
        continue;
      }
      // The server and the worker both check a call, so the checked input has to
      // keep its V1 shape until the handler gets it.
      const checks = old.input["~standard"];
      contract[alias.method] = {
        ...old,
        input: {
          "~standard": {
            version: 1,
            vendor: "bb",
            async validate(value) {
              const checked = await checks.validate(value);
              if (checked.issues) return checked;
              if (!member.input) return { value: { [field]: checked.value } };
              const { id, input } = checked.value as {
                id: unknown;
                input: object;
              };
              return { value: { ...input, [field]: id } };
            },
          },
        },
      };
      handlers[alias.method] = (value, call) => {
        const { [field]: id, ...input } = value as Record<string, unknown>;
        return handlers[wire]!(member.input ? { id, input } : id, call);
      };
    }
  }
  return {
    apiVersion: "plugin.1",
    experimental_apiVersion: 1,
    contract,
    ...(Object.keys(signals).length ? { experimental_signals: signals } : {}),
    handlers: handlers as ExperimentalHostEntry["handlers"],
    dispose,
  } as ExperimentalHostEntry & { readonly apiVersion: "plugin.1" };
}
export type {
  ExperimentalHostPaths as HostPaths,
  ExperimentalHostWatchChange as HostWatchChange,
  ExperimentalHostWatchChangeType as HostWatchChangeType,
  ExperimentalHostWatchEvent as HostWatchEvent,
  ExperimentalHostWatchListener as HostWatchListener,
  ExperimentalHostWatchOptions as HostWatchOptions,
  ExperimentalHostWatchSubscription as HostWatchSubscription,
  ExperimentalHostWorkerLease as HostWorkerLease,
  ExperimentalClaudePluginRoots as ClaudePluginRoots,
  ExperimentalClaudePluginRootsArgs as ClaudePluginRootsArgs,
  ExperimentalDroppedNativeRoot as DroppedNativeRoot,
  ExperimentalFilteredNativeRoots as FilteredNativeRoots,
  ExperimentalNativeRootsResolveAnswer as NativeRootsResolveAnswer,
  ExperimentalNativeRootsResolveInput as NativeRootsResolveInput,
  ExperimentalNativeRootsResolveOutput as NativeRootsResolveOutput,
  ExperimentalProcessIdentity as ProcessIdentity,
  ExperimentalSanitizeInheritedChildProcessEnvArgs as SanitizeInheritedChildProcessEnvArgs,
  ExperimentalVcsProcessOptions as VcsProcessOptions,
  ExperimentalVcsProcessPriority as VcsProcessPriority,
  ExperimentalVendorPlugin as VendorPlugin,
  ExperimentalVendorPluginRoots as VendorPluginRoots,
  ExperimentalVendorPluginRootsArgs as VendorPluginRootsArgs,
} from "@get-bb/plugin-sdk/host";
export {
  experimental_filterResolvedNativeRoots as filterResolvedNativeRoots,
  experimental_killProcessesWithCwdUnder as killProcessesWithCwdUnder,
  experimental_nativeRootsResolveInputSchema as nativeRootsResolveInputSchema,
  experimental_nativeRootsResolveOutputSchema as nativeRootsResolveOutputSchema,
  experimental_readProcessIdentity as readProcessIdentity,
  experimental_resolveClaudePluginRoots as resolveClaudePluginRoots,
  experimental_resolveVendorPluginRoots as resolveVendorPluginRoots,
  experimental_runVcsProcess as runVcsProcess,
  experimental_sanitizeInheritedChildProcessEnv as sanitizeInheritedChildProcessEnv,
  experimental_sliceUtf16Head as sliceUtf16Head,
  experimental_sliceUtf16Tail as sliceUtf16Tail,
  experimental_spawnPortableOutputProcess as spawnPortableOutputProcess,
} from "@get-bb/plugin-sdk/host";
