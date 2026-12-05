export const PROVIDER_ID = "bb-harness";
export const EXPERIMENT_KEY = "bbHarness";
export const SDK_SKILL = "bb-sdk";

export const providerDeclaration = {
  id: PROVIDER_ID,
  displayName: "bb harness",
  icon: "./icons/bb.svg",
  strings: {
    signInHint:
      "Sign in to a model provider under Settings, Plugins, bb harness.",
    expiredHint:
      "The sign-in has run out. Sign in again under Settings, Plugins, bb harness.",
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
  experimental_activeTurnDisplay: "rollup",
  models: {},
} as const;
