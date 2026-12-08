import { and, eq, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import type { DbConnection, DbTransaction } from "../connection.js";
import {
  environments,
  hosts,
  threadEnvironmentLinks,
  threads,
} from "../schema.js";
import { liveThread, threadHoldsEnvironment } from "./threads.js";

type Connection = DbConnection | DbTransaction;

export function listProviderMachines(db: Connection, providerId: string) {
  return db
    .select()
    .from(hosts)
    .where(
      and(
        eq(hosts.machineProviderId, providerId),
        isNull(hosts.destroyedAt),
        ne(hosts.phase, "destroyed"),
      ),
    )
    .all();
}

/**
 * Whether a thread that still holds environments runs in an environment on
 * the machine, or links one.
 */
export function machineHasLiveThreads(db: Connection, hostId: string): boolean {
  return (
    db
      .select({ id: threads.id })
      .from(threads)
      .innerJoin(environments, eq(threads.environmentId, environments.id))
      .where(and(eq(environments.hostId, hostId), threadHoldsEnvironment))
      .limit(1)
      .get() !== undefined ||
    db
      .select({ id: threads.id })
      .from(environments)
      .innerJoin(
        threadEnvironmentLinks,
        eq(threadEnvironmentLinks.environmentId, environments.id),
      )
      .innerJoin(threads, eq(threads.id, threadEnvironmentLinks.threadId))
      .where(
        and(
          eq(environments.hostId, hostId),
          ne(environments.status, "destroyed"),
          threadHoldsEnvironment,
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

function machineHasThreadLaunchWhere(
  db: Connection,
  hostId: string,
  threadCondition: SQL | undefined,
): boolean {
  return (
    db
      .select({ id: threads.id })
      .from(hosts)
      .innerJoin(
        threads,
        or(
          eq(hosts.launchKey, threads.id),
          eq(hosts.ownerThreadId, threads.id),
        ),
      )
      .where(
        and(eq(hosts.id, hostId), isNull(hosts.destroyedAt), threadCondition),
      )
      .limit(1)
      .get() !== undefined
  );
}

export function machineHasLiveThreadLaunch(
  db: Connection,
  hostId: string,
): boolean {
  return machineHasThreadLaunchWhere(db, hostId, threadHoldsEnvironment);
}

export function machineHasPendingThreads(
  db: Connection,
  hostId: string,
): boolean {
  const intent = sql`case json_extract(${threads.startupContext}, '$.kind')
    when 'pending' then json_extract(${threads.startupContext}, '$.environmentIntent')
    when 'provisioning' then json_extract(${threads.startupContext}, '$.request.environmentIntent')
  end`;
  return (
    db
      .select({ id: threads.id })
      .from(threads)
      .leftJoin(
        environments,
        or(
          and(
            eq(environments.ownerThreadId, threads.id),
            eq(threads.status, "starting"),
          ),
          and(
            sql`json_extract(${intent}, '$.type') = 'reuse'`,
            eq(
              environments.id,
              sql`json_extract(${intent}, '$.environmentId')`,
            ),
          ),
        ),
      )
      .where(
        and(
          inArray(threads.status, ["pending", "starting"]),
          liveThread,
          or(
            and(
              eq(environments.hostId, hostId),
              inArray(environments.status, [
                "creating",
                "provisioning",
                "ready",
              ]),
              isNull(environments.teardownStatus),
            ),
            sql`json_extract(${intent}, '$.type') = 'provider'
          and json_extract(${intent}, '$.machine.type') = 'existing'
          and json_extract(${intent}, '$.machine.hostId') = ${hostId}`,
          ),
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

export function machineHasProvisioningEnvironment(
  db: Connection,
  hostId: string,
): boolean {
  return (
    db
      .select({ id: environments.id })
      .from(environments)
      .where(
        and(
          eq(environments.hostId, hostId),
          inArray(environments.status, ["creating", "provisioning"]),
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

export function machineHasStartingThreadLaunch(
  db: Connection,
  hostId: string,
): boolean {
  return machineHasThreadLaunchWhere(
    db,
    hostId,
    and(eq(threads.status, "starting"), liveThread),
  );
}

const RUNNING_TURN_THREAD_STATUSES = ["active", "stopping"] as const;

export interface HostRunningTurnThread {
  id: string;
  status: (typeof threads.$inferSelect)["status"];
  environmentId: string | null;
}

export function listRunningTurnThreadsOnHost(
  db: Connection,
  hostId: string,
): HostRunningTurnThread[] {
  return db
    .select({
      id: threads.id,
      status: threads.status,
      environmentId: threads.environmentId,
    })
    .from(threads)
    .innerJoin(environments, eq(threads.environmentId, environments.id))
    .where(
      and(
        eq(environments.hostId, hostId),
        inArray(threads.status, [...RUNNING_TURN_THREAD_STATUSES]),
      ),
    )
    .all();
}

export function hostHasRunningTurnThread(
  db: Connection,
  hostId: string,
): boolean {
  return (
    db
      .select({ id: threads.id })
      .from(threads)
      .innerJoin(environments, eq(threads.environmentId, environments.id))
      .where(
        and(
          eq(environments.hostId, hostId),
          inArray(threads.status, [...RUNNING_TURN_THREAD_STATUSES]),
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}
