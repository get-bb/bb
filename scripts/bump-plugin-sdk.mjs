import {
  createUpdatedPackageContent,
  parsePackageJsonWithVersion,
  writeFilesAtomically,
} from "./lib/package-version.mjs";
// Bumps @get-bb/plugin-sdk in the two files that must always agree:
//
//   packages/domain/src/plugin-sdk-version.ts  (PLUGIN_SDK_VERSION)
//   packages/plugin-sdk/package.json           (version)
//
// With --api it does the same for @get-bb/plugin (PLUGIN_API_VERSION and
// packages/plugin/package.json).
//
// The publish job is publish-if-missing (.github/workflows/publish-bb-app.yml,
// job publish-plugin-sdk): it never republishes a version that already exists on
// npm. So any change to the package's published content — dist/, bundled-types/,
// README.md, or a consumer-facing manifest field — needs a new version, or npm
// keeps serving the old content forever. check-npm-version-guard.mjs fails CI
// when that happens and points here.
//
// Both files are written atomically: a temp file per target, then renames, with
// the originals restored if any rename fails. A half-applied bump would leave
// the repo in the exact inconsistent state this script exists to prevent.
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compareSemver, resolveVersionArgument } from "./lib/semver.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const defaultRepoRoot = resolve(dirname(scriptPath), "..");
const USAGE =
  "Usage: node scripts/bump-plugin-sdk.mjs [--api] <new-version>|--patch|--minor|--major";
const VERSION_MODULE_PATH = "packages/domain/src/plugin-sdk-version.ts";

const PACKAGES = {
  sdk: {
    name: "@get-bb/plugin-sdk",
    manifestPath: "packages/plugin-sdk/package.json",
    constant: "PLUGIN_SDK_VERSION",
  },
  api: {
    name: "@get-bb/plugin",
    manifestPath: "packages/plugin/package.json",
    constant: "PLUGIN_API_VERSION",
  },
};

const versionExport = (constant) =>
  new RegExp(`(export const ${constant} = ")([^"]+)(";)`, "u");

const defaultFileSystem = { readFile, rename, unlink, writeFile };

function readModuleVersion({ constant, content, path }) {
  const match = versionExport(constant).exec(content);

  if (match === null) {
    throw new Error(`Could not find the ${constant} export in ${path}`);
  }

  return match[2];
}

function writeModuleVersion({ constant, content, newVersion }) {
  return content.replace(
    versionExport(constant),
    (_match, prefix, _current, suffix) => `${prefix}${newVersion}${suffix}`,
  );
}

export async function bumpPluginSdk(options) {
  const repoRoot = options.repoRoot;
  const api = options.args[0] === "--api";
  const args = api ? options.args.slice(1) : options.args;
  const { name, manifestPath, constant } = PACKAGES[api ? "api" : "sdk"];
  const log = options.log;
  const fileSystem = options.fileSystem ?? defaultFileSystem;

  if (args.length !== 1) {
    throw new Error(USAGE);
  }

  const manifestAbsolutePath = resolve(repoRoot, manifestPath);
  const moduleAbsolutePath = resolve(repoRoot, VERSION_MODULE_PATH);
  const [manifestContent, moduleContent] = await Promise.all([
    fileSystem.readFile(manifestAbsolutePath, "utf8"),
    fileSystem.readFile(moduleAbsolutePath, "utf8"),
  ]);

  const packageJson = parsePackageJsonWithVersion({
    content: manifestContent,
    path: manifestPath,
  });
  const manifestVersion = packageJson.version;
  const moduleVersion = readModuleVersion({
    constant,
    content: moduleContent,
    path: VERSION_MODULE_PATH,
  });

  // Drifted sources have no single "current" version to bump from, and picking
  // one would silently pin the other. Make the operator resolve it.
  if (manifestVersion !== moduleVersion) {
    throw new Error(
      `Version mismatch before bump: ${manifestPath}=${manifestVersion} ${VERSION_MODULE_PATH}=${moduleVersion}. Set both to the same version, then bump.`,
    );
  }

  // After 1.0.0-rc.2 comes 1.0.0-rc.3. Leaving a prerelease releases the package
  // as `latest`, so that version has to be written out.
  const prerelease = /^(.+-[a-z]+\.)(\d+)$/u.exec(manifestVersion);
  const newVersion = resolveVersionArgument({
    argument:
      prerelease && args[0].startsWith("--")
        ? prerelease[1] + (Number(prerelease[2]) + 1)
        : args[0],
    currentVersion: manifestVersion,
    usage: USAGE,
  });

  if (compareSemver(newVersion, manifestVersion) <= 0) {
    throw new Error(
      `New version ${newVersion} must be greater than current ${manifestVersion}.`,
    );
  }

  await writeFilesAtomically({
    fileSystem,
    temporarySuffix: () => "plugin-sdk-bump",
    updates: [
      {
        absolutePath: manifestAbsolutePath,
        content: manifestContent,
        nextContent: createUpdatedPackageContent({
          content: manifestContent,
          packageJson,
          newVersion,
        }),
      },
      {
        absolutePath: moduleAbsolutePath,
        content: moduleContent,
        nextContent: writeModuleVersion({
          constant,
          content: moduleContent,
          newVersion,
        }),
      },
    ],
  });

  log(
    `Bumped: ${name} ${manifestVersion} → ${newVersion} (${manifestPath} + ${VERSION_MODULE_PATH})`,
  );
  if (api)
    log(
      "Before you release it: node packages/plugin/scripts/contracts.mjs --archive",
    );
}

async function main() {
  const repoRoot = process.env.BB_BUMP_PLUGIN_SDK_REPO_ROOT ?? defaultRepoRoot;

  await bumpPluginSdk({
    args: process.argv.slice(2),
    log: console.log,
    repoRoot,
  });
}

if (resolve(process.argv[1] ?? "") === scriptPath) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);

    console.error(message);
    process.exitCode = 1;
  });
}
