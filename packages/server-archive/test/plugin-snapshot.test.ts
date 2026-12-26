import { renameSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { makeTempDir } from "@bb/test-helpers";
import { expect, it } from "vitest";
import {
  extractServerArchive,
  type ServerArchiveSourceFile,
  writeServerArchive,
} from "../src/index.js";

async function replaceAfterPlanning(
  root: string,
  files: ServerArchiveSourceFile[],
): Promise<string> {
  const outPath = join(root, "export.tgz");
  await writeServerArchive({
    outPath,
    files,
    get manifest() {
      renameSync(join(root, "pending"), join(root, "current"));
      return {
        createdAt: Date.now(),
        bbVersion: "test",
        protocolVersion: 1,
        migrationCount: 0,
        sourceDataDir: root,
        sourceServerHostId: null,
        serverMoveExperiment: true,
      };
    },
  });
  return outPath;
}

it.each(["files", "secrets"])(
  "archives the planned plugin %s bytes across a replacement",
  async (directory) => {
    const root = await makeTempDir();
    const sourcePath = join(root, "current");
    const archivePath = `plugins/docs/${directory}/sync/cursor`;
    await writeFile(sourcePath, "revision 1");
    await writeFile(join(root, "pending"), "revision 2");

    const outPath = await replaceAfterPlanning(root, [
      { archivePath, sourcePath },
    ]);
    const destinationDir = join(root, "unpacked");
    await extractServerArchive({ archivePath: outPath, destinationDir });
    expect(await readFile(sourcePath, "utf8")).toBe("revision 2");
    expect(
      await readFile(join(destinationDir, "files", archivePath), "utf8"),
    ).toBe("revision 1");
  },
);

it.each([
  ["config.json", 10],
  ["plugins/cache/files/item", 10],
  ["plugins/docs/files/large", 256 * 1024 + 1],
])("still checks streamed bytes for %s", async (archivePath, size) => {
  const root = await makeTempDir();
  const sourcePath = join(root, "current");
  await writeFile(sourcePath, Buffer.alloc(size));
  await writeFile(join(root, "pending"), Buffer.alloc(size, 1));
  await expect(
    replaceAfterPlanning(root, [{ archivePath, sourcePath }]),
  ).rejects.toMatchObject({ code: "digest_mismatch" });
});

it("streams further plugin state once snapshots reach 16 MiB", async () => {
  const root = await makeTempDir();
  const filler = join(root, "filler");
  await writeFile(filler, Buffer.alloc(256 * 1024));
  const files = Array.from({ length: 64 }, (_, index) => ({
    archivePath: `plugins/docs/files/${index}`,
    sourcePath: filler,
  }));
  const sourcePath = join(root, "current");
  await writeFile(sourcePath, "first");
  await writeFile(join(root, "pending"), "later");
  files.push({ archivePath: "plugins/docs/secrets/cursor", sourcePath });
  await expect(replaceAfterPlanning(root, files)).rejects.toMatchObject({
    code: "digest_mismatch",
  });
});
