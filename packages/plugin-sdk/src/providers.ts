import type {
  PluginProviders,
  PluginProviderDeclaration,
  PluginBbSdk,
} from "@get-bb/plugin-sdk";
import type { ProviderOptionDescriptor } from "./internal/plain-names.js";
import type { Plain } from "./internal/preview-names.js";
type Directory = PluginBbSdk["providers"];
type System = PluginBbSdk["system"];
type WithoutProvider<T> = T extends unknown ? Omit<T, "providerId"> : never;
export type ProviderModelsOptions = WithoutProvider<
  NonNullable<Parameters<Directory["models"]>[0]>
>;
export type ProviderRoute = OmitRoute<
  NonNullable<Parameters<Directory["list"]>[0]>
>;
type OmitRoute<T> = T extends unknown ? Omit<T, "capability"> : never;
type V1States = Awaited<ReturnType<System["providerStates"]>>;
/** The fields by name, so without the index signature that Omit would leave. */
type WithoutInternal<T> = {
  [
    K in keyof T as string extends K
      ? never
      : K extends `internal_${string}`
        ? never
        : K
  ]: T[K];
};
export type ProviderState = WithoutInternal<V1States["providers"][number]>;
export type ProviderStates = Omit<V1States, "providers"> & {
  providers: ProviderState[];
};
type V1ServerBridge = NonNullable<
  PluginProviderDeclaration["experimental_serverBridge"]
>;
export type ProviderServerBridge = Plain<ReturnType<V1ServerBridge>>;
export type ProviderServerBridgeFactory = (
  ...args: Parameters<V1ServerBridge>
) => ProviderServerBridge;
export type ProviderDeclaration = Omit<
  Plain<PluginProviderDeclaration>,
  | "serverBridge"
  | "serviceTiers"
  | "reasoningLevels"
  | "internal_DO_NOT_USE_guidedSignIn"
> & {
  /**
   * The provider's login command prints a link, and a code when it needs one, so
   * bb's first-run setup can show them. Otherwise the setup opens a terminal.
   */
  readonly guidedSignIn?: boolean;
  readonly serviceTiers?: readonly ProviderOptionDescriptor[];
  readonly reasoningLevels?: readonly ProviderOptionDescriptor[];
  /** The provider's agent as part of bb's server, for a provider without a process on a machine. */
  readonly serverBridge?: ProviderServerBridgeFactory;
};
export interface Providers {
  /** The server bridge can bind existing sessions and replay their history. */
  readonly supportsExternalSessions?: true;
  register(
    declaration: ProviderDeclaration,
  ): ReturnType<PluginProviders["register"]>;
  catalog: Directory["catalog"];
  list: Directory["list"];
  models(
    providerId: string,
    options?: ProviderModelsOptions,
  ): ReturnType<Directory["models"]>;
  models(
    ...args: Parameters<Directory["models"]>
  ): ReturnType<Directory["models"]>;
  states(
    options?: ProviderRoute & { providerId?: string },
  ): Promise<ProviderStates>;
  state(
    providerId: string,
    options?: ProviderRoute,
  ): Promise<ProviderState | null>;
  usage(
    providerId: string,
    options?: WithoutProvider<
      NonNullable<Parameters<System["usageLimits"]>[0]>
    >,
  ): ReturnType<System["usageLimits"]>;
  usage(
    ...args: Parameters<System["usageLimits"]>
  ): ReturnType<System["usageLimits"]>;
  setEnabled(
    providerId: string,
    enabled: boolean,
  ): ReturnType<Directory["setEnabled"]>;
}

type AppSnapshot<T> = import("./client.js").Observable<
  import("./resources.js").ResourceSnapshot<T>
>;
type Route<T> = T extends unknown ? Omit<T, "signal" | "preferCached"> : never;
export type AppProviderModelsOptions = Route<ProviderModelsOptions>;
export type AppProviderRoute = Route<ProviderRoute>;
export interface AppProviders {
  observe(): AppSnapshot<
    import("@get-bb/plugin-sdk").PluginProvidersState["providers"]
  >;
  models(
    providerId: string,
    options?: AppProviderModelsOptions,
  ): AppSnapshot<Awaited<ReturnType<Directory["models"]>>>;
  state(
    providerId: string,
    options?: AppProviderRoute,
  ): AppSnapshot<ProviderState>;
  usage(
    providerId: string,
    options?: { hostId?: string },
  ): AppSnapshot<Awaited<ReturnType<System["usageLimits"]>>>;
}
