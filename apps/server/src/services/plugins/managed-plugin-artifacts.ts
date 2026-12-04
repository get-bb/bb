import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { CORE_PLUGIN_DIRECTORIES, derivePluginId } from "@bb/domain";
import {
  createPluginArtifact,
  getInstalledPlugin,
  getPluginArtifactByResolution,
  listPluginArtifactsAtOrUnderPath,
  listPluginArtifactsUnderPath,
  setPluginArtifactGitCheckoutRoot,
  setPluginArtifactValidation,
  type InstalledPluginRow,
  type PluginArtifactRow,
  type PluginExactResolution,
  type PluginGitSelector,
  type PluginInstalledBy,
  type PluginProvenance,
  type PluginSourceIntent,
} from "@bb/db";
import {
  buildPluginApp,
  buildPluginHost,
  buildPluginServer,
} from "@bb/plugin-build";
import {
  assertPublicMarketplaceUrl,
  boundedResponseJson,
  publicMarketplaceFetch,
  MARKETPLACE_PACKUMENT_MAX_BYTES,
} from "../plugin-catalog/marketplace-http.js";
import { installGitDependencies } from "./git-plugin-dependencies.js";
import { PluginInstallCancelledError } from "./install-cancellation.js";
import { getPluginBuildToolchain } from "./build-toolchain.js";
import { validatePluginArtifactMeta } from "./app-bundle.js";
import type {
  InstalledPlugin,
  PluginSourceSelection,
} from "@bb/server-contract";
import { resolveSelectedSubdirectory } from "./collection-manifest.js";
import {
  gitArtifactCacheDir,
  hashInstallDir,
  nestedPluginRoots,
  normalizePluginSubdirectory,
  npmArtifactCacheDir,
  npmPackageRoot,
  parsePluginSource,
  pluginRootDir,
  promoteGitPluginArtifact,
  promoteImmutableDir,
  realPathInside,
  runInstallCommand,
} from "./install-sources.js";
import { readPluginManifest, type PluginManifest } from "./manifest.js";
import type { PluginServiceDeps } from "./plugin-service-internal.js";
import type { PluginStabilization } from "./plugin-activation.js";
import { logPluginBuildWarnings, type PluginEventLog } from "./plugin-log.js";
import {
  createNpmResolverRun,
  evaluateCompatibility,
  resolveGitRange,
  resolveGitRef,
  selectNpmCandidate,
  type CompatibilityProblem,
  type GitCandidateProbeResult,
  type GitSemverTag,
  type NpmResolvedCandidate,
  type NpmSourceIntentForResolution,
  type NpmSpecKind,
} from "./update-resolver.js";

export interface InstallRegistrationIdentity {
  provenance: PluginProvenance;
  sourceIntent: PluginSourceIntent;
}

export interface PluginOfferedBy {
  sourceId: string;
  sourceName: string;
  installedBy: PluginInstalledBy;
  releaseIntegrity: string | null;
  releaseCommit: string | null;
}

export interface RegisterInstalledArgs extends InstallRegistrationIdentity {
  offeredBy: PluginOfferedBy | null;
  rootDir: string;
  source: string;
  exactResolution: PluginExactResolution;
  refuseEngineMismatch: boolean;
  validated: boolean;
  activeArtifactId?: string;
  preparedManifest?: PluginManifest;
  beforePersist?: () => Promise<void>;
}

export interface InstallContext {
  provenance: PluginProvenance;
  offeredBy: PluginOfferedBy | null;
  expectedPluginId?: string;
  expectedGitCommit?: string;
  npmRegistry?: string;
  expectedNpmVersion?: string;
  expectedNpmIntegrity?: string;
}

interface ActivateManagedUpdateArgs {
  row: InstalledPluginRow;
  stabilization: PluginStabilization;
  rootDir: string;
  manifest: PluginManifest;
  source: string;
  sourceIntent: PluginSourceIntent;
  exactResolution: PluginExactResolution;
  artifactId: string;
  beforePersist?: () => Promise<void>;
}

interface ManagedPluginArtifactsContext {
  deps: PluginServiceDeps;
  pluginLog: PluginEventLog;
  withArtifactLock: <T>(key: string, fn: () => Promise<T>) => Promise<T>;
  sourceKind: (source: string) => "path" | "git" | "npm" | "builtin";
  checkEngineRange: (manifest: PluginManifest) => string | undefined;
  checkPluginSdkRange: (manifest: PluginManifest) => string | undefined;
  isPackagedBuiltinEntry: (args: {
    kind: "path" | "git" | "npm" | "builtin";
    manifest: PluginManifest;
    rootDir: string;
    artifact: "app" | "server" | "host";
  }) => boolean;
  registerInstalled: (args: RegisterInstalledArgs) => Promise<InstalledPlugin>;
  assertInstallRegistrationAvailable: (
    existing: InstalledPluginRow | undefined,
    identity: InstallRegistrationIdentity,
    pluginId: string,
  ) => void;
  refuseBuiltinShadow: (pluginId: string) => void;
  activateManagedUpdate: (args: ActivateManagedUpdateArgs) => Promise<void>;
}

async function installNpmCandidate(args: {
  stagingPrefix: string;
  registry: string;
  packageName: string;
  candidate: NpmResolvedCandidate;
}): Promise<void> {
  await runInstallCommand("npm", [
    "install",
    "--prefix",
    args.stagingPrefix,
    "--ignore-scripts",
    "--omit=optional",
    "--no-audit",
    "--no-fund",
    "--registry",
    args.registry,
    "--",
    `${args.packageName}@${args.candidate.version}`,
  ]);
}

const COLLECTION_MANIFEST_DIRECTORY = ".bb";
const SPARSE_CHECKOUT_PATTERN_CHARACTERS = /[*?[\]\\]/;

function sparseCheckoutDirectories(
  selection: PluginSourceSelection,
): string[] | null {
  switch (selection.kind) {
    case "root":
      return null;
    case "subdirectory": {
      const subdirectory = normalizePluginSubdirectory(selection.path);
      return SPARSE_CHECKOUT_PATTERN_CHARACTERS.test(subdirectory)
        ? null
        : [subdirectory];
    }
    case "entry":
      return [COLLECTION_MANIFEST_DIRECTORY];
  }
}

async function fetchGitCommitShallow(
  url: string,
  stagingDir: string,
  commit: string,
  sparseDirectories: string[] | null,
  notFoundHint: string | undefined,
): Promise<boolean> {
  await runInstallCommand("git", ["init", "--quiet", stagingDir], {
    notFoundHint,
  });
  try {
    await runInstallCommand("git", [
      "-C",
      stagingDir,
      "remote",
      "add",
      "origin",
      url,
    ]);
    await runInstallCommand("git", [
      "-C",
      stagingDir,
      "fetch",
      "--quiet",
      "--depth",
      "1",
      "--no-tags",
      ...(sparseDirectories === null ? [] : ["--filter=blob:none"]),
      "origin",
      commit,
    ]);
    if (sparseDirectories !== null) {
      await runInstallCommand("git", [
        "-C",
        stagingDir,
        "sparse-checkout",
        "set",
        "--cone",
        ...sparseDirectories,
      ]);
    }
    await runInstallCommand("git", [
      "-C",
      stagingDir,
      "checkout",
      "--quiet",
      "--detach",
      "FETCH_HEAD",
    ]);
    return true;
  } catch (error) {
    if (error instanceof PluginInstallCancelledError) throw error;
    await rm(stagingDir, { recursive: true, force: true });
    return false;
  }
}

async function disableSparseCheckout(stagingDir: string): Promise<false> {
  await runInstallCommand("git", [
    "-C",
    stagingDir,
    "sparse-checkout",
    "disable",
  ]);
  return false;
}

interface GitCheckout {
  subdirectory: string | null;
  withFullTreeFallback<T>(fn: () => Promise<T>): Promise<T>;
  finish(): Promise<void>;
}

function gitCheckout(
  stagingDir: string,
  subdirectory: string | null,
  initiallySparse: boolean,
): GitCheckout {
  let sparse = initiallySparse;
  return {
    subdirectory,
    async withFullTreeFallback(fn) {
      try {
        return await fn();
      } catch (error) {
        if (!sparse || error instanceof PluginInstallCancelledError) {
          throw error;
        }
        sparse = false;
        try {
          await disableSparseCheckout(stagingDir);
        } catch (expandError) {
          if (expandError instanceof PluginInstallCancelledError) {
            throw expandError;
          }
          throw error;
        }
        return await fn();
      }
    },
    async finish() {
      await rm(join(stagingDir, ".git"), { recursive: true, force: true });
    },
  };
}

async function addSparseCheckoutDirectory(
  stagingDir: string,
  subdirectory: string,
): Promise<boolean> {
  if (SPARSE_CHECKOUT_PATTERN_CHARACTERS.test(subdirectory)) {
    return disableSparseCheckout(stagingDir);
  }
  try {
    await runInstallCommand("git", [
      "-C",
      stagingDir,
      "sparse-checkout",
      "add",
      subdirectory,
    ]);
    return true;
  } catch (error) {
    if (error instanceof PluginInstallCancelledError) throw error;
    return disableSparseCheckout(stagingDir);
  }
}

async function keepSparseCheckoutIfResolvable(
  stagingDir: string,
  path: string,
): Promise<boolean> {
  const resolvable = await realpath(path).then(
    () => true,
    () => false,
  );
  return resolvable || disableSparseCheckout(stagingDir);
}

async function linksLeaveSparseTree(
  directory: string,
  realRoot: string,
): Promise<boolean> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      const target = await realpath(path).catch(() => null);
      if (target === null) return true;
      const fromRoot = relative(realRoot, target);
      if (
        (fromRoot === ".." || fromRoot.startsWith(`..${sep}`)) &&
        (await stat(target)).isDirectory()
      ) {
        return true;
      }
    } else if (entry.isDirectory()) {
      if (await linksLeaveSparseTree(path, realRoot)) return true;
    }
  }
  return false;
}

async function keepSparseCheckoutIfLinksStayInside(
  stagingDir: string,
  pluginRoot: string,
): Promise<boolean> {
  const realRoot = await realpath(pluginRoot);
  return (await linksLeaveSparseTree(realRoot, realRoot))
    ? disableSparseCheckout(stagingDir)
    : true;
}

type GitCheckoutTarget =
  | { selection: PluginSourceSelection; sourceLabel: string }
  | { subdirectory: string | null };

function checkoutTargetSelection(
  target: GitCheckoutTarget,
): PluginSourceSelection {
  if ("selection" in target) return target.selection;
  return target.subdirectory === null
    ? { kind: "root" }
    : { kind: "subdirectory", path: target.subdirectory };
}

async function cloneGitCommit(
  url: string,
  stagingDir: string,
  commit: string,
  target: GitCheckoutTarget,
  notFoundHint?: string,
): Promise<GitCheckout> {
  const selection = checkoutTargetSelection(target);
  const sparseDirectories = sparseCheckoutDirectories(selection);
  const shallow = await fetchGitCommitShallow(
    url,
    stagingDir,
    commit,
    sparseDirectories,
    notFoundHint,
  );
  if (!shallow) {
    await runInstallCommand("git", ["clone", "--quiet", url, stagingDir], {
      notFoundHint,
    });
    await runInstallCommand("git", [
      "-C",
      stagingDir,
      "checkout",
      "--quiet",
      "--detach",
      commit,
    ]);
  }
  const checkedOutCommit = await runInstallCommand("git", [
    "-C",
    stagingDir,
    "rev-parse",
    "HEAD",
  ]);
  if (!checkedOutCommit.startsWith(commit)) {
    throw new Error(
      `git resolved ${commit}, but checked out ${checkedOutCommit}`,
    );
  }
  let sparse = shallow && sparseDirectories !== null;
  if (sparse && selection.kind === "entry") {
    sparse = await keepSparseCheckoutIfResolvable(
      stagingDir,
      join(stagingDir, COLLECTION_MANIFEST_DIRECTORY, "plugins.json"),
    );
  }
  const subdirectory =
    "selection" in target
      ? await resolveSelectedSubdirectory({
          checkoutDir: stagingDir,
          selection: target.selection,
          sourceLabel: target.sourceLabel,
        })
      : target.subdirectory;
  if (sparse && subdirectory !== null && sparseDirectories !== null) {
    if (!sparseDirectories.includes(subdirectory)) {
      sparse = await addSparseCheckoutDirectory(stagingDir, subdirectory);
    }
    if (sparse) {
      sparse = await keepSparseCheckoutIfResolvable(
        stagingDir,
        pluginRootDir(stagingDir, subdirectory),
      );
    }
    if (sparse) {
      sparse = await keepSparseCheckoutIfLinksStayInside(
        stagingDir,
        pluginRootDir(stagingDir, subdirectory),
      );
    }
  }
  return gitCheckout(stagingDir, subdirectory, sparse);
}

function npmSourceString(intent: NpmSourceIntentForResolution): string {
  return intent.specKind === "default"
    ? `npm:${intent.packageName}`
    : `npm:${intent.packageName}@${intent.requestedSpec}`;
}

export function createListedRegistryNpmResolverRun(listedRegistry: string) {
  return createNpmResolverRun({
    fetch: (input, init) => {
      assertPublicMarketplaceUrl(listedRegistry);
      return publicMarketplaceFetch(input, {
        ...init,
        redirect: "error",
      });
    },
    readJson: (response) =>
      boundedResponseJson(
        response,
        MARKETPLACE_PACKUMENT_MAX_BYTES,
        "npm registry metadata",
      ),
  });
}

export function createManagedPluginArtifacts(
  context: ManagedPluginArtifactsContext,
) {
  const {
    deps,
    pluginLog,
    withArtifactLock,
    sourceKind,
    checkEngineRange,
    checkPluginSdkRange,
    isPackagedBuiltinEntry,
    registerInstalled,
    assertInstallRegistrationAvailable,
    refuseBuiltinShadow,
    activateManagedUpdate,
  } = context;
  const directInstallContext: InstallContext = {
    provenance: { kind: "direct" },
    offeredBy: null,
  };

  function npmResolverRun(listedRegistry: string | undefined) {
    if (listedRegistry === undefined) return createNpmResolverRun();
    assertPublicMarketplaceUrl(listedRegistry);
    return createListedRegistryNpmResolverRun(listedRegistry);
  }

  function assertExpectedPluginId(
    context: InstallContext,
    manifestId: string,
    source: string,
  ): void {
    if (
      context.expectedPluginId !== undefined &&
      context.expectedPluginId !== manifestId
    ) {
      throw new Error(
        `install refused: ${source} declares plugin id "${manifestId}" but the catalog entry expects "${context.expectedPluginId}"`,
      );
    }
  }

  async function validateManifestOnly(args: {
    rootDir: string;
    source: string;
    refuseEngineMismatch: boolean;
  }): Promise<PluginManifest> {
    const manifest = await readPluginManifest(args.rootDir);
    if (args.refuseEngineMismatch) {
      const engineProblem =
        checkEngineRange(manifest) ?? checkPluginSdkRange(manifest);
      if (engineProblem) {
        throw new Error(
          `install refused: plugin "${manifest.id}" ${engineProblem}`,
        );
      }
    }
    return manifest;
  }

  async function validateInstallDir(args: {
    rootDir: string;
    source: string;
    refuseEngineMismatch: boolean;
  }): Promise<PluginManifest> {
    const manifest = await validateManifestOnly(args);
    const kind = sourceKind(args.source);
    const managed = kind === "git" || kind === "npm";
    if (kind === "git") {
      await installGitDependencies(args.rootDir);
    }
    if (manifest.appEntry !== undefined) {
      if (kind === "npm") {
        const jsPresent = await stat(join(args.rootDir, "dist", "app.js"))
          .then(() => true)
          .catch(() => false);
        if (!jsPresent) {
          throw new Error(
            `install refused: npm plugins with a frontend (bb.app) must publish a prebuilt bundle — "${manifest.id}" is missing dist/app.js + dist/app.meta.json`,
          );
        }
      } else if (
        !isPackagedBuiltinEntry({
          kind,
          manifest,
          rootDir: args.rootDir,
          artifact: "app",
        })
      ) {
        let app: Awaited<ReturnType<typeof buildPluginApp>>;
        try {
          app = await buildPluginApp(
            args.rootDir,
            deps.appVersion,
            await getPluginBuildToolchain(deps),
            { minify: true, hostProvidedZod: true },
          );
        } catch (error) {
          throw new Error(
            `install failed: frontend bundle build for "${manifest.id}" failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        logPluginBuildWarnings({
          pluginLog,
          pluginId: manifest.id,
          warnings: app.migrationWarnings,
        });
      }
    }
    if (kind === "git") {
      let server: Awaited<ReturnType<typeof buildPluginServer>>;
      try {
        server = await buildPluginServer(
          args.rootDir,
          deps.appVersion,
          await getPluginBuildToolchain(deps),
        );
      } catch (error) {
        throw new Error(
          `install failed: server bundle build for "${manifest.id}" failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      logPluginBuildWarnings({
        pluginLog,
        pluginId: manifest.id,
        warnings: server.migrationWarnings,
      });
      if (manifest.hostEntry !== undefined) {
        try {
          await buildPluginHost(
            args.rootDir,
            deps.appVersion,
            await getPluginBuildToolchain(deps),
          );
        } catch (error) {
          throw new Error(
            `install failed: host bundle build for "${manifest.id}" failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
    async function validateArtifact(
      artifact: "server" | "app" | "host",
      required: boolean,
    ): Promise<void> {
      const metaPath = join(args.rootDir, "dist", `${artifact}.meta.json`);
      let raw: string;
      try {
        raw = await readFile(metaPath, "utf8");
      } catch {
        if (required) {
          throw new Error(
            `install refused: ${artifact} artifact for plugin "${manifest.id}" is missing dist/${artifact}.meta.json`,
          );
        }
        return;
      }
      const problem = validatePluginArtifactMeta({
        artifact,
        raw,
        pluginId: manifest.id,
        pluginVersion: manifest.version,
      });
      if (problem !== null) {
        throw new Error(`install refused: ${problem}`);
      }
    }

    if (managed) {
      await validateArtifact("server", kind === "git");
      if (manifest.appEntry !== undefined) {
        await validateArtifact("app", kind === "npm");
      }
      if (manifest.hostEntry !== undefined) {
        await validateArtifact("host", true);
      }
    }
    return manifest;
  }

  async function readNpmIntegrity(
    prefix: string,
    packageName: string,
  ): Promise<string | null> {
    let value: unknown;
    try {
      value = JSON.parse(
        await readFile(join(prefix, "package-lock.json"), "utf8"),
      );
    } catch {
      return null;
    }
    if (typeof value !== "object" || value === null) return null;
    const lock = value as Record<string, unknown>;
    const packages = lock.packages;
    if (typeof packages === "object" && packages !== null) {
      const entry = (packages as Record<string, unknown>)[
        `node_modules/${packageName}`
      ];
      if (typeof entry === "object" && entry !== null && "integrity" in entry) {
        if (typeof entry.integrity === "string") return entry.integrity;
      }
    }
    const dependencies = lock.dependencies;
    if (typeof dependencies !== "object" || dependencies === null) return null;
    const dependency = (dependencies as Record<string, unknown>)[packageName];
    if (
      typeof dependency !== "object" ||
      dependency === null ||
      !("integrity" in dependency)
    ) {
      return null;
    }
    return typeof dependency.integrity === "string"
      ? dependency.integrity
      : null;
  }

  async function resolveNpmRegistry(
    prefix: string,
    packageName: string,
  ): Promise<string> {
    const scope = packageName.startsWith("@")
      ? packageName.slice(0, packageName.indexOf("/"))
      : null;
    const keys =
      scope === null ? ["registry"] : [`${scope}:registry`, "registry"];
    for (const key of keys) {
      const value = await runInstallCommand("npm", [
        "config",
        "get",
        key,
        "--prefix",
        prefix,
      ]);
      if (value.length > 0 && value !== "undefined" && value !== "null") {
        return value;
      }
    }
    throw new Error(`npm did not resolve a registry for ${packageName}`);
  }

  async function npmRegistryFor(
    listed: string | undefined,
    packageName: string,
  ): Promise<string> {
    const registryProbe = join(
      deps.dataDir,
      "plugins",
      CORE_PLUGIN_DIRECTORIES.npmPackages,
      ".registry",
    );
    await mkdir(registryProbe, { recursive: true });
    return listed ?? (await resolveNpmRegistry(registryProbe, packageName));
  }

  async function reusableArtifact(
    existing: PluginArtifactRow | undefined,
    hashRoot: string,
  ): Promise<PluginArtifactRow | undefined> {
    if (
      (existing?.validationResult !== "valid" &&
        existing?.validationResult !== "pending") ||
      existing.contentHash === null ||
      (await hashInstallDir(hashRoot).catch(() => null)) !==
        existing.contentHash
    ) {
      return undefined;
    }
    if (existing.validationResult === "pending") {
      setPluginArtifactValidation(deps.db, existing.id, {
        contentHash: existing.contentHash,
        validationResult: "valid",
        validatedAt: Date.now(),
      });
    }
    return existing;
  }

  function markArtifactValid(artifactId: string, contentHash: string): void {
    if (
      !setPluginArtifactValidation(deps.db, artifactId, {
        contentHash,
        validationResult: "valid",
        validatedAt: Date.now(),
      })
    ) {
      throw new Error(`plugin artifact disappeared: ${artifactId}`);
    }
  }

  function ownedOrCreatedArtifact(args: {
    owned: PluginArtifactRow | undefined;
    create: Parameters<typeof createPluginArtifact>[1] & {
      contentHash: string;
    };
    resetExisting: boolean;
  }): PluginArtifactRow {
    if (args.owned === undefined) {
      return createPluginArtifact(deps.db, args.create);
    }
    if (args.resetExisting) {
      if (args.create.gitCheckoutRoot !== null) {
        setPluginArtifactGitCheckoutRoot(
          deps.db,
          args.owned.id,
          args.create.gitCheckoutRoot,
        );
      }
      setPluginArtifactValidation(deps.db, args.owned.id, {
        contentHash: args.create.contentHash,
        validationResult: "pending",
        validatedAt: null,
      });
    }
    return args.owned;
  }

  function preservedNestedRoots(root: string): string[] {
    return nestedPluginRoots(
      root,
      listPluginArtifactsUnderPath(deps.db, root, sep).map(
        (artifact) => artifact.path,
      ),
    );
  }

  function installedCheckoutRoots(checkoutRoot: string): string[] {
    return listPluginArtifactsAtOrUnderPath(deps.db, checkoutRoot, sep).map(
      (artifact) => relative(checkoutRoot, artifact.path),
    );
  }

  async function refreshAncestorArtifactHashes(args: {
    checkoutRoot: string;
    changedRoot: string;
    changedArtifactId: string;
  }): Promise<void> {
    const artifacts = listPluginArtifactsAtOrUnderPath(
      deps.db,
      args.checkoutRoot,
      sep,
    );
    for (const artifact of artifacts) {
      if (artifact.id === args.changedArtifactId) continue;
      const pathFromArtifact = relative(artifact.path, args.changedRoot);
      if (
        pathFromArtifact.length === 0 ||
        pathFromArtifact === ".." ||
        pathFromArtifact.startsWith(`..${sep}`)
      ) {
        continue;
      }
      const contentHash = await hashInstallDir(artifact.path);
      if (
        !setPluginArtifactValidation(
          deps.db,
          artifact.id,
          artifact.validationResult === "pending"
            ? { contentHash, validationResult: "pending", validatedAt: null }
            : {
                contentHash,
                validationResult: "valid",
                validatedAt: artifact.validatedAt ?? Date.now(),
              },
        )
      ) {
        throw new Error(`plugin artifact disappeared: ${artifact.id}`);
      }
    }
  }

  async function resolveGitSelector(
    parsed: Extract<ReturnType<typeof parsePluginSource>, { kind: "git" }>,
    source: string,
    selection: PluginSourceSelection,
    context: InstallContext,
  ): Promise<{ selector: PluginGitSelector; commit: string }> {
    const { selector } = parsed;
    if (selector.kind !== "range") {
      const literal = await resolveGitRef({
        url: parsed.url,
        ref: selector.ref,
      });
      if (selector.kind === "ref") {
        if (literal.outcome === "unavailable") {
          throw new Error(`install failed: ${literal.detail}`);
        }
        return {
          selector: {
            kind: "ref",
            ref: selector.ref,
            refKind: literal.refKind,
          },
          commit: literal.commit,
        };
      }
      if (literal.outcome === "resolved") {
        throw new Error(
          `install refused: "${selector.ref}" is both a semver range and a ${literal.refKind} of ${parsed.url}. ` +
            `Install \`git:${parsed.url}@ref:${selector.ref}\` for the ${literal.refKind}, or ` +
            `\`git:${parsed.url}@semver:${selector.range}\` to resolve the range over release tags`,
        );
      }
    }
    return resolveGitRangeSelector({
      url: parsed.url,
      range: selector.range,
      tagPrefix: selector.kind === "range" ? selector.tagPrefix : "",
      probeCandidate: (candidate) =>
        probeGitInstallCandidate({
          parsed,
          source,
          selection,
          context,
          candidate,
        }),
    });
  }

  async function probeGitInstallCandidate(args: {
    parsed: Extract<ReturnType<typeof parsePluginSource>, { kind: "git" }>;
    source: string;
    selection: PluginSourceSelection;
    context: InstallContext;
    candidate: GitSemverTag;
  }): Promise<GitCandidateProbeResult> {
    const targetDir = gitArtifactCacheDir(
      deps.dataDir,
      args.parsed.cachePath,
      args.candidate.commit,
    );
    const stagingDir = `${targetDir}.install-probe-${randomUUID()}`;
    await mkdir(dirname(stagingDir), { recursive: true });
    try {
      deps.onArtifactMaterialize?.({ path: targetDir });
      const checkout = await cloneGitCommit(
        args.parsed.url,
        stagingDir,
        args.candidate.commit,
        { selection: args.selection, sourceLabel: args.source },
      );
      const { subdirectory } = checkout;
      const root = pluginRootDir(stagingDir, subdirectory);
      const realRoot = await realPathInside(
        stagingDir,
        root,
        "git plugin subdirectory",
        subdirectory === null,
      );
      const manifest = await checkout.withFullTreeFallback(() =>
        readPluginManifest(realRoot),
      );
      assertExpectedPluginId(args.context, manifest.id, args.source);
      const compatibility = evaluateCompatibility({
        bbRange: manifest.bbEngineRange,
        sdkRange: manifest.bbPluginSdkRange,
        appVersion: deps.appVersion,
      });
      return compatibility.effective.length > 0
        ? {
            outcome: "incompatible",
            reasons: compatibility.effective,
            devMode: compatibility.devMode,
          }
        : {
            outcome: "compatible",
            devMode: compatibility.devMode,
            packagedBuildProblems: compatibility.packaged,
          };
    } catch (error) {
      return {
        outcome: "invalid",
        detail: error instanceof Error ? error.message : String(error),
      };
    } finally {
      await rm(stagingDir, { recursive: true, force: true });
    }
  }

  async function resolveGitRangeSelector(args: {
    url: string;
    range: string;
    tagPrefix: string;
    probeCandidate: (
      candidate: GitSemverTag,
    ) => Promise<GitCandidateProbeResult>;
  }): Promise<{ selector: PluginGitSelector; commit: string }> {
    const resolved = await resolveGitRange(args);
    if (resolved.outcome === "unavailable") {
      throw new Error(`install failed: ${resolved.detail}`);
    }
    return {
      selector: {
        kind: "range",
        range: args.range,
        tagPrefix: args.tagPrefix,
        resolvedTag: resolved.tag,
      },
      commit: resolved.commit,
    };
  }

  async function installGitSource(
    parsed: Extract<ReturnType<typeof parsePluginSource>, { kind: "git" }>,
    source: string,
    selection: PluginSourceSelection,
    context: InstallContext = directInstallContext,
  ): Promise<InstalledPlugin> {
    const resolution = await resolveGitSelector(
      parsed,
      source,
      selection,
      context,
    );
    const resolvedCommit = resolution.commit;
    if (
      context.expectedGitCommit !== undefined &&
      resolvedCommit !== context.expectedGitCommit
    ) {
      throw new Error(
        `install refused: the git source changed after confirmation; expected ${context.expectedGitCommit}, resolved ${resolvedCommit}`,
      );
    }
    const resolvedSelector = resolution.selector;
    function identityFor(
      subdirectory: string | null,
    ): InstallRegistrationIdentity {
      return {
        provenance: context.provenance,
        sourceIntent: {
          kind: "git",
          url: parsed.url,
          subdirectory,
          selector: resolvedSelector,
        },
      };
    }
    const targetDir = gitArtifactCacheDir(
      deps.dataDir,
      parsed.cachePath,
      resolvedCommit,
    );
    return withArtifactLock(targetDir, async () => {
      const stagingDir = `${targetDir}.staging`;
      await rm(stagingDir, { recursive: true, force: true });
      const cachedSubdirectory = await resolveSelectedSubdirectory({
        checkoutDir: targetDir,
        selection,
        sourceLabel: source,
      }).catch(() => undefined);
      const cachedRegistrationIdentity =
        cachedSubdirectory === undefined
          ? null
          : identityFor(cachedSubdirectory);
      const targetRoot =
        cachedSubdirectory === undefined
          ? targetDir
          : pluginRootDir(targetDir, cachedSubdirectory);
      const cachedRealRoot =
        cachedSubdirectory === undefined
          ? null
          : await realPathInside(
              targetDir,
              targetRoot,
              "git plugin subdirectory",
              cachedSubdirectory === null,
            ).catch(() => null);
      const cachedManifest =
        cachedRealRoot === null
          ? null
          : await readPluginManifest(cachedRealRoot).catch(() => null);
      if (cachedManifest !== null && cachedRegistrationIdentity !== null) {
        assertExpectedPluginId(context, cachedManifest.id, source);
        assertInstallRegistrationAvailable(
          getInstalledPlugin(deps.db, cachedManifest.id),
          cachedRegistrationIdentity,
          cachedManifest.id,
        );
      }
      const existingArtifact =
        cachedManifest === null
          ? undefined
          : getPluginArtifactByResolution(deps.db, {
              sourceKind: "git",
              pluginId: cachedManifest.id,
              path: targetRoot,
              commit: resolvedCommit,
            });
      if (cachedRegistrationIdentity !== null) {
        const reusable = await reusableArtifact(existingArtifact, targetRoot);
        if (reusable !== undefined) {
          return registerInstalled({
            offeredBy: context.offeredBy,
            rootDir: targetRoot,
            source,
            ...cachedRegistrationIdentity,
            exactResolution: { kind: "git", commit: resolvedCommit },
            refuseEngineMismatch: true,
            validated: true,
            activeArtifactId: reusable.id,
          });
        }
      }
      await mkdir(dirname(targetDir), { recursive: true });
      try {
        deps.onArtifactMaterialize?.({ path: targetDir });
        const checkout = await cloneGitCommit(
          parsed.url,
          stagingDir,
          resolvedCommit,
          { selection, sourceLabel: source },
          '"git" was not found on PATH — git: plugin installs require git',
        );
        const stagedSubdirectory = checkout.subdirectory;
        const stagedRegistrationIdentity = identityFor(stagedSubdirectory);
        const stagedTargetRoot = pluginRootDir(targetDir, stagedSubdirectory);
        const stagedRealRoot = await realPathInside(
          stagingDir,
          pluginRootDir(stagingDir, stagedSubdirectory),
          "git plugin subdirectory",
          stagedSubdirectory === null,
        );
        const stagedManifest = await checkout.withFullTreeFallback(() =>
          readPluginManifest(stagedRealRoot),
        );
        assertExpectedPluginId(context, stagedManifest.id, source);
        assertInstallRegistrationAvailable(
          getInstalledPlugin(deps.db, stagedManifest.id),
          stagedRegistrationIdentity,
          stagedManifest.id,
        );
        refuseBuiltinShadow(stagedManifest.id);
        await checkout.withFullTreeFallback(() =>
          validateInstallDir({
            rootDir: stagedRealRoot,
            source,
            refuseEngineMismatch: true,
          }),
        );
        await checkout.finish();
        const contentHash = await hashInstallDir(stagedRealRoot);
        const artifact = ownedOrCreatedArtifact({
          owned: getPluginArtifactByResolution(deps.db, {
            sourceKind: "git",
            pluginId: stagedManifest.id,
            path: stagedTargetRoot,
            commit: resolvedCommit,
          }),
          create: {
            id: randomUUID(),
            pluginId: stagedManifest.id,
            sourceKind: "git",
            npmResolvedVersion: null,
            gitResolvedCommit: resolvedCommit,
            gitCheckoutRoot: targetDir,
            path: stagedTargetRoot,
            integrity: null,
            contentHash,
            validationResult: "pending",
            validatedAt: null,
          },
          resetExisting: true,
        });
        return await registerInstalled({
          offeredBy: context.offeredBy,
          rootDir: stagedTargetRoot,
          source,
          ...stagedRegistrationIdentity,
          exactResolution: { kind: "git", commit: resolvedCommit },
          refuseEngineMismatch: true,
          validated: true,
          activeArtifactId: artifact.id,
          preparedManifest: stagedManifest,
          beforePersist: async () => {
            const promotedHash = await promoteGitPluginArtifact({
              stagingDir,
              targetDir,
              subdirectory: stagedSubdirectory,
              contentHash,
              preserveNestedRoots: preservedNestedRoots(stagedTargetRoot),
              installedRoots: installedCheckoutRoots(targetDir),
            });
            await refreshAncestorArtifactHashes({
              checkoutRoot: targetDir,
              changedRoot: stagedTargetRoot,
              changedArtifactId: artifact.id,
            });
            await deps.afterArtifactPromoted?.({
              pluginId: stagedManifest.id,
              artifactId: artifact.id,
              path: stagedTargetRoot,
            });
            markArtifactValid(artifact.id, promotedHash);
          },
        });
      } catch (error) {
        await rm(stagingDir, { recursive: true, force: true });
        throw error;
      }
    });
  }

  async function resolveNpmCandidateForPlan(args: {
    packageName: string;
    registry?: string;
    requestedSpec: string;
    specKind: NpmSpecKind;
  }): Promise<
    | { outcome: "resolved"; version: string; integrity: string }
    | { outcome: "unavailable"; detail: string }
  > {
    const registry = await npmRegistryFor(args.registry, args.packageName);
    const selected = await selectNpmCandidate({
      intent: {
        packageName: args.packageName,
        registry,
        requestedSpec: args.requestedSpec,
        specKind: args.specKind,
      },
      appVersion: deps.appVersion,
      run: npmResolverRun(args.registry),
    });
    if (selected.outcome === "selected") {
      return {
        outcome: "resolved",
        version: selected.candidate.version,
        integrity: selected.candidate.integrity,
      };
    }
    return {
      outcome: "unavailable",
      detail:
        selected.outcome === "unavailable"
          ? selected.detail
          : `${selected.newest.display} ${selected.reasons.map((problem) => problem.message).join("; ")}`,
    };
  }

  async function installNpmSource(
    parsed: Extract<ReturnType<typeof parsePluginSource>, { kind: "npm" }>,
    source: string,
    context: InstallContext = directInstallContext,
  ): Promise<InstalledPlugin> {
    const listedRegistry = context.npmRegistry;
    const registry = await npmRegistryFor(listedRegistry, parsed.name);
    const intent: NpmSourceIntentForResolution = {
      packageName: parsed.name,
      registry,
      requestedSpec: parsed.spec,
      specKind: parsed.specKind,
    };
    const registrationIdentity: InstallRegistrationIdentity = {
      provenance: context.provenance,
      sourceIntent: { kind: "npm", ...intent },
    };
    const pluginId = derivePluginId(parsed.name);
    assertExpectedPluginId(context, pluginId, source);
    assertInstallRegistrationAvailable(
      getInstalledPlugin(deps.db, pluginId),
      registrationIdentity,
      pluginId,
    );
    const selected = await selectNpmCandidate({
      intent,
      appVersion: deps.appVersion,
      run: npmResolverRun(listedRegistry),
    });
    if (selected.outcome === "unavailable") {
      throw new Error(`install failed: ${selected.detail}`);
    }
    if (selected.outcome === "incompatible") {
      throw new Error(
        `install refused: ${selected.newest.display} ${selected.reasons.map((problem) => problem.message).join("; ")}`,
      );
    }
    const candidate = selected.candidate;
    if (
      context.expectedNpmVersion !== undefined &&
      candidate.version !== context.expectedNpmVersion
    ) {
      throw new Error(
        `install refused: the npm source changed after confirmation; expected ${parsed.name}@${context.expectedNpmVersion}, resolved ${candidate.display}`,
      );
    }
    if (
      context.expectedNpmIntegrity !== undefined &&
      candidate.integrity !== context.expectedNpmIntegrity
    ) {
      throw new Error(
        `install refused: the npm integrity changed after confirmation; expected ${context.expectedNpmIntegrity}, resolved ${candidate.integrity}`,
      );
    }
    const prefix = npmArtifactCacheDir(
      deps.dataDir,
      parsed.name,
      candidate.version,
    );
    const rootDir = npmPackageRoot(prefix, parsed.name);
    return withArtifactLock(prefix, async () => {
      const stagingPrefix = `${prefix}.staging`;
      await rm(stagingPrefix, { recursive: true, force: true });
      const cachedManifest = await readPluginManifest(rootDir).catch(
        () => null,
      );
      const existingArtifact =
        cachedManifest === null
          ? undefined
          : getPluginArtifactByResolution(deps.db, {
              sourceKind: "npm",
              pluginId: cachedManifest.id,
              path: rootDir,
              version: candidate.version,
              integrity: candidate.integrity,
            });
      const reusable = await reusableArtifact(existingArtifact, prefix);
      if (reusable !== undefined) {
        return await registerInstalled({
          offeredBy: context.offeredBy,
          rootDir,
          source,
          ...registrationIdentity,
          exactResolution: {
            kind: "npm",
            version: candidate.version,
            integrity: candidate.integrity,
          },
          refuseEngineMismatch: true,
          validated: true,
          activeArtifactId: reusable.id,
        });
      }
      await mkdir(stagingPrefix, { recursive: true });
      try {
        deps.onArtifactMaterialize?.({ path: rootDir });
        await installNpmCandidate({
          stagingPrefix,
          registry,
          packageName: parsed.name,
          candidate,
        });
        const stagedRoot = npmPackageRoot(stagingPrefix, parsed.name);
        await validateInstallDir({
          rootDir: stagedRoot,
          source,
          refuseEngineMismatch: true,
        });
        const installedIntegrity = await readNpmIntegrity(
          stagingPrefix,
          parsed.name,
        );
        if (
          candidate.integrity.length > 0 &&
          installedIntegrity !== null &&
          installedIntegrity !== candidate.integrity
        ) {
          throw new Error(
            `install failed: integrity for ${candidate.display} did not match registry metadata`,
          );
        }
        const manifest = await readPluginManifest(stagedRoot);
        const contentHash = await hashInstallDir(stagingPrefix);
        const artifact = ownedOrCreatedArtifact({
          owned:
            existingArtifact ??
            getPluginArtifactByResolution(deps.db, {
              sourceKind: "npm",
              pluginId: manifest.id,
              path: rootDir,
              version: candidate.version,
              integrity: candidate.integrity,
            }),
          create: {
            id: randomUUID(),
            pluginId: manifest.id,
            sourceKind: "npm",
            npmResolvedVersion: candidate.version,
            gitResolvedCommit: null,
            gitCheckoutRoot: null,
            path: rootDir,
            integrity: candidate.integrity,
            contentHash,
            validationResult: "pending",
            validatedAt: null,
          },
          resetExisting: true,
        });
        return await registerInstalled({
          offeredBy: context.offeredBy,
          rootDir,
          source,
          ...registrationIdentity,
          exactResolution: {
            kind: "npm",
            version: candidate.version,
            integrity: candidate.integrity,
          },
          refuseEngineMismatch: true,
          validated: true,
          activeArtifactId: artifact.id,
          preparedManifest: manifest,
          beforePersist: async () => {
            await promoteImmutableDir({
              stagingDir: stagingPrefix,
              targetDir: prefix,
              contentHash,
            });
            await deps.afterArtifactPromoted?.({
              pluginId: manifest.id,
              artifactId: artifact.id,
              path: rootDir,
            });
            markArtifactValid(artifact.id, contentHash);
          },
        });
      } catch (error) {
        await rm(stagingPrefix, { recursive: true, force: true });
        throw error;
      }
    });
  }

  async function stageGitCandidate(args: {
    row: InstalledPluginRow;
    commit: string;
    promote: boolean;
    stabilization: PluginStabilization;
    activationSelector?: PluginGitSelector;
    activationSource?: string;
    artifactLocked?: boolean;
  }): Promise<
    | {
        outcome: "valid";
        manifest: PluginManifest;
        devMode: boolean;
        packagedBuildProblems: CompatibilityProblem[];
        rootDir: string | null;
        artifactId: string | null;
      }
    | {
        outcome: "incompatible";
        manifest: PluginManifest;
        devMode: boolean;
        reasons: CompatibilityProblem[];
      }
    | { outcome: "invalid"; detail: string }
  > {
    if (args.row.sourceGitUrl === null) {
      throw new Error(
        `plugin "${args.row.id}" has corrupt normalized git state`,
      );
    }
    const url = args.row.sourceGitUrl;
    const cacheSource = parsePluginSource(`git:${url}@${args.commit}`);
    if (cacheSource.kind !== "git") {
      throw new Error(`plugin "${args.row.id}" has corrupt git source`);
    }
    const targetDir = gitArtifactCacheDir(
      deps.dataDir,
      cacheSource.cachePath,
      args.commit,
    );
    const targetRoot = pluginRootDir(targetDir, args.row.sourceGitSubdirectory);
    if (args.promote && !args.artifactLocked) {
      return withArtifactLock(targetDir, () =>
        stageGitCandidate({ ...args, artifactLocked: true }),
      );
    }
    const existingArtifact = getPluginArtifactByResolution(deps.db, {
      sourceKind: "git",
      pluginId: args.row.id,
      path: targetRoot,
      commit: args.commit,
    });
    if (
      args.promote &&
      (existingArtifact?.validationResult === "valid" ||
        existingArtifact?.validationResult === "pending") &&
      existingArtifact.contentHash !== null &&
      (await hashInstallDir(targetRoot).catch(() => null)) ===
        existingArtifact.contentHash
    ) {
      const targetRealRoot = await realPathInside(
        targetDir,
        targetRoot,
        "git plugin subdirectory",
        args.row.sourceGitSubdirectory === null,
      );
      const manifest = await readPluginManifest(targetRealRoot);
      const compatibility = evaluateCompatibility({
        bbRange: manifest.bbEngineRange,
        sdkRange: manifest.bbPluginSdkRange,
        appVersion: deps.appVersion,
      });
      if (args.activationSelector === undefined) {
        throw new Error(`plugin "${args.row.id}" update lacks git intent`);
      }
      if (existingArtifact.validationResult === "pending") {
        setPluginArtifactValidation(deps.db, existingArtifact.id, {
          contentHash: existingArtifact.contentHash,
          validationResult: "valid",
          validatedAt: Date.now(),
        });
      }
      await activateManagedUpdate({
        stabilization: args.stabilization,
        row: args.row,
        rootDir: targetRoot,
        manifest,
        source: args.activationSource ?? args.row.source,
        sourceIntent: {
          kind: "git",
          url,
          subdirectory: args.row.sourceGitSubdirectory,
          selector: args.activationSelector,
        },
        exactResolution: { kind: "git", commit: args.commit },
        artifactId: existingArtifact.id,
      });
      return {
        outcome: "valid",
        manifest,
        devMode: compatibility.devMode,
        packagedBuildProblems: compatibility.packaged,
        rootDir: targetRoot,
        artifactId: existingArtifact.id,
      };
    }
    const stagingDir = args.promote
      ? `${targetDir}.staging`
      : `${targetDir}.update-staging-${randomUUID()}`;
    await rm(stagingDir, { recursive: true, force: true });
    await mkdir(dirname(stagingDir), { recursive: true });
    try {
      deps.onArtifactMaterialize?.({ path: targetRoot });
      const checkout = await cloneGitCommit(
        url,
        stagingDir,
        args.commit,
        { subdirectory: args.row.sourceGitSubdirectory },
        '"git" was not found on PATH — git plugin updates require git',
      );
      const pluginRoot = pluginRootDir(
        stagingDir,
        args.row.sourceGitSubdirectory,
      );
      let realPluginRoot: string;
      try {
        realPluginRoot = await realPathInside(
          stagingDir,
          pluginRoot,
          "git plugin subdirectory",
          args.row.sourceGitSubdirectory === null,
        );
      } catch (error) {
        return {
          outcome: "invalid",
          detail: error instanceof Error ? error.message : String(error),
        };
      }
      let manifest: PluginManifest;
      try {
        manifest = await checkout.withFullTreeFallback(() =>
          readPluginManifest(realPluginRoot),
        );
      } catch (error) {
        return {
          outcome: "invalid",
          detail: error instanceof Error ? error.message : String(error),
        };
      }
      if (manifest.id !== args.row.id) {
        return {
          outcome: "invalid",
          detail: `candidate manifest id changed from "${args.row.id}" to "${manifest.id}"`,
        };
      }
      const compatibility = evaluateCompatibility({
        bbRange: manifest.bbEngineRange,
        sdkRange: manifest.bbPluginSdkRange,
        appVersion: deps.appVersion,
      });
      if (compatibility.effective.length > 0) {
        return {
          outcome: "incompatible",
          manifest,
          devMode: compatibility.devMode,
          reasons: compatibility.effective,
        };
      }
      try {
        await checkout.withFullTreeFallback(() =>
          (args.promote ? validateInstallDir : validateManifestOnly)({
            rootDir: realPluginRoot,
            source: args.row.source,
            refuseEngineMismatch: true,
          }),
        );
      } catch (error) {
        return {
          outcome: "invalid",
          detail: error instanceof Error ? error.message : String(error),
        };
      }
      await checkout.finish();
      let artifactId: string | null = null;
      if (args.promote) {
        if (args.activationSelector === undefined) {
          throw new Error(`plugin "${args.row.id}" update lacks git intent`);
        }
        const activationSelector = args.activationSelector;
        const contentHash = await hashInstallDir(realPluginRoot);
        const artifact = ownedOrCreatedArtifact({
          owned: existingArtifact,
          create: {
            id: randomUUID(),
            pluginId: args.row.id,
            sourceKind: "git",
            npmResolvedVersion: null,
            gitResolvedCommit: args.commit,
            gitCheckoutRoot: targetDir,
            path: targetRoot,
            integrity: null,
            contentHash,
            validationResult: "pending",
            validatedAt: null,
          },
          resetExisting: true,
        });
        await activateManagedUpdate({
          stabilization: args.stabilization,
          row: args.row,
          rootDir: targetRoot,
          manifest,
          source: args.activationSource ?? args.row.source,
          sourceIntent: {
            kind: "git",
            url,
            subdirectory: args.row.sourceGitSubdirectory,
            selector: activationSelector,
          },
          exactResolution: { kind: "git", commit: args.commit },
          artifactId: artifact.id,
          beforePersist: async () => {
            const promotedHash = await promoteGitPluginArtifact({
              stagingDir,
              targetDir,
              subdirectory: args.row.sourceGitSubdirectory,
              contentHash,
              preserveNestedRoots: preservedNestedRoots(targetRoot),
              installedRoots: installedCheckoutRoots(targetDir),
            });
            await refreshAncestorArtifactHashes({
              checkoutRoot: targetDir,
              changedRoot: targetRoot,
              changedArtifactId: artifact.id,
            });
            await deps.afterArtifactPromoted?.({
              pluginId: args.row.id,
              artifactId: artifact.id,
              path: targetRoot,
            });
            markArtifactValid(artifact.id, promotedHash);
          },
        });
        artifactId = artifact.id;
      }
      return {
        outcome: "valid",
        manifest,
        devMode: compatibility.devMode,
        packagedBuildProblems: compatibility.packaged,
        rootDir: args.promote ? targetRoot : null,
        artifactId,
      };
    } finally {
      await rm(stagingDir, { recursive: true, force: true });
    }
  }

  async function applyNpmCandidate(args: {
    row: InstalledPluginRow;
    selectionIntent: NpmSourceIntentForResolution;
    candidate: NpmResolvedCandidate;
  }): Promise<void> {
    const targetPrefix = npmArtifactCacheDir(
      deps.dataDir,
      args.selectionIntent.packageName,
      args.candidate.version,
    );
    const targetRoot = npmPackageRoot(
      targetPrefix,
      args.selectionIntent.packageName,
    );
    return withArtifactLock(targetPrefix, async () => {
      const existingArtifact = getPluginArtifactByResolution(deps.db, {
        sourceKind: "npm",
        pluginId: args.row.id,
        path: targetRoot,
        version: args.candidate.version,
        integrity: args.candidate.integrity,
      });
      const reusable = await reusableArtifact(existingArtifact, targetPrefix);
      if (reusable !== undefined) {
        const manifest = await readPluginManifest(targetRoot);
        await activateManagedUpdate({
          stabilization: "await",
          row: args.row,
          rootDir: targetRoot,
          manifest,
          source: npmSourceString(args.selectionIntent),
          sourceIntent: { kind: "npm", ...args.selectionIntent },
          exactResolution: {
            kind: "npm",
            version: args.candidate.version,
            integrity: args.candidate.integrity,
          },
          artifactId: reusable.id,
        });
        return;
      }
      const stagingPrefix = `${targetPrefix}.staging`;
      await rm(stagingPrefix, { recursive: true, force: true });
      await mkdir(stagingPrefix, { recursive: true });
      try {
        deps.onArtifactMaterialize?.({ path: targetRoot });
        await installNpmCandidate({
          stagingPrefix,
          registry: args.selectionIntent.registry,
          packageName: args.selectionIntent.packageName,
          candidate: args.candidate,
        });
        const stagedRoot = npmPackageRoot(
          stagingPrefix,
          args.selectionIntent.packageName,
        );
        const manifest = await validateInstallDir({
          rootDir: stagedRoot,
          source: args.row.source,
          refuseEngineMismatch: true,
        });
        if (manifest.id !== args.row.id) {
          throw new Error(
            `update refused: candidate manifest id changed from "${args.row.id}" to "${manifest.id}"`,
          );
        }
        const installedIntegrity = await readNpmIntegrity(
          stagingPrefix,
          args.selectionIntent.packageName,
        );
        if (
          args.candidate.integrity.length > 0 &&
          installedIntegrity !== null &&
          installedIntegrity !== args.candidate.integrity
        ) {
          throw new Error(
            `update refused: integrity for ${args.candidate.display} did not match registry metadata`,
          );
        }
        const contentHash = await hashInstallDir(stagingPrefix);
        const artifact = ownedOrCreatedArtifact({
          owned: existingArtifact,
          create: {
            id: randomUUID(),
            pluginId: args.row.id,
            sourceKind: "npm",
            npmResolvedVersion: args.candidate.version,
            gitResolvedCommit: null,
            gitCheckoutRoot: null,
            path: targetRoot,
            integrity: args.candidate.integrity,
            contentHash,
            validationResult: "pending",
            validatedAt: null,
          },
          resetExisting: false,
        });
        await activateManagedUpdate({
          stabilization: "await",
          row: args.row,
          rootDir: targetRoot,
          manifest,
          source: npmSourceString(args.selectionIntent),
          sourceIntent: { kind: "npm", ...args.selectionIntent },
          exactResolution: {
            kind: "npm",
            version: args.candidate.version,
            integrity: args.candidate.integrity,
          },
          artifactId: artifact.id,
          beforePersist: async () => {
            await promoteImmutableDir({
              stagingDir: stagingPrefix,
              targetDir: targetPrefix,
              contentHash,
            });
            await deps.afterArtifactPromoted?.({
              pluginId: args.row.id,
              artifactId: artifact.id,
              path: targetRoot,
            });
            markArtifactValid(artifact.id, contentHash);
          },
        });
      } catch (error) {
        await rm(stagingPrefix, { recursive: true, force: true });
        throw error;
      }
    });
  }

  return {
    applyNpmCandidate,
    installGitSource,
    installNpmSource,
    resolveNpmCandidateForPlan,
    stageGitCandidate,
    validateInstallDir,
  };
}
