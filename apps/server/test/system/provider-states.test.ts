import type { ProviderHealth } from "@bb/host-daemon-contract";
import { updateHost } from "@bb/db";
import { describe, expect, it, vi } from "vitest";
import { listSystemProviderInfos } from "../../src/services/system/execution-options.js";
import { getProviderInstallations } from "../../src/services/system/provider-installations.js";
import { getProviderStates } from "../../src/services/system/provider-states.js";
import { setPluginAgentContributions } from "../../src/services/plugins/plugin-agent-contributions.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { minimalProviderRegistration } from "../helpers/provider-registry.js";
import {
  seedEnvironment,
  seedHost,
  seedHostSession,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { definePlugin } from "@get-bb/plugin/server";
import {
  ProviderEnvironment,
  ProviderEnvironmentHealth,
  ProviderReadiness,
} from "@get-bb/plugin/providers";
import {
  installServiceEntry,
  installServiceReader,
} from "../helpers/service-reader.js";
import { startTestServer, withTestHarness } from "../helpers/test-app.js";

function readyHealth(providerId: string): ProviderHealth {
  return {
    status: "ready",
    statusMessage: null,
    accountEmail: `${providerId}@example.com`,
    planLabel: null,
    installedVersion: "1.0.0",
    minimumSupportedVersion: null,
    canInstall: false,
    canUpdate: false,
    loginCommand: null,
  };
}

const INSTALLED_ONLY_PROVIDER_IDS = new Set([
  "acp-opencode",
  "acp-omp",
  "acp-hermes-agent",
  "acp-antigravity",
  "acp-fx",
]);

function healthForInstalledOnlyProvider(
  providerId: string,
  installedIds: ReadonlySet<string>,
): ProviderHealth {
  return INSTALLED_ONLY_PROVIDER_IDS.has(providerId) &&
    !installedIds.has(providerId)
    ? { ...readyHealth(providerId), status: "not_installed" }
    : readyHealth(providerId);
}

it("routes readiness to the environment and drops account and internal setup fields", async () => {
  const server = await startTestServer();
  try {
    const { host, session } = seedHostSession(server.deps, {
      id: "provider-ready",
    });
    const hostId = host.id;
    const { project } = seedProjectWithSource(server.deps, { hostId });
    const environment = seedEnvironment(server.deps, {
      hostId,
      projectId: project.id,
    });
    const environmentId = environment.id;
    const providerId = "codex";
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const { client, refused } = await installServiceReader(
      server,
      "readiness",
      ProviderReadiness,
      (c) => c.states(providerId, { hostId }),
    );
    expect(refused).toContain("active plugin");
    expect(client).not.toHaveProperty("limits");
    const responder = registerHostRpcResponder(server, {
      hostId,
      sessionId: session.id,
      handle({ command }) {
        if (command.type !== "provider.health") throw Error(command.type);
        expect(command.cwd).toBe(environment.path);
        return {
          ok: true,
          result: {
            supported: true,
            health: { ...readyHealth(command.providerId), extra: "private" },
          },
        };
      },
    });
    await expect(
      Reflect.apply(client.states, null, [
        providerId,
        { hostId, environmentId },
      ]),
    ).rejects.toThrow();
    expect(responder.requests).toHaveLength(0);
    const { providers } = await client.states(providerId, { environmentId });
    expect(providers).toHaveLength(1);
    expect(providers[0]).toMatchObject({
      providerId,
      status: "ready",
      installedVersion: "1.0.0",
    });
    for (const key of [
      "accountEmail",
      "loginCommand",
      "localLoginCommand",
      "internal_DO_NOT_USE_guidedSignIn",
      "extra",
      "planLabel",
    ])
      expect(providers[0]).not.toHaveProperty(key);
    const legacy = server.pluginService.getApi("readiness")!.sdk.system;
    const original = await legacy.providerStates({ providerId, environmentId });
    expect(original.providers[0]).toMatchObject({
      ...providers[0],
      accountEmail: providerId + "@example.com",
    });
    responder.unregister();
    const paused = seedHost(server.deps, { id: "paused-reader" });
    updateHost(server.db, server.hub, paused.id, {
      phase: "suspended",
      suspendedAt: 123,
    });
    expect(
      (await client.states(providerId, { hostId: paused.id })).providers,
    ).toMatchObject([
      { providerId, status: "unknown", statusMessage: "Machine is paused." },
    ]);
  } finally {
    vi.unstubAllGlobals();
    await server.close();
  }
});

describe("getProviderStates", () => {
  it("uses an installed health answer only while matching environment support is active", async () => {
    try {
      await withTestHarness(async (harness) => {
        const { host, session } = seedHostSession(harness.deps);
        const providerId = "codex";
        let withdraw!: () => void;
        let ready = false;
        const seen = vi.fn();
        await installServiceEntry(
          harness,
          "process-ready",
          definePlugin({
            inject: [ProviderEnvironment, ProviderEnvironmentHealth],
            apply(ctx) {
              withdraw = ctx.on(
                "providers/environment/entries",
                () => [{ name: "SAMPLE", value: "test", reason: "fixture" }],
                { id: providerId },
              );
              ctx.on(
                "providers/environment-health/check",
                (context) => {
                  seen(context);
                  return {
                    label: "Test",
                    statusMessage: "Available via fixture",
                  };
                },
                { id: providerId },
              );
            },
          }),
        );
        registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          handle: ({ command }) => {
            if (command.type !== "provider.health")
              throw Error("unexpected request");
            return {
              ok: true,
              result: {
                supported: true,
                health: {
                  ...readyHealth(command.providerId),
                  status: ready ? "ready" : "expired",
                  statusMessage: "From provider",
                },
              },
            };
          },
        });
        const read = async () =>
          (
            await getProviderStates(harness.deps, {
              hostId: host.id,
              providerId,
            })
          ).providers[0];
        expect(await read()).toMatchObject({
          status: "ready",
          accountEmail: null,
          statusMessage: "Available via fixture",
          planLabel: "Test",
        });
        expect(seen).toHaveBeenCalledExactlyOnceWith({
          id: providerId,
          hostId: host.id,
        });
        ready = true;
        expect(await read()).toMatchObject({
          status: "ready",
          statusMessage: "From provider",
        });
        withdraw();
        ready = false;
        expect(await read()).toMatchObject({
          status: "expired",
          statusMessage: "From provider",
        });
        expect(seen).toHaveBeenCalledOnce();
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("reports paused readiness without probing a suspended host", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps, {
        id: "host-provider-states-suspended",
      });
      updateHost(harness.db, harness.hub, host.id, {
        phase: "suspended",
        suspendedAt: 123,
      });
      const request = vi.spyOn(harness.hub, "requestHostOnlineRpc");

      const result = await getProviderStates(harness.deps, {
        hostId: host.id,
      });

      expect(result.providers.map((provider) => provider.providerId)).toEqual([
        "codex",
        "claude-code",
        "pi",
        "acp-grok",
      ]);
      expect(result.providers).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            status: "unknown",
            statusMessage: "Machine is paused.",
          }),
        ]),
      );
      expect(request).not.toHaveBeenCalled();
    });
  });

  it("reports an unauthenticated provider as ready when contributed env supplies credentials", async () => {
    await withTestHarness(async (harness) => {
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
        resolveProviderEnvHealth: async ({ providerId }) =>
          providerId === "claude-code"
            ? {
                label: "Proxied",
                statusMessage:
                  "Credentials are provided by the Account Pooler hub.",
              }
            : null,
      });
      try {
        const { host, session } = seedHostSession(harness.deps);
        registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          handle: (request) => {
            if (request.command.type === "provider.health") {
              return {
                ok: true,
                result: {
                  supported: true,
                  health:
                    request.command.providerId === "claude-code"
                      ? {
                          ...readyHealth("claude-code"),
                          status: "unauthenticated",
                          loginCommand: "claude /login",
                        }
                      : readyHealth(request.command.providerId),
                },
              };
            }
            throw new Error(`Unexpected command ${request.command.type}`);
          },
        });

        const result = await getProviderStates(harness.deps, {
          hostId: host.id,
        });

        expect(
          result.providers.find(
            (provider) => provider.providerId === "claude-code",
          ),
        ).toMatchObject({
          status: "ready",
          statusMessage: "Credentials are provided by the Account Pooler hub.",
          planLabel: "Proxied",
          accountEmail: null,
          loginCommand: null,
        });
      } finally {
        setPluginAgentContributions(undefined);
      }
    });
  });

  it("probes health and installation with the host's contributed provider env", async () => {
    await withTestHarness(async (harness) => {
      const contexts: unknown[] = [];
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
        resolveProviderEnv: async ({ providerId, context }) => {
          contexts.push(context);
          return {
            entries:
              providerId === "claude-code"
                ? [
                    {
                      name: "BB_CLAUDE_CODE_EXECUTABLE",
                      value: "/opt/plugin/claude",
                      source: { plugin: "claude-bundle" },
                      reason: "plugin ships Claude Code",
                      recordValue: false,
                    },
                  ]
                : [],
          };
        },
      });
      try {
        const { host, session } = seedHostSession(harness.deps);
        const probes: Array<{ type: string; env: string[] }> = [];
        registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          handle: (request) => {
            const { command } = request;
            if (
              command.type !== "provider.health" &&
              command.type !== "provider.installation.status"
            ) {
              throw new Error(`Unexpected command ${command.type}`);
            }
            if (command.providerId === "claude-code") {
              probes.push({
                type: command.type,
                env: command.contributedEnv.map((entry) => entry.name),
              });
            }
            return command.type === "provider.health"
              ? {
                  ok: true,
                  result: {
                    supported: true,
                    health: readyHealth(command.providerId),
                  },
                }
              : {
                  ok: true,
                  result: {
                    executableName: command.providerId,
                    executablePath: null,
                    installed: true,
                    installSource: "external",
                    currentVersion: "1.0.0",
                    latestVersion: null,
                    minimumSupportedVersion: null,
                    npmPackageName: null,
                    npmGlobalPackageVersion: null,
                    installAction: null,
                    needsUpdate: false,
                    versionUnsupported: false,
                  },
                };
          },
        });

        await getProviderStates(harness.deps, { hostId: host.id });
        await getProviderInstallations(harness.deps, {
          hostId: host.id,
          mode: "refresh",
        });

        expect(probes).toEqual([
          { type: "provider.health", env: ["BB_CLAUDE_CODE_EXECUTABLE"] },
          {
            type: "provider.installation.status",
            env: ["BB_CLAUDE_CODE_EXECUTABLE"],
          },
        ]);
        expect(contexts).toContainEqual({
          threadId: null,
          projectId: null,
          hostId: host.id,
        });
      } finally {
        setPluginAgentContributions(undefined);
      }
    });
  });

  it("checks each provider once, in model-picker order, on a cold host", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);
      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: (request) => {
          if (request.command.type === "provider.health") {
            return {
              ok: true,
              result: {
                supported: true,
                health: healthForInstalledOnlyProvider(
                  request.command.providerId,
                  new Set(["acp-opencode"]),
                ),
              },
            };
          }
          throw new Error(`Unexpected command ${request.command.type}`);
        },
      });

      const result = await getProviderStates(harness.deps, {
        hostId: host.id,
      });

      const checked = responder.requests.flatMap((request) =>
        request.command.type === "provider.health"
          ? [request.command.providerId]
          : [],
      );
      expect(checked.slice(0, 3)).toEqual(["codex", "claude-code", "pi"]);
      expect([...checked].sort()).toEqual(
        [
          "acp-antigravity",
          "acp-fx",
          "acp-grok",
          "acp-hermes-agent",
          "acp-omp",
          "acp-opencode",
          "claude-code",
          "codex",
          "pi",
        ].sort(),
      );
      expect(result.providers.map((provider) => provider.providerId)).toEqual([
        "codex",
        "claude-code",
        "pi",
        "acp-opencode",
        "acp-grok",
      ]);
    });
  });

  it.each([{ first: "agent states" }, { first: "provider list" }])(
    "checks Hermes once when $first starts first",
    async ({ first }) => {
      await withTestHarness(async (harness) => {
        const { host, session } = seedHostSession(harness.deps);
        const responder = registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          handle: async (request) => {
            if (request.command.type === "provider.health") {
              // Hermes answers slowest, so whichever caller asks second
              // still finds the first caller's check in flight.
              const delayMs =
                request.command.providerId === "acp-hermes-agent" ? 50 : 5;
              await new Promise((resolve) => setTimeout(resolve, delayMs));
              return {
                ok: true,
                result: {
                  supported: true,
                  health: healthForInstalledOnlyProvider(
                    request.command.providerId,
                    new Set(["acp-hermes-agent"]),
                  ),
                },
              };
            }
            throw new Error(`Unexpected command ${request.command.type}`);
          },
        });

        const loadStates = () =>
          getProviderStates(harness.deps, { hostId: host.id });
        const loadList = () =>
          listSystemProviderInfos(harness.deps, { hostId: host.id });
        const [states, listed] =
          first === "agent states"
            ? await Promise.all([loadStates(), loadList()])
            : await Promise.all([loadList(), loadStates()]).then(
                ([list, state]) => [state, list] as const,
              );

        const hermesChecks = responder.requests.filter(
          (request) =>
            request.command.type === "provider.health" &&
            request.command.providerId === "acp-hermes-agent",
        );
        expect(hermesChecks).toHaveLength(1);
        expect(responder.requests).toHaveLength(9);
        expect(states.providers.map((provider) => provider.providerId)).toEqual(
          listed.map((provider) => provider.id),
        );
        expect(
          states.providers.find(
            (provider) => provider.providerId === "acp-hermes-agent",
          ),
        ).toMatchObject({ status: "ready" });
      });
    },
  );

  it("hides an installed-only agent when the provider list's check it joined fails", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);
      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: async (request) => {
          if (request.command.type !== "provider.health") {
            throw new Error(`Unexpected command ${request.command.type}`);
          }
          await new Promise((resolve) => setTimeout(resolve, 5));
          if (request.command.providerId === "acp-hermes-agent") {
            return {
              ok: false,
              errorCode: "host_unavailable",
              errorMessage: "Host is not connected",
            };
          }
          return {
            ok: true,
            result: {
              supported: true,
              health: healthForInstalledOnlyProvider(
                request.command.providerId,
                new Set(),
              ),
            },
          };
        },
      });

      const [listed, states] = await Promise.all([
        listSystemProviderInfos(harness.deps, { hostId: host.id }),
        getProviderStates(harness.deps, { hostId: host.id }),
      ]);

      expect(listed.map((provider) => provider.id)).not.toContain(
        "acp-hermes-agent",
      );
      expect(
        states.providers.map((provider) => provider.providerId),
      ).not.toContain("acp-hermes-agent");
    });
  });

  it("marks which provider rows run the guided sign-in, on a live and a paused host", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);
      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: (request) => {
          if (request.command.type === "provider.health") {
            return {
              ok: true,
              result: {
                supported: true,
                health: {
                  ...readyHealth(request.command.providerId),
                  status: "unauthenticated",
                },
              },
            };
          }
          throw new Error(`Unexpected command ${request.command.type}`);
        },
      });
      const paused = seedHost(harness.deps, {
        id: "host-provider-states-guided-paused",
      });
      updateHost(harness.db, harness.hub, paused.id, {
        phase: "suspended",
        suspendedAt: 123,
      });

      for (const hostId of [host.id, paused.id]) {
        const result = await getProviderStates(harness.deps, { hostId });
        expect(
          result.providers.every(
            (provider) =>
              typeof provider.internal_DO_NOT_USE_guidedSignIn === "boolean",
          ),
        ).toBe(true);
        expect(
          result.providers
            .filter((provider) => provider.internal_DO_NOT_USE_guidedSignIn)
            .map((provider) => provider.providerId)
            .sort(),
        ).toStrictEqual(["claude-code", "codex"]);
        expect(
          result.providers.find((provider) => provider.providerId === "pi")
            ?.internal_DO_NOT_USE_guidedSignIn,
        ).toBe(false);
      }
    });
  });

  it("does not start a health probe the provider did not declare", async () => {
    await withTestHarness(async (harness) => {
      harness.deps.providerRegistry.register(
        minimalProviderRegistration({
          pluginId: "provider-no-health",
          info: {
            id: "no-health",
            pluginId: "provider-no-health",
            displayName: "No Health",
            logoUrl: null,
            available: true,
            maintenance: { health: false, usage: false, installation: false },
            capabilities: {
              supportsThreadArchive: false,
              supportsThreadRename: false,
              supportsServiceTier: false,
              supportsNativeUserQuestion: false,
              supportsFork: false,
              supportsSessionRewind: false,
              modelCatalogScope: "workspace",
              permissionModes: ["full"],
            },
            composerActions: [],
            completedTurnDisplay: "collapse",
          },
          serverCapabilities: {
            reasoningLevels: ["medium"],
            fork: "none",
            supportsManualCompaction: false,
          },
        }),
      );
      const { host, session } = seedHostSession(harness.deps);
      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: (request) => {
          if (request.command.type === "provider.health") {
            return {
              ok: true,
              result: {
                supported: true,
                health: healthForInstalledOnlyProvider(
                  request.command.providerId,
                  new Set(),
                ),
              },
            };
          }
          throw new Error(`Unexpected command ${request.command.type}`);
        },
      });

      const result = await getProviderStates(harness.deps, {
        hostId: host.id,
      });

      expect(
        result.providers.find(
          (provider) => provider.providerId === "no-health",
        ),
      ).toMatchObject({
        status: "unknown",
        statusMessage: "This provider does not report readiness.",
      });
      expect(
        responder.requests.some(
          (request) =>
            request.command.type === "provider.health" &&
            request.command.providerId === "no-health",
        ),
      ).toBe(false);
    });
  });

  it("resolves a reused environment and its cwd to the environment host", async () => {
    await withTestHarness(async (harness) => {
      const primary = seedHostSession(harness.deps, {
        id: "host-primary",
        name: "Primary",
      });
      const remote = seedHostSession(harness.deps, {
        id: "host-remote",
        name: "Remote",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: remote.host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: remote.host.id,
        projectId: project.id,
      });
      let primaryCalls = 0;
      const healthCwds: Array<string | undefined> = [];

      registerHostRpcResponder(harness, {
        hostId: primary.host.id,
        sessionId: primary.session.id,
        handle: () => {
          primaryCalls += 1;
          throw new Error("Primary host should not be queried");
        },
      });
      registerHostRpcResponder(harness, {
        hostId: remote.host.id,
        sessionId: remote.session.id,
        handle: (request) => {
          if (request.command.type === "provider.health") {
            healthCwds.push(request.command.cwd);
            return {
              ok: true,
              result: {
                supported: true,
                health: healthForInstalledOnlyProvider(
                  request.command.providerId,
                  new Set(),
                ),
              },
            };
          }
          throw new Error(`Unexpected command ${request.command.type}`);
        },
      });

      const result = await getProviderStates(harness.deps, {
        environmentId: environment.id,
      });

      expect(result.providers[0]?.providerId).toBe("codex");
      expect(primaryCalls).toBe(0);
      expect(healthCwds).toEqual(Array(9).fill(environment.path));
    });
  });
});
