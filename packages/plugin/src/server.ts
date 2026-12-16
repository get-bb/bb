import type { BbPluginApi, PluginSettingDescriptor } from "@get-bb/plugin-sdk";
import type {
  Caller,
  Cleanup,
  Implementation,
  Injected,
  On,
  Provided,
  Service,
} from "./contract.js";
import { checkEntry } from "./entry.js";

type PlainName<K> = K extends `experimental_${infer Name}` ? Name : K;
type Plain<T> = T extends unknown
  ? { [K in keyof T as PlainName<K>]: T[K] }
  : never;
export type SettingDescriptor = Plain<PluginSettingDescriptor> &
  (
    | {
        /** The plugin waits until the user sets a value. */
        readonly required?: boolean;
        readonly live?: false;
      }
    | {
        /**
         * A change shows up in `ctx.settings` at once and does not apply the plugin
         * again. Use it when a restart would throw away running work, and read
         * the value each time you need it.
         */
        readonly live: true;
        readonly required?: false;
      }
  );
export type SettingDescriptors = Readonly<Record<string, SettingDescriptor>>;
type ValueOf<D> = D extends { readonly type: "boolean" }
  ? boolean
  : D extends { readonly type: "number" }
    ? number
    : D extends { readonly type: "select"; readonly options: infer O }
      ? O extends readonly string[]
        ? O[number]
        : string
      : string;
export type SettingValues<D extends SettingDescriptors> = {
  readonly [K in keyof D]: D[K] extends
    | { readonly default: string | number | boolean }
    | { readonly required: true }
    ? ValueOf<D[K]>
    : ValueOf<D[K]> | undefined;
};

type Base<
  D extends readonly Service[],
  O extends readonly Service[],
  S extends SettingDescriptors,
> = {
  readonly pluginId: string;
  /** Ends when this version stops. */
  readonly signal: AbortSignal;
  readonly log: BbPluginApi["log"];
  /** Current values. When one that is not `live` changes, bb applies the plugin again. */
  readonly settings: SettingValues<S>;
  /** Listen to an event, or answer a hook, of a service you inject. */
  readonly on: On<D>;
  /** Start work once this version is live, and clean it up when it stops. */
  effect(start: () => Cleanup | void): void;
  /** Follow services from `optional`. The setup runs each time all of them are available. */
  inject<const E extends readonly O[number][]>(
    services: E,
    setup: (child: ChildContext<E>) => void | (() => void),
  ): () => void;
};
export type ChildContext<D extends readonly Service[]> = Injected<
  D,
  "server"
> & {
  readonly signal: AbortSignal;
  readonly on: On<D>;
  effect(start: () => Cleanup | void): void;
};
export type ServerContext<
  D extends readonly Service[] = readonly [],
  P extends readonly Service[] = readonly [],
  O extends readonly Service[] = readonly [],
  S extends SettingDescriptors = {},
> = Injected<D, "server"> &
  Base<D, O, S> & {
    /**
     * Provide a service listed in `provides`. Pass a function of the caller to
     * give each plugin its own implementation.
     */
    provide<T extends P[number]>(
      service: T,
      implementation:
        | Implementation<NoInfer<T>>
        | ((caller: Caller) => Implementation<NoInfer<T>>),
    ): Provided<T>;
  };

type OnServer<S> = S extends Service<string, infer _M, "server"> ? S : never;
export interface ServerPlugin {
  readonly apiVersion: "plugin.1";
  readonly runtime: "server";
  readonly inject: readonly Service[];
  readonly optional: readonly Service[];
  readonly provides: readonly Service[];
  readonly settings: SettingDescriptors;
  apply(ctx: unknown): void | Promise<void>;
}

/** Define this package's `bb.server` entry. */
export function definePlugin<
  const D extends readonly Service[] = readonly [],
  const P extends readonly Service[] = readonly [],
  const O extends readonly Service[] = readonly [],
  const S extends SettingDescriptors = {},
>(definition: {
  /** Services this plugin needs. It waits until all of them are available. */
  inject?: D;
  /** Services this plugin uses when they are available. Read them with `ctx.inject`. */
  optional?: O;
  /** Services this plugin implements. */
  provides?: P & { readonly [K in keyof P]: OnServer<P[K]> };
  settings?: S;
  apply(ctx: ServerContext<D, P, O, S>): void | Promise<void>;
}): ServerPlugin {
  const { inject, optional, provides } = checkEntry("server", definition);
  return Object.freeze({
    apiVersion: "plugin.1",
    runtime: "server",
    inject,
    optional,
    provides,
    settings: Object.freeze({ ...definition.settings }),
    apply: definition.apply as unknown as ServerPlugin["apply"],
  });
}

export {
  defineCli,
  cliCommand,
  PluginCliError as CliError,
  PLUGIN_CLI_OUTPUT_MAX_BYTES as CLI_OUTPUT_MAX_BYTES,
  experimental_BbHttpError as HttpError,
  // Throw it from a method to say no: the caller gets the code and the message,
  // and bb does not count it as a crash.
  experimental_PluginRpcRefusal as Refusal,
  experimental_PluginRpcCallError as CallError,
  experimental_getHostPathBasename as getHostPathBasename,
  experimental_getHostPathComparisonKey as getHostPathComparisonKey,
  experimental_getHostPathDirname as getHostPathDirname,
  experimental_getRelativeHostPath as getRelativeHostPath,
  experimental_isHostPathWithin as isHostPathWithin,
  experimental_joinHostPath as joinHostPath,
  experimental_matchFileName as matchFileName,
  experimental_normalizeHostPath as normalizeHostPath,
  experimental_resolveHostPath as resolveHostPath,
  experimental_sliceUtf16Head as sliceUtf16Head,
  experimental_threadDisplayTitle as threadDisplayTitle,
  type MessageDispatchHookDecision as DispatchDecision,
  type PluginAgentToolResult as AgentToolResult,
  type PluginTurnFailedEvent as TurnFailedEvent,
  type PluginCliContext as CliContext,
  type PluginCliResult as CliResult,
} from "@get-bb/plugin-sdk";
