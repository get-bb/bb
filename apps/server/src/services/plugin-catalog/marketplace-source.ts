import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { PluginMarketplaceSourceKind } from "@bb/db";
import {
  normalizePluginSubdirectory,
  parsePluginSource,
  pluginRootDir,
  realPathInside,
  runInstallCommand,
} from "../plugins/install-sources.js";
import { resolveGitRef } from "../plugins/update-resolver.js";
import {
  marketplaceErrorMessage,
  type MarketplaceFetch,
} from "./marketplace-http.js";
import {
  resolveEntryScreenshots,
  parseMarketplaceManifest,
  parseMarketplaceManifestJson,
  resolveEntryIcon,
  type MarketplaceIconBase,
  type MarketplaceIconLocation,
  type MarketplaceScreenshotLocation,
  type MarketplaceManifest,
} from "./marketplace-manifest.js";

const MARKETPLACE_MANIFEST_FILENAME = "marketplace.json";

type MarketplaceSource =
  | { kind: "https"; manifestUrl: string }
  | { kind: "git"; url: string; ref: string; subdirectory: string | null }
  | { kind: "path"; directory: string };

const GIT_CLONE_ARGS = ["-c", "core.hooksPath=/dev/null"] as const;
const SPARSE_CHECKOUT_PATTERN_CHARACTERS = /[*?[\]\\]/u;

interface CachedMarketplace {
  manifestJson: string;
  etag: string | null;
  lastModified: string | null;
  commit: string | null;
}

const SOURCE_FORMS =
  'expected "https://<manifest-url>", "git:<url>[@<ref>]", or "path:<directory>"';

function assertNoSubdirectory(
  source: string,
  subdirectory: string | null,
): void {
  if (subdirectory !== null) {
    throw new Error(
      `invalid marketplace source "${source}": a subdirectory applies to git: sources only`,
    );
  }
}

export function parseMarketplaceSource(
  raw: string,
  subdirectory: string | null,
): MarketplaceSource {
  const source = raw.trim();
  if (source.length === 0) {
    throw new Error(`invalid marketplace source: ${SOURCE_FORMS}`);
  }
  if (source.startsWith("path:")) {
    const directory = source.slice("path:".length);
    if (directory.length === 0) {
      throw new Error("marketplace source has an empty path");
    }
    assertNoSubdirectory(source, subdirectory);
    return { kind: "path", directory: resolve(directory) };
  }
  if (source.startsWith("git:")) {
    const parsed = parsePluginSource(source);
    if (parsed.kind !== "git") {
      throw new Error(`invalid marketplace git source "${source}"`);
    }
    if (parsed.selector.kind !== "ref") {
      throw new Error(
        `invalid marketplace git source "${source}": a marketplace ref names one branch, tag, or commit`,
      );
    }
    return {
      kind: "git",
      url: parsed.url,
      ref: parsed.selector.ref,
      subdirectory:
        subdirectory === null
          ? null
          : normalizePluginSubdirectory(
              subdirectory,
              "marketplace subdirectory",
            ),
    };
  }
  if (/^https:\/\//iu.test(source)) {
    assertNoSubdirectory(source, subdirectory);
    return { kind: "https", manifestUrl: source };
  }
  if (/^http:\/\//iu.test(source)) {
    throw new Error(
      `invalid marketplace source "${source}": plain http is refused, use https`,
    );
  }
  throw new Error(`invalid marketplace source "${source}": ${SOURCE_FORMS}`);
}

export function marketplaceSourceDisplay(source: MarketplaceSource): string {
  if (source.kind === "https") return source.manifestUrl;
  if (source.kind === "path") return `path:${source.directory}`;
  return `git:${source.url}@${source.ref}`;
}

export function marketplaceSourceFromRow(row: {
  sourceKind: PluginMarketplaceSourceKind;
  manifestUrl: string;
  sourceGitRef: string | null;
  sourceGitSubdirectory: string | null;
}): MarketplaceSource {
  if (row.sourceKind === "https") {
    return { kind: "https", manifestUrl: row.manifestUrl };
  }
  if (row.sourceKind === "path") {
    return { kind: "path", directory: row.manifestUrl };
  }
  if (row.sourceGitRef === null) {
    throw new Error("git marketplace row has no ref");
  }
  return {
    kind: "git",
    url: row.manifestUrl,
    ref: row.sourceGitRef,
    subdirectory: row.sourceGitSubdirectory,
  };
}

export function marketplaceSourceColumns(source: MarketplaceSource): {
  sourceKind: PluginMarketplaceSourceKind;
  manifestUrl: string;
  sourceGitRef: string | null;
  sourceGitSubdirectory: string | null;
} {
  if (source.kind === "https") {
    return {
      sourceKind: "https",
      manifestUrl: source.manifestUrl,
      sourceGitRef: null,
      sourceGitSubdirectory: null,
    };
  }
  if (source.kind === "path") {
    return {
      sourceKind: "path",
      manifestUrl: source.directory,
      sourceGitRef: null,
      sourceGitSubdirectory: null,
    };
  }
  return {
    sourceKind: "git",
    manifestUrl: source.url,
    sourceGitRef: source.ref,
    sourceGitSubdirectory: source.subdirectory,
  };
}

interface MaterializedMarketplace {
  catalog: MarketplaceManifest;
  manifestJson: string;
  unchanged: boolean;
  etag: string | null;
  lastModified: string | null;
  commit: string | null;
  iconBase: MarketplaceIconBase;
  dispose(): Promise<void>;
}

export async function materializeMarketplace(args: {
  source: MarketplaceSource;
  cached: CachedMarketplace | null;
  stagingDir: string;
  fetch: MarketplaceFetch;
  fallbackManifestUrl?: string;
  warn?: (message: string) => void;
}): Promise<MaterializedMarketplace> {
  if (args.source.kind === "https") {
    return materializeHttps(
      args.source,
      args.cached,
      args.fetch,
      args.fallbackManifestUrl,
      args.warn,
    );
  }
  if (args.source.kind === "path") {
    return materializeLocal(
      args.source.directory,
      null,
      async () => {},
      args.warn,
    );
  }
  return materializeGit(args.source, args.cached, args.stagingDir, args.warn);
}

async function materializeHttps(
  source: Extract<MarketplaceSource, { kind: "https" }>,
  cached: CachedMarketplace | null,
  fetchMarketplace: MarketplaceFetch,
  fallbackManifestUrl: string | undefined,
  warn: ((message: string) => void) | undefined,
): Promise<MaterializedMarketplace> {
  const cachedCatalog =
    cached === null
      ? null
      : parseMarketplaceManifestJson(
          cached.manifestJson,
          "stored marketplace catalog",
          warn,
        );

  async function requestManifest(
    manifestUrl: string,
    useCache: boolean,
    preferJson: boolean,
  ): Promise<Response> {
    const headers = new Headers(
      preferJson ? { accept: "application/json" } : undefined,
    );
    if (useCache && cached?.etag != null) {
      headers.set("if-none-match", cached.etag);
    }
    if (useCache && cached?.lastModified != null) {
      headers.set("if-modified-since", cached.lastModified);
    }
    return fetchMarketplace(manifestUrl, {
      method: "GET",
      headers,
      redirect: "error",
    });
  }

  let manifestUrl = source.manifestUrl;
  let response = await requestManifest(
    manifestUrl,
    fallbackManifestUrl === undefined || cachedCatalog?.schemaVersion === 2,
    fallbackManifestUrl === undefined,
  );
  if (response.status === 404 && fallbackManifestUrl !== undefined) {
    if (cachedCatalog?.schemaVersion === 2 && cached !== null) {
      await response.body?.cancel();
      warn?.(
        "the marketplace v2 manifest returned HTTP 404; BB kept the stored v2 catalog and did not request v1",
      );
      const iconBase = {
        kind: "url",
        manifestUrl: source.manifestUrl,
      } as const;
      for (const entry of cachedCatalog.plugins) {
        resolveEntryScreenshots(entry, iconBase);
      }
      return {
        catalog: cachedCatalog,
        manifestJson: cached.manifestJson,
        unchanged: true,
        etag: cached.etag,
        lastModified: cached.lastModified,
        commit: null,
        iconBase,
        dispose: async () => {},
      };
    }
    await response.body?.cancel();
    manifestUrl = fallbackManifestUrl;
    response = await requestManifest(
      manifestUrl,
      cachedCatalog?.schemaVersion === 1,
      true,
    );
  }
  const unchanged = response.status === 304 && cached !== null;
  if (!unchanged && !response.ok) {
    await response.body?.cancel();
    throw new Error(`request failed with HTTP ${response.status}`);
  }
  let manifestJson: string;
  let catalog: MarketplaceManifest;
  if (unchanged) {
    await response.body?.cancel();
    manifestJson = cached.manifestJson;
    catalog =
      cachedCatalog ??
      parseMarketplaceManifestJson(
        manifestJson,
        "stored marketplace catalog",
        warn,
      );
  } else {
    const raw = await response.text();
    catalog = parseMarketplaceManifestJson(raw, "marketplace manifest", warn);
    manifestJson = JSON.stringify(catalog);
  }
  const iconBase = { kind: "url", manifestUrl } as const;
  for (const entry of catalog.plugins) {
    resolveEntryScreenshots(entry, iconBase);
  }
  return {
    catalog,
    manifestJson,
    unchanged,
    etag: response.headers.get("etag") ?? (unchanged ? cached.etag : null),
    lastModified:
      response.headers.get("last-modified") ??
      (unchanged ? cached.lastModified : null),
    commit: null,
    iconBase,
    dispose: async () => {},
  };
}

async function materializeLocal(
  root: string,
  commit: string | null,
  dispose: () => Promise<void>,
  warn: ((message: string) => void) | undefined,
): Promise<MaterializedMarketplace> {
  try {
    const isDirectory = await stat(root)
      .then((entry) => entry.isDirectory())
      .catch(() => false);
    if (!isDirectory) {
      throw new Error(`marketplace directory does not exist: ${root}`);
    }
    const manifestPath = await realPathInside(
      root,
      join(root, MARKETPLACE_MANIFEST_FILENAME),
      "marketplace manifest",
    );
    const raw = await readFile(manifestPath, "utf8");
    const catalog = parseMarketplaceManifest(
      JSON.parse(raw) as unknown,
      "marketplace manifest",
      warn,
    );
    const iconBase = {
      kind: "dir",
      root,
      marketplaceName: catalog.name,
    } as const;
    for (const entry of catalog.plugins) {
      resolveEntryScreenshots(entry, iconBase);
    }
    return {
      catalog,
      manifestJson: JSON.stringify(catalog),
      unchanged: false,
      etag: null,
      lastModified: null,
      commit,
      iconBase,
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

async function gitMarketplaceRoot(
  checkout: string,
  subdirectory: string | null,
): Promise<string> {
  if (subdirectory === null) return checkout;
  const directory = pluginRootDir(checkout, subdirectory);
  const isDirectory = await stat(directory)
    .then((entry) => entry.isDirectory())
    .catch(() => false);
  if (!isDirectory) {
    throw new Error(
      `marketplace subdirectory "${subdirectory}" is not a directory in the repository`,
    );
  }
  return realPathInside(checkout, directory, "marketplace subdirectory");
}

function unchangedGitMarketplace(
  source: Extract<MarketplaceSource, { kind: "git" }>,
  cached: CachedMarketplace,
  commit: string,
  warn: ((message: string) => void) | undefined,
): MaterializedMarketplace {
  const catalog = parseMarketplaceManifestJson(
    cached.manifestJson,
    "stored marketplace catalog",
    warn,
  );
  const iconBase = {
    kind: "dir",
    root: source.url,
    marketplaceName: catalog.name,
  } as const;
  for (const entry of catalog.plugins) {
    resolveEntryScreenshots(entry, iconBase);
  }
  return {
    catalog,
    manifestJson: cached.manifestJson,
    unchanged: true,
    etag: cached.etag,
    lastModified: cached.lastModified,
    commit,
    iconBase,
    dispose: async () => {},
  };
}

async function gitCommand(checkout: string, args: string[]): Promise<string> {
  return runInstallCommand("git", [...GIT_CLONE_ARGS, "-C", checkout, ...args]);
}

async function disableSparseCheckout(checkout: string): Promise<void> {
  await gitCommand(checkout, ["sparse-checkout", "disable"]);
}

function manifestLocalAssetPaths(
  catalog: MarketplaceManifest,
  root: string,
): string[] {
  const base = { kind: "dir", root, marketplaceName: catalog.name } as const;
  const paths = new Set<string>();
  for (const entry of catalog.plugins) {
    let icon: MarketplaceIconLocation | null;
    try {
      icon = resolveEntryIcon(entry, base);
    } catch {
      continue;
    }
    if (icon !== null && icon.kind === "local") paths.add(icon.relativePath);
    let screenshots: MarketplaceScreenshotLocation[];
    try {
      screenshots = resolveEntryScreenshots(entry, base);
    } catch {
      continue;
    }
    for (const screenshot of screenshots) {
      if (screenshot.kind === "local") paths.add(screenshot.relativePath);
    }
  }
  return [...paths];
}

async function crossesSymlink(
  checkout: string,
  relativePath: string,
): Promise<boolean> {
  let current = checkout;
  for (const segment of relativePath.split("/")) {
    current = join(current, segment);
    const entry = await lstat(current).catch(() => null);
    if (entry === null) return false;
    if (entry.isSymbolicLink()) return true;
  }
  return false;
}

async function sparseCheckoutHoldsCatalog(
  checkout: string,
  subdirectory: string | null,
): Promise<boolean> {
  const inRoot = (path: string) =>
    subdirectory === null ? path : `${subdirectory}/${path}`;
  const manifestPath = inRoot(MARKETPLACE_MANIFEST_FILENAME);
  if (await crossesSymlink(checkout, manifestPath)) return false;
  const raw = await readFile(
    join(checkout, ...manifestPath.split("/")),
    "utf8",
  ).catch(() => null);
  if (raw === null) return true;
  let catalog: MarketplaceManifest;
  try {
    catalog = parseMarketplaceManifestJson(raw, "marketplace manifest");
  } catch {
    return true;
  }
  const assetPaths = manifestLocalAssetPaths(
    catalog,
    join(checkout, ...(subdirectory === null ? [] : subdirectory.split("/"))),
  );
  if (subdirectory === null) {
    const directories = [
      ...new Set(
        assetPaths.map((path) => dirname(path)).filter((path) => path !== "."),
      ),
    ];
    if (
      directories.some((directory) =>
        SPARSE_CHECKOUT_PATTERN_CHARACTERS.test(directory),
      )
    ) {
      return false;
    }
    if (
      directories.length > 0 &&
      !(await gitCommand(checkout, [
        "sparse-checkout",
        "add",
        ...directories,
      ]).then(
        () => true,
        () => false,
      ))
    ) {
      return false;
    }
  }
  for (const path of assetPaths) {
    if (await crossesSymlink(checkout, inRoot(path))) return false;
  }
  return true;
}

async function fetchGitMarketplaceCommit(
  source: Extract<MarketplaceSource, { kind: "git" }>,
  checkout: string,
  commit: string,
): Promise<boolean> {
  const subdirectory = source.subdirectory;
  const sparse =
    subdirectory === null ||
    !SPARSE_CHECKOUT_PATTERN_CHARACTERS.test(subdirectory);
  await runInstallCommand("git", ["init", "--quiet", checkout]);
  try {
    await gitCommand(checkout, ["remote", "add", "origin", source.url]);
    await gitCommand(checkout, [
      "fetch",
      "--quiet",
      "--depth",
      "1",
      "--no-tags",
      "--filter=blob:none",
      "origin",
      commit,
    ]);
    if (sparse) {
      await gitCommand(checkout, [
        "sparse-checkout",
        "set",
        "--cone",
        ...(subdirectory === null ? [] : [subdirectory]),
      ]);
    }
    await gitCommand(checkout, [
      "checkout",
      "--quiet",
      "--detach",
      "FETCH_HEAD",
    ]);
    if (sparse && !(await sparseCheckoutHoldsCatalog(checkout, subdirectory))) {
      await disableSparseCheckout(checkout);
    }
    return true;
  } catch {
    await rm(checkout, { recursive: true, force: true });
    return false;
  }
}

async function cloneGitMarketplaceRef(
  source: Extract<MarketplaceSource, { kind: "git" }>,
  checkout: string,
): Promise<string> {
  await runInstallCommand("git", [
    ...GIT_CLONE_ARGS,
    "clone",
    "--quiet",
    "--no-checkout",
    source.url,
    checkout,
  ]);
  const commit = await runInstallCommand("git", [
    "-C",
    checkout,
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${source.ref}^{commit}`,
  ]).catch(() =>
    runInstallCommand("git", [
      "-C",
      checkout,
      "rev-parse",
      "--verify",
      "--end-of-options",
      `refs/remotes/origin/${source.ref}^{commit}`,
    ]),
  );
  await gitCommand(checkout, ["checkout", "--quiet", "--detach", commit]);
  return commit;
}

async function materializeGit(
  source: Extract<MarketplaceSource, { kind: "git" }>,
  cached: CachedMarketplace | null,
  stagingDir: string,
  warn: ((message: string) => void) | undefined,
): Promise<MaterializedMarketplace> {
  const resolved = await resolveGitRef({ url: source.url, ref: source.ref });
  if (
    resolved.outcome === "resolved" &&
    cached !== null &&
    cached.commit === resolved.commit
  ) {
    try {
      return unchangedGitMarketplace(source, cached, resolved.commit, warn);
    } catch (error) {
      warn?.(
        `stored catalog for ${marketplaceSourceDisplay(source)} was re-read from the repository: ${marketplaceErrorMessage(error)}`,
      );
    }
  }
  await mkdir(stagingDir, { recursive: true });
  const checkout = join(stagingDir, randomUUID());
  const dispose = () => rm(checkout, { recursive: true, force: true });
  try {
    const commit =
      resolved.outcome === "resolved" &&
      (await fetchGitMarketplaceCommit(source, checkout, resolved.commit))
        ? resolved.commit
        : await cloneGitMarketplaceRef(source, checkout);
    await rm(join(checkout, ".git"), { recursive: true, force: true });
    return await materializeLocal(
      await gitMarketplaceRoot(checkout, source.subdirectory),
      commit,
      dispose,
      warn,
    );
  } catch (error) {
    await dispose();
    throw error;
  }
}
