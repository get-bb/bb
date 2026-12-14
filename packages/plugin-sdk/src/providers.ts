import type {
  PluginProviders,
  PluginProviderDeclaration,
  PluginBbSdk,
} from "@get-bb/plugin-sdk";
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
export type ProviderState = Awaited<
  ReturnType<System["providerStates"]>
>["providers"][number];
export type ProviderDeclaration = {
  [
    K in keyof PluginProviderDeclaration as K extends `experimental_${infer Plain}`
      ? Plain
      : K extends `internal_DO_NOT_USE_${string}`
        ? never
        : K
  ]: PluginProviderDeclaration[K];
};
export interface Providers {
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
  ): ReturnType<System["providerStates"]>;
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
