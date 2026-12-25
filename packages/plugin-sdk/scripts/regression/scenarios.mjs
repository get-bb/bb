import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { mock } from "node:test";

function sources(ids, method) {
  return ids.map((pluginId) => ({ pluginId, displayName: pluginId, method }));
}

export async function usage({
  usagePlugin,
  createFakePluginHost,
  testFactory,
}) {
  const trace = [];
  let step;
  let controller;
  let fetched;
  const { bb, harness } = createFakePluginHost({
    pluginId: "bb--provider-usage",
    sdk: {
      hosts: { list: async () => [] },
      providers: { catalog: async () => [] },
      system: { config: async () => null },
      plugins: {
        experimental_discoverRpc: async ({ method }) => {
          assert.equal(method, "provider-usage.v1.listResources");
          trace.push(["discover", method]);
          return sources(
            step === "empty"
              ? []
              : step === "remove"
                ? ["beta"]
                : ["alpha", "beta", "partial"],
            method,
          );
        },
        callRpc: async ({ pluginId, method, input, outputSchema }) => {
          trace.push([pluginId, method, structuredClone(input)]);
          if (method === "provider-usage.v1.listResources") {
            if (pluginId === "alpha") {
              await tick();
              if (step === "malformed") {
                outputSchema?.parse({ resources: 42 });
                return { resources: 42 };
              }
            }
            return {
              label: pluginId,
              resources: ["one", "two"].map((id) => ({
                id,
                providerId: "example",
                label: id,
                scope: { kind: "shared" },
              })),
            };
          }
          assert.equal(method, "provider-usage.v1.getResource");
          fetched++;
          if (step === "interrupt" && fetched === 3) controller.abort();
          if (
            pluginId === "partial" ||
            (step === "failed" && pluginId === "alpha")
          )
            throw Error("Unavailable");
          return {
            observedAt: 123,
            usage: {
              status: "ok",
              accountEmail: null,
              planLabel: pluginId,
              windows: [],
            },
          };
        },
      },
    },
  });
  const list = {
    force: false,
    machineIds: null,
    providerIds: [],
    maxAgeMs: 60_000,
  };
  const read = { ...list, providerIds: ["example"] };
  const refresh = { ...read, force: true };
  try {
    await testFactory(usagePlugin)(bb);
    for (const [name, request] of [
      ["list", list],
      ["interrupt", refresh],
      ["relist", list],
      ["resume", read],
      ["cached", { ...read, machineIds: ["source:alpha"] }],
      ["failed", refresh],
      ["malformed", refresh],
      ["remove", read],
      ["restore", refresh],
      ["empty", read],
      ["return", read],
    ]) {
      step = name;
      controller = new AbortController();
      fetched = 0;
      trace.push([step]);
      const result = harness.behavior.callRpc(
        "getUsage",
        structuredClone(request),
        { signal: controller.signal },
      );
      if (step === "interrupt") {
        await assert.rejects(result, (error) => {
          trace.push(["error", error.code, error.message]);
          return controller.signal.aborted && error.code === "handler_error";
        });
      } else trace.push(["snapshot", structuredClone(await result)]);
    }
    return trace;
  } finally {
    await harness.dispose();
  }
}

export async function retry({
  retryPlugin,
  createFakePluginHost,
  testFactory,
}) {
  const trace = [];
  let ready = false;
  const { bb, harness } = createFakePluginHost({
    pluginId: "provider-retry",
    sdk: {
      plugins: {
        experimental_discoverRpc: async ({ method }) => {
          assert.equal(method, "provider-retry.v1.availability");
          trace.push(["discover", method]);
          return sources(["other", "pool", "unused"], method);
        },
        callRpc: async ({ pluginId, method, input }) => {
          trace.push([pluginId, method, structuredClone(input)]);
          if (pluginId !== "pool") return { kind: "not-routed" };
          return ready
            ? { kind: "ready" }
            : { kind: "unavailable", reason: "source-unavailable" };
        },
      },
      threads: {
        retry: async ({ threadId, turnRequestId, sendAt, reason }) => {
          trace.push(["retry", threadId, turnRequestId, sendAt, reason]);
          return {
            ok: true,
            delivery: "queued",
            turnRequestId,
            attempt: 2,
            queuedMessageId: "queued_1",
            waitingOn: { kind: "time" },
            sendAt,
          };
        },
      },
    },
  });
  try {
    await testFactory(retryPlugin)(bb);
    mock.method(Date, "now", () => 1_800_000_000_000);
    mock.method(Math, "random", () => 0.5);
    for (const requestId of ["first", "second"]) {
      const threadId = "limited";
      const result = await harness.behavior.emitThreadEvent("turn.failed", {
        threadId,
        requestId,
        turnId: "turn-1",
        inputAccepted: true,
        originPluginId: null,
        attemptNumber: 1,
        errorInfo: {
          category: "rate-limit",
          providerCode: "usage_limit_reached",
          httpStatusCode: 429,
        },
        rateLimits: null,
      });
      assert.deepStrictEqual(result.errors, []);
      const saved = await bb.storage.kv.get("decision:" + threadId);
      assert.equal(saved.decision.kind, ready ? "retry" : "decline");
      trace.push(["stored", structuredClone(saved)]);
      ready = true;
    }
    assert.equal(trace.filter(([key]) => key === "retry").length, 1);
    return trace;
  } finally {
    mock.restoreAll();
    await harness.dispose();
  }
}
