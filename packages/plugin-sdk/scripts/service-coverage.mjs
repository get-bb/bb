import { attachLimitations } from "./service-limitations.mjs";
import { attachReviews } from "./service-reviews.mjs";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../..");
export const migrationReport = "scripts/plugin-sdk-migration-report.mjs";
export function serviceEntries(cwd = root) {
  return JSON.parse(
    execFileSync(process.execPath, [migrationReport, "--json"], {
      cwd,
      encoding: "utf8",
    }),
  ).entries;
}

const families = {
  service: {
    Threads: ["bb.sdk.threads"],
    StorageKv: ["bb.storage.kv"],
    Interactions: ["bb.sdk.threads.interactions", "bb.ui.requestInput"],
    Mentions: ["bb.ui.registerMentionProvider"],
    Projects: ["bb.sdk.projects"],
    Environments: ["bb.sdk.environments"],
    Hosts: ["bb.sdk.hosts"],
    Files: ["bb.sdk.files"],
    Providers: ["bb.sdk.providers"],
    Skills: ["bb.sdk.skills"],
    Terminals: ["bb.sdk.terminals"],
    System: ["bb.sdk.system"],
    Workspace: [
      "bb.sdk.theme",
      "bb.sdk.threadSections",
      "bb.sdk.experimental_promptHistory",
    ],
    ThreadOverview: ["bb.sdk.status"],
    Guide: ["bb.sdk.guide"],
    AgentContributions: ["bb.agents"],
    ProviderContributions: ["bb.providers"],
    ModelContributions: ["bb.experimental_aiServices"],
    MachineProviders: ["bb.experimental_machines"],
    EnvironmentProviders: ["bb.experimental_environments"],
    AppSlots: [
      "app.slots",
      "app.commands",
      "app.composer",
      "app.experimental_icons",
      "app.experimental_sidebarFooter",
    ],
    Registry: ["bb.sdk.plugins.experimental_discoverRpc"],
  },
  binding: {
    Background: ["bb.background"],
    Cli: ["bb.cli"],
    Install: ["bb.onInstall"],
    Storage: ["bb.storage"],
    Http: ["bb.http"],
    Server: ["bb.server"],
    ResourceChanges: ["bb.sdk.subscribe"],
    ProducerLifetime: ["bb.rpc.experimental_whileWatched"],
    WorkerPaths: ["host.experimental_paths"],
    WorkerChanges: ["host.experimental_watch", "host.experimental_emitSignal"],
    DeclaredEvents: ["bb.realtime.publish"],
    AppLifetime: ["app.contentScripts"],
  },
  review: {
    "Review desktop ownership and disclosure": [
      "bb.sdk.experimental_desktopBrowsers",
    ],
    "Review server access contributions": ["bb.experimental_serverAccess"],
    "Review cross-provider machine state": [
      "bb.experimental_machines.getResource",
    ],
    "V1 setup and plugin-owned settings UI": ["bb.status"],
    "No global flush; refresh owned state": [
      "bb.rpc.experimental_invalidateAll",
    ],
    "Keep sign-in and recovery in kernel": [
      "bb.sdk.experimental_access",
      "bb.sdk.experimental_server",
      "bb.sdk.hosts.createJoinCode",
      "bb.sdk.hosts.experimental_deleteOldServerCopy",
    ],
    "Review whole-thread backup and recovery": [
      "bb.sdk.threads.experimental_export",
      "bb.sdk.threads.experimental_import",
    ],
    "Separate owner controls from plugin reads": [
      "bb.sdk.plugins",
      "bb.sdk.system.reloadConfig",
      "bb.sdk.system.updateGeneralSettings",
      "bb.sdk.system.updateExperiments",
      "bb.sdk.hosts.experimental_reconnect",
      "bb.sdk.providers.setEnabled",
      "bb.sdk.hosts.experimental_getEnrollmentCommand",
      "bb.sdk.projects.machineEnvironment",
      "bb.sdk.projects.setMachineEnvironmentVariable",
      "bb.sdk.projects.deleteMachineEnvironmentVariable",
      "bb.sdk.projects.replaceMachineEnvironment",
      "bb.sdk.system.machineEnvironment",
      "bb.sdk.system.setMachineEnvironmentVariable",
      "bb.sdk.system.deleteMachineEnvironmentVariable",
      "bb.sdk.system.replaceMachineEnvironment",
    ],
    "Review shared server file access": ["bb.server.experimental_dataDir"],
    "Do not expose private telemetry": [
      "bb.sdk.system.experimental_recordTelemetryEvent",
    ],
    "Check experimental feature ownership": ["bb.experimental_experiment"],
    "Review tunnel ownership": [
      "bb.hosts",
      "bb.server.experimental_tunnelMarker",
    ],
  },
};

const proposed = Object.entries(families)
  .flatMap(([kind, groups]) =>
    Object.entries(groups).flatMap(([target, prefixes]) =>
      prefixes.map((prefix) => ({ prefix, target, kind })),
    ),
  )
  .sort((a, b) => b.prefix.length - a.prefix.length);

const worker = "packages/plugin/test/host.test.ts";
const installed = "apps/server/test/services/plugins/plugin-sdk.test.ts";
const dispatch = "apps/server/test/threads/dispatch-hooks.test.ts";
const workspace = "tests/integration/fake/project-workspace.test.ts";
const projects = "tests/integration/fake/projects.test.ts";
const history = "apps/server/test/public/public-prompt-history-list.test.ts";
const files = "tests/integration/fake/files.test.ts";
const providerRouting = "apps/server/test/system/provider-routing.test.ts";
const children = "tests/integration/fake/thread-children.test.ts";
const outlets = "apps/app/src/lib/installed-service-apps.test.tsx";
const sessions =
  "apps/server/test/services/plugins/plugin-agent-contributions.test.ts";
const tools = "tests/integration/fake/workflow-worker.test.ts";
const cascade = "apps/server/test/public/public-thread-cascade.test.ts";
const restoration =
  "apps/server/test/threads/thread-environment-restore.test.ts";
const panels = "apps/server/test/public/public-thread-tabs.test.ts";
const directory = "apps/server/test/public/public-thread-directory.test.ts";
const queue = "apps/server/test/threads/queued-message-update.test.ts";
const retries = "apps/server/test/threads/turn-failed-retry.test.ts";
const tasks = "tests/integration/fake/task-dependencies.test.ts";

const interactions =
  "apps/server/test/public/public-thread-interactions.test.ts";
const skills = "tests/integration/fake/skills.test.ts";
const proofs = [
  [
    "binding",
    "Context.log",
    ["bb.log.debug", "bb.log.info", "bb.log.warn", "bb.log.error"],
    installed,
  ],
  [
    "binding",
    "StorageFiles.directory",
    ["bb.storage.experimental_directory"],
    installed,
  ],
  [
    "binding",
    "ServerUrls",
    ["bb.server.experimental_appUrl", "bb.server.loopbackBaseUrl"],
    installed,
  ],
  [
    "binding",
    "WorkerPaths",
    ["host.experimental_paths.dataDir", "host.experimental_paths.tempDir"],
    "tests/integration/fake/machine-services.test.ts",
  ],
  [
    "binding",
    "HostCaller.watch",
    ["host.experimental_watch"],
    "tests/integration/fake/machine-services.test.ts",
  ],
  [
    "binding",
    "Machine events",
    ["host.experimental_emitSignal"],
    "tests/integration/fake/machine-services.test.ts",
  ],
  [
    "service",
    "Mentions.register",
    ["bb.ui.registerMentionProvider"],
    "apps/server/test/services/plugins/plugin-mention-providers.test.ts",
  ],
  [
    "service",
    "ModelContributions.register",
    ["bb.experimental_aiServices.register"],
    "apps/server/test/services/plugins/plugin-ai-services.test.ts",
  ],
  [
    "binding",
    "Http.route",
    ["bb.http.route", "bb.http.experimental_caller"],
    "apps/server/test/services/plugins/plugin-wire.test.ts",
  ],
  [
    "binding",
    "Http.websocket",
    ["bb.http.experimental_websocket"],
    "apps/server/test/services/plugins/plugin-wire.test.ts",
  ],
  ["binding", "PluginLifecycle.install", ["bb.onInstall"], installed],
  [
    "binding",
    "Cli",
    ["bb.cli.register"],
    "tests/integration/fake/keep-awake-services.test.ts",
  ],
  [
    "binding",
    "Background",
    ["bb.background.service", "bb.background.schedule"],
    "apps/server/test/services/plugins/plugin-background.test.ts",
  ],
  [
    "service",
    "Interactions",
    [
      "bb.sdk.threads.interactions.list",
      "bb.sdk.threads.interactions.get",
      "bb.sdk.threads.interactions.resolve",
      "bb.sdk.threads.interactions.respond",
      "bb.sdk.threads.interactions.cancel",
    ],
    interactions,
  ],
  ["service", "InteractionForms.request", ["bb.ui.requestInput"], interactions],
  [
    "service",
    "Terminals",
    [
      "bb.sdk.terminals.list",
      "bb.sdk.terminals.create",
      "bb.sdk.terminals.get",
      "bb.sdk.terminals.rename",
      "bb.sdk.terminals.resize",
      "bb.sdk.terminals.input",
      "bb.sdk.terminals.output",
      "bb.sdk.terminals.restart",
      "bb.sdk.terminals.close",
    ],
    "apps/server/test/public/public-terminals.test.ts",
  ],
  ["service", "Skills.list", ["bb.sdk.skills.list"], skills],
  ["service", "Skills.files", ["bb.sdk.skills.listFiles"], skills],
  ["service", "Skills.read", ["bb.sdk.skills.getContent"], skills],
  ["service", "Skills.update", ["bb.sdk.skills.update"], skills],
  ["service", "Skills.remove", ["bb.sdk.skills.remove"], skills],
  [
    "service",
    "SkillRegistry",
    [
      "bb.sdk.skills.registry.search",
      "bb.sdk.skills.registry.entries",
      "bb.sdk.skills.registry.get",
      "bb.sdk.skills.registry.detail",
      "bb.sdk.skills.registry.repositoryStars",
      "bb.sdk.skills.registry.install",
    ],
    installed,
  ],
  ["service", "Agents.tool", ["bb.agents.registerTool"], tools, "partial"],
  ["service", "AgentSessions.configure", ["bb.agents.configure"], sessions],
  [
    "service",
    "AgentInstructions.section",
    ["bb.agents.contributeInstructions"],
    sessions,
  ],
  [
    "service",
    "AgentServers.servers",
    ["bb.agents.experimental_contributeMcpServers"],
    sessions,
  ],
  [
    "service",
    "AgentSources.register",
    ["bb.agents.experimental_registerToolSource"],
    sessions,
  ],
  ["binding", "Context.pluginId", ["bb.pluginId"], installed],
  ["binding", "Context.effect", ["bb.onDispose"], installed],
  ["binding", "Context.settings", ["bb.settings.define"], installed, "partial"],
  [
    "binding",
    "HostCaller.retainWorker",
    ["host.experimental_retainWorker"],
    worker,
  ],
  [
    "binding",
    "Worker and call lifetimes",
    ["host.lifecycle.signal", "host.signal"],
    worker,
  ],
  [
    "binding",
    "Host-first invocation",
    ["bb.hosts.experimental_client"],
    "tests/integration/fake/machine-services.test.ts",
    "partial",
  ],
  [
    "binding",
    "State.whileObserved",
    ["bb.rpc.experimental_whileWatched"],
    installed,
  ],
  ["binding", "Resource changes", ["bb.sdk.subscribe"], installed],
  ["binding", "Declared events", ["bb.realtime.publish"], installed],
  ["binding", "Context.provide", ["bb.rpc.register"], tasks, "partial"],
  [
    "binding",
    "Contract injection",
    ["bb.sdk.plugins.callRpc"],
    tasks,
    "partial",
  ],
  [
    "binding",
    "State refresh",
    ["bb.rpc.experimental_invalidate"],
    tasks,
    "partial",
  ],
  [
    "binding",
    "Lifecycle snapshots",
    ["bb.events.on"],
    "apps/server/test/services/plugins/plugin-thread-events.test.ts",
  ],
  [
    "service",
    "InteractionView.form",
    ["app.slots.pendingInteraction"],
    outlets,
  ],
  [
    "service",
    "EnvironmentInputView.environmentInputs",
    ["app.slots.experimental_environmentProviderInputs"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
  ],
  [
    "service",
    "MachineInputView.machineInputs",
    ["app.slots.experimental_machineProviderInputs"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
  ],
  [
    "service",
    "Pages.page",
    ["app.slots.navPanel"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
    "partial",
  ],
  [
    "service",
    "NewThreadPanels.newPanel",
    ["app.slots.experimental_newThreadPanelAction"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
    "partial",
  ],
  [
    "service",
    "BrowserToolbar.toolbarItem",
    ["app.slots.experimental_browserToolbarAction"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
    "partial",
  ],
  [
    "service",
    "ThreadLists.threadList",
    ["app.slots.experimental_threadList"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
    "partial",
  ],
  [
    "service",
    "ThreadRows.rowMetadata",
    ["app.slots.experimental_threadRowMetadata"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
    "partial",
  ],
  [
    "service",
    "SidebarNavigation.navigation",
    ["app.slots.experimental_sidebarNavigation"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
    "partial",
  ],
  [
    "service",
    "ThreadContext.contextItem",
    ["app.slots.experimental_threadContextItem"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
    "partial",
  ],
  [
    "service",
    "ThreadContext.segment",
    ["app.slots.experimental_threadContextSegment"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
    "partial",
  ],
  [
    "service",
    "TimelineViews.timeline",
    ["app.slots.experimental_timelineRenderer"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
    "partial",
  ],
  [
    "service",
    "ThreadMenus.register",
    ["app.slots.experimental_threadAction"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
    "partial",
  ],
  [
    "service",
    "MessageMenus.register",
    ["app.slots.messageAction"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
    "partial",
  ],
  [
    "service",
    "SidebarFooter.register / disclosure / control",
    ["app.experimental_sidebarFooter.register"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
    "partial",
  ],
  [
    "service",
    "SidebarFooter.register",
    ["app.slots.sidebarFooterAction"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
    "partial",
  ],
  [
    "service",
    "ComposerFrames.frame",
    ["app.slots.experimental_composer"],
    "apps/app/src/components/promptbox/composer-contract.test.tsx",
    "partial",
  ],
  [
    "service",
    "FileOpeners.file",
    ["app.slots.fileOpener"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
  ],
  [
    "service",
    "FenceRenderers.fence",
    ["app.slots.experimental_codeFenceRenderer"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
  ],
  [
    "service",
    "CodeRenderers.code",
    ["app.slots.experimental_sourceCodeRenderer"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
  ],
  [
    "service",
    "DiffRenderers.diff",
    ["app.slots.experimental_diffRenderer"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
  ],
  [
    "service",
    "SettingsView.section / panel",
    ["app.slots.settingsSection"],
    "apps/app/src/components/plugin/ServiceApps.test.tsx",
  ],
  [
    "service",
    "ThreadView.banner",
    ["app.composer.customize"],
    outlets,
    "partial",
  ],
  [
    "service",
    "ThreadView.directive",
    ["app.slots.messageDirective"],
    outlets,
    "partial",
  ],
  [
    "service",
    "ThreadView.actionTab",
    ["app.slots.experimental_tab"],
    outlets,
    "partial",
  ],
  ["binding", "Storage.sqlite", ["bb.storage.database"], installed, "partial"],
  ["binding", "Storage.sqlite", ["bb.storage.migrate"], installed],
  [
    "service",
    "StorageKv",
    [
      "bb.storage.kv.get",
      "bb.storage.kv.set",
      "bb.storage.kv.list",
      "bb.storage.kv.delete",
    ],
    installed,
  ],
  [
    "service",
    "EnvironmentDirectory",
    ["bb.sdk.environments.get", "bb.sdk.environments.list"],
    directory,
  ],
  [
    "service",
    "FileBrowser",
    ["bb.sdk.files.read", "bb.sdk.files.list", "bb.sdk.files.listPaths"],
    files,
  ],
  [
    "service",
    "FileEdits",
    [
      "bb.sdk.files.write",
      "bb.sdk.files.mkdir",
      "bb.sdk.files.move",
      "bb.sdk.files.remove",
    ],
    files,
  ],
  ["service", "FilePreviews.create", ["bb.sdk.files.createPreview"], files],
  [
    "service",
    "ProjectWorkspace",
    [
      "bb.sdk.projects.files",
      "bb.sdk.projects.paths",
      "bb.sdk.projects.fileContent",
      "bb.sdk.projects.commands",
      "bb.sdk.projects.branches",
    ],
    workspace,
  ],
  [
    "service",
    "ProjectExecution",
    [
      "bb.sdk.projects.defaultExecutionOptions",
      "bb.sdk.projects.newThreadExecution",
    ],
    workspace,
  ],
  [
    "service",
    "ProjectAttachments",
    [
      "bb.sdk.projects.attachments.upload",
      "bb.sdk.projects.attachments.read",
      "bb.sdk.projects.attachments.copy",
    ],
    workspace,
  ],
  [
    "service",
    "RecentPrompts.forProject",
    ["bb.sdk.projects.promptHistory"],
    history,
  ],
  [
    "service",
    "RecentPrompts.forThread",
    ["bb.sdk.threads.promptHistory"],
    history,
  ],
  [
    "service",
    "PromptHistory.list",
    ["bb.sdk.experimental_promptHistory.list"],
    history,
  ],
  [
    "service",
    "ThreadSections",
    [
      "bb.sdk.threadSections.create",
      "bb.sdk.threadSections.delete",
      "bb.sdk.threadSections.list",
      "bb.sdk.threadSections.update",
    ],
    history,
  ],
  ["service", "Projects.get", ["bb.sdk.projects.get"], projects],
  [
    "service",
    "Projects.list / ThreadDirectory.projects",
    ["bb.sdk.projects.list"],
    directory,
  ],
  [
    "service",
    "ProjectEdits",
    [
      "bb.sdk.projects.create",
      "bb.sdk.projects.delete",
      "bb.sdk.projects.reorder",
    ],
    projects,
  ],
  ["service", "ProjectEdits.rename", ["bb.sdk.projects.update"], projects],
  [
    "service",
    "ProjectSources",
    [
      "bb.sdk.projects.sources.add",
      "bb.sdk.projects.sources.update",
      "bb.sdk.projects.sources.delete",
      "bb.sdk.projects.sources.experimental_folders.list",
      "bb.sdk.projects.sources.experimental_folders.add",
      "bb.sdk.projects.sources.experimental_folders.update",
      "bb.sdk.projects.sources.experimental_folders.remove",
    ],
    projects,
  ],
  [
    "service",
    "ProviderDirectory.list",
    ["bb.sdk.providers.list"],
    providerRouting,
  ],
  [
    "service",
    "ProviderPicker.models",
    ["bb.sdk.providers.models", "bb.sdk.system.executionOptions"],
    providerRouting,
  ],
  [
    "service",
    "ProviderDirectory.catalog",
    ["bb.sdk.providers.catalog"],
    "apps/server/test/system/provider-management.test.ts",
  ],
  [
    "service",
    "HostDirectory",
    ["bb.sdk.hosts.get", "bb.sdk.hosts.list"],
    directory,
  ],
  [
    "service",
    "ThreadDirectory",
    [
      "bb.sdk.threads.list",
      "bb.sdk.threads.listRunning",
      "bb.sdk.threads.count",
      "bb.sdk.threads.resolveMentions",
      "bb.sdk.threads.sidebarPage",
      "bb.sdk.projects.sidebarBootstrap",
    ],
    directory,
  ],
  [
    "service",
    "ThreadTimeline",
    ["bb.sdk.threads.timeline", "bb.sdk.threads.timelineTurnSummaryDetails"],
    "apps/server/test/public/public-thread-timeline-scrollback.test.ts",
  ],
  [
    "service",
    "ThreadHead",
    ["bb.sdk.threads.experimental_headState"],
    "apps/server/test/public/public-thread-timeline-scrollback.test.ts",
  ],
  [
    "service",
    "ThreadTitles.regenerate",
    ["bb.sdk.threads.experimental_regenerateTitle"],
    "apps/server/test/threads/thread-title-regeneration.test.ts",
  ],
  [
    "service",
    "EnvironmentWorkspace",
    ["bb.sdk.environments.paths", "bb.sdk.environments.experimental_repos"],
    "apps/server/test/public/public-environment-repos.test.ts",
  ],
  [
    "service",
    "EnvironmentEdits.update",
    ["bb.sdk.environments.update"],
    "apps/server/test/public/public-environment-repos.test.ts",
  ],
  [
    "service",
    "EnvironmentCommits.commit",
    ["bb.sdk.environments.commit"],
    "apps/server/test/ai/commit-message.test.ts",
  ],
  [
    "service",
    "EnvironmentProviders.register / compose",
    ["bb.experimental_environments.register"],
    "apps/server/test/environments/create-steps.test.ts",
    "partial",
  ],
  [
    "service",
    "EnvironmentProviders.recheck",
    ["bb.experimental_environments.recheck"],
    "apps/server/test/threads/environment-providers.test.ts",
  ],
  [
    "service",
    "EnvironmentOptions.providers",
    ["bb.sdk.environments.listProviders"],
    "apps/server/test/environments/environment-holds.test.ts",
  ],
  [
    "service",
    "EnvironmentProvisioning.create",
    ["bb.sdk.environments.experimental_create"],
    "apps/server/test/environments/environment-holds.test.ts",
  ],
  [
    "service",
    "EnvironmentRemoval.cleanup",
    ["bb.sdk.environments.experimental_cleanup"],
    "apps/server/test/environments/environment-holds.test.ts",
  ],
  [
    "service",
    "EnvironmentArchive.archiveThreads",
    ["bb.sdk.environments.archiveThreads"],
    "apps/server/test/public/public-environments.test.ts",
  ],
  [
    "service",
    "EnvironmentRemoval.delete",
    ["bb.sdk.environments.delete"],
    "apps/server/test/public/public-environments.test.ts",
  ],
  [
    "service",
    "HostWorkspace",
    [
      "bb.sdk.hosts.directory",
      "bb.sdk.hosts.cloneDefaultPath",
      "bb.sdk.hosts.experimental_discoverRepos",
      "bb.sdk.hosts.pathsExist",
    ],
    "apps/server/test/public/public-host-discovered-repos.test.ts",
  ],
  [
    "service",
    "HostPicker.pickFolder",
    ["bb.sdk.hosts.pickFolder"],
    "apps/server/test/public/public-host-discovered-repos.test.ts",
  ],
  [
    "service",
    "HostLabels.update",
    ["bb.sdk.hosts.update"],
    "apps/server/test/public/public-host-discovered-repos.test.ts",
  ],
  [
    "service",
    "ProviderTools.status",
    ["bb.sdk.hosts.providerCliStatus"],
    "apps/server/test/public/public-provider-installations.test.ts",
  ],
  [
    "service",
    "ToolJobs",
    [
      "bb.sdk.hosts.experimental_providerCliInstallJobs.get",
      "bb.sdk.hosts.experimental_providerCliInstallJobs.list",
      "bb.sdk.hosts.experimental_providerCliInstallJobs.wait",
    ],
    "apps/server/test/public/public-provider-installations.test.ts",
  ],
  [
    "service",
    "ToolInstaller",
    [
      "bb.sdk.hosts.installProviderCli",
      "bb.sdk.hosts.experimental_startProviderCliInstall",
    ],
    "apps/server/test/public/public-provider-installations.test.ts",
  ],
  [
    "service",
    "HomeView.homeSection",
    ["app.slots.homepageSection"],
    "apps/app/src/lib/installed-service-apps.test.tsx",
  ],
  [
    "service",
    "AppOverlays.overlay",
    ["app.slots.experimental_appOverlay"],
    "apps/app/src/lib/installed-service-apps.test.tsx",
  ],
  [
    "service",
    "MessageLabels.messageLabel",
    ["app.slots.experimental_messageMetadata"],
    "apps/app/src/lib/installed-service-apps.test.tsx",
  ],
  [
    "service",
    "ThreadDetails.infoRow",
    ["app.slots.experimental_threadInfoRow"],
    "apps/app/src/lib/installed-service-apps.test.tsx",
  ],
  [
    "service",
    "ThreadDetails.infoSection",
    ["app.slots.experimental_threadInfoSection"],
    "apps/app/src/lib/installed-service-apps.test.tsx",
  ],
  [
    "service",
    "ThreadDetails.headerRow",
    ["app.slots.experimental_threadHeaderRow"],
    "apps/app/src/lib/installed-service-apps.test.tsx",
  ],
  [
    "service",
    "ThreadDetails.headerTitle",
    ["app.slots.experimental_threadHeaderTitle"],
    "apps/app/src/lib/installed-service-apps.test.tsx",
  ],
  [
    "service",
    "ThreadDetails.rail",
    ["app.slots.experimental_threadRail"],
    "apps/app/src/lib/installed-service-apps.test.tsx",
  ],
  [
    "service",
    "ThreadDetails.railOutline",
    ["app.slots.experimental_threadRailOutline"],
    "apps/app/src/lib/installed-service-apps.test.tsx",
  ],
  [
    "service",
    "ThreadDetails.cardRow",
    ["app.slots.experimental_threadContextCardRow"],
    "apps/app/src/lib/installed-service-apps.test.tsx",
  ],
  [
    "service",
    "ThreadDetails.cardSection",
    ["app.slots.experimental_threadContextCardSection"],
    "apps/app/src/lib/installed-service-apps.test.tsx",
  ],
  [
    "service",
    "AppIcons.glyph",
    ["app.experimental_icons.register"],
    "apps/app/src/lib/installed-service-apps.test.tsx",
  ],
  [
    "service",
    "ProviderIcons",
    ["app.slots.experimental_providerIcon"],
    "apps/app/src/lib/installed-service-apps.test.tsx",
  ],
  [
    "binding",
    "Context.effect / ThreadDecorations",
    ["app.contentScripts.register"],
    outlets,
    "partial",
  ],
  [
    "service",
    "AppCommands.register",
    ["app.commands.register", "app.slots.commandPaletteAction"],
    "apps/app/src/lib/installed-service-apps.test.tsx",
    "partial",
  ],
  [
    "service",
    "ComposerCommands.register",
    ["app.composer.experimental_registerCommand"],
    "apps/app/src/lib/installed-service-apps.test.tsx",
    "partial",
  ],
  [
    "service",
    "UsageSources",
    ["bb.sdk.plugins.experimental_discoverRpc"],
    "tests/integration/fake/usage-registry.test.ts",
    "partial",
  ],
  [
    "service",
    "MachineProviders.register",
    ["bb.experimental_machines.register"],
    "apps/server/test/services/machines/provider-orchestration.test.ts",
    "partial",
  ],
  [
    "service",
    "MachineBootstrap.connect",
    ["bb.experimental_machines.bootstrap"],
    "apps/server/test/services/machines/provider-orchestration.test.ts",
    "partial",
  ],
  [
    "service",
    "MachineOptions.providers",
    ["bb.sdk.hosts.experimental_listProviders"],
    "apps/server/test/services/machines/provider-orchestration.test.ts",
  ],
  [
    "service",
    "MachineProvisioning.create",
    ["bb.sdk.hosts.experimental_create"],
    "apps/server/test/services/machines/provider-orchestration.test.ts",
  ],
  [
    "service",
    "MachinePower",
    [
      "bb.sdk.hosts.experimental_suspend",
      "bb.sdk.hosts.experimental_resume",
      "bb.sdk.hosts.experimental_reconcile",
    ],
    "apps/server/test/services/machines/provider-orchestration.test.ts",
  ],
  [
    "service",
    "MachineUpdates.retry",
    ["bb.sdk.hosts.retryUpdate"],
    "apps/server/test/public/public-host-management.test.ts",
  ],
  [
    "service",
    "MachineRemoval and MachineForceRemoval",
    ["bb.sdk.hosts.delete"],
    "apps/server/test/services/machines/force-removal.test.ts",
  ],
  [
    "service",
    "MachineRemoval.retryCleanup",
    ["bb.sdk.hosts.experimental_retryCleanup"],
    "apps/server/test/services/machines/force-removal.test.ts",
  ],
  [
    "service",
    "Themes",
    ["bb.sdk.theme.get", "bb.sdk.theme.catalog", "bb.sdk.theme.resolve"],
    "apps/server/test/system/appearance.test.ts",
  ],
  [
    "service",
    "ThemeSelection.set",
    ["bb.sdk.theme.set"],
    "apps/server/test/system/appearance.test.ts",
  ],
  [
    "service",
    "Guide.render",
    ["bb.sdk.guide.render"],
    "apps/server/test/system/appearance.test.ts",
  ],
  [
    "service",
    "Preferences.list",
    ["bb.sdk.system.uiPreferences.list"],
    "apps/server/test/public/public-ui-preferences.test.ts",
  ],
  [
    "service",
    "PreferenceEdits",
    ["bb.sdk.system.uiPreferences.set", "bb.sdk.system.uiPreferences.reset"],
    "apps/server/test/public/public-ui-preferences.test.ts",
  ],
  ["service", "ThreadOverview.get", ["bb.sdk.status.get"], directory],
  [
    "service",
    "WorkspaceActivity",
    ["bb.sdk.system.attention", "bb.sdk.system.quitStatus"],
    directory,
  ],
  [
    "service",
    "Releases",
    [
      "bb.sdk.system.version",
      "bb.sdk.system.mobileAppReleases",
      "bb.sdk.system.mobileAppDownloads",
    ],
    "apps/server/test/app/mobile-app-releases.test.ts",
  ],
  [
    "service",
    "AppUpdates.check",
    ["bb.sdk.system.appUpdate"],
    "apps/server/test/public/public-system-app-update.test.ts",
  ],
  [
    "service",
    "AppUpgrade.apply",
    ["bb.sdk.system.applyAppUpdate"],
    "apps/server/test/public/public-system-app-update.test.ts",
  ],
  [
    "service",
    "UpdateResults.acknowledge",
    ["bb.sdk.system.acknowledgeAppUpdate"],
    "apps/server/test/public/public-system-app-update.test.ts",
  ],
  [
    "service",
    "UpdateSchedule",
    [
      "bb.sdk.system.experimental_scheduleAppUpdate",
      "bb.sdk.system.experimental_cancelScheduledAppUpdate",
      "bb.sdk.system.experimental_setAppUpdateAuto",
    ],
    "apps/server/test/public/public-system-app-update.test.ts",
  ],
  [
    "service",
    "CliChecks.command",
    ["bb.sdk.system.experimental_cliCommand"],
    "apps/server/test/public/public-system-cli-command.test.ts",
  ],
  [
    "service",
    "CliCommand",
    [
      "bb.sdk.system.experimental_installCliCommand",
      "bb.sdk.system.experimental_removeCliCommand",
    ],
    "apps/server/test/public/public-system-cli-command.test.ts",
  ],
  [
    "service",
    "CliChecks.skills",
    ["bb.sdk.system.cliSkillsStatus"],
    "apps/server/test/system/install-cli-skills.test.ts",
  ],
  [
    "service",
    "CliSkills.install",
    ["bb.sdk.system.installCliSkills"],
    "apps/server/test/system/install-cli-skills.test.ts",
  ],
  [
    "service",
    "ProviderUsage.limits",
    ["bb.sdk.system.usageLimits"],
    "apps/server/test/public/public-system-usage-limits.test.ts",
    "partial",
  ],
  [
    "service",
    "HostProviders.register / ServerProviders.register",
    ["bb.providers.register"],
    "apps/server/test/services/plugins/plugin-provider-registration.test.ts",
    "partial",
  ],
  [
    "service",
    "ProviderEnvironment.entries",
    ["bb.providers.experimental_contributeEnv"],
    sessions,
  ],
  [
    "service",
    "ProviderEnvironmentHealth.check",
    ["bb.providers.experimental_contributeEnvHealth"],
    "apps/server/test/system/provider-states.test.ts",
  ],
  [
    "service",
    "ProviderReadiness.states",
    ["bb.sdk.system.providerStates"],
    "apps/server/test/system/provider-states.test.ts",
    "partial",
  ],
  [
    "service",
    "Keyboard.layout",
    ["bb.sdk.system.config"],
    "apps/server/test/system/app-keybindings.test.ts",
    "partial",
  ],
  [
    "service",
    "KeyboardEdits.replace",
    ["bb.sdk.system.updateKeyboardSettings"],
    "apps/server/test/system/app-keybindings.test.ts",
  ],
  ["service", "ThreadSearch", ["bb.sdk.threads.search"], directory],
  [
    "service",
    "ThreadMarkers",
    [
      "bb.sdk.threads.pin",
      "bb.sdk.threads.unpin",
      "bb.sdk.threads.reorderPinned",
      "bb.sdk.threads.markRead",
      "bb.sdk.threads.markUnread",
    ],
    directory,
  ],
  [
    "service",
    "ThreadDelivery",
    ["bb.sdk.threads.defaultExecutionOptions", "bb.sdk.threads.retry"],
    retries,
  ],
  [
    "service",
    "ThreadTree",
    [
      "bb.sdk.threads.experimental_listAncestors",
      "bb.sdk.threads.experimental_listDescendants",
      "bb.sdk.threads.experimental_listCascade",
      "bb.sdk.threads.childSummary",
    ],
    cascade,
  ],
  [
    "service",
    "ThreadMetadata",
    [
      "bb.sdk.threads.experimental_listPluginMetadata",
      "bb.sdk.threads.updatePluginMetadata",
    ],
    "apps/server/test/public/public-thread-plugin-metadata.test.ts",
    "partial",
  ],
  [
    "service",
    "Threads.metadata",
    ["bb.sdk.threads.getPluginMetadata"],
    children,
    "partial",
  ],
  [
    "service",
    "ThreadCreation",
    ["bb.sdk.threads.spawn", "bb.sdk.threads.fork"],
    "apps/server/test/public/public-thread-fork.test.ts",
    "partial",
  ],
  ["service", "Threads.output", ["bb.sdk.threads.output"], children],
  [
    "service",
    "ThreadDelivery",
    ["bb.sdk.threads.send"],
    "apps/server/test/public/public-thread-send-idempotency.test.ts",
  ],
  [
    "service",
    "ThreadRewrites",
    ["bb.sdk.threads.editMessage"],
    "apps/server/test/threads/thread-edit-message.test.ts",
  ],
  [
    "service",
    "ThreadEnvironments",
    [
      "bb.sdk.threads.experimental_environments.list",
      "bb.sdk.threads.experimental_environments.attach",
      "bb.sdk.threads.experimental_environments.detach",
    ],
    restoration,
  ],
  [
    "service",
    "ThreadRestoration",
    ["bb.sdk.threads.restoreEnvironment"],
    restoration,
  ],
  [
    "service",
    "ThreadBackgroundTasks",
    [
      "bb.sdk.threads.experimental_backgroundTasks.list",
      "bb.sdk.threads.experimental_backgroundTasks.stop",
    ],
    "apps/server/test/public/public-thread-background-tasks.test.ts",
  ],
  [
    "service",
    "ThreadNavigation",
    ["bb.sdk.threads.open", "bb.sdk.threads.paneAction"],
    panels,
  ],
  [
    "service",
    "ThreadTabs",
    ["bb.sdk.threads.tabs.get", "bb.sdk.threads.tabs.update"],
    panels,
  ],
  [
    "service",
    "ThreadStorage",
    [
      "bb.sdk.threads.storageLocation",
      "bb.sdk.threads.storageFiles",
      "bb.sdk.threads.storagePaths",
    ],
    "apps/server/test/public/public-thread-data.test.ts",
  ],
  [
    "service",
    "ThreadArchive",
    [
      "bb.sdk.threads.archive",
      "bb.sdk.threads.archiveAll",
      "bb.sdk.threads.unarchive",
    ],
    cascade,
  ],
  ["service", "ThreadDeletion", ["bb.sdk.threads.delete"], cascade],
  ["service", "ThreadEdits", ["bb.sdk.threads.update"], cascade],
  [
    "service",
    "ThreadControls",
    [
      "bb.sdk.threads.stop",
      "bb.sdk.threads.cancelPlan",
      "bb.sdk.threads.clearGoal",
      "bb.sdk.threads.clearContext",
    ],
    "apps/server/test/public/public-thread-banner-actions.test.ts",
  ],
  [
    "service",
    "ThreadControls",
    ["bb.sdk.threads.compact"],
    "apps/server/test/public/public-thread-compaction.test.ts",
  ],
  [
    "service",
    "ThreadDirectory.get / ThreadLocation.get",
    ["bb.sdk.threads.get"],
    directory,
  ],
  [
    "service",
    "ThreadEvents",
    [
      "bb.sdk.threads.events.list",
      "bb.sdk.threads.events.wait",
      "bb.sdk.threads.wait",
    ],
    "apps/server/test/public/public-thread-status-wait.test.ts",
  ],
  [
    "service",
    "ThreadSummary",
    ["bb.sdk.threads.context", "bb.sdk.threads.conversationOutline"],
    "apps/server/test/public/public-thread-status-wait.test.ts",
  ],
  [
    "service",
    "ThreadMessages",
    ["bb.sdk.threads.message"],
    "apps/server/test/public/public-thread-messages.test.ts",
  ],
  ["service", "WorkspaceQueue.list", ["bb.sdk.threads.queue.list"], queue],
  [
    "service",
    "QueuedMessages",
    [
      "bb.sdk.threads.queuedMessages.list",
      "bb.sdk.threads.queuedMessages.create",
      "bb.sdk.threads.queuedMessages.update",
      "bb.sdk.threads.queuedMessages.delete",
      "bb.sdk.threads.queuedMessages.experimental_holdForEdit",
      "bb.sdk.threads.queuedMessages.experimental_releaseEditHold",
      "bb.sdk.threads.queuedMessages.reorder",
      "bb.sdk.threads.queuedMessages.setGroupBoundary",
      "bb.sdk.threads.queuedMessages.send",
    ],
    queue,
  ],
  [
    "service",
    "MessagePolicy.beforeDispatch / ThreadRetention.beforePurge",
    ["bb.experimental_hooks.on"],
    dispatch,
    "implemented",
    "dispatch",
  ],
  [
    "service",
    "Threads.recheckQueue",
    ["bb.experimental_hooks.recheck"],
    dispatch,
    "implemented",
    "dispatch",
  ],
  [
    "service",
    "AiServices",
    [
      "bb.sdk.system.aiServices",
      "bb.sdk.system.setAiServiceSelection",
      "bb.sdk.system.testAiService",
      "bb.sdk.system.transcribeVoice",
    ],
    "apps/server/test/ai/ai-routing.test.ts",
    "implemented",
    "tested",
  ],
];

const mixedOwners = new Map([
  [
    "plugins/account-pool/src/server.ts",
    {
      target:
        "Account state and operations; setup, model environment, CLI and database",
      capabilities: [
        "@bb/http",
        "@bb/legacy",
        "@bb/provider/environment",
        "@bb/provider/environmentHealth",
        "@bb/server",
      ],
    },
  ],
  [
    "plugins/docs/server.ts",
    {
      target:
        "Note commands, invalidation, mentions, database and thread storage",
      capabilities: ["@bb/files", "@bb/http", "@bb/legacy", "@bb/system"],
    },
  ],
  [
    "plugins/git/server.ts",
    {
      target:
        "Git reads and commands; preserve grouped invalidation and first/last watch",
      capabilities: [
        "@bb/cli",
        "@bb/environments",
        "@bb/files",
        "@bb/hosts",
        "@bb/legacy",
        "@bb/logger",
        "@bb/settings",
        "@bb/storage",
        "@bb/threads",
      ],
    },
  ],
  [
    "plugins/mcp-gateway/src/server.ts",
    {
      target: "Gateway catalog and operations, tools, host client and mentions",
      capabilities: [
        "@bb/agent/configure",
        "@bb/agent/mcpServers",
        "@bb/agents",
        "@bb/http",
        "@bb/legacy",
        "@bb/server",
      ],
    },
  ],
  [
    "plugins/workflows/src/server.ts",
    {
      target: "Run orchestration, retry decisions, setup, CLI and tools",
      capabilities: [
        "@bb/agent/configure",
        "@bb/background",
        "@bb/legacy",
        "@bb/providers",
        "@bb/storage",
      ],
    },
  ],
]);

export function serviceCoverage(
  rows,
  exists = (path) => existsSync(resolve(root, path)),
) {
  const issues = [];
  const exact = new Map();
  for (const [
    kind,
    target,
    names,
    test,
    status = "implemented",
    routing = "not-proven",
  ] of proofs) {
    if (!exists(test)) issues.push("Missing service evidence: " + test);
    for (const name of names) {
      if (exact.has(name)) issues.push("Duplicate service proof: " + name);
      exact.set(name, { kind, target, status, routing, test });
    }
  }
  const paths = [];
  for (const { key, name, kind, availability } of rows) {
    if (kind !== "method" && kind !== "property") continue;
    const proof = exact.get(name);
    const owner = proposed.find(
      ({ prefix }) => name === prefix || name.startsWith(prefix + "."),
    );
    if (!owner && !proof) issues.push("No service destination: " + key);
    exact.delete(name);
    paths.push({
      key,
      name,
      preview: availability,
      ...(proof ?? {
        kind: owner?.kind,
        target: owner?.target,
        status: "open",
        routing: "not-proven",
        test: null,
      }),
    });
  }
  for (const name of exact.keys()) issues.push("Stale service proof: " + name);
  attachLimitations(paths, issues);
  attachReviews(paths, issues, exists);
  return { paths, issues };
}

export function mixedCoverage(entries) {
  const issues = [];
  const pending = new Map(mixedOwners);
  const mixed = [];
  for (const entry of entries) {
    if (entry.kind === "legacy" || entry.usesLegacy === false) continue;
    const decision = pending.get(entry.path);
    const target = decision?.target;
    if (!target || entry.usesLegacy !== true)
      issues.push("Unreviewed mixed entry: " + entry.path);
    if (
      decision &&
      (entry.kind !== "context-preview.1" ||
        entry.runtime !== "server" ||
        !Array.isArray(entry.capabilities) ||
        JSON.stringify([...entry.capabilities].sort()) !==
          JSON.stringify(decision.capabilities))
    )
      issues.push("Mixed dependencies changed: " + entry.path);
    pending.delete(entry.path);
    mixed.push({ ...entry, target });
  }
  for (const path of pending.keys())
    issues.push("Stale mixed decision: " + path);
  return { mixed, issues };
}
