// Pictures a reply shows. An agent writes `![what it shows](/path/to/shot.png)` and the web app
// asks for that file (`readMedia`). The file is on a machine, which may be stopped or gone by
// the time somebody reads the thread, so a reply's pictures are copied into the thread's own
// blobs when the reply is made, and are there for as long as the thread is.
import { mediaTypeOf } from "./contract.ts";

/** The most pictures of one reply that are kept. */
export const MAX_PICTURES_PER_REPLY = 20;

/** Where a picture is kept among a thread's blobs, by its path on the machine. */
export const pictureKey = (path: string): string =>
  `media/${encodeURIComponent(path)}`;

/** Whether a path starts at the root, so that it names the same file whatever the thread works on. */
export const isAbsolute = (path: string): boolean =>
  path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);

const IMAGE =
  /!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g;

/**
 * The files a reply's Markdown shows as pictures, as paths on a machine, each once and in the
 * order they are written. Left out: addresses a browser loads itself, and anything whose name is
 * not a picture's.
 */
export function picturesNamedIn(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(IMAGE)) {
    let source = (match[1] ?? match[2] ?? "").trim();
    if (/^file:\/\//i.test(source))
      source = source.replace(/^file:\/\/(localhost)?/i, "");
    else if (
      /^[A-Za-z][A-Za-z0-9+.-]*:/.test(source) &&
      !/^[A-Za-z]:[\\/]/.test(source)
    )
      continue;
    if (source.startsWith("//")) continue;
    // What follows `#` or `?` says nothing about which file it is, as the web app reads it.
    source = source.replace(/[?#].*$/, "");
    try {
      source = decodeURIComponent(source);
    } catch {
      // Written with a `%` that is not an escape: the path is as it stands.
    }
    if (
      source === "" ||
      mediaTypeOf(source) === undefined ||
      found.includes(source)
    )
      continue;
    found.push(source);
    if (found.length === MAX_PICTURES_PER_REPLY) break;
  }
  return found;
}
