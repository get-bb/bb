import { experimental_BbHttpError } from "@get-bb/plugin-sdk";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type Db,
  deleteTerminalRuns,
  getCall,
  getRun,
  getRunRequired,
  listExpiredTerminalRuns,
  markNotificationSent,
  migrations,
  ownWorker,
} from "./data.js";
import { followRetryDecisions, type ReadDecision } from "./retry-handoff.js";
import { definePlugin, testFactory } from "@get-bb/plugin-sdk/next";
import entry from "./server.js";
const plugin = testFactory(entry);
import {
  createWorkflowService,
  formatWorkflowNotification,
  isRetryableProviderFailure,
} from "./service.js";
import {
  DEFAULT_WORKFLOW_SETTINGS,
  type WorkflowSettings,
} from "./settings.js";

async function eventually(
  assertion: () => void | Promise<void>,
  timeoutMs = 4_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      await assertion();
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

function source(body: string, name = "policy-test"): string {
  return `export const meta = {
    name: ${JSON.stringify(name)},
    description: "Service policy test",
  };
  ${body}`;
}

function model() {
  return {
    id: "gpt-test",
    model: "gpt-test",
    displayName: "GPT Test",
    description: "test",
    reasoningDiscovery: "known" as const,
    supportedReasoningEfforts: [
      { reasoningEffort: "medium", description: "test" },
    ],
    defaultReasoningEffort: "medium",
    isDefault: true,
  };
}

type ModelsArgs = { selectedModel?: string; signal?: AbortSignal } | undefined;

interface WorkerState {
  status: "active" | "idle" | "error";
  output: string | null;
  deleted: boolean;
}

function setup(
  settings: WorkflowSettings = DEFAULT_WORKFLOW_SETTINGS,
  files: Record<string, string> = {},
) {
  let childCount = 0;
  let originDeleted = false;
  let originArchived = false;
  const workers = new Map<string, WorkerState>();
  const archived: string[] = [];
  const archiveFailures = new Set<string>();
  const { bb, harness } = createFakePluginHost({
    pluginId: "workflows",
    sdk: {
      threads: {
        get: async ({ threadId }) => {
          if (threadId === "origin") {
            if (originDeleted) {
              throw new experimental_BbHttpError({
                status: 404,
                code: "thread_not_found",
                message: "Thread not found",
                body: null,
              });
            }
            return {
              id: threadId,
              environmentId: "environment-1",
              providerId: "codex",
              status: "idle",
              archivedAt: originArchived ? Date.now() : null,
            } as never;
          }
          const worker = workers.get(threadId);
          if (worker?.deleted) {
            throw new experimental_BbHttpError({
              status: 404,
              code: "thread_not_found",
              message: "Thread not found",
              body: null,
            });
          }
          return {
            id: threadId,
            environmentId: "environment-1",
            providerId: "codex",
            status: worker?.status ?? "active",
            archivedAt: null,
            deletedAt: null,
          } as never;
        },
        list: async () => [],
        output: async ({ threadId }) => ({
          output: workers.get(threadId)?.output ?? null,
        }),
        defaultExecutionOptions: async () => ({
          model: "gpt-test",
          reasoningLevel: "medium",
          permissionMode: "full",
          serviceTier: "default",
          source: "default",
        }),
        spawn: async (args) => {
          expect(args.lifecycleOwnerThreadId).toBe("origin");
          childCount += 1;
          const id = `child-${childCount}`;
          workers.set(id, { status: "active", output: null, deleted: false });
          return { id } as never;
        },
        send: async () => ({ ok: true }),
        stop: async () => ({ ok: true }),
        queue: { list: async () => [] },
        events: { list: async () => [] },
        archive: async ({ threadId }) => {
          if (archiveFailures.has(threadId)) {
            throw new Error("Host unavailable");
          }
          archived.push(threadId);
          return { ok: true } as never;
        },
      },
      plugins: { experimental_discoverRpc: async () => [] },
      providers: {
        list: async () => [
          {
            id: "codex",
            displayName: "Codex",
            logoUrl: null,
            available: true,
            capabilities: {
              supportsThreadArchive: true,
              supportsThreadRename: true,
              supportsServiceTier: true,
              supportsNativeUserQuestion: false,
              supportsFork: true,
              permissionModes: ["full"],
            },
            composerActions: [],
          },
        ],
        models: async () => ({
          providers: [],
          models: [model()],
          selectedOnlyModels: [],
          modelLoadError: null,
        }),
      },
      environments: {
        get: async () =>
          ({
            id: "environment-1",
            projectId: "project-test",
            hostId: "host-1",
            path: "/workspace",
          }) as never,
      },
      files: {
        read: async ({ path }) => {
          const content = files[path];
          if (content === undefined)
            throw new Error(`Missing test file ${path}`);
          return {
            content,
            contentEncoding: "utf8",
            sizeBytes: Buffer.byteLength(content),
          } as never;
        },
      },
    },
  });
  const db = bb.storage.database();
  bb.storage.migrate(db, migrations);
  let read!: ReadDecision;
  const installed = testFactory(
    definePlugin({
      apply(ctx) {
        read = followRetryDecisions(ctx);
      },
    }),
  )(bb);
  const context = {
    readDecision: async (threadId: string) => {
      await installed;
      return read(threadId);
    },
    legacy: bb,
    pluginId: bb.pluginId,
    providers: bb.sdk.providers,
  };
  const service = createWorkflowService(context, db, settings);

  async function start(workflowSource: string) {
    return service.start({
      projectId: "project-test",
      originThreadId: "origin",
      source: workflowSource,
      args: null,
      resumedFromRunId: null,
    });
  }

  return {
    context,
    bb,
    db,
    harness,
    service,
    workers,
    start,
    archived,
    failArchive: (threadId: string) => archiveFailures.add(threadId),
    allowArchive: (threadId: string) => archiveFailures.delete(threadId),
    archiveOrigin: () => {
      originArchived = true;
    },
    childCount: () => childCount,
    deleteOrigin: () => {
      originDeleted = true;
    },
  };
}

function expiredRunWithWorkers(
  db: Db,
  runId: string,
  threadIds: readonly string[],
): string {
  const finishedAt = Date.now() - 3 * 86_400_000;
  db.prepare(
    `INSERT INTO workflow_runs (
      id, project_id, origin_thread_id, environment_id, origin_provider,
      origin_model, origin_reasoning_level, origin_permission_mode,
      name, source, source_hash, args_json, settings_json, status,
      resumed_from_run_id, result_json, notification_sent, created_at,
      started_at, finished_at
    ) VALUES (?, 'project-test', 'origin', 'environment-1', 'codex',
      'gpt-test', 'medium', 'full', 'sweep', 'source', ?, 'null', ?,
      'succeeded', NULL, 'null', 1, ?, ?, ?)`,
  ).run(
    runId,
    runId,
    JSON.stringify({ ...DEFAULT_WORKFLOW_SETTINGS, retentionDays: 1 }),
    finishedAt,
    finishedAt,
    finishedAt,
  );
  threadIds.forEach((threadId, index) => {
    ownWorker(db, threadId, runId, `${runId}-call-${index}`, "origin");
    db.prepare(
      `INSERT INTO workflow_calls (
        id, run_id, call_index, cache_key, prompt, options_json,
        resolved_provider, resolved_model, resolved_reasoning_level,
        resolved_permission_mode, status, child_thread_id, created_at
      ) VALUES (?, ?, ?, ?, 'prompt', '{}', 'codex', 'gpt-test', 'medium',
        'full', 'succeeded', ?, ?)`,
    ).run(
      `${runId}-call-${index}`,
      runId,
      index,
      `${runId}-key-${index}`,
      threadId,
      finishedAt,
    );
  });
  return runId;
}

describe("workflow service policy integration", () => {
  const harnesses: Array<ReturnType<typeof setup>["harness"]> = [];

  afterEach(async () => {
    await Promise.all(harnesses.map((harness) => harness.dispose()));
    harnesses.length = 0;
  });

  it.each([
    {
      discovery: "known",
      efforts: [],
      parent: "medium",
      requested: null,
      resolved: "medium",
    },
    {
      discovery: "known",
      efforts: [],
      parent: "high",
      requested: null,
      resolved: "medium",
    },
    {
      discovery: "unknown",
      efforts: [],
      parent: "high",
      requested: null,
      resolved: "medium",
    },
    {
      discovery: "known",
      efforts: ["low", "medium"],
      parent: "low",
      requested: null,
      resolved: "low",
    },
    {
      discovery: "known",
      efforts: ["low", "medium"],
      parent: "xhigh",
      requested: null,
      resolved: "medium",
    },
    {
      discovery: "known",
      efforts: [],
      parent: "medium",
      requested: "medium",
      resolved: "medium",
    },
    {
      discovery: "known",
      efforts: [],
      parent: "medium",
      requested: "high",
      resolved: null,
    },
    {
      discovery: "unknown",
      efforts: [],
      parent: "medium",
      requested: "medium",
      resolved: null,
    },
    {
      discovery: "known",
      efforts: ["low", "medium"],
      parent: "medium",
      requested: "xhigh",
      resolved: null,
    },
  ] as const)(
    "resolves reasoning: $discovery/$efforts parent=$parent requested=$requested",
    async ({ discovery, efforts, parent, requested, resolved }) => {
      const test = setup();
      harnesses.push(test.harness);
      test.harness.sdk.stub("providers.models", async () => ({
        providers: [],
        models: [
          {
            ...model(),
            reasoningDiscovery: discovery,
            supportedReasoningEfforts: efforts.map((reasoningEffort) => ({
              reasoningEffort,
              description: "test",
            })),
          },
        ],
        selectedOnlyModels: [],
        modelLoadError: null,
      }));
      test.harness.sdk.stub("threads.defaultExecutionOptions", async () => ({
        model: "gpt-test",
        reasoningLevel: parent,
        permissionMode: "full",
        serviceTier: "default",
        source: "default",
      }));
      const run = await test.start(
        source(
          requested === null
            ? 'return await agent("review");'
            : `return await agent("review", { provider: "codex", model: "gpt-test", reasoningLevel: "${requested}" });`,
        ),
      );
      const controller = new AbortController();
      const worker = test.service.runWorker(controller.signal);
      try {
        if (resolved === null) {
          await eventually(() =>
            expect(getRunRequired(test.db, run.id).status).toBe("failed"),
          );
          expect(getRunRequired(test.db, run.id).error).toContain(
            discovery === "unknown"
              ? `Could not verify reasoning level "${requested}" for codex/gpt-test`
              : `Reasoning level "${requested}" is not supported by codex/gpt-test`,
          );
          expect(
            test.harness.sdk
              .callsTo("providers.models")
              .map(([args]) => (args as ModelsArgs)?.selectedModel),
          ).toEqual(["gpt-test"]);
          expect(test.childCount()).toBe(0);
          expect(getCall(test.db, run.id, 0)).toBeNull();
          return;
        }
        await eventually(() => {
          expect(getRunRequired(test.db, run.id).error).toBeNull();
          expect(test.childCount()).toBe(1);
        });
        expect(test.harness.sdk.callsTo("threads.spawn")[0]?.[0]).toMatchObject(
          {
            providerId: "codex",
            model: "gpt-test",
            reasoningLevel: resolved,
          },
        );
        expect(getCall(test.db, run.id, 0)).toMatchObject({
          resolvedReasoningLevel: resolved,
        });
        test.service.onThreadIdle("child-1", "completed");
        await eventually(() =>
          expect(getRunRequired(test.db, run.id).status).toBe("succeeded"),
        );
      } finally {
        controller.abort();
        await worker;
      }
    },
  );

  it.each([
    { parent: "medium", requested: "high", resolved: "high" },
    { parent: "high", requested: null, resolved: "high" },
  ] as const)(
    "discovers reasoning for an unknown model: parent=$parent requested=$requested",
    async ({ parent, requested, resolved }) => {
      const test = setup();
      harnesses.push(test.harness);
      test.harness.sdk.stub("providers.models", async (args: ModelsArgs) => ({
        providers: [],
        models: [
          args?.selectedModel === "gpt-test"
            ? {
                ...model(),
                supportedReasoningEfforts: ["low", "medium", "high"].map(
                  (reasoningEffort) => ({
                    reasoningEffort,
                    description: "test",
                  }),
                ),
              }
            : {
                ...model(),
                reasoningDiscovery: "unknown" as const,
                supportedReasoningEfforts: [],
              },
        ],
        selectedOnlyModels: [],
        modelLoadError: null,
      }));
      test.harness.sdk.stub("threads.defaultExecutionOptions", async () => ({
        model: "gpt-test",
        reasoningLevel: parent,
        permissionMode: "full",
        serviceTier: "default",
        source: "default",
      }));
      const run = await test.start(
        source(
          requested === null
            ? 'return await agent("review");'
            : `return await agent("review", { provider: "codex", model: "gpt-test", reasoningLevel: "${requested}" });`,
        ),
      );
      const controller = new AbortController();
      const worker = test.service.runWorker(controller.signal);
      try {
        await eventually(() => {
          expect(getRunRequired(test.db, run.id).error).toBeNull();
          expect(test.childCount()).toBe(1);
        });
        expect(test.harness.sdk.callsTo("threads.spawn")[0]?.[0]).toMatchObject(
          { model: "gpt-test", reasoningLevel: resolved },
        );
        expect(
          test.harness.sdk
            .callsTo("providers.models")
            .map(([args]) => (args as ModelsArgs)?.selectedModel),
        ).toEqual(["gpt-test"]);
        test.service.onThreadIdle("child-1", "completed");
        await eventually(() =>
          expect(getRunRequired(test.db, run.id).status).toBe("succeeded"),
        );
      } finally {
        controller.abort();
        await worker;
      }
    },
  );

  it("aborts the model catalog request when the run is stopped", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const discoverySignals: AbortSignal[] = [];
    test.harness.sdk.stub("providers.models", async (args: ModelsArgs) => {
      const signal = args?.signal;
      if (signal === undefined) throw new Error("Missing discovery signal");
      discoverySignals.push(signal);
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      });
    });
    const run = await test.start(
      source(
        'return await agent("review", { provider: "codex", model: "gpt-test", reasoningLevel: "high" });',
      ),
    );
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    try {
      await eventually(() => expect(discoverySignals).toHaveLength(1));
      await expect(test.service.stop(run.id)).resolves.toBe(true);
      await eventually(() => {
        expect(discoverySignals[0]?.aborted).toBe(true);
        expect(getRunRequired(test.db, run.id).status).toBe("cancelled");
      });
      expect(test.childCount()).toBe(0);
    } finally {
      controller.abort();
      await worker;
    }
  });

  it("applies live settings to future run snapshots without mutating existing runs", async () => {
    const initial = {
      maxActiveRuns: 1,
      maxConcurrentAgents: 2,
      maxAgentCalls: 3,
      totalRunTimeoutMs: 120_000,
      retentionDays: 7,
      maxNotificationBytes: 2048,
    };
    const { bb, harness } = createFakePluginHost({
      pluginId: "workflows",
      agentSkillIds: ["workflows"],
      settings: initial,
      sdk: {
        threads: {
          get: async () =>
            ({
              id: "thread-test",
              environmentId: "environment-1",
              providerId: "codex",
            }) as never,
          defaultExecutionOptions: async () => ({
            model: "gpt-test",
            reasoningLevel: "medium",
            permissionMode: "full",
            serviceTier: "default",
            source: "default",
          }),
        },
      },
    });
    harnesses.push(harness);
    await plugin(bb);
    expect(harness.registrations.settingsDescriptors).not.toEqual({});

    const first = JSON.parse(
      (await harness.callAgentTool("bb_workflow_run", {
        script: source("return null;", "settings-one"),
      })) as string,
    ) as { runId: string };
    const next = {
      maxActiveRuns: 2,
      maxConcurrentAgents: 4,
      maxAgentCalls: 8,
      totalRunTimeoutMs: 180_000,
      retentionDays: 14,
      maxNotificationBytes: 4096,
    };
    await harness.setSettings(next);
    const second = JSON.parse(
      (await harness.callAgentTool("bb_workflow_run", {
        script: source("return null;", "settings-two"),
      })) as string,
    ) as { runId: string };

    const cliContext = {
      threadId: "thread-test",
      projectId: "project-test",
    };
    const firstStatusResult = await harness.runCli(
      ["status", first.runId],
      cliContext,
    );
    const secondStatusResult = await harness.runCli(
      ["status", second.runId],
      cliContext,
    );
    expect(firstStatusResult).toMatchObject({ exitCode: 0 });
    expect(secondStatusResult).toMatchObject({ exitCode: 0 });
    const firstStatus = JSON.parse(firstStatusResult.stdout!) as {
      settings: Record<string, number>;
    };
    const secondStatus = JSON.parse(secondStatusResult.stdout!) as {
      settings: Record<string, number>;
    };
    expect(firstStatus.settings).toEqual(initial);
    expect(secondStatus.settings).toEqual(next);
  });

  it("resolves named and path children on the origin host", async () => {
    const named = source("return { kind: 'named', args };", "named-child");
    const path = source("return { kind: 'path', args };", "path-child");
    const test = setup(DEFAULT_WORKFLOW_SETTINGS, {
      "/workspace/.bb/workflows/named-child.js": named,
      "/workspace/child.js": path,
    });
    harnesses.push(test.harness);
    const run = await test.start(
      source(
        `return [
          await workflow("named-child", { value: 1 }),
          await workflow({ scriptPath: "child.js" }, { value: 2 }),
        ];`,
        "nested-source-modes",
      ),
    );
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    await eventually(() =>
      expect(getRunRequired(test.db, run.id)).toMatchObject({
        status: "succeeded",
        resultJson:
          '[{"kind":"named","args":{"value":1}},{"kind":"path","args":{"value":2}}]',
      }),
    );
    expect(test.harness.sdk.callsTo("files.read")).toEqual([
      [
        {
          hostId: "host-1",
          path: "/workspace/.bb/workflows/named-child.js",
          rootPath: "/workspace",
        },
      ],
      [
        {
          hostId: "host-1",
          path: "/workspace/child.js",
          rootPath: "/workspace",
        },
      ],
    ]);
    controller.abort();
    await worker;
  });

  it("cancels queued workflows when their origin was deleted while offline", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const run = await test.start(source(`return await agent("never launch");`));
    test.deleteOrigin();
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    try {
      await eventually(() =>
        expect(getRunRequired(test.db, run.id)).toMatchObject({
          status: "cancelled",
          notificationOutcome: "abandoned",
        }),
      );
      expect(test.childCount()).toBe(0);
    } finally {
      controller.abort();
      await worker;
    }
  });

  it("serializes parallel nested preparation but launches child agents concurrently", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const reads: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const children: Record<string, string> = {
      "/workspace/.bb/workflows/first.js": source(
        `return await agent("first-agent");`,
        "first",
      ),
      "/workspace/.bb/workflows/second.js": source(
        `return await agent("second-agent");`,
        "second",
      ),
    };
    test.harness.sdk.stub("files.read", (async ({ path }: { path: string }) => {
      reads.push(path);
      if (path.endsWith("/first.js")) await firstGate;
      const content = children[path];
      if (content === undefined) throw new Error(`missing ${path}`);
      return {
        content,
        contentEncoding: "utf8",
        sizeBytes: Buffer.byteLength(content),
      };
    }) as never);
    const run = await test.start(
      source(
        `return await parallel([
        () => workflow("first"),
        () => workflow("second"),
      ]);`,
        "nested-order",
      ),
    );
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    await eventually(() => expect(reads).toHaveLength(1));
    expect(reads[0]).toContain("first.js");
    expect(test.childCount()).toBe(0);
    releaseFirst?.();
    await eventually(() => {
      expect(reads.map((path) => path.split("/").at(-1))).toEqual([
        "first.js",
        "second.js",
      ]);
      expect(test.childCount()).toBe(2);
    });
    expect(getCall(test.db, run.id, 0)?.prompt).toBe("first-agent");
    expect(getCall(test.db, run.id, 1)?.prompt).toBe("second-agent");
    test.service.onThreadIdle("child-2", "second");
    test.service.onThreadIdle("child-1", "first");
    await eventually(() =>
      expect(getRunRequired(test.db, run.id).status).toBe("succeeded"),
    );
    controller.abort();
    await worker;
  });

  it("recovers nested launch ordering after failure and queues inline with path sources", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const reads: string[] = [];
    let releaseMissing: (() => void) | undefined;
    const missingGate = new Promise<void>((resolve) => {
      releaseMissing = resolve;
    });
    const inline = source(
      `return await agent("inline-agent");`,
      "inline-child",
    );
    test.harness.sdk.stub("files.read", (async ({ path }: { path: string }) => {
      reads.push(path);
      await missingGate;
      throw new Error("missing first child");
    }) as never);
    const run = await test.start(
      source(
        `return await parallel([
        () => workflow({ scriptPath: "missing.js" }),
        () => workflow({ script: ${JSON.stringify(inline)} }),
      ]);`,
        "nested-recovery",
      ),
    );
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    await eventually(() => expect(reads).toHaveLength(1));
    expect(test.childCount()).toBe(0);
    releaseMissing?.();
    await eventually(() => expect(test.childCount()).toBe(1));
    expect(getCall(test.db, run.id, 0)?.prompt).toBe("inline-agent");
    test.service.onThreadIdle("child-1", "inline");
    await eventually(() => {
      const terminal = getRunRequired(test.db, run.id);
      expect(terminal.status).toBe("succeeded");
      expect(terminal.resultJson).toBe('[null,"inline"]');
    });
    controller.abort();
    await worker;
  });

  it("shares call ordering, cache identity, and limits with an inline child VM", async () => {
    const test = setup({
      ...DEFAULT_WORKFLOW_SETTINGS,
      maxAgentCalls: 2,
      maxConcurrentAgents: 1,
    });
    harnesses.push(test.harness);
    const child = source(`return await agent("child-agent");`, "inline-child");
    const run = await test.start(
      source(
        `const parent = await agent("parent-agent");
         const child = await workflow({ script: ${JSON.stringify(child)} });
         let limited = false;
         try { await agent("over-budget"); } catch { limited = true; }
         return { parent, child, limited };`,
        "nested-shared-budget",
      ),
    );
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    await eventually(() => expect(test.childCount()).toBe(1));
    test.service.onThreadIdle("child-1", "parent-result");
    await eventually(() => expect(test.childCount()).toBe(2));
    test.service.onThreadIdle("child-2", "child-result");
    await eventually(() =>
      expect(getRunRequired(test.db, run.id).status).toBe("succeeded"),
    );
    expect(test.childCount()).toBe(2);
    expect(test.service.inspect(run.id)?.calls).toMatchObject([
      {
        callIndex: 0,
        prompt: "parent-agent",
        source: "live",
        execution: { provider: "codex", model: "gpt-test" },
        childThreadId: "child-1",
        repairAttempts: 0,
        error: null,
      },
      {
        callIndex: 1,
        prompt: "child-agent",
        source: "live",
        childThreadId: "child-2",
      },
    ]);
    const calls = test.service.inspect(run.id)!.calls;
    expect(calls[1]!.cacheKey).not.toBe(calls[0]!.cacheKey);
    controller.abort();
    await worker;
  });

  it("uses global run concurrency and per-run agent concurrency settings", async () => {
    const test = setup({
      ...DEFAULT_WORKFLOW_SETTINGS,
      maxActiveRuns: 1,
      maxConcurrentAgents: 1,
    });
    harnesses.push(test.harness);
    const parallelSource = source(
      `return await Promise.all([agent("first"), agent("second")]);`,
      "bounded-concurrency",
    );
    const first = await test.start(parallelSource);
    const second = await test.start(parallelSource);
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    await eventually(() => expect(test.childCount()).toBe(1));
    expect(getRunRequired(test.db, first.id).status).toBe("running");
    expect(getRunRequired(test.db, second.id).status).toBe("queued");
    test.service.onThreadIdle("child-1", "one");
    await eventually(() => expect(test.childCount()).toBe(2));
    expect(getRunRequired(test.db, second.id).status).toBe("queued");
    test.service.onThreadIdle("child-2", "two");
    await eventually(() => expect(test.childCount()).toBe(3));
    expect(getRunRequired(test.db, first.id).status).toBe("succeeded");
    expect(getRunRequired(test.db, second.id).status).toBe("running");
    await test.service.stop(second.id);
    controller.abort();
    await worker;
  });

  it.each([
    ["JSON-labelled", '```json\r\n{"answer":42}\r\n```'],
    ["unlabelled", '```\n{"answer":42}\n```'],
  ])(
    "accepts %s whole-output fences in the structured text fallback",
    async (_label, output) => {
      const test = setup();
      harnesses.push(test.harness);
      const run = await test.start(
        source(`return await agent("structured", {
          outputSchema: {
            type: "object",
            required: ["answer"],
            properties: { answer: { type: "number" } }
          }
        });`),
      );
      const controller = new AbortController();
      const worker = test.service.runWorker(controller.signal);
      try {
        await eventually(() => expect(test.childCount()).toBe(1));

        test.service.onThreadIdle("child-1", output);

        await eventually(() => {
          expect(getRunRequired(test.db, run.id)).toMatchObject({
            status: "succeeded",
            resultJson: '{"answer":42}',
          });
          expect(getCall(test.db, run.id, 0)).toMatchObject({
            status: "succeeded",
            repairAttempts: 0,
            error: null,
          });
        });
      } finally {
        controller.abort();
        await worker;
      }
    },
  );

  it.each([
    ["an unterminated fence", '```json\n{"answer":42}'],
    [
      "a fence with surrounding prose",
      'Result follows:\n```json\n{"answer":42}\n```',
    ],
  ])("does not normalize %s", async (_label, output) => {
    const test = setup();
    harnesses.push(test.harness);
    const run = await test.start(
      source(`return await agent("strict-structured", {
        outputSchema: {
          type: "object",
          required: ["answer"],
          properties: { answer: { type: "number" } }
        }
      });`),
    );
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    try {
      await eventually(() => expect(test.childCount()).toBe(1));

      test.service.onThreadIdle("child-1", output);

      await eventually(() => {
        expect(
          test.harness.sdk
            .callsTo("threads.send")
            .filter(
              ([input]) =>
                (input as { threadId: string }).threadId === "child-1",
            ),
        ).toHaveLength(1);
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(getRunRequired(test.db, run.id).status).toBe("running");
      expect(getCall(test.db, run.id, 0)).toMatchObject({
        status: "running",
        repairAttempts: 1,
        resultJson: null,
        error: null,
      });

      await expect(test.service.stop(run.id)).resolves.toBe(true);
      expect(getRunRequired(test.db, run.id)).toMatchObject({
        status: "cancelled",
        error: "Cancelled",
      });
      expect(getCall(test.db, run.id, 0)).toMatchObject({
        status: "cancelled",
        error: "Cancelled",
      });
    } finally {
      controller.abort();
      await worker;
    }
  });

  it("keeps an awaited corrective turn alive until its valid retry completes", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const run = await test.start(
      source(`return await agent("repair-structured", {
        outputSchema: {
          type: "object",
          required: ["answer"],
          properties: { answer: { type: "number" } }
        }
      });`),
    );
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    try {
      await eventually(() => expect(test.childCount()).toBe(1));

      test.service.onThreadIdle(
        "child-1",
        '```json\n{"answer":"not-a-number"}\n```',
      );

      await eventually(() => {
        expect(
          test.harness.sdk
            .callsTo("threads.send")
            .filter(
              ([input]) =>
                (input as { threadId: string }).threadId === "child-1",
            ),
        ).toHaveLength(1);
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(getRunRequired(test.db, run.id).status).toBe("running");
      expect(getCall(test.db, run.id, 0)).toMatchObject({
        status: "running",
        repairAttempts: 1,
        error: null,
      });

      test.service.onThreadIdle("child-1", '{"answer":42}');

      await eventually(() => {
        expect(getRunRequired(test.db, run.id)).toMatchObject({
          status: "succeeded",
          resultJson: '{"answer":42}',
        });
        expect(getCall(test.db, run.id, 0)).toMatchObject({
          status: "succeeded",
          repairAttempts: 1,
          error: null,
        });
      });
    } finally {
      controller.abort();
      await worker;
    }
  });

  it("still cancels a genuinely detached call when its parent succeeds", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const run = await test.start(
      source(`
        agent("detached");
        const result = await agent("awaited");
        return result;
      `),
    );
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    try {
      await eventually(() => expect(test.childCount()).toBe(2));

      test.service.onThreadIdle("child-2", "done");

      await eventually(() => {
        expect(getRunRequired(test.db, run.id)).toMatchObject({
          status: "succeeded",
          resultJson: '"done"',
        });
        expect(getCall(test.db, run.id, 0)).toMatchObject({
          status: "cancelled",
          error: "Parent workflow finished before this call",
        });
        expect(getCall(test.db, run.id, 1)).toMatchObject({
          status: "succeeded",
          error: null,
        });
      });
      expect(
        test.harness.sdk
          .callsTo("threads.stop")
          .some(
            ([input]) => (input as { threadId: string }).threadId === "child-1",
          ),
      ).toBe(true);
    } finally {
      controller.abort();
      await worker;
    }
  });

  it("rejects child schema failures and recursive grandchildren", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const invalidChild = `export const meta = {
      name: "schema-child",
      description: "schema child",
      inputSchema: { type: "string" },
    }; return null;`;
    const invalid = await test.start(
      source(
        `return await workflow({ script: ${JSON.stringify(invalidChild)} }, {});`,
        "invalid-child-input",
      ),
    );
    const grandchild = source("return null;", "grandchild");
    const child = source(
      `return await workflow({ script: ${JSON.stringify(grandchild)} });`,
      "recursive-child",
    );
    const recursive = await test.start(
      source(
        `return await workflow({ script: ${JSON.stringify(child)} });`,
        "recursive-parent",
      ),
    );
    const invalidOutputChild = `export const meta = {
      name: "invalid-output-child",
      description: "invalid output child",
      outputSchema: { type: "number" },
    }; return "wrong";`;
    const invalidOutput = await test.start(
      source(
        `return await workflow({ script: ${JSON.stringify(invalidOutputChild)} });`,
        "invalid-child-output",
      ),
    );
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    await eventually(() => {
      expect(getRunRequired(test.db, invalid.id).error).toContain(
        "args are invalid",
      );
      expect(getRunRequired(test.db, recursive.id).error).toContain(
        "one child level only",
      );
      expect(getRunRequired(test.db, invalidOutput.id).error).toContain(
        "result is invalid",
      );
    });
    controller.abort();
    await worker;
  });

  it("rejects unsafe metadata schemas before queueing top-level or child work", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const unsafeInput = `export const meta = {
      name: "unsafe-input",
      description: "unsafe input",
      inputSchema: { type: "string", pattern: "^(a+)+$" },
    }; return null;`;
    await expect(test.start(unsafeInput)).rejects.toThrow(
      /meta\.inputSchema\.pattern.*catastrophic backtracking.*Node host.*QuickJS/,
    );

    const unsafeChild = `export const meta = {
      name: "unsafe-child-output",
      description: "unsafe child output",
      outputSchema: { type: "array", uniqueItems: true },
    }; return [];`;
    const parent = await test.start(
      source(
        `return await workflow({ script: ${JSON.stringify(unsafeChild)} });`,
        "unsafe-child-parent",
      ),
    );
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    await eventually(() => {
      expect(getRunRequired(test.db, parent.id)).toMatchObject({
        status: "failed",
        error: expect.stringMatching(
          /meta\.outputSchema\.uniqueItems.*superlinearly.*Node host.*QuickJS/,
        ),
      });
    });
    expect(test.childCount()).toBe(0);
    controller.abort();
    await worker;
  });

  it("does not restart a stopped nested agent for repairs after its VM exits", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const child = source(
      `return await Promise.race([
      agent("slow", { outputSchema: { type: "number" } }),
      agent("fast"),
    ]);`,
      "race",
    );
    const run = await test.start(
      source(`
      const winner = await workflow({ script: ${JSON.stringify(child)} });
      return [winner, await agent("continue")];
    `),
    );
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    try {
      await eventually(() => expect(test.childCount()).toBe(2));
      test.service.onThreadIdle("child-2", "winner");
      await eventually(() => expect(test.childCount()).toBe(3));
      expect(test.harness.sdk.callsTo("threads.stop")).toContainEqual([
        { threadId: "child-1" },
      ]);

      test.service.onThreadIdle("child-1", null);
      expect(test.harness.sdk.callsTo("threads.send")).toHaveLength(0);
      expect(getCall(test.db, run.id, 0)?.status).toBe("cancelled");
      test.service.onThreadIdle("child-3", "finished");
      await eventually(() =>
        expect(getRunRequired(test.db, run.id)).toMatchObject({
          status: "succeeded",
          resultJson: '["winner","finished"]',
        }),
      );
    } finally {
      controller.abort();
      await worker;
    }
  });

  it("cancels an executing nested child with its parent run", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const child = source(`return await agent("never");`, "cancel-child");
    const run = await test.start(
      source(
        `return await workflow({ script: ${JSON.stringify(child)} });`,
        "cancel-parent",
      ),
    );
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    await eventually(() => expect(test.childCount()).toBe(1));
    await expect(test.service.stop(run.id)).resolves.toBe(true);
    await eventually(() =>
      expect(getRunRequired(test.db, run.id).status).toBe("cancelled"),
    );
    expect(
      test.harness.sdk
        .callsTo("threads.stop")
        .some(
          ([input]) => (input as { threadId: string }).threadId === "child-1",
        ),
    ).toBe(true);
    controller.abort();
    await worker;
  });

  it("invalidates workflow reads for the origin thread on start, claim, and cancel", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const invalidationsFor = (threadId: string) =>
      test.harness.experimental_rpcInvalidations.filter((tags) =>
        tags?.includes(`runs:${threadId}`),
      );
    const run = await test.start(
      source(`return await agent("never");`, "live-run"),
    );
    expect(invalidationsFor("origin")).toHaveLength(1);
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    await eventually(() => expect(test.childCount()).toBe(1));
    expect(invalidationsFor("origin").length).toBeGreaterThanOrEqual(2);
    const beforeStop = invalidationsFor("origin").length;
    await expect(test.service.stop(run.id)).resolves.toBe(true);
    expect(invalidationsFor("origin").length).toBeGreaterThan(beforeStop);
    const afterStop = invalidationsFor("origin").length;
    await expect(test.service.stop(run.id)).resolves.toBe(false);
    expect(invalidationsFor("origin")).toHaveLength(afterStop);
    controller.abort();
    await worker;
  });

  it("invalidates workflow reads for phase and call progress, not only run lifecycle", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const invalidationCount = () =>
      test.harness.experimental_rpcInvalidations.filter((tags) =>
        tags?.includes("runs:origin"),
      ).length;
    const run = await test.start(
      source(`phase("Review"); return await agent("one");`, "progress-run"),
    );
    const afterStart = invalidationCount();
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    await eventually(() =>
      expect(getCall(test.db, run.id, 0)?.childThreadId).toBe("child-1"),
    );
    expect(invalidationCount()).toBeGreaterThanOrEqual(afterStart + 4);

    const beforeSettle = invalidationCount();
    test.service.onThreadIdle("child-1", "done");
    await eventually(() =>
      expect(getCall(test.db, run.id, 0)?.status).toBe("succeeded"),
    );
    expect(invalidationCount()).toBeGreaterThan(beforeSettle);
    await eventually(() =>
      expect(getRunRequired(test.db, run.id).status).toBe("succeeded"),
    );
    controller.abort();
    await worker;
  });

  it("does not create or orphan a call when cancellation wins catalog or spawn", async () => {
    const catalogBlocked = setup();
    harnesses.push(catalogBlocked.harness);
    let releaseCatalog: (() => void) | undefined;
    const catalogGate = new Promise<void>((resolve) => {
      releaseCatalog = resolve;
    });
    catalogBlocked.harness.sdk.stub("providers.models", (async () => {
      await catalogGate;
      return {
        providers: [],
        models: [model()],
        selectedOnlyModels: [],
        modelLoadError: null,
      };
    }) as never);
    const catalogRun = await catalogBlocked.start(
      source(`return await agent("catalog");`),
    );
    const catalogController = new AbortController();
    const catalogWorker = catalogBlocked.service.runWorker(
      catalogController.signal,
    );
    await eventually(() =>
      expect(
        catalogBlocked.harness.sdk.callsTo("providers.models"),
      ).toHaveLength(1),
    );
    await catalogBlocked.service.stop(catalogRun.id);
    releaseCatalog?.();
    await eventually(() =>
      expect(getRunRequired(catalogBlocked.db, catalogRun.id).status).toBe(
        "cancelled",
      ),
    );
    expect(getCall(catalogBlocked.db, catalogRun.id, 0)).toBeNull();
    expect(catalogBlocked.childCount()).toBe(0);
    catalogController.abort();
    await catalogWorker;

    const spawnBlocked = setup();
    harnesses.push(spawnBlocked.harness);
    let releaseSpawn: ((value: { id: string }) => void) | undefined;
    const spawnGate = new Promise<{ id: string }>((resolve) => {
      releaseSpawn = resolve;
    });
    spawnBlocked.harness.sdk.stub("threads.spawn", (() => spawnGate) as never);
    const spawnRun = await spawnBlocked.start(
      source(`return await agent("spawn");`),
    );
    const spawnController = new AbortController();
    const spawnWorker = spawnBlocked.service.runWorker(spawnController.signal);
    await eventually(() =>
      expect(spawnBlocked.harness.sdk.callsTo("threads.spawn")).toHaveLength(1),
    );
    await spawnBlocked.service.stop(spawnRun.id);
    releaseSpawn?.({ id: "late-child" });
    await eventually(() =>
      expect(
        spawnBlocked.harness.sdk
          .callsTo("threads.stop")
          .some(
            ([input]) =>
              (input as { threadId: string }).threadId === "late-child",
          ),
      ).toBe(true),
    );
    expect(getCall(spawnBlocked.db, spawnRun.id, 0)).toMatchObject({
      status: "cancelled",
      childThreadId: null,
    });
    spawnController.abort();
    await spawnWorker;
  });

  it("lets later parallel siblings execute live after an identity failure", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const run = await test.start(
      source(`
        const values = await Promise.all([
          agent("bad", { provider: "codex", model: "missing", reasoningLevel: "medium" }).catch(() => "rejected"),
          agent("good"),
        ]);
        return values;
      `),
    );
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    await eventually(() => expect(test.childCount()).toBe(1));
    expect(getCall(test.db, run.id, 0)).toBeNull();
    expect(getCall(test.db, run.id, 1)).toMatchObject({
      status: "running",
      replaySource: null,
    });
    test.service.onThreadIdle("child-1", "live sibling");
    await eventually(() =>
      expect(getRunRequired(test.db, run.id).status).toBe("succeeded"),
    );
    controller.abort();
    await worker;
  });

  it("requires a terminal resume ancestor in the same environment", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const ancestor = await test.start(source(`return "ancestor";`));
    await expect(
      test.service.start({
        projectId: "project-test",
        originThreadId: "origin-2",
        source: source(`return "resume";`),
        args: null,
        resumedFromRunId: ancestor.id,
      }),
    ).rejects.toThrow("before it is terminal");

    test.db
      .prepare(
        `UPDATE workflow_runs SET status = 'succeeded', result_json = 'null', finished_at = ? WHERE id = ?`,
      )
      .run(Date.now(), ancestor.id);
    await expect(
      test.service.start({
        projectId: "project-test",
        originThreadId: "origin-2",
        source: source(`return "resume";`),
        args: null,
        resumedFromRunId: ancestor.id,
      }),
    ).resolves.toMatchObject({ resumedFromRunId: ancestor.id });

    test.db
      .prepare(
        `UPDATE workflow_runs SET environment_id = 'other-env' WHERE id = ?`,
      )
      .run(ancestor.id);
    await expect(
      test.service.start({
        projectId: "project-test",
        originThreadId: "origin-2",
        source: source(`return "resume";`),
        args: null,
        resumedFromRunId: ancestor.id,
      }),
    ).rejects.toThrow("different environment or folder");
  });

  it.each([
    { valid: true, idle: true },
    { valid: false, idle: true },
    { valid: true, idle: false },
    { valid: false, idle: false },
  ])(
    "defers terminal structured cleanup until idle or a deadline: %j",
    async ({ valid, idle }) => {
      const test = setup();
      harnesses.push(test.harness);
      const run = await test.start(
        source(
          `return await agent("compute", { outputSchema: { type: "number" } });`,
        ),
      );
      const controller = new AbortController();
      vi.useFakeTimers();
      const worker = test.service.runWorker(controller.signal);
      try {
        await vi.waitFor(() =>
          expect(getCall(test.db, run.id, 0)?.childThreadId).toBe("child-1"),
        );
        if (valid) {
          await expect(
            test.service.submitStructuredResult("child-1", 42),
          ).resolves.toEqual({ ok: true });
          await expect(
            test.service.submitStructuredResult("child-1", 42),
          ).resolves.toEqual({ ok: true });
        } else {
          for (let attempt = 0; attempt < 2; attempt += 1) {
            await expect(
              test.service.submitStructuredResult("child-1", "invalid"),
            ).resolves.toMatchObject({ ok: false, terminal: false });
          }
          await expect(
            test.service.submitStructuredResult("child-1", "invalid"),
          ).resolves.toMatchObject({ ok: false, terminal: true });
        }
        await vi.advanceTimersByTimeAsync(2_000);
        expect(getRunRequired(test.db, run.id).status).toBe(
          valid ? "succeeded" : "failed",
        );
        expect(test.harness.sdk.callsTo("threads.stop")).toHaveLength(0);
        expect(test.archived).toEqual([]);
        if (idle) {
          test.service.onThreadIdle("child-1", null);
          await vi.advanceTimersByTimeAsync(1_200);
        } else {
          await vi.advanceTimersByTimeAsync(29_000);
        }
        expect(test.archived).toEqual(["child-1"]);
      } finally {
        controller.abort();
        try {
          await worker;
        } finally {
          vi.useRealTimers();
        }
      }
    },
  );

  it("keeps quiet workers alive until the total run timeout", async () => {
    const test = setup({
      ...DEFAULT_WORKFLOW_SETTINGS,
      totalRunTimeoutMs: 90_000,
    });
    harnesses.push(test.harness);
    const run = await test.start(source(`return await agent("quiet");`));
    const controller = new AbortController();
    vi.useFakeTimers();
    const worker = test.service.runWorker(controller.signal);
    try {
      await vi.waitFor(() => expect(test.childCount()).toBe(1), {
        timeout: 4_000,
      });
      test.db
        .prepare(
          `UPDATE workflow_calls SET last_activity_at = ? WHERE run_id = ?`,
        )
        .run(Date.now() - 2_000_000, run.id);
      await vi.advanceTimersByTimeAsync(1_200);
      expect(getRunRequired(test.db, run.id)).toMatchObject({
        status: "running",
        error: null,
      });
      expect(getCall(test.db, run.id, 0)).toMatchObject({
        status: "running",
        error: null,
      });

      const startedAt = getRunRequired(test.db, run.id).startedAt!;
      await vi.advanceTimersByTimeAsync(startedAt + 89_000 - Date.now());
      expect(getRunRequired(test.db, run.id).status).toBe("running");
      await vi.advanceTimersByTimeAsync(1_500);
      const timedOutRun = getRunRequired(test.db, run.id);
      expect(timedOutRun.status).toBe("failed");
      expect(timedOutRun.error).toContain("run timed out");
      expect(timedOutRun.error).not.toContain("Cancelled");
    } finally {
      controller.abort();
      try {
        await worker;
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it("fails an archived worker once when its lifecycle event arrives", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const run = await test.start(source(`return await agent("work");`));
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    try {
      await eventually(() =>
        expect(getCall(test.db, run.id, 0)?.childThreadId).toBe("child-1"),
      );
      test.service.onThreadArchived("child-1");
      test.service.onThreadArchived("child-1");
      await eventually(() =>
        expect(getRunRequired(test.db, run.id).status).toBe("failed"),
      );
      expect(getCall(test.db, run.id, 0)).toMatchObject({
        status: "failed",
        error: "Workflow worker was archived",
      });
    } finally {
      controller.abort();
      await worker;
    }
  });

  it("leaves clean shutdown state recoverable without a false notification", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const run = await test.start(source(`return await agent("restart");`));
    const firstController = new AbortController();
    const firstWorker = test.service.runWorker(firstController.signal);
    await eventually(() => expect(test.childCount()).toBe(1));
    let releaseStop: (() => void) | undefined;
    const stopGate = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });
    test.harness.sdk.stub("threads.stop", (async () => {
      await stopGate;
      return { ok: true };
    }) as never);
    firstController.abort();
    let shutdownResolved = false;
    void firstWorker.then(() => {
      shutdownResolved = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(shutdownResolved).toBe(false);
    releaseStop?.();
    await firstWorker;
    expect(getRunRequired(test.db, run.id).status).toBe("queued");
    expect(test.harness.sdk.callsTo("threads.send")).toHaveLength(0);

    const restarted = createWorkflowService(test.context, test.db);
    test.harness.sdk.stub("threads.stop", (async () => ({
      ok: true,
    })) as never);
    const secondController = new AbortController();
    const secondWorker = restarted.runWorker(secondController.signal);
    await eventually(() => expect(test.childCount()).toBe(2));
    restarted.onThreadIdle("child-2", "after restart");
    await eventually(() =>
      expect(getRunRequired(test.db, run.id).status).toBe("succeeded"),
    );
    secondController.abort();
    await secondWorker;
  });

  it("retries an unsent terminal notification after service restart", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const run = await test.start(source(`return "done";`, "retry-notice"));
    let attempted: (() => void) | undefined;
    const firstAttempt = new Promise<void>((resolve) => {
      attempted = resolve;
    });
    test.harness.sdk.stub("threads.send", (() => {
      attempted?.();
      throw new Error("origin temporarily unavailable");
    }) as never);
    const firstController = new AbortController();
    const firstWorker = test.service.runWorker(firstController.signal);
    await firstAttempt;
    firstController.abort();
    await firstWorker;
    expect(getRunRequired(test.db, run.id)).toMatchObject({
      status: "succeeded",
      notificationSent: false,
      notificationOutcome: "pending",
      notificationAttemptCount: 1,
      notificationError: "origin temporarily unavailable",
    });
    expect(
      getRunRequired(test.db, run.id).notificationNextAttemptAt,
    ).toBeGreaterThan(Date.now() - 1);

    test.harness.sdk.stub("threads.send", (async () => ({
      ok: true,
    })) as never);
    const restarted = createWorkflowService(test.context, test.db);
    test.db
      .prepare(
        `UPDATE workflow_runs SET notification_next_attempt_at = 0 WHERE id = ?`,
      )
      .run(run.id);
    const secondController = new AbortController();
    const secondWorker = restarted.runWorker(secondController.signal);
    await eventually(() =>
      expect(getRunRequired(test.db, run.id).notificationSent).toBe(true),
    );
    secondController.abort();
    await secondWorker;
    expect(getRunRequired(test.db, run.id)).toMatchObject({
      notificationAttemptCount: 2,
      notificationOutcome: "delivered",
      notificationNextAttemptAt: null,
      notificationError: null,
    });
  });

  it.each([1, 2])(
    "retries a transient origin lookup before execution check %s",
    async (failingCheck) => {
      const test = setup();
      harnesses.push(test.harness);
      const run = await test.start(source('return await agent("work");'));
      let checks = 0;
      test.harness.sdk.stub("threads.get", async ({ threadId }) => {
        if (threadId === "origin") {
          checks++;
          if (checks === failingCheck)
            throw Object.assign(new Error("connection reset"), {
              code: "ECONNRESET",
            });
        }
        return { id: threadId, archivedAt: null, status: "active" } as never;
      });
      const controller = new AbortController();
      const worker = test.service.runWorker(controller.signal);
      try {
        await eventually(() => expect(test.childCount()).toBe(1));
        expect(getRunRequired(test.db, run.id).status).toBe("running");
        test.service.onThreadIdle("child-1", "done");
        await eventually(() =>
          expect(getRunRequired(test.db, run.id).status).toBe("succeeded"),
        );
      } finally {
        controller.abort();
        await worker;
      }
    },
  );

  it("discovers workers once and skips origins of backed-off notifications", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const run = await test.start(source('return "done";'));
    test.db
      .prepare(
        "UPDATE workflow_runs SET status = 'succeeded', notification_next_attempt_at = ? WHERE id = ?",
      )
      .run(Date.now() + 60_000, run.id);
    test.harness.sdk.stub(
      "threads.list",
      async () => [{ id: "legacy-worker" }] as never,
    );
    test.harness.sdk.stub("threads.getPluginMetadata", async () => ({}));
    const originCallsBefore = test.harness.sdk.callsTo("threads.get").length;
    const controller = new AbortController();
    vi.useFakeTimers();
    const worker = test.service.runWorker(controller.signal);
    try {
      await vi.waitFor(
        () =>
          expect(
            test.harness.sdk.callsTo("threads.getPluginMetadata"),
          ).toHaveLength(1),
        { timeout: 4_000 },
      );
      await vi.advanceTimersByTimeAsync(2_200);
      expect(test.harness.sdk.callsTo("threads.list")).toHaveLength(1);
      expect(
        test.harness.sdk.callsTo("threads.getPluginMetadata"),
      ).toHaveLength(1);
      expect(test.harness.sdk.callsTo("threads.get")).toHaveLength(
        originCallsBefore,
      );
      expect(getRunRequired(test.db, run.id).notificationSent).toBe(false);
    } finally {
      controller.abort();
      try {
        await worker;
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it("waits without claim transactions and wakes immediately for a new run", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const controller = new AbortController();
    vi.useFakeTimers();
    const transactions = vi.spyOn(test.db, "transaction");
    const worker = test.service.runWorker(controller.signal);
    try {
      await vi.advanceTimersByTimeAsync(0);
      transactions.mockClear();
      await vi.advanceTimersByTimeAsync(2_200);
      expect(transactions).not.toHaveBeenCalled();
      const run = await test.start(source('return "awake";'));
      await vi.waitFor(
        () => expect(getRunRequired(test.db, run.id).status).toBe("succeeded"),
        { timeout: 200, interval: 10 },
      );
      await vi.waitFor(
        () =>
          expect(getRunRequired(test.db, run.id).notificationSent).toBe(true),
        { timeout: 200, interval: 10 },
      );
    } finally {
      controller.abort();
      await worker;
      transactions.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each(["settings", "completion", "cancellation"] as const)(
    "wakes queued runs when %s frees capacity",
    async (change) => {
      const test = setup({ ...DEFAULT_WORKFLOW_SETTINGS, maxActiveRuns: 1 });
      harnesses.push(test.harness);
      const first = await test.start(source('return await agent("held");'));
      const second = await test.start(source('return "next";'));
      const controller = new AbortController();
      vi.useFakeTimers();
      const worker = test.service.runWorker(controller.signal);
      try {
        await vi.waitFor(() => expect(test.childCount()).toBe(1), {
          timeout: 5_000,
          interval: 0,
        });
        await vi.advanceTimersByTimeAsync(100);
        expect(getRunRequired(test.db, second.id).status).toBe("queued");
        if (change === "settings") {
          test.service.updateSettings({
            ...DEFAULT_WORKFLOW_SETTINGS,
            maxActiveRuns: 2,
          });
        } else if (change === "completion") {
          test.service.onThreadIdle("child-1", "done");
        } else {
          await test.service.stop(first.id);
        }
        await vi.waitFor(
          () =>
            expect(getRunRequired(test.db, second.id).status).toBe("succeeded"),
          { timeout: 5_000, interval: 0 },
        );
      } finally {
        controller.abort();
        await worker;
        vi.useRealTimers();
      }
    },
  );

  it("reconciles origins at startup without polling", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const run = await test.start(source(`return await agent("work");`));
    const originGets = () =>
      test.harness.sdk.callsTo("threads.get").filter((args) => {
        const first = args[0];
        return (
          typeof first === "object" &&
          first !== null &&
          "threadId" in first &&
          first.threadId === "origin"
        );
      }).length;
    const controller = new AbortController();
    vi.useFakeTimers();
    const worker = test.service.runWorker(controller.signal);
    try {
      await vi.waitFor(
        () =>
          expect(getCall(test.db, run.id, 0)?.childThreadId).toBe("child-1"),
        { timeout: 4_000 },
      );
      const before = originGets();
      await vi.advanceTimersByTimeAsync(2_200);
      expect(getRunRequired(test.db, run.id).status).toBe("running");
      expect(originGets() - before).toBeLessThanOrEqual(1);
    } finally {
      controller.abort();
      try {
        await worker;
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it("keeps cleanup pending after stop fails and completes it after restart", async () => {
    const test = setup();
    harnesses.push(test.harness);
    expiredRunWithWorkers(test.db, "stop-failure", ["worker-stop"]);
    test.harness.sdk.stub("threads.stop", async () => {
      throw new Error("Host disconnected");
    });
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    try {
      await eventually(() =>
        expect(test.harness.sdk.callsTo("threads.stop").length).toBeGreaterThan(
          0,
        ),
      );
      expect(test.archived).toEqual([]);
      expect(
        test.db.prepare(`SELECT archived_at FROM workflow_workers`).get(),
      ).toEqual({ archived_at: null });
    } finally {
      controller.abort();
      await worker;
    }
    test.harness.sdk.stub("threads.stop", async () => ({ ok: true }));
    const restarted = createWorkflowService(test.context, test.db);
    const restartController = new AbortController();
    const restartWorker = restarted.runWorker(restartController.signal);
    try {
      await eventually(() => expect(test.archived).toContain("worker-stop"));
    } finally {
      restartController.abort();
      await restartWorker;
    }
  });

  it("owns and archives every retry attempt before history expires", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const run = await test.start(source(`return await agent("retry");`));
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    try {
      await eventually(() =>
        expect(getCall(test.db, run.id, 0)?.childThreadId).toBe("child-1"),
      );
      test.service.onThreadFailed("child-1", "HTTP 500: Internal server error");
      await eventually(() =>
        expect(getCall(test.db, run.id, 0)?.childThreadId).toBe("child-2"),
      );
      test.service.onThreadIdle("child-2", "done");
      await eventually(() =>
        expect(test.archived).toEqual(
          expect.arrayContaining(["child-1", "child-2"]),
        ),
      );
      expect(getRunRequired(test.db, run.id).status).toBe("succeeded");
      expect(
        test.db
          .prepare(`SELECT thread_id FROM workflow_workers ORDER BY thread_id`)
          .all(),
      ).toEqual([{ thread_id: "child-1" }, { thread_id: "child-2" }]);
    } finally {
      controller.abort();
      await worker;
    }
  });

  function stubFailedWorker(
    test: ReturnType<typeof setup>,
    state: {
      status: "error" | "active";
      queuedRetryReason: string | null;
      latestRequest: Record<string, unknown>;
      providerRetry:
        | "absent"
        | { decidedRequestId: string | null; declineReason?: string };
      retryQueuedWithDecision?: boolean;
    },
  ) {
    let decisionRead = false;
    const worker = test.workers.get("child-1");
    if (worker === undefined) throw new Error("missing worker child-1");
    worker.status = state.status;
    test.harness.sdk.stub(
      "threads.queue.list",
      async () =>
        (state.queuedRetryReason === null &&
        !(state.retryQueuedWithDecision === true && decisionRead)
          ? []
          : [
              {
                payload: {
                  kind: "retry",
                  retryOfTurnRequestId: "creq_failed",
                  attempt: 2,
                  reason: state.queuedRetryReason ?? "Provider unavailable",
                },
              },
            ]) as never,
    );
    test.harness.sdk.stub(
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
    test.harness.sdk.stub("plugins.experimental_discoverRpc", async () =>
      providerRetry === "absent"
        ? []
        : [
            {
              pluginId: "provider-retry",
              displayName: "Provider retry",
              method: "decision.get",
            },
          ],
    );
    test.harness.sdk.stub("plugins.callRpc", async () => {
      decisionRead = true;
      return providerRetry === "absent" ||
        providerRetry.decidedRequestId === null
        ? null
        : {
            requestId: providerRetry.decidedRequestId,
            decision:
              state.retryQueuedWithDecision === true
                ? { kind: "retry", reason: "Provider unavailable" }
                : {
                    kind: "decline",
                    reason: providerRetry.declineReason ?? "not-retryable",
                  },
          };
    });
  }

  it.each([
    {
      name: "provider retry queued a retry",
      thread: {
        status: "error",
        queuedRetryReason: "Provider unavailable",
        latestRequest: { requestId: "creq_failed" },
        providerRetry: { decidedRequestId: null },
      },
      reRuns: false,
    },
    {
      name: "core queued a restart resume",
      thread: {
        status: "error",
        queuedRetryReason: "bb restarted",
        latestRequest: { requestId: "creq_failed" },
        providerRetry: "absent",
      },
      reRuns: false,
    },
    {
      name: "a retry already ran",
      thread: {
        status: "active",
        queuedRetryReason: null,
        latestRequest: {
          requestId: "creq_retry",
          retryOfRequestId: "creq_failed",
          retryAttempt: 2,
        },
        providerRetry: { decidedRequestId: "creq_failed" },
      },
      reRuns: false,
    },
    {
      name: "its retry lands mid-check",
      thread: {
        status: "error",
        queuedRetryReason: null,
        latestRequest: { requestId: "creq_failed" },
        providerRetry: { decidedRequestId: "creq_failed" },
        retryQueuedWithDecision: true,
      },
      reRuns: false,
    },
    {
      name: "provider retry declined the failure",
      thread: {
        status: "error",
        queuedRetryReason: null,
        latestRequest: { requestId: "creq_failed" },
        providerRetry: { decidedRequestId: "creq_failed" },
      },
      reRuns: true,
    },
    {
      name: "provider retry declined a rate limit it has no reset time for",
      thread: {
        status: "error",
        queuedRetryReason: null,
        latestRequest: { requestId: "creq_failed" },
        providerRetry: {
          decidedRequestId: "creq_failed",
          declineReason: "no-rate-limit-state",
        },
      },
      reRuns: true,
    },
    {
      name: "provider retry is not installed",
      thread: {
        status: "error",
        queuedRetryReason: null,
        latestRequest: { requestId: "creq_failed" },
        providerRetry: "absent",
      },
      reRuns: true,
    },
  ] as const)(
    "hands a failed worker's retry over when $name",
    async ({ thread, reRuns }) => {
      const test = setup();
      harnesses.push(test.harness);
      const run = await test.start(source(`return await agent("retry");`));
      const controller = new AbortController();
      const worker = test.service.runWorker(controller.signal);
      try {
        await eventually(() =>
          expect(getCall(test.db, run.id, 0)?.childThreadId).toBe("child-1"),
        );
        stubFailedWorker(test, thread);
        test.service.onThreadFailed("child-1", "HTTP 503: Service unavailable");

        const finisher = reRuns ? "child-2" : "child-1";
        await eventually(() =>
          expect(getCall(test.db, run.id, 0)).toMatchObject({
            status: "running",
            childThreadId: finisher,
          }),
        );
        test.service.onThreadIdle(finisher, "done");
        await eventually(() =>
          expect(getRunRequired(test.db, run.id).status).toBe("succeeded"),
        );
        expect(test.childCount()).toBe(reRuns ? 2 : 1);
      } finally {
        controller.abort();
        await worker;
      }
    },
  );

  it.each(["attempts-exhausted", "beyond-maximum-wait", "pool-unavailable"])(
    "fails the call without a replacement when provider retry declined it as %s",
    async (declineReason) => {
      const test = setup();
      harnesses.push(test.harness);
      const run = await test.start(source(`return await agent("retry");`));
      const controller = new AbortController();
      const worker = test.service.runWorker(controller.signal);
      try {
        await eventually(() =>
          expect(getCall(test.db, run.id, 0)?.childThreadId).toBe("child-1"),
        );
        stubFailedWorker(test, {
          status: "error",
          queuedRetryReason: null,
          latestRequest: { requestId: "creq_failed" },
          providerRetry: { decidedRequestId: "creq_failed", declineReason },
        });
        test.service.onThreadFailed("child-1", "HTTP 429: Too many requests");

        await eventually(() =>
          expect(getRunRequired(test.db, run.id)).toMatchObject({
            status: "failed",
            error: "HTTP 429: Too many requests",
          }),
        );
        expect(getCall(test.db, run.id, 0)).toMatchObject({
          status: "failed",
          providerRetryAttempts: 0,
        });
        expect(test.childCount()).toBe(1);
      } finally {
        controller.abort();
        await worker;
      }
    },
  );

  it("waits for provider retry to decide on a failed worker before replacing it", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const run = await test.start(source(`return await agent("retry");`));
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    try {
      await eventually(() =>
        expect(getCall(test.db, run.id, 0)?.childThreadId).toBe("child-1"),
      );
      const undecided = {
        status: "error",
        queuedRetryReason: null,
        latestRequest: { requestId: "creq_failed" },
        providerRetry: { decidedRequestId: null },
      } as const;
      stubFailedWorker(test, undecided);
      test.service.onThreadFailed("child-1", "HTTP 503: Service unavailable");
      await eventually(() =>
        expect(
          test.harness.sdk.callsTo("plugins.callRpc").length,
        ).toBeGreaterThan(1),
      );
      expect(getCall(test.db, run.id, 0)?.status).toBe("failed");
      expect(test.childCount()).toBe(1);
      expect(test.archived).not.toContain("child-1");

      stubFailedWorker(test, {
        ...undecided,
        queuedRetryReason: "Provider unavailable",
      });
      await eventually(() =>
        expect(getCall(test.db, run.id, 0)).toMatchObject({
          status: "running",
          childThreadId: "child-1",
        }),
      );
      test.service.onThreadIdle("child-1", "done");
      await eventually(() =>
        expect(getRunRequired(test.db, run.id).status).toBe("succeeded"),
      );
      expect(test.childCount()).toBe(1);
    } finally {
      controller.abort();
      await worker;
    }
  });

  it("cancels in-flight work and retains history when the origin is archived", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const run = await test.start(source(`return await agent("work");`));
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    try {
      await eventually(() =>
        expect(getCall(test.db, run.id, 0)?.childThreadId).toBe("child-1"),
      );
      test.archiveOrigin();
      await test.service.onOriginUnavailable("origin");
      await eventually(() => expect(test.archived).toContain("child-1"));
      expect(getRunRequired(test.db, run.id)).toMatchObject({
        status: "cancelled",
        notificationOutcome: "abandoned",
      });
      expect(test.harness.sdk.callsTo("threads.send")).toHaveLength(0);
    } finally {
      controller.abort();
      await worker;
    }
  });

  it("does not retire a discovered worker while its spawn response is pending", async () => {
    const test = setup();
    harnesses.push(test.harness);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let metadata: NonNullable<
      Parameters<typeof test.bb.sdk.threads.spawn>[0]["pluginMetadata"]
    > = {};
    test.harness.sdk.stub(
      "threads.spawn",
      async (args: Parameters<typeof test.bb.sdk.threads.spawn>[0]) => {
        metadata = args.pluginMetadata!;
        await gate;
        return { id: "spawning-worker" } as never;
      },
    );
    test.harness.sdk.stub("threads.list", async () =>
      metadata.workflowWorker ? ([{ id: "spawning-worker" }] as never) : [],
    );
    test.harness.sdk.stub("threads.getPluginMetadata", async () => metadata);
    const run = await test.start(
      source(`return await agent("pending spawn");`),
    );
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    try {
      await eventually(() => expect(metadata.workflowWorker).toBe(1));
      expect(
        test.db.prepare(`SELECT thread_id FROM workflow_workers`).get(),
      ).toBeUndefined();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(test.archived).toEqual([]);
      release();
      await eventually(() =>
        expect(getCall(test.db, run.id, 0)?.childThreadId).toBe(
          "spawning-worker",
        ),
      );
      expect(test.harness.sdk.callsTo("threads.stop")).toHaveLength(0);
      test.service.onThreadIdle("spawning-worker", "done");
      await eventually(() =>
        expect(test.archived).toContain("spawning-worker"),
      );
    } finally {
      release();
      controller.abort();
      await worker;
    }
  });

  it("does not retire a worker that attaches while cleanup archives an earlier one", async () => {
    const test = setup();
    harnesses.push(test.harness);
    let releaseSpawn = () => {};
    const spawnGate = new Promise<void>((resolve) => {
      releaseSpawn = resolve;
    });
    let releaseStop = () => {};
    const stopGate = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });
    let metadata: NonNullable<
      Parameters<typeof test.bb.sdk.threads.spawn>[0]["pluginMetadata"]
    > = {};
    test.harness.sdk.stub(
      "threads.spawn",
      async (args: Parameters<typeof test.bb.sdk.threads.spawn>[0]) => {
        metadata = args.pluginMetadata!;
        await spawnGate;
        return { id: "zz-live-worker" } as never;
      },
    );
    test.harness.sdk.stub("threads.list", async () =>
      metadata.workflowWorker ? ([{ id: "zz-live-worker" }] as never) : [],
    );
    test.harness.sdk.stub("threads.getPluginMetadata", async () => metadata);
    test.harness.sdk.stub(
      "threads.stop",
      async ({ threadId }: { threadId: string }) => {
        if (threadId === "aa-retired-worker") await stopGate;
        return { ok: true } as never;
      },
    );
    const stoppedThreads = () =>
      test.harness.sdk
        .callsTo("threads.stop")
        .map(([args]) => (args as { threadId: string }).threadId);
    const run = await test.start(source(`return await agent("live work");`));
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    try {
      await eventually(() => expect(metadata.workflowWorker).toBe(1));
      expect(
        test.db.prepare(`SELECT thread_id FROM workflow_workers`).get(),
      ).toBeUndefined();
      expiredRunWithWorkers(test.db, "retired-run", ["aa-retired-worker"]);
      await eventually(() =>
        expect(stoppedThreads()).toContain("aa-retired-worker"),
      );
      releaseSpawn();
      await eventually(() =>
        expect(getCall(test.db, run.id, 0)).toMatchObject({
          status: "running",
          childThreadId: "zz-live-worker",
        }),
      );
      releaseStop();
      await eventually(() =>
        expect(test.archived).toContain("aa-retired-worker"),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(stoppedThreads()).not.toContain("zz-live-worker");
      expect(test.archived).not.toContain("zz-live-worker");
      expect(getCall(test.db, run.id, 0)?.status).toBe("running");
      test.service.onThreadIdle("zz-live-worker", "done");
      await eventually(() =>
        expect(getRunRequired(test.db, run.id).status).toBe("succeeded"),
      );
      await eventually(() => expect(test.archived).toContain("zz-live-worker"));
    } finally {
      releaseSpawn();
      releaseStop();
      controller.abort();
      await worker;
    }
  });

  it("still archives an orphaned worker listed behind a slow stop", async () => {
    const test = setup();
    harnesses.push(test.harness);
    let releaseStop = () => {};
    const stopGate = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });
    test.harness.sdk.stub(
      "threads.stop",
      async ({ threadId }: { threadId: string }) => {
        if (threadId === "aa-retired-worker") await stopGate;
        return { ok: true } as never;
      },
    );
    expiredRunWithWorkers(test.db, "retired-run", ["aa-retired-worker"]);
    ownWorker(
      test.db,
      "zz-orphan-worker",
      "missing-run",
      "missing-call",
      "origin",
    );
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    try {
      await eventually(() =>
        expect(
          test.harness.sdk
            .callsTo("threads.stop")
            .map(([args]) => (args as { threadId: string }).threadId),
        ).toContain("aa-retired-worker"),
      );
      expect(test.archived).toEqual([]);
      releaseStop();
      await eventually(() =>
        expect(test.archived).toEqual([
          "aa-retired-worker",
          "zz-orphan-worker",
        ]),
      );
    } finally {
      releaseStop();
      controller.abort();
      await worker;
    }
  });

  it("owns a worker returned after cancellation wins the spawn race", async () => {
    const test = setup();
    harnesses.push(test.harness);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    test.harness.sdk.stub("threads.spawn", async () => {
      await gate;
      return { id: "late-worker" } as never;
    });
    const run = await test.start(source(`return await agent("late");`));
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    try {
      await eventually(() =>
        expect(test.harness.sdk.callsTo("threads.spawn")).toHaveLength(1),
      );
      test.archiveOrigin();
      await test.service.onOriginUnavailable("origin");
      release();
      await eventually(() => expect(test.archived).toContain("late-worker"));
      expect(getRunRequired(test.db, run.id).status).toBe("cancelled");
    } finally {
      release();
      controller.abort();
      await worker;
    }
  });

  it("keeps a retryable spawn queued until its replacement succeeds", async () => {
    const test = setup();
    harnesses.push(test.harness);
    let attempts = 0;
    test.harness.sdk.stub("threads.spawn", async () => {
      if (++attempts === 1) throw new Error("HTTP 503: Service unavailable");
      return { id: "replacement" } as never;
    });
    const run = await test.start(source(`return await agent("inspect");`));
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    try {
      await eventually(() =>
        expect(getCall(test.db, run.id, 0)).toMatchObject({
          status: "queued",
          providerRetryAttempts: 1,
          finishedAt: null,
        }),
      );
      await eventually(() =>
        expect(getCall(test.db, run.id, 0)?.childThreadId).toBe("replacement"),
      );
      test.service.onThreadIdle("replacement", "done");
      await eventually(() =>
        expect(getRunRequired(test.db, run.id).resultJson).toBe('"done"'),
      );
      expect(getCall(test.db, run.id, 0)).toMatchObject({
        status: "succeeded",
        providerRetryAttempts: 1,
        error: null,
      });
    } finally {
      controller.abort();
      await worker;
    }
  });

  it("ignores a rejected correction from a worker replaced by retry", async () => {
    const test = setup();
    harnesses.push(test.harness);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    test.harness.sdk.stub("threads.send", async ({ threadId }) => {
      if (threadId === "child-1") {
        await gate;
        throw new Error("old worker stopped");
      }
      return { ok: true };
    });
    const run = await test.start(
      source(
        `return await agent("inspect", { outputSchema: { type: "number" } });`,
      ),
    );
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    try {
      await eventually(() => expect(test.childCount()).toBe(1));
      test.service.onThreadIdle("child-1", null);
      expect(test.harness.sdk.callsTo("threads.send")).toHaveLength(1);
      test.service.onThreadFailed("child-1", "HTTP 503: Service unavailable");
      await eventually(() => expect(test.childCount()).toBe(2));
      test.service.onThreadIdle("child-2", null);
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(getCall(test.db, run.id, 0)).toMatchObject({
        status: "running",
        childThreadId: "child-2",
      });
      expect(test.harness.sdk.callsTo("threads.send")).toHaveLength(2);
      test.service.onThreadIdle("child-2", "42");
      await eventually(() =>
        expect(getRunRequired(test.db, run.id).resultJson).toBe("42"),
      );
    } finally {
      release();
      controller.abort();
      await worker;
    }
  });

  it("retains the failed call and its cause when parallel absorbs a spawn error", async () => {
    const test = setup();
    harnesses.push(test.harness);
    test.harness.sdk.stub("threads.spawn", async () => {
      throw new Error("Environment no longer exists");
    });
    const run = await test.start(
      source(`return await parallel([() => agent("inspect")]);`),
    );
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    try {
      await eventually(() =>
        expect(getRunRequired(test.db, run.id)).toMatchObject({
          status: "succeeded",
          resultJson: "[null]",
        }),
      );
      expect(getCall(test.db, run.id, 0)).toMatchObject({
        status: "failed",
        error: "Environment no longer exists",
        childThreadId: null,
      });
    } finally {
      controller.abort();
      await worker;
    }
  });

  it("recovers metadata ownership after a spawn response is lost and the service restarts", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const metadata = new Map<
      string,
      NonNullable<
        Parameters<typeof test.bb.sdk.threads.spawn>[0]["pluginMetadata"]
      >
    >();
    test.harness.sdk.stub(
      "threads.spawn",
      async (args: Parameters<typeof test.bb.sdk.threads.spawn>[0]) => {
        metadata.set("lost-worker", args.pluginMetadata!);
        throw new Error("Spawn response lost");
      },
    );
    const run = await test.start(source(`return await agent("lost");`));
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    try {
      await eventually(() =>
        expect(getRunRequired(test.db, run.id).status).toBe("failed"),
      );
      expect(test.db.prepare(`SELECT * FROM workflow_workers`).all()).toEqual(
        [],
      );
    } finally {
      controller.abort();
      await worker;
    }
    test.harness.sdk.stub(
      "threads.list",
      async () => [{ id: "lost-worker" }] as never,
    );
    test.harness.sdk.stub(
      "threads.getPluginMetadata",
      async ({ threadId }: { threadId: string }) => metadata.get(threadId)!,
    );
    const restarted = createWorkflowService(test.context, test.db);
    const restartController = new AbortController();
    const restartWorker = restarted.runWorker(restartController.signal);
    try {
      await eventually(() => expect(test.archived).toContain("lost-worker"));
      expect(
        test.db
          .prepare(
            `SELECT archived_at FROM workflow_workers WHERE thread_id = 'lost-worker'`,
          )
          .get(),
      ).toEqual({ archived_at: expect.any(Number) });
    } finally {
      restartController.abort();
      await restartWorker;
    }
  });

  it.each([true, false])(
    "handles a notification 409 with archived origin = %s",
    async (archived) => {
      const test = setup();
      harnesses.push(test.harness);
      test.harness.sdk.stub("threads.send", async () => {
        if (archived) test.archiveOrigin();
        throw Object.assign(
          new Error(archived ? "Thread is archived" : "Unrelated conflict"),
          { status: 409 },
        );
      });
      const run = await test.start(source(`return "done";`));
      const controller = new AbortController();
      const worker = test.service.runWorker(controller.signal);
      try {
        await eventually(() =>
          expect(getRunRequired(test.db, run.id)).toMatchObject({
            status: "succeeded",
            notificationAttemptCount: 1,
            notificationOutcome: archived ? "abandoned" : "pending",
            notificationError: expect.any(String),
          }),
        );
        expect(
          getRunRequired(test.db, run.id).notificationNextAttemptAt,
        ).toEqual(archived ? null : expect.any(Number));
      } finally {
        controller.abort();
        await worker;
      }
    },
  );

  it("permanently settles a missing-origin notification", async () => {
    const test = setup();
    harnesses.push(test.harness);
    test.harness.sdk.stub("threads.send", (async () => {
      throw new experimental_BbHttpError({
        status: 404,
        code: "thread_not_found",
        message: "deleted",
        body: null,
      });
    }) as never);
    const run = await test.start(source(`return "done";`, "missing-origin"));
    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    await eventually(() =>
      expect(getRunRequired(test.db, run.id)).toMatchObject({
        status: "succeeded",
        notificationSent: true,
        notificationOutcome: "abandoned",
        notificationAttemptCount: 1,
      }),
    );
    expect(getRunRequired(test.db, run.id).notificationError).toContain(
      "Origin thread is unavailable",
    );
    controller.abort();
    await worker;
  });

  it("archives worker threads before it deletes their expired run", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const expired = expiredRunWithWorkers(test.db, "sweep-archive", [
      "worker-a",
      "worker-b",
    ]);

    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    await eventually(() => {
      expect(test.archived).toEqual(["worker-a", "worker-b"]);
      expect(getRun(test.db, expired)).toBeNull();
    });

    controller.abort();
    await worker;
  });

  it("retains cleanup ownership after expired history is deleted and retries after restart", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const expired = expiredRunWithWorkers(test.db, "sweep-retry", [
      "worker-ok",
      "worker-broken",
    ]);
    test.failArchive("worker-broken");

    const controller = new AbortController();
    const worker = test.service.runWorker(controller.signal);
    await eventually(() => expect(test.archived).toContain("worker-ok"));
    await eventually(() => expect(getRun(test.db, expired)).toBeNull());
    controller.abort();
    await worker;
    expect(
      test.db
        .prepare(
          `SELECT thread_id FROM workflow_workers WHERE archived_at IS NULL`,
        )
        .all(),
    ).toEqual([{ thread_id: "worker-broken" }]);
    test.allowArchive("worker-broken");
    const restarted = createWorkflowService(test.context, test.db);
    const restartController = new AbortController();
    const restartWorker = restarted.runWorker(restartController.signal);
    try {
      await eventually(() => expect(test.archived).toContain("worker-broken"));
      expect(test.db.prepare(`SELECT * FROM workflow_workers`).all()).toEqual(
        [],
      );
    } finally {
      restartController.abort();
      await restartWorker;
    }
  });

  it("deletes expired resume chains leaf-first across bounded batches", () => {
    const test = setup();
    harnesses.push(test.harness);
    const settingsJson = JSON.stringify({
      ...DEFAULT_WORKFLOW_SETTINGS,
      retentionDays: 1,
    });
    const insert = test.db.prepare(
      `INSERT INTO workflow_runs (
        id, project_id, origin_thread_id, environment_id, origin_provider,
        origin_model, origin_reasoning_level, origin_permission_mode,
        name, source, source_hash, args_json, settings_json, status,
        resumed_from_run_id, result_json, notification_sent, created_at,
        started_at, finished_at
      ) VALUES (?, 'project-test', 'origin', 'environment-1', 'codex',
        'gpt-test', 'medium', 'full', 'chain', 'source', 'hash', 'null', ?,
        'succeeded', ?, 'null', 1, ?, ?, ?)`,
    );
    const old = Date.now() - 3 * 86_400_000;
    test.db.transaction(() => {
      for (let index = 0; index < 150; index += 1) {
        insert.run(
          `chain-${index}`,
          settingsJson,
          index === 0 ? null : `chain-${index - 1}`,
          old + index,
          old + index,
          old + index,
        );
      }
    })();

    expect(
      deleteTerminalRuns(
        test.db,
        listExpiredTerminalRuns(test.db, Date.now(), 100).runIds,
      ),
    ).toBe(100);
    expect(
      test.db
        .prepare(
          `SELECT COUNT(*) AS count FROM workflow_runs WHERE id LIKE 'chain-%'`,
        )
        .get(),
    ).toEqual({ count: 50 });
    expect(
      test.db
        .prepare(`SELECT id FROM workflow_runs WHERE id = 'chain-0'`)
        .get(),
    ).toEqual({ id: "chain-0" });
    expect(
      deleteTerminalRuns(
        test.db,
        listExpiredTerminalRuns(test.db, Date.now(), 100).runIds,
      ),
    ).toBe(50);
  });

  it("keeps a resumed run's source while the resumed run's notification is pending", () => {
    const test = setup();
    harnesses.push(test.harness);
    const settingsJson = JSON.stringify({
      ...DEFAULT_WORKFLOW_SETTINGS,
      retentionDays: 1,
    });
    const old = Date.now() - 3 * 86_400_000;
    const insertRun = test.db.prepare(
      `INSERT INTO workflow_runs (
        id, project_id, origin_thread_id, environment_id, origin_provider,
        origin_model, origin_reasoning_level, origin_permission_mode,
        name, source, source_hash, args_json, settings_json, status,
        resumed_from_run_id, result_json, notification_sent, created_at,
        started_at, finished_at
      ) VALUES (?, 'project-test', 'origin', 'environment-1', 'codex',
        'gpt-test', 'medium', 'full', 'resume', 'source', 'hash', 'null', ?,
        'succeeded', ?, 'null', ?, ?, ?, ?)`,
    );
    const insertCall = test.db.prepare(
      `INSERT INTO workflow_calls (
        id, run_id, call_index, cache_key, prompt, options_json,
        resolved_provider, resolved_model, resolved_reasoning_level,
        resolved_permission_mode, status, result_json, replayed_from_call_id,
        created_at
      ) VALUES (?, ?, 0, 'key', 'work', '{}', 'codex', 'gpt-test', 'medium',
        'full', 'succeeded', 'null', ?, ?)`,
    );
    insertRun.run("source-run", settingsJson, null, 1, old, old, old);
    insertCall.run("source-call", "source-run", null, old);
    insertRun.run(
      "resumed-run",
      settingsJson,
      "source-run",
      0,
      old + 1,
      old + 1,
      old + 1,
    );
    insertCall.run("resumed-call", "resumed-run", "source-call", old + 1);
    insertRun.run("unrelated-run", settingsJson, null, 1, old, old, old);
    insertCall.run("unrelated-call", "unrelated-run", null, old);
    const sweep = () =>
      deleteTerminalRuns(
        test.db,
        listExpiredTerminalRuns(test.db, Date.now(), 100).runIds,
      );
    const remainingCalls = () =>
      test.db
        .prepare(`SELECT id FROM workflow_calls ORDER BY id`)
        .all()
        .map((row) => (row as { id: string }).id);

    expect(sweep()).toBe(1);
    expect(remainingCalls()).toEqual(["resumed-call", "source-call"]);

    markNotificationSent(test.db, "resumed-run");
    expect(sweep()).toBe(2);
    expect(remainingCalls()).toEqual([]);
    expect(test.db.pragma("foreign_key_check")).toEqual([]);
  });

  it("bounds UTF-8 notifications while preserving the stable run marker", async () => {
    const test = setup();
    harnesses.push(test.harness);
    const run = await test.start(source("return null;", "unicode-notice"));
    const terminal = {
      ...run,
      status: "failed" as const,
      error: "🔥".repeat(2_000),
      finishedAt: Date.now(),
    };
    const text = formatWorkflowNotification(terminal, 1_024);
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(1_024);
    expect(text).toContain(run.id);
    expect(text).toContain("failed");
    expect(text).toContain("[truncated]");
    expect(text).toContain(`bb workflows status ${run.id}`);
    expect(text).not.toContain("�");
  });
});

describe("provider retry classification", () => {
  it("recognizes transient provider and network failures", () => {
    expect(
      isRetryableProviderFailure(
        "Provider command failed: Provider overload, try again later",
      ),
    ).toBe(true);
    expect(isRetryableProviderFailure("API error 529")).toBe(true);
    expect(
      isRetryableProviderFailure("Provider error (rate-limit, HTTP 429)"),
    ).toBe(true);
    expect(isRetryableProviderFailure("read ECONNRESET")).toBe(true);
    expect(
      isRetryableProviderFailure(
        Object.assign(new Error("request failed"), { status: 503 }),
      ),
    ).toBe(true);
    expect(
      isRetryableProviderFailure(
        Object.assign(new Error("opaque provider failure"), {
          retryable: true,
        }),
      ),
    ).toBe(true);
  });

  it("does not retry deterministic failures", () => {
    expect(isRetryableProviderFailure("Authentication failed")).toBe(false);
    expect(isRetryableProviderFailure("Unknown model configuration")).toBe(
      false,
    );
    expect(isRetryableProviderFailure("Result schema is invalid")).toBe(false);
  });
});
