import { z } from "zod";

const chromeIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_.:/-]+$/u, "chrome ids use letters, digits and _.:/-");

const sfSymbolSchema = z
  .string()
  .min(1)
  .max(96)
  .regex(/^[a-z0-9.]+$/u, "an SF Symbol name is lowercase dotted words");

const chromeLabelSchema = z.string().min(1).max(200);

export const chromeFrameSchema = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().nonnegative().max(1024),
    height: z.number().finite().nonnegative().max(1024),
  })
  .strict();

export type ChromeFrame = z.infer<typeof chromeFrameSchema>;

const chromeMenuLeafSchema = z
  .object({
    id: chromeIdSchema,
    label: chromeLabelSchema,
    symbol: sfSymbolSchema.optional(),
    destructive: z.boolean().optional(),
    disabled: z.boolean().optional(),
    selected: z.boolean().optional(),
  })
  .strict();

const chromeMenuEntrySchema = chromeMenuLeafSchema
  .extend({
    children: z.array(chromeMenuLeafSchema).max(64).optional(),
  })
  .strict();

export type ChromeMenuEntry = z.infer<typeof chromeMenuEntrySchema>;

const chromeMenuSectionSchema = z
  .object({ entries: z.array(chromeMenuEntrySchema).max(64) })
  .strict();

export type ChromeMenuSection = z.infer<typeof chromeMenuSectionSchema>;

export const chromeItemSchema = z
  .object({
    id: chromeIdSchema,
    label: chromeLabelSchema,
    symbol: sfSymbolSchema,
    frame: chromeFrameSchema,
    hidden: z.boolean(),
    disabled: z.boolean().optional(),
    menu: z.array(chromeMenuSectionSchema).max(16).optional(),
  })
  .strict();

export type ChromeItem = z.infer<typeof chromeItemSchema>;

export const chromeSnapshotSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    colorScheme: z.enum(["light", "dark"]),
    items: z.array(chromeItemSchema).max(16),
  })
  .strict();

export type ChromeSnapshot = z.infer<typeof chromeSnapshotSchema>;

export const actionSheetSchema = z
  .object({
    id: chromeIdSchema,
    title: z.string().max(200).optional(),
    message: z.string().max(1000).optional(),
    entries: z.array(chromeMenuLeafSchema).min(1).max(32),
  })
  .strict();

export type ActionSheet = z.infer<typeof actionSheetSchema>;

export const chromeActivateEventSchema = z
  .object({
    type: z.literal("chrome-activate"),
    revision: z.number().int().nonnegative(),
    itemId: chromeIdSchema,
    entryId: chromeIdSchema.optional(),
  })
  .strict();

export const actionSheetResultEventSchema = z
  .object({
    type: z.literal("action-sheet-result"),
    id: chromeIdSchema,
    entryId: chromeIdSchema.nullable(),
  })
  .strict();
