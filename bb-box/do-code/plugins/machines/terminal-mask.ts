/**
 * Keeping stored values out of what a terminal printed. A terminal's scroll-back is kept on
 * its machine and read by offset, by any number of readers, so nothing is remembered between
 * reads here. Each read is masked on its own in a way that keeps the offsets true:
 *
 * - a little of what came before the asked offset is read too, so a value that began before
 *   it is still found, and what is new of it is shown as its marker;
 * - an end that reads as the start of a value is not handed over yet: the read says it ends
 *   before it, and the next one begins there. If nothing follows for as long as the reader
 *   was willing to wait, it was not a value being printed and it is handed over.
 */
import type { Masker } from "../credentials/mask.ts";
import type { TerminalOutput } from "./contract.ts";

type Raw = (from: number, waitMs: number) => Promise<TerminalOutput>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
/**
 * How long a held end is waited on, whatever time the reader gave. A program that prints a value
 * prints the rest of it within moments; a person typing at a prompt does not. Waiting as long as
 * the reader would (15s for the front) held a typed character that begins a stored value until
 * the next key was pressed.
 */
export const HOLD_MS = 100;

/** A terminal's output travels as base64 of its bytes. */
const bytesOf = (base64: string): Uint8Array =>
  Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
const base64Of = (bytes: Uint8Array): string => {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
};

/** How many bytes at the end are the beginning of a character whose rest has not come. */
function cutCharacter(bytes: Uint8Array): number {
  for (let back = 1; back <= Math.min(3, bytes.length); back++) {
    const byte = bytes[bytes.length - back]!;
    if ((byte & 0xc0) === 0x80) continue;
    const length = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    return length > back ? back : 0;
  }
  return 0;
}

export async function readMasked(
  raw: Raw,
  mask: Masker,
  from: number,
  waitMs: number,
  now: () => number = Date.now,
): Promise<TerminalOutput> {
  const lead = Math.min(from, Math.max(0, mask.longest - 1) * 4);
  const until = now() + waitMs;
  let waited = false;
  for (;;) {
    const piece = await raw(from - lead, 0);
    if (piece.next <= from) {
      // Nothing new: wait for some, once, as the machine would have.
      if (waited || waitMs <= 0 || piece.exit !== null) {
        return { ...piece, offset: piece.next, data: "" };
      }
      const after = await raw(from, Math.max(0, until - now()));
      // It ended while it was waited on (closed, say): said as the machine said it. Read
      // again, a terminal that was closed is not there any more.
      if (after.exit !== null && after.next <= from) {
        return { ...after, offset: after.next, data: "" };
      }
      waited = true;
      continue;
    }
    const bytes = bytesOf(piece.data);
    const split = Math.min(bytes.length, Math.max(0, from - piece.offset));
    // A character cut in two by the end of what has been printed waits for its rest.
    const cut =
      piece.exit === null
        ? Math.min(cutCharacter(bytes), bytes.length - split)
        : 0;
    const freshBytes = bytes.subarray(split, bytes.length - cut);
    const beforeText = decoder.decode(bytes.subarray(0, split));
    const freshText = decoder.decode(freshBytes);
    const all = mask(beforeText + freshText);
    const offset = Math.max(from, piece.offset);
    let shown: Uint8Array;
    let tail: string;
    if (all === beforeText + freshText) {
      // No value in it: the bytes go as they came, whatever they are.
      shown = freshBytes;
      tail = freshText;
    } else {
      const before = mask(beforeText);
      let same = 0;
      while (same < before.length && before[same] === all[same]) same++;
      tail = all.slice(same);
      shown = encoder.encode(tail);
    }
    const keep = piece.exit === null ? mask.partial(tail) : 0;
    const held =
      keep === 0 ? 0 : encoder.encode(tail.slice(tail.length - keep)).length;
    const next = piece.next - cut - held;
    if (keep === 0 && cut === 0)
      return { ...piece, offset, data: base64Of(shown) };
    if (next > from) {
      return {
        ...piece,
        offset,
        data: base64Of(shown.subarray(0, shown.length - held)),
        next,
        exit: null,
      };
    }
    // All that is new may be the start of a value. Wait for what follows it.
    if (waitMs <= 0)
      return { ...piece, offset: from, data: "", next: from, exit: null };
    const more = await raw(piece.next, HOLD_MS);
    if (more.next <= piece.next) {
      // Nothing followed: it was no value. It goes as it came.
      return { ...piece, offset, data: base64Of(bytes.subarray(split)) };
    }
    waited = true;
  }
}
