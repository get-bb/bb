import { defineService, event, method } from "@get-bb/plugin";
import { z } from "zod";

const swatchSchema = z
  .object({
    canvas: z.string().nullable(),
    sidebar: z.string().nullable(),
    card: z.string().nullable(),
    primary: z.string().nullable(),
    accent: z.string().nullable(),
    foreground: z.string().nullable(),
    fontSans: z.string().nullable(),
    fontMono: z.string().nullable(),
  })
  .strict();

const themeSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    light: swatchSchema.nullable(),
    dark: swatchSchema.nullable(),
  })
  .strict();

export const catalogSchema = z
  .object({
    activeThemeId: z.string().nullable(),
    themes: z.array(themeSchema),
    revision: z.number().int().nonnegative(),
  })
  .strict();

export const ThemePreview = defineService("theme-preview", {
  themeCatalog: method({
    input: z.object({}).strict(),
    output: catalogSchema,
    alias: "themeCatalog",
  }),
  setTheme: method({
    input: z.object({ themeId: z.string().min(1) }).strict(),
    output: catalogSchema,
    alias: "setTheme",
  }),
  changed: event(z.object({ revision: z.number(), at: z.number() }), {
    alias: "theme-preview:changed",
  }),
});

export type ThemeSwatch = z.infer<typeof swatchSchema>;
