import type { ThreadPart } from "@do-code/protocol";
import type { Caller, ThreadNeed } from "@do-code/plugin";
import type { AppDatabase } from "@do-code/runtime";

/**
 * Who may read which thread, as rows in the app database. The platform says who people are and
 * who is a member; this keeps what Do Code needs of them (their name, address and role as the
 * platform last said them, and that a removed member was removed). Nothing here knows about
 * requests or the platform, so that who may do what can be tested against a database alone.
 */

/** Someone signed in, as far as Do Code needs to know them. */
export type Who = { id: string; email: string; name: string; image?: string | null | undefined };

/** What a member is: the platform's owner, or a member. */
export type Role = "owner" | "member";

/** A member as the platform vouches for them on every call. */
export type Member = {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
};

export type ThreadAccess = {
  id: string;
  /** The person who started it. Null for one a schedule or another thread started. */
  createdBy: string | null;
  /** Whose it is: whoever started it, or the owner of the thread that did. */
  ownerId: string | null;
  private: boolean;
  /** What the user is: the owner, or a member. */
  role: Role;
  /** What the user is in the thread itself. Null for a member who only reads. */
  part: ThreadPart | null;
  /**
   * Whether the user may write in it, stop it and answer what it asks: every member when it is
   * shared; its owner and the people they invited when it is private.
   */
  writes: boolean;
};

/**
 * How far up a thread's parents its people are looked for. Sub-agents do not nest deeper. A
 * chain that goes on further (or turns back on itself) is taken to be private, and to have the
 * people found as far as it was followed.
 */
export const MAX_PARENTS = 8;

/**
 * A thread the user may read, and what they are in it, or undefined. This is the one place that
 * decides it. Every member reads it, unless it is private; a private one is its owner's and its
 * collaborators'. Its owner and the people the owner invited write in it. A thread another
 * thread started has its parent's people. Someone the platform removed reads nothing.
 */
export async function threadAccess(
  db: AppDatabase,
  userId: string,
  threadId: string,
): Promise<ThreadAccess | undefined> {
  type Row = {
    level: number;
    id: string;
    created_by: string | null;
    owner_id: string | null;
    private: number;
    parent_id: string | null;
    part: ThreadPart | null;
    member_role: Role | null;
  };
  // The thread and the threads above it, with the person's row for each and what they are (a
  // member the platform has not removed, and their role), in one query: this is asked before
  // every call on a thread.
  const rows = await db.all<Row>(
    `${chainOf("?")}
     SELECT c.level, t.id, t.created_by, t.owner_id, t.private, t.parent_id,
            u.role AS part, p.role AS member_role
       FROM chain c
       JOIN docode_threads t ON t.id = c.id
       LEFT JOIN docode_thread_users u ON u.thread_id = t.id AND u.user_id = ?
       LEFT JOIN docode_people p ON c.level = 0 AND p.id = ?
             AND NOT EXISTS (SELECT 1 FROM docode_removed_people r WHERE r.id = p.id)
      ORDER BY c.level`,
    threadId,
    userId,
    userId,
  );
  const row = rows[0];
  if (row === undefined || row.level !== 0) return undefined;
  const role = row.member_role ?? undefined;
  if (role === undefined) return undefined;
  let part: ThreadPart | null = row.owner_id === userId ? "owner" : row.part;
  // A thread another thread started keeps no people of its own, and is no more open than the
  // thread that started it: under a private thread it is private, whatever its own row says.
  let hidden = row.private === 1;
  let parentId = row.parent_id;
  const writer = (one: ThreadPart | null) => one === "owner" || one === "collaborator";
  for (let level = 0; parentId !== null && level < MAX_PARENTS; level++) {
    const parent = rows[level + 1];
    if (parent === undefined) {
      parentId = null;
      break;
    }
    // Whoever writes in a thread above writes here, however far up, and whatever else they are
    // in between: someone invited to the first thread who watches one under it is still invited.
    const theirs = parent.owner_id === userId ? "owner" : parent.part;
    if (!writer(part) && (part === null || writer(theirs))) part = theirs;
    if (parent.private === 1) hidden = true;
    parentId = parent.parent_id;
  }
  if (parentId !== null) hidden = true;
  // A shared thread is everyone's: every member writes there. A private one is its owner's and
  // the people they invited, and nobody else reads it.
  const invited = writer(part);
  if (hidden && !invited) return undefined;
  const writes = invited || !hidden;
  return {
    id: row.id,
    createdBy: row.created_by,
    ownerId: row.owner_id,
    private: hidden,
    role,
    part,
    writes,
  };
}

/**
 * A recursive `chain (level, id)` of a thread (`start`, an SQL expression) at level 0 and the
 * threads above it, one a level, as far as `MAX_PARENTS` levels up, which is as far as they are
 * followed: the `parent_id` of the last says whether the chain goes on further (or turns back on
 * itself). A parent that is not there ends it.
 */
const chainOf = (start: string) => `WITH RECURSIVE chain (level, id) AS (
    SELECT 0, ${start}
    UNION ALL
    SELECT chain.level + 1, t.parent_id FROM chain
      JOIN docode_threads t ON t.id = chain.id
     WHERE t.parent_id IS NOT NULL AND chain.level < ${MAX_PARENTS}
  )`;

/** Whether the user may archive a thread and bring it back: who writes in it, or the owner. */
export const mayManageThread = (access: ThreadAccess) => access.writes || access.role === "owner";

/** Whether the user may delete a thread: its owner, or the owner of the server. */
export const mayRemoveThread = (access: ThreadAccess) =>
  access.part === "owner" || access.role === "owner";

/** Why a person may not make a call that needs this of a thread, or null when they may. */
export function threadRefusal(access: ThreadAccess, need: ThreadNeed): string | null {
  if (need === "read") return null;
  if (need === "manage") {
    return mayManageThread(access)
      ? null
      : "Only a private thread's owner, the people they invited, or the owner can do that";
  }
  return access.writes
    ? null
    : "Only a private thread's owner and the people they invited can do that";
}

/**
 * Everyone who should hear from a thread: every member, or for a private one its owner and its
 * collaborators.
 */
export async function peopleOfThread(db: AppDatabase, threadId: string): Promise<string[]> {
  const row = await db.get<{ owner_id: string | null; private: number }>(
    "SELECT owner_id, private FROM docode_threads WHERE id = ?",
    threadId,
  );
  if (row === undefined) return [];
  if (row.private === 1) return writersOfThread(db, threadId, row.owner_id);
  return (await listPeople(db)).map((person) => person.id);
}

/**
 * Who may be told of a thread: `only` is null when every member reads it, and for a private one
 * names its owner and its collaborators. The same rule as `threadAccess`, from
 * the thread's side: a thread another thread started has its parent's people, and is private
 * under a private one. Undefined when there is no such thread.
 */
export async function readersOfThread(
  db: AppDatabase,
  threadId: string,
): Promise<{ only: string[] | null } | undefined> {
  type Row = {
    level: number;
    id: string;
    owner_id: string | null;
    private: number;
    parent_id: string | null;
    /** One of the thread's collaborators or owners, a row each; null where it has none. */
    writer: string | null;
  };
  // The chain and its writers in one query, as `threadAccess` reads it: this is asked whenever a
  // thread changes.
  const rows = await db.all<Row>(
    `${chainOf("?")}
     SELECT c.level, t.id, t.owner_id, t.private, t.parent_id, w.user_id AS writer
       FROM chain c
       JOIN docode_threads t ON t.id = c.id
       LEFT JOIN docode_thread_users w ON w.thread_id = t.id AND w.role IN ('owner', 'collaborator')
      ORDER BY c.level, w.user_id`,
    threadId,
  );
  // The rows of each level, in order: the thread, then the threads above it.
  const levels: { row: Row; writers: string[] }[] = [];
  for (const one of rows) {
    const at = levels[one.level];
    if (at === undefined) levels[one.level] = { row: one, writers: [] };
    if (one.writer !== null) levels[one.level]!.writers.push(one.writer);
  }
  const row = levels[0]?.row;
  if (row === undefined) return undefined;
  const chain: { ownerId: string | null; writers: string[] }[] = [
    { ownerId: row.owner_id, writers: levels[0]!.writers },
  ];
  let hidden = row.private === 1;
  let parentId = row.parent_id;
  for (let level = 0; parentId !== null && level < MAX_PARENTS; level++) {
    const parent = levels[level + 1];
    if (parent === undefined) {
      parentId = null;
      break;
    }
    chain.push({ ownerId: parent.row.owner_id, writers: parent.writers });
    if (parent.row.private === 1) hidden = true;
    parentId = parent.row.parent_id;
  }
  if (parentId !== null) hidden = true;
  if (!hidden) return { only: null };
  const only = new Set<string>();
  for (const one of chain) {
    if (one.ownerId !== null) only.add(one.ownerId);
    for (const userId of one.writers) only.add(userId);
  }
  return { only: [...only] };
}

/**
 * Whether a thread may be named, or what it holds shown, in another thread: only
 * when everyone who reads that other thread may read this one. This is what keeps an agent from
 * carrying a private thread's title, text or folders into a thread more people read, whoever it
 * is working for.
 */
export async function readableFrom(
  db: AppDatabase,
  threadId: string,
  fromThreadId: string,
): Promise<boolean> {
  const about = await readersOfThread(db, threadId);
  if (about === undefined) return false;
  const from = await readersOfThread(db, fromThreadId);
  if (from === undefined) return false;
  if (about.only === null) return true;
  if (from.only === null) return false;
  const may = new Set(about.only);
  return from.only.every((userId) => may.has(userId));
}

/**
 * Why a call from a thread's agent may not reach another thread, or null when it may: what the
 * person it answers cannot read is not there. Asked of every call one thread makes on another,
 * wherever it is routed.
 */
export async function agentRefusal(
  db: AppDatabase,
  caller: Pick<Caller, "door" | "thread" | "role" | "user">,
  threadId: string,
): Promise<{ code: "not_found" | "forbidden"; message: string } | null> {
  if (caller.door !== "agent" || caller.thread === null || caller.role === "system") return null;
  if (threadId === caller.thread) return null;
  if (caller.user !== null && (await threadAccess(db, caller.user, threadId)) === undefined) {
    return { code: "not_found", message: "There is no such thread" };
  }
  return null;
}

/** A thread's owner and its collaborators. */
export async function writersOfThread(
  db: AppDatabase,
  threadId: string,
  ownerId: string | null,
): Promise<string[]> {
  const rows = await db.all<{ user_id: string }>(
    "SELECT user_id FROM docode_thread_users WHERE thread_id = ? AND role IN ('owner', 'collaborator')",
    threadId,
  );
  return [...new Set([...(ownerId === null ? [] : [ownerId]), ...rows.map((row) => row.user_id)])];
}

/** Everyone the platform says is a member, as it last said them: not anyone it removed. */
export async function listPeople(db: AppDatabase): Promise<Who[]> {
  return db.all<Who>(
    `SELECT id, name, email FROM docode_people p
      WHERE NOT EXISTS (SELECT 1 FROM docode_removed_people r WHERE r.id = p.id)
      ORDER BY p.rowid`,
  );
}

/** Whether someone is a member: the platform said so, and has not removed them. */
export async function isMember(db: AppDatabase, userId: string): Promise<boolean> {
  return (
    (await db.get(
      `SELECT 1 AS member FROM docode_people p WHERE p.id = ?
        AND NOT EXISTS (SELECT 1 FROM docode_removed_people r WHERE r.id = p.id)`,
      userId,
    )) !== undefined
  );
}

/**
 * Write down a member as the platform says they are now: their name and address for the people
 * who are shown them, and their role. Nothing, and false, for someone it removed.
 */
export async function admitMember(
  db: AppDatabase,
  member: Member,
  now = Date.now(),
): Promise<boolean> {
  // Written only if they were never removed: a removal between a check and the write cannot
  // bring them back.
  await db.run(
    `INSERT INTO docode_people (id, name, email, role, seen_at) SELECT ?, ?, ?, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM docode_removed_people WHERE id = ?)
     ON CONFLICT (id) DO UPDATE SET name = excluded.name, email = excluded.email,
       role = excluded.role, seen_at = excluded.seen_at`,
    member.id,
    member.name,
    member.email,
    member.role,
    now,
    member.id,
  );
  return !(await wasRemoved(db, member.id));
}

/** Whether the platform removed this member (`removeMember`). */
export async function wasRemoved(db: AppDatabase, memberId: string): Promise<boolean> {
  return (
    (await db.get("SELECT 1 AS removed FROM docode_removed_people WHERE id = ?", memberId)) !==
    undefined
  );
}

/**
 * Remember that the platform removed a member: nothing admits them again after this
 * (`admitMember`). Their name stays, for what they wrote; what their page kept goes.
 */
export async function removeMember(
  db: AppDatabase,
  memberId: string,
  now = Date.now(),
): Promise<void> {
  await db.batch([
    {
      sql: "INSERT INTO docode_removed_people (id, removed_at) VALUES (?, ?) ON CONFLICT (id) DO NOTHING",
      params: [memberId, now],
    },
    // What their page kept (drafts, its settings) is nobody's now.
    { sql: "DELETE FROM docode_kept WHERE user_id = ?", params: [memberId] },
  ]);
}
