import { defineService, method } from "@get-bb/plugin";
import type { ComposerDraftReplacement } from "@get-bb/plugin/ui";
import { z } from "zod";

const mentionSchema = z.intersection(
  z.object({
    from: z.number().int().nonnegative(),
    to: z.number().int().nonnegative(),
    label: z.string(),
  }),
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("thread"),
      threadId: z.string(),
      projectId: z.string().optional(),
    }),
    z.object({ kind: z.literal("project"), projectId: z.string() }),
    z.object({ kind: z.literal("section"), sectionId: z.string() }),
    z.object({
      kind: z.literal("path"),
      path: z.string(),
      source: z.enum(["workspace", "thread-storage"]),
      entryKind: z.enum(["file", "directory"]),
    }),
    z.object({
      kind: z.literal("command"),
      trigger: z.enum(["/", "$"]),
      name: z.string(),
      source: z.enum(["skill", "command"]),
      origin: z.enum(["builtin", "project", "user"]),
      argumentHint: z.string().nullable(),
    }),
    z.object({ kind: z.literal("attachment"), path: z.string() }),
    z.object({
      kind: z.literal("plugin"),
      pluginId: z.string(),
      provider: z.string(),
      id: z.string(),
      icon: z.string().nullable().optional(),
    }),
  ]),
);

const draftSchema = z
  .object({
    text: z.string(),
    mentions: z.array(mentionSchema).readonly(),
  })
  .strict();

function validMentionRanges(prompt: z.infer<typeof draftSchema>): boolean {
  return prompt.mentions.every(
    (mention) => mention.to > mention.from && mention.to <= prompt.text.length,
  );
}

export const attachmentSchema = z.union([
  z
    .object({
      type: z.enum(["localImage", "localFile"]),
      path: z.string(),
      name: z.string(),
      sizeBytes: z.number().nonnegative().optional(),
      mimeType: z.string().optional(),
      sourceProjectId: z.string().optional(),
      hostId: z.never().optional(),
    })
    .passthrough(),
  z
    .object({
      type: z.enum(["localImage", "localFile"]),
      path: z.string(),
      name: z.string(),
      sizeBytes: z.number().nonnegative().optional(),
      mimeType: z.string().optional(),
      sourceProjectId: z.never().optional(),
      hostId: z.string(),
    })
    .passthrough(),
]);

export const promptSchema = draftSchema
  .extend({
    attachments: z.array(attachmentSchema).readonly().optional(),
  })
  .refine(
    validMentionRanges,
    "Mention range must be within prompt text",
  ) satisfies z.ZodType<ComposerDraftReplacement>;

export const promptScopeSchema = z.enum(["thread", "project", "global"]);
export type PromptScope = z.infer<typeof promptScopeSchema>;

const snippetSchema = z
  .object({
    text: z.string(),
    highlights: z.array(z.tuple([z.number().int(), z.number().int()])),
  })
  .strict();
export type PromptSnippet = z.infer<typeof snippetSchema>;

export const promptTitleSchema = z
  .string()
  .trim()
  .max(120)
  .transform((title) => title || null)
  .nullable();

const starredPromptSchema = z
  .object({
    kind: z.literal("starred"),
    title: z.string().nullable(),
    titleSnippet: snippetSchema.nullable(),
    id: z.string(),
    prompt: promptSchema,
    snippet: snippetSchema,
    createdAt: z.number(),
    lastUsedAt: z.number().nullable(),
  })
  .strict();
export type StarredPromptRow = z.infer<typeof starredPromptSchema>;

const recentPromptSchema = z
  .object({
    kind: z.literal("recent"),
    id: z.string(),
    prompt: promptSchema,
    snippet: snippetSchema,
    createdAt: z.number(),
    projectId: z.string(),
    projectName: z.string().nullable(),
    threadId: z.string(),
    starredId: z.string().nullable(),
  })
  .strict();
export type RecentPromptRow = z.infer<typeof recentPromptSchema>;

const promptRowSchema = z.discriminatedUnion("kind", [
  starredPromptSchema,
  recentPromptSchema,
]);
export type PromptRow = z.infer<typeof promptRowSchema>;

export const searchPromptsInputSchema = z
  .object({
    query: z.string(),
    scope: promptScopeSchema,
    projectId: z.string().min(1).nullable(),
    threadId: z.string().min(1).nullable(),
    composer: z.enum(["new-thread", "follow-up"]),
    waitForHistory: z.boolean().optional().default(true),
    refreshHistory: z.boolean().optional().default(true),
  })
  .strict();
export type SearchPromptsInput = z.infer<typeof searchPromptsInputSchema>;

export const PromptLibrary = defineService("prompt-library", {
  search: method({
    access: "own",
    input: searchPromptsInputSchema,
    output: z
      .object({
        prompts: z.array(promptRowSchema),
        loading: z.boolean(),
        historyError: z.string().nullable(),
      })
      .strict(),
    alias: "search",
  }),
  star: method({
    access: "own",
    input: z
      .object({
        title: promptTitleSchema.optional().default(null),
        prompt: draftSchema.refine(
          validMentionRanges,
          "Mention range must be within prompt text",
        ),
      })
      .strict(),
    output: z.object({ id: z.string() }).strict(),
    alias: "star",
  }),
  setTitle: method({
    access: "own",
    input: z
      .object({ id: z.string().min(1), title: promptTitleSchema })
      .strict(),
    output: z.object({ id: z.string(), title: z.string().nullable() }).strict(),
    alias: "setTitle",
  }),
  unstar: method({
    access: "own",
    input: z.object({ id: z.string().min(1) }).strict(),
    output: z.object({ unstarred: z.boolean() }).strict(),
    alias: "unstar",
  }),
  markUsed: method({
    access: "own",
    input: z.object({ id: z.string().min(1) }).strict(),
    alias: "markUsed",
  }),
  recordInsertion: method({ access: "own", alias: "recordInsertion" }),
});
