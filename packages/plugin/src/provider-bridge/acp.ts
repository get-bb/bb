import { experimental_acpProviderBridge } from "@get-bb/plugin-sdk/provider-bridge/acp";
import type { ProviderBridge } from "./index.js";

/** Export it as `providerBridge` from the `bb.host` entry. */
export const acpProviderBridge: ProviderBridge = experimental_acpProviderBridge;

// For a provider whose agent speaks the Agent Client Protocol.
export {
  experimental_acpAgentProbeSchema as acpAgentProbeSchema,
  experimental_acpLaunchSpecSchema as acpLaunchSpecSchema,
  experimental_probeAcpAgent as probeAcpAgent,
  experimental_registerAcpDialect as registerAcpDialect,
} from "@get-bb/plugin-sdk/provider-bridge/acp";
export type {
  AcpAgentModelCatalog,
  AcpAgentProbe,
  AcpAgentProbeRequest,
  AcpAgentProfile,
  AcpClassifiedToolCall,
  AcpClientRequestOutcome,
  AcpDelegationReport,
  AcpDialect,
  AcpLaunchSpec,
  AcpToolCallContent,
  AcpToolCallStatus,
  AcpToolCallUpdateEvent,
  AcpToolIdentity,
  AcpToolKind,
} from "@get-bb/plugin-sdk/provider-bridge/acp";
