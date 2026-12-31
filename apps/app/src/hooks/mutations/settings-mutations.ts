import {
  mutationOptions,
  type QueryClient,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { type AppSettings } from "@bb/domain";
import { sdk } from "@/lib/sdk";
import {
  invalidateGeneralSettingsDependencies,
  invalidateSystemConfig,
  invalidateSystemProviders,
  resetModelCatalogsAfterStreamerModeChange,
} from "../cache-owners/system-cache-effects";
import {
  beginGeneralSettingsCacheTransaction,
  readCachedGeneralSettings,
  rollbackGeneralSettingsCacheTransaction,
} from "../cache-owners/system-config-cache-owner";

export const optimisticSettingsMutationKey = ["system", "settings"] as const;
const generalSettingsMutationKey = [
  ...optimisticSettingsMutationKey,
  "general",
] as const;

export function isLastPendingSettingsWrite(queryClient: QueryClient): boolean {
  return (
    queryClient.isMutating({ mutationKey: optimisticSettingsMutationKey }) === 1
  );
}

export function generalSettingsMutationOptions(
  queryClient: QueryClient,
  system: Pick<typeof sdk.system, "updateGeneralSettings"> = sdk.system,
) {
  return mutationOptions({
    mutationKey: generalSettingsMutationKey,
    scope: { id: generalSettingsMutationKey.join(":") },
    meta: {
      errorMessage: "Failed to update general settings.",
    },
    mutationFn: (patch: Partial<AppSettings>) => {
      const settings = readCachedGeneralSettings(queryClient);
      if (settings === undefined) {
        throw new Error("General settings have not loaded yet.");
      }
      return system.updateGeneralSettings({ ...settings, ...patch });
    },
    onMutate: (patch) =>
      beginGeneralSettingsCacheTransaction({ patch, queryClient }),
    onError: (_error, patch, transaction) => {
      rollbackGeneralSettingsCacheTransaction({
        patch,
        queryClient,
        transaction,
      });
      if (isLastPendingSettingsWrite(queryClient)) {
        invalidateSystemConfig({ queryClient });
      }
    },
    onSuccess: (_settings, patch, transaction) => {
      const previous = transaction.previous;
      invalidateGeneralSettingsDependencies({
        includeSystemConfig: isLastPendingSettingsWrite(queryClient),
        queryClient,
      });
      if (
        patch.streamerMode !== undefined &&
        patch.streamerMode !== previous?.streamerMode
      ) {
        void resetModelCatalogsAfterStreamerModeChange({ queryClient });
      }
      const nextProviderOrder = patch.providerOrder;
      if (nextProviderOrder === undefined) return;
      const providerOrderChanged =
        previous === undefined ||
        previous.providerOrder.length !== nextProviderOrder.length ||
        previous.providerOrder.some(
          (providerId, index) => providerId !== nextProviderOrder[index],
        );
      if (providerOrderChanged) {
        return invalidateSystemProviders({ queryClient });
      }
    },
  });
}

export function useUpdateGeneralSettings() {
  const queryClient = useQueryClient();
  return useMutation(generalSettingsMutationOptions(queryClient));
}
