/** The teller fixture's API: a topic it publishes on, and an operation it calls itself. */
import { defineApi, query, s, topic } from "@bb-box/app-kit";

export const tellerApi = defineApi({
  name: "test.bb.teller",
  permissions: {
    use: { title: "Use the teller", grantedTo: "member", apps: true },
  },
  operations: {
    ping: query({
      permission: "use",
      input: s.object({}),
      output: s.object({}),
    }),
  },
  topics: {
    ticks: topic({
      permission: "use",
      keyed: false,
      events: { tick: s.object({ n: s.integer() }) },
    }),
  },
});
