/**
 * The one rule for a path in plain form (http/guard.ts checks every request with it; the shell
 * checks an app's own address with it, so that an address it shows loads again as it is):
 * starts with `/`; no `;`, `\`, `#`, `//`; no `.` or `..` segment; and no percent-escape of a
 * character that needs none (`%73hell` for `shell`).
 *
 * No Node import here: the shell is built from it too.
 */

/** A percent-escape of a letter, digit, `-`, `.`, `_` or `~`, which never need one. */
const needlessEscape =
  /%(2[DdEe]|3[0-9]|4[1-9A-Fa-f]|5[0-9Aa]|5[Ff]|6[1-9A-Fa-f]|7[0-9Aa]|7[Ee])/;

/** Whether `raw` (a path, with any query after `?`) has its path in plain form. */
export const isPlainPath = (raw: string) => {
  const end = raw.indexOf("?");
  const path = end < 0 ? raw : raw.slice(0, end);
  if (!path.startsWith("/") || /[;\\#]/.test(path) || path.includes("//"))
    return false;
  if (needlessEscape.test(path)) return false;
  try {
    return new URL(path, "http://platform").pathname === path;
  } catch {
    return false;
  }
};
