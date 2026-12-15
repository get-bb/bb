import { updateProject, setEnvironmentColumns } from "@bb/db";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  DiscoveredSkill,
  HostProviderCommand,
  HostDaemonOnlineRpcRequestMessage,
} from "@bb/host-daemon-contract";
import { commandListResponseSchema } from "@bb/server-contract";
import { describe, expect, it, vi } from "vitest";
import { PROVIDER_LISTING_BUDGET_FLOOR_MS } from "../../src/services/providers/native-roots.js";
import { PROVIDER_LIVE_COMMANDS_FRESH_MS } from "../../src/services/providers/provider-live-commands.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import {
  configuredAcpProvider,
  declaredNativeRootScan,
  stubHostArtifact,
} from "../helpers/provider-registry.js";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHost,
  seedHostSession,
  seedPrimaryHost,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";
import type { PluginProviderDeclaration } from "@get-bb/plugin-sdk";

const ANY_RESOLUTION = { contributedEnv: [], timeoutMs: expect.any(Number) };

function root(path: string) {
  return { path, recursive: false, ancestors: false, namePrefix: "" };
}

function resolvingProvider(id: string): {
  declaration: PluginProviderDeclaration;
  pluginId: string;
} {
  return {
    pluginId: `provider-${id}`,
    declaration: {
      id,
      displayName: id,
      maintenance: { health: false, usage: false, installation: false },
      capabilities: {
        supportsServiceTier: false,
        supportsNativeUserQuestion: false,
        fork: "none",
        supportsManualCompaction: false,
        supportsThreadArchive: false,
        supportsThreadRename: false,
        permissionModes: ["full"],
        reasoningLevels: ["medium"],
      },
      composerActions: [],
      experimental_resolvesNativeRoots: true,
    },
  };
}

interface CommandRpcStub {
  commands: HostProviderCommand[];
  liveCommands: { name: string; description: string }[];
  liveRequests: HostDaemonOnlineRpcRequestMessage[];
  requests: HostDaemonOnlineRpcRequestMessage[];
  skillRequests: HostDaemonOnlineRpcRequestMessage[];
}

interface RegisterCommandRpcArgs {
  hostId: string;
  sessionId: string;
  commands: HostProviderCommand[];
  skills?: DiscoveredSkill[];
  liveCommands?: { name: string; description: string }[];
}

function registerCommandRpc(
  harness: Parameters<typeof registerHostRpcResponder>[0],
  args: RegisterCommandRpcArgs,
): CommandRpcStub {
  const stub: CommandRpcStub = {
    commands: args.commands,
    liveCommands: args.liveCommands ?? [],
    liveRequests: [],
    requests: [],
    skillRequests: [],
  };
  registerHostRpcResponder(harness, {
    hostId: args.hostId,
    sessionId: args.sessionId,
    handle: (request) => {
      if (request.command.type === "host.read_workspace_agent_context") {
        stub.skillRequests.push(request);
        return {
          ok: true,
          result: {
            agentInstructions: null,
            projectSkills: [],
            projectSkillsTruncated: false,
            sharedSkills: args.skills ?? [],
            folders: [],
          },
        };
      }
      if (request.command.type === "host.list_commands") {
        stub.requests.push(request);
        return { ok: true, result: { commands: stub.commands } };
      }
      if (request.command.type === "provider.list_commands") {
        stub.liveRequests.push(request);
        return { ok: true, result: { commands: stub.liveCommands } };
      }
      if (request.command.type === "host.list_skills") {
        stub.skillRequests.push(request);
        return {
          ok: true,
          result: {
            workspaceSkills: [],
            sharedSkills: args.skills ?? [],
            providers: [],
          },
        };
      }
      throw new Error(
        `Unexpected RPC command ${request.command.type} in command typeahead test`,
      );
    },
  });
  return stub;
}

function skill(
  name: string,
  origin: "project" | "user",
  overrides: Partial<HostProviderCommand> = {},
): HostProviderCommand {
  return {
    name,
    source: "skill",
    origin,
    description: overrides.description ?? null,
    argumentHint: overrides.argumentHint ?? null,
  };
}

function legacyCommand(
  name: string,
  origin: "project" | "user",
  overrides: Partial<HostProviderCommand> = {},
): HostProviderCommand {
  return {
    name,
    source: "command",
    origin,
    description: overrides.description ?? null,
    argumentHint: overrides.argumentHint ?? null,
  };
}

describe("public project command typeahead route", () => {
  it("prefers the first matching worktree skill over a shared user skill", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-folder-commands",
      });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/work/web",
      });
      const environment = seedEnvironment(harness.deps, {
        projectId: project.id,
        hostId: host.id,
        path: "/work/web",
      });
      setEnvironmentColumns(harness.db, environment.id, {
        additionalPaths: [
          { path: "/tree/api", replaces: "/work/api" },
          { path: "/work/docs", replaces: null },
        ],
      });
      updateProject(harness.db, harness.hub, project.id, {
        folderContextSources: ["DESIGN.md", ".bb/skills"],
      });
      const paths = ["/tree/api", "/work/docs"];
      const skill = (
        index: number,
        folder: string,
        name: string,
        description: string,
      ): DiscoveredSkill => {
        const filePath = `${folder}/.bb/skills/${name}/SKILL.md`;
        const hash = String(index).repeat(64);
        return {
          id: `skill_${hash}`,
          filePath,
          realPath: filePath,
          name,
          description,
          rootKind: "shared-project",
          linked: false,
          contentSha256: hash,
        };
      };
      const stub = registerCommandRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        commands: [],
        skills: [
          {
            ...skill(4, "/home/me", "deploy", "Deploy user"),
            rootKind: "shared-user",
          },
          skill(0, "/tree/api", "bad_name", "Invalid name"),
          skill(1, "/tree/api", "deploy", "Deploy API"),
          skill(2, "/work/docs", "deploy", "Deploy docs"),
          skill(3, "/work/docs", "oversized", "x".repeat(1025)),
        ],
      });
      const result = await harness.app.request(
        `/api/v1/projects/${project.id}/commands?provider=pi&environmentId=${environment.id}`,
      );
      const body = commandListResponseSchema.parse(await readJson(result));
      expect(
        body.commands
          .filter((cmd) => cmd.name === "deploy")
          .map((cmd) => cmd.description),
      ).toEqual(["Deploy API"]);
      expect(body.commands.map((cmd) => cmd.name)).not.toContain("bad_name");
      expect(body.commands.map((cmd) => cmd.name)).not.toContain("oversized");
      expect(stub.skillRequests[0]?.command).toMatchObject({
        folders: [],
        includeAgentInstructions: false,
        additionalSkillRoots: paths.map((folderPath) => ({
          folderPath,
          relativePath: ".bb/skills",
        })),
      });
    });
  });

  it("adds configured shared skills to the provider-neutral catalog", async () => {
    await withTestHarness(
      {
        sharedSkillRoots: {
          user: [".agents/skills"],
          project: [".agents/skills"],
        },
      },
      async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-shared-skills",
        });
        seedPrimaryHost(harness.deps, host.id);
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
          path: "/tmp/shared-skills",
        });
        const stub = registerCommandRpc(harness, {
          hostId: host.id,
          sessionId: session.id,
          commands: [],
          skills: [
            {
              id: `skill_${"a".repeat(64)}`,
              name: "portable-review",
              description: "Review code from one shared source.",
              filePath:
                "/tmp/shared-skills/.agents/skills/portable-review/SKILL.md",
              rootKind: "shared-project",
              realPath:
                "/tmp/shared-skills/.agents/skills/portable-review/SKILL.md",
              contentSha256: "a".repeat(64),
              linked: false,
            },
          ],
        });

        const response = await harness.app.request(
          `/api/v1/projects/${project.id}/commands?provider=pi`,
        );
        const body = commandListResponseSchema.parse(await readJson(response));

        expect(body.commands).toContainEqual({
          name: "portable-review",
          source: "skill",
          origin: "project",
          description: "Review code from one shared source.",
          argumentHint: null,
          submitOnSelect: false,
        });
        expect(stub.skillRequests[0]?.command).toMatchObject({
          includeAgentInstructions: false,
          folders: [],
          type: "host.read_workspace_agent_context",
          rootPath: "/tmp/shared-skills",
          sharedSkillRoots: {
            user: [root(".agents/skills")],
            project: [root(".agents/skills")],
          },
        });
      },
    );
  });

  it("passes a provider's declared native skill roots to the target host", async () => {
    await withTestHarness(
      {
        extraProviders: [
          await configuredAcpProvider({
            id: "amp",
            displayName: "Amp",
            command: "amp-acp",
            nativeSkillRoots: {
              user: [".agents/skills"],
              project: [".agents/skills"],
            },
          }),
        ],
      },
      async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-custom-acp-skills",
        });
        seedPrimaryHost(harness.deps, host.id);
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
          path: "/tmp/custom-acp-skills",
        });
        const stub = registerCommandRpc(harness, {
          hostId: host.id,
          sessionId: session.id,
          commands: [],
        });

        const response = await harness.app.request(
          `/api/v1/projects/${project.id}/commands?provider=acp-amp`,
        );

        expect(response.status).toBe(200);
        expect(stub.requests[0]?.command).toEqual({
          type: "host.list_commands",
          cwd: "/tmp/custom-acp-skills",
          provider: {
            providerId: "acp-amp",
            declaredRoots: {
              skills: {
                user: [root(".agents/skills")],
                project: [root(".agents/skills")],
              },
              commands: { user: [], project: [] },
            },
            resolver: null,
          },
          resolution: ANY_RESOLUTION,
        });
      },
    );
  });

  it("hands a resolving plugin's host entry to the scan in one host call, leaving the scan time after the resolver", async () => {
    const provider = resolvingProvider("resolving");
    await withTestHarness({ extraProviders: [provider] }, async (harness) => {
      const artifact = stubHostArtifact(provider.pluginId);
      harness.deps.pluginHostArtifacts.set(provider.pluginId, artifact);
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-commands-resolving",
      });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/resolving-project",
      });
      const stub = registerCommandRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        commands: [skill("vendor:review", "user")],
      });
      const hubRpc = vi.spyOn(harness.hub, "requestHostOnlineRpc");

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/commands?provider=resolving`,
      );

      expect(response.status).toBe(200);
      const body = commandListResponseSchema.parse(await readJson(response));
      expect(body.commands.map((command) => command.name)).toEqual([
        "vendor:review",
        "clear",
      ]);
      expect(stub.requests.map((request) => request.command)).toEqual([
        {
          type: "host.list_commands",
          cwd: "/tmp/resolving-project",
          provider: {
            providerId: "resolving",
            declaredRoots: {
              skills: { user: [], project: [] },
              commands: { user: [], project: [] },
            },
            resolver: {
              pluginId: provider.pluginId,
              generation: artifact.generation,
              artifact: {
                digest: artifact.digest,
                byteLength: artifact.byteLength,
              },
            },
          },
          resolution: ANY_RESOLUTION,
        },
      ]);
      const scan = hubRpc.mock.calls
        .map(([args]) => args)
        .find((args) => args.message.command.type === "host.list_commands");
      const command = scan?.message.command;
      if (command?.type !== "host.list_commands") {
        throw new Error("expected the scan");
      }
      expect(command.resolution.timeoutMs).toBeLessThan(
        (scan?.timeoutMs ?? 0) - PROVIDER_LISTING_BUDGET_FLOOR_MS,
      );
      expect(
        hubRpc.mock.calls.filter(
          ([args]) => args.message.command.type === "plugin.host.call",
        ),
      ).toEqual([]);
    });
  });

  it("skips the daemon roundtrip for a provider with no native roots and no resolver", async () => {
    await withTestHarness(
      {
        extraProviders: [
          await configuredAcpProvider({
            id: "rootless",
            displayName: "Rootless",
            command: "rootless-acp",
          }),
        ],
      },
      async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-commands-rootless",
        });
        seedPrimaryHost(harness.deps, host.id);
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
          path: "/tmp/rootless-project",
        });
        const stub = registerCommandRpc(harness, {
          hostId: host.id,
          sessionId: session.id,
          commands: [skill("never-asked", "user")],
        });

        const response = await harness.app.request(
          `/api/v1/projects/${project.id}/commands?provider=acp-rootless`,
        );

        expect(response.status).toBe(200);
        const body = commandListResponseSchema.parse(await readJson(response));
        expect(body.commands.map((command) => command.name)).not.toContain(
          "never-asked",
        );
        expect(stub.requests).toEqual([]);
      },
    );
  });

  it("uses the server skill catalog when discovery targets another machine", async () => {
    await withTestHarness(async (harness) => {
      const primaryHost = seedHost(harness.deps, {
        id: "host-commands-primary",
      });
      seedPrimaryHost(harness.deps, primaryHost.id);
      const { host: remoteHost, session } = seedHostSession(harness.deps, {
        id: "host-commands-remote",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: primaryHost.id,
        path: "/tmp/remote-commands-project",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: remoteHost.id,
        projectId: project.id,
        path: "/tmp/remote-commands-env",
      });
      const skillRoot = path.join(
        harness.deps.config.dataDir,
        "skills",
        "synced-remote",
      );
      await mkdir(skillRoot, { recursive: true });
      await writeFile(
        path.join(skillRoot, "SKILL.md"),
        "---\nname: synced-remote\ndescription: Synced remote skill\n---\n",
        "utf8",
      );
      const stub = registerCommandRpc(harness, {
        hostId: remoteHost.id,
        sessionId: session.id,
        commands: [],
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/commands?provider=codex&environmentId=${environment.id}`,
      );

      expect(response.status).toBe(200);
      const body = commandListResponseSchema.parse(await readJson(response));
      expect(body.commands).toContainEqual({
        name: "synced-remote",
        source: "skill",
        origin: "user",
        description: "Synced remote skill",
        argumentHint: null,
        submitOnSelect: false,
      });
      expect(stub.requests[0]?.command).toEqual({
        type: "host.list_commands",
        cwd: "/tmp/remote-commands-env",
        provider: declaredNativeRootScan(harness.deps, "codex"),
        resolution: ANY_RESOLUTION,
      });
    });
  });

  it("sorts and de-dupes the command catalog with project winning over user", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-commands-claude",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/claude-commands-project",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/claude-commands-env",
      });
      const stub = registerCommandRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        commands: [
          skill("review", "user", { description: "User review skill" }),
          skill("review", "project", {
            description: "Project review skill",
            argumentHint: "<path>",
          }),
          legacyCommand("review", "project", {
            description: "Legacy review command",
          }),
          skill("refactor", "project"),
          skill("deploy", "user"),
        ],
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/commands?provider=claude-code&environmentId=${environment.id}`,
      );

      expect(response.status).toBe(200);
      const body = commandListResponseSchema.parse(await readJson(response));
      expect(body.commands).toEqual([
        {
          name: "deploy",
          source: "skill",
          origin: "user",
          description: null,
          argumentHint: null,
          submitOnSelect: false,
        },
        {
          name: "refactor",
          source: "skill",
          origin: "project",
          description: null,
          argumentHint: null,
          submitOnSelect: false,
        },
        {
          name: "review",
          source: "skill",
          origin: "project",
          description: "Project review skill",
          argumentHint: "<path>",
          submitOnSelect: false,
        },
        {
          name: "review",
          source: "command",
          origin: "project",
          description: "Legacy review command",
          argumentHint: null,
          submitOnSelect: false,
        },
        {
          name: "clear",
          source: "command",
          origin: "builtin",
          description: "Start fresh context in this thread",
          argumentHint: null,
          submitOnSelect: true,
        },
        {
          name: "compact",
          source: "command",
          origin: "builtin",
          description: "Compact context",
          argumentHint: null,
          submitOnSelect: true,
        },
      ]);

      expect(stub.requests.map((request) => request.command)).toEqual([
        {
          type: "host.list_commands",
          cwd: "/tmp/claude-commands-env",
          provider: declaredNativeRootScan(harness.deps, "claude-code"),
          resolution: ANY_RESOLUTION,
        },
      ]);
    });
  });

  it("keeps inherited bb skill roots out of provider-native discovery", async () => {
    await withTestHarness(
      {
        inheritedSkillsRootPaths: ["/tmp/bb-parent-skills"],
      },
      async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-commands-inherited-skills",
        });
        seedPrimaryHost(harness.deps, host.id);
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
          path: "/tmp/inherited-skills-project",
        });
        const stub = registerCommandRpc(harness, {
          hostId: host.id,
          sessionId: session.id,
          commands: [
            skill("stories", "user", {
              description: "Show Ladle story links",
            }),
          ],
        });

        const response = await harness.app.request(
          `/api/v1/projects/${project.id}/commands?provider=codex&environmentId=`,
        );

        expect(response.status).toBe(200);
        const body = commandListResponseSchema.parse(await readJson(response));
        expect(body.commands.map((command) => command.name)).toEqual([
          "stories",
          "clear",
          "compact",
        ]);
        expect(stub.requests[0]?.command).toEqual({
          type: "host.list_commands",
          cwd: "/tmp/inherited-skills-project",
          provider: declaredNativeRootScan(harness.deps, "codex"),
          resolution: ANY_RESOLUTION,
        });
      },
    );
  });

  it("degrades to the project source (no 409) when the given environment is still provisioning", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-commands-provisioning",
      });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/provisioning-project",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/provisioning-env",
        status: "provisioning",
      });
      const stub = registerCommandRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        commands: [skill("user-only", "user", { description: "Home skill" })],
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/commands?provider=claude-code&environmentId=${environment.id}`,
      );

      expect(response.status).toBe(200);
      const body = commandListResponseSchema.parse(await readJson(response));
      expect(body.commands.map((command) => command.name)).toEqual([
        "user-only",
        "clear",
        "compact",
      ]);
      expect(stub.requests[0]?.command).toEqual({
        type: "host.list_commands",
        cwd: "/tmp/provisioning-project",
        provider: declaredNativeRootScan(harness.deps, "claude-code"),
        resolution: ANY_RESOLUTION,
      });
    });
  });

  it("passes cwd: null when there is neither a given environment nor a project source", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-commands-no-source",
      });
      seedPrimaryHost(harness.deps, host.id);
      const otherHost = seedHost(harness.deps, { id: "host-commands-other" });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: otherHost.id,
        path: "/tmp/other-host-project",
      });
      const stub = registerCommandRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        commands: [skill("user-only", "user")],
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/commands?provider=claude-code&environmentId=`,
      );

      expect(response.status).toBe(200);
      const body = commandListResponseSchema.parse(await readJson(response));
      expect(body.commands.map((command) => command.name)).toEqual([
        "user-only",
        "clear",
        "compact",
      ]);
      expect(stub.requests[0]?.command).toEqual({
        type: "host.list_commands",
        cwd: null,
        provider: declaredNativeRootScan(harness.deps, "claude-code"),
        resolution: ANY_RESOLUTION,
      });
    });
  });

  it("lists user-home skills and live provider commands for the personal project", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-commands-personal",
      });
      seedPrimaryHost(harness.deps, host.id);
      const stub = registerCommandRpc(harness, {
        hostId: host.id,
        sessionId: session.id,
        commands: [skill("home-skill", "user")],
        liveCommands: [
          { name: "loop", description: "Run a prompt repeatedly" },
        ],
      });

      const response = await harness.app.request(
        `/api/v1/projects/${PERSONAL_PROJECT_ID}/commands?provider=claude-code&environmentId=`,
      );

      expect(response.status).toBe(200);
      const body = commandListResponseSchema.parse(await readJson(response));
      expect(body.commands.map((command) => command.name)).toEqual([
        "home-skill",
        "clear",
        "compact",
        "loop",
      ]);
      expect(stub.requests[0]?.command).toEqual({
        type: "host.list_commands",
        cwd: null,
        provider: declaredNativeRootScan(harness.deps, "claude-code"),
        resolution: ANY_RESOLUTION,
      });
    });
  });

  it("serves cached live commands while refreshing them, then pushes the change", async () => {
    let clock = 1_000;
    await withTestHarness(
      { liveCommandsClock: () => clock },
      async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-commands-live-cache",
        });
        seedPrimaryHost(harness.deps, host.id);
        const stub = registerCommandRpc(harness, {
          hostId: host.id,
          sessionId: session.id,
          commands: [],
          liveCommands: [
            { name: "loop", description: "Run a prompt repeatedly" },
          ],
        });
        const listNames = async () => {
          const response = await harness.app.request(
            `/api/v1/projects/${PERSONAL_PROJECT_ID}/commands?provider=claude-code&environmentId=`,
          );
          expect(response.status).toBe(200);
          const body = commandListResponseSchema.parse(
            await readJson(response),
          );
          return body.commands.map((command) => command.name);
        };

        expect(await listNames()).toEqual(["clear", "compact", "loop"]);
        clock += PROVIDER_LIVE_COMMANDS_FRESH_MS - 1;
        stub.commands = [skill("added-skill", "user")];
        expect(await listNames()).toEqual([
          "added-skill",
          "clear",
          "compact",
          "loop",
        ]);
        expect(stub.liveRequests).toHaveLength(1);
        stub.commands = [];

        stub.liveCommands = [
          { name: "loop", description: "Run a prompt repeatedly" },
          { name: "review", description: "Review a pull request" },
        ];
        const pushed = new Promise<void>((resolve) => {
          harness.deps.hub.onChangedMessage((message) => {
            if (
              message.entity === "host" &&
              message.id === host.id &&
              message.changes.includes("provider-commands-changed")
            ) {
              resolve();
            }
          });
        });
        clock += 1;
        expect(await listNames()).toEqual(["clear", "compact", "loop"]);
        await pushed;
        expect(stub.liveRequests).toHaveLength(2);
        expect(await listNames()).toEqual([
          "clear",
          "compact",
          "loop",
          "review",
        ]);
        expect(stub.liveRequests).toHaveLength(2);
      },
    );
  });

  it("returns an error response when the host is offline", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps, { id: "host-commands-offline" });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/commands?provider=claude-code&environmentId=${environment.id}`,
      );

      expect(response.status).toBe(502);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "host_unavailable",
      });
    });
  });
});
