import type { Channel, ChannelCounts, ChannelMessage } from "@do-code/protocol"
import { Type } from "typebox"
import { contract, op } from "./contract.ts"

/**
 * A team's places to talk, in the workspace's actor: channels and direct messages, messages and
 * the replies under them, reactions, read marks. Core, like `workspaces` and `threads`: the
 * gateway works out the caller, the actor decides by the place whether they may read or write
 * in it, and every write is in the audit log without what was said. See
 * docs/proposals/channels.md, "How it is stored".
 */

const shaped = <T>() => Type.Unsafe<T>(Type.Any())
const Ok = Type.Object({ ok: Type.Literal(true) })

/** An id the caller chose, as a thread's and a message's are elsewhere. */
const ClientId = Type.String({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9_.:-]+$" })
const Where = { workspaceId: Type.String() }
const Place = { ...Where, channelId: Type.String() }
const Text = Type.String({ minLength: 1, maxLength: 40_000 })
/** A picture with a message, as `threads.send` takes one: its kind and its bytes in base64. */
const Image = Type.Object({ mimeType: Type.String({ maxLength: 100 }), data: Type.String() })
const Name = Type.String({ minLength: 1, maxLength: 80 })
const Description = Type.String({ maxLength: 250 })
const Emoji = Type.String({ minLength: 1, maxLength: 64 })
const Limit = Type.Optional(Type.Number({ minimum: 1, maximum: 200 }))
/** A position in a place: one of its numbers (`seq`, `n`). */
const Seq = Type.Number({ minimum: 0 })
const Thinking = Type.Union([
  Type.Literal("off"),
  Type.Literal("minimal"),
  Type.Literal("low"),
  Type.Literal("medium"),
  Type.Literal("high"),
  Type.Literal("xhigh"),
  Type.Literal("max"),
])

export type ChannelPage = { messages: ChannelMessage[]; more: boolean; seq: number }
export type ChannelThread = {
  root: ChannelMessage
  replies: ChannelMessage[]
  more: boolean
  seq: number
}
export type ChannelCatchUp = {
  /** The place as it is now, when it changed after the point asked from. */
  channel: Channel | null
  /** Every message and reply that changed after the point, oldest change first. */
  messages: ChannelMessage[]
  /** The last number this answer covers: ask again from it while `more`. */
  seq: number
  more: boolean
}
export type ChannelMention = { message: ChannelMessage; unread: boolean }
/** Messages that have one of the words asked for (`channels.search`), and their places. */
export type ChannelFound = {
  /** Newest first. */
  messages: ChannelMessage[]
  /** The places they are in, by id. */
  channels: Record<string, Channel>
  /** How many places were looked in. */
  searched: number
  /** There were more than were returned: the oldest were left out. */
  more: boolean
}
/**
 * Whom a thread's agent reads for (`channels.audience`): everyone who reads the thread, and the
 * place it is a session on (or under one on). See `agentAudience` in the server.
 */
export type ThreadAudience = {
  workspaceId: string
  /** Null when every member of the workspace reads the thread; else who does. */
  only: string[] | null
  place: {
    channelId: string
    kind: "channel" | "direct"
    name: string
    private: boolean
    messageId: string | null
  } | null
}

export const channels = contract("channels", {
  list: op({
    input: Type.Object(Where),
    output: shaped<{ channels: Channel[]; counts: Record<string, ChannelCounts> }>(),
    description:
      "The places the caller can see: every public channel, and the private ones and direct messages they are in, with their counts in the ones they are a member of",
  }),
  get: op({
    input: Type.Object(Place),
    output: shaped<{ channel: Channel; counts: ChannelCounts | null }>(),
  }),
  create: op({
    kind: "write",
    input: Type.Object({
      ...Where,
      name: Name,
      description: Type.Optional(Description),
      private: Type.Optional(Type.Boolean()),
      /** More people to put in it beside its maker, from the team. */
      members: Type.Optional(Type.Array(Type.String(), { maxItems: 100 })),
    }),
    output: shaped<Channel>(),
    description: "Make a channel. Its maker is its first member",
  }),
  update: op({
    kind: "write",
    input: Type.Object({
      ...Place,
      name: Type.Optional(Name),
      description: Type.Optional(Description),
    }),
    output: shaped<Channel>(),
    description: "Rename a channel or describe it again: its members', and an admin's",
  }),
  join: op({
    kind: "write",
    input: Type.Object(Place),
    output: shaped<Channel>(),
    description: "Join a public channel",
  }),
  leave: op({
    kind: "write",
    input: Type.Object(Place),
    output: Ok,
    description: "Leave a channel. A private one is then out of sight",
  }),
  addMember: op({
    kind: "write",
    input: Type.Object({ ...Place, userId: Type.String() }),
    output: shaped<Channel>(),
    description: "Put someone from the team in a channel, by one of its members",
  }),
  removeMember: op({
    kind: "write",
    input: Type.Object({ ...Place, userId: Type.String() }),
    output: shaped<Channel>(),
    description: "Take someone out of a channel: its maker's, and an admin's",
  }),
  direct: op({
    kind: "write",
    input: Type.Object({ ...Where, userId: Type.String() }),
    output: shaped<Channel>(),
    description: "The direct message with someone of the team, made the first time it is asked for",
  }),
  messages: op({
    input: Type.Object({
      ...Place,
      /** Messages posted before this `n`, newest first. Absent: the newest. */
      before: Type.Optional(Seq),
      /** Instead, messages posted after this `n`, oldest first: from a read mark, down. */
      after: Type.Optional(Seq),
      limit: Limit,
    }),
    output: shaped<ChannelPage>(),
    description: "A page of a place's messages (not replies)",
  }),
  thread: op({
    input: Type.Object({
      ...Place,
      messageId: Type.String(),
      /** Replies posted after this `n`. */
      after: Type.Optional(Seq),
      limit: Limit,
    }),
    output: shaped<ChannelThread>(),
    description: "A message and the replies under it, oldest first",
  }),
  since: op({
    input: Type.Object({ ...Place, after: Seq, limit: Limit }),
    output: shaped<ChannelCatchUp>(),
    description:
      "Everything in a place that changed after one of its numbers: what a page that reconnects asks",
  }),
  mentions: op({
    input: Type.Object({
      ...Where,
      /** Mentions before this time, newest first. */
      before: Type.Optional(Type.Number()),
      limit: Limit,
    }),
    output: shaped<{ mentions: ChannelMention[]; more: boolean }>(),
    description: "The messages that mention the caller, in places they can see",
  }),
  /**
   * A plain word search: every message and reply that has one of the words (whatever their
   * case), in the places the caller can read, newest first. There is no index: the places'
   * messages are read through, which a small team's are quickly. Whoever asks ranks what it gets.
   */
  search: op({
    input: Type.Object({
      ...Where,
      words: Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
        minItems: 1,
        maxItems: 12,
      }),
      /** Only this place. */
      channelId: Type.Optional(Type.String()),
      limit: Limit,
    }),
    output: shaped<ChannelFound>(),
    description:
      "Find the messages and replies that have any of the words, in the places the caller can read, newest first",
  }),
  post: op({
    kind: "write",
    input: Type.Object({
      ...Place,
      /** May be empty when the message carries pictures. */
      text: Type.String({ maxLength: 40_000 }),
      /** Pictures with it (`MAX_MESSAGE_IMAGES` at most, `MAX_MESSAGE_IMAGE_CHARS` together). */
      images: Type.Optional(Type.Array(Image, { maxItems: 4 })),
      /** Reply under this message of the place. */
      parentId: Type.Optional(Type.String()),
      /** The message's id, where the page mints it. Posting the same id again is answered with the message. */
      id: Type.Optional(ClientId),
      /**
       * The model and effort a session started by this message's mention of `@Agent` runs on.
       * Absent: the poster's own defaults. Said to nothing when no session starts.
       */
      model: Type.Optional(Type.String({ maxLength: 200 })),
      thinking: Type.Optional(Thinking),
    }),
    output: shaped<ChannelMessage>(),
    // What was said is kept in the place, and only its members read it there.
    secret: ["text", "images"],
    description:
      "Write in a place, or reply under one of its messages. A mention of @Agent starts a session on the thread; in a thread that has one, a reply is sent to it",
  }),
  edit: op({
    kind: "write",
    input: Type.Object({ ...Place, messageId: Type.String(), text: Text }),
    output: shaped<ChannelMessage>(),
    secret: ["text"],
    description: "Change the words of one's own message",
  }),
  delete: op({
    kind: "write",
    input: Type.Object({ ...Place, messageId: Type.String() }),
    output: shaped<ChannelMessage>(),
    description: "Delete one's own message. Its replies stay under its mark",
  }),
  react: op({
    kind: "write",
    input: Type.Object({ ...Place, messageId: Type.String(), emoji: Emoji }),
    output: shaped<ChannelMessage>(),
  }),
  unreact: op({
    kind: "write",
    input: Type.Object({ ...Place, messageId: Type.String(), emoji: Emoji }),
    output: shaped<ChannelMessage>(),
  }),
  markRead: op({
    kind: "write",
    // A person's own place in what they read: not a line of the log each time they look.
    audit: false,
    input: Type.Object({
      ...Place,
      /** Read up to this number of the place's. */
      seq: Seq,
      /** A thread's mark instead of the place's: the message the replies are under. */
      rootId: Type.Optional(Type.String()),
    }),
    output: shaped<ChannelCounts>(),
    description: "Say how far the caller has read a place, or a thread in it",
  }),
  /**
   * Make a thread quiet, or not: while it is quiet only replies that mention `@Agent` reach its
   * session. Anyone who may write in the place may.
   */
  setQuiet: op({
    kind: "write",
    input: Type.Object({ ...Place, messageId: Type.String(), quiet: Type.Boolean() }),
    output: shaped<ChannelMessage>(),
    description: "Have only replies that mention @Agent reach a thread's session, or every reply",
  }),
  /**
   * Internal. The agent's session on a message's thread: sets the message's `session` to a
   * thread of the same workspace (`docode_threads.id`). The workspace's actor calls it itself
   * when a mention starts a session.
   */
  attachSession: op({
    kind: "write",
    internal: true,
    input: Type.Object({ ...Place, messageId: Type.String(), threadId: Type.String() }),
    output: shaped<ChannelMessage>(),
  }),
  /**
   * Internal. The agent writes a reply in the thread its session is on, from the session. With
   * no `parentId`, it writes a message of its own at the place's top level, with the session
   * on it: a scheduled run's report (`schedules`), which replies under it then reach.
   */
  postAsAgent: op({
    kind: "write",
    internal: true,
    input: Type.Object({
      ...Place,
      threadId: Type.String(),
      parentId: Type.Optional(Type.String()),
      text: Text,
      id: Type.Optional(ClientId),
    }),
    output: shaped<ChannelMessage>(),
    secret: ["text"],
  }),
  /** Internal. The message a session is on, and its place. */
  bySession: op({
    internal: true,
    input: Type.Object({ ...Where, threadId: Type.String() }),
    output: shaped<{ channel: Channel; message: ChannelMessage } | null>(),
  }),
  /**
   * Internal, in the gateway. Whom a thread's agent reads for: everyone who reads the thread,
   * and the place it is on. Asked by the thread itself, or by the host.
   */
  audience: op({
    scope: "app",
    internal: true,
    audit: false,
    input: Type.Object({ threadId: Type.String() }),
    output: shaped<ThreadAudience | null>(),
  }),
  /**
   * Internal, in the gateway. Start the session a mention asked for: a thread of the workspace
   * owned by the caller (the person who mentioned), on the model and effort they named or their
   * own defaults, whose readers and writers are the place's. Nothing is said in it yet: the
   * workspace's actor sets it on the message first, then sends it its first input. Asked again
   * with the same `requestId` by the same person, it answers with the thread it made.
   */
  startSession: op({
    scope: "app",
    kind: "write",
    internal: true,
    input: Type.Object({
      ...Place,
      messageId: Type.String(),
      requestId: Type.String({ maxLength: 100 }),
      kind: Type.Union([Type.Literal("channel"), Type.Literal("direct")]),
      name: Type.String(),
      private: Type.Boolean(),
      /** For a private place, its members: the only people who may reach the session. */
      members: Type.Array(Type.String()),
      /** The people who wrote in the thread before the session: it goes in their inboxes. */
      writers: Type.Array(Type.String()),
      model: Type.Optional(Type.String()),
      thinking: Type.Optional(Thinking),
    }),
    output: Type.Object({ threadId: Type.String() }),
  }),
  /**
   * Internal, in the gateway. Whether a person's reply reaches a session: it does unless the
   * session's payer keeps the sessions they pay for to themselves (`CurrentUser.othersSteer`)
   * and the person is someone else. Says who pays.
   */
  steers: op({
    scope: "app",
    internal: true,
    audit: false,
    input: Type.Object({ ...Place, threadId: Type.String(), userId: Type.String() }),
    output: Type.Object({
      sends: Type.Boolean(),
      ownerId: Type.Union([Type.String(), Type.Null()]),
    }),
  }),
  /**
   * Internal. A row in a session's thread that says who became its payer
   * (`threads.takeOver`): written as theirs, not sent to the session, counted as no reply.
   */
  tookOver: op({
    kind: "write",
    internal: true,
    input: Type.Object({ ...Place, threadId: Type.String(), userId: Type.String() }),
    output: Ok,
  }),
  /**
   * Internal, in the gateway. A place that has sessions changed: its name, or who is in it. The
   * sessions on it are listed under its new name, and for a private place reached by its
   * members as they are now; whoever is no longer one loses what they had open of them.
   */
  placeChanged: op({
    scope: "app",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      ...Place,
      kind: Type.Union([Type.Literal("channel"), Type.Literal("direct")]),
      name: Type.String(),
      private: Type.Boolean(),
      members: Type.Array(Type.String()),
    }),
    output: Ok,
  }),
})
