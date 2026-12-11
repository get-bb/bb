import { z } from "zod";

export const NATIVE_REQUEST_TIMEOUT_MESSAGE = "native request timed out";

export const HAPTIC_KINDS = [
  "selection",
  "impact-light",
  "impact-medium",
  "impact-heavy",
  "success",
  "warning",
  "error",
] as const;

export const hapticKindSchema = z.enum(HAPTIC_KINDS);
export type HapticKind = z.infer<typeof hapticKindSchema>;

export const httpUrlSchema = z.string().refine((value) => {
  try {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}, "url must be http or https");

export const sharePayloadSchema = z
  .object({
    title: z.string().max(200).optional(),
    text: z.string().max(4000).optional(),
    url: httpUrlSchema.optional(),
  })
  .strict()
  .refine(
    (value) => value.text !== undefined || value.url !== undefined,
    "A share needs text or a url",
  );

export type BridgeSharePayload = z.infer<typeof sharePayloadSchema>;

export function parseBridgeSharePayload(
  value: unknown,
): BridgeSharePayload | null {
  const parsed = sharePayloadSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
