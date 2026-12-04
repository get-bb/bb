/**
 * The prober fixture's API: an app other than Do Code that calls Machines from its backend, for
 * the tests (machines.test.ts). Served as `test.bb.prober` by `prober` and as `test.bb.other` by
 * `other`, the same backend.
 */
import { defineApi, mutation, s } from "@bb-box/app-kit";

export const proberApi = (name: string) =>
  defineApi({
    name,
    permissions: { use: { title: "Probe", grantedTo: "member" } },
    operations: {
      /** One Machines operation, for the caller or as this app itself, and what it answered. */
      call: mutation({
        permission: "use",
        input: s.object({
          op: s.string(),
          input: s.string(),
          asItself: s.boolean(),
        }),
        output: s.object({ answer: s.string() }),
      }),
      /** The cost of calls to Machines, measured from here. */
      measure: mutation({
        permission: "use",
        input: s.object({
          machine: s.string(),
          quiet: s.integer(),
          held: s.integer(),
        }),
        output: s.object({ report: s.string() }),
      }),
      /** A job printing a stored value in two halves, through Do Code's adapter and masker. */
      mask: mutation({
        permission: "use",
        input: s.object({
          machine: s.string(),
          home: s.string(),
          value: s.string(),
        }),
        output: s.object({
          output: s.string(),
          chunks: s.array(s.string()),
          polls: s.array(s.string()),
        }),
      }),
    },
  });
