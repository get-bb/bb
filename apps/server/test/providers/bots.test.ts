import { it, expect, vi } from "vitest";
import {
  installAiServices,
  installBbHarnessPlugin,
  lastAnswer,
  listen,
  toolLine,
} from "../helpers/bb-harness.js";
import {
  api,
  completedTurns,
  waitFor,
  createServerPlacedThread,
  send,
  waitForStatus,
  waitForTimeline,
} from "../helpers/server-placed.js";
import { createTestAppHarness } from "../helpers/test-app.js";

it("runs Bot as a server-side harness agent in one ordinary bb thread", async () => {
  const harness = await createTestAppHarness({
    seedFirstPartyProviders: false,
  });
  const stop = await listen(harness);
  try {
    await installAiServices(harness);
    await installBbHarnessPlugin(harness);
    const bots = await harness.pluginService.install("builtin:bots", {
      kind: "root",
    });
    expect([bots.status, bots.statusDetail]).toEqual(["running", null]);
    const enable = async (bbHarness: boolean) => {
      const answer = await harness.app.request("/api/v1/settings/experiments", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bbHarness }),
      });
      expect(answer.status).toBe(200);
    };
    expect(harness.deps.providerRegistry.get("bots")).toBeFalsy();
    await enable(true);
    const thread = await createServerPlacedThread(
      harness,
      "bots",
      "hello Moss",
    );
    await waitForTimeline(harness, thread.id, "echo: hello Moss", 10000);
    await waitForStatus(harness, thread.id, "idle");
    const call = (member: string, input?: object) =>
      api<{ result: unknown }>(harness, "POST", "/plugins/services/call", {
        service: "bots",
        member,
        id: thread.id,
        input,
      });
    const look = [0, 0, 0, 2, 0, 1];
    await call("update", { memory: "tea", look });
    expect((await call("profile")).result).toMatchObject({
      memory: "tea",
      look,
    });
    await send(
      harness,
      thread.id,
      toolLine("configure_bot", {
        text: JSON.stringify({ remember: "Earl Grey" }),
      }),
    );
    const pending = await waitFor("approval", async () => {
      const list = await api<{ id: string; status: string }[]>(
        harness,
        "GET",
        "/threads/" + thread.id + "/interactions",
      );
      return list.find((question) => question.status === "pending");
    });
    expect((await call("profile")).result).toMatchObject({ memory: "tea" });
    await api(
      harness,
      "POST",
      "/threads/" + thread.id + "/interactions/" + pending.id + "/resolve",
      { kind: "user_answer", answers: { save: { selected: ["yes"] } } },
    );
    await waitForStatus(harness, thread.id, "idle");
    expect((await call("profile")).result).toMatchObject({
      memory: "tea\nEarl Grey",
    });
    const now = Date.now;
    await call("update", {
      schedule: {
        minutes: 1,
        prompt: "check the garden " + "water ".repeat(120),
      },
    });
    vi.spyOn(Date, "now").mockImplementation(() => now() + 61000);
    await waitForStatus(harness, thread.id, "active", 22000);
    expect((await send(harness, thread.id, "another turn")).delivery).toBe(
      "queued",
    );
    await waitForTimeline(harness, thread.id, "echo: another turn", 20000);
    await waitForStatus(harness, thread.id, "idle");
    expect(completedTurns(harness, thread.id)).toEqual([
      "completed",
      "completed",
      "completed",
      "completed",
    ]);
    expect((await call("profile")).result).toMatchObject({
      lastResult: "Submitted",
    });
    await call("update", { paused: true });
    vi.restoreAllMocks();
    await enable(false);
    expect(harness.deps.providerRegistry.get("bots")).toBeFalsy();
    await enable(true);
    expect((await call("profile")).result).toMatchObject({
      paused: true,
      memory: "tea\nEarl Grey",
      look,
    });
    await send(harness, thread.id, "/content");
    await waitForTimeline(harness, thread.id, "content: ", 20000);
    await waitForStatus(harness, thread.id, "idle", 20000);
    const history = lastAnswer(harness, thread.id);
    expect(history).toContain("hello Moss");
    expect(history).toContain("Scheduled check-in");
    expect(history.indexOf("another turn")).toBeGreaterThan(
      history.indexOf("check the garden"),
    );
  } finally {
    vi.restoreAllMocks();
    await stop();
    await harness.cleanup();
  }
}, 60000);
