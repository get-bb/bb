/**
 * The Agents API: threads with a chat agent in them. Agents has no frontend of its own; agents-ui
 * and any other app use it through this contract.
 */
import { defineApi, mutation, query, s, topic } from "@bb-next/app-kit";

const id = s.string();
/** ISO 8601. */
const time = s.string();
/**
 * Made by the client, so that a retry lands once. Used again with other input, it is
 * `RequestIdReused`.
 */
const requestId = s.string({ minLength: 8, maxLength: 100 });

const person = s.object({ id, name: s.string() });

export const thread = s.object({
  id,
  title: s.string(),
  createdBy: person,
  createdAt: time,
  updatedAt: time,
  /** How many messages the thread holds. */
  messages: s.integer({ minimum: 0 }),
  /** `working` while the agent is writing or has messages waiting. */
  state: s.enum(["idle", "working"]),
});

export const message = s.object({
  id,
  thread: id,
  /** 1, 2, 3... within the thread, given when the message is accepted. */
  seq: s.integer({ minimum: 1 }),
  author: s.oneOf(
    s.object({ kind: s.literal("member"), id, name: s.string() }),
    s.object({ kind: s.literal("agent") }),
  ),
  text: s.string(),
  state: s.enum(["writing", "done", "failed"]),
  /** A member's message: the `requestId` it was sent with, so its sender can match it. */
  requestId: s.optional(requestId),
  /** Goes up by one every time the message changes. */
  rev: s.integer({ minimum: 1 }),
  createdAt: time,
});

export const agentsApi = defineApi({
  name: "app.bb.agents",
  permissions: {
    read: { title: "Read threads", grantedTo: "member" },
    write: { title: "Start threads and send messages", grantedTo: "member" },
  },
  operations: {
    "threads.list": query({
      permission: "read",
      input: s.object({
        /** The `next` of the page before. */
        before: s.optional(s.string()),
        limit: s.optional(s.integer({ minimum: 1, maximum: 100 })),
      }),
      output: s.object({ threads: s.array(thread), next: s.optional(s.string()) }),
    }),
    "threads.get": query({
      permission: "read",
      input: s.object({ thread: id }),
      output: thread,
      errors: ["UnknownThread"],
    }),
    "messages.list": query({
      permission: "read",
      input: s.object({
        thread: id,
        /** A `seq`: the messages before it. */
        before: s.optional(s.integer({ minimum: 1 })),
        limit: s.optional(s.integer({ minimum: 1, maximum: 200 })),
      }),
      output: s.object({ messages: s.array(message) }),
      errors: ["UnknownThread"],
    }),
    "threads.create": mutation({
      permission: "write",
      input: s.object({ title: s.optional(s.string({ maxLength: 200 })), requestId }),
      output: thread,
      errors: ["RequestIdReused"],
    }),
    "messages.send": mutation({
      permission: "write",
      input: s.object({
        thread: id,
        text: s.string({ minLength: 1, maxLength: 20_000 }),
        requestId,
      }),
      output: s.object({ message }),
      errors: ["UnknownThread", "RequestIdReused"],
    }),
  },
  topics: {
    thread: topic({
      permission: "read",
      keyed: true,
      events: {
        /**
         * A message is new, or changed as a whole. `cut` is set when its text was too long for one
         * event and has been shortened: read the message again, and take its text even if its
         * `rev` is the same.
         */
        message: s.object({ message, cut: s.optional(s.boolean()) }),
        /** `text` was added to the end of message `id` (at `seq`), which is now at `rev`. */
        text: s.object({
          id,
          seq: s.integer({ minimum: 1 }),
          rev: s.integer({ minimum: 1 }),
          text: s.string(),
        }),
      },
    }),
    threads: topic({
      permission: "read",
      keyed: false,
      events: { changed: s.object({ thread: id }) },
    }),
  },
});

export type AgentsApi = typeof agentsApi;
