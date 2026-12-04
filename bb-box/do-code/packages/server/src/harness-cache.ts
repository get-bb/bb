/**
 * How long pi-durable keeps what it read in memory once nothing uses it: a conversation's
 * context not at all, a document for a second.
 *
 * It holds each for ten minutes by default. A server holds many threads and stores, each
 * reading its own SQLite file, where reading again is cheap: memory is the scarcer of the two.
 *
 * Documents are kept for a second rather than not at all: with none kept, a sub-thread's status
 * as its parent lists it did not follow its approval request (plugins/test/subthreads.test.ts).
 * What is dropped is read again from SQLite when it is next needed.
 */
export const HARNESS_CACHE = {
  contextRetentionMs: 0,
  documentRetentionMs: 1_000,
} as const;
