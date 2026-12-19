import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join as joinPath } from "node:path";

export interface McpServerIdentity {
  name: string;
  source?: string | undefined;
  scope?: string | undefined;
}

function markerPath(dataDir: string, server: McpServerIdentity): string {
  const key = `${server.source ?? server.scope ?? ""}:${server.name}`;
  return joinPath(
    dataDir,
    "mcp-servers-seen-connected",
    encodeURIComponent(key),
  );
}

export function rememberMcpServerConnected(
  dataDir: string,
  server: McpServerIdentity,
): void {
  const path = markerPath(dataDir, server);
  if (existsSync(path)) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "");
}

export function wasMcpServerConnected(
  dataDir: string,
  server: McpServerIdentity,
): boolean {
  return existsSync(markerPath(dataDir, server));
}
