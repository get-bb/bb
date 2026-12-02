/** The door fixture's API: what the open-route tests ask its backend for with a member's token. */
import { defineApi, mutation, query, s } from "@bb-next/app-kit";

export const doorApi = defineApi({
  name: "test.bb.door",
  permissions: { read: { title: "Use the door", grantedTo: "member" } },
  operations: {
    /** Links this backend signed, to things it serves on its open route `/pictures`. */
    links: query({
      permission: "read",
      input: s.object({}),
      output: s.object({
        picture: s.string(),
        page: s.string(),
        script: s.string(),
        echo: s.string(),
        untyped: s.string(),
        unsigned: s.string(),
        publicUrl: s.string(),
        openUrl: s.string(),
      }),
    }),
    /** Where to send the browser to sign in at "another site", which comes back to `/oauth`. */
    "oauth.start": mutation({
      permission: "read",
      input: s.object({ provider: s.string() }),
      output: s.object({ url: s.string() }),
    }),
    "oauth.status": query({
      permission: "read",
      input: s.object({}),
      output: s.object({ connected: s.boolean(), cookieSeen: s.boolean() }),
    }),
  },
});
