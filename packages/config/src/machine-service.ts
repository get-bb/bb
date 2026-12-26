import { access, readdir, readFile, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execHostFile } from "@bb/process-utils";
import { z } from "zod";

export const MACHINE_INSTALLER_ENV_NAME = "BB_MACHINE_INSTALLER";
export const HOST_DAEMON_RESTART_EXIT_CODE = 75;
export const HOST_DAEMON_AUTH_REJECTED_EXIT_CODE = 78;

const LAUNCHD_SERVICE_PREFIX = "app.getbb.host-daemon.";
const LAUNCHD_SERVICE_SUFFIX = ".plist";
const SYSTEMD_SERVICE_PREFIX = "bb-host-daemon-";
const SYSTEMD_SERVICE_SUFFIX = ".service";
const LAUNCHD_DATA_DIR_PATTERN =
  /<key>BB_DATA_DIR<\/key>\s*<string>([^<]*)<\/string>/u;
const SYSTEMD_DATA_DIR_PATTERN =
  /^Environment="BB_DATA_DIR=((?:[^"\\]|\\.)*)"\s*$/mu;
const XML_ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&apos;": "'",
  "&gt;": ">",
  "&lt;": "<",
  "&quot;": '"',
};

export interface FindMachineServiceFileArgs {
  dataDir: string;
  homeDir: string;
  platform: NodeJS.Platform;
}

interface ServiceDirectory {
  directory: string;
  parseDataDir(content: string): string | null;
  prefix: string;
  suffix: string;
}

function parseLaunchdDataDir(content: string): string | null {
  const match = LAUNCHD_DATA_DIR_PATTERN.exec(content);
  if (match?.[1] === undefined) {
    return null;
  }
  return match[1].replace(
    /&(?:amp|apos|gt|lt|quot);/gu,
    (entity) => XML_ENTITIES[entity] ?? entity,
  );
}

function parseSystemdDataDir(content: string): string | null {
  const match = SYSTEMD_DATA_DIR_PATTERN.exec(content);
  if (match?.[1] === undefined) {
    return null;
  }
  return match[1].replace(
    /\\(.)|%%/gu,
    (_sequence, escaped?: string) => escaped ?? "%",
  );
}

function serviceDirectories(
  args: FindMachineServiceFileArgs,
): ServiceDirectory[] {
  if (args.platform === "darwin") {
    return [
      {
        directory: join(args.homeDir, "Library", "LaunchAgents"),
        parseDataDir: parseLaunchdDataDir,
        prefix: LAUNCHD_SERVICE_PREFIX,
        suffix: LAUNCHD_SERVICE_SUFFIX,
      },
    ];
  }
  if (args.platform === "linux") {
    return [
      join(args.homeDir, ".config", "systemd", "user"),
      join(args.dataDir, "systemd"),
    ].map((directory) => ({
      directory,
      parseDataDir: parseSystemdDataDir,
      prefix: SYSTEMD_SERVICE_PREFIX,
      suffix: SYSTEMD_SERVICE_SUFFIX,
    }));
  }
  return [];
}

function isMissingPathError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

async function canonicalPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (isMissingPathError(error)) {
      return resolve(path);
    }
    throw error;
  }
}

async function listServiceFiles(
  directory: ServiceDirectory,
): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(directory.directory);
  } catch (error) {
    if (isMissingPathError(error)) {
      return [];
    }
    throw error;
  }
  return names
    .filter(
      (name) =>
        name.startsWith(directory.prefix) && name.endsWith(directory.suffix),
    )
    .sort()
    .map((name) => join(directory.directory, name));
}

const windowsService = z.object({
  hostId: z.string().min(1),
  serverUrl: z.url(),
  npmPrefix: z.string().min(1),
  hostDaemonPort: z.int().min(1).max(65535),
});

function quotePowerShell(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

async function findWindowsMachineService(
  dataDir: string,
): Promise<string | null> {
  const path = join(dataDir, "machine-service.json");
  const installer = join(dataDir, "install-machine-windows.mjs");
  try {
    const service = windowsService.parse(
      JSON.parse(await readFile(path, "utf8")),
    );
    await access(installer);

    const server = new URL(service.serverUrl).host.replace(
      /[^a-zA-Z0-9.-]/gu,
      "-",
    );
    const host = service.hostId.replace(/[^a-zA-Z0-9_.-]/gu, "-");
    const name = `bb-host-daemon-${server}-${host}`.replaceAll(".", "-");
    const { stdout } = await execHostFile(
      join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe"),
      [
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
        "/v",
        name,
      ],
      { timeout: 3000, windowsHide: true },
    );
    const suffix = ` ${quotePowerShell(installer)} --start --host-id ${quotePowerShell(service.hostId)} --data-dir ${quotePowerShell(dataDir)}"`;
    return stdout.trimEnd().endsWith(suffix) ? path : null;
  } catch {
    return null;
  }
}

export async function findMachineServiceFile(
  args: FindMachineServiceFileArgs,
): Promise<string | null> {
  const expectedDataDir = await canonicalPath(args.dataDir);
  if (args.platform === "win32") {
    return findWindowsMachineService(expectedDataDir);
  }
  for (const directory of serviceDirectories(args)) {
    for (const path of await listServiceFiles(directory)) {
      let content: string;
      try {
        content = await readFile(path, "utf8");
      } catch (error) {
        if (isMissingPathError(error)) {
          continue;
        }
        throw error;
      }
      const serviceDataDir = directory.parseDataDir(content);
      if (
        serviceDataDir !== null &&
        (await canonicalPath(serviceDataDir)) === expectedDataDir
      ) {
        return path;
      }
    }
  }
  return null;
}
