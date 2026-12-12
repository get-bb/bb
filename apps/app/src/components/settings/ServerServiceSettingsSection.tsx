import type {
  SystemServerServiceInstallResult,
  SystemServerServiceStatus,
} from "@bb/server-contract";
import { Button } from "@bb/shared-ui/button";
import {
  SettingsSection,
  SettingsWithControl,
} from "@bb/shared-ui/settings-section";
import { appToast } from "@/components/ui/app-toast";
import { useInstallServerService } from "@/hooks/mutations/settings-page-mutations";
import { useServerServiceStatus } from "@/hooks/queries/system-settings-queries";

export const SERVER_SERVICE_SETTING_LABEL = "Run in the background";

interface ServerServiceSettingsSectionContentProps {
  onInstall: () => void;
  pending: boolean;
  status: SystemServerServiceStatus;
}

export function describeServerServiceStatus(
  status: SystemServerServiceStatus,
): string {
  if (status.serviceFile === null) {
    return "Install a background service that starts bb when you log in and restarts it if it stops, so agents keep working after you quit the app. bb restarts to hand over to the service, which stops agents that are working now.";
  }
  if (status.state === "running") {
    return `bb runs as a background service (${status.serviceFile}) and keeps running when you quit the app. Remove it with bb server uninstall-service.`;
  }
  return `The background service (${status.serviceFile}) is installed but not running. Check it with bb server service-status.`;
}

export function describeServerServiceInstall(
  result: SystemServerServiceInstallResult,
): string {
  return result.handoff === "restarting"
    ? "bb is restarting as a background service. This page reconnects when it is back."
    : "Installed the background service. It takes over once this bb stops: quit the app or run bb-app stop.";
}

export function ServerServiceSettingsSectionContent({
  onInstall,
  pending,
  status,
}: ServerServiceSettingsSectionContentProps) {
  const installed = status.serviceFile !== null;
  return (
    <SettingsSection title="Background service">
      <SettingsWithControl
        controlPlacement="trailing"
        label={SERVER_SERVICE_SETTING_LABEL}
        {...(installed ? { labelBadge: "Installed" } : {})}
        description={describeServerServiceStatus(status)}
      >
        {installed ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={onInstall}
            aria-label={`Install ${SERVER_SERVICE_SETTING_LABEL}`}
          >
            Install
          </Button>
        )}
      </SettingsWithControl>
    </SettingsSection>
  );
}

export function ServerServiceSettingsSection() {
  const statusQuery = useServerServiceStatus();
  const installServerService = useInstallServerService();
  const status = statusQuery.data;
  if (
    status === undefined ||
    (status.unsupportedReason !== null && status.serviceFile === null)
  ) {
    return null;
  }
  return (
    <ServerServiceSettingsSectionContent
      status={status}
      pending={installServerService.isPending || statusQuery.isRefetching}
      onInstall={() =>
        installServerService.mutate(undefined, {
          onSuccess: (result) => {
            appToast.success(describeServerServiceInstall(result));
          },
          onSettled: () => {
            void statusQuery.refetch();
          },
        })
      }
    />
  );
}
