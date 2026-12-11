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
export interface HostContext {
  readonly signal: AbortSignal;
  readonly paths: ExperimentalHostPaths;
  effect(setup: () => Cleanup): void;
}

/** These capabilities belong to the current invocation, not the first call to the worker. */
export interface HostCall<S extends ExperimentalHostSignals = {}> {
  readonly signal: AbortSignal;
  readonly legacy: ExperimentalHostRpcContext<S>;
  readonly watch: ExperimentalHostRpcContext<S>["experimental_watch"];
  readonly emitSignal: ExperimentalHostRpcContext<S>["experimental_emitSignal"];
  retainWorker(): HostWorkerLease;
}

export type HostHandlers<
  C extends PluginRpcContract,
  S extends ExperimentalHostSignals = {},
> = {
  [K in keyof C]: (
    input: StandardSchemaV1InferOutput<C[K]["input"]>,
    call: HostCall<S>,
  ) =>
    | StandardSchemaV1InferInput<C[K]["output"]>
    | Promise<StandardSchemaV1InferInput<C[K]["output"]>>;
};

/** Adapt a synchronous worker setup to the existing host ABI. Setup runs on the first validated call. */
export function defineHostPlugin<
  const C extends PluginRpcContract,
  const S extends ExperimentalHostSignals = {},
>(options: {
  contract: C;
  signals?: S;
  apply(ctx: HostContext): HostHandlers<C, S>;
}): ExperimentalHostEntry<C, S> {
  let mounted: HostHandlers<C, S> | undefined;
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

  function bind<K extends keyof C & string>(method: K) {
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
          mounted = options.apply({
            signal,
            paths: call.experimental_paths,
            effect(setup) {
              signal.throwIfAborted();
              const cleanup = setup();
              if (typeof cleanup !== "function")
                throw new TypeError("effect must return a cleanup function");
              cleanups.push(cleanup);
            },
          });
        } catch (error) {
          await dispose();
          throw error;
        }
      }
      return mounted[method](input, {
        signal: call.signal,
        legacy: call,
        watch: call.experimental_watch,
        emitSignal: call.experimental_emitSignal,
        retainWorker: call.experimental_retainWorker,
      });
    };
  }

  const handlers = Object.fromEntries(
    Object.keys(options.contract).map((method) => [method, bind(method)]),
  ) as ExperimentalHostRpcHandlers<C, S>;
  return experimental_defineHostEntry<C, S>({
    contract: options.contract,
    ...(options.signals === undefined
      ? {}
      : { experimental_signals: options.signals }),
    handlers,
    dispose,
  });
}
