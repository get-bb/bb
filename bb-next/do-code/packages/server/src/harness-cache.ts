/**
 * How long pi-durable keeps what it read in memory once nothing uses it: a conversation's
 * context not at all, a document for a second.
 *
 * It holds each for ten minutes by default, with a timer that it unreferences where it can, and
 * assumes that where it cannot (Cloudflare) it keeps none. On Workers with `nodejs_compat` a
 * timer can be unreferenced, so it keeps one, and a Durable Object with a timer pending can
 * neither hibernate nor be unloaded: every request to a thread or a workspace kept it in memory,
 * and billed, for the next ten minutes. A workspace asked something every few minutes, by threads
 * looking in on background commands, was billed around the clock.
 *
 * Documents are kept for a second rather than not at all: with none kept, a sub-thread's status
 * as its parent lists it did not follow its approval request (plugins/test/subthreads.test.ts).
 * What is dropped is read again from SQLite when it is next needed.
 */
export const HARNESS_CACHE = { contextRetentionMs: 0, documentRetentionMs: 1_000 } as const
