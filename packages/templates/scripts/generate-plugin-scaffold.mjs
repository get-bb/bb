// Generates src/generated/plugin-starter-files.generated.ts: the
// `bb plugin new` starter component set from the plugin component registry,
// plus the npm deps a scaffold needs to build and typecheck them.
//
// The output is not committed. turbo runs this as
// `@bb/templates#generate:plugin-scaffold` before any task that resolves
// @bb/templates sources (see the `@bb/templates#topo` task in turbo.json).
//
//   node packages/templates/scripts/generate-plugin-scaffold.mjs
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeGeneratedFile } from "./write-generated.mjs";
import {
  RUNTIME_SLOT_BY_SPECIFIER,
  SHIMMED_TYPE_PACKAGES,
} from "../../plugin-build/src/runtime-shims.mjs";

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

// Embed the `bb plugin new` starter component set from the plugin
// component registry (plugin design §5.5): the transitive closure of the
// starter items, as {target, content} pairs, plus the npm deps a scaffold
// needs to build (dependencies) and typecheck (devDependencies) them, and
// the full shimmed-package set for types — versions mirrored from apps/app
// so vendored source and declarations match what the app ships. Read by
// file path — NOT a package import — same as the plugin-sdk dts embed above.
// Regenerate the registry FIRST
// (node packages/plugin-registry/scripts/build-registry.mjs), then this.
// The scaffold's todo page uses button, card, input, and checkbox; dialog is
// vendored so the next feature has a confirm step ready.
const STARTER_ITEMS = ["button", "card", "input", "checkbox", "dialog"];
// Shimmed packages are runtime-provided (devDependencies for types only);
// everything else a starter component imports must be a real dependency for
// esbuild to bundle. Both lists come from the build's own shim table,
// read by file path like the registry (@bb/templates cannot depend on
// @bb/plugin-build without a workspace cycle).
const SHIMMED_SPECIFIERS = new Set(Object.keys(RUNTIME_SLOT_BY_SPECIFIER));
const registryDir = path.join(packageRoot, "..", "plugin-registry", "r");
const appPackageJson = JSON.parse(
  await readFile(
    path.join(packageRoot, "..", "..", "apps", "app", "package.json"),
    "utf8",
  ),
);
const starterFiles = [];
const starterBundledDeps = new Set();
// Every shimmed package, not only those the starter components import: the
// plugin guide tells authors to import any of them freely, and `bb plugin
// build` shims them all — but tsc resolves through node_modules, so each one
// needs its declarations installed for the import to typecheck (#2072).
const shimmedTypeDeps = new Set(SHIMMED_TYPE_PACKAGES);
{
  const seenItems = new Set();
  const itemQueue = [...STARTER_ITEMS];
  while (itemQueue.length > 0) {
    const itemName = itemQueue.pop();
    if (seenItems.has(itemName)) continue;
    seenItems.add(itemName);
    const item = JSON.parse(
      await readFile(path.join(registryDir, `${itemName}.json`), "utf8"),
    );
    for (const file of item.files ?? []) {
      starterFiles.push({ target: file.target, content: file.content });
    }
    for (const dep of item.dependencies ?? []) {
      if (SHIMMED_SPECIFIERS.has(dep)) {
        if (!shimmedTypeDeps.has(dep)) {
          throw new Error(
            `starter dep "${dep}" is shimmed but missing from SHIMMED_TYPE_PACKAGES`,
          );
        }
        continue;
      }
      starterBundledDeps.add(dep);
    }
    itemQueue.push(
      ...(item.registryDependencies ?? []).map((name) =>
        name.replace(/^@bb\//, ""),
      ),
    );
  }
}
starterFiles.sort((a, b) => {
  if (a.target < b.target) return -1;
  if (a.target > b.target) return 1;
  return 0;
});
function usePluginPackage(target, content) {
  const next = content
    .replace(
      /import \{\s*experimental_Icon,\s*type ExperimentalIconProps,?\s*\} from "@get-bb\/plugin-sdk\/app";/,
      'import { Ui } from "@get-bb/plugin";\nimport type { IconProps as BbIconProps } from "@get-bb/plugin/ui";',
    )
    .replaceAll(/\bexperimental_Icon\b/g, "Ui.Icon")
    .replaceAll("ExperimentalIconProps", "BbIconProps");
  if (/plugin-sdk|experimental_/.test(next))
    throw new Error(`${target} still uses the V1 plugin SDK`);
  return next;
}
const previewComponents = Object.fromEntries(
  starterFiles
    .map(({ target, content }) => [target, usePluginPackage(target, content)])
    .filter(([, content], index) => content !== starterFiles[index].content),
);
function versionedDeps(names) {
  return Object.fromEntries(
    [...names].sort().map((name) => {
      const version = appPackageJson.dependencies?.[name];
      if (!version) {
        throw new Error(
          `starter dep "${name}" missing from apps/app dependencies`,
        );
      }
      return [name, version];
    }),
  );
}
const starterOutputPath = path.join(
  packageRoot,
  "src",
  "generated",
  "plugin-starter-files.generated.ts",
);
const starterOutput = `/* oxlint-disable */
// Generated by packages/templates/scripts/generate-plugin-scaffold.mjs from
// packages/plugin-registry/r (starter items: ${STARTER_ITEMS.join(", ")}).
// Do not edit directly.

export interface PluginStarterFile {
  /** Path relative to the plugin root, e.g. "components/ui/button.tsx". */
  target: string;
  content: string;
}

export const PLUGIN_STARTER_FILES: readonly PluginStarterFile[] = ${JSON.stringify(starterFiles, null, 2)};

/** The starter components that differ on \`@get-bb/plugin\`. */
export const PLUGIN_PREVIEW_COMPONENTS: Readonly<Record<string, string>> = ${JSON.stringify(previewComponents, null, 2)};

/** npm deps \`bb plugin build\` bundles — must be installed to build. */
export const PLUGIN_STARTER_DEPENDENCIES: Readonly<Record<string, string>> = ${JSON.stringify(versionedDeps(starterBundledDeps), null, 2)};

/**
 * Every package \`bb plugin build\` shims to the host runtime, at the host's
 * version — installed for editor/tsc types only, never bundled.
 */
export const PLUGIN_SHIMMED_TYPE_DEPENDENCIES: Readonly<Record<string, string>> = ${JSON.stringify(versionedDeps(shimmedTypeDeps), null, 2)};
`;

await writeGeneratedFile(starterOutputPath, starterOutput);
