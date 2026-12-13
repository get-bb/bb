// Regenerates src/generated/plugin-theme.generated.ts from the host app's
// Tailwind theme entry (apps/app/src/components/ui/theme.css) and the
// repo-installed tw-animate-css.
//
// The plugin CSS pass (`bb plugin build`) compiles utilities against the same
// semantic tokens the host uses (`bg-background`, `text-sm`, `animate-in`, …).
// Both inputs are embedded as strings so the packaged CLI needs no runtime
// resolution of app source or style-only npm exports (tw-animate-css exports
// only a `style` condition — require.resolve cannot reach it).
//
// The output is not committed: turbo runs this as `@bb/plugin-build#generate`
// (see turbo.json) before every task that resolves this package's sources.
//
//   node packages/plugin-build/scripts/generate-plugin-theme.mjs
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { optimize } from "@tailwindcss/node";
import { __unstable__loadDesignSystem, compile } from "tailwindcss";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.join(scriptDir, "..");
const repoRoot = path.join(packageRoot, "..", "..");
const themeCssPath = path.join(
  repoRoot,
  "apps",
  "app",
  "src",
  "components",
  "ui",
  "theme.css",
);
// Read through apps/app's node_modules link so we vendor exactly the version
// the app ships (its package.json exports block require.resolve, so plain
// path reads are the only way in).
const twAnimateDir = path.join(
  repoRoot,
  "apps",
  "app",
  "node_modules",
  "tw-animate-css",
);
const outPath = path.join(
  packageRoot,
  "src",
  "generated",
  "plugin-theme.generated.ts",
);
const hostTailwindCssPath = path.join(
  packageRoot,
  "src",
  "generated",
  "host-tailwind.css",
);

/**
 * Extract every top-level `@theme … { … }` block (brace-counted so a nested
 * `@keyframes` inside a theme block cannot truncate the extraction). The
 * `:root` palettes, `@layer` rules, and media overrides around them stay
 * host-only: the host defines those custom properties at runtime and plugin
 * sheets read them live.
 *
 * `@theme inline` blocks become `@theme inline reference`. Inline tokens are
 * substituted into utilities at compile time (`.bg-background {
 * background-color: var(--background) }`), so the `:root { --color-background:
 * var(--background); --font-sans: var(--font-sans); … }` block Tailwind would
 * also emit is never read by the plugin's own rules — it only duplicates the
 * host's theme layer in every plugin sheet. Non-inline blocks keep emitting
 * their variables: their utilities reference `var(--text-2xs)` and the host
 * only defines the tokens it uses itself.
 */
function extractThemeBlocks(css) {
  const blocks = [];
  const re = /@theme\b([^{]*)\{/g;
  let match;
  while ((match = re.exec(css)) !== null) {
    let depth = 1;
    let i = re.lastIndex;
    while (i < css.length && depth > 0) {
      const ch = css[i];
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
      i += 1;
    }
    if (depth !== 0) {
      throw new Error(`unbalanced braces in @theme block at ${match.index}`);
    }
    const options = match[1].trim().split(/\s+/).filter(Boolean);
    if (options.includes("inline") && !options.includes("reference")) {
      options.push("reference");
    }
    const prelude =
      options.length === 0 ? "@theme {" : `@theme ${options.join(" ")} {`;
    blocks.push(prelude + css.slice(re.lastIndex, i));
    re.lastIndex = i;
  }
  if (blocks.length === 0) {
    throw new Error(`no @theme blocks found in ${themeCssPath}`);
  }
  return blocks;
}

const PLUGIN_CUSTOM_VARIANTS = ["touch"];

function extractCustomVariants(css, names) {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return names.map((name) => {
    const match = new RegExp(
      `@custom-variant\\s+${name}\\s+\\([^;]*\\)\\s*;`,
    ).exec(source);
    if (match === null) {
      throw new Error(
        `no @custom-variant ${name} statement found in ${themeCssPath}`,
      );
    }
    return match[0].replace(/\s+/g, " ");
  });
}

async function compileHostTailwind(input) {
  const require = createRequire(import.meta.url);
  const tailwindThemePath = require.resolve("tailwindcss/theme.css");
  const tailwindTheme = await readFile(tailwindThemePath, "utf8");
  const options = {
    base: packageRoot,
    loadStylesheet: async (id, base) => {
      if (id !== "tailwindcss/theme.css") {
        throw new Error(`unexpected stylesheet import ${id}`);
      }
      return { base, path: tailwindThemePath, content: tailwindTheme };
    },
  };
  const designSystem = await __unstable__loadDesignSystem(input, options);
  const compiler = await compile(input, options);
  const variants = designSystem
    .getVariants()
    .flatMap((variant) =>
      variant.values.length === 0
        ? [variant.name]
        : variant.values.map((value) => `${variant.name}-${value}`),
    );
  const css = compiler.build([
    ...designSystem.getClassList().map(([className]) => className),
    ...variants.map((variant) => `${variant}:flex`),
  ]);
  const registrations = css.match(/@property [^{]+\{[^}]*\}/g) ?? [];
  if (registrations.length === 0) {
    throw new Error("Tailwind emitted no @property registrations");
  }
  return (
    [
      extractLayer(css, "properties"),
      extractLayer(css, "theme"),
      ...registrations,
    ].join("\n") + "\n"
  );
}

function extractLayer(css, name) {
  const start = css.indexOf(`@layer ${name} {`);
  if (start < 0) throw new Error(`Tailwind emitted no ${name} layer`);
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces in the ${name} layer`);
}

async function writeIfChanged(filePath, content) {
  let existing = null;
  try {
    existing = await readFile(filePath, "utf8");
  } catch {}
  if (existing === content) {
    console.log(`${path.basename(filePath)} up to date`);
    return;
  }
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.tmp`;
  try {
    await writeFile(tempPath, content);
    await rename(tempPath, filePath);
  } finally {
    await rm(tempPath, { force: true });
  }
  console.log(`wrote ${path.relative(repoRoot, filePath)}`);
}

function escapeTemplateLiteral(value) {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/`/g, "\\`")
    .replace(/\$\{/g, "\\${");
}

const [themeCss, twAnimateCss, twAnimatePackageJson] = await Promise.all([
  readFile(themeCssPath, "utf8"),
  readFile(path.join(twAnimateDir, "dist", "tw-animate.css"), "utf8"),
  readFile(path.join(twAnimateDir, "package.json"), "utf8"),
]);
const twAnimateVersion = JSON.parse(twAnimatePackageJson).version;
const themeBlocks = [
  ...extractCustomVariants(themeCss, PLUGIN_CUSTOM_VARIANTS),
  ...extractThemeBlocks(themeCss),
].join("\n\n");
const hostTailwindCss = await compileHostTailwind(
  [
    `@layer theme, utilities;`,
    `@import "tailwindcss/theme.css" layer(theme);`,
    twAnimateCss,
    themeBlocks,
    `@layer utilities {`,
    `  @tailwind utilities;`,
    `}`,
    ``,
  ].join("\n"),
);

const generated = `// Generated by scripts/generate-plugin-theme.mjs — do not edit.
// Source of truth: apps/app/src/components/ui/theme.css (+ the repo's
// installed tw-animate-css). Regenerate after either changes:
//
//   node packages/plugin-build/scripts/generate-plugin-theme.mjs

/**
 * The host app's \`@theme\` blocks: the semantic-token bridge
 * (\`--color-background: var(--background)\`, radius, fonts, shadows — as
 * \`inline reference\`, so no plugin sheet re-declares them on \`:root\`) plus the
 * typography-scale overrides. Values resolve against the host's live CSS
 * variables at runtime, so plugin-compiled utilities track the active theme.
 */
export const PLUGIN_THEME_CSS = \`${escapeTemplateLiteral(themeBlocks)}\`;

/** Vendored tw-animate-css@${twAnimateVersion} (the version apps/app ships). */
export const TW_ANIMATE_CSS = \`${escapeTemplateLiteral(twAnimateCss.trimEnd())}\`;

export const HOST_TAILWIND_CSS = \`${escapeTemplateLiteral(
  [true, false]
    .map((minify) => optimize(hostTailwindCss, { minify }).code)
    .join("\n"),
)}\`;
`;

await writeIfChanged(outPath, generated);
await writeIfChanged(hostTailwindCssPath, hostTailwindCss);

await writeIfChanged(
  path.join(packageRoot, "src", "generated", "host-tailwind-version.ts"),
  `export const HOST_TAILWIND_VERSION = "${createHash("sha256").update(hostTailwindCss).digest("hex")}";\n`,
);
