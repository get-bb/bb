import { constants, createWriteStream } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import {
  type FileHandle,
  lstat,
  mkdir,
  open,
  rename,
  rm,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { hasErrorCode, ServerArchiveError } from "./errors.js";
import {
  SERVER_ARCHIVE_FILES_DIR_NAME,
  SERVER_ARCHIVE_FORMAT,
  SERVER_ARCHIVE_MANIFEST_PATH,
  SERVER_ARCHIVE_VERSION,
  type ServerArchiveManifest,
  type ServerArchiveManifestEntry,
  type ServerArchiveManifestInput,
  serverArchiveManifestSchema,
} from "./manifest.js";
import { findRelativePathConflict } from "./relative-path.js";
import {
  isServerOwnedPath,
  isServerOwnedPluginDirectoryName,
  PLUGINS_DIR_NAME,
} from "./server-owned-paths.js";
import {
  encodeTarFileHeader,
  TAR_END_OF_ARCHIVE,
  tarPadding,
} from "./tar-format.js";

const READ_CHUNK_BYTES = 256 * 1024;
const MAX_PLUGIN_SNAPSHOT_FILE_BYTES = 256 * 1024;
const PLUGIN_SNAPSHOT_BUDGET_BYTES = 16 * 1024 * 1024;

export interface ServerArchiveSourceFile {
  sourcePath: string;
  archivePath: string;
}

export interface WriteServerArchiveArgs {
  outPath: string;
  files: readonly ServerArchiveSourceFile[];
  manifest: ServerArchiveManifestInput;
}

export interface WriteServerArchiveResult {
  sha256: string;
  sizeBytes: number;
  manifest: ServerArchiveManifest;
}

interface PlannedArchiveFile {
  sourcePath: string;
  mode: number;
  entry: ServerArchiveManifestEntry;
  snapshot: Buffer | null;
}

async function openSourceFile(sourcePath: string): Promise<FileHandle> {
  const pathStats =
    process.platform === "win32"
      ? await lstat(sourcePath, { bigint: true })
      : null;
  if (pathStats?.isSymbolicLink()) {
    throw new ServerArchiveError(
      "unsafe_entry",
      `${sourcePath} is a symbolic link`,
    );
  }
  const handle = await open(
    sourcePath,
    constants.O_RDONLY | constants.O_NOFOLLOW,
  ).catch((error: unknown) => {
    if (hasErrorCode(error, "ELOOP")) {
      throw new ServerArchiveError(
        "unsafe_entry",
        `${sourcePath} is a symbolic link`,
      );
    }
    throw error;
  });
  const stats = await handle.stat({ bigint: true });
  if (!stats.isFile()) {
    await handle.close();
    throw new ServerArchiveError(
      "unsafe_entry",
      `${sourcePath} is not a regular file`,
    );
  }
  if (
    pathStats !== null &&
    (stats.ino !== pathStats.ino || stats.dev !== pathStats.dev)
  ) {
    await handle.close();
    throw new ServerArchiveError(
      "unsafe_entry",
      `${sourcePath} changed while it was being opened`,
    );
  }
  return handle;
}

async function* readFileChunks(
  handle: FileHandle,
  limit: number | null,
): AsyncGenerator<Buffer> {
  let position = 0;
  for (;;) {
    const length =
      limit === null
        ? READ_CHUNK_BYTES
        : Math.min(READ_CHUNK_BYTES, limit - position);
    if (length === 0) {
      return;
    }
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    if (bytesRead === 0) {
      return;
    }
    position += bytesRead;
    yield bytesRead === length ? buffer : buffer.subarray(0, bytesRead);
  }
}

function isPluginStatePath(path: string): boolean {
  const [root, plugin, directory, name] = path.split("/", 4);
  return (
    root === PLUGINS_DIR_NAME &&
    (directory === "files" || directory === "secrets") &&
    name !== undefined &&
    isServerOwnedPluginDirectoryName(plugin ?? "")
  );
}

async function planArchiveFile(
  file: ServerArchiveSourceFile,
  remainingSnapshotBytes: number,
): Promise<PlannedArchiveFile> {
  const handle = await openSourceFile(file.sourcePath);
  try {
    const stats = await handle.stat();
    const hash = createHash("sha256");
    const limit = Math.min(
      MAX_PLUGIN_SNAPSHOT_FILE_BYTES,
      remainingSnapshotBytes,
    );
    let snapshotChunks: Buffer[] | null = isPluginStatePath(file.archivePath)
      ? []
      : null;
    let size = 0;
    for await (const chunk of readFileChunks(handle, null)) {
      hash.update(chunk);
      size += chunk.length;
      if (size > limit) snapshotChunks = null;
      snapshotChunks?.push(chunk);
    }
    return {
      sourcePath: file.sourcePath,
      mode: stats.mode & 0o777,
      snapshot:
        snapshotChunks === null ? null : Buffer.concat(snapshotChunks, size),
      entry: { path: file.archivePath, size, sha256: hash.digest("hex") },
    };
  } finally {
    await handle.close();
  }
}

async function* generateTarChunks(
  manifest: ServerArchiveManifest,
  plannedFiles: readonly PlannedArchiveFile[],
): AsyncGenerator<Buffer> {
  const mtime = new Date(manifest.createdAt);
  const manifestBytes = Buffer.from(JSON.stringify(manifest), "utf8");
  yield encodeTarFileHeader({
    path: SERVER_ARCHIVE_MANIFEST_PATH,
    size: manifestBytes.length,
    mode: 0o600,
    mtime,
  });
  yield manifestBytes;
  yield tarPadding(manifestBytes.length);
  for (const file of plannedFiles) {
    yield encodeTarFileHeader({
      path: `${SERVER_ARCHIVE_FILES_DIR_NAME}/${file.entry.path}`,
      size: file.entry.size,
      mode: file.mode,
      mtime,
    });
    if (file.snapshot !== null) {
      yield file.snapshot;
      yield tarPadding(file.entry.size);
      continue;
    }
    const handle = await openSourceFile(file.sourcePath);
    try {
      const hash = createHash("sha256");
      let size = 0;
      for await (const chunk of readFileChunks(handle, file.entry.size)) {
        hash.update(chunk);
        size += chunk.length;
        yield chunk;
      }
      if (
        size !== file.entry.size ||
        hash.digest("hex") !== file.entry.sha256
      ) {
        throw new ServerArchiveError(
          "digest_mismatch",
          `${file.sourcePath} changed while the archive was being written`,
        );
      }
    } finally {
      await handle.close();
    }
    yield tarPadding(file.entry.size);
  }
  yield TAR_END_OF_ARCHIVE;
}

function assertArchivePaths(files: readonly ServerArchiveSourceFile[]): void {
  for (const file of files) {
    if (!isServerOwnedPath(file.archivePath)) {
      throw new ServerArchiveError(
        "unsafe_entry",
        `Archive path ${JSON.stringify(file.archivePath)} is not a server-owned path`,
      );
    }
  }
  const conflict = findRelativePathConflict(
    files.map((file) => file.archivePath),
  );
  if (conflict !== null) {
    throw new ServerArchiveError(
      "unsafe_entry",
      `Archive path ${conflict} conflicts with another entry`,
    );
  }
}

export async function writeServerArchive(
  args: WriteServerArchiveArgs,
): Promise<WriteServerArchiveResult> {
  assertArchivePaths(args.files);
  const plannedFiles: PlannedArchiveFile[] = [];
  let remainingSnapshotBytes = PLUGIN_SNAPSHOT_BUDGET_BYTES;
  for (const file of args.files) {
    const planned = await planArchiveFile(file, remainingSnapshotBytes);
    remainingSnapshotBytes -= planned.snapshot?.length ?? 0;
    plannedFiles.push(planned);
  }
  const manifest = serverArchiveManifestSchema.parse({
    ...args.manifest,
    format: SERVER_ARCHIVE_FORMAT,
    version: SERVER_ARCHIVE_VERSION,
    entries: plannedFiles.map((file) => file.entry),
  });

  await mkdir(dirname(args.outPath), { recursive: true });
  const tempPath = join(
    dirname(args.outPath),
    `.${basename(args.outPath)}.${randomBytes(6).toString("hex")}.tmp`,
  );
  const archiveHash = createHash("sha256");
  let sizeBytes = 0;
  try {
    await pipeline(
      Readable.from(generateTarChunks(manifest, plannedFiles)),
      createGzip(),
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          archiveHash.update(chunk);
          sizeBytes += chunk.length;
          yield chunk;
        }
      },
      createWriteStream(tempPath, { flags: "wx", mode: 0o600 }),
    );
    await rename(tempPath, args.outPath);
  } catch (error) {
    await rm(tempPath, { force: true });
    throw error;
  }
  return { sha256: archiveHash.digest("hex"), sizeBytes, manifest };
}
