import type {
  BbPluginApi,
  PluginInteractionResult,
  PluginSettingDescriptor,
} from "@get-bb/plugin-sdk";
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
export type SettingDescriptor = Plain<PluginSettingDescriptor> & {
  /**
   * Give the plugin a stored value that `schema` does not accept, instead of the
   * default. Use it for a list whose good entries still count when one is wrong.
   * bb still checks each new value.
   */
  readonly keepInvalid?: boolean;
} & (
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

type LiveKeys<S extends SettingDescriptors> = {
  [K in keyof S]: S[K] extends { readonly live: true } ? K : never;
}[keyof S];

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
  /**
   * Save this plugin's own `live` settings, for example from a command. A null
   * goes back to the default. `ctx.settings` has the new value afterwards.
   */
  saveSettings(values: {
    readonly [K in LiveKeys<S>]?: ValueOf<S[K]> | null;
  }): Promise<void>;
  /** Do something each time a `live` setting changes. `ctx.settings` has the new values. */
  onSettingsChange(listener: () => void | Promise<void>): () => void;
  /** Listen to an event, or answer a hook, of a service you inject. */
  readonly on: On<D>;
  /** The same as `on`, but only for the first time. */
  readonly once: On<D>;
  /** Start work once this version is live, and clean it up when it stops. */
  effect(start: () => Cleanup | void): void;
  /**
   * Run something as this plugin itself. What you do during a call has the rights
   * of whoever called, and so does what you start then, such as a timer. Use this
   * for work whose result several people share, and check who gets the result.
   */
  ownWork<T>(run: () => T): T;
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
  readonly once: On<D>;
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
  readonly experiment?: string;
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
  /**
   * A bb experiment this plugin is part of. While it is off, bb starts nothing
   * of this entry and shows none of its settings, services or skills. A change
   * of the experiment loads the plugin again.
   */
  experiment?: string;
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
    ...(definition.experiment === undefined
      ? {}
      : { experiment: definition.experiment }),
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
  experimental_normalizeHostPath as normalizeHostPath,
  experimental_resolveHostPath as resolveHostPath,
  type MessageDispatchHookDecision as DispatchDecision,
  type PluginAgentToolResult as AgentToolResult,
  type PluginTurnFailedEvent as TurnFailedEvent,
  type PluginCliContext as CliContext,
  type PluginCliResult as CliResult,
} from "@get-bb/plugin-sdk";
export type {
  PluginAgentConfiguration as AgentConfiguration,
  PluginAgentConfigurationContext as AgentConfigurationContext,
  PluginAgentToolContentPart as AgentToolContentPart,
  PluginAgentToolContext as AgentToolContext,
  PluginAgentToolSelection as AgentToolSelection,
  PluginCliCommand as CliCommand,
  PluginCliCommandInfo as CliCommandInfo,
  PluginCliConstraint as CliConstraint,
  PluginCliErrorCode as CliErrorCode,
  PluginCliExecutionResult as CliExecutionResult,
  PluginCliOption as CliOption,
  PluginCliOptionValues as CliOptionValues,
  PluginCliPositional as CliPositional,
  PluginCliPositionalValues as CliPositionalValues,
  PluginCliRunInput as CliRunInput,
  PluginCliSpec as CliSpec,
  PluginDispatchAttemptKind as DispatchAttemptKind,
  PluginDispatchEnvironmentIntent as DispatchEnvironmentIntent,
  PluginDispatchExecution as DispatchExecution,
  PluginDispatchExecutionSources as DispatchExecutionSources,
  PluginDispatchInput as DispatchInput,
  PluginHttpAuthMode as HttpAuthMode,
  PluginHttpHandler as HttpHandler,
  PluginInteractionCancelReason as InteractionCancelReason,
  PluginInteractionDescription as InteractionDescription,
  PluginInteractionRequest as InteractionRequest,
  PluginLogger as Logger,
  PluginMentionItem as MentionItem,
  PluginMentionTrigger as MentionTrigger,
  PluginProviderActiveTurnDisplay as ProviderActiveTurnDisplay,
  PluginProviderCapabilities as ProviderCapabilities,
  PluginProviderCompletedTurnDisplay as ProviderCompletedTurnDisplay,
  PluginProviderComposerAction as ProviderComposerAction,
  PluginProviderExtensionKindDeclaration as ProviderExtensionKindDeclaration,
  PluginProviderFallbackModel as ProviderFallbackModel,
  PluginProviderMaintenance as ProviderMaintenance,
  PluginProviderModelCatalogScope as ProviderModelCatalogScope,
  PluginProviderNativeRootEntry as ProviderNativeRootEntry,
  PluginProviderNativeRoots as ProviderNativeRoots,
  PluginProviderOptionsContext as ProviderOptionsContext,
  PluginProviderPermissionMode as ProviderPermissionMode,
  PluginProviderReasoningLevel as ProviderReasoningLevel,
  PluginProviderStrings as ProviderStrings,
  PluginRowLabels as RowLabels,
  PluginRowPresentation as RowPresentation,
  PluginSettingValue as SettingValue,
  PluginThreadSettledEvent as ThreadSettledEvent,
} from "@get-bb/plugin-sdk";
export type {
  DispatchContext,
  HttpRouteOptions,
  MentionSearchContext,
  ProviderDeclaration,
  ProviderOptionDescriptor,
} from "@get-bb/plugin-sdk/internal/graph-types";

export type InteractionResult = Plain<PluginInteractionResult>;
