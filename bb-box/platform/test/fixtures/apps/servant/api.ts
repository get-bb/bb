/**
 * The servant fixture's API: an app other backends call (as Machines is for Do Code), for the
 * tests of one backend calling another (backend-calls.test.ts). `use` is held by apps calling
 * as themselves too; `people` and `admin` are not.
 */
import { defineApi, mutation, query, s, topic } from "@bb-box/app-kit";

const seen = s.object({
  id: s.optional(s.string()),
  name: s.optional(s.string()),
  role: s.optional(s.string()),
  app: s.string(),
  via: s.string(),
});

export const servantApi = defineApi({
  name: "test.bb.servant",
  permissions: {
    use: { title: "Use the servant", grantedTo: "member", apps: true },
    people: { title: "Talk to the servant", grantedTo: "member" },
    admin: { title: "Run the servant", grantedTo: "owner" },
  },
  operations: {
    whoami: query({ permission: "use", input: s.object({}), output: seen }),
    // Held `ms`; answers how many calls to it were held at once, at most, while it was.
    wait: mutation({
      permission: "use",
      input: s.object({ ms: s.integer() }),
      output: s.object({ peak: s.integer() }),
    }),
    // Publishes on `jobs/<key>`, answering the event's position.
    poke: mutation({
      permission: "use",
      input: s.object({ key: s.string() }),
      output: s.object({ position: s.string() }),
    }),
    exit: mutation({
      permission: "use",
      input: s.object({}),
      output: s.object({}),
    }),
    // Calls the client's `bounce` back (the client's loop, backend-calls.test.ts).
    bounce: mutation({
      permission: "use",
      input: s.object({ depth: s.integer() }),
      output: s.object({ depth: s.integer(), ended: s.string() }),
    }),
    say: mutation({
      permission: "use",
      input: s.object({}),
      output: s.object({}),
    }),
    people: query({ permission: "people", input: s.object({}), output: seen }),
    admin: mutation({ permission: "admin", input: s.object({}), output: seen }),
    secret: query({
      permission: "use",
      visibility: "private",
      input: s.object({}),
      output: s.object({}),
    }),
  },
  topics: {
    // Keyed `<app>.<anything>`: the servant says yes only to that app, calling as itself.
    jobs: topic({
      permission: "use",
      keyed: true,
      keys: "ask",
      events: { poked: s.object({ n: s.integer() }) },
    }),
    // Keyed by a member's id: that member's only, and no backend's.
    mine: topic({
      permission: "use",
      keyed: true,
      keys: "own",
      events: { noted: s.object({}) },
    }),
    news: topic({
      permission: "people",
      keyed: false,
      events: { said: s.object({ n: s.integer() }) },
    }),
  },
});
