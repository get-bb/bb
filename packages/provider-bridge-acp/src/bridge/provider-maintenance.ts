import fs from "node:fs/promises";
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
  compareVersions,
  downloadedInstallerCommand,
  readCliVersion,
  resolveExecutablePath,
} from "@bb/provider-bridge-protocol/bridge-kit";
import { z } from "zod";
import { readOpenCodeGoUsage } from "./opencode-usage.js";

const GROK_CLI_TIMEOUT_MS = 15_000;
const GROK_API_TIMEOUT_MS = 10_000;
const GROK_CHAT_PROXY_URL = "https://cli-chat-proxy.grok.com/v1";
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
  return readUsage({ command: args.command, env: args.env });
}

async function runGrokJson(
  context: AcpMaintenanceContext,
  args: readonly string[],
): Promise<{ json: unknown; output: string }> {
  let stdout = "";
  let stderr = "";
  try {
    ({ stdout, stderr } = await execPortableFile(context.command, [...args], {
      cwd: process.cwd(),
      env: context.env,
      maxBuffer: 1024 * 1024,
      timeout: GROK_CLI_TIMEOUT_MS,
    }));
  } catch (error) {
    const failed = z
      .object({ stdout: z.string().optional(), stderr: z.string().optional() })
      .safeParse(error);
    if (!failed.success) throw error;
    stdout = failed.data.stdout ?? "";
    stderr = failed.data.stderr ?? "";
    if (stdout.trim() === "" && stderr.trim() === "") throw error;
  }
  const output = `${stdout}\n${stderr}`.trim();
  try {
    return { json: JSON.parse(stdout), output };
  } catch {
    return { json: undefined, output };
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

const grokAuthEntrySchema = z
  .object({
    key: z.string().trim().min(1).optional(),
    user_id: z.string().trim().min(1).optional(),
    email: z.string().optional(),
    expires_at: z.union([z.number(), z.string()]).nullish(),
  })
  .passthrough();

const grokAmountSchema = z
  .object({
    val: z.number(),
  })
  .passthrough();

const grokPeriodSchema = z
  .object({
    type: z.string().optional(),
    start: z.string().optional(),
    end: z.string().optional(),
  })
  .passthrough();

const grokBillingConfigSchema = z
  .object({
    creditUsagePercent: z.number().nonnegative().nullish(),
    currentPeriod: grokPeriodSchema.nullish(),
    billingPeriodEnd: z.string().nullish(),
    monthlyLimit: grokAmountSchema.nullish(),
    used: grokAmountSchema.nullish(),
    onDemandCap: grokAmountSchema.nullish(),
    onDemandUsed: grokAmountSchema.nullish(),
  })
  .passthrough();

const grokUserSchema = z
  .object({
    email: z.string().email().nullish().catch(null),
    subscriptionTier: z.string().trim().min(1).nullish().catch(null),
  })
  .passthrough();

interface GrokAuthCredentials {
  accessToken: string;
  userId: string | null;
  email: string | null;
  expiresAt: number | null;
}

type GrokAccountSource =
  | { kind: "unauthenticated" }
  | { kind: "cli"; email: string | null }
  | { kind: "authFile"; credentials: GrokAuthCredentials };

function resolveGrokHomeDir(env: NodeJS.ProcessEnv): string {
  const homeDir =
    (process.platform === "win32"
      ? env.USERPROFILE?.trim() || env.HOME?.trim()
      : env.HOME?.trim() || env.USERPROFILE?.trim()) || os.homedir();
  const configured = env.GROK_HOME?.trim();
  if (!configured) return path.join(homeDir, ".grok");
  if (configured === "~") return homeDir;
  if (configured.startsWith("~/") || configured.startsWith("~\\")) {
    return path.join(homeDir, configured.slice(2));
  }
  return path.resolve(homeDir, configured);
}

function grokValidEmail(value: string | null | undefined): string | null {
  if (value == null) return null;
  const parsed = z.string().email().safeParse(value.trim());
  return parsed.success ? parsed.data : null;
}

function parseGrokExpiresAt(
  value: number | string | null | undefined,
): number | null {
  if (value == null) return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric)) {
    return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

async function readGrokAuthCredentials(
  env: NodeJS.ProcessEnv,
): Promise<GrokAuthCredentials | null> {
  try {
    const raw = await fs.readFile(
      path.join(resolveGrokHomeDir(env), "auth.json"),
      "utf8",
    );
    const parsed = z.record(z.string(), z.unknown()).safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    const now = Date.now();
    const candidates = Object.values(parsed.data)
      .flatMap((value): GrokAuthCredentials[] => {
        const entry = grokAuthEntrySchema.safeParse(value);
        if (!entry.success || entry.data.key === undefined) return [];
        return [
          {
            accessToken: entry.data.key,
            userId: entry.data.user_id ?? null,
            email: grokValidEmail(entry.data.email),
            expiresAt: parseGrokExpiresAt(entry.data.expires_at),
          },
        ];
      })
      .sort((left, right) => {
        const leftExpired = left.expiresAt !== null && left.expiresAt <= now;
        const rightExpired = right.expiresAt !== null && right.expiresAt <= now;
        if (leftExpired !== rightExpired) return leftExpired ? 1 : -1;
        return (right.expiresAt ?? 0) - (left.expiresAt ?? 0);
      });
    return candidates[0] ?? null;
  } catch {
    return null;
  }
}

function isUnsupportedGrokWhoami(output: string): boolean {
  return /unexpected argument|unrecognized subcommand|unknown command|unknown option|unrecognized option|Usage:\s+grok\b/iu.test(
    output,
  );
}

async function readGrokAccountSource(
  context: AcpMaintenanceContext,
): Promise<GrokAccountSource> {
  const { json, output } = await runGrokJson(context, [
    "whoami",
    "--format",
    "json",
  ]);
  const parsed = grokWhoamiSchema.safeParse(json);
  if (parsed.success) {
    return parsed.data.isAuthenticated
      ? { kind: "cli", email: parsed.data.userInfo?.email ?? null }
      : { kind: "unauthenticated" };
  }
  const credentials = await readGrokAuthCredentials(context.env);
  if (credentials !== null) {
    return { kind: "authFile", credentials };
  }
  if (isUnsupportedGrokWhoami(output)) {
    return { kind: "unauthenticated" };
  }
  const version = await readCliVersion(context.command, context.env);
  if (version !== null && compareVersions(version, "2.0.0") < 0) {
    return { kind: "unauthenticated" };
  }
  throw new Error(
    `grok whoami printed an unexpected answer${output ? `: ${output}` : "."}`,
  );
}

async function readGrokAccount(
  context: AcpMaintenanceContext,
): Promise<{ email: string | null } | null> {
  const account = await readGrokAccountSource(context);
  switch (account.kind) {
    case "unauthenticated":
      return null;
    case "cli":
      return { email: account.email };
    case "authFile":
      return { email: account.credentials.email };
  }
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

function grokBillingPeriodLabel(type: string | undefined): string {
  switch (type?.trim().toUpperCase()) {
    case "USAGE_PERIOD_TYPE_DAILY":
    case "DAILY":
      return "Daily usage";
    case "USAGE_PERIOD_TYPE_WEEKLY":
    case "WEEKLY":
      return "Weekly usage";
    case "USAGE_PERIOD_TYPE_MONTHLY":
    case "MONTHLY":
      return "Monthly usage";
    default:
      return "Plan usage";
  }
}

function grokIsoTimestamp(value: string | null | undefined): string | null {
  if (value == null || value.trim().length === 0) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function grokBillingConfig(raw: unknown): unknown {
  const parsed = z
    .object({ config: z.unknown().optional() })
    .passthrough()
    .safeParse(raw);
  if (!parsed.success) return raw;
  return parsed.data.config ?? raw;
}

function normalizeGrokBillingUsage(
  rawBilling: unknown,
  rawUser: unknown,
  accountEmail: string | null = null,
): ProviderUsage {
  const billing = grokBillingConfigSchema.safeParse(
    grokBillingConfig(rawBilling),
  );
  if (!billing.success) {
    return {
      status: "error",
      message: "Grok usage response was malformed.",
      planLabel: null,
      accountEmail,
    };
  }
  const hasExplicitPercent = billing.data.creditUsagePercent != null;
  const monthlyLimit = billing.data.monthlyLimit?.val;
  const hasMonthlyCounter = monthlyLimit != null && monthlyLimit > 0;
  const hasPeriod =
    billing.data.currentPeriod != null || billing.data.billingPeriodEnd != null;
  if (!hasExplicitPercent && !hasMonthlyCounter && !hasPeriod) {
    return {
      status: "error",
      message: "Grok usage response was malformed.",
      planLabel: null,
      accountEmail,
    };
  }
  const user = grokUserSchema.safeParse(rawUser);
  const topLevelTier = z
    .object({
      subscriptionTier: z.string().trim().min(1).nullish().catch(null),
    })
    .passthrough()
    .safeParse(rawBilling);
  const planLabel =
    (user.success ? (user.data.subscriptionTier ?? null) : null) ??
    (topLevelTier.success
      ? (topLevelTier.data.subscriptionTier ?? null)
      : null);
  const email =
    (user.success ? (user.data.email ?? null) : null) ?? accountEmail;
  const resetsAt = grokIsoTimestamp(
    billing.data.currentPeriod?.end ?? billing.data.billingPeriodEnd,
  );
  const usedPercent = hasExplicitPercent
    ? clampPercent(billing.data.creditUsagePercent!)
    : hasMonthlyCounter
      ? clampPercent(((billing.data.used?.val ?? 0) / monthlyLimit) * 100)
      : 0;
  const windows: ProviderUsageWindow[] = [
    {
      label: grokBillingPeriodLabel(billing.data.currentPeriod?.type),
      usedPercent,
      resetsAt,
    },
  ];
  const cap = billing.data.onDemandCap?.val;
  const used = billing.data.onDemandUsed?.val ?? 0;
  if (cap != null && Number.isFinite(cap) && Math.round(cap) > 0) {
    const limitUsdCents = Math.round(cap);
    const usedUsdCents = Math.max(0, Math.round(used));
    windows.push({
      label: "Pay as you go",
      usedPercent: clampPercent((usedUsdCents / limitUsdCents) * 100),
      resetsAt,
      cost: { usedUsdCents, limitUsdCents },
    });
  }
  return {
    status: "ok",
    accountEmail: email,
    planLabel,
    windows,
  };
}

async function fetchGrokApi(
  endpointPath: string,
  credentials: GrokAuthCredentials,
  clientVersion: string | null,
): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    Authorization: `Bearer ${credentials.accessToken}`,
    "X-XAI-Token-Auth": "xai-grok-cli",
    "x-grok-client-mode": "cli",
  };
  if (clientVersion !== null) {
    headers["x-grok-client-version"] = clientVersion;
  }
  if (credentials.userId !== null) {
    headers["x-userid"] = credentials.userId;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(`${GROK_CHAT_PROXY_URL}${endpointPath}`, {
        method: "GET",
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(GROK_API_TIMEOUT_MS),
      });
      if (response.status < 500 || attempt === 1) {
        return response;
      }
    } catch (error) {
      if (attempt === 1) throw error;
    }
  }
  throw new Error("Grok usage request failed.");
}

async function readGrokBillingUsage(
  context: AcpMaintenanceContext,
  credentials: GrokAuthCredentials,
): Promise<ProviderUsageResult> {
  if (credentials.expiresAt !== null && credentials.expiresAt <= Date.now()) {
    return { supported: true, usage: { status: "expired" } };
  }
  const clientVersion = await readCliVersion(context.command, context.env);
  try {
    const [billingResponse, userResponse] = await Promise.all([
      fetchGrokApi("/billing?format=credits", credentials, clientVersion),
      fetchGrokApi(
        "/user?include=subscription",
        credentials,
        clientVersion,
      ).catch(() => null),
    ]);
    if (billingResponse.status === 401) {
      return { supported: true, usage: { status: "expired" } };
    }
    if (!billingResponse.ok) {
      return {
        supported: true,
        usage: {
          status: "error",
          message: `Grok usage request failed (HTTP ${billingResponse.status}).`,
          planLabel: null,
          accountEmail: credentials.email,
        },
      };
    }
    const rawBilling: unknown = await billingResponse.json();
    const rawUser: unknown =
      userResponse !== null && userResponse.ok
        ? await userResponse.json().catch(() => ({}))
        : {};
    return {
      supported: true,
      usage: normalizeGrokBillingUsage(rawBilling, rawUser, credentials.email),
    };
  } catch {
    return {
      supported: true,
      usage: {
        status: "error",
        message: "Grok usage could not be collected. Try again.",
        planLabel: null,
        accountEmail: credentials.email,
      },
    };
  }
}

async function readGrokUsage(
  context: AcpMaintenanceContext,
): Promise<ProviderUsageResult> {
  try {
    const account = await readGrokAccountSource(context);
    if (account.kind === "unauthenticated") {
      return { supported: true, usage: { status: "unauthenticated" } };
    }
    if (account.kind === "authFile") {
      return await readGrokBillingUsage(context, account.credentials);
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
  normalizeGrokBillingUsage,
  normalizeGrokUsage,
};
