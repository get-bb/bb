import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

export async function retentionPanel({
  createFakePluginHost,
  retentionPlugin,
  testFactory,
  makeHostResponse,
}) {
  const machines = ["good", "failed", "offline"].map((id) => ({
    ...makeHostResponse({
      id,
      status: id === "offline" ? "disconnected" : "connected",
      type: "persistent",
    }),
    threadStorageRootPath: id === "failed" ? null : "/fixture",
  }));
  const blocked = Promise.withResolvers();
  const calls = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "retention-copy",
    experimental_hostEntry: true,
    experimental_callHostRpc: async ({ hostId, method: wire }) => {
      const method = wire.slice(wire.lastIndexOf(".") + 1);
      calls.push([hostId, method]);
      await blocked.promise;
      if (method === "homeDirectory") return "/fixture-home";
      if (method === "capacity") return { totalBytes: 2048, freeBytes: 1024 };
      assert.equal(method, "measure");
      return { targets: [], largeFiles: [] };
    },
    sdk: {
      hosts: {
        list: async () => machines,
        get: async ({ hostId }) =>
          machines.find((machine) => machine.id === hostId),
      },
      projects: { list: async () => [] },
      threads: { list: async () => [] },
      environments: { list: async () => [] },
    },
  });
  try {
    await testFactory(retentionPlugin)(bb);
    const read = () => harness.callRpc("state", null);
    const initial = await read();
    assert.equal(initial.policy.archiveAfterDays, null);
    await assert.rejects(
      harness.callRpc("scanHost", { hostId: "offline" }),
      /online/,
    );
    await harness.callRpc("scanAll", null);
    const saved = await harness.runCli([
      "retention",
      "--archive-after",
      "31",
      "--save",
      "--yes",
    ]);
    assert.equal(saved.exitCode, 0);
    const configured = await read();
    assert.equal(configured.policy.archiveAfterDays, 31);
    assert.deepEqual(JSON.parse(saved.stdout), configured);
    const old = await harness.callRpc("configure", {
      archiveAfterDays: 14,
      deleteAfterDays: null,
    });
    assert.equal(old.policy.archiveAfterDays, 14);
    const result = await harness.runCli(["retention"]);
    assert.deepEqual(JSON.parse(result.stdout), old);
    blocked.resolve();
    for (let i = 0; i < 200; i++) {
      const { hosts } = await harness.callRpc("hosts", null);
      if (hosts.some((host) => host.scan.state === "scanning")) {
        await delay(10);
        continue;
      }
      const summary = hosts.map((host) => [
        host.hostId,
        host.scan.state,
        host.report !== null,
      ]);
      assert.deepEqual(summary, [
        ["good", "idle", true],
        ["failed", "failed", false],
        ["offline", "idle", false],
      ]);
      assert.ok(calls.length > 0 && calls.every(([id]) => id === "good"));
      assert.deepEqual(await read(), old);
      const notices = harness.inspection.realtimeSignals
        .map((s) => s.channel)
        .filter((channel) => !channel.startsWith("svc."));
      assert.equal(notices.filter((n) => n === "policy-changed").length, 2);
      assert.ok(notices.includes("changed"));
      return [initial, configured, old, ...summary, calls, notices.sort()];
    }
    throw Error("Scan did not settle");
  } finally {
    blocked.resolve();
    await harness.dispose();
  }
}

export async function automationLifecycle({
  automationPlugin,
  createFakePluginHost,
  makeThreadResponse,
  testFactory,
}) {
  const projectId = "proj_example",
    targetThreadId = "thr_fixture";
  const project = {
    id: projectId,
    kind: "standard",
    name: "Sample",
    deletedAt: null,
    sources: [],
  };
  const { bb, harness } = createFakePluginHost({
    pluginId: "automations",
    sdk: {
      system: { config: async () => ({ primaryHostId: "fixture" }) },
      projects: { get: async () => project, list: async () => [project] },
      providers: {
        list: async () => [
          { id: "demo", capabilities: { permissionModes: ["auto"] } },
        ],
      },
      threads: {
        get: async () =>
          makeThreadResponse({ id: targetThreadId, providerId: "demo" }),
        send: async () => ({ ok: true }),
      },
    },
  });
  let current = harness;
  const mount = testFactory(automationPlugin);
  const call = (method, input) =>
    current.callRpc("automations_" + method, input);
  try {
    await mount(bb);
    const trigger = {
      triggerType: "schedule",
      cron: "0 9 * * *",
      timezone: "UTC",
    };
    const input = {
      projectId,
      name: "Morning",
      trigger,
      origin: "human",
      execution: {
        mode: "agent",
        prompt: "Read fixture",
        providerId: "demo",
        model: "sample",
        permissionMode: "auto",
        environment: { type: "project-default" },
        targetThreadId,
      },
    };
    const invalid = [
      { ...input, unknown: true },
      { ...input, execution: { ...input.execution, prompt: "" } },
      {
        ...input,
        execution: {
          ...input.execution,
          environment: {
            type: "host",
            workspace: { type: "unmanaged", path: null },
          },
        },
      },
      { ...input, execution: { mode: "script", script: "x", scriptFile: "x" } },
      { ...input, execution: { mode: "script", timeoutMs: 0 } },
    ];
    for (const candidate of invalid)
      await assert.rejects(call("create", candidate));
    assert.deepEqual(await call("list", { projectId }), []);
    const created = await call("create", input);
    const route = { projectId, automationId: created.id };
    assert.equal(created.enabled, true);
    assert.equal(created.execution.reasoningLevel, "medium");
    assert.deepEqual(created.trigger, trigger);
    assert.ok(created.nextRunAt > 0);
    const [listed] = await call("list", { targetThreadId });
    assert.equal(listed.id, created.id);
    await assert.rejects(call("get", { ...route, projectId: "elsewhere" }));
    await assert.rejects(call("update", route));
    const paused = await call("pause", route);
    assert.equal(paused.enabled, false);
    const resumed = await call("resume", route);
    assert.equal(resumed.enabled, true);
    const request = { ...route, idempotencyKey: "double-click" };
    const started = await call("run", request);
    const repeated = await call("run", request);
    assert.equal(started.run.id, repeated.run.id);
    for (let i = 0; !harness.sdk.callsTo("threads.send").length && i < 100; i++)
      await delay(5);
    assert.equal(harness.sdk.callsTo("threads.send").length, 1);
    await harness.emitThreadEvent("experimental_thread.settled", {
      outcome: "completed",
      thread: makeThreadResponse({ id: targetThreadId }),
      lastAssistantText: "Done",
    });
    const { runs } = await call("runs", route);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].status, "succeeded");
    const changes = harness.realtimeSignals
      .filter((s) => s.channel === "automations")
      .map((s) => s.payload);
    assert.ok(
      changes.some((change) => change.kind === "automation-runs-changed"),
    );
    assert.ok(changes.every((change) => change.projectId === projectId));
    current = (await harness.reload(mount)).harness;
    const saved = await call("get", route);
    assert.equal(saved.name, input.name);
    assert.equal(saved.runCount, 0);
    assert.equal((await call("runs", route)).runs[0].id, started.run.id);
    assert.deepEqual(await call("delete", route), { ok: true });
    const empty = await call("overview", null);
    assert.deepEqual(empty, { automations: [] });
    return [
      invalid.length,
      listed.name,
      created.execution,
      created.trigger,
      paused.enabled,
      resumed.enabled,
      runs[0].status,
      changes,
      saved.runCount,
      empty,
    ];
  } finally {
    await current.dispose();
  }
}

export async function workflowRuns({
  createFakePluginHost,
  workflowPlugin,
  testFactory,
  createWorkflowRun,
  DEFAULT_WORKFLOW_SETTINGS,
}) {
  const { bb, harness } = createFakePluginHost({
    pluginId: "workflows",
    agentSkillIds: ["workflows"],
  });
  const mount = testFactory(workflowPlugin);
  let current = harness;
  const threadId = "thread-test";
  const active = (id) =>
    current.callRpc("workflowActiveRuns", { threadId: id });
  const view = (runId) =>
    current.callRpc("workflowRunView", { threadId, runId });
  try {
    await mount(bb);
    const missing = await view(null);
    assert.deepEqual(missing, { run: null });
    const { id: runId } = createWorkflowRun(bb.storage.database(), {
      projectId: "project-test",
      originThreadId: threadId,
      environmentId: "environment-1",
      originProvider: "demo",
      originModel: "gpt-test",
      originReasoningLevel: "medium",
      originPermissionMode: "full",
      name: "review",
      source:
        'export const meta = {name:"review",description:"Inspect the fixture",phases:[{title:"Review"}]}; phase("Review"); return null;',
      sourceHash: "hash",
      argsJson: "null",
      settingsJson: JSON.stringify(DEFAULT_WORKFLOW_SETTINGS),
      resumedFromRunId: null,
    });
    const { run } = await view(null);
    assert.equal(run.id, runId);
    assert.equal(run.status, "queued");
    assert.equal(run.description, "Inspect the fixture");
    assert.deepEqual(await active(" thread-test "), { runs: [run] });
    assert.deepEqual(await view(" " + runId + " "), { run });
    const other = await active("other");
    assert.deepEqual(other, { runs: [] });
    for (const method of ["workflowRunView", "workflowStopRun"]) {
      await assert.rejects(
        current.callRpc(method, { threadId: "other", runId }),
        /not available in this thread/,
      );
    }
    await assert.rejects(
      current.callRpc("workflowRunView", { threadId, runId, extra: true }),
      { code: "invalid_input" },
    );
    assert.deepEqual(harness.experimental_rpcInvalidations, []);
    const stop = () => current.callRpc("workflowStopRun", { threadId, runId });
    const first = await stop();
    assert.equal(first.stopped, true);
    assert.equal(first.run.id, runId);
    assert.equal(first.run.status, "cancelled");
    assert.deepEqual(await view(runId), { run: first.run });
    const empty = await active(threadId);
    assert.deepEqual(empty, { runs: [] });
    const repeated = await stop();
    assert.deepEqual(repeated, { stopped: false, run: first.run });
    // The new API also refreshes its own readers, under names of its own.
    const tags = harness.experimental_rpcInvalidations.map((batch) =>
      batch.filter((tag) => !/^(?:\w+:)?svc\./.test(tag)),
    );
    assert.deepEqual(tags, [["runs:thread-test"]]);
    current = (await harness.reload(mount)).harness;
    const saved = await view(runId);
    assert.deepEqual(saved, { run: first.run });
    return [
      missing,
      run.description,
      run.phases,
      run.status,
      other,
      first.stopped,
      first.run.status,
      empty,
      repeated.stopped,
      tags,
      saved.run.status,
    ];
  } finally {
    await current.dispose();
  }
}
