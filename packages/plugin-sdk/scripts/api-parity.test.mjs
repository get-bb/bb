import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { compare, inventory } from "./api-parity.mjs";
import { dispatchInventory } from "./dispatch-inventory.mjs";
import { attachLimitations } from "./service-limitations.mjs";
import { serviceCoverage, mixedCoverage } from "./service-coverage.mjs";
import { inspectSdk } from "./parity-surface.mjs";

let current;
function publicSurface() {
  return (current ??= inventory({ dispatch: true }));
}

it("inventories the full public surface and separates scoped listeners from commands and state", () => {
  const report = publicSurface();
  const apis = dispatchInventory(report);
  const byName = new Map(apis.map((row) => [row.name, row]));
  expect(apis).toHaveLength(report.rows.length + report.preview.length);
  expect(new Set(apis.map((r) => r.key)).size).toBe(apis.length);
  expect(
    new Set(
      apis
        .filter(
          (row) =>
            row.status === "existing" && /^(agent-|provider-)/.test(row.group),
        )
        .map((r) => r.group),
    ),
  ).toEqual(
    new Set([
      "agent-configuration",
      "agent-instructions",
      "agent-mcp",
      "provider-environment",
      "provider-health",
    ]),
  );
  for (const path of [
    "ctx.settings.define().onChange",
    "ctx.remote.host().onSignal",
    "ctx.remote.host().onWorkerExit",
  ])
    expect(byName.get(path)).toMatchObject({
      kind: "handle",
      status: "scoped",
    });
  expect(byName.get("ctx.on")?.status).toBe("existing");
  expect(byName.get("ctx.threads.queue.recheck")?.group).toBe("queue");
  expect(byName.get("ctx.threads.events.follow")?.status).toBe("keep");
  expect(
    byName.get("bb.providers.experimental_contributeEnvHealth")?.status,
  ).toBe("existing");
  expect(byName.has("ctx.agents.configure")).toBe(false);
  expect(byName.get("app.slots.messageDirective")?.status).toBe("keep");
  expect(byName.get("ctx.files.onHost")?.status).not.toBe("move");
  expect(
    apis
      .filter(
        (row) =>
          row.status === "not-selected" &&
          !row.name.includes("testing") &&
          !row.name.endsWith(".onHost") &&
          /\.(experimental_)?(on[A-Z]\w*|on|once|listen|subscribe|watch|emit|publish|contribute\w*)$/u.test(
            row.name,
          ),
      )
      .map((r) => r.key),
  ).toEqual([]);
}, 30000);

it("never promotes preview paths, neighbouring methods or wrappers into routed services", () => {
  const rows = publicSurface().rows;
  const report = serviceCoverage(rows, () => true);
  expect(report.issues).toEqual([]);
  const byName = new Map(report.paths.map((row) => [row.name, row]));
  expect(byName.size).toBe(
    rows.filter((row) => ["method", "property"].includes(row.kind)).length,
  );
  for (const path of report.paths) {
    if (path.status === "partial")
      expect(path.limitation).toEqual(expect.any(String));
    else expect(path).not.toHaveProperty("limitation");
    if (path.status === "open") expect(path.kind).toBe("review");
  }
  for (const [name, target] of [
    ["bb.sdk.threads.events.list", "ThreadEvents"],
    ["bb.sdk.threads.events.wait", "ThreadEvents"],
    ["bb.sdk.threads.wait", "ThreadEvents"],
    ["bb.sdk.threads.conversationOutline", "ThreadSummary"],
    ["bb.sdk.threads.context", "ThreadSummary"],
    ["bb.sdk.threads.message", "ThreadMessages"],
  ]) {
    expect(byName.get(name)).toMatchObject({
      target,
      status: "implemented",
      routing: "not-proven",
      test:
        target === "ThreadMessages"
          ? "apps/server/test/public/public-thread-messages.test.ts"
          : "apps/server/test/public/public-thread-status-wait.test.ts",
    });
  }
  expect(byName.get("bb.sdk.threads.events.list")?.preview).toBe("available");
  for (const [name, target] of [
    ["bb.sdk.threads.interactions.resolve", "Interactions"],
    ["bb.ui.requestInput", "InteractionForms.request"],
  ]) {
    expect(byName.get(name)).toMatchObject({
      status: "implemented",
      target,
      routing: "not-proven",
      test: "apps/server/test/public/public-thread-interactions.test.ts",
    });
  }
  for (const [name, target] of [
    ["app.slots.fileOpener", "FileOpeners.file"],
    ["app.slots.experimental_codeFenceRenderer", "FenceRenderers.fence"],
    ["app.slots.experimental_sourceCodeRenderer", "CodeRenderers.code"],
    ["app.slots.experimental_diffRenderer", "DiffRenderers.diff"],
    ["app.slots.settingsSection", "SettingsView.section / panel"],
  ])
    expect(byName.get(name)).toMatchObject({
      kind: "service",
      target,
      status: "implemented",
      routing: "not-proven",
      test: "apps/app/src/components/plugin/ServiceApps.test.tsx",
    });
  expect(byName.get("app.contentScripts.register")).toMatchObject({
    kind: "binding",
    target: "Context.effect / ThreadDecorations",
    status: "partial",
    routing: "not-proven",
    test: "apps/app/src/lib/installed-service-apps.test.tsx",
  });
  for (const [name, target] of [
    [
      "app.slots.experimental_environmentProviderInputs",
      "EnvironmentInputView.environmentInputs",
    ],
    [
      "app.slots.experimental_machineProviderInputs",
      "MachineInputView.machineInputs",
    ],
  ])
    expect(byName.get(name)).toMatchObject({
      kind: "service",
      target,
      status: "implemented",
      routing: "not-proven",
      test: "apps/app/src/components/plugin/ServiceApps.test.tsx",
    });
  for (const [name, target] of [
    ["app.slots.navPanel", "Pages.page"],
    ["app.slots.experimental_newThreadPanelAction", "NewThreadPanels.newPanel"],
    [
      "app.slots.experimental_browserToolbarAction",
      "BrowserToolbar.toolbarItem",
    ],
  ])
    expect(byName.get(name)).toMatchObject({
      kind: "service",
      target,
      status: "partial",
      routing: "not-proven",
      test: "apps/app/src/components/plugin/ServiceApps.test.tsx",
    });
  for (const [name, target] of [
    ["app.slots.experimental_threadList", "ThreadLists.threadList"],
    ["app.slots.experimental_threadRowMetadata", "ThreadRows.rowMetadata"],
    [
      "app.slots.experimental_sidebarNavigation",
      "SidebarNavigation.navigation",
    ],
  ])
    expect(byName.get(name)).toMatchObject({
      kind: "service",
      target,
      status: "partial",
      routing: "not-proven",
      test: "apps/app/src/components/plugin/ServiceApps.test.tsx",
    });
  for (const [name, target] of [
    ["app.slots.experimental_threadContextItem", "ThreadContext.contextItem"],
    ["app.slots.experimental_threadContextSegment", "ThreadContext.segment"],
    ["app.slots.experimental_timelineRenderer", "TimelineViews.timeline"],
  ])
    expect(byName.get(name)).toMatchObject({
      kind: "service",
      target,
      status: "partial",
      routing: "not-proven",
      test: "apps/app/src/components/plugin/ServiceApps.test.tsx",
    });
  for (const [name, target] of [
    ["app.slots.experimental_threadAction", "ThreadMenus.register"],
    ["app.slots.messageAction", "MessageMenus.register"],
  ])
    expect(byName.get(name)).toMatchObject({
      kind: "service",
      target,
      status: "partial",
      routing: "not-proven",
      test: "apps/app/src/components/plugin/ServiceApps.test.tsx",
    });
  for (const [name, target] of [
    [
      "app.experimental_sidebarFooter.register",
      "SidebarFooter.register / disclosure / control",
    ],
    ["app.slots.sidebarFooterAction", "SidebarFooter.register"],
  ])
    expect(byName.get(name)).toMatchObject({
      kind: "service",
      target,
      status: "partial",
      routing: "not-proven",
      test: "apps/app/src/components/plugin/ServiceApps.test.tsx",
    });
  for (const [name, target] of [
    ["app.slots.experimental_composer", "ComposerFrames.frame"],
  ])
    expect(byName.get(name)).toMatchObject({
      kind: "service",
      target,
      status: "partial",
      routing: "not-proven",
      test: "apps/app/src/components/promptbox/composer-contract.test.tsx",
    });
  expect(byName.get("app.slots.pendingInteraction")).toMatchObject({
    status: "implemented",
    target: "InteractionView.form",
    routing: "not-proven",
    test: "apps/app/src/lib/installed-service-apps.test.tsx",
  });
  for (const [method, target] of [
    ["read", "FileBrowser"],
    ["list", "FileBrowser"],
    ["listPaths", "FileBrowser"],
    ["write", "FileEdits"],
    ["mkdir", "FileEdits"],
    ["move", "FileEdits"],
    ["remove", "FileEdits"],
    ["createPreview", "FilePreviews.create"],
  ]) {
    expect(byName.get("bb.sdk.files." + method)).toMatchObject({
      status: "implemented",
      target,
      routing: "not-proven",
      test: "tests/integration/fake/files.test.ts",
    });
  }
  for (const [method, target] of [
    ["fileContent", "ProjectWorkspace"],
    ["commands", "ProjectWorkspace"],
    ["branches", "ProjectWorkspace"],
    ["attachments.copy", "ProjectAttachments"],
    ["newThreadExecution", "ProjectExecution"],
  ]) {
    expect(byName.get("bb.sdk.projects." + method)).toMatchObject({
      status: "implemented",
      target,
      routing: "not-proven",
      test: "tests/integration/fake/project-workspace.test.ts",
    });
  }
  for (const [name, target] of [
    ["projects.promptHistory", "RecentPrompts.forProject"],
    ["threads.promptHistory", "RecentPrompts.forThread"],
    ["experimental_promptHistory.list", "PromptHistory.list"],
    ["threadSections.update", "ThreadSections"],
  ]) {
    expect(byName.get("bb.sdk." + name)).toMatchObject({
      status: "implemented",
      target,
      routing: "not-proven",
      test: "apps/server/test/public/public-prompt-history-list.test.ts",
    });
  }
  expect(byName.get("bb.sdk.projects.list")).toMatchObject({
    target: "Projects.list / ThreadDirectory.projects",
    status: "implemented",
  });
  for (const [method, target] of [
    ["get", "Projects.get"],
    ["update", "ProjectEdits.rename"],
    ["reorder", "ProjectEdits"],
    ["sources.add", "ProjectSources"],
    ["sources.experimental_folders.update", "ProjectSources"],
  ]) {
    expect(byName.get("bb.sdk.projects." + method)).toMatchObject({
      status: "implemented",
      target,
      routing: "not-proven",
      test: "tests/integration/fake/projects.test.ts",
    });
  }
  expect(byName.get("bb.sdk.projects.sidebarBootstrap")).toMatchObject({
    target: "ThreadDirectory",
    status: "implemented",
    routing: "not-proven",
  });
  expect(byName.get("bb.sdk.projects.machineEnvironment")?.kind).toBe("review");
  expect(byName.get("bb.onInstall")).toMatchObject({
    status: "implemented",
    kind: "binding",
    target: "PluginLifecycle.install",
    routing: "not-proven",
    test: "apps/server/test/services/plugins/plugin-sdk.test.ts",
  });
  expect(byName.get("bb.sdk.terminals.restart")).toMatchObject({
    status: "implemented",
    target: "Terminals",
    routing: "not-proven",
    test: "apps/server/test/public/public-terminals.test.ts",
  });
  expect(byName.get("bb.sdk.skills.getContent")).toMatchObject({
    status: "implemented",
    preview: "unmapped",
    target: "Skills.read",
    routing: "not-proven",
    test: "tests/integration/fake/skills.test.ts",
  });
  expect(byName.get("bb.sdk.skills.registry.install")).toMatchObject({
    status: "implemented",
    target: "SkillRegistry",
    routing: "not-proven",
    test: "apps/server/test/services/plugins/plugin-sdk.test.ts",
  });
  for (const [method, target] of [
    ["paths", "EnvironmentWorkspace"],
    ["experimental_repos", "EnvironmentWorkspace"],
    ["update", "EnvironmentEdits.update"],
    ["commit", "EnvironmentCommits.commit"],
  ])
    expect(byName.get("bb.sdk.environments." + method)).toMatchObject({
      target,
      status: "implemented",
      routing: "not-proven",
      test:
        method === "commit"
          ? "apps/server/test/ai/commit-message.test.ts"
          : "apps/server/test/public/public-environment-repos.test.ts",
    });
  expect(byName.get("bb.experimental_environments.register")).toMatchObject({
    status: "partial",
    target: "EnvironmentProviders.register / compose",
    routing: "not-proven",
    test: "apps/server/test/environments/create-steps.test.ts",
  });
  expect(byName.get("bb.experimental_environments.recheck")).toMatchObject({
    status: "implemented",
    target: "EnvironmentProviders.recheck",
    routing: "not-proven",
    test: "apps/server/test/threads/environment-providers.test.ts",
  });
  for (const [method, target] of [
    ["listProviders", "EnvironmentOptions.providers"],
    ["experimental_create", "EnvironmentProvisioning.create"],
    ["experimental_cleanup", "EnvironmentRemoval.cleanup"],
    ["archiveThreads", "EnvironmentArchive.archiveThreads"],
    ["delete", "EnvironmentRemoval.delete"],
  ])
    expect(byName.get("bb.sdk.environments." + method)).toMatchObject({
      target,
      status: "implemented",
      routing: "not-proven",
      test: ["archiveThreads", "delete"].includes(method)
        ? "apps/server/test/public/public-environments.test.ts"
        : "apps/server/test/environments/environment-holds.test.ts",
    });
  for (const [method, target] of [
    ["directory", "HostWorkspace"],
    ["cloneDefaultPath", "HostWorkspace"],
    ["experimental_discoverRepos", "HostWorkspace"],
    ["pathsExist", "HostWorkspace"],
    ["pickFolder", "HostPicker.pickFolder"],
    ["update", "HostLabels.update"],
  ])
    expect(byName.get("bb.sdk.hosts." + method)).toMatchObject({
      target,
      status: "implemented",
      routing: "not-proven",
      test: "apps/server/test/public/public-host-discovered-repos.test.ts",
    });
  for (const [method, target] of [
    ["providerCliStatus", "ProviderTools.status"],
    ["installProviderCli", "ToolInstaller"],
    ["experimental_startProviderCliInstall", "ToolInstaller"],
    ...["list", "get", "wait"].map((name) => [
      "experimental_providerCliInstallJobs." + name,
      "ToolJobs",
    ]),
  ])
    expect(byName.get("bb.sdk.hosts." + method)).toMatchObject({
      target,
      status: "implemented",
      routing: "not-proven",
      test: "apps/server/test/public/public-provider-installations.test.ts",
    });
  for (const [name, target] of [
    ["register", "MachineProviders.register"],
    ["bootstrap", "MachineBootstrap.connect"],
  ]) {
    expect(byName.get("bb.experimental_machines." + name)).toMatchObject({
      status: "partial",
      target,
      routing: "not-proven",
      test: "apps/server/test/services/machines/provider-orchestration.test.ts",
    });
  }
  for (const [method, target, file] of [
    [
      "experimental_create",
      "MachineProvisioning.create",
      "services/machines/provider-orchestration",
    ],
    [
      "experimental_listProviders",
      "MachineOptions.providers",
      "services/machines/provider-orchestration",
    ],
    [
      "experimental_reconcile",
      "MachinePower",
      "services/machines/provider-orchestration",
    ],
    [
      "experimental_suspend",
      "MachinePower",
      "services/machines/provider-orchestration",
    ],
    [
      "experimental_resume",
      "MachinePower",
      "services/machines/provider-orchestration",
    ],
    [
      "delete",
      "MachineRemoval and MachineForceRemoval",
      "services/machines/force-removal",
    ],
    [
      "experimental_retryCleanup",
      "MachineRemoval.retryCleanup",
      "services/machines/force-removal",
    ],
    ["retryUpdate", "MachineUpdates.retry", "public/public-host-management"],
  ])
    expect(byName.get("bb.sdk.hosts." + method)).toMatchObject({
      target,
      status: "implemented",
      routing: "not-proven",
      test: "apps/server/test/" + file + ".test.ts",
    });
  expect(byName.get("bb.sdk.hosts.experimental_reconnect")).toMatchObject({
    kind: "review",
    status: "open",
    preview: "available",
    test: null,
    review: { proposal: "operator" },
  });
  for (const [method, target] of [
    ["providers.list", "ProviderDirectory.list"],
    ["providers.catalog", "ProviderDirectory.catalog"],
    ["system.executionOptions", "ProviderPicker.models"],
    ["providers.models", "ProviderPicker.models"],
  ])
    expect(byName.get("bb.sdk." + method)).toMatchObject({
      target,
      status: "implemented",
      routing: "not-proven",
      test:
        "apps/server/test/system/provider-" +
        (method === "providers.catalog" ? "management" : "routing") +
        ".test.ts",
    });
  expect(byName.get("bb.sdk.providers.setEnabled")).toMatchObject({
    kind: "review",
    status: "open",
    preview: "available",
    test: null,
    review: { proposal: "operator" },
  });
  for (const [method, target] of [
    ["theme.get", "Themes"],
    ["theme.resolve", "Themes"],
    ["theme.catalog", "Themes"],
    ["theme.set", "ThemeSelection.set"],
    ["guide.render", "Guide.render"],
  ])
    expect(byName.get("bb.sdk." + method)).toMatchObject({
      target,
      status: "implemented",
      routing: "not-proven",
      test: "apps/server/test/system/appearance.test.ts",
    });
  for (const method of ["list", "set", "reset"])
    expect(byName.get("bb.sdk.system.uiPreferences." + method)).toMatchObject({
      target: method === "list" ? "Preferences.list" : "PreferenceEdits",
      status: "implemented",
      routing: "not-proven",
      test: "apps/server/test/public/public-ui-preferences.test.ts",
    });
  for (const [method, target] of [
    ["status.get", "ThreadOverview.get"],
    ["system.attention", "WorkspaceActivity"],
    ["system.quitStatus", "WorkspaceActivity"],
  ])
    expect(byName.get("bb.sdk." + method)).toMatchObject({
      target,
      status: "implemented",
      routing: "not-proven",
      test: "apps/server/test/public/public-thread-directory.test.ts",
    });
  for (const method of ["mobileAppDownloads", "mobileAppReleases", "version"])
    expect(byName.get("bb.sdk.system." + method)).toMatchObject({
      target: "Releases",
      status: "implemented",
      routing: "not-proven",
      test: "apps/server/test/app/mobile-app-releases.test.ts",
    });
  for (const [method, target] of [
    ["appUpdate", "AppUpdates.check"],
    ["applyAppUpdate", "AppUpgrade.apply"],
    ["acknowledgeAppUpdate", "UpdateResults.acknowledge"],
    ["experimental_scheduleAppUpdate", "UpdateSchedule"],
    ["experimental_cancelScheduledAppUpdate", "UpdateSchedule"],
    ["experimental_setAppUpdateAuto", "UpdateSchedule"],
  ])
    expect(byName.get("bb.sdk.system." + method)).toMatchObject({
      target,
      status: "implemented",
      routing: "not-proven",
      test: "apps/server/test/public/public-system-app-update.test.ts",
    });
  for (const [method, target] of [
    ["experimental_cliCommand", "CliChecks.command"],
    ["experimental_installCliCommand", "CliCommand"],
    ["experimental_removeCliCommand", "CliCommand"],
    ["cliSkillsStatus", "CliChecks.skills"],
    ["installCliSkills", "CliSkills.install"],
  ])
    expect(byName.get("bb.sdk.system." + method)).toMatchObject({
      target,
      status: "implemented",
      routing: "not-proven",
      test: method.includes("Skills")
        ? "apps/server/test/system/install-cli-skills.test.ts"
        : "apps/server/test/public/public-system-cli-command.test.ts",
    });
  expect(byName.get("bb.providers.register")).toMatchObject({
    target: "HostProviders.register / ServerProviders.register",
    test: "apps/server/test/services/plugins/plugin-provider-registration.test.ts",
    status: "partial",
    routing: "not-proven",
  });
  for (const [suffix, target, test] of [
    [
      "Env",
      "ProviderEnvironment.entries",
      "apps/server/test/services/plugins/plugin-agent-contributions.test.ts",
    ],
    [
      "EnvHealth",
      "ProviderEnvironmentHealth.check",
      "apps/server/test/system/provider-states.test.ts",
    ],
  ])
    expect(
      byName.get("bb.providers.experimental_contribute" + suffix),
    ).toMatchObject({
      target,
      test,
      status: "implemented",
      routing: "not-proven",
    });
  for (const [method, target] of [
    ["providerStates", "ProviderReadiness.states"],
    ["usageLimits", "ProviderUsage.limits"],
  ])
    expect(byName.get("bb.sdk.system." + method)).toMatchObject({
      target,
      status: "partial",
      routing: "not-proven",
      test:
        method === "providerStates"
          ? "apps/server/test/system/provider-states.test.ts"
          : "apps/server/test/public/public-system-usage-limits.test.ts",
    });
  for (const [method, target, status] of [
    ["config", "Keyboard.layout", "partial"],
    ["updateKeyboardSettings", "KeyboardEdits.replace", "implemented"],
  ])
    expect(byName.get("bb.sdk.system." + method)).toMatchObject({
      target,
      status,
      routing: "not-proven",
      test: "apps/server/test/system/app-keybindings.test.ts",
    });
  for (const method of [
    "reloadConfig",
    "updateExperiments",
    "updateGeneralSettings",
  ])
    expect(byName.get("bb.sdk.system." + method)).toMatchObject({
      kind: "review",
      preview: "available",
      status: "open",
      review: { proposal: "operator" },
    });
  for (const name of [
    "server.experimental_appUrl",
    "server.loopbackBaseUrl",
    "storage.experimental_directory",
  ])
    expect(byName.get("bb." + name)).toMatchObject({
      kind: "binding",
      status: "implemented",
      routing: "not-proven",
      target: name.startsWith("server")
        ? "ServerUrls"
        : "StorageFiles.directory",
      test: "apps/server/test/services/plugins/plugin-sdk.test.ts",
    });
  expect(byName.get("bb.server.experimental_dataDir")).toMatchObject({
    kind: "review",
    preview: "available",
    status: "open",
    review: { proposal: "scoped" },
  });
  for (const key of ["dataDir", "tempDir"])
    expect(byName.get("host.experimental_paths." + key)).toMatchObject({
      kind: "binding",
      status: "implemented",
      target: "WorkerPaths",
      test: "tests/integration/fake/machine-services.test.ts",
      routing: "not-proven",
    });
  expect(byName.get("host.experimental_watch")).toMatchObject({
    kind: "binding",
    target: "HostCaller.watch",
    status: "implemented",
    test: "tests/integration/fake/machine-services.test.ts",
    routing: "not-proven",
  });
  expect(byName.get("host.experimental_emitSignal")).toMatchObject({
    kind: "binding",
    target: "Machine events",
    status: "implemented",
    test: "tests/integration/fake/machine-services.test.ts",
    routing: "not-proven",
  });
  expect(byName.get("bb.experimental_aiServices.register")).toMatchObject({
    kind: "service",
    target: "ModelContributions.register",
    status: "implemented",
    test: "apps/server/test/services/plugins/plugin-ai-services.test.ts",
    routing: "not-proven",
  });
  for (const method of [
    "route",
    "experimental_caller",
    "experimental_websocket",
  ])
    expect(byName.get("bb.http." + method)).toMatchObject({
      kind: "binding",
      target:
        method === "experimental_websocket" ? "Http.websocket" : "Http.route",
      status: "implemented",
      test: "apps/server/test/services/plugins/plugin-wire.test.ts",
      routing: "not-proven",
    });
  for (const level of ["debug", "info", "warn", "error"])
    expect(byName.get("bb.log." + level)).toMatchObject({
      kind: "binding",
      target: "Context.log",
      status: "implemented",
      test: "apps/server/test/services/plugins/plugin-sdk.test.ts",
      routing: "not-proven",
    });
  expect(byName.get("bb.rpc.experimental_whileWatched")).toMatchObject({
    kind: "binding",
    target: "State.whileObserved",
    status: "implemented",
    test: "apps/server/test/services/plugins/plugin-sdk.test.ts",
    routing: "not-proven",
  });
  for (const [path, target] of [
    ["bb.sdk.subscribe", "Resource changes"],
    ["bb.realtime.publish", "Declared events"],
  ])
    expect(byName.get(path)).toMatchObject({
      kind: "binding",
      target,
      status: "implemented",
      test: "apps/server/test/services/plugins/plugin-sdk.test.ts",
      routing: "not-proven",
    });
  expect(byName.get("bb.events.on")).toMatchObject({
    target: "Lifecycle snapshots",
    status: "implemented",
    test: "apps/server/test/services/plugins/plugin-thread-events.test.ts",
    routing: "not-proven",
  });
  expect(byName.get("bb.experimental_hooks.on")).toMatchObject({
    target: "MessagePolicy.beforeDispatch / ThreadRetention.beforePurge",
    status: "implemented",
    test: "apps/server/test/threads/dispatch-hooks.test.ts",
    routing: "dispatch",
  });
  expect(byName.get("bb.experimental_hooks.recheck")).toMatchObject({
    target: "Threads.recheckQueue",
    status: "implemented",
    test: "apps/server/test/threads/dispatch-hooks.test.ts",
    routing: "dispatch",
  });
  expect(byName.get("bb.ui.registerMentionProvider")).toMatchObject({
    kind: "service",
    target: "Mentions.register",
    status: "implemented",
    test: "apps/server/test/services/plugins/plugin-mention-providers.test.ts",
    routing: "not-proven",
  });
  const directory = "apps/server/test/public/public-thread-directory.test.ts";
  for (const [area, target] of [
    ["threads.get", "ThreadDirectory.get / ThreadLocation.get"],
    ["hosts.list", "HostDirectory"],
    ["hosts.get", "HostDirectory"],
    ["environments.list", "EnvironmentDirectory"],
    ["environments.get", "EnvironmentDirectory"],
  ])
    expect(byName.get("bb.sdk." + area)).toMatchObject({
      target,
      status: "implemented",
      routing: "not-proven",
      test: directory,
    });
  for (const [target, names] of [
    [
      "ThreadDirectory",
      ["list", "listRunning", "count", "resolveMentions", "sidebarPage"],
    ],
    ["ThreadSearch", ["search"]],
    [
      "ThreadMarkers",
      ["pin", "unpin", "reorderPinned", "markRead", "markUnread"],
    ],
  ])
    for (const name of names) {
      expect(byName.get("bb.sdk.threads." + name)).toMatchObject({
        status: "implemented",
        target,
        routing: "not-proven",
        test: directory,
      });
    }
  for (const [name, target] of Object.entries({
    configure: "AgentSessions.configure",
    contributeInstructions: "AgentInstructions.section",
    experimental_contributeMcpServers: "AgentServers.servers",
    experimental_registerToolSource: "AgentSources.register",
  })) {
    expect(byName.get("bb.agents." + name)).toMatchObject({
      target,
      status: "implemented",
      routing: "not-proven",
      test: "apps/server/test/services/plugins/plugin-agent-contributions.test.ts",
    });
  }
  expect(byName.get("bb.agents.registerTool")).toMatchObject({
    target: "Agents.tool",
    status: "partial",
  });
  for (const method of [
    "childSummary",
    "experimental_listAncestors",
    "experimental_listDescendants",
    "experimental_listCascade",
  ]) {
    expect(byName.get("bb.sdk.threads." + method)).toMatchObject({
      target: "ThreadTree",
      status: "implemented",
      routing: "not-proven",
      test: "apps/server/test/public/public-thread-cascade.test.ts",
    });
  }
  for (const method of [
    "experimental_listPluginMetadata",
    "updatePluginMetadata",
  ]) {
    expect(byName.get("bb.sdk.threads." + method)).toMatchObject({
      target: "ThreadMetadata",
      status: "partial",
      routing: "not-proven",
      test: "apps/server/test/public/public-thread-plugin-metadata.test.ts",
    });
  }
  expect(byName.get("bb.sdk.threads.getPluginMetadata")?.status).toBe(
    "partial",
  );
  for (const [target, file, names] of [
    [
      "ThreadBackgroundTasks",
      "background-tasks",
      [
        "experimental_backgroundTasks.list",
        "experimental_backgroundTasks.stop",
      ],
    ],
    ["ThreadNavigation", "tabs", ["open", "paneAction"]],
    ["ThreadTabs", "tabs", ["tabs.get", "tabs.update"]],
    [
      "ThreadStorage",
      "data",
      ["storageFiles", "storageLocation", "storagePaths"],
    ],
    ["ThreadArchive", "cascade", ["archive", "archiveAll", "unarchive"]],
    ["ThreadEdits", "cascade", ["update"]],
    ["ThreadDeletion", "cascade", ["delete"]],
    [
      "ThreadControls",
      "banner-actions",
      ["stop", "clearGoal", "cancelPlan", "clearContext"],
    ],
    ["ThreadControls", "compaction", ["compact"]],
  ])
    for (const name of names) {
      expect(byName.get("bb.sdk.threads." + name)).toMatchObject({
        target,
        status: "implemented",
        routing: "not-proven",
        test: "apps/server/test/public/public-thread-" + file + ".test.ts",
      });
    }
  for (const name of [
    "experimental_environments.list",
    "experimental_environments.attach",
    "experimental_environments.detach",
    "restoreEnvironment",
  ])
    expect(byName.get("bb.sdk.threads." + name)).toMatchObject({
      status: "implemented",
      target:
        name === "restoreEnvironment"
          ? "ThreadRestoration"
          : "ThreadEnvironments",
      routing: "not-proven",
      test: "apps/server/test/threads/thread-environment-restore.test.ts",
    });
  for (const [method, target, file] of [
    ["defaultExecutionOptions", "ThreadDelivery", "threads/turn-failed-retry"],
    ["retry", "ThreadDelivery", "threads/turn-failed-retry"],
    ["send", "ThreadDelivery", "public/public-thread-send-idempotency"],
    ["editMessage", "ThreadRewrites", "threads/thread-edit-message"],
  ])
    expect(byName.get("bb.sdk.threads." + method)).toMatchObject({
      target,
      status: "implemented",
      routing: "not-proven",
      test: "apps/server/test/" + file + ".test.ts",
    });
  expect(byName.get("bb.sdk.threads.queue.list")).toMatchObject({
    target: "WorkspaceQueue.list",
    status: "implemented",
    routing: "not-proven",
  });
  for (const method of [
    "list",
    "create",
    "update",
    "experimental_holdForEdit",
    "experimental_releaseEditHold",
    "reorder",
    "setGroupBoundary",
    "send",
    "delete",
  ]) {
    expect(byName.get("bb.sdk.threads.queuedMessages." + method)).toMatchObject(
      {
        target: "QueuedMessages",
        status: "implemented",
        routing: "not-proven",
        test: "apps/server/test/threads/queued-message-update.test.ts",
      },
    );
  }
  for (const name of ["spawn", "fork"])
    expect(byName.get("bb.sdk.threads." + name)).toMatchObject({
      target: "ThreadCreation",
      status: "partial",
      preview: "available",
      routing: "not-proven",
      test: "apps/server/test/public/public-thread-fork.test.ts",
    });
  for (const [name, target] of [
    ["timeline", "ThreadTimeline"],
    ["timelineTurnSummaryDetails", "ThreadTimeline"],
    ["experimental_headState", "ThreadHead"],
  ])
    expect(byName.get("bb.sdk.threads." + name)).toMatchObject({
      target,
      status: "implemented",
      routing: "not-proven",
      test: "apps/server/test/public/public-thread-timeline-scrollback.test.ts",
    });
  expect(
    byName.get("bb.sdk.threads.experimental_regenerateTitle"),
  ).toMatchObject({
    status: "implemented",
    target: "ThreadTitles.regenerate",
    routing: "not-proven",
    test: "apps/server/test/threads/thread-title-regeneration.test.ts",
  });
  for (const method of ["experimental_export", "experimental_import"])
    expect(byName.get("bb.sdk.threads." + method)).toMatchObject({
      kind: "review",
      preview: "available",
      status: "open",
      test: null,
      review: {
        proposal: "operator",
        reference: "apps/server/test/threads/thread-files.test.ts",
      },
    });
  expect(byName.get("bb.storage.kv.list")).toMatchObject({
    status: "implemented",
    routing: "not-proven",
  });
  expect(byName.get("bb.sdk.threads.interactions.list")?.target).toBe(
    "Interactions",
  );
  expect(byName.get("bb.sdk.system.aiServices")?.routing).toBe("tested");
  expect(byName.get("bb.status.needsConfiguration")?.kind).toBe("review");
  for (const [name, target] of [
    ["app.slots.homepageSection", "HomeView.homeSection"],
    ["app.slots.experimental_appOverlay", "AppOverlays.overlay"],
    ["app.slots.experimental_messageMetadata", "MessageLabels.messageLabel"],
    ["app.slots.experimental_threadInfoRow", "ThreadDetails.infoRow"],
    ["app.slots.experimental_threadInfoSection", "ThreadDetails.infoSection"],
    ["app.slots.experimental_threadHeaderRow", "ThreadDetails.headerRow"],
    ["app.slots.experimental_threadHeaderTitle", "ThreadDetails.headerTitle"],
    ["app.slots.experimental_threadRail", "ThreadDetails.rail"],
    ["app.slots.experimental_threadRailOutline", "ThreadDetails.railOutline"],
    ["app.slots.experimental_threadContextCardRow", "ThreadDetails.cardRow"],
    [
      "app.slots.experimental_threadContextCardSection",
      "ThreadDetails.cardSection",
    ],
    ["app.experimental_icons.register", "AppIcons.glyph"],
    ["app.slots.experimental_providerIcon", "ProviderIcons"],
  ])
    expect(byName.get(name)).toMatchObject({
      kind: "service",
      target,
      status: "implemented",
      routing: "not-proven",
      test: "apps/app/src/lib/installed-service-apps.test.tsx",
    });
  for (const [name, target] of [
    ["app.commands.register", "AppCommands.register"],
    ["app.slots.commandPaletteAction", "AppCommands.register"],
    ["app.composer.experimental_registerCommand", "ComposerCommands.register"],
  ])
    expect(byName.get(name)).toMatchObject({
      kind: "service",
      target,
      status: "partial",
      routing: "not-proven",
      test: "apps/app/src/lib/installed-service-apps.test.tsx",
    });
  expect(byName.get("bb.sdk.plugins.experimental_discoverRpc")).toMatchObject({
    kind: "service",
    target: "UsageSources",
    status: "partial",
    routing: "not-proven",
    test: "tests/integration/fake/usage-registry.test.ts",
  });
  const review = report.paths.filter((row) => row.kind === "review");
  expect(
    byName.get("bb.sdk.hosts.experimental_getEnrollmentCommand"),
  ).toMatchObject({
    kind: "review",
    preview: "available",
    status: "open",
    review: { proposal: "operator" },
  });
  expect(review).toHaveLength(90);
  for (const [method, proposal] of [
    ["listTabs", "projection"],
    ["subscribe", "projection"],
    ["revealTab", "operator"],
    ["captureTab", "operator"],
    ["importCookies", "kernel"],
  ])
    expect(
      byName.get("bb.sdk.experimental_desktopBrowsers." + method),
    ).toMatchObject({
      kind: "review",
      preview: "unmapped",
      review: { proposal },
    });
  for (const method of ["register", "recheck"])
    expect(byName.get("bb.experimental_serverAccess." + method)).toMatchObject({
      kind: "review",
      review: { proposal: "scoped" },
    });
  expect(byName.get("bb.experimental_machines.getResource")).toMatchObject({
    kind: "review",
    preview: "available",
    review: { proposal: "scoped" },
  });
  expect(byName.get("bb.experimental_machines.register")).toMatchObject({
    kind: "service",
    preview: "available",
    status: "partial",
  });

  for (const row of review) {
    expect(row).toMatchObject({
      status: "open",
      routing: "not-proven",
      test: null,
      review: {
        proposal: expect.any(String),
        reason: expect.any(String),
        reference: expect.any(String),
      },
    });
  }
  expect(byName.get("bb.sdk.plugins.catalog.search").review.proposal).toBe(
    "projection",
  );
  expect(byName.get("bb.sdk.plugins.catalog.install").review.proposal).toBe(
    "operator",
  );
  expect(byName.get("bb.sdk.plugins.token").review.proposal).toBe("kernel");
  expect(byName.get("bb.sdk.hosts.list")).not.toHaveProperty("review");
  expect(byName.get("bb.sdk.plugins.callRpc")).not.toHaveProperty("review");
  const extra = (name) => ({
    key: "method " + name,
    name,
    kind: "method",
    availability: "available",
  });
  const changed = serviceCoverage(
    [
      ...rows
        .filter((row) => row.name !== "bb.sdk.experimental_server.export")
        .map((row) =>
          row.name === "bb.sdk.system.machineEnvironment"
            ? { ...row, availability: "unmapped" }
            : row,
        ),
      extra("bb.sdk.plugins.catalog.newAction"),
    ],
    (path) => !path.endsWith("third-party-marketplaces.test.ts"),
  );
  expect(changed.issues).toEqual(
    expect.arrayContaining([
      "Missing review reference: apps/server/test/services/plugin-catalog/third-party-marketplaces.test.ts",
      "Unclassified service review: method bb.sdk.plugins.catalog.newAction",
      "Stale service review: method bb.sdk.experimental_server.export",
      "Review compatibility changed: method bb.sdk.system.machineEnvironment",
    ]),
  );
  const broken = serviceCoverage(
    [
      ...rows.filter((row) => row.name !== "bb.storage.kv.get"),
      extra("bb.experimental_machines.extra"),
      extra("bb.storage.kv.extra"),
      extra("bb.storageOther.get"),
    ],
    (path) => !path.endsWith("ai-routing.test.ts"),
  );
  expect(broken.paths.at(-3)).toMatchObject({
    kind: "service",
    status: "open",
    routing: "not-proven",
    test: null,
  });
  expect(broken.paths.at(-2)).toMatchObject({
    status: "open",
    routing: "not-proven",
    test: null,
  });
  expect(broken.issues).toEqual(
    expect.arrayContaining([
      "Missing service disposition: method bb.storage.kv.extra",
      "Missing service disposition: method bb.experimental_machines.extra",
      "Stale service proof: bb.storage.kv.get",
      "No service destination: method bb.storageOther.get",
      "Missing service evidence: apps/server/test/ai/ai-routing.test.ts",
    ]),
  );
}, 30000);

it("requires mixed-entry review when legacy is added, removed or cannot be determined", () => {
  const result = mixedCoverage([
    { kind: "legacy", path: "v1" },
    {
      kind: "context-preview.1",
      path: "plugins/git/server.ts",
      runtime: "server",
      capabilities: ["@bb/legacy"],
      usesLegacy: true,
    },
    {
      kind: "context-preview.1",
      path: "plugins/docs/server.ts",
      usesLegacy: false,
    },
    {
      kind: "context-preview.1",
      path: "plugins/workflows/src/server.ts",
      runtime: "server",
      capabilities: [
        "@bb/storage",
        "@bb/providers",
        "@bb/legacy",
        "@bb/background",
        "@bb/agent/configure",
      ],
      usesLegacy: true,
    },
    { kind: "context-preview.1", path: "extra", usesLegacy: true },
    { kind: "review", path: "unknown", usesLegacy: null },
  ]);
  expect(result.mixed.map((row) => row.path)).toEqual([
    "plugins/git/server.ts",
    "plugins/workflows/src/server.ts",
    "extra",
    "unknown",
  ]);
  expect(result.issues).toContain(
    "Stale mixed decision: plugins/docs/server.ts",
  );
  expect(result.issues).toContain(
    "Mixed dependencies changed: plugins/git/server.ts",
  );
  expect(result.issues).not.toContain(
    "Mixed dependencies changed: plugins/workflows/src/server.ts",
  );
  expect(result.issues).toContain("Unreviewed mixed entry: extra");
  expect(result.issues).toContain("Unreviewed mixed entry: unknown");
});

it("exposes typed services without a separate RPC namespace on Next", () => {
  const names = publicSurface().preview.map((row) => row.name);
  expect(names).toContain("./next#defineService");
  expect(names).toContain("ctx.provide");
  expect(names).not.toContain("./next#rpc");
  expect(
    names.filter((name) => /^(ctx|appCtx|worker|call)\.rpc(\.|$)/u.test(name)),
  ).toEqual([]);
}, 30000);

it("requires a migration decision for every public SDK key and verifies mapped targets and evidence", () => {
  const { issues, rows, preview } = publicSurface();
  expect(issues).toEqual([]);
  const keys = new Set(rows.map((row) => row.key));
  for (const key of [
    "method bb.sdk.threads.queue.list",
    "method app.slots.navPanel",
    "property host.lifecycle.signal",
    "member .#PluginSettingsHandle.get",
    "value ./app#definePluginApp",
    "type .#BbPluginApi",
  ])
    expect(keys.has(key), key).toBe(true);
  expect(preview.some((row) => row.name === "ctx.storage.directory")).toBe(
    true,
  );
  const declared = new Set(preview.map((row) => row.name));
  expect(preview.some((row) => /^(ctx|appCtx)\.legacy\./u.test(row.name))).toBe(
    false,
  );
  for (const path of [
    "ctx.on",
    "ctx.discover",
    "ctx.threads.queue.recheck",
    "ctx.pluginId",
    "ctx.inject",
    "ctx.emit",
    "./next#Published.refresh",
    "./next#state",
    "./next#observable",
    "ctx.workspace.thread().open",
    "ctx.workspace.thread().pane",
    "ctx.workspace.thread().tabs.get",
    "ctx.workspace.thread().tabs.update",
    "appCtx.workspace.thread().tabs.observe",
    "appCtx.workspace.thread().focus",
    "appCtx.sidebar.observe",
    "appCtx.dialogs.pickFolder",
    "appCtx.composer.open",
    "appCtx.navigate.toThread",
    "ctx.interactions.request",
    "ctx.mentions.register",
  ])
    expect(declared.has(path), path).toBe(true);
  expect(declared.has("appCtx.workspace.thread().tabs.update")).toBe(false);

  for (const path of [
    "./next#defineRemote",
    "ctx.remote.discover",
    "./next#status",
    "ctx.status.needsConfiguration",
    "ctx.hooks.on",
    "ctx.hooks.recheck",
    "appCtx.threads.queue.recheck",
    "appCtx.observe",
    "./next#stream",
    "./next#defineClientService",
    "./next/realtime#defineChannel",
    "ctx.realtime.onConnection",
    "ctx.realtime.publish",
    "appCtx.realtime.on",
    "ctx.threads.onChange",
    "ctx.projects.onChange",
    "ctx.environments.onChange",
    "ctx.hosts.onChange",
    "ctx.system.onChange",
    "ctx.system.onConfigChange",
    "ctx.whileObserved",
    "ctx.invalidate",
  ])
    expect(declared.has(path), path).toBe(false);
  for (const [name, target, availability, implementation] of [
    ["onInstall", "on", "available", "adapter"],
    ["sdk.subscribe", "on", "available", "shared"],
    ["realtime.publish", "emit", "available", "adapter"],
    ["rpc.experimental_whileWatched", "provide", "available", "adapter"],
    ["rpc.register", "provide", "partial", "shared"],
    [
      "rpc.experimental_invalidate",
      "./next#Published.refresh",
      "partial",
      "adapter",
    ],
    ["sdk.plugins.callRpc", "remote.connect", "partial", "adapter"],
    ["sdk.plugins.experimental_discoverRpc", "discover", "partial", "adapter"],
  ])
    expect(
      rows.find((row) => row.key === "method bb." + name),
      name,
    ).toMatchObject({
      target: target.startsWith(".") ? target : "ctx." + target,
      availability,
      implementation,
      targetDeclared: true,
    });
  expect(
    rows.find((row) => row.key === "method bb.rpc.experimental_invalidateAll"),
  ).toMatchObject({ availability: "not-applicable", disposition: "omit" });
  expect(
    rows.find((row) => row.key === "method bb.status.needsConfiguration"),
  ).toMatchObject({
    disposition: "review",
    availability: "unmapped",
  });
  expect(rows.find((row) => row.key === "property bb.pluginId")).toMatchObject({
    target: "ctx.pluginId",
    availability: "available",
    implementation: "shared",
    targetDeclared: true,
    compatibility: "test-linked",
  });
  expect(declared.has("appCtx.realtime.publish")).toBe(false);
  for (const [name, target] of [
    ["app.commands.register", "command"],
    ["app.slots.commandPaletteAction", "command"],
    ["app.slots.experimental_threadAction", "threadAction"],
  ]) {
    expect(
      rows.find((row) => row.key === "method " + name),
      name,
    ).toMatchObject({
      target: "./next/app#" + target,
      availability: "partial",
      implementation: "adapter",
      targetDeclared: true,
    });
  }
  for (const [name, target] of [
    ["app.slots.messageDirective", "messageDirective"],
    ["app.slots.experimental_codeFenceRenderer", "codeFenceRenderer"],
  ]) {
    expect(
      rows.find((row) => row.key === "method " + name),
      name,
    ).toMatchObject({
      target: "./next/app#" + target,
      availability: "available",
      implementation: "adapter",
      targetDeclared: true,
    });
  }
  for (const [name, target] of [
    ["app.composer.customize", "composerCustomization"],
    ["app.composer.experimental_registerCommand", "composerCommand"],
  ]) {
    expect(
      rows.find((row) => row.key === "method " + name),
      name,
    ).toMatchObject({
      target: "./next/app#" + target,
      availability: "partial",
      implementation: "adapter",
      targetDeclared: true,
    });
  }
  for (const [name, target] of [
    ["app.experimental_sidebarFooter.register", "sidebarFooter"],
    ["app.slots.sidebarFooterAction", "sidebarFooter"],
  ]) {
    expect(
      rows.find((row) => row.key === "method " + name),
      name,
    ).toMatchObject({
      target: "./next/app#" + target,
      availability: "partial",
      implementation: "adapter",
      targetDeclared: true,
    });
  }
  const systemMethods = rows.filter(
    (row) => row.kind === "method" && row.name.startsWith("bb.sdk.system."),
  );
  expect(systemMethods).toHaveLength(36);
  const published = systemMethods.filter(
    (row) => row.name !== "bb.sdk.system.experimental_recordTelemetryEvent",
  );
  expect(new Set(published.map((row) => row.target)).size).toBe(35);
  for (const row of published) {
    expect(row.availability, row.key).toBe("available");
    expect(row.implementation, row.key).toBe("shared");
    expect(row.targetDeclared, row.key).toBe(true);
  }
  expect(
    systemMethods.find((row) =>
      row.name.endsWith(".experimental_recordTelemetryEvent"),
    ),
  ).toMatchObject({ availability: "not-applicable", disposition: "omit" });
  for (const [old, target] of Object.entries({
    config: "system.config",
    "uiPreferences.set": "preferences.set",
    updateKeyboardSettings: "systemSettings.replaceKeyboard",
    applyAppUpdate: "platform.updates.apply",
    experimental_installCliCommand: "platform.cli.install",
    transcribeVoice: "aiServices.transcribe",
    machineEnvironment: "machineEnvironment.list",
  }))
    expect(
      systemMethods.find((row) => row.name === "bb.sdk.system." + old)?.target,
    ).toBe("ctx." + target);
  for (const key of ["system", "preferences", "hosts"])
    expect(declared.has("appCtx." + key + ".observe")).toBe(true);
  for (const name of declared) {
    expect(name).not.toMatch(
      /^appCtx\.(systemSettings|platform|machineEnvironment|aiServices)(\.|$)/u,
    );
    expect(name).not.toMatch(/^appCtx\.preferences\.(set|reset)$/u);
    expect(name).not.toMatch(
      /^(ctx|appCtx)\.system\.(update|reload|apply|install|replace|set)/u,
    );
  }
  const execution = rows.filter(
    (row) =>
      row.kind === "method" &&
      /^(bb\.sdk\.(files|terminals)\.|app\.slots\.fileOpener$)/u.test(row.name),
  );
  expect(execution).toHaveLength(18);
  expect(new Set(execution.map((row) => row.target)).size).toBe(18);
  for (const row of execution) {
    expect(row.availability, row.key).toBe("available");
    expect(row.targetDeclared, row.key).toBe(true);
    expect(row.implementation, row.key).toBe(
      row.name === "app.slots.fileOpener" ? "adapter" : "shared",
    );
  }
  for (const method of ["observe", "output"])
    expect(declared.has("appCtx.terminals." + method), method).toBe(true);
  for (const method of ["input", "rename", "resize", "restart", "close"])
    expect(declared.has("appCtx.terminals." + method), method).toBe(false);
  expect(declared.has("appCtx.terminals.create")).toBe(false);
  expect(declared.has("ctx.files.defaultHost")).toBe(true);
  const ui = rows.filter(
    (row) =>
      row.kind === "method" &&
      /^(bb\.ui\.|app\.slots\.pendingInteraction$|bb\.sdk\.(threads\.(open|paneAction|sidebarPage|tabs\.(get|update))|projects\.sidebarBootstrap|hosts\.pickFolder)$)/u.test(
        row.name,
      ),
  );
  expect(ui).toHaveLength(10);
  for (const row of ui) {
    expect(row.availability, row.key).toBe("available");
    expect(row.targetDeclared, row.key).toBe(true);
    expect(row.implementation, row.key).toBe(
      row.name.startsWith("bb.sdk.") ? "shared" : "adapter",
    );
  }
  expect(declared.has("./next#Thread")).toBe(false);
  expect(declared.has("ctx.threads.events.follow")).toBe(true);
  for (const row of rows) {
    if (
      row.name.startsWith("bb.sdk.threads.") &&
      row.target?.startsWith("ctx.threads.")
    )
      expect(row.targetDeclared, row.key + " -> " + row.target).toBe(true);
  }
  for (const [area, count] of Object.entries({
    hosts: 24,
    environments: 11,
    projects: 29,
  })) {
    const prefix = "ctx." + area + ".";
    expect(declared.has("appCtx." + area + ".observe"), area).toBe(true);
    expect(declared.has("appCtx." + area + ".delete"), area).toBe(false);
    const available = rows.filter(
      (row) =>
        row.name.startsWith("bb.sdk." + area + ".") &&
        row.availability === "available",
    );
    expect(available, area).toHaveLength(count);
    expect(new Set(available.map((row) => row.target)).size, area).toBe(count);
    for (const row of available) {
      const uiTarget =
        row.name === "bb.sdk.projects.sidebarBootstrap"
          ? "ctx.sidebar.bootstrap"
          : row.name === "bb.sdk.hosts.pickFolder"
            ? "ctx.dialogs.pickFolder"
            : undefined;
      if (uiTarget) expect(row.target, row.key).toBe(uiTarget);
      else expect(row.target?.startsWith(prefix), row.key).toBe(true);
      expect(row.targetDeclared, row.key).toBe(true);
      expect(row.implementation, row.key).toBe("shared");
    }
  }
  const methods = rows.filter(
    (row) =>
      row.kind === "method" &&
      /^bb\.(agents\.|providers\.|sdk\.(providers\.|system\.(executionOptions|providerStates|usageLimits)$))/u.test(
        row.name,
      ),
  );
  expect(methods).toHaveLength(15);
  for (const row of methods) {
    expect(row.targetDeclared, row.key).toBe(true);
    expect(row.availability, row.key).toBe("available");
    expect(row.implementation, row.key).toBe(
      row.name.startsWith("bb.sdk.") ? "shared" : "adapter",
    );
    if (
      /^bb\.(agents\.(configure|contributeInstructions|experimental_contributeMcpServers)|providers\.experimental_contributeEnv(Health)?)$/u.test(
        row.name,
      )
    ) {
      expect(row.target, row.key).toBe("ctx.on");
      continue;
    }
    expect(
      row.target?.startsWith(
        row.name.startsWith("bb.agents.") ? "ctx.agents." : "ctx.providers.",
      ),
      row.key,
    ).toBe(true);
  }
  expect(
    rows.filter((row) => row.target === "ctx.providers.models"),
  ).toHaveLength(2);
  expect(
    rows.filter((row) => row.target === "appCtx.providers.observe"),
  ).toHaveLength(3);
  for (const name of ["models", "usage", "state"])
    expect(declared.has("appCtx.providers." + name), name).toBe(true);
  expect(declared.has("appCtx.providers.setEnabled")).toBe(false);
  expect([...declared].filter((name) => name.endsWith(".byId"))).toEqual([]);
  expect(declared.has("appCtx.threads.observe")).toBe(true);
}, 30000);

it("detects new nested methods, exported handles and subpaths, and attributes typed references rather than matching names", () => {
  const root = mkdtempSync(path.join(tmpdir(), "bb-parity-"));
  function write(name, text) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  try {
    const sdk = path.join(root, "packages/sdk");
    const entries = { ".": "root", "./next": "next", "./new": "new" };
    write(
      "packages/sdk/package.json",
      JSON.stringify({
        exports: Object.fromEntries(
          Object.entries(entries).map(([key, name]) => [
            key,
            { source: name + ".ts", types: name + ".d.ts" },
          ]),
        ),
      }),
    );
    write(
      "packages/sdk/root.d.ts",
      `
    interface Queue { list():void; experimental_newMethod?():void; internal_DO_NOT_USE_debug():void; }
    interface Existing { sdk: { threads: { queue: Pick<Queue, keyof Queue> } & { stop():void } } }
    export interface Jobs {start():void}
    export interface BbPluginApi extends Existing { pluginId: string; jobs:Jobs; }
    export interface PluginAppBuilder {}
    export interface ExperimentalHostRpcContext {}
  `,
    );
    write(
      "packages/sdk/new.d.ts",
      `
   export interface Lease { release():void; }
   export function open():Lease;
  `,
    );
    write(
      "packages/sdk/next.d.ts",
      `
    export type ServerInjection="@bb/jobs"|"@bb/legacy"|"@bb/threads";
    import type {Jobs} from "@get-bb/plugin-sdk";
    export type Context<I> = { signal:AbortSignal } & {[K in keyof I]: I[K] extends "@bb/jobs" ? Jobs : I[K] extends "@bb/threads" ? {byId(id:string):{events:{follow():void}};get():{ignore():void}} : {hidden():void}};
    export type AppInjection="@bb/threads"|"@bb/legacy"|"@bb/hosts"|"@bb/projects";
    interface Resource<T> { observe():T }
    export type AppContext<I> = {[K in keyof I]: I[K] extends "@bb/threads" ? {byId(id:string):{observe():void}} : I[K] extends "@bb/hosts"|"@bb/projects" ? {byId(id:string):Resource<I[K]>} : {hidden():void}};
    export type HostContext<I> = {};
    export type HostCall = {};
    export const slots: "@bb/slots", paths: "@bb/paths";
  `,
    );
    write(
      "plugins/.bundled-stage-reader/package.json",
      JSON.stringify({ bb: { server: "index.ts" } }),
    );
    write(
      "plugins/.bundled-stage-reader/index.ts",
      'import type {BbPluginApi} from "@get-bb/plugin-sdk";export function run(bb:BbPluginApi){bb.jobs.start()}',
    );
    for (const plugin of ["reader", "unrelated", "preview"])
      write(
        "plugins/" + plugin + "/package.json",
        JSON.stringify({ bb: { server: "index.ts" } }),
      );
    write("plugins/reader/index.ts", 'export { run } from "./run.js";');
    write(
      "plugins/reader/run.ts",
      `
   import type {BbPluginApi} from "@get-bb/plugin-sdk";
   export function run(bb:BbPluginApi){const queue=bb.sdk.threads.queue;queue.list();bb.jobs.start()}
  `,
    );
    write(
      "plugins/preview/index.ts",
      `import type {Context,AppContext} from "@get-bb/plugin-sdk/next";
      export function run(ctx:Context<{alias:"@bb/jobs",work:"@bb/threads"}>){
        ctx.alias.start();const jobs=ctx.alias;jobs.start();ctx.work.byId("t").events.follow()
      }
      export function read(ctx:AppContext<{work:"@bb/threads", machines:"@bb/hosts"}>){
        ctx.work.byId("t").observe()
        const machine=ctx.machines.byId("h"); machine.observe()
      }`,
    );
    write("plugins/unrelated/index.ts", "const queue={list(){}};queue.list();");
    const surface = inspectSdk(sdk, { adoption: true });
    const { issues } = compare(surface, []);
    const next = surface.filter((r) => r.preview).map((r) => r.name);
    expect(next).toContain("ctx.threads.byId().events.follow");
    expect(next).toContain("appCtx.threads.byId().observe");
    expect(next).not.toContain("ctx.threads.byId().observe");
    expect(next).not.toContain("appCtx.threads.byId().events.follow");
    expect(next).not.toContain("ctx.threads.get().ignore");
    expect(
      surface.find((row) => row.name === "appCtx.projects.byId().observe")
        ?.consumers,
    ).toEqual([]);
    for (const path of [
      "appCtx.hosts.byId().observe",
      "ctx.threads.byId().events.follow",
      "appCtx.threads.byId().observe",
    ])
      expect(surface.find((row) => row.name === path)?.consumers, path).toEqual(
        ["preview"],
      );
    expect(issues).toContain(
      "Unclassified: method bb.sdk.threads.queue.experimental_newMethod",
    );
    expect(issues).toContain("Unclassified: method bb.sdk.threads.stop");
    expect(issues).toContain("Unclassified: member ./new#Lease.release");
    expect(issues).toContain("Unclassified: value ./new#open");
    expect(
      surface.find((r) => r.name === "bb.sdk.threads.queue.list")?.consumers,
    ).toEqual(["reader"]);
    expect(surface.find((r) => r.name === "ctx.jobs.start")).toMatchObject({
      consumers: ["preview"],
      ambiguousConsumers: ["preview"],
    });
    expect(surface.find((r) => r.name === "bb.jobs.start")?.consumers).toEqual([
      "reader",
    ]);
    expect(surface.some((r) => /legacy|debug|toString/u.test(r.name))).toBe(
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

const name = "bb.sdk.threads.experimental_queue.list";
const key = "method " + name;
const target = "ctx.jobs.list";
const surface = [
  { kind: "method", name, key, preview: false, consumers: ["old"] },
  {
    kind: "method",
    name: target,
    key: "method " + target,
    preview: true,
    consumers: ["new"],
  },
];
const plan = {
  area: "Queue",
  disposition: "redesign",
  availability: "planned",
  entries: [key],
};
it("rejects duplicates, stale decisions, wildcards and malformed or contradictory policy", () => {
  expect(
    compare(surface, [plan, plan, { ...plan, entries: ["method missing"] }])
      .issues,
  ).toEqual(["Duplicate decision: " + key, "Stale decision: method missing"]);
  expect(
    compare(surface, [{ ...plan, entries: ["method bb.*"] }]).issues,
  ).toContain("Unclassified: " + key);
  expect(() => compare(surface, [{ ...plan, availability: "ok" }])).toThrow(
    /Invalid parity decision/u,
  );
  expect(compare(surface, [{ ...plan, disposition: "omit" }]).issues).toContain(
    "Missing reason: " + key,
  );
  expect(
    compare(surface, [{ ...plan, disposition: "retain" }]).issues,
  ).toContain("Inconsistent disposition: " + key);
});
it("does not credit proposed mappings, even if a target has landed", () => {
  const proposal = {
    ...plan,
    availability: "in-review",
    note: "Review pending",
    entries: [[key, target]],
  };
  for (const current of [surface, surface.slice(0, 1)]) {
    const { rows, issues } = compare(current, [proposal]);
    expect(issues).toEqual([]);
    expect(rows[0]).toMatchObject({
      availability: "in-review",
      implementation: "unknown",
      compatibility: "unknown",
      experimental: true,
      consumers: ["old"],
      targetConsumers: current.length === 2 ? ["new"] : [],
      targetDeclared: current.length === 2,
    });
  }
});
it("requires a real Next target and evidence for available and partial mappings", () => {
  for (const availability of ["available", "partial"]) {
    const item = { ...plan, availability, entries: [[key, "ctx.missing"]] };
    expect(compare(surface, [item]).issues).toEqual([
      "Missing Next target for " + key + ": ctx.missing",
      "Missing implementation or test evidence: " + key,
    ]);
    const tests = ["src/testing/__tests__/missing.test.ts"];
    expect(
      compare(surface, [
        { ...item, implementation: "adapter", entries: [[key, target]], tests },
      ]).issues,
    ).toEqual(["Missing compatibility test: " + tests[0]]);
  }
});

it("rejects partial behavior without a limit and stale limits after a promotion", () => {
  const issues = [];
  attachLimitations(
    [
      { key: "method bb.demo", name: "bb.demo", status: "partial" },
      {
        key: "method bb.storage.database",
        name: "bb.storage.database",
        status: "implemented",
      },
    ],
    issues,
  );
  expect(issues).toContain("Unexplained partial service: method bb.demo");
  expect(issues).toContain("Stale service limitation: bb.storage.database");
});
