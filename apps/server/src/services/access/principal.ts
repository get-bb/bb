import { shareMessageQueue } from "../threads/message-queue.js";
import {
  agentReach,
  createViewerConnections,
  getHost,
  getOwnerUserId,
  getThread,
  hostIdForConnectMachine,
  personReach,
  type DbConnection,
  type Reach,
  type ViewerConnections,
} from "@bb/db";
import type { RequestAccess } from "../../request-access.js";
import type { RequestSource } from "../../request-context.js";

/**
 * Who a request comes from. `RequestAccess` says how it got in, and
 * `RequestSource` which program sent it; this says who is responsible for it.
 */
export type Principal =
  | { kind: "person"; userId: string }
  /** An agent, proven by the token of its thread. */
  | { kind: "agent"; threadId: string; userId: string }
  /** A machine without a proven thread stands for the person who owns it. */
  | { kind: "machine"; hostId: string | null; userId: string }
  /** A plugin working on its own. During a call it stands for the caller. */
  | { kind: "plugin"; pluginId: string; userId: string };

/** The person or agent that a plugin's call is made for. */
export type ActingFor =
  | { kind: "person"; userId: string }
  | { kind: "agent"; threadId: string };

export function writeActingFor(actingFor: ActingFor): string {
  return actingFor.kind === "person"
    ? `person:${actingFor.userId}`
    : `agent:${actingFor.threadId}`;
}

export function readActingFor(value: string): ActingFor | null {
  const [kind, id] = value.split(":", 2);
  if (id === undefined || id === "") return null;
  if (kind === "person") return { kind, userId: id };
  return kind === "agent" ? { kind, threadId: id } : null;
}

export function resolvePrincipal(
  db: DbConnection,
  access: RequestAccess,
  source: RequestSource,
  actingFor: ActingFor | null,
): Principal | null {
  if (access.kind === "anonymous" || access.kind === "oauth") return null;
  if (source.kind === "plugin")
    return actingFor === null
      ? {
          kind: "plugin",
          pluginId: source.pluginId,
          userId: getOwnerUserId(db),
        }
      : principalOf(db, actingFor);
  if (source.kind === "agent") {
    const thread = getThread(db, source.threadId);
    if (thread !== null)
      return {
        kind: "agent",
        threadId: thread.id,
        userId: thread.createdByUserId,
      };
  }
  if (access.kind === "machine") {
    const hostId =
      access.via === "host-key"
        ? access.hostId
        : access.connectMachineId === null
          ? null
          : hostIdForConnectMachine(db, access.connectMachineId);
    const host = hostId === null ? null : getHost(db, hostId);
    return {
      kind: "machine",
      hostId,
      userId:
        (access.via === "connect" ? access.userId : undefined) ??
        host?.ownerUserId ??
        getOwnerUserId(db),
    };
  }
  return {
    kind: "person",
    userId:
      access.via === "credential"
        ? access.credential.userId
        : access.via === "account"
          ? access.userId
          : getOwnerUserId(db),
  };
}

export function principalOf(db: DbConnection, actingFor: ActingFor): Principal {
  if (actingFor.kind === "person") return actingFor;
  const thread = getThread(db, actingFor.threadId);
  return {
    ...actingFor,
    userId: thread?.createdByUserId ?? getOwnerUserId(db),
  };
}

export function reachOf(db: DbConnection, principal: Principal): Reach {
  return principal.kind === "agent"
    ? agentReach(db, principal.threadId)
    : personReach(db, principal.userId);
}

const viewersByDb = new WeakMap<DbConnection, ViewerConnections>();

/** Closes the read connections of other people, for a server that stops. */
export function closeViewers(db: DbConnection): void {
  viewersByDb.get(db)?.close();
  viewersByDb.delete(db);
}

/**
 * The same dependencies with a database that holds only what the caller can
 * see. The owner gets the normal one, so a bb with one person is unchanged.
 */
export function viewOf<Deps extends { db: DbConnection }>(
  deps: Deps,
  caller: { principal: Principal; reach: Reach },
): Deps {
  const { principal, reach } = caller;
  if (
    reach.everything &&
    (principal.kind === "agent" || principal.userId === getOwnerUserId(deps.db))
  )
    return deps;
  let viewers = viewersByDb.get(deps.db);
  if (viewers === undefined) {
    viewers = createViewerConnections(deps.db);
    viewersByDb.set(deps.db, viewers);
  }
  const key =
    principal.kind === "agent"
      ? `agent:${principal.threadId}`
      : `person:${principal.userId}`;
  const db = viewers.open(key, reach);
  shareMessageQueue(deps.db, db);
  return { ...deps, db };
}
