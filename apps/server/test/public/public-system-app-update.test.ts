import { describe, expect, it, vi } from "vitest";
import type { SystemAppUpdateStatus } from "@bb/server-contract";
import type { AppUpdateServiceStatus } from "../../src/services/system/app-update.js";
import { readJson } from "../helpers/json.js";
import {
  AppUpdates,
  UpdateResults,
  UpdateSchedule,
  AppUpgrade,
} from "@get-bb/plugin/releases";
import { runningThreadsError } from "../../src/services/system/app-update.js";
import { seedThreadFixture } from "../helpers/seed.js";
import { installServiceReader } from "../helpers/service-reader.js";
import {
  startTestServer,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const API = "/api/v1/system/app-update";
function machineHeaders(harness: TestAppHarness): Record<string, string> {
  return {
    "x-bb-gate-auth": "machine",
    "x-bb-tunnel-marker": harness.deps.access.tunnelMarker,
  };
}

it("requires explicit interruption consent and never restarts twice on a lost launcher reply", async () => {
  const calls: string[] = [];
  const forced: boolean[] = [];
  const acknowledged: string[] = [];
  const status: AppUpdateServiceStatus = {
    activity: { phase: "idle" },
    available: null,
    blocked: null,
    current: { commit: null, version: "1.0.0" },
    lastResult: null,
    runningThreadCount: 1,
    support: { kind: "supported", mode: "source" },
  };
  const server = await startTestServer({
    appUpdateService: {
      async getStatus({ forceRefresh }) {
        forced.push(forceRefresh);
        return status;
      },
      async acknowledgeResult({ id }) {
        acknowledged.push(id);
        return status;
      },
      async apply({ runningThreads }) {
        calls.push(runningThreads.kind);
        if (runningThreads.kind === "wait" && runningThreads.shouldDefer(1))
          return status;
        if (runningThreads.kind === "refuse")
          throw runningThreadsError(1, false);
        return {
          ...status,
          activity: {
            phase: "restarting",
            startedAt: new Date().toISOString(),
            targetCommit: null,
            targetVersion: "1.1.0",
          },
        };
      },
      dispose() {},
    },
  });
  try {
    seedThreadFixture(server, { thread: { status: "active" } });
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const { client: read } = await installServiceReader(
      server,
      "update-reader",
      AppUpdates,
      (c) => c.check(),
    );
    const { client: schedule } = await installServiceReader(
      server,
      "update-timer",
      UpdateSchedule,
      (c) => c.schedule(),
    );
    const { client: result } = await installServiceReader(
      server,
      "update-notices",
      UpdateResults,
      (c) => c.acknowledge("draft"),
    );
    const { client, refused } = await installServiceReader(
      server,
      "upgrade",
      AppUpgrade,
      (c) => c.apply({ confirmInterruptingThreads: true }),
    );
    expect(refused).toContain("active plugin");
    expect(read).not.toHaveProperty("schedule");
    expect(schedule).not.toHaveProperty("apply");
    expect(client).not.toHaveProperty("setAuto");
    expect(calls).toEqual([]);
    expect(acknowledged).toEqual([]);
    const sdk = server.pluginService.getApi("upgrade")!.sdk.system;
    expect(await read.check({ force: true })).toEqual(await sdk.appUpdate());
    expect(forced).toContain(true);
    await expect(
      read.check({ force: true }, AbortSignal.abort()),
    ).rejects.toThrow();
    expect(forced.filter(Boolean)).toHaveLength(1);
    const waiting = await schedule.schedule();
    expect(waiting.scheduled).not.toBeNull();
    expect((await schedule.schedule()).scheduled).toEqual(waiting.scheduled);
    expect(calls).toEqual(["wait"]);
    expect((await schedule.cancel()).scheduled).toBeNull();
    expect((await schedule.setAuto(false)).autoUpdate).toBe(false);
    await expect(result.acknowledge("")).rejects.toThrow();
    expect(acknowledged).toEqual([]);
    await result.acknowledge("receipt-3");
    expect(acknowledged).toEqual(["receipt-3"]);
    for (const bad of [
      {},
      { confirmInterruptingThreads: "true" },
      { confirmInterruptingThreads: true, targetVersion: "2" },
    ])
      await expect(Reflect.apply(client.apply, null, [bad])).rejects.toThrow();
    expect(calls).toEqual(["wait"]);
    await expect(
      client.apply({ confirmInterruptingThreads: false }),
    ).rejects.toMatchObject({ status: 409, code: "threads_running" });
    const send = sdk.applyAppUpdate.bind(sdk);
    const apply = vi
      .spyOn(sdk, "applyAppUpdate")
      .mockImplementationOnce(async (input) => {
        const response = await send(input);
        expect(response.activity.phase).toBe("restarting");
        throw Error("Lost launcher receipt");
      });
    await expect(
      client.apply({ confirmInterruptingThreads: true }),
    ).rejects.toThrow("Lost launcher receipt");
    expect(apply).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["wait", "refuse", "interrupt"]);
    await server.pluginService.setEnabled("upgrade", false);
    expect(() => client.apply({ confirmInterruptingThreads: true })).toThrow();
    expect(calls).toHaveLength(3);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await server.close();
  }
});

describe("/api/v1/system/app-update", () => {
  it("reports in-app updates as unavailable when bb runs without the launcher shim", () =>
    withTestHarness({ isDevelopment: false }, async (harness) => {
      const response = await harness.app.request(API);

      expect(response.status).toBe(200);
      const body = (await readJson(response)) as SystemAppUpdateStatus;
      expect(body.support).toEqual({
        kind: "unsupported",
        reason: "unmanaged",
      });
      expect(body.activity).toEqual({ phase: "idle" });
      expect(body.runningThreadCount).toBe(0);
      expect(body.scheduled).toBeNull();
    }));

  it("refuses to apply an update the launcher cannot perform", () =>
    withTestHarness({ isDevelopment: false }, async (harness) => {
      const response = await harness.app.request(`${API}/apply`, {
        body: JSON.stringify({ confirmInterruptingThreads: true }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });

      expect(response.status).toBe(409);
      expect(await readJson(response)).toMatchObject({
        code: "app_update_unsupported",
      });
    }));

  it("rejects malformed apply requests", () =>
    withTestHarness(async (harness) => {
      const response = await harness.app.request(`${API}/apply`, {
        body: JSON.stringify({}),
        headers: { "content-type": "application/json" },
        method: "POST",
      });

      expect(response.status).toBe(400);
    }));

  it("saves the automatic update setting", () =>
    withTestHarness({ isDevelopment: false }, async (harness) => {
      const setAuto = (enabled: boolean) =>
        harness.app.request(`${API}/auto`, {
          body: JSON.stringify({ enabled }),
          headers: { "content-type": "application/json" },
          method: "POST",
        });

      const turnedOn = await setAuto(true);
      expect(turnedOn.status).toBe(200);
      expect(
        ((await readJson(turnedOn)) as SystemAppUpdateStatus).autoUpdate,
      ).toBe(true);
      const status = (await readJson(
        await harness.app.request(API),
      )) as SystemAppUpdateStatus;
      expect(status.autoUpdate).toBe(true);
    }));

  it("refuses to schedule an update the launcher cannot perform", () =>
    withTestHarness({ isDevelopment: false }, async (harness) => {
      const response = await harness.app.request(`${API}/schedule`, {
        method: "POST",
      });

      expect(response.status).toBe(409);
      expect(await readJson(response)).toMatchObject({
        code: "app_update_unsupported",
      });
    }));

  it("does not let machine credentials update or dismiss results", () =>
    withTestHarness(async (harness) => {
      const responses = await Promise.all([
        harness.app.request(`${API}/apply`, {
          body: JSON.stringify({ confirmInterruptingThreads: true }),
          headers: {
            ...machineHeaders(harness),
            "content-type": "application/json",
          },
          method: "POST",
        }),
        harness.app.request(`${API}/acknowledge`, {
          body: JSON.stringify({ id: "result-1" }),
          headers: {
            ...machineHeaders(harness),
            "content-type": "application/json",
          },
          method: "POST",
        }),
        harness.app.request(`${API}/schedule`, {
          headers: machineHeaders(harness),
          method: "POST",
        }),
        harness.app.request(`${API}/schedule/cancel`, {
          headers: machineHeaders(harness),
          method: "POST",
        }),
        harness.app.request(`${API}/auto`, {
          body: JSON.stringify({ enabled: true }),
          headers: {
            ...machineHeaders(harness),
            "content-type": "application/json",
          },
          method: "POST",
        }),
      ]);

      for (const response of responses) {
        expect(response.status).toBe(403);
      }
    }));

  it("does not let machine credentials force launcher checks", async () => {
    const forced: boolean[] = [];
    const status: AppUpdateServiceStatus = {
      activity: { phase: "idle" },
      available: null,
      blocked: null,
      current: { commit: null, version: "1.0.0" },
      lastResult: null,
      runningThreadCount: 0,
      support: { kind: "supported", mode: "source" },
    };
    await withTestHarness(
      {
        appUpdateService: {
          acknowledgeResult: async () => status,
          apply: async () => status,
          dispose: () => undefined,
          getStatus: async ({ forceRefresh }) => {
            forced.push(forceRefresh);
            return status;
          },
        },
      },
      async (harness) => {
        await harness.app.request(`${API}?force=true`, {
          headers: machineHeaders(harness),
        });
        await harness.app.request(`${API}?force=true`);
      },
    );

    expect(forced).toEqual([false, true]);
  });
});
