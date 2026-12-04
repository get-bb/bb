export const PROVIDER_ID = "server-agent";

export const providerDeclaration = {
  id: PROVIDER_ID,
  displayName: "Server agent",
  icon: "ComputerCloud",
  strings: {
    signInHint:
      "Sign in to a model provider under Settings, Plugins, Server agent.",
    expiredHint:
      "The sign-in has run out. Sign in again under Settings, Plugins, Server agent.",
    installUrl: "https://github.com/get-bb/bb",
  },
  maintenance: { health: false, usage: false, installation: false },
  capabilities: {
    supportsServiceTier: false,
    supportsNativeUserQuestion: false,
    fork: "none",
    supportsManualCompaction: false,
    supportsThreadArchive: false,
    supportsThreadRename: false,
    permissionModes: ["full"],
    reasoningLevels: ["none", "low", "medium", "high", "xhigh", "max"],
  },
  reasoningLevels: [
    { id: "none", label: "Off" },
    { id: "low", label: "Low" },
    { id: "medium", label: "Medium" },
    { id: "high", label: "High" },
    { id: "xhigh", label: "Extra high" },
    { id: "max", label: "Max" },
  ],
  composerActions: [],
  models: {},
} as const;
