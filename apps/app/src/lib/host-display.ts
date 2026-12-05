import {
  machineIconName,
  type MachineIconInput,
} from "@bb/domain/machine-icon";
import type { IconName } from "@bb/shared-ui/icon";

const UNKNOWN_MACHINE: MachineIconInput = { kind: null, os: null };

export function persistentHostIconName(
  host: MachineIconInput | null,
): IconName {
  return machineIconName(host ?? UNKNOWN_MACHINE);
}
