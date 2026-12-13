import { readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import { withManagedJsonFile } from "./managed-json-file.js";
import { isProcessRunning } from "./verified-process-stop.js";

const BB_APP_RUNTIME_FILE_NAME = "bb-app-runtime.json";

const bbAppRuntimeFileSchema = z.object({
  entryPath: z.string().min(1),
  pid: z.number().int().positive(),
  surface: z.string().min(1),
  serverUrl: z.string().min(1),
  startedAt: z.string().min(1),
  version: z.string().min(1),
});

export type BbAppRuntimeFile = z.infer<typeof bbAppRuntimeFileSchema>;

interface WriteBbAppRuntimeFileArgs {
  dataDir: string;
  entryPath: string;
  pid: number;
  serverUrl: string;
  startedAt: string;
  surface: string;
  version: string;
}

export function formatBbAppRuntimeFilePath(dataDir: string): string {
  return join(dataDir, BB_APP_RUNTIME_FILE_NAME);
}

function runtimeRecord(args: WriteBbAppRuntimeFileArgs): BbAppRuntimeFile {
  return {
    entryPath: args.entryPath,
    pid: args.pid,
    serverUrl: args.serverUrl,
    startedAt: args.startedAt,
    surface: args.surface,
    version: args.version,
  };
}

export async function writeBbAppRuntimeFile(
  args: WriteBbAppRuntimeFileArgs,
): Promise<void> {
  return withManagedJsonFile(
    formatBbAppRuntimeFilePath(args.dataDir),
    (publish) => publish(runtimeRecord(args)),
  );
}

export async function claimBbAppRuntimeFile(
  args: WriteBbAppRuntimeFileArgs & { isRunning?: (pid: number) => boolean },
): Promise<boolean> {
  const isRunning = args.isRunning ?? isProcessRunning;
  return withManagedJsonFile(
    formatBbAppRuntimeFilePath(args.dataDir),
    async (publish) => {
      const existing = await readBbAppRuntimeFile(args.dataDir);
      if (
        existing !== null &&
        existing.pid !== args.pid &&
        isRunning(existing.pid)
      ) {
        return false;
      }
      await publish(runtimeRecord(args));
      return true;
    },
  );
}

export async function clearOwnBbAppRuntimeFile(args: {
  dataDir: string;
  pid: number;
}): Promise<boolean> {
  const path = formatBbAppRuntimeFilePath(args.dataDir);
  return withManagedJsonFile(path, async () => {
    const runtimeFile = await readBbAppRuntimeFile(args.dataDir);
    if (runtimeFile === null || runtimeFile.pid !== args.pid) {
      return false;
    }
    await rm(path, { force: true });
    return true;
  });
}

export function bbAppRuntimeVerifyTokens(entryPath: string): string[] {
  return [entryPath, basename(entryPath)];
}

export async function readBbAppRuntimeFile(
  dataDir: string,
): Promise<BbAppRuntimeFile | null> {
  let rawContents: string;
  try {
    rawContents = await readFile(formatBbAppRuntimeFilePath(dataDir), "utf8");
  } catch {
    return null;
  }

  try {
    const parsed = bbAppRuntimeFileSchema.safeParse(JSON.parse(rawContents));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
