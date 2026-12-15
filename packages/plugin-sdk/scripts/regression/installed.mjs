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
    experimental_callHostRpc: async ({ hostId, method }) => {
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
      const notices = harness.inspection.realtimeSignals.map((s) => s.channel);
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
