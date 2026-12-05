const encoder = new TextEncoder();

/** One server-sent event carrying `value` as JSON. */
export function encodeSse(value: unknown): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(value)}\n\n`);
}

/** A comment line: keeps proxies from closing an idle stream and is ignored by parsers. */
export const SSE_HEARTBEAT = encoder.encode(": keep-alive\n\n");

export const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-transform",
  "x-accel-buffering": "no",
} as const;

/** Where an event ends: a blank line, tolerating CRLF. At most four characters long. */
const EVENT_END = /\r?\n\r?\n/;

/** The last `count` characters of `pieces` joined, without joining them. */
function tail(pieces: readonly string[], count: number): string {
  let text = "";
  for (
    let index = pieces.length - 1;
    index >= 0 && text.length < count;
    index--
  ) {
    text = pieces[index]!.slice(-(count - text.length)) + text;
  }
  return text;
}

/**
 * Decode a `text/event-stream` body into the JSON values of its `data` events. Reads with a plain
 * stream reader, so it works with `fetch` in browsers and Node alike.
 */
export async function* readSse<T>(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<T> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  // What has come of the event being read, in the pieces it came in. A large event (a snapshot
  // of a long thread) arrives in many chunks: each chunk is searched for the event's end once,
  // and the pieces are joined once, when it has come, rather than once a chunk.
  let pending: string[] = [];
  // Its own, since `lastIndex` must hold across a `yield` while other streams are read.
  const ends = new RegExp(EVENT_END.source, "g");
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      const text = decoder.decode(value, { stream: true });
      if (text === "") continue;
      // `pending` holds no event end, so one can only begin in its last three characters.
      const carried = tail(pending, 3);
      if (!EVENT_END.test(carried + text)) {
        pending.push(text);
        continue;
      }
      pending.push(text);
      const buffer = pending.join("");
      pending = [];
      let start = 0;
      ends.lastIndex = buffer.length - text.length - carried.length;
      for (;;) {
        const match = ends.exec(buffer);
        if (match === null) break;
        const raw = buffer.slice(start, match.index);
        start = match.index + match[0].length;
        const data = raw
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(line.startsWith("data: ") ? 6 : 5))
          .join("\n");
        if (data !== "") yield JSON.parse(data) as T;
      }
      if (start < buffer.length) pending.push(buffer.slice(start));
    }
  } finally {
    // A consumer that stops early is done with the connection, not just with reading it.
    await reader.cancel().catch(() => {});
  }
}
