const MAX_TITLE_LENGTH = 300;
const TITLE_MARKUP = /\*\*|__|\x60|^[*_]|[*_]$/g;
const LINE_SUFFIX =
  /(?:#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?|:\d+(?::\d+)?(?:-\d+)?)$/;

function sameUrl(text: string, url: string): boolean {
  try {
    return new URL(text).href === url;
  } catch {
    return false;
  }
}

export function sourceTitle(
  label: string | null,
  type: "link" | "file",
  target: string,
): string | null {
  const title = (label ?? "")
    .replace(/\s+/g, " ")
    .replace(TITLE_MARKUP, "")
    .trim();
  if (title.length === 0 || title.length > MAX_TITLE_LENGTH) return null;
  if (title === target) return null;
  if (type === "link") return sameUrl(title, target) ? null : title;
  const bare = title.replace(LINE_SUFFIX, "").replace(/^\.\//, "");
  if (bare === target || target.endsWith("/" + bare)) return null;
  if (target.endsWith("\\" + bare.replaceAll("/", "\\"))) return null;
  return title;
}
