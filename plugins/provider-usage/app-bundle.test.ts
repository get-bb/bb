import { readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";

it("keeps the Provider usage boot entry below 32 KiB gzipped", async () => {
  const bundle = await readFile(
    new URL("./.bundled-runtime/dist/app.js", import.meta.url),
  );
  expect(gzipSync(bundle).length).toBeLessThan(32 * 1024);
});
