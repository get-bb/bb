const { execFileSync, spawn } = require("node:child_process");
const {
  chmod,
  cp,
  readFile,
  readdir,
  rm,
  writeFile,
} = require("node:fs/promises");
const { createRequire } = require("node:module");
const path = require("node:path");

const desktopPackageRoot = path.resolve(__dirname, "..");

const NODE_MODULES_DIRECTORY = "node_modules";
const NODE_PTY_PACKAGE_NAME = "node-pty";
const BETTER_SQLITE3_PACKAGE_NAME = "better-sqlite3";
const PARCEL_WATCHER_PACKAGE_NAME = "@parcel/watcher";
const PACKAGED_NATIVE_PACKAGE_NAMES = [
  NODE_PTY_PACKAGE_NAME,
  BETTER_SQLITE3_PACKAGE_NAME,
  PARCEL_WATCHER_PACKAGE_NAME,
];

const NODE_PTY_PREBUILD_PLATFORMS = ["darwin-arm64", "darwin-x64"];
const NODE_PTY_SPAWN_HELPER_RELATIVE_PATHS = [
  path.join("build", "Release", "spawn-helper"),
  ...NODE_PTY_PREBUILD_PLATFORMS.map((platform) =>
    path.join("prebuilds", platform, "spawn-helper"),
  ),
];
const NODE_PTY_ASAR_HELPER_PATH_REWRITE =
  "helperPath = helperPath.replace('app.asar', 'app.asar.unpacked');";
const NODE_PTY_IDEMPOTENT_ASAR_HELPER_PATH_REWRITE =
  "helperPath = helperPath.replace(/app\\.asar(?!\\.unpacked)/g, 'app.asar.unpacked');";

async function isDirectory(directoryPath) {
  try {
    const entry = await readdir(directoryPath, { withFileTypes: true });
    return Array.isArray(entry);
  } catch {
    return false;
  }
}

function packageNameForNodeModulesDirectory(directoryPath) {
  const parentDirectory = path.dirname(directoryPath);
  if (path.basename(parentDirectory) === NODE_MODULES_DIRECTORY) {
    return path.basename(directoryPath);
  }

  const nodeModulesDirectory = path.dirname(parentDirectory);
  if (
    path.basename(nodeModulesDirectory) === NODE_MODULES_DIRECTORY &&
    path.basename(parentDirectory).startsWith("@")
  ) {
    return `${path.basename(parentDirectory)}/${path.basename(directoryPath)}`;
  }

  return undefined;
}

async function findPackageDirectories(rootPath, packageNames) {
  const packageNameSet = new Set(packageNames);
  const matches = new Map(packageNames.map((packageName) => [packageName, []]));
  const pending = [rootPath];

  while (pending.length > 0) {
    const directoryPath = pending.pop();
    if (directoryPath === undefined) {
      continue;
    }

    let entries;
    try {
      entries = await readdir(directoryPath, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }

      const childPath = path.join(directoryPath, entry.name);
      const packageName = packageNameForNodeModulesDirectory(childPath);
      if (packageName !== undefined && packageNameSet.has(packageName)) {
        matches.get(packageName).push(childPath);
        continue;
      }
      pending.push(childPath);
    }
  }

  return matches;
}

async function chmodIfPresent(filePath, mode) {
  try {
    await chmod(filePath, mode);
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
}

async function patchNodePtyHelperPath(packageDirectory) {
  const unixTerminalPath = path.join(
    packageDirectory,
    "lib",
    "unixTerminal.js",
  );
  const source = await readFile(unixTerminalPath, "utf8");

  if (source.includes(NODE_PTY_IDEMPOTENT_ASAR_HELPER_PATH_REWRITE)) {
    return;
  }
  if (!source.includes(NODE_PTY_ASAR_HELPER_PATH_REWRITE)) {
    throw new Error(
      `Unable to patch ${NODE_PTY_PACKAGE_NAME} helper path rewrite in ${unixTerminalPath}`,
    );
  }

  await writeFile(
    unixTerminalPath,
    source.replace(
      NODE_PTY_ASAR_HELPER_PATH_REWRITE,
      NODE_PTY_IDEMPOTENT_ASAR_HELPER_PATH_REWRITE,
    ),
  );
}

async function prepareNodePtyPackageDirectory(packageDirectory) {
  await patchNodePtyHelperPath(packageDirectory);

  await Promise.all(
    NODE_PTY_SPAWN_HELPER_RELATIVE_PATHS.map((relativePath) =>
      chmodIfPresent(path.join(packageDirectory, relativePath), 0o755),
    ),
  );
}

function resolveBetterSqlite3PrebuildArguments({
  electronVersion,
  arch,
  platform,
}) {
  return [
    "--runtime=electron",
    `--target=${electronVersion}`,
    `--arch=${arch}`,
    `--platform=${platform}`,
  ];
}

async function runPrebuildInstall(packageDirectory, prebuildArguments) {
  const requireFromPackage = createRequire(
    path.join(packageDirectory, "package.json"),
  );
  const prebuildInstallBinPath = requireFromPackage.resolve(
    "prebuild-install/bin.js",
  );

  const exitCode = await new Promise((resolveExitCode) => {
    const child = spawn(
      process.execPath,
      [prebuildInstallBinPath, ...prebuildArguments],
      {
        cwd: packageDirectory,
        stdio: "inherit",
      },
    );
    child.on("error", () => resolveExitCode(1));
    child.on("close", resolveExitCode);
  });

  if (exitCode !== 0) {
    throw new Error(
      `prebuild-install for ${BETTER_SQLITE3_PACKAGE_NAME} exited with code ${
        exitCode ?? "null"
      } (arguments: ${prebuildArguments.join(" ")}). The packaged app needs the ` +
        "Electron-ABI binary; refusing to ship a mismatched build.",
    );
  }
}

async function prepareBetterSqlite3PackageDirectory(packageDirectory, options) {
  const packageJson = JSON.parse(
    await readFile(path.join(packageDirectory, "package.json"), "utf8"),
  );
  const supportsLegacyPrebuild =
    typeof packageJson.dependencies?.["prebuild-install"] === "string";
  const canVerify =
    options.platform === process.platform &&
    options.arch === process.arch &&
    options.electronVersion === resolveElectronVersion();
  const verify = () =>
    execFileSync(
      resolveElectronBinary(options.electronBinary),
      [
        "-e",
        "const Database = require(process.argv[1]); const db = new Database(':memory:'); if (db.prepare('SELECT 1 AS value').get().value !== 1) throw new Error('SQLite verification failed'); db.close();",
        packageDirectory,
      ],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        stdio: "pipe",
        timeout: 30_000,
      },
    );
  if (canVerify) {
    try {
      verify();
      return;
    } catch (error) {
      if (!supportsLegacyPrebuild) throw error;
    }
  }
  await runPrebuildInstall(
    packageDirectory,
    resolveBetterSqlite3PrebuildArguments(options),
  );
  if (canVerify) verify();
}

async function pruneDirectoryEntriesExcept(directoryPath, keptEntryNames) {
  let entries;
  try {
    entries = await readdir(directoryPath, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return;
    }
    throw error;
  }

  const keptSet = new Set(keptEntryNames);
  await Promise.all(
    entries
      .filter((entry) => !keptSet.has(entry.name))
      .map((entry) =>
        rm(path.join(directoryPath, entry.name), {
          force: true,
          recursive: true,
        }),
      ),
  );
}

async function removeFilesWithExtension(directoryPath, extension) {
  let entries;
  try {
    entries = await readdir(directoryPath, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return;
    }
    throw error;
  }

  await Promise.all(
    entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(extension))
      .map((entry) =>
        rm(path.join(directoryPath, entry.name), { force: true }),
      ),
  );
}

async function pruneBetterSqlite3PackageDirectory(
  packageDirectory,
  { arch, platform },
) {
  const targetPrebuild = `${platform}-${arch}.node`;
  await Promise.all([
    rm(path.join(packageDirectory, "deps"), { force: true, recursive: true }),
    rm(path.join(packageDirectory, "src"), { force: true, recursive: true }),
    pruneDirectoryEntriesExcept(path.join(packageDirectory, "prebuilds"), [
      targetPrebuild,
    ]),
  ]);
}

async function pruneNodePtyPackageDirectory(
  packageDirectory,
  { arch, platform },
) {
  const targetPrebuildDirectory = `${platform}-${arch}`;
  const targetPrebuildsPath = path.join(
    packageDirectory,
    "prebuilds",
    targetPrebuildDirectory,
  );
  await Promise.all([
    rm(path.join(packageDirectory, "third_party"), {
      force: true,
      recursive: true,
    }),
    rm(path.join(packageDirectory, "src"), { force: true, recursive: true }),
    pruneDirectoryEntriesExcept(path.join(packageDirectory, "prebuilds"), [
      targetPrebuildDirectory,
    ]),
  ]);
  await removeFilesWithExtension(targetPrebuildsPath, ".pdb");
}

function parcelWatcherPlatformPackageName({ arch, platform }) {
  return platform === "linux"
    ? undefined
    : `${PARCEL_WATCHER_PACKAGE_NAME}-${platform}-${arch}`;
}

function resolveWorkspaceParcelWatcherDirectory(packageName, fromDirectory) {
  return path.dirname(
    createRequire(path.join(fromDirectory, "package.json")).resolve(
      packageName,
    ),
  );
}

async function prepareParcelWatcherPackageDirectory(packageDirectory, options) {
  const platformPackageName = parcelWatcherPlatformPackageName(options);
  if (platformPackageName === undefined) {
    return;
  }
  const packagedPlatformDirectory = path.join(
    path.dirname(packageDirectory),
    path.basename(platformPackageName),
  );
  if (!(await isDirectory(packagedPlatformDirectory))) {
    const workspaceWatcherDirectory = resolveWorkspaceParcelWatcherDirectory(
      PARCEL_WATCHER_PACKAGE_NAME,
      path.join(desktopPackageRoot, NODE_MODULES_DIRECTORY, "bb-app"),
    );
    await cp(
      resolveWorkspaceParcelWatcherDirectory(
        platformPackageName,
        workspaceWatcherDirectory,
      ),
      packagedPlatformDirectory,
      { dereference: true, recursive: true },
    );
  }
  if (
    options.platform !== process.platform ||
    options.arch !== process.arch ||
    options.electronVersion !== resolveElectronVersion()
  ) {
    return;
  }
  execFileSync(
    resolveElectronBinary(options.electronBinary),
    ["-e", "require(process.argv[1]);", packagedPlatformDirectory],
    {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: "pipe",
      timeout: 30_000,
    },
  );
}

async function preparePackagedNativeModules(appOutDir, options = {}) {
  if (!(await isDirectory(appOutDir))) {
    throw new Error(`Packaged app output does not exist: ${appOutDir}`);
  }

  const packageDirectories = await findPackageDirectories(
    appOutDir,
    PACKAGED_NATIVE_PACKAGE_NAMES,
  );
  const nodePtyDirectories = packageDirectories.get(NODE_PTY_PACKAGE_NAME);
  if (nodePtyDirectories.length === 0) {
    throw new Error(
      `Unable to find ${NODE_PTY_PACKAGE_NAME} under ${appOutDir}`,
    );
  }
  await Promise.all(nodePtyDirectories.map(prepareNodePtyPackageDirectory));

  // The Electron target is only known on the real afterPack path. Standalone
  // invocations (e.g. tests, manual node-pty repair) omit it and skip the fetch.
  if (options.electronVersion === undefined) {
    return { betterSqlite3Directories: [], nodePtyDirectories };
  }

  const betterSqlite3Directories = packageDirectories.get(
    BETTER_SQLITE3_PACKAGE_NAME,
  );
  if (betterSqlite3Directories.length === 0) {
    throw new Error(
      `Unable to find ${BETTER_SQLITE3_PACKAGE_NAME} under ${appOutDir}`,
    );
  }
  await Promise.all(
    betterSqlite3Directories.map((packageDirectory) =>
      prepareBetterSqlite3PackageDirectory(packageDirectory, {
        arch: options.arch,
        electronBinary: options.electronBinary,
        electronVersion: options.electronVersion,
        platform: options.platform,
      }),
    ),
  );

  const parcelWatcherDirectories = packageDirectories.get(
    PARCEL_WATCHER_PACKAGE_NAME,
  );
  if (parcelWatcherDirectories.length === 0) {
    throw new Error(
      `Unable to find ${PARCEL_WATCHER_PACKAGE_NAME} under ${appOutDir}`,
    );
  }
  await Promise.all(
    parcelWatcherDirectories.map((packageDirectory) =>
      prepareParcelWatcherPackageDirectory(packageDirectory, {
        arch: options.arch,
        electronBinary: options.electronBinary,
        electronVersion: options.electronVersion,
        platform: options.platform,
      }),
    ),
  );

  await Promise.all([
    ...betterSqlite3Directories.map((packageDirectory) =>
      pruneBetterSqlite3PackageDirectory(packageDirectory, {
        arch: options.arch,
        platform: options.platform,
      }),
    ),
    ...nodePtyDirectories.map((packageDirectory) =>
      pruneNodePtyPackageDirectory(packageDirectory, {
        arch: options.arch,
        platform: options.platform,
      }),
    ),
  ]);

  return { betterSqlite3Directories, nodePtyDirectories };
}

function resolveElectronBinary(electronBinary) {
  return (
    electronBinary ??
    createRequire(path.join(desktopPackageRoot, "package.json"))("electron")
  );
}

function resolveElectronVersion() {
  const requireFromDesktop = createRequire(
    path.join(desktopPackageRoot, "package.json"),
  );
  return requireFromDesktop("electron/package.json").version;
}

function resolveArchName(context) {
  try {
    const { Arch } = require("electron-builder");
    const archName = Arch[context.arch];
    if (typeof archName === "string") {
      return archName;
    }
  } catch {
    // electron-builder is only resolvable inside the build process; fall back to
    // the host architecture, which matches single-arch builds on a native host.
  }
  return process.arch;
}

async function afterPack(context) {
  const arch = resolveArchName(context);
  const platform = context.electronPlatformName ?? process.platform;
  if (platform !== process.platform || arch !== process.arch) {
    throw new Error("Packaged npm verification requires a native target host");
  }
  const productName = context.packager.appInfo.productFilename;
  const appBinary =
    platform === "darwin"
      ? path.join(
          context.appOutDir,
          `${productName}.app`,
          "Contents",
          "MacOS",
          productName,
        )
      : path.join(
          context.appOutDir,
          platform === "win32"
            ? `${productName}.exe`
            : context.packager.executableName,
        );
  await preparePackagedNativeModules(context.appOutDir, {
    arch,
    electronBinary: appBinary,
    electronVersion: resolveElectronVersion(),
    platform,
  });
  const { smokePackagedNpm } = await import("./smoke-packaged-npm.mjs");
  await smokePackagedNpm(appBinary);
}

function parseStandaloneArguments(argv) {
  const options = {};
  let appOutDir;

  for (const argument of argv) {
    const electronVersionMatch = argument.match(/^--electron-version=(.+)$/);
    if (electronVersionMatch) {
      options.electronVersion = electronVersionMatch[1];
      continue;
    }
    const archMatch = argument.match(/^--arch=(.+)$/);
    if (archMatch) {
      options.arch = archMatch[1];
      continue;
    }
    const platformMatch = argument.match(/^--platform=(.+)$/);
    if (platformMatch) {
      options.platform = platformMatch[1];
      continue;
    }
    appOutDir = argument;
  }

  if (options.arch === undefined) {
    options.arch = process.arch;
  }
  if (options.platform === undefined) {
    options.platform = process.platform;
  }

  return { appOutDir, options };
}

async function main() {
  const { appOutDir, options } = parseStandaloneArguments(
    process.argv.slice(2),
  );
  if (appOutDir === undefined || appOutDir.length === 0) {
    throw new Error(
      "Usage: node apps/desktop/scripts/prepare-native-modules.cjs <appOutDir> " +
        "[--electron-version=<version>] [--arch=<arch>] [--platform=<platform>]",
    );
  }

  await preparePackagedNativeModules(path.resolve(appOutDir), options);
}

module.exports = afterPack;
module.exports.parseStandaloneArguments = parseStandaloneArguments;
module.exports.resolveBetterSqlite3PrebuildArguments =
  resolveBetterSqlite3PrebuildArguments;

if (require.main === module) {
  main().catch((error) => {
    const message =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
