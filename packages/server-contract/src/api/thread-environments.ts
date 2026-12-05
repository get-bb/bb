import { threadEnvironmentLinkOriginSchema } from "@bb/domain";
import { z } from "zod";

export const threadEnvironmentLinkSchema = z
  .object({
    environmentId: z.string().min(1),
    origin: threadEnvironmentLinkOriginSchema,
    linkedAt: z.number().int(),
  })
  .strict();
export type ThreadEnvironmentLink = z.infer<typeof threadEnvironmentLinkSchema>;

export const threadEnvironmentLinksResponseSchema = z
  .object({ environments: z.array(threadEnvironmentLinkSchema) })
  .strict();
export type ThreadEnvironmentLinksResponse = z.infer<
  typeof threadEnvironmentLinksResponseSchema
>;

export const attachThreadEnvironmentRequestSchema = z
  .object({ environmentId: z.string().min(1) })
  .strict();
export type AttachThreadEnvironmentRequest = z.infer<
  typeof attachThreadEnvironmentRequestSchema
>;
