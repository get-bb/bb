import { machineIconName } from "@bb/domain/machine-icon";
import type { ExperimentalMachineIconInput } from "./app-contract.js";

/**
 * The icon bb shows for a machine, as a name for `experimental_Icon`: the
 * machine's kind (laptop, desktop, server or cloud) with its operating
 * system's mark cut into the corner. A machine whose kind is not known yet
 * gets a plain computer.
 */
export function experimental_machineIconName(
  machine: ExperimentalMachineIconInput,
): string {
  return machineIconName(machine);
}
