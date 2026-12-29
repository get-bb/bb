import type {
  AccessLevel,
  AccessLogAction,
  AccessRole,
  IdentityProvider,
  PermissionMode,
  PluginAudience,
} from "@bb/domain";
import { PEOPLE_NOTE_OPERATION } from "@bb/domain";
import { and, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { DbConnection, DbQueryConnection } from "../connection.js";
import { createAccessInviteId, createUserId } from "../ids.js";
import {
  accessCredentials,
  accessGrants,
  accessInvites,
  accessLog,
  events,
  hosts,
  pendingInteractions,
  pluginAudiences,
  projects,
  threadMachineLists,
  threads,
  userIdentities,
  users,
} from "../schema.js";
import {
  forgetCachedAccess,
  hasOtherPeople,
  type AccessTarget,
} from "./access-roles.js";
import { setMemberThreadState } from "./member-state.js";
import { listEnvironmentsLinkedToThread } from "./thread-environment-links.js";
import { getOwnerUserId } from "./users.js";

const COMMANDS_READ = 500;

export type PersonRow = typeof users.$inferSelect;
export type AccessGrantRow = typeof accessGrants.$inferSelect;
export type AccessInviteRow = typeof accessInvites.$inferSelect;
export type AccessLogRow = typeof accessLog.$inferSelect;
export type UserIdentityRow = typeof userIdentities.$inferSelect;

export function getPerson(
  db: DbQueryConnection,
  userId: string,
): PersonRow | null {
  return db.select().from(users).where(eq(users.id, userId)).get() ?? null;
}

/** Everyone who ever was here, so old messages keep a name. */
export function listPeople(db: DbQueryConnection): PersonRow[] {
  return db
    .select()
    .from(users)
    .orderBy(desc(users.isOwner), users.createdAt, users.id)
    .all();
}

export function createPerson(
  db: DbQueryConnection,
  args: { displayName: string },
): PersonRow {
  const person = db
    .insert(users)
    .values({
      id: createUserId(),
      displayName: args.displayName,
      createdAt: Date.now(),
    })
    .returning()
    .get();
  forgetCachedAccess(db);
  return person;
}

export function renamePerson(
  db: DbQueryConnection,
  args: { userId: string; displayName: string },
): PersonRow | null {
  return (
    db
      .update(users)
      .set({ displayName: args.displayName })
      .where(eq(users.id, args.userId))
      .returning()
      .get() ?? null
  );
}

/**
 * The row stays, so that old threads and messages keep their author. Everything
 * that lets the person in goes. Returns the sign-ins to end.
 */
export function removePerson(
  db: DbConnection,
  userId: string,
): { credentialIds: string[] } {
  const result = db.transaction((tx) => {
    const credentialIds = tx
      .delete(accessCredentials)
      .where(eq(accessCredentials.userId, userId))
      .returning({ id: accessCredentials.id })
      .all()
      .map(({ id }) => id);
    tx.delete(accessGrants).where(eq(accessGrants.userId, userId)).run();
    tx.delete(userIdentities).where(eq(userIdentities.userId, userId)).run();
    tx.update(accessInvites)
      .set({ revokedAt: Date.now() })
      .where(
        and(
          eq(accessInvites.createdByUserId, userId),
          isNull(accessInvites.revokedAt),
        ),
      )
      .run();
    tx.update(users)
      .set({ removedAt: Date.now() })
      .where(and(eq(users.id, userId), eq(users.isOwner, false)))
      .run();
    return { credentialIds };
  });
  forgetCachedAccess(db);
  return result;
}

export function getUserByIdentity(
  db: DbQueryConnection,
  args: { provider: IdentityProvider; subject: string },
): PersonRow | null {
  return (
    db
      .select({
        id: users.id,
        displayName: users.displayName,
        isOwner: users.isOwner,
        createdAt: users.createdAt,
        removedAt: users.removedAt,
      })
      .from(userIdentities)
      .innerJoin(users, eq(users.id, userIdentities.userId))
      .where(
        and(
          eq(userIdentities.provider, args.provider),
          eq(userIdentities.subject, args.subject),
        ),
      )
      .get() ?? null
  );
}

export function linkIdentity(
  db: DbQueryConnection,
  args: {
    provider: IdentityProvider;
    subject: string;
    userId: string;
    label: string;
  },
): void {
  db.insert(userIdentities)
    .values({ ...args, createdAt: Date.now() })
    .onConflictDoUpdate({
      target: [userIdentities.provider, userIdentities.subject],
      set: { userId: args.userId, label: args.label },
    })
    .run();
}

export function listIdentities(db: DbQueryConnection): UserIdentityRow[] {
  return db.select().from(userIdentities).all();
}

export function listGrants(
  db: DbQueryConnection,
  filter: { target?: AccessTarget; userId?: string } = {},
): AccessGrantRow[] {
  return db
    .select()
    .from(accessGrants)
    .where(
      and(
        filter.userId === undefined
          ? undefined
          : eq(accessGrants.userId, filter.userId),
        filter.target === undefined
          ? undefined
          : and(
              eq(accessGrants.level, filter.target.level),
              eq(accessGrants.targetId, filter.target.id),
            ),
      ),
    )
    .orderBy(accessGrants.createdAt, accessGrants.userId)
    .all();
}

export function setGrant(
  db: DbQueryConnection,
  args: {
    userId: string;
    target: AccessTarget;
    role: AccessRole;
    inviteId: string | null;
    grantedByUserId: string | null;
  },
): void {
  const now = Date.now();
  const set = {
    role: args.role,
    inviteId: args.inviteId,
    grantedByUserId: args.grantedByUserId,
    updatedAt: now,
  };
  db.insert(accessGrants)
    .values({
      userId: args.userId,
      level: args.target.level,
      targetId: args.target.id,
      createdAt: now,
      ...set,
    })
    .onConflictDoUpdate({
      target: [
        accessGrants.userId,
        accessGrants.level,
        accessGrants.targetId,
      ],
      set,
    })
    .run();
  forgetCachedAccess(db);
}

export function deleteGrant(
  db: DbQueryConnection,
  args: { userId: string; target: AccessTarget },
): boolean {
  const { changes } = db
    .delete(accessGrants)
    .where(
      and(
        eq(accessGrants.userId, args.userId),
        eq(accessGrants.level, args.target.level),
        eq(accessGrants.targetId, args.target.id),
      ),
    )
    .run();
  forgetCachedAccess(db);
  return changes > 0;
}

export function createInvite(
  db: DbQueryConnection,
  args: {
    tokenHash: string;
    target: AccessTarget;
    role: AccessRole;
    note: string;
    maxUses: number;
    expiresAt: number;
    createdByUserId: string;
  },
): AccessInviteRow {
  const { target, ...rest } = args;
  return db
    .insert(accessInvites)
    .values({
      id: createAccessInviteId(),
      level: target.level,
      targetId: target.id,
      createdAt: Date.now(),
      ...rest,
    })
    .returning()
    .get();
}

export function listInvites(db: DbQueryConnection): AccessInviteRow[] {
  return db
    .select()
    .from(accessInvites)
    .orderBy(desc(accessInvites.createdAt))
    .all();
}

export function getInvite(
  db: DbQueryConnection,
  id: string,
): AccessInviteRow | null {
  return (
    db.select().from(accessInvites).where(eq(accessInvites.id, id)).get() ??
    null
  );
}

function usableInvite(tokenHash: string, now: number) {
  return and(
    eq(accessInvites.tokenHash, tokenHash),
    isNull(accessInvites.revokedAt),
    gt(accessInvites.expiresAt, now),
    lt(accessInvites.uses, accessInvites.maxUses),
  );
}

export function findUsableInvite(
  db: DbQueryConnection,
  tokenHash: string,
): AccessInviteRow | null {
  return (
    db
      .select()
      .from(accessInvites)
      .where(usableInvite(tokenHash, Date.now()))
      .get() ?? null
  );
}

/** Counts one use. Null when the link was used up, revoked or expired meanwhile. */
export function useInvite(
  db: DbQueryConnection,
  tokenHash: string,
): AccessInviteRow | null {
  return (
    db
      .update(accessInvites)
      .set({ uses: sql`${accessInvites.uses} + 1` })
      .where(usableInvite(tokenHash, Date.now()))
      .returning()
      .get() ?? null
  );
}

export function revokeInvite(db: DbQueryConnection, id: string): boolean {
  return (
    db
      .update(accessInvites)
      .set({ revokedAt: Date.now() })
      .where(and(eq(accessInvites.id, id), isNull(accessInvites.revokedAt)))
      .run().changes > 0
  );
}

export function recordAccessChange(
  db: DbQueryConnection,
  entry: {
    actorUserId: string | null;
    action: AccessLogAction;
    subjectUserId?: string | null;
    target?: AccessTarget;
    role?: AccessRole | null;
    detail?: string | null;
  },
): void {
  db.insert(accessLog)
    .values({
      at: Date.now(),
      actorUserId: entry.actorUserId,
      action: entry.action,
      subjectUserId: entry.subjectUserId ?? null,
      level: entry.target?.level ?? null,
      targetId: entry.target?.id ?? null,
      role: entry.role ?? null,
      detail: entry.detail ?? null,
    })
    .run();
}

export function listAccessLog(
  db: DbQueryConnection,
  args: { before?: number; limit: number },
): AccessLogRow[] {
  return db
    .select()
    .from(accessLog)
    .where(args.before === undefined ? undefined : lt(accessLog.id, args.before))
    .orderBy(desc(accessLog.id))
    .limit(args.limit)
    .all();
}

export function setPrivate(
  db: DbQueryConnection,
  target: { level: "project" | "thread"; id: string; isPrivate: boolean },
): void {
  if (target.level === "project")
    db.update(projects)
      .set({ isPrivate: target.isPrivate, updatedAt: Date.now() })
      .where(eq(projects.id, target.id))
      .run();
  else
    db.update(threads)
      .set({ isPrivate: target.isPrivate })
      .where(eq(threads.id, target.id))
      .run();
  forgetCachedAccess(db);
}

/** Chooses the machines that the agents of a shared thread may use. */
export function setThreadHostIds(
  db: DbQueryConnection,
  { hostIds, threadId }: { threadId: string; hostIds: readonly string[] },
): void {
  const set = { hostIds: [...hostIds], updatedAt: Date.now() };
  db.insert(threadMachineLists)
    .values({ threadId, ...set })
    .onConflictDoUpdate({ target: threadMachineLists.threadId, set })
    .run();
  forgetCachedAccess(db);
}

/**
 * The machines that a thread worked on: those of its environments, and those
 * where bb harness ran its latest commands, which it records as "machine:folder".
 */
export function listHostIdsUsedByThread(
  db: DbConnection,
  threadId: string,
): string[] {
  const commands = db
    .select({ data: events.data })
    .from(events)
    .where(
      and(
        eq(events.threadId, threadId),
        eq(events.type, "item/started"),
        eq(events.itemKind, "commandExecution"),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(COMMANDS_READ)
    .as("commands");
  const cwd = sql`json_extract(${commands.data}, '$.item.cwd')`;
  const names = db
    .selectDistinct({
      name: sql<string | null>`substr(${cwd}, 1, instr(${cwd}, ':') - 1)`,
    })
    .from(commands)
    .all()
    .flatMap(({ name }) => (name === null || name === "" ? [] : [name]));
  const named =
    names.length === 0
      ? []
      : db
          .select({ id: hosts.id })
          .from(hosts)
          .where(inArray(hosts.name, names))
          .all();
  return [
    ...new Set([
      ...listEnvironmentsLinkedToThread(db, threadId).map(
        ({ hostId }) => hostId,
      ),
      ...named.map(({ id }) => id),
    ]),
  ];
}

export function setHostSharing(
  db: DbQueryConnection,
  args: {
    hostId: string;
    isShared?: boolean;
    othersMaxPermissionMode?: PermissionMode | null;
    ownerUserId?: string | null;
  },
): void {
  const { hostId, ...set } = args;
  db.update(hosts).set(set).where(eq(hosts.id, hostId)).run();
}

export function listPluginAudiences(
  db: DbQueryConnection,
): ReadonlyMap<string, PluginAudience> {
  return new Map(
    db
      .select()
      .from(pluginAudiences)
      .all()
      .map(({ audience, pluginId }) => [pluginId, audience]),
  );
}

export function setPluginAudience(
  db: DbQueryConnection,
  args: { pluginId: string; audience: PluginAudience },
): void {
  const set = { audience: args.audience, updatedAt: Date.now() };
  db.insert(pluginAudiences)
    .values({ pluginId: args.pluginId, ...set })
    .onConflictDoUpdate({ target: pluginAudiences.pluginId, set })
    .run();
}

/** How many existing threads a person would see after getting a role on a place. */
export function countThreadsAt(
  db: DbQueryConnection,
  target: { level: AccessLevel; id: string },
): number {
  const personal = db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.kind, "personal"));
  return (
    db
      .select({ count: sql<number>`count(*)` })
      .from(threads)
      .where(
        and(
          isNull(threads.deletedAt),
          eq(threads.isPrivate, false),
          target.level === "project"
            ? eq(threads.projectId, target.id)
            : target.level === "thread"
              ? or(
                  eq(threads.id, target.id),
                  eq(threads.parentThreadId, target.id),
                )
              : sql`${threads.projectId} NOT IN ${personal}`,
        ),
      )
      .get()?.count ?? 0
  );
}

export interface PeopleNoteRow {
  senderUserId: string;
  text: string;
}

/** What people wrote to each other since the last message to the agent. */
export function listNotesForAgent(
  db: DbQueryConnection,
  threadId: string,
): PeopleNoteRow[] {
  const last = db
    .select({ sequence: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, threadId),
        eq(events.type, "client/turn/requested"),
        sql`json_extract(${events.data}, '$.initiator') = 'user'`,
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .get();
  return db
    .select({
      senderUserId: sql<string>`json_extract(${events.data}, '$.metadata.senderUserId')`,
      text: sql<string>`json_extract(${events.data}, '$.message')`,
    })
    .from(events)
    .where(
      and(
        eq(events.threadId, threadId),
        eq(events.type, "system/operation"),
        gt(events.sequence, last?.sequence ?? -1),
        sql`json_extract(${events.data}, '$.operation') = ${PEOPLE_NOTE_OPERATION}`,
      ),
    )
    .orderBy(events.sequence)
    .all();
}

export interface OpenQuestionRow {
  id: string;
  threadId: string;
  threadTitle: string;
  projectId: string;
  askedAt: number;
  personId: string;
}

const MAX_OPEN_QUESTIONS = 200;

/** What agents wait for. Pass someone's view to get what they can see. */
export function listOpenQuestions(db: DbQueryConnection): OpenQuestionRow[] {
  return db
    .select({
      id: pendingInteractions.id,
      threadId: threads.id,
      threadTitle: sql<string>`coalesce(${threads.title}, ${threads.titleFallback}, ${threads.id})`,
      projectId: threads.projectId,
      askedAt: pendingInteractions.createdAt,
      personId: sql<string>`coalesce((
        SELECT json_extract(e.data, '$.senderUserId') FROM events e
        WHERE e.thread_id = ${threads.id} AND e.type = 'client/turn/requested'
          AND json_extract(e.data, '$.initiator') = 'user'
        ORDER BY e.sequence DESC LIMIT 1
      ), ${threads.createdByUserId})`,
    })
    .from(pendingInteractions)
    .innerJoin(threads, eq(threads.id, pendingInteractions.threadId))
    .where(
      and(
        eq(pendingInteractions.status, "pending"),
        eq(threads.visibility, "visible"),
        isNull(threads.archivedAt),
        isNull(threads.deletedAt),
      ),
    )
    .orderBy(pendingInteractions.createdAt)
    .limit(MAX_OPEN_QUESTIONS)
    .all();
}

/** Makes a thread unread for everyone but the person who wrote in it. */
export function markWrittenBy(
  db: DbQueryConnection,
  args: { threadId: string; userId: string },
): void {
  const now = Date.now();
  const isOwner = args.userId === getOwnerUserId(db);
  db.update(threads)
    .set({ latestAttentionAt: now, ...(isOwner ? { lastReadAt: now } : {}) })
    .where(eq(threads.id, args.threadId))
    .run();
  if (!isOwner)
    setMemberThreadState(db, { ...args, set: { lastReadAt: now } });
}

/** Whether the key of a machine could be used by someone else's agent. */
export function isMachineOfOthers(
  db: DbQueryConnection,
  hostId: string,
): boolean {
  return (
    hasOtherPeople(db) &&
    db
      .select({ isShared: hosts.isShared })
      .from(hosts)
      .where(eq(hosts.id, hostId))
      .get()?.isShared === true
  );
}

/** Whether somebody else than this person wrote in a thread. */
export function hasOtherAuthor(
  db: DbQueryConnection,
  args: { threadId: string; userId: string },
): boolean {
  const author = sql`coalesce(json_extract(${events.data}, '$.senderUserId'), ${getOwnerUserId(db)})`;
  return (
    db
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.type, "client/turn/requested"),
          sql`json_extract(${events.data}, '$.initiator') = 'user'`,
          sql`${author} <> ${args.userId}`,
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

export function listNames(
  db: DbQueryConnection,
  userIds: readonly string[],
): ReadonlyMap<string, string> {
  if (userIds.length === 0) return new Map();
  return new Map(
    db
      .select({ id: users.id, name: users.displayName })
      .from(users)
      .where(inArray(users.id, [...userIds]))
      .all()
      .map(({ id, name }) => [id, name]),
  );
}
