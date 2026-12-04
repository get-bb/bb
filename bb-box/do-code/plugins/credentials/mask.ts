/**
 * Keeping stored values out of what is read. A value that appears in text is replaced by a
 * marker naming it, `‹NAME›`, so that a command that prints its environment or a file that was
 * read does not put a credential in front of the model, in the transcript, or before anyone
 * else looking at the thread.
 *
 * This stops an accident. It does not stop a command that sets out to send a value somewhere,
 * or one that prints it in another shape (base64, reversed, a character at a time).
 */

/** A value shorter than this is not masked: it would be found in ordinary words. */
export const MIN_MASKED_CHARS = 6;

/** Something that must not be read, and the name it is replaced by. */
export type Secret = { name: string; value: string };

export type Masker = {
  /** `text` with every stored value replaced by its marker. */
  (text: string): string;
  /** The length of the longest value: the most of a stream's end that may be the start of one. */
  readonly longest: number;
  /** How many characters at the end of `text` could be the beginning of a value cut short. */
  partial(text: string): number;
  /** How many values it looks for. */
  readonly count: number;
};

/** A masker for output that arrives in pieces. */
export type StreamMasker = {
  /** Take a piece, and give back what is safe to show so far. */
  push(chunk: string): string;
  /** The output has ended: give back what was held. */
  flush(): string;
};

export const marker = (name: string) => `‹${name}›`;

/**
 * What is looked for in a file item: its whole content where that appears as it is, and the
 * value of each `KEY=value` line of a file that reads like a dotenv file. A line or a word of
 * any other file is too much to hide: half of a config file is ordinary text.
 */
export function fileSecrets(path: string, content: string): Secret[] {
  const found: Secret[] = [{ name: path, value: content.replace(/\s+$/, "") }];
  for (const line of content.split(/\r?\n/)) {
    const match =
      /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (match === null) continue;
    let value = match[2]!;
    const quoted = /^(["'])(.*)\1$/.exec(value);
    if (quoted !== null) value = quoted[2]!;
    found.push({ name: `${path}:${match[1]!}`, value });
  }
  return found;
}

/** A masker for these values. The longest is replaced first, so one that holds another wins. */
export function masker(secrets: readonly Secret[]): Masker {
  const seen = new Set<string>();
  const wanted = secrets
    .filter(({ value }) => {
      if (value.length < MIN_MASKED_CHARS || seen.has(value)) return false;
      seen.add(value);
      return true;
    })
    .sort((a, b) => b.value.length - a.value.length);
  const mask = (text: string): string => {
    let out = text;
    for (const { name, value } of wanted) {
      if (out.includes(value)) out = out.split(value).join(marker(name));
    }
    return out;
  };
  const partial = (text: string): number => {
    let most = 0;
    for (const { value } of wanted) {
      // The earliest place in the end of the text from which the rest reads as the value's start.
      const from = Math.max(0, text.length - (value.length - 1));
      for (
        let at = text.indexOf(value[0]!, from);
        at !== -1;
        at = text.indexOf(value[0]!, at + 1)
      ) {
        if (text.length - at <= most) break;
        if (value.startsWith(text.slice(at))) {
          most = text.length - at;
          break;
        }
      }
    }
    return most;
  };
  return Object.assign(mask, {
    longest: wanted[0]?.value.length ?? 0,
    count: wanted.length,
    partial,
  });
}

/**
 * Mask output as it arrives. A value may be cut in two by where one piece ends and the next
 * begins, so the end of what has come so far is held back whenever it reads as the start of a
 * value: at most the longest value less one character, and nothing at all when the end could
 * not be one, which is nearly always. What is held is masked together with the next piece.
 */
export function streamMasker(mask: Masker): StreamMasker {
  let held = "";
  return {
    push(chunk) {
      if (mask.count === 0) return chunk;
      const text = mask(held + chunk);
      const keep = mask.partial(text);
      held = text.slice(text.length - keep);
      return text.slice(0, text.length - keep);
    },
    flush() {
      const rest = mask(held);
      held = "";
      return rest;
    },
  };
}

/**
 * A masker for a line of the audit log. A line's input is JSON, so a value is also looked for
 * as it is written inside a JSON string (a file's content has line breaks, which are written
 * `\n` there); and the input is cut at a length and ended with "…", so the start of a value
 * left at the cut is taken out with it.
 */
export function auditMasker(
  secrets: readonly Secret[],
): (text: string) => string {
  const mask = masker(
    secrets.flatMap((one) => {
      const written = JSON.stringify(one.value).slice(1, -1);
      return written === one.value
        ? [one]
        : [one, { name: one.name, value: written }];
    }),
  );
  return (text) => {
    if (!text.endsWith("…")) return mask(text);
    const done = mask(text.slice(0, -1));
    return `${done.slice(0, done.length - mask.partial(done))}…`;
  };
}
