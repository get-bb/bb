import {
  installFakeGitWorktreeProvider,
  installFakePersonalWorkspaceProvider,
} from "../helpers/environment-provider.js";
import {
  PERSONAL_PROJECT_ID,
  type ProjectExecutionDefaults,
  type Thread,
  type GitSourceInspection,
} from "@bb/domain";
import { createEnvironment } from "@bb/db";
import { createGitCheckoutInspector } from "../../src/services/environments/provider-availability.js";
import { describe, expect, it } from "vitest";
import {
  resolveCreateThreadEnvironment,
  resolveCreateThreadExecutionDefaults,
  resolveProjectDefaultThreadEnvironment,
} from "../../src/services/threads/thread-default-policy.js";
import { createProviderRegistryService } from "../../src/services/providers/provider-registry.js";
import {
  createTestProviderRegistry,
  registerFirstPartyProviders,
} from "../helpers/provider-registry.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import {
  seedHostSession,
  seedPrimaryHost,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

const registry = await createTestProviderRegistry();

type PolicyTestParentThread = Pick<
  Thread,
  | "archivedAt"
  | "deletedAt"
  | "environmentId"
  | "id"
  | "parentThreadId"
  | "projectId"
>;

function makeDefaults(
  overrides: Partial<ProjectExecutionDefaults> = {},
): ProjectExecutionDefaults {
  return {
    model: "gpt-5",
    permissionMode: "full",
    providerId: "codex",
    reasoningLevel: "medium",
    serviceTier: "default",
    ...overrides,
  };
}

function makeParentThread(
  overrides: Partial<PolicyTestParentThread> = {},
): PolicyTestParentThread {
  return {
    archivedAt: null,
    deletedAt: null,
    environmentId: "env-parent-1",
    id: "thr-parent-1",
    parentThreadId: null,
    projectId: "proj-1",
    ...overrides,
  };
}

describe("resolveCreateThreadExecutionDefaults", () => {
  it("uses the picker's first provider without pinning a model", () => {
    expect(registry.list()[0]?.info.id).toBe("codex");

    expect(
      resolveCreateThreadExecutionDefaults(registry, {
        storedDefaults: null,
        configuredDefault: null,
      }),
    ).toEqual({
      providerId: "codex",
      providerFallbackCandidates: [
        "claude-code",
        "pi",
        "acp-opencode",
        "acp-omp",
        "acp-grok",
        "acp-hermes-agent",
        "acp-antigravity",
        "acp-fx",
      ],
    });
  });

  it("honors the user's default provider and picker order", async () => {
    const preferences = {
      providerOrder: ["pi", "claude-code"],
      defaultProviderId: null as string | null,
    };
    const userRegistry = createProviderRegistryService({
      readUserProviderPreferences: () => preferences,
    });
    await registerFirstPartyProviders(userRegistry);

    expect(userRegistry.list().map((entry) => entry.info.id)).toEqual([
      "pi",
      "claude-code",
      "codex",
      "acp-opencode",
      "acp-omp",
      "acp-grok",
      "acp-hermes-agent",
      "acp-antigravity",
      "acp-fx",
    ]);
    expect(
      resolveCreateThreadExecutionDefaults(userRegistry, {
        storedDefaults: null,
        configuredDefault: null,
      }).providerId,
    ).toBe("pi");

    preferences.defaultProviderId = "codex";
    expect(
      resolveCreateThreadExecutionDefaults(userRegistry, {
        storedDefaults: null,
        configuredDefault: null,
      }).providerId,
    ).toBe("codex");
    preferences.defaultProviderId = "not-installed";
    expect(
      resolveCreateThreadExecutionDefaults(userRegistry, {
        storedDefaults: null,
        configuredDefault: null,
      }).providerId,
    ).toBe("pi");
  });

  it("orders fallback candidates behind the chosen default, preferred provider first", async () => {
    const preferences = {
      providerOrder: ["pi", "claude-code"],
      defaultProviderId: "codex" as string | null,
    };
    const userRegistry = createProviderRegistryService({
      readUserProviderPreferences: () => preferences,
    });
    await registerFirstPartyProviders(userRegistry);

    expect(
      resolveCreateThreadExecutionDefaults(userRegistry, {
        storedDefaults: null,
        configuredDefault: null,
      }).providerFallbackCandidates,
    ).toEqual([
      "pi",
      "claude-code",
      "acp-opencode",
      "acp-omp",
      "acp-grok",
      "acp-hermes-agent",
      "acp-antigravity",
      "acp-fx",
    ]);
  });

  it("has no fallback candidates when a provider was explicitly requested", () => {
    expect(
      resolveCreateThreadExecutionDefaults(registry, {
        requestedProviderId: "codex",
        storedDefaults: null,
        configuredDefault: null,
      }).providerFallbackCandidates,
    ).toEqual([]);
  });

  it("discards stored defaults when the resolved provider changes", () => {
    expect(
      resolveCreateThreadExecutionDefaults(registry, {
        requestedProviderId: "pi",
        configuredDefault: null,
        storedDefaults: makeDefaults({
          providerId: "codex",
          model: "gpt-5.5",
        }),
      }),
    ).toEqual({
      providerId: "pi",
      providerFallbackCandidates: [],
    });
  });

  it("reuses matching stored defaults", () => {
    const storedDefaults = makeDefaults({
      model: "gpt-5.1",
      permissionMode: "accept-edits",
    });

    expect(
      resolveCreateThreadExecutionDefaults(registry, {
        configuredDefault: null,
        storedDefaults,
      }),
    ).toEqual({
      providerId: "codex",
      providerFallbackCandidates: [],
    });
  });

  it("falls back to the product default when the stored provider is no longer registered", () => {
    expect(
      resolveCreateThreadExecutionDefaults(registry, {
        configuredDefault: null,
        storedDefaults: makeDefaults({ providerId: "acp-removed-plugin" }),
      }),
    ).toEqual(
      resolveCreateThreadExecutionDefaults(registry, {
        storedDefaults: null,
        configuredDefault: null,
      }),
    );
  });

  it("skips unavailable providers when choosing the product default", async () => {
    const degradedRegistry = createProviderRegistryService();
    await registerFirstPartyProviders(degradedRegistry, {
      unavailablePluginIds: ["provider-codex"],
    });

    expect(
      resolveCreateThreadExecutionDefaults(degradedRegistry, {
        storedDefaults: null,
        configuredDefault: null,
      }),
    ).toEqual({
      providerId: "claude-code",
      providerFallbackCandidates: [
        "pi",
        "acp-opencode",
        "acp-omp",
        "acp-grok",
        "acp-hermes-agent",
        "acp-antigravity",
        "acp-fx",
      ],
    });
  });

  it("rejects an explicitly selected unavailable provider", async () => {
    const degradedRegistry = createProviderRegistryService();
    await registerFirstPartyProviders(degradedRegistry, {
      unavailablePluginIds: ["provider-codex"],
    });

    expect(() =>
      resolveCreateThreadExecutionDefaults(degradedRegistry, {
        requestedProviderId: "codex",
        storedDefaults: null,
        configuredDefault: null,
      }),
    ).toThrow(/Codex is unavailable because its provider plugin failed/u);
  });
});

describe("resolveCreateThreadEnvironment", () => {
  async function resolveEnvironment(
    args: Omit<
      Parameters<typeof resolveCreateThreadEnvironment>[1],
      "inspectGitCheckout"
    >,
  ) {
    return withTestHarness((harness) => {
      installFakeGitWorktreeProvider();
      return resolveCreateThreadEnvironment(harness.deps, {
        ...args,
        inspectGitCheckout: createGitCheckoutInspector(harness.deps),
      });
    });
  }

  it("defaults implicit child host environments to the worktree provider", async () => {
    await expect(
      resolveEnvironment({
        parentThread: makeParentThread(),
        projectId: "proj-1",
        requestedEnvironment: {
          type: "host",
          hostId: "host-1",
          workspace: { type: "unmanaged", path: null },
        },
      }),
    ).resolves.toEqual({
      type: "provider",
      environmentProviderId: "git-worktree",
      machine: { type: "existing" as const, hostId: "host-1" },
      inputs: { branch: { kind: "default" } },
    });
  });

  it("defaults a child under a parent from another project to the worktree provider", async () => {
    await expect(
      resolveEnvironment({
        parentThread: makeParentThread({ projectId: "proj-2" }),
        projectId: "proj-1",
        requestedEnvironment: {
          type: "host",
          hostId: "host-1",
          workspace: { type: "unmanaged", path: null },
        },
      }),
    ).resolves.toEqual({
      type: "provider",
      environmentProviderId: "git-worktree",
      machine: { type: "existing" as const, hostId: "host-1" },
      inputs: { branch: { kind: "default" } },
    });
  });

  it("keeps explicit same-environment reuse for child threads", async () => {
    await expect(
      resolveEnvironment({
        parentThread: makeParentThread(),
        projectId: "proj-1",
        requestedEnvironment: {
          type: "reuse",
          environmentId: "env-1",
        },
      }),
    ).resolves.toEqual({
      type: "reuse",
      environmentId: "env-1",
    });
  });

  it.each(["project-default", "host"] as const)(
    "reuses a non-git parent's stored workspace for implicit %s children",
    async (type) => {
      await withTestHarness(async (harness) => {
        installFakeGitWorktreeProvider();
        const { host } = seedHostSession(harness.deps, {
          id: "host-plain-parent",
        });
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
          path: "/tmp/Документы",
        });
        const environment = createEnvironment(harness.db, harness.hub, {
          projectId: project.id,
          hostId: host.id,
          path: "/tmp/Документы",
          isGitRepo: false,
          providerOwnsPath: false,
          status: "ready",
        });
        await expect(
          resolveCreateThreadEnvironment(harness.deps, {
            inspectGitCheckout: createGitCheckoutInspector(harness.deps),
            parentThread: makeParentThread({
              projectId: project.id,
              environmentId: environment.id,
            }),
            projectId: project.id,
            requestedEnvironment:
              type === "project-default"
                ? { type }
                : {
                    type,
                    hostId: host.id,
                    workspace: { type: "unmanaged", path: null },
                  },
          }),
        ).resolves.toEqual({ type: "reuse", environmentId: environment.id });
      });
    },
  );

  it("uses a fresh worktree on the parent's machine for a project child", async () => {
    await withTestHarness(async (harness) => {
      installFakeGitWorktreeProvider();
      const { host } = seedHostSession(harness.deps, {
        id: "host-project-child",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/project-child-source",
      });
      const parentEnvironment = createEnvironment(harness.db, harness.hub, {
        projectId: project.id,
        hostId: host.id,
        path: "/tmp/project-child-parent",
        providerOwnsPath: true,
        status: "ready",
        environmentProvider: null,
      });
      await expect(
        resolveCreateThreadEnvironment(harness.deps, {
          inspectGitCheckout: createGitCheckoutInspector(harness.deps),
          parentThread: makeParentThread({
            projectId: project.id,
            environmentId: parentEnvironment.id,
          }),
          projectId: project.id,
          requestedEnvironment: { type: "project-default" },
        }),
      ).resolves.toEqual({
        type: "provider",
        environmentProviderId: "git-worktree",
        machine: { type: "existing", hostId: host.id },
        inputs: { branch: { kind: "default" } },
      });
    });
  });

  it("gives a project child of a scheduled parent the project's default environment", async () => {
    await withTestHarness(async (harness) => {
      installFakeGitWorktreeProvider();
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-scheduled-parent",
      });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/scheduled-parent-source",
      });
      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: () => ({
          ok: true,
          result: {
            checkout: {
              kind: "branch" as const,
              branchName: "main",
              headSha: "abc123",
            },
          },
        }),
      });

      await expect(
        resolveCreateThreadEnvironment(harness.deps, {
          inspectGitCheckout: createGitCheckoutInspector(harness.deps),
          parentThread: makeParentThread({
            projectId: project.id,
            environmentId: null,
          }),
          projectId: project.id,
          requestedEnvironment: { type: "project-default" },
        }),
      ).resolves.toEqual({
        type: "provider",
        environmentProviderId: "git-worktree",
        machine: { type: "existing", hostId: host.id },
        inputs: { branch: { kind: "default" } },
      });
    });
  });

  it.each([
    {
      name: "no environment at all",
      requestedEnvironment: { type: "project-default" as const },
      expected: {
        type: "provider",
        environmentProviderId: "personal-workspace",
        machine: { type: "existing", hostId: "host-scheduled-personal" },
        inputs: null,
      },
    },
    {
      name: "the personal workspace sugar",
      requestedEnvironment: {
        type: "host" as const,
        workspace: { type: "personal" as const },
      },
      expected: { type: "host", workspace: { type: "personal" } },
    },
  ])(
    "gives a personal child of a scheduled parent a fresh workspace from $name",
    async ({ requestedEnvironment, expected }) => {
      await withTestHarness(async (harness) => {
        installFakePersonalWorkspaceProvider();
        const { host } = seedHostSession(harness.deps, {
          id: "host-scheduled-personal",
        });
        seedPrimaryHost(harness.deps, host.id);

        await expect(
          resolveCreateThreadEnvironment(harness.deps, {
            inspectGitCheckout: createGitCheckoutInspector(harness.deps),
            parentThread: makeParentThread({
              environmentId: null,
              projectId: PERSONAL_PROJECT_ID,
            }),
            projectId: PERSONAL_PROJECT_ID,
            requestedEnvironment,
          }),
        ).resolves.toEqual(expected);
      });
    },
  );

  it("does not reuse a personal parent environment from another project", async () => {
    const requestedEnvironment = {
      type: "host",
      workspace: { type: "personal" },
    } as const;
    await expect(
      resolveEnvironment({
        parentThread: makeParentThread({
          environmentId: "env-other-project-parent",
          projectId: "proj-other",
        }),
        projectId: PERSONAL_PROJECT_ID,
        requestedEnvironment,
      }),
    ).resolves.toEqual(requestedEnvironment);
  });

  it.each([
    {
      name: "the personal workspace sugar",
      reuseParent: true,
      requestedEnvironment: {
        type: "host" as const,
        workspace: { type: "personal" as const },
      },
    },
    {
      name: "a selection of the personal provider",
      reuseParent: true,
      requestedEnvironment: {
        type: "provider" as const,
        environmentProviderId: "personal-workspace",
        machine: { type: "existing" as const, hostId: "host-1" },
        inputs: null,
      },
    },
    {
      name: "no environment at all",
      reuseParent: true,
      requestedEnvironment: { type: "project-default" as const },
    },
    {
      name: "the personal workspace on the parent's machine",
      reuseParent: true,
      requestedEnvironment: {
        type: "host" as const,
        hostId: "host-1",
        workspace: { type: "personal" as const },
      },
    },
    {
      name: "the personal provider without a machine",
      reuseParent: true,
      requestedEnvironment: {
        type: "provider" as const,
        environmentProviderId: "personal-workspace",
        inputs: null,
      },
    },
    {
      name: "the personal workspace on another machine",
      reuseParent: false,
      requestedEnvironment: {
        type: "host" as const,
        hostId: "host-2",
        workspace: { type: "personal" as const },
      },
    },
    {
      name: "the personal provider on another machine",
      reuseParent: false,
      requestedEnvironment: {
        type: "provider" as const,
        environmentProviderId: "personal-workspace",
        machine: { type: "existing" as const, hostId: "host-2" },
        inputs: null,
      },
    },
    {
      name: "the personal provider on a new machine",
      reuseParent: false,
      requestedEnvironment: {
        type: "provider" as const,
        environmentProviderId: "personal-workspace",
        machine: {
          type: "new" as const,
          machineProviderId: "test-machine-provider",
          inputs: null,
        },
        inputs: null,
      },
    },
  ])(
    "respects placement for personal child threads from $name",
    async ({ requestedEnvironment, reuseParent }) => {
      await withTestHarness(async (harness) => {
        installFakeGitWorktreeProvider();
        const { host } = seedHostSession(harness.deps, { id: "host-1" });
        const parentEnvironment = createEnvironment(harness.db, harness.hub, {
          projectId: PERSONAL_PROJECT_ID,
          hostId: host.id,
          path: "/tmp/personal-child-parent",
          providerOwnsPath: true,
          status: "ready",
          environmentProvider: null,
        });
        await expect(
          resolveCreateThreadEnvironment(harness.deps, {
            inspectGitCheckout: createGitCheckoutInspector(harness.deps),
            parentThread: makeParentThread({
              environmentId: parentEnvironment.id,
              projectId: PERSONAL_PROJECT_ID,
            }),
            projectId: PERSONAL_PROJECT_ID,
            requestedEnvironment,
          }),
        ).resolves.toEqual(
          reuseParent
            ? { type: "reuse", environmentId: parentEnvironment.id }
            : requestedEnvironment,
        );
      });
    },
  );

  it.each([
    {
      args: {
        parentThread: null,
        projectId: "proj-1",
        requestedEnvironment: {
          type: "host" as const,
          hostId: "host-1",
          workspace: { type: "unmanaged" as const, path: null },
        },
      },
      name: "requests without a parent thread",
    },
    {
      args: {
        parentThread: makeParentThread({
          deletedAt: 1,
        }),
        projectId: "proj-1",
        requestedEnvironment: {
          type: "host" as const,
          hostId: "host-1",
          workspace: { type: "unmanaged" as const, path: null },
        },
      },
      name: "deleted parents",
    },
    {
      args: {
        parentThread: makeParentThread(),
        projectId: "proj-1",
        requestedEnvironment: {
          type: "host" as const,
          hostId: "host-1",
          workspace: { type: "unmanaged" as const, path: "/tmp/existing" },
        },
      },
      name: "explicit unmanaged paths",
    },
  ])("passes through $name", async ({ args }) => {
    await expect(resolveEnvironment(args)).resolves.toEqual(
      args.requestedEnvironment,
    );
  });

  it("gives a sub-thread of a project with no commits a worktree of the source", async () => {
    await withTestHarness(async (harness) => {
      installFakeGitWorktreeProvider();
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-default-order",
      });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/default-order-source",
      });
      const parentEnvironment = createEnvironment(harness.db, harness.hub, {
        projectId: project.id,
        hostId: host.id,
        path: "/tmp/parent-environment",
        providerOwnsPath: true,
        status: "ready",
        environmentProvider: null,
      });
      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: () => ({
          ok: true,
          result: {
            checkout: { kind: "unborn" as const, branchName: "main" },
            defaultBranch: null,
            defaultBranchRelation: null,
            isWorktree: false,
            hasUncommittedChanges: false,
            operation: { kind: "none" as const },
            originDefaultBranch: null,
            defaultWorktreeBaseBranch: null,
          } satisfies GitSourceInspection,
        }),
      });

      await expect(
        resolveCreateThreadEnvironment(harness.deps, {
          inspectGitCheckout: createGitCheckoutInspector(harness.deps),
          parentThread: makeParentThread({
            projectId: project.id,
            environmentId: parentEnvironment.id,
          }),
          projectId: project.id,
          requestedEnvironment: { type: "project-default" },
        }),
      ).resolves.toEqual({
        type: "provider",
        environmentProviderId: "git-worktree",
        machine: { type: "existing", hostId: host.id },
        inputs: { branch: { kind: "default" } },
      });
    });
  });
});

describe("resolveProjectDefaultThreadEnvironment", () => {
  it("uses a worktree for a Git project", async () => {
    await withTestHarness(async (harness) => {
      installFakeGitWorktreeProvider();
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-git-default",
      });
      seedPrimaryHost(harness.deps, host.id);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/git-default-source",
      });
      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: (request) => {
          expect(request.command.type).toBe("host.inspect_git_checkout");
          return {
            ok: true,
            result: {
              checkout: {
                kind: "branch" as const,
                branchName: "feature",
                headSha: "abc123",
              },
            },
          };
        },
      });

      await expect(
        resolveProjectDefaultThreadEnvironment(harness.deps, {
          inspectGitCheckout: createGitCheckoutInspector(harness.deps),
          projectId: project.id,
        }),
      ).resolves.toEqual({
        type: "provider",
        environmentProviderId: "git-worktree",
        machine: { type: "existing", hostId: host.id },
        inputs: { branch: { kind: "default" } },
      });
      expect(responder.requests).toHaveLength(1);
    });
  });

  it("uses the personal workspace with no project", async () => {
    await withTestHarness(async (harness) => {
      installFakePersonalWorkspaceProvider();
      const { host } = seedHostSession(harness.deps, {
        id: "host-personal-default",
      });
      seedPrimaryHost(harness.deps, host.id);

      await expect(
        resolveProjectDefaultThreadEnvironment(harness.deps, {
          inspectGitCheckout: createGitCheckoutInspector(harness.deps),
          projectId: PERSONAL_PROJECT_ID,
        }),
      ).resolves.toEqual({
        type: "provider",
        environmentProviderId: "personal-workspace",
        machine: { type: "existing", hostId: host.id },
        inputs: null,
      });
    });
  });
});
