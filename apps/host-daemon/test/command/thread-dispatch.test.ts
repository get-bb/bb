import fs from "node:fs/promises";
import path from "node:path";
import type { AgentRuntimeOptions } from "@bb/agent-runtime";
import type {
  HostDaemonBridgeLaunch,
  HostDaemonCommand,
} from "@bb/host-daemon-contract";
import {
  encodeClientTurnRequestIdNumber,
  PROMPT_ATTACHMENT_MAX_BYTES,
  type ClientTurnRequestId,
  type PromptInput,
} from "@bb/domain";
import { makeTempDir } from "@bb/test-helpers";
import { describe, expect, it, vi } from "vitest";
import { dispatchCommand } from "../../src/command-dispatch.js";
import { CommandDispatchError } from "../../src/command-dispatch-support.js";
import type { FetchProjectAttachment } from "../../src/project-attachments.js";
import { RuntimeManager } from "../../src/runtime-manager.js";
import {
  artifactBody,
  createFakeRuntime,
  createFakeWorkspace,
  createHarness,
  makeDispatchOptions,
  DISPATCH_TEST_BRIDGE_LAUNCH,
} from "./dispatch-helpers.js";

let nextClientRequestIdValue = 1;

type TextPromptInput = Extract<PromptInput, { type: "text" }>;

function textPromptInput(text: string): TextPromptInput {
  return { type: "text", text, mentions: [] };
}

function customAcpLaunchSpec() {
  return {
    displayName: "Custom ACP",
    command: "custom-agent",
    args: ["serve"],
    env: { CUSTOM_AGENT_TOKEN: "token" },
  };
}

const gatewayMcpServer = {
  name: "bb",
  url: { serverPath: "/api/v1/plugins/gateway/http/mcp" },
  headers: { "x-gateway-token": "token-1" },
  source: { plugin: "gateway" },
};

function nextClientRequestId(): ClientTurnRequestId {
  const requestId = encodeClientTurnRequestIdNumber({
    value: nextClientRequestIdValue,
  });
  nextClientRequestIdValue += 1;
  return requestId;
}

async function* attachmentContent(content: string): AsyncGenerator<Uint8Array> {
  yield Buffer.from(content);
}

describe("thread command dispatch", () => {
  it("evicts stale runtime and rejects thread.start when the loaded runtime path differs from workspaceContext", async () => {
    const harness = createHarness({ workspacePath: "/tmp/env-loaded" });
    await harness.manager.ensureEnvironment({
      environmentId: "env-loaded",
      workspacePath: "/tmp/env-loaded",
    });

    const command: Extract<HostDaemonCommand, { type: "thread.start" }> = {
      bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
      type: "thread.start",
      environmentId: "env-loaded",
      threadId: "thread-stale-start",
      workspaceContext: {
        workspacePath: "/tmp/env-stale",
      },
      projectId: "project-stale-start",
      providerId: "fake",
      requestId: nextClientRequestId(),
      input: [textPromptInput("start")],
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
      instructions: "Be a helpful coding agent.",
      additionalWorkspaceFolders: [],
      dynamicTools: [],
      mcpServers: [],
      contributedEnv: [],
      injectedSkillSources: [],
      userInstructions: null,
      instructionMode: "append",
    };

    await expect(
      dispatchCommand(command, harness.dispatchOptions()),
    ).rejects.toMatchObject({
      code: "workspace_type_mismatch",
    });
    expect(harness.runtimeState.startedThreadId).toBeUndefined();
    expect(harness.runtimeState.shutdownCount).toBe(1);
    expect(harness.workspaceState.destroyed).toBe(false);

    await expect(
      dispatchCommand(
        {
          ...command,
          requestId: nextClientRequestId(),
        },
        harness.dispatchOptions(),
      ),
    ).resolves.toMatchObject({
      providerThreadId: "provider-thread-stale-start",
    });
    expect(harness.runtimeState.startedThreadId).toBe("thread-stale-start");
  });

  it("rejects turn.submit when the loaded runtime path differs from resume workspaceContext", async () => {
    const harness = createHarness({ workspacePath: "/tmp/env-loaded" });
    await harness.manager.ensureEnvironment({
      environmentId: "env-loaded",
      workspacePath: "/tmp/env-loaded",
    });

    await expect(
      dispatchCommand(
        {
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          type: "turn.submit",
          environmentId: "env-loaded",
          threadId: "thread-stale-turn",
          requestId: nextClientRequestId(),
          input: [textPromptInput("continue")],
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
          target: { mode: "start" },
          resumeContext: {
            bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
            workspaceContext: {
              workspacePath: "/tmp/env-stale",
            },
            projectId: "project-stale-turn",
            providerId: "fake",
            providerThreadId: "provider-thread-stale-turn",
            providerThreadPrompted: true,
            instructions: "Be a helpful coding agent.",
            additionalWorkspaceFolders: [],
            dynamicTools: [],
            mcpServers: [],
            contributedEnv: [],
            injectedSkillSources: [],
            userInstructions: null,
            instructionMode: "append",
          },
        },
        harness.dispatchOptions(),
      ),
    ).rejects.toMatchObject({
      code: "workspace_type_mismatch",
    });
    expect(harness.runtimeState.ranTurnClientRequestId).toBeUndefined();
    expect(harness.runtimeState.resumedThreadId).toBeUndefined();
  });

  it("stages uploaded thread.start attachments before runtime input", async () => {
    const threadStorageRootPath = await makeTempDir(
      "bb-thread-start-attachments-",
    );
    const harness = createHarness();
    const requestId = nextClientRequestId();
    const uploadedNotesContent = "content:notes-uploaded.txt";
    const fetchProjectAttachment = vi.fn<FetchProjectAttachment>(
      async (args) => ({
        content: attachmentContent(`content:${args.path}`),
        sizeBytes: null,
      }),
    );

    await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "thread.start",
        environmentId: "env-attachments",
        threadId: "thread-attachments",
        workspaceContext: {
          workspacePath: "/tmp/env-attachments",
        },
        projectId: "project-attachments",
        providerId: "fake",
        requestId,
        input: [
          textPromptInput("inspect these"),
          {
            type: "localFile",
            path: "notes-uploaded.txt",
            name: "notes.txt",
            sizeBytes: Buffer.byteLength(uploadedNotesContent),
          },
          { type: "localImage", path: "screenshot-uploaded.png" },
          { type: "localFile", path: "/tmp/already-readable.txt" },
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
        instructions: "Be a helpful coding agent.",
        additionalWorkspaceFolders: [],
        dynamicTools: [],
        mcpServers: [],
        contributedEnv: [],
        injectedSkillSources: [],
        userInstructions: null,
        instructionMode: "append",
      },
      {
        ...harness.dispatchOptions({ threadStorageRootPath }),
        fetchProjectAttachment,
      },
    );

    expect(fetchProjectAttachment).toHaveBeenCalledTimes(2);
    expect(fetchProjectAttachment).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        expectedSizeBytes: Buffer.byteLength(uploadedNotesContent),
        maxBytes: PROMPT_ATTACHMENT_MAX_BYTES,
        projectId: "project-attachments",
        threadId: "thread-attachments",
        path: "notes-uploaded.txt",
      }),
    );
    expect(fetchProjectAttachment).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        maxBytes: PROMPT_ATTACHMENT_MAX_BYTES,
        projectId: "project-attachments",
        threadId: "thread-attachments",
        path: "screenshot-uploaded.png",
      }),
    );

    const runtimeInput = harness.runtimeState.startedInput ?? [];
    const stagedFile = runtimeInput[1];
    const stagedImage = runtimeInput[2];
    const existingFile = runtimeInput[3];
    if (stagedFile?.type !== "localFile") {
      throw new Error("Expected staged local file input");
    }
    if (stagedImage?.type !== "localImage") {
      throw new Error("Expected staged local image input");
    }
    if (existingFile?.type !== "localFile") {
      throw new Error("Expected existing local file input");
    }
    const stagingDir = path.join(
      threadStorageRootPath,
      "thread-attachments",
      "Attachments",
    );
    expect(stagedFile.path.startsWith(`${stagingDir}${path.sep}`)).toBe(true);
    expect(stagedImage.path.startsWith(`${stagingDir}${path.sep}`)).toBe(true);
    expect(path.basename(stagedFile.path)).toBe("notes.txt");
    expect(path.basename(stagedImage.path)).toBe("screenshot-uploaded.png");
    expect(existingFile.path).toBe("/tmp/already-readable.txt");
    await expect(fs.readFile(stagedFile.path, "utf8")).resolves.toBe(
      uploadedNotesContent,
    );
    await expect(fs.readFile(stagedImage.path, "utf8")).resolves.toBe(
      "content:screenshot-uploaded.png",
    );
    if (process.platform !== "win32") {
      expect((await fs.stat(stagedFile.path)).mode & 0o777).toBe(0o600);
    }

    await fs.rm(path.join(threadStorageRootPath, "thread-attachments"), {
      recursive: true,
      force: true,
    });
    await expect(
      fs.stat(path.join(threadStorageRootPath, "thread-attachments")),
    ).rejects.toThrow();
  });

  it("resolves each turn's write roots from the folders that turn.submit carries", async () => {
    const threadStorageRootPath = await makeTempDir("bb-turn-folders-");
    const folder = await makeTempDir("bb-turn-folders-extra-");
    const harness = createHarness();
    const submit = (additionalWorkspaceFolders: string[]) =>
      dispatchCommand(
        {
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          type: "turn.submit",
          environmentId: "env-turn-folders",
          threadId: "thread-turn-folders",
          requestId: nextClientRequestId(),
          input: [textPromptInput("continue")],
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
            bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
            workspaceContext: { workspacePath: "/tmp/env-turn-folders" },
            projectId: "project-turn-folders",
            providerId: "fake",
            providerThreadId: "provider-turn-folders",
            providerThreadPrompted: true,
            instructions: "Be a helpful coding agent.",
            additionalWorkspaceFolders,
            dynamicTools: [],
            mcpServers: [],
            contributedEnv: [],
            injectedSkillSources: [],
            userInstructions: null,
            instructionMode: "append",
          },
          target: { mode: "start" },
        },
        harness.dispatchOptions({ threadStorageRootPath }),
      );

    await submit([folder]);
    expect(harness.runtimeState.ranTurnWriteRoots).toEqual([folder]);

    await submit([]);
    expect(harness.runtimeState.ranTurnWriteRoots).toEqual([]);
  });

  it("stages uploaded turn.submit attachments before runtime input", async () => {
    const threadStorageRootPath = await makeTempDir(
      "bb-turn-submit-attachments-",
    );
    const harness = createHarness();
    const requestId = nextClientRequestId();
    const fetchProjectAttachment = vi.fn<FetchProjectAttachment>(
      async (args) => ({
        content: attachmentContent(`content:${args.path}`),
        sizeBytes: null,
      }),
    );

    await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "turn.submit",
        environmentId: "env-submit-attachments",
        threadId: "thread-submit-attachments",
        requestId,
        input: [{ type: "localFile", path: "follow-up-uploaded.har" }],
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
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          workspaceContext: {
            workspacePath: "/tmp/env-submit-attachments",
          },
          projectId: "project-submit-attachments",
          providerId: "fake",
          providerThreadId: "provider-submit-attachments",
          providerThreadPrompted: true,
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        target: { mode: "start" },
      },
      {
        ...harness.dispatchOptions({ threadStorageRootPath }),
        fetchProjectAttachment,
      },
    );

    expect(fetchProjectAttachment).toHaveBeenCalledWith(
      expect.objectContaining({
        maxBytes: PROMPT_ATTACHMENT_MAX_BYTES,
        projectId: "project-submit-attachments",
        threadId: "thread-submit-attachments",
        path: "follow-up-uploaded.har",
      }),
    );
    const runtimeInput = harness.runtimeState.ranTurnInput ?? [];
    const stagedFile = runtimeInput[0];
    if (stagedFile?.type !== "localFile") {
      throw new Error("Expected staged local file input");
    }
    const stagingDir = path.join(
      threadStorageRootPath,
      "thread-submit-attachments",
      "Attachments",
    );
    expect(stagedFile.path.startsWith(`${stagingDir}${path.sep}`)).toBe(true);
    expect(path.basename(stagedFile.path)).toBe("follow-up-uploaded.har");
    await expect(fs.readFile(stagedFile.path, "utf8")).resolves.toBe(
      "content:follow-up-uploaded.har",
    );
  });

  it("caches a bridge artifact for thread.start and hands the runtime the verified path", async () => {
    const { createHash } = await import("node:crypto");
    const dataDir = await makeTempDir("bb-bridge-launch-start-");
    const bridgeBytes = Buffer.from("export const bridge = true;\n");
    const sha256 = createHash("sha256").update(bridgeBytes).digest("hex");
    const harness = createHarness({ workspacePath: "/tmp/env-bridge-start" });
    const fetchPluginHostArtifact = vi.fn(async () =>
      artifactBody(new Uint8Array(bridgeBytes)),
    );

    await dispatchCommand(
      {
        type: "thread.start",
        environmentId: "env-bridge-start",
        threadId: "thread-bridge-start",
        workspaceContext: {
          workspacePath: "/tmp/env-bridge-start",
        },
        projectId: "project-bridge-start",
        providerId: "echo-agent",
        bridgeLaunch: {
          pluginId: "provider-echo",
          providerOptions: {},
          envPassthrough: [],
          source: {
            kind: "artifact",
            digest: sha256,
            byteLength: bridgeBytes.byteLength,
          },
          capabilities: {
            providerInstallation: false,
            supportsServiceTier: false,
            permissionModes: ["full"] as const,
            supportsThreadArchive: false,
            supportsThreadRename: false,
            fork: "none",
          },
        },
        requestId: nextClientRequestId(),
        input: [textPromptInput("hello")],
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
        instructions: "Be a helpful coding agent.",
        additionalWorkspaceFolders: [],
        dynamicTools: [],
        mcpServers: [],
        contributedEnv: [],
        injectedSkillSources: [],
        userInstructions: null,
        instructionMode: "append",
      },
      {
        ...harness.dispatchOptions({ dataDir }),
        fetchPluginHostArtifact,
      },
    );

    const artifactPath = path.join(
      dataDir,
      "plugin-host-artifacts",
      "provider-echo",
      sha256,
      "host.mjs",
    );
    expect(harness.runtimeState.startedBridgeLaunch).toEqual({
      pluginId: "provider-echo",
      dataDir: path.join(dataDir, "plugins", "provider-echo", "bridge-data"),
      providerOptions: {},
      envPassthrough: [],
      source: { kind: "artifact", digest: sha256, artifactPath },
      capabilities: {
        providerInstallation: false,
        supportsServiceTier: false,
        permissionModes: ["full"],
        supportsThreadArchive: false,
        supportsThreadRename: false,
        fork: "none",
      },
    });
    await expect(fs.readFile(artifactPath)).resolves.toEqual(bridgeBytes);
  });

  it("hands archive and unarchive their bridge launch so a graduated provider can spawn", async () => {
    const { createHash } = await import("node:crypto");
    const dataDir = await makeTempDir("bb-bridge-launch-archive-");
    const bridgeBytes = Buffer.from("export const archiveBridge = true;\n");
    const sha256 = createHash("sha256").update(bridgeBytes).digest("hex");
    const harness = createHarness({ workspacePath: "/tmp/env-bridge-archive" });
    const fetchPluginHostArtifact = vi.fn(async () =>
      artifactBody(new Uint8Array(bridgeBytes)),
    );
    const bridgeLaunch: HostDaemonBridgeLaunch = {
      pluginId: "provider-echo",
      providerOptions: {},
      envPassthrough: [],
      source: {
        kind: "artifact",
        digest: sha256,
        byteLength: bridgeBytes.byteLength,
      },
      capabilities: {
        providerInstallation: false,
        supportsServiceTier: false,
        permissionModes: ["full"],
        supportsThreadArchive: true,
        supportsThreadRename: false,
        fork: "none",
      },
    };
    const expectedRuntimeLaunch = {
      pluginId: "provider-echo",
      dataDir: path.join(dataDir, "plugins", "provider-echo", "bridge-data"),
      source: {
        kind: "artifact" as const,
        digest: sha256,
        artifactPath: path.join(
          dataDir,
          "plugin-host-artifacts",
          "provider-echo",
          sha256,
          "host.mjs",
        ),
      },
      providerOptions: {},
      envPassthrough: [],
      capabilities: {
        providerInstallation: false,
        supportsServiceTier: false,
        permissionModes: ["full"],
        supportsThreadArchive: true,
        supportsThreadRename: false,
        fork: "none",
      },
    };

    await dispatchCommand(
      {
        type: "thread.archive",
        environmentId: "env-bridge-archive",
        threadId: "thread-bridge-archive",
        workspaceContext: {
          workspacePath: "/tmp/env-bridge-archive",
        },
        providerId: "echo-agent",
        providerThreadId: "provider-bridge-archive",
        bridgeLaunch,
      },
      { ...harness.dispatchOptions({ dataDir }), fetchPluginHostArtifact },
    );
    await dispatchCommand(
      {
        type: "thread.unarchive",
        environmentId: "env-bridge-archive",
        threadId: "thread-bridge-archive",
        providerId: "echo-agent",
        providerThreadId: "provider-bridge-archive",
        bridgeLaunch,
      },
      { ...harness.dispatchOptions({ dataDir }), fetchPluginHostArtifact },
    );

    expect(harness.runtimeState.archivedBridgeLaunch).toEqual(
      expectedRuntimeLaunch,
    );
    expect(harness.runtimeState.unarchivedBridgeLaunch).toEqual(
      expectedRuntimeLaunch,
    );
  });

  it("resolves resume-context bridge launches for turn.submit resumes", async () => {
    const { createHash } = await import("node:crypto");
    const dataDir = await makeTempDir("bb-bridge-launch-resume-");
    const bridgeBytes = Buffer.from("export const resumeBridge = true;\n");
    const sha256 = createHash("sha256").update(bridgeBytes).digest("hex");
    const harness = createHarness({ workspacePath: "/tmp/env-bridge-resume" });
    const fetchPluginHostArtifact = vi.fn(async () =>
      artifactBody(new Uint8Array(bridgeBytes)),
    );

    await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "turn.submit",
        environmentId: "env-bridge-resume",
        threadId: "thread-bridge-resume",
        requestId: nextClientRequestId(),
        input: [textPromptInput("follow up")],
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
        resumeContext: {
          workspaceContext: {
            workspacePath: "/tmp/env-bridge-resume",
          },
          projectId: "project-bridge-resume",
          providerId: "echo-agent",
          providerThreadId: "provider-bridge-resume",
          providerThreadPrompted: true,
          bridgeLaunch: {
            pluginId: "provider-echo",
            providerOptions: {},
            envPassthrough: [],
            source: {
              kind: "artifact",
              digest: sha256,
              byteLength: bridgeBytes.byteLength,
            },
            capabilities: {
              providerInstallation: false,
              supportsServiceTier: false,
              permissionModes: ["full"] as const,
              supportsThreadArchive: false,
              supportsThreadRename: false,
              fork: "none",
            },
          },
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        target: { mode: "start" },
      },
      {
        ...harness.dispatchOptions({ dataDir }),
        fetchPluginHostArtifact,
      },
    );

    expect(harness.runtimeState.resumedBridgeLaunch).toEqual({
      pluginId: "provider-echo",
      dataDir: path.join(dataDir, "plugins", "provider-echo", "bridge-data"),
      source: {
        kind: "artifact" as const,
        digest: sha256,
        artifactPath: path.join(
          dataDir,
          "plugin-host-artifacts",
          "provider-echo",
          sha256,
          "host.mjs",
        ),
      },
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
    });
    expect(fetchPluginHostArtifact).toHaveBeenCalledTimes(1);
  });

  it("resumes turn.submit again when attachment staging loses the hosted thread", async () => {
    const threadStorageRootPath = await makeTempDir(
      "bb-turn-submit-reaped-during-staging-",
    );
    const harness = createHarness({
      workspacePath: "/tmp/env-reaped-during-staging",
    });
    const threadId = "thread-reaped-during-staging";
    const providerThreadId = "provider-reaped-during-staging";
    harness.threadControls.setProviderSession(threadId, {
      providerId: "fake",
      providerThreadId,
    });
    const originalRunTurn = harness.runtime.runTurn;
    harness.runtime.runTurn = async (args) => {
      expect(harness.runtime.hasThread(args.threadId)).toBe(true);
      return originalRunTurn(args);
    };
    const fetchProjectAttachment = vi.fn<FetchProjectAttachment>(
      async (args) => {
        expect(args.path).toBe("follow-up-uploaded.txt");
        expect(harness.runtime.hasThread(threadId)).toBe(true);
        expect(harness.runtimeState.resumedThreadId).toBeUndefined();
        harness.threadControls.clearProviderSession(threadId);
        return {
          content: attachmentContent("content:follow-up-uploaded.txt"),
          sizeBytes: null,
        };
      },
    );

    await expect(
      dispatchCommand(
        {
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          type: "turn.submit",
          environmentId: "env-reaped-during-staging",
          threadId,
          requestId: nextClientRequestId(),
          input: [{ type: "localFile", path: "follow-up-uploaded.txt" }],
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
            bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
            workspaceContext: {
              workspacePath: "/tmp/env-reaped-during-staging",
            },
            projectId: "project-reaped-during-staging",
            providerId: "fake",
            providerThreadId,
            providerThreadPrompted: true,
            instructions: "Be a helpful coding agent.",
            additionalWorkspaceFolders: [],
            dynamicTools: [],
            mcpServers: [gatewayMcpServer],
            contributedEnv: [],
            injectedSkillSources: [],
            userInstructions: null,
            instructionMode: "append",
          },
          target: { mode: "start" },
        },
        {
          ...harness.dispatchOptions({ threadStorageRootPath }),
          fetchProjectAttachment,
        },
      ),
    ).resolves.toEqual({ trace: { spans: [] } });

    expect(fetchProjectAttachment).toHaveBeenCalledTimes(1);
    expect(harness.runtimeState.resumedThreadId).toBe(threadId);
    expect(harness.runtimeState.resumedProviderThreadId).toBe(providerThreadId);
    expect(harness.runtimeState.resumedMcpServers).toEqual([gatewayMcpServer]);
    expect(harness.runtimeState.ranTurnInput?.[0]?.type).toBe("localFile");
  });

  it("leaves runtime-readable attachment paths unstaged", async () => {
    const threadStorageRootPath = await makeTempDir("bb-no-stage-attachments-");
    const harness = createHarness();
    const fetchProjectAttachment = vi.fn<FetchProjectAttachment>();

    await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "thread.start",
        environmentId: "env-no-stage-attachments",
        threadId: "thread-no-stage-attachments",
        workspaceContext: {
          workspacePath: "/tmp/env-no-stage-attachments",
        },
        projectId: "project-no-stage-attachments",
        providerId: "fake",
        requestId: nextClientRequestId(),
        input: [
          { type: "localFile", path: "https://example.test/log.har" },
          { type: "localImage", path: "C:\\Users\\michael\\screenshot.png" },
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
        instructions: "Be a helpful coding agent.",
        additionalWorkspaceFolders: [],
        dynamicTools: [],
        mcpServers: [],
        contributedEnv: [],
        injectedSkillSources: [],
        userInstructions: null,
        instructionMode: "append",
      },
      {
        ...harness.dispatchOptions({ threadStorageRootPath }),
        fetchProjectAttachment,
      },
    );

    expect(fetchProjectAttachment).not.toHaveBeenCalled();
    expect(harness.runtimeState.startedInput).toEqual([
      { type: "localFile", path: "https://example.test/log.har" },
      { type: "localImage", path: "C:\\Users\\michael\\screenshot.png" },
    ]);
    await expect(
      fs.stat(path.join(threadStorageRootPath, "thread-no-stage-attachments")),
    ).rejects.toThrow();
  });

  it.each([
    {
      kind: "short",
      name: "fresh-uploaded.txt",
      staleName: "fresh-uploaded.txt",
      stagedNames: ["fresh-uploaded-2.txt", "fresh-uploaded-3.txt"],
    },
    {
      kind: "255-byte",
      name: `${"a".repeat(251)}.txt`,
      staleName: `${"a".repeat(124)}.txt`,
      stagedNames: [`${"a".repeat(122)}-2.txt`, `${"a".repeat(122)}-3.txt`],
    },
  ])(
    "stages a $kind name beside an earlier turn's differing attachment",
    async ({ name, staleName, stagedNames }) => {
      const threadStorageRootPath = await makeTempDir(
        "bb-restage-attachments-",
      );
      const harness = createHarness();
      const requestId = nextClientRequestId();
      const stagingDir = path.join(
        threadStorageRootPath,
        "thread-restage-attachments",
        "Attachments",
      );
      const restagedPath = path.join(stagingDir, staleName);
      await fs.mkdir(stagingDir, { recursive: true });
      await fs.writeFile(restagedPath, "stale");
      const fetchProjectAttachment = vi.fn<FetchProjectAttachment>(
        async () => ({
          content: attachmentContent("fresh"),
          sizeBytes: null,
        }),
      );

      await dispatchCommand(
        {
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          type: "thread.start",
          environmentId: "env-restage-attachments",
          threadId: "thread-restage-attachments",
          workspaceContext: {
            workspacePath: "/tmp/env-restage-attachments",
          },
          projectId: "project-restage-attachments",
          providerId: "fake",
          requestId,
          input: [
            { type: "localFile", path: "fresh-uploaded.txt", name },
            { type: "localFile", path: "fresh-uploaded.txt", name },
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
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        {
          ...harness.dispatchOptions({ threadStorageRootPath }),
          fetchProjectAttachment,
        },
      );

      await expect(fs.readFile(restagedPath, "utf8")).resolves.toBe("stale");
      await expect(fs.readdir(stagingDir)).resolves.toEqual(
        [...stagedNames, path.basename(restagedPath)].sort(),
      );
      expect(
        harness.runtimeState.startedInput?.map((input) =>
          "path" in input ? path.basename(input.path) : input.type,
        ),
      ).toEqual(stagedNames);
    },
  );

  it("reuses an identical earlier attachment and keeps it when the runtime fails", async () => {
    const threadStorageRootPath = await makeTempDir("bb-reuse-attachments-");
    const harness = createHarness();
    harness.runtime.startThread = async () => {
      throw new Error("runtime start failed");
    };
    const stagingDir = path.join(
      threadStorageRootPath,
      "thread-reuse-attachments",
      "Attachments",
    );
    const earlierPath = path.join(stagingDir, "same-uploaded.txt");
    await fs.mkdir(stagingDir, { recursive: true });
    await fs.writeFile(earlierPath, "same");
    const fetchProjectAttachment = vi.fn<FetchProjectAttachment>(async () => ({
      content: attachmentContent("same"),
      sizeBytes: null,
    }));

    await expect(
      dispatchCommand(
        {
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          type: "thread.start",
          environmentId: "env-reuse-attachments",
          threadId: "thread-reuse-attachments",
          workspaceContext: {
            workspacePath: "/tmp/env-reuse-attachments",
          },
          projectId: "project-reuse-attachments",
          providerId: "fake",
          requestId: nextClientRequestId(),
          input: [{ type: "localFile", path: "same-uploaded.txt" }],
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
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        {
          ...harness.dispatchOptions({ threadStorageRootPath }),
          fetchProjectAttachment,
        },
      ),
    ).rejects.toThrow("runtime start failed");
    await expect(fs.readdir(stagingDir)).resolves.toEqual([
      "same-uploaded.txt",
    ]);
    await expect(fs.readFile(earlierPath, "utf8")).resolves.toBe("same");
  });

  it("stages grouped prompt attachments with shared filename uniqueness", async () => {
    const threadStorageRootPath = await makeTempDir(
      "bb-grouped-stage-attachments-",
    );
    const harness = createHarness();
    const requestId = nextClientRequestId();
    const fetchProjectAttachment = vi.fn<FetchProjectAttachment>(
      async (args) => ({
        content: attachmentContent(`content:${args.path}`),
        sizeBytes: null,
      }),
    );

    await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "thread.start",
        environmentId: "env-grouped-stage-attachments",
        threadId: "thread-grouped-stage-attachments",
        workspaceContext: {
          workspacePath: "/tmp/env-grouped-stage-attachments",
        },
        projectId: "project-grouped-stage-attachments",
        providerId: "fake",
        requestId,
        input: [
          { type: "localFile", path: "first/uploaded.txt" },
          textPromptInput("\n\n"),
          { type: "localFile", path: "second/uploaded.txt" },
        ],
        inputGroups: [
          [{ type: "localFile", path: "first/uploaded.txt" }],
          [{ type: "localFile", path: "second/uploaded.txt" }],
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
        instructions: "Be a helpful coding agent.",
        additionalWorkspaceFolders: [],
        dynamicTools: [],
        mcpServers: [],
        contributedEnv: [],
        injectedSkillSources: [],
        userInstructions: null,
        instructionMode: "append",
      },
      {
        ...harness.dispatchOptions({ threadStorageRootPath }),
        fetchProjectAttachment,
      },
    );

    const firstInput = harness.runtimeState.startedInput?.[0];
    const secondInput = harness.runtimeState.startedInput?.[2];
    if (firstInput?.type !== "localFile" || secondInput?.type !== "localFile") {
      throw new Error("Expected staged local file inputs");
    }
    const firstPath = firstInput.path;
    const secondPath = secondInput.path;
    expect(firstPath).toMatch(/uploaded\.txt$/u);
    expect(secondPath).toMatch(/uploaded-2\.txt$/u);
    expect(firstPath).not.toBe(secondPath);
    await expect(fs.readFile(firstPath, "utf8")).resolves.toBe(
      "content:first/uploaded.txt",
    );
    await expect(fs.readFile(secondPath, "utf8")).resolves.toBe(
      "content:second/uploaded.txt",
    );
    expect(
      harness.runtimeState.startedInput?.map((input) => input.type),
    ).toEqual(["localFile", "text", "localFile"]);
  });

  it("cleans up staged attachments when fetching a later attachment fails", async () => {
    const threadStorageRootPath = await makeTempDir(
      "bb-failed-stage-attachments-",
    );
    const harness = createHarness();
    const requestId = nextClientRequestId();
    const fetchProjectAttachment = vi.fn<FetchProjectAttachment>(
      async (args) => {
        if (args.path === "second-uploaded.txt") {
          throw new Error("server unavailable");
        }
        return {
          content: attachmentContent(`content:${args.path}`),
          sizeBytes: null,
        };
      },
    );

    let thrown: unknown;
    try {
      await dispatchCommand(
        {
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          type: "thread.start",
          environmentId: "env-failed-stage-attachments",
          threadId: "thread-failed-stage-attachments",
          workspaceContext: {
            workspacePath: "/tmp/env-failed-stage-attachments",
          },
          projectId: "project-failed-stage-attachments",
          providerId: "fake",
          requestId,
          input: [
            { type: "localFile", path: "first-uploaded.txt" },
            { type: "localFile", path: "second-uploaded.txt" },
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
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        {
          ...harness.dispatchOptions({ threadStorageRootPath }),
          fetchProjectAttachment,
        },
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(CommandDispatchError);
    expect(thrown).toMatchObject({ code: "attachment_unavailable" });
    expect(fetchProjectAttachment).toHaveBeenCalledTimes(2);
    expect(harness.provisions).toEqual([]);
    expect(harness.runtimeState.startedThreadId).toBeUndefined();
    await expect(
      fs.stat(
        path.join(
          threadStorageRootPath,
          "thread-failed-stage-attachments",
          "Attachments",
          "first-uploaded.txt",
        ),
      ),
    ).rejects.toThrow();
  });

  it("rejects attachment responses that do not match declared size", async () => {
    const threadStorageRootPath = await makeTempDir(
      "bb-oversized-stage-attachments-",
    );
    const harness = createHarness();
    const requestId = nextClientRequestId();
    const fetchProjectAttachment = vi.fn<FetchProjectAttachment>(async () => ({
      content: attachmentContent("too-large"),
      sizeBytes: null,
    }));

    await expect(
      dispatchCommand(
        {
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          type: "thread.start",
          environmentId: "env-oversized-stage-attachments",
          threadId: "thread-oversized-stage-attachments",
          workspaceContext: {
            workspacePath: "/tmp/env-oversized-stage-attachments",
          },
          projectId: "project-oversized-stage-attachments",
          providerId: "fake",
          requestId,
          input: [
            {
              type: "localFile",
              path: "oversized-uploaded.txt",
              sizeBytes: 4,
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
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        {
          ...harness.dispatchOptions({ threadStorageRootPath }),
          fetchProjectAttachment,
        },
      ),
    ).rejects.toMatchObject({ code: "attachment_unavailable" });
    expect(harness.provisions).toEqual([]);
    await expect(
      fs.readdir(
        path.join(
          threadStorageRootPath,
          "thread-oversized-stage-attachments",
          "Attachments",
        ),
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("removes a partially downloaded attachment when its stream fails", async () => {
    const threadStorageRootPath = await makeTempDir(
      "bb-interrupted-stage-attachments-",
    );
    const harness = createHarness();
    const fetchProjectAttachment = vi.fn<FetchProjectAttachment>(async () => ({
      content: (async function* () {
        yield Buffer.from("partial");
        throw new Error("connection reset");
      })(),
      sizeBytes: null,
    }));

    await expect(
      dispatchCommand(
        {
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          type: "thread.start",
          environmentId: "env-interrupted-stage-attachments",
          threadId: "thread-interrupted-stage-attachments",
          workspaceContext: {
            workspacePath: "/tmp/env-interrupted-stage-attachments",
          },
          projectId: "project-interrupted-stage-attachments",
          providerId: "fake",
          requestId: nextClientRequestId(),
          input: [{ type: "localFile", path: "interrupted-uploaded.txt" }],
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
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        {
          ...harness.dispatchOptions({ threadStorageRootPath }),
          fetchProjectAttachment,
        },
      ),
    ).rejects.toMatchObject({
      code: "attachment_unavailable",
      message: expect.stringContaining("connection reset"),
    });
    await expect(
      fs.readdir(
        path.join(
          threadStorageRootPath,
          "thread-interrupted-stage-attachments",
          "Attachments",
        ),
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("cleans up staged thread.start attachments when runtime start fails", async () => {
    const threadStorageRootPath = await makeTempDir(
      "bb-runtime-failed-start-attachments-",
    );
    const harness = createHarness();
    const requestId = nextClientRequestId();
    harness.runtime.startThread = async () => {
      throw new Error("runtime start failed");
    };
    const fetchProjectAttachment = vi.fn<FetchProjectAttachment>(async () => ({
      content: attachmentContent("content"),
      sizeBytes: null,
    }));

    await expect(
      dispatchCommand(
        {
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          type: "thread.start",
          environmentId: "env-runtime-failed-start-attachments",
          threadId: "thread-runtime-failed-start-attachments",
          workspaceContext: {
            workspacePath: "/tmp/env-runtime-failed-start-attachments",
          },
          projectId: "project-runtime-failed-start-attachments",
          providerId: "fake",
          requestId,
          input: [{ type: "localFile", path: "runtime-failed-uploaded.txt" }],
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
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        {
          ...harness.dispatchOptions({ threadStorageRootPath }),
          fetchProjectAttachment,
        },
      ),
    ).rejects.toThrow("runtime start failed");
    await expect(
      fs.stat(
        path.join(
          threadStorageRootPath,
          "thread-runtime-failed-start-attachments",
          "Attachments",
          "runtime-failed-uploaded.txt",
        ),
      ),
    ).rejects.toThrow();
  });

  it("cleans up staged turn.submit attachments when runtime turn fails", async () => {
    const threadStorageRootPath = await makeTempDir(
      "bb-runtime-failed-turn-attachments-",
    );
    const harness = createHarness();
    const requestId = nextClientRequestId();
    harness.runtime.runTurn = async () => {
      throw new Error("runtime turn failed");
    };
    const fetchProjectAttachment = vi.fn<FetchProjectAttachment>(async () => ({
      content: attachmentContent("content"),
      sizeBytes: null,
    }));

    await expect(
      dispatchCommand(
        {
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          type: "turn.submit",
          environmentId: "env-runtime-failed-turn-attachments",
          threadId: "thread-runtime-failed-turn-attachments",
          requestId,
          input: [{ type: "localFile", path: "runtime-turn-uploaded.txt" }],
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
            bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
            workspaceContext: {
              workspacePath: "/tmp/env-runtime-failed-turn-attachments",
            },
            projectId: "project-runtime-failed-turn-attachments",
            providerId: "fake",
            providerThreadId: "provider-runtime-failed-turn-attachments",
            providerThreadPrompted: true,
            instructions: "Be a helpful coding agent.",
            additionalWorkspaceFolders: [],
            dynamicTools: [],
            mcpServers: [],
            contributedEnv: [],
            injectedSkillSources: [],
            userInstructions: null,
            instructionMode: "append",
          },
          target: { mode: "start" },
        },
        {
          ...harness.dispatchOptions({ threadStorageRootPath }),
          fetchProjectAttachment,
        },
      ),
    ).rejects.toThrow("runtime turn failed");
    await expect(
      fs.stat(
        path.join(
          threadStorageRootPath,
          "thread-runtime-failed-turn-attachments",
          "Attachments",
          "runtime-turn-uploaded.txt",
        ),
      ),
    ).rejects.toThrow();
  });

  it("reports an unanswered turn start as unconfirmed and keeps its staged attachments", async () => {
    const threadStorageRootPath = await makeTempDir(
      "bb-unconfirmed-turn-attachments-",
    );
    const harness = createHarness();
    harness.runtime.runTurn = async () => ({ status: "unconfirmed" });
    const fetchProjectAttachment = vi.fn<FetchProjectAttachment>(async () => ({
      content: attachmentContent("content"),
      sizeBytes: null,
    }));

    await expect(
      dispatchCommand(
        {
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          type: "turn.submit",
          environmentId: "env-unconfirmed-turn",
          threadId: "thread-unconfirmed-turn",
          requestId: nextClientRequestId(),
          input: [{ type: "localFile", path: "unconfirmed-uploaded.txt" }],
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
            bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
            workspaceContext: {
              workspacePath: "/tmp/env-unconfirmed-turn",
            },
            projectId: "project-unconfirmed-turn",
            providerId: "fake",
            providerThreadId: "provider-unconfirmed-turn",
            providerThreadPrompted: true,
            instructions: "Be a helpful coding agent.",
            additionalWorkspaceFolders: [],
            dynamicTools: [],
            mcpServers: [],
            contributedEnv: [],
            injectedSkillSources: [],
            userInstructions: null,
            instructionMode: "append",
          },
          target: { mode: "start" },
        },
        {
          ...harness.dispatchOptions({ threadStorageRootPath }),
          fetchProjectAttachment,
        },
      ),
    ).rejects.toMatchObject({ code: "turn_start_unconfirmed" });
    await expect(
      fs.stat(
        path.join(
          threadStorageRootPath,
          "thread-unconfirmed-turn",
          "Attachments",
          "unconfirmed-uploaded.txt",
        ),
      ),
    ).resolves.toBeDefined();
  });

  it("covers thread lifecycle commands", async () => {
    const harness = createHarness();

    const startResult = await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "thread.start",
        environmentId: "env-1",
        threadId: "thread-1",
        workspaceContext: {
          workspacePath: "/tmp/env-1",
        },
        projectId: "project-1",
        providerId: "fake",
        requestId: nextClientRequestId(),
        input: [textPromptInput("hello")],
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
        instructions: "Be a helpful coding agent.",
        additionalWorkspaceFolders: [],
        dynamicTools: [],
        mcpServers: [],
        contributedEnv: [],
        injectedSkillSources: [],
        userInstructions: null,
        instructionMode: "append",
      },
      harness.dispatchOptions(),
    );
    const renameResult = await dispatchCommand(
      {
        type: "thread.rename",
        environmentId: "env-1",
        threadId: "thread-1",
        title: "Renamed",
      },
      harness.dispatchOptions(),
    );
    const archiveResult = await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "thread.archive",
        environmentId: "env-1",
        threadId: "thread-1",
        workspaceContext: {
          workspacePath: "/tmp/env-1",
        },
        providerId: "fake",
        providerThreadId: "provider-thread-1",
      },
      harness.dispatchOptions(),
    );
    const unarchiveResult = await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "thread.unarchive",
        environmentId: "env-1",
        threadId: "thread-1",
        providerId: "fake",
        providerThreadId: "provider-thread-1",
      },
      harness.dispatchOptions(),
    );
    const stopResult = await dispatchCommand(
      {
        type: "thread.stop",
        aimedAt: null,
        intent: "interrupt",
        environmentId: "env-1",
        threadId: "thread-1",
      },
      harness.dispatchOptions(),
    );

    expect(startResult).toEqual({ providerThreadId: "provider-thread-1" });
    expect(harness.runtimeState.startedEnvironmentId).toBe("env-1");
    expect(renameResult).toEqual({});
    expect(archiveResult).toEqual({});
    expect(unarchiveResult).toEqual({});
    expect(stopResult).toEqual({ providerCheckpointId: null });
    expect(harness.runtimeState.startedThreadId).toBe("thread-1");
    expect(harness.runtimeState.startedInstructions).toBe(
      "Be a helpful coding agent.",
    );
    expect(harness.runtimeState.renamedTitle).toBe("Renamed");
    expect(harness.runtimeState.archivedThreadId).toBe("thread-1");
    expect(harness.runtimeState.archivedProviderId).toBe("fake");
    expect(harness.runtimeState.archivedProviderThreadId).toBe(
      "provider-thread-1",
    );
    expect(harness.runtimeState.unarchivedThreadId).toBe("thread-1");
    expect(harness.runtimeState.unarchivedProviderId).toBe("fake");
    expect(harness.runtimeState.unarchivedProviderThreadId).toBe(
      "provider-thread-1",
    );
    expect(harness.runtimeState.stoppedThreadId).toBeUndefined();
    expect(harness.manager.listActiveThreads()).toEqual([]);
  });

  it("stops a hosted thread through the runtime", async () => {
    const harness = createHarness();

    await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "thread.start",
        environmentId: "env-1",
        threadId: "thread-stop",
        workspaceContext: {
          workspacePath: "/tmp/env-1",
        },
        projectId: "project-1",
        providerId: "fake",
        requestId: nextClientRequestId(),
        input: [textPromptInput("work until stopped")],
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
        instructions: "Be a helpful coding agent.",
        additionalWorkspaceFolders: [],
        dynamicTools: [],
        mcpServers: [],
        contributedEnv: [],
        injectedSkillSources: [],
        userInstructions: null,
        instructionMode: "append",
      },
      harness.dispatchOptions(),
    );
    expect(harness.runtime.hasThread("thread-stop")).toBe(true);

    const stopResult = await dispatchCommand(
      {
        type: "thread.stop",
        aimedAt: null,
        intent: "interrupt",
        environmentId: "env-1",
        threadId: "thread-stop",
      },
      harness.dispatchOptions(),
    );

    expect(stopResult).toEqual({ providerCheckpointId: null });
    expect(harness.runtimeState.stoppedThreadId).toBe("thread-stop");
    expect(harness.runtime.hasThread("thread-stop")).toBe(false);

    harness.runtimeState.stoppedThreadId = undefined;
    await expect(
      dispatchCommand(
        {
          type: "thread.stop",
          aimedAt: null,
          intent: "interrupt",
          environmentId: "env-1",
          threadId: "thread-stop",
        },
        harness.dispatchOptions(),
      ),
    ).resolves.toEqual({ providerCheckpointId: null });
    expect(harness.runtimeState.stoppedThreadId).toBeUndefined();
  });

  it("stops the runtime and deletes only the requested thread storage", async () => {
    const threadStorageRootPath = await makeTempDir(
      "bb-thread-storage-delete-",
    );
    const storagePath = path.join(threadStorageRootPath, "thread-delete");
    const siblingPath = path.join(threadStorageRootPath, "thread-sibling");
    await fs.mkdir(storagePath);
    await fs.mkdir(siblingPath);
    await fs.writeFile(path.join(storagePath, "artifact.txt"), "delete me");
    await fs.writeFile(path.join(siblingPath, "artifact.txt"), "keep me");
    const harness = createHarness();

    await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "thread.start",
        environmentId: "env-1",
        threadId: "thread-delete",
        workspaceContext: { workspacePath: "/tmp/env-1" },
        projectId: "project-1",
        providerId: "fake",
        requestId: nextClientRequestId(),
        input: [textPromptInput("work until deleted")],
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
        instructions: "Be a helpful coding agent.",
        additionalWorkspaceFolders: [],
        dynamicTools: [],
        mcpServers: [],
        contributedEnv: [],
        injectedSkillSources: [],
        userInstructions: null,
        instructionMode: "append",
      },
      harness.dispatchOptions({ threadStorageRootPath }),
    );

    await expect(
      dispatchCommand(
        {
          type: "thread.storage.delete",
          environmentId: "env-1",
          threadId: "thread-delete",
        },
        harness.dispatchOptions({ threadStorageRootPath }),
      ),
    ).resolves.toEqual({ providerCheckpointId: null });
    await expect(fs.stat(storagePath)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      fs.readFile(path.join(siblingPath, "artifact.txt"), "utf8"),
    ).resolves.toBe("keep me");
    expect(harness.runtimeState.stoppedThreadId).toBe("thread-delete");
    expect(harness.runtime.hasThread("thread-delete")).toBe(false);

    await expect(
      dispatchCommand(
        {
          type: "thread.storage.delete",
          environmentId: "env-1",
          threadId: "thread-delete",
        },
        harness.dispatchOptions({ threadStorageRootPath }),
      ),
    ).resolves.toEqual({ providerCheckpointId: null });
  });

  it("creates the environment runtime for archive commands when needed", async () => {
    const harness = createHarness({ workspacePath: "/tmp/recreated-env" });

    const result = await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "thread.archive",
        environmentId: "env-recreated",
        threadId: "thread-archive",
        workspaceContext: {
          workspacePath: "/tmp/recreated-env",
        },
        providerId: "fake",
        providerThreadId: "provider-archive",
      },
      harness.dispatchOptions(),
    );

    expect(result).toEqual({});
    expect(harness.provisions).toEqual([
      expect.objectContaining({
        path: "/tmp/recreated-env",
        signal: expect.any(AbortSignal),
      }),
    ]);
    expect(harness.runtimeState.archivedThreadId).toBe("thread-archive");
    expect(harness.runtimeState.archivedProviderId).toBe("fake");
    expect(harness.runtimeState.archivedProviderThreadId).toBe(
      "provider-archive",
    );
  });

  it("forgets archived runtime threads so later sends resume the provider thread", async () => {
    const harness = createHarness();

    await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "thread.start",
        environmentId: "env-resume-after-archive",
        threadId: "thread-resume-after-archive",
        workspaceContext: {
          workspacePath: "/tmp/env-resume-after-archive",
        },
        projectId: "project-1",
        providerId: "fake",
        requestId: nextClientRequestId(),
        input: [textPromptInput("hello")],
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
        instructions: "Be a helpful coding agent.",
        additionalWorkspaceFolders: [],
        dynamicTools: [],
        mcpServers: [],
        contributedEnv: [],
        injectedSkillSources: [],
        userInstructions: null,
        instructionMode: "append",
      },
      harness.dispatchOptions(),
    );

    await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "thread.archive",
        environmentId: "env-resume-after-archive",
        threadId: "thread-resume-after-archive",
        workspaceContext: {
          workspacePath: "/tmp/env-resume-after-archive",
        },
        providerId: "fake",
        providerThreadId: "provider-thread-resume-after-archive",
      },
      harness.dispatchOptions(),
    );
    expect(harness.runtime.hasThread("thread-resume-after-archive")).toBe(
      false,
    );

    await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "turn.submit",
        environmentId: "env-resume-after-archive",
        threadId: "thread-resume-after-archive",
        requestId: nextClientRequestId(),
        input: [textPromptInput("follow up")],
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
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          workspaceContext: {
            workspacePath: "/tmp/env-resume-after-archive",
          },
          projectId: "project-1",
          providerId: "fake",
          providerThreadId: "provider-thread-resume-after-archive",
          providerThreadPrompted: true,
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        target: { mode: "start" },
      },
      harness.dispatchOptions(),
    );

    expect(harness.runtimeState.resumedThreadId).toBe(
      "thread-resume-after-archive",
    );
    expect(harness.runtimeState.resumedProviderThreadId).toBe(
      "provider-thread-resume-after-archive",
    );
    expect(harness.runtimeState.ranTurnText).toBe("follow up");
  });

  it("unarchives through provider maintenance runtime after managed workspace cleanup", async () => {
    const dataDir = await makeTempDir("bb-daemon-data-");
    const oldManagedWorkspacePath = path.join(dataDir, "destroyed-worktree");
    const harness = createHarness({ workspacePath: oldManagedWorkspacePath });

    const result = await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "thread.unarchive",
        environmentId: "env-unarchive-cleaned",
        threadId: "thread-unarchive-cleaned",
        providerId: "fake",
        providerThreadId: "provider-unarchive-cleaned",
      },
      harness.dispatchOptions({ dataDir }),
    );

    expect(result).toEqual({});
    expect(harness.provisions).toEqual([]);
    const maintenanceWorkspace = await fs.stat(
      path.join(dataDir, "provider-maintenance-workspace"),
    );
    expect(maintenanceWorkspace.isDirectory()).toBe(true);
    expect(harness.runtimeState.unarchivedThreadId).toBe(
      "thread-unarchive-cleaned",
    );
    expect(harness.runtimeState.unarchivedProviderId).toBe("fake");
    expect(harness.runtimeState.unarchivedProviderThreadId).toBe(
      "provider-unarchive-cleaned",
    );
  });

  it("covers turn.submit start and auto targets", async () => {
    const harness = createHarness();
    const runRequestId = nextClientRequestId();
    const steerRequestId = nextClientRequestId();
    await harness.manager.ensureEnvironment({
      environmentId: "env-1",
      workspacePath: "/tmp/env-1",
    });
    harness.threadControls.setProviderSession("thread-1", {
      providerId: "fake",
      providerThreadId: "provider-1",
    });

    const runResult = await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "turn.submit",
        environmentId: "env-1",
        threadId: "thread-1",
        requestId: runRequestId,
        input: [textPromptInput("hello")],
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
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          workspaceContext: {
            workspacePath: "/tmp/env-1",
          },
          projectId: "project-1",
          providerId: "fake",
          providerThreadId: "provider-1",
          providerThreadPrompted: true,
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        target: { mode: "start" },
      },
      harness.dispatchOptions(),
    );
    const steerResult = await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "turn.submit",
        environmentId: "env-1",
        threadId: "thread-1",
        requestId: steerRequestId,
        input: [textPromptInput("adjust")],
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
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          workspaceContext: {
            workspacePath: "/tmp/env-1",
          },
          projectId: "project-1",
          providerId: "fake",
          providerThreadId: "provider-1",
          providerThreadPrompted: true,
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        target: { mode: "auto", expectedTurnId: "turn-1", interrupt: true },
      },
      harness.dispatchOptions(),
    );

    expect(runResult).toEqual({ trace: { spans: [] } });
    expect(steerResult).toEqual({ trace: { spans: [] } });
    expect(harness.runtimeState.ranTurnText).toBe("hello");
    expect(harness.runtimeState.ranTurnClientRequestId).toBe(runRequestId);
    expect(harness.runtimeState.steeredTurnId).toBe("turn-1");
    expect(harness.runtimeState.steeredClientRequestId).toBe(steerRequestId);
    expect(harness.runtimeState.steeredTurnInstructions).toBe(
      "Be a helpful coding agent.",
    );
  });

  it("reports a resident thread idle after its turn completes and active again on the next turn.submit", async () => {
    const harness = createHarness();
    await harness.manager.ensureEnvironment({
      environmentId: "env-1",
      workspacePath: "/tmp/env-1",
    });
    harness.threadControls.setProviderSession("thread-1", {
      providerId: "fake",
      providerThreadId: "provider-1",
    });

    await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "turn.submit",
        environmentId: "env-1",
        threadId: "thread-1",
        requestId: nextClientRequestId(),
        input: [textPromptInput("finish this")],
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
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          workspaceContext: {
            workspacePath: "/tmp/env-1",
          },
          projectId: "project-1",
          providerId: "fake",
          providerThreadId: "provider-1",
          providerThreadPrompted: true,
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        target: { mode: "start" },
      },
      harness.dispatchOptions(),
    );
    harness.threadControls.endActiveTurn("thread-1");
    expect(harness.manager.listActiveThreads()).toEqual([]);

    const result = await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "turn.submit",
        environmentId: "env-1",
        threadId: "thread-1",
        requestId: nextClientRequestId(),
        input: [textPromptInput("resume work")],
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
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          workspaceContext: {
            workspacePath: "/tmp/env-1",
          },
          projectId: "project-1",
          providerId: "fake",
          providerThreadId: "provider-1",
          providerThreadPrompted: true,
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        target: { mode: "start" },
      },
      harness.dispatchOptions(),
    );

    expect(result).toEqual({ trace: { spans: [] } });
    expect(harness.runtimeState.ranTurnText).toBe("resume work");
    expect(harness.runtimeState.resumedThreadId).toBeUndefined();
    expect(harness.manager.listActiveThreads()).toEqual([
      {
        threadId: "thread-1",
      },
    ]);
  });

  it("keeps an active thread active when auto turn.submit steers its turn", async () => {
    const harness = createHarness();
    await harness.manager.ensureEnvironment({
      environmentId: "env-1",
      workspacePath: "/tmp/env-1",
    });
    harness.threadControls.setActiveTurn("thread-1", "turn-1");

    const result = await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "turn.submit",
        environmentId: "env-1",
        threadId: "thread-1",
        requestId: nextClientRequestId(),
        input: [textPromptInput("adjust course")],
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
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          workspaceContext: {
            workspacePath: "/tmp/env-1",
          },
          projectId: "project-1",
          providerId: "fake",
          providerThreadId: "provider-1",
          providerThreadPrompted: true,
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        target: { mode: "auto", expectedTurnId: "turn-1", interrupt: true },
      },
      harness.dispatchOptions(),
    );

    expect(result).toEqual({ trace: { spans: [] } });
    expect(harness.runtimeState.steeredTurnId).toBe("turn-1");
    expect(harness.manager.listActiveThreads()).toEqual([
      {
        threadId: "thread-1",
      },
    ]);
  });

  it("re-steers the newer active turn when auto turn.submit sees a stale target", async () => {
    const harness = createHarness();
    const requestId = nextClientRequestId();
    const steeredTurnIds: string[] = [];
    await harness.manager.ensureEnvironment({
      environmentId: "env-1",
      workspacePath: "/tmp/env-1",
    });
    harness.threadControls.setActiveTurn("thread-1", "turn-old");
    harness.runtime.steerTurn = async (args) => {
      steeredTurnIds.push(args.expectedTurnId);
      if (args.expectedTurnId === "turn-new") {
        return { status: "steered" };
      }
      harness.threadControls.setActiveTurn("thread-1", "turn-new");
      return {
        status: "stale",
        activeTurnId: "turn-new",
      };
    };

    const result = await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "turn.submit",
        environmentId: "env-1",
        threadId: "thread-1",
        requestId,
        input: [textPromptInput("adjust the newer turn")],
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
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          workspaceContext: {
            workspacePath: "/tmp/env-1",
          },
          projectId: "project-1",
          providerId: "fake",
          providerThreadId: "provider-1",
          providerThreadPrompted: true,
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        target: { mode: "auto", expectedTurnId: "turn-old", interrupt: true },
      },
      harness.dispatchOptions(),
    );

    expect(result).toEqual({ trace: { spans: [] } });
    expect(steeredTurnIds).toEqual(["turn-old", "turn-new"]);
    expect(harness.runtimeState.ranTurnClientRequestId).toBeUndefined();
  });

  it("reports a steer the provider never answered as unconfirmed, without retrying it as a new turn", async () => {
    const harness = createHarness();
    await harness.manager.ensureEnvironment({
      environmentId: "env-1",
      workspacePath: "/tmp/env-1",
    });
    harness.threadControls.setActiveTurn("thread-1", "turn-1");
    let steerAttempts = 0;
    harness.runtime.steerTurn = async () => {
      steerAttempts += 1;
      return { status: "unconfirmed" };
    };

    await expect(
      dispatchCommand(
        {
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          type: "turn.submit",
          environmentId: "env-1",
          threadId: "thread-1",
          requestId: nextClientRequestId(),
          input: [textPromptInput("steer a frozen provider")],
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
            bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
            workspaceContext: {
              workspacePath: "/tmp/env-1",
            },
            projectId: "project-1",
            providerId: "fake",
            providerThreadId: "provider-1",
            providerThreadPrompted: true,
            instructions: "Be a helpful coding agent.",
            additionalWorkspaceFolders: [],
            dynamicTools: [],
            mcpServers: [],
            contributedEnv: [],
            injectedSkillSources: [],
            userInstructions: null,
            instructionMode: "append",
          },
          target: { mode: "steer", expectedTurnId: "turn-1", interrupt: true },
        },
        harness.dispatchOptions(),
      ),
    ).rejects.toMatchObject({ code: "steer_unconfirmed" });
    expect(steerAttempts).toBe(1);
    expect(harness.runtimeState.ranTurnClientRequestId).toBeUndefined();
  });

  it("waits for a newer starting turn and re-steers it after a stale target", async () => {
    const harness = createHarness();
    const requestId = nextClientRequestId();
    const steeredTurnIds: string[] = [];
    let activeTurnId: string | null = "turn-old";
    let pendingTurnStart = false;
    let waitCalls = 0;
    await harness.manager.ensureEnvironment({
      environmentId: "env-1",
      workspacePath: "/tmp/env-1",
    });
    harness.threadControls.setProviderSession("thread-1", {
      providerId: "fake",
      providerThreadId: "provider-1",
    });
    harness.runtime.getActiveTurnId = () => activeTurnId;
    harness.runtime.getLiveThreadIds = () =>
      activeTurnId !== null || pendingTurnStart ? ["thread-1"] : [];
    harness.runtime.waitForActiveTurn = async () => {
      waitCalls += 1;
      pendingTurnStart = false;
      activeTurnId = "turn-new";
      return activeTurnId;
    };
    harness.runtime.steerTurn = async (args) => {
      steeredTurnIds.push(args.expectedTurnId);
      if (args.expectedTurnId === "turn-new") {
        return { status: "steered" };
      }
      activeTurnId = null;
      pendingTurnStart = true;
      return { status: "stale", activeTurnId: null };
    };

    const result = await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "turn.submit",
        environmentId: "env-1",
        threadId: "thread-1",
        requestId,
        input: [textPromptInput("adjust once the turn starts")],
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
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          workspaceContext: {
            workspacePath: "/tmp/env-1",
          },
          projectId: "project-1",
          providerId: "fake",
          providerThreadId: "provider-1",
          providerThreadPrompted: true,
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        target: { mode: "steer", expectedTurnId: "turn-old", interrupt: true },
      },
      harness.dispatchOptions(),
    );

    expect(result).toEqual({ trace: { spans: [] } });
    expect(steeredTurnIds).toEqual(["turn-old", "turn-new"]);
    expect(waitCalls).toBe(1);
    expect(harness.runtimeState.ranTurnClientRequestId).toBeUndefined();
  });

  it("falls back to a new turn when explicit steer sees a stale turn", async () => {
    const harness = createHarness();
    const requestId = nextClientRequestId();
    await harness.manager.ensureEnvironment({
      environmentId: "env-1",
      workspacePath: "/tmp/env-1",
    });
    harness.threadControls.setProviderSession("thread-1", {
      providerId: "fake",
      providerThreadId: "provider-1",
    });
    harness.runtime.steerTurn = async (args) => ({
      status: "stale",
      activeTurnId: args.expectedTurnId,
    });

    const result = await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "turn.submit",
        environmentId: "env-1",
        threadId: "thread-1",
        requestId,
        input: [textPromptInput("strict steer")],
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
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          workspaceContext: {
            workspacePath: "/tmp/env-1",
          },
          projectId: "project-1",
          providerId: "fake",
          providerThreadId: "provider-1",
          providerThreadPrompted: true,
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        target: { mode: "steer", expectedTurnId: "turn-old", interrupt: true },
      },
      harness.dispatchOptions(),
    );

    expect(result).toEqual({ trace: { spans: [] } });
    expect(harness.runtimeState.ranTurnText).toBe("strict steer");
    expect(harness.runtimeState.ranTurnClientRequestId).toBe(requestId);
  });

  it("starts a new turn when explicit steer has no expected turn", async () => {
    const harness = createHarness();
    const requestId = nextClientRequestId();
    await harness.manager.ensureEnvironment({
      environmentId: "env-1",
      workspacePath: "/tmp/env-1",
    });
    harness.threadControls.setProviderSession("thread-1", {
      providerId: "fake",
      providerThreadId: "provider-1",
    });

    const result = await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "turn.submit",
        environmentId: "env-1",
        threadId: "thread-1",
        requestId,
        input: [textPromptInput("send without active turn")],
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
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          workspaceContext: {
            workspacePath: "/tmp/env-1",
          },
          projectId: "project-1",
          providerId: "fake",
          providerThreadId: "provider-1",
          providerThreadPrompted: true,
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        target: { mode: "steer", expectedTurnId: null, interrupt: true },
      },
      harness.dispatchOptions(),
    );

    expect(result).toEqual({ trace: { spans: [] } });
    expect(harness.runtimeState.ranTurnText).toBe("send without active turn");
    expect(harness.runtimeState.ranTurnClientRequestId).toBe(requestId);
    expect(harness.runtimeState.steeredTurnId).toBeUndefined();
  });

  it("lazily resumes a missing thread runtime before turn.submit", async () => {
    const harness = createHarness({ workspacePath: "/tmp/env-lazy" });
    const resumeLaunch = {
      ...DISPATCH_TEST_BRIDGE_LAUNCH,
      providerOptions: { acpLaunchSpec: customAcpLaunchSpec() },
    };

    const result = await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "turn.submit",
        environmentId: "env-lazy",
        threadId: "thread-1",
        requestId: nextClientRequestId(),
        input: [textPromptInput("hello")],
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
          bridgeLaunch: resumeLaunch,
          workspaceContext: {
            workspacePath: "/tmp/env-lazy",
          },
          projectId: "project-1",
          providerId: "fake",
          providerThreadId: "provider-1",
          providerThreadPrompted: true,
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        target: { mode: "start" },
      },
      harness.dispatchOptions(),
    );

    expect(result).toEqual({ trace: { spans: [] } });
    expect(harness.provisions).toEqual([
      expect.objectContaining({
        path: "/tmp/env-lazy",
        signal: expect.any(AbortSignal),
      }),
    ]);
    expect(harness.runtimeState.resumedEnvironmentId).toBe("env-lazy");
    expect(harness.runtimeState.resumedBridgeLaunch).toMatchObject({
      providerOptions: { acpLaunchSpec: { command: "custom-agent" } },
    });
    expect(harness.runtimeState.resumedProviderThreadId).toBe("provider-1");
    expect(harness.runtimeState.ranTurnText).toBe("hello");
  });

  it("re-resolves thread runtime after provider exit clears known threads", async () => {
    const exitedFake = createFakeRuntime();
    const replacementFake = createFakeRuntime();
    const fakes = [exitedFake, replacementFake];
    const { workspace } = createFakeWorkspace("/tmp/env-exit");
    let createRuntimeCalls = 0;
    let onProcessExit:
      | NonNullable<AgentRuntimeOptions["onProcessExit"]>
      | undefined;
    const manager = new RuntimeManager({
      provisionWorkspace: async () => workspace,
      createRuntime: (options) => {
        const fake = fakes[createRuntimeCalls];
        createRuntimeCalls += 1;
        if (!fake) {
          throw new Error("Unexpected extra runtime creation");
        }
        onProcessExit = options.onProcessExit;
        return fake.runtime;
      },
    });

    await manager.ensureEnvironment({
      environmentId: "env-exit",
      workspacePath: "/tmp/env-exit",
    });
    exitedFake.threadControls.setProviderSession("thread-1", {
      providerId: "fake",
      providerThreadId: "provider-1",
    });
    onProcessExit?.({
      providerId: "fake",
      threads: [
        {
          activeTurnId: null,
          pendingTurnStart: false,
          providerThreadId: "provider-1",
          threadId: "thread-1",
        },
      ],
      code: 1,
      expected: false,
      signal: null,
      stderr: null,
    });

    const result = await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "turn.submit",
        environmentId: "env-exit",
        threadId: "thread-1",
        requestId: nextClientRequestId(),
        input: [textPromptInput("after exit")],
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
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          workspaceContext: {
            workspacePath: "/tmp/env-exit",
          },
          projectId: "project-1",
          providerId: "fake",
          providerThreadId: "provider-1",
          providerThreadPrompted: true,
          instructions: "Be a helpful coding agent.",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
        },
        target: { mode: "start" },
      },
      makeDispatchOptions({ runtimeManager: manager }),
    );

    expect(result).toEqual({ trace: { spans: [] } });
    expect(createRuntimeCalls).toBe(2);
    expect(replacementFake.state.resumedThreadId).toBe("thread-1");
    expect(replacementFake.state.ranTurnText).toBe("after exit");
  });

  it("uses the server-provided thread runtime config", async () => {
    const threadStorage = await makeTempDir("bb-thread-runtime-");
    const harness = createHarness({ workspacePath: threadStorage });
    const startLaunch = {
      ...DISPATCH_TEST_BRIDGE_LAUNCH,
      providerOptions: { acpLaunchSpec: customAcpLaunchSpec() },
    };
    const threadInstructions = [
      "You are a thread in a project inside bb.",
      "Prefer concise user updates.",
      "Delegate implementation quickly.",
      "Parent Project",
      threadStorage,
    ].join("\n");

    await dispatchCommand(
      {
        bridgeLaunch: startLaunch,
        type: "thread.start",
        environmentId: "env-parent",
        threadId: "thread-parent",
        workspaceContext: {
          workspacePath: threadStorage,
        },
        projectId: "project-1",
        providerId: "fake",
        requestId: nextClientRequestId(),
        input: [textPromptInput("hello")],
        options: {
          model: "claude-opus-4-7",
          serviceTier: "default",
          reasoningLevel: "medium",
          providerOptions: {},
          permissionMode: "full",
          permissionScope: "full",
          approvalReviewer: null,
          permissionEscalation: null,
        },
        instructions: threadInstructions,
        additionalWorkspaceFolders: [],
        dynamicTools: [
          {
            name: "notify_user",
            description: "Send a user-visible update from the thread.",
            inputSchema: {
              type: "object",
              additionalProperties: false,
              properties: {
                text: {
                  type: "string",
                  description: "User-visible message text.",
                },
              },
              required: ["text"],
            },
          },
        ],
        mcpServers: [gatewayMcpServer],
        contributedEnv: [],
        injectedSkillSources: [],
        userInstructions: null,
        instructionMode: "replace",
      },
      harness.dispatchOptions(),
    );

    expect(harness.runtimeState.startedDynamicTools).toEqual([
      expect.objectContaining({ name: "notify_user" }),
    ]);
    expect(harness.runtimeState.startedMcpServers).toEqual([gatewayMcpServer]);
    expect(harness.runtimeState.startedBridgeLaunch).toMatchObject({
      providerOptions: { acpLaunchSpec: { command: "custom-agent" } },
    });
    expect(harness.runtimeState.startedInstructions).toBe(threadInstructions);
  });

  it("creates threadStoragePath directory before starting the thread", async () => {
    const tempDir = await makeTempDir("bb-thread-storage-start-");
    const storagePath = path.join(tempDir, "thr_abc123");
    const harness = createHarness();

    await dispatchCommand(
      {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        type: "thread.start",
        environmentId: "env-1",
        threadId: "thread-1",
        workspaceContext: {
          workspacePath: "/tmp/env-1",
        },
        projectId: "project-1",
        providerId: "fake",
        requestId: nextClientRequestId(),
        input: [textPromptInput("hello")],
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
        instructions: "test",
        additionalWorkspaceFolders: [],
        dynamicTools: [],
        mcpServers: [],
        contributedEnv: [],
        injectedSkillSources: [],
        userInstructions: null,
        instructionMode: "append",
        threadStoragePath: storagePath,
      },
      harness.dispatchOptions({ threadStorageRootPath: tempDir }),
    );

    const stat = await fs.stat(storagePath);
    expect(stat.isDirectory()).toBe(true);
  });

  it("rejects thread.start when threadStoragePath escapes storage root", async () => {
    const tempDir = await makeTempDir("bb-thread-storage-start-traversal-");
    const harness = createHarness();

    await expect(
      dispatchCommand(
        {
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          type: "thread.start",
          environmentId: "env-1",
          threadId: "thread-1",
          workspaceContext: {
            workspacePath: "/tmp/env-1",
          },
          projectId: "project-1",
          providerId: "fake",
          requestId: nextClientRequestId(),
          input: [textPromptInput("hello")],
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
          instructions: "test",
          additionalWorkspaceFolders: [],
          dynamicTools: [],
          mcpServers: [],
          contributedEnv: [],
          injectedSkillSources: [],
          userInstructions: null,
          instructionMode: "append",
          threadStoragePath: "/tmp/evil-escape",
        },
        harness.dispatchOptions({ threadStorageRootPath: tempDir }),
      ),
    ).rejects.toMatchObject({
      code: "invalid_path",
      message: expect.stringContaining("escapes"),
    });
  });
});
