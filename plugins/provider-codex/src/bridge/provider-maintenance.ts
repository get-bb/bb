import {
  type ProviderHealthResult,
  type ProviderInstallationRunResult,
  type ProviderInstallationStatus,
  type ProviderUsage,
  type ProviderUsageResult,
  type ProviderUsageWindow,
  experimental_clampPercent as clampPercent,
  experimental_commandOutput as commandOutput,
  experimental_compareVersions as compareVersions,
  experimental_formatCommand as formatCommand,
  experimental_installationVerification as installationVerification,
  experimental_npmGlobalInstallCommand as npmGlobalInstallCommand,
  experimental_npmGlobalInstallSource as npmGlobalInstallSource,
  experimental_npmLatestVersion as npmLatestVersion,
  experimental_probeNpmGlobalPackage as probeNpmGlobalPackage,
  experimental_readCliVersion as readCliVersion,
  experimental_resolveExecutablePath as resolveExecutablePath,
  experimental_versionFrom as versionFrom,
} from "@get-bb/plugin-sdk/provider-bridge";
import { z } from "zod";
import {
  codexRateLimitReadResponseSchema,
  type CodexRateLimitSnapshotUpdate,
} from "../schemas.js";
import type { CodexAppServerConnection } from "./app-server-connection.js";

const CODEX_MINIMUM_SUPPORTED_VERSION = "0.136.0";
const CODEX_REWIND_MINIMUM_SUPPORTED_VERSION = "0.143.0";
const ACCOUNT_READ_TIMEOUT_MS = 5_000;
const USAGE_READ_TIMEOUT_MS = 15_000;
const CODEX_NPM_PACKAGE = "@openai/codex";

type WithAppServer = <T>(
  read: (connection: CodexAppServerConnection) => Promise<T>,
) => Promise<T>;

const codexAccountReadSchema = z.object({
  account: z
    .object({
      type: z.string(),
      email: z.string().nullish(),
      planType: z.string().nullish(),
    })
    .nullable(),
  requiresOpenaiAuth: z.boolean(),
});

function readAccount(connection: CodexAppServerConnection) {
  return connection.request({
    method: "account/read",
    params: { refreshToken: false },
    resultSchema: codexAccountReadSchema,
    timeoutMs: ACCOUNT_READ_TIMEOUT_MS,
  });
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

  return {
    executableName: "codex",
    executablePath: resolvedExecutable,
    installed,
    installSource: npmGlobalInstallSource({
      installed,
      executablePath: resolvedExecutable,
      npmBin: npmGlobal.npmBin,
    }),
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
  return buildCodexProviderInstallationRun(status, action);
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
  withAppServer: WithAppServer,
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
    const { account, requiresOpenaiAuth } = await withAppServer(readAccount);
    if (account === null && requiresOpenaiAuth) {
      return healthResult("unauthenticated", { installedVersion: version });
    }
    return healthResult("ready", {
      accountEmail: account?.email,
      setupGuidePlanLabel: planLabel(account?.planType),
      installedVersion: version,
    });
  } catch (error) {
    return healthResult("unknown", {
      installedVersion: version,
      statusMessage: error instanceof Error ? error.message : String(error),
    });
  }
}

function usageWindow(
  value: CodexRateLimitSnapshotUpdate["primary"],
  fallbackLabel: string,
): ProviderUsageWindow | null {
  if (!value) return null;
  return {
    kind:
      value.windowDurationMins === 300
        ? "five-hour"
        : value.windowDurationMins === 1_440
          ? "daily"
          : value.windowDurationMins === 10_080
            ? "weekly"
            : "custom",
    label: value.windowDurationMins === 10_080 ? "Weekly limit" : fallbackLabel,
    usedPercent: clampPercent(value.usedPercent),
    resetsAt:
      value.resetsAt === null
        ? null
        : new Date(value.resetsAt * 1000).toISOString(),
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

function subscriptionUsage(
  limits: CodexRateLimitSnapshotUpdate,
  account: z.infer<typeof codexAccountReadSchema>["account"],
): ProviderUsage {
  const planType = limits.planType ?? account?.planType;
  const windows = [
    usageWindow(limits.primary, "Current session"),
    usageWindow(limits.secondary, "Weekly limit"),
  ].filter((window): window is ProviderUsageWindow => window !== null);
  return {
    status: "ok",
    accountEmail: account?.email ?? null,
    planLabel: planLabel(planType),
    plan: planType ? { id: planType, multiplier: null } : null,
    accountKey: null,
    windows,
  };
}

export async function getCodexProviderUsage(
  env: NodeJS.ProcessEnv,
  withAppServer: WithAppServer,
): Promise<ProviderUsageResult> {
  if ((await resolveExecutablePath("codex", env)) === null) {
    return { supported: true, usage: { status: "not_installed" } };
  }
  let accountEmail: string | null = null;
  try {
    const usage = await withAppServer(
      async (connection): Promise<ProviderUsage> => {
        const { account, requiresOpenaiAuth } = await readAccount(connection);
        accountEmail = account?.email ?? null;
        if (account === null && requiresOpenaiAuth) {
          return { status: "unauthenticated" };
        }
        if (account?.type === "apiKey") {
          return {
            status: "error",
            message:
              "Codex is authenticated with an API key, which has no subscription usage limits.",
            planLabel: null,
            accountEmail,
          };
        }
        const { rateLimits, rateLimitsByLimitId } = await connection.request({
          method: "account/rateLimits/read",
          params: { excludeResetCreditDetails: true },
          resultSchema: codexRateLimitReadResponseSchema,
          timeoutMs: USAGE_READ_TIMEOUT_MS,
        });
        return subscriptionUsage(
          rateLimitsByLimitId?.codex ?? rateLimits,
          account,
        );
      },
    );
    return { supported: true, usage };
  } catch (error) {
    return {
      supported: true,
      usage: {
        status: "error",
        message: error instanceof Error ? error.message : String(error),
        planLabel: null,
        accountEmail,
      },
    };
  }
}

export const __testing = {
  buildProviderInstallationRun: buildCodexProviderInstallationRun,
  minimumSupportedVersionForRequirement,
};
