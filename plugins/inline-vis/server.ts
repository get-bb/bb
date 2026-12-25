import { createHash } from "node:crypto";
import path from "node:path";
import { Environments, Files, Threads } from "@get-bb/plugin";
import {
  definePlugin,
  HttpError,
  normalizeHostPath,
  resolveHostPath,
  isHostPathWithin,
  type ServerContext,
} from "@get-bb/plugin/server";
import { inlineLocalAssets, type ReadLocalAsset } from "./assets.js";
import {
  InlineVis,
  MAX_PREVIEW_BYTES,
  type PreviewTarget,
} from "./contract.js";

type PreviewKind = "html" | "markdown";

const PREVIEW_KIND_BY_EXTENSION: ReadonlyMap<string, PreviewKind> = new Map([
  [".html", "html"],
  [".htm", "html"],
  [".md", "markdown"],
  [".markdown", "markdown"],
]);

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`"${field}" must be a non-empty string`);
  }
  return value.trim();
}

function previewKind(file: string): PreviewKind {
  const extension = path.posix.extname(file).toLowerCase();
  const kind = PREVIEW_KIND_BY_EXTENSION.get(extension);
  if (kind === undefined) {
    throw new Error(
      `"file" must end with .html, .htm, .md, or .markdown, got ${JSON.stringify(file)}`,
    );
  }
  return kind;
}

export function requireRelativePreviewFile(value: unknown): string {
  const file = requireNonEmptyString(value, "file");
  if (
    normalizeHostPath(file) !== null ||
    resolveHostPath({ rootPath: "/", path: file }) === null
  ) {
    throw new Error(`"file" must be source-relative, not absolute: ${file}`);
  }
  const slashNormalized = file.replace(/\\/g, "/");
  if (slashNormalized.split("/").includes("..")) {
    throw new Error(`"file" must not contain traversal segments: ${file}`);
  }
  const normalized = path.posix.normalize(slashNormalized);
  if (
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.includes("/../") ||
    normalized === "." ||
    normalized.startsWith("/")
  ) {
    throw new Error(`"file" must not escape its source: ${file}`);
  }
  previewKind(normalized);
  return normalized;
}

export function resolveContainedPreviewPath(
  rootPath: string,
  relativeFile: string,
): string {
  const absolute = resolveHostPath({ rootPath, path: relativeFile });
  if (
    absolute === null ||
    !isHostPathWithin({ rootPath, candidatePath: absolute })
  ) {
    throw new Error(`"file" must not escape its source: ${relativeFile}`);
  }
  return absolute;
}

interface PreviewRoot {
  rootPath: string;
  hostId: string;
}

const inject = [Environments, Files, Threads] as const;
const provides = [InlineVis] as const;
export default definePlugin({ inject, provides, apply });
function apply(ctx: ServerContext<typeof inject, typeof provides>) {
  function assetReader(root: PreviewRoot): ReadLocalAsset {
    return async (file) => {
      const result = await ctx.files.onHost(root.hostId).read({
        path: resolveContainedPreviewPath(root.rootPath, file),
        rootPath: root.rootPath,
      });
      return {
        bytes: Buffer.from(result.content, result.contentEncoding),
        mimeType: result.mimeType ?? null,
      };
    };
  }

  async function threadStorageRoot(threadId: string): Promise<PreviewRoot> {
    const storage = await ctx.threads.storage.location(threadId);
    return { rootPath: storage.storageRootPath, hostId: storage.hostId };
  }

  async function targetRoot(target: PreviewTarget): Promise<PreviewRoot> {
    if (target.kind === "thread-storage") {
      return threadStorageRoot(target.threadId);
    }
    const environment = await ctx.environments.get(target.environmentId);
    if (environment.path === null || environment.hostId === null) {
      throw new Error(
        "This environment has no folder path — inline-vis needs a live environment.",
      );
    }
    return { rootPath: environment.path, hostId: environment.hostId };
  }

  ctx.provide(InlineVis, {
    async inlineAssets({ target, content }) {
      const file = requireRelativePreviewFile(target.path);
      const root = await targetRoot(target);
      return {
        content: await inlineLocalAssets(content, {
          file,
          read: assetReader(root),
        }),
      };
    },
    async preparePreview({ threadId, file: requested, source, embedAssets }) {
      const file = requireRelativePreviewFile(requested);
      let rootPath: string;
      let hostId: string;
      let target: PreviewTarget;

      if (source === "thread-storage") {
        ({ rootPath, hostId } = await threadStorageRoot(threadId));
        target = { kind: source, threadId, path: file };
      } else {
        const thread = await ctx.threads.get(threadId, {
          include: "environment",
        });

        if (!("environment" in thread)) {
          throw new Error(
            "Thread environment was not returned — inline-vis needs a live environment.",
          );
        }

        const environment = thread.environment;
        const workspacePath =
          typeof environment?.path === "string" ? environment.path : null;
        if (!environment || !workspacePath) {
          throw new Error(
            "This thread has no folder path — inline-vis needs a live environment.",
          );
        }
        const workspaceHostId =
          typeof environment?.hostId === "string" ? environment.hostId : null;
        if (!workspaceHostId) {
          throw new Error(
            "This thread's environment has no hostId — cannot read its files.",
          );
        }
        rootPath = workspacePath;
        hostId = workspaceHostId;
        target = { kind: source, environmentId: environment.id, path: file };
      }

      const absolutePath = resolveContainedPreviewPath(rootPath, file);

      let result;
      try {
        result = await ctx.files.onHost(hostId).read({
          path: absolutePath,
          rootPath,
        });
      } catch (error) {
        if (error instanceof HttpError && error.status === 404) {
          return { kind: "not-found" as const, file };
        }
        throw error;
      }

      if (result.contentEncoding !== "utf8") {
        throw new Error(
          `Preview file is not valid UTF-8 text (encoding=${result.contentEncoding}).`,
        );
      }
      const sizeBytes = result.sizeBytes;
      if (sizeBytes > MAX_PREVIEW_BYTES) {
        throw new Error(
          `Preview file is too large (${sizeBytes} bytes; max ${MAX_PREVIEW_BYTES}).`,
        );
      }

      const kind = previewKind(file);
      if (kind === "markdown") {
        return {
          kind,
          file,
          source,
          target,
          rootPath,
          content: result.content,
        };
      }
      const encodedFile = file.split("/").map(encodeURIComponent).join("/");
      const url =
        target.kind === "thread-storage"
          ? `/api/v1/threads/${encodeURIComponent(threadId)}/thread-storage/files/${encodedFile}`
          : `/api/v1/environments/${encodeURIComponent(target.environmentId)}/files/${encodedFile}`;
      const content = embedAssets
        ? await inlineLocalAssets(result.content, {
            file,
            read: assetReader({ rootPath, hostId }),
          })
        : result.content;
      const sha256 = createHash("sha256").update(content, "utf8").digest("hex");
      return { kind, file, source, target, url, content, sha256 };
    },
  });
}
