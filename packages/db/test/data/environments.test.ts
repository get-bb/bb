import { eq } from "drizzle-orm";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { noopNotifier } from "../../src/notifier.js";
import type { DbNotifier } from "../../src/notifier.js";
import {
  recordProvisionedEnvironmentWorkspace,
} from "../../src/data/environment-lifecycle.js";
import {
  bindEnvironmentPath,
  claimEnvironmentPath,
  createEnvironment,
  findForeignManagedEnvironmentAtHostPath,
  findOtherLiveThreadAtEnvironmentPath,
  findProjectEnvironmentByHostPath,
  findProviderEnvironmentContainingPath,
  listRetiredLoadedEnvironmentIdsOnHost,
  markHostEnvironmentsDestroyed,
  recordEnvironmentCurrentBranch,
  reserveEnvironment,
  updateEnvironmentMetadata,
} from "../../src/data/environments.js";
import { archiveThread, createThread } from "../../src/data/threads.js";
import { getOwnerUserId } from "../../src/data/users.js";
import { environments } from "../../src/schema.js";
import { createProject } from "../../src/data/projects.js";
import { updateHost, upsertHost } from "../../src/data/hosts.js";
import { createMigratedConnection } from "../../src/testing.js";

function setup() {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, {
    name: "test-host",
  });
  const { project } = createProject(db, noopNotifier, {
    name: "test-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/test" },
  });
  return { db, host, project };
}

function createNotifierSpy(): DbNotifier {
  return {
    notifyThread: vi.fn(),
    notifyProject: vi.fn(),
    notifyEnvironment: vi.fn(),
    notifyHost: vi.fn(),
    notifySystem: vi.fn(),
  };
}

describe("environments", () => {
  it("notifies a host's environments only when its removal state changes", () => {
    const { db, host, project } = setup();
    const environment = createEnvironment(db, noopNotifier, {
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/removal-notify",
      providerOwnsPath: false,
      status: "ready",
    });
    const notifier = createNotifierSpy();

    updateHost(db, notifier, host.id, { name: "Renamed" });
    expect(notifier.notifyEnvironment).not.toHaveBeenCalled();

    updateHost(db, notifier, host.id, { phase: "removing" });
    updateHost(db, notifier, host.id, { teardownStatus: "running" });
    updateHost(db, notifier, host.id, { teardownStatus: "failed" });
    updateHost(db, notifier, host.id, { destroyedAt: 1 });

    expect(vi.mocked(notifier.notifyEnvironment).mock.calls).toEqual([
      [environment.id, ["status-changed"]],
      [environment.id, ["status-changed"]],
      [environment.id, ["status-changed"]],
    ]);
  });

  it("marks every environment on a removed host as destroyed history", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.setSystemTime(25_000);
    const { db, host, project } = setup();
    const first = createEnvironment(db, noopNotifier, {
      providerOwnsPath: true,
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/removed-host-first",
      status: "ready",
    });
    const second = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/removed-host-second",
      status: "error",
    });
    db.update(environments)
      .set({
        resource: { provider: "state" },
        retireAt: 30_000,
        teardownMessage: "previous failure",
        teardownStatus: "failed",
      })
      .where(eq(environments.id, second.id))
      .run();
    const notifier = createNotifierSpy();

    const updated = markHostEnvironmentsDestroyed(db, notifier, host.id);

    expect(updated.map((environment) => environment.id)).toEqual([
      first.id,
      second.id,
    ]);
    for (const environment of updated) {
      expect(environment).toMatchObject({
        path: null,
        resource: null,
        retireAt: null,
        status: "destroyed",
        teardownMessage: null,
        teardownStatus: "removed",
        updatedAt: 25_000,
      });
      expect(notifier.notifyEnvironment).toHaveBeenCalledWith(environment.id, [
        "metadata-changed",
        "status-changed",
      ]);
    }
  });

  it("keeps a path unique while provider teardown is pending", () => {
    const { db, host, project } = setup();
    const first = createEnvironment(db, noopNotifier, {
      providerOwnsPath: true,
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/teardown-path",
      status: "ready",
    });
    db.update(environments)
      .set({ teardownStatus: "running" })
      .where(eq(environments.id, first.id))
      .run();

    expect(() =>
      createEnvironment(db, noopNotifier, {
        providerOwnsPath: true,
        projectId: project.id,
        hostId: host.id,
        path: "/tmp/teardown-path",
        status: "provisioning",
      }),
    ).toThrow(/unique/iu);
  });

  it("emits metadata-changed when merge base branch changes", () => {
    const { db, host, project } = setup();
    const environment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      status: "ready",
    });
    const notifier = createNotifierSpy();

    const updated = updateEnvironmentMetadata(db, notifier, environment.id, {
      mergeBaseBranch: "release",
    });

    expect(updated?.mergeBaseBranch).toBe("release");
    expect(notifier.notifyEnvironment).toHaveBeenCalledWith(environment.id, [
      "metadata-changed",
    ]);
  });

  it("emits metadata-changed when environment name changes", () => {
    const { db, host, project } = setup();
    const environment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      status: "ready",
    });
    const notifier = createNotifierSpy();

    const updated = updateEnvironmentMetadata(db, notifier, environment.id, {
      name: "Review workspace",
    });

    expect(updated?.name).toBe("Review workspace");
    expect(notifier.notifyEnvironment).toHaveBeenCalledWith(environment.id, [
      "metadata-changed",
    ]);
  });

  it("does not emit metadata-changed when merge base branch is unchanged", () => {
    const { db, host, project } = setup();
    const environment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      mergeBaseBranch: "main",
      status: "ready",
    });
    const notifier = createNotifierSpy();

    const updated = updateEnvironmentMetadata(db, notifier, environment.id, {
      mergeBaseBranch: "main",
    });

    expect(updated?.mergeBaseBranch).toBe("main");
    expect(notifier.notifyEnvironment).not.toHaveBeenCalled();
  });

  it("does not emit metadata-changed when environment name is unchanged", () => {
    const { db, host, project } = setup();
    const environment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      name: "Review workspace",
      status: "ready",
    });
    const notifier = createNotifierSpy();

    const updated = updateEnvironmentMetadata(db, notifier, environment.id, {
      name: "Review workspace",
    });

    expect(updated?.name).toBe("Review workspace");
    expect(notifier.notifyEnvironment).not.toHaveBeenCalled();
  });

  it("records provisioned workspace metadata without touching status", () => {
    const { db, host, project } = setup();
    const environment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      status: "provisioning",
    });
    const notifier = createNotifierSpy();

    const updated = recordProvisionedEnvironmentWorkspace(
      db,
      notifier,
      environment.id,
      {
        path: "/tmp/project",
        isGitRepo: true,
        isWorktree: true,
        branchName: "bb/test",
        defaultBranch: "main",
      },
    );

    expect(updated).toMatchObject({
      path: "/tmp/project",
      status: "provisioning",
      isGitRepo: true,
      isWorktree: true,
      branchName: "bb/test",
      defaultBranch: "main",
    });
    expect(notifier.notifyEnvironment).toHaveBeenCalledWith(environment.id, [
      "metadata-changed",
    ]);
  });

  it("records the current branch observed for an environment", () => {
    const { db, host, project } = setup();
    const environment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      branchName: "bb/old",
      defaultBranch: "main",
      status: "ready",
    });
    const notifier = createNotifierSpy();

    const updated = recordEnvironmentCurrentBranch(
      db,
      notifier,
      environment.id,
      {
        branchName: "feature/current",
      },
    );

    expect(updated).toMatchObject({
      branchName: "feature/current",
      defaultBranch: "main",
      baseBranch: null,
      mergeBaseBranch: null,
    });
    expect(notifier.notifyEnvironment).toHaveBeenCalledWith(environment.id, [
      "metadata-changed",
    ]);
  });

  it("clears the current branch when a detached checkout is observed", () => {
    const { db, host, project } = setup();
    const environment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      branchName: "bb/old",
      defaultBranch: "main",
      status: "ready",
    });
    const notifier = createNotifierSpy();

    const updated = recordEnvironmentCurrentBranch(
      db,
      notifier,
      environment.id,
      {
        branchName: null,
      },
    );

    expect(updated).toMatchObject({
      branchName: null,
      defaultBranch: "main",
    });
    expect(notifier.notifyEnvironment).toHaveBeenCalledWith(environment.id, [
      "metadata-changed",
    ]);
  });

  it("lists loaded environments that no longer belong to the host as live records", () => {
    const { db, host, project } = setup();
    const otherHost = upsertHost(db, noopNotifier, {
      name: "other-host",
    });
    const { project: otherProject } = createProject(db, noopNotifier, {
      name: "other-project",
      source: {
        type: "local_path",
        hostId: otherHost.id,
        path: "/tmp/other",
      },
    });
    const retainedEnvironment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      status: "ready",
    });
    const destroyedEnvironment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      status: "destroyed",
    });
    const otherHostEnvironment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: otherProject.id,
      hostId: otherHost.id,
      status: "ready",
    });

    expect(
      listRetiredLoadedEnvironmentIdsOnHost(db, {
        hostId: host.id,
        environmentIds: [
          retainedEnvironment.id,
          destroyedEnvironment.id,
          otherHostEnvironment.id,
          "env_missing",
        ],
      }),
    ).toEqual([
      destroyedEnvironment.id,
      otherHostEnvironment.id,
      "env_missing",
    ]);
  });
});

describe("environment path claims", () => {
  function seedClaim(
    args: ReturnType<typeof setup>,
    input: {
      environmentProviderId: string;
      path: string;
      providerOwnsPath: boolean;
    },
  ) {
    return createEnvironment(args.db, noopNotifier, {
      projectId: args.project.id,
      hostId: args.host.id,
      path: input.path,
      status: "ready",
      providerOwnsPath: input.providerOwnsPath,
      environmentProvider: {
        environmentProviderId: input.environmentProviderId,
        instanceKey: null,
        selection: {
          machine: { type: "existing", hostId: args.host.id },
          inputs: null,
        },
      },
    });
  }

  it.each(["provisioning", "ready"] as const)(
    "keeps a %s environment's setup state when a preparing environment binds to its path",
    (status) => {
      const fixture = setup();
      const existing = seedClaim(fixture, {
        environmentProviderId: "project-checkout",
        path: "/tmp/shared-checkout",
        providerOwnsPath: false,
      });
      fixture.db
        .update(environments)
        .set({ status, statusMessage: "Running setup", pendingLog: "output" })
        .where(eq(environments.id, existing.id))
        .run();
      const preparing = reserveEnvironment(fixture.db, {
        projectId: fixture.project.id,
        hostId: fixture.host.id,
        ownerThreadId: "thread-adopter",
        providerOwnsPath: false,
        status: "creating",
        statusMessage: "Creating environment",
      });
      expect(
        claimEnvironmentPath(fixture.db, preparing, "/tmp/shared-checkout"),
      ).toBe(true);

      const bound = bindEnvironmentPath(
        fixture.db,
        { ...preparing, claimPath: "/tmp/shared-checkout" },
        "/tmp/shared-checkout",
        existing.id,
      );

      expect(bound).toMatchObject({
        id: existing.id,
        status,
        ownerThreadId: "thread-adopter",
        claimPath: "/tmp/shared-checkout",
        statusMessage:
          status === "provisioning" ? "Running setup" : "Creating environment",
      });
    },
  );

  it.each(["provisioning", "ready"] as const)(
    "leaves a %s environment untouched when a cancelled preparation binds to its path",
    (status) => {
      const fixture = setup();
      const existing = seedClaim(fixture, {
        environmentProviderId: "project-checkout",
        path: "/tmp/shared-checkout",
        providerOwnsPath: false,
      });
      fixture.db
        .update(environments)
        .set({ status, attempt: 3 })
        .where(eq(environments.id, existing.id))
        .run();
      const before = fixture.db
        .select()
        .from(environments)
        .where(eq(environments.id, existing.id))
        .get();
      const preparing = reserveEnvironment(fixture.db, {
        projectId: fixture.project.id,
        hostId: fixture.host.id,
        ownerThreadId: "thread-cancelled",
        providerOwnsPath: false,
        status: "creating",
        statusMessage: "Creating environment",
      });
      expect(
        claimEnvironmentPath(fixture.db, preparing, "/tmp/shared-checkout"),
      ).toBe(true);
      fixture.db
        .update(environments)
        .set({ teardownStatus: "running", retireAt: Date.now() })
        .where(eq(environments.id, preparing.id))
        .run();

      const bound = bindEnvironmentPath(
        fixture.db,
        preparing,
        "/tmp/shared-checkout",
        existing.id,
      );

      expect(bound).toMatchObject({
        id: preparing.id,
        ownerThreadId: null,
        status: "destroyed",
        teardownStatus: "removed",
        claimPath: null,
        path: null,
      });
      expect(
        fixture.db
          .select()
          .from(environments)
          .where(eq(environments.id, existing.id))
          .get(),
      ).toEqual(before);
    },
  );

  it("refuses to fold a preparing environment into an environment it did not declare", () => {
    const fixture = setup();
    const existing = seedClaim(fixture, {
      environmentProviderId: "project-checkout",
      path: "/tmp/undeclared",
      providerOwnsPath: false,
    });
    const preparing = reserveEnvironment(fixture.db, {
      projectId: fixture.project.id,
      hostId: fixture.host.id,
      ownerThreadId: "thread-undeclared",
      providerOwnsPath: false,
      status: "creating",
      statusMessage: "Creating environment",
    });
    expect(() =>
      bindEnvironmentPath(fixture.db, preparing, "/tmp/undeclared", null),
    ).toThrow(
      `Folder /tmp/undeclared already belongs to environment ${existing.id}`,
    );
  });

  it("claims a path only for a provider that owns the directory", () => {
    const fixture = setup();
    seedClaim(fixture, {
      environmentProviderId: "project-checkout",
      path: "/tmp/attached",
      providerOwnsPath: false,
    });
    const owned = seedClaim(fixture, {
      environmentProviderId: "git-worktree",
      path: "/tmp/owned",
      providerOwnsPath: true,
    });

    expect(
      findProviderEnvironmentContainingPath(fixture.db, "/tmp/attached"),
    ).toBeNull();
    expect(
      findProviderEnvironmentContainingPath(fixture.db, "/tmp/attached/pkg"),
    ).toBeNull();
    expect(
      findProviderEnvironmentContainingPath(fixture.db, "/tmp/owned/pkg")?.id,
    ).toBe(owned.id);
  });

  it.each([
    ["/tmp/repo", "/tmp/repo"],
    ["C:\\src\\Repo", "c:\\SRC\\repo"],
  ])("only counts other live threads at %s", (storedPath, path) => {
    const fixture = setup();
    const { db, host, project } = fixture;
    onTestFinished(() => {
      db.$client.close();
    });
    const attach = (environmentId: string) =>
      createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        environmentId,
        providerId: "codex",
        status: "idle",
      });
    const checkout = (folder: string) =>
      seedClaim(fixture, {
        environmentProviderId: "project-checkout",
        path: folder,
        providerOwnsPath: false,
      });

    attach(checkout(storedPath + "-other").id);
    const target = checkout(storedPath);
    const self = attach(target.id);
    const args = { hostId: host.id, path, threadId: self.id };
    expect(findOtherLiveThreadAtEnvironmentPath(db, args)).toBeNull();
    const blocker = attach(target.id);
    expect(findOtherLiveThreadAtEnvironmentPath(db, args)).toBe(blocker.id);
    archiveThread(db, noopNotifier, blocker.id);
    expect(findOtherLiveThreadAtEnvironmentPath(db, args)).toBeNull();
  });

  it("matches a Windows path without regard to case", () => {
    const fixture = setup();
    const owned = seedClaim(fixture, {
      environmentProviderId: "git-worktree",
      path: "C:\\src\\Owned",
      providerOwnsPath: true,
    });

    expect(
      findProviderEnvironmentContainingPath(fixture.db, "C:\\src\\owned")?.id,
    ).toBe(owned.id);
    expect(
      findProviderEnvironmentContainingPath(
        fixture.db,
        "C:\\SRC\\owned\\packages\\app",
      )?.id,
    ).toBe(owned.id);
    expect(
      findProviderEnvironmentContainingPath(fixture.db, "C:\\src\\owned-other"),
    ).toBeNull();
    expect(
      findProjectEnvironmentByHostPath(
        fixture.db,
        fixture.project.id,
        fixture.host.id,
        "C:\\SRC\\OWNED",
      )?.id,
    ).toBe(owned.id);
  });

  it("keeps POSIX path lookups case-sensitive", () => {
    const fixture = setup();
    seedClaim(fixture, {
      environmentProviderId: "git-worktree",
      path: "/tmp/Owned",
      providerOwnsPath: true,
    });

    expect(
      findProjectEnvironmentByHostPath(
        fixture.db,
        fixture.project.id,
        fixture.host.id,
        "/tmp/owned",
      ),
    ).toBeNull();
    expect(
      findProviderEnvironmentContainingPath(fixture.db, "/tmp/owned/pkg"),
    ).toBeNull();
  });

  it("matches a Windows path with non-ASCII letters without regard to case", () => {
    const fixture = setup();
    const owned = seedClaim(fixture, {
      environmentProviderId: "git-worktree",
      path: "C:\\src\\Équipe",
      providerOwnsPath: true,
    });

    expect(
      findProjectEnvironmentByHostPath(
        fixture.db,
        fixture.project.id,
        fixture.host.id,
        "C:\\src\\équipe",
      )?.id,
    ).toBe(owned.id);
    expect(
      findProviderEnvironmentContainingPath(
        fixture.db,
        "c:\\SRC\\ÉQUIPE\\packages",
      )?.id,
    ).toBe(owned.id);
    expect(
      findProviderEnvironmentContainingPath(fixture.db, "C:\\src\\equipe"),
    ).toBeNull();
  });

  it.each([
    ["/tmp/owned", "/tmp/owned", true],
    ["/tmp/owned", "/tmp/owned/packages/app", true],
    ["/tmp/own", "/tmp/owned", false],
    ["/tmp/owned/", "/tmp/owned/", true],
    ["/tmp/owned/", "/tmp/owned/pkg", false],
    ["/tmp/owned", "/tmp/owned//pkg", true],
    ["/", "/tmp", false],
    ["C:\\src\\owned", "/src/owned", false],
    ["c:/src/Owned/", "C:\\SRC\\owned\\pkg", true],
    ["C:\\src\\.\\x\\..\\owned", "c:\\src\\owned", true],
    ["D:\\src", "C:\\src\\pkg", false],
    ["/src/owned", "C:\\src\\owned", false],
    ["\\\\Server\\Share\\repo", "//server/share/repo/pkg", true],
    ["//server/share", "\\\\SERVER\\share\\pkg", true],
    ["\\\\server\\other", "\\\\server\\share\\pkg", false],
  ] as const)(
    "decides whether owned path %j contains %j",
    (ownedPath, path, contains) => {
      const fixture = setup();
      const owned = seedClaim(fixture, {
        environmentProviderId: "git-worktree",
        path: ownedPath,
        providerOwnsPath: true,
      });
      const expected = contains ? owned.id : undefined;

      expect(
        findProviderEnvironmentContainingPath(fixture.db, path)?.id,
      ).toBe(expected);
      expect(
        findForeignManagedEnvironmentAtHostPath(fixture.db, {
          hostId: fixture.host.id,
          path,
          projectId: "proj_other",
        })?.id,
      ).toBe(expected);
    },
  );

  it("treats underscores and percent signs in an owned path literally", () => {
    const fixture = setup();
    const windowsOwned = seedClaim(fixture, {
      environmentProviderId: "git-worktree",
      path: "C:\\repos\\foo_bar%",
      providerOwnsPath: true,
    });
    const posixOwned = seedClaim(fixture, {
      environmentProviderId: "git-worktree",
      path: "/repos/foo_bar%",
      providerOwnsPath: true,
    });

    expect(
      findProviderEnvironmentContainingPath(
        fixture.db,
        "C:\\repos\\fooXbarYZ\\child",
      ),
    ).toBeNull();
    expect(
      findProviderEnvironmentContainingPath(
        fixture.db,
        "C:\\repos\\foo_bar%\\child",
      )?.id,
    ).toBe(windowsOwned.id);
    expect(
      findProviderEnvironmentContainingPath(fixture.db, "/repos/fooXbarYZ/child"),
    ).toBeNull();
    expect(
      findProviderEnvironmentContainingPath(fixture.db, "/repos/foo_bar%/child")
        ?.id,
    ).toBe(posixOwned.id);
  });
});
