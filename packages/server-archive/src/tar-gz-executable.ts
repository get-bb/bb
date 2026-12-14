import { readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { Header } from "tar";
import { BLOCK_BYTES, tarPadding } from "./tar-format.js";

const gunzipAsync = promisify(gunzip);
const gzipAsync = promisify(gzip);

export async function makeTarGzEntryExecutable(
  archivePath: string,
  entryPath: string,
): Promise<void> {
  const bytes = await gunzipAsync(await readFile(archivePath));
  let offset = 0;
  while (offset < bytes.length) {
    const header = new Header(bytes, offset);
    if (header.nullBlock) {
      return;
    }
    if (header.path === entryPath) {
      const mode = header.mode ?? 0o644;
      if ((mode & 0o111) === 0o111) {
        return;
      }
      header.mode = mode | 0o111;
      header.encode(bytes, offset);
      await writeFile(archivePath, await gzipAsync(bytes));
      return;
    }
    const size = header.size ?? 0;
    offset += BLOCK_BYTES + size + tarPadding(size).length;
  }
}
