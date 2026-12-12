import type {
  PluginAgentConfiguration,
  PluginAgentConfigurationContext,
  PluginAgents,
} from "@get-bb/plugin-sdk";

export type AgentSession = PluginAgentConfigurationContext;
export type AgentConfiguration = Partial<PluginAgentConfiguration>;
export interface Agents {
  configure(select: (session: AgentSession) => AgentConfiguration): void;
  instructions: PluginAgents["contributeInstructions"];
}
