import { z } from "zod/mini";

export const usageSignInStartOutputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("code"),
    sessionId: z.string().check(z.minLength(1)),
    url: z.url(),
  }),
  z.object({
    kind: z.literal("device"),
    sessionId: z.string().check(z.minLength(1)),
    url: z.url(),
    userCode: z.string().check(z.minLength(1)),
    intervalMs: z.number().check(z.int(), z.positive()),
  }),
]);
export const usageSignInFinishOutputSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending") }),
  z.object({ status: z.literal("complete") }),
  z.object({
    status: z.literal("error"),
    message: z.string().check(z.minLength(1)),
  }),
]);

export type UsageSignInStart = z.infer<typeof usageSignInStartOutputSchema>;
export type UsageSignInFinish = z.infer<typeof usageSignInFinishOutputSchema>;
