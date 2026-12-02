/** The keeper fixture's API: topics whose keys are a member's own, or asked about. */
import { defineApi, mutation, s, topic } from "@bb-next/app-kit";

const said = { said: s.object({ text: s.string() }) };

export const keeperApi = defineApi({
  name: "test.bb.keeper",
  permissions: { read: { title: "Read", grantedTo: "member" } },
  operations: {
    /** Lets a member read a key of `secret`, or stops letting them (and ends what they hold). */
    allow: mutation({
      permission: "read",
      input: s.object({ member: s.string(), key: s.string(), allowed: s.boolean() }),
      output: s.object({ ended: s.integer() }),
    }),
    say: mutation({
      permission: "read",
      input: s.object({ topic: s.string(), key: s.string(), text: s.string() }),
      output: s.object({ position: s.string() }),
    }),
    /** Ends the subscriptions to a key of everyone, or of one member. */
    end: mutation({
      permission: "read",
      input: s.object({ topic: s.string(), key: s.string(), member: s.optional(s.string()) }),
      output: s.object({ ended: s.integer() }),
    }),
    /** Long text: an input past the platform's 256 KB, which this operation allows. */
    long: mutation({
      permission: "read",
      maxInputBytes: 1536 * 1024,
      input: s.object({ text: s.string() }),
      output: s.object({ length: s.integer() }),
    }),
    /** How the backend answers when asked: after a delay, and yes as usual, or by failing. */
    behave: mutation({
      permission: "read",
      input: s.object({ delayMs: s.integer(), fail: s.boolean() }),
      output: s.object({}),
    }),
  },
  topics: {
    mine: topic({ permission: "read", keyed: true, keys: "own", events: said }),
    secret: topic({ permission: "read", keyed: true, keys: "ask", events: said }),
    open: topic({ permission: "read", keyed: true, events: said }),
  },
});
