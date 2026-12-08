import { mkdir, open, rm, stat, truncate } from "node:fs/promises";
import { join } from "node:path";

export interface SpoolPage {
  text: string;
  offset: number;
  nextOffset: number;
  size: number;
}

export interface ScriptSpool {
  cut(jobId: string, bytes: number): Promise<void>;
  append(jobId: string, text: string, room: number): Promise<number>;
  read(jobId: string, offset: number, maxBytes: number): Promise<SpoolPage>;
  remove(jobId: string): Promise<void>;
}

const CONTINUATION = 0b1000_0000;
const CONTINUATION_MASK = 0b1100_0000;

function isContinuation(byte: number | undefined): boolean {
  return byte !== undefined && (byte & CONTINUATION_MASK) === CONTINUATION;
}

function sequenceLength(lead: number): number {
  if (lead < 0x80) {
    return 1;
  }
  if (lead >= 0xf0) {
    return 4;
  }
  return lead >= 0xe0 ? 3 : 2;
}

export function wholeCharacters(bytes: Uint8Array, atEnd: boolean): Uint8Array {
  let start = 0;
  while (start < bytes.length && isContinuation(bytes[start])) {
    start += 1;
  }
  let end = bytes.length;
  if (!atEnd) {
    let lead = end - 1;
    while (lead > start && isContinuation(bytes[lead])) {
      lead -= 1;
    }
    const first = bytes[lead];
    if (first !== undefined && lead + sequenceLength(first) > end) {
      end = lead;
    }
  }
  return bytes.subarray(start, Math.max(start, end));
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

export function createScriptSpool(directory: string): ScriptSpool {
  const pathOf = (jobId: string): string =>
    join(directory, `${jobId.replace(/[^\w-]/gu, "_")}.log`);

  async function sizeOf(jobId: string): Promise<number> {
    try {
      return (await stat(pathOf(jobId))).size;
    } catch (error) {
      if (isMissing(error)) {
        return 0;
      }
      throw error;
    }
  }

  return {
    async cut(jobId, bytes) {
      if ((await sizeOf(jobId)) > bytes) {
        await truncate(pathOf(jobId), bytes);
      }
    },

    async append(jobId, text, room) {
      const encoded = new TextEncoder().encode(text);
      const kept =
        encoded.length <= room
          ? encoded
          : wholeCharacters(encoded.subarray(0, Math.max(0, room)), false);
      if (kept.length === 0) {
        return 0;
      }
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const file = await open(pathOf(jobId), "a", 0o600);
      try {
        await file.write(kept);
      } finally {
        await file.close();
      }
      return kept.length;
    },

    async read(jobId, offset, maxBytes) {
      const size = await sizeOf(jobId);
      const from = Math.min(Math.max(0, Math.floor(offset)), size);
      const length = Math.min(Math.max(0, Math.floor(maxBytes)), size - from);
      if (length === 0) {
        return { text: "", offset: from, nextOffset: from, size };
      }
      const file = await open(pathOf(jobId), "r");
      try {
        const buffer = new Uint8Array(length);
        const { bytesRead } = await file.read(buffer, 0, length, from);
        const read = buffer.subarray(0, bytesRead);
        const whole = wholeCharacters(read, from + bytesRead >= size);
        const start = from + (whole.byteOffset - read.byteOffset);
        return {
          text: new TextDecoder().decode(whole),
          offset: start,
          nextOffset: start + whole.length,
          size,
        };
      } finally {
        await file.close();
      }
    },

    async remove(jobId) {
      await rm(pathOf(jobId), { force: true });
    },
  };
}
