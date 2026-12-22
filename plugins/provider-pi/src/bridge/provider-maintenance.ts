import { experimental_execHostFile } from "@get-bb/plugin-sdk/process";
import { open, readFile, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  type ProviderHealthResult,
  type ProviderInstallationCommand,
  type ProviderInstallationRunResult,
  type ProviderInstallationSource,
  type ProviderInstallationStatus,
  experimental_commandOutput as commandOutput,
  experimental_compareVersions as compareVersions,
  experimental_fetchReleaseChecksum as fetchReleaseChecksum,
  experimental_formatCommand as formatCommand,
  experimental_installationVerification as installationVerification,
  experimental_npmGlobalInstallCommand as npmGlobalInstallCommand,
  experimental_npmGlobalInstallSource as npmGlobalInstallSource,
  experimental_npmLatestVersion as npmLatestVersion,
  experimental_probeNpmGlobalPackage as probeNpmGlobalPackage,
  experimental_resolveExecutablePath as resolveExecutablePath,
  experimental_resolveStandaloneExecutable as resolveStandaloneExecutable,
  experimental_standaloneUpdateCommand as standaloneUpdateCommand,
  experimental_standaloneUpdateDisplayCommand as standaloneUpdateDisplayCommand,
  experimental_versionFrom as versionFrom,
} from "@get-bb/plugin-sdk/provider-bridge";
import { z } from "zod";
import { resolvePiManagedInstallRoot } from "./pi-managed-install.js";
import { resolvePiLaunch } from "./rpc-child.js";

const execFileAsync = experimental_execHostFile;
export const PI_MINIMUM_SUPPORTED_VERSION = "0.84.3";
export const PI_NPM_PACKAGE = "@earendil-works/pi-coding-agent";
const PI_RELEASES_URL =
  "https://github.com/earendil-works/pi/releases/download";
const VERSION_PROBE_TIMEOUT_MS = 15_000;
const INSTALL_GATE_TTL_MS = 30_000;

type PiVersionProbe =
  | { version: string; failure: null }
  | { version: null; failure: string };

function bunCommand(): string {
  return process.platform === "win32" ? "bun.exe" : "bun";
}

function bunGlobalInstallCommand(
  npmPackage: string,
): ProviderInstallationCommand {
  const command = bunCommand();
  const args = ["add", "-g", `${npmPackage}@latest`];
  return { command, args, displayCommand: formatCommand(command, args) };
}

function firstOutputLine(output: string | null): string | null {
  return (
    output
      ?.split(/\r?\n/u)
      .map((line) => line.trim())
      .find(Boolean) ?? null
  );
}

function pathIsInside(child: string, parent: string): boolean {
  const relativePath = path.relative(path.resolve(parent), path.resolve(child));
  return (
    relativePath === "" ||
    (!relativePath.startsWith("..") && !path.isAbsolute(relativePath))
  );
}

function expandHomePath(value: string): string {
  const home = os.homedir();
  if (value.startsWith("$HOME/")) return path.join(home, value.slice(6));
  if (value.startsWith("${HOME}/")) return path.join(home, value.slice(8));
  if (value.startsWith("~/")) return path.join(home, value.slice(2));
  return value;
}

async function shellExecTarget(executablePath: string): Promise<string | null> {
  const handle = await open(executablePath, "r").catch(() => null);
  if (handle === null) return null;
  try {
    const buffer = Buffer.alloc(8_192);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const source = buffer.subarray(0, bytesRead).toString("utf8");
    if (!source.startsWith("#!")) return null;
    for (const line of source.split(/\r?\n/u)) {
      const match = line.match(/^\s*exec\s+(?:"([^"]+)"|'([^']+)'|(\S+))/u);
      const target = match?.[1] ?? match?.[2] ?? match?.[3];
      if (target !== undefined) return expandHomePath(target);
    }
    return null;
  } finally {
    await handle.close();
  }
}

async function isBunManagedPi(
  executablePath: string | null,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  if (executablePath === null) return false;
  const bunBin = firstOutputLine(
    await commandOutput(bunCommand(), ["pm", "bin", "-g"], env),
  );
  if (bunBin === null) return false;
  if (pathIsInside(executablePath, bunBin)) return true;
  const bunPi = path.join(
    bunBin,
    process.platform === "win32" ? "pi.exe" : "pi",
  );
  const [resolvedExecutable, resolvedBunPi] = await Promise.all([
    realpath(executablePath).catch(() => null),
    realpath(bunPi).catch(() => null),
  ]);
  if (
    resolvedExecutable !== null &&
    (pathIsInside(resolvedExecutable, bunBin) ||
      resolvedExecutable === resolvedBunPi)
  ) {
    return true;
  }
  const delegatedTarget = await shellExecTarget(executablePath);
  if (delegatedTarget === null) return false;
  if (path.resolve(delegatedTarget) === path.resolve(bunPi)) return true;
  const resolvedDelegatedTarget = await realpath(delegatedTarget).catch(
    () => null,
  );
  return (
    resolvedDelegatedTarget !== null &&
    resolvedDelegatedTarget === resolvedBunPi
  );
}

function piSelfUpdateCommand(
  env: NodeJS.ProcessEnv,
): ProviderInstallationCommand {
  const launch = resolvePiLaunch(env);
  const args = [...launch.args, "update", "--self"];
  return {
    command: launch.command,
    args,
    displayCommand: formatCommand(launch.command, args),
  };
}

function isPiManagedInstall(executablePath: string | null): boolean {
  return (
    executablePath !== null &&
    resolvePiManagedInstallRoot(executablePath) !== null
  );
}

const piPackageSchema = z.object({ name: z.literal(PI_NPM_PACKAGE) });

async function piStandaloneUpdate(
  executablePath: string | null,
  version: string | null,
) {
  if (version === null) return null;
  const executable = await resolveStandaloneExecutable(executablePath, "pi");
  if (executable === null) return null;
  try {
    piPackageSchema.parse(
      JSON.parse(
        await readFile(
          path.join(path.dirname(executable), "package.json"),
          "utf8",
        ),
      ),
    );
  } catch {
    return null;
  }
  const asset = `pi-${process.platform}-${process.arch}.tar.gz`;
  const releaseUrl = `${PI_RELEASES_URL}/v${version}`;
  return {
    asset,
    checksumsUrl: `${releaseUrl}/SHA256SUMS`,
    source: {
      url: `${releaseUrl}/${asset}`,
      version,
      layout: { kind: "directory" as const, executable, root: "pi" },
    },
  };
}

async function resolvePiStandaloneUpdate(
  action: "install" | "update",
  status: Pick<
    ProviderInstallationStatus,
    "executablePath" | "installSource" | "latestVersion"
  >,
  env: NodeJS.ProcessEnv,
) {
  return action === "update" &&
    status.installSource === "external" &&
    !isPiManagedInstall(status.executablePath) &&
    !(await isBunManagedPi(status.executablePath, env))
    ? piStandaloneUpdate(status.executablePath, status.latestVersion)
    : null;
}

async function piInstallationCommand(
  action: "install" | "update",
  executablePath: string | null,
  installSource: ProviderInstallationSource,
  env: NodeJS.ProcessEnv,
): Promise<ProviderInstallationCommand> {
  if (action === "install") return npmGlobalInstallCommand(PI_NPM_PACKAGE);
  if (isPiManagedInstall(executablePath)) return piSelfUpdateCommand(env);
  if (await isBunManagedPi(executablePath, env)) {
    return bunGlobalInstallCommand(PI_NPM_PACKAGE);
  }
  return installSource === "npmGlobal"
    ? npmGlobalInstallCommand(PI_NPM_PACKAGE)
    : piSelfUpdateCommand(env);
}

export async function probePiVersion(
  env: NodeJS.ProcessEnv,
): Promise<PiVersionProbe> {
  const launch = resolvePiLaunch(env);
  const display = formatCommand(launch.command, [...launch.args, "--version"]);
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(
      launch.command,
      [...launch.args, "--version"],
      { env, timeout: VERSION_PROBE_TIMEOUT_MS },
    ));
  } catch (error) {
    return {
      version: null,
      failure: `\`${display}\` ${describePiVersionProbeFailure(error)}`,
    };
  }
  const version = versionFrom(stdout);
  return version === null
    ? { version: null, failure: `\`${display}\` printed no version` }
    : { version, failure: null };
}

export function describePiVersionProbeFailure(error: unknown): string {
  const failed =
    error !== null && typeof error === "object"
      ? (error as { code?: unknown; killed?: unknown; signal?: unknown })
      : null;
  if (failed?.killed === true) {
    return `timed out after ${VERSION_PROBE_TIMEOUT_MS / 1000} s`;
  }
  if (typeof failed?.signal === "string") {
    return `was stopped by ${failed.signal} before it answered`;
  }
  if (failed?.code !== undefined && failed.code !== null) {
    return `exited with ${String(failed.code)}`;
  }
  return error instanceof Error ? error.message : String(error);
}

export async function getPiProviderInstallationStatus(
  env: NodeJS.ProcessEnv,
  checkUpdates: boolean,
): Promise<ProviderInstallationStatus> {
  const launch = resolvePiLaunch(env);
  const [resolvedExecutable, probe, latestVersion, npmGlobal] =
    await Promise.all([
      resolveExecutablePath(launch.command, env),
      probePiVersion(env),
      checkUpdates ? npmLatestVersion(PI_NPM_PACKAGE, env) : null,
      checkUpdates
        ? probeNpmGlobalPackage(PI_NPM_PACKAGE, env)
        : { npmBin: null, npmGlobalPackageVersion: null },
    ]);
  const currentVersion = probe.version;
  const installed = resolvedExecutable !== null || currentVersion !== null;
  const needsUpdate =
    installed &&
    currentVersion !== null &&
    latestVersion !== null &&
    compareVersions(latestVersion, currentVersion) > 0;
  const versionUnsupported =
    installed &&
    currentVersion !== null &&
    compareVersions(currentVersion, PI_MINIMUM_SUPPORTED_VERSION) < 0;
  const actionKind = !installed
    ? "install"
    : needsUpdate || versionUnsupported
      ? "update"
      : null;
  const installSource = npmGlobalInstallSource({
    installed,
    executablePath: resolvedExecutable,
    npmBin: npmGlobal.npmBin,
  });
  const standaloneUpdate =
    actionKind === null || !checkUpdates
      ? null
      : await resolvePiStandaloneUpdate(
          actionKind,
          { executablePath: resolvedExecutable, installSource, latestVersion },
          env,
        );
  const installAction: ProviderInstallationStatus["installAction"] =
    actionKind === null || !checkUpdates
      ? null
      : {
          kind: actionKind,
          label: actionKind === "install" ? "Install" : "Update",
          command:
            standaloneUpdate !== null
              ? standaloneUpdateDisplayCommand(standaloneUpdate.source)
              : (
                  await piInstallationCommand(
                    actionKind,
                    resolvedExecutable,
                    installSource,
                    env,
                  )
                ).displayCommand,
        };

  return {
    executableName: "pi",
    executablePath: resolvedExecutable,
    installed,
    installSource,
    currentVersion,
    latestVersion,
    minimumSupportedVersion: PI_MINIMUM_SUPPORTED_VERSION,
    npmPackageName: PI_NPM_PACKAGE,
    npmGlobalPackageVersion: npmGlobal.npmGlobalPackageVersion,
    installAction,
    needsUpdate,
    versionUnsupported,
  };
}

export async function getPiProviderInstallationRun(
  env: NodeJS.ProcessEnv,
  action: "install" | "update",
): Promise<ProviderInstallationRunResult> {
  const status = await getPiProviderInstallationStatus(env, true);
  if (status.installAction?.kind !== action) {
    return {
      available: false,
      message: `Pi ${action} is no longer available on this host.`,
    };
  }
  const standaloneUpdate = await resolvePiStandaloneUpdate(action, status, env);
  if (standaloneUpdate !== null) {
    const { asset, checksumsUrl, source } = standaloneUpdate;
    const sha256 = await fetchReleaseChecksum(checksumsUrl, asset);
    return sha256 === null
      ? {
          available: false,
          message: `Could not read the published checksum for Pi ${source.version} (${asset}). Check this machine's network and try again.`,
        }
      : {
          available: true,
          command: standaloneUpdateCommand({ ...source, sha256 }),
          verification: installationVerification(status, action),
        };
  }
  return {
    available: true,
    command: await piInstallationCommand(
      action,
      status.executablePath,
      status.installSource,
      env,
    ),
    verification: installationVerification(status, action),
  };
}

export function piHealthResult(
  status:
    | "ready"
    | "not_installed"
    | "unauthenticated"
    | "unsupported_version"
    | "unknown",
  args: {
    installedVersion?: string | null;
    statusMessage?: string | null;
  } = {},
): ProviderHealthResult {
  return {
    supported: true,
    health: {
      status,
      statusMessage: args.statusMessage ?? null,
      accountEmail: null,
      planLabel: null,
      installedVersion: args.installedVersion ?? null,
      minimumSupportedVersion: PI_MINIMUM_SUPPORTED_VERSION,
      canInstall: true,
      canUpdate: status !== "not_installed",
      loginCommand: "pi",
    },
  };
}

export type PiInstallGate =
  | { ok: true; installedVersion: string }
  | {
      ok: false;
      status: "not_installed" | "unsupported_version" | "unknown";
      statusMessage: string | null;
      result: ProviderHealthResult;
    };

function installGuidance(
  executablePath: string,
  env: NodeJS.ProcessEnv,
): string {
  return isPiManagedInstall(executablePath)
    ? `Update Pi to ${PI_MINIMUM_SUPPORTED_VERSION} or newer: ${piSelfUpdateCommand(env).displayCommand}`
    : `Install ${PI_NPM_PACKAGE} ${PI_MINIMUM_SUPPORTED_VERSION} or newer: ${npmGlobalInstallCommand(PI_NPM_PACKAGE).displayCommand}`;
}

async function probePiInstallGate(
  env: NodeJS.ProcessEnv,
): Promise<PiInstallGate> {
  const launch = resolvePiLaunch(env);
  const executablePath = await resolveExecutablePath(launch.command, env);
  if (executablePath === null) {
    return {
      ok: false,
      status: "not_installed",
      statusMessage: null,
      result: piHealthResult("not_installed"),
    };
  }
  const probe = await probePiVersion(env);
  if (probe.version === null) {
    const statusMessage = `Could not determine the pi version: ${probe.failure}. ${installGuidance(executablePath, env)}`;
    return {
      ok: false,
      status: "unknown",
      statusMessage,
      result: piHealthResult("unknown", { statusMessage }),
    };
  }
  const installedVersion = probe.version;
  if (compareVersions(installedVersion, PI_MINIMUM_SUPPORTED_VERSION) < 0) {
    const statusMessage = `Pi ${installedVersion} is older than the supported minimum ${PI_MINIMUM_SUPPORTED_VERSION}. ${installGuidance(executablePath, env)}`;
    return {
      ok: false,
      status: "unsupported_version",
      statusMessage,
      result: piHealthResult("unsupported_version", {
        installedVersion,
        statusMessage,
      }),
    };
  }
  return { ok: true, installedVersion };
}

const installGateMemo = new Map<
  string,
  { expiresAt: number; gate: Promise<PiInstallGate> }
>();

export function getPiInstallGate(
  env: NodeJS.ProcessEnv,
): Promise<PiInstallGate> {
  const launch = resolvePiLaunch(env);
  const key = JSON.stringify([
    launch.command,
    launch.args,
    Object.entries(env).sort(([left], [right]) => left.localeCompare(right)),
  ]);
  const now = Date.now();
  const cached = installGateMemo.get(key);
  if (cached !== undefined && cached.expiresAt > now) {
    return cached.gate;
  }
  const gate = probePiInstallGate(env);
  installGateMemo.set(key, { expiresAt: now + INSTALL_GATE_TTL_MS, gate });
  gate.catch(() => {
    if (installGateMemo.get(key)?.gate === gate) installGateMemo.delete(key);
  });
  return gate;
}

export function resetPiInstallGateForTests(): void {
  installGateMemo.clear();
}
