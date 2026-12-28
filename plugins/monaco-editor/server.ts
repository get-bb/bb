import path from "node:path";
import { existsSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Environments, Files, Projects, Threads } from "@get-bb/plugin";
import { PluginUse } from "@get-bb/plugin/bb-only";
import {
  definePlugin,
  joinHostPath,
  getHostPathDirname,
  getHostPathBasename,
  getRelativeHostPath,
  type ServerContext,
} from "@get-bb/plugin/server";
import type { z } from "zod";
import { MonacoEditor, type sourceSchema } from "./contract.js";

const MAX_EDITABLE_BYTES = 8 * 1024 * 1024;

const MAX_TREE_ENTRIES = 10_000;

const ASSET_LEASE_TTL_MS = 60 * 60 * 1000;

const ASSET_LEASE_REFRESH_MARGIN_MS = 5 * 60 * 1000;

function workspacePath(rootPath: string, relativePath: string): string {
  const path = joinHostPath({ rootPath, relativePath });
  if (path === null) throw new Error("Folder path must be absolute");
  return path;
}

function hostFileTarget(filePath: string, hostId: string | null | undefined) {
  const rootPath = getHostPathDirname(filePath);
  if (rootPath === null) throw new Error("Host file paths must be absolute");
  return { path: filePath, rootPath, ...(hostId ? { hostId } : {}) };
}

function isBundleStale(moduleDir: string, bundleDir: string): boolean {
  const builtAtMs = statSync(path.join(bundleDir, "editor.js")).mtimeMs;
  const entryDir = path.join(moduleDir, "monaco-bundle");
  if (!existsSync(entryDir)) return false;

  const inputs = [
    path.join(moduleDir, "scripts", "stage-assets.mjs"),
    ...readdirSync(entryDir).map((name) => path.join(entryDir, name)),
    path.join(moduleDir, "package.json"),
  ];
  return inputs.some(
    (input) => existsSync(input) && statSync(input).mtimeMs > builtAtMs,
  );
}

async function ensureMonacoBundleDir(
  log: (message: string) => void,
): Promise<string> {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(moduleDir, "monaco"),
    path.join(moduleDir, "dist", "monaco"),
  ];
  const built = candidates.find((candidate) =>
    existsSync(path.join(candidate, "editor.js")),
  );
  if (built !== undefined && !isBundleStale(moduleDir, built)) return built;

  log(
    built === undefined
      ? "Monaco bundle missing; building it (first run in a source checkout)"
      : "Monaco bundle is older than its sources; rebuilding it",
  );
  const script = new URL("./scripts/stage-assets.mjs", import.meta.url).href;
  await import(script);

  const staged = candidates.find((candidate) =>
    existsSync(path.join(candidate, "editor.js")),
  );
  if (staged === undefined) {
    throw new Error(
      "could not build the Monaco bundle; run `pnpm --filter bb-plugin-monaco-editor build:monaco`",
    );
  }
  return staged;
}

const inject = [Environments, Files, Projects, Threads] as const;
const optional = [PluginUse] as const;
const provides = [MonacoEditor] as const;
export default definePlugin({ inject, optional, provides, apply });
function apply(
  ctx: ServerContext<typeof inject, typeof provides, typeof optional>,
) {
  let countUse = () => {};
  ctx.inject([PluginUse], ({ pluginUse }) => {
    countUse = () => pluginUse.record();
  });
  let assetLease: { baseUrl: string; expiresAtMs: number } | null = null;

  async function assets() {
    const now = Date.now();
    if (
      assetLease === null ||
      assetLease.expiresAtMs - now < ASSET_LEASE_REFRESH_MARGIN_MS
    ) {
      const bundleDir = await ensureMonacoBundleDir((message) =>
        ctx.log.info(message),
      );
      // These are the editor's own files, and one lease serves everyone.
      assetLease = await ctx.ownWork(() =>
        ctx.files.defaultHost().createPreview({
          rootPath: bundleDir,
          ttlMs: ASSET_LEASE_TTL_MS,
        }),
      );
    }
    return assetLease;
  }

  async function resolveTarget(
    source: z.infer<typeof sourceSchema>,
    filePath: string,
  ): Promise<{ path: string; rootPath: string; hostId?: string }> {
    if (source.kind === "thread-storage") {
      if (source.threadId === null) {
        throw new Error("This thread-storage file has no thread");
      }
      const { hostId, storageRootPath } = await ctx.threads.storage.location(
        source.threadId,
      );
      return {
        path: workspacePath(storageRootPath, filePath),
        rootPath: storageRootPath,
        hostId,
      };
    }
    if (source.environmentId === null && source.kind === "workspace") {
      if (source.projectId === null) {
        throw new Error("This file has no environment or project");
      }
      const project = await ctx.projects.get(source.projectId);
      const sources = project.sources;
      const checkout =
        source.experimental_hostId === undefined
          ? (sources.find((entry) => entry.isDefault) ?? sources[0])
          : sources.find(
              (entry) => entry.hostId === source.experimental_hostId,
            );
      if (checkout === undefined) {
        throw new Error("This project has no matching source checkout");
      }
      return {
        path: workspacePath(checkout.path, filePath),
        rootPath: checkout.path,
        hostId: checkout.hostId,
      };
    }
    if (source.environmentId === null) {
      if (source.kind === "host" && source.experimental_hostId) {
        return hostFileTarget(filePath, source.experimental_hostId);
      }
      throw new Error("This file has no environment to resolve it against");
    }
    const environment = await ctx.environments.get(source.environmentId);

    if (source.kind === "host") {
      return hostFileTarget(filePath, environment.hostId);
    }

    if (!environment.path) {
      throw new Error("This environment has no folder path");
    }
    return {
      path: workspacePath(environment.path, filePath),
      rootPath: environment.path,
      ...(environment.hostId ? { hostId: environment.hostId } : {}),
    };
  }

  function relativeTo(root: string, target: string): string {
    const relative = getRelativeHostPath({
      rootPath: root,
      candidatePath: target,
    });
    const name = relative === "" ? getHostPathBasename(target) : relative;
    if (name === null) throw new Error("File must stay inside its root");
    return name;
  }

  function filesOn(hostId: string | undefined) {
    return hostId === undefined
      ? ctx.files.defaultHost()
      : ctx.files.onHost(hostId);
  }

  ctx.provide(MonacoEditor, {
    assets: () => assets(),

    async read({ path: filePath, source }) {
      const { hostId, ...target } = await resolveTarget(source, filePath);
      const file = await filesOn(hostId).read(target);

      if (file.contentEncoding !== "utf8") {
        return {
          kind: "unsupported" as const,
          reason: "This file is not text",
        };
      }
      if (file.sizeBytes > MAX_EDITABLE_BYTES) {
        return {
          kind: "unsupported" as const,
          reason: `This file is too large to edit (${Math.round(file.sizeBytes / 1024 / 1024)} MB)`,
        };
      }
      return {
        kind: "text" as const,
        content: file.content,
        sha256: file.sha256,
        absolutePath: target.path,
        relativePath: relativeTo(target.rootPath, target.path),
      };
    },

    async tree({ path: filePath, source }) {
      const target = await resolveTarget(source, filePath);
      const result = await filesOn(target.hostId).listPaths({
        path: target.rootPath,
        includeFiles: true,
        includeDirectories: true,
        includeHidden: true,
        limit: MAX_TREE_ENTRIES,
      });
      return {
        root: target.rootPath,
        entries: result.paths.map((entry) => ({
          path: entry.path,
          kind: entry.kind,
        })),
        truncated: result.truncated,
      };
    },

    async write({ path: filePath, source, content, expectedSha256 }) {
      const { hostId, ...target } = await resolveTarget(source, filePath);
      const result = await filesOn(hostId).write({
        ...target,
        content,
        contentEncoding: "utf8",
        expectedSha256,
      });
      if (result.outcome === "written") countUse();
      return result.outcome === "written"
        ? { outcome: "written" as const, sha256: result.sha256 }
        : { outcome: "conflict" as const, currentSha256: result.currentSha256 };
    },
  });
}
