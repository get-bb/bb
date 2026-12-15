import { collectOptionalFieldPaths } from "@bb/test-helpers";
import {
  TERMINAL_COLS_MAX,
  TERMINAL_DATA_MAX_BASE64_LENGTH,
  TERMINAL_DATA_MAX_BYTES,
  TERMINAL_ROWS_MAX,
  threadScope,
  turnScope,
  type JsonObject,
} from "@bb/domain";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import * as contract from "../src/index.js";
import {
  HOST_ARTIFACT_MAX_BYTES,
  HOST_DAEMON_PROTOCOL_VERSION,
  HOST_FILE_CHUNK_MAX_BYTES,
  decodeHostDaemonDaemonWsMessage,
  encodeHostDaemonDaemonWsMessage,
  HOST_DAEMON_ONLINE_RPC_COMMAND_TYPES,
  HOST_DAEMON_SETTLED_COMMAND_TYPES,
  hostDaemonEnrollRequestSchema,
  hostDaemonEnrollResponseSchema,
  hostDaemonCommandResultSchemaByType,
  hostDaemonCommandSchema,
  hostDaemonDaemonWsMessageSchema,
  hostDaemonEventBatchRequestSchema,
  hostDaemonEventBatchResponseSchema,
  hostDaemonInteractiveInterruptRequestSchema,
  hostDaemonInteractiveInterruptResponseSchema,
  hostDaemonInjectedSkillSourceSchema,
  hostDaemonInteractiveRequestResponseSchema,
  hostDaemonInteractiveRequestSchema,
  hostDaemonOnlineRpcCommandSchema,
  type HostDaemonOnlineRpcCommandType,
  type HostDaemonRpcCommandType,
  hostDaemonOnlineRpcResponseMessageSchema,
  hostDaemonServerWsMessageSchema,
  hostDaemonSessionOpenRequestSchema,
  hostDaemonSessionOpenResponseSchema,
  hostDaemonTerminalOutputChunkSchema,
  threadStopCommandSchema,
  type HostDaemonSettledCommandType,
} from "../src/index.js";

const CLIENT_REQUEST_ID = "creq_23456789ab";
const ACP_LAUNCH_SPEC = {
  displayName: "Local ACP",
  command: "local-acp",
  args: ["serve"],
  env: {
    LOCAL_ACP_MODE: "test",
  },
  cwd: "/tmp/local-acp",
  modelCli: {
    listArgs: ["models", "list"],
    selectFlag: "--model",
    primaryModels: ["local-default"],
  },
  reasoningCli: {
    flag: "--reasoning-effort",
    supportedLevels: ["low", "medium", "high"],
    levelValues: {
      max: "high",
    },
    defaultLevel: "high",
  },
  nativeReasoning: {
    configId: "reasoning_effort",
    supportedLevels: ["none", "low", "medium", "high", "xhigh", "max"],
    defaultLevel: "medium",
  },
  nativeSkillRoots: {
    user: [".agents/skills"],
    project: [".agents/skills"],
  },
  permissionCli: {
    full: ["--always-approve"],
    insertAfterArgs: 1,
  },
};

type WireResultFixture = Record<string, unknown>;

type OnlineRpcResponseResultFixtures = Record<
  HostDaemonOnlineRpcCommandType,
  WireResultFixture
>;
type SettledResponseResultFixtures = Record<
  HostDaemonSettledCommandType,
  JsonObject
>;

interface OnlineRpcResponseMismatchCase {
  commandType: HostDaemonOnlineRpcCommandType;
  name: string;
  result: JsonObject;
}

interface OnlineRpcResponseRoundTripCase {
  commandType: HostDaemonOnlineRpcCommandType;
  name: string;
  result: JsonObject;
}

const ONLINE_RPC_RESPONSE_RESULT_FIXTURES: OnlineRpcResponseResultFixtures = {
  "environment.hook.run": {},
  "environment.hook.cancel": { status: "terminated" },
  "environment.inspect_cleanup": {
    supported: true,
    active: false,
    pids: [],
    unreadablePids: [],
  },
  "desktop.broker.prove": { proof: "a".repeat(64) },
  "desktop.browser.list_instances": { instances: [] },
  "desktop.browser.list_tabs": { tabs: [] },
  "desktop.browser.create_tab": {
    tab: {
      tabId: "tab",
      threadId: "thread",
      title: "",
      url: "about:blank",
      presentation: "hidden",
      control: null,
    },
  },
  "desktop.browser.reveal_tab": { ok: true },
  "desktop.browser.close_tab": { ok: true },
  "desktop.browser.capture_tab": {
    mimeType: "image/jpeg",
    width: 800,
    height: 600,
    base64: "",
  },
  "desktop.browser.acquire_control": {
    lease: {
      leaseId: "lease",
      controllerLabel: "Agent",
      expiresAt: 1700000000000,
    },
  },
  "desktop.browser.open_connection": {
    wsEndpoint: "ws://127.0.0.1:1234/scoped",
    expiresAt: 1700000000000,
  },
  "desktop.browser.release_control": { ok: true },
  "desktop.browser.list_import_sources": {
    sources: [
      {
        id: "chrome",
        name: "Google Chrome",
        profiles: [{ directory: "Default", name: "Person 1", cookieCount: 12 }],
      },
      {
        id: "safari",
        name: "Safari",
        profiles: [],
        unavailable: "notInstalled",
      },
    ],
  },
  "desktop.browser.import_cookies": {
    ok: true,
    imported: 12,
    skipped: 1,
    skippedDomains: ["example.com"],
  },
  "plugin.host.call": { output: { ok: true } },
  "plugin.host.cancel": { cancelled: true },
  "plugin.host.dispose": { disposed: true },
  "connect-tunnel.ensure-identity": {
    label: "sawyer-air",
    baseDomain: "getbb.app",
  },
  "host.list_files": {
    files: [
      {
        path: "src/index.ts",
        name: "index.ts",
      },
    ],
    truncated: false,
  },
  "host.list_paths": {
    paths: [
      {
        kind: "directory",
        path: "src",
        name: "src",
        score: 0,
        positions: [],
        rootPath: "/tmp/workspace",
      },
      {
        kind: "file",
        path: "src/index.ts",
        name: "index.ts",
        score: 1,
        positions: [0, 4],
        rootPath: "/tmp/workspace",
      },
    ],
    truncated: false,
  },
  "host.mkdir": { ok: true },
  "host.move_path": { ok: true },
  "host.remove_path": { ok: true },
  "host.browse_directory": {
    directory: "/home/me/project",
    parent: "/home/me",
    entries: [
      { kind: "directory", name: "src", path: "/home/me/project/src" },
      { kind: "file", name: "README.md", path: "/home/me/project/README.md" },
    ],
    roots: ["/"],
  },
  "host.find_git_repos": {
    folders: [
      {
        path: "/home/me/repos",
        exists: true,
        gitRoot: null,
        repos: [{ path: "/home/me/repos/api", gitRoot: "/home/me/repos/api" }],
        truncated: false,
      },
    ],
  },
  "host.paths_exist": {
    existence: {
      "/home/me/project": true,
      "/home/me/missing": false,
    },
  },
  "project.inspect": {
    path: "/home/me/project",
    gitRemoteUrl: "git@example.com:me/project.git",
  },
  "project.clone_default_path": {
    path: "/home/me/.bb/checkouts/project",
  },
  "host.pick_folder": {
    path: "/home/me/project",
  },
  "host.list_commands": {
    commands: [
      {
        name: "review",
        source: "skill",
        origin: "project",
        description: "Review the current diff",
        argumentHint: null,
      },
    ],
  },
  "host.list_skills": {
    workspaceSkills: [],
    sharedSkills: [],
    providers: [
      {
        providerId: "claude-code",
        skills: [
          {
            id: `skill_${"a".repeat(64)}`,
            name: "review",
            description: "Review the current diff",
            filePath: "/home/user/.claude/skills/review/SKILL.md",
            rootKind: "provider-user",
            realPath: "/home/user/.claude/skills/review/SKILL.md",
            contentSha256: "a".repeat(64),
            linked: false,
          },
        ],
      },
    ],
  },
  "host.read_workspace_agent_context": {
    agentInstructions: "Prefer small commits.",
    projectSkills: [
      {
        kind: "file",
        directoryName: "review",
        frontmatter: "---\nname: review\ndescription: Review\n---",
      },
      { kind: "oversized", directoryName: "huge", sizeBytes: 11_000_000 },
      { kind: "budget-exceeded", directoryName: "later" },
    ],
    projectSkillsTruncated: false,
    sharedSkills: [],
    folders: [
      { path: "/work/app", exists: true, isGitRepo: true },
      { path: "/data/fixtures", exists: false, isGitRepo: false },
    ],
  },
  "host.delete_skill": {
    deletedPath: "/home/user/.bb/skills/review",
  },
  "host.write_skill": {
    outcome: "written",
    filePath: "/home/user/.bb/skills/review/SKILL.md",
    sha256: "b".repeat(64),
  },
  "host.global_skills_status": {
    entries: [
      {
        name: "bb-cli",
        path: "/home/user/.agents/skills/bb-cli",
        treeHash: "c".repeat(64),
      },
    ],
  },
  "host.install_global_skills": {
    installations: [
      { name: "bb-cli", path: "/home/user/.agents/skills/bb-cli" },
    ],
  },
  "host.inspect_git_checkout": {
    checkout: {
      kind: "branch",
      branchName: "main",
      headSha: "abc123",
    },
  },
  "host.inspect_git_source": {
    checkout: {
      kind: "branch",
      branchName: "main",
      headSha: "abc123",
    },
    defaultBranch: "main",
    defaultBranchRelation: "equal",
    isWorktree: false,
    hasUncommittedChanges: false,
    operation: {
      kind: "none",
    },
    originDefaultBranch: "origin/main",
    defaultWorktreeBaseBranch: "origin/main",
  },
  "host.list_branch_options": {
    branches: ["main"],
    branchesTruncated: false,
    remoteBranches: ["origin/main"],
    remoteBranchesTruncated: false,
    selectedBranch: {
      name: "main",
      kind: "local",
    },
  },
  "host.read_file": {
    path: "/tmp/report.html",
    content: "<!doctype html>",
    contentEncoding: "utf8",
    mimeType: "text/html",
    sizeBytes: 15,
    sha256: "a".repeat(64),
  },
  "host.read_file_chunk": {
    path: "/tmp/clip.mp4",
    content: new Uint8Array([0, 1, 2]),
    offset: 0,
    sizeBytes: 3,
    modifiedAtMs: 1234,
    mimeType: "video/mp4",
    revision: "a".repeat(64),
  },
  "host.write_file": {
    outcome: "written",
    sha256: "c".repeat(64),
    sizeBytes: 12,
  },
  "provider.list_models": {
    models: [
      {
        id: "codex/gpt-5",
        model: "gpt-5",
        displayName: "GPT-5",
        routeProviderId: "openai-codex",
        description: "Test model",
        reasoningDiscovery: "known",
        supportedReasoningEfforts: [
          {
            reasoningEffort: "medium",
            description: "Balanced",
          },
        ],
        defaultReasoningEffort: "medium",
        isDefault: true,
      },
    ],
    selectedOnlyModels: [],
  },
  "provider.list_commands": {
    commands: [
      {
        name: "simplify",
        description: "Simplify the changed code",
        inputHint: "[<target>]",
      },
    ],
  },
  "provider.health": {
    supported: true,
    health: {
      status: "ready",
      statusMessage: null,
      accountEmail: "agent@example.com",
      planLabel: "Pro",
      installedVersion: "1.2.3",
      minimumSupportedVersion: "1.0.0",
      canInstall: true,
      canUpdate: true,
      loginCommand: "agent login",
    },
  },
  "provider.usage": {
    supported: true,
    usage: {
      status: "ok",
      accountEmail: "codex@example.com",
      planLabel: "Pro",
      windows: [
        {
          label: "Current session",
          usedPercent: 6,
          resetsAt: "2026-06-20T05:28:16.000Z",
        },
      ],
    },
  },
  "host.discover_repos": {
    repos: [
      {
        path: "/home/user/projects/bb",
        name: "bb",
        lastActivityAt: "2026-08-05T00:00:00.000Z",
        originUrl: "https://github.com/example/bb",
      },
    ],
    truncated: false,
    unreadableCount: 0,
  },
  "provider.installation.status": {
    executableName: "codex",
    executablePath: null,
    installed: false,
    installSource: "notInstalled",
    currentVersion: null,
    latestVersion: "0.136.0",
    minimumSupportedVersion: "0.136.0",
    npmPackageName: "@openai/codex",
    npmGlobalPackageVersion: null,
    installAction: {
      kind: "install",
      label: "Install",
      command: "npm install -g @openai/codex@latest",
    },
    needsUpdate: false,
    versionUnsupported: false,
  },
  "provider.installation.run": {
    events: [
      {
        type: "started",
        provider: "codex",
        command: "npm install -g @openai/codex@latest",
      },
      {
        type: "completed",
        provider: "codex",
        exitCode: 0,
        signal: null,
        success: true,
      },
    ],
  },
  "server_move.inspect": {
    dataDir: "/home/me/.bb-machines/bb.example.com",
    platform: "linux",
    timeZone: "America/Los_Angeles",
    bbAppVersion: "0.0.5",
    serverEntryAvailable: false,
    existingServerData: null,
    dataDirHasServerData: false,
    portAvailable: true,
    ghAuthenticated: null,
    codexCredentialsPresent: false,
    pathsExist: { "/home/me/plugins/local": false },
    diskFreeBytes: 1_000_000,
  },
  "server_move.probe": { reachable: true, message: null, state: "ready" },
  "server_move.prepare": {
    localServerUrl: "http://127.0.0.1:38886",
    pid: 4242,
  },
  "server_move.activate": { ok: true },
  "server_move.abort": { ok: true },
  "server_move.delete_old_copy": { deleted: true },
};

const SETTLED_RESPONSE_RESULT_FIXTURES: SettledResponseResultFixtures = {
  "thread.rewind.discard": {},
  "thread.rewind.prepare": {
    providerThreadId: "provider-thread-rewind",
  },
  "thread.start": {
    providerThreadId: "provider-thread-123",
  },
  "turn.submit": {
    trace: { spans: [{ name: "bridge.turnStarted", atMs: 4.2 }] },
  },
  "thread.stop": { providerCheckpointId: null },
  "thread.storage.delete": { providerCheckpointId: null },
  "thread.goal.clear": { cleared: true },
  "thread.plan.cancel": { cancelled: true },
  "thread.background_task.stop": { stopped: true },
  "thread.rename": {},
  "thread.archive": {},
  "thread.unarchive": {},
  "interactive.resolve": {},
  "environment.attach": {
    path: "/tmp/env",
    isGitRepo: true,
    isWorktree: false,
    branchName: "bb/env-123",
    defaultBranch: "main",
  },
  "environment.attach.cancel": {
    aborted: true,
  },
  "project.clone": {
    path: "/home/me/.bb/checkouts/project",
    gitRemoteUrl: "git@example.com:me/project.git",
  },
  "workspace.commit": {
    commitSha: "abcdef123456",
    commitSubject: "Checkpoint work",
  },
};

const ADDITIONAL_ONLINE_RPC_RESPONSE_ROUND_TRIP_CASES: OnlineRpcResponseRoundTripCase[] =
  [
    {
      name: "host.read_file not-modified result",
      commandType: "host.read_file",
      result: {
        path: "/tmp/preview.png",
        contentEncoding: "base64",
        mimeType: "image/png",
        sizeBytes: 1024,
        sha256: "a".repeat(64),
        notModified: true,
      },
    },
    {
      name: "host.inspect_git_source mid-merge result",
      commandType: "host.inspect_git_source",
      result: {
        checkout: {
          kind: "branch",
          branchName: "feature/test",
          headSha: "abc123",
        },
        defaultBranch: "main",
        defaultBranchRelation: "equal",
        isWorktree: false,
        hasUncommittedChanges: true,
        operation: { kind: "merge", hasConflicts: true },
        originDefaultBranch: "origin/main",
        defaultWorktreeBaseBranch: "origin/main",
      },
    },
  ];

const ONLINE_RPC_RESPONSE_MISMATCH_CASES: OnlineRpcResponseMismatchCase[] = [
  {
    name: "host.list_files command with a read-file result",
    commandType: "host.list_files",
    result: {
      path: "/tmp/report.html",
      content: "<!doctype html>",
      contentEncoding: "utf8",
      mimeType: "text/html",
      sizeBytes: 15,
    },
  },
  {
    name: "host.read_file command with a list-files result",
    commandType: "host.read_file",
    result: {
      files: [],
      truncated: false,
    },
  },
  {
    name: "provider.list_models command with a provider-list result",
    commandType: "provider.list_models",
    result: {
      providers: [],
    },
  },
  {
    name: "provider.list_models command with unrelated collection result",
    commandType: "provider.list_models",
    result: {
      captures: [],
    },
  },
];

function buildHostRpcResponseMessage(
  commandType: HostDaemonRpcCommandType,
  result: WireResultFixture,
): WireResultFixture {
  return {
    type: "host-rpc.response",
    requestId: `rpc-${commandType}`,
    commandType,
    ok: true,
    result,
  };
}

function expectHostRpcResponseRoundTrip(
  commandType: HostDaemonRpcCommandType,
  result: WireResultFixture,
  name: string,
): void {
  const message = buildHostRpcResponseMessage(commandType, result);
  const encoded = encodeHostDaemonDaemonWsMessage(
    hostDaemonDaemonWsMessageSchema.parse(message),
  );
  const decoded = decodeHostDaemonDaemonWsMessage(
    JSON.parse(encoded.json),
    encoded.attachment,
  );
  if (!decoded.ok) {
    throw new Error(`${name} did not decode`);
  }
  const jsonRoundTripped = decoded.message;

  expect(
    hostDaemonOnlineRpcResponseMessageSchema.parse(jsonRoundTripped),
    name,
  ).toEqual(message);
  expect(hostDaemonDaemonWsMessageSchema.parse(jsonRoundTripped), name).toEqual(
    message,
  );
}

function terminalDataBase64(byteLength: number): string {
  return Buffer.alloc(byteLength, "a").toString("base64");
}

const INTENTIONAL_OPTIONAL_HOST_DAEMON_FIELDS: Record<string, string> = {
  "hostDaemonCommandSchema.resolution.description":
    "the interaction.resolve command's resolution is the persisted union, so it also admits the plugin_submitted arm and the description a plugin's describeSubmission returned. It never reaches the wire: a plugin interaction is settled in the server against its waiting requestInput promise and never queues a daemon command, so an older daemon never sees the field.",
  "hostDaemonCommandSchema.resolution.description.detail":
    "a described submission carries Markdown detail only when the plugin returned some; absence means the row title is the whole row.",
  "hostDaemonCommandSchema.resolution.description.payload":
    "a described submission carries a payload only when the plugin has something for its own timeline renderer; absence means the row renders from title and detail alone.",
  "hostDaemonCommandSchema.resolution.description.title":
    "a described submission overrides the row title only when the plugin returned one; absence means the presentation's completed label stands.",
  "hostDaemonCommandSchema.dynamicTools.alwaysListed":
    "a dynamic tool is marked alwaysListed only to stay in the tool list of an agent whose bridge lists bb tools behind search; the single value true marks it, so absence is the ordinary deferrable tool, and a server or daemon that predates the field omits or strips it.",
  "hostDaemonCommandSchema.dynamicTools.mcpFallback":
    "a dynamic tool names a plugin in mcpFallback only when it comes from that plugin's tool source and stands in for the plugin's MCP server; the runtime leaves it out of a session that has that server attached and strips the field before the bridge. Absence means an ordinary tool; a daemon that predates the field strips it and offers the tool too.",
  "hostDaemonCommandSchema.dynamicTools.namespace":
    "a dynamic tool carries a namespace only for an agent in the bb server, which groups tools by it; the server strips it from machine commands, so it is absent here in practice, and a daemon that predates the field strips it.",
  "hostDaemonCommandSchema.resumeContext.dynamicTools.mcpFallback":
    "as dynamicTools.mcpFallback: set only on a plugin tool source's tool, absent on every other tool.",
  "hostDaemonCommandSchema.resumeContext.dynamicTools.namespace":
    "as dynamicTools.namespace: stripped by the server for machine commands, absent in practice.",
  "hostDaemonCommandSchema.dynamicTools.presentation":
    "a dynamic tool declares a row presentation only when its plugin wrote one; absence means bb renders the call with the standard tool name and the plugin's branding glyph.",
  "hostDaemonCommandSchema.dynamicTools.presentation.badge":
    "a dynamic tool's presentation carries a badge only when there is something to flag about how the call will run; absence means the ordinary case, not a blank badge.",
  "hostDaemonCommandSchema.dynamicTools.presentation.detail":
    "a dynamic tool's presentation has a detail only when the plugin summarized the call; a missing detail means the label and title are the whole summary, not an empty string.",
  "hostDaemonCommandSchema.dynamicTools.presentation.suppress":
    "a dynamic tool's presentation marks suppress only for low-value rows the plugin wants collapsed; absence means render normally.",
  "hostDaemonCommandSchema.dynamicTools.presentation.tint":
    "a dynamic tool's presentation carries a tint only when the plugin wants an accent colour; absence means the neutral row tint, which is not a colour value.",
  "hostDaemonCommandSchema.dynamicTools.presentation.title":
    "a dynamic tool's presentation has a title only when the call has a headline (a path, a query); absence means the label stands alone.",
  "hostDaemonCommandSchema.input.sourceProjectId":
    "a source project exists only on a portable server-facing attachment reference; the server copies it into the destination and strips this field before sending a daemon command.",
  "hostDaemonCommandSchema.input.hostId":
    "a machine exists only on a server-facing absolute-path reference; the server checks it against the thread's machine and strips this field before sending a daemon command.",
  "hostDaemonCommandSchema.input.mimeType":
    "a localFile prompt input carries a mime type only when the uploader determined one; absence means the daemon must sniff or fall back, not that the file is untyped.",
  "hostDaemonCommandSchema.input.name":
    "a localFile prompt input names itself only when the uploader knew a name; absence means the path is the file's only identity, not that it is unnamed.",
  "hostDaemonCommandSchema.input.sizeBytes":
    "a localFile prompt input carries a size only when the uploader measured one; absence means unknown, and no reader may read it as zero.",
  "hostDaemonCommandSchema.input.visibility":
    "a prompt input declares visibility only to hide itself from the person: the single value agent-only marks an input the transcript does not show, so absence is the ordinary visible input.",
  "hostDaemonCommandSchema.inputGroups.sourceProjectId":
    "a source project exists only on a portable server-facing attachment reference; the server copies it into the destination and strips this field before sending grouped input to the daemon.",
  "hostDaemonCommandSchema.inputGroups.hostId":
    "a machine exists only on a server-facing absolute-path reference; the server checks it against the thread's machine and strips this field before sending a daemon command.",
  "hostDaemonCommandSchema.inputGroups.mimeType":
    "a localFile prompt input carries a mime type only when the uploader determined one; absence means the daemon must sniff or fall back, not that the file is untyped.",
  "hostDaemonCommandSchema.inputGroups.name":
    "a localFile prompt input names itself only when the uploader knew a name; absence means the path is the file's only identity, not that it is unnamed.",
  "hostDaemonCommandSchema.inputGroups.sizeBytes":
    "a localFile prompt input carries a size only when the uploader measured one; absence means unknown, and no reader may read it as zero.",
  "hostDaemonCommandSchema.inputGroups.visibility":
    "a prompt input declares visibility only to hide itself from the person: the single value agent-only marks an input the transcript does not show, so absence is the ordinary visible input.",
  "hostDaemonCommandSchema.resumeContext.dynamicTools.alwaysListed":
    "a dynamic tool is marked alwaysListed only to stay in the tool list of an agent whose bridge lists bb tools behind search; the single value true marks it, so absence is the ordinary deferrable tool, and a server or daemon that predates the field omits or strips it.",
  "hostDaemonCommandSchema.resumeContext.dynamicTools.presentation":
    "a dynamic tool declares a row presentation only when its plugin wrote one; absence means bb renders the call with the standard tool name and the plugin's branding glyph.",
  "hostDaemonCommandSchema.resumeContext.dynamicTools.presentation.badge":
    "a dynamic tool's presentation carries a badge only when there is something to flag about how the call will run; absence means the ordinary case, not a blank badge.",
  "hostDaemonCommandSchema.resumeContext.dynamicTools.presentation.detail":
    "a dynamic tool's presentation has a detail only when the plugin summarized the call; a missing detail means the label and title are the whole summary, not an empty string.",
  "hostDaemonCommandSchema.resumeContext.dynamicTools.presentation.suppress":
    "a dynamic tool's presentation marks suppress only for low-value rows the plugin wants collapsed; absence means render normally.",
  "hostDaemonCommandSchema.resumeContext.dynamicTools.presentation.tint":
    "a dynamic tool's presentation carries a tint only when the plugin wants an accent colour; absence means the neutral row tint, which is not a colour value.",
  "hostDaemonCommandSchema.resumeContext.dynamicTools.presentation.title":
    "a dynamic tool's presentation has a title only when the call has a headline (a path, a query); absence means the label stands alone.",
  "hostDaemonInteractiveRequestSchema.interaction.payload.questions.options":
    "a user question omits options when it takes free text only; absence is the question's shape, not missing choices.",
  "hostDaemonInteractiveRequestSchema.interaction.payload.questions.options.description":
    "a question option carries a description only when its label needs a gloss; absence means the label stands alone.",
  "hostDaemonInteractiveRequestSchema.interaction.payload.questions.shortLabel":
    "a user question omits shortLabel when its prompt is short enough to title the row itself.",
  "hostDaemonOnlineRpcCommandSchema.provider.declaredRoots.commands.project.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonOnlineRpcCommandSchema.provider.declaredRoots.commands.user.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonOnlineRpcCommandSchema.provider.declaredRoots.skills.project.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonOnlineRpcCommandSchema.provider.declaredRoots.skills.user.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonOnlineRpcCommandSchema.providers.declaredRoots.commands.project.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonOnlineRpcCommandSchema.providers.declaredRoots.commands.user.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonOnlineRpcCommandSchema.providers.declaredRoots.skills.project.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonOnlineRpcCommandSchema.providers.declaredRoots.skills.user.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonOnlineRpcCommandSchema.sharedRoots.project.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonOnlineRpcCommandSchema.sharedRoots.user.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonOnlineRpcCommandSchema.sharedSkillRoots.project.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonOnlineRpcCommandSchema.sharedSkillRoots.user.skipIfManifest":
    "a provider-native root names a vendor-plugin marker file only when the plugin that knows that vendor layout declares one; absence means every skill-shaped directory under the root is a skill, and core names no vendor path itself.",
  "hostDaemonCommandSchema.targetPath":
    "project.clone omits targetPath when the daemon should derive its default checkout location for the project.",
  "hostDaemonOnlineRpcCommandSchema.expectedSha256":
    "host.write_file may omit expectedSha256 for unconditional writes; a hash is the compare-and-swap guard and null means create-only.",
  "hostDaemonOnlineRpcCommandSchema.ifNoneMatch":
    "host.read_file omits ifNoneMatch for unconditional reads; when present the daemon may omit unchanged file content.",
  "hostDaemonOnlineRpcCommandSchema.mode":
    "host.write_file may omit mode to preserve existing permissions; when present it only controls newly created files.",
  "hostDaemonInteractiveRequestSchema.interaction.payload.subject.presentation.badge":
    "a tool_use approval's presentation carries a badge only when the bridge has something to flag about how the call will run, such as a command opting out of the session sandbox; absence means the ordinary case, not a blank badge.",
  "hostDaemonInteractiveRequestSchema.interaction.payload.subject.presentation.detail":
    "a tool_use approval's presentation has a detail only when the bridge summarized the call; a missing detail means the label and title are the whole summary, not an empty string.",
  "hostDaemonInteractiveRequestSchema.interaction.payload.subject.presentation.suppress":
    "a tool_use approval's presentation marks suppress only for low-value rows the bridge wants collapsed; absence means render normally.",
  "hostDaemonInteractiveRequestSchema.interaction.payload.subject.presentation.tint":
    "a tool_use approval's presentation carries a tint only when the bridge wants an accent colour; absence means the neutral row tint, which is not a colour value.",
  "hostDaemonInteractiveRequestSchema.interaction.payload.subject.presentation.title":
    "a tool_use approval's presentation has a title only when the call has a headline (a path, a query); absence means the label stands alone.",
  "hostDaemonOnlineRpcCommandSchema.cwd":
    "provider.list_models may omit cwd when only user-level provider configuration applies.",
  "hostDaemonOnlineRpcCommandSchema.query":
    "host.list_files may omit a search string to list files without filtering.",
  "hostDaemonOnlineRpcCommandSchema.path":
    "host.browse_directory may omit path to list the host's home directory, which a remote caller cannot resolve.",
  "hostDaemonOnlineRpcCommandSchema.ref":
    "host.read_file may omit ref to read from disk; setting ref switches to git history at that ref.",
  "hostDaemonOnlineRpcCommandSchema.rootPath":
    "host.read_file may omit rootPath only for explicit absolute disk reads; ref-based reads still require it.",
  "hostDaemonOnlineRpcCommandSchema.selectedBranch":
    "host.list_branch_options may omit exact selected-branch classification when the caller only needs a branch option page.",
  "hostDaemonCommandSchema.threadStoragePath":
    "thread.start may include a storage path so the daemon creates the directory before the agent starts.",
  "hostDaemonCommandSchema.fork":
    "thread.start omits fork unless the new thread should clone an existing provider session; absent means a normal start.",
  "hostDaemonCommandSchema.fork.sourceProviderCheckpointId":
    "thread.start.fork names a checkpoint only when the clone should stop at an earlier source turn; absent means clone the session tip.",
  "hostDaemonCommandSchema.inputGroups":
    "thread.start and turn.submit omit inputGroups for ordinary single user-message turns; presence preserves grouped user messages within one turn.",
  "hostDaemonOnlineRpcCommandSchema.selectedModel":
    "A selected model requests its reasoning choices without probing the whole catalog.",
  "hostDaemonCommandSchema.options.reasoningLevel":
    "Absent when the cached model catalog lists the model without this level; preserve the agent setting.",
  "hostDaemonCommandSchema.options.promptMode":
    "thread runtime options carry a prompt mode only when the prompt entered one through the provider's declared composer action.",
  "hostDaemonCommandSchema.options.sessionOptions":
    "thread runtime options carry session option choices only while a user's choice differs from the value the provider last reported; absent means nothing to apply.",
};

describe("cache usage wire compatibility", () => {
  it.each([
    [{}, {}],
    [{ cacheReadInputTokens: 31, cacheWriteInputTokens: 9 }, {}],
    [{ cacheWriteInputTokens: 0 }, {}],
    [{ cacheWriteInputTokens: 9 }, { promptCacheTtlMs: 3_600_000 }],
  ])("preserves legacy and reported cache fields %j %j", (counts, cache) => {
    const usage = {
      totalTokens: 140,
      inputTokens: 80,
      cachedInputTokens: 40,
      outputTokens: 20,
      reasoningOutputTokens: 0,
      ...counts,
    };
    const batch = {
      sessionId: "session-usage",
      eventGroups: [
        {
          threadId: "thread-usage",
          events: [
            {
              type: "thread/tokenUsage/updated",
              threadId: "thread-usage",
              providerThreadId: "provider-usage",
              scope: turnScope("turn-usage"),
              tokenUsage: {
                total: usage,
                last: usage,
                modelContextWindow: null,
                ...cache,
              },
            },
          ],
        },
      ],
    };
    expect(hostDaemonEventBatchRequestSchema.parse(batch)).toEqual(batch);
  });
});

describe("host-daemon local schemas", () => {
  it("parses workspace open target routes", () => {
    expect(
      contract.workspaceOpenTargetSchema.parse({
        id: "custom:my-editor",
        label: "My Editor",
        kind: "editor",
        icon: {
          kind: "builtin",
          name: "vscode",
        },
        capabilities: {
          openDirectory: true,
          openFile: true,
          openFileAtColumn: true,
          openFileAtLine: true,
        },
        remoteSshCapabilities: {
          openDirectory: true,
          openFile: true,
          openFileAtColumn: true,
          openFileAtLine: true,
        },
      }),
    ).toEqual({
      id: "custom:my-editor",
      label: "My Editor",
      kind: "editor",
      icon: {
        kind: "builtin",
        name: "vscode",
      },
      capabilities: {
        openDirectory: true,
        openFile: true,
        openFileAtColumn: true,
        openFileAtLine: true,
      },
      remoteSshCapabilities: {
        openDirectory: true,
        openFile: true,
        openFileAtColumn: true,
        openFileAtLine: true,
      },
    });

    expect(
      contract.workspaceOpenTargetsResponseSchema.parse({
        targets: [
          {
            id: "default-app",
            label: "Default App",
            capabilities: {
              openDirectory: true,
              openFile: true,
              openFileAtLine: false,
            },
          },
          {
            id: "finder",
            label: "Finder",
            capabilities: {
              openDirectory: true,
              openFile: false,
              openFileAtLine: false,
            },
          },
          {
            id: "terminal",
            label: "Terminal",
            capabilities: {
              openDirectory: true,
              openFile: false,
              openFileAtLine: false,
            },
          },
        ],
      }),
    ).toEqual({
      targets: [
        {
          id: "default-app",
          label: "Default App",
          capabilities: {
            openDirectory: true,
            openFile: true,
            openFileAtLine: false,
          },
        },
        {
          id: "finder",
          label: "Finder",
          capabilities: {
            openDirectory: true,
            openFile: false,
            openFileAtLine: false,
          },
        },
        {
          id: "terminal",
          label: "Terminal",
          capabilities: {
            openDirectory: true,
            openFile: false,
            openFileAtLine: false,
          },
        },
      ],
    });

    expect(
      contract.openInTargetRequestSchema.parse({
        lineNumber: 12,
        path: "/tmp/workspace",
        targetId: "zed",
      }),
    ).toEqual({
      context: { kind: "local" },
      columnNumber: null,
      lineNumber: 12,
      path: "/tmp/workspace",
      targetId: "zed",
    });

    expect(
      contract.openInTargetRequestSchema.parse({
        context: {
          kind: "remote-ssh",
          serverOrigin: "https://bb.example.test",
          hostId: "host_remote",
        },
        lineNumber: 12,
        path: "/home/me/project/file.ts",
        targetId: "vscode",
      }),
    ).toEqual({
      context: {
        kind: "remote-ssh",
        serverOrigin: "https://bb.example.test",
        hostId: "host_remote",
      },
      columnNumber: null,
      lineNumber: 12,
      path: "/home/me/project/file.ts",
      targetId: "vscode",
    });
  });

  it("rejects malformed workspace open payloads", () => {
    expect(() =>
      contract.workspaceOpenTargetSchema.parse({
        id: "",
        label: "Unknown",
        capabilities: {
          openDirectory: true,
          openFile: true,
          openFileAtLine: true,
        },
      }),
    ).toThrow();

    expect(() =>
      contract.workspaceOpenTargetSchema.parse({
        id: "custom:bad-icon",
        label: "Bad Icon",
        icon: {
          kind: "data-url",
          dataUrl: "https://example.test/icon.png",
        },
        capabilities: {
          openDirectory: true,
          openFile: true,
          openFileAtLine: true,
        },
      }),
    ).toThrow();

    expect(() =>
      contract.workspaceOpenTargetSchema.parse({
        id: "vscode",
        label: "VS Code",
      }),
    ).toThrow();

    expect(() =>
      contract.workspaceOpenTargetsResponseSchema.parse({
        targets: [
          {
            id: "vscode",
            label: "",
          },
        ],
      }),
    ).toThrow();

    expect(() =>
      contract.openInTargetRequestSchema.parse({
        path: "/tmp/workspace",
      }),
    ).toThrow();

    expect(() =>
      contract.openInTargetRequestSchema.parse({
        lineNumber: 0,
        path: "/tmp/workspace",
        targetId: "zed",
      }),
    ).toThrow();

    expect(() =>
      contract.openInTargetRequestSchema.parse({
        columnNumber: 0,
        lineNumber: 1,
        path: "/tmp/workspace",
        targetId: "zed",
      }),
    ).toThrow();

    expect(() =>
      contract.openInTargetRequestSchema.parse({
        context: {
          kind: "remote-ssh",
          serverOrigin: "not a url",
          hostId: "host_remote",
        },
        lineNumber: 1,
        path: "/tmp/workspace",
        targetId: "vscode",
      }),
    ).toThrow();
  });
});

const BRIDGE_LAUNCH = {
  pluginId: "provider-pi",
  source: { kind: "artifact", digest: "a".repeat(64), byteLength: 4096 },
  providerOptions: {},
  envPassthrough: [],
  capabilities: {
    providerInstallation: false,
    supportsServiceTier: false,
    permissionModes: ["full"],
    supportsThreadArchive: false,
    supportsThreadRename: false,
    fork: "none",
  },
} as const;

const ACP_BRIDGE_LAUNCH = {
  ...BRIDGE_LAUNCH,
  pluginId: "provider-acp",
  providerOptions: { acpLaunchSpec: ACP_LAUNCH_SPEC },
} as const;

const CONTRIBUTED_ENV = [
  {
    name: "PLUGIN_API_URL",
    value: { serverPath: "/plugins/auth-proxy/api" },
    source: { plugin: "auth-proxy" },
    reason: "Route provider traffic through the plugin",
    recordValue: true,
  },
] as const;

describe("host-daemon command schemas", () => {
  it("parses host RPC cancellations and rejects extra fields", () => {
    expect(
      hostDaemonServerWsMessageSchema.parse({
        type: "host-rpc.cancel",
        requestId: "rpc-1",
      }),
    ).toEqual({ type: "host-rpc.cancel", requestId: "rpc-1" });
    expect(
      hostDaemonServerWsMessageSchema.safeParse({
        type: "host-rpc.cancel",
        requestId: "",
      }).success,
    ).toBe(false);
    expect(
      hostDaemonServerWsMessageSchema.safeParse({
        type: "host-rpc.cancel",
        requestId: "rpc-1",
        reason: "superseded",
      }).success,
    ).toBe(false);
  });

  it("accepts a contributed MCP server only with a usable name and an address a machine can reach", () => {
    const server = {
      name: "bb",
      url: { serverPath: "/api/v1/plugins/gateway/http/mcp" },
      headers: { "x-gateway-token": "token-1" },
      source: { plugin: "gateway" },
    };
    const parses = (value: unknown): boolean =>
      contract.hostDaemonMcpServerSchema.safeParse(value).success;

    expect(parses(server)).toBe(true);
    expect(parses({ ...server, url: "https://docs.example/mcp" })).toBe(true);
    expect(parses({ ...server, name: "my server" })).toBe(false);
    expect(parses({ ...server, name: "" })).toBe(false);
    expect(parses({ ...server, url: "file:///etc/passwd" })).toBe(false);
    expect(parses({ ...server, url: { serverPath: "api/v1" } })).toBe(false);
    expect(parses({ ...server, headers: { "x-token": 5 } })).toBe(false);
    expect(parses({ ...server, source: {} })).toBe(false);
    expect(parses({ ...server, timeoutMs: 5 })).toBe(false);
  });

  it("accepts a contributed gitSystemConfig entry only with single-line user fields", () => {
    const entry = {
      name: "GIT_CONFIG_SYSTEM",
      value: {
        gitSystemConfig: {
          userName: "octocat",
          userEmail: "octocat@example.com",
        },
      },
      source: { core: "machine-git" },
      reason: "Fallback Git commit identity",
      recordValue: false,
    };
    const parses = (value: unknown): boolean =>
      contract.hostDaemonContributedEnvEntrySchema.safeParse(value).success;

    expect(parses(entry)).toBe(true);
    expect(
      parses({
        ...entry,
        value: { gitSystemConfig: { userName: "", userEmail: "a@b.c" } },
      }),
    ).toBe(false);
    expect(
      parses({
        ...entry,
        value: {
          gitSystemConfig: {
            userName: "octocat\n[credential]\nhelper = evil",
            userEmail: "a@b.c",
          },
        },
      }),
    ).toBe(false);
    expect(
      parses({
        ...entry,
        value: {
          gitSystemConfig: {
            userName: "octocat",
            userEmail: "a@b.c",
            extra: "1",
          },
        },
      }),
    ).toBe(false);
  });

  it("accepts only daemons that preserve optional user questions", () => {
    expect(contract.isCompatibleHostDaemonProtocolVersion(245)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(246)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(247)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(248)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(249)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(250)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(251)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(252)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(253)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(254)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(255)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(256)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(257)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(258)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(259)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(260)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(261)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(262)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(263)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(264)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(265)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(266)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(267)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(268)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(269)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(270)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(271)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(272)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(273)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(274)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(275)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(276)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(277)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(278)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(279)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(280)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(281)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(282)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(283)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(284)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(285)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(286)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(287)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(288)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(289)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(290)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(291)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(292)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(293)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(294)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(295)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(296)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(297)).toBe(false);
    expect(contract.isCompatibleHostDaemonProtocolVersion(298)).toBe(true);
    expect(contract.hostDaemonSupportsDesktopBrokerProof(247)).toBe(false);
    expect(contract.hostDaemonSupportsDesktopBrokerProof(248)).toBe(true);
  });

  it.each([
    [256, true],
    [257, false],
  ])(
    "validates controller labels with %i Unicode code points",
    (length, valid) => {
      const command = {
        type: "desktop.browser.acquire_control",
        instanceId: "instance",
        generation: "generation",
        threadId: "thread",
        leaseId: "lease",
        tabIds: ["tab"],
        controllerLabel: "😀".repeat(length),
        expiresAt: 1700000000000,
      };
      expect(hostDaemonOnlineRpcCommandSchema.safeParse(command).success).toBe(
        valid,
      );
    },
  );

  it("uses relative host-plugin timeouts and bounds artifact declarations", () => {
    const command = {
      type: "plugin.host.call" as const,
      pluginId: "fixture",
      generation: "generation-1",
      artifact: {
        digest: "a".repeat(64),
        byteLength: 1,
      },
      callId: "call-1",
      method: "echo",
      input: null,
      timeoutMs: 10_000,
    };
    expect(hostDaemonOnlineRpcCommandSchema.safeParse(command).success).toBe(
      true,
    );
    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({
        ...command,
        timeoutMs: undefined,
        deadlineUnixMs: Date.now() + 10_000,
      }).success,
    ).toBe(false);
    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({
        ...command,
        artifact: {
          ...command.artifact,
          byteLength: HOST_ARTIFACT_MAX_BYTES + 1,
        },
      }).success,
    ).toBe(false);
  });

  it("requires an explicit intent and aim on a thread stop command", () => {
    const base = {
      environmentId: "env_1",
      threadId: "thr_1",
      type: "thread.stop" as const,
    };
    expect(threadStopCommandSchema.safeParse(base).success).toBe(false);
    expect(
      threadStopCommandSchema.safeParse({ ...base, intent: "release" }).success,
    ).toBe(false);
    expect(
      threadStopCommandSchema.safeParse({
        ...base,
        intent: "release",
        aimedAt: null,
      }).success,
    ).toBe(true);
    expect(
      threadStopCommandSchema.safeParse({
        ...base,
        intent: "interrupt",
        aimedAt: { turnId: null, requestIds: ["creq_2222222222"] },
      }).success,
    ).toBe(true);
    expect(
      threadStopCommandSchema.safeParse({
        ...base,
        intent: "pause",
        aimedAt: null,
      }).success,
    ).toBe(false);
  });

  it("binds Plan cancellation to a required turn id and typed result", () => {
    expect(
      hostDaemonCommandSchema.parse({
        type: "thread.plan.cancel",
        environmentId: "env_123",
        threadId: "thr_123",
        expectedTurnId: "turn-plan-123",
      }),
    ).toMatchObject({
      type: "thread.plan.cancel",
      expectedTurnId: "turn-plan-123",
    });
    expect(
      hostDaemonCommandSchema.safeParse({
        type: "thread.plan.cancel",
        environmentId: "env_123",
        threadId: "thr_123",
      }).success,
    ).toBe(false);
    expect(
      hostDaemonCommandResultSchemaByType["thread.plan.cancel"].parse({
        cancelled: true,
      }),
    ).toEqual({ cancelled: true });
    expect(
      hostDaemonCommandResultSchemaByType["thread.plan.cancel"].safeParse({})
        .success,
    ).toBe(false);
  });

  it("preserves optional USD spend amounts on usage windows", () => {
    expect(
      contract.providerUsageWindowSchema.parse({
        label: "On-demand spend",
        usedPercent: 10,
        resetsAt: null,
        cost: { usedUsdCents: 500, limitUsdCents: 5_000 },
      }),
    ).toEqual({
      label: "On-demand spend",
      usedPercent: 10,
      resetsAt: null,
      cost: { usedUsdCents: 500, limitUsdCents: 5_000 },
    });
  });

  it("parses valid workspace and provisioning commands", () => {
    expect(
      hostDaemonEnrollRequestSchema.parse({
        hostId: "host_123",
        hostName: "test-host",
      }),
    ).toMatchObject({
      hostId: "host_123",
    });

    expect(
      hostDaemonEnrollResponseSchema.parse({
        hostId: "host_123",
        hostKey: "bbdh_example",
      }),
    ).toMatchObject({
      hostId: "host_123",
    });

    expect(
      hostDaemonCommandSchema.parse({
        type: "workspace.commit",
        environmentId: "env_123",
        workspaceContext: {
          workspacePath: "/tmp/workspace",
        },
        message: "Checkpoint work",
      }),
    ).toMatchObject({
      type: "workspace.commit",
      environmentId: "env_123",
      message: "Checkpoint work",
    });

    expect(() =>
      hostDaemonCommandSchema.parse({
        type: "environment.attach",
        contributedEnv: [],
        environmentId: "env_123",
        initiator: {
          threadId: "thr_123",
          provisioningId: "tpv_123",
        },
        workspaceProvisionType: "managed-worktree",
        sourcePath: "/tmp/project",
        targetPath: "/tmp/project/.bb/env",
        branchName: "bb/env-123",
        baseBranch: null,
        setupTimeoutMs: 900000,
      }),
    ).toThrow();

    expect(() =>
      hostDaemonCommandSchema.parse({
        type: "environment.attach",
        contributedEnv: [],
        environmentId: "env_personal",
        initiator: null,
        workspaceProvisionType: "personal",
        targetPath: "/tmp/bb/personal-workspaces/env_personal",
      }),
    ).toThrow();

    expect(
      hostDaemonCommandSchema.parse({
        type: "environment.attach",
        environmentId: "env_123",
        initiator: null,
        path: "/tmp/project",
      }),
    ).toMatchObject({
      type: "environment.attach",
      path: "/tmp/project",
    });

    expect(
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_files",
        followRootSymlink: false,
        path: "/tmp/workspace",
        limit: 1000,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
      }),
    ).toMatchObject({
      type: "host.list_files",
      followRootSymlink: false,
      path: "/tmp/workspace",
      limit: 1000,
      includeHidden: true,
      respectGitIgnore: false,
      excludeNames: [],
    });

    expect(
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_paths",
        rootPaths: ["/tmp/workspace"],
        followRootSymlink: false,
        limit: 1000,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
        includeFiles: true,
        includeDirectories: true,
      }),
    ).toMatchObject({
      type: "host.list_paths",
      rootPaths: ["/tmp/workspace"],
      followRootSymlink: false,
      limit: 1000,
      includeHidden: true,
      respectGitIgnore: false,
      excludeNames: [],
      includeFiles: true,
      includeDirectories: true,
    });

    const root = (
      path: string,
      options: Partial<{
        recursive: boolean;
        ancestors: boolean;
        namePrefix: string;
      }> = {},
    ) => ({
      path,
      recursive: false,
      ancestors: false,
      namePrefix: "",
      ...options,
    });
    const emptyRoots = { user: [], project: [] };
    const resolution = { contributedEnv: [], timeoutMs: 29_000 };
    expect(
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_commands",
        cwd: "/tmp/workspace",
        provider: {
          providerId: "acp-amp",
          declaredRoots: {
            skills: {
              user: [root(".agents/skills")],
              project: [
                root(".amp/skills", { recursive: true, ancestors: true }),
              ],
            },
            commands: { ...emptyRoots, project: [root(".amp/commands")] },
          },
          resolver: {
            pluginId: "bb--provider-acp",
            generation: "gen-1",
            artifact: { digest: "a".repeat(64), byteLength: 128 },
          },
        },
        resolution,
      }),
    ).toMatchObject({
      type: "host.list_commands",
      provider: {
        providerId: "acp-amp",
        declaredRoots: {
          skills: {
            project: [
              { path: ".amp/skills", recursive: true, ancestors: true },
            ],
          },
        },
        resolver: { pluginId: "bb--provider-acp" },
      },
    });

    expect(
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_skills",
        cwd: "/tmp/workspace",
        providers: [],
        sharedRoots: { ...emptyRoots, user: [root(".agents/skills")] },
        resolution,
      }),
    ).toMatchObject({
      type: "host.list_skills",
      sharedRoots: { user: [{ path: ".agents/skills" }] },
    });

    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_commands",
        providerId: "pi",
        cwd: "/tmp/workspace",
        nativeSkillRoots: { user: [".pi/agent/skills"], project: [] },
      }),
    ).toThrow();
    const withRoots = (skills: Record<string, unknown>) => ({
      type: "host.list_commands",
      cwd: "/tmp/workspace",
      provider: {
        providerId: "pi",
        declaredRoots: {
          skills: { ...emptyRoots, ...skills },
          commands: emptyRoots,
        },
        resolver: null,
      },
      resolution,
    });
    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse(
        withRoots({ absolute: [root("/home/dev/.pi/agent/skills")] }),
      ),
    ).toThrow(/Unrecognized key[^\n]*absolute/u);
    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse(
        withRoots({ user: [root("/home/dev/.pi/agent/skills")] }),
      ),
    ).toThrow(/relative paths without dot segments/u);
    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse(
        withRoots({ user: [root(".pi/skills", { ancestors: true })] }),
      ),
    ).toThrow(/Only project roots may walk ancestors/u);
    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse(
        withRoots({ user: [root(".pi/skills"), root(".pi/skills")] }),
      ),
    ).toThrow(/must not repeat a path/u);
    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse(
        withRoots({ user: [root(".pi/skills", { namePrefix: "bad prefix" })] }),
      ),
    ).toThrow(/ending in ':'/u);

    expect(
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_branch_options",
        path: "/tmp/workspace",
        query: "release",
        selectedBranch: "origin/main",
        limit: 50,
        remoteRefresh: "background",
      }),
    ).toMatchObject({
      type: "host.list_branch_options",
      path: "/tmp/workspace",
      query: "release",
      selectedBranch: "origin/main",
      limit: 50,
      remoteRefresh: "background",
    });

    expect(
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.inspect_git_source",
        path: "/tmp/workspace",
        remoteRefresh: "background",
      }),
    ).toMatchObject({
      type: "host.inspect_git_source",
      path: "/tmp/workspace",
      remoteRefresh: "background",
    });

    expect(
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.read_file",
        followRootSymlink: false,
        path: "/tmp/bb-data/thread-storage/thread-123/notes.md",
        rootPath: "/tmp/bb-data/thread-storage/thread-123",
        ifNoneMatch: {
          kind: "sha256",
          values: ["a".repeat(64)],
        },
      }),
    ).toMatchObject({
      type: "host.read_file",
      followRootSymlink: false,
      path: "/tmp/bb-data/thread-storage/thread-123/notes.md",
      rootPath: "/tmp/bb-data/thread-storage/thread-123",
      ifNoneMatch: {
        kind: "sha256",
        values: ["a".repeat(64)],
      },
    });

    expect(
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.read_file",
        path: "/tmp/bb-data/thread-storage/thread-123/notes.md",
        followRootSymlink: false,
      }),
    ).toMatchObject({
      type: "host.read_file",
      path: "/tmp/bb-data/thread-storage/thread-123/notes.md",
      followRootSymlink: false,
    });

    expect(
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.read_file",
        path: "/tmp/bb-data/thread-storage/thread-123/notes.md",
        rootPath: "/tmp/bb-data/thread-storage/thread-123",
        followRootSymlink: false,
        ref: "HEAD",
      }),
    ).toMatchObject({
      type: "host.read_file",
      followRootSymlink: false,
      path: "/tmp/bb-data/thread-storage/thread-123/notes.md",
      rootPath: "/tmp/bb-data/thread-storage/thread-123",
      ref: "HEAD",
    });

    expect(
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.read_file",
        path: "/tmp/skills/linked/references/layout.md",
        rootPath: "/tmp/skills/linked",
        followRootSymlink: true,
      }),
    ).toMatchObject({
      type: "host.read_file",
      rootPath: "/tmp/skills/linked",
      followRootSymlink: true,
    });

    expect(
      hostDaemonCommandSchema.parse({
        type: "interactive.resolve",
        environmentId: "env_123",
        threadId: "thr_123",
        interactionId: "pint_123",
        providerId: "codex",
        providerThreadId: "provider-thread-123",
        providerRequestId: "request-123",
        resolution: {
          decision: "allow_for_session",
          grantedPermissions: null,
        },
      }),
    ).toMatchObject({
      type: "interactive.resolve",
      interactionId: "pint_123",
      resolution: {
        decision: "allow_for_session",
      },
    });
  });

  it("rejects online-RPC-only read commands from the settled command schema", () => {
    const onlineReadCommands = [
      {
        type: "host.list_files",
        followRootSymlink: false,
        path: "/tmp/workspace",
        limit: 100,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
      },
      {
        type: "host.list_paths",
        rootPaths: ["/tmp/workspace"],
        followRootSymlink: false,
        limit: 100,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
        includeFiles: true,
        includeDirectories: true,
      },
      {
        type: "host.list_branch_options",
        path: "/tmp/workspace",
        limit: 50,
        remoteRefresh: "blocking",
      },
      {
        type: "host.inspect_git_source",
        path: "/tmp/workspace",
        remoteRefresh: "blocking",
      },
      {
        type: "host.read_file",
        path: "/tmp/workspace/README.md",
        rootPath: "/tmp/workspace",
        followRootSymlink: false,
      },
      {
        type: "provider.list_models",
        contributedEnv: [],
        providerId: "codex",
        bridgeLaunch: BRIDGE_LAUNCH,
      },
    ];

    for (const command of onlineReadCommands) {
      expect(() => hostDaemonCommandSchema.parse(command)).toThrow();
      expect(hostDaemonOnlineRpcCommandSchema.parse(command)).toMatchObject({
        type: command.type,
      });
    }
  });

  it("rejects malformed environment.attach commands at parse time", () => {
    expect(() =>
      hostDaemonCommandSchema.parse({
        type: "environment.provision",
        environmentId: "env_123",
        initiator: null,
        path: "/tmp/project",
        checkout: null,
      }),
    ).toThrow();
    expect(() =>
      hostDaemonCommandSchema.parse({
        type: "environment.attach",
        contributedEnv: [],
        environmentId: "env_123",
        initiator: null,
        workspaceProvisionType: "managed-worktree",
        sourcePath: "/tmp/project",
        targetPath: "/tmp/project/.bb/env",
      }),
    ).toThrow();

    expect(() =>
      hostDaemonCommandSchema.parse({
        type: "environment.attach",
        contributedEnv: [],
        environmentId: "env_123",
        initiator: null,
      }),
    ).toThrow();

    expect(() =>
      hostDaemonCommandSchema.parse({
        type: "environment.attach",
        contributedEnv: [],
        environmentId: "env_123",
        initiator: null,
        path: "/tmp/project",
        checkout: { kind: "new", name: "bb/env-123" },
      }),
    ).toThrow();

    expect(() =>
      hostDaemonCommandSchema.parse({
        type: "environment.attach",
        contributedEnv: [],
        environmentId: "env_123",
        initiator: null,
        path: "/tmp/project",
        checkout: { kind: "existing" },
      }),
    ).toThrow();

    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.read_file",
        followRootSymlink: false,
        path: "/tmp/bb-data/thread-storage/thread-123/notes.md",
        ref: "HEAD",
      }),
    ).toThrow();

    for (const command of [
      {
        type: "host.read_file",
        path: "/tmp/workspace/README.md",
        followRootSymlink: true,
      },
      {
        type: "host.read_file",
        path: "/tmp/workspace/README.md",
        rootPath: "/tmp/workspace",
        followRootSymlink: true,
        ref: "HEAD",
      },
    ]) {
      expect(() => hostDaemonOnlineRpcCommandSchema.parse(command)).toThrow();
    }
  });

  it("requires environmentId on thread and turn commands", () => {
    expect(() =>
      hostDaemonCommandSchema.parse({
        type: "thread.start",
        bridgeLaunch: BRIDGE_LAUNCH,
        threadId: "thr_123",
        workspaceContext: {
          workspacePath: "/tmp/workspace",
        },
        projectId: "proj_123",
        providerId: "codex",
        options: {
          model: "gpt-5",
          serviceTier: "default",
          reasoningLevel: "medium",
          providerOptions: {},
          permissionMode: "full",
          permissionScope: "full",
          approvalReviewer: null,
          permissionEscalation: null,
        },
        instructions: "Be concise.",
        additionalWorkspaceFolders: [],
        dynamicTools: [],
        mcpServers: [],
        contributedEnv: [],
        injectedSkillSources: [],
        instructionMode: "append",
        requestId: CLIENT_REQUEST_ID,
        input: [{ type: "text", text: "hello", mentions: [] }],
      }),
    ).toThrow();

    expect(() =>
      hostDaemonCommandSchema.parse({
        type: "turn.submit",
        bridgeLaunch: BRIDGE_LAUNCH,
        threadId: "thr_123",
        requestId: CLIENT_REQUEST_ID,
        input: [{ type: "text", text: "follow up", mentions: [] }],
        options: {
          model: "gpt-5",
          serviceTier: "default",
          reasoningLevel: "medium",
          providerOptions: {},
          permissionMode: "full",
          permissionScope: "full",
          approvalReviewer: null,
          permissionEscalation: null,
        },
        resumeContext: {
          bridgeLaunch: BRIDGE_LAUNCH,
          workspaceContext: {
            workspacePath: "/tmp/workspace",
          },
          projectId: "proj_123",
          providerId: "codex",
          providerThreadId: "prov_123",
          providerThreadPrompted: true,
          instructions: "Be concise.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          instructionMode: "append",
        },
        target: { mode: "start" },
      }),
    ).toThrow();
  });

  it("parses section mentions in thread.start", () => {
    expect(
      hostDaemonCommandSchema.parse({
        type: "thread.start",
        bridgeLaunch: BRIDGE_LAUNCH,
        environmentId: "env_123",
        threadId: "thr_123",
        workspaceContext: {
          workspacePath: "/tmp/workspace",
        },
        projectId: "proj_123",
        providerId: "codex",
        requestId: CLIENT_REQUEST_ID,
        input: [
          {
            type: "text",
            text: "@release",
            mentions: [
              {
                start: 0,
                end: 8,
                resource: {
                  kind: "section",
                  sectionId: "sec_release",
                  label: "Release QA",
                },
              },
            ],
          },
        ],
        options: {
          model: "gpt-5",
          serviceTier: "default",
          reasoningLevel: "medium",
          providerOptions: {},
          permissionMode: "full",
          permissionScope: "full",
          approvalReviewer: null,
          permissionEscalation: null,
        },
        instructions: "Be a helpful thread.",
        additionalWorkspaceFolders: [],
        dynamicTools: [
          {
            name: "notify_user",
            description: "Send a thread-visible update",
            inputSchema: { type: "object" },
          },
        ],
        mcpServers: [
          {
            name: "bb",
            url: { serverPath: "/api/v1/plugins/gateway/http/mcp" },
            headers: { "x-gateway-token": "token-1" },
            source: { plugin: "gateway" },
          },
          {
            name: "docs",
            url: "https://docs.example/mcp",
            headers: {},
            source: { plugin: "docs" },
          },
        ],
        contributedEnv: [],
        injectedSkillSources: [],
        instructionMode: "replace",
      }),
    ).toMatchObject({
      type: "thread.start",
      bridgeLaunch: BRIDGE_LAUNCH,
      mcpServers: [
        { name: "bb", url: { serverPath: "/api/v1/plugins/gateway/http/mcp" } },
        { name: "docs", url: "https://docs.example/mcp" },
      ],
      input: [
        {
          mentions: [
            {
              resource: {
                kind: "section",
                sectionId: "sec_release",
                label: "Release QA",
              },
            },
          ],
        },
      ],
      workspaceContext: {
        workspacePath: "/tmp/workspace",
      },
    });
  });

  it.each([
    {
      permissionMode: "accept-edits" as const,
      permissionScope: "workspace" as const,
      approvalReviewer: "user" as const,
    },
    {
      permissionMode: "auto" as const,
      permissionScope: "workspace" as const,
      approvalReviewer: "automatic" as const,
    },
  ])(
    "parses explicit $permissionMode runtime enforcement",
    ({ permissionMode, permissionScope, approvalReviewer }) => {
      const command = {
        type: "thread.start" as const,
        bridgeLaunch: BRIDGE_LAUNCH,
        environmentId: "env_123",
        threadId: "thr_123",
        workspaceContext: {
          workspacePath: "/tmp/workspace",
        },
        projectId: "proj_123",
        providerId: "codex",
        requestId: CLIENT_REQUEST_ID,
        input: [{ type: "text" as const, text: "hello", mentions: [] }],
        options: {
          model: "gpt-5",
          serviceTier: "default" as const,
          reasoningLevel: "medium" as const,
          providerOptions: {},
          permissionMode,
          permissionScope,
          approvalReviewer,
          permissionEscalation: "ask" as const,
        },
        instructions: "Be concise.",
        additionalWorkspaceFolders: [],
        dynamicTools: [],
        mcpServers: [],
        contributedEnv: [],
        injectedSkillSources: [],
        instructionMode: "append" as const,
      };

      expect(hostDaemonCommandSchema.parse(command)).toMatchObject({
        options: { permissionMode, permissionScope, approvalReviewer },
      });
      expect(
        hostDaemonCommandSchema.safeParse({
          ...command,
          options: { ...command.options, permissionScope: "full" },
        }).success,
      ).toBe(false);
    },
  );

  it("rejects grouped commands whose flat input disagrees with inputGroups", () => {
    const threadStartCommand = {
      type: "thread.start",
      bridgeLaunch: BRIDGE_LAUNCH,
      environmentId: "env_123",
      threadId: "thr_123",
      workspaceContext: {
        workspacePath: "/tmp/workspace",
      },
      projectId: "proj_123",
      providerId: "codex",
      requestId: CLIENT_REQUEST_ID,
      input: [{ type: "text", text: "different", mentions: [] }],
      inputGroups: [[{ type: "text", text: "grouped", mentions: [] }]],
      options: {
        model: "gpt-5",
        serviceTier: "default",
        reasoningLevel: "medium",
        providerOptions: {},
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      },
      instructions: "Be a helpful thread.",
      additionalWorkspaceFolders: [],
      dynamicTools: [],
      mcpServers: [],
      contributedEnv: [],
      injectedSkillSources: [],
      instructionMode: "replace",
    };

    expect(() => hostDaemonCommandSchema.parse(threadStartCommand)).toThrow(
      /flattened inputGroups/u,
    );
    expect(() =>
      hostDaemonCommandSchema.parse({
        ...threadStartCommand,
        fork: { sourceProviderThreadId: "provider-source" },
        input: [],
      }),
    ).toThrow(/flattened inputGroups/u);

    const turnSubmitCommand = {
      type: "turn.submit",
      bridgeLaunch: BRIDGE_LAUNCH,
      environmentId: "env_123",
      threadId: "thr_123",
      requestId: CLIENT_REQUEST_ID,
      input: [{ type: "text", text: "different", mentions: [] }],
      inputGroups: [[{ type: "text", text: "grouped", mentions: [] }]],
      options: {
        model: "gpt-5",
        serviceTier: "default",
        reasoningLevel: "medium",
        providerOptions: {},
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      },
      resumeContext: {
        bridgeLaunch: BRIDGE_LAUNCH,
        workspaceContext: {
          workspacePath: "/tmp/workspace",
        },
        projectId: "proj_123",
        providerId: "codex",
        providerThreadId: "provider_123",
        providerThreadPrompted: true,
        instructions: "Be a helpful coding agent.",
        additionalWorkspaceFolders: [],
        dynamicTools: [],
        mcpServers: [],
        contributedEnv: [],
        injectedSkillSources: [],
        instructionMode: "append",
      },
      target: { mode: "start" },
    };
    expect(() => hostDaemonCommandSchema.parse(turnSubmitCommand)).toThrow(
      /flattened inputGroups/u,
    );
  });

  it("round-trips a provider's declared launch spec on provider.list_models, thread.start, and turn.submit", () => {
    const providerListModelsCommand = {
      type: "provider.list_models",
      contributedEnv: [],
      bridgeLaunch: ACP_BRIDGE_LAUNCH,
      providerId: "acp-local",
      cwd: "/tmp/workspace",
    };
    const providerListModelsRoundTrip = JSON.parse(
      JSON.stringify(providerListModelsCommand),
    );

    expect(
      hostDaemonOnlineRpcCommandSchema.parse(providerListModelsRoundTrip),
    ).toEqual(providerListModelsCommand);
    expect(
      hostDaemonServerWsMessageSchema.parse({
        type: "host-rpc.request",
        requestId: "rpc-acp-models",
        command: providerListModelsRoundTrip,
      }),
    ).toEqual({
      type: "host-rpc.request",
      requestId: "rpc-acp-models",
      command: providerListModelsCommand,
    });

    const threadStartCommand = {
      type: "thread.start",
      bridgeLaunch: ACP_BRIDGE_LAUNCH,
      environmentId: "env_123",
      threadId: "thr_123",
      workspaceContext: {
        workspacePath: "/tmp/workspace",
      },
      projectId: "proj_123",
      providerId: "acp-local",
      requestId: CLIENT_REQUEST_ID,
      input: [{ type: "text", text: "hello", mentions: [] }],
      options: {
        model: "acp-default",
        serviceTier: "default",
        reasoningLevel: "medium",
        providerOptions: {},
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      },
      instructions: "Be a helpful thread.",
      additionalWorkspaceFolders: [],
      dynamicTools: [],
      mcpServers: [],
      contributedEnv: CONTRIBUTED_ENV,
      injectedSkillSources: [],
      instructionMode: "append",
    };
    const threadStartRoundTrip = JSON.parse(JSON.stringify(threadStartCommand));

    expect(hostDaemonCommandSchema.parse(threadStartRoundTrip)).toEqual(
      threadStartCommand,
    );

    const turnSubmitCommand = {
      type: "turn.submit",
      bridgeLaunch: ACP_BRIDGE_LAUNCH,
      environmentId: "env_123",
      threadId: "thr_123",
      requestId: CLIENT_REQUEST_ID,
      input: [{ type: "text", text: "follow up", mentions: [] }],
      options: {
        model: "acp-default",
        serviceTier: "default",
        reasoningLevel: "medium",
        providerOptions: {},
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      },
      resumeContext: {
        bridgeLaunch: ACP_BRIDGE_LAUNCH,
        workspaceContext: {
          workspacePath: "/tmp/workspace",
        },
        projectId: "proj_123",
        providerId: "acp-local",
        providerThreadId: "provider_123",
        providerThreadPrompted: true,
        instructions: "Be a helpful thread.",
        additionalWorkspaceFolders: [],
        dynamicTools: [],
        mcpServers: [],
        contributedEnv: CONTRIBUTED_ENV,
        injectedSkillSources: [],
        instructionMode: "append",
      },
      target: { mode: "start" },
    };
    const turnSubmitRoundTrip = JSON.parse(JSON.stringify(turnSubmitCommand));

    expect(hostDaemonCommandSchema.parse(turnSubmitRoundTrip)).toEqual(
      turnSubmitCommand,
    );

    const withoutBridgeLaunch: Record<string, unknown> = {
      ...threadStartRoundTrip,
    };
    delete withoutBridgeLaunch.bridgeLaunch;
    expect(hostDaemonCommandSchema.safeParse(withoutBridgeLaunch).success).toBe(
      false,
    );
  });

  it("round-trips bridge launch specs and rejects malformed artifact sources", () => {
    const bridgeLaunch = {
      pluginId: "provider-echo",
      source: {
        kind: "artifact",
        digest: "a".repeat(64),
        byteLength: 4096,
      },
      capabilities: {
        providerInstallation: true,
        supportsServiceTier: true,
        permissionModes: ["accept-edits", "full"],
        supportsThreadArchive: false,
        supportsThreadRename: false,
        fork: "tip",
      },
      providerOptions: { launch: { command: "echo-agent" } },
      envPassthrough: ["BB_ECHO_AGENT_EXECUTABLE"],
    };

    const providerListModelsCommand = {
      type: "provider.list_models",
      contributedEnv: [],
      providerId: "echo-agent",
      bridgeLaunch,
      cwd: "/tmp/workspace",
    };
    expect(
      hostDaemonOnlineRpcCommandSchema.parse(
        JSON.parse(JSON.stringify(providerListModelsCommand)),
      ),
    ).toEqual(providerListModelsCommand);

    const threadStartCommand = {
      type: "thread.start",
      environmentId: "env_123",
      threadId: "thr_123",
      workspaceContext: {
        workspacePath: "/tmp/workspace",
      },
      projectId: "proj_123",
      providerId: "echo-agent",
      bridgeLaunch,
      requestId: CLIENT_REQUEST_ID,
      input: [{ type: "text", text: "hello", mentions: [] }],
      options: {
        model: "echo-default",
        serviceTier: "default",
        reasoningLevel: "medium",
        providerOptions: {},
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      },
      instructions: "Be a helpful thread.",
      additionalWorkspaceFolders: [],
      dynamicTools: [],
      mcpServers: [],
      contributedEnv: [],
      injectedSkillSources: [],
      instructionMode: "append",
    };
    expect(
      hostDaemonCommandSchema.parse(
        JSON.parse(JSON.stringify(threadStartCommand)),
      ),
    ).toEqual(threadStartCommand);

    const goalClearCommand = {
      type: "thread.goal.clear",
      environmentId: "env_123",
      threadId: "thr_123",
      options: threadStartCommand.options,
      bridgeLaunch,
      resumeContext: {
        workspaceContext: threadStartCommand.workspaceContext,
        projectId: "proj_123",
        providerId: "echo-agent",
        providerThreadId: "provider_123",
        providerThreadPrompted: true,
        bridgeLaunch,
        instructions: "Be a helpful thread.",
        additionalWorkspaceFolders: [],
        dynamicTools: [],
        mcpServers: [],
        contributedEnv: [],
        injectedSkillSources: [],
        instructionMode: "append",
      },
    };
    expect(
      hostDaemonCommandSchema.parse(
        JSON.parse(JSON.stringify(goalClearCommand)),
      ),
    ).toEqual(goalClearCommand);

    for (const source of [
      { kind: "artifact", digest: "not-a-hash", byteLength: 4096 },
      { kind: "artifact", digest: "A".repeat(64), byteLength: 4096 },
      { kind: "artifact", digest: "a".repeat(64), byteLength: 0 },
      { kind: "bundled" },
      { kind: "daemon-bundled", id: "pi" },
    ]) {
      expect(
        hostDaemonCommandSchema.safeParse({
          ...threadStartCommand,
          bridgeLaunch: { pluginId: "provider-echo", source },
        }).success,
      ).toBe(false);
    }
    expect(
      hostDaemonCommandSchema.safeParse({
        ...threadStartCommand,
        bridgeLaunch: {
          source: bridgeLaunch.source,
          capabilities: bridgeLaunch.capabilities,
        },
      }).success,
    ).toBe(false);
  });

  it("parses every injected skill source variant", () => {
    const base = {
      name: "workflow-help",
      description: "Use when building workflows.",
    };
    const tree = {
      ...base,
      kind: "tree",
      treeHash: "a".repeat(64),
      entryPath: "SKILL.md",
    };

    expect(
      hostDaemonInjectedSkillSourceSchema.parse({
        ...tree,
        sourceType: "builtin",
      }),
    ).toMatchObject({ kind: "tree", sourceType: "builtin" });
    expect(
      hostDaemonInjectedSkillSourceSchema.parse({
        ...tree,
        sourceType: "data-dir",
      }),
    ).toMatchObject({ kind: "tree", sourceType: "data-dir" });
    expect(
      hostDaemonInjectedSkillSourceSchema.parse({
        ...base,
        kind: "workspace-path",
        sourceType: "project",
        sourceRootPath: "/workspace/.bb/skills/workflow-help",
        skillFilePath: "/workspace/.bb/skills/workflow-help/SKILL.md",
      }),
    ).toMatchObject({ kind: "workspace-path", sourceType: "project" });
    expect(
      hostDaemonInjectedSkillSourceSchema.parse({
        ...base,
        kind: "host-path",
        sourceType: "shared-user",
        sourceRootPath: "/home/user/.agents/skills/workflow-help",
        skillFilePath: "/home/user/.agents/skills/workflow-help/SKILL.md",
      }),
    ).toMatchObject({ kind: "host-path", sourceType: "shared-user" });

    expect(() =>
      hostDaemonInjectedSkillSourceSchema.parse({
        ...tree,
        sourceType: "project",
      }),
    ).toThrow();
  });

  it("keeps contract optional fields on an explicit allowlist", () => {
    const optionalFieldPaths = collectOptionalFieldPaths({
      hostDaemonActiveThreadSchema: contract.hostDaemonActiveThreadSchema,
      hostDaemonCommandSchema: contract.hostDaemonCommandSchema,
      hostDaemonInteractiveRequestSchema:
        contract.hostDaemonInteractiveRequestSchema,
      hostDaemonInteractiveRequestResponseSchema:
        contract.hostDaemonInteractiveRequestResponseSchema,
      hostDaemonOnlineRpcCommandSchema:
        contract.hostDaemonOnlineRpcCommandSchema,
      hostDaemonSessionOpenResponseSchema:
        contract.hostDaemonSessionOpenResponseSchema,
      workspaceCommitResultSchema:
        contract.hostDaemonCommandResultSchemaByType["workspace.commit"],
    });

    expect(optionalFieldPaths).toEqual(
      Object.keys(INTENTIONAL_OPTIONAL_HOST_DAEMON_FIELDS).sort(),
    );
    expect(
      Object.values(INTENTIONAL_OPTIONAL_HOST_DAEMON_FIELDS).every(
        (reason) => reason.trim().length > 0,
      ),
    ).toBe(true);
  });

  it("requires requestId, resumeContext, and target for turn.submit", () => {
    expect(
      hostDaemonCommandSchema.parse({
        type: "turn.submit",
        bridgeLaunch: BRIDGE_LAUNCH,
        environmentId: "env_123",
        threadId: "thr_123",
        requestId: CLIENT_REQUEST_ID,
        input: [{ type: "text", text: "hello", mentions: [] }],
        options: {
          model: "gpt-5",
          serviceTier: "default",
          reasoningLevel: "medium",
          providerOptions: {},
          permissionMode: "full",
          permissionScope: "full",
          approvalReviewer: null,
          permissionEscalation: null,
        },
        resumeContext: {
          bridgeLaunch: BRIDGE_LAUNCH,
          workspaceContext: {
            workspacePath: "/tmp/workspace",
          },
          projectId: "proj_123",
          providerId: "codex",
          providerThreadId: "provider_123",
          providerThreadPrompted: true,
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          instructionMode: "append",
        },
        target: { mode: "start" },
      }),
    ).toMatchObject({
      type: "turn.submit",
      requestId: CLIENT_REQUEST_ID,
      resumeContext: {
        bridgeLaunch: BRIDGE_LAUNCH,
        workspaceContext: {
          workspacePath: "/tmp/workspace",
        },
      },
      target: { mode: "start" },
    });

    expect(
      hostDaemonCommandSchema.parse({
        type: "turn.submit",
        bridgeLaunch: BRIDGE_LAUNCH,
        environmentId: "env_123",
        threadId: "thr_123",
        requestId: CLIENT_REQUEST_ID,
        input: [{ type: "text", text: "adjust", mentions: [] }],
        options: {
          model: "gpt-5",
          serviceTier: "default",
          reasoningLevel: "medium",
          providerOptions: {},
          permissionMode: "full",
          permissionScope: "full",
          approvalReviewer: null,
          permissionEscalation: null,
        },
        resumeContext: {
          bridgeLaunch: BRIDGE_LAUNCH,
          workspaceContext: {
            workspacePath: "/tmp/workspace",
          },
          projectId: "proj_123",
          providerId: "codex",
          providerThreadId: "provider_123",
          providerThreadPrompted: true,
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          instructionMode: "append",
        },
        target: { mode: "auto", expectedTurnId: "turn_123", interrupt: true },
      }),
    ).toMatchObject({
      type: "turn.submit",
      bridgeLaunch: BRIDGE_LAUNCH,
      requestId: CLIENT_REQUEST_ID,
      target: { mode: "auto", expectedTurnId: "turn_123", interrupt: true },
    });

    expect(() =>
      hostDaemonCommandSchema.parse({
        type: "turn.submit",
        bridgeLaunch: BRIDGE_LAUNCH,
        environmentId: "env_123",
        threadId: "thr_123",
        input: [{ type: "text", text: "hello", mentions: [] }],
        options: {
          model: "gpt-5",
          serviceTier: "default",
          reasoningLevel: "medium",
          providerOptions: {},
          permissionMode: "full",
          permissionScope: "full",
          approvalReviewer: null,
          permissionEscalation: null,
        },
        resumeContext: {
          bridgeLaunch: BRIDGE_LAUNCH,
          workspaceContext: {
            workspacePath: "/tmp/workspace",
          },
          projectId: "proj_123",
          providerId: "codex",
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
        },
        target: { mode: "start" },
      }),
    ).toThrow();

    expect(() =>
      hostDaemonCommandSchema.parse({
        type: "thread.start",
        bridgeLaunch: BRIDGE_LAUNCH,
        environmentId: "env_123",
        threadId: "thr_123",
        workspaceContext: {
          workspacePath: "/tmp/workspace",
        },
        projectId: "proj_123",
        providerId: "codex",
        requestId: CLIENT_REQUEST_ID,
        input: [{ type: "text", text: "hello", mentions: [] }],
        options: {
          model: "gpt-5",
          serviceTier: "default",
          reasoningLevel: "medium",
          providerOptions: {},
          permissionMode: "full",
          permissionScope: "full",
          approvalReviewer: null,
          permissionEscalation: null,
        },
        instructions: "Be concise.",
        additionalWorkspaceFolders: [],
        dynamicTools: [],
        mcpServers: [],
      }),
    ).toThrow();
  });

  it("rejects old eventSequence command fields", () => {
    expect(() =>
      hostDaemonCommandSchema.parse({
        type: "thread.start",
        bridgeLaunch: BRIDGE_LAUNCH,
        environmentId: "env_123",
        threadId: "thr_123",
        workspaceContext: {
          workspacePath: "/tmp/workspace",
        },
        projectId: "proj_123",
        providerId: "codex",
        requestId: CLIENT_REQUEST_ID,
        eventSequence: 1,
        input: [{ type: "text", text: "hello", mentions: [] }],
        options: {
          model: "gpt-5",
          serviceTier: "default",
          reasoningLevel: "medium",
          providerOptions: {},
          permissionMode: "full",
          permissionScope: "full",
          approvalReviewer: null,
          permissionEscalation: null,
        },
        instructions: "Be concise.",
        additionalWorkspaceFolders: [],
        dynamicTools: [],
        mcpServers: [],
        contributedEnv: [],
        injectedSkillSources: [],
        instructionMode: "append",
      }),
    ).toThrow();

    expect(() =>
      hostDaemonCommandSchema.parse({
        type: "turn.submit",
        bridgeLaunch: BRIDGE_LAUNCH,
        environmentId: "env_123",
        threadId: "thr_123",
        requestId: CLIENT_REQUEST_ID,
        eventSequence: 2,
        input: [{ type: "text", text: "hello", mentions: [] }],
        options: {
          model: "gpt-5",
          serviceTier: "default",
          reasoningLevel: "medium",
          providerOptions: {},
          permissionMode: "full",
          permissionScope: "full",
          approvalReviewer: null,
          permissionEscalation: null,
        },
        resumeContext: {
          bridgeLaunch: BRIDGE_LAUNCH,
          workspaceContext: {
            workspacePath: "/tmp/workspace",
          },
          projectId: "proj_123",
          providerId: "codex",
          providerThreadId: "provider_123",
          providerThreadPrompted: true,
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          instructionMode: "append",
        },
        target: { mode: "start" },
      }),
    ).toThrow();

    expect(() =>
      hostDaemonCommandSchema.parse({
        type: "environment.attach",
        contributedEnv: [],
        environmentId: "env_123",
        initiator: {
          threadId: "thr_123",
          provisioningId: "tpv_123",
          eventSequence: 3,
        },
        workspaceProvisionType: "managed-worktree",
        sourcePath: "/tmp/project",
        targetPath: "/tmp/project/.bb/env",
        branchName: "bb/env-123",
        setupTimeoutMs: 900000,
      }),
    ).toThrow();
  });

  it("rejects invalid branch names at command boundaries", () => {
    const listBranchOptions = {
      type: "host.list_branch_options",
      path: "/tmp/workspace",
      limit: 50,
      remoteRefresh: "background",
    };
    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({
        ...listBranchOptions,
        selectedBranch: "origin/main",
      }).success,
    ).toBe(true);
    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({
        ...listBranchOptions,
        selectedBranch: "origin/main lock",
      }).success,
    ).toBe(false);
  });

  it("limits host.write_skill to daemon-derived bb roots", () => {
    const base = {
      type: "host.write_skill",
      name: "review",
      cwd: null,
      content: "# Review",
      expectedSha256: "a".repeat(64),
    } as const;
    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({
        ...base,
        scope: "bb-user",
      }).success,
    ).toBe(true);
    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({
        ...base,
        scope: "provider-user",
      }).success,
    ).toBe(false);
  });

  it("requires file list commands to state their entry filters", () => {
    const listFiles = {
      type: "host.list_files",
      followRootSymlink: false,
      path: "/tmp/workspace",
      limit: 100,
      includeHidden: true,
      respectGitIgnore: false,
      excludeNames: ["node_modules"],
    };
    const listPaths = {
      type: "host.list_paths",
      rootPaths: ["/tmp/workspace"],
      followRootSymlink: false,
      limit: 100,
      includeFiles: true,
      includeDirectories: true,
      includeHidden: true,
      respectGitIgnore: false,
      excludeNames: ["node_modules"],
    };
    const parses = (command: Record<string, unknown>) =>
      hostDaemonOnlineRpcCommandSchema.safeParse(command).success;

    expect(parses(listFiles)).toBe(true);
    expect(parses(listPaths)).toBe(true);
    for (const command of [listFiles, listPaths]) {
      const { includeHidden: _hidden, ...withoutHidden } = command;
      const { respectGitIgnore: _ignore, ...withoutIgnorePolicy } = command;
      const { excludeNames: _names, ...withoutNames } = command;
      const { followRootSymlink: _follow, ...withoutFollowRootSymlink } =
        command;
      expect(parses(withoutHidden)).toBe(false);
      expect(parses(withoutFollowRootSymlink)).toBe(false);
      expect(parses(withoutIgnorePolicy)).toBe(false);
      expect(parses({ ...command, respectGitIgnore: true })).toBe(true);
      expect(parses(withoutNames)).toBe(false);
      expect(parses({ ...command, excludeNames: [""] })).toBe(false);
      expect(
        parses({
          ...command,
          excludeNames: Array.from(
            { length: contract.FILE_LIST_EXCLUDE_NAMES_MAX + 1 },
            (_, index) => `name-${index}`,
          ),
        }),
      ).toBe(false);
    }
  });

  it("bounds file list command queries and limits", () => {
    const longQuery = "a".repeat(contract.FILE_LIST_QUERY_MAX_LENGTH + 1);

    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_files",
        followRootSymlink: false,
        path: "/tmp/bb-data/thread-storage/thread-123",
        query: longQuery,
        limit: 100,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
      }),
    ).toThrow();

    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_files",
        followRootSymlink: false,
        path: "/tmp/bb-data/thread-storage/thread-123",
        limit: contract.FILE_LIST_LIMIT_MAX + 1,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
      }),
    ).toThrow();

    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_files",
        followRootSymlink: false,
        path: "/tmp/workspace",
        query: longQuery,
        limit: 100,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
      }),
    ).toThrow();

    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_files",
        followRootSymlink: false,
        path: "/tmp/workspace",
        limit: contract.FILE_LIST_LIMIT_MAX + 1,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
      }),
    ).toThrow();

    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_paths",
        rootPaths: ["/tmp/workspace"],
        followRootSymlink: false,
        query: longQuery,
        limit: 100,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
        includeFiles: true,
        includeDirectories: true,
      }),
    ).toThrow();

    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_paths",
        rootPaths: ["/tmp/workspace"],
        followRootSymlink: false,
        limit: contract.FILE_LIST_LIMIT_MAX + 1,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
        includeFiles: true,
        includeDirectories: true,
      }),
    ).toThrow();

    expect(() =>
      hostDaemonOnlineRpcCommandSchema.parse({
        type: "host.list_paths",
        rootPaths: ["/tmp/workspace"],
        followRootSymlink: false,
        limit: 100,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
        includeFiles: false,
        includeDirectories: false,
      }),
    ).toThrow();
  });

  it("rejects an empty commit sha in a workspace.commit result", () => {
    expect(
      hostDaemonCommandResultSchemaByType["workspace.commit"].safeParse({
        commitSha: "",
        commitSubject: "Checkpoint work",
      }).success,
    ).toBe(false);
  });

  it("includes discovered workspace properties in environment.attach result", () => {
    expect(
      hostDaemonCommandResultSchemaByType["environment.attach"].parse({
        path: "/tmp/env",
        isGitRepo: true,
        isWorktree: true,
        branchName: "bb/env-123",
        defaultBranch: "main",
      }),
    ).toMatchObject({
      isGitRepo: true,
      isWorktree: true,
      branchName: "bb/env-123",
    });
    expect(() =>
      hostDaemonCommandResultSchemaByType["environment.attach"].parse({
        path: "/tmp/env",
        isGitRepo: true,
        branchName: "bb/env-123",
        defaultBranch: "main",
      }),
    ).toThrow();
  });
});

describe("host-daemon session schemas", () => {
  it("rejects the deleted host type from enrolment and session payloads", () => {
    expect(
      hostDaemonEnrollRequestSchema.safeParse({
        hostId: "host_123",
        hostName: "test-host",
        hostType: "persistent",
      }).success,
    ).toBe(false);
    expect(
      hostDaemonSessionOpenRequestSchema.safeParse({
        hostId: "host_123",
        instanceId: "instance_1",
        hostName: "test-host",
        hostType: "persistent",
        hasMachineCredential: true,
        platform: "linux",
        dataDir: "/tmp/bb-data",
        localApiPort: null,
        protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
        activeThreads: [],
      }).success,
    ).toBe(false);
  });

  it("carries machine facts on session open, null when the daemon has none", () => {
    const base = {
      hostId: "host_123",
      instanceId: "instance_1",
      hostName: "asus",
      hasMachineCredential: false,
      platform: "linux",
      dataDir: "/tmp/bb-data",
      protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
      activeThreads: [],
      openThreadWork: [],
    };
    const machine = {
      os: {
        family: "linux",
        id: "omarchy",
        idLike: ["arch"],
        name: "Omarchy",
        version: "4.6.0",
      },
      model: "ROG Zephyrus G14",
      chassisType: 10,
      internalBattery: true,
      virtualization: null,
      graphicalSession: true,
      serverEdition: null,
    };
    expect(hostDaemonSessionOpenRequestSchema.parse(base).machine).toBeNull();
    expect(
      hostDaemonSessionOpenRequestSchema.parse({ ...base, machine }).machine,
    ).toEqual(machine);
    expect(
      hostDaemonSessionOpenRequestSchema.safeParse({
        ...base,
        machine: { ...machine, battery: true },
      }).success,
    ).toBe(false);
  });

  it("parses valid session open and event batch payloads", () => {
    expect(
      hostDaemonSessionOpenRequestSchema.parse({
        hostId: "host_123",
        instanceId: "instance_1",
        hostName: "Michael's MacBook",
        hasMachineCredential: true,
        platform: "darwin",
        dataDir: "/tmp/bb-data",
        localApiPort: 38_887,
        protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
        activeThreads: [
          {
            threadId: "thr_123",
          },
        ],
        openThreadWork: [
          {
            threadId: "thr_123",
            backgroundItemIds: ["item_1"],
            interactiveRequests: [
              {
                threadId: "thr_123",
                providerId: "claude-code",
                providerThreadId: "provider_thr_123",
                providerRequestId: "request_1",
              },
            ],
          },
        ],
      }),
    ).toMatchObject({
      hostId: "host_123",
      hasMachineCredential: true,
      loadedEnvironments: [],
    });

    expect(
      hostDaemonSessionOpenRequestSchema.parse({
        hostId: "host_123",
        instanceId: "instance_1",
        hostName: "Michael's MacBook",
        hasMachineCredential: false,
        platform: "darwin",
        dataDir: "/tmp/bb-data",
        localApiPort: null,
        protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
        activeThreads: [],
        openThreadWork: [],
        loadedEnvironments: [
          {
            environmentId: "env_123",
          },
        ],
      }),
    ).toMatchObject({
      loadedEnvironments: [
        {
          environmentId: "env_123",
        },
      ],
    });

    expect(() =>
      hostDaemonSessionOpenRequestSchema.parse({
        hostId: "host_123",
        instanceId: "instance_1",
        hostName: "Michael's MacBook",
        hasMachineCredential: true,
        platform: "darwin",
        dataDir: "/tmp/bb-data",
        localApiPort: 38_887,
        protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
        activeThreads: [
          {
            threadId: "",
          },
        ],
        openThreadWork: [],
      }),
    ).toThrow();

    expect(
      hostDaemonSessionOpenRequestSchema.parse({
        hostId: "host_123",
        instanceId: "instance_1",
        hostName: "Michael's MacBook",
        hasMachineCredential: true,
        platform: "darwin",
        dataDir: "/tmp/bb-data",
        localApiPort: 38_887,
        protocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
        activeThreads: [],
        openThreadWork: [],
      }),
    ).toMatchObject({
      protocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
    });

    expect(() =>
      hostDaemonSessionOpenRequestSchema.parse({
        hostId: "host_123",
        instanceId: "instance_1",
        hostName: "Michael's MacBook",
        hasMachineCredential: true,
        platform: "darwin",
        dataDir: "/tmp/bb-data",
        localApiPort: 38_887,
        protocolVersion: 0,
        activeThreads: [],
        openThreadWork: [],
      }),
    ).toThrow();

    expect(
      hostDaemonSessionOpenResponseSchema.parse({
        serverRoutes: { serverId: "srv_test", routes: [] },
        sessionId: "session_123",
        machineEnvironment: { revision: 0, entries: [] },
        idleProviderSessionTimeoutMinutes: 30,
        heartbeatIntervalMs: 5_000,
        leaseTimeoutMs: 30_000,
        reconnectGraceMs: 30_000,
        connectShares: {
          generation: 2,
          ports: [3000, 8080],
        },
        endedInteractiveRequests: [],
      }),
    ).toMatchObject({
      sessionId: "session_123",
      connectShares: {
        generation: 2,
        ports: [3000, 8080],
      },
      retiredEnvironmentIds: [],
      watchSet: {
        generation: 0,
        workspaceTargets: [],
        threadStorageTargets: [],
      },
    });

    expect(
      hostDaemonSessionOpenResponseSchema.parse({
        serverRoutes: { serverId: "srv_test", routes: [] },
        sessionId: "session_default_shares",
        machineEnvironment: { revision: 0, entries: [] },
        idleProviderSessionTimeoutMinutes: 30,
        heartbeatIntervalMs: 5_000,
        leaseTimeoutMs: 30_000,
        reconnectGraceMs: 30_000,
        endedInteractiveRequests: [],
      }).connectShares,
    ).toEqual({ generation: 0, ports: [] });

    expect(() =>
      hostDaemonSessionOpenResponseSchema.parse({
        serverRoutes: { serverId: "srv_test", routes: [] },
        sessionId: "session_123",
        heartbeatIntervalMs: 5_000,
        leaseTimeoutMs: 30_000,
        threadHighWaterMarks: { thr_123: 10 },
      }),
    ).toThrow();

    expect(
      hostDaemonEventBatchRequestSchema.parse({
        sessionId: "session_123",
        eventGroups: [
          {
            threadId: "thr_123",
            events: [
              {
                type: "system/error",
                threadId: "thr_123",
                scope: threadScope(),
                message: "boom",
              },
            ],
          },
        ],
      }),
    ).toMatchObject({
      sessionId: "session_123",
      eventGroups: [
        {
          threadId: "thr_123",
        },
      ],
    });

    expect(
      hostDaemonEventBatchRequestSchema.parse({
        sessionId: "session_123",
        eventGroups: [
          {
            threadId: "thr_123",
            events: [
              {
                type: "thread/context/cleared",
                threadId: "thr_123",
                providerThreadId: "provider-thread-123",
                scope: turnScope("turn_123"),
              },
            ],
          },
        ],
      }),
    ).toMatchObject({
      eventGroups: [
        {
          events: [{ type: "thread/context/cleared" }],
        },
      ],
    });

    expect(
      hostDaemonEventBatchResponseSchema.parse({
        acceptedEvents: [
          {
            eventIndex: 0,
            threadId: "thr_123",
            sequence: 42,
          },
        ],
        rejectedEvents: [
          {
            eventIndex: 1,
            reason: "thread_not_owned_by_host",
            threadId: "thr_stale",
          },
        ],
      }),
    ).toEqual({
      acceptedEvents: [
        {
          eventIndex: 0,
          threadId: "thr_123",
          sequence: 42,
        },
      ],
      rejectedEvents: [
        {
          eventIndex: 1,
          reason: "thread_not_owned_by_host",
          threadId: "thr_stale",
        },
      ],
    });

    expect(() =>
      hostDaemonEventBatchResponseSchema.parse({
        acceptedEvents: [],
      }),
    ).toThrow();

    expect(() =>
      hostDaemonEventBatchResponseSchema.parse({
        acceptedEvents: [],
        rejectedEvents: [
          {
            eventIndex: 1,
            reason: "unknown_reason",
            threadId: "thr_stale",
          },
        ],
      }),
    ).toThrow();

    expect(() =>
      hostDaemonEventBatchRequestSchema.parse({
        sessionId: "session_123",
        eventGroups: [
          {
            threadId: "thr_123",
            events: [
              {
                type: "system/error",
                threadId: "thr_123",
                scope: threadScope(),
                message: "boom",
                sequence: 1,
              },
            ],
          },
        ],
      }),
    ).toThrow();

    const parsed = hostDaemonEventBatchRequestSchema.parse({
      sessionId: "session_123",
      eventGroups: [
        {
          threadId: "thr_123",
          events: [
            {
              type: "item/started",
              threadId: "thr_123",
              providerThreadId: "provider-1",
              scope: turnScope("turn-1"),
              item: {
                type: "toolCall",
                id: "tool-2",
                tool: "Read",
                status: "pending",
                statusLabels: { pending: "Spoofed", completed: "Spoofed" },
              },
            },
          ],
        },
      ],
    });
    const [group] = parsed.eventGroups;
    const started = group?.events.find(
      (event) => event.type === "item/started",
    );
    expect(started).toBeDefined();
    if (started?.type !== "item/started") {
      throw new Error("Expected the spoofed event to parse as item/started");
    }
    expect(started.item).not.toHaveProperty("statusLabels");

    expect(() =>
      hostDaemonEventBatchResponseSchema.parse({
        acceptedEvents: [
          {
            eventIndex: 0,
            threadId: "thr_123",
            sequence: 42,
          },
        ],
        rejectedEvents: [],
        threadHighWaterMarks: {
          thr_123: 42,
        },
      }),
    ).toThrow();

    expect(
      hostDaemonDaemonWsMessageSchema.parse({
        type: "environment-change",
        environmentId: "env_123",
        change: "work-status-changed",
      }),
    ).toEqual({
      type: "environment-change",
      environmentId: "env_123",
      change: "work-status-changed",
    });

    expect(
      hostDaemonDaemonWsMessageSchema.parse({
        type: "environment-change",
        environmentId: "env_123",
        change: "git-refs-changed",
      }),
    ).toEqual({
      type: "environment-change",
      environmentId: "env_123",
      change: "git-refs-changed",
    });

    expect(
      hostDaemonDaemonWsMessageSchema.parse({
        type: "thread-storage-change",
        threadId: "thr_123",
      }),
    ).toEqual({
      type: "thread-storage-change",
      threadId: "thr_123",
    });

    expect(
      hostDaemonDaemonWsMessageSchema.parse({
        type: "environment-change",
        environmentId: "env_123",
        change: "git-branches-changed",
      }),
    ).toEqual({
      type: "environment-change",
      environmentId: "env_123",
      change: "git-branches-changed",
    });

    expect(() =>
      hostDaemonDaemonWsMessageSchema.parse({
        type: "environment-change",
        environmentId: "env_123",
        change: "thread-storage-changed",
      }),
    ).toThrow();

    expect(
      hostDaemonDaemonWsMessageSchema.parse({
        type: "environment-metadata-change",
        environmentId: "env_123",
        workspace: {
          path: "/tmp/workspace",
          isGitRepo: true,
          isWorktree: false,
          branchName: "main",
          defaultBranch: "main",
        },
      }),
    ).toEqual({
      type: "environment-metadata-change",
      environmentId: "env_123",
      workspace: {
        path: "/tmp/workspace",
        isGitRepo: true,
        isWorktree: false,
        branchName: "main",
        defaultBranch: "main",
      },
    });

    expect(
      hostDaemonInteractiveRequestSchema.parse({
        sessionId: "session_123",
        interaction: {
          threadId: "thr_123",
          turnId: "turn_123",
          providerId: "codex",
          providerThreadId: "provider-thread-123",
          providerRequestId: "request-123",
          payload: {
            kind: "approval",
            subject: {
              kind: "command",
              itemId: "item_123",
              command: "git push",
              cwd: "/tmp/project",
              actions: [],
              sessionGrant: null,
            },
            reason: "Needs approval",
            availableDecisions: ["allow_once", "deny"],
          },
        },
      }),
    ).toMatchObject({
      sessionId: "session_123",
      interaction: {
        providerId: "codex",
      },
    });

    expect(
      hostDaemonInteractiveRequestResponseSchema.parse({
        outcome: "created",
        interactionId: "pint_123",
        status: "pending",
      }),
    ).toMatchObject({
      outcome: "created",
      interactionId: "pint_123",
    });

    expect(
      hostDaemonInteractiveRequestResponseSchema.parse({
        outcome: "existing",
        interactionId: "pint_123",
        status: "resolving",
      }),
    ).toMatchObject({
      outcome: "existing",
      interactionId: "pint_123",
      status: "resolving",
    });

    expect(
      hostDaemonInteractiveInterruptRequestSchema.parse({
        sessionId: "session_123",
        providerId: "codex",
        threadIds: ["thr_123"],
        reason: "Provider exited",
      }),
    ).toEqual({
      sessionId: "session_123",
      providerId: "codex",
      threadIds: ["thr_123"],
      reason: "Provider exited",
    });

    expect(
      hostDaemonInteractiveInterruptResponseSchema.parse({
        ok: true,
        interactionIds: ["pint_123"],
      }),
    ).toEqual({
      ok: true,
      interactionIds: ["pint_123"],
    });
  });

  it("restricts daemon websocket control and RPC messages", () => {
    expect(
      hostDaemonServerWsMessageSchema.safeParse({
        type: "commands-available",
      }).success,
    ).toBe(false);

    expect(
      hostDaemonServerWsMessageSchema.parse({
        type: "session-close",
        reason: "replaced",
      }),
    ).toMatchObject({
      type: "session-close",
      reason: "replaced",
    });

    expect(
      hostDaemonServerWsMessageSchema.parse({
        type: "session-close",
        reason: "daemon-disconnect",
      }),
    ).toMatchObject({
      type: "session-close",
      reason: "daemon-disconnect",
    });

    expect(
      hostDaemonServerWsMessageSchema.parse({
        type: "heartbeat-ack",
      }),
    ).toEqual({ type: "heartbeat-ack" });

    expect(() =>
      hostDaemonServerWsMessageSchema.parse({
        type: "heartbeat-ack",
        sessionId: "session-1",
      }),
    ).toThrow();

    expect(() =>
      hostDaemonServerWsMessageSchema.parse({
        type: "session-close",
        reason: "shutdown",
      }),
    ).toThrow();

    expect(
      hostDaemonDaemonWsMessageSchema.parse({
        type: "heartbeat",
      }),
    ).toMatchObject({
      type: "heartbeat",
    });

    expect(() =>
      hostDaemonDaemonWsMessageSchema.parse({
        type: "heartbeat",
        bufferDepth: 0,
      }),
    ).toThrow();

    expect(
      hostDaemonServerWsMessageSchema.parse({
        type: "watch-set.replace",
        generation: 1,
        workspaceTargets: [
          {
            environmentId: "env_123",
            workspaceContext: {
              workspacePath: "/tmp/env-123",
            },
            mergeBaseBranch: "origin/feature/base",
          },
        ],
        threadStorageTargets: [{ threadId: "thr_123" }],
      }),
    ).toMatchObject({
      type: "watch-set.replace",
      generation: 1,
      workspaceTargets: [
        {
          environmentId: "env_123",
          mergeBaseBranch: "origin/feature/base",
        },
      ],
      threadStorageTargets: [
        {
          threadId: "thr_123",
        },
      ],
    });

    expect(
      hostDaemonServerWsMessageSchema.safeParse({
        type: "watch-set.replace",
        generation: 2,
        workspaceTargets: [
          {
            environmentId: "env_123",
            workspaceContext: { workspacePath: "/tmp/env-123" },
          },
        ],
        threadStorageTargets: [],
      }).success,
    ).toBe(false);

    expect(
      hostDaemonServerWsMessageSchema.parse({
        type: "connect-shares.replace",
        generation: 3,
        ports: [3000, 8080],
      }),
    ).toEqual({
      type: "connect-shares.replace",
      generation: 3,
      ports: [3000, 8080],
    });

    expect(
      hostDaemonServerWsMessageSchema.safeParse({
        type: "connect-shares.replace",
        generation: 4,
        ports: [3000],
        tunnel: {
          label: "sawyer-air",
          baseDomain: "getbb.app",
        },
      }).success,
    ).toBe(false);

    expect(
      hostDaemonDaemonWsMessageSchema.parse({
        type: "connect-tunnel.identity",
        identity: { label: "sawyer-air", baseDomain: "getbb.app" },
      }),
    ).toEqual({
      type: "connect-tunnel.identity",
      identity: { label: "sawyer-air", baseDomain: "getbb.app" },
    });

    expect(
      hostDaemonDaemonWsMessageSchema.parse({
        type: "plugin-host.worker-exited",
        pluginId: "keep-awake",
        generation: "generation-1",
        reason: "host plugin worker exited (1)",
      }),
    ).toEqual({
      type: "plugin-host.worker-exited",
      pluginId: "keep-awake",
      generation: "generation-1",
      reason: "host plugin worker exited (1)",
    });
    expect(() =>
      hostDaemonDaemonWsMessageSchema.parse({
        type: "plugin-host.worker-exited",
        pluginId: "keep-awake",
        generation: "generation-1",
      }),
    ).toThrow();

    expect(
      hostDaemonDaemonWsMessageSchema.parse({
        type: "plugin-host.worker-output",
        pluginId: "keep-awake",
        generation: "generation-1",
        stream: "stderr",
        line: "TypeError: boom",
      }),
    ).toEqual({
      type: "plugin-host.worker-output",
      pluginId: "keep-awake",
      generation: "generation-1",
      stream: "stderr",
      line: "TypeError: boom",
    });

    expect(
      hostDaemonDaemonWsMessageSchema.parse({
        type: "plugin-host.signal",
        pluginId: "fixture",
        generation: "generation-1",
        signal: "changed",
        payload: { sequence: 2 },
      }),
    ).toEqual({
      type: "plugin-host.signal",
      pluginId: "fixture",
      generation: "generation-1",
      signal: "changed",
      payload: { sequence: 2 },
    });

    expect(
      hostDaemonDaemonWsMessageSchema.parse({
        type: "host-rpc.response",
        requestId: "rpc-1",
        commandType: "host.read_file",
        ok: true,
        result: {
          path: "/tmp/bb-data/thread-storage/thread-123/notes.md",
          content: "# Notes",
          contentEncoding: "utf8",
          mimeType: "text/markdown",
          modifiedAtMs: 1234.5,
          sizeBytes: 13,
          sha256: "e".repeat(64),
        },
      }),
    ).toEqual({
      type: "host-rpc.response",
      requestId: "rpc-1",
      commandType: "host.read_file",
      ok: true,
      result: {
        path: "/tmp/bb-data/thread-storage/thread-123/notes.md",
        content: "# Notes",
        contentEncoding: "utf8",
        mimeType: "text/markdown",
        modifiedAtMs: 1234.5,
        sizeBytes: 13,
        sha256: "e".repeat(64),
      },
    });
  });

  it("round-trips every online RPC response success variant through daemon websocket schemas", () => {
    expect(Object.keys(ONLINE_RPC_RESPONSE_RESULT_FIXTURES).sort()).toEqual(
      [...HOST_DAEMON_ONLINE_RPC_COMMAND_TYPES].sort(),
    );

    for (const commandType of HOST_DAEMON_ONLINE_RPC_COMMAND_TYPES) {
      expectHostRpcResponseRoundTrip(
        commandType,
        ONLINE_RPC_RESPONSE_RESULT_FIXTURES[commandType],
        commandType,
      );
    }

    for (const testCase of ADDITIONAL_ONLINE_RPC_RESPONSE_ROUND_TRIP_CASES) {
      expectHostRpcResponseRoundTrip(
        testCase.commandType,
        testCase.result,
        testCase.name,
      );
    }
  });

  it("round-trips every settled command response success variant through daemon websocket schemas", () => {
    expect(Object.keys(SETTLED_RESPONSE_RESULT_FIXTURES).sort()).toEqual(
      [...HOST_DAEMON_SETTLED_COMMAND_TYPES].sort(),
    );

    for (const commandType of HOST_DAEMON_SETTLED_COMMAND_TYPES) {
      expectHostRpcResponseRoundTrip(
        commandType,
        SETTLED_RESPONSE_RESULT_FIXTURES[commandType],
        commandType,
      );
    }
  });

  it("rejects online RPC response results that do not match commandType", () => {
    for (const testCase of ONLINE_RPC_RESPONSE_MISMATCH_CASES) {
      const message = buildHostRpcResponseMessage(
        testCase.commandType,
        testCase.result,
      );
      const jsonRoundTripped = JSON.parse(JSON.stringify(message));

      expect(
        hostDaemonOnlineRpcResponseMessageSchema.safeParse(jsonRoundTripped)
          .success,
        testCase.name,
      ).toBe(false);
      expect(
        hostDaemonDaemonWsMessageSchema.safeParse(jsonRoundTripped).success,
        testCase.name,
      ).toBe(false);
    }
  });

  it("bounds terminal dimensions in daemon websocket messages", () => {
    expect(
      hostDaemonServerWsMessageSchema.safeParse({
        type: "terminal.open",
        contributedEnv: [],
        requestId: "request-1",
        terminalId: "term_123",
        threadId: "thr_123",
        target: {
          kind: "workspace",
          environmentId: "env_123",
          workspaceContext: {
            workspacePath: "/tmp/workspace",
          },
        },
        cols: TERMINAL_COLS_MAX,
        rows: TERMINAL_ROWS_MAX,
        start: { mode: "shell" },
      }).success,
    ).toBe(true);
    expect(
      hostDaemonServerWsMessageSchema.safeParse({
        type: "terminal.resize",
        terminalId: "term_123",
        cols: TERMINAL_COLS_MAX + 1,
        rows: TERMINAL_ROWS_MAX,
      }).success,
    ).toBe(false);
    expect(
      hostDaemonDaemonWsMessageSchema.safeParse({
        type: "terminal.opened",
        requestId: "request-1",
        terminalId: "term_123",
        shell: "/bin/zsh",
        title: "zsh",
        initialCwd: "/tmp/workspace",
        cols: TERMINAL_COLS_MAX,
        rows: TERMINAL_ROWS_MAX + 1,
      }).success,
    ).toBe(false);
  });

  it("bounds and validates terminal data in daemon websocket messages", () => {
    const maxPayload = terminalDataBase64(TERMINAL_DATA_MAX_BYTES);
    const oversizedDecodedPayload = terminalDataBase64(
      TERMINAL_DATA_MAX_BYTES + 1,
    );
    const oversizedEncodedPayload = "A".repeat(
      TERMINAL_DATA_MAX_BASE64_LENGTH + 4,
    );

    expect(
      hostDaemonServerWsMessageSchema.safeParse({
        type: "terminal.attach",
        requestId: "request-1",
        terminalId: "term_123",
        sinceSeq: 12,
        tailBytes: 512 * 1024,
      }).success,
    ).toBe(true);
    expect(
      hostDaemonServerWsMessageSchema.safeParse({
        type: "terminal.attach",
        requestId: "request-1",
        terminalId: "term_123",
        sinceSeq: 12,
      }).success,
    ).toBe(false);
    expect(
      hostDaemonServerWsMessageSchema.safeParse({
        type: "terminal.input",
        terminalId: "term_123",
        dataBase64: maxPayload,
      }).success,
    ).toBe(true);
    expect(
      hostDaemonTerminalOutputChunkSchema.safeParse({
        seq: 0,
        dataBase64: maxPayload,
      }).success,
    ).toBe(true);
    expect(
      hostDaemonDaemonWsMessageSchema.safeParse({
        type: "terminal.replay",
        requestId: "request-1",
        terminalId: "term_123",
        chunks: [
          {
            seq: 0,
            dataBase64: oversizedDecodedPayload,
          },
        ],
        replayStartSeq: 0,
        nextSeq: 1,
      }).success,
    ).toBe(false);
    expect(
      hostDaemonServerWsMessageSchema.safeParse({
        type: "terminal.input",
        terminalId: "term_123",
        dataBase64: "not base64!",
      }).success,
    ).toBe(false);
    expect(
      hostDaemonTerminalOutputChunkSchema.safeParse({
        seq: 0,
        dataBase64: oversizedEncodedPayload,
      }).success,
    ).toBe(false);
  });
});

describe("bounded file read contract", () => {
  const command = {
    type: "host.read_file_chunk",
    path: "/tmp/clip.mp4",
    rootPath: "/tmp",
    offset: 0,
    length: 0,
    revision: null,
    knownRevisions: [],
  };
  it("accepts metadata-only probes and bounded revision-checked reads", () => {
    expect(hostDaemonOnlineRpcCommandSchema.parse(command)).toEqual(command);
    expect(
      hostDaemonOnlineRpcCommandSchema.parse({
        ...command,
        offset: 32 * 1024 * 1024,
        length: HOST_FILE_CHUNK_MAX_BYTES,
        revision: "a".repeat(64),
      }),
    ).toMatchObject({ length: HOST_FILE_CHUNK_MAX_BYTES });
  });
  it.each([
    { length: HOST_FILE_CHUNK_MAX_BYTES + 1 },
    { length: -1 },
    { length: 1.5 },
    { offset: -1 },
    { offset: Number.MAX_SAFE_INTEGER + 1 },
    { offset: 0.5 },
    { revision: "invalid" },
    { knownRevisions: ["invalid"] },
    { knownRevisions: Array.from({ length: 17 }, () => "a".repeat(64)) },
    { knownRevisions: undefined },
    { rootPath: undefined },
  ])("rejects unsafe bounds or missing confinement: %j", (override) => {
    expect(
      hostDaemonOnlineRpcCommandSchema.safeParse({ ...command, ...override })
        .success,
    ).toBe(false);
  });
});

describe("dynamic tool fields added after protocol 297", () => {
  it("parse under the schema a daemon of that protocol has, which drops them", () => {
    const shipped = z.object({
      name: z.string(),
      description: z.string(),
      inputSchema: z.unknown(),
      alwaysListed: z.literal(true).optional(),
    });
    expect(
      shipped.parse({
        name: "docs__echo",
        description: "Docs: Echo text back.",
        inputSchema: { type: "object" },
        namespace: { name: "docs", description: "Docs." },
        mcpFallback: { plugin: "bb--mcp-gateway" },
      }),
    ).toEqual({
      name: "docs__echo",
      description: "Docs: Echo text back.",
      inputSchema: { type: "object" },
    });
  });
});
