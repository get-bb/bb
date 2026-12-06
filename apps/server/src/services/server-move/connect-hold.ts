import { realpathSync } from "node:fs";
import {
  getServerDataDir,
  setServerDataDir,
  type DbQueryConnection,
} from "@bb/db";
import {
  readServerConnectHoldFile,
  writeServerConnectHoldFile,
} from "@bb/server-archive";
import type { ServerLogger } from "../../types.js";
import type { PluginLoadHold } from "../plugins/plugin-runtime.js";
import { BB_ACCOUNT_PLUGIN_SOURCE, CONNECT_PLUGIN_SOURCE } from "./mode.js";

export const CONNECT_HOLD_DETAIL =
  "Off because this server's data was imported or copied from another bb, so it can't take that bb's tunnel or use its bb account. Stop the other bb server, run bb server allow-connect, then restart bb.";

export const CONNECT_HOLD_SOURCES = [
  CONNECT_PLUGIN_SOURCE,
  BB_ACCOUNT_PLUGIN_SOURCE,
] as const;

export interface CreateConnectHoldArgs {
  dataDir: string;
  logger: Pick<ServerLogger, "warn">;
}

export function createConnectHold(args: CreateConnectHoldArgs): PluginLoadHold {
  return {
    sources: CONNECT_HOLD_SOURCES,
    detail: CONNECT_HOLD_DETAIL,
    isActive: async () => {
      try {
        return (await readServerConnectHoldFile(args.dataDir)) !== null;
      } catch (error) {
        args.logger.warn(
          { err: error },
          "Could not read server-connect-hold.json, so bb connect and bb account stay off",
        );
        return true;
      }
    },
  };
}

export function resolveServerDataDir(dataDir: string): string {
  return realpathSync.native(dataDir);
}

export function recordServerDataDir(
  db: DbQueryConnection,
  dataDir: string,
): void {
  setServerDataDir(db, resolveServerDataDir(dataDir));
}

export interface HoldConnectForCopiedDataDirArgs {
  dataDir: string;
  db: DbQueryConnection;
  logger: Pick<ServerLogger, "warn">;
  now: number;
}

async function hasConnectHoldFile(
  dataDir: string,
  logger: Pick<ServerLogger, "warn">,
): Promise<boolean> {
  try {
    return (await readServerConnectHoldFile(dataDir)) !== null;
  } catch (error) {
    logger.warn(
      { err: error },
      "Could not read server-connect-hold.json; leaving it in place",
    );
    return true;
  }
}

export async function holdConnectForCopiedDataDir(
  args: HoldConnectForCopiedDataDirArgs,
): Promise<void> {
  const dataDir = resolveServerDataDir(args.dataDir);
  const recorded = getServerDataDir(args.db);
  if (recorded === dataDir) return;
  if (
    recorded !== null &&
    !(await hasConnectHoldFile(args.dataDir, args.logger))
  ) {
    await writeServerConnectHoldFile(args.dataDir, {
      version: 1,
      reason: "copied-data-dir",
      sourceDataDir: recorded,
      createdAt: args.now,
    });
    args.logger.warn(
      { dataDir, sourceDataDir: recorded },
      "This server's database was copied from another data directory, so bb connect and bb account stay off until bb server allow-connect",
    );
  }
  setServerDataDir(args.db, dataDir);
}
