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
  for (let offset = 0; offset < bytes.length;) {
    const header = new Header(bytes, offset);
    if (header.path === entryPath) {
      header.mode = (header.mode ?? 0o644) | 0o111;
      header.encode(bytes, offset);
      await writeFile(archivePath, await gzipAsync(bytes));
      return;
    }
    const size = header.size ?? 0;
    offset += BLOCK_BYTES + size + tarPadding(size).length;
  }
  throw new Error(`The package archive has no ${entryPath}`);
}
