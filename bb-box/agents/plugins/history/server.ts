import { definePlugin, fail, threads } from "@bb-box/agents-plugin";
import { readableFrom } from "@bb-box/agents-server";
import { defineTool, section, Type } from "@bb-box/agents-plugin/agent";
import type { TrustedServerApi } from "@bb-box/agents-plugin/trusted";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  type Hit,
  history,
  type Search,
  THREADS_SEARCHED,
  type ThreadSearch,
} from "./contract.ts";
import {
  entryText,
  hitLimit,
  matchedTerms,
  rank,
  searchTerms,
  snippet,
} from "./search.ts";

const PAGE_SIZE = 200;
/** Entries one thread reads for a search. Past it, the search says it did not look at everything. */
const SCAN_BUDGET = 10_000;
/** How many threads are asked at once. Each one asked may have to be loaded first. */
const ASKED_AT_ONCE = 6;

const when = (at: number | null) =>
  at === null ? "" : new Date(at).toISOString().slice(0, 10);

/** The query's words, or a refusal when it has none. */
function termsOf(query: string): string[] {
  const terms = searchTerms(query);
  if (terms.length === 0)
    fail("invalid", "Give at least one word to search for.");
  return terms;
}

/**
 * Lets a thread, and a person, search what was said in the other threads. Each
 * thread keeps its own transcript, so a search asks the threads one by one and reads the
 * transcripts as stored; there is no index to fall out of date. That is why it only asks the
 * most recently updated threads.
 */
export const historyPlugin = definePlugin({
  manifest: {
    id: "history",
    name: "History",
    description: `Search what was said in the other threads. Only the ${THREADS_SEARCHED} most recently updated threads are searched.`,
  },
  contracts: [history],
  server(bb: TrustedServerApi) {
    if (bb.realm === "app") {
      bb.implement(history.search, async ({ query, limit }, { caller }) => {
        const terms = termsOf(query);
        const most = hitLimit(limit);
        // The gateway lists what this caller may see, so a private thread of someone else is
        // never asked.
        const listed = await bb.call(threads.list, { scope: "all" });
        // A thread's agent writes what it finds into its thread, for everyone who reads that
        // thread. So it is not shown a private thread that some of them may not read, even when
        // the person it acts as may.
        const from = caller.thread;
        const db = bb.db;
        const shown: typeof listed.threads = [];
        for (const thread of listed.threads) {
          const closed = thread.private || thread.parentId !== null;
          if (from === null || !closed) shown.push(thread);
          else if (
            db !== null &&
            (await readableFrom(db as never, thread.id, from))
          ) {
            shown.push(thread);
          }
        }
        const others = shown
          // What is said in the thread that asks is already in front of its agent.
          .filter((thread) => thread.id !== caller.thread)
          // Most recently active first, so the search is spent where a match is likeliest to matter.
          .sort((a, b) => b.updatedAt - a.updatedAt);
        const asked = others.slice(0, THREADS_SEARCHED);

        const hits: Hit[] = [];
        let complete = asked.length === others.length;
        for (let at = 0; at < asked.length; at += ASKED_AT_ONCE) {
          const found = await Promise.all(
            asked.slice(at, at + ASKED_AT_ONCE).map(async (thread) => {
              try {
                return await bb.call(history.searchThread, {
                  threadId: thread.id,
                  query,
                  limit: most,
                });
              } catch (error) {
                // One thread that cannot answer must not hide what the others found.
                bb.log.warn("A thread could not be searched", {
                  threadId: thread.id,
                  error: error instanceof Error ? error.message : String(error),
                });
                return null;
              }
            }),
          );
          for (const result of found) {
            if (result === null || !result.complete) complete = false;
            if (result !== null) hits.push(...result.hits);
          }
        }
        const ranked = rank(hits, terms.length, most);
        return {
          hits: ranked.hits,
          complete: complete && ranked.complete,
          partial: ranked.partial,
          searched: asked.length,
          skipped: others.length - asked.length,
        } satisfies Search;
      });
      return;
    }

    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;

    bb.implement(
      history.searchThread,
      async ({ query, limit }): Promise<ThreadSearch> => {
        const terms = termsOf(query);
        const harness = await bb.harness();
        if (harness === null)
          return { hits: [], complete: true, partial: false };
        const [info, root] = await Promise.all([
          thread.info(),
          harness.root(BACKGROUND_CONTEXT),
        ]);

        const hits: Hit[] = [];
        let scanned = 0;
        let complete = true;
        let cursor: Parameters<typeof root.entries>[2];
        do {
          if (scanned >= SCAN_BUDGET) {
            complete = false;
            break;
          }
          const page = await root.entries(
            {},
            PAGE_SIZE,
            cursor,
            BACKGROUND_CONTEXT,
          );
          scanned += page.items.length;
          for (const entry of page.items) {
            const said = entryText(entry);
            if (said === undefined) continue;
            const found = matchedTerms(said.text, terms);
            if (found.length === 0) continue;
            hits.push({
              threadId: thread.id,
              threadTitle: info.title,
              messageId: String(entry.id),
              role: said.role,
              at: said.at ?? null,
              snippet: snippet(said.text, found),
              matched: found.length,
            });
          }
          cursor = page.next;
        } while (cursor !== undefined);
        const ranked = rank(hits, terms.length, hitLimit(limit));
        return { ...ranked, complete: complete && ranked.complete };
      },
    );

    const text = (value: string) => ({
      output: [{ type: "text" as const, text: value }],
    });
    bb.agent.extend({
      tools: [
        defineTool({
          name: "search_history",
          description: `Look through what was said in the other threads of this workspace that the person you are answering may see. Finds messages containing all the given words, or failing that the ones with the most of them. Only the ${THREADS_SEARCHED} most recently updated threads are searched, so an old thread may be missed. Use it when the user refers to something that is not in this thread or in your memory.`,
          parameters: Type.Object({
            query: Type.String({
              description: 'Words to find. Quote a "whole phrase".',
            }),
          }),
          execute: async (args) => {
            let found: Search;
            try {
              // Runs as the thread's creator, so it finds what they may see.
              found = await bb.call(history.search, { query: args.query });
            } catch (error) {
              return {
                ...text(error instanceof Error ? error.message : String(error)),
                isError: true,
              };
            }
            const { hits, complete, partial, skipped } = found;
            const unseen =
              skipped === 0
                ? ""
                : `(${skipped} less recently updated ${skipped === 1 ? "thread was" : "threads were"} not searched.)`;
            if (hits.length === 0) {
              return text(
                ["Nothing in the other threads matches that.", unseen]
                  .join(" ")
                  .trim(),
              );
            }
            const lines = hits.map(
              (hit) =>
                `thread ${hit.threadId} "${hit.threadTitle}", message ${hit.messageId}, ${when(hit.at)} ${
                  hit.role === "user" ? "user" : "agent"
                }: ${hit.snippet}`,
            );
            if (partial) {
              lines.unshift(
                "No message has all of those words. These have the most of them:",
              );
            }
            if (unseen !== "") lines.push(unseen);
            else if (!complete) {
              lines.push(
                "(There may be more; narrow the search to see other matches.)",
              );
            }
            return { ...text(lines.join("\n")), details: { hits } };
          },
        }),
      ],
      sections: [
        section(
          "history",
          () =>
            "The threads of this workspace are separate, and what was said in another thread is not in front of you. When the user refers to something you do not see here or in your memory, search for it with the `search_history` tool before saying you do not know.",
        ),
      ],
    });
  },
});
