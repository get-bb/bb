import {
  type Invitation,
  type InvitationPreview,
  type InviteRequest,
  type InviteResult,
  isPersonalWorkspace,
  type Person,
  personalWorkspaceId,
  type SentInvitation,
  type ThreadPart,
  WORKSPACE_COLORS,
  type WorkspaceMember,
  type WorkspaceRole,
  type WorkspaceSummary,
} from "@do-code/protocol"
import type { Caller, ThreadNeed } from "@do-code/plugin"
import type { AppDatabase } from "@do-code/runtime"

/**
 * Teams, their members and their invitations, as rows in the app database. Nothing here knows
 * about requests or the platform, so that who may do what can be tested against a database alone.
 */

const MAX_TEAMS_PER_USER = 20
const MAX_MEMBERS = 50
const MAX_PENDING_INVITATIONS = 50
const MAX_NAME_CHARS = 60
const MAX_NOTE_CHARS = 500
/** How many people one request may invite. Each GitHub username is looked up at GitHub. */
const MAX_INVITED_AT_ONCE = 20
export const INVITATION_TTL_MS = 7 * 24 * 60 * 60_000

/** Something the caller may not do, or asked for wrongly. Answered with its status and words. */
export class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

/** The signed-in user, as far as teams need to know them. */
export type Who = {
  id: string
  email: string
  name: string
  image?: string | null | undefined
  /** Whether the address is known to be theirs. Only then does an invitation to it find them. */
  emailVerified?: boolean | undefined
}

export type GithubUser = { id: string; login: string; name: string | null }

/** What inviting needs from outside the database. */
export type InviteDeps = {
  /** The app's public address, for the link. */
  origin: string
  now?: () => number
  /** Look a GitHub username up. Undefined when there is no such account. */
  github: (login: string) => Promise<GithubUser | undefined>
  /** Send the invitation by email. Resolves false when no mail is set up or it did not go. */
  email: (message: { to: string; subject: string; text: string }) => Promise<boolean>
}

const RANK: Record<WorkspaceRole, number> = { member: 1, admin: 2, owner: 3 }
const atLeast = (role: WorkspaceRole | undefined, wanted: WorkspaceRole) =>
  role !== undefined && RANK[role] >= RANK[wanted]

export async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
}

function randomToken(bytes = 32): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes))
  return btoa(String.fromCharCode(...raw))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "")
}

/** What the user is in a workspace, or undefined when they are not in it. */
export async function roleIn(
  db: AppDatabase,
  userId: string,
  workspaceId: string,
): Promise<WorkspaceRole | undefined> {
  if (isPersonalWorkspace(workspaceId)) {
    return workspaceId === personalWorkspaceId(userId) ? "owner" : undefined
  }
  const row = await db.get<{ role: WorkspaceRole }>(
    "SELECT role FROM docode_members WHERE workspace_id = ? AND user_id = ?",
    workspaceId,
    userId,
  )
  return row?.role
}

export type ThreadAccess = {
  id: string
  workspaceId: string
  /** The person who started it. Null for one a schedule or another thread started. */
  createdBy: string | null
  /** Whose it is: whoever started it, or the owner of the thread that did. */
  ownerId: string | null
  private: boolean
  /** What the user is in the thread's workspace. */
  role: WorkspaceRole
  /** What the user is in the thread itself. Null for a member who only reads. */
  part: ThreadPart | null
  /** Whether the user may write in it, stop it and answer what it asks: its owner, or invited. */
  writes: boolean
}

/**
 * How far up a thread's parents its people are looked for. Sub-agents do not nest deeper. A
 * chain that goes on further (or turns back on itself) is taken to be private, and to have the
 * people found as far as it was followed.
 */
export const MAX_PARENTS = 8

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
    level: number
    id: string
    workspace_id: string
    created_by: string | null
    owner_id: string | null
    private: number
    parent_id: string | null
    part: ThreadPart | null
    member_role: WorkspaceRole | null
    channel_id: string | null
    /** Whether the person is a member of the private place this thread is on, where it is. */
    in_place: number
  }
  // The thread and the threads above it, with the person's row for each and what they are in
  // the thread's workspace, in one query: on Workers each query is a round trip to D1, and this
  // is asked before every call on a thread.
  const rows = await db.all<Row>(
    `${chainOf("?")}
     SELECT c.level, t.id, t.workspace_id, t.created_by, t.owner_id, t.private, t.parent_id,
            u.role AS part, m.role AS member_role, t.channel_id,
            (p.user_id IS NOT NULL) AS in_place
       FROM chain c
       JOIN docode_threads t ON t.id = c.id
       LEFT JOIN docode_thread_users u ON u.thread_id = t.id AND u.user_id = ?
       LEFT JOIN docode_members m ON c.level = 0 AND m.workspace_id = t.workspace_id AND m.user_id = ?
       LEFT JOIN docode_channel_people p ON p.channel_id = t.channel_id AND p.user_id = ?
      ORDER BY c.level`,
    threadId,
    userId,
    userId,
    userId,
  )
  const row = rows[0]
  if (row === undefined || row.level !== 0) return undefined
  const role: WorkspaceRole | undefined = isPersonalWorkspace(row.workspace_id)
    ? row.workspace_id === personalWorkspaceId(userId)
      ? "owner"
      : undefined
    : (row.member_role ?? undefined)
  if (role === undefined) return undefined
  let part: ThreadPart | null =
    row.owner_id === userId || isPersonalWorkspace(row.workspace_id) ? "owner" : row.part
  // A thread another thread started keeps no people of its own, and is no more open than the
  // thread that started it: under a private thread it is private, whatever its own row says.
  let hidden = row.private === 1
  let parentId = row.parent_id
  const writer = (one: ThreadPart | null) => one === "owner" || one === "collaborator"
  for (let level = 0; parentId !== null && level < MAX_PARENTS; level++) {
    const parent = rows[level + 1]
    if (parent === undefined) {
      parentId = null
      break
    }
    // Whoever writes in a thread above writes here, however far up, and whatever else they are
    // in between: someone invited to the first thread who watches one under it is still invited.
    const theirs = parent.owner_id === userId ? "owner" : parent.part
    if (!writer(part) && (part === null || writer(theirs))) part = theirs
    if (parent.private === 1) hidden = true
    parentId = parent.parent_id
  }
  if (parentId !== null) hidden = true
  // A session on a place, or a thread under one, is the place's: a public channel's is every
  // member's of the team to read and write in, a private place's its members' alone, whatever
  // anyone is in the thread itself. The owner who left a private place has lost it too.
  const placed = rows.find((one) => one.channel_id !== null)
  if (placed !== undefined) {
    if (placed.private === 1 && placed.in_place !== 1) return undefined
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      createdBy: row.created_by,
      ownerId: row.owner_id,
      private: placed.private === 1,
      role,
      part,
      writes: true,
    }
  }
  const writes = writer(part)
  if (hidden && !writes) return undefined
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    createdBy: row.created_by,
    ownerId: row.owner_id,
    private: hidden,
    role,
    part,
    writes,
  }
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
  )`

/** Whether the user may archive a thread and bring it back: who writes in it, or an admin. */
export const mayManageThread = (access: ThreadAccess) =>
  access.writes || atLeast(access.role, "admin")

/** Whether the user may delete a thread: its owner, or an admin of its workspace. */
export const mayRemoveThread = (access: ThreadAccess) =>
  access.part === "owner" || atLeast(access.role, "admin")

/** Why a person may not make a call that needs this of a thread, or null when they may. */
export function threadRefusal(access: ThreadAccess, need: ThreadNeed): string | null {
  if (need === "read") return null
  if (need === "manage") {
    return mayManageThread(access)
      ? null
      : "Only a thread's owner, the people they invited, or an admin can do that"
  }
  return access.writes ? null : "Only a thread's owner and the people they invited can do that"
}

/** The ids of every workspace the user is in, their own first. */
export async function workspaceIdsOf(db: AppDatabase, userId: string): Promise<string[]> {
  const rows = await db.all<{ workspace_id: string }>(
    "SELECT workspace_id FROM docode_members WHERE user_id = ? ORDER BY created_at",
    userId,
  )
  return [personalWorkspaceId(userId), ...rows.map((row) => row.workspace_id)]
}

/**
 * Everyone in a workspace, by name: whom its places may hold and its messages mention. A
 * personal workspace has only its owner.
 */
export async function peopleOfWorkspace(
  db: AppDatabase,
  workspaceId: string,
): Promise<{ id: string; name: string; email: string | null }[]> {
  if (isPersonalWorkspace(workspaceId)) {
    const id = workspaceId.slice("personal:".length)
    const row = await db.get<{ name: string | null; email: string | null }>(
      "SELECT name, email FROM user WHERE id = ?",
      id,
    )
    return [{ id, name: row?.name ?? "Someone", email: row?.email ?? null }]
  }
  const rows = await db.all<{ user_id: string; name: string | null; email: string | null }>(
    `SELECT m.user_id, u.name, u.email FROM docode_members m LEFT JOIN user u ON u.id = m.user_id
      WHERE m.workspace_id = ? ORDER BY m.created_at, m.rowid`,
    workspaceId,
  )
  return rows.map((row) => ({ id: row.user_id, name: row.name ?? "Someone", email: row.email }))
}

/**
 * Everyone who should hear from a thread: its workspace's people, or for a private one its owner
 * and its collaborators.
 */
export async function peopleOfThread(db: AppDatabase, threadId: string): Promise<string[]> {
  const row = await db.get<{ workspace_id: string; owner_id: string | null; private: number }>(
    "SELECT workspace_id, owner_id, private FROM docode_threads WHERE id = ?",
    threadId,
  )
  if (row === undefined) return []
  if (row.private === 1) return writersOfThread(db, threadId, row.owner_id)
  if (isPersonalWorkspace(row.workspace_id)) {
    return [row.workspace_id.slice("personal:".length)]
  }
  const members = await db.all<{ user_id: string }>(
    "SELECT user_id FROM docode_members WHERE workspace_id = ?",
    row.workspace_id,
  )
  return members.map((member) => member.user_id)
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
    level: number
    id: string
    workspace_id: string
    owner_id: string | null
    private: number
    parent_id: string | null
    /** One of the thread's collaborators or owners, a row each; null where it has none. */
    writer: string | null
    channel_id: string | null
  }
  // The chain and its writers in one query, as `threadAccess` reads it: this is asked whenever a
  // thread changes, and on Workers each query is a round trip to D1.
  const rows = await db.all<Row>(
    `${chainOf("?")}
     SELECT c.level, t.id, t.workspace_id, t.owner_id, t.private, t.parent_id, w.user_id AS writer,
            t.channel_id
       FROM chain c
       JOIN docode_threads t ON t.id = c.id
       LEFT JOIN docode_thread_users w ON w.thread_id = t.id AND w.role IN ('owner', 'collaborator')
      ORDER BY c.level, w.user_id`,
    threadId,
  )
  // A session on a place, and what it started, is read by the place's people (`threadAccess`).
  const placed = rows.find((one) => one.channel_id !== null)
  if (placed !== undefined && rows[0]?.level === 0) {
    if (placed.private !== 1) return { workspaceId: rows[0].workspace_id, only: null }
    return { workspaceId: rows[0].workspace_id, only: await peopleOfPlace(db, placed.channel_id!) }
  }
  // The rows of each level, in order: the thread, then the threads above it.
  const levels: { row: Row; writers: string[] }[] = []
  for (const one of rows) {
    const at = levels[one.level]
    if (at === undefined) levels[one.level] = { row: one, writers: [] }
    if (one.writer !== null) levels[one.level]!.writers.push(one.writer)
  }
  const row = levels[0]?.row
  if (row === undefined) return undefined
  const chain: { ownerId: string | null; writers: string[] }[] = [
    { ownerId: row.owner_id, writers: levels[0]!.writers },
  ]
  let hidden = row.private === 1
  let parentId = row.parent_id
  for (let level = 0; parentId !== null && level < MAX_PARENTS; level++) {
    const parent = levels[level + 1]
    if (parent === undefined) {
      parentId = null
      break
    }
    chain.push({ ownerId: parent.row.owner_id, writers: parent.writers })
    if (parent.row.private === 1) hidden = true
    parentId = parent.row.parent_id
  }
  if (parentId !== null) hidden = true
  // A personal workspace has one person, who owns every thread in it.
  if (!hidden || isPersonalWorkspace(row.workspace_id)) {
    return { workspaceId: row.workspace_id, only: null }
  }
  const only = new Set<string>()
  for (const one of chain) {
    if (one.ownerId !== null) only.add(one.ownerId)
    for (const userId of one.writers) only.add(userId)
  }
  return { workspaceId: row.workspace_id, only: [...only] }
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
  const about = await readersOfThread(db, threadId)
  if (about === undefined) return false
  const from = await readersOfThread(db, fromThreadId)
  if (from === undefined || from.workspaceId !== about.workspaceId) return false
  if (about.only === null) return true
  if (from.only === null) return false
  const may = new Set(about.only)
  return from.only.every((userId) => may.has(userId))
}

/** The place a session is on, or a thread is under a session on, as the thread's row keeps it. */
export type AudiencePlace = {
  channelId: string
  kind: "channel" | "direct"
  name: string
  private: boolean
  /** The message of the place whose thread the session is on. */
  messageId: string | null
}

/**
 * Whom a thread's agent reads for: everyone who reads the thread (`readersOfThread`), and the
 * place it is a session on, where it is one or is under one. What the agent says is read by all
 * of them, so it may show them only what every one of them could read.
 */
export type Audience = {
  workspaceId: string
  /** Null when every member of the workspace reads the thread; else who does. */
  only: string[] | null
  /** The place, for a session on one (or what it started). Null for a solo session. */
  place: AudiencePlace | null
}

/** A thread's audience. Undefined when there is no such thread. */
export async function audienceOf(db: AppDatabase, threadId: string): Promise<Audience | undefined> {
  const [readers, placed] = await Promise.all([
    readersOfThread(db, threadId),
    db.get<{
      channel_id: string
      channel_kind: string | null
      channel_name: string | null
      channel_message_id: string | null
      private: number
    }>(
      `${chainOf("?")}
       SELECT t.channel_id, t.channel_kind, t.channel_name, t.channel_message_id, t.private
         FROM chain c JOIN docode_threads t ON t.id = c.id
        WHERE t.channel_id IS NOT NULL ORDER BY c.level LIMIT 1`,
      threadId,
    ),
  ])
  if (readers === undefined) return undefined
  return {
    workspaceId: readers.workspaceId,
    only: readers.only,
    place:
      placed === undefined
        ? null
        : {
            channelId: placed.channel_id,
            kind: placed.channel_kind === "direct" ? "direct" : "channel",
            name: placed.channel_name ?? "",
            private: placed.private === 1,
            messageId: placed.channel_message_id,
          },
  }
}

/** How a place is named to the model: `#storefront`, or a direct message. */
export const placeWords = (place: Pick<AudiencePlace, "kind" | "name">): string =>
  place.kind === "direct" ? "this direct message" : `#${place.name}`

/**
 * What the agent of a session on a place is told when it reaches for something its audience
 * may not all read. It names neither the thread nor the place reached for, which may be private.
 */
export function notForAudience(what: "thread" | "place", audience: Audience): string {
  const whom =
    audience.place === null
      ? "everyone who reads this thread"
      : `everyone in ${placeWords(audience.place)}`
  return `That ${what} is not something ${whom} can read.`
}

/**
 * Why an agent reading for `audience` may not read a thread, or null when it may: only when
 * every one of its audience reads that thread too (the rule of `readableFrom`).
 */
export async function audienceRefusal(
  db: AppDatabase,
  audience: Audience,
  threadId: string,
): Promise<string | null> {
  const about = await readersOfThread(db, threadId)
  if (about === undefined) return "There is no such thread"
  if (about.workspaceId === audience.workspaceId) {
    if (about.only === null) return null
    if (audience.only !== null) {
      const may = new Set(about.only)
      if (audience.only.every((userId) => may.has(userId))) return null
    }
  }
  return notForAudience("thread", audience)
}

/**
 * The audience a call reads for, where it is narrower than the person it is made for: a call
 * from the agent of a session on a place, or of a thread under one, reads only what everyone in
 * the place can read. Null for every other caller, a solo session's agent among them, which
 * reads as the person it answers. This is the one place a thread's reach is narrowed: the
 * gateway's checks on a thread (`reach`), its lists, and calls from one thread to another ask it.
 */
export async function agentAudience(
  db: AppDatabase,
  caller: Pick<Caller, "door" | "thread" | "role">,
): Promise<Audience | null> {
  if (caller.door !== "agent" || caller.thread === null || caller.role === "system") return null
  const audience = await audienceOf(db, caller.thread)
  return audience?.place != null ? audience : null
}

/**
 * Why a call from a thread's agent may not reach another thread, or null when it may: what the
 * person it answers cannot read is not there, and a session on a place reaches only what
 * everyone in the place can read (`agentAudience`), and is told why. Asked of every call one
 * thread makes on another, wherever it is routed.
 */
export async function agentRefusal(
  db: AppDatabase,
  caller: Pick<Caller, "door" | "thread" | "role" | "user">,
  threadId: string,
): Promise<{ code: "not_found" | "forbidden"; message: string } | null> {
  if (caller.door !== "agent" || caller.thread === null || caller.role === "system") return null
  if (threadId === caller.thread) return null
  if (caller.user !== null && (await threadAccess(db, caller.user, threadId)) === undefined) {
    return { code: "not_found", message: "There is no such thread" }
  }
  const audience = await agentAudience(db, caller)
  const refused = audience === null ? null : await audienceRefusal(db, audience, threadId)
  return refused === null ? null : { code: "forbidden", message: refused }
}

/** Whether a thread is a session on a place, or is under one: the place's people steer it. */
export async function onPlace(db: AppDatabase, threadId: string): Promise<boolean> {
  const found = await db.get<{ id: string }>(
    `${chainOf("?")}
     SELECT t.id FROM chain c JOIN docode_threads t ON t.id = c.id
      WHERE t.channel_id IS NOT NULL LIMIT 1`,
    threadId,
  )
  return found !== undefined
}

/** The members of a private place that has sessions, as its workspace's actor last said them. */
export async function peopleOfPlace(db: AppDatabase, channelId: string): Promise<string[]> {
  const rows = await db.all<{ user_id: string }>(
    "SELECT user_id FROM docode_channel_people WHERE channel_id = ? ORDER BY user_id",
    channelId,
  )
  return rows.map((row) => row.user_id)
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
  )
  return [...new Set([...(ownerId === null ? [] : [ownerId]), ...rows.map((row) => row.user_id)])]
}

type MemberRow = {
  workspace_id: string
  user_id: string
  role: WorkspaceRole
  created_at: number
  name: string | null
  email: string | null
  image: string | null
}

async function membersOf(
  db: AppDatabase,
  workspaceIds: readonly string[],
): Promise<Map<string, WorkspaceMember[]>> {
  const byWorkspace = new Map<string, WorkspaceMember[]>()
  if (workspaceIds.length === 0) return byWorkspace
  const rows = await db.all<MemberRow>(
    `SELECT m.workspace_id, m.user_id, m.role, m.created_at, u.name, u.email, u.image
       FROM docode_members m LEFT JOIN user u ON u.id = m.user_id
      WHERE m.workspace_id IN (${workspaceIds.map(() => "?").join(", ")})
      ORDER BY m.created_at, m.rowid`,
    ...workspaceIds,
  )
  for (const row of rows) {
    const list = byWorkspace.get(row.workspace_id) ?? []
    list.push({
      id: row.user_id,
      name: row.name ?? "Someone",
      email: row.email ?? "",
      image: row.image,
      role: row.role,
      joinedAt: row.created_at,
    })
    byWorkspace.set(row.workspace_id, list)
  }
  return byWorkspace
}

type WorkspaceRow = {
  id: string
  name: string
  color: string
  created_by: string
  created_at: number
}

/** The user's workspaces: their own, then their teams in the order they joined them. */
export async function listWorkspaces(db: AppDatabase, who: Who): Promise<WorkspaceSummary[]> {
  const rows = await db.all<WorkspaceRow & { role: WorkspaceRole }>(
    `SELECT w.id, w.name, w.color, w.created_by, w.created_at, m.role
       FROM docode_members m JOIN docode_workspaces w ON w.id = m.workspace_id
      WHERE m.user_id = ? ORDER BY m.created_at`,
    who.id,
  )
  const members = await membersOf(
    db,
    rows.map((row) => row.id),
  )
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
  ]
}

function cleanName(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Refusal(400, "A team needs a name.")
  }
  return value.trim().slice(0, MAX_NAME_CHARS)
}

function cleanColor(value: unknown): string {
  if (value === undefined) return WORKSPACE_COLORS[0].id
  if (!WORKSPACE_COLORS.some((color) => color.id === value)) {
    throw new Refusal(
      400,
      `A team's color is one of: ${WORKSPACE_COLORS.map((c) => c.id).join(", ")}.`,
    )
  }
  return value as string
}

/** Start a team, with the user as its owner. */
export async function createWorkspace(
  db: AppDatabase,
  who: Who,
  input: { name?: unknown; color?: unknown },
  now = Date.now(),
): Promise<string> {
  const name = cleanName(input.name)
  const color = cleanColor(input.color)
  const count = await db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM docode_members WHERE user_id = ?",
    who.id,
  )
  if ((count?.n ?? 0) >= MAX_TEAMS_PER_USER) {
    throw new Refusal(409, `An account can be in at most ${MAX_TEAMS_PER_USER} teams.`)
  }
  const id = crypto.randomUUID()
  await db.batch([
    {
      sql: "INSERT INTO docode_workspaces (id, name, color, created_by, created_at) VALUES (?, ?, ?, ?, ?)",
      params: [id, name, color, who.id, now],
    },
    {
      sql: "INSERT INTO docode_members (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)",
      params: [id, who.id, now],
    },
  ])
  return id
}

async function require(
  db: AppDatabase,
  userId: string,
  workspaceId: string,
  wanted: WorkspaceRole,
): Promise<WorkspaceRole> {
  // A personal workspace has no people to manage and nothing to rename.
  if (isPersonalWorkspace(workspaceId)) throw new Refusal(404, "Team not found")
  const role = await roleIn(db, userId, workspaceId)
  // Someone outside a team is not told that it exists.
  if (role === undefined) throw new Refusal(404, "Team not found")
  if (!atLeast(role, wanted)) {
    throw new Refusal(
      403,
      wanted === "owner" ? "Only the team's owner can do that." : "Only an admin can do that.",
    )
  }
  return role
}

/** Rename a team or change its color. Resolves with its new name. */
export async function updateWorkspace(
  db: AppDatabase,
  who: Who,
  workspaceId: string,
  input: { name?: unknown; color?: unknown },
): Promise<{ name: string }> {
  await require(db, who.id, workspaceId, "admin")
  if (input.name !== undefined) {
    await db.run(
      "UPDATE docode_workspaces SET name = ? WHERE id = ?",
      cleanName(input.name),
      workspaceId,
    )
  }
  if (input.color !== undefined) {
    await db.run(
      "UPDATE docode_workspaces SET color = ? WHERE id = ?",
      cleanColor(input.color),
      workspaceId,
    )
  }
  const row = await db.get<{ name: string }>(
    "SELECT name FROM docode_workspaces WHERE id = ?",
    workspaceId,
  )
  return { name: row?.name ?? "" }
}

/** Delete a team. It has to be empty of threads first: deleting those is a decision of its own. */
export async function deleteWorkspace(
  db: AppDatabase,
  who: Who,
  workspaceId: string,
): Promise<void> {
  await require(db, who.id, workspaceId, "owner")
  const threads = await db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM docode_threads WHERE workspace_id = ?",
    workspaceId,
  )
  if ((threads?.n ?? 0) > 0) {
    throw new Refusal(409, "Delete the team's threads first.")
  }
  await db.batch([
    { sql: "DELETE FROM docode_invitations WHERE workspace_id = ?", params: [workspaceId] },
    { sql: "DELETE FROM docode_members WHERE workspace_id = ?", params: [workspaceId] },
    { sql: "DELETE FROM docode_workspaces WHERE id = ?", params: [workspaceId] },
  ])
}

/**
 * Change what someone is in a team. Admins are made and unmade by the owner. Making someone else
 * the owner hands the team on: the one who was becomes an admin.
 */
export async function setRole(
  db: AppDatabase,
  who: Who,
  workspaceId: string,
  userId: string,
  role: unknown,
): Promise<void> {
  await require(db, who.id, workspaceId, "owner")
  if (role !== "owner" && role !== "admin" && role !== "member") {
    throw new Refusal(400, "A role is owner, admin or member.")
  }
  if (userId === who.id)
    throw new Refusal(409, "Hand the team to someone else to change your own role.")
  if ((await roleIn(db, userId, workspaceId)) === undefined) {
    throw new Refusal(404, "They are not in this team.")
  }
  const change = {
    sql: "UPDATE docode_members SET role = ? WHERE workspace_id = ? AND user_id = ?",
    params: [role, workspaceId, userId],
  }
  await db.batch(
    role === "owner"
      ? [
          {
            sql: "UPDATE docode_members SET role = 'admin' WHERE workspace_id = ? AND user_id = ?",
            params: [workspaceId, who.id],
          },
          change,
        ]
      : [change],
  )
}

/**
 * Take someone out of a team, or leave it. An admin removes members, the owner removes anyone, and
 * anyone but the owner can leave: a team always has its owner.
 */
export async function removeMember(
  db: AppDatabase,
  who: Who,
  workspaceId: string,
  userId: string,
): Promise<void> {
  const mine = await require(db, who.id, workspaceId, "member")
  const theirs = await roleIn(db, userId, workspaceId)
  if (theirs === undefined) throw new Refusal(404, "They are not in this team.")
  if (theirs === "owner") {
    throw new Refusal(
      409,
      userId === who.id
        ? "Hand the team to someone else before you leave it."
        : "The team's owner cannot be removed.",
    )
  }
  if (userId !== who.id && !(atLeast(mine, "admin") && RANK[mine] > RANK[theirs])) {
    throw new Refusal(403, "Only an admin can remove someone, and only the owner an admin.")
  }
  await db.run(
    "DELETE FROM docode_members WHERE workspace_id = ? AND user_id = ?",
    workspaceId,
    userId,
  )
}

type InvitationRow = {
  id: string
  workspace_id: string
  email: string | null
  github_id: string | null
  github_login: string | null
  role: "admin" | "member"
  note: string | null
  invited_by: string
  created_at: number
  expires_at: number
  inviter_name: string | null
  inviter_image: string | null
}

const INVITATION_COLUMNS = `i.id, i.workspace_id, i.email, i.github_id, i.github_login, i.role, i.note,
  i.invited_by, i.created_at, i.expires_at, u.name AS inviter_name, u.image AS inviter_image`
const INVITATIONS = `SELECT ${INVITATION_COLUMNS} FROM docode_invitations i LEFT JOIN user u ON u.id = i.invited_by`

const inviter = (row: InvitationRow): Person => ({
  id: row.invited_by,
  name: row.inviter_name ?? "Someone",
  image: row.inviter_image,
})

const invitation = (row: InvitationRow): Invitation => ({
  id: row.id,
  workspaceId: row.workspace_id,
  email: row.email,
  githubLogin: row.github_login,
  role: row.role,
  note: row.note,
  invitedBy: inviter(row),
  createdAt: row.created_at,
  expiresAt: row.expires_at,
})

/** The people a team has asked who have not answered. Any member can see who is on the way. */
export async function listInvitations(
  db: AppDatabase,
  who: Who,
  workspaceId: string,
  now = Date.now(),
): Promise<Invitation[]> {
  await require(db, who.id, workspaceId, "member")
  const rows = await db.all<InvitationRow>(
    `${INVITATIONS} WHERE i.workspace_id = ? AND i.expires_at >= ? ORDER BY i.created_at`,
    workspaceId,
    now,
  )
  return rows.map(invitation)
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
/** GitHub's own rule: letters, digits and single hyphens, not at either end, up to 39. */
const GITHUB_LOGIN = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i

function invitationText(
  team: string,
  from: string,
  link: string,
  note: string | null,
): { subject: string; text: string } {
  return {
    subject: `${from} invited you to ${team} on Do Code`,
    text: [
      `${from} invited you to join ${team} on Do Code, where you would share its threads.`,
      ...(note === null ? [] : ["", `"${note}"`]),
      "",
      `Join here: ${link}`,
      "",
      "The link works for seven days. If you were not expecting this, you can ignore it.",
    ].join("\n"),
  }
}

/**
 * Ask people to join a team, each by an email address or a GitHub username. Everyone asked gets a
 * link of their own, which the sender is shown once; an email address is also written to, where
 * the deployment can send mail. Asking someone again replaces what they were sent before.
 */
export async function invite(
  db: AppDatabase,
  who: Who,
  workspaceId: string,
  input: InviteRequest,
  deps: InviteDeps,
): Promise<InviteResult> {
  await require(db, who.id, workspaceId, "admin")
  const now = deps.now?.() ?? Date.now()
  const role = input.role ?? "member"
  if (role !== "admin" && role !== "member")
    throw new Refusal(400, "Invite as a member or an admin.")
  if (!Array.isArray(input.who) || input.who.some((entry) => typeof entry !== "string")) {
    throw new Refusal(400, "Say who to invite: email addresses or GitHub usernames.")
  }
  const note =
    typeof input.note === "string" && input.note.trim() !== ""
      ? input.note.trim().slice(0, MAX_NOTE_CHARS)
      : null
  const team = await db.get<{ name: string }>(
    "SELECT name FROM docode_workspaces WHERE id = ?",
    workspaceId,
  )
  const members = (await membersOf(db, [workspaceId])).get(workspaceId) ?? []
  const result: InviteResult = { invitations: [], problems: [] }
  const entries = [...new Set(input.who.map((entry) => entry.trim()).filter(Boolean))]
  if (entries.length > MAX_INVITED_AT_ONCE) {
    throw new Refusal(400, `Invite at most ${MAX_INVITED_AT_ONCE} people at a time.`)
  }

  for (const entry of entries) {
    const problem = (error: string) => result.problems.push({ who: entry, error })
    let email: string | null = null
    let github: GithubUser | undefined
    if (EMAIL.test(entry)) {
      email = entry.toLowerCase()
      if (members.some((member) => member.email.toLowerCase() === email)) {
        problem("They are already in this team.")
        continue
      }
    } else {
      const login = entry.replace(/^@/, "")
      if (!GITHUB_LOGIN.test(login)) {
        problem("That is not an email address or a GitHub username.")
        continue
      }
      try {
        github = await deps.github(login)
      } catch {
        problem("GitHub could not be asked about that username just now. Try again.")
        continue
      }
      if (github === undefined) {
        problem("There is no GitHub account with that username.")
        continue
      }
      const linked = await db.get<{ userId: string }>(
        "SELECT userId FROM account WHERE providerId = 'github' AND accountId = ?",
        github.id,
      )
      if (linked !== undefined && members.some((member) => member.id === linked.userId)) {
        problem("They are already in this team.")
        continue
      }
    }
    const pending = await db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM docode_invitations WHERE workspace_id = ? AND expires_at >= ?",
      workspaceId,
      now,
    )
    if (members.length + (pending?.n ?? 0) >= MAX_MEMBERS) {
      problem(`A team can have at most ${MAX_MEMBERS} people.`)
      continue
    }
    if ((pending?.n ?? 0) >= MAX_PENDING_INVITATIONS) {
      problem("Too many invitations are waiting for an answer. Withdraw some first.")
      continue
    }
    const id = crypto.randomUUID()
    const token = randomToken()
    await db.batch([
      // Expired ones are swept up here, and so is anything this person was sent before.
      { sql: "DELETE FROM docode_invitations WHERE expires_at < ?", params: [now] },
      {
        sql:
          email === null
            ? "DELETE FROM docode_invitations WHERE workspace_id = ? AND github_id = ?"
            : "DELETE FROM docode_invitations WHERE workspace_id = ? AND email = ?",
        params: [workspaceId, email ?? github!.id],
      },
      {
        sql: `INSERT INTO docode_invitations
                (id, workspace_id, email, github_id, github_login, role, note, invited_by,
                 token_hash, created_at, expires_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          id,
          workspaceId,
          email,
          github?.id ?? null,
          github?.login ?? null,
          role,
          note,
          who.id,
          await sha256(token),
          now,
          now + INVITATION_TTL_MS,
        ],
      },
    ])
    const link = `${deps.origin}/invite/${token}`
    const emailed =
      email === null
        ? false
        : await deps
            .email({ to: email, ...invitationText(team?.name ?? "a team", who.name, link, note) })
            .catch(() => false)
    result.invitations.push({
      id,
      workspaceId,
      email,
      githubLogin: github?.login ?? null,
      role,
      note,
      invitedBy: { id: who.id, name: who.name, image: who.image ?? null },
      createdAt: now,
      expiresAt: now + INVITATION_TTL_MS,
      link,
      emailed,
    } satisfies SentInvitation)
  }
  return result
}

/**
 * Give an invitation a new link and seven more days, and send it again. The old link stops
 * working: a link is only ever shown when it is made, so this is also how one is copied later.
 */
export async function renewInvitation(
  db: AppDatabase,
  who: Who,
  workspaceId: string,
  invitationId: string,
  deps: InviteDeps,
): Promise<SentInvitation> {
  await require(db, who.id, workspaceId, "admin")
  const now = deps.now?.() ?? Date.now()
  const row = await db.get<InvitationRow>(
    `${INVITATIONS} WHERE i.id = ? AND i.workspace_id = ?`,
    invitationId,
    workspaceId,
  )
  if (row === undefined) throw new Refusal(404, "That invitation is gone.")
  const token = randomToken()
  await db.run(
    "UPDATE docode_invitations SET token_hash = ?, expires_at = ? WHERE id = ?",
    await sha256(token),
    now + INVITATION_TTL_MS,
    row.id,
  )
  const team = await db.get<{ name: string }>(
    "SELECT name FROM docode_workspaces WHERE id = ?",
    workspaceId,
  )
  const link = `${deps.origin}/invite/${token}`
  const emailed =
    row.email === null
      ? false
      : await deps
          .email({
            to: row.email,
            ...invitationText(team?.name ?? "a team", inviter(row).name, link, row.note),
          })
          .catch(() => false)
  return { ...invitation(row), expiresAt: now + INVITATION_TTL_MS, link, emailed }
}

export async function withdrawInvitation(
  db: AppDatabase,
  who: Who,
  workspaceId: string,
  invitationId: string,
): Promise<void> {
  await require(db, who.id, workspaceId, "admin")
  await db.run(
    "DELETE FROM docode_invitations WHERE id = ? AND workspace_id = ?",
    invitationId,
    workspaceId,
  )
}

/** The user's GitHub account ids, as Better Auth recorded them when they signed in with GitHub. */
async function githubIdsOf(db: AppDatabase, userId: string): Promise<string[]> {
  const rows = await db.all<{ accountId: string }>(
    "SELECT accountId FROM account WHERE providerId = 'github' AND userId = ?",
    userId,
  )
  return rows.map((row) => row.accountId)
}

/**
 * Whether an invitation was sent to this user. An email address only counts once it is known to
 * be theirs: anyone can sign up with an address they do not hold.
 */
function addressedTo(row: InvitationRow, who: Who, githubIds: readonly string[]): boolean {
  if (row.github_id !== null) return githubIds.includes(row.github_id)
  return who.emailVerified === true && row.email === who.email.toLowerCase()
}

/**
 * Find an invitation by what its holder has: the token from its link, or its id when it was
 * addressed to the user. Undefined when there is none, it expired, or it is not theirs.
 */
async function findInvitation(
  db: AppDatabase,
  key: string,
  who: Who | undefined,
  now: number,
): Promise<InvitationRow | undefined> {
  const byToken = await db.get<InvitationRow>(
    `${INVITATIONS} WHERE i.token_hash = ? AND i.expires_at >= ?`,
    await sha256(key),
    now,
  )
  if (byToken !== undefined) return byToken
  if (who === undefined) return undefined
  const byId = await db.get<InvitationRow>(
    `${INVITATIONS} WHERE i.id = ? AND i.expires_at >= ?`,
    key,
    now,
  )
  if (byId === undefined) return undefined
  return addressedTo(byId, who, await githubIdsOf(db, who.id)) ? byId : undefined
}

async function preview(
  db: AppDatabase,
  row: InvitationRow,
): Promise<InvitationPreview | undefined> {
  const team = await db.get<WorkspaceRow>(
    "SELECT id, name, color, created_by, created_at FROM docode_workspaces WHERE id = ?",
    row.workspace_id,
  )
  if (team === undefined) return undefined
  const members = (await membersOf(db, [team.id])).get(team.id) ?? []
  return {
    id: row.id,
    workspace: { id: team.id, name: team.name, color: team.color },
    invitedBy: inviter(row),
    note: row.note,
    role: row.role,
    members: members.map(({ id, name, image }) => ({ id, name, image })),
    threads:
      (
        await db.get<{ n: number }>(
          "SELECT COUNT(*) AS n FROM docode_threads WHERE workspace_id = ? AND private = 0 AND archived_at IS NULL",
          team.id,
        )
      )?.n ?? 0,
    expiresAt: row.expires_at,
  }
}

/** What an invitation is to, for whoever holds its link. Signing in is not needed to look. */
export async function previewInvitation(
  db: AppDatabase,
  key: string,
  who: Who | undefined,
  now = Date.now(),
): Promise<InvitationPreview | undefined> {
  const row = await findInvitation(db, key, who, now)
  return row === undefined ? undefined : preview(db, row)
}

/** The invitations waiting for this user, found by their GitHub account or their own address. */
export async function invitationsFor(
  db: AppDatabase,
  who: Who,
  now = Date.now(),
): Promise<InvitationPreview[]> {
  const githubIds = await githubIdsOf(db, who.id)
  const rows = await db.all<InvitationRow>(
    `${INVITATIONS} WHERE i.expires_at >= ? AND (i.email = ? OR i.github_id IN (${
      githubIds.length === 0 ? "NULL" : githubIds.map(() => "?").join(", ")
    })) ORDER BY i.created_at`,
    now,
    who.email.toLowerCase(),
    ...githubIds,
  )
  const previews: InvitationPreview[] = []
  for (const row of rows) {
    if (!addressedTo(row, who, githubIds)) continue
    // Already in: nothing to answer.
    if ((await roleIn(db, who.id, row.workspace_id)) !== undefined) continue
    const one = await preview(db, row)
    if (one !== undefined) previews.push(one)
  }
  return previews
}

/** Join the team an invitation is to. It is used up, whoever it was addressed to. */
export async function acceptInvitation(
  db: AppDatabase,
  who: Who,
  key: string,
  now = Date.now(),
): Promise<{ workspaceId: string }> {
  const row = await findInvitation(db, key, who, now)
  if (row === undefined)
    throw new Refusal(404, "That invitation is no longer good. Ask for a new one.")
  if ((await roleIn(db, who.id, row.workspace_id)) === undefined) {
    const members = await db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM docode_members WHERE workspace_id = ?",
      row.workspace_id,
    )
    if ((members?.n ?? 0) >= MAX_MEMBERS) {
      throw new Refusal(409, `That team is full: it can have at most ${MAX_MEMBERS} people.`)
    }
  }
  await db.batch([
    {
      sql: `INSERT INTO docode_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)
            ON CONFLICT (workspace_id, user_id) DO NOTHING`,
      params: [row.workspace_id, who.id, row.role, now],
    },
    { sql: "DELETE FROM docode_invitations WHERE id = ?", params: [row.id] },
  ])
  return { workspaceId: row.workspace_id }
}

/** Turn an invitation down. Only one that was addressed to the user: a link is not theirs to spend. */
export async function declineInvitation(
  db: AppDatabase,
  who: Who,
  invitationId: string,
  now = Date.now(),
): Promise<void> {
  // By its key, for whoever holds the link, or by its id, for whoever it is addressed to:
  // what can be accepted can be turned down the same way.
  const row = await findInvitation(db, invitationId, who, now)
  if (row === undefined) throw new Refusal(404, "That invitation is gone.")
  await db.run("DELETE FROM docode_invitations WHERE id = ?", row.id)
}

/**
 * Whether someone who has no account yet was invited to a team, so that a deployment where
 * sign-up is by invitation lets them in.
 */
export async function isInvited(
  db: AppDatabase,
  identity: { email?: string | undefined; githubId?: string | undefined },
  now = Date.now(),
): Promise<boolean> {
  if (identity.githubId !== undefined) {
    const row = await db.get<{ id: string }>(
      "SELECT id FROM docode_invitations WHERE github_id = ? AND expires_at >= ? LIMIT 1",
      identity.githubId,
      now,
    )
    if (row !== undefined) return true
  }
  if (identity.email === undefined || identity.email === "") return false
  const row = await db.get<{ id: string }>(
    "SELECT id FROM docode_invitations WHERE email = ? AND expires_at >= ? LIMIT 1",
    identity.email.toLowerCase(),
    now,
  )
  return row !== undefined
}
