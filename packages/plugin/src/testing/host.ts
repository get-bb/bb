import type { ExperimentalHostEntry } from "@get-bb/plugin-sdk/host";
import {
  experimental_createHostEntryHarness,
  type ExperimentalCreateHostEntryHarnessOptions,
} from "@get-bb/plugin-sdk/testing/host";
import {
  envelope,
  wireMethod,
  type GraphService,
} from "@get-bb/plugin-sdk/internal/graph-contract";
import type { Client, RequestOptions, Service } from "../contract.js";
import type { HostPlugin } from "../host.js";

/** A machine service as this one worker answers it, so without a machine ID. */
export type HostClient<S extends Service> = {
  readonly [K in keyof Client<S>]: Client<S>[K] extends (
    hostId: string,
    ...args: infer Args
  ) => infer Result
    ? (...args: Args) => Result
    : never;
};
export interface StartedHost {
  /** Call a service the entry provides. Values are checked as bb checks them. */
  service<S extends Service<string, any, "host">>(contract: S): HostClient<S>;
  /** Call a method by its name on the wire, as another plugin or an older server does. */
  call(
    method: string,
    input: unknown,
    options?: RequestOptions,
  ): Promise<unknown>;
  /** What the entry has emitted for one of a service's events so far. */
  emitted<S extends Service<string, any, "host">>(
    contract: S,
    event: keyof S["members"] & string,
  ): readonly unknown[];
  /** How many `retainWorker` leases keep the worker running. */
  readonly retained: number;
  /** Ends when the worker stops. */
  readonly signal: AbortSignal;
  stop(): Promise<void>;
}

/** Run a host entry in this process, with the checks and limits of a real worker. */
export function startHost(
  entry: HostPlugin,
  {
    paths,
    watch,
  }: {
    paths?: ExperimentalCreateHostEntryHarnessOptions["experimental_paths"];
    watch?: ExperimentalCreateHostEntryHarnessOptions["experimental_watch"];
  } = {},
): StartedHost {
  const worker = experimental_createHostEntryHarness(
    entry as HostPlugin & ExperimentalHostEntry,
    {
      ...(paths ? { experimental_paths: paths } : {}),
      ...(watch ? { experimental_watch: watch } : {}),
    },
  );
  return {
    call: (method, input, options) =>
      worker.experimental_call(method, input as never, options),
    service<S extends Service>(contract: S) {
      const { id, members } = contract as unknown as GraphService;
      return Object.fromEntries(
        Object.entries(members)
          .filter(([, { kind }]) => kind === "method" || kind === "state")
          .map(([name, member]) => {
            const { arity, pack } = envelope(member);
            return [
              name,
              (...args: unknown[]) =>
                worker.experimental_call(
                  wireMethod(id, name),
                  pack(args.slice(0, arity)) as never,
                  (args[arity] ?? {}) as RequestOptions,
                ),
            ];
          }),
      ) as HostClient<S>;
    },
    emitted: ({ id }, event) =>
      worker
        .experimental_getSignals()
        .filter(({ signal }) => signal === wireMethod(id, event))
        .map(({ payload }) => payload),
    get retained() {
      return worker.experimental_getRetainedWorkerLeaseCount();
    },
    signal: worker.experimental_lifecycleSignal,
    stop: () => worker.experimental_dispose(),
  };
}
