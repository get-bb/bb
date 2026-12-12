import type {
  PluginAgentConfiguration,
  PluginAgentConfigurationContext,
  PluginAgents,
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
export interface Agents {
  tool<T>(definition: AgentTool<T>): void;
  configure(select: (session: AgentSession) => AgentConfiguration): void;
  instructions: PluginAgents["contributeInstructions"];
}
