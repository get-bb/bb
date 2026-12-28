import { defineService, method } from "@get-bb/plugin";
import { z } from "zod";

export const sourceSchema = z
  .object({
    kind: z.enum(["workspace", "host", "thread-storage"]),
    threadId: z.string().nullable(),
    environmentId: z.string().nullable(),
    projectId: z.string().nullable(),
    experimental_hostId: z.string().optional(),
  })
  .strict();

const fileSchema = z
  .object({ path: z.string().min(1), source: sourceSchema })
  .strict();

// The place is inside the source. bb checks it when the plugin reads or writes.
export const MonacoEditor = defineService("monaco-editor", {
  assets: method({
    output: z.object({ baseUrl: z.string(), expiresAtMs: z.number() }),
    access: "everyone",
    alias: "assets",
  }),
  read: method({
    input: fileSchema,
    output: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("text"),
        content: z.string(),
        sha256: z.string(),
        absolutePath: z.string(),
        relativePath: z.string(),
      }),
      z.object({ kind: z.literal("unsupported"), reason: z.string() }),
    ]),
    access: "everyone",
    alias: "read",
  }),
  tree: method({
    input: fileSchema,
    output: z.object({
      root: z.string(),
      entries: z.array(
        z.object({
          path: z.string(),
          kind: z.enum(["file", "directory"]),
        }),
      ),
      truncated: z.boolean(),
    }),
    access: "everyone",
    alias: "tree",
  }),
  write: method({
    input: fileSchema.extend({
      content: z.string(),
      expectedSha256: z.string().nullable(),
    }),
    output: z.discriminatedUnion("outcome", [
      z.object({ outcome: z.literal("written"), sha256: z.string() }),
      z.object({
        outcome: z.literal("conflict"),
        currentSha256: z.string().nullable(),
      }),
    ]),
    access: "everyone",
    alias: "write",
  }),
});
