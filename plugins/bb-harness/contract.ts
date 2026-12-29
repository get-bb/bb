import {
  defineService,
  local,
  type ServerBridgeHost,
  type ServerBridge,
} from "@get-bb/plugin";

export interface AgentProfile {
  instructions(threadId: string): Promise<string>;
  action?: {
    name: string;
    description: string;
    execute(threadId: string, text: string): Promise<string>;
  };
}
export const HarnessAgents = defineService("bb--harness/agents", {
  createBridge:
    local<(host: ServerBridgeHost, profile: AgentProfile) => ServerBridge>(),
});
