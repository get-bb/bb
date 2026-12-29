import {
  Hosts,
  Interactions,
  Providers,
  Storage,
  System,
  Threads,
} from "@get-bb/plugin";
import { AiServices } from "@get-bb/plugin/experimental";
import { definePlugin } from "@get-bb/plugin/server";
import { UsageSources } from "@get-bb/plugins/provider-usage";
import { CodexAi } from "./src/ai/host-contract.js";
import { createCodexAiService } from "./src/ai-service.js";
import { registerAsyncQuestions } from "./src/async-questions.js";
import { codexExtensionKinds } from "./src/extension-kinds.js";
import { CODEX_NATIVE_ROOTS_DECLARATION } from "./src/native-roots.js";
import { UsageSource } from "./src/usage-contract.js";
import { createUsageSource } from "./src/usage-source.js";

export default definePlugin({
  inject: [CodexAi, Hosts, Interactions, Providers, Storage, System, Threads],
  optional: [AiServices, UsageSources],
  provides: [UsageSource],
  settings: {
    memoryEnabled: {
      type: "boolean",
      label: "Codex memory",
      description:
        "Allow Codex to recall existing memories and generate new memories from bb threads.",
      default: true,
      live: true,
    },
    subagentsDisabled: {
      type: "boolean",
      label: "Disable provider subagents",
      description:
        "Prevent Codex from starting native subagents so agents use bb for delegation.",
      default: false,
      live: true,
    },
  },
  apply(ctx) {
    const usage = createUsageSource(ctx);
    ctx.provide(UsageSource, usage);
    ctx.inject([UsageSources], (child) => {
      child.on("bb--provider-usage/list", usage.listResources);
      child.on("bb--provider-usage/read", usage.getResource);
    });
    ctx.inject([AiServices], ({ aiServices }) => {
      aiServices.register(createCodexAiService(ctx));
    });
    registerAsyncQuestions(ctx);

    ctx.providers.register({
      id: "codex",
      displayName: "Codex",
      icon: "./icons/codex.svg",
      strings: {
        signInHint: "Run `codex` on the machine to sign in.",
        expiredHint: "Your Codex session expired. Run `codex`, then reload.",
        installUrl: "https://developers.openai.com/codex/cli",
        brandPrefix: "GPT-",
      },
      models: { scope: "host" },
      ...CODEX_NATIVE_ROOTS_DECLARATION,
      maintenance: { health: true, usage: true, installation: true },
      capabilities: {
        supportsServiceTier: true,
        supportsNativeUserQuestion: false,
        fork: "checkpoint",
        supportsManualCompaction: true,
        supportsThreadArchive: true,
        supportsThreadRename: true,
        permissionModes: ["accept-edits", "auto", "full"],
        reasoningLevels: [
          "none",
          "low",
          "medium",
          "high",
          "xhigh",
          "max",
          "ultra",
        ],
      },
      reasoningLevels: [
        { id: "none", label: "None" },
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
        { id: "xhigh", label: "Extra High" },
        { id: "max", label: "Max" },
        {
          id: "ultra",
          label: "Ultra",
          description: "Max effort plus automatic task delegation.",
        },
        {
          id: "persistent",
          label: "Persistent",
          experimental_icon: "Infinity",
          description: "Keep working on long-running tasks",
        },
      ],
      serviceTiers: [
        { id: "default", label: "Default" },
        { id: "fast", label: "Fast" },
        {
          id: "ultrafast",
          label: "Ultrafast",
          experimental_icon: "provider-codex/ultrafast",
        },
      ],
      composerActions: ["plan", "goal"],
      internal_DO_NOT_USE_guidedSignIn: true,
      deriveProviderOptions(context) {
        return {
          memoryEnabled: context.settings.memoryEnabled !== false,
          providerSubagentsEnabled: context.settings.subagentsDisabled !== true,
        };
      },
      extensionKinds: codexExtensionKinds,
    });
  },
});
