import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { rollup } from "rollup";
import { dts } from "rollup-plugin-dts";

const sdk = new URL("../../plugin-sdk/", import.meta.url);
const manifest = JSON.parse(
  await readFile(new URL("package.json", sdk), "utf8"),
);
const source = fileURLToPath(new URL(manifest.exports["."].types, sdk));

for (const name of ["server-bridge", "environment-types", "machine-types"]) {
  const entry = fileURLToPath(
    new URL("../dist/" + name + ".d.ts", import.meta.url),
  );
  const bundle = await rollup({
    input: entry,
    plugins: [
      {
        name: "provider-bridge-type-only",
        resolveId(id) {
          if (id === entry) return entry;
          if (id === manifest.name) return source;
          return false;
        },
      },
      dts(),
    ],
  });
  try {
    const {
      output: [chunk],
    } = await bundle.generate({ format: "es" });
    if (chunk.imports.some((name) => name !== "zod"))
      throw Error(
        "Unexpected bridge type imports: " + chunk.imports.join(", "),
      );
    const declarations = chunk.code.replace(/^\/\/.*\n/gm, "");
    if (declarations.includes(manifest.name) || declarations.includes("@bb/"))
      throw Error("Unexpected private bridge reference");
    await writeFile(entry, declarations);
  } finally {
    await bundle.close();
  }
}
