import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RETIRED_PLUGIN_SUCCESSORS } from "@bb/domain";

export interface BundledPluginDefinition {
  name: string;
  pluginId: string;
  autoInstall: boolean;
  defaultEnabled: boolean;
  buildsFromSource?: boolean;
}

export interface BundledPluginRegistration extends BundledPluginDefinition {
  rootDir: string;
}

interface ResolveBuiltinPluginRootPathArgs {
  moduleDir: string;
  name: string;
}

export const BUILTIN_PLUGINS_DIRECTORY_NAME = "builtin-plugins";

export const BUILTIN_PLUGIN_ID_PREFIX = "bb--";

const ACCOUNT_POOL_PARENT_URL_ENV = "BB_ACCOUNT_POOL_PARENT_URL";

export function accountPoolDefaultEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const value = env[ACCOUNT_POOL_PARENT_URL_ENV];
  return typeof value === "string" && value.length > 0;
}

const REPO_PLUGINS_DIRECTORY_NAME = "plugins";

export const BUILTIN_PLUGINS = [
  {
    name: "storage-retention",
    pluginId: "bb--storage-retention",
    defaultEnabled: false,
  },
  {
    name: "bb-guide",
    pluginId: "bb-guide",
    defaultEnabled: true,
  },
  {
    name: "account-pool",
    pluginId: "account-pool",
    defaultEnabled: accountPoolDefaultEnabled(),
  },
  {
    name: "ask-user-question",
    pluginId: "ask-user-question",
    defaultEnabled: false,
  },
  {
    name: "automations",
    pluginId: "automations",
    defaultEnabled: true,
  },
  {
    name: "bb-account",
    pluginId: "bb-account",
    defaultEnabled: true,
  },
  {
    name: "bb-ai",
    pluginId: "bb-ai",
    defaultEnabled: true,
  },
  {
    name: "connect",
    pluginId: "connect",
    defaultEnabled: true,
  },
  {
    name: "environment-project-checkout",
    pluginId: "environment-project-checkout",
    defaultEnabled: true,
  },
  {
    name: "environment-git-worktree",
    pluginId: "environment-git-worktree",
    defaultEnabled: true,
  },
  {
    name: "environment-personal-workspace",
    pluginId: "environment-personal-workspace",
    defaultEnabled: true,
  },
  {
    name: "custom-instructions",
    pluginId: "custom-instructions",
    defaultEnabled: true,
  },
  {
    name: "plugin-api-tester",
    pluginId: "plugin-api-tester",
    defaultEnabled: false,
  },
  {
    name: "inline-vis",
    pluginId: "inline-vis",
    defaultEnabled: true,
  },
  {
    name: "monaco-editor",
    pluginId: "monaco-editor",
    defaultEnabled: false,
  },
  {
    name: "pdf-preview",
    pluginId: "pdf-preview",
    defaultEnabled: true,
  },
  {
    name: "provider-codex",
    pluginId: "provider-codex",
    defaultEnabled: true,
  },
  {
    name: "provider-claude-code",
    pluginId: "provider-claude-code",
    defaultEnabled: true,
  },
  {
    name: "provider-pi",
    pluginId: "provider-pi",
    defaultEnabled: true,
  },
  {
    name: "bb-harness",
    pluginId: "bb--harness",
    defaultEnabled: true,
    buildsFromSource: true,
  },
  {
    name: "bots",
    pluginId: "bb--bots",
    defaultEnabled: true,
    buildsFromSource: true,
  },
  {
    name: "dots",
    pluginId: "bb--dots",
    defaultEnabled: true,
    buildsFromSource: true,
  },
  {
    name: "agent-chat",
    pluginId: "bb--agent-chat",
    defaultEnabled: true,
  },
  {
    name: "grok-bot",
    pluginId: "bb--grok-bot",
    defaultEnabled: true,
    buildsFromSource: true,
  },
  {
    name: "provider-usage",
    pluginId: "bb--provider-usage",
    defaultEnabled: true,
  },
  {
    name: "provider-acp",
    pluginId: "provider-acp",
    defaultEnabled: true,
  },
  {
    name: "keep-awake",
    pluginId: "keep-awake",
    defaultEnabled: true,
  },
  {
    name: "plugin-api-docs",
    pluginId: "plugin-api-docs",
    defaultEnabled: false,
  },
  {
    name: "provider-retry",
    pluginId: "provider-retry",
    defaultEnabled: true,
  },
  {
    name: "push-notifications",
    pluginId: "push-notifications",
    defaultEnabled: true,
  },
  {
    name: "ai-services",
    pluginId: "bb--ai-services",
    defaultEnabled: true,
  },
  {
    name: "git",
    pluginId: "bb--git",
    defaultEnabled: true,
  },
  {
    name: "github-pr-status",
    pluginId: "bb--github-pr-status",
    defaultEnabled: true,
  },
  {
    name: "secrets",
    pluginId: "secrets",
    defaultEnabled: true,
  },
  {
    name: "drafts",
    pluginId: "drafts",
    defaultEnabled: true,
  },
  {
    name: "thread-list",
    pluginId: "thread-list",
    defaultEnabled: true,
  },
  {
    name: "skills",
    pluginId: "bb--skills",
    defaultEnabled: true,
  },
  {
    name: "skills-marketplace",
    pluginId: "bb--skills-marketplace",
    defaultEnabled: true,
  },
  {
    name: "navigation",
    pluginId: "navigation",
    defaultEnabled: true,
  },
  {
    name: "prompt-history",
    pluginId: "bb--prompt-history",
    defaultEnabled: true,
  },
  {
    name: "prompt-library",
    pluginId: "bb--prompt-library",
    defaultEnabled: false,
  },
  {
    name: "mcp-gateway",
    pluginId: "bb--mcp-gateway",
    defaultEnabled: false,
  },
  {
    name: "mcp",
    pluginId: "bb--mcp",
    defaultEnabled: false,
  },
  {
    name: "scheduled-send",
    pluginId: "scheduled-send",
    defaultEnabled: true,
  },
  {
    name: "bulk-reply",
    pluginId: "bulk-reply",
    defaultEnabled: true,
  },
  {
    name: "share",
    pluginId: "bb--share",
    defaultEnabled: true,
  },
  {
    name: "agent-annotations",
    pluginId: "agent-annotations",
    defaultEnabled: false,
  },
  {
    name: "concurrency-limit",
    pluginId: "concurrency-limit",
    defaultEnabled: true,
  },
  {
    name: "side-chat",
    pluginId: "side-chat",
    defaultEnabled: true,
  },
  {
    name: "workflows",
    pluginId: "workflows",
    defaultEnabled: false,
  },
  {
    name: "composer",
    pluginId: "bb--composer",
    defaultEnabled: true,
  },
  {
    name: "local-network",
    pluginId: "bb--local-network",
    defaultEnabled: true,
  },
  {
    name: "terminals",
    pluginId: "bb--terminals",
    defaultEnabled: true,
  },
  {
    name: "github-star",
    pluginId: "bb--github-star",
    defaultEnabled: true,
  },
  {
    name: "server-switcher",
    pluginId: "bb--server-switcher",
    defaultEnabled: false,
  },
].map((plugin): BundledPluginDefinition => ({
  ...plugin,
  autoInstall: true,
}));

export const OFFICIAL_PLUGINS = [
  {
    name: "environment-modal-sandbox",
    pluginId: "environment-modal-sandbox",
    defaultEnabled: true,
  },
  {
    name: "browser-automation",
    pluginId: "browser-automation",
    defaultEnabled: false,
  },
  {
    name: "github",
    pluginId: "github",
    defaultEnabled: true,
  },
  {
    name: "docs",
    pluginId: "simple-notes",
    defaultEnabled: true,
  },
  {
    name: "memory",
    pluginId: "memory",
    defaultEnabled: true,
  },
  {
    name: "tasks",
    pluginId: "tasks",
    defaultEnabled: true,
  },
  {
    name: "task-dependencies",
    pluginId: "bb--task-dependencies",
    defaultEnabled: false,
  },
  {
    name: "theme-preview",
    pluginId: "theme-preview",
    defaultEnabled: true,
  },
  {
    name: "tailscale",
    pluginId: "bb--tailscale",
    defaultEnabled: true,
  },
].map((plugin): BundledPluginDefinition => ({
  ...plugin,
  autoInstall: false,
}));

export const BUNDLED_PLUGINS: readonly BundledPluginDefinition[] = [
  ...BUILTIN_PLUGINS,
  ...OFFICIAL_PLUGINS,
];

export interface RetiredBundledPlugin {
  pluginId: string;
  successorPluginId: string;
  carriedSettings: readonly string[];
}

const RETIRED_PLUGIN_CARRIED_SETTINGS: Readonly<
  Record<string, readonly string[]>
> = {
  "bb--provider-acp-next": ["customAgents"],
};

export const RETIRED_BUNDLED_PLUGINS: readonly RetiredBundledPlugin[] =
  Object.entries(RETIRED_PLUGIN_SUCCESSORS).map(
    ([pluginId, successorPluginId]) => ({
      pluginId,
      successorPluginId,
      carriedSettings: RETIRED_PLUGIN_CARRIED_SETTINGS[pluginId] ?? [],
    }),
  );

const builtinPluginsModuleDir = path.dirname(fileURLToPath(import.meta.url));

export function builtinPluginSource(name: string): string {
  return `builtin:${name}`;
}

export function resolveBuiltinPluginRootPathForModuleDir(
  args: ResolveBuiltinPluginRootPathArgs,
): string {
  const preparedCandidate = path.resolve(
    args.moduleDir,
    "../../../packages/bundled-plugins/dist",
    args.name,
  );
  if (existsSync(preparedCandidate)) return preparedCandidate;

  const packagedCandidate = path.resolve(
    args.moduleDir,
    BUILTIN_PLUGINS_DIRECTORY_NAME,
    args.name,
  );
  if (existsSync(packagedCandidate)) return packagedCandidate;

  const builtCheckoutCandidate = path.resolve(
    args.moduleDir,
    "../../..",
    REPO_PLUGINS_DIRECTORY_NAME,
    args.name,
  );
  if (existsSync(builtCheckoutCandidate)) return builtCheckoutCandidate;

  return path.resolve(
    args.moduleDir,
    "../../../../..",
    REPO_PLUGINS_DIRECTORY_NAME,
    args.name,
  );
}

export function resolveBuiltinPluginRootPath(name: string): string {
  return resolveBuiltinPluginRootPathForModuleDir({
    moduleDir: builtinPluginsModuleDir,
    name,
  });
}

export function listBundledPluginRegistrations(): BundledPluginRegistration[] {
  return BUNDLED_PLUGINS.map((plugin) => ({
    ...plugin,
    rootDir: resolveBuiltinPluginRootPath(plugin.name),
  }));
}
