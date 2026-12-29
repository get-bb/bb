import { Hosts, Providers } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import { UsageSources } from "@get-bb/plugins/provider-usage";
import { CLAUDE_NATIVE_ROOTS_DECLARATION } from "./src/native-roots.js";
import { UsageSource } from "./src/usage-contract.js";
import { createUsageSource } from "./src/usage-source.js";

export default definePlugin({
  inject: [Hosts, Providers],
  optional: [UsageSources],
  provides: [UsageSource],
  settings: {
    memoryEnabled: {
      type: "boolean",
      label: "Claude Code memory",
      description:
        "Allow Claude Code to read and write its native auto-memory for bb threads.",
      default: true,
      live: true,
    },
    subagentsDisabled: {
      type: "boolean",
      label: "Disable provider subagents",
      description:
        "Hide Claude Code's native subagent tools so agents use bb for delegation. Changes restart Claude before the next turn, preserving the conversation.",
      default: false,
      live: true,
    },
    workflowsDisabled: {
      type: "boolean",
      label: "Disable Workflow tool",
      description: "Hide Claude Code's native Workflow tool for bb threads.",
      default: false,
      live: true,
    },
    disable1MContext: {
      type: "boolean",
      label: "Disable 1M context",
      description:
        "Disable the 1M-token context window for Claude Code threads. Applies on the next turn.",
      default: false,
      live: true,
    },
    chromeEnabled: {
      type: "boolean",
      label: "Claude in Chrome",
      description:
        "Start Claude Code with the Claude in Chrome browser tools. Needs the Chrome extension and a claude.ai login on the host.",
      default: false,
      live: true,
    },
    artifactsEnabled: {
      type: "boolean",
      label: "Claude Artifacts",
      description:
        "Give Claude Code its Artifact tools to read, publish, and edit claude.ai artifacts. Claude may publish private pages to claude.ai without asking. Needs a claude.ai login on the host. Applies on the next turn.",
      default: false,
      live: true,
    },
    sandboxEnabled: {
      type: "boolean",
      label: "Claude Code sandbox",
      description:
        "Run Bash commands in Claude Code's sandbox in Accept Edits and Approve for me modes. Turn off to use Claude Code's own command approvals and sandbox settings instead.",
      default: true,
      live: true,
    },
    fullAccessApprovalsEnabled: {
      type: "boolean",
      label: "Approvals in Full Access",
      description:
        "Show Claude Code's own approval prompts in Full Access: permissions.ask rules, PreToolUse hooks that answer ask, and Claude Code's built-in safety checks. Off approves every request, so unattended threads never wait. Applies on the next turn.",
      default: false,
      live: true,
    },
    commandDescriptionsEnabled: {
      type: "boolean",
      label: "Command descriptions",
      description:
        "Title Bash command rows with Claude's short description of the command instead of the command itself. Approval prompts still show the command. Takes effect from each thread's next message; existing rows keep their titles.",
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

    ctx.providers.register({
      id: "claude-code",
      displayName: "Claude Code",
      icon: "./icons/claude-code.svg",
      strings: {
        signInHint: "Run `claude` on the machine to sign in.",
        expiredHint: "Your Claude session expired. Run `claude`, then reload.",
        installUrl: "https://claude.com/claude-code",
        brandPrefix: "Claude ",
        planModeCopy:
          "Claude Code will plan without normal full-access execution.",
        iconTint: { light: "#D97757", dark: "#D97757" },
      },
      ...CLAUDE_NATIVE_ROOTS_DECLARATION,
      maintenance: { health: true, usage: true, installation: true },
      capabilities: {
        supportsServiceTier: true,
        supportsNativeUserQuestion: true,
        fork: "checkpoint",
        supportsManualCompaction: true,
        supportsThreadArchive: false,
        supportsThreadRename: false,
        permissionModes: ["accept-edits", "auto", "full"],
        reasoningLevels: ["low", "medium", "high", "xhigh", "ultracode", "max"],
      },
      reasoningLevels: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
        { id: "xhigh", label: "Extra High" },
        {
          id: "ultracode",
          label: "Ultracode",
          experimental_icon: "Sparkles",
          description:
            "Extra-high effort plus standing workflow orchestration.",
        },
        { id: "max", label: "Max" },
      ],
      serviceTiers: [
        { id: "default", label: "Default" },
        {
          id: "fast",
          label: "Fast",
          description:
            "Faster responses on supported Opus models at a higher cost per token.",
        },
      ],
      composerActions: ["plan"],
      completedTurnDisplay: "flat",
      internal_DO_NOT_USE_guidedSignIn: true,
      env: {
        passthrough: ["BB_CLAUDE_CODE_EXECUTABLE", "CLAUDE_CODE_OAUTH_TOKEN"],
      },
      models: { scope: "host" },
      deriveProviderOptions(context) {
        return {
          memoryEnabled: context.settings.memoryEnabled !== false,
          providerSubagentsEnabled: context.settings.subagentsDisabled !== true,
          workflowsEnabled: context.settings.workflowsDisabled !== true,
          chromeEnabled: context.settings.chromeEnabled === true,
          disable1MContext: context.settings.disable1MContext === true,
          artifactsEnabled: context.settings.artifactsEnabled === true,
          sandboxEnabled: context.settings.sandboxEnabled !== false,
          fullAccessApprovalsEnabled:
            context.settings.fullAccessApprovalsEnabled === true,
          commandDescriptionsEnabled:
            context.settings.commandDescriptionsEnabled === true,
          ...(context.promptMode === "plan"
            ? { claudeCodePermissionMode: "plan" }
            : {}),
        };
      },
    });
  },
});
