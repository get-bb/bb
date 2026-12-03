import {
  isPersonalWorkspace,
  personalWorkspaceId,
  type ThreadPart,
  WORKSPACE_COLORS,
  type WorkspaceMember,
  type WorkspaceRole,
  type WorkspaceSummary,
} from "@do-code/protocol";
import type { Caller, ThreadNeed } from "@do-code/plugin";
import type { AppDatabase } from "@do-code/runtime";

/**
 * Who is in the workspace and who may read which thread, as rows in the app database. The
 * platform says who people are; this keeps what Do Code needs of them. Nothing here knows about
 * requests or the platform, so that who may do what can be tested against a database alone.
 */

/** Someone signed in, as far as the workspace needs to know them. */
export type Who = { id: string; email: string; name: string; image?: string | null | undefined };

const RANK: Record<WorkspaceRole, number> = { member: 1, admin: 2, owner: 3 };
const atLeast = (role: WorkspaceRole | undefined, wanted: WorkspaceRole) =>
  role !== undefined && RANK[role] >= RANK[wanted];

/** What the user is in a workspace, or undefined when they are not in it. */
export async function roleIn(
  db: AppDatabase,
  userId: string,
  workspaceId: string,
): Promise<WorkspaceRole | undefined> {
  if (isPersonalWorkspace(workspaceId)) {
    return workspaceId === personalWorkspaceId(userId) ? "owner" : undefined;
  }
  const row = await db.get<{ role: WorkspaceRole }>(
    "SELECT role FROM docode_members WHERE workspace_id = ? AND user_id = ?",
    workspaceId,
    userId,
  );
  return row?.role;
}

export type ThreadAccess = {
  id: string;
  workspaceId: string;
  /** The person who started it. Null for one a schedule or another thread started. */
  createdBy: string | null;
  /** Whose it is: whoever started it, or the owner of the thread that did. */
  ownerId: string | null;
  private: boolean;
  /** What the user is in the thread's workspace. */
  role: WorkspaceRole;
  /** What the user is in the thread itself. Null for a member who only reads. */
  part: ThreadPart | null;
  /**
   * Whether the user may write in it, stop it and answer what it asks: every member of its
   * workspace when it is shared; its owner and the people they invited when it is private.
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
 * decides it. Every member of a thread's workspace reads it, unless it is private; a private one
 * is its owner's and its collaborators'. Its owner and the people the owner invited write in
 * it. A thread another thread started has its parent's people. In a personal workspace there is
 * one person, who owns every thread.
 */
export async function threadAccess(
  db: AppDatabase,
  userId: string,
  threadId: string,
): Promise<ThreadAccess | undefined> {
  type Row = {
    level: number;
    id: string;
    workspace_id: string;
    created_by: string | null;
    owner_id: string | null;
    private: number;
    parent_id: string | null;
    part: ThreadPart | null;
    member_role: WorkspaceRole | null;
  };
  // The thread and the threads above it, with the person's row for each and what they are in
  // the thread's workspace, in one query: this is asked before every call on a thread.
  const rows = await db.all<Row>(
    `${chainOf("?")}
     SELECT c.level, t.id, t.workspace_id, t.created_by, t.owner_id, t.private, t.parent_id,
            u.role AS part, m.role AS member_role
       FROM chain c
       JOIN docode_threads t ON t.id = c.id
       LEFT JOIN docode_thread_users u ON u.thread_id = t.id AND u.user_id = ?
       LEFT JOIN docode_members m ON c.level = 0 AND m.workspace_id = t.workspace_id AND m.user_id = ?
      ORDER BY c.level`,
    threadId,
    userId,
    userId,
  );
  const row = rows[0];
  if (row === undefined || row.level !== 0) return undefined;
  const role: WorkspaceRole | undefined = isPersonalWorkspace(row.workspace_id)
    ? row.workspace_id === personalWorkspaceId(userId)
      ? "owner"
      : undefined
    : (row.member_role ?? undefined);
  if (role === undefined) return undefined;
  let part: ThreadPart | null =
    row.owner_id === userId || isPersonalWorkspace(row.workspace_id) ? "owner" : row.part;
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
  // A shared thread is the workspace's: everyone in it writes there. A private one is its
  // owner's and the people they invited, and nobody else reads it.
  const invited = writer(part);
  if (hidden && !invited) return undefined;
  const writes = invited || !hidden;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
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

/** Whether the user may archive a thread and bring it back: who writes in it, or an admin. */
export const mayManageThread = (access: ThreadAccess) =>
  access.writes || atLeast(access.role, "admin");

/** Whether the user may delete a thread: its owner, or an admin of its workspace. */
export const mayRemoveThread = (access: ThreadAccess) =>
  access.part === "owner" || atLeast(access.role, "admin");

/** Why a person may not make a call that needs this of a thread, or null when they may. */
export function threadRefusal(access: ThreadAccess, need: ThreadNeed): string | null {
  if (need === "read") return null;
  if (need === "manage") {
    return mayManageThread(access)
      ? null
      : "Only a private thread's owner, the people they invited, or an admin can do that";
  }
  return access.writes
    ? null
    : "Only a private thread's owner and the people they invited can do that";
}

/** The ids of every workspace the user is in, their own first. */
export async function workspaceIdsOf(db: AppDatabase, userId: string): Promise<string[]> {
  const rows = await db.all<{ workspace_id: string }>(
    "SELECT workspace_id FROM docode_members WHERE user_id = ? ORDER BY created_at",
    userId,
  );
  return [personalWorkspaceId(userId), ...rows.map((row) => row.workspace_id)];
}

/**
 * Everyone who should hear from a thread: its workspace's people, or for a private one its owner
 * and its collaborators.
 */
export async function peopleOfThread(db: AppDatabase, threadId: string): Promise<string[]> {
  const row = await db.get<{ workspace_id: string; owner_id: string | null; private: number }>(
    "SELECT workspace_id, owner_id, private FROM docode_threads WHERE id = ?",
    threadId,
  );
  if (row === undefined) return [];
  if (row.private === 1) return writersOfThread(db, threadId, row.owner_id);
  if (isPersonalWorkspace(row.workspace_id)) {
    return [row.workspace_id.slice("personal:".length)];
  }
  const members = await db.all<{ user_id: string }>(
    "SELECT user_id FROM docode_members WHERE workspace_id = ?",
    row.workspace_id,
  );
  return members.map((member) => member.user_id);
}

/**
 * Who may be told of a thread: `only` is null when every member of its workspace reads it, and
 * for a private one names its owner and its collaborators. The same rule as `threadAccess`, from
 * the thread's side: a thread another thread started has its parent's people, and is private
 * under a private one. Undefined when there is no such thread.
 */
export async function readersOfThread(
  db: AppDatabase,
  threadId: string,
): Promise<{ workspaceId: string; only: string[] | null } | undefined> {
  type Row = {
    level: number;
    id: string;
    workspace_id: string;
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
     SELECT c.level, t.id, t.workspace_id, t.owner_id, t.private, t.parent_id, w.user_id AS writer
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
  // A personal workspace has one person, who owns every thread in it.
  if (!hidden || isPersonalWorkspace(row.workspace_id)) {
    return { workspaceId: row.workspace_id, only: null };
  }
  const only = new Set<string>();
  for (const one of chain) {
    if (one.ownerId !== null) only.add(one.ownerId);
    for (const userId of one.writers) only.add(userId);
  }
  return { workspaceId: row.workspace_id, only: [...only] };
}

/**
 * Whether a thread may be named, or what it holds shown, in another thread of its workspace: only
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
  if (from === undefined || from.workspaceId !== about.workspaceId) return false;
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

type MemberRow = {
  workspace_id: string;
  user_id: string;
  role: WorkspaceRole;
  created_at: number;
  name: string | null;
  email: string | null;
  image: string | null;
};

async function membersOf(
  db: AppDatabase,
  workspaceIds: readonly string[],
): Promise<Map<string, WorkspaceMember[]>> {
  const byWorkspace = new Map<string, WorkspaceMember[]>();
  if (workspaceIds.length === 0) return byWorkspace;
  const rows = await db.all<MemberRow>(
    `SELECT m.workspace_id, m.user_id, m.role, m.created_at, u.name, u.email, NULL AS image
       FROM docode_members m LEFT JOIN docode_people u ON u.id = m.user_id
      WHERE m.workspace_id IN (${workspaceIds.map(() => "?").join(", ")})
      ORDER BY m.created_at, m.rowid`,
    ...workspaceIds,
  );
  for (const row of rows) {
    const list = byWorkspace.get(row.workspace_id) ?? [];
    list.push({
      id: row.user_id,
      name: row.name ?? "Someone",
      email: row.email ?? "",
      image: row.image,
      role: row.role,
      joinedAt: row.created_at,
    });
    byWorkspace.set(row.workspace_id, list);
  }
  return byWorkspace;
}

type WorkspaceRow = {
  id: string;
  name: string;
  color: string;
  created_by: string;
  created_at: number;
};

/**
 * The workspaces a person is in: their own, then the one this server is. Their own is where
 * their personal threads are, which nobody else reads, and what they keep for themselves (their
 * memory, credentials, sign-ins); it has no row of its own.
 */
export async function listWorkspaces(db: AppDatabase, who: Who): Promise<WorkspaceSummary[]> {
  const rows = await db.all<WorkspaceRow & { role: WorkspaceRole }>(
    `SELECT w.id, w.name, w.color, w.created_by, w.created_at, m.role
       FROM docode_members m JOIN docode_workspaces w ON w.id = m.workspace_id
      WHERE m.user_id = ? ORDER BY m.created_at`,
    who.id,
  );
  const members = await membersOf(
    db,
    rows.map((row) => row.id),
  );
  return [
    {
      id: personalWorkspaceId(who.id),
      name: "Personal",
      color: WORKSPACE_COLORS[0].id,
      kind: "personal",
      role: "owner",
      members: [
        {
          id: who.id,
          name: who.name,
          email: who.email,
          image: who.image ?? null,
          role: "owner",
          joinedAt: 0,
        },
      ],
      createdAt: 0,
    },
    ...rows.map((row): WorkspaceSummary => ({
      id: row.id,
      name: row.name,
      color: row.color,
      kind: "team",
      role: row.role,
      members: members.get(row.id) ?? [],
      createdAt: row.created_at,
    })),
  ];
}

/** The one workspace a bb next server is: its id and name, as the platform gives them. */
export type TheWorkspace = { readonly id: string; readonly name: string };

/** Make the one workspace's row, if it is not there yet, and keep its name current. */
export async function ensureWorkspace(
  db: AppDatabase,
  workspace: TheWorkspace,
  now = Date.now(),
): Promise<void> {
  await db.run(
    `INSERT INTO docode_workspaces (id, name, color, created_by, created_at) VALUES (?, ?, ?, '', ?)
     ON CONFLICT (id) DO UPDATE SET name = excluded.name`,
    workspace.id,
    workspace.name,
    WORKSPACE_COLORS[0].id,
    now,
  );
}

/** A member of the workspace, as the platform vouches for them on every call. */
export type Member = {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: "owner" | "member";
};

/**
 * Write down a member as the platform says they are now: their name and address for the people
 * who are shown them, and their role in the one workspace. The platform's owner is the owner
 * here; there is no admin in bb next, and what Do Code let an admin do is the owner's.
 */
export async function admitMember(
  db: AppDatabase,
  workspaceId: string,
  member: Member,
  now = Date.now(),
): Promise<boolean> {
  // In one batch, each written only if they were never removed: a removal between a check and
  // the writes cannot bring them back.
  const unremoved = "NOT EXISTS (SELECT 1 FROM docode_removed_people WHERE id = ?)";
  await db.batch([
    {
      sql: `INSERT INTO docode_people (id, name, email, seen_at) SELECT ?, ?, ?, ? WHERE ${unremoved}
            ON CONFLICT (id) DO UPDATE SET name = excluded.name, email = excluded.email,
              seen_at = excluded.seen_at`,
      params: [member.id, member.name, member.email, now, member.id],
    },
    {
      sql: `INSERT INTO docode_members (workspace_id, user_id, role, created_at)
            SELECT ?, ?, ?, ? WHERE ${unremoved}
            ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = excluded.role`,
      params: [workspaceId, member.id, member.role, now, member.id],
    },
  ]);
  return !(await wasRemoved(db, member.id));
}

/** Whether the platform removed this member from the workspace (`removeFromWorkspace`). */
export async function wasRemoved(db: AppDatabase, memberId: string): Promise<boolean> {
  return (
    (await db.get("SELECT 1 AS removed FROM docode_removed_people WHERE id = ?", memberId)) !==
    undefined
  );
}

/**
 * Take a member out of the workspace, and remember they were, in one batch: nothing admits them
 * again after this (`admitMember`).
 */
export async function removeFromWorkspace(
  db: AppDatabase,
  workspaceId: string,
  memberId: string,
  now = Date.now(),
): Promise<void> {
  await db.batch([
    {
      sql: "DELETE FROM docode_members WHERE workspace_id = ? AND user_id = ?",
      params: [workspaceId, memberId],
    },
    {
      sql: "INSERT INTO docode_removed_people (id, removed_at) VALUES (?, ?) ON CONFLICT (id) DO NOTHING",
      params: [memberId, now],
    },
  ]);
}
