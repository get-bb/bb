import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { expect, it } from "vitest";

it("adds little to a plugin's app bundle, and no second React or validator", async () => {
  const { metafile, outputFiles } = await build({
    stdin: {
      contents: 'export * from "../index.js"; export * from "../app.js";',
      resolveDir: fileURLToPath(new URL(".", import.meta.url)),
      loader: "ts",
    },
    conditions: ["source"],
    external: ["react", "@get-bb/plugin-sdk", "@get-bb/plugin-sdk/app"],
    platform: "browser",
    format: "esm",
    bundle: true,
    minify: true,
    write: false,
    metafile: true,
  });
  expect(
    Object.keys(metafile.inputs).filter((path) =>
      /(?:^|\/)node_modules\//.test(path),
    ),
  ).toEqual([]);
  const size = gzipSync(outputFiles[0]!.contents).length;
  expect(size).toBeLessThan(5.25 * 1024);
});
