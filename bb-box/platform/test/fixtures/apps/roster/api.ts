/** The roster fixture's API: what its backend learns of the workspace's members. */
import { defineApi, mutation, query, s } from "@bb-box/app-kit";

const member = s.object({
  id: s.string(),
  name: s.string(),
  email: s.string(),
  role: s.enum(["owner", "member"]),
});

export const rosterApi = defineApi({
  name: "test.bb.roster",
  permissions: { read: { title: "Read", grantedTo: "member" } },
  operations: {
    members: query({
      permission: "read",
      input: s.object({}),
      output: s.object({ members: s.array(member) }),
    }),
    /** Starts following removals from a cursor ("0", or one it saved), or stops. */
    follow: mutation({
      permission: "read",
      input: s.object({
        after: s.optional(s.string()),
        stop: s.optional(s.boolean()),
      }),
      output: s.object({}),
    }),
    /** Starts following who joined from a cursor ("0", or one it saved), or stops. */
    joins: mutation({
      permission: "read",
      input: s.object({
        after: s.optional(s.string()),
        stop: s.optional(s.boolean()),
      }),
      output: s.object({}),
    }),
    seen: query({
      permission: "read",
      input: s.object({}),
      output: s.object({
        removed: s.array(s.string()),
        cursor: s.string(),
        joined: s.array(s.string()),
        joinedCursor: s.string(),
      }),
    }),
  },
});
