import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import type {
  AppKeybindingOverrides,
  AppThemeSelection,
  ExperimentUpdates,
} from "@bb/domain";
import { sdk } from "@/lib/sdk";
import { invalidateSystemConfig } from "../cache-owners/system-cache-effects";
import {
  beginExperimentsCacheTransaction,
  beginKeyboardSettingsCacheTransaction,
  rollbackExperimentsCacheTransaction,
  rollbackKeyboardSettingsCacheTransaction,
} from "../cache-owners/system-config-cache-owner";
import {
  isLastPendingSettingsWrite,
  optimisticSettingsMutationKey,
} from "./settings-mutations";

const experimentsMutationKey = [
  ...optimisticSettingsMutationKey,
  "experiments",
] as const;

export function experimentsMutationOptions(
  queryClient: QueryClient,
  system: Pick<typeof sdk.system, "updateExperiments"> = sdk.system,
) {
  return mutationOptions({
    mutationKey: experimentsMutationKey,
    meta: {
      errorMessage: "Failed to update experiments.",
    },
    mutationFn: (updates: ExperimentUpdates) =>
      system.updateExperiments(updates),
    onMutate: (updates) =>
      beginExperimentsCacheTransaction({ queryClient, updates }),
    onError: (_error, updates, transaction) => {
      rollbackExperimentsCacheTransaction({
        queryClient,
        transaction,
        updates,
      });
      if (isLastPendingSettingsWrite(queryClient)) {
        invalidateSystemConfig({ queryClient });
      }
    },
    onSuccess: () => {
      if (isLastPendingSettingsWrite(queryClient)) {
        invalidateSystemConfig({ queryClient });
      }
    },
  });
}

export function keyboardSettingsMutationOptions(
  queryClient: QueryClient,
  system: Pick<typeof sdk.system, "updateKeyboardSettings"> = sdk.system,
) {
  return mutationOptions({
    meta: {
      errorMessage: "Failed to update keyboard shortcuts.",
    },
    mutationFn: (overrides: AppKeybindingOverrides) =>
      system.updateKeyboardSettings(overrides),
    onMutate: (overrides) =>
      beginKeyboardSettingsCacheTransaction({ overrides, queryClient }),
    onError: (_error, _overrides, context) => {
      rollbackKeyboardSettingsCacheTransaction({
        queryClient,
        transaction: context,
      });
    },
    onSuccess: () => {
      invalidateSystemConfig({ queryClient });
    },
  });
}

export function appearanceMutationOptions(
  queryClient: QueryClient,
  theme: Pick<typeof sdk.theme, "set"> = sdk.theme,
) {
  return mutationOptions({
    meta: {
      errorMessage: "Failed to update appearance.",
    },
    mutationFn: (selection: AppThemeSelection | string) =>
      typeof selection === "string"
        ? theme.set(selection)
        : theme.set(selection),
    onSuccess: () => {
      invalidateSystemConfig({ queryClient });
    },
  });
}
