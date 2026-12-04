export type PermissionMode = "accept-edits" | "auto" | "full";

export interface MachineRecord {
  id: string;
  name: string;
  status: string;
  maxPermissionMode: PermissionMode;
  ownerThreadId?: string | null;
}

export interface Machine {
  id: string;
  name: string;
  online: boolean;
  permissionCeiling: PermissionMode;
  ownerThreadId: string | null;
}

export interface Machines {
  list(): Promise<Machine[]>;
  resolve(name: string): Promise<Machine>;
}

export function describeAccess(machine: Machine): string {
  return machine.permissionCeiling === "full"
    ? "full access"
    : `limited to ${machine.permissionCeiling} by its owner, so this agent can only read files there`;
}

export function ceilingRefusal(machine: Machine): string | null {
  return machine.permissionCeiling === "full"
    ? null
    : `The machine "${machine.name}" limits permission mode to ${machine.permissionCeiling}, and this agent only works with full access, so it cannot run commands or change files there. It can still read files there.`;
}

export const NO_MACHINES_TEXT =
  "No machine is connected to this bb server. A machine has to be enrolled before commands can run or files can be read.";

function describeMachines(machines: readonly Machine[]): string {
  return machines.length === 0
    ? NO_MACHINES_TEXT
    : `The machines are: ${machines
        .map(
          (machine) =>
            `${machine.name} (id ${machine.id}, ${machine.online ? "online" : "offline"})`,
        )
        .join(", ")}.`;
}

export function createMachines(
  listRecords: () => Promise<readonly MachineRecord[]>,
): Machines {
  async function list(): Promise<Machine[]> {
    return (await listRecords()).map((record) => ({
      id: record.id,
      name: record.name,
      online: record.status === "connected",
      permissionCeiling: record.maxPermissionMode,
      ownerThreadId: record.ownerThreadId ?? null,
    }));
  }

  return {
    list,

    async resolve(name) {
      const machines = await list();
      const wanted = name.trim();
      const byId = machines.find((machine) => machine.id === wanted);
      const named = machines.filter(
        (machine) => machine.name.toLowerCase() === wanted.toLowerCase(),
      );
      if (byId === undefined && named.length > 1) {
        throw new Error(
          `More than one machine is named "${wanted}": name it by id. ${describeMachines(machines)}`,
        );
      }
      const machine = byId ?? named[0];
      if (machine === undefined) {
        throw new Error(
          `There is no machine "${wanted}". ${describeMachines(machines)}`,
        );
      }
      if (!machine.online) {
        throw new Error(
          `The machine "${machine.name}" is offline, so nothing can run on it now.`,
        );
      }
      return machine;
    },
  };
}
