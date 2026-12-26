import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { isFsErrorWithCode } from "./fs-errors.js";
import {
  hashFile,
  publishFileWithoutReplacing,
  type WrittenFile,
  writeVerifiedFile,
  type VerifiedFileMode,
} from "./verified-file-transfer.js";

const DEFAULT_CREATE_MODE = 0o666;
const pendingWrites = new Map<string, Promise<ReplaceFileResult>>();

export type ReplaceFileResult =
  | { outcome: "written"; sha256: string; sizeBytes: number }
  | { outcome: "conflict"; currentSha256: string | null };

interface ReplaceFileArgs {
  contents: Buffer;
  expectedSha256?: string | null;
  mode?: number;
  path: string;
  prepareParent?: () => Promise<void>;
}

async function readCurrentSha256(filePath: string): Promise<string | null> {
  const latest = await hashFile(filePath).catch(() => null);
  return latest?.sha256 ?? null;
}

async function publishTemporaryFile(
  args: ReplaceFileArgs,
  temporaryPath: string,
  written: WrittenFile,
): Promise<ReplaceFileResult> {
  if (args.expectedSha256 === null) {
    if (!(await publishFileWithoutReplacing(temporaryPath, args.path))) {
      return {
        outcome: "conflict",
        currentSha256: await readCurrentSha256(args.path),
      };
    }
  } else {
    if (args.expectedSha256 !== undefined) {
      const currentSha256 = await readCurrentSha256(args.path);
      if (currentSha256 !== args.expectedSha256) {
        return { outcome: "conflict", currentSha256 };
      }
    }
    await fs.rename(temporaryPath, args.path);
  }
  return { outcome: "written", ...written };
}

export async function replaceFile(
  args: ReplaceFileArgs,
): Promise<ReplaceFileResult> {
  const key = path.resolve(args.path);
  const previous = pendingWrites.get(key) ?? Promise.resolve();
  const current = previous
    .catch(() => undefined)
    .then(() => replaceInTurn(args));
  pendingWrites.set(key, current);
  try {
    return await current;
  } finally {
    if (pendingWrites.get(key) === current) pendingWrites.delete(key);
  }
}

async function replaceInTurn(
  args: ReplaceFileArgs,
): Promise<ReplaceFileResult> {
  await args.prepareParent?.();
  let currentSha256: string | null = null;
  let currentMode: number | undefined;
  try {
    const stat = await fs.stat(args.path);
    if (args.expectedSha256 !== undefined || !stat.isFile()) {
      currentSha256 = (await hashFile(args.path)).sha256;
    } else {
      const handle = await fs.open(args.path, "r");
      await handle.close();
    }
    currentMode = stat.mode & 0o777;
  } catch (error) {
    if (!isFsErrorWithCode(error, "ENOENT")) {
      throw error;
    }
  }
  if (
    args.expectedSha256 !== undefined &&
    args.expectedSha256 !== currentSha256
  ) {
    return { outcome: "conflict", currentSha256 };
  }

  const preservedMode: VerifiedFileMode | null =
    currentMode === undefined ? null : { kind: "exact", mode: currentMode };
  const requestedMode: VerifiedFileMode | null =
    args.mode === undefined ? null : { kind: "create", mode: args.mode };
  const mode =
    (args.expectedSha256 === undefined
      ? (preservedMode ?? requestedMode)
      : (requestedMode ?? preservedMode)) ??
    ({ kind: "create", mode: DEFAULT_CREATE_MODE } as const);
  const temporaryPath = path.join(
    path.dirname(args.path),
    `.bb-write-${randomUUID()}`,
  );
  try {
    let written: WrittenFile;
    try {
      written = await writeVerifiedFile({
        destinationPath: temporaryPath,
        durable: true,
        expected: {
          maxBytes: args.contents.length,
          sha256: null,
          sizeBytes: args.contents.length,
        },
        label: `File ${args.path}`,
        mode,
        source: [args.contents],
      });
    } catch (error) {
      if (
        currentMode !== undefined &&
        args.expectedSha256 === undefined &&
        (isFsErrorWithCode(error, "EACCES") ||
          isFsErrorWithCode(error, "EPERM"))
      ) {
        await fs.writeFile(args.path, args.contents);
        return {
          outcome: "written",
          sha256: createHash("sha256").update(args.contents).digest("hex"),
          sizeBytes: args.contents.length,
        };
      }
      throw error;
    }
    return await publishTemporaryFile(args, temporaryPath, written);
  } finally {
    await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}
