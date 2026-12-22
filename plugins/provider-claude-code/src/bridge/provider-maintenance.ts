import type { AccountInfo } from "@anthropic-ai/claude-agent-sdk";
import fs from "node:fs/promises";
import os from "node:os";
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
  experimental_downloadedInstallerCommand as downloadedInstallerCommand,
  experimental_formatCommand as formatCommand,
  experimental_installationVerification as installationVerification,
  experimental_npmCommand as npmCommand,
  experimental_npmGlobalInstallSource as npmGlobalInstallSource,
  experimental_probeNpmGlobalPackage as probeNpmGlobalPackage,
  experimental_readCliVersion as readCliVersion,
  experimental_resolveExecutablePath as resolveExecutablePath,
  experimental_resolveStandaloneExecutable as resolveStandaloneExecutable,
  experimental_standaloneUpdateCommand as standaloneUpdateCommand,
  experimental_standaloneUpdateDisplayCommand as standaloneUpdateDisplayCommand,
  experimental_versionFrom as versionFrom,
} from "@get-bb/plugin-sdk/provider-bridge";
import { z } from "zod";
import { miseInstallCommand, resolveMiseInstall } from "./mise-install.js";
import {
  probeClaudeInitialization,
  probeClaudeUsage,
} from "./initialization-probe.js";

const CLAUDE_NPM_PACKAGE = "@anthropic-ai/claude-code";
const CLAUDE_INSTALL_SCRIPT_URL = "https://claude.ai/install.sh";
const CLAUDE_POWERSHELL_INSTALL_SCRIPT_URL = "https://claude.ai/install.ps1";
const CLAUDE_NATIVE_RELEASES_URL =
  "https://downloads.claude.ai/claude-code-releases";
const CLAUDE_NATIVE_RELEASES_TIMEOUT_MS = 5_000;

const claudeAccountFileSchema = z.object({
  oauthAccount: z
    .object({
      accountUuid: z.string().uuid().nullish(),
      organizationType: z.string().nullish(),
      emailAddress: z.string().nullish(),
    })
    .nullish(),
});

async function claudeExecutable(env: NodeJS.ProcessEnv): Promise<string> {
  const explicit = env.BB_CLAUDE_CODE_EXECUTABLE?.trim();
  if (explicit) return explicit;
  return (await resolveExecutablePath("claude", env)) ?? "claude";
}

function claudeInstallerCommand() {
  return downloadedInstallerCommand(CLAUDE_INSTALL_SCRIPT_URL, {
    powershellUrl: CLAUDE_POWERSHELL_INSTALL_SCRIPT_URL,
  });
}

function claudeDistTags(value: string | null): {
  latest: string;
  stable: string | null;
} | null {
  if (value === null) return null;
  try {
    const distTagsSchema = z.object({
      latest: z.string().min(1),
      stable: z.string().min(1).optional(),
    });
    const parsed = z
      .union([
        distTagsSchema,
        z.tuple([distTagsSchema]).transform(([tags]) => tags),
      ])
      .safeParse(JSON.parse(value));
    if (!parsed.success) return null;
    const latest = versionFrom(parsed.data.latest);
    if (latest === null) return null;
    return {
      latest,
      stable:
        parsed.data.stable === undefined
          ? latest
          : versionFrom(parsed.data.stable),
    };
  } catch {
    return null;
  }
}

function isDefaultNativeClaudePath(executablePath: string | null): boolean {
  if (executablePath === null) return false;
  const normalized = executablePath.replace(/\\/gu, "/");
  return (
    normalized.endsWith("/.local/bin/claude") ||
    (process.platform === "win32" &&
      normalized.endsWith("/.local/bin/claude.exe"))
  );
}

type ClaudeUpdateChannel = "latest" | "stable";

const claudeUpdateChannelSettingsSchema = z.object({
  autoUpdatesChannel: z.enum(["latest", "stable"]).optional().catch(undefined),
});

function managedClaudeSettingsDirectory(): string {
  switch (process.platform) {
    case "darwin":
      return "/Library/Application Support/ClaudeCode";
    case "win32":
      return path.join(
        process.env.ProgramFiles || "C:\\Program Files",
        "ClaudeCode",
      );
    default:
      return "/etc/claude-code";
  }
}

async function claudeUpdateChannelSettingsPaths(
  env: NodeJS.ProcessEnv,
): Promise<string[]> {
  const managedDirectory = managedClaudeSettingsDirectory();
  const dropInDirectory = path.join(managedDirectory, "managed-settings.d");
  const dropIns = await fs.readdir(dropInDirectory).catch(() => []);
  return [
    path.join(
      env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"),
      "settings.json",
    ),
    path.join(managedDirectory, "managed-settings.json"),
    ...dropIns
      .filter((name) => name.endsWith(".json") && !name.startsWith("."))
      .sort()
      .map((name) => path.join(dropInDirectory, name)),
  ];
}

async function readClaudeUpdateChannel(
  settingsPaths: readonly string[],
): Promise<ClaudeUpdateChannel> {
  const channels = await Promise.all(
    settingsPaths.map(async (settingsPath) => {
      try {
        const parsed = claudeUpdateChannelSettingsSchema.safeParse(
          JSON.parse(await fs.readFile(settingsPath, "utf8")),
        );
        return parsed.success ? parsed.data.autoUpdatesChannel : undefined;
      } catch {
        return undefined;
      }
    }),
  );
  return channels.filter((channel) => channel !== undefined).at(-1) ?? "latest";
}

async function nativeClaudeReleaseVersion(
  channel: ClaudeUpdateChannel,
): Promise<string | null> {
  try {
    const response = await fetch(`${CLAUDE_NATIVE_RELEASES_URL}/${channel}`, {
      signal: AbortSignal.timeout(CLAUDE_NATIVE_RELEASES_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    return versionFrom((await response.text()).trim());
  } catch {
    return null;
  }
}

async function claudeReleasePlatform(): Promise<string> {
  const platform = `${process.platform}-${process.arch}`;
  if (process.platform !== "linux") return platform;
  const muslArch = process.arch === "arm64" ? "aarch64" : "x86_64";
  const musl = await fs
    .access(`/lib/libc.musl-${muslArch}.so.1`)
    .then(() => true)
    .catch(() => false);
  return musl ? `${platform}-musl` : platform;
}

const claudeReleaseManifestSchema = z.object({
  platforms: z.record(
    z.string(),
    z.object({ checksum: z.string().regex(/^[0-9a-f]{64}$/u) }),
  ),
});

async function claudeReleaseChecksum(
  version: string,
  platform: string,
): Promise<string | null> {
  try {
    const response = await fetch(
      `${CLAUDE_NATIVE_RELEASES_URL}/${version}/manifest.json`,
      { signal: AbortSignal.timeout(CLAUDE_NATIVE_RELEASES_TIMEOUT_MS) },
    );
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const manifest = claudeReleaseManifestSchema.parse(await response.json());
    return manifest.platforms[platform]?.checksum ?? null;
  } catch {
    return null;
  }
}

async function claudeStandaloneSource(executable: string, version: string) {
  const platform = await claudeReleasePlatform();
  return {
    platform,
    source: {
      url: `${CLAUDE_NATIVE_RELEASES_URL}/${version}/${platform}/claude`,
      version,
      layout: { kind: "binary" as const, executable },
    },
  };
}

async function npmClaudeChannelVersion(
  channel: ClaudeUpdateChannel,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const tags = claudeDistTags(
    await commandOutput(
      npmCommand(),
      ["view", CLAUDE_NPM_PACKAGE, "dist-tags", "--json"],
      env,
    ),
  );
  return tags === null ? null : tags[channel];
}

export async function getClaudeProviderInstallationStatus(
  env: NodeJS.ProcessEnv,
  checkUpdates: boolean,
): Promise<ProviderInstallationStatus> {
  const command = await claudeExecutable(env);
  const [resolvedExecutable, versionOutput, npmGlobal, channel] =
    await Promise.all([
      resolveExecutablePath(command, env),
      commandOutput(command, ["--version"], env),
      checkUpdates
        ? probeNpmGlobalPackage(CLAUDE_NPM_PACKAGE, env)
        : { npmBin: null, npmGlobalPackageVersion: null },
      checkUpdates
        ? claudeUpdateChannelSettingsPaths(env).then(readClaudeUpdateChannel)
        : null,
    ]);
  const installed = resolvedExecutable !== null || versionOutput !== null;
  const currentVersion = versionFrom(versionOutput);
  const installSource = npmGlobalInstallSource({
    installed,
    executablePath: resolvedExecutable,
    npmBin: npmGlobal.npmBin,
  });
  const nativeInstall =
    installSource === "external" &&
    isDefaultNativeClaudePath(resolvedExecutable);
  const standaloneExecutable =
    checkUpdates && installSource === "external" && !nativeInstall
      ? await resolveStandaloneExecutable(resolvedExecutable, "claude")
      : null;
  const latestVersion =
    channel === null || !installed
      ? null
      : nativeInstall || standaloneExecutable !== null
        ? await nativeClaudeReleaseVersion(channel)
        : await npmClaudeChannelVersion(channel, env);
  const needsUpdate =
    currentVersion !== null &&
    latestVersion !== null &&
    compareVersions(latestVersion, currentVersion) > 0;
  const miseInstall =
    needsUpdate && installSource === "external" && !nativeInstall
      ? await resolveMiseInstall({
          executablePath: resolvedExecutable,
          name: "claude",
          currentVersion,
          targetVersion: latestVersion,
          env,
        })
      : null;
  const updateCommand = !needsUpdate
    ? null
    : installSource === "npmGlobal" || nativeInstall
      ? formatCommand(command, ["update"])
      : miseInstall !== null
        ? miseInstallCommand(miseInstall).displayCommand
        : standaloneExecutable !== null
          ? standaloneUpdateDisplayCommand(
              (
                await claudeStandaloneSource(
                  standaloneExecutable,
                  latestVersion,
                )
              ).source,
            )
          : null;
  const actionKind = !installed
    ? "install"
    : updateCommand !== null
      ? "update"
      : null;
  const displayCommand =
    actionKind === "install"
      ? claudeInstallerCommand().displayCommand
      : updateCommand;
  return {
    executableName: command,
    executablePath: resolvedExecutable,
    installed,
    installSource,
    currentVersion,
    latestVersion,
    minimumSupportedVersion: null,
    npmPackageName: CLAUDE_NPM_PACKAGE,
    npmGlobalPackageVersion: npmGlobal.npmGlobalPackageVersion,
    installAction:
      actionKind === null || displayCommand === null
        ? null
        : {
            kind: actionKind,
            label: actionKind === "install" ? "Install" : "Update",
            command: displayCommand,
          },
    needsUpdate,
    versionUnsupported: false,
  };
}

export async function getClaudeProviderInstallationRun(
  env: NodeJS.ProcessEnv,
  action: "install" | "update",
): Promise<ProviderInstallationRunResult> {
  const status = await getClaudeProviderInstallationStatus(env, true);
  if (action === "update" && status.installAction?.kind === "update") {
    const update = await claudeExternalUpdateCommand(env, status);
    if (update !== null) {
      return update.kind === "unavailable"
        ? { available: false, message: update.message }
        : {
            available: true,
            command: update.command,
            verification: installationVerification(status, action),
          };
    }
  }
  return buildClaudeProviderInstallationRun(status, action);
}

async function claudeExternalUpdateCommand(
  env: NodeJS.ProcessEnv,
  status: ProviderInstallationStatus,
): Promise<
  | { kind: "command"; command: ProviderInstallationCommand }
  | { kind: "unavailable"; message: string }
  | null
> {
  const { currentVersion, executablePath, latestVersion } = status;
  if (
    status.installSource !== "external" ||
    isDefaultNativeClaudePath(executablePath) ||
    currentVersion === null ||
    latestVersion === null
  ) {
    return null;
  }
  const miseInstall = await resolveMiseInstall({
    executablePath,
    name: "claude",
    currentVersion,
    targetVersion: latestVersion,
    env,
  });
  if (miseInstall !== null) {
    return { kind: "command", command: miseInstallCommand(miseInstall) };
  }
  const executable = await resolveStandaloneExecutable(
    executablePath,
    "claude",
  );
  if (executable === null) return null;
  const { platform, source } = await claudeStandaloneSource(
    executable,
    latestVersion,
  );
  const sha256 = await claudeReleaseChecksum(latestVersion, platform);
  return sha256 === null
    ? {
        kind: "unavailable",
        message: `Could not read the published checksum for Claude Code ${latestVersion} (${platform}). Check this machine's network and try again.`,
      }
    : {
        kind: "command",
        command: standaloneUpdateCommand({ ...source, sha256 }),
      };
}

function buildClaudeProviderInstallationRun(
  status: ProviderInstallationStatus,
  action: "install" | "update",
): ProviderInstallationRunResult {
  const command = status.executableName;
  if (status.installAction?.kind !== action) {
    return {
      available: false,
      message: `Claude Code ${action} is no longer available on this host.`,
    };
  }
  const execution =
    action === "install"
      ? claudeInstallerCommand()
      : {
          command,
          args: ["update"],
          displayCommand: formatCommand(command, ["update"]),
        };
  return {
    available: true,
    command: execution,
    verification: installationVerification(status, action),
  };
}

function probeArgs(env: NodeJS.ProcessEnv) {
  return { env, cwd: process.cwd() };
}

async function readAccountProfile(env: NodeJS.ProcessEnv) {
  try {
    const parsed = claudeAccountFileSchema.safeParse(
      JSON.parse(
        await fs.readFile(
          path.join(env.CLAUDE_CONFIG_DIR || os.homedir(), ".claude.json"),
          "utf8",
        ),
      ),
    );
    return parsed.success ? (parsed.data.oauthAccount ?? null) : null;
  } catch {
    return null;
  }
}

function profileAccount(
  account: AccountInfo,
  profile: Awaited<ReturnType<typeof readAccountProfile>>,
): AccountInfo {
  if (
    (account.apiProvider ?? "firstParty") !== "firstParty" ||
    !/^(?:claude\s+)?(?:pro|max)$/iu.test(account.subscriptionType ?? "") ||
    (profile?.emailAddress &&
      profile.emailAddress.toLowerCase() !== account.email?.toLowerCase())
  )
    return account;
  switch (profile?.organizationType) {
    case "claude_pro":
      return { ...account, subscriptionType: "Pro" };
    case "claude_max":
      return { ...account, subscriptionType: "Max" };
    default:
      return account;
  }
}

function isSignedIn(account: AccountInfo): boolean {
  return (
    (account.apiProvider ?? "firstParty") !== "firstParty" ||
    account.tokenSource !== "none" ||
    (account.apiKeySource !== undefined && account.apiKeySource !== "none")
  );
}

function claudePlan(
  account: AccountInfo,
): { id: string; label: string } | null {
  const name = account.subscriptionType?.replace(/^claude\s+/iu, "").trim();
  return name
    ? {
        id: name.toLowerCase(),
        label: name.charAt(0).toUpperCase() + name.slice(1),
      }
    : null;
}

function accountFields(account: AccountInfo) {
  return {
    accountEmail: account.email ?? null,
    planLabel: claudePlan(account)?.label ?? null,
  };
}

function healthResult(
  status: "ready" | "not_installed" | "unauthenticated" | "expired" | "unknown",
  args: {
    accountEmail?: string | null;
    planLabel?: string | null;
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
      planLabel: args.planLabel ?? null,
      installedVersion: args.installedVersion ?? null,
      minimumSupportedVersion: null,
      canInstall: true,
      canUpdate: status !== "not_installed",
      loginCommand: "claude auth login",
    },
  };
}

export async function getClaudeProviderHealth(
  env: NodeJS.ProcessEnv,
): Promise<ProviderHealthResult> {
  const command = await claudeExecutable(env);
  if ((await resolveExecutablePath(command, env)) === null) {
    return healthResult("not_installed");
  }
  const version = await readCliVersion(command, env);
  try {
    const { account } = await probeClaudeInitialization(probeArgs(env));
    return isSignedIn(account)
      ? healthResult("ready", {
          ...accountFields(
            profileAccount(account, await readAccountProfile(process.env)),
          ),
          installedVersion: version,
        })
      : healthResult("unauthenticated", { installedVersion: version });
  } catch (error) {
    return healthResult("unknown", {
      installedVersion: version,
      statusMessage: error instanceof Error ? error.message : String(error),
    });
  }
}

const claudeUsageWindowSchema = z.object({
  utilization: z.number().nullish(),
  resets_at: z.string().nullish(),
});

const claudeScopedUsageLimitSchema = z
  .object({
    kind: z.string(),
    scope: z
      .object({
        model: z
          .object({ display_name: z.string().trim().min(1).nullish() })
          .nullish(),
        surface: z.null().optional(),
      })
      .nullish(),
    percent: z.number().nullish(),
    resets_at: z.string().nullish(),
  })
  .passthrough();

const claudeUsageResponseSchema = z
  .object({
    five_hour: claudeUsageWindowSchema.nullish(),
    seven_day: claudeUsageWindowSchema.nullish(),
    limits: z
      .array(claudeScopedUsageLimitSchema.nullable().catch(null))
      .nullish()
      .catch([]),
    model_scoped: z
      .array(
        claudeUsageWindowSchema
          .extend({ display_name: z.string().trim().min(1) })
          .nullable()
          .catch(null),
      )
      .nullish()
      .catch([]),
  })
  .passthrough();

function resetIso(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function usageWindow(
  value: z.infer<typeof claudeUsageWindowSchema> | null | undefined,
  label: string,
  kind: "five-hour" | "weekly",
): ProviderUsageWindow | null {
  if (!value || value.utilization == null) return null;
  return {
    label,
    kind,
    usedPercent: clampPercent(value.utilization),
    resetsAt: resetIso(value.resets_at),
  };
}

function scopedWindows(
  limits:
    | (z.infer<typeof claudeScopedUsageLimitSchema> | null)[]
    | null
    | undefined,
): ProviderUsageWindow[] {
  const windows: ProviderUsageWindow[] = [];
  const seen = new Set<string>();
  for (const limit of limits ?? []) {
    const label = limit?.scope?.model?.display_name;
    if (
      limit == null ||
      limit.kind !== "weekly_scoped" ||
      label == null ||
      limit.percent == null ||
      seen.has(label.toLowerCase())
    ) {
      continue;
    }
    seen.add(label.toLowerCase());
    windows.push({
      kind: "weekly",
      model: label.toLowerCase(),
      label,
      usedPercent: clampPercent(limit.percent),
      resetsAt: resetIso(limit.resets_at),
    });
  }
  return windows;
}

function normalizeUsage(raw: unknown, account: AccountInfo): ProviderUsage {
  const parsed = claudeUsageResponseSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      status: "error",
      message: "Claude usage response was malformed.",
      ...accountFields(account),
    };
  }
  const modelWindows = scopedWindows(parsed.data.limits);
  if (modelWindows.length === 0) {
    modelWindows.push(
      ...scopedWindows(
        parsed.data.model_scoped?.map((window) =>
          window === null
            ? null
            : {
                kind: "weekly_scoped",
                scope: { model: { display_name: window.display_name } },
                percent: window.utilization,
                resets_at: window.resets_at,
              },
        ),
      ),
    );
  }
  const windows = [
    usageWindow(parsed.data.five_hour, "Current session", "five-hour"),
    usageWindow(parsed.data.seven_day, "Weekly limit", "weekly"),
    ...modelWindows,
  ].filter((window): window is ProviderUsageWindow => window !== null);
  const plan = claudePlan(account);
  return {
    status: "ok",
    accountEmail: account.email ?? null,
    planLabel: plan?.label ?? null,
    plan: plan ? { id: plan.id, multiplier: null } : null,
    windows,
  };
}

export async function getClaudeProviderUsage(
  env: NodeJS.ProcessEnv,
): Promise<ProviderUsageResult> {
  const command = await claudeExecutable(env);
  if ((await resolveExecutablePath(command, env)) === null) {
    return { supported: true, usage: { status: "not_installed" } };
  }
  const args = probeArgs(env);
  let probe: Awaited<ReturnType<typeof probeClaudeUsage>>;
  try {
    probe = await probeClaudeUsage(args);
  } catch (error) {
    return {
      supported: true,
      usage: {
        status: "error",
        message: error instanceof Error ? error.message : String(error),
        accountEmail: null,
        planLabel: null,
      },
    };
  }
  const { usage } = probe;
  if (!isSignedIn(probe.account)) {
    return { supported: true, usage: { status: "unauthenticated" } };
  }
  if (!usage.rate_limits_available) {
    return {
      supported: true,
      usage: {
        status: "error",
        message:
          "Claude Code is signed in with an API key, a cloud provider or a `claude setup-token` token, which cannot read plan usage.",
        ...accountFields(probe.account),
      },
    };
  }
  const profile = await readAccountProfile(args.env);
  const account = profileAccount(probe.account, profile);
  if (usage.rate_limits === null) {
    return {
      supported: true,
      usage: {
        status: "error",
        message: "Claude Code could not read this account's plan usage.",
        ...accountFields(account),
      },
    };
  }
  const accountUuid = profile?.accountUuid;
  return {
    supported: true,
    usage: {
      ...normalizeUsage(usage.rate_limits, account),
      accountKey: accountUuid ? `anthropic:account:${accountUuid}` : null,
    },
  };
}

export const __testing = {
  readClaudeUpdateChannel,
  buildProviderInstallationRun: buildClaudeProviderInstallationRun,
  normalizeUsage,
};
