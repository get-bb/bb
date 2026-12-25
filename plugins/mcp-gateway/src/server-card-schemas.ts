import { z } from "zod";

export const serverPreviewSchema = z.strictObject({
  name: z.string(),
  title: z.string().nullable(),
  version: z.string().nullable(),
  description: z.string().nullable(),
  icon: z.string().nullable(),
  website: z.string().nullable(),
  repository: z.string().nullable(),
  keyHeaders: z.array(z.string()),
  remotes: z.array(z.strictObject({ type: z.string(), url: z.string() })),
  cardUrl: z.string(),
  publishedBy: z.string().nullable(),
  source: z.enum(["address", "catalog", "inline"]),
});
export type ServerPreview = z.infer<typeof serverPreviewSchema>;

export const previewInputSchema = z.strictObject({
  url: z.string().min(1).max(2048),
  reach: z.enum(["person", "agent"]),
});
export const previewOutputSchema = z.strictObject({
  preview: serverPreviewSchema.nullable(),
  skipped: z.enum(["not_public"]).nullable(),
});
export type PreviewOutput = z.infer<typeof previewOutputSchema>;
