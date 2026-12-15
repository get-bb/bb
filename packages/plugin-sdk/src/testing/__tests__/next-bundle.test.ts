import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { expect, it } from "vitest";

it("keeps the complete browser Next entry small and free of React and validator runtimes", async () => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL("../../next.ts", import.meta.url))],
    platform: "browser",
    format: "esm",
    bundle: true,
    minify: true,
    write: false,
    metafile: true,
  });
  expect(
    Object.keys(result.metafile.inputs).filter((path) =>
      /(?:^|\/)node_modules\/(?:react|zod|valibot|@valibot)\//.test(path),
    ),
  ).toEqual([]);
  expect(gzipSync(result.outputFiles[0].contents).length).toBeLessThan(
    5 * 1024 + 64,
  );
});
