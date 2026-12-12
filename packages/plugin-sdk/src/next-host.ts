import { bind, legacy, paths, type Bound } from "./injection.js";
import type {
  ExperimentalHostEntry,
  ExperimentalHostPaths,
  ExperimentalHostRpcContext,
  ExperimentalHostRpcHandlers,
  ExperimentalHostSignals,
  ExperimentalHostWorkerLease,
  PluginRpcContract,
  StandardSchemaV1InferInput,
  StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk";
import { experimental_defineHostEntry } from "./host-contract.js";

type Cleanup = () => void | Promise<void>;
export type HostWorkerLease = ExperimentalHostWorkerLease;

/** One per worker generation. A cancelled request doesn't end this scope. */
export type HostContext<I extends Imports = {}> = WorkerContext &
  Bound<I, { [paths]: ExperimentalHostPaths }>;
type Imports = Readonly<Record<string, typeof paths | typeof legacy>>;
interface WorkerContext {
  readonly signal: AbortSignal;
  effect(setup: () => Cleanup): void;
}

/** These capabilities belong to the current invocation, not the first call to the worker. */
export type HostCall<
  S extends ExperimentalHostSignals = {},
  I extends Imports = {},
> = Invocation<S> & Bound<I, { [legacy]: ExperimentalHostRpcContext<S> }>;
interface Invocation<S extends ExperimentalHostSignals> {
  readonly signal: AbortSignal;
  readonly watch: ExperimentalHostRpcContext<S>["experimental_watch"];
  readonly emitSignal: ExperimentalHostRpcContext<S>["experimental_emitSignal"];
  retainWorker(): HostWorkerLease;
}

export type HostHandlers<
  C extends PluginRpcContract,
  S extends ExperimentalHostSignals = {},
  I extends Imports = {},
> = {
  [K in keyof C]: (
    input: StandardSchemaV1InferOutput<C[K]["input"]>,
    call: HostCall<S, I>,
  ) =>
    | StandardSchemaV1InferInput<C[K]["output"]>
    | Promise<StandardSchemaV1InferInput<C[K]["output"]>>;
};

/** Adapt a synchronous worker setup to the existing host ABI. Setup runs on the first validated call. */
export function defineHostPlugin<
  const C extends PluginRpcContract,
  const S extends ExperimentalHostSignals = {},
  const I extends Imports = {},
>(options: {
  inject?: I;
  contract: C;
  signals?: S;
  apply(ctx: HostContext<I>): HostHandlers<C, S, I>;
}): ExperimentalHostEntry<C, S> & { readonly inject: Readonly<I> } {
  const inject = Object.freeze({ ...options.inject }) as Readonly<I>;
  let mounted: HostHandlers<C, S, I> | undefined;
  let closing: Promise<void> | undefined;
  const lifetime = new AbortController();
  const cleanups: Cleanup[] = [];

  async function release() {
    lifetime.abort();
    const errors: unknown[] = [];
    for (const cleanup of cleanups.reverse()) {
      try {
        await cleanup();
      } catch (error) {
        errors.push(error);
      }
    }
    cleanups.length = 0;
    if (errors.length) throw new AggregateError(errors, "Host cleanup failed");
  }

  function dispose() {
    return (closing ??= release());
  }

  function bindMethod<K extends keyof C & string>(method: K) {
    return async (
      input: StandardSchemaV1InferOutput<C[K]["input"]>,
      call: ExperimentalHostRpcContext<S>,
    ) => {
      lifetime.signal.throwIfAborted();
      call.lifecycle.signal.throwIfAborted();
      call.signal.throwIfAborted();
      if (!mounted) {
        const signal = AbortSignal.any([
          lifetime.signal,
          call.lifecycle.signal,
        ]);
        try {
          const ctx: WorkerContext = {
            signal,
            effect(setup) {
              signal.throwIfAborted();
              const cleanup = setup();
              if (typeof cleanup !== "function")
                throw new TypeError("effect must return a cleanup function");
              cleanups.push(cleanup);
            },
          };
          mounted = options.apply(
            bind(
              ctx,
              inject,
              { [paths]: call.experimental_paths },
              undefined,
              legacy,
            ),
          );
        } catch (error) {
          await dispose();
          throw error;
        }
      }
      const invocation: Invocation<S> = {
        signal: call.signal,
        watch: call.experimental_watch,
        emitSignal: call.experimental_emitSignal,
        retainWorker: call.experimental_retainWorker,
      };
      return mounted[method](
        input,
        bind(invocation, inject, { [legacy]: call }, undefined, paths),
      );
    };
  }

  const handlers = Object.fromEntries(
    Object.keys(options.contract).map((method) => [method, bindMethod(method)]),
  ) as ExperimentalHostRpcHandlers<C, S>;
  return {
    inject,
    ...experimental_defineHostEntry<C, S>({
      contract: options.contract,
      ...(options.signals === undefined
        ? {}
        : { experimental_signals: options.signals }),
      handlers,
      dispose,
    }),
  };
}
