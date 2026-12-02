// A team's places to talk: channels and direct messages, their messages, replies, reactions and
// read marks, as the workspace's actor keeps them (`packages/server/src/workspace/channels.ts`)
// and its socket tells them. See docs/proposals/channels.md, "How it is stored".
import type { MessageImage } from "./agent.ts"

/**
 * Who wrote a message. One kind of id for people and for the agent, so that a message never
 * cares which wrote it: `person:<userId>`, or `agent:<threadId>` for the agent writing from its
 * session (a `docode_threads` row).
 */
export type AuthorId = `person:${string}` | `agent:${string}`

export const personAuthor = (userId: string): AuthorId => `person:${userId}`
export const agentAuthor = (threadId: string): AuthorId => `agent:${threadId}`

/** What an author id names. */
export function authorOf(author: AuthorId): { kind: "person" | "agent"; id: string } {
  const at = author.indexOf(":")
  return { kind: author.slice(0, at) as "person" | "agent", id: author.slice(at + 1) }
}

/** A channel, with a name, or a direct message between two people of a team. */
export type ChannelKind = "channel" | "direct"

/** A place, as everyone who may see it is told of it. */
export type Channel = {
  id: string
  workspaceId: string
  kind: ChannelKind
  /** A channel's name: lower case, no spaces. Empty for a direct message. */
  name: string
  description: string
  /** Only its members see it. A direct message is always private. */
  private: boolean
  createdBy: string
  createdAt: number
  /**
   * Its members' user ids. For a public channel, the people who joined it: anyone in the team
   * may read and write in it all the same. For a private channel or a direct message, the only
   * people who may.
   */
  members: string[]
  /** The number given to the latest thing that happened in it. Each place counts from 1. */
  seq: number
}

/** How far one person has read a place, and what waits for them there. */
export type ChannelCounts = {
  /** The `seq` they have read the place up to. */
  read: number
  /** Messages in the place itself (not replies) after `read`, from others, not deleted. */
  unread: number
  /** Messages and replies that mention them and that they have not read. */
  mentions: number
}

export type ChannelReaction = { emoji: string; by: AuthorId[] }

export type ChannelMessage = {
  id: string
  channelId: string
  /** The message in the place this is a reply to; null for a message in the place itself. */
  parentId: string | null
  author: AuthorId
  /** Empty once deleted. */
  text: string
  /** The people it mentions (`@name`), by user id. */
  mentions: string[]
  /** The place's number when it was posted: its order, which never changes. */
  n: number
  /** The place's number of its latest change: posted, edited, deleted, reacted to, replied to. */
  seq: number
  createdAt: number
  editedAt: number | null
  /** A deleted message stays as a mark, so that its replies keep their place. */
  deletedAt: number | null
  reactions: ChannelReaction[]
  /** Replies under it, for a message in the place: how many, the latest's time, who wrote them. */
  replyCount: number
  lastReplyAt: number | null
  /** Who replied, the latest last, each once. */
  repliers: AuthorId[]
  /**
   * The agent's session on this message's thread, for a message in the place: null until a
   * mention of `@Agent` in it or in a reply starts one. Set once, never taken off.
   */
  session: ChannelSession | null
  /**
   * Why the session this message asked for (it mentions `@Agent`) could not start: the error
   * the start ended in. Absent once one started, and on every other message. Posting the message
   * again, under its own id, tries once more.
   */
  startError?: string
  /**
   * What the message is, where it is not something a person or the agent said: `takeover`, a
   * row by the person who became its session's payer ("Ben carried this on with their own
   * sign-in"), not sent to the session and counted as no reply.
   */
  kind?: "takeover"
  /**
   * The pictures that came with it, as a thread's message carries them (`MessageImage`): base64,
   * scaled down by the page. Absent when it has none. A reply's go to its thread's session with
   * it, and a mention that starts one shows the session the pictures of the message that asked.
   */
  images?: MessageImage[]
}

/**
 * How a thread's session stands, as the message it is on says it, so that a page can draw the
 * reply line ("Agent is working") without opening the session. `working`: a run is going.
 * `waiting`: it waits on a person (an approval, a question). `failed`: its last run ended in an
 * error. `paused`: at rest, waiting for someone to pay for it (its payer's sign-in is gone or
 * spent, or whoever mentioned the agent has none), until someone carries it on with theirs.
 * `idle`: at rest. `settled`: its owner settled it, or it settled by itself.
 */
export type SessionStatus = "working" | "waiting" | "failed" | "paused" | "idle" | "settled"

/** The agent's session on a message's thread. */
export type ChannelSession = {
  /** The session's id: a `docode_threads` id, which the page follows as any thread. */
  id: string
  status: SessionStatus
  /** Only replies that mention `@Agent` reach the session (`channels.setQuiet`). */
  quiet: boolean
  /**
   * The first reply by someone else that was not sent to the session, because its payer keeps
   * the sessions they pay for to themselves (`CurrentUser.othersSteer`): the thread says so once,
   * under it. Absent while every reply reaches it.
   */
  heldBack?: string
}

/**
 * What happened to a message, as an event says it. `session`: a session was set on it, its
 * status changed, or it was made quiet or not.
 */
export type ChannelChange = "posted" | "edited" | "deleted" | "reacted" | "replied" | "session"

/** What the workspace's socket says of places. Each is a `WorkspaceEvent`. */
export type ChannelEvent =
  /** A place was made or changed (named, described, its members). Its `seq` moved. */
  | { type: "channel"; channel: Channel }
  /**
   * The person may no longer see the place: they left a private one or were taken out of it.
   * What they have open of it ends.
   */
  | { type: "channel.gone"; channelId: string }
  /** A message changed: the whole message as it is now. Its `seq` is the place's new one. */
  | { type: "channel.message"; change: ChannelChange; message: ChannelMessage }
  /**
   * The person's own read mark moved, on another tab or this one: the place's (`rootId` null) or
   * a thread's. Told to their tabs alone.
   */
  | {
      type: "channel.read"
      channelId: string
      rootId: string | null
      seq: number
      counts: ChannelCounts
    }

/** A person a message can mention: someone in the team. */
export type Mentionable = { id: string; name: string; email?: string | null }

/** The handle a person is mentioned by: their name without spaces, else their address's name. */
export function handleOf(person: Mentionable): string {
  const name = person.name.replace(/\s+/gu, "")
  if (name !== "") return name
  const local = person.email?.split("@")[0] ?? ""
  return local !== "" ? local : person.id
}

/** `@Agent` is kept for the agent: no person is mentioned by it. */
export const AGENT_HANDLE = "agent"

const MENTION = /(^|[^\p{L}\p{N}_.@-])@([\p{L}\p{N}_][\p{L}\p{N}_.-]*)/gu

/**
 * A mention's word without the `.` and `-` at its end, which are not its. Walked back by hand:
 * `/[.-]+$/` is tried from every place in a long run of them, which a message of 40,000 dots
 * makes a second's work for every reader.
 */
export function mentionWord(word: string): string {
  let end = word.length
  while (end > 0 && (word[end - 1] === "." || word[end - 1] === "-")) end--
  return word.slice(0, end)
}

/** The word a mention names, as `findMentions` reads it. */
const mentioned = (match: RegExpMatchArray) => mentionWord(match[2]!).toLowerCase()

/**
 * Whether a text mentions the agent: `@Agent` anywhere in it, at its start or within, in any
 * letters' case, read as a person's mention is. It has to begin the text or follow something
 * that is not a letter, a number or one of `_ . @ -` (so an address such as `ops@agent.dev` is
 * not one), and end where the name does: `@Agent,` and `(@agent)` are mentions, `@agents` and
 * `@agent-x` are not. A mention inside a code span counts like any other.
 */
export function mentionsAgent(text: string): boolean {
  if (!text.includes("@")) return false
  for (const match of text.matchAll(MENTION)) if (mentioned(match) === AGENT_HANDLE) return true
  return false
}

/**
 * The people a text mentions, by user id, in the order first mentioned. `@name` matches a
 * person's handle (`handleOf`), their address's name, or their first name where nobody else in
 * the team has it; letters' case does not matter.
 */
export function findMentions(text: string, people: readonly Mentionable[]): string[] {
  const byWord = new Map<string, Set<string>>()
  const add = (word: string, id: string) => {
    if (word === "") return
    const key = word.toLowerCase()
    const ids = byWord.get(key) ?? new Set<string>()
    ids.add(id)
    byWord.set(key, ids)
  }
  for (const person of people) {
    add(handleOf(person), person.id)
    add(person.email?.split("@")[0] ?? "", person.id)
    add(person.name.trim().split(/\s+/u)[0] ?? "", person.id)
  }
  const found: string[] = []
  for (const match of text.matchAll(MENTION)) {
    const word = mentioned(match)
    if (word === AGENT_HANDLE) continue
    const ids = byWord.get(word)
    if (ids === undefined || ids.size !== 1) continue
    const [id] = ids
    if (!found.includes(id!)) found.push(id!)
  }
  return found
}
