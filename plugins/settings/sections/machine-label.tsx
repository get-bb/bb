import type { Host } from "@bb/domain";
import {
  machineProviderOf,
  type MachineProviderPresentation,
} from "@bb/domain/machine-icon";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import { machineIconName, ProviderIcon } from "@get-bb/plugin/ui";

export function MachineLabel({
  host,
  machineProvider,
  nameClassName,
}: {
  host: Host;
  machineProvider: MachineProviderPresentation | null;
  nameClassName?: string;
}) {
  const provider = machineProviderOf(host, machineProvider);
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      {provider === null ? (
        <Icon
          name={machineIconName(host)}
          className="size-3.5 shrink-0"
          aria-hidden
        />
      ) : (
        <ProviderIcon
          providerKind="machine"
          provider={provider}
          fallback="Zap"
          className="size-3.5 shrink-0"
        />
      )}
      <span className={cn("min-w-0 truncate", nameClassName)}>{host.name}</span>
    </span>
  );
}
