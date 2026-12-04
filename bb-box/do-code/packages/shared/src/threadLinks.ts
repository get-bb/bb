import { ThreadId, type ScopedThreadRef } from "./types/index.ts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const THREAD_LINK_PROTOCOL = "do-code-thread";
const THREAD_LINK_HREF_PREFIX = `${THREAD_LINK_PROTOCOL}://v1/`;

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

/** The id as written. Thread ids can hold percent escapes of their own, so it is not decoded. */
export function parseThreadLinkHref(href: string): ThreadId | null {
  if (!href.startsWith(THREAD_LINK_HREF_PREFIX)) return null;
  return Option.getOrNull(
    decodeThreadId(href.slice(THREAD_LINK_HREF_PREFIX.length)),
  );
}

export function percentDecodedThreadLinkId(
  threadId: ThreadId,
): ThreadId | null {
  try {
    const decoded = decodeURIComponent(threadId);
    return decoded === threadId
      ? null
      : Option.getOrNull(decodeThreadId(decoded));
  } catch {
    return null;
  }
}

export function resolveThreadLinkRef(
  source: ScopedThreadRef,
  refs: ReadonlyArray<ScopedThreadRef>,
): ScopedThreadRef | null {
  const decodedId = percentDecodedThreadLinkId(source.threadId);
  const ids =
    decodedId === null ? [source.threadId] : [source.threadId, decodedId];
  for (const threadId of ids) {
    const match = refs.find((ref) => ref.threadId === threadId);
    if (match) return match;
  }
  return null;
}

export function formatThreadLink(threadId: string, label: string): string {
  const cleaned = label
    .replace(/[[\]\\\r\n]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `[${cleaned || threadId}](${THREAD_LINK_HREF_PREFIX}${threadId})`;
}
