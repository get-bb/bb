import * as v from "valibot";
import { unlink } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ThreadSettledEvent } from "@get-bb/plugin/server";
import {
  createFakePluginHost,
  startPlugin,
  type FakePluginHost,
} from "@get-bb/plugin/bb-only/testing";
import {
  fakeService,
  makeQueueEntry,
  makeThreadResponse,
  makeTurnFailedEvent,
  PluginContextStaleError,
} from "@get-bb/plugin/testing";
import {
  ProviderRetry,
  type RetryDiagnostic,
} from "@get-bb/plugins/provider-retry";
import { createScriptRunScope } from "./script-runner.js";
import entry from "./server.js";
import { createTestService as createAutomationService } from "./test-service.js";
import {
  automationListResponseSchema,
  automationsOverviewResponseSchema,
  automationDetailResponseSchema,
  automationResponseSchema,
  automationRunListResponseSchema,
  automationRunRpcResponseSchema,
  type AutomationRunResponse,
} from "./schemas.js";

function observeCompletedRun(host: FakePluginHost, automationId: string) {
  const { harness } = host;
  const publish = host.bb.realtime.publish.bind(host.bb.realtime);
  const publishSpy = vi.spyOn(host.bb.realtime, "publish");
  const completedRun = new Promise<AutomationRunResponse>((resolve, reject) => {
    publishSpy.mockImplementation((...args) => {
      publish(...args);
      void harness
        .callRpc("automations_runs", {
          projectId: PROJECT_ID,
          automationId,
        })
        .then((result) => {
          const { runs } = v.parse(automationRunListResponseSchema, result);
          if (runs[0] !== undefined && runs[0].status !== "running") {
            resolve(runs[0]);
          }
        })
        .catch(reject);
    });
  });
  return { completedRun, stop: () => publishSpy.mockRestore() };
}

function storedScriptPathPattern(automationId: string): RegExp {
  const suffix = join(sep, "scripts", automationId, "script.sh");
  return new RegExp(`${suffix.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}$`);
}

const PROJECT_ID = "proj_test";
const MISSING_PROJECT_ID = "proj_missing";
const DELETED_PROJECT_ID = "proj_deleted";
const THREAD_ID = "thr_target";
const SECTION_ID = "sec_reviews";
const FAILED_REQUEST_ID = "creq_failedturn";

it.each([
  [
    "//server/share/scripts",
    "check.sh",
    "\\\\server\\share\\scripts\\check.sh",
  ],
  ["C:", "check.sh", "C:\\check.sh"],
])("loads script files from remote cwd %s", async (cwd, file, expected) => {
  const host = await bootAutomationsPlugin();
  try {
    host.harness.sdk.stub("files.read", async () => ({
      content: "echo hello",
      contentEncoding: "utf8",
    }));
    const result = await host.harness.runCli(
      [
        "create",
        "--project",
        PROJECT_ID,
        "--name",
        "Remote script",
        "--in",
        "30m",
        "--script-file",
        file,
      ],
      { cwd },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain(`${sep}check.sh`);
    expect(host.harness.sdk.callsTo("files.read")).toEqual([
      [expect.objectContaining({ path: expected })],
    ]);
  } finally {
    await host.harness.lifecycle.dispose();
  }
});

it("rejects a script file path that names no file", async () => {
  const host = await bootAutomationsPlugin();
  try {
    const result = await host.harness.runCli(
      [
        "create",
        "--project",
        PROJECT_ID,
        "--name",
        "Root script",
        "--in",
        "30m",
        "--script-file",
        "/",
      ],
      { cwd: "/workspace" },
    );
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("--script-file must name a file");
    expect(host.harness.sdk.callsTo("files.read")).toEqual([]);
  } finally {
    await host.harness.lifecycle.dispose();
  }
});

const rpcMethods = [
  "automations_overview",
  "automations_list",
  "automations_get",
  "automations_create",
  "automations_update",
  "automations_delete",
  "automations_pause",
  "automations_resume",
  "automations_run",
  "automations_runs",
]
  .flatMap((name) => [
    name,
    `svc.automations.${name.slice("automations_".length)}`,
  ])
  .sort();

function project(projectId = PROJECT_ID) {
  return {
    id: projectId,
    kind: "standard" as const,
    name: "Test Project",
    gitRemoteUrl: null,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    sources: [
      {
        id: `psrc_${projectId}`,
        projectId,
        type: "local_path" as const,
        hostId: "host_fake",
        path: "/test/project",
        isDefault: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  };
}

async function bootAutomationsPlugin(
  declaredPermissionModes: Array<"accept-edits" | "auto" | "full"> = [
    "accept-edits",
    "auto",
    "full",
  ],
  routedPermissionModes?: Array<"accept-edits" | "auto" | "full">,
  loopbackBaseUrl?: string,
  services?: NonNullable<Parameters<typeof startPlugin>[1]>["services"],
): Promise<FakePluginHost> {
  const host = createFakePluginHost({
    pluginId: "automations",
    loopbackBaseUrl,
    sdk: {
      system: { config: async () => ({ primaryHostId: "host_fake" }) },
      projects: {
        async get({ projectId }) {
          if (projectId === PROJECT_ID) return project(projectId);
          throw new Error("Project not found");
        },
        async list() {
          return [project()];
        },
      },
      threadSections: {
        async list() {
          return [
            {
              id: SECTION_ID,
              name: "Reviews",
              createdAt: 1,
              updatedAt: 1,
            },
          ];
        },
      },
      hosts: {
        async list() {
          return [{ id: "host_test", status: "connected" }];
        },
      },
      providers: {
        async list(routing) {
          const permissionModes =
            routing?.environmentId === "env_routed" &&
            routedPermissionModes !== undefined
              ? routedPermissionModes
              : declaredPermissionModes;
          return [
            { id: "codex", capabilities: { permissionModes } },
            {
              id: "claude",
              capabilities: { permissionModes: ["auto", "full"] },
            },
          ] as never;
        },
      },
      threads: {
        async get({ threadId }) {
          return {
            ...makeThreadResponse({ id: threadId, providerId: "codex" }),
            id: threadId,
            archivedAt: null,
            deletedAt: null,
            sectionId: threadId === THREAD_ID ? SECTION_ID : null,
            status: "idle",
          };
        },
        async send() {
          return { ok: true };
        },
        async spawn() {
          return {
            id: "thr_spawned",
            archivedAt: null,
            deletedAt: null,
            status: "idle",
          };
        },
        events: {
          async list() {
            return [
              {
                type: "client/turn/requested",
                data: {
                  requestId: FAILED_REQUEST_ID,
                  target: { kind: "new-turn" },
                },
              },
            ] as never;
          },
        },
        queue: {
          async list() {
            return [];
          },
        },
      },
    },
  });
  await startPlugin(entry, { bb: host.bb, services });
  return host;
}

function agentExecution(targetThreadId?: string) {
  return {
    mode: "agent",
    prompt: "summarize the inbox",
    providerId: "codex",
    model: "gpt-5",
    permissionMode: "accept-edits",
    environment: { type: "project-default" },
    ...(targetThreadId ? { targetThreadId } : {}),
  };
}

function oneShotTrigger() {
  return { triggerType: "once", runAt: Date.now() + 60_000 };
}

async function createAgentAutomation(
  harness: FakePluginHost["harness"],
  options: {
    name?: string;
    trigger?:
      | ReturnType<typeof oneShotTrigger>
      | { triggerType: "schedule"; cron: string; timezone: string };
    targetThreadId?: string;
  } = {},
) {
  return v.parse(
    automationDetailResponseSchema,
    await harness.callRpc("automations_create", {
      projectId: PROJECT_ID,
      name: options.name ?? "Agent automation",
      enabled: true,
      trigger: options.trigger ?? oneShotTrigger(),
      execution: agentExecution(options.targetThreadId),
      origin: "human",
    }),
  );
}

async function listRuns(
  harness: FakePluginHost["harness"],
  automationId: string,
): Promise<AutomationRunResponse[]> {
  return v.parse(
    automationRunListResponseSchema,
    await harness.callRpc("automations_runs", {
      projectId: PROJECT_ID,
      automationId,
    }),
  ).runs;
}

function signalKinds(host: FakePluginHost) {
  return host.harness.realtimeSignals
    .filter((signal) => signal.channel === "automations")
    .map((signal) => signal.payload)
    .filter(
      (payload): payload is { projectId: string; kind: string } =>
        typeof payload === "object" &&
        payload !== null &&
        "projectId" in payload &&
        "kind" in payload,
    )
    .map((payload) => payload.kind);
}

describe("automations server plugin harness", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("boots through server.ts and registers rpc, cli, thread events, and sweep service", async () => {
    const { harness } = await bootAutomationsPlugin();

    expect([...harness.registrations.rpcMethods].sort()).toEqual(rpcMethods);
    expect(harness.registrations.cli?.name).toBe("automation");
    expect(
      harness.registrations.services.map((service) => service.name),
    ).toEqual(["automation-sweep"]);
    expect(harness.registrations.threadEventHandlers).toMatchObject({
      "experimental_thread.settled": 1,
      "thread.idle": 0,
      "thread.failed": 0,
      "thread.deleted": 0,
    });
    expect(harness.registrations.settingsDescriptors).toEqual({});

    await harness.dispose();
  });

  it("round-trips create, list, get, and delete over RPC and rejects unavailable projects", async () => {
    const host = await bootAutomationsPlugin();
    const { harness } = host;

    const created = await createAgentAutomation(harness, {
      name: "RPC agent",
      targetThreadId: THREAD_ID,
    });
    const listed = v.parse(
      automationListResponseSchema,
      await harness.callRpc("automations_list", { projectId: PROJECT_ID }),
    );
    expect(listed.map((automation) => automation.id)).toContain(created.id);
    const overview = v.parse(
      automationsOverviewResponseSchema,
      await harness.callRpc("automations_overview"),
    );
    expect(overview.automations).toContainEqual(
      expect.objectContaining({
        automation: expect.objectContaining({ id: created.id }),
        project: { id: PROJECT_ID, name: "Test Project" },
      }),
    );

    const found = v.parse(
      automationDetailResponseSchema,
      await harness.callRpc("automations_get", {
        projectId: PROJECT_ID,
        automationId: created.id,
      }),
    );
    expect(found).toMatchObject({
      id: created.id,
      name: "RPC agent",
      execution: expect.objectContaining({ mode: "agent" }),
    });

    await expect(
      harness.callRpc("automations_create", {
        projectId: MISSING_PROJECT_ID,
        name: "Missing project",
        enabled: true,
        trigger: oneShotTrigger(),
        execution: agentExecution(),
        origin: "human",
      }),
    ).rejects.toThrow(`Project ${MISSING_PROJECT_ID} is not available`);

    await expect(
      harness.callRpc("automations_create", {
        projectId: DELETED_PROJECT_ID,
        name: "Deleted project",
        enabled: true,
        trigger: oneShotTrigger(),
        execution: agentExecution(),
        origin: "human",
      }),
    ).rejects.toThrow(`Project ${DELETED_PROJECT_ID} is not available`);

    await expect(
      harness.callRpc("automations_delete", {
        projectId: PROJECT_ID,
        automationId: created.id,
      }),
    ).resolves.toEqual({ ok: true });
    expect(
      v.parse(
        automationListResponseSchema,
        await harness.callRpc("automations_list", { projectId: PROJECT_ID }),
      ),
    ).toHaveLength(0);
    expect(signalKinds(host)).toContain("automations-changed");

    await harness.dispose();
  });

  it("creates a script automation through CLI and lists it through both CLI and RPC", async () => {
    const { harness } = await bootAutomationsPlugin();
    const runAt = new Date(Date.now() + 60_000).toISOString();

    const createdResult = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "CLI script",
      "--at",
      runAt,
      "--script",
      "echo ok",
      "--interpreter",
      "bash",
      "--json",
    ]);
    expect(createdResult.exitCode).toBe(0);
    const created = v.parse(
      automationDetailResponseSchema,
      JSON.parse(createdResult.stdout ?? ""),
    );
    expect(created).toMatchObject({
      name: "CLI script",
      execution: expect.objectContaining({ mode: "script" }),
    });

    const cliList = await harness.runCli([
      "list",
      "--project",
      PROJECT_ID,
      "--json",
    ]);
    expect(cliList.exitCode).toBe(0);
    expect(
      v
        .parse(automationListResponseSchema, JSON.parse(cliList.stdout ?? ""))
        .map((automation) => automation.id),
    ).toEqual([created.id]);
    expect(
      v.parse(
        automationListResponseSchema,
        await harness.callRpc("automations_list", { projectId: PROJECT_ID }),
      )[0]?.id,
    ).toBe(created.id);
    const editable = v.parse(
      automationDetailResponseSchema,
      await harness.callRpc("automations_get", {
        projectId: PROJECT_ID,
        automationId: created.id,
      }),
    );
    expect(editable.execution).toMatchObject({
      mode: "script",
      script: "echo ok",
      resolvedWorkingDirectory: "/test/project",
    });
    expect(editable.execution).not.toHaveProperty("scriptFile");

    const agentUpdateResult = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--prompt",
      "triage the inbox",
      "--provider",
      "codex",
      "--model",
      "gpt-5",
      "--reasoning",
      "ultra",
      "--service-tier",
      "fast",
      "--permission-mode",
      "accept-edits",
      "--target-thread",
      THREAD_ID,
      "--json",
    ]);
    expect(agentUpdateResult.exitCode).toBe(0);
    const agentUpdated = v.parse(
      automationDetailResponseSchema,
      JSON.parse(agentUpdateResult.stdout ?? ""),
    );
    expect(agentUpdated.execution).toEqual({
      mode: "agent",
      prompt: "triage the inbox",
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "ultra",
      serviceTier: "fast",
      permissionMode: "accept-edits",
      environment: { type: "project-default" },
      targetThreadId: THREAD_ID,
    });

    const scriptUpdateResult = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--script",
      "echo updated",
      "--interpreter",
      "bash",
      "--timeout",
      "12000",
      "--env-json",
      '{"CHANNEL":"qa"}',
      "--json",
    ]);
    expect(scriptUpdateResult.exitCode).toBe(0);
    const scriptUpdated = v.parse(
      automationDetailResponseSchema,
      JSON.parse(scriptUpdateResult.stdout ?? ""),
    );
    expect(scriptUpdated.execution).toEqual({
      mode: "script",
      scriptFile: "script.sh",
      storedScriptPath: expect.stringMatching(
        storedScriptPathPattern(created.id),
      ),
      interpreter: "bash",
      workingDirectory: { type: "project" },
      resolvedWorkingDirectory: "/test/project",
      timeoutMs: 12_000,
      env: { CHANNEL: "qa" },
    });
    const updatedEditable = v.parse(
      automationDetailResponseSchema,
      await harness.callRpc("automations_get", {
        projectId: PROJECT_ID,
        automationId: created.id,
      }),
    );
    expect(updatedEditable.execution).toEqual({
      mode: "script",
      script: "echo updated",
      storedScriptPath: expect.stringMatching(
        storedScriptPathPattern(created.id),
      ),
      interpreter: "bash",
      workingDirectory: { type: "project" },
      resolvedWorkingDirectory: "/test/project",
      timeoutMs: 12_000,
      env: { CHANNEL: "qa" },
    });

    const readScript = async () =>
      v.parse(
        automationDetailResponseSchema,
        await harness.callRpc("automations_get", {
          projectId: PROJECT_ID,
          automationId: created.id,
        }),
      ).execution;
    const contentOnlyResult = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--script",
      "echo refreshed",
    ]);
    expect(contentOnlyResult.exitCode).toBe(0);
    expect(await readScript()).toMatchObject({
      script: "echo refreshed",
      interpreter: "bash",
      workingDirectory: { type: "project" },
      timeoutMs: 12_000,
      env: { CHANNEL: "qa" },
    });

    const envOnlyResult = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--env-json",
      '{"CHANNEL":"prod"}',
    ]);
    expect(envOnlyResult.exitCode).toBe(0);
    expect(await readScript()).toMatchObject({
      script: "echo refreshed",
      timeoutMs: 12_000,
      env: { CHANNEL: "prod" },
    });

    const clearEnvResult = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--env-json",
      "{}",
    ]);
    expect(clearEnvResult.exitCode).toBe(0);
    expect(await readScript()).not.toHaveProperty("env");

    const mixedResult = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--model",
      "gpt-5",
      "--timeout",
      "5000",
    ]);
    expect(mixedResult.exitCode).toBe(1);
    expect(mixedResult.stderr).toContain(
      "Cannot combine agent execution flags with script flags",
    );

    const errorResult = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "No execution",
      "--in",
      "1h",
    ]);
    expect(errorResult.exitCode).toBe(1);
    expect(errorResult.stderr).toContain("Provide an execution mode");

    await harness.dispose();
  });

  it("accepts a bare millisecond timeout and a duration with a unit", async () => {
    const { harness } = await bootAutomationsPlugin();

    const bare = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "Bare timeout",
      "--in",
      "1h",
      "--script",
      "echo ok",
      "--timeout",
      "5000",
      "--json",
    ]);
    expect(bare.exitCode, bare.stderr).toBe(0);
    expect(
      v.parse(automationDetailResponseSchema, JSON.parse(bare.stdout ?? ""))
        .execution,
    ).toMatchObject({ mode: "script", timeoutMs: 5_000 });

    const withUnit = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "Unit timeout",
      "--in",
      "1h",
      "--script",
      "echo ok",
      "--timeout",
      "90s",
      "--json",
    ]);
    expect(withUnit.exitCode, withUnit.stderr).toBe(0);
    expect(
      v.parse(automationDetailResponseSchema, JSON.parse(withUnit.stdout ?? ""))
        .execution,
    ).toMatchObject({ mode: "script", timeoutMs: 90_000 });

    const tooLong = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "Too long",
      "--in",
      "1h",
      "--script",
      "echo ok",
      "--timeout",
      "20m",
    ]);
    expect(tooLong.exitCode).toBe(1);
    expect(tooLong.stderr).toContain("invalid value '20m' for --timeout");

    await harness.dispose();
  });

  it("rejects a positional argument to list", async () => {
    const { harness } = await bootAutomationsPlugin();

    const strayArgument = await harness.runCli([
      "list",
      "--project",
      PROJECT_ID,
      "auto_123",
    ]);
    expect(strayArgument.exitCode).toBe(1);
    expect(strayArgument.stderr).toContain("unexpected argument 'auto_123'");

    await harness.dispose();
  });

  it("reports every missing value once and names the thread's project", async () => {
    const { harness } = await bootAutomationsPlugin();

    const missingBoth = await harness.runCli(["show"]);
    expect(missingBoth.exitCode).toBe(1);
    expect(missingBoth.stderr).toContain(
      "missing required arguments: <automationId>",
    );

    const missingName = await harness.runCli(["create", "--script", "echo ok"]);
    expect(missingName.exitCode).toBe(1);
    expect(missingName.stderr).toContain("missing required options: --name");

    const noContext = await harness.runCli(["list"]);
    expect(noContext.exitCode).toBe(1);
    expect(noContext.stderr).toContain("missing required option --project");
    expect(noContext.stderr).toContain("bb project list");

    const withContext = await harness.runCli(["list"], {
      projectId: PROJECT_ID,
    });
    expect(withContext.exitCode).toBe(1);
    expect(withContext.stderr).toContain(
      `missing required option --project (This thread's project is ${PROJECT_ID}; re-run with --project ${PROJECT_ID})`,
    );

    const envelope = await harness.runCli(["list", "--json"], {
      projectId: PROJECT_ID,
    });
    expect(envelope.exitCode).toBe(1);
    expect(JSON.parse(envelope.stdout ?? "")).toEqual({
      ok: false,
      error: {
        code: "missing_required",
        message: "missing required option --project",
        hint: `This thread's project is ${PROJECT_ID}; re-run with --project ${PROJECT_ID}`,
      },
    });

    await harness.dispose();
  });

  it("keeps a valid script row canonical when its stored file is missing", async () => {
    const { harness } = await bootAutomationsPlugin();
    const createdResult = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "Missing script file",
      "--in",
      "1h",
      "--script",
      "echo ok",
      "--json",
    ]);
    const created = v.parse(
      automationDetailResponseSchema,
      JSON.parse(createdResult.stdout ?? ""),
    );
    if (
      created.execution.mode !== "script" ||
      created.execution.storedScriptPath === undefined
    ) {
      throw new Error("Expected a stored script fixture");
    }
    await unlink(created.execution.storedScriptPath);

    const listed = v.parse(
      automationListResponseSchema,
      await harness.callRpc("automations_list", { projectId: PROJECT_ID }),
    );
    expect(listed).toContainEqual(
      expect.objectContaining({ id: created.id, name: "Missing script file" }),
    );
    expect(listed[0]).not.toHaveProperty("problem");
    await expect(
      harness.callRpc("automations_get", {
        projectId: PROJECT_ID,
        automationId: created.id,
      }),
    ).rejects.toThrow("Script file was not found");

    await harness.dispose();
  });

  it("lists only automations that re-prompt a thread, not ones it created", async () => {
    const { harness } = await bootAutomationsPlugin();
    const targeted = await createAgentAutomation(harness, {
      name: "Targets the thread",
      targetThreadId: THREAD_ID,
    });
    await harness.callRpc("automations_create", {
      projectId: PROJECT_ID,
      name: "Created by the thread",
      enabled: true,
      trigger: oneShotTrigger(),
      execution: agentExecution(),
      origin: "agent",
      createdByThreadId: THREAD_ID,
    });

    const listed = v.parse(
      automationListResponseSchema,
      await harness.callRpc("automations_list", { targetThreadId: THREAD_ID }),
    );
    expect(listed.map((automation) => automation.id)).toEqual([targeted.id]);

    const cliList = await harness.runCli([
      "list",
      "--target-thread",
      THREAD_ID,
      "--json",
    ]);
    expect(cliList.exitCode).toBe(0);
    expect(
      v
        .parse(automationListResponseSchema, JSON.parse(cliList.stdout ?? ""))
        .map((automation) => automation.id),
    ).toEqual([targeted.id]);

    const conflicting = await harness.runCli([
      "list",
      "--project",
      PROJECT_ID,
      "--target-thread",
      THREAD_ID,
    ]);
    expect(conflicting.exitCode).not.toBe(0);

    await harness.dispose();
  });

  it.each(["agent", "script"] as const)(
    "allows a user thread to create %s work after its heartbeat settles, preserving history",
    async (mode) => {
      const { harness } = await bootAutomationsPlugin();
      try {
        const heartbeat = await createAgentAutomation(harness, {
          targetThreadId: THREAD_ID,
        });
        await harness.callRpc("automations_run", {
          projectId: PROJECT_ID,
          automationId: heartbeat.id,
        });
        await vi.waitFor(() => {
          expect(harness.sdk.callsTo("threads.send")).toHaveLength(1);
        });
        const request = {
          projectId: PROJECT_ID,
          createdByThreadId: THREAD_ID,
        };
        await expect(
          harness.callRpc("automations_create", {
            ...request,
            name: "Recursive work",
            trigger: oneShotTrigger(),
            execution:
              mode === "agent"
                ? agentExecution()
                : { mode: "script", script: "echo ok", interpreter: "bash" },
            origin: "agent",
          }),
        ).rejects.toThrow();
        await harness.emitThreadEvent("experimental_thread.settled", {
          outcome: "completed",
          thread: makeThreadResponse({ id: THREAD_ID }),
          lastAssistantText: "Build delivered and heartbeat stopped",
        });
        await harness.callRpc("automations_pause", {
          projectId: PROJECT_ID,
          automationId: heartbeat.id,
        });
        const created = await harness.callRpc("automations_create", {
          ...request,
          name: "New closeout",
          trigger: oneShotTrigger(),
          execution:
            mode === "agent"
              ? agentExecution()
              : { mode: "script", script: "echo ok", interpreter: "bash" },
          origin: "agent",
        });
        expect(created).toMatchObject({
          name: "New closeout",
          createdByThreadId: THREAD_ID,
        });
        expect(
          await harness.callRpc("automations_get", {
            projectId: PROJECT_ID,
            automationId: heartbeat.id,
          }),
        ).toMatchObject({ enabled: false });
        expect(
          await harness.callRpc("automations_runs", {
            projectId: PROJECT_ID,
            automationId: heartbeat.id,
          }),
        ).toMatchObject({
          runs: [expect.objectContaining({ status: "succeeded" })],
        });
      } finally {
        await harness.dispose();
      }
    },
  );

  it("rejects threads spawned by automations", async () => {
    const { harness } = await bootAutomationsPlugin();
    try {
      harness.sdk.stub("threads.get", async ({ threadId }) =>
        makeThreadResponse({ id: threadId, originPluginId: "automations" }),
      );
      const request = {
        projectId: PROJECT_ID,
        createdByThreadId: "thr_spawned",
      };
      await expect(
        harness.callRpc("automations_create", {
          ...request,
          name: "Recursive scheduler",
          trigger: oneShotTrigger(),
          execution: agentExecution(),
          origin: "agent",
        }),
      ).rejects.toThrow("Automation-spawned threads cannot create automations");
      expect(
        await harness.callRpc("automations_list", { projectId: PROJECT_ID }),
      ).toEqual([]);
    } finally {
      await harness.dispose();
    }
  });

  it("rejects creation when the creator thread cannot be read", async () => {
    const { harness } = await bootAutomationsPlugin();
    try {
      harness.sdk.stub("threads.get", async () => {
        throw new Error("Creator lookup unavailable");
      });
      await expect(
        harness.callRpc("automations_create", {
          projectId: PROJECT_ID,
          createdByThreadId: THREAD_ID,
          name: "Unknown creator",
          trigger: oneShotTrigger(),
          execution: agentExecution(),
          origin: "agent",
        }),
      ).rejects.toThrow("Creator lookup unavailable");
      expect(
        await harness.callRpc("automations_list", { projectId: PROJECT_ID }),
      ).toEqual([]);
    } finally {
      await harness.dispose();
    }
  });

  it.each([
    {
      supported: ["accept-edits", "auto", "full"] as const,
      expected: "auto",
    },
    {
      supported: ["accept-edits", "full"] as const,
      expected: "full",
    },
  ])(
    "defaults agent automations to $expected for provider capabilities",
    async ({ supported, expected }) => {
      const { harness } = await bootAutomationsPlugin([...supported]);
      const result = await harness.runCli([
        "create",
        "--project",
        PROJECT_ID,
        "--name",
        `CLI agent ${expected}`,
        "--at",
        new Date(Date.now() + 60_000).toISOString(),
        "--prompt",
        "Summarize the inbox",
        "--provider",
        "codex",
        "--model",
        "gpt-5",
        "--json",
      ]);

      expect(result.exitCode).toBe(0);
      const automation = v.parse(
        automationDetailResponseSchema,
        JSON.parse(result.stdout ?? ""),
      );
      expect(automation.execution).toMatchObject({
        mode: "agent",
        permissionMode: expected,
      });
      await harness.dispose();
    },
  );

  it("rejects an explicit mode the automation provider does not support", async () => {
    const { harness } = await bootAutomationsPlugin(["accept-edits", "full"]);
    const result = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "Unsupported auto",
      "--at",
      new Date(Date.now() + 60_000).toISOString(),
      "--prompt",
      "Summarize the inbox",
      "--provider",
      "codex",
      "--model",
      "gpt-5",
      "--permission-mode",
      "auto",
    ]);

    expect(result).toMatchObject({ exitCode: 1 });
    expect(result.stderr).toContain(
      "Permission mode auto is not supported by provider codex",
    );
    await harness.dispose();
  });

  it("updates agent execution in place through the CLI without resetting omitted fields", async () => {
    const { harness } = await bootAutomationsPlugin();
    const created = await createAgentAutomation(harness, {
      name: "Keep this identity",
      trigger: { triggerType: "schedule", cron: "0 9 * * *", timezone: "UTC" },
    });

    const environmentUpdate = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--prompt",
      "use the new workspace",
      "--permission-mode",
      "auto",
      "--environment",
      "/tmp/design-doctrine",
      "--json",
    ]);
    expect(environmentUpdate.exitCode).toBe(0);
    const environmentTargeted = v.parse(
      automationDetailResponseSchema,
      JSON.parse(environmentUpdate.stdout ?? ""),
    );
    expect(environmentTargeted).toMatchObject({
      id: created.id,
      name: "Keep this identity",
      trigger: { triggerType: "schedule", cron: "0 9 * * *", timezone: "UTC" },
      execution: {
        mode: "agent",
        prompt: "use the new workspace",
        providerId: "codex",
        model: "gpt-5",
        permissionMode: "auto",
        environment: {
          type: "host",
          hostId: "host_fake",
          workspace: { type: "unmanaged", path: "/tmp/design-doctrine" },
        },
      },
    });
    expect(environmentTargeted.execution).not.toHaveProperty("targetThreadId");

    const threadTargetUpdate = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--target-thread",
      THREAD_ID,
      "--json",
    ]);
    expect(threadTargetUpdate.exitCode).toBe(0);
    const threadTargeted = v.parse(
      automationDetailResponseSchema,
      JSON.parse(threadTargetUpdate.stdout ?? ""),
    );
    expect(threadTargeted.execution).toMatchObject({
      mode: "agent",
      targetThreadId: THREAD_ID,
      environment: {
        type: "host",
        hostId: "host_fake",
        workspace: { type: "unmanaged", path: "/tmp/design-doctrine" },
      },
    });

    const worktreeUpdate = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--new-environment",
      "worktree",
      "--base-branch",
      "release",
      "--json",
    ]);
    expect(worktreeUpdate.exitCode).toBe(0);
    const worktreeTargeted = v.parse(
      automationDetailResponseSchema,
      JSON.parse(worktreeUpdate.stdout ?? ""),
    );
    expect(worktreeTargeted.execution).toMatchObject({
      mode: "agent",
      providerId: "codex",
      model: "gpt-5",
      prompt: "use the new workspace",
      permissionMode: "auto",
      environment: {
        type: "host",
        hostId: "host_fake",
        workspace: {
          type: "managed-worktree",
          baseBranch: { kind: "named", name: "release" },
        },
      },
    });
    expect(worktreeTargeted.execution).not.toHaveProperty("targetThreadId");
    expect(
      v.parse(
        automationListResponseSchema,
        await harness.callRpc("automations_list", { projectId: PROJECT_ID }),
      ),
    ).toHaveLength(1);

    await harness.dispose();
  });

  it.each([
    {
      flags: ["--environment", "C:\\repo"],
      workspace: { type: "unmanaged", path: "C:\\repo" },
    },
    {
      flags: ["--new-environment", "worktree"],
      workspace: { type: "managed-worktree", baseBranch: { kind: "default" } },
    },
  ])(
    "runs $flags on the calling thread's machine",
    async ({ flags, workspace }) => {
      const { harness } = await bootAutomationsPlugin();
      try {
        harness.sdk.stub("threads.get", async ({ threadId }) => ({
          ...makeThreadResponse({ id: threadId }),
          environment: { hostId: "host_caller" },
        }));
        const result = await harness.runCli(
          [
            "create",
            "--project",
            PROJECT_ID,
            "--name",
            "Caller machine",
            "--in",
            "30m",
            "--prompt",
            "Check the build",
            "--provider",
            "codex",
            "--model",
            "gpt-5",
            ...flags,
            "--json",
          ],
          { threadId: THREAD_ID },
        );
        expect(result.exitCode).toBe(0);
        expect(
          v.parse(
            automationDetailResponseSchema,
            JSON.parse(result.stdout ?? ""),
          ).execution,
        ).toMatchObject({
          environment: { type: "host", hostId: "host_caller", workspace },
        });
      } finally {
        await harness.dispose();
      }
    },
  );

  it("requires --host for hostless new-worktree placement", async () => {
    const { harness } = await bootAutomationsPlugin();
    try {
      harness.sdk.stub("threads.get", async ({ threadId }) => ({
        ...makeThreadResponse({ id: threadId }),
        environment: null,
      }));
      const args = [
        "create",
        "--project",
        PROJECT_ID,
        "--name",
        "Hostless placement",
        "--in",
        "30m",
        "--prompt",
        "Check build",
        "--provider",
        "codex",
        "--model",
        "gpt-5",
        "--new-environment",
        "worktree",
      ];
      const missing = await harness.runCli(args, { threadId: THREAD_ID });
      expect(missing.exitCode).toBe(1);
      expect(missing.stderr).toContain("pass --host <machine>");
      harness.sdk.stub("hosts.list", async () => [
        { id: "host_test", name: "bee" },
      ]);
      const placed = await harness.runCli(
        [...args, "--host", "bee", "--json"],
        { threadId: THREAD_ID },
      );
      expect(placed.exitCode).toBe(0);
      expect(
        JSON.parse(placed.stdout ?? "{}").execution.environment,
      ).toMatchObject({
        hostId: "host_test",
        workspace: { type: "managed-worktree" },
      });
    } finally {
      await harness.dispose();
    }
  });

  it("rejects a date-only --at as ambiguous", async () => {
    const { harness } = await bootAutomationsPlugin();
    try {
      const result = await harness.runCli([
        "create",
        "--project",
        PROJECT_ID,
        "--name",
        "Date only",
        "--at",
        `${new Date().getFullYear() + 1}-01-01`,
        "--script",
        "echo ok",
      ]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("--at needs a time of day");
    } finally {
      await harness.dispose();
    }
  });

  it("accepts a long prompt and keeps the automation readable afterwards", async () => {
    const { harness } = await bootAutomationsPlugin();
    const created = await createAgentAutomation(harness);
    const longPrompt = "review every open pull request carefully. ".repeat(250);
    expect(longPrompt.length).toBeGreaterThan(8_000);

    const update = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--prompt",
      longPrompt,
      "--json",
    ]);
    expect(update.exitCode).toBe(0);
    expect(
      v.parse(automationDetailResponseSchema, JSON.parse(update.stdout ?? ""))
        .execution,
    ).toMatchObject({ mode: "agent", prompt: longPrompt });

    const listed = v.parse(
      automationListResponseSchema,
      await harness.callRpc("automations_list", { projectId: PROJECT_ID }),
    );
    expect(listed).toHaveLength(1);
    expect(
      v.parse(automationResponseSchema, listed[0]).execution,
    ).toMatchObject({
      prompt: longPrompt,
    });

    const shown = await harness.runCli([
      "show",
      created.id,
      "--project",
      PROJECT_ID,
      "--json",
    ]);
    expect(shown.exitCode).toBe(0);
    expect(
      v.parse(automationDetailResponseSchema, JSON.parse(shown.stdout ?? ""))
        .execution,
    ).toMatchObject({ prompt: longPrompt });

    const repaired = v.parse(
      automationDetailResponseSchema,
      await harness.callRpc("automations_update", {
        projectId: PROJECT_ID,
        automationId: created.id,
        agent: { prompt: "short again" },
      }),
    );
    expect(repaired.execution).toMatchObject({ prompt: "short again" });

    await harness.dispose();
  });

  it("does not persist a CLI create rejected by execution validation", async () => {
    const { harness } = await bootAutomationsPlugin();

    const result = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "Invalid empty prompt",
      "--in",
      "1h",
      "--prompt",
      "",
      "--provider",
      "codex",
      "--model",
      "gpt-5",
    ]);

    expect(result.exitCode).toBe(1);
    expect(
      v.parse(
        automationListResponseSchema,
        await harness.callRpc("automations_list", { projectId: PROJECT_ID }),
      ),
    ).toHaveLength(0);

    await harness.dispose();
  });

  it("lists degraded rows and repairs a desktop v0.40.0 failed create", async () => {
    const host = await bootAutomationsPlugin();
    const { harness } = host;
    await createAgentAutomation(harness, { name: "Hidden legacy row" });
    await createAgentAutomation(harness, { name: "Invalid stored row" });
    const healthy = await createAgentAutomation(harness, { name: "Healthy" });
    const database = host.bb.storage.database();
    database
      .prepare("UPDATE automations SET execution = ? WHERE name = ?")
      .run(
        JSON.stringify({ ...agentExecution(), prompt: "" }),
        "Hidden legacy row",
      );
    database
      .prepare("UPDATE automations SET execution = ? WHERE name = ?")
      .run("not json", "Invalid stored row");

    const listed = v.parse(
      automationListResponseSchema,
      await harness.callRpc("automations_list", { projectId: PROJECT_ID }),
    );
    const repairTarget = listed.find(
      (item) => "problem" in item && item.problem === "missing-agent-prompt",
    );
    const invalidTarget = listed.find(
      (item) => "problem" in item && item.problem === "invalid-stored-data",
    );
    expect(repairTarget).toMatchObject({
      name: "Hidden legacy row",
      projectId: PROJECT_ID,
      execution: expect.objectContaining({
        mode: "agent",
        prompt: "",
        providerId: "codex",
        model: "gpt-5",
      }),
    });
    expect(invalidTarget).toMatchObject({ name: "Invalid stored row" });
    expect(listed).toContainEqual(expect.objectContaining({ id: healthy.id }));
    expect(
      v.parse(
        automationsOverviewResponseSchema,
        await harness.callRpc("automations_overview"),
      ).automations,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ automation: repairTarget }),
        expect.objectContaining({ automation: invalidTarget }),
      ]),
    );

    const cliList = await harness.runCli(["list", "--project", PROJECT_ID]);
    expect(cliList).toMatchObject({ exitCode: 0 });
    expect(cliList.stdout).toContain("Prompt required");
    expect(cliList.stdout).toContain("Invalid data");
    const repairRow = cliList.stdout
      ?.split("\n")
      .find((line) => line.includes("Hidden legacy row"));
    expect(repairRow).toContain("yes");
    expect(repairRow).toContain("once at");
    expect(repairRow).toContain("human");

    if (
      repairTarget === undefined ||
      !("execution" in repairTarget) ||
      invalidTarget === undefined ||
      "execution" in invalidTarget
    ) {
      throw new Error("Expected degraded automation descriptors");
    }
    expect(
      await harness.callRpc("automations_get", {
        projectId: PROJECT_ID,
        automationId: repairTarget.id,
      }),
    ).toEqual(repairTarget);
    expect(
      await harness.callRpc("automations_get", {
        projectId: PROJECT_ID,
        automationId: invalidTarget.id,
      }),
    ).toEqual(invalidTarget);
    const cliShow = await harness.runCli([
      "show",
      repairTarget.id,
      "--project",
      PROJECT_ID,
    ]);
    expect(cliShow).toMatchObject({ exitCode: 0 });
    expect(cliShow.stdout).toContain("Status:    Prompt required");
    expect(cliShow.stdout).toContain("Enabled:   yes");
    expect(cliShow.stdout).toContain("Schedule:  once at");
    expect(cliShow.stdout?.endsWith("\n\n")).toBe(true);
    const rejectedLifecycleWrites = [
      ["automations_run", repairTarget.id, "it can run"],
      ["automations_pause", repairTarget.id, "it can be paused"],
      ["automations_resume", repairTarget.id, "it can be resumed"],
    ] as const;
    for (const [method, automationId, operation] of rejectedLifecycleWrites) {
      await expect(
        harness.callRpc(method, { projectId: PROJECT_ID, automationId }),
      ).rejects.toThrow(
        `Automation "Hidden legacy row" requires a prompt before ${operation}. Edit it and add a prompt first.`,
      );
    }
    await expect(
      harness.callRpc("automations_update", {
        projectId: PROJECT_ID,
        automationId: repairTarget.id,
        name: "Must not be persisted",
      }),
    ).rejects.toThrow(
      'Automation "Hidden legacy row" requires a prompt before other fields can be updated. Edit it and add a prompt first.',
    );
    await expect(
      harness.callRpc("automations_pause", {
        projectId: PROJECT_ID,
        automationId: invalidTarget.id,
      }),
    ).rejects.toThrow(
      'Automation "Invalid stored row" has invalid stored data and cannot be paused. Delete it and recreate it.',
    );
    await expect(
      harness.callRpc("automations_update", {
        projectId: PROJECT_ID,
        automationId: invalidTarget.id,
        name: "Must not be persisted either",
      }),
    ).rejects.toThrow(
      'Automation "Invalid stored row" has invalid stored data and cannot be updated. Delete it and recreate it.',
    );
    expect(
      database
        .prepare("SELECT name, enabled FROM automations WHERE id = ?")
        .get(repairTarget.id),
    ).toEqual({ name: "Hidden legacy row", enabled: 1 });

    const update = await harness.runCli([
      "update",
      repairTarget.id,
      "--project",
      PROJECT_ID,
      "--prompt",
      "repaired prompt",
    ]);
    expect(update.exitCode).toBe(0);
    expect(
      v.parse(
        automationListResponseSchema,
        await harness.callRpc("automations_list", { projectId: PROJECT_ID }),
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: repairTarget.id,
          execution: expect.objectContaining({ prompt: "repaired prompt" }),
        }),
        invalidTarget,
        expect.objectContaining({ id: healthy.id }),
      ]),
    );
    expect(
      v.parse(
        automationListResponseSchema,
        await harness.callRpc("automations_list", {
          projectId: MISSING_PROJECT_ID,
        }),
      ),
    ).toEqual([]);

    await harness.dispose();
  });

  it("preserves valid rows after rejected full and partial updates", async () => {
    const host = await bootAutomationsPlugin();
    const { harness } = host;
    const full = await createAgentAutomation(harness, { name: "Full" });
    const partial = await createAgentAutomation(harness, { name: "Partial" });

    const fullResult = await harness.runCli([
      "update",
      full.id,
      "--project",
      PROJECT_ID,
      "--prompt",
      "",
      "--provider",
      "codex",
      "--model",
      "gpt-5",
    ]);
    expect(fullResult.exitCode).toBe(1);

    const service = createAutomationService({
      threads: {
        send(): never {
          throw new Error("Unexpected thread send");
        },
        get() {
          throw new Error("Unexpected thread lookup");
        },
        spawn() {
          throw new Error("Unexpected thread creation");
        },
      },
      bb: host.bb as never,
      db: host.bb.storage.database(),
      pluginDataDir: "/tmp/bb-automations-test",
      scriptRuns: createScriptRunScope(),
    });
    await expect(
      service.update({
        projectId: PROJECT_ID,
        automationId: partial.id,
        agent: { prompt: "" },
      } as never),
    ).rejects.toThrow();

    for (const automationId of [full.id, partial.id]) {
      const unchanged = v.parse(
        automationDetailResponseSchema,
        await harness.callRpc("automations_get", {
          projectId: PROJECT_ID,
          automationId,
        }),
      );
      expect(unchanged.execution).toMatchObject({
        mode: "agent",
        prompt: "summarize the inbox",
      });
    }

    await harness.dispose();
  });

  it("rejects conflicting targets and invalid permission modes before updating", async () => {
    const { harness } = await bootAutomationsPlugin();
    const created = await createAgentAutomation(harness);

    const conflictingTargets = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--target-thread",
      THREAD_ID,
      "--environment",
      "/tmp/design-doctrine",
    ]);
    expect(conflictingTargets.exitCode).toBe(1);
    expect(conflictingTargets.stderr).toContain(
      "Cannot combine target options",
    );

    const invalidPermissionMode = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--permission-mode",
      "write",
    ]);
    expect(invalidPermissionMode.exitCode).toBe(1);
    expect(invalidPermissionMode.stderr).toContain(
      "invalid value 'write' for --permission-mode. Expected one of: accept-edits, auto, full",
    );

    await harness.dispose();
  });

  it("patches agent execution through RPC while preserving its environment", async () => {
    const { harness } = await bootAutomationsPlugin();
    const created = await createAgentAutomation(harness);

    const updated = v.parse(
      automationDetailResponseSchema,
      await harness.callRpc("automations_update", {
        projectId: PROJECT_ID,
        automationId: created.id,
        agent: {
          prompt: "updated by RPC",
          providerId: "claude",
          model: "claude-opus-5",
          reasoningLevel: "ultra",
          serviceTier: "fast",
          permissionMode: "full",
          target: { type: "target-thread", threadId: THREAD_ID },
        },
      }),
    );
    expect(updated).toMatchObject({
      id: created.id,
      execution: {
        mode: "agent",
        prompt: "updated by RPC",
        providerId: "claude",
        model: "claude-opus-5",
        reasoningLevel: "ultra",
        serviceTier: "fast",
        permissionMode: "full",
        environment: { type: "project-default" },
        targetThreadId: THREAD_ID,
      },
    });

    await expect(
      harness.callRpc("automations_update", {
        projectId: PROJECT_ID,
        automationId: created.id,
        agent: { permissionMode: "write" },
      }),
    ).rejects.toThrow();

    await harness.dispose();
  });

  it("rejects unsupported partial permission updates through RPC and CLI", async () => {
    const { harness } = await bootAutomationsPlugin(["accept-edits", "full"]);
    const created = await createAgentAutomation(harness);

    await expect(
      harness.callRpc("automations_update", {
        projectId: PROJECT_ID,
        automationId: created.id,
        execution: {
          ...agentExecution(),
          permissionMode: "auto",
        },
      }),
    ).rejects.toThrow(
      "Permission mode auto is not supported by provider codex.",
    );

    await expect(
      harness.callRpc("automations_update", {
        projectId: PROJECT_ID,
        automationId: created.id,
        agent: { permissionMode: "auto" },
      }),
    ).rejects.toThrow(
      "Permission mode auto is not supported by provider codex.",
    );

    const cliResult = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--permission-mode",
      "auto",
    ]);
    expect(cliResult.exitCode).toBe(1);
    expect(cliResult.stderr).toContain(
      "Permission mode auto is not supported by provider codex.",
    );

    const unchanged = v.parse(
      automationDetailResponseSchema,
      await harness.callRpc("automations_get", {
        projectId: PROJECT_ID,
        automationId: created.id,
      }),
    );
    expect(unchanged.execution).toMatchObject({
      mode: "agent",
      permissionMode: "accept-edits",
    });

    await harness.dispose();
  });

  it("validates permission updates against the automation target environment", async () => {
    const { harness } = await bootAutomationsPlugin(["accept-edits"], ["full"]);
    const created = await createAgentAutomation(harness);

    await expect(
      harness.callRpc("automations_update", {
        projectId: PROJECT_ID,
        automationId: created.id,
        agent: {
          permissionMode: "full",
          target: {
            type: "environment",
            environment: {
              type: "reuse",
              environmentId: "env_routed",
            },
          },
        },
      }),
    ).resolves.toMatchObject({
      execution: {
        mode: "agent",
        permissionMode: "full",
        environment: { type: "reuse", environmentId: "env_routed" },
      },
    });

    await harness.dispose();
  });

  it("validates permission modes against the target thread's routed provider", async () => {
    const { harness } = await bootAutomationsPlugin(
      ["accept-edits", "auto", "full"],
      ["accept-edits", "full"],
    );
    harness.sdk.stub("threads.get", async ({ threadId }) => ({
      ...makeThreadResponse({
        id: threadId,
        providerId: "codex",
        environmentId: "env_routed",
      }),
    }));
    const autoExecution = {
      ...agentExecution(THREAD_ID),
      permissionMode: "auto",
    };

    await expect(
      harness.callRpc("automations_create", {
        projectId: PROJECT_ID,
        name: "Routed target",
        enabled: true,
        trigger: oneShotTrigger(),
        execution: autoExecution,
        origin: "human",
      }),
    ).rejects.toThrow(
      "Permission mode auto is not supported by provider codex.",
    );

    const created = await createAgentAutomation(harness);
    await expect(
      harness.callRpc("automations_update", {
        projectId: PROJECT_ID,
        automationId: created.id,
        execution: autoExecution,
      }),
    ).rejects.toThrow(
      "Permission mode auto is not supported by provider codex.",
    );

    await harness.dispose();
  });

  it("dedupes manual runs through RPC idempotency keys", async () => {
    const { harness } = await bootAutomationsPlugin();
    const automation = await createAgentAutomation(harness);

    const first = v.parse(
      automationRunRpcResponseSchema,
      await harness.callRpc("automations_run", {
        projectId: PROJECT_ID,
        automationId: automation.id,
        idempotencyKey: "same-key",
      }),
    );
    const second = v.parse(
      automationRunRpcResponseSchema,
      await harness.callRpc("automations_run", {
        projectId: PROJECT_ID,
        automationId: automation.id,
        idempotencyKey: "same-key",
      }),
    );
    expect(second.run.id).toBe(first.run.id);
    expect(
      v.parse(
        automationRunListResponseSchema,
        await harness.callRpc("automations_runs", {
          projectId: PROJECT_ID,
          automationId: automation.id,
        }),
      ).runs,
    ).toHaveLength(1);

    await harness.dispose();
  });

  it("settles a run orphaned by a restart when the replacement plugin starts", async () => {
    const host = await bootAutomationsPlugin();
    const { harness } = host;
    const automation = await createAgentAutomation(harness);
    const started = v.parse(
      automationRunRpcResponseSchema,
      await harness.callRpc("automations_run", {
        projectId: PROJECT_ID,
        automationId: automation.id,
      }),
    );
    expect(started.run.status).toBe("running");

    const reloaded = await harness.reload(async (bb) => {
      await startPlugin(entry, { bb });
    });
    const service = reloaded.harness.runService("automation-sweep");
    await vi.waitFor(async () => {
      const runs = v.parse(
        automationRunListResponseSchema,
        await reloaded.harness.callRpc("automations_runs", {
          projectId: PROJECT_ID,
          automationId: automation.id,
        }),
      ).runs;
      expect(runs[0]).toMatchObject({
        id: started.run.id,
        status: "succeeded",
      });
    });
    service.controller.abort();
    await service.done;
    const next = v.parse(
      automationRunRpcResponseSchema,
      await reloaded.harness.callRpc("automations_run", {
        projectId: PROJECT_ID,
        automationId: automation.id,
      }),
    );
    expect(next.run.id).not.toBe(started.run.id);
    expect(next.run.status).toBe("running");

    await reloaded.harness.dispose();
  });

  it("discovers a late-enrolled server host before dispatching a project script", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const host = await bootAutomationsPlugin();
    const { harness } = host;
    const source = project();
    source.sources[0]!.path = dirname(host.bb.storage.database().name);
    harness.sdk.stub("projects.get", async () => source);
    const created = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "Late enrollment",
      "--in",
      "1m",
      "--script",
      "printf 'late enrollment OK'",
      "--interpreter",
      "sh",
      "--working-directory",
      "project",
      "--json",
    ]);
    expect(created.exitCode).toBe(0);
    const automation = v.parse(
      automationDetailResponseSchema,
      JSON.parse(created.stdout!),
    );
    let primaryHostId: string | null = null;
    harness.sdk.stub("system.config", () => ({ primaryHostId }));
    const initialCalls = harness.sdk.callsTo("system.config").length;
    const { completedRun, stop } = observeCompletedRun(host, automation.id);
    const service = harness.runService("automation-sweep");
    try {
      await vi.waitFor(() =>
        expect(harness.sdk.callsTo("system.config")).toHaveLength(
          initialCalls + 1,
        ),
      );
      primaryHostId = "host_fake";
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await completedRun).toMatchObject({
        status: "succeeded",
        output: expect.stringMatching(/(?:^|\n)late enrollment OK$/),
        exitCode: 0,
        error: null,
      });
      const calls = harness.sdk.callsTo("system.config").length;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(harness.sdk.callsTo("system.config")).toHaveLength(calls);
    } finally {
      service.controller.abort();
      await service.done;
      stop();
      await harness.dispose();
    }
  });

  it("points a script's bb calls at the server the plugin runs in", async () => {
    const host = await bootAutomationsPlugin(
      undefined,
      undefined,
      "http://127.0.0.1:48886",
    );
    const { harness } = host;
    const created = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "Server URL",
      "--in",
      "1h",
      "--script",
      'printf "%s" "$BB_SERVER_URL"',
      "--interpreter",
      "sh",
      "--working-directory",
      "automation-storage",
      "--json",
    ]);
    expect(created.exitCode).toBe(0);
    const automation = v.parse(
      automationDetailResponseSchema,
      JSON.parse(created.stdout!),
    );

    const { completedRun, stop } = observeCompletedRun(host, automation.id);
    try {
      const started = v.parse(
        automationRunRpcResponseSchema,
        await harness.callRpc("automations_run", {
          projectId: PROJECT_ID,
          automationId: automation.id,
        }),
      );
      expect(await completedRun).toMatchObject({
        id: started.run.id,
        status: "succeeded",
        output: expect.stringMatching(/(?:^|\n)http:\/\/127\.0\.0\.1:48886$/),
      });
    } finally {
      stop();
      await harness.dispose();
    }
  });

  it("dispatches a due agent automation from one sweep tick and closes it from thread.idle", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const host = await bootAutomationsPlugin();
    const { harness } = host;
    const automation = await createAgentAutomation(harness, {
      name: "Sweep",
      trigger: { triggerType: "schedule", cron: "* * * * *", timezone: "UTC" },
    });

    vi.setSystemTime(new Date("2026-01-01T00:01:05.000Z"));
    const service = harness.runService("automation-sweep");
    await vi.waitFor(() =>
      expect(harness.sdk.callsTo("threads.spawn")).toHaveLength(1),
    );
    service.controller.abort();
    await service.done;

    expect(harness.sdk.callsTo("threads.spawn")).toHaveLength(1);
    expect(harness.sdk.callsTo("threads.spawn")[0]?.[0]).toMatchObject({
      projectId: PROJECT_ID,
      prompt: `[bb automation due:${automation.id}]\n\nsummarize the inbox`,
      title: "Sweep",
      origin: "plugin",
      originPluginId: "automations",
    });
    const runningRuns = v.parse(
      automationRunListResponseSchema,
      await harness.callRpc("automations_runs", {
        projectId: PROJECT_ID,
        automationId: automation.id,
      }),
    ).runs;
    expect(runningRuns).toHaveLength(1);
    expect(runningRuns[0]).toMatchObject({
      automationId: automation.id,
      status: "running",
      threadId: "thr_spawned",
      trigger: "schedule",
    });

    await harness.emitThreadEvent("experimental_thread.settled", {
      outcome: "completed",
      thread: makeThreadResponse({ id: "thr_spawned", projectId: PROJECT_ID }),
      lastAssistantText: null,
    });
    const closedRuns = v.parse(
      automationRunListResponseSchema,
      await harness.callRpc("automations_runs", {
        projectId: PROJECT_ID,
        automationId: automation.id,
      }),
    ).runs;
    expect(closedRuns[0]).toMatchObject({
      status: "succeeded",
      threadId: "thr_spawned",
    });
    expect(signalKinds(host)).toEqual(
      expect.arrayContaining([
        "automations-changed",
        "automation-runs-changed",
      ]),
    );

    await harness.dispose();
  });

  it("leaves the other due automations for the next sweep when the plugin stops during a run start", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const { harness } = await bootAutomationsPlugin();
    const runAt = Date.parse("2026-01-01T00:01:00.000Z");
    const first = await createAgentAutomation(harness, {
      name: "First",
      trigger: { triggerType: "once", runAt },
    });
    const second = await createAgentAutomation(harness, {
      name: "Second",
      trigger: { triggerType: "once", runAt: runAt + 1_000 },
    });
    let finishSpawn: () => void = () => undefined;
    const spawnHeld = new Promise<void>((resolve) => {
      finishSpawn = resolve;
    });
    harness.sdk.stub("threads.spawn", async () => {
      await spawnHeld;
      return makeThreadResponse({ id: "thr_first", projectId: PROJECT_ID });
    });

    vi.setSystemTime(new Date("2026-01-01T00:01:05.000Z"));
    const stopped = harness.runService("automation-sweep");
    await vi.waitFor(() =>
      expect(harness.sdk.callsTo("threads.spawn")).toHaveLength(1),
    );
    stopped.controller.abort();
    finishSpawn();
    await stopped.done;

    const runs = [
      ...(await listRuns(harness, first.id)),
      ...(await listRuns(harness, second.id)),
    ];
    expect(runs).toEqual([
      expect.objectContaining({ status: "running", threadId: "thr_first" }),
    ]);

    harness.sdk.stub("threads.spawn", async () =>
      makeThreadResponse({ id: "thr_second", projectId: PROJECT_ID }),
    );
    const restarted = harness.runService("automation-sweep");
    await vi.waitFor(() =>
      expect(harness.sdk.callsTo("threads.spawn")).toHaveLength(2),
    );
    restarted.controller.abort();
    await restarted.done;
    expect(
      [
        ...(await listRuns(harness, first.id)),
        ...(await listRuns(harness, second.id)),
      ].map((run) => run.threadId),
    ).toEqual(["thr_first", "thr_second"]);
    await harness.dispose();
  });

  it("keeps a one-time automation due when the plugin stops during the target thread read", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const { harness } = await bootAutomationsPlugin();
    harness.sdk.stub("threads.get", async () =>
      makeThreadResponse({ id: THREAD_ID, projectId: PROJECT_ID }),
    );
    const automation = await createAgentAutomation(harness, {
      trigger: {
        triggerType: "once",
        runAt: Date.parse("2026-01-01T00:01:00.000Z"),
      },
      targetThreadId: THREAD_ID,
    });
    const readsBefore = harness.sdk.callsTo("threads.get").length;
    let abortRead: () => void = () => undefined;
    const readAborted = new Promise<void>((resolve) => {
      abortRead = resolve;
    });
    harness.sdk.stub("threads.get", async () => {
      await readAborted;
      throw new DOMException("This operation was aborted", "AbortError");
    });

    vi.setSystemTime(new Date("2026-01-01T00:01:05.000Z"));
    const stopped = harness.runService("automation-sweep");
    await vi.waitFor(() =>
      expect(harness.sdk.callsTo("threads.get").length).toBeGreaterThan(
        readsBefore,
      ),
    );
    stopped.controller.abort();
    abortRead();
    await stopped.done;
    expect(await listRuns(harness, automation.id)).toEqual([]);

    harness.sdk.stub("threads.get", async () =>
      makeThreadResponse({ id: THREAD_ID, projectId: PROJECT_ID }),
    );
    harness.sdk.stub("threads.send", async () => ({ ok: true }));
    const restarted = harness.runService("automation-sweep");
    await vi.waitFor(() =>
      expect(harness.sdk.callsTo("threads.send")).toHaveLength(1),
    );
    restarted.controller.abort();
    await restarted.done;
    expect(await listRuns(harness, automation.id)).toEqual([
      expect.objectContaining({ status: "running", threadId: THREAD_ID }),
    ]);
    await harness.dispose();
  });

  it("links a manual run to the thread that the server created during a reload", async () => {
    const { harness } = await bootAutomationsPlugin();
    const automation = await createAgentAutomation(harness);
    let finishSpawn: () => void = () => undefined;
    const spawnHeld = new Promise<void>((resolve) => {
      finishSpawn = resolve;
    });
    harness.sdk.stub("threads.spawn", async () => {
      await spawnHeld;
      return makeThreadResponse({ id: "thr_manual", projectId: PROJECT_ID });
    });
    await harness.callRpc("automations_run", {
      projectId: PROJECT_ID,
      automationId: automation.id,
    });
    await vi.waitFor(() =>
      expect(harness.sdk.callsTo("threads.spawn")).toHaveLength(1),
    );

    const reloading = harness.reload(async (bb) => {
      await startPlugin(entry, { bb });
    });
    setTimeout(finishSpawn, 50);
    const reloaded = await reloading;

    expect(await listRuns(reloaded.harness, automation.id)).toEqual([
      expect.objectContaining({ status: "running", threadId: "thr_manual" }),
    ]);
    await reloaded.harness.dispose();
  });

  const SETTLED_RUNS: Record<
    ThreadSettledEvent["outcome"],
    {
      event: (thread: ThreadSettledEvent["thread"]) => ThreadSettledEvent;
      run: Partial<AutomationRunResponse>;
    }
  > = {
    completed: {
      event: (thread) => ({
        outcome: "completed",
        thread,
        lastAssistantText: "done",
      }),
      run: { status: "succeeded", error: null, skipReason: null },
    },
    failed: {
      event: (thread) => ({
        outcome: "failed",
        thread,
        error: "HTTP 400: stub failure",
      }),
      run: { status: "failed", error: "HTTP 400: stub failure" },
    },
    cancelled: {
      event: (thread) => ({
        outcome: "cancelled",
        thread,
        entry: makeQueueEntry({
          threadId: thread.id,
          originPluginId: "automations",
        }),
      }),
      run: {
        status: "skipped",
        skipReason: "cancelled: its message was deleted before it ran",
      },
    },
    archived: {
      event: (thread) => ({ outcome: "archived", thread }),
      run: {
        status: "skipped",
        skipReason: "interrupted: thread thr_settled was archived",
      },
    },
    deleted: {
      event: (thread) => ({ outcome: "deleted", thread }),
      run: {
        status: "skipped",
        skipReason: "interrupted: thread thr_settled was deleted",
      },
    },
  };

  it.each(
    Object.entries(SETTLED_RUNS).flatMap(([outcome, expected]) =>
      (["before", "after"] as const).map((timing) => ({
        outcome,
        timing,
        expected,
      })),
    ),
  )(
    "closes an agent run when its thread settles as $outcome $timing spawn returns",
    async ({ timing, expected }) => {
      const host = await bootAutomationsPlugin();
      const { harness } = host;
      const automation = await createAgentAutomation(harness, {
        name: "Settled run",
      });
      let thread = makeThreadResponse({ id: "thr_settled" });
      harness.sdk.stub("threads.spawn", async () => {
        thread = makeThreadResponse({
          id: "thr_settled",
          projectId: PROJECT_ID,
          createdAt: Date.now(),
        });
        if (timing === "before") {
          void harness.emitThreadEvent(
            "experimental_thread.settled",
            expected.event(thread),
          );
          await new Promise((resolve) => setImmediate(resolve));
        }
        return thread;
      });

      await harness.callRpc("automations_run", {
        projectId: PROJECT_ID,
        automationId: automation.id,
      });
      if (timing === "after") {
        await vi.waitFor(async () => {
          expect(await listRuns(harness, automation.id)).toEqual([
            expect.objectContaining({ threadId: "thr_settled" }),
          ]);
        });
        await harness.emitThreadEvent(
          "experimental_thread.settled",
          expected.event(thread),
        );
      }

      await vi.waitFor(async () => {
        expect(await listRuns(harness, automation.id)).toEqual([
          expect.objectContaining({
            threadId: "thr_settled",
            ...expected.run,
          }),
        ]);
      });
      await harness.dispose();
    },
  );

  it("leaves its run open when another sender's queued message is cancelled", async () => {
    const host = await bootAutomationsPlugin();
    const { harness } = host;
    const automation = await createAgentAutomation(harness, {
      name: "Busy thread",
    });
    const thread = makeThreadResponse({
      id: "thr_settled",
      projectId: PROJECT_ID,
    });
    harness.sdk.stub("threads.spawn", async () => thread);
    await harness.callRpc("automations_run", {
      projectId: PROJECT_ID,
      automationId: automation.id,
    });
    await vi.waitFor(async () => {
      expect(await listRuns(harness, automation.id)).toEqual([
        expect.objectContaining({ threadId: "thr_settled" }),
      ]);
    });

    await harness.emitThreadEvent("experimental_thread.settled", {
      outcome: "cancelled",
      thread,
      entry: makeQueueEntry({ threadId: thread.id, originPluginId: null }),
    });

    expect(await listRuns(harness, automation.id)).toEqual([
      expect.objectContaining({ status: "running" }),
    ]);
    await harness.dispose();
  });

  async function failScheduledRun(
    harness: FakePluginHost["harness"],
    cron = "0 * * * *",
  ) {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const automation = await createAgentAutomation(harness, {
      name: "Morning brief",
      trigger: { triggerType: "schedule", cron, timezone: "UTC" },
    });
    vi.setSystemTime(new Date("2026-01-01T01:00:05.000Z"));
    const sweep = harness.runService("automation-sweep");
    await vi.waitFor(() =>
      expect(harness.sdk.callsTo("threads.spawn")).toHaveLength(1),
    );
    sweep.controller.abort();
    await sweep.done;
    await harness.emitThreadEvent("thread.failed", {
      thread: makeThreadResponse({ id: "thr_spawned", projectId: PROJECT_ID }),
      error: "Provider unavailable",
    });
    return automation;
  }

  async function bootWithProviderRetry() {
    const decision = vi.fn(
      async (_threadId: string): Promise<RetryDiagnostic | null> => null,
    );
    const { harness } = await bootAutomationsPlugin(
      undefined,
      undefined,
      undefined,
      [fakeService(ProviderRetry, { decision })],
    );
    return { harness, decision };
  }

  function stubFailedThread(
    harness: FakePluginHost["harness"],
    state: {
      status: "error" | "active" | "idle";
      queuedRetryReason: string | null;
      latestRequest: Record<string, unknown>;
      providerRetry: "absent" | { decidedRequestId: string | null };
      retryQueuedWithDecision?: boolean;
    },
    decision?: Awaited<ReturnType<typeof bootWithProviderRetry>>["decision"],
  ) {
    let decisionRead = false;
    harness.sdk.stub(
      "threads.get",
      async ({ threadId }: { threadId: string }) => ({
        ...makeThreadResponse({ id: threadId, projectId: PROJECT_ID }),
        archivedAt: null,
        deletedAt: null,
        status: state.status,
      }),
    );
    harness.sdk.stub(
      "threads.queue.list",
      async () =>
        (state.queuedRetryReason === null &&
        !(state.retryQueuedWithDecision === true && decisionRead)
          ? []
          : [
              {
                payload: {
                  kind: "retry",
                  retryOfTurnRequestId: FAILED_REQUEST_ID,
                  attempt: 2,
                  reason: state.queuedRetryReason ?? "Provider unavailable",
                },
              },
            ]) as never,
    );
    harness.sdk.stub(
      "threads.events.list",
      async () =>
        [
          {
            type: "client/turn/requested",
            data: { ...state.latestRequest, target: { kind: "thread-start" } },
          },
        ] as never,
    );
    const providerRetry = state.providerRetry;
    if (providerRetry === "absent") return;
    decision?.mockImplementation(async () => {
      decisionRead = true;
      return providerRetry.decidedRequestId === null
        ? null
        : {
            requestId: providerRetry.decidedRequestId,
            observedAt: Date.now(),
            availability: { kind: "not-routed" },
            decision:
              state.retryQueuedWithDecision === true
                ? {
                    kind: "retry",
                    reason: "Provider unavailable",
                    sendAt: Date.now(),
                  }
                : { kind: "decline", reason: "not-retryable" },
          };
    });
  }

  async function listRuns(
    harness: FakePluginHost["harness"],
    automationId: string,
  ) {
    return v.parse(
      automationRunListResponseSchema,
      await harness.callRpc("automations_runs", {
        projectId: PROJECT_ID,
        automationId,
      }),
    ).runs;
  }

  async function sweepAt(
    harness: FakePluginHost["harness"],
    at: string,
    until: () => Promise<void>,
  ) {
    vi.setSystemTime(new Date(at));
    const sweep = harness.runService("automation-sweep");
    await vi.waitFor(until);
    sweep.controller.abort();
    await sweep.done;
  }

  it.each([
    {
      name: "provider retry queued a retry",
      thread: {
        status: "error",
        queuedRetryReason: "Provider unavailable",
        latestRequest: { requestId: FAILED_REQUEST_ID },
        providerRetry: { decidedRequestId: null },
      },
      reRuns: false,
      reason: "a retry (Provider unavailable) is queued in thread thr_spawned",
    },
    {
      name: "core queued a restart resume",
      thread: {
        status: "error",
        queuedRetryReason: "bb restarted",
        latestRequest: { requestId: FAILED_REQUEST_ID },
        providerRetry: "absent",
      },
      reRuns: false,
      reason: "a retry (bb restarted) is queued in thread thr_spawned",
    },
    {
      name: "a retry already ran",
      thread: {
        status: "active",
        queuedRetryReason: null,
        latestRequest: {
          requestId: "creq_retry",
          retryOfRequestId: FAILED_REQUEST_ID,
          retryAttempt: 2,
        },
        providerRetry: { decidedRequestId: FAILED_REQUEST_ID },
      },
      reRuns: false,
      reason: "a retry of the failed turn ran in thread thr_spawned",
    },
    {
      name: "its retry lands mid-check",
      thread: {
        status: "error",
        queuedRetryReason: null,
        latestRequest: { requestId: FAILED_REQUEST_ID },
        providerRetry: { decidedRequestId: FAILED_REQUEST_ID },
        retryQueuedWithDecision: true,
      },
      reRuns: false,
      reason: "a retry (Provider unavailable) is queued in thread thr_spawned",
    },
    {
      name: "provider retry declined the failure",
      thread: {
        status: "error",
        queuedRetryReason: null,
        latestRequest: { requestId: FAILED_REQUEST_ID },
        providerRetry: { decidedRequestId: FAILED_REQUEST_ID },
      },
      reRuns: true,
      reason: null,
    },
    {
      name: "provider retry is not installed",
      thread: {
        status: "error",
        queuedRetryReason: null,
        latestRequest: { requestId: FAILED_REQUEST_ID },
        providerRetry: "absent",
      },
      reRuns: true,
      reason: null,
    },
  ] as const)(
    "hands a failed recurring run's retry over when $name",
    async ({ thread, reRuns, reason }) => {
      const { harness, decision } =
        thread.providerRetry === "absent"
          ? { ...(await bootAutomationsPlugin()), decision: undefined }
          : await bootWithProviderRetry();
      const automation = await failScheduledRun(harness);
      stubFailedThread(harness, thread, decision);

      await sweepAt(harness, "2026-01-01T01:00:40.000Z", async () => {
        expect(await listRuns(harness, automation.id)).toHaveLength(2);
      });
      const runs = await listRuns(harness, automation.id);

      expect(harness.sdk.callsTo("threads.spawn")).toHaveLength(reRuns ? 2 : 1);
      expect(runs.map((run) => run.status)).toEqual([
        reRuns ? "running" : "skipped",
        "failed",
      ]);
      if (reason !== null) {
        expect(runs[0]?.skipReason).toBe(
          `failed run ${runs[1]?.id} is not re-run: ${reason}`,
        );
        const after = v.parse(
          automationDetailResponseSchema,
          await harness.callRpc("automations_get", {
            projectId: PROJECT_ID,
            automationId: automation.id,
          }),
        );
        expect(after.nextRunAt).toBe(Date.parse("2026-01-01T02:00:00.000Z"));
      }
      await harness.dispose();
    },
  );

  it.each([
    {
      name: "runs its next occurrence after a retry of the failed turn ran",
      cron: "* * * * *",
      sweepAt: "2026-01-01T01:01:00.000Z",
      status: "idle",
      requests: [["creq_retry", FAILED_REQUEST_ID], [FAILED_REQUEST_ID]],
      queued: null,
      reRuns: true,
    },
    {
      name: "runs its next occurrence while a retry of the failed turn is queued",
      cron: "* * * * *",
      sweepAt: "2026-01-01T01:01:00.000Z",
      status: "error",
      requests: [[FAILED_REQUEST_ID]],
      queued: FAILED_REQUEST_ID,
      reRuns: true,
    },
    {
      name: "runs an occurrence that a late sweep takes together with the quick retry",
      cron: "0 * * * *",
      sweepAt: "2026-01-01T02:00:05.000Z",
      status: "idle",
      requests: [["creq_retry", FAILED_REQUEST_ID], [FAILED_REQUEST_ID]],
      queued: null,
      reRuns: true,
    },
    {
      name: "ignores a queued retry of another turn",
      cron: "0 * * * *",
      sweepAt: "2026-01-01T01:00:40.000Z",
      status: "idle",
      requests: [["creq_other"], [FAILED_REQUEST_ID]],
      queued: "creq_other",
      reRuns: true,
    },
    {
      name: "ignores a finished retry of another turn",
      cron: "0 * * * *",
      sweepAt: "2026-01-01T01:00:40.000Z",
      status: "idle",
      requests: [
        ["creq_other_retry", "creq_other"],
        ["creq_other"],
        [FAILED_REQUEST_ID],
      ],
      queued: null,
      reRuns: true,
    },
    {
      name: "finds its own retry behind a newer message",
      cron: "0 * * * *",
      sweepAt: "2026-01-01T01:00:40.000Z",
      status: "idle",
      requests: [
        ["creq_other"],
        ["creq_retry", FAILED_REQUEST_ID],
        [FAILED_REQUEST_ID],
      ],
      queued: null,
      reRuns: false,
    },
    {
      name: "does not take the failed retry itself for a newer one",
      cron: "0 * * * *",
      sweepAt: "2026-01-01T01:00:40.000Z",
      status: "idle",
      requests: [
        ["creq_other"],
        [FAILED_REQUEST_ID, "creq_first"],
        ["creq_first"],
      ],
      queued: null,
      reRuns: true,
    },
    {
      name: "follows the chain when a retry was the turn that failed",
      cron: "0 * * * *",
      sweepAt: "2026-01-01T01:00:40.000Z",
      status: "error",
      requests: [[FAILED_REQUEST_ID, "creq_first"], ["creq_first"]],
      queued: "creq_first",
      reRuns: false,
    },
  ] as const)(
    "gives a retry only its own quick retry: $name",
    async ({ cron, sweepAt: at, status, requests, queued, reRuns }) => {
      const { harness } = await bootAutomationsPlugin();
      const automation = await failScheduledRun(harness, cron);
      await harness.emitThreadEvent(
        "turn.failed",
        makeTurnFailedEvent({
          threadId: "thr_spawned",
          requestId: FAILED_REQUEST_ID,
        }),
      );
      stubFailedThread(harness, {
        status,
        queuedRetryReason: null,
        latestRequest: {},
        providerRetry: "absent",
      });
      harness.sdk.stub(
        "threads.events.list",
        async () =>
          requests.map(([requestId, retryOfRequestId]) => ({
            type: "client/turn/requested",
            data: {
              requestId,
              ...(retryOfRequestId && { retryOfRequestId, retryAttempt: 2 }),
            },
          })) as never,
      );
      if (queued !== null)
        harness.sdk.stub(
          "threads.queue.list",
          async () =>
            [
              {
                payload: {
                  kind: "retry",
                  retryOfTurnRequestId: queued,
                  attempt: 2,
                  reason: "Provider unavailable",
                },
              },
            ] as never,
        );

      await sweepAt(harness, at, async () => {
        expect(await listRuns(harness, automation.id)).toHaveLength(2);
      });
      expect(
        (await listRuns(harness, automation.id)).map((run) => run.status),
      ).toEqual([reRuns ? "running" : "skipped", "failed"]);
      expect(harness.sdk.callsTo("threads.spawn")).toHaveLength(reRuns ? 2 : 1);
      await harness.dispose();
    },
  );

  it("reads provider retry's decision once per sweep and waits for it", async () => {
    const { harness, decision } = await bootWithProviderRetry();
    const automation = await failScheduledRun(harness);
    stubFailedThread(
      harness,
      {
        status: "error",
        queuedRetryReason: null,
        latestRequest: { requestId: FAILED_REQUEST_ID },
        providerRetry: { decidedRequestId: null },
      },
      decision,
    );
    await sweepAt(harness, "2026-01-01T01:00:40.000Z", async () => {
      expect(decision).toHaveBeenCalledWith("thr_spawned", expect.anything());
    });
    expect(decision).toHaveBeenCalledTimes(1);
    expect(harness.sdk.callsTo("plugins.callRpc")).toHaveLength(0);
    expect(await listRuns(harness, automation.id)).toHaveLength(1);
    await harness.dispose();
  });

  it.each(["error", "timeout"])(
    "keeps the failed-run grace period on a decision %s without a second read",
    async (failure) => {
      const { harness, decision } = await bootWithProviderRetry();
      const automation = await failScheduledRun(harness);
      stubFailedThread(harness, {
        status: "error",
        queuedRetryReason: null,
        latestRequest: { requestId: FAILED_REQUEST_ID },
        providerRetry: { decidedRequestId: FAILED_REQUEST_ID },
      });
      decision.mockImplementation(async () => {
        if (failure === "error") throw new Error("read failed");
        return new Promise<never>(() => {});
      });
      const timeout = vi
        .spyOn(AbortSignal, "timeout")
        .mockImplementation((ms) => {
          const controller = new AbortController();
          setTimeout(() => controller.abort(), ms);
          return controller.signal;
        });
      onTestFinished(() => timeout.mockRestore());
      for (const [i, at] of ["01:00:40", "01:01:10"].entries()) {
        vi.setSystemTime(new Date("2026-01-01T" + at + ".000Z"));
        const sweep = harness.runService("automation-sweep");
        await vi.waitFor(() => expect(decision).toHaveBeenCalledTimes(i + 1));
        if (failure === "timeout") await vi.advanceTimersByTimeAsync(5_000);
        sweep.controller.abort();
        await sweep.done;
        expect(await listRuns(harness, automation.id)).toHaveLength(i + 1);
      }
      expect(harness.sdk.callsTo("plugins.callRpc")).toHaveLength(0);
      await harness.dispose();
    },
  );

  it("waits for provider retry to decide on the failed turn before re-running it", async () => {
    const { harness, decision } = await bootWithProviderRetry();
    const automation = await failScheduledRun(harness);
    const undecided = {
      status: "error",
      queuedRetryReason: null,
      latestRequest: { requestId: FAILED_REQUEST_ID },
      providerRetry: { decidedRequestId: null },
    } as const;
    stubFailedThread(harness, undecided, decision);

    await sweepAt(harness, "2026-01-01T01:00:40.000Z", async () => {
      expect(decision).toHaveBeenCalledTimes(1);
    });
    expect(
      (await listRuns(harness, automation.id)).map((run) => run.status),
    ).toEqual(["failed"]);

    stubFailedThread(
      harness,
      {
        ...undecided,
        queuedRetryReason: "Provider unavailable",
      },
      decision,
    );
    await sweepAt(harness, "2026-01-01T01:00:50.000Z", async () => {
      expect(await listRuns(harness, automation.id)).toHaveLength(2);
    });
    expect(
      (await listRuns(harness, automation.id)).map((run) => run.status),
    ).toEqual(["skipped", "failed"]);
    expect(harness.sdk.callsTo("threads.spawn")).toHaveLength(1);
    await harness.dispose();
  });

  it("re-runs a failed recurring run once provider retry has not decided for a minute", async () => {
    const { harness, decision } = await bootWithProviderRetry();
    const automation = await failScheduledRun(harness);
    stubFailedThread(
      harness,
      {
        status: "error",
        queuedRetryReason: null,
        latestRequest: { requestId: FAILED_REQUEST_ID },
        providerRetry: { decidedRequestId: null },
      },
      decision,
    );

    await sweepAt(harness, "2026-01-01T01:01:10.000Z", async () => {
      expect(harness.sdk.callsTo("threads.spawn")).toHaveLength(2);
    });
    const runs = await listRuns(harness, automation.id);

    expect(runs.map((run) => run.status)).toEqual(["running", "failed"]);
    expect(harness.sdk.callsTo("threads.spawn")).toHaveLength(2);
    await harness.dispose();
  });

  it("waits while provider retry's decision cannot be read, then re-runs after a minute", async () => {
    const { harness, decision } = await bootWithProviderRetry();
    const automation = await failScheduledRun(harness);
    stubFailedThread(
      harness,
      {
        status: "error",
        queuedRetryReason: null,
        latestRequest: { requestId: FAILED_REQUEST_ID },
        providerRetry: { decidedRequestId: null },
      },
      decision,
    );
    decision.mockImplementation(async () => {
      throw new Error("The operation was aborted due to timeout");
    });

    await sweepAt(harness, "2026-01-01T01:00:40.000Z", async () => {
      expect(decision).toHaveBeenCalledTimes(1);
    });
    expect(
      (await listRuns(harness, automation.id)).map((run) => run.status),
    ).toEqual(["failed"]);
    expect(harness.sdk.callsTo("threads.spawn")).toHaveLength(1);

    await sweepAt(harness, "2026-01-01T01:01:10.000Z", async () => {
      expect(harness.sdk.callsTo("threads.spawn")).toHaveLength(2);
    });
    expect(
      (await listRuns(harness, automation.id)).map((run) => run.status),
    ).toEqual(["running", "failed"]);
    await harness.dispose();
  });

  it("disables automations targeting a deleted thread", async () => {
    const { harness } = await bootAutomationsPlugin();
    const automation = await createAgentAutomation(harness, {
      name: "Thread target",
      targetThreadId: THREAD_ID,
    });

    await harness.emitThreadEvent("experimental_thread.settled", {
      outcome: "deleted",
      thread: makeThreadResponse({
        id: THREAD_ID,
        projectId: PROJECT_ID,
        deletedAt: Date.now(),
      }),
    });

    const disabled = v.parse(
      automationDetailResponseSchema,
      await harness.callRpc("automations_get", {
        projectId: PROJECT_ID,
        automationId: automation.id,
      }),
    );
    expect(disabled).toMatchObject({
      enabled: false,
      nextRunAt: null,
      lastError: "Target thread thr_target was deleted",
    });

    await harness.dispose();
  });

  it("dispose aborts the sweep service and poisons stale bb handles", async () => {
    const { bb, harness } = await bootAutomationsPlugin();
    const service = harness.runService("automation-sweep");

    await harness.dispose();
    await service.done;
    await expect(bb.storage.kv.get("after-dispose")).rejects.toThrow(
      PluginContextStaleError,
    );
  });
});
