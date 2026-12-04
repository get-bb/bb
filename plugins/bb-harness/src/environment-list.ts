export interface EnvironmentRecord {
  id: string;
  name: string | null;
  hostId: string;
  path: string | null;
  status: string;
  environmentProviderId?: string | null;
  heldBy?: string | null;
}

export interface EnvironmentSource {
  madeBy(threadId: string): Promise<readonly EnvironmentRecord[]>;
  all(limit: number): Promise<readonly EnvironmentRecord[]>;
}

export type ListedEnvironment = {
  id: string;
  name: string | null;
  provider: string | null;
  machine: string;
  machineId: string;
  path: string | null;
  status: string;
  madeByThisThread: boolean;
};

export interface EnvironmentListing {
  environments: ListedEnvironment[];
  more: boolean;
}

export const ALL_ENVIRONMENTS_LIMIT = 100;

export const MADE_BY_THREAD_NOTE =
  "bb removes what this thread made after the thread is archived or deleted. Remove one sooner with hosts.delete or environments.delete.";

export async function listEnvironments(args: {
  source: EnvironmentSource;
  threadId: string | undefined;
  all: boolean;
  machineName(hostId: string): string;
}): Promise<EnvironmentListing> {
  const records = args.all
    ? await args.source.all(ALL_ENVIRONMENTS_LIMIT + 1)
    : args.threadId === undefined
      ? []
      : await args.source.madeBy(args.threadId);
  const live = records.filter((record) => record.status !== "destroyed");
  const shown = args.all ? live.slice(0, ALL_ENVIRONMENTS_LIMIT) : live;
  return {
    more: args.all && records.length > ALL_ENVIRONMENTS_LIMIT,
    environments: shown.map((record) => ({
      id: record.id,
      name: record.name,
      provider: record.environmentProviderId ?? null,
      machine: args.machineName(record.hostId),
      machineId: record.hostId,
      path: record.path,
      status: record.status,
      madeByThisThread:
        args.threadId !== undefined &&
        record.heldBy === `thread:${args.threadId}`,
    })),
  };
}

export function describeEnvironment(environment: ListedEnvironment): string {
  const kind = environment.provider ?? "environment";
  const name = environment.name === null ? "" : ` "${environment.name}"`;
  const state =
    environment.path === null
      ? environment.status
      : `${environment.status}, at ${environment.path}`;
  return `${kind}${name} (id ${environment.id}) on machine ${environment.machine}: ${state}${environment.madeByThisThread ? ", made by this thread" : ""}`;
}
