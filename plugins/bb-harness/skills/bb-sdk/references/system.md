# bb SDK: system

36 methods of `system`: the server's settings, version and health.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## system.acknowledgeAppUpdate

`args`:

```ts
{
  id: string;
}
```

Returns: `{ activity: { phase: "idle"; } | { output: string[]; phase: "preparing"; startedAt: string; step: string; targetVersion: string; } | { phase: "restarting"; startedAt: string; targetCommit: string | null; targetVersion: string; }; autoUpdate: boolean; available: { behindSince: string | null; channel…`

## system.aiServices

`args` (optional):

```ts
{
}
```

Returns: `{ selections: { "thread-title": { mode: "automatic"; } | { mode: "off"; } | { mode: "service"; pluginId: string; serviceId: string; }; "commit-message": { mode: "automatic"; } | { mode: "off"; } | { mode: "service"; pluginId: string; serviceId: string; }; voice: { mode: "automatic"; } | { mode: "of…`

## system.applyAppUpdate

`args`:

```ts
{
  confirmInterruptingThreads: boolean;
}
```

Returns: `{ activity: { phase: "idle"; } | { output: string[]; phase: "preparing"; startedAt: string; step: string; targetVersion: string; } | { phase: "restarting"; startedAt: string; targetCommit: string | null; targetVersion: string; }; autoUpdate: boolean; available: { behindSince: string | null; channel…`

## system.appUpdate

`args` (optional):

```ts
{
  force?: boolean;
}
```

Returns: `{ activity: { phase: "idle"; } | { output: string[]; phase: "preparing"; startedAt: string; step: string; targetVersion: string; } | { phase: "restarting"; startedAt: string; targetCommit: string | null; targetVersion: string; }; autoUpdate: boolean; available: { behindSince: string | null; channel…`

## system.attention

`args` (optional):

```ts
{
}
```

Returns: `{ hasAttention: boolean; }`

## system.cliSkillsStatus

`args` (optional):

```ts
{
  hostIds?: string[];
}
```

Returns: `{ machines: { hostId: string; hostName: string; status: "unknown" | "missing" | "installed" | "outdated"; }[]; }`

## system.config

`args` (optional):

```ts
{
}
```

Returns: `{ serverId: string; routes: { providerId: string; kind: "custom" | "local-network" | "private-overlay" | "relay"; displayName: string; url: string; }[]; serverAccess: { providers: { id: string; displayName: string; description: string; pluginId: string | null; routeKind: "custom" | "local-network" …`

## system.deleteMachineEnvironmentVariable

`input`:

```ts
{
  name: string;
}
```

Returns: `{ builtInGit: { status: "logged in" | "not logged in" | "overridden" | "disabled"; statusMessage: string; }; variables: { name: string; value: null; secret: true; note: string | null; }[]; }`

## system.executionOptions

`args` (optional):

```ts
{
  environmentId?: string;
  hostId?: string;
  preferCached?: boolean;
  projectId?: string;
  providerId?: string;
  selectedModel?: string;
}
```

Returns: `{ providers: { id: string; pluginId: string; displayName: string; logoUrl: string | null; maintenance: { health: boolean; usage: boolean; installation: boolean; }; capabilities: { supportsThreadArchive: boolean; supportsThreadRename: boolean; supportsServiceTier: boolean; supportsNativeUserQuestion…`

## system.experimental_cancelScheduledAppUpdate

Takes no arguments.

Returns: `{ activity: { phase: "idle"; } | { output: string[]; phase: "preparing"; startedAt: string; step: string; targetVersion: string; } | { phase: "restarting"; startedAt: string; targetCommit: string | null; targetVersion: string; }; autoUpdate: boolean; available: { behindSince: string | null; channel…`

## system.experimental_cliCommand

`args` (optional):

```ts
{
}
```

Returns: `{ installedPath: string | null; onPath: boolean; shadowedBy: { path: string; source: "machine" | "other" | "npm"; } | null; supported: boolean; }`

## system.experimental_installCliCommand

Takes no arguments.

Returns: `{ installedPath: string | null; onPath: boolean; shadowedBy: { path: string; source: "machine" | "other" | "npm"; } | null; supported: boolean; }`

## system.experimental_recordTelemetryEvent

`args`:

```ts
{
  name: "recommendation";
  properties: {
    action: "deselected" | "selected" | "shown";
    entry: "first_run" | "replay";
    recommendation_id: string;
    resource_id: string;
    resource_type: "plugin";
    surface: "onboarding";
  };
} | {
  name: "onboarding_operation";
  properties: {
    duration_ms?: number;
    entry: "first_run" | "replay";
    exit_code?: number;
    failure_detail?: "account_unavailable" | "already_used" | "denied" | "disk_full" | "exit_nonzero" | "expired" | "expired_code" | "in_progress" | "invalid_code" | "login_failed" | "network" | "not_found" | "npm_error" | "other" | "permission" | "profile_unavailable" | "rate_limited" | "service_unavailable" | "signal" | "superseded" | "unauthorized" | "unavailable" | "verification_failed";
    failure_reason?: "command_failed" | "host_unavailable" | "no_host" | "not_found" | "other" | "permission" | "timed_out" | "unsupported";
    failure_stage?: "pairing" | "sign_in" | "turn_on";
    item_count?: number;
    operation: "add_machine" | "disable" | "enable" | "finish" | "import" | "install" | "load" | "remote_access" | "scan" | "update";
    outcome: "failed" | "started" | "succeeded";
    resource_id?: string;
    step: "agent" | "devices" | "plugins" | "projects";
    succeeded_count?: number;
    timed_out?: boolean;
    unreadable_count?: number;
  };
} | {
  name: "onboarding_agent_state";
  properties: {
    agent_installed: boolean | null;
    agent_ready: boolean | null;
    agent_statuses?: { [key: string]: unknown };
    entry: "first_run" | "replay";
  };
} | {
  name: "onboarding_sign_in";
  properties: {
    entry: "first_run" | "replay";
    exit_code?: number;
    failure_detail?: "account_unavailable" | "already_used" | "denied" | "disk_full" | "exit_nonzero" | "expired" | "expired_code" | "in_progress" | "invalid_code" | "login_failed" | "network" | "not_found" | "npm_error" | "other" | "permission" | "profile_unavailable" | "rate_limited" | "service_unavailable" | "signal" | "superseded" | "unauthorized" | "unavailable" | "verification_failed";
    failure_reason?: "command_failed" | "host_unavailable" | "no_host" | "not_found" | "other" | "permission" | "timed_out" | "unsupported";
    outcome: "cancelled" | "exited" | "failed" | "ready" | "started";
    resource_id: string;
  };
} | {
  name: "new_thread_blocker";
  properties: {
    reason: "agent_missing" | "agent_update" | "model_selection" | "model_unavailable" | "project_setup" | "provider_selection" | "sign_in";
  };
} | {
  name: "new_thread_submit";
  properties: {
    failure_reason?: "command_failed" | "host_unavailable" | "no_host" | "not_found" | "other" | "permission" | "timed_out" | "unsupported";
    outcome: "failed";
  };
} | {
  name: "onboarding_exposed";
  properties: {
    entry: "first_run" | "replay";
  };
} | {
  name: "onboarding_started";
  properties: {
    agent_installed: boolean;
    agent_ready: boolean;
  };
} | {
  name: "onboarding_step_reached";
  properties: {
    entry: "first_run" | "replay";
    step: "agent" | "devices" | "plugins" | "projects";
  };
} | {
  name: "onboarding_step_completed";
  properties: {
    entry: "first_run" | "replay";
    step: "agent" | "devices" | "plugins" | "projects";
  };
} | {
  name: "onboarding_step_skipped";
  properties: {
    entry: "first_run" | "replay";
    step: "agent" | "devices" | "plugins" | "projects";
  };
} | {
  name: "onboarding_finished";
  properties: {
    entry: "first_run" | "replay";
    last_step: "agent" | "devices" | "plugins" | "projects";
    outcome: "completed" | "skipped";
  };
} | {
  name: "onboarding_left";
  properties: {
    entry: "first_run" | "replay";
    step: "agent" | "devices" | "plugins" | "projects";
  };
} | {
  name: "onboarding_error";
  properties: {
    entry: "first_run" | "replay";
    kind: "render" | "uncaught" | "unhandled_rejection";
    step: "agent" | "devices" | "plugins" | "projects";
  };
} | {
  name: "release_notes_opened";
  properties: {
    release_version: string;
    view: "inline" | "web";
  };
} | {
  name: "connect_socket_usage";
  properties: {
    handshakes?: number;
    handshakes_refused?: number;
    http_errors?: number;
    http_fallbacks?: number;
    http_slower?: number;
    http_under_1000ms?: number;
    http_under_100ms?: number;
    http_under_250ms?: number;
    http_under_3000ms?: number;
    http_under_500ms?: number;
    socket_errors?: number;
    socket_lost?: number;
    socket_slower?: number;
    socket_timed_out?: number;
    socket_under_1000ms?: number;
    socket_under_100ms?: number;
    socket_under_250ms?: number;
    socket_under_3000ms?: number;
    socket_under_500ms?: number;
  };
} | {
  name: "plugin_creation_started";
  properties: { [key: string]: unknown };
}
```

`options` (optional):

```ts
{
  keepalive: boolean;
}
```

Returns: `SystemRecordTelemetryEventResult`

## system.experimental_removeCliCommand

Takes no arguments.

Returns: `{ installedPath: string | null; onPath: boolean; shadowedBy: { path: string; source: "machine" | "other" | "npm"; } | null; supported: boolean; }`

## system.experimental_scheduleAppUpdate

Takes no arguments.

Returns: `{ activity: { phase: "idle"; } | { output: string[]; phase: "preparing"; startedAt: string; step: string; targetVersion: string; } | { phase: "restarting"; startedAt: string; targetCommit: string | null; targetVersion: string; }; autoUpdate: boolean; available: { behindSince: string | null; channel…`

## system.experimental_setAppUpdateAuto

`args`:

```ts
{
  enabled: boolean;
}
```

Returns: `{ activity: { phase: "idle"; } | { output: string[]; phase: "preparing"; startedAt: string; step: string; targetVersion: string; } | { phase: "restarting"; startedAt: string; targetCommit: string | null; targetVersion: string; }; autoUpdate: boolean; available: { behindSince: string | null; channel…`

## system.installCliSkills

`args`:

```ts
{
  hostIds: string[];
}
```

Returns: `{ results: ({ ok: true; hostId: string; hostName: string; installations: { name: string; path: string; }[]; } | { ok: false; hostId: string; hostName: string; errorMessage: string; })[]; }`

## system.machineEnvironment

Takes no arguments.

Returns: `{ builtInGit: { status: "logged in" | "not logged in" | "overridden" | "disabled"; statusMessage: string; }; variables: { name: string; value: null; secret: true; note: string | null; }[]; }`

## system.mobileAppDownloads

Takes no arguments.

Returns: `{ ios: string; android: string; }`

## system.mobileAppReleases

Takes no arguments.

Returns: `SystemMobileAppReleasesResponse`

## system.providerStates

`args` (optional):

```ts
{
  capability?: "usage";
  environmentId?: string;
  hostId?: string;
  providerId?: string;
}
```

Returns: `{ providers: { [x: string]: unknown; status: "unknown" | "ready" | "not_installed" | "unauthenticated" | "expired" | "unsupported_version"; statusMessage: string | null; accountEmail: string | null; planLabel: string | null; installedVersion: string | null; minimumSupportedVersion: string | null; c…`

## system.quitStatus

Takes no arguments.

Returns: `{ confirmDesktopQuit: boolean; runningAgentCount: number; }`

## system.reloadConfig

Takes no arguments.

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## system.replaceMachineEnvironment

`input`:

```ts
{
  variables: {
    name: string;
    note: string | null;
    value: string | null;
  }
  [];
}
```

Returns: `{ builtInGit: { status: "logged in" | "not logged in" | "overridden" | "disabled"; statusMessage: string; }; variables: { name: string; value: null; secret: true; note: string | null; }[]; }`

## system.setAiServiceSelection

`args`:

```ts
{
  selection: {
    mode: "automatic";
  } | {
    mode: "off";
  } | {
    mode: "service";
    pluginId: string;
    serviceId: string;
  };
  task: "commit-message" | "thread-title" | "voice";
}
```

Returns: `{ selections: { "thread-title": { mode: "automatic"; } | { mode: "off"; } | { mode: "service"; pluginId: string; serviceId: string; }; "commit-message": { mode: "automatic"; } | { mode: "off"; } | { mode: "service"; pluginId: string; serviceId: string; }; voice: { mode: "automatic"; } | { mode: "of…`

## system.setMachineEnvironmentVariable

`input`:

```ts
{
  name: string;
  note: string | null;
  value: string;
}
```

Returns: `{ builtInGit: { status: "logged in" | "not logged in" | "overridden" | "disabled"; statusMessage: string; }; variables: { name: string; value: null; secret: true; note: string | null; }[]; }`

## system.testAiService

`args`:

```ts
{
  task: "commit-message" | "thread-title";
}
```

Returns: `{ ok: true; pluginId: string; serviceId: string; displayName: string; text: string; durationMs: number; } | { ok: false; message: string; durationMs: number; }`

## system.transcribeVoice

**Cannot be called from a script (binary).** It takes file bytes (Blob), and a script can only pass JSON. Write the file on a machine with the write tool, or run a command there.

`args`:

```ts
{
  file: unknown;
  prompt?: string;
}
```

Returns: `{ text: string; }`

## system.uiPreferences.list

`args` (optional):

```ts
{
}
```

Returns: `UiPreferencesResponse`

## system.uiPreferences.reset

`args`:

```ts
{
  key: unknown;
}
```

Returns: `UiPreferenceResponse<Key>`

## system.uiPreferences.set

`args`:

```ts
{
  expectedRevision: number;
  key: unknown;
  value: unknown;
}
```

Returns: `UiPreferenceResponse<Key>`

## system.updateExperiments

`args`:

```ts
{
  bbHarness?: boolean;
  bots?: boolean;
  compactExpiredCache?: boolean;
  connectWebSockets?: boolean;
  dots?: boolean;
  grokBot?: boolean;
  inlineVisEmbedAssets?: boolean;
  performanceDiagnostics?: boolean;
  pluginUpdates?: boolean;
  replyToThreads?: boolean;
  serverMove?: boolean;
  serverRoutes?: boolean;
  sharing?: boolean;
  sidebarPagination?: boolean;
  storedTimeline?: boolean;
}
```

Returns: `{ sharing: boolean; compactExpiredCache: boolean; serverMove: boolean; connectWebSockets: boolean; performanceDiagnostics: boolean; pluginUpdates: boolean; serverRoutes: boolean; inlineVisEmbedAssets: boolean; replyToThreads: boolean; bbHarness: boolean; bots: boolean; dots: boolean; grokBot: boole…`

## system.updateGeneralSettings

`args`:

```ts
{
  allowFastServiceTier?: boolean;
  confirmDesktopQuit?: boolean;
  confirmThreadArchive?: boolean;
  defaultProviderId: string | null;
  earlyAdopter?: boolean;
  idleProviderSessionTimeoutMinutes?: 0 | 10 | 30 | 5 | 60;
  keepHistoryAfterContextClear?: boolean;
  localNetworkEnabled: boolean;
  machineGitCredentialsEnabled: boolean;
  machineServerUrl: string | null;
  managedBranchPrefix: string;
  mutedMcpSignIns?: {
    providerId: string;
    server: string;
  }[];
  onboardingCompletedAt?: string | null;
  providerCompletedTurnDisplay: { [key: string]: unknown };
  providerOrder: string[];
  resumeThreadsAfterRestart?: boolean;
  serverAccessOrder: string[];
  showDiagnosticEvents: boolean;
  showKeyboardHints: boolean;
  showUnhandledProviderEvents?: boolean;
  steerActiveThreadOnEnter: boolean;
  streamerMode: boolean;
  summarizeShellCommands?: boolean;
  telemetryEnabled?: boolean;
  terminalCopyOnSelect?: boolean;
} | {
  allowFastServiceTier?: boolean;
  confirmDesktopQuit?: boolean;
  confirmThreadArchive?: boolean;
  defaultProviderId: string | null;
  earlyAdopter?: boolean;
  idleProviderSessionTimeoutMinutes?: 0 | 10 | 30 | 5 | 60;
  keepHistoryAfterContextClear?: boolean;
  localNetworkEnabled: boolean;
  machineGitCredentialsEnabled: boolean;
  machineServerUrl: string | null;
  managedBranchPrefix: string;
  mutedMcpSignIns?: {
    providerId: string;
    server: string;
  }[];
  onboardingCompletedAt?: string | null;
  providerCompletedTurnDisplay: { [key: string]: unknown };
  providerOrder: string[];
  resumeThreadsAfterRestart?: boolean;
  serverAccessOrder: string[];
  showKeyboardHints: boolean;
  showUnhandledProviderEvents: boolean;
  steerActiveThreadOnEnter: boolean;
  streamerMode: boolean;
  summarizeShellCommands?: boolean;
  telemetryEnabled?: boolean;
  terminalCopyOnSelect?: boolean;
}
```

Returns: `{ showKeyboardHints: boolean; steerActiveThreadOnEnter: boolean; terminalCopyOnSelect: boolean; confirmThreadArchive: boolean; confirmDesktopQuit: boolean; showDiagnosticEvents: boolean; keepHistoryAfterContextClear: boolean; summarizeShellCommands: boolean; resumeThreadsAfterRestart: boolean; prov…`

## system.updateKeyboardSettings

`args`:

```ts
{
  command: string | "app.back" | "browser.find" | "browser.focusLocation" | "browser.reload" | "composer.focus" | "dataDirectory.open" | "file.quickOpen" | "history.back" | "history.forward" | "logs.openServerDaemon" | "modelPicker.cycleModel" | "modelPicker.cycleModelBackward" | "modelPicker.cycleProvider" | "modelPicker.cycleProviderBackward" | "modelPicker.cycleReasoning" | "modelPicker.cycleReasoningBackward" | "modelPicker.toggle" | "notifications.open" | "palette.open" | "pane.close" | "pane.focus.1" | "pane.focus.2" | "pane.focus.3" | "pane.focus.4" | "pane.focus.5" | "pane.focus.6" | "pane.focus.7" | "pane.focus.8" | "pane.focus.down" | "pane.focus.left" | "pane.focus.next" | "pane.focus.previous" | "pane.focus.right" | "pane.focus.up" | "pane.maximize.toggle" | "panel.close" | "panel.fullScreen.toggle" | "panel.newTab" | "panel.nextNewTabItem" | "panel.nextTab" | "panel.previousNewTabItem" | "panel.previousTab" | "panel.reopenClosedTab" | "panel.toggle" | "plugins.enterSafeMode" | "plugins.exitSafeMode" | "plugins.pruneCache" | "question.cancel" | "question.next" | "question.previous" | "question.select.1" | "question.select.2" | "question.select.3" | "question.select.4" | "question.select.5" | "question.select.6" | "question.select.7" | "question.select.8" | "question.select.9" | "question.submit" | "settings.open" | "settings.openServers" | "settings.search" | "sidebar.toggle" | "terminal.find" | "terminal.open" | "thread.archive" | "thread.jump.1" | "thread.jump.2" | "thread.jump.3" | "thread.jump.4" | "thread.jump.5" | "thread.jump.6" | "thread.jump.7" | "thread.jump.8" | "thread.jump.9" | "thread.markRead" | "thread.new" | "thread.next" | "thread.pin" | "thread.previous" | "thread.rename" | "thread.search" | "window.find" | "window.forceReload" | "window.new" | "window.reload" | "workspace.openPreferred";
  platform?: "linux" | "mac" | "windows";
  shortcut: {
    alt: boolean;
    control: boolean;
    key: string;
    meta: boolean;
    mod: boolean;
    shift: boolean;
  } | null;
}[]
```

Returns: `{ command: "thread.rename" | "thread.archive" | "palette.open" | "thread.new" | "thread.search" | "thread.markRead" | "thread.pin" | "thread.previous" | "thread.next" | "history.back" | "history.forward" | "thread.jump.1" | "thread.jump.2" | "thread.jump.3" | "thread.jump.4" | "thread.jump.5" | "th…`

## system.usageLimits

`args` (optional):

```ts
{
  hostId?: string;
  providerId?: string;
  refresh?: boolean;
}
```

Returns: `{ [x: string]: { [x: string]: unknown; status: "ok"; accountEmail: string | null; planLabel: string | null; windows: { [x: string]: unknown; label: string; usedPercent: number; resetsAt: string | null; cost?: { usedUsdCents: number; limitUsdCents: number; } | undefined; }[]; } | { [x: string]: unkn…`

## system.version

`args` (optional):

```ts
{
  force?: boolean;
}
```

Returns: `{ currentCommit: string | null; installKind: "source" | "desktop" | "npm" | null; currentVersion: string; latestVersion: string | null; source: "npm"; updateAvailable: boolean; isDevelopment: boolean; upgradeCommand: string; }`

## Types named above

### SystemAiServicesArgs

```ts
{
}
```

### SystemAppUpdateArgs

```ts
{
  force?: boolean;
}
```

### SystemAttentionArgs

```ts
{
}
```

### SystemCliCommandArgs

```ts
{
}
```

### SystemCliSkillsStatusArgs

```ts
{
  hostIds?: string[];
}
```

### SystemConfigArgs

```ts
{
}
```

### SystemExecutionOptionsArgs

```ts
{
  environmentId?: string;
  hostId?: string;
  preferCached?: boolean;
  projectId?: string;
  providerId?: string;
  selectedModel?: string;
}
```

### SystemProviderStatesArgs

```ts
{
  capability?: "usage";
  environmentId?: string;
  hostId?: string;
  providerId?: string;
}
```

### SystemRecordTelemetryEventOptions

```ts
{
  keepalive: boolean;
}
```

### SystemUiPreferencesArgs

```ts
{
}
```

### SystemUsageLimitsArgs

```ts
{
  hostId?: string;
  providerId?: string;
  refresh?: boolean;
}
```

### SystemVersionArgs

```ts
{
  force?: boolean;
}
```

### SystemVoiceTranscriptionArgs

```ts
{
  file: unknown;
  prompt?: string;
}
```
