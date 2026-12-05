import type { Json, TranscriptEntry } from "@bb-box/agents-protocol";
import type { EntryRecord } from "@earendil-works/pi-durable";

/** The longest text one block of a transcript entry is handed out with. */
export const TRANSCRIPT_TEXT_LIMIT = 32 * 1024;
/** The most a transcript entry's own data may take, as JSON, before it is left out. */
export const TRANSCRIPT_DATA_LIMIT = 16 * 1024;

const cut = (text: string): string =>
  text.length <= TRANSCRIPT_TEXT_LIMIT
    ? text
    : `${text.slice(0, TRANSCRIPT_TEXT_LIMIT)}\n[… ${text.length - TRANSCRIPT_TEXT_LIMIT} more characters left out]`;

type Block = Record<string, unknown>;

/** One content block, without what is opaque or heavy: signatures and the bytes of images. */
function block(value: unknown): Json {
  if (typeof value === "string") return cut(value);
  if (value === null || typeof value !== "object")
    return (value ?? null) as Json;
  const {
    thinkingSignature: _t,
    thoughtSignature: _s,
    textSignature: _x,
    ...rest
  } = value as Block;
  if (rest.type === "image") {
    const { data: _data, ...image } = rest;
    return { ...(image as Record<string, Json>), omitted: "the image's bytes" };
  }
  if (typeof rest.text === "string") rest.text = cut(rest.text);
  if (typeof rest.thinking === "string") rest.thinking = cut(rest.thinking);
  return rest as Json;
}

/** A pi-ai message as a transcript hands it out. */
function message(value: unknown): Json {
  if (value === null || typeof value !== "object") return null;
  const { content, details, ...rest } = value as Block;
  const out: Record<string, unknown> = { ...rest };
  if (typeof content === "string") out.content = cut(content);
  else if (Array.isArray(content)) out.content = content.map(block);
  if (details !== undefined) {
    const size = JSON.stringify(details)?.length ?? 0;
    out.details =
      size <= TRANSCRIPT_DATA_LIMIT
        ? details
        : { omitted: `${size} bytes of details` };
  }
  return out as Json;
}

/** One transcript entry, from what pi-durable keeps. */
export function transcriptEntry(entry: EntryRecord): TranscriptEntry {
  const messages = (entry.model ?? []).map(message);
  const first = entry.model?.[0] as { timestamp?: unknown } | undefined;
  const out: TranscriptEntry = {
    id: String(entry.id),
    kind: entry.kind,
    messages,
  };
  if (typeof first?.timestamp === "number") out.at = first.timestamp;
  if (entry.data !== undefined && entry.data !== null) {
    const size = JSON.stringify(entry.data)?.length ?? 0;
    out.data =
      size <= TRANSCRIPT_DATA_LIMIT
        ? (entry.data as Json)
        : { omitted: `${size} bytes` };
  }
  return out;
}
