import { z } from "zod";
import { bridgeServersSchema, safeAreaInsetsSchema } from "./handshake.js";
import type { PageCapability } from "./messages.js";

export const INITIAL_PROMPT_MAX_LENGTH = 8000;

const bridgeResponseSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: z.unknown() }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);

const appPathSchema = z
  .string()
  .max(4096)
  .refine(
    (value) => value.startsWith("/") && !value.startsWith("//"),
    "path must start with a single /",
  );

const navigateEventSchema = z.strictObject({
  type: z.literal("navigate"),
  path: appPathSchema,
});
const sharedPromptEventSchema = z.strictObject({
  type: z.literal("shared-prompt"),
  text: z
    .string()
    .refine((text) => text.length <= INITIAL_PROMPT_MAX_LENGTH)
    .trim()
    .min(1),
});

const promptPrefix = "/?initialPrompt=";
const maxEncodedPromptLength = INITIAL_PROMPT_MAX_LENGTH * 9;
const legacyNavigationSchema = navigateEventSchema.extend({ path: z.string() });

function sharedPromptFromPath(path: string) {
  if (
    !path.startsWith(promptPrefix) ||
    path.length > promptPrefix.length + maxEncodedPromptLength ||
    path.includes("&") ||
    path.includes("#")
  )
    return null;
  try {
    const text = decodeURIComponent(
      path.slice(promptPrefix.length).replaceAll("+", " "),
    );
    return (
      sharedPromptEventSchema.safeParse({ type: "shared-prompt", text }).data ??
      null
    );
  } catch {
    return null;
  }
}

export function buildPageNavigationEvent(
  path: string,
  capabilities: readonly PageCapability[],
) {
  if (capabilities.includes("shared-prompt")) {
    const prompt = sharedPromptFromPath(path);
    if (prompt !== null) return prompt;
  }
  return navigateEventSchema.safeParse({ type: "navigate", path }).data ?? null;
}

export const shellToPageEventSchema = z.discriminatedUnion("type", [
  z
    .object({ type: z.literal("safe-area"), safeArea: safeAreaInsetsSchema })
    .strict(),
  z.object({ type: z.literal("resume") }).strict(),
  z
    .object({ type: z.literal("voice-level"), level: z.number().min(0).max(1) })
    .strict(),
  navigateEventSchema,
  sharedPromptEventSchema,
  z
    .object({ type: z.literal("servers"), servers: bridgeServersSchema })
    .strict(),
  z
    .object({
      type: z.literal("response"),
      id: z.string().min(1).max(64),
      response: bridgeResponseSchema,
    })
    .strict(),
]);

export type ShellToPageEvent = z.infer<typeof shellToPageEventSchema>;
export type BridgeResponse = z.infer<typeof bridgeResponseSchema>;

export function parseShellToPageEvent(value: unknown): ShellToPageEvent | null {
  const parsed = shellToPageEventSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  const legacy = legacyNavigationSchema.safeParse(value);
  return legacy.success ? sharedPromptFromPath(legacy.data.path) : null;
}
