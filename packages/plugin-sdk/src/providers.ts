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
  models: Directory["models"];
  states(
    options?: ProviderRoute & { providerId?: string },
  ): ReturnType<System["providerStates"]>;
  usage: System["usageLimits"];
  byId(id: string): Provider;
}
export interface Provider {
  contributeEnv(
    resolve: Parameters<PluginProviders["experimental_contributeEnv"]>[1],
  ): void;
  contributeEnvHealth(
    resolve: Parameters<PluginProviders["experimental_contributeEnvHealth"]>[1],
  ): void;
  readonly id: string;
  models(options?: ProviderModelsOptions): ReturnType<Directory["models"]>;
  state(options?: ProviderRoute): Promise<ProviderState | null>;
  usage(
    options?: WithoutProvider<
      NonNullable<Parameters<System["usageLimits"]>[0]>
    >,
  ): ReturnType<System["usageLimits"]>;
  setEnabled(enabled: boolean): ReturnType<Directory["setEnabled"]>;
}
