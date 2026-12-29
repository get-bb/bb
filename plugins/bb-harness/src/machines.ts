export type PermissionMode = "accept-edits" | "auto" | "full";

export interface MachineRecord {
  id: string;
  name: string;
  status: string;
  maxPermissionMode: PermissionMode;
  type?: "persistent" | "ephemeral";
  ownerThreadId?: string | null;
}

export interface Machine {
  id: string;
  name: string;
  online: boolean;
  permissionCeiling: PermissionMode;
  sandbox: boolean;
  ownerThreadId: string | null;
}

export interface MachineList {
  shown: Machine[];
  hidden: number;
}

export interface Machines {
  listFor(threadId: string | undefined): Promise<MachineList>;
  resolve(name: string, threadId: string | undefined): Promise<Machine>;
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
  "This agent can use no machine: none is connected to this bb server, or somebody who can write in this thread may not use the machines of this bb. An agent uses only the machines that everyone who can write to it may use. The owner can give machines to that person for this thread, in the thread's Share dialog or with `bb people give <person> editor --thread <id> --machine <id-or-name>`.";

export function hiddenText(hidden: number): string {
  return hidden === 1
    ? "1 sandbox this thread did not make is not listed; it can still be named."
    : `${hidden} sandboxes this thread did not make are not listed; they can still be named.`;
}

function describeMachines({ shown, hidden }: MachineList): string {
  if (shown.length === 0 && hidden === 0) {
    return NO_MACHINES_TEXT;
  }
  return [
    ...(shown.length === 0
      ? []
      : [
          `The machines are: ${shown
            .map(
              (machine) =>
                `${machine.name} (id ${machine.id}, ${machine.online ? "online" : "offline"})`,
            )
            .join(", ")}.`,
        ]),
    ...(hidden === 0 ? [] : [hiddenText(hidden)]),
  ].join(" ");
}

function listOf(
  machines: readonly Machine[],
  threadId: string | undefined,
): MachineList {
  const shown = machines.filter(
    (machine) =>
      !machine.sandbox ||
      (threadId !== undefined && machine.ownerThreadId === threadId),
  );
  return { shown, hidden: machines.length - shown.length };
}

export function createMachines(
  listRecords: () => Promise<readonly MachineRecord[]>,
): Machines {
  async function all(): Promise<Machine[]> {
    return (await listRecords()).map((record) => ({
      id: record.id,
      name: record.name,
      online: record.status === "connected",
      permissionCeiling: record.maxPermissionMode,
      sandbox: record.type === "ephemeral",
      ownerThreadId: record.ownerThreadId ?? null,
    }));
  }

  return {
    async listFor(threadId) {
      return listOf(await all(), threadId);
    },

    async resolve(name, threadId) {
      const machines = await all();
      const wanted = name.trim();
      const byId = machines.find((machine) => machine.id === wanted);
      const sameName = machines.filter(
        (machine) => machine.name.toLowerCase() === wanted.toLowerCase(),
      );
      const listed = listOf(sameName, threadId).shown;
      const named = listed.length > 0 ? listed : sameName;
      if (byId === undefined && named.length > 1) {
        throw new Error(
          `More than one machine is named "${wanted}": name it by id. ${describeMachines(listOf(machines, threadId))}`,
        );
      }
      const machine = byId ?? named[0];
      if (machine === undefined) {
        throw new Error(
          `There is no machine "${wanted}". ${describeMachines(listOf(machines, threadId))}`,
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
