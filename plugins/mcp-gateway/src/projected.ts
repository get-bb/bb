import type { Tool } from "@modelcontextprotocol/client";
import type { Scope } from "./access.js";
import type { CatalogTool } from "./engine/gateway.js";

export const PROJECTION_LIMITS = {
  toolsPerConnection: 40,
  tools: 64,
  bytes: 16_384,
};

export type ProjectionLimits = typeof PROJECTION_LIMITS;

export type ProjectionMode = "listed" | "namespaced";

export interface ProjectedTool {
  name: string;
  description: string;
  inputSchema: Tool["inputSchema"];
  namespace: { name: string; description: string };
  connection: string;
  tool: string;
}

export interface Projection {
  tools: ProjectedTool[];
  onDemand: { connection: string; count: number }[];
}

const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/u;
const DESCRIPTION_MAX = 1_024;

function describe(entry: CatalogTool): string {
  const text = entry.tool.description ?? entry.tool.title ?? entry.tool.name;
  const full = `${entry.connection.name}: ${text}`;
  return full.length <= DESCRIPTION_MAX
    ? full
    : `${full.slice(0, DESCRIPTION_MAX - 1)}…`;
}

function project(entry: CatalogTool): ProjectedTool {
  return {
    name: entry.name,
    description: describe(entry),
    inputSchema: entry.tool.inputSchema,
    namespace: {
      name: entry.connection.slug,
      description: `Tools of the MCP connection ${entry.connection.name}, through bb.`,
    },
    connection: entry.connection.slug,
    tool: entry.tool.name,
  };
}

function sizeOf(tool: ProjectedTool): number {
  return tool.description.length + JSON.stringify(tool.inputSchema).length;
}

export function projectTools(
  entries: readonly CatalogTool[],
  mode: ProjectionMode,
  limits: ProjectionLimits = PROJECTION_LIMITS,
): Projection {
  const byConnection = new Map<string, CatalogTool[]>();
  for (const entry of entries) {
    if (!entry.enabled) continue;
    const list = byConnection.get(entry.connection.slug) ?? [];
    list.push(entry);
    byConnection.set(entry.connection.slug, list);
  }
  const tools: ProjectedTool[] = [];
  const onDemand = new Map<string, number>();
  const defer = (slug: string): void => {
    onDemand.set(slug, (onDemand.get(slug) ?? 0) + 1);
  };
  let bytes = 0;
  for (const [slug, list] of [...byConnection].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const listed =
      mode === "namespaced" || list.length <= limits.toolsPerConnection;
    for (const entry of [...list].sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      if (!listed || !TOOL_NAME.test(entry.name)) {
        defer(slug);
        continue;
      }
      const projected = project(entry);
      const size = sizeOf(projected);
      if (
        mode === "listed" &&
        (tools.length >= limits.tools || bytes + size > limits.bytes)
      ) {
        defer(slug);
        continue;
      }
      bytes += size;
      tools.push(projected);
    }
  }
  return {
    tools,
    onDemand: [...onDemand].map(([connection, count]) => ({
      connection,
      count,
    })),
  };
}

export interface ToolSnapshots {
  get(scope: Scope): readonly CatalogTool[] | null;
  invalidate(): void;
}

const SNAPSHOT_TTL_MS = 60_000;
const SNAPSHOT_MAX = 256;

export function createToolSnapshots(input: {
  list(scope: Scope): Promise<readonly CatalogTool[]>;
  log(event: string, detail?: Record<string, unknown>): void;
  now?: () => number;
  ttlMs?: number;
}): ToolSnapshots {
  const now = input.now ?? Date.now;
  const ttlMs = input.ttlMs ?? SNAPSHOT_TTL_MS;
  const held = new Map<
    string,
    { tools: readonly CatalogTool[] | null; at: number; generation: number }
  >();
  const loading = new Set<string>();
  let generation = 0;

  const refresh = (key: string, scope: Scope): void => {
    if (loading.has(key)) return;
    loading.add(key);
    const started = generation;
    void input
      .list(scope)
      .then(
        (tools) => {
          if (started !== generation) return;
          held.delete(key);
          held.set(key, { tools, at: now(), generation: started });
          while (held.size > SNAPSHOT_MAX) {
            const [oldest] = held.keys();
            if (oldest === undefined) break;
            held.delete(oldest);
          }
        },
        (error: unknown) =>
          input.log("tool-snapshot-failed", {
            error: error instanceof Error ? error.message : String(error),
          }),
      )
      .finally(() => {
        loading.delete(key);
        if (started !== generation) refresh(key, scope);
      });
  };

  return {
    get(scope) {
      const key = JSON.stringify([scope.projectId, scope.threadId]);
      const entry = held.get(key);
      if (
        entry === undefined ||
        entry.generation !== generation ||
        now() - entry.at >= ttlMs
      ) {
        refresh(key, scope);
      }
      return entry?.tools ?? null;
    },
    invalidate() {
      generation += 1;
    },
  };
}
