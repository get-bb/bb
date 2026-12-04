/**
 * Builds what an agent starts an app from, in `dist/` (`pnpm build` runs it; package/build.ts
 * copies `dist/` into the npm package at the same path):
 *
 *   kit/app-kit.js            app-kit for a backend: one file, `ws` inside, run by `node` with
 *                             nothing to install
 *   kit/app-kit-frontend.js   app-kit for a page: one browser module, no bundler needed
 *   kit/bb-box.css            bb box's look for a page without React, light and dark
 *   kit/bb-box.js             the small helpers such a page wants (elements, times in words,
 *                             a dialog that asks)
 *   kit/inter.woff2           Inter, the shell's face, which bb-box.css loads, and its licence
 *   starter/                  the starter app (`app/` here) with the kit in its vendor folders
 *   starter.tgz               the same folder packed, as an install takes it
 *   guide.md                  the guide, with this box's addresses still to fill in
 *
 * The kit files are made by rolldown, as the package's programs are, from app-kit's own source,
 * so they are app-kit as it is in this checkout.
 */
import {
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "rolldown";
import { pack } from "./pack.ts";

const here = dirname(fileURLToPath(import.meta.url));
/** What a page is given, in its `vendor/`. */
const pageKit = [
  "app-kit-frontend.js",
  "bb-box.css",
  "bb-box.js",
  "inter.woff2",
  "inter-license.txt",
];
const root = join(here, "../..");
const out = join(here, "dist");
const kit = join(root, "packages/app-kit");
const { version } = JSON.parse(
  readFileSync(join(root, "package/package.json"), "utf8"),
);
const ws = join(kit, "node_modules/ws");
const wsVersion = JSON.parse(
  readFileSync(join(ws, "package.json"), "utf8"),
).version;

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "kit"), { recursive: true });

const files = [
  {
    input: "src/index.ts",
    file: "app-kit.js",
    platform: "node",
    banner:
      `/*! app-kit for a backend, from bb box ${version}. One file, with nothing to install: ` +
      `import it from your server.js. Do not edit it; replace it with a newer copy. MIT.\n` +
      `It holds ws ${wsVersion}, under this license:\n\n` +
      `${readFileSync(join(ws, "LICENSE"), "utf8").trim()}\n*/`,
  },
  {
    input: "src/frontend.ts",
    file: "app-kit-frontend.js",
    platform: "browser",
    banner:
      `/*! app-kit for a page, from bb box ${version}. One browser module: import it from ` +
      `your page. Do not edit it; replace it with a newer copy. MIT. */`,
  },
] as const;
for (const { input, file, platform, banner } of files) {
  await build({
    input: join(kit, input),
    cwd: kit,
    platform,
    logLevel: "warn",
    output: {
      file: join(out, "kit", file),
      format: "esm",
      codeSplitting: false,
      banner,
    },
    write: true,
  });
}
// The page's look and helpers, as written, and Inter, the shell's face, from the package the
// shell has it from (latin, variable weight), with its licence.
for (const file of ["bb-box.css", "bb-box.js"])
  cpSync(join(here, "kit", file), join(out, "kit", file));
// @bb-box/ui depends on it, for the shell and the apps built with React.
const inter = join(root, "packages/ui/node_modules/@fontsource-variable/inter");
cpSync(
  join(inter, "files/inter-latin-wght-normal.woff2"),
  join(out, "kit/inter.woff2"),
);
cpSync(join(inter, "LICENSE"), join(out, "kit/inter-license.txt"));

// The starter: its own files, and the kit where its backend and its page import it from.
const starter = join(out, "starter");
cpSync(join(here, "app"), starter, { recursive: true });
mkdirSync(join(starter, "vendor"));
mkdirSync(join(starter, "public/vendor"));
cpSync(join(out, "kit/app-kit.js"), join(starter, "vendor/app-kit.js"));
for (const file of pageKit)
  cpSync(join(out, "kit", file), join(starter, "public/vendor", file));
writeFileSync(join(out, "starter.tgz"), pack(starter));
cpSync(join(here, "guide.md"), join(out, "guide.md"));

const size = (file: string) =>
  `${(readFileSync(join(out, file)).length / 1024).toFixed(0)} KB`;
console.log(
  `built packages/starter/dist: kit/app-kit.js ${size("kit/app-kit.js")}, ` +
    `kit/app-kit-frontend.js ${size("kit/app-kit-frontend.js")}, ` +
    `starter.tgz ${size("starter.tgz")}`,
);
