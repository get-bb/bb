import {
  WORKSPACE_CONNECTION_SCOPES,
  connectionRouteScopes,
  publicApiRoutes,
  type ConnectionRouteDecision,
} from "@bb/server-contract";

export const CONNECTION_SCOPES = WORKSPACE_CONNECTION_SCOPES;
export type ConnectionScope = (typeof CONNECTION_SCOPES)[number];

export const PLUGIN_RPC_ROUTE = "plugin-rpc";

export type ConnectionRouteRequirement =
  | { kind: "denied" }
  | { kind: "scope"; scope: ConnectionScope }
  | { kind: typeof PLUGIN_RPC_ROUTE };

interface CompiledRoute {
  key: string;
  method: string;
  pattern: RegExp;
  staticSegments: number;
  decision: ConnectionRouteDecision;
}

const API_PREFIX = "/api/v1";
const PLUGIN_RPC_PATTERN = /^\/api\/v1\/plugins\/[^/]+\/rpc\/[^/]+$/u;

function isRouteDefinition(
  value: unknown,
): value is { path: string; method: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "path" in value &&
    "method" in value &&
    typeof value.path === "string" &&
    typeof value.method === "string"
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

export function compileContractPath(path: string): RegExp {
  const segments = path.split("/").map((segment) => {
    const param = /^:[A-Za-z0-9_]+(?:\{(.+)\})?$/u.exec(segment);
    if (param === null) return escapeRegExp(segment);
    return param[1] === undefined ? "[^/]+" : `(?:${param[1]})`;
  });
  return new RegExp(`^${escapeRegExp(API_PREFIX)}${segments.join("/")}$`, "u");
}

function staticSegmentCount(path: string): number {
  return path.split("/").filter((segment) => !segment.startsWith(":")).length;
}

export function collectContractRoutes(
  routes: object,
  decisions: object,
  prefix: string[] = [],
): CompiledRoute[] {
  const compiled: CompiledRoute[] = [];
  for (const [name, value] of Object.entries(routes)) {
    const key = [...prefix, name].join(".");
    const decision: unknown = Reflect.get(decisions, name);
    if (isRouteDefinition(value)) {
      const scope = CONNECTION_SCOPES.find((known) => known === decision);
      if (decision !== null && scope === undefined) {
        throw new Error(`connection scope decision missing for ${key}`);
      }
      compiled.push({
        key,
        method: value.method.toUpperCase(),
        pattern: compileContractPath(value.path),
        staticSegments: staticSegmentCount(value.path),
        decision: scope ?? null,
      });
      continue;
    }
    if (typeof value !== "object" || value === null) continue;
    if (typeof decision !== "object" || decision === null) {
      throw new Error(`connection scope decisions missing for ${key}`);
    }
    compiled.push(...collectContractRoutes(value, decision, [...prefix, name]));
  }
  return compiled;
}

const CONTRACT_ROUTES = collectContractRoutes(
  publicApiRoutes,
  connectionRouteScopes,
);

export function connectionRouteRequirement(
  method: string,
  path: string,
): ConnectionRouteRequirement {
  const upper = method.toUpperCase();
  if (upper === "POST" && PLUGIN_RPC_PATTERN.test(path)) {
    return { kind: PLUGIN_RPC_ROUTE };
  }
  const matches = CONTRACT_ROUTES.filter(
    (route) => route.method === upper && route.pattern.test(path),
  );
  if (matches.length === 0) return { kind: "denied" };
  const mostSpecific = Math.max(...matches.map((m) => m.staticSegments));
  const decisions = new Set(
    matches
      .filter((route) => route.staticSegments === mostSpecific)
      .map((route) => route.decision),
  );
  const [decision] = [...decisions];
  if (decisions.size !== 1 || decision === null || decision === undefined) {
    return { kind: "denied" };
  }
  return { kind: "scope", scope: decision };
}

export function parseConnectionScopes(raw: string | undefined): {
  scopes: ConnectionScope[];
  unknown: string[];
} {
  const requested = (raw ?? "")
    .split(/\s+/u)
    .filter((scope) => scope.length > 0);
  const scopes: ConnectionScope[] = [];
  const unknown: string[] = [];
  for (const scope of requested) {
    const known = CONNECTION_SCOPES.find((candidate) => candidate === scope);
    if (known === undefined) unknown.push(scope);
    else if (!scopes.includes(known)) scopes.push(known);
  }
  return { scopes, unknown };
}
