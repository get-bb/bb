import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createProjectSource,
  createProjectSourceFolder,
  listStoredEventRows,
  setEnvironmentColumns,
  setExperiments,
  setThreadExecutionOverride,
} from "@bb/db";
import {
  defaultExperiments,
  encodeClientTurnRequestIdNumber,
  normalizeProviderNativeRoots,
  threadScope,
  turnScope,
} from "@bb/domain";
import { validatePluginProviderDeclaration } from "@get-bb/plugin-sdk/internal/host-policy";
import type { PluginAgentConfigurationContext } from "@get-bb/plugin-sdk";
import { buildPluginProviderRegistration } from "../../src/services/providers/plugin-provider-registration.js";
import type { DiscoveredSkill } from "@bb/host-daemon-contract";
import { skillFrontmatterBlock } from "@bb/skill-index/metadata";
import { setPluginAgentContributions } from "../../src/services/plugins/plugin-agent-contributions.js";
import { SkillTreeRegistry } from "../../src/services/skills/injected-skills.js";
import type { PluginAgentToolContribution } from "../../src/services/plugins/plugin-service.js";
import { resolveThreadRuntimeCommandConfig } from "../../src/services/threads/thread-runtime-config.js";
import { appendThreadEvent } from "../../src/services/threads/thread-events.js";
import {
  buildExecutionOptions,
  buildThreadStartCommand,
  prepareTurnSubmitCommandPayload,
} from "../../src/services/threads/thread-commands.js";
import {
  seedEnvironment,
  seedEvent,
  seedHostSession,
  seedPrimaryHost,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import {
  registerHostRpcResponder,
  type HostRpcResponder,
} from "../helpers/host-rpc.js";
import {
  configuredAcpProvider,
  stubHostArtifact,
} from "../helpers/provider-registry.js";
import type { TestAppHarness } from "../helpers/test-app.js";
import { textInput } from "../helpers/prompt-input.js";
import { withTestHarness } from "../helpers/test-app.js";

interface WriteRuntimeSkillArgs {
  name: string;
  rootPath: string;
}

async function writeRuntimeSkill(args: WriteRuntimeSkillArgs): Promise<string> {
  const sourceRootPath = path.join(args.rootPath, args.name);
  await mkdir(sourceRootPath, { recursive: true });
  await writeFile(
    path.join(sourceRootPath, "SKILL.md"),
    [
      "---",
      `name: ${args.name}`,
      `description: Use ${args.name} when server runtime tests run.`,
      "---",
      "",
      "# Test Skill",
      "",
    ].join("\n"),
    "utf8",
  );
  return sourceRootPath;
}

interface WriteWorkspaceAgentInstructionsArgs {
  content: string;
  workspacePath: string;
}

interface WriteDataDirAgentInstructionsArgs {
  content: string;
  dataDir: string;
}

async function writeDataDirAgentInstructions(
  args: WriteDataDirAgentInstructionsArgs,
): Promise<void> {
  await writeFile(path.join(args.dataDir, "AGENTS.md"), args.content, "utf8");
}

async function writeWorkspaceAgentInstructions(
  args: WriteWorkspaceAgentInstructionsArgs,
): Promise<void> {
  const bbDir = path.join(args.workspacePath, ".bb");
  await mkdir(bbDir, { recursive: true });
  await writeFile(path.join(bbDir, "AGENTS.md"), args.content, "utf8");
}

function registerRemoteRuntimeFileResponder(
  harness: TestAppHarness,
  args: {
    files: ReadonlyMap<string, string>;
    hostId: string;
    sessionId: string;
    sharedSkills?: DiscoveredSkill[];
  },
): HostRpcResponder {
  return registerHostRpcResponder(harness, {
    hostId: args.hostId,
    sessionId: args.sessionId,
    handle: ({ command }) => {
      if (command.type === "host.read_workspace_agent_context") {
        const skillsRootPath = path.posix.join(
          command.rootPath,
          ".bb",
          "skills",
        );
        const projectSkills = [...args.files.entries()]
          .map(([filePath, content]) => ({
            segments: path.posix
              .relative(skillsRootPath, filePath)
              .split(path.posix.sep),
            content,
          }))
          .filter(
            ({ segments }) =>
              segments.length === 2 &&
              segments[0] !== ".." &&
              segments[1] === "SKILL.md",
          )
          .map(({ segments, content }) => ({
            kind: "file" as const,
            directoryName: segments[0]!,
            frontmatter: skillFrontmatterBlock(content),
          }))
          .sort((left, right) =>
            left.directoryName.localeCompare(right.directoryName),
          );
        const agentInstructions =
          args.files
            .get(path.posix.join(command.rootPath, ".bb", "AGENTS.md"))
            ?.trim() || null;
        return {
          ok: true,
          result: {
            agentInstructions,
            projectSkills,
            projectSkillsTruncated: false,
            sharedSkills: args.sharedSkills ?? [],
            folders: [],
          },
        };
      }
      throw new Error(`Unexpected remote runtime RPC ${command.type}`);
    },
  });
}

describe("thread runtime config", () => {
  it("carries a configured ACP agent's launch spec on thread start and turn submit", async () => {
    await withTestHarness(
      {
        extraProviders: [
          await configuredAcpProvider({
            id: "custom",
            displayName: "Custom ACP",
            command: "custom-agent",
            args: ["serve"],
            env: { CUSTOM_AGENT_TOKEN: "token" },
            cwd: "/agent-home",
            modelCli: {
              listArgs: ["models", "list"],
              selectFlag: "--model",
              primaryModels: ["model-a"],
            },
          }),
        ],
      },
      async (harness) => {
        const { host } = seedHostSession(harness.deps, {
          id: "host-runtime-custom-acp",
        });
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
        });
        const environment = seedEnvironment(harness.deps, {
          hostId: host.id,
          projectId: project.id,
          path: "/tmp/custom-acp",
        });
        const thread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
          providerId: "acp-custom",
        });
        seedThreadRuntimeState(harness.deps, {
          environmentId: environment.id,
          providerThreadId: "provider-custom",
          threadId: thread.id,
        });
        const execution = {
          model: "model-a",
          permissionMode: "accept-edits",
          reasoningLevel: "medium",
          serviceTier: "default",
          source: "client/turn/requested",
        } as const;
        const expectedSpec = {
          displayName: "Custom ACP",
          command: "custom-agent",
          args: ["serve"],
          env: { CUSTOM_AGENT_TOKEN: "token" },
          cwd: "/agent-home",
          modelCli: {
            listArgs: ["models", "list"],
            selectFlag: "--model",
            primaryModels: ["model-a"],
          },
        };

        const startCommand = await buildThreadStartCommand(harness.deps, {
          environment,
          execution,
          fork: null,
          permissionEscalation: "ask",
          input: textInput("hello"),
          projectId: project.id,
          providerId: "acp-custom",
          requestId: encodeClientTurnRequestIdNumber({ value: 101 }),
          syncGeneratedTitle: false,
          thread,
        });
        expect(startCommand.bridgeLaunch.providerOptions).toMatchObject({
          acpLaunchSpec: expectedSpec,
        });
        expect(startCommand.dynamicTools).toEqual([
          expect.objectContaining({
            name: "update_environment_directory",
          }),
        ]);
        expect(startCommand.instructions).toContain(
          "update_environment_directory",
        );

        const submitCommand = await prepareTurnSubmitCommandPayload(
          harness.deps,
          {
            environment,
            execution,
            permissionEscalation: "ask",
            input: textInput("continue"),
            target: { mode: "start" },
            thread,
          },
        );
        expect(submitCommand.bridgeLaunch.providerOptions).toMatchObject({
          acpLaunchSpec: expectedSpec,
        });
        expect(
          submitCommand.resumeContext.bridgeLaunch.providerOptions,
        ).toMatchObject({ acpLaunchSpec: expectedSpec });
        expect(submitCommand.resumeContext.dynamicTools).toEqual([
          expect.objectContaining({
            name: "update_environment_directory",
          }),
        ]);
        expect(submitCommand.resumeContext.instructions).toContain(
          "update_environment_directory",
        );
      },
    );
  });

  it("carries a bundled ACP agent's launch spec on thread start and turn submit", async () => {
    const providerId = "acp-opencode";
    const requestedModel = "opencode/default";
    const expectedSpec = { command: "opencode", args: ["acp"] };
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: `host-runtime-known-${providerId}`,
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/known-acp",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId,
      });
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        providerThreadId: `provider-${providerId}`,
        threadId: thread.id,
      });
      const execution = {
        model: requestedModel,
        permissionMode: "accept-edits",
        reasoningLevel: "medium",
        serviceTier: "default",
        source: "client/turn/requested",
      } as const;

      const startCommand = await buildThreadStartCommand(harness.deps, {
        environment,
        execution,
        fork: null,
        permissionEscalation: "ask",
        input: textInput("hello"),
        projectId: project.id,
        providerId,
        requestId: encodeClientTurnRequestIdNumber({ value: 102 }),
        syncGeneratedTitle: false,
        thread,
      });
      expect(startCommand.bridgeLaunch.providerOptions).toMatchObject({
        acpLaunchSpec: expectedSpec,
      });
      expect(startCommand.dynamicTools).toEqual([
        expect.objectContaining({
          name: "update_environment_directory",
        }),
      ]);
      expect(startCommand.instructions).toContain(
        "update_environment_directory",
      );

      const submitCommand = await prepareTurnSubmitCommandPayload(
        harness.deps,
        {
          environment,
          execution,
          permissionEscalation: "ask",
          input: textInput("continue"),
          target: { mode: "start" },
          thread,
        },
      );
      expect(submitCommand.bridgeLaunch.providerOptions).toMatchObject({
        acpLaunchSpec: expectedSpec,
      });
      expect(
        submitCommand.resumeContext.bridgeLaunch.providerOptions,
      ).toMatchObject({ acpLaunchSpec: expectedSpec });
      expect(submitCommand.resumeContext.dynamicTools).toEqual([
        expect.objectContaining({
          name: "update_environment_directory",
        }),
      ]);
      expect(submitCommand.resumeContext.instructions).toContain(
        "update_environment_directory",
      );
    });
  });

  it("tells the daemon whether the thread's provider session has accepted input", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-runtime-prompted",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/prompted",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });
      const execution = {
        model: "gpt-5",
        permissionMode: "full",
        reasoningLevel: "medium",
        serviceTier: "default",
        source: "client/turn/requested",
      } as const;
      const seedAcceptedInput = (providerThreadId: string, sequence: number) =>
        seedEvent(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId,
          sequence,
          type: "turn/input/accepted",
          scope: turnScope(`turn-${sequence}`),
          data: {
            clientRequestId: encodeClientTurnRequestIdNumber({
              value: sequence,
            }),
          },
        });
      const providerThreadPrompted = async () =>
        (
          await prepareTurnSubmitCommandPayload(harness.deps, {
            environment,
            execution,
            permissionEscalation: "ask",
            input: textInput("continue"),
            target: { mode: "start" },
            thread,
          })
        ).resumeContext.providerThreadPrompted;

      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-old",
        threadId: thread.id,
      });
      seedAcceptedInput("provider-old", 3);
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-new",
        sequenceStart: 4,
        threadId: thread.id,
      });
      expect(await providerThreadPrompted()).toBe(false);

      seedAcceptedInput("provider-new", 6);
      expect(await providerThreadPrompted()).toBe(true);
    });
  });

  it("honors requested Accept Edits permission mode when the provider supports it", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-runtime-permission-mode-workspace-write",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      const execution = await buildExecutionOptions(
        harness.deps,
        { model: "gpt-5", permissionMode: "accept-edits" },
        { threadId: thread.id },
      );

      expect(execution.permissionMode).toBe("accept-edits");
    });
  });

  it("rejects permission modes unsupported by the provider", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-runtime-permission-mode-unsupported",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "pi",
      });

      await expect(
        buildExecutionOptions(
          harness.deps,
          { model: "openai/codex-mini", permissionMode: "accept-edits" },
          { threadId: thread.id },
        ),
      ).rejects.toThrow("Provider pi only supports full permission mode.");
    });
  });

  it("rejects reasoning levels unsupported by the provider", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-runtime-reasoning-level-unsupported",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
      });

      await expect(
        buildExecutionOptions(
          harness.deps,
          { model: "gpt-5.4", reasoningLevel: "ultracode" },
          { threadId: thread.id },
        ),
      ).rejects.toThrow(
        "Provider codex does not support ultracode reasoning level. Supported reasoning levels: none, low, medium, high, xhigh, max, ultra.",
      );
    });
  });

  it("serializes injected skill sources into new thread start commands", async () => {
    await withTestHarness(async (harness) => {
      const sourceRootPath = await writeRuntimeSkill({
        name: "release-notes",
        rootPath: path.join(harness.config.dataDir, "skills"),
      });
      await writeRuntimeSkill({
        name: "bb-cli",
        rootPath: harness.config.builtinSkillsRootPath,
      });
      const workspacePath = path.join(
        harness.config.dataDir,
        "runtime-skill-workspace",
      );
      const projectSourceRootPath = await writeRuntimeSkill({
        name: "project-helper",
        rootPath: path.join(workspacePath, ".bb", "skills"),
      });
      const { host } = seedHostSession(harness.deps, {
        id: "host-runtime-injected-skills",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: workspacePath,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
      });
      const execution = await buildExecutionOptions(
        harness.deps,
        { model: "gpt-5" },
        { threadId: thread.id },
      );

      const command = await buildThreadStartCommand(harness.deps, {
        environment,
        execution,
        fork: null,
        permissionEscalation: "ask",
        input: textInput("hello"),
        projectId: project.id,
        providerId: "codex",
        requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
        syncGeneratedTitle: false,
        thread,
      });

      expect(command.injectedSkillSources).toEqual([
        {
          kind: "workspace-path",
          sourceType: "project",
          name: "project-helper",
          description: "Use project-helper when server runtime tests run.",
          sourceRootPath: projectSourceRootPath,
          skillFilePath: path.join(projectSourceRootPath, "SKILL.md"),
        },
        {
          kind: "tree",
          sourceType: "data-dir",
          name: "release-notes",
          description: "Use release-notes when server runtime tests run.",
          treeHash: (await new SkillTreeRegistry().readTree(sourceRootPath))
            .treeHash,
          entryPath: "SKILL.md",
        },
      ]);
    });
  });

  it("carries each provider's plugin-derived options and nothing provider-named on the shared contract", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-provider-options",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });

      async function build(providerId: "codex" | "claude-code" | "pi") {
        const thread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
          providerId,
        });
        const execution = await buildExecutionOptions(
          harness.deps,
          {
            model:
              providerId === "codex"
                ? "gpt-5"
                : providerId === "pi"
                  ? "pi-model"
                  : "claude-sonnet-4-6",
          },
          { threadId: thread.id },
        );
        return buildThreadStartCommand(harness.deps, {
          environment,
          execution,
          fork: null,
          permissionEscalation: "ask",
          input: textInput("hello"),
          projectId: project.id,
          providerId,
          requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
          syncGeneratedTitle: false,
          thread,
        });
      }

      const codex = await build("codex");
      expect(codex.options.providerOptions).toEqual({
        memoryEnabled: true,
        providerSubagentsEnabled: true,
      });
      expect(codex.options.promptMode).toBeUndefined();
      expect(codex.options).not.toHaveProperty("memoryEnabled");
      expect(codex.options).not.toHaveProperty("workflowsEnabled");

      const claudeCode = await build("claude-code");
      expect(claudeCode.options.providerOptions).toEqual({
        artifactsEnabled: false,
        chromeEnabled: false,
        commandDescriptionsEnabled: false,
        disable1MContext: false,
        fullAccessApprovalsEnabled: false,
        memoryEnabled: true,
        providerSubagentsEnabled: true,
        sandboxEnabled: true,
        workflowsEnabled: true,
      });

      const pi = await build("pi");
      expect(pi.options.providerOptions).toEqual({});
    });
  });

  it("runs the owning plugin's options hook with the command context", async () => {
    await withTestHarness(async (harness) => {
      const pluginId = "provider-hooked";
      const registration = buildPluginProviderRegistration({
        iconHash: null,
        available: true,
        pluginId,
        declaration: validatePluginProviderDeclaration({
          id: "hooked",
          displayName: "Hooked",
          maintenance: { health: false, usage: false, installation: false },
          capabilities: {
            supportsServiceTier: false,
            supportsNativeUserQuestion: false,
            fork: "none",
            supportsManualCompaction: false,
            supportsThreadArchive: false,
            supportsThreadRename: false,
            permissionModes: ["accept-edits", "auto", "full"],
            reasoningLevels: ["medium"],
          },
          composerActions: ["plan"],
          deriveProviderOptions: (context) => ({
            seen: {
              threadId: context.threadId,
              projectId: context.projectId,
              model: context.model,
              permissionMode: context.permissionMode,
              promptMode: context.promptMode ?? null,
            },
            verbose: context.settings.verbose === true,
          }),
        }),
        readSettings: () => ({ verbose: true }),
      });
      harness.deps.providerRegistry.register({
        reportBridgeFailure: () => undefined,
        ...registration,
        pluginId,
        iconNames: new Set<string>(),
      });
      harness.deps.pluginHostArtifacts.set(
        pluginId,
        stubHostArtifact(pluginId),
      );

      const { host } = seedHostSession(harness.deps, {
        id: "host-provider-hook",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "hooked",
      });
      const command = await buildThreadStartCommand(harness.deps, {
        environment,
        execution: {
          model: "hook-model",
          permissionMode: "auto",
          reasoningLevel: "medium",
          serviceTier: "default",
          source: "client/turn/requested",
        },
        fork: null,
        permissionEscalation: "ask",
        input: textInput("hello"),
        projectId: project.id,
        providerId: "hooked",
        requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
        syncGeneratedTitle: false,
        thread,
      });

      expect(command.options.providerOptions).toEqual({
        seen: {
          threadId: thread.id,
          projectId: project.id,
          model: "hook-model",
          permissionMode: "auto",
          promptMode: null,
        },
        verbose: true,
      });
    });
  });

  it("enters plan mode when the prompt starts from the provider's declared plan command", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-runtime-claude-plan",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "claude-code",
      });
      const input = [
        {
          type: "text" as const,
          text: "/plan inspect the failing test",
          mentions: [
            {
              start: 0,
              end: 5,
              resource: {
                kind: "command" as const,
                trigger: "/" as const,
                name: "plan",
                source: "command" as const,
                origin: "user" as const,
                label: "plan",
                argumentHint: null,
              },
            },
          ],
        },
      ];

      const command = await buildThreadStartCommand(harness.deps, {
        environment,
        execution: {
          model: "claude-sonnet-4-6",
          permissionMode: "accept-edits",
          reasoningLevel: "medium",
          serviceTier: "default",
          source: "client/turn/requested",
        },
        fork: null,
        permissionEscalation: "ask",
        input,
        projectId: project.id,
        providerId: "claude-code",
        requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
        syncGeneratedTitle: false,
        thread,
      });

      expect(command.input).toEqual(input);
      expect(command.options.promptMode).toBe("plan");
      expect(command.options.providerOptions).toMatchObject({
        claudeCodePermissionMode: "plan",
      });

      const piThread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "pi",
      });
      const piCommand = await buildThreadStartCommand(harness.deps, {
        environment,
        execution: {
          model: "pi-model",
          permissionMode: "full",
          reasoningLevel: "medium",
          serviceTier: "default",
          source: "client/turn/requested",
        },
        fork: null,
        permissionEscalation: "ask",
        input,
        projectId: project.id,
        providerId: "pi",
        requestId: encodeClientTurnRequestIdNumber({ value: 2 }),
        syncGeneratedTitle: false,
        thread: piThread,
      });
      expect(piCommand.options.promptMode).toBeUndefined();
    });
  });

  it("preserves claude-code Plan mode across plain follow-ups until exited", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-claude-plan-state",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "claude-code",
      });

      appendThreadEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        type: "thread/extensionState/updated",
        scope: threadScope(),
        data: {
          providerThreadId: "claude-sess-1",
          kind: "provider-claude-code/plan-mode",
          payload: { active: true },
        },
      });

      const followUp = await prepareTurnSubmitCommandPayload(harness.deps, {
        environment,
        execution: {
          model: "claude-opus-5",
          permissionMode: "auto",
          reasoningLevel: "medium",
          serviceTier: "default",
          source: "client/turn/requested",
        },
        permissionEscalation: "ask",
        input: [{ type: "text", text: "Continue.", mentions: [] }],
        providerThreadId: "claude-sess-1",
        target: { mode: "auto", expectedTurnId: null, interrupt: true },
        thread,
      });
      expect(followUp.options.promptMode).toBeUndefined();
      expect(followUp.options.providerOptions).toMatchObject({
        claudeCodePermissionMode: "plan",
      });

      appendThreadEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        type: "thread/extensionState/updated",
        scope: threadScope(),
        data: {
          providerThreadId: "claude-sess-1",
          kind: "provider-claude-code/plan-mode",
          payload: { active: false },
        },
      });

      const afterExit = await prepareTurnSubmitCommandPayload(harness.deps, {
        environment,
        execution: {
          model: "claude-opus-5",
          permissionMode: "auto",
          reasoningLevel: "medium",
          serviceTier: "default",
          source: "client/turn/requested",
        },
        permissionEscalation: "ask",
        input: [{ type: "text", text: "Execute.", mentions: [] }],
        providerThreadId: "claude-sess-1",
        target: { mode: "auto", expectedTurnId: null, interrupt: true },
        thread,
      });
      expect(afterExit.options.providerOptions).not.toHaveProperty(
        "claudeCodePermissionMode",
      );
    });
  });

  it("consumes the sticky thread execution override across turns without a request value", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-runtime-execution-override",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "claude-code",
      });

      setThreadExecutionOverride(harness.db, {
        threadId: thread.id,
        modelOverride: "claude-opus-4-8",
        reasoningLevelOverride: "high",
      });

      const execution = await buildExecutionOptions(
        harness.deps,
        {},
        { threadId: thread.id },
      );
      expect(execution.model).toBe("claude-opus-4-8");
      expect(execution.reasoningLevel).toBe("high");

      const oneOff = await buildExecutionOptions(
        harness.deps,
        { model: "claude-sonnet-4-6", reasoningLevel: "low" },
        { threadId: thread.id },
      );
      expect(oneOff.model).toBe("claude-sonnet-4-6");
      expect(oneOff.reasoningLevel).toBe("low");
    });
  });

  it("resolves the workspace, storage path, and environment directory dynamic tool", async () => {
    await withTestHarness(async (harness) => {
      const hostId = "host-runtime";
      seedHostSession(harness.deps, { id: hostId });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId,
        path: "/tmp/runtime-project-root",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId,
        projectId: project.id,
        path: "/tmp/runtime-project-root",
        environmentProviderId: "project-checkout",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      const pluginContexts: Array<
        Omit<PluginAgentConfigurationContext, "pluginMetadata">
      > = [];
      setPluginAgentContributions({
        listSkillRootContributions: () => [],
        listAgentTools: () => [],
        listInstructionContributions: () => [],
        findAgentTool: () => undefined,
        invokeAgentTool: async () => ({
          success: false,
          contentItems: [{ type: "inputText", text: "unused" }],
        }),
        resolveMention: async () => ({ ok: false, error: "unused" }),
        resolveAgentConfiguration: async (args) => {
          pluginContexts.push(args.context);
          return {
            tools: [],
            toolNamespaces: [],
            selectedSkillIdsByPlugin: new Map(),
            dynamicInstructions: [],
          };
        },
      });
      const runtimeConfig = await resolveThreadRuntimeCommandConfig(
        harness.deps,
        {
          thread,
          model: "test-model",
          environment: {
            hostId: environment.hostId,
            id: environment.id,
            path: environment.path,
            status: environment.status,
          },
        },
      );
      setPluginAgentContributions(undefined);

      expect(runtimeConfig.workspacePath).toBe("/tmp/runtime-project-root");
      expect(runtimeConfig.threadStoragePath).toBe(
        `/tmp/bb-host-data/${hostId}/thread-storage/${thread.id}`,
      );
      const threadTokenEntries = runtimeConfig.contributedEnv.filter(
        (entry) => entry.name === "BB_THREAD_TOKEN",
      );
      expect(threadTokenEntries).toEqual([
        expect.objectContaining({ source: { core: "thread-token" } }),
      ]);
      const threadToken = threadTokenEntries[0]?.value;
      expect(
        typeof threadToken === "string" &&
          harness.deps.threadTokens.verify({
            threadId: thread.id,
            token: threadToken,
          }),
      ).toBe(true);
      expect(runtimeConfig.dynamicTools).toEqual([
        expect.objectContaining({
          name: "update_environment_directory",
          inputSchema: expect.objectContaining({
            required: ["path"],
          }),
        }),
      ]);
      expect(runtimeConfig.instructions).not.toContain(
        "You are working inside bb, an agentic IDE",
      );
      expect(runtimeConfig.instructions).not.toContain("bb status");
      expect(runtimeConfig.instructions).not.toContain("bb guide");
      expect(runtimeConfig.instructions).not.toContain("Markdown links");
      expect(runtimeConfig.instructions).toContain(
        "update_environment_directory",
      );
      expect(pluginContexts[0]?.environment?.workspaceProvisionType).toBe(
        "unmanaged",
      );
    });
  });

  it("reads workspace .bb/AGENTS.md from a non-primary host", async () => {
    await withTestHarness(async (harness) => {
      const { host: primary } = seedHostSession(harness.deps, {
        id: "host-runtime-agents-primary",
      });
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-runtime-agents-remote",
      });
      seedPrimaryHost(harness.deps, primary.id);
      setExperiments(harness.db, {
        ...defaultExperiments,
      });
      const workspacePath = "/remote/runtime-agents-workspace";
      const agentInstructionsPath = path.posix.join(
        workspacePath,
        ".bb",
        "AGENTS.md",
      );
      const responder = registerRemoteRuntimeFileResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        files: new Map([
          [
            agentInstructionsPath,
            "\n# Remote Rules\n\nRead me from the remote daemon.\n",
          ],
        ]),
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: workspacePath,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: workspacePath,
      });
      const thread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
      });

      const runtimeConfig = await resolveThreadRuntimeCommandConfig(
        harness.deps,
        {
          thread,
          environment,
          model: "test-model",
        },
      );

      expect(runtimeConfig.instructions).toContain(
        "# Remote Rules\n\nRead me from the remote daemon.",
      );
      expect(responder.requests.map(({ command }) => command)).toEqual([
        expect.objectContaining({
          type: "host.read_workspace_agent_context",
          rootPath: workspacePath,
          folderPaths: [],
        }),
      ]);
      expect(runtimeConfig.additionalWorkspaceFolders).toEqual([]);
      expect(runtimeConfig.instructions).not.toContain(
        "You are working across these folders:",
      );
    });
  });

  it("gives the session the project's and the environment's folders, without duplicates, and reports a missing one once", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-runtime-folders",
      });
      seedPrimaryHost(harness.deps, host.id);
      const workspacePath = "/work/app";
      const existing = new Set(["/work/app", "/work/api", "/work/docs"]);
      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: ({ command }) => {
          if (command.type === "host.find_git_repos") {
            return {
              ok: true,
              result: {
                folders: command.folderPaths.map((folderPath) => ({
                  path: folderPath,
                  exists: existing.has(folderPath),
                  gitRoot:
                    existing.has(folderPath) && folderPath !== "/work/docs"
                      ? folderPath
                      : null,
                  repos:
                    folderPath === "/work/docs"
                      ? [
                          {
                            path: "/work/docs/notes",
                            gitRoot: "/work/docs/notes",
                          },
                        ]
                      : [],
                  truncated: false,
                })),
              },
            };
          }
          if (command.type !== "host.read_workspace_agent_context") {
            throw new Error(`Unexpected RPC ${command.type}`);
          }
          return {
            ok: true,
            result: {
              agentInstructions: null,
              projectSkills: [],
              projectSkillsTruncated: false,
              sharedSkills: [],
              folders: command.folderPaths.map((folderPath) => ({
                path: folderPath,
                exists: existing.has(folderPath),
                isGitRepo: folderPath !== "/work/docs",
              })),
            },
          };
        },
      });
      const { project, source } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: workspacePath,
      });
      const otherHost = seedHostSession(harness.deps, {
        id: "host-runtime-folders-other",
      }).host;
      const otherSource = createProjectSource(harness.db, harness.hub, {
        projectId: project.id,
        type: "local_path",
        hostId: otherHost.id,
        path: "/elsewhere/app",
      });
      for (const folderPath of ["/work/api", "/work/gone"]) {
        createProjectSourceFolder(harness.db, harness.hub, {
          projectId: project.id,
          projectSourceId: source.id,
          path: folderPath,
        });
      }
      createProjectSourceFolder(harness.db, harness.hub, {
        projectId: project.id,
        projectSourceId: otherSource.id,
        path: "/elsewhere/api",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: workspacePath,
      });
      setEnvironmentColumns(harness.db, environment.id, {
        additionalPaths: [
          { path: "/work/docs", replaces: null },
          { path: "/work/api", replaces: null },
        ],
      });
      const thread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
      });
      const resolve = () =>
        resolveThreadRuntimeCommandConfig(harness.deps, {
          thread,
          environment,
          model: "test-model",
        });
      const missingNotices = () =>
        listStoredEventRows(harness.db, {
          threadId: thread.id,
          types: ["system/operation"],
        });

      const runtimeConfig = await resolve();

      expect(responder.requests.map(({ command }) => command)).toEqual([
        expect.objectContaining({
          type: "host.read_workspace_agent_context",
          folderPaths: ["/work/app", "/work/api", "/work/gone", "/work/docs"],
        }),
        expect.objectContaining({
          type: "host.find_git_repos",
          folderPaths: ["/work/app", "/work/api", "/work/gone", "/work/docs"],
        }),
      ]);
      expect(runtimeConfig.additionalWorkspaceFolders).toEqual([
        "/work/api",
        "/work/docs",
      ]);
      expect(runtimeConfig.instructions).toContain(
        [
          "You are working across these folders:",
          "- Main folder (your working directory): /work/app (git repository)",
          "- Additional folder: /work/api (git repository)",
          "- Additional folder: /work/gone (missing on this machine, so you cannot use it this session)",
          "- Additional folder: /work/docs (not a git repository)",
          "  - Git repository inside it: /work/docs/notes",
        ].join("\n"),
      );
      expect(missingNotices()).toHaveLength(1);

      await resolve();
      expect(missingNotices()).toHaveLength(1);

      existing.add("/work/gone");
      const recovered = await resolve();
      expect(recovered.additionalWorkspaceFolders).toEqual([
        "/work/api",
        "/work/gone",
        "/work/docs",
      ]);
      existing.delete("/work/gone");
      await resolve();
      expect(missingNotices()).toHaveLength(2);
    });
  });

  it("replaces a project folder the environment branched with its worktree, and keeps the others shared", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-runtime-replaced-folders",
      });
      seedPrimaryHost(harness.deps, host.id);
      const workspacePath = "/worktrees/thr-1/app";
      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: ({ command }) => {
          if (command.type === "host.find_git_repos") {
            return {
              ok: true,
              result: {
                folders: command.folderPaths.map((folderPath) => ({
                  path: folderPath,
                  exists: true,
                  gitRoot: folderPath,
                  repos: [],
                  truncated: false,
                })),
              },
            };
          }
          if (command.type !== "host.read_workspace_agent_context") {
            throw new Error(`Unexpected RPC ${command.type}`);
          }
          return {
            ok: true,
            result: {
              agentInstructions: null,
              projectSkills: [],
              projectSkillsTruncated: false,
              sharedSkills: [],
              folders: command.folderPaths.map((folderPath) => ({
                path: folderPath,
                exists: true,
                isGitRepo: true,
              })),
            },
          };
        },
      });
      const { project, source } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/work/app",
      });
      for (const folderPath of ["/work/api", "/work/web"]) {
        createProjectSourceFolder(harness.db, harness.hub, {
          projectId: project.id,
          projectSourceId: source.id,
          path: folderPath,
        });
      }
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: workspacePath,
      });
      setEnvironmentColumns(harness.db, environment.id, {
        additionalPaths: [
          { path: "/worktrees/thr-1/api", replaces: "/work/api" },
        ],
      });
      const thread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
      });

      const runtimeConfig = await resolveThreadRuntimeCommandConfig(
        harness.deps,
        { thread, environment, model: "test-model" },
      );

      expect(responder.requests.map(({ command }) => command)).toEqual([
        expect.objectContaining({
          type: "host.read_workspace_agent_context",
          folderPaths: [workspacePath, "/work/web", "/worktrees/thr-1/api"],
        }),
        expect.objectContaining({
          type: "host.find_git_repos",
          folderPaths: [workspacePath, "/work/web", "/worktrees/thr-1/api"],
        }),
      ]);
      expect(runtimeConfig.additionalWorkspaceFolders).toEqual([
        "/work/web",
        "/worktrees/thr-1/api",
      ]);
      expect(runtimeConfig.instructions).not.toContain("/work/api ");
    });
  });

  it.each([
    {
      name: "names the repos found inside a main folder that is not a repo",
      isGitRepo: false,
      expectedBlock: [
        "You are working across these folders:",
        "- Main folder (your working directory): /work/repos (not a git repository)",
        "  - Git repository inside it: /work/repos/api",
        "  - Git repository inside it: /work/repos/web",
      ].join("\n"),
      expectedTypes: [
        "host.read_workspace_agent_context",
        "host.find_git_repos",
      ],
    },
    {
      name: "leaves a single-repo thread's instructions alone without looking for repos",
      isGitRepo: true,
      expectedBlock: null,
      expectedTypes: ["host.read_workspace_agent_context"],
    },
  ])("$name", async ({ isGitRepo, expectedBlock, expectedTypes }) => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-runtime-repos",
      });
      seedPrimaryHost(harness.deps, host.id);
      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: ({ command }) => {
          if (command.type === "host.find_git_repos") {
            return {
              ok: true,
              result: {
                folders: command.folderPaths.map((folderPath) => ({
                  path: folderPath,
                  exists: true,
                  gitRoot: null,
                  repos: ["api", "web"].map((name) => ({
                    path: `${folderPath}/${name}`,
                    gitRoot: `${folderPath}/${name}`,
                  })),
                  truncated: false,
                })),
              },
            };
          }
          if (command.type !== "host.read_workspace_agent_context") {
            throw new Error(`Unexpected RPC ${command.type}`);
          }
          return {
            ok: true,
            result: {
              agentInstructions: null,
              projectSkills: [],
              projectSkillsTruncated: false,
              sharedSkills: [],
              folders: [],
            },
          };
        },
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/work/repos",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/work/repos",
        isGitRepo,
      });
      const thread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
      });

      const runtimeConfig = await resolveThreadRuntimeCommandConfig(
        harness.deps,
        { thread, environment, model: "test-model" },
      );

      expect(responder.requests.map(({ command }) => command.type)).toEqual(
        expectedTypes,
      );
      if (expectedBlock === null) {
        expect(runtimeConfig.instructions ?? "").not.toContain(
          "You are working across these folders",
        );
      } else {
        expect(runtimeConfig.instructions).toContain(expectedBlock);
      }
    });
  });

  it("treats a missing remote workspace .bb/AGENTS.md as null", async () => {
    await withTestHarness(async (harness) => {
      const { host: primary } = seedHostSession(harness.deps, {
        id: "host-runtime-missing-agents-primary",
      });
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-runtime-missing-agents-remote",
      });
      seedPrimaryHost(harness.deps, primary.id);
      setExperiments(harness.db, {
        ...defaultExperiments,
      });
      const workspacePath = "/remote/runtime-missing-agents-workspace";
      registerRemoteRuntimeFileResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        files: new Map(),
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: workspacePath,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: workspacePath,
      });
      const thread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
      });

      const runtimeConfig = await resolveThreadRuntimeCommandConfig(
        harness.deps,
        { thread, environment, model: "test-model" },
      );

      expect(runtimeConfig.instructions).not.toContain(
        "The following folder instructions come from .bb/AGENTS.md:",
      );
    });
  });

  it("enumerates project skills through a non-primary host", async () => {
    await withTestHarness(async (harness) => {
      const { host: primary } = seedHostSession(harness.deps, {
        id: "host-runtime-skills-primary",
      });
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-runtime-skills-remote",
      });
      seedPrimaryHost(harness.deps, primary.id);
      setExperiments(harness.db, {
        ...defaultExperiments,
      });
      const workspacePath = "/remote/runtime-skills-workspace";
      const skillRootPath = path.posix.join(
        workspacePath,
        ".bb",
        "skills",
        "remote-review",
      );
      const skillFilePath = path.posix.join(skillRootPath, "SKILL.md");
      const responder = registerRemoteRuntimeFileResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        files: new Map([
          [
            skillFilePath,
            [
              "---",
              "name: remote-review",
              "description: Review code on the remote host.",
              "---",
              "",
              "# Remote Review",
            ].join("\n"),
          ],
        ]),
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: workspacePath,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: workspacePath,
      });
      const thread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
      });

      const runtimeConfig = await resolveThreadRuntimeCommandConfig(
        harness.deps,
        { thread, environment, model: "test-model" },
      );

      expect(runtimeConfig.injectedSkillSources).toContainEqual({
        kind: "workspace-path",
        sourceType: "project",
        name: "remote-review",
        description: "Review code on the remote host.",
        sourceRootPath: skillRootPath,
        skillFilePath,
      });
      expect(responder.requests.map(({ command }) => command)).toEqual([
        expect.objectContaining({
          type: "host.read_workspace_agent_context",
          rootPath: workspacePath,
        }),
      ]);
    });
  });

  it("injects shared host skills into thread runtime configuration", async () => {
    await withTestHarness(
      {
        sharedSkillRoots: {
          user: [".agents/skills"],
          project: [".agents/skills"],
        },
      },
      async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-runtime-shared-skills",
        });
        const workspacePath = "/remote/runtime-shared-skills";
        const skillFilePath = path.posix.join(
          workspacePath,
          ".agents",
          "skills",
          "portable-review",
          "SKILL.md",
        );
        const responder = registerRemoteRuntimeFileResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          files: new Map(),
          sharedSkills: [
            {
              id: `skill_${"b".repeat(64)}`,
              name: "portable-review",
              description: "Review code from one shared source.",
              filePath: skillFilePath,
              rootKind: "shared-project",
              realPath: skillFilePath,
              contentSha256: "a".repeat(64),
              linked: false,
            },
          ],
        });
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
          path: workspacePath,
        });
        const environment = seedEnvironment(harness.deps, {
          hostId: host.id,
          projectId: project.id,
          path: workspacePath,
        });
        const thread = seedThread(harness.deps, {
          environmentId: environment.id,
          projectId: project.id,
          providerId: "claude-code",
        });

        const runtimeConfig = await resolveThreadRuntimeCommandConfig(
          harness.deps,
          { thread, environment, model: "test-model" },
        );

        expect(runtimeConfig.injectedSkillSources).toContainEqual({
          kind: "host-path",
          sourceType: "shared-project",
          name: "portable-review",
          description: "Review code from one shared source.",
          sourceRootPath: path.posix.dirname(skillFilePath),
          skillFilePath,
        });
        expect(responder.requests.map(({ command }) => command)).toMatchObject([
          {
            type: "host.read_workspace_agent_context",
            includeAgentInstructions: true,
            projectSkillRead: {
              limit: 1_000,
              maxFileBytes: 10 * 1024 * 1024,
              maxFrontmatterBytes: 4 * 1024 * 1024,
              excludeNames: expect.arrayContaining(["venv", "node_modules"]),
            },
            rootPath: workspacePath,
            sharedSkillRoots: normalizeProviderNativeRoots({
              user: [".agents/skills"],
              project: [".agents/skills"],
            }),
          },
        ]);
      },
    );
  });

  it("appends data-dir AGENTS.md instructions before workspace instructions", async () => {
    await withTestHarness(async (harness) => {
      const hostId = "host-runtime-data-dir-agents-md";
      seedHostSession(harness.deps, { id: hostId });
      const workspacePath = path.join(
        harness.config.dataDir,
        "data-dir-agents-md-workspace",
      );
      const { project } = seedProjectWithSource(harness.deps, {
        hostId,
        path: workspacePath,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId,
        projectId: project.id,
        path: workspacePath,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
      });
      await writeDataDirAgentInstructions({
        content: "# User Rules\n\nPrefer concise progress updates.\n",
        dataDir: harness.config.dataDir,
      });
      await writeWorkspaceAgentInstructions({
        content:
          "# Project Rules\n\nAlways run the smoke test before pushing.\n",
        workspacePath,
      });

      const runtimeConfig = await resolveThreadRuntimeCommandConfig(
        harness.deps,
        {
          thread,
          model: "test-model",
          environment: {
            hostId: environment.hostId,
            id: environment.id,
            path: environment.path,
            status: environment.status,
          },
        },
      );

      expect(runtimeConfig.instructionMode).toBe("append");
      const userSource =
        "The following user instructions come from <dataDir>/AGENTS.md:";
      const workspaceSource =
        "The following folder instructions come from .bb/AGENTS.md:";
      expect(runtimeConfig.instructions).toContain(userSource);
      expect(runtimeConfig.instructions).toContain(
        "Prefer concise progress updates.",
      );
      expect(runtimeConfig.instructions).toContain(workspaceSource);
      expect(runtimeConfig.instructions).toContain(
        "Always run the smoke test before pushing.",
      );
      expect(runtimeConfig.instructions.indexOf(userSource)).toBeLessThan(
        runtimeConfig.instructions.indexOf(workspaceSource),
      );
    });
  });

  describe("plugin contributeInstructions assembly", () => {
    afterEach(() => {
      setPluginAgentContributions(undefined);
    });

    function stubContributions(args: {
      tools?: PluginAgentToolContribution[];
      instructions?: Array<{
        pluginId: string;
        provider: (ctx: {
          threadId: string;
          projectId: string;
        }) => string | null;
      }>;
    }): void {
      setPluginAgentContributions({
        listSkillRootContributions: () => [],
        listAgentTools: () => args.tools ?? [],
        listInstructionContributions: () => args.instructions ?? [],
        findAgentTool: () => undefined,
        invokeAgentTool: async () => ({
          success: false,
          contentItems: [{ type: "inputText", text: "unused" }],
        }),
        resolveMention: async () => ({
          ok: false,
          error: "unused in runtime-config tests",
        }),
      });
    }

    it("appends attributed plugin instructions after tool snippets and before data-dir instructions", async () => {
      await withTestHarness(async (harness) => {
        const hostId = "host-runtime-plugin-instr";
        seedHostSession(harness.deps, { id: hostId });
        const workspacePath = path.join(
          harness.config.dataDir,
          "plugin-instr-workspace",
        );
        const { project } = seedProjectWithSource(harness.deps, {
          hostId,
          path: workspacePath,
        });
        const environment = seedEnvironment(harness.deps, {
          hostId,
          projectId: project.id,
          path: workspacePath,
        });
        const thread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
          providerId: "codex",
        });
        await writeDataDirAgentInstructions({
          content: "# User Rules\n\nPrefer concise progress updates.\n",
          dataDir: harness.config.dataDir,
        });

        stubContributions({
          tools: [
            {
              pluginId: "tooldemo",
              tool: {
                name: "demo_lookup",
                description: "Look up demo data",
                inputSchema: { type: "object" },
              },
              instructions: "Call demo_lookup before guessing.",
            },
          ],
          instructions: [
            {
              pluginId: "connect",
              provider: ({ threadId, projectId }) =>
                `Remote session for ${threadId} in ${projectId}`,
            },
          ],
        });

        const runtimeConfig = await resolveThreadRuntimeCommandConfig(
          harness.deps,
          {
            thread,
            model: "test-model",
            environment: {
              hostId: environment.hostId,
              id: environment.id,
              path: environment.path,
              status: environment.status,
            },
          },
        );

        const toolHeader =
          'The following instructions come from the BB plugin "tooldemo" for its tool "demo_lookup":';
        const pluginHeader =
          'The following instructions come from the BB plugin "connect":';
        const dataDirHeader =
          "The following user instructions come from <dataDir>/AGENTS.md:";
        const instructions = runtimeConfig.instructions;
        expect(instructions).toContain(toolHeader);
        expect(instructions).toContain("Call demo_lookup before guessing.");
        expect(instructions).toContain(pluginHeader);
        expect(instructions).toContain(
          `Remote session for ${thread.id} in ${project.id}`,
        );
        expect(instructions).toContain(dataDirHeader);
        expect(instructions.indexOf(toolHeader)).toBeLessThan(
          instructions.indexOf(pluginHeader),
        );
        expect(instructions.indexOf(pluginHeader)).toBeLessThan(
          instructions.indexOf(dataDirHeader),
        );
      });
    });

    it("skips null/empty providers and truncates long text", async () => {
      await withTestHarness(async (harness) => {
        const hostId = "host-runtime-plugin-instr-edge";
        seedHostSession(harness.deps, { id: hostId });
        const { project } = seedProjectWithSource(harness.deps, {
          hostId,
          path: "/tmp/runtime-plugin-instr-edge",
        });
        const environment = seedEnvironment(harness.deps, {
          hostId,
          projectId: project.id,
          path: "/tmp/runtime-plugin-instr-edge",
        });
        const thread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
        });

        const globalInstructions = "g".repeat(15_700);
        const longBody = "x".repeat(40_000);
        stubContributions({
          instructions: [
            {
              pluginId: "nuller",
              provider: () => null,
            },
            {
              pluginId: "blank",
              provider: () => "   \n\t  ",
            },
            {
              pluginId: "global",
              provider: () => globalInstructions,
            },
            {
              pluginId: "verbose",
              provider: () => longBody,
            },
            {
              pluginId: "ok",
              provider: () => "still contributes",
            },
          ],
        });

        const runtimeConfig = await resolveThreadRuntimeCommandConfig(
          harness.deps,
          {
            thread,
            model: "test-model",
            environment: {
              hostId: environment.hostId,
              id: environment.id,
              path: environment.path,
              status: environment.status,
            },
          },
        );

        const instructions = runtimeConfig.instructions;
        expect(instructions).not.toContain(
          'The following instructions come from the BB plugin "nuller":',
        );
        expect(instructions).not.toContain(
          'The following instructions come from the BB plugin "blank":',
        );
        expect(instructions).toContain(
          'The following instructions come from the BB plugin "verbose":',
        );
        expect(instructions).toContain(
          'The following instructions come from the BB plugin "ok":',
        );
        expect(instructions).toContain("still contributes");
        expect(instructions).not.toContain(longBody);
        expect(instructions).toContain(globalInstructions);
        expect(instructions).toContain("x".repeat(32_768));
        expect(instructions).not.toContain("x".repeat(32_769));
      });
    });

    it("cuts long plugin instructions without splitting an emoji", async () => {
      await withTestHarness(async (harness) => {
        const hostId = "host-runtime-plugin-instr-emoji";
        seedHostSession(harness.deps, { id: hostId });
        const { project } = seedProjectWithSource(harness.deps, {
          hostId,
          path: "/tmp/runtime-plugin-instr-emoji",
        });
        const environment = seedEnvironment(harness.deps, {
          hostId,
          projectId: project.id,
          path: "/tmp/runtime-plugin-instr-emoji",
        });
        const thread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
        });
        stubContributions({
          instructions: [
            {
              pluginId: "emoji",
              provider: () => `${"x".repeat(32_767)}\u{1F600} beyond the cap`,
            },
          ],
        });

        const runtimeConfig = await resolveThreadRuntimeCommandConfig(
          harness.deps,
          {
            thread,
            model: "test-model",
            environment: {
              hostId: environment.hostId,
              id: environment.id,
              path: environment.path,
              status: environment.status,
            },
          },
        );

        expect(runtimeConfig.instructions).not.toMatch(/[\uD800-\uDFFF]/u);
        expect(runtimeConfig.instructions).toContain("x".repeat(32_767));
        expect(runtimeConfig.instructions).not.toContain("beyond the cap");
      });
    });
  });
});
