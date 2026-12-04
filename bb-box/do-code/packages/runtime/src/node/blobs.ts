import { createHash } from "node:crypto";
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  BlobMetadata,
  BlobObject,
  BlobStore,
  ReceivedBlob,
} from "../index.ts";

const META_SUFFIX = ".meta.json";

/**
 * The most bytes a segment is written in as itself. A file's name may be 255 bytes, and the
 * sidecar's and a write's temporary names are longer than the object's.
 */
const MAX_SEGMENT_BYTES = 180;
/** Begins a segment written as a hash of itself: `encodeURIComponent` never writes `%h`. */
const HASHED = "%h";

/**
 * One path segment per key segment, encoded so no key can leave the root or collide with
 * metadata. A segment too long to be a file's name (a file's own name, escaped twice) is written
 * as a hash of itself, and its key is read back from the sidecar.
 */
function encodeKey(key: string): string {
  return key
    .split("/")
    .map((segment) => {
      const encoded = encodeURIComponent(segment).replaceAll(".", "%2E");
      if (encoded === "") return "%00";
      if (encoded.length <= MAX_SEGMENT_BYTES) return encoded;
      return HASHED + createHash("sha256").update(segment).digest("hex");
    })
    .join("/");
}

/** The key a path is of, or undefined where a segment of it was hashed. */
function decodeKey(path: string): string | undefined {
  const segments = path.split("/");
  if (segments.some((segment) => segment.startsWith(HASHED))) return undefined;
  return segments
    .map((segment) => (segment === "%00" ? "" : decodeURIComponent(segment)))
    .join("/");
}

/** What a key keeps beside its bytes, in its sidecar: the key itself too. */
const writeMeta = (
  path: string,
  key: string,
  metadata: BlobMetadata | undefined,
) =>
  writeFile(
    path + META_SUFFIX,
    JSON.stringify({
      key,
      contentType: metadata?.contentType,
      name: metadata?.name,
      expiresAt: metadata?.expiresAt,
    }),
  );

/** `BlobStore` over a local directory. Metadata lives in a sidecar file next to each object. */
export class FileBlobStore implements BlobStore {
  constructor(private readonly root: string) {}

  private path(key: string): string {
    return join(this.root, encodeKey(key));
  }

  async put(
    key: string,
    data: Uint8Array,
    metadata?: BlobMetadata,
  ): Promise<void> {
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    // Write then rename, so a reader never sees a half-written object.
    const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temporary, data);
    await rename(temporary, path);
    await writeMeta(path, key, metadata);
  }

  async receive(body: ReadableStream<Uint8Array>): Promise<ReceivedBlob> {
    // Under the root, where no key can be: every "." of a key is written escaped.
    const folder = join(this.root, ".receiving");
    await mkdir(folder, { recursive: true });
    const temporary = join(folder, `${crypto.randomUUID()}.tmp`);
    const file = await open(temporary, "w");
    let size = 0;
    try {
      for await (const piece of body) {
        await file.write(piece);
        size += piece.byteLength;
      }
    } catch (error) {
      await file.close().catch(() => {});
      await rm(temporary, { force: true });
      throw error;
    }
    await file.close();
    return {
      size,
      keep: async (key, metadata) => {
        const path = this.path(key);
        await mkdir(dirname(path), { recursive: true });
        await rename(temporary, path);
        await writeMeta(path, key, metadata);
      },
      drop: () => rm(temporary, { force: true }),
    };
  }

  async head(key: string): Promise<BlobObject | undefined> {
    const path = this.path(key);
    try {
      const info = await stat(path);
      if (!info.isFile()) return undefined;
      let meta: { contentType?: unknown; name?: unknown; expiresAt?: unknown } =
        {};
      try {
        meta = JSON.parse(await readFile(path + META_SUFFIX, "utf8"));
      } catch {
        // An object without metadata is still an object.
      }
      return {
        key,
        size: info.size,
        ...(typeof meta.contentType === "string"
          ? { contentType: meta.contentType }
          : {}),
        ...(typeof meta.name === "string" ? { name: meta.name } : {}),
        ...(typeof meta.expiresAt === "number"
          ? { expiresAt: meta.expiresAt }
          : {}),
        uploadedAt: info.mtimeMs,
      };
    } catch {
      return undefined;
    }
  }

  async get(key: string) {
    const object = await this.head(key);
    if (object === undefined) return undefined;
    return {
      ...object,
      bytes: async () => new Uint8Array(await readFile(this.path(key))),
    };
  }

  async getRange(
    key: string,
    offset: number,
    length: number,
  ): Promise<Uint8Array | undefined> {
    let file;
    try {
      file = await open(this.path(key), "r");
    } catch {
      return undefined;
    }
    try {
      const size = (await file.stat()).size;
      const bytes = new Uint8Array(
        Math.max(0, Math.min(length, size - offset)),
      );
      let read = 0;
      while (read < bytes.length) {
        const { bytesRead } = await file.read(
          bytes,
          read,
          bytes.length - read,
          offset + read,
        );
        if (bytesRead === 0) break;
        read += bytesRead;
      }
      return bytes.subarray(0, read);
    } finally {
      await file.close();
    }
  }

  async delete(key: string): Promise<void> {
    const path = this.path(key);
    await rm(path, { force: true });
    await rm(path + META_SUFFIX, { force: true });
  }

  /** The key an object's sidecar says it is under. */
  private async keyIn(path: string): Promise<string | undefined> {
    try {
      const { key } = JSON.parse(
        await readFile(path + META_SUFFIX, "utf8"),
      ) as { key?: unknown };
      return typeof key === "string" ? key : undefined;
    } catch {
      return undefined;
    }
  }

  async list(prefix: string): Promise<BlobObject[]> {
    const objects: BlobObject[] = [];
    let names: string[];
    try {
      names = await readdir(this.root, { recursive: true });
    } catch {
      return objects;
    }
    for (const name of names) {
      if (name.endsWith(META_SUFFIX) || name.endsWith(".tmp")) continue;
      const path = name.split("\\").join("/");
      const key = decodeKey(path) ?? (await this.keyIn(join(this.root, path)));
      if (key === undefined || !key.startsWith(prefix)) continue;
      const object = await this.head(key);
      if (object !== undefined) objects.push(object);
    }
    return objects.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }
}
