import { ECHO_MODEL_ID } from "./echo-model.js";

export const PROVIDER_ID = "server-agent";

export const providerDeclaration = {
  id: PROVIDER_ID,
  displayName: "Server agent",
  icon: "Server",
  strings: {
    signInHint:
      "Nothing to sign in to yet: this agent answers with a scripted echo model.",
    expiredHint: "The echo model's sessions never expire.",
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
    permissionModes: ["accept-edits", "full"],
    reasoningLevels: ["medium"],
  },
  reasoningLevels: [{ id: "medium", label: "Medium" }],
  composerActions: [],
  models: {
    fallback: [
      {
        id: ECHO_MODEL_ID,
        displayName: "Echo",
        description:
          "A scripted model that needs no key: it repeats the message, and calls a tool when the message says /tool <name> <json>.",
        supportedReasoningEfforts: [
          { reasoningEffort: "medium", description: "Medium" },
        ],
        defaultReasoningEffort: "medium",
        isDefault: true,
      },
    ],
  },
} as const;
