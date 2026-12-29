import type { Host } from "@bb/domain";
import {
  machineProviderOf,
  type MachineProviderPresentation,
} from "@bb/domain/machine-icon";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import { persistentHostIconName } from "@/lib/host-display";
import { MachineProviderIcon } from "@/components/plugin/MachineProviderIcon";

export type MachineLabelHost = Pick<
  Host,
  "kind" | "machineProviderId" | "name" | "os" | "type"
>;

export function MachineIcon({
  host,
  machineProvider,
  className,
}: {
  host: MachineLabelHost;
  machineProvider?: MachineProviderPresentation | null;
  className?: string;
}) {
  const provider = machineProviderOf(host, machineProvider);
  if (provider === null) {
    return (
      <Icon
        name={persistentHostIconName(host)}
        className={cn("size-3.5 shrink-0", className)}
        aria-hidden
      />
    );
  }
  return (
    <MachineProviderIcon
      provider={provider}
      className={cn("size-3.5 shrink-0", className)}
    />
  );
}

export function MachineLabel({
  host,
  machineProvider,
  className,
  iconClassName,
  nameClassName,
}: {
  host: MachineLabelHost;
  machineProvider?: MachineProviderPresentation | null;
  className?: string;
  iconClassName?: string;
  nameClassName?: string;
}) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
      <MachineIcon
        host={host}
        machineProvider={machineProvider}
        className={iconClassName}
      />
      <span className={cn("min-w-0 truncate", nameClassName)}>{host.name}</span>
    </span>
  );
}
