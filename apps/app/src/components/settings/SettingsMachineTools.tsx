import { useEffect, useState } from "react";
import { AddMachineDialog } from "@/components/dialogs/AddMachineDialog";
import { MachineReconnectDialog } from "@/components/machines/MachineReconnectDialog";
import { useUpdateHostPermissionCeiling } from "@/hooks/mutations/host-mutations";
import { useHosts } from "@/hooks/queries/host-queries";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import {
  formatHostUpdateStatus,
  hostCanRetryUpdate,
} from "@/lib/host-update-status";
import type { SettingsMachineToolsProps } from "@/lib/settings-slots";

export function SettingsMachineTools({ onReady }: SettingsMachineToolsProps) {
  const hosts = useHosts().data;
  const { localDaemonHostId: localHostId, platform: localPlatform } =
    useHostDaemon();
  const { mutateAsync: updateCeiling } = useUpdateHostPermissionCeiling();
  const [adding, setAdding] = useState(false);
  const [reconnectId, setReconnectId] = useState<string | null>(null);
  useEffect(() => {
    onReady({
      localHostId,
      localPlatform,
      updateOf: (host) => ({
        status: formatHostUpdateStatus(host),
        canRetry: hostCanRetryUpdate(host),
      }),
      add: () => setAdding(true),
      reconnect: setReconnectId,
      async setPermissionLimit(hostId, maxPermissionMode) {
        await updateCeiling({ hostId, maxPermissionMode });
      },
    });
  }, [localHostId, localPlatform, onReady, updateCeiling]);
  return (
    <>
      <AddMachineDialog open={adding} onOpenChange={setAdding} />
      <MachineReconnectDialog
        target={hosts?.find((host) => host.id === reconnectId) ?? null}
        onOpenChange={(open) => {
          if (!open) setReconnectId(null);
        }}
      />
    </>
  );
}
