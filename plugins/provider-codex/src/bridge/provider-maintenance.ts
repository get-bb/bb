import { readFile, readlink } from "node:fs/promises";
import path from "node:path";
import {
  type ProviderHealthResult,
  type ProviderInstallationCommand,
  type ProviderInstallationRunResult,
  type ProviderInstallationStatus,
  type ProviderUsage,
  type ProviderUsageResult,
  type ProviderUsageWindow,
  experimental_clampPercent as clampPercent,
  experimental_commandOutput as commandOutput,
  experimental_compareVersions as compareVersions,
  experimental_fetchReleaseChecksum as fetchReleaseChecksum,
  experimental_formatCommand as formatCommand,
  experimental_installationVerification as installationVerification,
  experimental_npmGlobalInstallCommand as npmGlobalInstallCommand,
  experimental_npmGlobalInstallSource as npmGlobalInstallSource,
  experimental_npmLatestVersion as npmLatestVersion,
  experimental_probeNpmGlobalPackage as probeNpmGlobalPackage,
  experimental_readCliVersion as readCliVersion,
  experimental_resolveExecutablePath as resolveExecutablePath,
  experimental_resolveStandaloneExecutable as resolveStandaloneExecutable,
  experimental_standaloneUpdateCommand as standaloneUpdateCommand,
  experimental_standaloneUpdateDisplayCommand as standaloneUpdateDisplayCommand,
  experimental_versionFrom as versionFrom,
} from "@get-bb/plugin-sdk/provider-bridge";
import { z } from "zod";
import { fetchChatGpt } from "../ai/chatgpt-fetch.js";
import {
  readCodexAuthFile,
  type CodexAuthCredentials,
} from "../ai/codex-auth.js";

const CODEX_MINIMUM_SUPPORTED_VERSION = "0.136.0";
const CODEX_REWIND_MINIMUM_SUPPORTED_VERSION = "0.143.0";
const CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const USAGE_FETCH_TIMEOUT_MS = 15_000;
const CODEX_NPM_PACKAGE = "@openai/codex";
const CODEX_RELEASES_URL = "https://releases.openai.com/codex/releases";

function fetchCodexUsage(headers: Headers): Promise<Response> {
  return fetchChatGpt({
    url: CODEX_USAGE_URL,
    init: (cloudflareHeaders) => {
      const requestHeaders = new Headers(headers);
      for (const [key, value] of cloudflareHeaders) {
        requestHeaders.set(key, value);
      }
      return {
        headers: requestHeaders,
        signal: AbortSignal.timeout(USAGE_FETCH_TIMEOUT_MS),
      };
    },
  });
}

async function readCredentials(
  env: NodeJS.ProcessEnv,
): Promise<CodexAuthCredentials | null> {
  const auth = await readCodexAuthFile(env);
  switch (auth.state) {
    case "ok":
      return auth.credentials;
    case "missing":
    case "unusable":
      return null;
    case "unreadable":
    case "malformed":
      throw auth.error;
  }
}

function minimumSupportedVersionForRequirement(
  requirement?: "thread_rewind",
): string {
  return requirement === "thread_rewind"
    ? CODEX_REWIND_MINIMUM_SUPPORTED_VERSION
    : CODEX_MINIMUM_SUPPORTED_VERSION;
}

function codexUpdateCommand(): {
  command: string;
  args: string[];
  displayCommand: string;
} {
  const args = ["update"];
  return {
    command: "codex",
    args,
    displayCommand: formatCommand("codex", args),
  };
}

const codexPackageSchema = z.object({
  layoutVersion: z.literal(1),
  target: z.string().regex(/^[a-z0-9_-]+$/u),
  variant: z.literal("codex"),
  entrypoint: z.literal("bin/codex"),
});

async function codexStandaloneUpdate(
  status: Pick<
    ProviderInstallationStatus,
    "executablePath" | "installSource" | "latestVersion"
  >,
) {
  const { executablePath, latestVersion } = status;
  if (
    status.installSource !== "external" ||
    executablePath === null ||
    latestVersion === null
  ) {
    return null;
  }
  const executable = await resolveStandaloneExecutable(executablePath, "codex");
  if (executable === null || executable.includes("/packages/standalone/")) {
    return null;
  }
  try {
    const link = path.resolve(
      path.dirname(executablePath),
      await readlink(executablePath),
    );
    if (link !== executable) return null;
    const packageDirectory = path.dirname(path.dirname(executable));
    const { entrypoint, target } = codexPackageSchema.parse(
      JSON.parse(
        await readFile(
          path.join(packageDirectory, "codex-package.json"),
          "utf8",
        ),
      ),
    );
    const asset = `codex-package-${target}.tar.gz`;
    const releaseUrl = `${CODEX_RELEASES_URL}/${latestVersion}`;
    return {
      asset,
      checksumsUrl: `${releaseUrl}/codex-package_SHA256SUMS`,
      source: {
        url: `${releaseUrl}/${asset}`,
        version: latestVersion,
        layout: {
          kind: "releases" as const,
          link: executablePath,
          releasesDirectory: path.dirname(packageDirectory),
          releaseName: `rust-v${latestVersion}-${target}`,
          entrypoint,
        },
      },
    };
  } catch {
    return null;
  }
}

export async function getCodexProviderInstallationStatus(
  env: NodeJS.ProcessEnv,
  requirement: "thread_rewind" | undefined,
  checkUpdates: boolean,
): Promise<ProviderInstallationStatus> {
  const minimumSupportedVersion =
    minimumSupportedVersionForRequirement(requirement);
  const [resolvedExecutable, versionOutput, latestVersion, npmGlobal] =
    await Promise.all([
      resolveExecutablePath("codex", env),
      commandOutput("codex", ["--version"], env),
      checkUpdates ? npmLatestVersion(CODEX_NPM_PACKAGE, env) : null,
      checkUpdates
        ? probeNpmGlobalPackage(CODEX_NPM_PACKAGE, env)
        : { npmBin: null, npmGlobalPackageVersion: null },
    ]);
  const installed = resolvedExecutable !== null || versionOutput !== null;
  const currentVersion = versionFrom(versionOutput);
  const needsUpdate =
    installed &&
    currentVersion !== null &&
    latestVersion !== null &&
    compareVersions(latestVersion, currentVersion) > 0;
  const versionUnsupported =
    installed &&
    (currentVersion === null
      ? requirement === "thread_rewind"
      : compareVersions(currentVersion, minimumSupportedVersion) < 0);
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
    actionKind === "update" && checkUpdates
      ? await codexStandaloneUpdate({
          executablePath: resolvedExecutable,
          installSource,
          latestVersion,
        })
      : null;

  return {
    executableName: "codex",
    executablePath: resolvedExecutable,
    installed,
    installSource,
    currentVersion,
    latestVersion,
    minimumSupportedVersion,
    npmPackageName: CODEX_NPM_PACKAGE,
    npmGlobalPackageVersion: npmGlobal.npmGlobalPackageVersion,
    installAction:
      actionKind === null
        ? null
        : {
            kind: actionKind,
            label: actionKind === "install" ? "Install" : "Update",
            command:
              actionKind === "install"
                ? npmGlobalInstallCommand(CODEX_NPM_PACKAGE).displayCommand
                : standaloneUpdate !== null
                  ? standaloneUpdateDisplayCommand(standaloneUpdate.source)
                  : codexUpdateCommand().displayCommand,
          },
    needsUpdate,
    versionUnsupported,
  };
}

export async function getCodexProviderInstallationRun(
  env: NodeJS.ProcessEnv,
  action: "install" | "update",
): Promise<ProviderInstallationRunResult> {
  const status = await getCodexProviderInstallationStatus(env, undefined, true);
  const standaloneUpdate =
    action === "update" && status.installAction?.kind === "update"
      ? await codexStandaloneUpdate(status)
      : null;
  if (standaloneUpdate === null) {
    return buildCodexProviderInstallationRun(status, action);
  }
  const { asset, checksumsUrl, source } = standaloneUpdate;
  const sha256 = await fetchReleaseChecksum(checksumsUrl, asset);
  if (sha256 === null) {
    return {
      available: false,
      message: `Could not read the published checksum for Codex ${source.version} (${asset}). Check this machine's network and try again.`,
    };
  }
  const command: ProviderInstallationCommand = standaloneUpdateCommand({
    ...source,
    sha256,
  });
  return {
    available: true,
    command,
    verification: installationVerification(status, action),
  };
}

function buildCodexProviderInstallationRun(
  status: ProviderInstallationStatus,
  action: "install" | "update",
): ProviderInstallationRunResult {
  if (status.installAction?.kind !== action) {
    return {
      available: false,
      message: `Codex ${action} is no longer available on this host.`,
    };
  }
  return {
    available: true,
    command:
      action === "install"
        ? npmGlobalInstallCommand(CODEX_NPM_PACKAGE)
        : codexUpdateCommand(),
    verification: installationVerification(status, action),
  };
}

function healthResult(
  status:
    | "ready"
    | "not_installed"
    | "unauthenticated"
    | "expired"
    | "unsupported_version"
    | "unknown",
  args: {
    accountEmail?: string | null;
    setupGuidePlanLabel?: string | null;
    installedVersion?: string | null;
    statusMessage?: string | null;
  } = {},
): ProviderHealthResult {
  return {
    supported: true,
    health: {
      status,
      statusMessage: args.statusMessage ?? null,
      accountEmail: args.accountEmail ?? null,
      planLabel: null,
      internal_DO_NOT_USE_setupGuidePlanLabel: args.setupGuidePlanLabel ?? null,
      installedVersion: args.installedVersion ?? null,
      minimumSupportedVersion: CODEX_MINIMUM_SUPPORTED_VERSION,
      canInstall: true,
      canUpdate: status !== "not_installed",
      loginCommand: "codex login --device-auth",
      localLoginCommand: "codex login",
    },
  };
}

export async function getCodexProviderHealth(
  env: NodeJS.ProcessEnv,
): Promise<ProviderHealthResult> {
  if ((await resolveExecutablePath("codex", env)) === null) {
    return healthResult("not_installed");
  }
  const version = await readCliVersion("codex", env);
  if (
    version !== null &&
    compareVersions(version, CODEX_MINIMUM_SUPPORTED_VERSION) < 0
  ) {
    return healthResult("unsupported_version", { installedVersion: version });
  }
  try {
    const credentials = await readCredentials(env);
    if (credentials === null) {
      return healthResult("unauthenticated", { installedVersion: version });
    }
    if (credentials.type === "chatgpt" && credentials.expired) {
      return healthResult("expired", {
        accountEmail: credentials.accountEmail,
        setupGuidePlanLabel: planLabel(credentials.planType),
        installedVersion: version,
      });
    }
    return healthResult("ready", {
      accountEmail:
        credentials.type === "chatgpt" ? credentials.accountEmail : null,
      setupGuidePlanLabel:
        credentials.type === "chatgpt" ? planLabel(credentials.planType) : null,
      installedVersion: version,
    });
  } catch (error) {
    return healthResult("unknown", {
      installedVersion: version,
      statusMessage: error instanceof Error ? error.message : String(error),
    });
  }
}

const codexUsageWindowSchema = z.object({
  used_percent: z.number(),
  reset_at: z.number().nullish(),
  limit_window_seconds: z.number().nullish(),
});

const codexUsageResponseSchema = z.object({
  plan_type: z.string().nullish(),
  rate_limit: z
    .object({
      primary_window: codexUsageWindowSchema.nullish(),
      secondary_window: codexUsageWindowSchema.nullish(),
    })
    .nullish(),
});

function usageWindow(
  value: z.infer<typeof codexUsageWindowSchema> | null | undefined,
  fallbackLabel: string,
): ProviderUsageWindow | null {
  if (!value) return null;
  return {
    kind:
      value.limit_window_seconds === 18_000
        ? "five-hour"
        : value.limit_window_seconds === 86_400
          ? "daily"
          : value.limit_window_seconds === 604_800
            ? "weekly"
            : "custom",
    label:
      value.limit_window_seconds === 604_800 ? "Weekly limit" : fallbackLabel,
    usedPercent: clampPercent(value.used_percent),
    resetsAt:
      value.reset_at == null || !Number.isFinite(value.reset_at)
        ? null
        : new Date(value.reset_at * 1000).toISOString(),
  };
}

function planLabel(plan: string | null | undefined): string | null {
  if (!plan) return null;
  const labels: Record<string, string> = {
    free: "Free",
    go: "Go",
    plus: "Plus",
    pro: "Pro",
    team: "Team",
    business: "Business",
    education: "Education",
    edu: "Education",
    enterprise: "Enterprise",
  };
  return labels[plan] ?? plan.charAt(0).toUpperCase() + plan.slice(1);
}

function normalizeUsage(raw: unknown, email: string | null): ProviderUsage {
  const parsed = codexUsageResponseSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      status: "error",
      message: "Codex usage response was malformed.",
      planLabel: null,
      accountEmail: email,
    };
  }
  const windows = [
    usageWindow(parsed.data.rate_limit?.primary_window, "Current session"),
    usageWindow(parsed.data.rate_limit?.secondary_window, "Weekly limit"),
  ].filter((window): window is ProviderUsageWindow => window !== null);
  return {
    status: "ok",
    accountEmail: email,
    planLabel: planLabel(parsed.data.plan_type),
    plan: parsed.data.plan_type
      ? { id: parsed.data.plan_type, multiplier: null }
      : null,
    windows,
  };
}

export async function getCodexProviderUsage(
  env: NodeJS.ProcessEnv,
): Promise<ProviderUsageResult> {
  if ((await resolveExecutablePath("codex", env)) === null) {
    return { supported: true, usage: { status: "not_installed" } };
  }
  let credentials: CodexAuthCredentials | null;
  try {
    credentials = await readCredentials(env);
  } catch (error) {
    return {
      supported: true,
      usage: {
        status: "error",
        message: error instanceof Error ? error.message : String(error),
        planLabel: null,
        accountEmail: null,
      },
    };
  }
  if (credentials === null) {
    return { supported: true, usage: { status: "unauthenticated" } };
  }
  if (credentials.type === "apiKey") {
    return {
      supported: true,
      usage: {
        status: "error",
        message:
          "Codex is authenticated with an API key, which has no subscription usage limits.",
        planLabel: null,
        accountEmail: null,
      },
    };
  }
  if (credentials.expired) {
    return { supported: true, usage: { status: "expired" } };
  }
  try {
    const headers = new Headers({
      Authorization: `Bearer ${credentials.accessToken}`,
      "chatgpt-account-id": credentials.accountId,
      originator: "bb",
      "User-Agent": "bb-provider-codex",
      Accept: "application/json",
    });
    if (credentials.isFedrampAccount) headers.set("X-OpenAI-Fedramp", "true");
    const response = await fetchCodexUsage(headers);
    if (response.status === 401) {
      return { supported: true, usage: { status: "expired" } };
    }
    if (!response.ok) {
      return {
        supported: true,
        usage: {
          status: "error",
          message: `Codex usage request failed (HTTP ${response.status}).`,
          planLabel: null,
          accountEmail: credentials.accountEmail,
        },
      };
    }
    return {
      supported: true,
      usage: {
        ...normalizeUsage(await response.json(), credentials.accountEmail),
        accountKey: credentials.accountId
          ? `openai:chatgpt:${credentials.accountId}`
          : null,
      },
    };
  } catch (error) {
    return {
      supported: true,
      usage: {
        status: "error",
        message: error instanceof Error ? error.message : String(error),
        planLabel: null,
        accountEmail: credentials.accountEmail,
      },
    };
  }
}

export const __testing = {
  buildProviderInstallationRun: buildCodexProviderInstallationRun,
  minimumSupportedVersionForRequirement,
  normalizeUsage,
};
