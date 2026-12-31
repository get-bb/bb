import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { CORE_PLUGIN_DIRECTORIES } from "@bb/domain";
import { copyVerifiedFile, hashFile } from "@bb/file-transfer";

const SNAPSHOT_FILE = /^[a-f0-9]{64}\.js(?:\.[a-f0-9-]+\.tmp)?$/u;

interface PluginHostSnapshotArgs {
  dataDir: string;
  pluginId: string;
  sourcePath: string;
  digest: string;
  byteLength: number;
  servedPath: string | null;
}

export function pluginHostRuntimeDirectory(
  dataDir: string,
  pluginId: string,
): string {
  return join(
    dataDir,
    "plugins",
    CORE_PLUGIN_DIRECTORIES.runtime,
    "host",
    createHash("sha256").update(pluginId).digest("hex"),
  );
}

async function isIntact(path: string, digest: string): Promise<boolean> {
  return hashFile(path).then(
    ({ sha256 }) => sha256 === digest,
    () => false,
  );
}

export async function snapshotPluginHostArtifact(
  args: PluginHostSnapshotArgs,
): Promise<string> {
  const directory = pluginHostRuntimeDirectory(args.dataDir, args.pluginId);
  const path = join(directory, `${args.digest}.js`);
  if (!(await isIntact(path, args.digest))) {
    await mkdir(directory, { recursive: true });
    const stagedPath = `${path}.${randomUUID()}.tmp`;
    await copyVerifiedFile({
      destinationPath: stagedPath,
      expected: {
        maxBytes: args.byteLength,
        sha256: args.digest,
        sizeBytes: args.byteLength,
      },
      label: `host artifact for plugin "${args.pluginId}"`,
      mode: 0o600,
      sourcePath: args.sourcePath,
    });
    await rename(stagedPath, path);
  }
  for (const name of await readdir(directory)) {
    const candidate = join(directory, name);
    if (
      SNAPSHOT_FILE.test(name) &&
      candidate !== path &&
      candidate !== args.servedPath
    ) {
      await rm(candidate, { force: true }).catch(() => undefined);
    }
  }
  return path;
}
