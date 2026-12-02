/** The Hello API: the proof app's whole contract with the platform. */
import { defineApi, mutation, query, s, topic } from "@bb-next/app-kit";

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
    count: query({ permission: "read", input: empty, output: s.object({ value: s.integer() }) }),
    increment: mutation({
      permission: "read",
      input: empty,
      output: s.object({ value: s.integer() }),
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
          count: s.integer(),
          increment: s.integer(),
          "internal.stats": s.integer(),
        }),
        raw: s.object({ open: s.integer(), closed: s.integer() }),
      }),
    }),
  },
  topics: {
    counter: topic({
      permission: "read",
      keyed: false,
      events: { count: s.object({ value: s.integer() }) },
    }),
  },
  raw: {
    // A WebSocket that echoes, GET /echo/ticks (a server-sent event a second), and
    // /echo/request (answers what it received).
    "/echo": { permission: "read", visibility: "private" },
  },
});

export type HelloApi = typeof helloApi;
