import { experimental_execHostFile as execHostFile } from "@get-bb/plugin-sdk/process";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  type ProviderInstallationCommand,
  experimental_formatCommand as formatCommand,
  experimental_resolveExecutablePath as resolveExecutablePath,
  experimental_versionFrom as versionFrom,
} from "@get-bb/plugin-sdk/provider-bridge";

const toolName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9:/_.+@-]*$/u);
const installedTools = z.record(
  z.string(),
  z.array(z.object({ install_path: z.string(), installed: z.boolean() })),
);
const outdatedTools = z.record(z.string(), z.object({ latest: z.string() }));

async function miseOutput(
  mise: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  try {
    const { stdout } = await execHostFile(mise, args, { env, timeout: 5_000 });
    return stdout.trim();
  } catch {
    return null;
  }
}

function parseJson(output: string | null): unknown {
  if (output === null) return null;
  try {
    return JSON.parse(output);
  } catch {
    return null;
  }
}

export async function probeMiseCodex(
  env: NodeJS.ProcessEnv,
  executablePath: string | null,
  currentVersion: string | null,
): Promise<{
  latestVersion: string | null;
  updateCommand: ProviderInstallationCommand;
} | null> {
  if (executablePath === null) return null;
  const mise = await resolveExecutablePath("mise", env);
  if (mise === null) return null;
  const [resolvedCodex, resolvedMise, inventory] = await Promise.all([
    realpath(executablePath).catch(() => null),
    realpath(mise).catch(() => null),
    miseOutput(mise, ["ls", "--current", "--json"], env),
  ]);
  const tools = installedTools.safeParse(parseJson(inventory));
  if (resolvedCodex === null || !tools.success) return null;

  const activeCodex =
    resolvedCodex === resolvedMise ||
    (path.basename(path.dirname(executablePath)) === "shims" &&
      path.basename(resolvedCodex) === "mise")
      ? await miseOutput(mise, ["which", "codex"], env).then((output) =>
          output && path.isAbsolute(output)
            ? realpath(output).catch(() => null)
            : null,
        )
      : resolvedCodex;
  if (activeCodex === null) return null;

  const tool = Object.entries(tools.data).find(
    ([name, versions]) =>
      toolName.safeParse(name).success &&
      versions.some(
        (version) =>
          version.installed &&
          path.isAbsolute(version.install_path) &&
          activeCodex.startsWith(path.resolve(version.install_path) + path.sep),
      ),
  )?.[0];
  if (tool === undefined) return null;

  const outdated = outdatedTools.safeParse(
    parseJson(await miseOutput(mise, ["outdated", "--json", tool], env)),
  );
  const latest = outdated.success
    ? Object.values(outdated.data)[0]?.latest
    : undefined;
  const args = ["upgrade", tool];
  return {
    latestVersion: outdated.success
      ? latest === undefined
        ? currentVersion
        : versionFrom(latest)
      : null,
    updateCommand: {
      command: mise,
      args,
      displayCommand: formatCommand("mise", args),
    },
  };
}
