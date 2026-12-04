// do-code: a project, or a repository, is drawn as its monogram alone, in a neutral tint.
function normalizeProjectName(projectName: string): string {
  return projectName.normalize("NFKC").trim();
}

/** The one or two letters a project is drawn as where it has no icon. */
export function projectMonogram(projectName: string): string {
  const words =
    normalizeProjectName(projectName).match(/[\p{L}\p{N}]+/gu) ?? [];
  const firstWord = words[0];
  if (!firstWord) return "PR";

  const glyphs = Array.from(firstWord);
  const first = glyphs[0] ?? "P";
  const second =
    glyphs.slice(1).find((glyph) => /\p{N}/u.test(glyph)) ??
    (words.length > 1 ? Array.from(words.at(-1) ?? "")[0] : glyphs.at(-1)) ??
    first;
  return Array.from(`${first}${second}`.toUpperCase()).slice(0, 2).join("");
}
