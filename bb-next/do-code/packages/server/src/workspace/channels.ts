import {
  type Caller,
  type ChannelCatchUp,
  type ChannelFound,
  type ChannelMention,
  type ChannelPage,
  type ChannelThread,
  channels as contract,
  fail,
  type In,
  type Op,
  OpError,
  type Out,
  type PluginScope,
  SYSTEM_CALLER,
  threads,
  type ThreadAudience,
} from "@do-code/plugin"
import {
  agentAuthor,
  type AuthorId,
  authorOf,
  type Channel,
  type ChannelChange,
  type ChannelCounts,
  type ChannelMessage,
  type ChannelReaction,
  findMentions,
  MAX_MESSAGE_IMAGE_CHARS,
  MAX_MESSAGE_IMAGES,
  MESSAGE_IMAGE_TYPES,
  type MessageImage,
  type Mentionable,
  mentionsAgent,
  personAuthor,
  type SessionStatus,
  type ThinkingLevel,
  type ThreadSummary,
  type WorkspaceEvent,
} from "@do-code/protocol"
import type { SqliteDatabase, SqliteExecutor } from "@do-code/runtime"
import { notForAudience } from "../app/teams.ts"

/**
 * A team's places to talk, kept in the workspace's actor: channels and direct messages, their
 * members, messages and the replies under them, reactions, mentions and read marks. Every
 * operation of the `channels` contract is answered here, for a caller the gateway worked out;
 * whether they may read or write is decided by the place, never by the message. Each place
 * numbers what happens in it (`seq`), and every row carries the number of its latest change, so
 * a page that reconnects asks for what changed after the last number it saw (`channels.since`).
 * See docs/proposals/channels.md, "How it is stored".
 */

/** The tables, made with the actor's own (`docode_here`, `docode_audit`). */
export const CHANNEL_TABLES = [
  `CREATE TABLE IF NOT EXISTS docode_channels (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    private INTEGER NOT NULL,
    dm_key TEXT UNIQUE,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    changed_seq INTEGER NOT NULL
  ) STRICT`,
  `CREATE TABLE IF NOT EXISTS docode_channel_members (
    channel_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    joined_at INTEGER NOT NULL,
    joined_seq INTEGER NOT NULL,
    read_seq INTEGER NOT NULL,
    PRIMARY KEY (channel_id, user_id)
  ) STRICT`,
  "CREATE INDEX IF NOT EXISTS docode_channel_members_by_user ON docode_channel_members (user_id)",
  `CREATE TABLE IF NOT EXISTS docode_channel_messages (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    parent_id TEXT,
    author TEXT NOT NULL,
    text TEXT NOT NULL,
    mentions TEXT NOT NULL,
    n INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    edited_at INTEGER,
    deleted_at INTEGER,
    reply_count INTEGER NOT NULL,
    last_reply_at INTEGER,
    repliers TEXT NOT NULL,
    session_id TEXT,
    session_status TEXT,
    quiet INTEGER NOT NULL DEFAULT 0,
    start_error TEXT,
    kind TEXT,
    held_back TEXT,
    images TEXT
  ) STRICT`,
  // A place's page of messages, and a thread's replies.
  `CREATE INDEX IF NOT EXISTS docode_channel_messages_by_place
    ON docode_channel_messages (channel_id, parent_id, n)`,
  "CREATE INDEX IF NOT EXISTS docode_channel_messages_by_parent ON docode_channel_messages (parent_id, n)",
  // What changed after a number: the catch-up.
  "CREATE INDEX IF NOT EXISTS docode_channel_messages_by_seq ON docode_channel_messages (channel_id, seq)",
  `CREATE INDEX IF NOT EXISTS docode_channel_messages_by_session
    ON docode_channel_messages (session_id) WHERE session_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS docode_channel_reactions (
    message_id TEXT NOT NULL,
    emoji TEXT NOT NULL,
    author TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (message_id, emoji, author)
  ) STRICT`,
  `CREATE TABLE IF NOT EXISTS docode_channel_mentions (
    message_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    parent_id TEXT,
    n INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, user_id)
  ) STRICT`,
  `CREATE INDEX IF NOT EXISTS docode_channel_mentions_by_user
    ON docode_channel_mentions (user_id, channel_id, n)`,
  // How far someone has read a thread. A place's own mark is the member's `read_seq`.
  `CREATE TABLE IF NOT EXISTS docode_channel_reads (
    channel_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    root_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    PRIMARY KEY (channel_id, user_id, root_id)
  ) STRICT`,
]

/**
 * Columns added to the tables after they were first made, each with its type: a workspace whose
 * tables are older gains them when its actor opens (`missingColumns`).
 */
export const CHANNEL_COLUMNS: readonly { table: string; column: string; type: string }[] = [
  { table: "docode_channel_messages", column: "start_error", type: "TEXT" },
  { table: "docode_channel_messages", column: "kind", type: "TEXT" },
  { table: "docode_channel_messages", column: "held_back", type: "TEXT" },
  { table: "docode_channel_messages", column: "images", type: "TEXT" },
]

/** The statements that add the columns a workspace's tables lack (`CHANNEL_COLUMNS`). */
export async function missingColumns(sql: SqliteDatabase): Promise<string[]> {
  const statements: string[] = []
  for (const { table, column, type } of CHANNEL_COLUMNS) {
    const have = await sql.all<{ name: string }>(`SELECT name FROM pragma_table_info('${table}')`)
    if (!have.some((one) => one.name === column)) {
      statements.push(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
    }
  }
  return statements
}

const PAGE = 50
const CATCH_UP_PAGE = 200
/** How long what a thread's agent reads for is trusted here, so a page of calls asks once. */
const AUDIENCE_FRESH_MS = 5_000
/** How many places one statement of a search looks in: its words are bound beside them. */
const SEARCHED_AT_ONCE = 60
const MAX_REACTIONS = 50
/** The most ids bound in one statement: Durable Objects' SQLite takes 100. */
const BOUND = 90

type ChannelRow = {
  id: string
  kind: string
  name: string
  description: string
  private: number
  dm_key: string | null
  created_by: string
  created_at: number
  seq: number
  changed_seq: number
}

type MemberRow = {
  channel_id: string
  user_id: string
  joined_at: number
  joined_seq: number
  read_seq: number
}

type MessageRow = {
  id: string
  channel_id: string
  parent_id: string | null
  author: string
  text: string
  mentions: string
  n: number
  seq: number
  created_at: number
  edited_at: number | null
  deleted_at: number | null
  reply_count: number
  last_reply_at: number | null
  repliers: string
  session_id: string | null
  /** How the session stands (`SessionStatus`), as it last said. Null without a session. */
  session_status: string | null
  /** 1 when only replies that mention `@Agent` reach the session. */
  quiet: number
  /** Why the session this message asked for could not start; null when it started or was not asked. */
  start_error: string | null
  /** What the message is, where it is not words: `takeover`. Null for a message. */
  kind: string | null
  /** The first reply by someone else that its session's payer kept from it (`othersSteer`). */
  held_back: string | null
  /** Its pictures (`MessageImage[]`) as JSON; null when it has none. */
  images: string | null
}

export type ChannelsHost = {
  readonly sql: SqliteDatabase
  readonly workspaceId: string
  now(): number
  /** Everyone in the team, as the app database has it now (or nearly: see `fresh`). */
  people(fresh?: boolean): Promise<readonly Mentionable[]>
  /** Tell the open tabs: of these people, or with `undefined` everyone here. */
  send(event: WorkspaceEvent, to: readonly string[] | undefined): void
  /** Call an operation as someone: a thread's (`threads.send`) or the gateway's. */
  call<O extends Op>(caller: Caller, op: O, input: In<O>): Promise<Out<O>>
  /** Say what went wrong in work that fails no call: a session that could not be told. */
  report(error: unknown): void
}

/** What a session's row says that the message it is on follows. */
type ThreadSummaryLike = Pick<ThreadSummary, "id" | "status" | "settledAt" | "channel" | "paused">

/** A place as one person may reach it. */
type Reached = { row: ChannelRow; member: MemberRow | undefined }

const randomId = (prefix: string): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  let text = ""
  for (const byte of bytes) text += (byte % 36).toString(36)
  return `${prefix}_${text}`
}

/** A channel's name as it is kept: lower case, words joined by `-`. */
export function channelName(given: string): string {
  const name = given
    .trim()
    .toLowerCase()
    .replace(/^#+/u, "")
    .replace(/\s+/gu, "-")
    .replace(/[^\p{L}\p{N}_-]/gu, "")
    .replace(/-{2,}/gu, "-")
  if (name === "") fail("invalid", "A channel's name needs a letter or a number")
  return name
}

const elevated = (caller: Caller) =>
  caller.role === "system" || caller.role === "admin" || caller.role === "owner"

const personOf = (caller: Caller): string => {
  if (caller.user === null) fail("invalid", "Only a person writes in a channel")
  return caller.user as string
}

const json = <T>(text: string): T => JSON.parse(text) as T

/** A short id for a long one, for a field with a lower limit (`requestId`). */
async function digestOf(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 40)
}

/** What a page is told of a start that failed: the error's own words, bounded. */
export function startErrorOf(error: unknown): string {
  const said = error instanceof Error ? error.message.trim() : ""
  if (said === "") return "Something went wrong."
  return said.length <= 300 ? said : `${said.slice(0, 299)}…`
}

/** How a session stands, from what a list shows of it. */
export function sessionStatusOf(
  thread: Pick<ThreadSummary, "status" | "settledAt"> & Partial<Pick<ThreadSummary, "paused">>,
): SessionStatus {
  if (thread.status === "working") return "working"
  if (thread.status === "waiting") return "waiting"
  if (thread.settledAt !== null) return "settled"
  // Waiting for someone to pay for it, which is not the same as having failed.
  if (thread.paused !== undefined) return "paused"
  return thread.status === "error" ? "failed" : "idle"
}

/** What a session is first told of where it is: kept plain, and bounded. */
const RECENT_MESSAGES = 8
const RECENT_CHARS = 300
const THREAD_MESSAGE_CHARS = 2_000
const THREAD_CHARS = 16_000

/**
 * A message's pictures as a person sent them, checked as a thread checks them (`threads.send`):
 * a kind a model is shown, base64, not too many or too large together. Empty for none.
 */
function picturesOf(sent: readonly MessageImage[] | undefined): MessageImage[] {
  if (sent === undefined || sent.length === 0) return []
  if (sent.length > MAX_MESSAGE_IMAGES) {
    fail("invalid", `A message can carry up to ${MAX_MESSAGE_IMAGES} pictures`)
  }
  let total = 0
  for (const { mimeType, data } of sent) {
    if (
      !(MESSAGE_IMAGE_TYPES as readonly string[]).includes(mimeType) ||
      data === "" ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
    ) {
      fail("invalid", "A picture must be a PNG, JPEG, WebP or GIF, as base64")
    }
    total += data.length
  }
  if (total > MAX_MESSAGE_IMAGE_CHARS)
    fail("invalid", "Those pictures are too large to send together")
  return sent.map(({ mimeType, data }) => ({ mimeType, data }))
}

const imagesOf = (row: Pick<MessageRow, "images">): MessageImage[] =>
  row.images == null ? [] : json<MessageImage[]>(row.images)

/** What a message says to the session: its words, or that it is pictures when it has none. */
const sentText = (text: string, images: readonly MessageImage[]) =>
  text.trim() !== "" ? text : images.length === 1 ? "(a picture)" : `(${images.length} pictures)`

/**
 * The pictures a session is shown when a mention starts it: those of its thread so far, the
 * latest kept where they are more than a message carries.
 */
function picturesForStart(thread: readonly Pick<MessageRow, "images">[]): MessageImage[] {
  const kept: MessageImage[] = []
  let chars = 0
  for (const one of thread.toReversed()) {
    for (const image of imagesOf(one).toReversed()) {
      if (kept.length >= MAX_MESSAGE_IMAGES || chars + image.data.length > MAX_MESSAGE_IMAGE_CHARS)
        return kept.toReversed()
      kept.push(image)
      chars += image.data.length
    }
  }
  return kept.toReversed()
}

/** A message's words for the session's first input, saying the pictures it came with. */
function saidWith(row: Pick<MessageRow, "text" | "images">): string {
  const count = imagesOf(row).length
  if (count === 0) return row.text
  const note = count === 1 ? "[a picture]" : `[${count} pictures]`
  return row.text.trim() === "" ? note : `${row.text} ${note}`
}

const clip = (text: string, most: number) => {
  const flat = text.trim()
  return flat.length <= most ? flat : `${flat.slice(0, most - 1)}…`
}

/**
 * The first input of a session a mention started: where it is, who reads what it says, a few of
 * the place's latest messages before the thread, then the thread so far (who said what, in
 * order), the message that mentioned last. See docs/proposals/channels.md.
 */
export function firstInput(input: {
  place: string
  recent: readonly { who: string; text: string }[]
  thread: readonly { who: string; text: string }[]
  mentioner: string
}): string {
  const lines = (list: readonly { who: string; text: string }[], most: number) =>
    list.map((one) => `${one.who}: ${clip(one.text, most)}`)
  // The thread from its newest message back, as much as the bound holds, and always its first.
  const [first, ...rest] = lines(input.thread, THREAD_MESSAGE_CHARS)
  const kept: string[] = []
  let size = first?.length ?? 0
  for (const line of rest.toReversed()) {
    if (size + line.length > THREAD_CHARS) break
    kept.unshift(line)
    size += line.length
  }
  const left = rest.length - kept.length
  return [
    `You were mentioned in ${input.place}. Everyone there reads what you say: each reply you finish is written into the thread under the message, as a reply from you; your tool calls and your thinking are not. Every later reply in the thread is sent to you, with who wrote it.`,
    ...(input.recent.length === 0
      ? []
      : [
          "",
          `The latest messages in ${input.place} before the thread, oldest first:`,
          ...lines(input.recent, RECENT_CHARS),
        ]),
    "",
    "The thread so far, oldest first:",
    ...(first === undefined ? [] : [first]),
    ...(left > 0 ? [`(${left} more ${left === 1 ? "reply" : "replies"} left out)`] : []),
    ...kept,
    "",
    `${input.mentioner}'s message, the last above, mentioned you. Answer it.`,
  ].join("\n")
}

export class Channels {
  readonly #host: ChannelsHost
  /** Sessions being started, by the message they will be on: one start for each thread. */
  readonly #starting = new Map<string, Promise<void>>()
  /** Whom each thread's agent reads for, as the gateway last said (`#readsFor`). */
  readonly #audiences = new Map<string, { at: number; audience: ThreadAudience }>()

  constructor(host: ChannelsHost) {
    this.#host = host
  }

  /** Answer the `channels` contract with this store. */
  implement(core: PluginScope): void {
    core.implement(contract.list, async (_input, { caller }) => this.list(caller))
    core.implement(contract.get, async ({ channelId }, { caller }) => {
      const reached = await this.#reach(caller, channelId)
      return {
        channel: await this.#channel(reached.row),
        counts: reached.member === undefined ? null : await this.#counts(reached.member),
      }
    })
    core.implement(contract.create, async (input, { caller }) => this.create(caller, input))
    core.implement(contract.update, async (input, { caller }) => this.update(caller, input))
    core.implement(contract.join, async ({ channelId }, { caller }) =>
      this.addMember(caller, channelId, personOf(caller)),
    )
    core.implement(contract.leave, async ({ channelId }, { caller }) => {
      await this.removeMember(caller, channelId, personOf(caller))
      return { ok: true as const }
    })
    core.implement(contract.addMember, async ({ channelId, userId }, { caller }) =>
      this.addMember(caller, channelId, userId),
    )
    core.implement(contract.removeMember, async ({ channelId, userId }, { caller }) =>
      this.removeMember(caller, channelId, userId),
    )
    core.implement(contract.direct, async ({ userId }, { caller }) => this.direct(caller, userId))
    core.implement(contract.messages, async (input, { caller }) => this.messages(caller, input))
    core.implement(contract.thread, async (input, { caller }) => this.thread(caller, input))
    core.implement(contract.since, async (input, { caller }) => this.since(caller, input))
    core.implement(contract.mentions, async (input, { caller }) => this.mentions(caller, input))
    core.implement(contract.search, async (input, { caller }) => this.search(caller, input))
    core.implement(contract.post, async (input, { caller }) => {
      // The agent's words and a schedule's reports are written under ids made from what they
      // are (`agentMessageId`, `sched_<schedule>_<time>`): a person who took one first would
      // have them refused as written already.
      if (input.id !== undefined && /^(agent|sched)_/.test(input.id)) {
        fail("invalid", "That id is kept for the agent's own messages")
      }
      if (input.text.trim() === "" && (input.images ?? []).length === 0) {
        fail("invalid", "Say something, or attach a picture")
      }
      const reached = await this.#reach(caller, input.channelId)
      const { message, fresh } = await this.#write(reached, personAuthor(personOf(caller)), input)
      // Sent again, it was handed on the first time; unless the session it asked for could not
      // start, which sending it again tries once more (the page's "Try again").
      if (!fresh && message.startError === undefined) return message
      await this.#handOn(caller, reached.row, message, input)
      // A mention in the message itself has put a session on it.
      return (await this.#messages([await this.#message(reached.row.id, message.id)]))[0]!
    })
    core.implement(contract.setQuiet, async (input, { caller }) => this.setQuiet(caller, input))
    core.implement(contract.tookOver, async (input, { caller }) => {
      await this.tookOver(caller, input)
      return { ok: true as const }
    })
    core.implement(contract.edit, async (input, { caller }) => this.edit(caller, input))
    core.implement(contract.delete, async (input, { caller }) => this.delete(caller, input))
    core.implement(contract.react, async (input, { caller }) => this.react(caller, input, true))
    core.implement(contract.unreact, async (input, { caller }) => this.react(caller, input, false))
    core.implement(contract.markRead, async (input, { caller }) => this.markRead(caller, input))
    core.implement(contract.attachSession, async (input, { caller }) =>
      this.attachSession(caller, input),
    )
    core.implement(contract.postAsAgent, async (input, { caller }) => {
      const reached = await this.#reach(caller, input.channelId)
      if (input.parentId === undefined) {
        // A message of the agent's own at the top level, with its session on it: a scheduled
        // run's report. Only the host writes one.
        if (caller.role !== "system") {
          throw new OpError("forbidden", "Only the host writes the agent's own messages")
        }
        const { message } = await this.#write(reached, agentAuthor(input.threadId), input)
        return this.#attach(reached.row, message.id, input.threadId, "idle")
      }
      const root = await this.#message(input.channelId, input.parentId)
      if (root.session_id !== input.threadId) {
        throw new OpError("forbidden", "The agent writes only in the thread its session is on")
      }
      // Never handed on: what the agent says is not sent back to it.
      return (await this.#write(reached, agentAuthor(input.threadId), input)).message
    })
    core.implement(contract.bySession, async ({ threadId }) => {
      const row = await this.#host.sql.get<MessageRow>(
        "SELECT * FROM docode_channel_messages WHERE session_id = ?",
        threadId,
      )
      if (row === undefined) return null
      const channel = await this.#row(row.channel_id)
      if (channel === undefined) return null
      return { channel: await this.#channel(channel), message: (await this.#messages([row]))[0]! }
    })
  }

  // Places

  async list(caller: Caller) {
    const userId = caller.user ?? ""
    const rows = await this.#readable(caller)
    // An agent is shown the places, not how far the person it answers has read them.
    const mine =
      caller.door === "agent"
        ? []
        : await this.#host.sql.all<MemberRow>(
            "SELECT * FROM docode_channel_members WHERE user_id = ?",
            userId,
          )
    const counts: Record<string, ChannelCounts> = {}
    for (const member of mine) counts[member.channel_id] = await this.#counts(member)
    return { channels: await Promise.all(rows.map((row) => this.#channel(row))), counts }
  }

  /**
   * The places the caller may read: every public channel, and the private ones and direct
   * messages they are in. To a thread's agent, only those everyone who reads the thread may.
   */
  async #readable(caller: Caller): Promise<ChannelRow[]> {
    const rows = await this.#host.sql.all<ChannelRow>(
      `SELECT c.* FROM docode_channels c WHERE c.private = 0 OR ? OR EXISTS (
         SELECT 1 FROM docode_channel_members m WHERE m.channel_id = c.id AND m.user_id = ?)
       ORDER BY c.kind, c.name, c.created_at`,
      caller.role === "system" ? 1 : 0,
      caller.user ?? "",
    )
    const audience = await this.#readsFor(caller)
    if (audience === null) return rows
    const shown: ChannelRow[] = []
    for (const row of rows) if (await this.#allows(audience, row)) shown.push(row)
    return shown
  }

  /**
   * Whom a call from a thread's agent reads for: everyone who reads its thread, as the gateway
   * works it out (`channels.audience`). What the agent finds it says in its thread, so it is
   * shown a place only when all of them may read it, whoever it is answering. Null for a call
   * that is not an agent's, which reads as its person. Unlike a thread's reads (`agentAudience`
   * in the gateway), a solo session's agent is held to it too: places are new to it, and its
   * thread may be read by people its owner's private places are not theirs.
   */
  async #readsFor(caller: Caller): Promise<ThreadAudience | null> {
    if (caller.door !== "agent" || caller.thread === null || caller.role === "system") return null
    const threadId = caller.thread
    const known = this.#audiences.get(threadId)
    if (known !== undefined && this.#host.now() - known.at < AUDIENCE_FRESH_MS) {
      return known.audience
    }
    const found = await this.#host.call(
      { ...SYSTEM_CALLER, workspace: this.#host.workspaceId },
      contract.audience,
      { threadId },
    )
    // A thread nobody can be said to read reads nothing here.
    const audience = found ?? { workspaceId: "", only: [], place: null }
    this.#audiences.set(threadId, { at: this.#host.now(), audience })
    return audience
  }

  /** Whether everyone an agent reads for may read a place. */
  async #allows(audience: ThreadAudience, row: ChannelRow): Promise<boolean> {
    if (audience.workspaceId !== this.#host.workspaceId) return false
    if (row.private === 0) return true
    if (audience.only === null) return false
    const members = new Set(await this.#memberIds(row.id))
    return audience.only.every((userId) => members.has(userId))
  }

  async create(
    caller: Caller,
    input: { name: string; description?: string; private?: boolean; members?: string[] },
  ): Promise<Channel> {
    const maker = personOf(caller)
    const name = channelName(input.name)
    await this.#nameFree(name)
    const others = [...new Set(input.members ?? [])].filter((id) => id !== maker)
    for (const id of others) await this.#inTeam(id)
    const now = this.#host.now()
    const id = randomId("ch")
    await this.#host.sql.transaction(async (tx) => {
      await tx.run(
        `INSERT INTO docode_channels (id, kind, name, description, private, dm_key, created_by,
           created_at, seq, changed_seq) VALUES (?, 'channel', ?, ?, ?, NULL, ?, ?, 1, 1)`,
        id,
        name,
        input.description?.trim() ?? "",
        input.private === true ? 1 : 0,
        maker,
        now,
      )
      for (const userId of [maker, ...others]) await this.#join(tx, id, userId, 1, now)
    })
    return this.#told(id)
  }

  async update(
    caller: Caller,
    input: { channelId: string; name?: string; description?: string },
  ): Promise<Channel> {
    const { row, member } = await this.#reach(caller, input.channelId)
    if (row.kind === "direct") fail("invalid", "A direct message has no name to change")
    if (member === undefined && !elevated(caller)) {
      throw new OpError("forbidden", "Only the channel's members and an admin may change it")
    }
    const name = input.name === undefined ? row.name : channelName(input.name)
    if (name !== row.name) await this.#nameFree(name)
    const description = input.description?.trim() ?? row.description
    if (name === row.name && description === row.description) return this.#channel(row)
    await this.#host.sql.transaction(async (tx) => {
      await this.#bump(tx, row.id, true)
      await tx.run(
        "UPDATE docode_channels SET name = ?, description = ? WHERE id = ?",
        name,
        description,
        row.id,
      )
    })
    return this.#told(row.id)
  }

  /** Join a public channel, or put someone of the team in one. */
  async addMember(caller: Caller, channelId: string, userId: string): Promise<Channel> {
    const { row } = await this.#reach(caller, channelId)
    if (row.kind === "direct") fail("invalid", "Nobody else can be put in a direct message")
    await this.#inTeam(userId)
    const already = await this.#member(row.id, userId)
    if (already !== undefined) return this.#channel(row)
    await this.#host.sql.transaction(async (tx) => {
      const seq = await this.#bump(tx, row.id, true)
      await this.#join(tx, row.id, userId, seq, this.#host.now())
    })
    return this.#told(row.id)
  }

  /** Leave a channel, or take someone out of one: the channel's maker's, and an admin's. */
  async removeMember(caller: Caller, channelId: string, userId: string): Promise<Channel> {
    const { row } = await this.#reach(caller, channelId)
    if (row.kind === "direct") fail("invalid", "A direct message cannot be left")
    if (userId !== caller.user && row.created_by !== caller.user && !elevated(caller)) {
      throw new OpError("forbidden", "Only the channel's maker and an admin may take someone out")
    }
    if ((await this.#member(row.id, userId)) === undefined) return this.#channel(row)
    await this.#host.sql.transaction(async (tx) => {
      await this.#bump(tx, row.id, true)
      await this.#leave(tx, row.id, userId)
    })
    const channel = await this.#told(row.id)
    if (row.private === 1) this.#host.send({ type: "channel.gone", channelId: row.id }, [userId])
    return channel
  }

  /** The direct message between the caller and someone of the team, made the first time. */
  async direct(caller: Caller, userId: string): Promise<Channel> {
    const me = personOf(caller)
    await this.#inTeam(userId)
    const people = [...new Set([me, userId])].toSorted()
    const key = people.join("\n")
    const found = await this.#host.sql.get<ChannelRow>(
      "SELECT * FROM docode_channels WHERE dm_key = ?",
      key,
    )
    const now = this.#host.now()
    if (found !== undefined) {
      // Someone who left the team and came back is in it again.
      const missing: string[] = []
      for (const one of people)
        if ((await this.#member(found.id, one)) === undefined) missing.push(one)
      if (missing.length === 0) return this.#channel(found)
      await this.#host.sql.transaction(async (tx) => {
        const seq = await this.#bump(tx, found.id, true)
        for (const one of missing) await this.#join(tx, found.id, one, seq, now)
      })
      return this.#told(found.id)
    }
    const id = randomId("dm")
    await this.#host.sql.transaction(async (tx) => {
      await tx.run(
        `INSERT INTO docode_channels (id, kind, name, description, private, dm_key, created_by,
           created_at, seq, changed_seq) VALUES (?, 'direct', '', '', 1, ?, ?, ?, 1, 1)`,
        id,
        key,
        me,
        now,
      )
      for (const one of people) await this.#join(tx, id, one, 1, now)
    })
    return this.#told(id)
  }

  /** Someone is no longer in the team: they are taken out of every place, and its people told. */
  async forget(userId: string): Promise<void> {
    const rows = await this.#host.sql.all<MemberRow>(
      "SELECT * FROM docode_channel_members WHERE user_id = ?",
      userId,
    )
    for (const member of rows) {
      await this.#host.sql.transaction(async (tx) => {
        await this.#bump(tx, member.channel_id, true)
        await this.#leave(tx, member.channel_id, userId)
      })
      await this.#told(member.channel_id)
    }
  }

  // Messages

  async messages(
    caller: Caller,
    input: { channelId: string; before?: number; after?: number; limit?: number },
  ): Promise<ChannelPage> {
    const { row } = await this.#reach(caller, input.channelId)
    const limit = Math.trunc(input.limit ?? PAGE)
    const forward = input.after !== undefined
    // A deleted message is left out unless replies hang under it.
    const rows = await this.#host.sql.all<MessageRow>(
      `SELECT * FROM docode_channel_messages
       WHERE channel_id = ? AND parent_id IS NULL AND ${forward ? "n > ?" : "n < ?"}
         AND (deleted_at IS NULL OR reply_count > 0)
       ORDER BY n ${forward ? "ASC" : "DESC"} LIMIT ?`,
      row.id,
      forward ? input.after! : (input.before ?? Number.MAX_SAFE_INTEGER),
      limit + 1,
    )
    return {
      messages: await this.#messages(rows.slice(0, limit)),
      more: rows.length > limit,
      seq: row.seq,
    }
  }

  async thread(
    caller: Caller,
    input: { channelId: string; messageId: string; after?: number; limit?: number },
  ): Promise<ChannelThread> {
    const { row } = await this.#reach(caller, input.channelId)
    const root = await this.#message(row.id, input.messageId)
    if (root.parent_id !== null) fail("invalid", "That is a reply: its thread is its message's")
    const limit = Math.trunc(input.limit ?? CATCH_UP_PAGE)
    const replies = await this.#host.sql.all<MessageRow>(
      `SELECT * FROM docode_channel_messages WHERE parent_id = ? AND n > ? AND deleted_at IS NULL
       ORDER BY n LIMIT ?`,
      root.id,
      input.after ?? 0,
      limit + 1,
    )
    const [shown, ...rest] = await this.#messages([root, ...replies.slice(0, limit)])
    return { root: shown!, replies: rest, more: replies.length > limit, seq: row.seq }
  }

  async since(
    caller: Caller,
    input: { channelId: string; after: number; limit?: number },
  ): Promise<ChannelCatchUp> {
    const { row } = await this.#reach(caller, input.channelId)
    const limit = Math.trunc(input.limit ?? CATCH_UP_PAGE)
    const rows = await this.#host.sql.all<MessageRow>(
      "SELECT * FROM docode_channel_messages WHERE channel_id = ? AND seq > ? ORDER BY seq LIMIT ?",
      row.id,
      input.after,
      limit + 1,
    )
    const more = rows.length > limit
    const shown = rows.slice(0, limit)
    return {
      channel: row.changed_seq > input.after ? await this.#channel(row) : null,
      messages: await this.#messages(shown),
      seq: more ? shown.at(-1)!.seq : row.seq,
      more,
    }
  }

  async mentions(
    caller: Caller,
    input: { before?: number; limit?: number },
  ): Promise<{ mentions: ChannelMention[]; more: boolean }> {
    const me = personOf(caller)
    const limit = Math.trunc(input.limit ?? PAGE)
    const rows = await this.#host.sql.all<MessageRow & { unread: number }>(
      `SELECT m.*, (mb.user_id IS NOT NULL AND mm.n > CASE WHEN mm.parent_id IS NULL
           THEN mb.read_seq ELSE COALESCE(r.seq, mb.joined_seq) END) AS unread
       FROM docode_channel_mentions mm
       JOIN docode_channel_messages m ON m.id = mm.message_id
       JOIN docode_channels c ON c.id = mm.channel_id
       LEFT JOIN docode_channel_members mb ON mb.channel_id = mm.channel_id AND mb.user_id = mm.user_id
       LEFT JOIN docode_channel_reads r ON r.channel_id = mm.channel_id AND r.user_id = mm.user_id
         AND r.root_id = mm.parent_id
       WHERE mm.user_id = ? AND mm.created_at < ? AND (c.private = 0 OR mb.user_id IS NOT NULL)
       ORDER BY mm.created_at DESC, mm.message_id DESC LIMIT ?`,
      me,
      input.before ?? Number.MAX_SAFE_INTEGER,
      limit + 1,
    )
    let shown = rows.slice(0, limit)
    const audience = await this.#readsFor(caller)
    if (audience !== null) {
      const allowed = new Set((await this.#readable(caller)).map((row) => row.id))
      shown = shown.filter((row) => allowed.has(row.channel_id))
    }
    const messages = await this.#messages(shown)
    return {
      mentions: messages.map((message, index) => ({
        message,
        unread: shown[index]!.unread === 1,
      })),
      more: rows.length > limit,
    }
  }

  /**
   * Every message and reply with any of the words in the places the caller may read (or the one
   * asked for), newest first. A plain scan with `LIKE`, case aside for ASCII: there is no index
   * over what was said, and a team's places are small enough to read through.
   */
  async search(
    caller: Caller,
    input: { words: string[]; channelId?: string; limit?: number },
  ): Promise<ChannelFound> {
    const places =
      input.channelId === undefined
        ? await this.#readable(caller)
        : [(await this.#reach(caller, input.channelId)).row]
    const limit = Math.trunc(input.limit ?? PAGE)
    const patterns = input.words.map((word) => `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`)
    const like = patterns.map(() => "text LIKE ? ESCAPE '\\'").join(" OR ")
    const found: MessageRow[] = []
    for (let at = 0; at < places.length; at += SEARCHED_AT_ONCE) {
      const ids = places.slice(at, at + SEARCHED_AT_ONCE).map((row) => row.id)
      found.push(
        ...(await this.#host.sql.all<MessageRow>(
          `SELECT * FROM docode_channel_messages
           WHERE channel_id IN (${ids.map(() => "?").join(", ")}) AND deleted_at IS NULL
             AND (${like})
           ORDER BY created_at DESC LIMIT ?`,
          ...ids,
          ...patterns,
          limit + 1,
        )),
      )
    }
    found.sort((a, b) => b.created_at - a.created_at || b.n - a.n)
    const shown = found.slice(0, limit)
    const byId = new Map(places.map((row) => [row.id, row]))
    const channels: Record<string, Channel> = {}
    for (const one of shown) {
      if (channels[one.channel_id] === undefined) {
        channels[one.channel_id] = await this.#channel(byId.get(one.channel_id)!)
      }
    }
    return {
      messages: await this.#messages(shown),
      channels,
      searched: places.length,
      more: found.length > limit,
    }
  }

  async edit(
    caller: Caller,
    input: { channelId: string; messageId: string; text: string },
  ): Promise<ChannelMessage> {
    const { row } = await this.#reach(caller, input.channelId)
    const message = await this.#own(caller, row.id, input.messageId)
    if (message.text === input.text) return (await this.#messages([message]))[0]!
    const mentions = await this.#mentionsIn(row, input.text, message.author)
    await this.#host.sql.transaction(async (tx) => {
      const seq = await this.#bump(tx, row.id)
      await tx.run(
        `UPDATE docode_channel_messages SET text = ?, mentions = ?, edited_at = ?, seq = ?
         WHERE id = ?`,
        input.text,
        JSON.stringify(mentions),
        this.#host.now(),
        seq,
        message.id,
      )
      await this.#mention(tx, { ...message, mentions: JSON.stringify(mentions) })
    })
    return this.#tell(row, "edited", message.id)
  }

  async delete(
    caller: Caller,
    input: { channelId: string; messageId: string },
  ): Promise<ChannelMessage> {
    const { row } = await this.#reach(caller, input.channelId)
    const message = await this.#own(caller, row.id, input.messageId)
    const now = this.#host.now()
    await this.#host.sql.transaction(async (tx) => {
      const seq = await this.#bump(tx, row.id)
      await tx.run(
        `UPDATE docode_channel_messages SET text = '', mentions = '[]', images = NULL, deleted_at = ?, seq = ?
         WHERE id = ?`,
        now,
        seq,
        message.id,
      )
      await tx.run("DELETE FROM docode_channel_mentions WHERE message_id = ?", message.id)
      await tx.run("DELETE FROM docode_channel_reactions WHERE message_id = ?", message.id)
      if (message.parent_id !== null) await this.#recount(tx, row.id, message.parent_id)
    })
    const told = await this.#tell(row, "deleted", message.id)
    if (message.parent_id !== null) await this.#tell(row, "replied", message.parent_id)
    return told
  }

  async react(
    caller: Caller,
    input: { channelId: string; messageId: string; emoji: string },
    on: boolean,
  ): Promise<ChannelMessage> {
    const { row } = await this.#reach(caller, input.channelId)
    const message = await this.#message(row.id, input.messageId)
    if (message.deleted_at !== null) fail("invalid", "That message was deleted")
    const author = personAuthor(personOf(caller))
    const changed = await this.#host.sql.transaction(async (tx) => {
      if (on) {
        const kinds = await tx.get<{ n: number }>(
          "SELECT COUNT(DISTINCT emoji) AS n FROM docode_channel_reactions WHERE message_id = ? AND emoji != ?",
          message.id,
          input.emoji,
        )
        if ((kinds?.n ?? 0) >= MAX_REACTIONS)
          fail("invalid", "That message has all the reactions it can take")
      }
      const count = on
        ? await tx.runCounted(
            `INSERT INTO docode_channel_reactions (message_id, emoji, author, at) VALUES (?, ?, ?, ?)
             ON CONFLICT DO NOTHING`,
            message.id,
            input.emoji,
            author,
            this.#host.now(),
          )
        : await tx.runCounted(
            "DELETE FROM docode_channel_reactions WHERE message_id = ? AND emoji = ? AND author = ?",
            message.id,
            input.emoji,
            author,
          )
      if (count === 0) return false
      const seq = await this.#bump(tx, row.id)
      await tx.run("UPDATE docode_channel_messages SET seq = ? WHERE id = ?", seq, message.id)
      return true
    })
    if (!changed) return (await this.#messages([message]))[0]!
    return this.#tell(row, "reacted", message.id)
  }

  async markRead(
    caller: Caller,
    input: { channelId: string; seq: number; rootId?: string },
  ): Promise<ChannelCounts> {
    const me = personOf(caller)
    const { row, member } = await this.#reach(caller, input.channelId)
    // A public channel someone has not joined keeps no mark of theirs.
    if (member === undefined) return { read: 0, unread: 0, mentions: 0 }
    const seq = Math.min(Math.trunc(input.seq), row.seq)
    const rootId = input.rootId ?? null
    if (rootId === null) {
      if (seq <= member.read_seq) return this.#counts(member)
      await this.#host.sql.run(
        "UPDATE docode_channel_members SET read_seq = ? WHERE channel_id = ? AND user_id = ?",
        seq,
        row.id,
        me,
      )
    } else {
      const root = await this.#message(row.id, rootId)
      if (root.parent_id !== null) fail("invalid", "A thread is marked by its first message")
      await this.#host.sql.run(
        `INSERT INTO docode_channel_reads (channel_id, user_id, root_id, seq) VALUES (?, ?, ?, ?)
         ON CONFLICT (channel_id, user_id, root_id) DO UPDATE SET seq = MAX(seq, excluded.seq)`,
        row.id,
        me,
        rootId,
        seq,
      )
    }
    const counts = await this.#counts((await this.#member(row.id, me))!)
    this.#host.send({ type: "channel.read", channelId: row.id, rootId, seq, counts }, [me])
    return counts
  }

  async attachSession(
    caller: Caller,
    input: { channelId: string; messageId: string; threadId: string },
  ): Promise<ChannelMessage> {
    const { row } = await this.#reach(caller, input.channelId)
    return this.#attach(row, input.messageId, input.threadId, "idle")
  }

  /** Set a session on a message of the place, once. */
  async #attach(
    row: ChannelRow,
    messageId: string,
    threadId: string,
    status: SessionStatus,
  ): Promise<ChannelMessage> {
    const message = await this.#message(row.id, messageId)
    if (message.parent_id !== null)
      fail("invalid", "A session is on a message in the place, not a reply")
    if (message.deleted_at !== null) fail("invalid", "That message was deleted")
    if (message.session_id === threadId) return (await this.#messages([message]))[0]!
    if (message.session_id !== null) fail("conflict", "That message's thread has a session already")
    await this.#host.sql.transaction(async (tx) => {
      const seq = await this.#bump(tx, row.id)
      await tx.run(
        `UPDATE docode_channel_messages SET session_id = ?, session_status = ?, seq = ?
         WHERE id = ?`,
        threadId,
        status,
        seq,
        message.id,
      )
    })
    return this.#tell(row, "session", message.id)
  }

  /** Have only replies that mention `@Agent` reach a thread's session, or every reply. */
  async setQuiet(
    caller: Caller,
    input: { channelId: string; messageId: string; quiet: boolean },
  ): Promise<ChannelMessage> {
    const { row } = await this.#reach(caller, input.channelId)
    const message = await this.#message(row.id, input.messageId)
    if (message.session_id === null) fail("invalid", "That message's thread has no session")
    if ((message.quiet === 1) === input.quiet) return (await this.#messages([message]))[0]!
    await this.#host.sql.transaction(async (tx) => {
      const seq = await this.#bump(tx, row.id)
      await tx.run(
        "UPDATE docode_channel_messages SET quiet = ?, seq = ? WHERE id = ?",
        input.quiet ? 1 : 0,
        seq,
        message.id,
      )
    })
    return this.#tell(row, "session", message.id)
  }

  /**
   * A session told its workspace what a list now shows of it (the `thread` the gateway sends
   * here for every change of a thread's row). The message it is on says how it stands, and its
   * place's people are told when that changed.
   */
  async sessionChanged(thread: ThreadSummaryLike): Promise<void> {
    const channel = thread.channel
    if (channel === undefined) return
    const message = await this.#host.sql.get<MessageRow>(
      "SELECT * FROM docode_channel_messages WHERE id = ? AND session_id = ?",
      channel.messageId,
      thread.id,
    )
    if (message === undefined) return
    const status = sessionStatusOf(thread)
    if (message.session_status === status) return
    const row = await this.#row(message.channel_id)
    if (row === undefined) return
    await this.#host.sql.transaction(async (tx) => {
      const seq = await this.#bump(tx, row.id)
      await tx.run(
        "UPDATE docode_channel_messages SET session_status = ?, seq = ? WHERE id = ?",
        status,
        seq,
        message.id,
      )
    })
    await this.#tell(row, "session", message.id)
  }

  // Sessions

  /**
   * What a person's new message or reply does to the agent: a reply in a thread that has a
   * session is sent to it as theirs (unless the thread is quiet and it does not mention
   * `@Agent`), and a mention of `@Agent` in a thread that has none starts one. Never fails the
   * post, which is written by now: what goes wrong is reported, and a later mention tries again.
   */
  async #handOn(
    caller: Caller,
    place: ChannelRow,
    posted: ChannelMessage,
    choice: { model?: string; thinking?: ThinkingLevel },
  ): Promise<void> {
    try {
      const rootId = posted.parentId ?? posted.id
      // A reply that comes while its thread's session is being started waits for it.
      await this.#starting.get(rootId)?.catch(() => undefined)
      const root = await this.#message(place.id, rootId)
      const asked = mentionsAgent(posted.text)
      const userId = personOf(caller)
      // Posted again after its start failed ("Try again"): the start is made again, from where
      // it stopped. A thread may have been made and set on the message before what failed.
      const retried = posted.startError !== undefined
      if (root.session_id !== null && !retried) {
        const threadId = root.session_id
        if (root.quiet === 1 && !asked) {
          // Not for the agent, but they wrote in its thread: it is in their inbox.
          await this.#host.call(caller, threads.wrote, { threadId, userId, at: this.#host.now() })
          return
        }
        // Its payer may keep the sessions they pay for to themselves: a reply by anyone else is
        // posted and not sent, and the thread says so once, under the first.
        const { sends } = await this.#host.call(caller, contract.steers, {
          workspaceId: this.#host.workspaceId,
          channelId: place.id,
          threadId,
          userId,
        })
        if (!sends) {
          await this.#host.call(caller, threads.wrote, { threadId, userId, at: this.#host.now() })
          if (root.held_back === null) await this.#heldBack(place, root.id, posted.id)
          return
        }
        const images = posted.images ?? []
        await this.#host.call({ ...caller, thread: threadId }, threads.send, {
          threadId,
          text: sentText(posted.text, images),
          ...(images.length === 0 ? {} : { images }),
          requestId: `channel:${await digestOf(posted.id)}`,
          messageId: posted.id,
        })
        return
      }
      if (!asked && !retried) return
      const starting = this.#start(caller, place, root, posted, choice)
      this.#starting.set(rootId, starting)
      try {
        await starting
        if (posted.startError !== undefined) await this.#startFailed(place, posted.id, null)
      } catch (error) {
        // Said on the message that asked, so that its writer is told and can try again.
        await this.#startFailed(place, posted.id, startErrorOf(error))
        // A session made before what failed says how it really stands, not "working".
        await this.#statusNow(place, rootId).catch((also: unknown) => this.#host.report(also))
        throw error
      } finally {
        if (this.#starting.get(rootId) === starting) this.#starting.delete(rootId)
      }
    } catch (error) {
      this.#host.report(error)
    }
  }

  /** The session on a thread's message, if it has one, says on it how it stands now. */
  async #statusNow(place: ChannelRow, rootId: string): Promise<void> {
    const root = await this.#message(place.id, rootId)
    if (root.session_id === null) return
    const thread = await this.#host.call(
      { ...SYSTEM_CALLER, workspace: this.#host.workspaceId },
      threads.get,
      { threadId: root.session_id },
    )
    await this.sessionChanged(thread)
  }

  /** Say on a message why the session it asked for could not start, or that it has now. */
  async #startFailed(place: ChannelRow, messageId: string, reason: string | null): Promise<void> {
    await this.#host.sql.transaction(async (tx) => {
      const seq = await this.#bump(tx, place.id)
      await tx.run(
        "UPDATE docode_channel_messages SET start_error = ?, seq = ? WHERE id = ?",
        reason,
        seq,
        messageId,
      )
    })
    await this.#tell(place, "session", messageId)
  }

  /** Say on a thread's message which reply was the first its session's payer kept from it. */
  async #heldBack(place: ChannelRow, rootId: string, replyId: string): Promise<void> {
    await this.#host.sql.transaction(async (tx) => {
      const seq = await this.#bump(tx, place.id)
      await tx.run(
        "UPDATE docode_channel_messages SET held_back = ?, seq = ? WHERE id = ? AND held_back IS NULL",
        replyId,
        seq,
        rootId,
      )
    })
    await this.#tell(place, "session", rootId)
  }

  /**
   * The row that says who took a session over (`threads.takeOver`): theirs, in the session's
   * thread, sent to nobody and counted as no reply. The gateway asks, having made them its payer.
   */
  async tookOver(
    caller: Caller,
    input: { channelId: string; threadId: string; userId: string },
  ): Promise<void> {
    const reached = await this.#reach(caller, input.channelId)
    const root = await this.#host.sql.get<MessageRow>(
      "SELECT * FROM docode_channel_messages WHERE channel_id = ? AND session_id = ?",
      input.channelId,
      input.threadId,
    )
    if (root === undefined) fail("not_found", "That session is on no message here")
    await this.#write(reached, personAuthor(input.userId), {
      text: "took this over",
      parentId: root!.id,
      kind: "takeover",
    })
  }

  /** Start the session a mention asked for, put it on the thread's message, and tell it. */
  async #start(
    caller: Caller,
    place: ChannelRow,
    root: MessageRow,
    posted: ChannelMessage,
    choice: { model?: string; thinking?: ThinkingLevel },
  ): Promise<void> {
    const replies = await this.#host.sql.all<MessageRow>(
      `SELECT * FROM docode_channel_messages
       WHERE parent_id = ? AND n <= ? AND deleted_at IS NULL ORDER BY n`,
      root.id,
      posted.n,
    )
    const recent = await this.#host.sql.all<MessageRow>(
      `SELECT * FROM docode_channel_messages
       WHERE channel_id = ? AND parent_id IS NULL AND n < ? AND deleted_at IS NULL
       ORDER BY n DESC LIMIT ?`,
      place.id,
      root.n,
      RECENT_MESSAGES,
    )
    const people = new Map((await this.#host.people()).map((one) => [one.id, one.name]))
    const nameOf = (author: string) => {
      const { kind, id } = authorOf(author as AuthorId)
      return kind === "agent" ? "Agent" : (people.get(id) ?? "Someone")
    }
    const members = await this.#memberIds(place.id)
    const thread = [root, ...replies]
    const writers = [
      ...new Set(
        thread.flatMap((one) => {
          const { kind, id } = authorOf(one.author as AuthorId)
          return kind === "person" ? [id] : []
        }),
      ),
    ]
    // A start tried again after the thread was set on the message tells that thread.
    const { threadId } =
      root.session_id !== null
        ? { threadId: root.session_id }
        : await this.#host.call(caller, contract.startSession, {
            workspaceId: this.#host.workspaceId,
            channelId: place.id,
            messageId: root.id,
            requestId: `session:${await digestOf(`${place.id}\n${root.id}`)}`,
            kind: place.kind === "direct" ? "direct" : "channel",
            name: place.name,
            private: place.private === 1,
            members: place.private === 1 ? members : [],
            writers,
            ...(choice.model === undefined ? {} : { model: choice.model }),
            ...(choice.thinking === undefined ? {} : { thinking: choice.thinking }),
          })
    // On the message before it is told anything, so that what it answers has a thread to go in.
    if (root.session_id === null) await this.#attach(place, root.id, threadId, "working")
    const where =
      place.kind === "direct"
        ? `a direct message between ${members.map((id) => people.get(id) ?? "Someone").join(" and ")}`
        : `#${place.name}, a${place.private === 1 ? " private" : ""} channel of this team`
    const text = firstInput({
      place: where,
      recent: recent.toReversed().map((one) => ({ who: nameOf(one.author), text: one.text })),
      thread: thread.map((one) => ({ who: nameOf(one.author), text: saidWith(one) })),
      mentioner: people.get(personOf(caller)) ?? "Someone",
    })
    const images = picturesForStart(thread)
    await this.#host.call({ ...caller, thread: threadId }, threads.send, {
      threadId,
      text,
      ...(images.length === 0 ? {} : { images }),
      requestId: `channel:${await digestOf(posted.id)}`,
      messageId: posted.id,
    })
  }

  // What the operations share

  /** Write a message or a reply as an author, once by its id. `fresh`: not written before. */
  async #write(
    reached: Reached,
    author: AuthorId,
    input: {
      text: string
      parentId?: string
      id?: string
      kind?: "takeover"
      images?: readonly MessageImage[]
    },
  ): Promise<{ message: ChannelMessage; fresh: boolean }> {
    const { row } = reached
    const id = input.id ?? randomId("msg")
    const known = await this.#host.sql.get<MessageRow>(
      "SELECT * FROM docode_channel_messages WHERE id = ?",
      id,
    )
    if (known !== undefined) {
      // Sent twice (a page that tried again): the message it was.
      if (known.channel_id === row.id && known.author === author)
        return { message: (await this.#messages([known]))[0]!, fresh: false }
      fail("conflict", "There is a message with that id already")
    }
    const parentId = input.parentId ?? null
    if (parentId !== null) {
      const root = await this.#message(row.id, parentId)
      if (root.parent_id !== null)
        fail("invalid", "Replies go under a message in the place, not under a reply")
      if (root.deleted_at !== null) fail("invalid", "That message was deleted")
    }
    // A row is no one's words: it mentions nobody.
    const mentions = input.kind === undefined ? await this.#mentionsIn(row, input.text, author) : []
    const pictures = picturesOf(input.images)
    const images = pictures.length === 0 ? null : JSON.stringify(pictures)
    const now = this.#host.now()
    await this.#host.sql.transaction(async (tx) => {
      const n = await this.#bump(tx, row.id)
      const message: MessageRow = {
        id,
        channel_id: row.id,
        parent_id: parentId,
        author,
        text: input.text,
        mentions: JSON.stringify(mentions),
        n,
        seq: n,
        created_at: now,
        edited_at: null,
        deleted_at: null,
        reply_count: 0,
        last_reply_at: null,
        repliers: "[]",
        session_id: null,
        session_status: null,
        quiet: 0,
        start_error: null,
        kind: input.kind ?? null,
        held_back: null,
        images,
      }
      await tx.run(
        `INSERT INTO docode_channel_messages (id, channel_id, parent_id, author, text, mentions, n,
           seq, created_at, edited_at, deleted_at, reply_count, last_reply_at, repliers, session_id,
           kind, images)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, NULL, '[]', NULL, ?, ?)`,
        id,
        row.id,
        parentId,
        author,
        input.text,
        message.mentions,
        n,
        n,
        now,
        message.kind,
        images,
      )
      await this.#mention(tx, message)
      if (parentId !== null) await this.#recount(tx, row.id, parentId)
    })
    const posted = await this.#tell(row, "posted", id)
    if (parentId !== null) await this.#tell(row, "replied", parentId)
    return { message: posted, fresh: true }
  }

  /**
   * Count a thread's replies again after one came or went: how many, the latest's time, who
   * wrote them. The message under which they are takes a new number.
   */
  async #recount(tx: SqliteExecutor, channelId: string, rootId: string): Promise<number> {
    const replies = await tx.all<{ author: string; created_at: number }>(
      `SELECT author, created_at FROM docode_channel_messages
       WHERE parent_id = ? AND deleted_at IS NULL AND kind IS NULL ORDER BY n`,
      rootId,
    )
    const repliers: string[] = []
    for (const reply of replies) {
      const at = repliers.indexOf(reply.author)
      if (at !== -1) repliers.splice(at, 1)
      repliers.push(reply.author)
    }
    const seq = await this.#bump(tx, channelId)
    await tx.run(
      `UPDATE docode_channel_messages SET reply_count = ?, last_reply_at = ?, repliers = ?, seq = ?
       WHERE id = ?`,
      replies.length,
      replies.at(-1)?.created_at ?? null,
      JSON.stringify(repliers),
      seq,
      rootId,
    )
    return seq
  }

  /** Keep who a message mentions, for their counts and their list. */
  async #mention(tx: SqliteExecutor, message: MessageRow): Promise<void> {
    await tx.run("DELETE FROM docode_channel_mentions WHERE message_id = ?", message.id)
    for (const userId of json<string[]>(message.mentions)) {
      await tx.run(
        `INSERT INTO docode_channel_mentions (message_id, user_id, channel_id, parent_id, n,
           created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        message.id,
        userId,
        message.channel_id,
        message.parent_id,
        message.n,
        message.created_at,
      )
    }
  }

  /**
   * Whom a text mentions, of those who may read where it is written: anyone in the team in a
   * public channel, the members of a private place. Never its own author.
   */
  async #mentionsIn(row: ChannelRow, text: string, author: string): Promise<string[]> {
    // The agent mentions nobody: its replies often repeat what people said, names and all.
    if (!text.includes("@") || authorOf(author as AuthorId).kind === "agent") return []
    const found = findMentions(text, await this.#host.people()).filter(
      (userId) => personAuthor(userId) !== author,
    )
    if (row.private === 0) return found
    const members = new Set(await this.#memberIds(row.id))
    return found.filter((userId) => members.has(userId))
  }

  /** Give the place its next number. `own`: the change is to the place itself. */
  async #bump(tx: SqliteExecutor, channelId: string, own = false): Promise<number> {
    const next = await tx.get<{ seq: number }>(
      `UPDATE docode_channels SET seq = seq + 1${own ? ", changed_seq = seq + 1" : ""}
       WHERE id = ? RETURNING seq`,
      channelId,
    )
    if (next === undefined) fail("not_found", "There is no such channel")
    return next!.seq
  }

  async #join(
    tx: SqliteExecutor,
    channelId: string,
    userId: string,
    seq: number,
    now: number,
  ): Promise<void> {
    // What was said before someone joined is not theirs to catch up on.
    await tx.run(
      `INSERT INTO docode_channel_members (channel_id, user_id, joined_at, joined_seq, read_seq)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT (channel_id, user_id) DO NOTHING`,
      channelId,
      userId,
      now,
      seq,
      seq,
    )
  }

  async #leave(tx: SqliteExecutor, channelId: string, userId: string): Promise<void> {
    await tx.run(
      "DELETE FROM docode_channel_members WHERE channel_id = ? AND user_id = ?",
      channelId,
      userId,
    )
    await tx.run(
      "DELETE FROM docode_channel_reads WHERE channel_id = ? AND user_id = ?",
      channelId,
      userId,
    )
  }

  /**
   * The place, if the caller may read and write in it: a public channel is everyone's in the
   * team (the gateway let only them in), anything else its members'. A place they may not see
   * is one that is not there.
   */
  async #reach(caller: Caller, channelId: string): Promise<Reached> {
    const row = await this.#row(channelId)
    if (row === undefined) fail("not_found", "There is no such channel")
    const member = caller.user === null ? undefined : await this.#member(channelId, caller.user)
    if (row!.private === 1 && member === undefined && caller.role !== "system") {
      fail("not_found", "There is no such channel")
    }
    // A thread's agent reads only what everyone who reads its thread may, and is told so.
    const audience = await this.#readsFor(caller)
    if (audience !== null && !(await this.#allows(audience, row!))) {
      throw new OpError("forbidden", notForAudience("place", audience))
    }
    return { row: row!, member }
  }

  async #inTeam(userId: string): Promise<void> {
    const has = (people: readonly Mentionable[]) => people.some((person) => person.id === userId)
    // Asked again before refusing: someone may have joined since the team was last read.
    if (has(await this.#host.people()) || has(await this.#host.people(true))) return
    fail("not_found", "There is nobody of that id in this team")
  }

  async #nameFree(name: string): Promise<void> {
    const taken = await this.#host.sql.get<{ id: string }>(
      "SELECT id FROM docode_channels WHERE kind = 'channel' AND name = ?",
      name,
    )
    if (taken !== undefined) fail("conflict", `There is a channel called #${name} already`)
  }

  #row(channelId: string) {
    return this.#host.sql.get<ChannelRow>("SELECT * FROM docode_channels WHERE id = ?", channelId)
  }

  #member(channelId: string, userId: string) {
    return this.#host.sql.get<MemberRow>(
      "SELECT * FROM docode_channel_members WHERE channel_id = ? AND user_id = ?",
      channelId,
      userId,
    )
  }

  async #memberIds(channelId: string): Promise<string[]> {
    const rows = await this.#host.sql.all<{ user_id: string }>(
      "SELECT user_id FROM docode_channel_members WHERE channel_id = ? ORDER BY joined_at, rowid",
      channelId,
    )
    return rows.map((row) => row.user_id)
  }

  async #message(channelId: string, messageId: string): Promise<MessageRow> {
    const row = await this.#host.sql.get<MessageRow>(
      "SELECT * FROM docode_channel_messages WHERE id = ? AND channel_id = ?",
      messageId,
      channelId,
    )
    if (row === undefined) fail("not_found", "There is no such message")
    return row!
  }

  /** A message of the caller's own, to change. */
  async #own(caller: Caller, channelId: string, messageId: string): Promise<MessageRow> {
    const message = await this.#message(channelId, messageId)
    if (message.author !== personAuthor(personOf(caller))) {
      throw new OpError("forbidden", "Only its author may change a message")
    }
    if (message.deleted_at !== null) fail("invalid", "That message was deleted")
    return message
  }

  async #counts(member: MemberRow): Promise<ChannelCounts> {
    const unread = await this.#host.sql.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM docode_channel_messages
       WHERE channel_id = ? AND parent_id IS NULL AND n > ? AND deleted_at IS NULL AND author != ?`,
      member.channel_id,
      member.read_seq,
      personAuthor(member.user_id),
    )
    const mentions = await this.#host.sql.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM docode_channel_mentions mm
       LEFT JOIN docode_channel_reads r ON r.channel_id = mm.channel_id AND r.user_id = mm.user_id
         AND r.root_id = mm.parent_id
       WHERE mm.user_id = ? AND mm.channel_id = ?
         AND mm.n > CASE WHEN mm.parent_id IS NULL THEN ? ELSE COALESCE(r.seq, ?) END`,
      member.user_id,
      member.channel_id,
      member.read_seq,
      member.joined_seq,
    )
    return { read: member.read_seq, unread: unread?.n ?? 0, mentions: mentions?.n ?? 0 }
  }

  async #channel(row: ChannelRow): Promise<Channel> {
    return {
      id: row.id,
      workspaceId: this.#host.workspaceId,
      kind: row.kind as Channel["kind"],
      name: row.name,
      description: row.description,
      private: row.private === 1,
      createdBy: row.created_by,
      createdAt: row.created_at,
      members: await this.#memberIds(row.id),
      seq: row.seq,
    }
  }

  /** Messages as they are sent, with their reactions. */
  async #messages(rows: readonly MessageRow[]): Promise<ChannelMessage[]> {
    const reactions = new Map<string, ChannelReaction[]>()
    for (let at = 0; at < rows.length; at += BOUND) {
      const ids = rows.slice(at, at + BOUND).map((row) => row.id)
      const found = await this.#host.sql.all<{ message_id: string; emoji: string; author: string }>(
        `SELECT message_id, emoji, author FROM docode_channel_reactions
         WHERE message_id IN (${ids.map(() => "?").join(", ")}) ORDER BY at, rowid`,
        ...ids,
      )
      for (const one of found) {
        const list = reactions.get(one.message_id) ?? []
        let reaction = list.find((each) => each.emoji === one.emoji)
        if (reaction === undefined) {
          reaction = { emoji: one.emoji, by: [] }
          list.push(reaction)
        }
        reaction.by.push(one.author as AuthorId)
        reactions.set(one.message_id, list)
      }
    }
    return rows.map((row) => ({
      id: row.id,
      channelId: row.channel_id,
      parentId: row.parent_id,
      author: row.author as AuthorId,
      text: row.text,
      mentions: json<string[]>(row.mentions),
      n: row.n,
      seq: row.seq,
      createdAt: row.created_at,
      editedAt: row.edited_at,
      deletedAt: row.deleted_at,
      reactions: reactions.get(row.id) ?? [],
      replyCount: row.reply_count,
      lastReplyAt: row.last_reply_at,
      repliers: json<AuthorId[]>(row.repliers),
      session:
        row.session_id === null
          ? null
          : {
              id: row.session_id,
              status: (row.session_status ?? "idle") as SessionStatus,
              quiet: row.quiet === 1,
              ...(row.held_back == null ? {} : { heldBack: row.held_back }),
            },
      ...(row.start_error === null || row.start_error === undefined
        ? {}
        : { startError: row.start_error }),
      ...(row.kind === "takeover" ? { kind: "takeover" as const } : {}),
      ...(row.images == null || row.deleted_at !== null ? {} : { images: imagesOf(row) }),
    }))
  }

  /** Who hears of a place: everyone here for a public channel, else its members. */
  async #audience(row: ChannelRow): Promise<readonly string[] | undefined> {
    return row.private === 1 ? this.#memberIds(row.id) : undefined
  }

  /** Tell the place's people that it changed, and answer with it. */
  async #told(channelId: string): Promise<Channel> {
    const row = await this.#row(channelId)
    if (row === undefined) fail("not_found", "There is no such channel")
    const channel = await this.#channel(row!)
    this.#host.send({ type: "channel", channel }, await this.#audience(row!))
    await this.#placeChanged(row!, channel)
    return channel
  }

  /**
   * A place that has sessions changed (its name, its people): the gateway is told, which lists
   * its sessions under its name and lets only its members reach those of a private place.
   */
  async #placeChanged(row: ChannelRow, channel: Channel): Promise<void> {
    const any = await this.#host.sql.get<{ id: string }>(
      "SELECT id FROM docode_channel_messages WHERE channel_id = ? AND session_id IS NOT NULL LIMIT 1",
      row.id,
    )
    if (any === undefined) return
    await this.#host
      .call({ ...SYSTEM_CALLER, workspace: this.#host.workspaceId }, contract.placeChanged, {
        workspaceId: this.#host.workspaceId,
        channelId: row.id,
        kind: channel.kind,
        name: channel.name,
        private: channel.private,
        members: channel.members,
      })
      .catch((error: unknown) => this.#host.report(error))
  }

  /** Tell the place's people that a message changed, and answer with it. */
  async #tell(row: ChannelRow, change: ChannelChange, messageId: string): Promise<ChannelMessage> {
    const message = (await this.#messages([await this.#message(row.id, messageId)]))[0]!
    this.#host.send({ type: "channel.message", change, message }, await this.#audience(row))
    return message
  }
}
