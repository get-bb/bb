import { useMemo } from "react";
import type { Host } from "@bb/domain";
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
} from "@bb/shared-ui/dropdown-menu";
import { Icon } from "@bb/shared-ui/icon";
import { OptionDisplay } from "@bb/shared-ui/option-display";
import { OptionPicker, type PickerOption } from "@bb/shared-ui/option-picker";

interface ResolveTerminalHostArgs {
  hosts: readonly Host[];
  preferredHostId: string | null;
  primaryHostId: string | null;
}

interface TerminalHostSelectorProps {
  inMenu?: boolean;
  hosts: readonly Host[];
  isLoading: boolean;
  onChange: (hostId: string) => void;
  selectedHostId: string | null;
}

const CONTROL_CLASS_NAME = "h-6 max-w-40 px-1.5 text-xs";

export function resolveTerminalHost({
  hosts,
  preferredHostId,
  primaryHostId,
}: ResolveTerminalHostArgs): Host | null {
  const preferredHost =
    hosts.find((host) => host.id === preferredHostId) ?? null;
  if (preferredHost?.status === "connected") {
    return preferredHost;
  }

  const primaryHost = hosts.find((host) => host.id === primaryHostId) ?? null;
  if (primaryHost?.status === "connected") {
    return primaryHost;
  }

  return (
    hosts.find((host) => host.status === "connected") ??
    preferredHost ??
    primaryHost ??
    hosts[0] ??
    null
  );
}

export function TerminalHostSelector({
  inMenu = false,
  hosts,
  isLoading,
  onChange,
  selectedHostId,
}: TerminalHostSelectorProps) {
  const options = useMemo<readonly PickerOption<string>[]>(
    () =>
      hosts.map((host) => ({
        value: host.id,
        label: host.name,
        ...(host.status === "connected"
          ? {}
          : { disabled: true, disabledReason: "Offline" }),
      })),
    [hosts],
  );

  const selectedHost =
    hosts.find((host) => host.id === selectedHostId) ?? hosts[0];

  if (inMenu) {
    return (
      <DropdownMenuGroup aria-label="Machine">
        <DropdownMenuLabel>Machine</DropdownMenuLabel>
        {isLoading || options.length === 0 ? (
          <DropdownMenuItem disabled>
            {isLoading ? "Loading…" : "No machines"}
          </DropdownMenuItem>
        ) : (
          options.map((option) => (
            <DropdownMenuItem
              key={option.value}
              role="menuitemradio"
              aria-checked={option.value === selectedHost?.id}
              disabled={option.disabled}
              onSelect={() => onChange(option.value)}
            >
              <span className="min-w-0 max-w-64 break-all">{option.label}</span>
              {option.disabledReason ? (
                <span className="text-muted-foreground">
                  {option.disabledReason}
                </span>
              ) : null}
              {option.value === selectedHost?.id ? (
                <Icon name="Check" aria-hidden className="ml-auto" />
              ) : null}
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuGroup>
    );
  }

  if (isLoading) {
    return (
      <OptionDisplay
        label="Machine"
        value="Loading…"
        className={CONTROL_CLASS_NAME}
      />
    );
  }

  if (hosts.length === 0) {
    return (
      <OptionDisplay
        label="Machine"
        value="No machines"
        className={CONTROL_CLASS_NAME}
      />
    );
  }

  if (selectedHost === undefined) {
    return null;
  }
  if (hosts.length === 1) {
    return (
      <OptionDisplay
        label="Machine"
        value={selectedHost.name}
        className={CONTROL_CLASS_NAME}
      />
    );
  }

  return (
    <OptionPicker
      align="end"
      label="Machine"
      value={selectedHost.id}
      options={options}
      onChange={onChange}
      muted
      className={CONTROL_CLASS_NAME}
      contentClassName="max-w-72"
    />
  );
}
