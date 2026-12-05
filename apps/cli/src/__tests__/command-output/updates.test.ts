import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { Host } from "@bb/domain";
import type {
  HostProviderCliStatusResponse,
  SystemAppUpdateStatus,
} from "@bb/server-contract";
import {
  collectLogPayloads,
  readlineMocks,
  runCommand,
  setupCommandOutputTestEnvironment,
  stubServerApi,
} from "../helpers/command-output-harness.js";
import type { CommandRegistrar } from "../helpers/command-output-harness.js";
import { registerUpdatesCommands } from "../../commands/updates.js";

const hosts: Host[] = [
  {
    id: "host-primary",
    name: "workstation",
    type: "persistent",
    status: "connected",
    machineProviderId: null,
    ownerThreadId: null,
    kind: null,
    os: null,
    model: null,
    detectedKind: null,
    kindOverride: null,
    notifyWhenOffline: null,
    warnWhenOffline: true,
    lifecycle: {
      phase: "active",
      suspendedAt: null,
      message: null,
      pendingLog: "",
      teardown: null,
    },
    maxPermissionMode: "full",
    lastSeenAt: 1_700_000_000_000,
    route: null,
    lastRejectedProtocolVersion: null,
    createdAt: 1,
    updatedAt: 2,
  },
  {
    id: "host-remote",
    name: "laptop",
    type: "persistent",
    status: "disconnected",
    machineProviderId: null,
    ownerThreadId: null,
    kind: null,
    os: null,
    model: null,
    detectedKind: null,
    kindOverride: null,
    notifyWhenOffline: null,
    warnWhenOffline: true,
    lifecycle: {
      phase: "active",
      suspendedAt: null,
      message: null,
      pendingLog: "",
      teardown: null,
    },
    maxPermissionMode: "full",
    lastSeenAt: null,
    route: null,
    lastRejectedProtocolVersion: null,
    createdAt: 1,
    updatedAt: 2,
  },
];

const version = {
  currentVersion: "0.0.32",
  latestVersion: "0.0.33",
  currentCommit: null,
  installKind: "npm" as const,
  source: "npm" as const,
  updateAvailable: true,
  isDevelopment: false,
  upgradeCommand: "npx bb-app@latest",
};

function providerStatus(args: {
  codexNeedsUpdate: boolean;
}): HostProviderCliStatusResponse {
  const base = {
    executablePath: "/usr/local/bin/cli",
    installed: true,
    installSource: "npmGlobal" as const,
    minimumSupportedVersion: null,
    npmPackageName: null,
    npmGlobalPackageVersion: null,
    versionUnsupported: false,
  };
  return {
    codex: {
      ...base,
      displayName: "Codex",
      executableName: "codex",
      currentVersion: "0.140.0",
      latestVersion: args.codexNeedsUpdate ? "0.141.0" : "0.140.0",
      needsUpdate: args.codexNeedsUpdate,
      installAction: args.codexNeedsUpdate
        ? {
            kind: "update" as const,
            label: "Update" as const,
            command: "codex update",
          }
        : null,
    },
    "claude-code": {
      ...base,
      displayName: "Claude Code",
      executableName: "claude",
      currentVersion: "2.0.14",
      latestVersion: "2.0.14",
      needsUpdate: false,
      installAction: null,
    },
    "acp-grok": {
      ...base,
      displayName: "Grok Build",
      executableName: "grok",
      currentVersion: null,
      latestVersion: null,
      installed: false,
      needsUpdate: false,
      installAction: null,
    },
  };
}

describe("bb updates command output", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerUpdatesCommands(program, () => "http://server");

  it("bb updates renders bb-app and per-machine provider rows", async () => {
    stubServerApi({
      "v1.system.version.$get": vi.fn(async () => version),
      "v1.hosts.$get": vi.fn(async () => hosts),
      "v1.hosts.:id.provider-clis.status.$get": vi.fn(async () =>
        providerStatus({ codexNeedsUpdate: true }),
      ),
    });

    await runCommand(["updates"], register);

    const output = collectLogPayloads(vi.mocked(console.log)).join("\n");
    expect(output).toContain("bb-app");
    expect(output).toContain("0.0.32 -> 0.0.33");
    expect(output).toContain("Update available (run: npx bb-app@latest)");
    expect(output).toContain("workstation · Codex");
    expect(output).toContain("0.140.0 -> 0.141.0");
    expect(output).toContain("workstation · Claude Code");
    expect(output).toContain("Up to date");
    expect(output).toContain("laptop");
    expect(output).toContain("offline");
  });

  it.each(["source", "npm"] as const)(
    "reports unknown freshness for an unmanaged %s install",
    async (installKind) => {
      stubServerApi({
        "v1.system.version.$get": vi.fn(async () => ({
          ...version,
          installKind,
          currentCommit: installKind === "source" ? "a".repeat(40) : null,
          latestVersion: null,
          updateAvailable: false,
        })),
        "v1.hosts.$get": vi.fn(async () => []),
      });
      await runCommand(["updates"], register);
      const output = collectLogPayloads(vi.mocked(console.log)).join("\n");
      expect(output).toContain("Latest unknown");
      expect(output).not.toContain("Up to date");
      expect(output).not.toContain("npx bb-app@latest");
      if (installKind === "source") {
        expect(output).toContain("source checkout aaaaaaaaaa");
        expect(output).toContain("update this checkout with Git");
      }
    },
  );

  it("bb updates --json prints the aggregate", async () => {
    const status = providerStatus({ codexNeedsUpdate: false });
    stubServerApi({
      "v1.system.version.$get": vi.fn(async () => version),
      "v1.hosts.$get": vi.fn(async () => hosts),
      "v1.hosts.:id.provider-clis.status.$get": vi.fn(async () => status),
    });

    await runCommand(["updates", "--json"], register);

    const payload = JSON.parse(
      String(vi.mocked(console.log).mock.calls[0]?.[0]),
    );
    expect(payload.app).toEqual(version);
    expect(payload.machines).toHaveLength(2);
    expect(payload.machines[0].providerStatus).toEqual(status);
    expect(payload.machines[1].providerStatus).toBeNull();
  });

  it("bb updates apply runs each available provider update", async () => {
    const job = {
      id: "job_1",
      hostId: hosts[0].id,
      provider: "codex",
      actionKind: "update",
      startedAt: 1,
    };
    const start = vi.fn(async () => ({ job: { ...job, state: "running" } }));
    const get = vi.fn(async () => ({
      job: {
        ...job,
        state: "completed",
        finishedAt: 2,
        events: [
          { type: "started", provider: "codex", command: "codex update" },
          {
            type: "completed",
            provider: "codex",
            success: true,
            exitCode: 0,
            signal: null,
          },
        ],
      },
    }));
    stubServerApi({
      "v1.hosts.$get": vi.fn(async () => hosts),
      "v1.hosts.:id.provider-clis.status.$get": vi.fn(async () =>
        providerStatus({ codexNeedsUpdate: true }),
      ),
      "v1.hosts.:id.provider-clis.install-jobs.$post": start,
      "v1.hosts.:id.provider-clis.install-jobs.:jobId.$get": get,
    });

    await runCommand(["updates", "apply"], register);

    expect(start).toHaveBeenCalledOnce();
    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "Codex on workstation: running update…",
      "Codex on workstation: done",
    ]);
  });

  it("bb updates apply --json exits non-zero when an update fails", async () => {
    const job = {
      id: "job_1",
      hostId: hosts[0].id,
      provider: "codex",
      actionKind: "update",
      startedAt: 1,
    };
    stubServerApi({
      "v1.hosts.$get": vi.fn(async () => hosts),
      "v1.hosts.:id.provider-clis.status.$get": vi.fn(async () =>
        providerStatus({ codexNeedsUpdate: true }),
      ),
      "v1.hosts.:id.provider-clis.install-jobs.$post": vi.fn(async () => ({
        job: { ...job, state: "running" },
      })),
      "v1.hosts.:id.provider-clis.install-jobs.:jobId.$get": vi.fn(
        async () => ({
          job: {
            ...job,
            state: "completed",
            finishedAt: 2,
            events: [
              {
                type: "completed",
                provider: "codex",
                success: false,
                exitCode: 1,
                signal: null,
              },
            ],
          },
        }),
      ),
    });

    await expect(
      runCommand(["updates", "apply", "--json"], register),
    ).rejects.toThrow("process.exit:1");

    expect(
      JSON.parse(String(vi.mocked(console.log).mock.calls[0]?.[0])),
    ).toEqual({
      results: [
        {
          hostId: hosts[0].id,
          hostName: hosts[0].name,
          provider: "codex",
          success: false,
          message: "The install exited with code 1",
        },
      ],
    });
  });

  it("bb updates apply does not call machines it could not check up to date", async () => {
    stubServerApi({
      "v1.hosts.$get": vi.fn(async () => hosts),
      "v1.hosts.:id.provider-clis.status.$get": vi.fn(async () => {
        throw new Error("status timed out");
      }),
    });

    await expect(runCommand(["updates", "apply"], register)).rejects.toThrow(
      "process.exit:1",
    );

    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "No updates bb can apply on the machines it could check.",
    ]);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't check 1 machine for updates."),
    );
  });

  it("bb updates apply reports when everything is current", async () => {
    stubServerApi({
      "v1.hosts.$get": vi.fn(async () => hosts),
      "v1.hosts.:id.provider-clis.status.$get": vi.fn(async () =>
        providerStatus({ codexNeedsUpdate: false }),
      ),
    });

    await runCommand(["updates", "apply"], register);

    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "Everything is up to date.",
    ]);
  });

  it("bb updates reports but does not apply manual provider updates", async () => {
    const status = providerStatus({ codexNeedsUpdate: true });
    status.codex.installAction = null;
    stubServerApi({
      "v1.system.version.$get": vi.fn(async () => version),
      "v1.hosts.$get": vi.fn(async () => hosts),
      "v1.hosts.:id.provider-clis.status.$get": vi.fn(async () => status),
    });

    await runCommand(["updates"], register);
    expect(collectLogPayloads(vi.mocked(console.log)).join("\n")).toContain(
      "Update in terminal",
    );

    vi.mocked(console.log).mockClear();
    await runCommand(["updates", "apply"], register);
    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "No updates bb can apply. Run bb updates status for manual updates.",
    ]);
  });

  it("bb updates points at the in-app update when the launcher supports it", async () => {
    stubServerApi({
      "v1.system.version.$get": vi.fn(async () => version),
      "v1.system.app-update.$get": vi.fn(async () => appUpdateStatus()),
      "v1.hosts.$get": vi.fn(async () => []),
    });

    await runCommand(["updates"], register);

    const output = collectLogPayloads(vi.mocked(console.log)).join("\n");
    expect(output).toContain("0.0.32 -> 0.0.33");
    expect(output).toContain("Update available (run: bb updates app apply)");
  });
});

function systemConfig(experiments: { resumeThreadsAfterRestart?: boolean }) {
  return vi.fn(async () => ({
    generalSettings: {
      resumeThreadsAfterRestart: experiments.resumeThreadsAfterRestart ?? false,
    },
  }));
}

function appUpdateStatus(
  overrides: Partial<SystemAppUpdateStatus> = {},
): SystemAppUpdateStatus {
  return {
    activity: { phase: "idle" },
    autoUpdate: false,
    availableSkipped: false,
    available: {
      behindSince: null,
      channel: "latest",
      commit: null,
      commitCount: null,
      subjects: [],
      version: "0.0.33",
    },
    blocked: null,
    current: { commit: null, version: "0.0.32" },
    lastResult: null,
    runningThreadCount: 0,
    scheduled: null,
    support: { kind: "supported", mode: "npm" },
    ...overrides,
  };
}

describe("bb updates app command output", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerUpdatesCommands(program, () => "http://server");

  it.each([false, true])(
    "bb updates app shows the available version and how to apply it (desktop: %s)",
    async (desktop) => {
      const getStatus = vi.fn(async () =>
        appUpdateStatus(
          desktop
            ? {
                desktopUpdateSupported: true,
                support: { kind: "unsupported", reason: "desktop" },
              }
            : {},
        ),
      );
      stubServerApi({ "v1.system.app-update.$get": getStatus });

      await runCommand(["updates", "app"], register);

      expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
        "bb-app 0.0.32 -> 0.0.33",
        "Run bb updates app apply to update and restart bb.",
      ]);
      expect(getStatus).toHaveBeenCalledWith({ query: { force: "true" } });
    },
  );

  it("bb updates app does not call a failed check up to date", async () => {
    stubServerApi({
      "v1.system.app-update.$get": vi.fn(async () => ({
        activity: { phase: "idle" },
        available: null,
        blocked: {
          reason: "fetch-failed",
          message: "Couldn't check for a newer bb release.",
        },
        current: { version: "0.0.32", commit: null },
        lastResult: null,
        runningThreadCount: 0,
        scheduled: null,
        support: { kind: "supported", mode: "npm" },
      })),
    });
    await runCommand(["updates", "app"], register);
    const output = collectLogPayloads(vi.mocked(console.log)).join("\n");
    expect(output).toContain("Couldn't check for a newer bb release.");
    expect(output).not.toContain("up to date");
  });

  it("bb updates app lists incoming commits and blockers for a source checkout", async () => {
    stubServerApi({
      "v1.system.app-update.$get": vi.fn(async () =>
        appUpdateStatus({
          available: {
            behindSince: "2026-11-02T12:00:00.000Z",
            channel: "main",
            commit: "b".repeat(40),
            commitCount: 12,
            subjects: ["Fix bug", "Add feature"],
            version: "0.0.32",
          },
          blocked: {
            message: "The working tree has uncommitted changes.",
            reason: "uncommitted-changes",
          },
          current: { commit: "a".repeat(40), version: "0.0.32" },
          support: { kind: "supported", mode: "source" },
        }),
      ),
    });

    await runCommand(["updates", "app"], register);

    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      `bb-app source checkout ${"a".repeat(10)} -> ${"b".repeat(10)} (+12 commits)`,
      "Behind origin/main since 2026-11-02T12:00:00.000Z",
      "  Fix bug",
      "  Add feature",
      "  … 10 more",
      "Blocked: The working tree has uncommitted changes.",
    ]);
  });

  it("bb updates app apply confirms before interrupting threads, then follows the restart", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const statuses = [
      appUpdateStatus({ runningThreadCount: 2 }),
      appUpdateStatus({
        activity: {
          output: [],
          phase: "preparing",
          startedAt: "2026-09-23T00:00:00.000Z",
          step: "Downloading bb-app 0.0.33",
          targetVersion: "0.0.33",
        },
      }),
      appUpdateStatus({
        available: null,
        current: { commit: null, version: "0.0.33" },
        lastResult: {
          acknowledged: false,
          finishedAt: "2026-09-23T00:00:10.000Z",
          from: { commit: null, version: "0.0.32" },
          id: "update-1",
          logTail: [],
          message: null,
          outcome: "updated",
          phase: null,
          to: { commit: null, version: "0.0.33" },
        },
      }),
    ];
    const apply = vi.fn(async () => statuses[1]);
    stubServerApi({
      "v1.system.app-update.$get": vi.fn(async () => statuses.shift()),
      "v1.system.app-update.apply.$post": apply,
      "v1.system.config.$get": systemConfig({}),
    });
    readlineMocks.question.mockResolvedValue("y");

    const command = runCommand(["updates", "app", "apply"], register);
    await vi.runAllTimersAsync();
    await command;

    expect(readlineMocks.question).toHaveBeenCalledWith(
      expect.stringContaining("2 threads are running"),
    );
    expect(apply).toHaveBeenCalledWith({
      json: { confirmInterruptingThreads: true },
    });
    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "Updating bb to 0.0.33",
      "Downloading bb-app 0.0.33…",
      "Updated bb to 0.0.33.",
    ]);
  });

  it("bb updates app apply exits non-zero when the update fails", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const statuses = [
      appUpdateStatus(),
      appUpdateStatus({
        lastResult: {
          acknowledged: false,
          finishedAt: "2026-09-23T00:00:10.000Z",
          from: { commit: null, version: "0.0.32" },
          id: "update-1",
          logTail: ["npm error 404"],
          message: "npm install failed",
          outcome: "failed",
          phase: "install",
          to: { commit: null, version: "0.0.33" },
        },
      }),
    ];
    stubServerApi({
      "v1.system.app-update.$get": vi.fn(async () => statuses.shift()),
      "v1.system.app-update.apply.$post": vi.fn(async () => appUpdateStatus()),
    });

    const failed = expect(
      runCommand(["updates", "app", "apply"], register),
    ).rejects.toThrow("process.exit:1");
    await vi.runAllTimersAsync();
    await failed;
    expect(vi.mocked(console.error)).toHaveBeenCalledWith(
      "Error: Update to 0.0.33 failed: npm install failed",
    );
  });

  it("bb updates app apply refuses to interrupt threads without a terminal or --yes", async () => {
    Object.defineProperty(process.stdin, "isTTY", {
      value: false,
      configurable: true,
    });
    const apply = vi.fn(async () => appUpdateStatus());
    stubServerApi({
      "v1.system.app-update.$get": vi.fn(async () =>
        appUpdateStatus({ runningThreadCount: 1 }),
      ),
      "v1.system.app-update.apply.$post": apply,
      "v1.system.config.$get": systemConfig({}),
    });

    await expect(
      runCommand(["updates", "app", "apply"], register),
    ).rejects.toThrow("process.exit:1");
    expect(apply).not.toHaveBeenCalled();
    expect(vi.mocked(console.error)).toHaveBeenCalledWith(
      "Error: 1 thread is running. Updating restarts bb and interrupts it. Re-run with --when-idle to update once they finish, or --yes to interrupt them.",
    );
  });

  it("bb updates app apply says running threads resume after the update when restarts resume them", async () => {
    Object.defineProperty(process.stdin, "isTTY", {
      value: false,
      configurable: true,
    });
    const apply = vi.fn(async () => appUpdateStatus());
    stubServerApi({
      "v1.system.app-update.$get": vi.fn(async () =>
        appUpdateStatus({ runningThreadCount: 2 }),
      ),
      "v1.system.app-update.apply.$post": apply,
      "v1.system.config.$get": systemConfig({
        resumeThreadsAfterRestart: true,
      }),
    });

    await expect(
      runCommand(["updates", "app", "apply"], register),
    ).rejects.toThrow("process.exit:1");
    expect(apply).not.toHaveBeenCalled();
    expect(vi.mocked(console.error)).toHaveBeenCalledWith(
      "Error: 2 threads are running. Updating restarts bb, and they resume after the update. Re-run with --when-idle to update once they finish, or --yes to update now.",
    );
  });

  it("bb updates app apply --when-idle schedules the update and returns while threads run", async () => {
    const apply = vi.fn(async () => appUpdateStatus());
    const schedule = vi.fn(async () =>
      appUpdateStatus({
        runningThreadCount: 2,
        scheduled: {
          requestedAt: "2026-10-23T00:00:00.000Z",
          requiredIdleMs: 5_000,
        },
      }),
    );
    stubServerApi({
      "v1.system.app-update.$get": vi.fn(async () =>
        appUpdateStatus({ runningThreadCount: 2 }),
      ),
      "v1.system.app-update.apply.$post": apply,
      "v1.system.app-update.schedule.$post": schedule,
    });

    await runCommand(["updates", "app", "apply", "--when-idle"], register);

    expect(schedule).toHaveBeenCalledOnce();
    expect(apply).not.toHaveBeenCalled();
    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "bb will update to 0.0.33 when all threads are idle (2 running).",
      "Run bb updates app apply --yes to update now, or bb updates app cancel to skip this version.",
    ]);
  });

  it("bb updates app shows how long an automatic update waits for idle", async () => {
    stubServerApi({
      "v1.system.app-update.$get": vi.fn(async () =>
        appUpdateStatus({
          runningThreadCount: 1,
          scheduled: {
            requestedAt: "2026-10-23T00:00:00.000Z",
            requiredIdleMs: 15 * 60_000,
          },
        }),
      ),
    });

    await runCommand(["updates", "app"], register);

    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "bb-app 0.0.32 -> 0.0.33",
      "bb will update to 0.0.33 once no thread has run for 15 minutes (1 running).",
      "Run bb updates app apply --yes to update now, or bb updates app cancel to skip this version.",
    ]);
  });

  it("bb updates app cancel stops a scheduled update, even mid-download", async () => {
    const cancel = vi.fn(async () => appUpdateStatus());
    const statuses = [
      appUpdateStatus({
        activity: {
          output: [],
          phase: "preparing",
          startedAt: "2026-10-23T00:00:00.000Z",
          step: "Downloading bb-app 0.0.33",
          targetVersion: "0.0.33",
        },
        scheduled: {
          requestedAt: "2026-10-23T00:00:00.000Z",
          requiredIdleMs: 5_000,
        },
      }),
      appUpdateStatus(),
    ];
    stubServerApi({
      "v1.system.app-update.$get": vi.fn(async () => statuses.shift()),
      "v1.system.app-update.schedule.cancel.$post": cancel,
    });

    await runCommand(["updates", "app", "cancel"], register);
    await runCommand(["updates", "app", "cancel"], register);

    expect(cancel).toHaveBeenCalledTimes(2);
    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "Skipped this version until a newer one appears.",
      "No update is scheduled.",
    ]);
  });

  it("bb updates app auto turns automatic updates on and off and reports the setting", async () => {
    const setAuto = vi.fn(async (request: { json: { enabled: boolean } }) =>
      appUpdateStatus({ autoUpdate: request.json.enabled }),
    );
    stubServerApi({
      "v1.system.app-update.$get": vi.fn(async () =>
        appUpdateStatus({ autoUpdate: true }),
      ),
      "v1.system.app-update.auto.$post": setAuto,
    });

    await runCommand(["updates", "app", "auto", "on"], register);
    await runCommand(["updates", "app", "auto", "off"], register);
    await runCommand(["updates", "app", "auto"], register);

    expect(setAuto.mock.calls).toEqual([
      [{ json: { enabled: true } }],
      [{ json: { enabled: false } }],
    ]);
    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "Automatic updates are on: bb checks every hour and restarts into a new version once no thread has run for 15 minutes.",
      "Automatic updates are off.",
      "Automatic updates are on: bb checks every hour and restarts into a new version once no thread has run for 15 minutes.",
    ]);
  });

  it("bb updates app apply --when-idle stops following once a starting thread puts the update back to waiting", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const waiting = appUpdateStatus({
      runningThreadCount: 1,
      scheduled: {
        requestedAt: "2026-10-23T00:00:00.000Z",
        requiredIdleMs: 5_000,
      },
    });
    const statuses = [
      appUpdateStatus(),
      appUpdateStatus({
        activity: {
          output: [],
          phase: "preparing",
          startedAt: "2026-10-23T00:00:00.000Z",
          step: "Downloading bb-app 0.0.33",
          targetVersion: "0.0.33",
        },
        scheduled: {
          requestedAt: "2026-10-23T00:00:00.000Z",
          requiredIdleMs: 5_000,
        },
      }),
      waiting,
    ];
    stubServerApi({
      "v1.system.app-update.$get": vi.fn(async () => statuses.shift()),
      "v1.system.app-update.schedule.$post": vi.fn(async () =>
        appUpdateStatus(),
      ),
    });

    const command = runCommand(
      ["updates", "app", "apply", "--when-idle"],
      register,
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await command;

    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "Updating bb to 0.0.33",
      "Downloading bb-app 0.0.33…",
      "bb will update to 0.0.33 when all threads are idle (1 running).",
      "Run bb updates app apply --yes to update now, or bb updates app cancel to skip this version.",
    ]);
  });

  it("bb updates app apply --yes --no-wait starts the update and returns", async () => {
    const apply = vi.fn(async () => appUpdateStatus());
    stubServerApi({
      "v1.system.app-update.$get": vi.fn(async () =>
        appUpdateStatus({ runningThreadCount: 3 }),
      ),
      "v1.system.app-update.apply.$post": apply,
    });

    await runCommand(
      ["updates", "app", "apply", "--yes", "--no-wait"],
      register,
    );

    expect(apply).toHaveBeenCalledWith({
      json: { confirmInterruptingThreads: true },
    });
    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([
      "Updating bb to 0.0.33. Run bb updates app to follow it.",
    ]);
  });

  it("bb updates app apply explains when bb cannot update itself", async () => {
    stubServerApi({
      "v1.system.app-update.$get": vi.fn(async () =>
        appUpdateStatus({
          support: { kind: "unsupported", reason: "unmanaged" },
        }),
      ),
    });

    await expect(
      runCommand(["updates", "app", "apply"], register),
    ).rejects.toThrow("process.exit:1");
    expect(vi.mocked(console.error)).toHaveBeenCalledWith(
      "Error: In-app updates are off. Start bb with `npx bb-app start` or `pnpm start`, without `--no-in-app-updates`, to turn them on.",
    );
  });

  it("bb updates app dismiss acknowledges an unseen result", async () => {
    const acknowledge = vi.fn(async () => appUpdateStatus());
    stubServerApi({
      "v1.system.app-update.$get": vi.fn(async () =>
        appUpdateStatus({
          lastResult: {
            acknowledged: false,
            finishedAt: "2026-09-23T00:00:10.000Z",
            from: { commit: null, version: "0.0.32" },
            id: "update-1",
            logTail: [],
            message: "boom",
            outcome: "failed",
            phase: "install",
            to: { commit: null, version: "0.0.33" },
          },
        }),
      ),
      "v1.system.app-update.acknowledge.$post": acknowledge,
    });

    await runCommand(["updates", "app", "dismiss"], register);

    expect(acknowledge).toHaveBeenCalledWith({ json: { id: "update-1" } });
  });
});
