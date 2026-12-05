import type { ThreadPart } from "@bb-box/agents-protocol";
import type { Caller, ThreadNeed } from "@bb-box/agents-plugin";
import type { AppDatabase } from "@bb-box/agents-runtime";

/**
 * Who may read which thread, as rows in the app database. The platform says who people are and
 * who is a member; this keeps what Agents needs of them (their name, address and role as the
 * platform last said them, and that a removed member was removed). Nothing here knows about
 * requests or the platform, so that who may do what can be tested against a database alone.
 */

/** Someone signed in, as far as Agents needs to know them. */
export type Who = {
  id: string;
  email: string;
  name: string;
  image?: string | null | undefined;
};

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
   * Whether the user may make it act or change it: write in it, stop it, answer what it asks.
   * Only the person who created it (its owner) does: every other member who may read it only
   * reads, a shared thread and a private one alike.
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
 * decides it. A thread is shared or private, and nothing between: a shared one is read by every
 * member, a private one by its owner alone, and nobody else knows it is there. Its owner, the
 * person who created it, is the only one who writes in it. A thread another thread started is
 * its parent's owner's, and private under a private one. Someone the platform removed reads
 * nothing.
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
  // The thread and the threads above it, with the person's own row for the thread and what
  // they are (a member the platform has not removed, and their role), in one query: this is
  // asked before every call on a thread.
  const rows = await db.all<Row>(
    `${chainOf("?")}
     SELECT c.level, t.id, t.created_by, t.owner_id, t.private, t.parent_id,
            u.role AS part, p.role AS member_role
       FROM chain c
       JOIN agents_threads t ON t.id = c.id
       LEFT JOIN agents_thread_users u ON c.level = 0 AND u.thread_id = t.id AND u.user_id = ?
       LEFT JOIN agents_people p ON c.level = 0 AND p.id = ?
             AND NOT EXISTS (SELECT 1 FROM agents_removed_people r WHERE r.id = p.id)
      ORDER BY c.level`,
    threadId,
    userId,
    userId,
  );
  const row = rows[0];
  if (row === undefined || row.level !== 0) return undefined;
  const role = row.member_role ?? undefined;
  if (role === undefined) return undefined;
  const owns = row.owner_id === userId;
  if (privateChain(rows) && !owns) return undefined;
  return {
    id: row.id,
    createdBy: row.created_by,
    ownerId: row.owner_id,
    private: privateChain(rows),
    role,
    // Only a watcher's row is anyone's but the owner's.
    part: owns ? "owner" : row.part === "watcher" ? "watcher" : null,
    writes: owns,
  };
}

/**
 * Whether a thread, given as the rows of `chainOf` (itself at level 0, then each thread above),
 * is private: it or a thread above it is, or the chain goes on further than it is followed (or
 * turns back on itself).
 */
function privateChain(
  rows: readonly { level: number; private: number; parent_id: string | null }[],
): boolean {
  let parentId = rows[0]?.parent_id ?? null;
  if (rows[0]?.private === 1) return true;
  for (let level = 1; parentId !== null; level++) {
    const parent = rows.find((one) => one.level === level);
    if (parent === undefined) return level > MAX_PARENTS;
    if (parent.private === 1) return true;
    parentId = parent.parent_id;
  }
  return false;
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
      JOIN agents_threads t ON t.id = chain.id
     WHERE t.parent_id IS NOT NULL AND chain.level < ${MAX_PARENTS}
  )`;

/** Whether the user may delete a thread: its creator, or for a shared one the server's owner. */
export const mayRemoveThread = (access: ThreadAccess) =>
  access.part === "owner" || (access.role === "owner" && !access.private);

/**
 * What a member who may not write in a thread is told: whose it is. `look`: what they were
 * refused is a look at the thread's machine.
 */
export async function onlyTheCreator(
  db: AppDatabase,
  access: ThreadAccess,
  need: ThreadNeed = "write",
): Promise<string> {
  const creator =
    access.ownerId === null
      ? undefined
      : await db.get<{ name: string }>(
          "SELECT name FROM agents_people WHERE id = ?",
          access.ownerId,
        );
  if (need === "look") {
    return creator === undefined
      ? "Nobody can look at this thread's machine."
      : `Only ${creator.name}, who created this thread, can look at its machine.`;
  }
  return creator === undefined
    ? "Nobody can write in this thread."
    : `Only ${creator.name}, who created this thread, can write in it.`;
}

/**
 * Why a person may not make a call that needs this of a thread, or null when they may. This is
 * the one place every operation on a thread is held to it: reading is anyone's who may read the
 * thread; writing, which is everything that changes it or makes it act, is its creator's; and
 * deleting is its creator's or the server owner's.
 */
export async function threadRefusal(
  db: AppDatabase,
  access: ThreadAccess,
  need: ThreadNeed,
): Promise<string | null> {
  if (need === "read" || access.writes) return null;
  if (need === "manage" && mayRemoveThread(access)) return null;
  return onlyTheCreator(db, access, need);
}

/** Everyone who should hear from a thread: every member, or for a private one its owner. */
export async function peopleOfThread(
  db: AppDatabase,
  threadId: string,
): Promise<string[]> {
  const readers = await readersOfThread(db, threadId);
  if (readers === undefined) return [];
  return readers.only ?? (await listPeople(db)).map((person) => person.id);
}

/**
 * Who may be told of a thread: `only` is null when every member reads it, and for a private one
 * names its owner (no one, for a private thread nobody owns). The same rule as `threadAccess`,
 * from the thread's side. Undefined when there is no such thread.
 */
export async function readersOfThread(
  db: AppDatabase,
  threadId: string,
): Promise<{ only: string[] | null } | undefined> {
  const rows = await db.all<{
    level: number;
    owner_id: string | null;
    private: number;
    parent_id: string | null;
  }>(
    `${chainOf("?")}
     SELECT c.level, t.owner_id, t.private, t.parent_id
       FROM chain c JOIN agents_threads t ON t.id = c.id
      ORDER BY c.level`,
    threadId,
  );
  const row = rows[0];
  if (row === undefined || row.level !== 0) return undefined;
  if (!privateChain(rows)) return { only: null };
  return { only: row.owner_id === null ? [] : [row.owner_id] };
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
  if (
    caller.door !== "agent" ||
    caller.thread === null ||
    caller.role === "system"
  )
    return null;
  if (threadId === caller.thread) return null;
  if (
    caller.user !== null &&
    (await threadAccess(db, caller.user, threadId)) === undefined
  ) {
    return { code: "not_found", message: "There is no such thread" };
  }
  return null;
}

/** Everyone the platform says is a member, as it last said them: not anyone it removed. */
export async function listPeople(db: AppDatabase): Promise<Who[]> {
  return db.all<Who>(
    `SELECT id, name, email FROM agents_people p
      WHERE NOT EXISTS (SELECT 1 FROM agents_removed_people r WHERE r.id = p.id)
      ORDER BY p.rowid`,
  );
}

/** The server's owners, as the platform last said, who were not removed. */
export async function listOwners(db: AppDatabase): Promise<string[]> {
  const rows = await db.all<{ id: string }>(
    `SELECT id FROM agents_people p WHERE role = 'owner'
      AND NOT EXISTS (SELECT 1 FROM agents_removed_people r WHERE r.id = p.id)`,
  );
  return rows.map((row) => row.id);
}

/** Whether someone is a member: the platform said so, and has not removed them. */
export async function isMember(
  db: AppDatabase,
  userId: string,
): Promise<boolean> {
  return (
    (await db.get(
      `SELECT 1 AS member FROM agents_people p WHERE p.id = ?
        AND NOT EXISTS (SELECT 1 FROM agents_removed_people r WHERE r.id = p.id)`,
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
    `INSERT INTO agents_people (id, name, email, role, seen_at) SELECT ?, ?, ?, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM agents_removed_people WHERE id = ?)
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
export async function wasRemoved(
  db: AppDatabase,
  memberId: string,
): Promise<boolean> {
  return (
    (await db.get(
      "SELECT 1 AS removed FROM agents_removed_people WHERE id = ?",
      memberId,
    )) !== undefined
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
      sql: "INSERT INTO agents_removed_people (id, removed_at) VALUES (?, ?) ON CONFLICT (id) DO NOTHING",
      params: [memberId, now],
    },
    // What their page kept (drafts, its settings) is nobody's now.
    { sql: "DELETE FROM agents_kept WHERE user_id = ?", params: [memberId] },
  ]);
}
