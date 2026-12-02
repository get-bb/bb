// A team's places to talk as a page keeps them (`createChannels`): the places the person can see
// with their unread and mention counts, a place's messages, and a thread's replies, read with the
// gateway's `channels.*` operations and kept current by the workspace's socket (`channel`,
// `channel.gone`, `channel.message`, `channel.read`). Each place numbers what happens in it; a
// view that misses a number, or a socket that comes back, asks `channels.since` for what it did
// not hear. See docs/proposals/channels.md, "How it is stored".
import type {
  Channel,
  ChannelChange,
  ChannelCounts,
  ChannelEvent,
  ChannelMessage,
  ChannelSession,
  MessageImage,
  ThinkingLevel,
  WorkspaceEvent,
} from "@do-code/protocol"
import type { FollowWorkspace } from "./threadRows.ts"

export type ChannelsStatus = "empty" | "live" | "cached"

export type ChannelsState = {
  /** Every place the person can see, by id. */
  readonly channels: ReadonlyMap<string, Channel>
  /** How far they have read each place they are a member of, and what waits there. */
  readonly counts: ReadonlyMap<string, ChannelCounts>
  /**
   * The agent's session on each message heard of that has one, by the message's id: its
   * thread's id (a thread the page follows with the stores it has for threads), how it stands,
   * and whether only mentions reach it. Kept from every message read or told, viewed or not.
   */
  readonly sessions: ReadonlyMap<string, ChannelSession>
  readonly status: ChannelsStatus
}

/** The model and effort a message's mention of `@Agent` starts its session on. */
export type SessionChoice = { model?: string; thinking?: ThinkingLevel }

/**
 * A file attached to a message from here, uploaded before it is sent and named by its upload's
 * id, as a thread's composer names them (`ChatAttachment`). Pictures alone, for now.
 */
export type ChannelAttachment = {
  type: string
  id?: string
  name: string
  mimeType: string
  sizeBytes: number
}

/** `gone`: the person may no longer see the place, or the message is no longer there. */
export type ChannelViewStatus = "loading" | "live" | "gone"

export type ChannelView = {
  readonly status: ChannelViewStatus
  readonly channel: Channel | undefined
  /** The place's messages that are loaded, oldest first. */
  readonly messages: readonly ChannelMessage[]
  /** Whether there are older ones to load (`loadOlder`). */
  readonly more: boolean
  /** Messages sent from here that the gateway has not taken yet, by id. */
  readonly pending: ReadonlySet<string>
}

export type ChannelThreadView = {
  readonly status: ChannelViewStatus
  readonly root: ChannelMessage | undefined
  /** Its replies, oldest first. */
  readonly replies: readonly ChannelMessage[]
  readonly pending: ReadonlySet<string>
}

export type Followed<State> = {
  state(): State
  /** Told (once a turn at most) when `state()` has changed. */
  subscribe(listener: () => void): () => void
  close(): void
}

export type ChannelsOptions = {
  /** The signed-in person's id. */
  readonly me: string
  readonly workspaceId: string
  /** Call an operation of the gateway as the person (`POST /api/v1/ops/<op>`). */
  call(op: string, input: Record<string, unknown>): Promise<unknown>
  /** The status a refused call was answered with; undefined for one that got no answer at all. */
  statusOf(error: unknown): number | undefined
  /** Hear the workspace's socket. Without it the places are read again every `pollMs`. */
  follow?: FollowWorkspace
  pollMs?: number
  /**
   * A message's uploaded attachments as the gateway takes them (`@do-code/client/page`'s
   * `uploads.attached`): its pictures read back, and what to let go once it was taken. Without
   * it a message carries words alone.
   */
  attached?(attachments: readonly ChannelAttachment[]): Promise<{
    images?: MessageImage[]
    files?: unknown[]
    sent(): Promise<void>
  }>
}

const PAGE = 50
const RETRY_MIN_MS = 500
const RETRY_MAX_MS = 15_000
const RECOUNT_AFTER_MS = 300
/** Where a message sent from here sorts until the gateway gives it its number. */
const UNNUMBERED = Number.MAX_SAFE_INTEGER

const byN = (a: ChannelMessage, b: ChannelMessage) => a.n - b.n

/** A list of messages with one put in, by its number, where it is newer than what is there. */
function upsert(
  list: readonly ChannelMessage[],
  message: ChannelMessage,
): readonly ChannelMessage[] {
  const at = list.findIndex((one) => one.id === message.id)
  if (at !== -1) {
    if (list[at]!.seq >= message.seq && list[at]!.n !== UNNUMBERED) return list
    const next = list.slice()
    next[at] = message
    return next.sort(byN)
  }
  return [...list, message].sort(byN)
}

const without = (list: readonly ChannelMessage[], id: string) =>
  list.some((one) => one.id === id) ? list.filter((one) => one.id !== id) : list

type Listeners = Set<() => void>

function notifier() {
  const listeners: Listeners = new Set()
  let scheduled = false
  return {
    listeners,
    changed() {
      if (scheduled) return
      scheduled = true
      queueMicrotask(() => {
        scheduled = false
        for (const listener of [...listeners]) listener()
      })
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}

type PlaceView = {
  kind: "place"
  channelId: string
  state: ChannelView
  /** Events heard while its first page was on its way. */
  held: ChannelMessage[] | null
  notify: ReturnType<typeof notifier>
}

type ThreadView = {
  kind: "thread"
  channelId: string
  rootId: string
  state: ChannelThreadView
  held: ChannelMessage[] | null
  notify: ReturnType<typeof notifier>
}

type View = PlaceView | ThreadView

export type Channels = ReturnType<typeof createChannels>

export function createChannels(options: ChannelsOptions) {
  const { me, workspaceId } = options
  const ask = <T>(op: string, input: Record<string, unknown> = {}) =>
    options.call(op, { workspaceId, ...input }) as Promise<T>

  let channels = new Map<string, Channel>()
  let counts = new Map<string, ChannelCounts>()
  let sessions = new Map<string, ChannelSession>()
  /** The number of the change each session was last heard at, so an older copy never wins. */
  const sessionSeq = new Map<string, number>()
  let status: ChannelsStatus = "empty"
  let state: ChannelsState = { channels, counts, sessions, status }
  const top = notifier()
  const changed = () => {
    state = { channels, counts, sessions, status }
    top.changed()
  }

  /**
   * Keep a place's counts. The same numbers again change nothing: a page that marks a place read
   * whenever its counts change would otherwise be told of a change by each mark, and mark again.
   */
  const putCounts = (channelId: string, next: ChannelCounts) => {
    const had = counts.get(channelId)
    if (
      had !== undefined &&
      had.read === next.read &&
      had.unread === next.unread &&
      had.mentions === next.mentions
    )
      return
    counts = new Map(counts).set(channelId, next)
    changed()
  }

  /** Keep a message's session, where it has one and this is newer than what is kept. */
  const noteSession = (message: ChannelMessage) => {
    if (message.session === null || message.parentId !== null) return
    const had = sessionSeq.get(message.id)
    if (had !== undefined && had >= message.seq) return
    sessionSeq.set(message.id, message.seq)
    const was = sessions.get(message.id)
    const now = message.session
    if (was?.id === now.id && was.status === now.status && was.quiet === now.quiet) return
    sessions = new Map(sessions).set(message.id, now)
    changed()
  }

  /** Views open, and the last number heard of each place a view is open on. */
  const views = new Set<View>()
  const heard = new Map<string, number>()
  /**
   * The latest number heard of each place, viewed or not: how far reading it now reads. A
   * message that is shown counts, however it came: the answer to a post can come before the
   * socket says it, and reading must reach what is on the screen.
   */
  const latest = new Map<string, number>()
  const saw = (message: ChannelMessage) => {
    if (message.seq > (latest.get(message.channelId) ?? 0))
      latest.set(message.channelId, message.seq)
  }
  /** Places being caught up, so one catch-up runs at a time for each. */
  const catching = new Map<string, Promise<void>>()
  const recounts = new Map<string, ReturnType<typeof setTimeout>>()
  /** Told each message the socket says changed, once: what a page's notices listen to. */
  const hearers = new Set<(change: ChannelChange, message: ChannelMessage) => void>()
  let closed = false
  let stop: (() => void) | undefined
  let again: ReturnType<typeof setTimeout> | undefined
  let poll: ReturnType<typeof setInterval> | undefined
  let againMs = RETRY_MIN_MS

  const viewsOf = (channelId: string) => [...views].filter((view) => view.channelId === channelId)

  const putChannel = (channel: Channel) => {
    channels = new Map(channels).set(channel.id, channel)
    const member = channel.members.includes(me)
    if (member && !counts.has(channel.id)) {
      counts = new Map(counts).set(channel.id, { read: channel.seq, unread: 0, mentions: 0 })
    } else if (!member && counts.has(channel.id)) {
      counts = new Map(counts)
      counts.delete(channel.id)
    }
    for (const view of viewsOf(channel.id)) {
      if (view.kind === "place" && view.state.channel !== channel) {
        view.state = { ...view.state, channel }
        view.notify.changed()
      }
    }
    changed()
  }

  /** The person may no longer see a place: it leaves the list, and what is open of it ends. */
  const gone = (channelId: string) => {
    if (channels.has(channelId)) {
      channels = new Map(channels)
      channels.delete(channelId)
    }
    if (counts.has(channelId)) {
      counts = new Map(counts)
      counts.delete(channelId)
    }
    heard.delete(channelId)
    for (const view of viewsOf(channelId)) {
      view.state =
        view.kind === "place"
          ? { ...view.state, status: "gone", channel: undefined, messages: [] }
          : { ...view.state, status: "gone", root: undefined, replies: [] }
      view.notify.changed()
    }
    changed()
  }

  /** Put a message into the views it belongs in. Idempotent: an older copy never wins. */
  const apply = (message: ChannelMessage) => {
    noteSession(message)
    saw(message)
    for (const view of viewsOf(message.channelId)) {
      if (view.state.status === "gone") continue
      if (view.held !== null) {
        view.held.push(message)
        continue
      }
      if (view.kind === "place") {
        if (message.parentId !== null) continue
        const { messages, more } = view.state
        let next = messages
        if (message.deletedAt !== null && message.replyCount === 0)
          next = without(messages, message.id)
        else if (
          messages.some((one) => one.id === message.id) ||
          !more ||
          message.n > (messages[0]?.n ?? 0)
        ) {
          next = upsert(messages, message)
        }
        if (next === messages) continue
        const pending = dropPending(view.state.pending, message.id)
        view.state = { ...view.state, messages: next, pending }
      } else {
        if (message.id === view.rootId) {
          if (view.state.root !== undefined && view.state.root.seq >= message.seq) continue
          view.state = { ...view.state, root: message }
        } else if (message.parentId === view.rootId) {
          const replies =
            message.deletedAt !== null
              ? without(view.state.replies, message.id)
              : upsert(view.state.replies, message)
          if (replies === view.state.replies) continue
          view.state = {
            ...view.state,
            replies,
            pending: dropPending(view.state.pending, message.id),
          }
        } else continue
      }
      view.notify.changed()
    }
  }
  const dropPending = (pending: ReadonlySet<string>, id: string) => {
    if (!pending.has(id)) return pending
    const next = new Set(pending)
    next.delete(id)
    return next
  }

  /** Ask for everything in a place after a number, and put it in the views. */
  const catchUp = (channelId: string, after: number): Promise<void> => {
    const before = catching.get(channelId) ?? Promise.resolve()
    const run = before.then(async () => {
      let from = Math.min(after, heard.get(channelId) ?? after)
      for (;;) {
        const caught = await ask<{
          channel: Channel | null
          messages: ChannelMessage[]
          seq: number
          more: boolean
        }>("channels.since", { channelId, after: from })
        if (caught.channel !== null) putChannel(caught.channel)
        for (const message of caught.messages) apply(message)
        if (caught.seq > (heard.get(channelId) ?? 0)) heard.set(channelId, caught.seq)
        if (!caught.more) return
        from = caught.seq
      }
    })
    const settled = run.catch((error: unknown) => {
      const refused = options.statusOf(error)
      if (refused === 404 || refused === 403) gone(channelId)
    })
    catching.set(channelId, settled)
    void settled.finally(() => {
      if (catching.get(channelId) === settled) catching.delete(channelId)
    })
    return settled
  }

  /** A number heard: one more than the last, or a gap to fill first. */
  const step = (channelId: string, seq: number): "next" | "gap" | "old" | "untracked" => {
    const known = heard.get(channelId)
    if (known === undefined) return "untracked"
    if (seq <= known) return "old"
    if (seq === known + 1 && !catching.has(channelId)) {
      heard.set(channelId, seq)
      return "next"
    }
    return "gap"
  }

  const recountSoon = (channelId: string) => {
    if (!counts.has(channelId) || recounts.has(channelId)) return
    recounts.set(
      channelId,
      setTimeout(() => {
        recounts.delete(channelId)
        void ask<{ counts: ChannelCounts | null }>("channels.get", { channelId })
          .then((got) => {
            if (got.counts === null || !channels.has(channelId)) return
            counts = new Map(counts).set(channelId, got.counts)
            changed()
          })
          .catch(() => {})
      }, RECOUNT_AFTER_MS),
    )
  }

  /** What one of the socket's events changes. */
  const hear = (event: ChannelEvent) => {
    if (event.type === "channel") {
      const { channel } = event
      const moved = step(channel.id, channel.seq)
      putChannel(channel)
      if (moved === "gap") void catchUp(channel.id, heard.get(channel.id)!)
      return
    }
    if (event.type === "channel.gone") return gone(event.channelId)
    if (event.type === "channel.read") {
      if (!channels.has(event.channelId)) return
      counts = new Map(counts).set(event.channelId, event.counts)
      return changed()
    }
    const { message, change } = event
    // A session's status is kept for every place, whether or not a view is open on it.
    noteSession(message)
    const moved = step(message.channelId, message.seq)
    // Heard already, in a catch-up: counted then too.
    if (moved === "old") return
    saw(message)
    for (const hearer of [...hearers]) hearer(change, message)
    const mark = counts.get(message.channelId)
    if (mark !== undefined && message.author !== `person:${me}`) {
      if (change === "posted" && message.n > mark.read) {
        counts = new Map(counts).set(message.channelId, {
          ...mark,
          unread: mark.unread + (message.parentId === null ? 1 : 0),
          mentions: mark.mentions + (message.mentions.includes(me) ? 1 : 0),
        })
        changed()
      } else if (change === "edited" || change === "deleted") recountSoon(message.channelId)
    }
    if (moved === "gap") void catchUp(message.channelId, heard.get(message.channelId)!)
    else apply(message)
  }

  /** The places, and the counts in each, as the gateway says them now. */
  const relist = async () => {
    const listed = await ask<{ channels: Channel[]; counts: Record<string, ChannelCounts> }>(
      "channels.list",
    )
    channels = new Map(listed.channels.map((channel) => [channel.id, channel]))
    counts = new Map(Object.entries(listed.counts))
    status = "live"
    changed()
    for (const channelId of [...heard.keys()]) {
      if (!channels.has(channelId)) gone(channelId)
      else void catchUp(channelId, heard.get(channelId)!)
    }
  }

  const retrySoon = () => {
    if (closed || again !== undefined) return
    again = setTimeout(() => {
      again = undefined
      void start()
    }, againMs)
    againMs = Math.min(againMs * 2, RETRY_MAX_MS)
  }

  /** Hear the socket first, then read the list, so nothing falls between the two. */
  const start = async () => {
    if (closed) return
    if (options.follow !== undefined && stop === undefined) {
      const stopped = await options
        .follow(workspaceId, {
          event(event: WorkspaceEvent) {
            if (event.type.startsWith("channel")) hear(event as ChannelEvent)
          },
          closed() {
            stop = undefined
            if (status === "live") {
              status = "cached"
              changed()
            }
            retrySoon()
          },
        })
        .catch(() => undefined)
      if (stopped === undefined) return retrySoon()
      if (closed) return stopped()
      stop = stopped
    }
    try {
      await relist()
      againMs = RETRY_MIN_MS
    } catch {
      retrySoon()
    }
  }
  void start()
  if (options.follow === undefined) {
    poll = setInterval(() => void relist().catch(() => {}), options.pollMs ?? 2000)
  }

  /** A view's first answer has come: what was heard meanwhile goes in, and any gap is filled. */
  const opened = (view: View, seq: number) => {
    const held = view.held ?? []
    view.held = null
    for (const message of held) apply(message)
    const known = heard.get(view.channelId)
    if (known === undefined) heard.set(view.channelId, seq)
    else if (known !== seq) void catchUp(view.channelId, Math.min(known, seq))
    view.notify.changed()
  }
  const failed = (view: View, error: unknown) => {
    const refused = options.statusOf(error)
    view.held = null
    view.state = { ...view.state, status: refused === 404 || refused === 403 ? "gone" : "loading" }
    view.notify.changed()
  }
  const closeView = (view: View) => {
    views.delete(view)
    if (viewsOf(view.channelId).length === 0) heard.delete(view.channelId)
  }

  /** Send a message from here: shown at once, then as the gateway took it. */
  const send = async (
    channelId: string,
    text: string,
    parentId: string | null,
    choice: SessionChoice = {},
    attachments: readonly ChannelAttachment[] = [],
  ): Promise<ChannelMessage> => {
    // Read back before it is shown, so that what is shown at once has its pictures.
    const sent =
      attachments.length === 0 || options.attached === undefined
        ? undefined
        : await options.attached(attachments)
    if ((sent?.files ?? []).length > 0) throw new Error("Only pictures can go in a place for now.")
    const images = sent?.images ?? []
    const id = `msg_${crypto.randomUUID().replaceAll("-", "")}`
    const draft: ChannelMessage = {
      id,
      channelId,
      parentId,
      author: `person:${me}`,
      text,
      mentions: [],
      n: UNNUMBERED,
      seq: 0,
      createdAt: Date.now(),
      editedAt: null,
      deletedAt: null,
      reactions: [],
      replyCount: 0,
      lastReplyAt: null,
      repliers: [],
      session: null,
      ...(images.length === 0 ? {} : { images }),
    }
    const shown = viewsOf(channelId).filter((view) =>
      parentId === null
        ? view.kind === "place"
        : view.kind === "thread" && view.rootId === parentId,
    )
    for (const view of shown) {
      if (view.kind === "place") {
        view.state = {
          ...view.state,
          messages: upsert(view.state.messages, draft),
          pending: new Set(view.state.pending).add(id),
        }
      } else {
        view.state = {
          ...view.state,
          replies: upsert(view.state.replies, draft),
          pending: new Set(view.state.pending).add(id),
        }
      }
      view.notify.changed()
    }
    try {
      const message = await ask<ChannelMessage>("channels.post", {
        channelId,
        text,
        id,
        ...(images.length === 0 ? {} : { images }),
        ...(parentId === null ? {} : { parentId }),
        ...(choice.model === undefined ? {} : { model: choice.model }),
        ...(choice.thinking === undefined ? {} : { thinking: choice.thinking }),
      })
      apply(message)
      await sent?.sent().catch(() => {})
      return message
    } catch (error) {
      for (const view of shown) {
        view.state =
          view.kind === "place"
            ? {
                ...view.state,
                messages: without(view.state.messages, id),
                pending: dropPending(view.state.pending, id),
              }
            : {
                ...view.state,
                replies: without(view.state.replies, id),
                pending: dropPending(view.state.pending, id),
              }
        view.notify.changed()
      }
      throw error
    }
  }

  /** A command whose answer is a message: put in the views as soon as it comes. */
  const onMessage = async (op: string, input: Record<string, unknown>) => {
    const message = await ask<ChannelMessage>(op, input)
    apply(message)
    return message
  }
  const onChannel = async (op: string, input: Record<string, unknown>) => {
    const channel = await ask<Channel>(op, input)
    putChannel(channel)
    return channel
  }

  return {
    me,
    workspaceId,
    /** The places and counts now: a new object whenever anything in them changed. */
    state: () => state,
    subscribe: top.subscribe,

    /**
     * Hear each message the socket says changed (posted, edited, reacted to and so on), once,
     * as it is heard: what a page's notices listen to. Not what a catch-up reads.
     */
    onMessage(listener: (change: ChannelChange, message: ChannelMessage) => void): () => void {
      hearers.add(listener)
      return () => void hearers.delete(listener)
    },

    /** Follow a place's messages: its newest page, then what changes. */
    channel(channelId: string): Followed<ChannelView> & { loadOlder(): Promise<void> } {
      const view: PlaceView = {
        kind: "place",
        channelId,
        state: {
          status: "loading",
          channel: channels.get(channelId),
          messages: [],
          more: false,
          pending: new Set(),
        },
        held: [],
        notify: notifier(),
      }
      views.add(view)
      void ask<{ messages: ChannelMessage[]; more: boolean; seq: number }>("channels.messages", {
        channelId,
        limit: PAGE,
      }).then(
        (page) => {
          if (!views.has(view)) return
          view.state = {
            ...view.state,
            status: "live",
            channel: channels.get(channelId),
            messages: page.messages.toReversed(),
            more: page.more,
          }
          opened(view, page.seq)
        },
        (error: unknown) => failed(view, error),
      )
      return {
        state: () => view.state,
        subscribe: view.notify.subscribe,
        async loadOlder() {
          const oldest = view.state.messages.find((one) => one.n !== UNNUMBERED)
          if (!view.state.more || oldest === undefined) return
          const page = await ask<{ messages: ChannelMessage[]; more: boolean }>(
            "channels.messages",
            {
              channelId,
              before: oldest.n,
              limit: PAGE,
            },
          )
          let messages = view.state.messages
          for (const message of page.messages) messages = upsert(messages, message)
          view.state = { ...view.state, messages, more: page.more }
          view.notify.changed()
        },
        close: () => closeView(view),
      }
    },

    /** Follow a message's thread: the message and its replies. */
    thread(channelId: string, rootId: string): Followed<ChannelThreadView> {
      const view: ThreadView = {
        kind: "thread",
        channelId,
        rootId,
        state: { status: "loading", root: undefined, replies: [], pending: new Set() },
        held: [],
        notify: notifier(),
      }
      views.add(view)
      void (async () => {
        let replies: ChannelMessage[] = []
        let after = 0
        for (;;) {
          const page = await ask<{
            root: ChannelMessage
            replies: ChannelMessage[]
            more: boolean
            seq: number
          }>("channels.thread", { channelId, messageId: rootId, after })
          replies = [...replies, ...page.replies]
          if (!page.more) return { root: page.root, replies, seq: page.seq }
          after = page.replies.at(-1)!.n
        }
      })().then(
        (thread) => {
          if (!views.has(view)) return
          view.state = { ...view.state, status: "live", root: thread.root, replies: thread.replies }
          opened(view, thread.seq)
        },
        (error: unknown) => failed(view, error),
      )
      return {
        state: () => view.state,
        subscribe: view.notify.subscribe,
        close: () => closeView(view),
      }
    },

    /** The messages that mention the person, newest first. */
    mentions: (before?: number) =>
      ask<{ mentions: { message: ChannelMessage; unread: boolean }[]; more: boolean }>(
        "channels.mentions",
        before === undefined ? {} : { before },
      ),

    /**
     * Write in a place. A text that mentions `@Agent` (`mentionsAgent`) starts a session on the
     * message's thread, on `choice` or the person's own defaults.
     */
    post: (
      channelId: string,
      text: string,
      choice?: SessionChoice,
      attachments?: readonly ChannelAttachment[],
    ) => send(channelId, text, null, choice, attachments),
    /**
     * Reply under a message. In a thread that has a session the reply is sent to it as the
     * person's (unless the thread is quiet and it does not mention `@Agent`); in one that has
     * none, a mention of `@Agent` starts one, on `choice` or the person's own defaults.
     */
    reply: (
      channelId: string,
      rootId: string,
      text: string,
      choice?: SessionChoice,
      attachments?: readonly ChannelAttachment[],
    ) => send(channelId, text, rootId, choice, attachments),
    /**
     * Try again to start the session a message of the person's asked for, whose start failed
     * (`startError`): the message is posted again under its own id, which the gateway takes as
     * the same message and hands on once more.
     */
    startAgain: (message: ChannelMessage, choice: SessionChoice = {}) =>
      onMessage("channels.post", {
        channelId: message.channelId,
        text: message.text,
        id: message.id,
        ...(message.images === undefined ? {} : { images: message.images }),
        ...(message.parentId === null ? {} : { parentId: message.parentId }),
        ...(choice.model === undefined ? {} : { model: choice.model }),
        ...(choice.thinking === undefined ? {} : { thinking: choice.thinking }),
      }),

    /**
     * The agent's session on a message's thread, or null where it has none: from what is kept
     * (`state().sessions`), else read. The page follows the session by its id with the stores
     * it has for threads (`threadViews`, the rows), and draws the reply line from its status.
     */
    async session(channelId: string, messageId: string): Promise<ChannelSession | null> {
      const known = sessions.get(messageId)
      if (known !== undefined) return known
      const thread = await ask<{ root: ChannelMessage }>("channels.thread", {
        channelId,
        messageId,
        limit: 1,
      })
      noteSession(thread.root)
      return thread.root.session
    },
    /** Have only replies that mention `@Agent` reach a thread's session, or every reply. */
    setQuiet: (channelId: string, messageId: string, quiet: boolean) =>
      onMessage("channels.setQuiet", { channelId, messageId, quiet }),
    edit: (channelId: string, messageId: string, text: string) =>
      onMessage("channels.edit", { channelId, messageId, text }),
    delete: (channelId: string, messageId: string) =>
      onMessage("channels.delete", { channelId, messageId }),
    react: (channelId: string, messageId: string, emoji: string) =>
      onMessage("channels.react", { channelId, messageId, emoji }),
    unreact: (channelId: string, messageId: string, emoji: string) =>
      onMessage("channels.unreact", { channelId, messageId, emoji }),

    /** Say the person has read a place (or a thread in it) up to what is known of it now. */
    async markRead(channelId: string, rootId?: string): Promise<ChannelCounts | undefined> {
      const channel = channels.get(channelId)
      const mark = counts.get(channelId)
      if (channel === undefined || mark === undefined) return undefined
      const seq = Math.max(heard.get(channelId) ?? 0, latest.get(channelId) ?? 0, channel.seq)
      if (rootId === undefined)
        putCounts(channelId, { ...mark, read: Math.max(mark.read, seq), unread: 0 })
      const answer = await ask<ChannelCounts>("channels.markRead", {
        channelId,
        seq,
        ...(rootId === undefined ? {} : { rootId }),
      })
      if (channels.has(channelId)) putCounts(channelId, answer)
      return answer
    },

    create: (input: {
      name: string
      description?: string
      private?: boolean
      members?: string[]
    }) => onChannel("channels.create", input),
    update: (channelId: string, change: { name?: string; description?: string }) =>
      onChannel("channels.update", { channelId, ...change }),
    join: (channelId: string) => onChannel("channels.join", { channelId }),
    async leave(channelId: string): Promise<void> {
      await ask("channels.leave", { channelId })
      const channel = channels.get(channelId)
      if (channel === undefined) return
      if (channel.private) gone(channelId)
      else putChannel({ ...channel, members: channel.members.filter((one) => one !== me) })
    },
    addMember: (channelId: string, userId: string) =>
      onChannel("channels.addMember", { channelId, userId }),
    removeMember: (channelId: string, userId: string) =>
      onChannel("channels.removeMember", { channelId, userId }),
    /** The direct message with someone, made the first time. */
    direct: (userId: string) => onChannel("channels.direct", { userId }),

    close() {
      closed = true
      clearTimeout(again)
      clearInterval(poll)
      hearers.clear()
      for (const timer of recounts.values()) clearTimeout(timer)
      recounts.clear()
      stop?.()
      stop = undefined
      views.clear()
    },
  }
}
