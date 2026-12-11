import { z } from "zod";
import { shellToPageCoreEventSchema } from "./events.js";

export const chromeIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_.:/%-]+$/u, "chrome ids use letters, digits and _.:/%-");

const chromeActivateEventSchema = z
  .object({
    type: z.literal("chrome-activate"),
    revision: z.number().int().nonnegative(),
    itemId: chromeIdSchema,
    entryId: chromeIdSchema.optional(),
  })
  .strict();

const actionSheetResultEventSchema = z
  .object({
    type: z.literal("action-sheet-result"),
    id: chromeIdSchema,
    entryId: chromeIdSchema.nullable(),
  })
  .strict();

const shellToPageEventSchema = z.union([
  shellToPageCoreEventSchema,
  chromeActivateEventSchema,
  actionSheetResultEventSchema,
]);

export type ShellToPageEvent = z.infer<typeof shellToPageEventSchema>;

export function parseShellToPageEvent(value: unknown): ShellToPageEvent | null {
  const parsed = shellToPageEventSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
