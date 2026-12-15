import type { AccountInfo } from "@anthropic-ai/claude-agent-sdk";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

export const claudeAccountFileSchema = z.object({
  oauthAccount: z
    .object({
      accountUuid: z.string().uuid().nullish(),
      organizationType: z.string().nullish(),
      emailAddress: z.string().nullish(),
    })
    .nullish(),
});

export type ClaudeAccountProfile = NonNullable<
  z.infer<typeof claudeAccountFileSchema>["oauthAccount"]
>;

const EXTERNAL_AUTH_ENV_KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
] as const;

const CLOUD_PROVIDER_ENV_KEYS = [
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_MANTLE",
] as const;

function hasTruthyFlag(value: string | undefined): boolean {
  const trimmed = value?.trim().toLowerCase();
  return trimmed === "1" || trimmed === "true";
}

export function hasExternalClaudeAuthEnv(env: NodeJS.ProcessEnv): boolean {
  for (const key of EXTERNAL_AUTH_ENV_KEYS) {
    if (env[key]?.trim()) {
      return true;
    }
  }
  for (const key of CLOUD_PROVIDER_ENV_KEYS) {
    if (hasTruthyFlag(env[key])) {
      return true;
    }
  }
  return false;
}

export function claudeAccountFilePath(
  env: NodeJS.ProcessEnv,
  cwd = process.cwd(),
): string {
  const configDir = env.CLAUDE_CONFIG_DIR?.trim();
  if (configDir) {
    return path.resolve(cwd, configDir, ".claude.json");
  }
  const home = env.HOME?.trim() || os.homedir();
  return path.join(home, ".claude.json");
}

function parseAccountProfile(raw: string): ClaudeAccountProfile | null {
  const parsed = claudeAccountFileSchema.safeParse(JSON.parse(raw));
  return parsed.success ? (parsed.data.oauthAccount ?? null) : null;
}

export async function readAccountProfile(
  env: NodeJS.ProcessEnv,
  cwd = process.cwd(),
): Promise<ClaudeAccountProfile | null> {
  try {
    return parseAccountProfile(
      await fs.readFile(claudeAccountFilePath(env, cwd), "utf8"),
    );
  } catch {
    return null;
  }
}

export function resolveClaudeAccountKeySync(
  env: NodeJS.ProcessEnv,
  cwd: string,
  apiKeySource?: string,
): string | undefined {
  if (hasExternalClaudeAuthEnv(env)) {
    return undefined;
  }
  if (apiKeySource !== undefined && apiKeySource !== "none") {
    return undefined;
  }
  try {
    const profile = parseAccountProfile(
      readFileSync(claudeAccountFilePath(env, cwd), "utf8"),
    );
    return profile?.accountUuid
      ? `anthropic:account:${profile.accountUuid}`
      : undefined;
  } catch {
    return undefined;
  }
}

export function resolveVerifiedProbeAccountKey(args: {
  env: NodeJS.ProcessEnv;
  account: AccountInfo;
  profile: ClaudeAccountProfile | null;
}): string | null {
  if (
    args.env.ANTHROPIC_BASE_URL?.trim() ||
    args.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST?.trim()
  ) {
    return null;
  }
  if ((args.account.apiProvider ?? "firstParty") !== "firstParty") {
    return null;
  }
  if (
    args.account.tokenSource === "none" ||
    args.account.tokenSource === "CLAUDE_CODE_OAUTH_TOKEN"
  ) {
    return null;
  }
  if (
    args.account.apiKeySource !== undefined &&
    args.account.apiKeySource !== "none"
  ) {
    return null;
  }
  if (
    args.profile?.emailAddress &&
    args.account.email &&
    args.profile.emailAddress.toLowerCase() !== args.account.email.toLowerCase()
  ) {
    return null;
  }
  return args.profile?.accountUuid
    ? `anthropic:account:${args.profile.accountUuid}`
    : null;
}
