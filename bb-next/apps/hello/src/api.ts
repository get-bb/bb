/** The Hello API: the proof app's whole contract with the platform. */
import { defineApi, mutation, query, s } from "@bb-next/app-kit";

const empty = s.object({});

export const helloApi = defineApi({
  name: "app.bb.hello",
  permissions: {
    read: { title: "Read greetings", grantedTo: "member" },
    admin: { title: "Change the greeting", grantedTo: "owner" },
  },
  operations: {
    whoami: query({
      permission: "read",
      input: empty,
      output: s.object({ name: s.string(), role: s.enum(["owner", "member"]) }),
    }),
    greeting: query({
      permission: "read",
      input: empty,
      output: s.object({ greeting: s.string() }),
    }),
    greet: mutation({
      permission: "admin",
      input: s.object({ greeting: s.string({ minLength: 1, maxLength: 80 }) }),
      output: s.object({ greeting: s.string() }),
      errors: ["TooRude"],
    }),
    "internal.stats": query({
      visibility: "private",
      permission: "read",
      input: empty,
      output: s.object({
        pid: s.integer(),
        calls: s.object({
          whoami: s.integer(),
          greeting: s.integer(),
          greet: s.integer(),
          "internal.stats": s.integer(),
        }),
      }),
    }),
  },
});

export type HelloApi = typeof helloApi;
