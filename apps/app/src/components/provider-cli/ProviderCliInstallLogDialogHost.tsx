import { useSyncExternalStore } from "react";
import type { ProviderCliInstallLogDialogProps } from "@/components/dialogs/ProviderCliInstallLogDialog";
import { defineSplit } from "@/lib/define-split";
import {
  closeProviderCliInstallLog,
  getProviderCliInstallLogState,
  subscribeProviderCliInstallLog,
} from "./provider-cli-install-log";

const ProviderCliInstallLogDialog =
  defineSplit<ProviderCliInstallLogDialogProps>({
    id: "provider-cli-install-log-dialog",
    load: () =>
      import("@/components/dialogs/ProviderCliInstallLogDialog").then(
        (module) => module.ProviderCliInstallLogDialog,
      ),
    loading: () => null,
    tier: "preload",
    mountWhen: ({ state }) => state !== null,
    keepMounted: true,
  });

export function ProviderCliInstallLogDialogHost() {
  const state = useSyncExternalStore(
    subscribeProviderCliInstallLog,
    getProviderCliInstallLogState,
  );
  return (
    <ProviderCliInstallLogDialog
      state={state}
      onClose={closeProviderCliInstallLog}
    />
  );
}
