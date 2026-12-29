import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join as joinPath } from "node:path";

const HISTORY_DIRECTORY = "connected-mcp-servers";

function historyPath(dataDir: string, serverName: string): string {
  return joinPath(
    dataDir,
    HISTORY_DIRECTORY,
    createHash("sha256").update(serverName).digest("hex"),
  );
}

export function rememberMcpServerConnected(
  dataDir: string,
  serverName: string,
): void {
  const path = historyPath(dataDir, serverName);
  if (existsSync(path)) return;
  try {
    mkdirSync(joinPath(dataDir, HISTORY_DIRECTORY), { recursive: true });
    writeFileSync(path, "");
  } catch {}
}

export function hasMcpServerConnected(
  dataDir: string,
  serverName: string,
): boolean {
  return existsSync(historyPath(dataDir, serverName));
}
