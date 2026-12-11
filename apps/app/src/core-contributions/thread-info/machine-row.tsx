import type { ExperimentalThreadInfoProps } from "@get-bb/plugin-sdk";
import {
  experimental_DetailRow as DetailRow,
  experimental_ProviderIcon as ProviderIcon,
  experimental_useEnvironment as useEnvironment,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";

const DETAIL_ROW_ICON_CLASS =
  "size-(--bb-detail-row-icon-size) min-h-0 min-w-0 shrink-0 text-subtle-foreground";

export default function MachineRow({
  environment: threadEnvironment,
}: ExperimentalThreadInfoProps) {
  const { environment } = useEnvironment(threadEnvironment?.id ?? "");
  if (environment === null) return null;
  const machine = environment.host?.named === true ? environment.host : null;
  if (machine === null) return null;
  return (
    <DetailRow
      label={
        <span className="flex items-center gap-1.5">
          {machine.machineProvider === null ? (
            <Icon
              name={machine.icon}
              className={cn("size-3.5 shrink-0", DETAIL_ROW_ICON_CLASS)}
              aria-hidden
            />
          ) : (
            <ProviderIcon
              providerKind="machine"
              provider={machine.machineProvider}
              fallback="Zap"
              className={cn("size-3.5 shrink-0", DETAIL_ROW_ICON_CLASS)}
            />
          )}
          <span className="min-w-0 truncate">Machine</span>
        </span>
      }
    >
      <span
        className="flex min-w-0 items-center gap-1"
        title={`${machine.name} (${
          environment.hostLifecycle !== "active"
            ? "unavailable"
            : machine.connected
              ? "connected"
              : "offline"
        })`}
      >
        <span className="min-w-0 truncate">{machine.name}</span>
        {machine.connected || environment.hostLifecycle !== "active" ? null : (
          <span className="shrink-0 text-muted-foreground">(offline)</span>
        )}
      </span>
    </DetailRow>
  );
}
