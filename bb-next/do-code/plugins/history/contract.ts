import { contract, op, type Static, Type } from "@do-code/plugin"

/** How many threads one search asks. The most recently updated ones; the rest are not looked at. */
export const THREADS_SEARCHED = 30
export const DEFAULT_HITS = 20
export const MAX_HITS = 50

/** One message that matched, and where it is. */
export const HitShape = Type.Object({
  threadId: Type.String(),
  threadTitle: Type.String(),
  messageId: Type.String(),
  role: Type.Union([Type.Literal("user"), Type.Literal("assistant")]),
  /** When it was said, in milliseconds. Null when the message does not say. */
  at: Type.Union([Type.Number(), Type.Null()]),
  /** The part of the message around its first match, on one line. */
  snippet: Type.String(),
  /** How many of the query's words the message has. */
  matched: Type.Number(),
})
export type Hit = Static<typeof HitShape>

/** One message or reply in a place that matched, and where it is. */
export const MessageHitShape = Type.Object({
  channelId: Type.String(),
  /** How the place is called: `#storefront`, or a direct message between two people. */
  place: Type.String(),
  messageId: Type.String(),
  /** The message the thread it is in hangs from: its own id for a message in the place. */
  rootId: Type.String(),
  /** Who wrote it, by name; `Agent` for the agent. */
  author: Type.String(),
  at: Type.Number(),
  snippet: Type.String(),
  matched: Type.Number(),
})
export type MessageHit = Static<typeof MessageHitShape>

const result = {
  hits: Type.Array(HitShape),
  /** False when there may be more: the search stopped early, or found more than it returned. */
  complete: Type.Boolean(),
  /** True when no message had every word, and these are the ones with the most of them. */
  partial: Type.Boolean(),
}

export const ThreadSearchShape = Type.Object(result)
export type ThreadSearch = Static<typeof ThreadSearchShape>

export const SearchShape = Type.Object({
  ...result,
  /** How many threads were asked. */
  searched: Type.Number(),
  /** How many threads the caller may see that were not asked: the less recently updated ones. */
  skipped: Type.Number(),
  /** What was said in the places the caller may read: channels and direct messages. */
  messages: Type.Array(MessageHitShape),
})
export type Search = Static<typeof SearchShape>

const query = Type.String({ description: 'Words to find. Quote a "whole phrase".' })
// A query string can only say a number as text; the host turns it back into one for a GET.
const limit = Type.Optional(Type.Number({ minimum: 1, maximum: MAX_HITS }))

export const history = contract("history", {
  search: op({
    scope: "app",
    input: Type.Object({ workspaceId: Type.Optional(Type.String()), query, limit }),
    output: SearchShape,
    description: `Search what was said in the threads of a workspace that the caller may see, and in its channels and direct messages. Only the ${THREADS_SEARCHED} most recently updated threads are searched`,
    doors: { http: { method: "GET", path: "/history/search" } },
  }),
  searchThread: op({
    scope: "thread",
    input: Type.Object({ threadId: Type.String(), query, limit }),
    output: ThreadSearchShape,
    description: "Search what was said in one thread",
    doors: { http: { method: "GET", path: "/history/:threadId/search" } },
  }),
})
