export interface MadeMachineRecord {
  id: string;
  name: string;
  status: string;
  lifecycle: { phase: string; suspendedAt?: number | null };
}

export interface MadeEnvironmentRecord {
  id: string;
  name: string | null;
  hostId: string;
  path: string | null;
  status: string;
  environmentProviderId?: string | null;
}

export interface ThreadEnvironmentSource {
  machines(threadId: string): Promise<readonly MadeMachineRecord[]>;
  environments(threadId: string): Promise<readonly MadeEnvironmentRecord[]>;
  machineName(hostId: string): Promise<string>;
}

export type ThreadMachine = {
  id: string;
  name: string;
  state: string;
};

export type ThreadEnvironment = {
  id: string;
  name: string | null;
  provider: string | null;
  machine: string;
  machineId: string;
  path: string | null;
  status: string;
};

export type ThreadEnvironments = {
  machines: ThreadMachine[];
  environments: ThreadEnvironment[];
};

export const NOTHING_MADE_TEXT =
  "This thread has made no machines and no environments.";

const REMOVAL_NOTE =
  "bb removes these after this thread is archived or deleted. Remove one sooner with hosts.delete or environments.delete.";

function machineState(machine: MadeMachineRecord): string {
  if (machine.lifecycle.phase !== "active") {
    return machine.lifecycle.phase;
  }
  if (
    machine.lifecycle.suspendedAt !== null &&
    machine.lifecycle.suspendedAt !== undefined
  ) {
    return "paused, wakes on the next command";
  }
  return machine.status === "connected" ? "online" : "offline";
}

export async function listThreadEnvironments(
  source: ThreadEnvironmentSource,
  threadId: string | undefined,
): Promise<ThreadEnvironments> {
  if (threadId === undefined) {
    return { machines: [], environments: [] };
  }
  const [machines, environments] = await Promise.all([
    source.machines(threadId),
    source.environments(threadId),
  ]);
  const live = environments.filter(
    (environment) => environment.status !== "destroyed",
  );
  return {
    machines: machines.map((machine) => ({
      id: machine.id,
      name: machine.name,
      state: machineState(machine),
    })),
    environments: await Promise.all(
      live.map(async (environment) => ({
        id: environment.id,
        name: environment.name,
        provider: environment.environmentProviderId ?? null,
        machine:
          machines.find((machine) => machine.id === environment.hostId)?.name ??
          (await source.machineName(environment.hostId)),
        machineId: environment.hostId,
        path: environment.path,
        status: environment.status,
      })),
    ),
  };
}

export function describeThreadEnvironments(made: ThreadEnvironments): string {
  if (made.machines.length === 0 && made.environments.length === 0) {
    return NOTHING_MADE_TEXT;
  }
  return [
    ...made.machines.map(
      (machine) =>
        `machine ${machine.name} (id ${machine.id}): ${machine.state}`,
    ),
    ...made.environments.map((environment) => {
      const kind = environment.provider ?? "environment";
      const name = environment.name === null ? "" : ` "${environment.name}"`;
      const state =
        environment.path === null
          ? environment.status
          : `${environment.status}, at ${environment.path}`;
      return `${kind}${name} (id ${environment.id}) on machine ${environment.machine}: ${state}`;
    }),
    REMOVAL_NOTE,
  ].join("\n");
}
