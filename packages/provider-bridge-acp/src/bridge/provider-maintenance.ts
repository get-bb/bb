import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execPortableFile } from "@bb/process-utils";
import type {
  ProviderHealthResult,
  ProviderInstallationCommand,
  ProviderInstallationRunResult,
  ProviderInstallationStatus,
  ProviderUsage,
  ProviderUsageResult,
  ProviderUsageWindow,
} from "@bb/provider-bridge-protocol";
import {
  clampPercent,
  downloadedInstallerCommand,
  readCliVersion,
  resolveExecutablePath,
} from "@bb/provider-bridge-protocol/bridge-kit";
import { z } from "zod";
import { readOpenCodeGoUsage } from "./opencode-usage.js";
import { withAntigravityLogin } from "./antigravity-login.js";
import { readAntigravityUsage } from "./antigravity-usage.js";

const GROK_CLI_TIMEOUT_MS = 15_000;
const GROK_ARGUMENT_ERROR_EXIT_CODE = 2;
const GROK_INSTALL_SCRIPT_URL = "https://x.ai/cli/install.sh";
const GROK_INSTALL_POWERSHELL_URL = "https://x.ai/cli/install.ps1";

export interface AcpMaintenanceContext {
  command: string;
  env: NodeJS.ProcessEnv;
}

export interface AcpMaintenanceDialect {
  loginCommand: string;
  installer(): ProviderInstallationCommand;
  checkForUpdate?(
    context: AcpMaintenanceContext,
  ): Promise<{ latestVersion: string; updateAvailable: boolean } | null>;
  updater?(executable: string): ProviderInstallationCommand;
  readAccount(
    context: AcpMaintenanceContext,
  ): Promise<{ email: string | null } | null>;
  readUsage(context: AcpMaintenanceContext): Promise<ProviderUsageResult>;
}

function healthResult(args: {
  maintenance: AcpMaintenanceDialect | undefined;
  status: "ready" | "not_installed" | "unauthenticated" | "unknown";
  accountEmail?: string | null;
  installedVersion?: string | null;
  statusMessage?: string | null;
}): ProviderHealthResult {
  const maintained = args.maintenance !== undefined;
  return {
    supported: true,
    health: {
      status: args.status,
      statusMessage: args.statusMessage ?? null,
      accountEmail: args.accountEmail ?? null,
      planLabel: null,
      installedVersion: args.installedVersion ?? null,
      minimumSupportedVersion: null,
      canInstall: maintained,
      canUpdate: maintained && args.status !== "not_installed",
      loginCommand: args.maintenance?.loginCommand ?? null,
    },
  };
}

export async function getAcpProviderHealth(args: {
  maintenance: AcpMaintenanceDialect | undefined;
  command: string | null;
  env: NodeJS.ProcessEnv;
}): Promise<ProviderHealthResult> {
  const maintenance = args.maintenance;
  if (args.command === null) {
    return healthResult({
      maintenance,
      status: "unknown",
      statusMessage: "The ACP provider has no launch command.",
    });
  }
  if ((await resolveExecutablePath(args.command, args.env)) === null) {
    return healthResult({ maintenance, status: "not_installed" });
  }
  const version = await readCliVersion(args.command, args.env);
  if (maintenance === undefined) {
    return healthResult({
      maintenance,
      status: "ready",
      installedVersion: version,
    });
  }
  try {
    const account = await maintenance.readAccount({
      command: args.command,
      env: args.env,
    });
    return healthResult({
      maintenance,
      status: account === null ? "unauthenticated" : "ready",
      accountEmail: account?.email ?? null,
      installedVersion: version,
    });
  } catch (error) {
    return healthResult({
      maintenance,
      status: "unknown",
      installedVersion: version,
      statusMessage: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function getAcpProviderInstallationStatus(args: {
  maintenance: AcpMaintenanceDialect | undefined;
  command: string | null;
  env: NodeJS.ProcessEnv;
}): Promise<ProviderInstallationStatus> {
  const executableName = args.command ?? "";
  const resolvedExecutable =
    args.command === null
      ? null
      : await resolveExecutablePath(args.command, args.env);
  const installed = resolvedExecutable !== null;
  const currentVersion =
    installed && args.command !== null
      ? await readCliVersion(args.command, args.env)
      : null;
  const maintenance = args.maintenance;
  const update =
    maintenance?.checkForUpdate !== undefined &&
    maintenance.updater !== undefined &&
    installed &&
    args.command !== null
      ? await maintenance
          .checkForUpdate({ command: args.command, env: args.env })
          .catch(() => null)
      : null;
  const needsUpdate = update?.updateAvailable === true;
  const installAction =
    maintenance === undefined
      ? null
      : !installed
        ? {
            kind: "install" as const,
            label: "Install" as const,
            command: maintenance.installer().displayCommand,
          }
        : needsUpdate &&
            maintenance.updater !== undefined &&
            resolvedExecutable !== null
          ? {
              kind: "update" as const,
              label: "Update" as const,
              command: maintenance.updater(resolvedExecutable).displayCommand,
            }
          : null;
  return {
    executableName,
    executablePath: resolvedExecutable,
    installed,
    installSource: installed ? "external" : "notInstalled",
    currentVersion,
    latestVersion: update?.latestVersion ?? null,
    minimumSupportedVersion: null,
    npmPackageName: null,
    npmGlobalPackageVersion: null,
    installAction,
    needsUpdate,
    versionUnsupported: false,
  };
}

export async function getAcpProviderInstallationRun(args: {
  maintenance: AcpMaintenanceDialect | undefined;
  command: string | null;
  env: NodeJS.ProcessEnv;
  action: "install" | "update";
}): Promise<ProviderInstallationRunResult> {
  const status = await getAcpProviderInstallationStatus(args);
  return buildAcpProviderInstallationRun(status, args);
}

function buildAcpProviderInstallationRun(
  status: ProviderInstallationStatus,
  args: {
    maintenance: AcpMaintenanceDialect | undefined;
    command: string | null;
    action: "install" | "update";
  },
): ProviderInstallationRunResult {
  const maintenance = args.maintenance;
  const unavailable = {
    available: false as const,
    message: `${args.command ?? "This ACP agent"} ${args.action} is not available on this host.`,
  };
  if (status.installAction?.kind !== args.action || maintenance === undefined) {
    return unavailable;
  }
  if (args.action === "install") {
    return {
      available: true,
      command: maintenance.installer(),
      verification: { kind: "installed" },
    };
  }
  if (
    maintenance.updater === undefined ||
    status.executablePath === null ||
    status.currentVersion === null
  ) {
    return unavailable;
  }
  return {
    available: true,
    command: maintenance.updater(status.executablePath),
    verification: {
      kind: "version_changed",
      previousVersion: status.currentVersion,
    },
  };
}

export async function getAcpProviderUsage(args: {
  maintenance: AcpMaintenanceDialect | undefined;
  command: string | null;
  dialectId: string;
  env: NodeJS.ProcessEnv;
}): Promise<ProviderUsageResult> {
  const maintenance = args.maintenance;
  const readUsage =
    args.dialectId === "opencode"
      ? () => readOpenCodeGoUsage(args.env)
      : args.dialectId === "antigravity"
        ? readAntigravityUsage
        : maintenance === undefined
          ? undefined
          : (context: AcpMaintenanceContext) => maintenance.readUsage(context);
  if (readUsage === undefined) return { supported: false };
  if (
    args.command === null ||
    (await resolveExecutablePath(args.command, args.env)) === null
  ) {
    return { supported: true, usage: { status: "not_installed" } };
  }
  return readUsage({
    command: args.command,
    env: await withAntigravityLogin({
      dialectId: args.dialectId,
      command: args.command,
      env: args.env,
    }),
  });
}

async function runGrokJson(
  context: AcpMaintenanceContext,
  args: readonly string[],
): Promise<{ json: unknown; output: string; exitCode: number | null }> {
  let stdout = "";
  let stderr = "";
  let exitCode: number | null = 0;
  try {
    ({ stdout, stderr } = await execPortableFile(context.command, [...args], {
      cwd: process.cwd(),
      env: context.env,
      maxBuffer: 1024 * 1024,
      timeout: GROK_CLI_TIMEOUT_MS,
    }));
  } catch (error) {
    const failed = z
      .object({
        code: z.unknown(),
        stdout: z.string().optional(),
        stderr: z.string().optional(),
      })
      .safeParse(error);
    if (!failed.success) throw error;
    stdout = failed.data.stdout ?? "";
    stderr = failed.data.stderr ?? "";
    exitCode = typeof failed.data.code === "number" ? failed.data.code : null;
    if (stdout.trim() === "" && stderr.trim() === "") throw error;
  }
  const output = `${stdout}\n${stderr}`.trim();
  try {
    return { json: JSON.parse(stdout), output, exitCode };
  } catch {
    return { json: undefined, output, exitCode };
  }
}

const grokWhoamiSchema = z
  .object({
    isAuthenticated: z.boolean(),
    userInfo: z
      .object({ email: z.string().email().nullish() })
      .passthrough()
      .nullish(),
  })
  .passthrough();

const grokAuthFileSchema = z.record(
  z.string(),
  z.object({ email: z.string().min(1).nullish() }).passthrough(),
);

async function readGrokCredentialStore(
  context: AcpMaintenanceContext,
): Promise<{ email: string | null } | null> {
  const grokHome =
    context.env.GROK_HOME ||
    path.join(context.env.HOME || os.homedir(), ".grok");
  const authPath = path.join(grokHome, "auth.json");
  let text: string;
  try {
    text = await readFile(authPath, "utf8");
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
    text = "{}";
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`${authPath} is not valid JSON.`);
  }
  const parsed = grokAuthFileSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(`${authPath} has an unexpected shape.`);
  }
  const [session] = Object.values(parsed.data);
  if (session !== undefined) return { email: session.email ?? null };
  return context.env.XAI_API_KEY ? { email: null } : null;
}

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function readGrokAccount(
  context: AcpMaintenanceContext,
): Promise<{ email: string | null } | null> {
  const { json, output, exitCode } = await runGrokJson(context, [
    "whoami",
    "--format",
    "json",
  ]);
  const parsed = grokWhoamiSchema.safeParse(json);
  if (parsed.success) {
    return parsed.data.isAuthenticated
      ? { email: parsed.data.userInfo?.email ?? null }
      : null;
  }
  if (exitCode === GROK_ARGUMENT_ERROR_EXIT_CODE)
    return readGrokCredentialStore(context);
  throw new Error(
    `grok whoami printed an unexpected answer${output ? `: ${output}` : "."}`,
  );
}

const grokUsageSchema = z
  .object({
    status: z.string(),
    plan: z.string().min(1).nullish(),
    period: z.string().min(1).nullish(),
    usedPercent: z.number().nonnegative().nullish(),
    resetsAt: z.string().min(1).nullish(),
    payAsYouGo: z
      .object({
        usedCents: z.number().int().nonnegative().nullish(),
        limitCents: z.number().int().nonnegative().nullish(),
      })
      .passthrough()
      .nullish(),
  })
  .passthrough();

const GROK_PERIOD_LABELS: Readonly<Record<string, string>> = {
  daily: "Daily usage",
  weekly: "Weekly usage",
  monthly: "Monthly usage",
};

function normalizeGrokUsage(
  raw: unknown,
  accountEmail: string | null,
): ProviderUsage | null {
  const usage = grokUsageSchema.safeParse(raw);
  if (!usage.success || usage.data.status !== "ok") {
    return null;
  }
  const resetsAt = usage.data.resetsAt ?? null;
  const windows: ProviderUsageWindow[] = [];
  if (usage.data.usedPercent != null) {
    windows.push({
      label: GROK_PERIOD_LABELS[usage.data.period ?? ""] ?? "Plan usage",
      usedPercent: clampPercent(usage.data.usedPercent),
      resetsAt,
    });
  }
  const payAsYouGo = usage.data.payAsYouGo;
  if (payAsYouGo?.limitCents != null && payAsYouGo.limitCents > 0) {
    const used = payAsYouGo.usedCents ?? 0;
    windows.push({
      label: "Pay as you go",
      usedPercent: clampPercent((used / payAsYouGo.limitCents) * 100),
      resetsAt,
      cost: { usedUsdCents: used, limitUsdCents: payAsYouGo.limitCents },
    });
  }
  return {
    status: "ok",
    accountEmail,
    planLabel: usage.data.plan ?? null,
    windows,
  };
}

async function readGrokUsage(
  context: AcpMaintenanceContext,
): Promise<ProviderUsageResult> {
  try {
    const account = await readGrokAccount(context);
    if (account === null) {
      return { supported: true, usage: { status: "unauthenticated" } };
    }
    const { json, output } = await runGrokJson(context, ["usage", "--json"]);
    const usage = normalizeGrokUsage(json, account.email);
    return {
      supported: true,
      usage: usage ?? {
        status: "error",
        message: output || "grok usage printed an unexpected answer.",
        planLabel: null,
        accountEmail: account.email,
      },
    };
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
}

const grokUpdateCheckSchema = z
  .object({
    latestVersion: z.string().min(1),
    updateAvailable: z.boolean(),
  })
  .passthrough();

async function checkGrokForUpdate(
  context: AcpMaintenanceContext,
): Promise<{ latestVersion: string; updateAvailable: boolean } | null> {
  const { json } = await runGrokJson(context, ["update", "--check", "--json"]);
  const parsed = grokUpdateCheckSchema.safeParse(json);
  return parsed.success
    ? {
        latestVersion: parsed.data.latestVersion,
        updateAvailable: parsed.data.updateAvailable,
      }
    : null;
}

export const GROK_ACP_MAINTENANCE: AcpMaintenanceDialect = {
  loginCommand: "grok login",
  installer: () =>
    downloadedInstallerCommand(GROK_INSTALL_SCRIPT_URL, {
      powershellUrl: GROK_INSTALL_POWERSHELL_URL,
    }),
  checkForUpdate: checkGrokForUpdate,
  updater: (executable) => ({
    command: executable,
    args: ["update"],
    displayCommand: "grok update",
  }),
  readAccount: readGrokAccount,
  readUsage: readGrokUsage,
};

export const __testing = {
  buildProviderInstallationRun: buildAcpProviderInstallationRun,
  normalizeGrokUsage,
};
