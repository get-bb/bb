import type {
  PluginAgentConfiguration,
  PluginAgentConfigurationContext,
  PluginAgents,
  ExperimentalPluginToolSource,
  ExperimentalPluginMcpServer,
  PluginAgentToolContext,
  PluginAgentToolResult,
  PluginAgentToolRegistrationBase,
  StandardSchemaV1,
} from "@get-bb/plugin-sdk";

export type AgentSession = PluginAgentConfigurationContext;
export type AgentConfiguration = Partial<PluginAgentConfiguration>;
export type AgentCall = PluginAgentToolContext;
export type AgentToolResult = PluginAgentToolResult;
export interface AgentTool<T> extends Omit<
  PluginAgentToolRegistrationBase,
  "experimental_alwaysListed"
> {
  input: StandardSchemaV1<unknown, T>;
  alwaysListed?: boolean;
  execute(
    input: T,
    call: AgentCall,
  ): AgentToolResult | Promise<AgentToolResult>;
}
export type AgentToolSource = ExperimentalPluginToolSource;
export type AgentMcpServer = ExperimentalPluginMcpServer;
export interface Agents {
  toolSource(source: AgentToolSource): void;
  tool<T>(definition: AgentTool<T>): void;
}
export interface AgentBindings extends Agents {
  mcpServers(
    resolve: (session: AgentSession) => readonly AgentMcpServer[] | null,
  ): void;
  configure(select: (session: AgentSession) => AgentConfiguration): void;
  instructions: PluginAgents["contributeInstructions"];
}
