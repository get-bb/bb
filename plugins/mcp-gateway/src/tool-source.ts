import type {
  BbPluginApi,
  ExperimentalPluginToolSourceListing,
  PluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk";
import type { Scope } from "./access.js";
import { callThroughGateway } from "./agent-tools.js";
import type { Gateway } from "./engine/gateway.js";
import {
  namespaceDescription,
  projectionModeOf,
  projectTools,
} from "./projected.js";
import type { ToolSnapshots } from "./projected.js";
import type { ConnectionService } from "./service.js";

const RESERVED_NAMESPACES = new Set(["plugins"]);

function argumentsOf(params: unknown): Record<string, unknown> {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    return {};
  }
  return Object.fromEntries(Object.entries(params));
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function listSourceTools(
  deps: {
    service: Pick<ConnectionService, "visible">;
    snapshots: ToolSnapshots;
  },
  context: PluginAgentConfigurationContext,
): ExperimentalPluginToolSourceListing | null {
  const scope: Scope = {
    threadId: context.thread.id,
    projectId: context.project.id,
  };
  const visible = deps.service.visible(scope);
  if (visible.length === 0) return null;
  const slugs = new Set(visible.map((connection) => connection.slug));
  const entries = (
    deps.snapshots.get(scope) ??
    deps.snapshots.get({ threadId: null, projectId: scope.projectId }) ??
    []
  ).filter((entry) => slugs.has(entry.connection.slug));
  const mode = projectionModeOf(context);
  const projection = projectTools(entries, mode);
  if (mode === "listed") {
    return {
      tools: projection.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      })),
    };
  }
  const dropped = new Set(projection.dropped);
  const namespaced = new Set(
    visible
      .map((connection) => connection.slug)
      .filter((slug) => !dropped.has(slug) && !RESERVED_NAMESPACES.has(slug)),
  );
  return {
    namespaces: visible
      .filter((connection) => namespaced.has(connection.slug))
      .sort((left, right) => compare(left.slug, right.slug))
      .map((connection) => ({
        name: connection.slug,
        description: namespaceDescription(connection.name),
      })),
    tools: projection.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      ...(namespaced.has(tool.connection)
        ? { namespace: tool.connection }
        : {}),
    })),
  };
}

export function registerToolSource(
  bb: Pick<BbPluginApi, "agents">,
  deps: {
    service: Pick<ConnectionService, "visible">;
    gateway: Pick<Gateway, "callTool">;
    snapshots: ToolSnapshots;
  },
): boolean {
  const register: unknown = Reflect.get(
    bb.agents,
    "experimental_registerToolSource",
  );
  if (typeof register !== "function") return false;
  bb.agents.experimental_registerToolSource({
    list: (context) => listSourceTools(deps, context),
    execute: (name, params, context) =>
      callThroughGateway(
        deps.gateway,
        { name, arguments: argumentsOf(params) },
        context,
      ),
  });
  return true;
}
