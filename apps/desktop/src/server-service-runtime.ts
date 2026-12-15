import {
  detectLocalServerServicePlatform,
  findServerServiceUnit,
  startServerServiceUnit,
  type ServerServiceUnit,
} from "@bb/config/server-service";
import { isAbsolute, relative } from "node:path";

export async function findBuiltinServerService(
  dataDir: string | null,
): Promise<ServerServiceUnit | null> {
  if (dataDir === null) {
    return null;
  }
  try {
    return await findServerServiceUnit(
      dataDir,
      await detectLocalServerServicePlatform(),
    );
  } catch {
    return null;
  }
}

export async function startBuiltinServerService(args: {
  restart: boolean;
  unit: ServerServiceUnit;
}): Promise<string | null> {
  try {
    await startServerServiceUnit({
      host: await detectLocalServerServicePlatform(),
      restart: args.restart,
      unit: args.unit,
    });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export function shouldRestartStaleServerService(args: {
  appRoot: string;
  desktopVersion: string;
  runtimeEntryPath: string;
  runtimeVersion: string;
}): boolean {
  if (args.runtimeVersion === args.desktopVersion) {
    return false;
  }
  const fromRoot = relative(args.appRoot, args.runtimeEntryPath);
  return (
    fromRoot.length > 0 && !fromRoot.startsWith("..") && !isAbsolute(fromRoot)
  );
}
