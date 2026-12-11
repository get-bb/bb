import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { marketplaceErrorMessage } from "./marketplace-http.js";
import {
  isJpeg,
  isPng,
  isWebp,
  readBoundedImageFile,
} from "./marketplace-icons.js";
import { brandingAssetHash } from "../plugins/app-bundle.js";
import { realPathInside } from "../plugins/install-sources.js";
import {
  resolveEntryScreenshots,
  type MarketplaceEntry,
  type MarketplaceIconBase,
  type MarketplaceScreenshotLocation,
} from "./marketplace-manifest.js";

export const MARKETPLACE_SCREENSHOT_MAX_BYTES = 2 * 1024 * 1024;

const MARKETPLACE_SCREENSHOT_CONCURRENCY = 4;

const SCREENSHOT_FORMATS = [
  {
    extension: "png",
    suffixes: [".png"],
    contentType: "image/png",
    label: "PNG",
    matches: isPng,
  },
  {
    extension: "jpg",
    suffixes: [".jpg", ".jpeg"],
    contentType: "image/jpeg",
    label: "JPEG",
    matches: isJpeg,
  },
  {
    extension: "webp",
    suffixes: [".webp"],
    contentType: "image/webp",
    label: "WebP",
    matches: isWebp,
  },
] as const;

type ScreenshotFormat = (typeof SCREENSHOT_FORMATS)[number];

function screenshotFormat(
  relativePath: string,
  bytes: Uint8Array,
): ScreenshotFormat {
  const lower = relativePath.toLowerCase();
  const format = SCREENSHOT_FORMATS.find((candidate) =>
    candidate.suffixes.some((suffix) => lower.endsWith(suffix)),
  );
  if (format === undefined) {
    throw new Error("screenshot must be a .png, .jpg, .jpeg, or .webp file");
  }
  if (!format.matches(bytes)) {
    throw new Error(`screenshot is not a ${format.label} file`);
  }
  return format;
}

export interface MarketplaceScreenshotFile {
  entryId: string;
  position: number;
  contentHash: string;
  extension: ScreenshotFormat["extension"];
  bytes: Uint8Array;
}

export async function readMarketplaceScreenshots(args: {
  marketplaceName: string;
  base: Extract<MarketplaceIconBase, { kind: "dir" }>;
  entries: readonly MarketplaceEntry[];
  warn?: (message: string) => void;
}): Promise<MarketplaceScreenshotFile[]> {
  const base = args.base;
  const pending: {
    entryId: string;
    screenshot: Extract<MarketplaceScreenshotLocation, { kind: "local" }>;
  }[] = [];
  for (const entry of args.entries) {
    let screenshots: MarketplaceScreenshotLocation[];
    try {
      screenshots = resolveEntryScreenshots(entry, base);
    } catch (error) {
      args.warn?.(
        `marketplace ${args.marketplaceName} entry "${entry.id}": ${marketplaceErrorMessage(error)}`,
      );
      continue;
    }
    for (const screenshot of screenshots) {
      if (screenshot.kind === "local") {
        pending.push({ entryId: entry.id, screenshot });
      }
    }
  }

  const read: MarketplaceScreenshotFile[] = [];
  const readOne = async (
    entryId: string,
    screenshot: Extract<MarketplaceScreenshotLocation, { kind: "local" }>,
  ): Promise<void> => {
    try {
      const path = await realPathInside(
        base.root,
        screenshot.path,
        `entry "${entryId}" screenshot`,
      );
      const bytes = await readBoundedImageFile(
        path,
        MARKETPLACE_SCREENSHOT_MAX_BYTES,
        "screenshot",
      );
      read.push({
        entryId,
        position: screenshot.position,
        contentHash: brandingAssetHash(bytes),
        extension: screenshotFormat(screenshot.relativePath, bytes).extension,
        bytes,
      });
    } catch (error) {
      args.warn?.(
        `marketplace ${args.marketplaceName} entry "${entryId}" screenshot ${screenshot.relativePath} was skipped: ${marketplaceErrorMessage(error)}`,
      );
    }
  };
  const worker = async (): Promise<void> => {
    for (;;) {
      const next = pending.shift();
      if (next === undefined) return;
      await readOne(next.entryId, next.screenshot);
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(MARKETPLACE_SCREENSHOT_CONCURRENCY, pending.length) },
      worker,
    ),
  );
  return read;
}

export interface StoredMarketplaceScreenshot {
  contentHash: string;
  contentType: string;
  fileName: string;
}

export type StoredMarketplaceScreenshots = ReadonlyMap<
  string,
  ReadonlyMap<number, StoredMarketplaceScreenshot>
>;

const COMMIT_FILE = ".commit";

const SCREENSHOT_FILE_PATTERN =
  /^([a-z0-9][a-z0-9-]*)\.(\d+)\.([0-9a-f]+)\.(png|jpg|webp)$/u;

const storedIndexes = new Map<string, StoredMarketplaceScreenshots>();

function screenshotsRoot(dataDir: string): string {
  return join(dataDir, "marketplaces", "screenshots");
}

function screenshotsDir(dataDir: string, marketplaceName: string): string {
  return join(screenshotsRoot(dataDir), marketplaceName);
}

function screenshotFileName(screenshot: MarketplaceScreenshotFile): string {
  return `${screenshot.entryId}.${screenshot.position}.${screenshot.contentHash}.${screenshot.extension}`;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function indexScreenshotFiles(
  fileNames: readonly string[],
): StoredMarketplaceScreenshots {
  const byEntry = new Map<string, Map<number, StoredMarketplaceScreenshot>>();
  for (const fileName of fileNames) {
    const match = SCREENSHOT_FILE_PATTERN.exec(fileName);
    if (match === null) continue;
    const [, entryId, position, contentHash, extension] = match;
    const format = SCREENSHOT_FORMATS.find(
      (candidate) => candidate.extension === extension,
    );
    if (
      entryId === undefined ||
      position === undefined ||
      contentHash === undefined ||
      format === undefined
    ) {
      continue;
    }
    let positions = byEntry.get(entryId);
    if (positions === undefined) {
      positions = new Map();
      byEntry.set(entryId, positions);
    }
    positions.set(Number(position), {
      contentHash,
      contentType: format.contentType,
      fileName,
    });
  }
  return byEntry;
}

export function storedMarketplaceScreenshots(
  dataDir: string,
  marketplaceName: string,
): StoredMarketplaceScreenshots {
  const directory = screenshotsDir(dataDir, marketplaceName);
  const cached = storedIndexes.get(directory);
  if (cached !== undefined) return cached;
  let fileNames: string[];
  try {
    fileNames = readdirSync(directory);
  } catch (error) {
    if (!isMissing(error)) throw error;
    fileNames = [];
  }
  const index = indexScreenshotFiles(fileNames);
  storedIndexes.set(directory, index);
  return index;
}

export async function readStoredMarketplaceScreenshot(
  dataDir: string,
  marketplaceName: string,
  entryId: string,
  position: number,
): Promise<{ bytes: Buffer; contentType: string; hash: string } | undefined> {
  const stored = storedMarketplaceScreenshots(dataDir, marketplaceName)
    .get(entryId)
    ?.get(position);
  if (stored === undefined) return undefined;
  try {
    const bytes = await readFile(
      join(screenshotsDir(dataDir, marketplaceName), stored.fileName),
    );
    return {
      bytes,
      contentType: stored.contentType,
      hash: stored.contentHash,
    };
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

export async function storedMarketplaceScreenshotsCommit(
  dataDir: string,
  marketplaceName: string,
): Promise<string | null> {
  try {
    return await readFile(
      join(screenshotsDir(dataDir, marketplaceName), COMMIT_FILE),
      "utf8",
    );
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

async function removeStagedScreenshotDirs(
  dataDir: string,
  marketplaceName: string,
): Promise<void> {
  const root = screenshotsRoot(dataDir);
  let names: string[];
  try {
    names = await readdir(root);
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  const prefix = `.${marketplaceName}.`;
  await Promise.all(
    names
      .filter((name) => name.startsWith(prefix))
      .map((name) => rm(join(root, name), { recursive: true, force: true })),
  );
}

export async function replaceMarketplaceScreenshots(args: {
  dataDir: string;
  marketplaceName: string;
  commit: string | null;
  screenshots: readonly MarketplaceScreenshotFile[];
}): Promise<void> {
  const root = screenshotsRoot(args.dataDir);
  const directory = screenshotsDir(args.dataDir, args.marketplaceName);
  const commit = args.commit ?? "";
  const wanted = args.screenshots.map(screenshotFileName).sort();
  const current = await readdir(directory).catch((error: unknown) => {
    if (isMissing(error)) return null;
    throw error;
  });
  if (
    current !== null &&
    (await storedMarketplaceScreenshotsCommit(
      args.dataDir,
      args.marketplaceName,
    )) === commit
  ) {
    const currentFiles = current.filter((name) => name !== COMMIT_FILE).sort();
    if (
      currentFiles.length === wanted.length &&
      currentFiles.every((name, index) => name === wanted[index])
    ) {
      storedIndexes.set(directory, indexScreenshotFiles(wanted));
      return;
    }
  }

  await mkdir(root, { recursive: true });
  await removeStagedScreenshotDirs(args.dataDir, args.marketplaceName);
  const staging = join(root, `.${args.marketplaceName}.${randomUUID()}`);
  const previous = join(root, `.${args.marketplaceName}.${randomUUID()}`);
  await mkdir(staging);
  try {
    for (const screenshot of args.screenshots) {
      await writeFile(
        join(staging, screenshotFileName(screenshot)),
        screenshot.bytes,
      );
    }
    await writeFile(join(staging, COMMIT_FILE), commit);
    await rename(directory, previous).catch((error: unknown) => {
      if (!isMissing(error)) throw error;
    });
    await rename(staging, directory);
  } catch (error) {
    storedIndexes.delete(directory);
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
  storedIndexes.set(directory, indexScreenshotFiles(wanted));
  await rm(previous, { recursive: true, force: true });
}

export async function removeMarketplaceScreenshots(
  dataDir: string,
  marketplaceName: string,
): Promise<void> {
  const directory = screenshotsDir(dataDir, marketplaceName);
  await rm(directory, { recursive: true, force: true });
  await removeStagedScreenshotDirs(dataDir, marketplaceName);
  storedIndexes.delete(directory);
}
