import { realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execPortableFile } from "@bb/process-utils";
import {
  compareVersions,
  resolveExecutablePath,
  versionFrom,
} from "@bb/provider-bridge-protocol/bridge-kit";
import { z } from "zod";
import type {
  AcpUpdateContext,
  AcpUpdatePlan,
} from "./provider-maintenance.js";

const ANTIGRAVITY_CASK_NAME = "antigravity-cli";
const BREW_OUTDATED_TIMEOUT_MS = 10_000;
const NATIVE_MANIFEST_TIMEOUT_MS = 5_000;
const NATIVE_MANIFEST_BASE_URL =
  "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";

type AntigravityInstallSource =
  | { kind: "homebrew"; brewPath: string }
  | { kind: "native" }
  | { kind: "other" };

const brewOutdatedFailureSchema = z.object({
  code: z.literal(1),
  stdout: z.string(),
});

const brewOutdatedSchema = z.object({
  casks: z.array(
    z.object({
      name: z.string(),
      current_version: z.string(),
      pinned: z.boolean().optional(),
    }),
  ),
});

const nativeManifestSchema = z.object({
  version: z.string().min(1),
});

async function detectAntigravityInstallSource(
  executable: string,
  env: NodeJS.ProcessEnv,
): Promise<AntigravityInstallSource> {
  const realExecutable = await realpath(executable).catch(() => null);
  if (realExecutable === null) {
    return { kind: "other" };
  }

  const caskMarker = `${path.sep}Caskroom${path.sep}${ANTIGRAVITY_CASK_NAME}${path.sep}`;
  const caskIndex = realExecutable.lastIndexOf(caskMarker);
  if (caskIndex !== -1) {
    const brewPath = await resolveExecutablePath(
      path.join(realExecutable.slice(0, caskIndex), "bin", "brew"),
      env,
    );
    return brewPath === null
      ? { kind: "other" }
      : { kind: "homebrew", brewPath };
  }

  if (process.platform === "win32") {
    const localAppData = env.LOCALAPPDATA;
    if (!localAppData) {
      return { kind: "other" };
    }
    const expected = path.join(localAppData, "agy", "bin", "agy.exe");
    const realExpected = await realpath(expected).catch(() =>
      path.resolve(expected),
    );
    return realExecutable.toLowerCase() === realExpected.toLowerCase()
      ? { kind: "native" }
      : { kind: "other" };
  }

  const home = env.HOME || os.homedir();
  const expected = path.join(home, ".local", "bin", "agy");
  const realExpected = await realpath(expected).catch(() =>
    path.resolve(expected),
  );
  return realExecutable === realExpected
    ? { kind: "native" }
    : { kind: "other" };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function checkHomebrewAntigravityUpdate(
  context: AcpUpdateContext,
  brewPath: string,
): Promise<AcpUpdatePlan | null> {
  let stdout: string;
  let reportedOutdated = false;
  try {
    ({ stdout } = await execPortableFile(
      brewPath,
      ["outdated", "--cask", "--json=v2", ANTIGRAVITY_CASK_NAME],
      {
        cwd: process.cwd(),
        env: {
          ...context.env,
          HOMEBREW_NO_AUTO_UPDATE: "1",
          HOMEBREW_NO_ANALYTICS: "1",
        },
        timeout: BREW_OUTDATED_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
      },
    ));
  } catch (error) {
    const failed = brewOutdatedFailureSchema.safeParse(error);
    if (!failed.success) {
      return null;
    }
    stdout = failed.data.stdout;
    reportedOutdated = true;
  }

  const parsed = brewOutdatedSchema.safeParse(parseJson(stdout));
  if (!parsed.success) {
    return null;
  }

  const entry = parsed.data.casks.find(
    (cask) => cask.name === ANTIGRAVITY_CASK_NAME,
  );
  if (entry === undefined) {
    return reportedOutdated
      ? null
      : { latestVersion: context.currentVersion, command: null };
  }

  const latestVersion = versionFrom(
    entry.current_version.split(",")[0] ?? null,
  );
  if (latestVersion === null) {
    return null;
  }

  const hasUpgrade =
    entry.pinned !== true &&
    compareVersions(latestVersion, context.currentVersion) > 0;
  return {
    latestVersion,
    command: hasUpgrade
      ? {
          command: brewPath,
          args: ["upgrade", "--cask", ANTIGRAVITY_CASK_NAME],
          displayCommand: `brew upgrade --cask ${ANTIGRAVITY_CASK_NAME}`,
        }
      : null,
  };
}

function nativeManifestTarget(): string | null {
  const { platform, arch } = process;
  if (platform === "darwin" && arch === "arm64") return "darwin_arm64";
  if (platform === "darwin" && arch === "x64") return "darwin_amd64";
  if (platform === "linux" && arch === "arm64") return "linux_arm64";
  if (platform === "linux" && arch === "x64") return "linux_amd64";
  if (platform === "win32" && arch === "arm64") return "windows_arm64";
  if (platform === "win32" && arch === "x64") return "windows_amd64";
  return null;
}

async function checkNativeAntigravityUpdate(
  context: AcpUpdateContext,
): Promise<AcpUpdatePlan | null> {
  const platform = nativeManifestTarget();
  if (platform === null) {
    return null;
  }

  let response: Response;
  try {
    response = await fetch(`${NATIVE_MANIFEST_BASE_URL}/${platform}.json`, {
      signal: AbortSignal.timeout(NATIVE_MANIFEST_TIMEOUT_MS),
    });
  } catch {
    return null;
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return null;
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    return null;
  }

  const parsed = nativeManifestSchema.safeParse(json);
  const latestVersion = parsed.success
    ? versionFrom(parsed.data.version)
    : null;
  if (latestVersion === null) {
    return null;
  }

  const hasUpgrade = compareVersions(latestVersion, context.currentVersion) > 0;
  return {
    latestVersion,
    command: hasUpgrade
      ? {
          command: context.executable,
          args: ["update"],
          displayCommand: "agy update",
        }
      : null,
  };
}

export async function checkAntigravityForUpdate(
  context: AcpUpdateContext,
): Promise<AcpUpdatePlan | null> {
  const source = await detectAntigravityInstallSource(
    context.executable,
    context.env,
  );
  switch (source.kind) {
    case "homebrew":
      return checkHomebrewAntigravityUpdate(context, source.brewPath);
    case "native":
      return checkNativeAntigravityUpdate(context);
    case "other":
      return null;
  }
}
