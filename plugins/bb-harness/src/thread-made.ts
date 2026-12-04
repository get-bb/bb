export interface MadeMachine {
  id: string;
  name: string;
  status: string;
  lifecycle: { phase: string; suspendedAt?: number | null };
}

export interface MadeEnvironment {
  id: string;
  name: string | null;
  hostId: string;
  path: string | null;
  status: string;
  environmentProviderId?: string | null;
}

export interface ThreadMadeSource {
  machines(threadId: string): Promise<readonly MadeMachine[]>;
  environments(threadId: string): Promise<readonly MadeEnvironment[]>;
  machineName(hostId: string): Promise<string>;
}

function machineState(machine: MadeMachine): string {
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

export async function describeThreadMade(
  source: ThreadMadeSource,
  threadId: string,
): Promise<string> {
  const [machines, environments] = await Promise.all([
    source.machines(threadId),
    source.environments(threadId),
  ]);
  if (machines.length === 0 && environments.length === 0) {
    return "";
  }
  const lines = [
    "What this thread made",
    "bb removes these after this thread is archived or deleted. Remove one sooner with hosts.delete or environments.delete.",
  ];
  for (const machine of machines) {
    lines.push(
      `- machine ${machine.name} (id ${machine.id}): ${machineState(machine)}`,
    );
  }
  for (const environment of environments) {
    const where =
      machines.find((machine) => machine.id === environment.hostId)?.name ??
      (await source.machineName(environment.hostId));
    const kind = environment.environmentProviderId ?? "environment";
    lines.push(
      `- ${kind}${environment.name === null ? "" : ` "${environment.name}"`} (id ${environment.id}) on machine ${where}: ${environment.path === null ? environment.status : `${environment.status}, at ${environment.path}`}`,
    );
  }
  return lines.join("\n");
}
