import type { MachineProviderPresentation } from "@bb/domain/machine-icon";
import { ProviderIcon } from "./ProviderIcon";

export function MachineProviderIcon({
  provider,
  className,
}: {
  provider: MachineProviderPresentation;
  className?: string;
}) {
  return (
    <ProviderIcon
      providerKind="machine"
      provider={provider}
      fallback="Zap"
      className={className}
    />
  );
}
