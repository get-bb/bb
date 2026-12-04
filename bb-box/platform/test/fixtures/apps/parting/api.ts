/** The parting fixture's API: notes a frame leaves, and a call that waits to be released. */
import { defineApi, mutation, query, s } from "@bb-box/app-kit";

export const partingApi = defineApi({
  name: "test.bb.parting",
  permissions: { use: { title: "Use the parting app", grantedTo: "member" } },
  operations: {
    note: mutation({
      permission: "use",
      input: s.object({ text: s.string() }),
      output: s.object({}),
    }),
    notes: query({
      permission: "use",
      input: s.object({}),
      output: s.object({ notes: s.array(s.string()) }),
    }),
    hold: mutation({
      permission: "use",
      input: s.object({}),
      output: s.object({}),
    }),
    release: mutation({
      permission: "use",
      input: s.object({}),
      output: s.object({}),
    }),
  },
});
