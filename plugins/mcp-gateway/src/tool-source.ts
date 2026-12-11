import type {
  BbPluginApi,
  ExperimentalPluginSourceTool,
  PluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk";
import type { Scope } from "./access.js";
import { callThroughGateway } from "./agent-tools.js";
import type { Gateway } from "./engine/gateway.js";
import { projectTools } from "./projected.js";
import type { ProjectionMode, ToolSnapshots } from "./projected.js";
import type { ConnectionService } from "./service.js";

export const SOURCE_TOOLS_MAX = 128;

export function projectionModeOf(
  context: Pick<PluginAgentConfigurationContext, "environment" | "host">,
): ProjectionMode {
  return context.environment === null && context.host === null
    ? "namespaced"
    : "listed";
}

function argumentsOf(params: unknown): Record<string, unknown> {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    return {};
  }
  return Object.fromEntries(Object.entries(params));
}

export function listSourceTools(
  deps: {
    service: Pick<ConnectionService, "visible">;
    snapshots: ToolSnapshots;
  },
  context: PluginAgentConfigurationContext,
): ExperimentalPluginSourceTool[] | null {
  const scope: Scope = {
    threadId: context.thread.id,
    projectId: context.project.id,
  };
  if (deps.service.visible(scope).length === 0) return null;
  const entries =
    deps.snapshots.get(scope) ??
    deps.snapshots.get({ threadId: null, projectId: scope.projectId });
  if (entries === null) return null;
  return projectTools(entries, projectionModeOf(context))
    .tools.slice(0, SOURCE_TOOLS_MAX)
    .map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      namespace: tool.namespace,
    }));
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
