import type { PluginProviderDeclaration } from "@get-bb/plugin-sdk";
import type {
  HostDaemonContributedEnvEntry,
  HostDaemonOnlineRpcRequestMessage,
} from "@bb/host-daemon-contract";
import { afterEach, describe, expect, it } from "vitest";
import { replaceMachineEnvironment } from "../../src/services/machines/environment-settings.js";
import { setPluginAgentContributions } from "../../src/services/plugins/plugin-agent-contributions.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { stubHostArtifact } from "../helpers/provider-registry.js";
import {
  seedHostSession,
  seedPrimaryHost,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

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

interface ProfileContext {
  projectId: string | null;
  threadId: string | null;
}

function contributeProfiles(
  profile: (providerId: string, context: ProfileContext) => string | null,
): void {
  setPluginAgentContributions({
    listSkillRootContributions: () => [],
    listAgentTools: () => [],
    listInstructionContributions: () => [],
    findAgentTool: () => undefined,
    invokeAgentTool: async () => ({ success: true, contentItems: [] }),
    resolveMention: async () => ({ ok: false, error: "unused" }),
    resolveProviderEnv: async ({ providerId, context }) => ({
      entries: [profile(providerId, context)]
        .filter((value) => value !== null)
        .map((value) => ({
          name: "PROFILE_DIR",
          value,
          source: { plugin: "profiles" },
          reason: "Profile",
          recordValue: false,
        })),
    }),
  });
}

type SentEnv = Record<string, HostDaemonContributedEnvEntry["value"]>;

function toEnv(
  entries: readonly HostDaemonContributedEnvEntry[] | undefined,
): SentEnv {
  return Object.fromEntries(
    (entries ?? []).map((entry) => [entry.name, entry.value]),
  );
}

function listingEnvByProvider(
  requests: readonly HostDaemonOnlineRpcRequestMessage[],
): Record<string, SentEnv> {
  return Object.fromEntries(
    requests.flatMap(({ command }) => {
      if (
        command.type !== "host.list_commands" &&
        command.type !== "host.list_skills"
      ) {
        return [];
      }
      const scans =
        command.type === "host.list_commands"
          ? [command.provider]
          : command.providers;
      return scans
        .filter((scan) => scan.providerId.startsWith("profile-"))
        .map((scan) => [
          scan.providerId,
          toEnv(command.resolution.contributedEnv),
        ]);
    }),
  );
}

function setup(harness: TestAppHarness) {
  for (const id of ["profile-a", "profile-b"]) {
    harness.deps.pluginHostArtifacts.set(
      `provider-${id}`,
      stubHostArtifact(`provider-${id}`),
    );
  }
  const { host, session } = seedHostSession(harness.deps, {
    id: "host-listing-env",
  });
  seedPrimaryHost(harness.deps, host.id);
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: "/tmp/listing-env",
  });
  const { requests } = registerHostRpcResponder(harness, {
    hostId: host.id,
    sessionId: session.id,
    handle: ({ command }) => {
      switch (command.type) {
        case "host.list_commands":
        case "provider.list_commands":
          return { ok: true, result: { commands: [] } };
        case "host.list_skills":
          return {
            ok: true,
            result: {
              workspaceSkills: [],
              sharedSkills: [],
              providers: command.providers.map(({ providerId }) => ({
                providerId,
                skills: [],
              })),
            },
          };
        case "host.read_workspace_agent_context":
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
        default:
          throw new Error(`Unexpected RPC ${command.type}`);
      }
    },
  });
  const sent = (type: HostDaemonOnlineRpcRequestMessage["command"]["type"]) =>
    requests.filter((request) => request.command.type === type);
  return { host, project, sent };
}

async function setProjectEnv(
  harness: TestAppHarness,
  projectId: string | null,
  value: string,
): Promise<void> {
  await replaceMachineEnvironment(
    harness.db,
    harness.config.dataDir,
    { variables: [{ name: "PROFILE_DIR", value, note: null }] },
    ...(projectId === null ? [] : [projectId]),
  );
}

async function requestOk(harness: TestAppHarness, path: string): Promise<void> {
  const response = await harness.app.request(path);
  expect(response.status, await response.clone().text()).toBe(200);
}

const PROVIDERS = [
  resolvingProvider("profile-a"),
  resolvingProvider("profile-b"),
];

afterEach(() => setPluginAgentContributions(undefined));

describe("the environment skills and commands are listed with", () => {
  it("is the project's, for native commands, live commands and skills", async () => {
    await withTestHarness({ extraProviders: PROVIDERS }, async (harness) => {
      const { project, sent } = setup(harness);
      await setProjectEnv(harness, null, "/profiles/everywhere");
      await setProjectEnv(harness, project.id, "/profiles/project");

      await requestOk(
        harness,
        `/api/v1/projects/${project.id}/commands?provider=profile-a`,
      );
      await requestOk(
        harness,
        `/api/v1/projects/${project.id}/skills?environmentId=`,
      );

      expect(listingEnvByProvider(sent("host.list_commands"))).toEqual({
        "profile-a": { PROFILE_DIR: "/profiles/project" },
      });
      expect(listingEnvByProvider(sent("host.list_skills"))).toEqual({
        "profile-a": { PROFILE_DIR: "/profiles/project" },
        "profile-b": { PROFILE_DIR: "/profiles/project" },
      });
      expect(sent("host.list_skills")).toHaveLength(1);
      expect(
        sent("provider.list_commands").map(({ command }) =>
          command.type === "provider.list_commands"
            ? toEnv(command.contributedEnv)
            : null,
        ),
      ).toEqual([{ PROFILE_DIR: "/profiles/project" }]);
    });
  });

  it("puts what a plugin contributes to one provider over the project's, and keeps it from the other providers in the same listing", async () => {
    await withTestHarness({ extraProviders: PROVIDERS }, async (harness) => {
      const { project, sent } = setup(harness);
      await setProjectEnv(harness, project.id, "/profiles/project");
      contributeProfiles((providerId, { projectId }) =>
        providerId === "profile-a" ? `/profiles/plugin/${projectId}` : null,
      );

      await requestOk(
        harness,
        `/api/v1/projects/${project.id}/skills?environmentId=`,
      );

      expect(listingEnvByProvider(sent("host.list_skills"))).toEqual({
        "profile-a": { PROFILE_DIR: `/profiles/plugin/${project.id}` },
        "profile-b": { PROFILE_DIR: "/profiles/project" },
      });
    });
  });

  it("is the thread's when the commands are for a thread", async () => {
    await withTestHarness({ extraProviders: PROVIDERS }, async (harness) => {
      const { project, sent } = setup(harness);
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        providerId: "profile-a",
      });
      contributeProfiles(
        (_providerId, { threadId }) => `/profiles/${threadId ?? "new-thread"}`,
      );
      const path = `/api/v1/projects/${project.id}/commands?provider=profile-a`;

      await requestOk(harness, path);
      await requestOk(harness, `${path}&threadId=${thread.id}`);

      const expected = [
        { PROFILE_DIR: "/profiles/new-thread" },
        { PROFILE_DIR: `/profiles/${thread.id}` },
      ];
      expect(
        sent("host.list_commands").map(
          (request) => listingEnvByProvider([request])["profile-a"],
        ),
      ).toEqual(expected);
      expect(
        sent("provider.list_commands").map(({ command }) =>
          command.type === "provider.list_commands"
            ? toEnv(command.contributedEnv)
            : null,
        ),
      ).toEqual(expected);
    });
  });

  it("refuses another project's thread", async () => {
    await withTestHarness({ extraProviders: PROVIDERS }, async (harness) => {
      const { host, project } = setup(harness);
      const { project: other } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/listing-env-other",
      });
      const thread = seedThread(harness.deps, { projectId: other.id });

      const response = await harness.app.request(
        `/api/v1/projects/${project.id}/commands?provider=profile-a&threadId=${thread.id}`,
      );

      expect(response.status).toBe(404);
    });
  });
});
