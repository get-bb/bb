/**
 * Unpacks an app's `.tgz` into a folder of its own (docs/installing-apps.md, "Installing and
 * replacing", step 1), with Node's zlib and the tar reader below: no native module, nothing for
 * the package's build to leave out.
 *
 * It streams: the archive is read as it arrives and each file written as it is read, so a large
 * app costs disk, not memory. There is no limit on the size of an archive, of what it unpacks to,
 * or on how many files it holds: only the owner installs, and the owner is trusted. A mistaken
 * upload costs disk, which removing the version gives back.
 *
 * Only files and folders come out. Refused, each with one sentence naming the entry: a link of
 * any kind (symbolic or hard), an absolute path, a path with `..`, anything else that is not a
 * file or a folder (a device, a pipe), a name with a control character or a `\`, an entry that
 * appears twice. And refused for the archive as a whole: one that is not gzip or not tar, one
 * that ends in the middle of an entry, an upload that stopped before it had all arrived, a disk
 * that filled. What was written by then is the caller's to remove (installs.ts removes it).
 *
 * The archive holds the app's folder at its top (`app.json` there, `./` in front or not), or
 * inside one folder as `npm pack` makes it (`package/app.json`): `folder` in the answer is the
 * one that holds `app.json`.
 *
 * Read: ustar and old tar headers, the `prefix` field, GNU long names (`L`) and pax headers
 * (`x`: `path` and `size`; `g` is skipped). A file keeps whether it can be run (any `x` bit
 * makes it 0755, else 0644); owners, times and other modes are not kept.
 */
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";

export class UnpackRefused extends Error {}

const refuse = (sentence: string): never => {
  throw new UnpackRefused(sentence);
};

const notTgz = "The file is not a tar archive packed with gzip (.tgz).";
const stopped =
  "The upload stopped before the whole archive had arrived. Nothing was installed.";

/** Bytes as they come from a stream, taken a number at a time. */
class Bytes {
  private readonly queue: Buffer[] = [];
  private queued = 0;
  private ended = false;
  private readonly source: AsyncIterator<Buffer>;

  constructor(source: AsyncIterator<Buffer>) {
    this.source = source;
  }

  private async more() {
    if (this.ended) return false;
    const next = await this.source.next();
    if (next.done === true) {
      this.ended = true;
      return false;
    }
    this.queue.push(next.value);
    this.queued += next.value.length;
    return true;
  }

  private take(n: number) {
    const parts: Buffer[] = [];
    let left = n;
    while (left > 0) {
      const head = this.queue[0]!;
      if (head.length <= left) {
        parts.push(this.queue.shift()!);
        left -= head.length;
      } else {
        parts.push(head.subarray(0, left));
        this.queue[0] = head.subarray(left);
        left = 0;
      }
    }
    this.queued -= n;
    return parts.length === 1 ? parts[0]! : Buffer.concat(parts);
  }

  /** `n` bytes, or fewer if the stream ended first. */
  async read(n: number) {
    while (this.queued < n && (await this.more()));
    return this.take(Math.min(n, this.queued));
  }

  /** `n` bytes as they come, a piece at a time; fewer if the stream ended first. */
  async *pieces(n: number) {
    let left = n;
    while (left > 0) {
      if (this.queued === 0 && !(await this.more())) return;
      const piece = this.take(Math.min(left, this.queue[0]!.length));
      left -= piece.length;
      yield piece;
    }
  }

  /** Reads to the end, keeping nothing. */
  async drain() {
    while (await this.more()) this.take(this.queued);
  }
}

const text = (block: Uint8Array, from: number, length: number) => {
  const field = block.subarray(from, from + length);
  const end = field.indexOf(0);
  return new TextDecoder().decode(end === -1 ? field : field.subarray(0, end));
};

/** A numeric field: octal text, or base-256 when its first byte has the top bit. */
const number = (block: Uint8Array, from: number, length: number) => {
  const field = block.subarray(from, from + length);
  if ((field[0]! & 0x80) !== 0) {
    let value = field[0]! & 0x7f;
    for (const byte of field.subarray(1)) value = value * 256 + byte;
    return value;
  }
  const digits = text(block, from, length).trim();
  if (digits === "") return 0;
  if (!/^[0-7]+$/.test(digits)) return Number.NaN;
  return parseInt(digits, 8);
};

const isZero = (block: Uint8Array) => block.every((byte) => byte === 0);

/** pax records: `<length> <key>=<value>\n`, one after another. */
const paxRecords = (data: Uint8Array) => {
  const records = new Map<string, string>();
  let at = 0;
  while (at < data.length) {
    const space = data.indexOf(0x20, at);
    if (space === -1) break;
    const length = Number(new TextDecoder().decode(data.subarray(at, space)));
    if (!Number.isInteger(length) || length <= space - at) break;
    const record = new TextDecoder().decode(
      data.subarray(space + 1, at + length - 1),
    );
    const equals = record.indexOf("=");
    if (equals > 0)
      records.set(record.slice(0, equals), record.slice(equals + 1));
    at += length;
  }
  return records;
};

/** An entry's name as parts, or the sentence that refuses it. */
const partsOf = (name: string): string[] => {
  if (name === "") return refuse("An entry of the archive has no name.");
  // Control characters (a NUL included) and `\`: no portable name has them.
  if (
    [...name].some(
      (c) => c === "\\" || c.charCodeAt(0) < 0x20 || c === "\u007f",
    )
  ) {
    return refuse(
      `"${JSON.stringify(name).slice(1, -1)}" in the archive has a control character or a "\\" in its name.`,
    );
  }
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) {
    return refuse(`"${name}" in the archive is an absolute path.`);
  }
  const parts = name.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.includes("..")) {
    return refuse(
      `"${name}" in the archive leads out of its folder with "..".`,
    );
  }
  return parts;
};

/** Whether a write failed because there is no room left. */
const full = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOSPC" || code === "EDQUOT";
};

/** Reads the tar entries from `bytes` and writes each into `into` as it comes. */
const writeEntries = async (bytes: Bytes, into: string) => {
  let longName: string | undefined;
  let pax = new Map<string, string>();
  let last: string | undefined;
  const seen = new Map<string, "file" | "folder">();
  for (;;) {
    const header = await bytes.read(512);
    if (header.length === 0 && last !== undefined) break;
    if (header.length < 512) {
      return refuse(
        last === undefined && header.length === 0
          ? notTgz
          : "The archive ends in the middle of a header.",
      );
    }
    if (isZero(header)) break;
    // The checksum counts the header with its own field as spaces.
    let sum = 0;
    for (let i = 0; i < 512; i++)
      sum += i >= 148 && i < 156 ? 0x20 : header[i]!;
    if (number(header, 148, 8) !== sum) {
      return refuse(
        last === undefined ? notTgz : `The archive is damaged after "${last}".`,
      );
    }
    const type = String.fromCharCode(header[156]!);
    const magic = text(header, 257, 6);
    const prefix = magic.startsWith("ustar") ? text(header, 345, 155) : "";
    const headerName = text(header, 0, 100);
    const name =
      pax.get("path") ??
      longName ??
      (prefix === "" ? headerName : `${prefix}/${headerName}`);
    const paxSize = pax.get("size");
    const size =
      paxSize !== undefined && /^\d+$/.test(paxSize)
        ? Number(paxSize)
        : number(header, 124, 12);
    if (!Number.isSafeInteger(size) || size < 0) {
      return refuse(`"${name}" in the archive has no readable size.`);
    }
    const padding = (512 - (size % 512)) % 512;
    /** The entry's data, whole: only for the small headers that describe the next entry. */
    const whole = async () => {
      const data = await bytes.read(size);
      if (data.length < size)
        refuse(`The archive ends in the middle of "${name}".`);
      await bytes.read(padding);
      return data;
    };
    // Headers that describe the next entry.
    if (type === "L") {
      const data = await whole();
      longName = text(data, 0, data.length);
      continue;
    }
    if (type === "x") {
      pax = paxRecords(await whole());
      continue;
    }
    if (type === "g") {
      await whole();
      continue;
    }
    longName = undefined;
    pax = new Map();
    if (type === "1" || type === "2" || type === "K") {
      return refuse(
        `"${name}" in the archive is a link: an app's folder may hold only files and folders.`,
      );
    }
    const kind =
      type === "0" || type === "\0" || type === "7"
        ? ("file" as const)
        : type === "5"
          ? ("folder" as const)
          : undefined;
    if (kind === undefined) {
      return refuse(
        `"${name}" in the archive is not a file or a folder (a device, a pipe, or another kind of entry).`,
      );
    }
    const parts = partsOf(name);
    last = name;
    if (parts.length === 0) {
      if (kind === "file")
        refuse(`"${name}" in the archive is a file with no name.`);
      await whole();
      continue;
    }
    const key = parts.join("/");
    // A folder named twice is the same folder; a file named twice is two files in one place.
    if (seen.has(key) && (seen.get(key) === "file" || kind === "file")) {
      refuse(`"${name}" appears twice in the archive.`);
    }
    seen.set(key, kind);
    const target = join(into, ...parts);
    const misplaced = () =>
      refuse(
        `"${name}" in the archive is inside, or in the place of, a file of the same name.`,
      );
    const noRoom = () =>
      refuse(`"${name}" could not be written: the disk is full.`);
    try {
      mkdirSync(
        kind === "folder" ? target : join(into, ...parts.slice(0, -1)),
        {
          recursive: true,
          mode: 0o755,
        },
      );
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOTDIR" || code === "EEXIST") misplaced();
      if (full(error)) noRoom();
      throw error;
    }
    if (kind === "folder") {
      await whole();
      continue;
    }
    const executable = (number(header, 100, 8) & 0o111) !== 0;
    let file;
    try {
      // `wx`: never through anything already there.
      file = await open(target, "wx", executable ? 0o755 : 0o644);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOTDIR" || code === "EEXIST" || code === "EISDIR")
        misplaced();
      if (full(error)) noRoom();
      throw error;
    }
    let written = 0;
    try {
      for await (const piece of bytes.pieces(size)) {
        await file.write(piece);
        written += piece.length;
      }
    } catch (error) {
      if (full(error)) noRoom();
      throw error;
    } finally {
      await file.close();
    }
    if (written < size) refuse(`The archive ends in the middle of "${name}".`);
    await bytes.read(padding);
  }
};

/**
 * Unpacks the `.tgz` that `archive` yields into `into`, a folder that does not exist yet, as it
 * arrives. Answers the folder that holds the app (`into`, or the one folder inside it). Throws
 * `UnpackRefused` with one sentence when the archive is refused or stops arriving.
 */
export const unpack = async (
  archive: AsyncIterable<Uint8Array>,
  into: string,
  signal?: AbortSignal,
) => {
  mkdirSync(into, { recursive: true, mode: 0o700 });
  /** Set when the upload itself failed, rather than what it carried. */
  let sourceFailed = false;
  const source = async function* () {
    try {
      for await (const chunk of archive) yield chunk;
    } catch (error) {
      sourceFailed = true;
      throw error;
    }
  };
  const gunzip = createGunzip();
  const piping = pipeline(source(), gunzip);
  // Whatever happens to the pipe is read below, through the gunzip stream's own end or error.
  piping.catch(() => undefined);
  const bytes = new Bytes(gunzip[Symbol.asyncIterator]());
  // Called off (the request it came with is gone): the reading stops where it is.
  const callOff = () => {
    sourceFailed = true;
    gunzip.destroy(new Error("called off"));
  };
  signal?.addEventListener("abort", callOff);
  try {
    await writeEntries(bytes, into);
    // What follows the end of the archive (padding, mostly) is read and dropped.
    await bytes.drain();
    await piping;
  } catch (error) {
    gunzip.destroy();
    if (sourceFailed) return refuse(stopped);
    if (error instanceof UnpackRefused) throw error;
    // zlib's own errors: not gzip, or gzip cut short.
    if (typeof (error as NodeJS.ErrnoException).code === "string") {
      const code = (error as NodeJS.ErrnoException).code!;
      if (code.startsWith("Z_") || code === "ERR_STREAM_PREMATURE_CLOSE")
        return refuse(sourceFailed ? stopped : notTgz);
    }
    throw error;
  } finally {
    signal?.removeEventListener("abort", callOff);
  }
  // The folder that holds app.json: the top, or the one folder there (`package/`).
  if (existsSync(join(into, "app.json"))) return { folder: into };
  const top = readdirSync(into);
  if (
    top.length === 1 &&
    statSync(join(into, top[0]!)).isDirectory() &&
    existsSync(join(into, top[0]!, "app.json"))
  ) {
    return { folder: join(into, top[0]!), stripped: top[0]! };
  }
  return { folder: into };
};
