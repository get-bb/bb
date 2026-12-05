import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb/shared-ui/confirm-delete-dialog";
import { useSdk } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { pluginAdminErrorMessage } from "./plugin-admin-error";
import {
  invalidatePluginCatalogSearch,
  invalidatePluginList,
  type PluginListItem,
} from "./data";

export function usePluginRemoval() {
  const { plugins } = useSdk();
  const queryClient = useQueryClient();
  const [target, setTarget] = useState<PluginListItem | null>(null);
  const mutation = useMutation({
    meta: { showErrorToast: false },
    mutationFn: (plugin: PluginListItem) => {
      if (
        plugin.provenance === "builtin" ||
        plugin.source.startsWith("builtin:")
      ) {
        throw new Error("Included plugins cannot be uninstalled.");
      }
      return plugins.remove({ pluginId: plugin.id });
    },
    onSuccess: (_data, plugin) => {
      toast.success("Plugin uninstalled", { description: plugin.id });
      setTarget(null);
      void invalidatePluginCatalogSearch({ queryClient });
      return invalidatePluginList({ queryClient });
    },
    onError: (error, plugin) => {
      toast.error("Plugin uninstall failed", {
        description: plugin.id + ": " + pluginAdminErrorMessage(error),
      });
    },
  });

  return {
    target,
    pending: mutation.isPending,
    open: (plugin: PluginListItem) => {
      if (
        plugin.provenance !== "builtin" &&
        !plugin.source.startsWith("builtin:")
      )
        setTarget(plugin);
    },
    close: () => {
      if (!mutation.isPending) setTarget(null);
    },
    confirm: () => {
      if (target !== null && !mutation.isPending) mutation.mutate(target);
    },
  };
}

interface PluginRemovalDialogProps {
  removal: ReturnType<typeof usePluginRemoval>;
}

export function PluginRemovalDialog({ removal }: PluginRemovalDialogProps) {
  return (
    <ConfirmDeleteDialog
      open={removal.target !== null}
      onOpenChange={(open) => {
        if (!open) removal.close();
      }}
    >
      {removal.target !== null ? (
        <ConfirmDeleteDialogContent
          title="Uninstall plugin?"
          description={`Uninstall "${removal.target.id}" and delete its managed files, settings, secrets, stored files, and schedules?`}
          confirmLabel="Uninstall"
          pending={removal.pending}
          onConfirm={removal.confirm}
          onCancel={removal.close}
        />
      ) : null}
    </ConfirmDeleteDialog>
  );
}
