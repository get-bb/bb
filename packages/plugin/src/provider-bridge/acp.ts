// For a provider whose agent speaks the Agent Client Protocol.
export {
  experimental_acpAgentProbeSchema as acpAgentProbeSchema,
  experimental_acpLaunchSpecSchema as acpLaunchSpecSchema,
  experimental_acpProviderBridge as acpProviderBridge,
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
