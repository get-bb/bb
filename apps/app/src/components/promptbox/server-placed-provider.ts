import type { ProviderInfo } from "@bb/domain";

export const SERVER_PLACED_THREAD_ENVIRONMENT = {
  type: "project-default",
} as const;

export const SERVER_PLACED_NO_PROJECT_LABEL = "Agent chooses";
export const SERVER_PLACED_NO_PROJECT_ICON = "FolderSearch";

export function findServerPlacedProvider(
  providers: readonly ProviderInfo[],
  providerId: string,
): ProviderInfo | null {
  return (
    providers.find(
      (provider) =>
        provider.id === providerId && provider.placement === "server",
    ) ?? null
  );
}

export interface ServerPlacedSignInPrompt {
  pluginId: string;
  title: string;
  description: string;
}

export function resolveServerPlacedSignInPrompt(args: {
  provider: ProviderInfo | null;
  isLoadingModels: boolean;
  modelLoadFailed: boolean;
  modelCount: number;
}): ServerPlacedSignInPrompt | null {
  const { provider } = args;
  if (
    provider === null ||
    provider.strings === undefined ||
    args.isLoadingModels ||
    args.modelLoadFailed ||
    args.modelCount > 0
  ) {
    return null;
  }
  return {
    pluginId: provider.pluginId,
    title: `${provider.displayName} has no model to use yet`,
    description: provider.strings.signInHint,
  };
}
