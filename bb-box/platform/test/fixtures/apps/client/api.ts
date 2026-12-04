/**
 * The client fixture's API: a backend that calls the servant's (as Do Code calls Machines), for
 * backend-calls.test.ts. The tests call it with a frame token, and it calls on.
 */
import { defineApi, mutation, query, s } from "@bb-box/app-kit";

const outcome = s.object({
  /** The servant's answer, as JSON. */
  output: s.optional(s.string()),
  error: s.optional(
    s.object({ name: s.string(), message: s.string(), status: s.integer() }),
  ),
});

export const clientApi = defineApi({
  name: "test.bb.client",
  permissions: {
    use: { title: "Use the client", grantedTo: "member" },
    bounce: { title: "Bounce a call back", grantedTo: "member", apps: true },
  },
  operations: {
    // Calls a servant operation: for the caller it serves (`as: "caller"`), for `member`, or as
    // itself with no member (`as: "none"`).
    relay: mutation({
      permission: "use",
      input: s.object({
        op: s.string(),
        input: s.object({
          ms: s.optional(s.integer()),
          key: s.optional(s.string()),
        }),
        as: s.string(),
        member: s.optional(s.string()),
      }),
      output: outcome,
    }),
    // `n` calls to the servant's `whoami`, one after another: the median and slowest, in ms.
    cost: mutation({
      permission: "use",
      input: s.object({ n: s.integer() }),
      output: s.object({ median: s.number(), p95: s.number() }),
    }),
    // `n` calls to the servant's `wait` at once, each held `ms`: how many the servant held at
    // once, at most, and how many failed.
    together: mutation({
      permission: "use",
      input: s.object({ n: s.integer(), ms: s.integer() }),
      output: s.object({ peak: s.integer(), failed: s.integer() }),
    }),
    // Follows the servant's `jobs/<key>` (or `news`) as this app.
    follow: mutation({
      permission: "use",
      input: s.object({ topic: s.string(), key: s.optional(s.string()) }),
      output: outcome,
    }),
    // What following has heard: events, `onGone`s, and the servant's states.
    heard: query({
      permission: "use",
      input: s.object({}),
      output: s.object({
        events: s.array(s.object({ type: s.string(), n: s.integer() })),
        gone: s.integer(),
        states: s.array(s.string()),
      }),
    }),
    // Requests with this backend's token that the platform must refuse: from another `Host`,
    // through a proxy, a subscribe naming a member.
    probe: mutation({
      permission: "use",
      input: s.object({ what: s.string(), member: s.optional(s.string()) }),
      output: s.object({ status: s.integer(), name: s.string() }),
    }),
    // A call to the servant's `whoami` for a member, its body begun (`slowStart`, once the
    // platform has its head) and finished later (`slowEnd`, with the platform's answer).
    // Calls the servant's `bounce`, which calls this again, and so on: a loop between two
    // backends. Answers how deep it went, and what ended it.
    bounce: mutation({
      permission: "bounce",
      input: s.object({ depth: s.integer() }),
      output: s.object({ depth: s.integer(), ended: s.string() }),
    }),
    // This start's `BB_APP_TOKEN`, so a test can speak as the client itself.
    token: query({
      permission: "use",
      input: s.object({}),
      output: s.object({ token: s.string() }),
    }),
    slowStart: mutation({
      permission: "use",
      input: s.object({ member: s.string() }),
      output: s.object({}),
    }),
    slowEnd: mutation({
      permission: "use",
      input: s.object({}),
      output: s.object({
        status: s.integer(),
        name: s.string(),
        message: s.string(),
      }),
    }),
  },
});
