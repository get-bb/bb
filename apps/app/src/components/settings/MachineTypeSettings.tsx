import {
  defaultNotifyWhenOffline,
  MACHINE_KINDS,
  type Host,
  type MachineKind,
} from "@bb/domain";
import { cn } from "@bb/shared-ui/lib/utils";
import { MACHINE_KIND_LABELS } from "@bb/shared-ui/machine-icon";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb/shared-ui/select";
import {
  SETTINGS_INLINE_SELECT_CLASS,
  SettingsRow,
  SettingsRowList,
  SettingsSection,
  SettingsWithControl,
} from "@bb/shared-ui/settings-section";
import { Switch } from "@bb/shared-ui/switch";
import { useUpdateHostMachineSettings } from "@/hooks/mutations/host-mutations";
import { showMutationErrorToast } from "@/lib/mutation-errors";

const DETECTED_VALUE = "detected";

const KIND_PLURALS: Readonly<Record<MachineKind, string>> = {
  laptop: "laptops",
  desktop: "desktops",
  server: "servers",
  cloud: "cloud machines",
};

function kindLabel(kind: MachineKind | null): string {
  return kind === null ? "Unknown" : MACHINE_KIND_LABELS[kind];
}

function isMachineKind(value: string): value is MachineKind {
  return MACHINE_KINDS.some((kind) => kind === value);
}

export function offlineWarningDefaultText(kind: MachineKind | null): string {
  const machines =
    kind === null ? "machines of unknown type" : KIND_PLURALS[kind];
  return `Default for ${machines}: ${defaultNotifyWhenOffline(kind) ? "on" : "off"}.`;
}

export function MachineTypeSettings({ host }: { host: Host }) {
  const update = useUpdateHostMachineSettings();
  const save = (
    change: Pick<Host, "kindOverride"> | Pick<Host, "notifyWhenOffline">,
  ) =>
    update.mutate(
      { hostId: host.id, ...change },
      {
        onError: (error) => {
          showMutationErrorToast({
            error,
            fallbackMessage: `Couldn't change the settings for ${host.name}.`,
          });
        },
      },
    );
  const detectedLabel = `${kindLabel(host.detectedKind)} (detected)`;
  return (
    <SettingsSection title="Machine type">
      <SettingsRowList>
        <SettingsRow>
          <SettingsWithControl
            label="Type"
            description="Sets the machine's icon and whether it warns when offline. bb detects it from the hardware."
          >
            <Select
              value={host.kindOverride ?? DETECTED_VALUE}
              disabled={update.isPending}
              onValueChange={(value) =>
                save({ kindOverride: isMachineKind(value) ? value : null })
              }
            >
              <SelectTrigger
                className={cn(
                  SETTINGS_INLINE_SELECT_CLASS,
                  host.kindOverride === null && "text-subtle-foreground",
                )}
                aria-label="Type"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                <SelectItem value={DETECTED_VALUE}>{detectedLabel}</SelectItem>
                {MACHINE_KINDS.map((kind) => (
                  <SelectItem key={kind} value={kind}>
                    {MACHINE_KIND_LABELS[kind]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsWithControl>
        </SettingsRow>
        <SettingsRow>
          <SettingsWithControl
            label="Warn when offline"
            description={`Show a warning in the sidebar while this machine is offline. ${offlineWarningDefaultText(host.kind)}`}
          >
            <Switch
              checked={host.warnWhenOffline}
              disabled={update.isPending}
              aria-label="Warn when offline"
              onCheckedChange={(checked) =>
                save({
                  notifyWhenOffline:
                    checked === defaultNotifyWhenOffline(host.kind)
                      ? null
                      : checked,
                })
              }
            />
          </SettingsWithControl>
        </SettingsRow>
      </SettingsRowList>
    </SettingsSection>
  );
}
