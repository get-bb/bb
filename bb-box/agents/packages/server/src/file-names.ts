// The name a file is saved under: the one it was uploaded or sent with, cleaned, or one made up
// from what it is. It travels in `Content-Disposition`, never in a link's path.

/** The most characters a name keeps. */
export const MAX_FILE_NAME_CHARS = 200;

/** Characters no name keeps: controls, and the marks that turn text around (`gpj.exe`). */
const UNSEEN = /[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

/**
 * A name as a file may be saved under, or undefined where nothing is left of it: spaces run
 * together, control characters dropped, each `/` and `\` made `_` (only the name is kept, never
 * a folder), no dot, space or `_` at either end, and at most `MAX_FILE_NAME_CHARS` characters,
 * its extension kept when it is cut.
 */
export function cleanFileName(raw: string): string | undefined {
  const cleaned = raw
    .normalize("NFC")
    .replace(/\s+/gu, " ")
    .replace(UNSEEN, "")
    .replace(/[/\\]/g, "_")
    .replace(/^[\s._]+|[\s._]+$/gu, "");
  if (cleaned === "") return undefined;
  const chars = Array.from(cleaned);
  if (chars.length <= MAX_FILE_NAME_CHARS) return cleaned;
  const dot = cleaned.lastIndexOf(".");
  const extension = dot > 0 ? Array.from(cleaned.slice(dot)) : [];
  const kept = extension.length > 0 && extension.length <= 16 ? extension : [];
  return (
    chars
      .slice(0, MAX_FILE_NAME_CHARS - kept.length)
      .join("")
      .trimEnd() + kept.join("")
  );
}

/** The extension a type is saved with, where it has a plain one. */
function extensionOf(mimeType: string): string {
  const type = mimeType.toLowerCase().split(";")[0]!.trim();
  const named: Record<string, string> = {
    "image/jpeg": ".jpg",
    "image/svg+xml": ".svg",
    "text/plain": ".txt",
    "text/markdown": ".md",
    "application/octet-stream": "",
  };
  if (type in named) return named[type]!;
  const subtype = type.split("/")[1] ?? "";
  return /^[a-z0-9]{1,10}$/.test(subtype) ? `.${subtype}` : "";
}

/** The name to save a file under: its own, cleaned, or `stem` with the extension of its type. */
export const nameToSave = (
  name: string | undefined,
  stem: string,
  mimeType: string,
): string =>
  (name === undefined ? undefined : cleanFileName(name)) ??
  `${stem}${extensionOf(mimeType)}`;

/** A name as RFC 8187 writes it: UTF-8, and every byte but a few plain ones as `%XX`. */
const extended = (name: string) =>
  encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/**
 * `Content-Disposition` for a file named `name` (as `nameToSave` gives it): `filename*` with the
 * name itself, and `filename` with only plain ASCII for whatever does not read the first.
 */
export function contentDisposition(
  disposition: "inline" | "attachment",
  name: string,
): string {
  const plain = name.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  return `${disposition}; filename="${plain}"; filename*=UTF-8''${extended(name)}`;
}
