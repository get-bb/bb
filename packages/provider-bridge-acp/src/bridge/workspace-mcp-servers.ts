import { resolvePortableCommand } from "@bb/process-utils";
import type { BridgeMcpServer } from "@bb/provider-bridge-protocol";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import type { AcpAgentCapabilities } from "../client/capabilities.js";
import type { AcpMcpServerConfig } from "./tool-proxy-mcp.js";

const WORKSPACE_MCP_CONFIG_FILE = ".mcp.json";

interface AcpRemoteMcpServerConfig {
  type: "http" | "sse";
  name: string;
  url: string;
  headers: { name: string; value: string }[];
}

export type AcpSessionMcpServer = AcpMcpServerConfig | AcpRemoteMcpServerConfig;

const stringMapSchema = z.record(z.string(), z.string());

const stdioServerSchema = z.object({
  type: z.literal("stdio").default("stdio"),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: stringMapSchema.default({}),
});

const remoteServerSchema = z.object({
  type: z.enum(["http", "sse"]),
  url: z.string().min(1),
  headers: stringMapSchema.default({}),
});

const workspaceMcpServerSchema = z.union([
  stdioServerSchema,
  remoteServerSchema,
]);

const workspaceMcpConfigSchema = z.object({
  mcpServers: z.record(z.string().min(1), z.unknown()).default({}),
});

const ENV_REFERENCE_PATTERN = /\$\{([^}:]+)(?::-([^}]*))?\}/gu;

class MissingEnvironmentVariableError extends Error {}

function expandEnvReferences(value: string, env: NodeJS.ProcessEnv): string {
  return value.replace(
    ENV_REFERENCE_PATTERN,
    (_match, name: string, fallback: string | undefined) => {
      const resolved = env[name];
      if (resolved !== undefined) {
        return resolved;
      }
      if (fallback !== undefined) {
        return fallback;
      }
      throw new MissingEnvironmentVariableError(name);
    },
  );
}

function expandEntries(
  values: Record<string, string>,
  env: NodeJS.ProcessEnv,
): { name: string; value: string }[] {
  return Object.entries(values).map(([name, value]) => ({
    name,
    value: expandEnvReferences(value, env),
  }));
}

function resolveServerCommand(
  command: string,
  args: { cwd: string; env: NodeJS.ProcessEnv },
): string {
  const resolved = resolvePortableCommand(command, args);
  if (resolved !== undefined) {
    return resolved;
  }
  return /[\\/]/u.test(command) ? path.resolve(args.cwd, command) : command;
}

function toSessionMcpServer(
  name: string,
  server: z.infer<typeof workspaceMcpServerSchema>,
  args: { cwd: string; env: NodeJS.ProcessEnv },
): AcpSessionMcpServer {
  if (server.type === "stdio") {
    const command = expandEnvReferences(server.command, args.env);
    return {
      name,
      command: resolveServerCommand(command, args),
      args: server.args.map((arg) => expandEnvReferences(arg, args.env)),
      env: expandEntries(server.env, args.env),
    };
  }
  return {
    type: server.type,
    name,
    url: expandEnvReferences(server.url, args.env),
    headers: expandEntries(server.headers, args.env),
  };
}

export function toContributedMcpServers(args: {
  mcpServers: readonly BridgeMcpServer[];
  capabilities: AcpAgentCapabilities["mcp"];
  reservedNames: ReadonlySet<string>;
  log: (message: string) => void;
}): AcpSessionMcpServer[] {
  const servers: AcpSessionMcpServer[] = [];
  for (const server of args.mcpServers) {
    if (args.reservedNames.has(server.name)) {
      args.log(
        `skipped contributed MCP server "${server.name}": the name is reserved by bb`,
      );
      continue;
    }
    if (!args.capabilities.http) {
      args.log(
        `skipped contributed MCP server "${server.name}": the agent does not advertise http MCP support`,
      );
      continue;
    }
    servers.push({
      type: "http",
      name: server.name,
      url: server.url,
      headers: Object.entries(server.headers).map(([name, value]) => ({
        name,
        value,
      })),
    });
  }
  return servers;
}

function transportSupported(
  server: z.infer<typeof workspaceMcpServerSchema>,
  capabilities: AcpAgentCapabilities["mcp"],
): boolean {
  if (server.type === "http") return capabilities.http;
  if (server.type === "sse") return capabilities.sse;
  return true;
}

async function readWorkspaceMcpConfig(
  configPath: string,
): Promise<string | null> {
  try {
    return await readFile(configPath, "utf8");
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    ) {
      return null;
    }
    throw error;
  }
}

export async function readWorkspaceMcpServers(args: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  capabilities: AcpAgentCapabilities["mcp"];
  reservedNames: ReadonlySet<string>;
  warn: (message: string) => void;
}): Promise<AcpSessionMcpServer[]> {
  const configPath = path.join(args.cwd, WORKSPACE_MCP_CONFIG_FILE);
  let text: string | null;
  try {
    text = await readWorkspaceMcpConfig(configPath);
  } catch (error) {
    args.warn(
      `Cannot read ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  }
  if (text === null) {
    return [];
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch (error) {
    args.warn(
      `Ignored ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  }
  const config = workspaceMcpConfigSchema.safeParse(parsedJson);
  if (!config.success) {
    args.warn(`Ignored ${configPath}: ${config.error.message}`);
    return [];
  }

  const servers: AcpSessionMcpServer[] = [];
  for (const [name, entry] of Object.entries(config.data.mcpServers)) {
    if (args.reservedNames.has(name)) {
      args.warn(
        `Skipped MCP server "${name}" from ${configPath}: name is reserved by bb`,
      );
      continue;
    }
    const server = workspaceMcpServerSchema.safeParse(entry);
    if (!server.success) {
      args.warn(
        `Skipped MCP server "${name}" from ${configPath}: unsupported configuration`,
      );
      continue;
    }
    if (!transportSupported(server.data, args.capabilities)) {
      args.warn(
        `Skipped MCP server "${name}" from ${configPath}: the agent does not advertise ${server.data.type} MCP support`,
      );
      continue;
    }
    try {
      servers.push(toSessionMcpServer(name, server.data, args));
    } catch (error) {
      if (!(error instanceof MissingEnvironmentVariableError)) {
        throw error;
      }
      args.warn(
        `Skipped MCP server "${name}" from ${configPath}: environment variable ${error.message} is not set`,
      );
    }
  }
  return servers;
}
