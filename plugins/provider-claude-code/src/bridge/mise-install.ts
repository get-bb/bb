import { realpath } from "node:fs/promises";
import path from "node:path";
import {
  type ProviderInstallationCommand,
  experimental_commandOutput as commandOutput,
  experimental_formatCommand as formatCommand,
  experimental_resolveExecutablePath as resolveExecutablePath,
} from "@get-bb/plugin-sdk/provider-bridge";
import { z } from "zod";

interface MiseInstall {
  mise: string;
  tool: string;
  version: string;
}

const miseToolVersionsSchema = z.array(
  z.object({
    version: z.string(),
    requested_version: z.string().optional(),
    active: z.boolean().optional(),
  }),
);

async function misePath(
  executablePath: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const resolved = await realpath(executablePath).catch(() => null);
  if (resolved !== null && path.basename(resolved) === "mise") return resolved;
  return /\/mise\/installs\//u.test(executablePath)
    ? resolveExecutablePath("mise", env)
    : null;
}

function requestSelects(requested: string, target: string): boolean {
  return requested === "latest" || target.startsWith(`${requested}.`);
}

export async function resolveMiseInstall(args: {
  executablePath: string | null;
  name: string;
  currentVersion: string;
  targetVersion: string;
  env: NodeJS.ProcessEnv;
}): Promise<MiseInstall | null> {
  if (args.executablePath === null) return null;
  const mise = await misePath(args.executablePath, args.env);
  if (mise === null) return null;
  const tool = await commandOutput(
    mise,
    ["which", "--plugin", args.name],
    args.env,
  );
  if (!tool) return null;
  const listed = await commandOutput(
    mise,
    ["ls", "--current", tool, "--json"],
    args.env,
  );
  if (listed === null) return null;
  let versions: z.infer<typeof miseToolVersionsSchema>;
  try {
    versions = miseToolVersionsSchema.parse(JSON.parse(listed));
  } catch {
    return null;
  }
  const selected = versions.find(
    (entry) => entry.active === true && entry.version === args.currentVersion,
  );
  return selected?.requested_version !== undefined &&
    requestSelects(selected.requested_version, args.targetVersion)
    ? { mise, tool, version: args.targetVersion }
    : null;
}

export function miseInstallCommand(
  install: MiseInstall,
): ProviderInstallationCommand {
  const args = ["install", "--yes", `${install.tool}@${install.version}`];
  return {
    command: install.mise,
    args,
    displayCommand: formatCommand("mise", args),
  };
}
