// oxlint-disable-next-line no-restricted-imports
import { renameSync } from "node:fs";
import { createFileStreamResponse } from "../files/file-stream-response.js";
import { createLocalFileSource } from "../files/local-file-source.js";
import {
  claimUnreadyProjectAttachmentDeletion,
  getProjectAttachment,
  getProjectAttachmentBackfill,
  markProjectAttachmentReady,
  recordProjectAttachment,
  attachmentUnavailable,
  type DbConnection,
  type ProjectAttachmentRow,
} from "@bb/db";
import {
  canonicalProjectAttachmentPath,
  pathLooksRuntimeReadable,
  PROMPT_ATTACHMENT_MAX_BYTES,
} from "@bb/domain";
// oxlint-disable-next-line no-restricted-imports
import {
  mkdir,
  opendir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { resolveContainedPath } from "@bb/process-utils";
import type { PromptInput } from "@bb/domain";
import type { UploadedPromptAttachment } from "@bb/server-contract";
import mimeTypes from "mime-types";
import { ApiError } from "../../errors.js";
import {
  convertImageForProviders,
  convertibleImageFormat,
  ImageConversionError,
} from "./attachment-image-conversion.js";
import { requirePublicProject } from "../lib/entity-lookup.js";

interface ResolvePromptAttachmentReferencesArgs {
  db: DbConnection;
  dataDir: string;
  input: PromptInput[];
  projectId: string;
  hostId: string | null;
}

function sanitizeFilename(name: string): string {
  const base = basename(name).replace(/[^a-zA-Z0-9._-]+/gu, "-");
  return base.length > 0 ? base : "attachment";
}

function buildStoredFilename(originalName: string): string {
  const sanitized = sanitizeFilename(originalName);
  const extension = extname(sanitized);
  const stem =
    extension.length > 0 ? sanitized.slice(0, -extension.length) : sanitized;
  return `${stem}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${extension}`;
}

function projectAttachmentDir(dataDir: string, projectId: string): string {
  return join(dataDir, "attachments", projectId);
}

function resolveAttachmentPath(
  attachmentDir: string,
  relativePath: string,
): string {
  let normalizedRelativePath: string;
  try {
    normalizedRelativePath = canonicalProjectAttachmentPath(relativePath);
  } catch (error) {
    throw new ApiError(
      400,
      "invalid_request",
      error instanceof Error ? error.message : "Invalid attachment path",
    );
  }
  const resolvedAttachmentDir = resolve(attachmentDir);
  const resolvedCandidatePath = resolve(
    resolvedAttachmentDir,
    normalizedRelativePath,
  );

  if (resolvedCandidatePath === resolvedAttachmentDir) {
    throw new ApiError(
      400,
      "invalid_request",
      "Attachment path must refer to a file inside the project directory",
    );
  }

  const resolvedPath = resolveContainedPath({
    rootPath: resolvedAttachmentDir,
    candidatePath: resolvedCandidatePath,
  });

  if (resolvedPath) {
    return resolvedPath;
  }

  throw new ApiError(
    400,
    "invalid_request",
    "Attachment path escapes project directory",
  );
}

function missingAttachmentReferenceError(attachmentPath: string): ApiError {
  return new ApiError(
    400,
    "invalid_request",
    `Attachment ${attachmentPath} was not uploaded for this project. Upload files with POST /api/v1/projects/:id/attachments and use the returned path in localFile/localImage prompt input; relative workspace file paths are not valid attachment references.`,
  );
}

export async function ensureAttachmentReferenceExists(
  db: DbConnection,
  dataDir: string,
  projectId: string,
  attachmentPath: string,
): Promise<void> {
  const dir = projectAttachmentDir(dataDir, projectId);
  const resolved = resolveAttachmentPath(dir, attachmentPath);
  const storedPath = canonicalProjectAttachmentPath(attachmentPath);
  const existing = getProjectAttachment(db, projectId, storedPath);
  if (
    existing &&
    (existing.deletionClaimedAt !== null || existing.readyAt === null)
  )
    throw attachmentUnavailable(storedPath);
  if (!existing) {
    const backfill = getProjectAttachmentBackfill(db, projectId);
    if (backfill?.phase === "done")
      throw missingAttachmentReferenceError(storedPath);
  }
  const fileStat = await stat(resolved).catch(() => null);
  if (!fileStat || !fileStat.isFile())
    throw missingAttachmentReferenceError(attachmentPath);
  if (!existing) {
    recordProjectAttachment(db, {
      projectId,
      storedPath,
      originalName: basename(storedPath),
      mimeType: mimeTypes.lookup(storedPath) || null,
      sizeBytes: fileStat.size,
      createdAt: Math.floor(fileStat.mtimeMs),
      readyAt: Date.now(),
    });
  }
}

export async function inventoryAttachmentReference(
  db: DbConnection,
  dataDir: string,
  projectId: string,
  attachmentPath: string,
): Promise<void> {
  const storedPath = canonicalProjectAttachmentPath(attachmentPath);
  if (getProjectAttachment(db, projectId, storedPath)) return;
  const resolved = resolveAttachmentPath(
    projectAttachmentDir(dataDir, projectId),
    storedPath,
  );
  const fileStat = await stat(resolved).catch(() => null);
  if (!fileStat || !fileStat.isFile()) return;
  recordProjectAttachment(db, {
    projectId,
    storedPath,
    originalName: basename(storedPath),
    mimeType: mimeTypes.lookup(storedPath) || null,
    sizeBytes: fileStat.size,
    createdAt: Math.floor(fileStat.mtimeMs),
    readyAt: Date.now(),
  });
}

export async function inventoryAttachmentReferences(
  db: DbConnection,
  dataDir: string,
  projectId: string,
  paths: readonly string[],
): Promise<void> {
  for (const storedPath of paths) {
    await inventoryAttachmentReference(db, dataDir, projectId, storedPath);
  }
}

export async function resolvePromptAttachmentReferences(
  args: ResolvePromptAttachmentReferencesArgs,
): Promise<PromptInput[]> {
  const resolved: PromptInput[] = [];
  const copies = new Map<string, Set<string>>();
  for (const input of args.input) {
    if (input.type !== "localFile" && input.type !== "localImage") {
      resolved.push(input);
      continue;
    }
    if (pathLooksRuntimeReadable(input.path)) {
      if (input.sourceProjectId !== undefined) {
        throw new ApiError(
          400,
          "invalid_request",
          "A source project can only be specified for an uploaded attachment",
        );
      }
      const { hostId: hostId, ...attachment } = input;
      if (
        hostId !== undefined &&
        args.hostId !== null &&
        hostId !== args.hostId
      ) {
        throw new ApiError(
          400,
          "invalid_request",
          `${input.path} is on another machine; upload the file to use it here`,
        );
      }
      resolved.push(attachment);
      continue;
    }
    if (input.hostId !== undefined) {
      throw new ApiError(
        400,
        "invalid_request",
        "A machine can only be specified for an absolute file path",
      );
    }
    const { sourceProjectId: sourceProjectId = args.projectId, ...attachment } =
      input;
    requirePublicProject(args.db, sourceProjectId);
    await ensureAttachmentReferenceExists(
      args.db,
      args.dataDir,
      sourceProjectId,
      input.path,
    );
    if (sourceProjectId !== args.projectId) {
      const paths = copies.get(sourceProjectId) ?? new Set<string>();
      paths.add(input.path);
      copies.set(sourceProjectId, paths);
    }
    resolved.push(attachment);
  }
  for (const [sourceProjectId, paths] of copies) {
    await copyProjectAttachments(
      args.db,
      args.dataDir,
      sourceProjectId,
      args.projectId,
      [...paths],
    );
  }
  return resolved;
}

function formatMegabytes(bytes: number): string {
  const megabytes = bytes / (1024 * 1024);
  return Number.isInteger(megabytes) ? String(megabytes) : megabytes.toFixed(1);
}

function replaceExtension(name: string, extension: string): string {
  const current = extname(name);
  return `${current.length > 0 ? name.slice(0, -current.length) : name}${extension}`;
}

async function normalizeUploadedImage(file: File): Promise<File> {
  const format = convertibleImageFormat(file.type);
  if (!format) return file;
  try {
    const converted = await convertImageForProviders(
      new Uint8Array(await file.arrayBuffer()),
      format,
    );
    return new File(
      [converted.bytes],
      replaceExtension(file.name, converted.extension),
      { type: converted.mimeType },
    );
  } catch (error) {
    if (!(error instanceof ImageConversionError)) throw error;
    throw new ApiError(
      400,
      "invalid_request",
      `Could not convert ${file.name} to JPEG or PNG: ${error.message}`,
    );
  }
}

function assertWithinAttachmentLimit(file: File): void {
  if (file.size > PROMPT_ATTACHMENT_MAX_BYTES) {
    throw new ApiError(
      400,
      "invalid_request",
      `${file.name} is ${formatMegabytes(file.size)}MB, over the ${formatMegabytes(
        PROMPT_ATTACHMENT_MAX_BYTES,
      )}MB attachment limit`,
    );
  }
}

export async function storeAttachment(
  db: DbConnection,
  dataDir: string,
  projectId: string,
  upload: File,
): Promise<UploadedPromptAttachment> {
  assertWithinAttachmentLimit(upload);
  const file = await normalizeUploadedImage(upload);
  assertWithinAttachmentLimit(file);
  const isImage = (file.type || "").startsWith("image/");

  const dir = projectAttachmentDir(dataDir, projectId);
  await mkdir(dir, { recursive: true });

  const storedName = buildStoredFilename(file.name);
  const bytes = Buffer.from(await file.arrayBuffer());
  await writeInventoriedAttachment(
    db,
    dataDir,
    projectId,
    storedName,
    bytes,
    file.name,
    file.type || null,
  );

  return {
    type: isImage ? "localImage" : "localFile",
    sourceProjectId: projectId,
    path: storedName,
    name: file.name,
    mimeType: file.type || undefined,
    sizeBytes: file.size,
  };
}

interface StoredAttachmentContent {
  content: Buffer;
  etag: string;
  mimeType?: string;
}

async function statAttachment(
  dataDir: string,
  projectId: string,
  relativePath: string,
) {
  const dir = projectAttachmentDir(dataDir, projectId);
  const path = resolveAttachmentPath(dir, relativePath);
  const fileStat = await stat(path).catch(() => null);
  if (!fileStat || !fileStat.isFile()) {
    throw new ApiError(404, "invalid_request", "Attachment not found");
  }
  return {
    path,
    source: createLocalFileSource(path, fileStat),
    mimeType: mimeTypes.lookup(path) || undefined,
  };
}

export async function readAttachment(
  dataDir: string,
  projectId: string,
  relativePath: string,
): Promise<StoredAttachmentContent> {
  const attachment = await statAttachment(dataDir, projectId, relativePath);
  return {
    content: await readFile(attachment.path),
    etag: attachment.source.entityTag,
    mimeType: attachment.mimeType,
  };
}

export async function createAttachmentContentResponse({
  dataDir,
  projectId,
  path,
  request,
}: {
  dataDir: string;
  projectId: string;
  path: string;
  request: Request;
}): Promise<Response> {
  const attachment = await statAttachment(dataDir, projectId, path);
  return createFileStreamResponse({
    source: attachment.source,
    request,
    headers: new Headers({
      "cache-control": "private, immutable, max-age=31536000",
      "content-type": attachment.mimeType ?? "application/octet-stream",
    }),
  });
}

export async function copyProjectAttachments(
  db: DbConnection,
  dataDir: string,
  sourceProjectId: string,
  targetProjectId: string,
  attachmentPaths: readonly string[],
): Promise<void> {
  if (sourceProjectId === targetProjectId || attachmentPaths.length === 0) {
    return;
  }

  const uniquePaths = [
    ...new Set(attachmentPaths.map(canonicalProjectAttachmentPath)),
  ];
  const attachments = [];
  for (const path of uniquePaths) {
    const { content } = await readAttachment(dataDir, sourceProjectId, path);
    const source = getProjectAttachment(db, sourceProjectId, path);
    attachments.push({
      path,
      content,
      originalName: source?.originalName ?? basename(path),
      mimeType: source ? source.mimeType : mimeTypes.lookup(path) || null,
    });
  }
  for (const { path, content, originalName, mimeType } of attachments) {
    await writeInventoriedAttachment(
      db,
      dataDir,
      targetProjectId,
      path,
      content,
      originalName,
      mimeType,
    );
  }
}

export async function deleteProjectAttachments(
  dataDir: string,
  projectId: string,
): Promise<void> {
  await rm(projectAttachmentDir(dataDir, projectId), {
    force: true,
    recursive: true,
  });
}

export function pendingAttachmentPath(
  dataDir: string,
  projectId: string,
  id: string,
): string {
  return join(projectAttachmentDir(dataDir, projectId), ".pending", id);
}

export async function restoreProjectAttachment(
  db: DbConnection,
  dataDir: string,
  projectId: string,
  attachment: {
    content: Buffer;
    mimeType: string | null;
    originalName: string;
    storedPath: string;
  },
): Promise<void> {
  await writeInventoriedAttachment(
    db,
    dataDir,
    projectId,
    attachment.storedPath,
    attachment.content,
    attachment.originalName,
    attachment.mimeType,
  );
}

async function writeInventoriedAttachment(
  db: DbConnection,
  dataDir: string,
  projectId: string,
  storedPath: string,
  content: Buffer,
  originalName: string,
  mimeType: string | null,
): Promise<void> {
  const existing = getProjectAttachment(db, projectId, storedPath);
  if (existing) {
    await ensureAttachmentReferenceExists(db, dataDir, projectId, storedPath);
    return;
  }
  const outputPath = resolveAttachmentPath(
    projectAttachmentDir(dataDir, projectId),
    storedPath,
  );
  const now = Date.now();
  const row = recordProjectAttachment(db, {
    projectId,
    storedPath,
    originalName,
    mimeType,
    sizeBytes: content.length,
    createdAt: now,
    readyAt: null,
  });
  const pendingPath = pendingAttachmentPath(dataDir, projectId, row.id);
  try {
    await mkdir(dirname(pendingPath), { recursive: true });
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(pendingPath, content, { flag: "wx" });
    db.transaction(
      (tx) => {
        const current = getProjectAttachment(tx, projectId, storedPath);
        if (
          !current ||
          current.id !== row.id ||
          current.deletionClaimedAt !== null ||
          current.readyAt !== null
        )
          throw attachmentUnavailable(storedPath);
        renameSync(pendingPath, outputPath);
        markProjectAttachmentReady(tx, {
          attachmentId: row.id,
          readyAt: Date.now(),
        });
      },
      { behavior: "immediate" },
    );
  } catch (error) {
    await rm(pendingPath, { force: true });
    claimUnreadyProjectAttachmentDeletion(db, {
      attachmentId: row.id,
      claimedAt: Date.now(),
    });
    throw error;
  }
}

async function* walkFiles(root: string, prefix = ""): AsyncGenerator<string> {
  const dir = await opendir(join(root, prefix)).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  });
  if (!dir) return;
  for await (const entry of dir) {
    if (prefix === "" && entry.name === ".pending") continue;
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) yield* walkFiles(root, path);
    else if (entry.isFile()) yield path;
    else throw new Error(`Attachment inventory cannot inspect ${path}`);
  }
}

export function walkProjectAttachmentFiles(
  dataDir: string,
  projectId: string,
): AsyncGenerator<string> {
  return walkFiles(projectAttachmentDir(dataDir, projectId));
}

export async function deleteInventoriedAttachmentFiles(
  dataDir: string,
  attachment: ProjectAttachmentRow,
): Promise<void> {
  await rm(
    resolveAttachmentPath(
      projectAttachmentDir(dataDir, attachment.projectId),
      attachment.storedPath,
    ),
    { force: true },
  );
  await rm(
    pendingAttachmentPath(dataDir, attachment.projectId, attachment.id),
    { force: true },
  );
}
