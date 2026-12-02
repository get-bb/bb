import {
  type ChannelFound,
  channels,
  definePlugin,
  fail,
  type ServerApi,
  type ThreadAudience,
  threads,
} from "@do-code/plugin"
import { authorOf, type AuthorId, type Channel, type ChannelMessage } from "@do-code/protocol"
import { readableFrom } from "@do-code/server"
import { defineTool, section, Type } from "@do-code/plugin/agent"
import type { TrustedServerApi } from "@do-code/plugin/trusted"
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context"
import {
  type Hit,
  history,
  type MessageHit,
  type Search,
  THREADS_SEARCHED,
  type ThreadSearch,
} from "./contract.ts"
import {
  entryText,
  hitLimit,
  matchedTerms,
  rank,
  searchTerms,
  snippet,
  tellingTerms,
} from "./search.ts"

const PAGE_SIZE = 200
/** Entries one thread reads for a search. Past it, the search says it did not look at everything. */
const SCAN_BUDGET = 10_000
/** How many threads are asked at once. Each one asked may have to be loaded first. */
const ASKED_AT_ONCE = 6

const when = (at: number | null) => (at === null ? "" : new Date(at).toISOString().slice(0, 10))
const clock = (at: number) => new Date(at).toISOString().slice(0, 16).replace("T", " ")
/** The messages one search of the places reads, newest first, before they are ranked. */
const MESSAGES_READ = 200
/** A page of a place, or of a thread, as the agent reads it. */
const PAGE = 30
const MAX_PAGE = 100

/** Names of people, looked up once for what is said of their messages. */
function names(bb: Pick<ServerApi, "person">) {
  const known = new Map<string, Promise<string>>()
  const person = (userId: string) => {
    let name = known.get(userId)
    if (name === undefined) {
      name = bb.person(userId).then(
        (found) => found?.name ?? "Someone",
        () => "Someone",
      )
      known.set(userId, name)
    }
    return name
  }
  return {
    person,
    author: (author: string) => {
      const { kind, id } = authorOf(author as AuthorId)
      return kind === "agent" ? Promise.resolve("Agent") : person(id)
    },
    /** A place as the agent is told of it: `#storefront`, or a direct message and whose. */
    place: async (channel: Channel) =>
      channel.kind === "direct"
        ? `a direct message between ${(await Promise.all(channel.members.map(person))).join(" and ")}`
        : `#${channel.name}`,
  }
}

/** The query's words, or a refusal when it has none. */
function termsOf(query: string): string[] {
  const terms = searchTerms(query)
  if (terms.length === 0) fail("invalid", "Give at least one word to search for.")
  return terms
}

/**
 * Lets a thread, and a person, search what was said in the other threads of a workspace. Each
 * thread keeps its own transcript, so a search asks the threads one by one and reads the
 * transcripts as stored; there is no index to fall out of date. That is why it only asks the
 * most recently updated threads.
 */
export const historyPlugin = definePlugin({
  manifest: {
    id: "history",
    name: "History",
    description: `Search what was said in the other threads of a workspace. Only the ${THREADS_SEARCHED} most recently updated threads are searched.`,
    permissions: { agent: ["tools", "sections"], threads: "read" },
  },
  contracts: [history],
  server(bb: TrustedServerApi) {
    if (bb.realm === "app") {
      /**
       * What was said in the places the caller may read, ranked as a thread's messages are. The
       * workspace's actor finds the messages with any of the telling words (`channels.search`,
       * which holds a thread's agent to what everyone reading its thread may read); this keeps
       * the ones that match as a thread's would.
       */
      const searchPlaces = async (
        workspaceId: string | undefined,
        terms: string[],
        most: number,
      ): Promise<{ hits: MessageHit[]; complete: boolean; partial: boolean }> => {
        if (workspaceId === undefined) return { hits: [], complete: true, partial: false }
        let found: ChannelFound
        try {
          found = await bb.call(channels.search, {
            workspaceId,
            words: tellingTerms(terms).slice(0, 12),
            limit: MESSAGES_READ,
          })
        } catch (error) {
          // A workspace with no places to read, or none this caller may: nothing found there.
          bb.log.warn("The places could not be searched", {
            workspaceId,
            error: error instanceof Error ? error.message : String(error),
          })
          return { hits: [], complete: false, partial: false }
        }
        const named = names(bb)
        const hits: MessageHit[] = []
        for (const message of found.messages) {
          const matched = matchedTerms(message.text, terms)
          const channel = found.channels[message.channelId]
          if (matched.length === 0 || channel === undefined) continue
          hits.push({
            channelId: message.channelId,
            place: await named.place(channel),
            messageId: message.id,
            rootId: message.parentId ?? message.id,
            author: await named.author(message.author),
            at: message.createdAt,
            snippet: snippet(message.text, matched),
            matched: matched.length,
          })
        }
        const ranked = rank(hits, terms.length, most)
        return { ...ranked, complete: ranked.complete && !found.more }
      }

      bb.implement(history.search, async ({ workspaceId, query, limit }, { caller }) => {
        const terms = termsOf(query)
        const most = hitLimit(limit)
        // The gateway lists what this caller may see, so a private thread of someone else is
        // never asked.
        const listed = await bb.call(threads.list, workspaceId === undefined ? {} : { workspaceId })
        // A thread's agent writes what it finds into its thread, for everyone who reads that
        // thread. So it is not shown a private thread that some of them may not read, even when
        // the person it is answering may.
        const from = caller.thread
        const db = bb.db
        const shown: typeof listed.threads = []
        for (const thread of listed.threads) {
          const closed = thread.private || thread.parentId !== null
          if (from === null || !closed) shown.push(thread)
          else if (db !== null && (await readableFrom(db as never, thread.id, from))) {
            shown.push(thread)
          }
        }
        const others = shown
          // What is said in the thread that asks is already in front of its agent.
          .filter((thread) => thread.id !== caller.thread)
          // Most recently active first, so the search is spent where a match is likeliest to matter.
          .sort((a, b) => b.updatedAt - a.updatedAt)
        const asked = others.slice(0, THREADS_SEARCHED)

        const hits: Hit[] = []
        let complete = asked.length === others.length
        for (let at = 0; at < asked.length; at += ASKED_AT_ONCE) {
          const found = await Promise.all(
            asked.slice(at, at + ASKED_AT_ONCE).map(async (thread) => {
              try {
                return await bb.call(history.searchThread, {
                  threadId: thread.id,
                  query,
                  limit: most,
                })
              } catch (error) {
                // One thread that cannot answer must not hide what the others found.
                bb.log.warn("A thread could not be searched", {
                  threadId: thread.id,
                  error: error instanceof Error ? error.message : String(error),
                })
                return null
              }
            }),
          )
          for (const result of found) {
            if (result === null || !result.complete) complete = false
            if (result !== null) hits.push(...result.hits)
          }
        }
        const ranked = rank(hits, terms.length, most)
        const said = await searchPlaces(workspaceId ?? caller.workspace ?? undefined, terms, most)
        // Where either found a message with every word, only such messages are shown.
        const full = (found: { hits: unknown[]; partial: boolean }) =>
          found.hits.length > 0 && !found.partial
        const whole = full(ranked) || full(said)
        return {
          hits: whole && ranked.partial ? [] : ranked.hits,
          messages: whole && said.partial ? [] : said.hits,
          complete: complete && ranked.complete && said.complete,
          partial: !whole && ranked.hits.length + said.hits.length > 0,
          searched: asked.length,
          skipped: others.length - asked.length,
        } satisfies Search
      })
      return
    }

    const thread = bb.thread
    if (bb.realm !== "thread" || thread === null) return

    bb.implement(history.searchThread, async ({ query, limit }): Promise<ThreadSearch> => {
      const terms = termsOf(query)
      const harness = await bb.harness()
      if (harness === null) return { hits: [], complete: true, partial: false }
      const [info, root] = await Promise.all([thread.info(), harness.root(BACKGROUND_CONTEXT)])

      const hits: Hit[] = []
      let scanned = 0
      let complete = true
      let cursor: Parameters<typeof root.entries>[2]
      do {
        if (scanned >= SCAN_BUDGET) {
          complete = false
          break
        }
        const page = await root.entries({}, PAGE_SIZE, cursor, BACKGROUND_CONTEXT)
        scanned += page.items.length
        for (const entry of page.items) {
          const said = entryText(entry)
          if (said === undefined) continue
          const found = matchedTerms(said.text, terms)
          if (found.length === 0) continue
          hits.push({
            threadId: thread.id,
            threadTitle: info.title,
            messageId: String(entry.id),
            role: said.role,
            at: said.at ?? null,
            snippet: snippet(said.text, found),
            matched: found.length,
          })
        }
        cursor = page.next
      } while (cursor !== undefined)
      const ranked = rank(hits, terms.length, hitLimit(limit))
      return { ...ranked, complete: complete && ranked.complete }
    })

    const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] })
    const refused = (error: unknown) => ({
      ...text(error instanceof Error ? error.message : String(error)),
      isError: true,
    })
    const named = names(bb)

    // Whom this thread's agent reads for, and the place it is a session on (or under one on).
    // Asked once: a thread does not move. A place's name may change, which `channels.get` says.
    let asked: Promise<ThreadAudience | null> | undefined
    const audience = async (): Promise<ThreadAudience | null> => {
      asked ??= bb.call(channels.audience, { threadId: thread.id })
      return asked.catch((error: unknown) => {
        asked = undefined
        throw error
      })
    }
    const here = async () => (await audience())?.place?.channelId ?? null
    /** Who reads this thread, as the model is told of them in a refusal. */
    const everyone = async () => {
      const place = (await audience())?.place ?? null
      if (place === null) return "everyone who reads this thread"
      return place.kind === "direct"
        ? "everyone in this direct message"
        : `everyone in #${place.name}`
    }

    /** The places this thread's agent may read, as `channels.list` shows them to it. */
    const readable = async () =>
      (await bb.call(channels.list, { workspaceId: thread.workspaceId })).channels

    /** The place a tool names: by id, by `#name`, or this thread's own when none is named. */
    const placeOf = async (given: string | undefined): Promise<Channel> => {
      const wanted = given?.trim().replace(/^#/, "") ?? ""
      if (wanted === "") {
        const own = await here()
        if (own === null) {
          fail("invalid", "This thread is not in a channel. Name one: list_channels shows them.")
        }
        return (await bb.call(channels.get, { workspaceId: thread.workspaceId, channelId: own! }))
          .channel
      }
      const all = await readable()
      const found =
        all.find((one) => one.id === wanted) ??
        all.find((one) => one.kind === "channel" && one.name === wanted.toLowerCase())
      if (found !== undefined) return found
      // Asked by id, the place says itself why it cannot be read here.
      if (/^(ch|dm)_/.test(wanted)) {
        return (await bb.call(channels.get, { workspaceId: thread.workspaceId, channelId: wanted }))
          .channel
      }
      return fail(
        "not_found",
        `There is no channel called #${wanted} that ${await everyone()} can read. list_channels shows the ones there are.`,
      )
    }

    /** One message on one line, with what a later call needs to read more of it. */
    const line = async (message: ChannelMessage) => {
      const replies =
        message.parentId === null && message.replyCount > 0
          ? ` (${message.replyCount} ${message.replyCount === 1 ? "reply" : "replies"}: read with thread "${message.id}")`
          : ""
      const words = message.deletedAt === null ? message.text : "(deleted)"
      return `[${message.n}] ${clock(message.createdAt)} ${await named.author(message.author)}, message ${message.id}${replies}: ${words}`
    }

    bb.agent.extend({
      tools: [
        defineTool({
          name: "search_history",
          description: `Look through what was said in this workspace's other threads, channels and direct messages that everyone reading this thread may read. Finds messages containing all the given words, or failing that the ones with the most of them. Only the ${THREADS_SEARCHED} most recently updated threads are searched, so an old thread may be missed. Use it when the user refers to something that is not in this thread or in your memory.`,
          parameters: Type.Object({
            query: Type.String({ description: 'Words to find. Quote a "whole phrase".' }),
            thread: Type.Optional(
              Type.String({
                description: "Only this thread, by its id.",
              }),
            ),
          }),
          execute: async (args) => {
            if (args.thread !== undefined) {
              let within: ThreadSearch
              try {
                // Called on the other thread as this thread's agent: refused, with the reason,
                // where not everyone reading this thread may read that one.
                within = await bb.call(history.searchThread, {
                  threadId: args.thread,
                  query: args.query,
                })
              } catch (error) {
                return refused(error)
              }
              if (within.hits.length === 0) return text("Nothing in that thread matches that.")
              return text(
                within.hits
                  .map(
                    (hit) =>
                      `message ${hit.messageId}, ${when(hit.at)} ${hit.role === "user" ? "user" : "agent"}: ${hit.snippet}`,
                  )
                  .join("\n"),
              )
            }
            let found: Search
            try {
              // Runs as this thread's agent, so it finds only what everyone reading it may.
              found = await bb.call(history.search, {
                workspaceId: thread.workspaceId,
                query: args.query,
              })
            } catch (error) {
              return refused(error)
            }
            const { hits, messages, complete, partial, skipped } = found
            const unseen =
              skipped === 0
                ? ""
                : `(${skipped} less recently updated ${skipped === 1 ? "thread was" : "threads were"} not searched.)`
            if (hits.length === 0 && messages.length === 0) {
              return text(["Nothing in the other threads matches that.", unseen].join(" ").trim())
            }
            const lines = [
              ...hits.map(
                (hit) =>
                  `thread ${hit.threadId} "${hit.threadTitle}", message ${hit.messageId}, ${when(hit.at)} ${
                    hit.role === "user" ? "user" : "agent"
                  }: ${hit.snippet}`,
              ),
              ...messages.map(
                (hit) =>
                  `${hit.place}, message ${hit.messageId}${
                    hit.rootId === hit.messageId ? "" : ` in thread "${hit.rootId}"`
                  }, ${when(hit.at)} ${hit.author}: ${hit.snippet}`,
              ),
            ]
            if (partial) {
              lines.unshift("No message has all of those words. These have the most of them:")
            }
            if (unseen !== "") lines.push(unseen)
            else if (!complete) {
              lines.push("(There may be more; narrow the search to see other matches.)")
            }
            return { ...text(lines.join("\n")), details: { hits, messages } }
          },
        }),
        defineTool({
          name: "list_channels",
          // Described to the model only once it loads it (`load_tools`), as `read_channel` is.
          deferred: true,
          description:
            "List the channels and direct messages of this team that everyone who reads this thread may read, with the one this thread is in marked.",
          parameters: Type.Object({}),
          execute: async () => {
            try {
              const [all, own] = await Promise.all([readable(), here()])
              if (all.length === 0) return text("There are no channels everyone here may read.")
              const lines = await Promise.all(
                all.map(
                  async (one) =>
                    `${await named.place(one)} (${one.id})${one.private && one.kind === "channel" ? ", private" : ""}${
                      one.id === own ? ", this thread is in it" : ""
                    }${one.description === "" ? "" : `: ${one.description}`}`,
                ),
              )
              return text(lines.join("\n"))
            } catch (error) {
              return refused(error)
            }
          },
        }),
        defineTool({
          name: "read_channel",
          deferred: true,
          description: `Read what was said in a channel or direct message: its latest messages, newest first, ${PAGE} at a time (pass "before" to read further back), or with "thread" one message and the replies under it, oldest first (pass "after" for more). Without "channel" it reads the one this thread is in. Only places everyone who reads this thread may read.`,
          parameters: Type.Object({
            channel: Type.Optional(
              Type.String({ description: "#name or id. Leave out for the one this thread is in." }),
            ),
            thread: Type.Optional(
              Type.String({ description: "A message's id: read it and the replies under it." }),
            ),
            before: Type.Optional(
              Type.Number({ description: "Messages before this number, the [n] of a message." }),
            ),
            after: Type.Optional(
              Type.Number({ description: "With thread: replies after this number." }),
            ),
            limit: Type.Optional(Type.Number({ minimum: 1, maximum: MAX_PAGE })),
          }),
          execute: async (args) => {
            try {
              const place = await placeOf(args.channel)
              const where = await named.place(place)
              const limit = Math.max(1, Math.min(Math.trunc(args.limit ?? PAGE), MAX_PAGE))
              if (args.thread !== undefined) {
                const found = await bb.call(channels.thread, {
                  workspaceId: thread.workspaceId,
                  channelId: place.id,
                  messageId: args.thread,
                  limit,
                  ...(args.after === undefined ? {} : { after: args.after }),
                })
                const lines = [
                  `A thread in ${where}, oldest first:`,
                  ...(args.after === undefined ? [await line(found.root)] : []),
                  ...(await Promise.all(found.replies.map(line))),
                ]
                if (found.more) {
                  lines.push(`(More replies: after=${found.replies.at(-1)?.n ?? 0}.)`)
                }
                return text(lines.join("\n"))
              }
              const page = await bb.call(channels.messages, {
                workspaceId: thread.workspaceId,
                channelId: place.id,
                limit,
                ...(args.before === undefined ? {} : { before: args.before }),
              })
              if (page.messages.length === 0) return text(`Nothing more was said in ${where}.`)
              const lines = [
                `${where}, newest first:`,
                ...(await Promise.all(page.messages.map(line))),
              ]
              if (page.more) lines.push(`(Older: before=${page.messages.at(-1)!.n}.)`)
              return text(lines.join("\n"))
            } catch (error) {
              return refused(error)
            }
          },
        }),
      ],
      sections: [
        section(
          "history",
          () =>
            "The threads of this workspace are separate, and what was said in another thread or in a channel is not in front of you. When the user refers to something you do not see here or in your memory, search for it with the `search_history` tool before saying you do not know. `read_channel` reads a channel or a direct message and the threads in it, `list_channels` lists them; both, like the search, reach only what everyone who reads this thread may read.",
        ),
      ],
    })
  },
})
