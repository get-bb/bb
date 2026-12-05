/**
 * A person's Appearance: bb box drawn light, dark, or as their system is ("system", the default).
 * Theirs alone and the same on every device they sign in from, kept in the `appearance` table
 * (db.ts), one row for a choice of light or dark, none for the system's. Chosen in Settings
 * (`POST /shell/appearance`), read by the shell with `GET /shell/me`, and written into the
 * shell's page as it is served, so that its first paint is already as chosen
 * (docs/protocol/4-frames.md, "Light and dark").
 */
import type { DbShape } from "./db.ts";

export type Appearance = "light" | "dark" | "system";

export const isAppearance = (value: unknown): value is Appearance =>
  value === "light" || value === "dark" || value === "system";

/** The person's choice; "system" when they made none. */
export const appearanceOf = (db: DbShape, member: string): Appearance => {
  const choice = db.get<{ choice: string }>(
    "select choice from appearance where member = ?",
    member,
  )?.choice;
  return choice === "light" || choice === "dark" ? choice : "system";
};

/** Keeps the person's choice ("system" is kept as no row). */
export const keepAppearance = (
  db: DbShape,
  member: string,
  choice: Appearance,
) => {
  if (choice === "system")
    db.run("delete from appearance where member = ?", member);
  else
    db.run(
      "insert into appearance (member, choice) values (?, ?) on conflict (member) do update set choice = excluded.choice",
      member,
      choice,
    );
};

/**
 * The shell's page drawn as `appearance` says from its first paint: `data-theme` on <html>,
 * which the theme's styles turn into the color scheme (as `<Theme mode>` would once the script
 * runs), and the page's `color-scheme` for the canvas before the styles arrive. As the system
 * is, the page is left as built (`light dark`).
 */
export const shellPageAs = (html: string, appearance: Appearance) =>
  appearance === "system"
    ? html
    : html
        .replace(/<html\b/, `<html data-theme="${appearance}"`)
        .replace(
          /<meta name="color-scheme" content="[^"]*"/,
          `<meta name="color-scheme" content="${appearance}"`,
        );
