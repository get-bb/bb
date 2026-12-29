import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { environments, hosts, readThreadRunState } from "@bb/db";
import { deliverDetachedToolResult } from "../../src/services/plugins/detached-tool-result-delivery.js";
import {
  runPeriodicSweeps,
  runStartupRecoverySweep,
} from "../../src/services/system/periodic-sweeps.js";
import {
  completedItems,
  installBbHarness,
  lastAnswer,
  scriptLine,
  scriptRow,
  BB_HARNESS_PROVIDER_ID,
  setSeam,
  toolItems,
  toolLine,
  type ToolMode,
} from "../helpers/bb-harness.js";
import {
  api,
  completedTurns,
  createServerPlacedThread,
  storedRows,
  waitFor,
  waitForStatus,
} from "../helpers/server-placed.js";
import {
  acceptedAt,
  completedAt,
  queued,
  requestOf,
  sendAs,
  textOf,
  timeline,
  toolRunning,
  userTexts,
} from "../helpers/steer.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";
import { listQueuedThreadMessages } from "../helpers/message-queue.js";

const SLOW = 40_000;
vi.setConfig({ testTimeout: 60_000 });
const KINDS = ["a clean stop", "a crash"] as const;
type RestartKind = (typeof KINDS)[number];

const WORK: { mode: ToolMode; prompt: string; tool: string }[] = [
  { mode: "direct", prompt: toolLine("wait", { seconds: 4 }), tool: "wait" },
  {
    mode: "code-only",
    prompt: scriptLine(
      `await tools.wait({ seconds: 2 });\nawait tools.wait({ seconds: 2 });\nreturn "the script ran to its end";`,
    ),
    tool: "codemode",
  },
];

describe("bb harness: a message sent while it works, across a server restart and a stop", () => {
  let harness: TestAppHarness;

  beforeEach(async () => {
    setSeam({});
    harness = await createTestAppHarness({ seedFirstPartyProviders: false });
  }, 60_000);

  afterEach(async () => {
    vi.useRealTimers();
    setSeam({});
    await harness.cleanup();
    expect(harness.db.select().from(hosts).all()).toEqual([]);
    expect(harness.db.select().from(environments).all()).toEqual([]);
  });

  async function working(mode: ToolMode, prompt: string): Promise<string> {
    await installBbHarness(harness, mode);
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      prompt,
    );
    await waitFor(
      "the tool to be running",
      () => toolRunning(harness, thread.id),
      SLOW,
    );
    return thread.id;
  }

  function handedOver(threadId: string): Promise<true> {
    return waitFor(
      "the agent to hold the steer",
      () => readThreadRunState(harness.db, threadId).requests.length === 0,
      SLOW,
    );
  }

  async function restart(kind: RestartKind): Promise<void> {
    setSeam({ crashOnClose: kind === "a crash" });
    await harness.shutdown();
    vi.useFakeTimers({
      toFake: ["Date"],
      shouldAdvanceTime: true,
      now: Date.now() + 10_000,
    });
    setSeam({});
    const first = harness;
    harness = await createTestAppHarness({
      seedFirstPartyProviders: false,
      restartOn: { dataDir: first.config.dataDir, db: first.db },
    });
    await runStartupRecoverySweep(harness.deps);
    await harness.pluginService.reload();
    expect(
      harness.deps.providerRegistry.get(BB_HARNESS_PROVIDER_ID)?.placement,
    ).toBe("server");
  }

  for (const kind of KINDS) {
    for (const work of WORK) {
      it(`H2 (${work.mode}): a steer still waiting at ${kind} is delivered once, in its place, in the turn that carries on`, async () => {
        const threadId = await working(work.mode, work.prompt);
        await expect(
          sendAs(harness, threadId, "steer", "sent before the restart"),
        ).resolves.toMatchObject({ delivery: "sent" });
        const request = requestOf(
          storedRows(harness, threadId),
          "sent before the restart",
        );
        await handedOver(threadId);
        expect(
          acceptedAt(storedRows(harness, threadId), request.data.requestId),
        ).toEqual([]);

        await restart(kind);
        await waitForStatus(harness, threadId, "idle", SLOW);

        const rows = storedRows(harness, threadId);
        expect(completedTurns(harness, threadId)).toEqual(["completed"]);
        expect(rows.filter((row) => row.type === "turn/started")).toHaveLength(
          1,
        );
        const accepted = acceptedAt(rows, request.data.requestId);
        expect(accepted).toHaveLength(1);
        expect(
          completedAt(rows, (item) => item.tool === work.tool),
        ).toBeLessThan(accepted[0]!);
        expect(
          rows.filter(
            (row) =>
              row.type === "item/completed" &&
              (row.data.item as { text?: string }).text ===
                "echo: sent before the restart",
          ),
        ).toHaveLength(1);
        expect(lastAnswer(harness, threadId)).toBe(
          "echo: sent before the restart",
        );
        const tools = toolItems(completedItems(harness, threadId));
        if (work.tool === "codemode") {
          expect(scriptRow(tools)).toMatchObject({ status: "completed" });
        } else {
          expect(tools).toMatchObject([{ tool: "wait", status: "completed" }]);
        }

        const view = await timeline(harness, threadId);
        expect(view.pendingSteers).toEqual([]);
        expect(userTexts(view)).toEqual([
          work.prompt,
          "sent before the restart",
        ]);
        expect(
          view.rows.find((row) => row.text === "sent before the restart"),
        ).toMatchObject({ turnRequest: { kind: "steer", status: "accepted" } });
        expect(JSON.stringify(view)).not.toContain(
          "before the agent confirmed",
        );
      });
    }

    it(`H2: a turn already steered when the server went down for ${kind} is carried on with the steered message once, where it was`, async () => {
      const threadId = await working(
        "direct",
        toolLine("wait", { seconds: 2 }),
      );
      await sendAs(
        harness,
        threadId,
        "steer",
        toolLine("wait", { seconds: 5 }),
      );
      const request = requestOf(
        storedRows(harness, threadId),
        'wait {\\"seconds\\":5}',
      );
      await waitFor(
        "the steered tool to be running",
        () =>
          storedRows(harness, threadId).some(
            (row) =>
              row.type === "item/toolCall/progress" &&
              row.data.message === "waited 1s of 5s",
          ),
        SLOW,
      );
      const before = storedRows(harness, threadId);
      expect(acceptedAt(before, request.data.requestId)).toHaveLength(1);

      await restart(kind);
      await waitForStatus(harness, threadId, "idle", SLOW);

      const rows = storedRows(harness, threadId);
      expect(completedTurns(harness, threadId)).toEqual(["completed"]);
      expect(rows.filter((row) => row.type === "turn/started")).toHaveLength(1);
      expect(acceptedAt(rows, request.data.requestId)).toHaveLength(1);
      expect(
        toolItems(completedItems(harness, threadId)).map((item) => [
          item.tool,
          item.status,
          item.result,
        ]),
      ).toEqual([
        ["wait", "completed", "Waited 2 seconds."],
        ["wait", "completed", "Waited 5 seconds."],
      ]);
      expect(lastAnswer(harness, threadId)).toBe(
        "The tool returned:\n\nWaited 5 seconds.",
      );
      const view = await timeline(harness, threadId);
      expect(userTexts(view)).toEqual([
        toolLine("wait", { seconds: 2 }),
        toolLine("wait", { seconds: 5 }),
      ]);
      expect(view.pendingSteers).toEqual([]);
    });

    it(`H2: a queued message is still queued after ${kind} and starts the next turn when the turn that carried on ends`, async () => {
      const threadId = await working(
        "direct",
        toolLine("wait", { seconds: 4 }),
      );
      await expect(
        sendAs(
          harness,
          threadId,
          "queue-if-active",
          "queued before the restart",
        ),
      ).resolves.toMatchObject({ delivery: "queued" });

      await restart(kind);
      const kept = await queued(harness, threadId);
      if (kept.length > 0) {
        expect(kept.map(textOf)).toEqual(["queued before the restart"]);
      }
      await waitFor(
        "the queued message to be answered",
        () =>
          lastAnswer(harness, threadId) === "echo: queued before the restart",
        SLOW,
      );
      await waitForStatus(harness, threadId, "idle", SLOW);

      const rows = storedRows(harness, threadId);
      expect(completedTurns(harness, threadId)).toEqual([
        "completed",
        "completed",
      ]);
      const request = requestOf(rows, "queued before the restart");
      expect(request.data.target).toEqual({ kind: "new-turn" });
      expect(acceptedAt(rows, request.data.requestId)).toHaveLength(1);
      expect(
        rows.filter(
          (row) =>
            row.type === "client/turn/requested" &&
            JSON.stringify(row.data.input).includes(
              "queued before the restart",
            ),
        ),
      ).toHaveLength(1);
      expect(await queued(harness, threadId)).toEqual([]);
      expect(userTexts(await timeline(harness, threadId))).toEqual([
        toolLine("wait", { seconds: 4 }),
        "queued before the restart",
      ]);
    });
  }

  it("H2: a steer bb recorded but the agent never got before a crash is shown as rejected when the turn that carried on ends, and the model never reads it", async () => {
    const threadId = await working("direct", toolLine("wait", { seconds: 4 }));
    const bridge = harness.deps.providerRegistry.get(
      BB_HARNESS_PROVIDER_ID,
    )?.serverBridge;
    if (bridge === null || bridge === undefined) {
      throw new Error("bb harness has no bridge");
    }
    bridge.steerTurn = () => new Promise(() => {});
    await expect(
      sendAs(harness, threadId, "steer", "never reached the agent"),
    ).resolves.toMatchObject({ delivery: "sent" });
    const request = requestOf(
      storedRows(harness, threadId),
      "never reached the agent",
    );
    expect(readThreadRunState(harness.db, threadId).requests).toMatchObject([
      { kind: "steer", phase: "sent" },
    ]);

    await restart("a crash");
    await waitForStatus(harness, threadId, "idle", SLOW);

    const rows = storedRows(harness, threadId);
    expect(completedTurns(harness, threadId)).toEqual(["completed"]);
    expect(acceptedAt(rows, request.data.requestId)).toEqual([]);
    expect(rows.at(-1)).toMatchObject({
      type: "client/turn/rejected",
      data: {
        requestId: request.data.requestId,
        reason: "steer_unconfirmed",
        message: "The turn ended before the agent confirmed this steer",
      },
    });
    expect(lastAnswer(harness, threadId)).toBe(
      "The tool returned:\n\nWaited 4 seconds.",
    );
    const view = await timeline(harness, threadId);
    expect(view.pendingSteers).toEqual([]);
    expect(view.rows.at(-1)).toMatchObject({
      role: "user",
      text: "never reached the agent",
      turnRequest: { kind: "steer", status: "rejected" },
    });
    expect(readThreadRunState(harness.db, threadId).requests).toEqual([]);
  });

  async function noticeQueuedAtShutdown(): Promise<string> {
    await installBbHarness(harness, "direct");
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      "hello",
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    await deliverDetachedToolResult(harness.deps, {
      threadId: thread.id,
      toolName: "AskUserQuestion",
      presentation: null,
      response: {
        success: false,
        contentItems: [{ type: "inputText", text: "bb restarted" }],
      },
      wakeIdleThread: true,
      dispatch: "after-restart",
    });
    expect(waitsOf(thread.id)).toEqual([null]);
    expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
    setSeam({});
    await harness.shutdown();
    return thread.id;
  }

  const waitsOf = (threadId: string) =>
    listQueuedThreadMessages(harness.db, threadId).map((row) => row.waitingOn);

  const sweep = () =>
    runPeriodicSweeps({
      ...harness.deps,
      pluginSchedules: harness.pluginService,
      plugins: harness.pluginService,
    });

  async function expectNoticeTurn(threadId: string): Promise<void> {
    const told =
      "echo: Your earlier AskUserQuestion tool call failed:\n\nbb restarted";
    await waitFor(
      "the notice to be answered",
      () => lastAnswer(harness, threadId) === told,
      SLOW,
    );
    await waitForStatus(harness, threadId, "idle", SLOW);
    expect(completedTurns(harness, threadId)).toEqual([
      "completed",
      "completed",
    ]);
    expect(listQueuedThreadMessages(harness.db, threadId)).toEqual([]);
    expect(
      requestOf(storedRows(harness, threadId), "bb restarted").data,
    ).toMatchObject({
      initiator: "system",
      systemMessageKind: "tool-result-delivered",
      target: { kind: "new-turn" },
    });
  }

  it("H2: a notice put in the queue of an idle thread while the server shut down starts a turn after the restart, at the first sweep at the latest", async () => {
    const threadId = await noticeQueuedAtShutdown();
    const first = harness;
    harness = await createTestAppHarness({
      seedFirstPartyProviders: false,
      restartOn: { dataDir: first.config.dataDir, db: first.db },
    });
    await runStartupRecoverySweep(harness.deps);
    await harness.pluginService.reload();

    await sweep();
    await expectNoticeTurn(threadId);
  });

  it("H2: a sweep that runs while plugins are still loading waits for the thread's provider, and the notice then starts a turn", async () => {
    const threadId = await noticeQueuedAtShutdown();
    const first = harness;
    harness = await createTestAppHarness({
      seedFirstPartyProviders: false,
      restartOn: { dataDir: first.config.dataDir, db: first.db },
      deferProviderRegistrations: true,
    });
    await runStartupRecoverySweep(harness.deps);
    const early = sweep();
    await new Promise((done) => setTimeout(done, 300));
    expect(completedTurns(harness, threadId)).toEqual(["completed"]);
    await harness.pluginService.reload();
    harness.deps.providerRegistry.markRegistrationsSettled();
    await early;
    await expectNoticeTurn(threadId);
  });

  it("H2: a notice core set aside while the thread's provider was not there is sent when the provider comes back", async () => {
    const threadId = await noticeQueuedAtShutdown();
    const first = harness;
    harness = await createTestAppHarness({
      seedFirstPartyProviders: false,
      restartOn: { dataDir: first.config.dataDir, db: first.db },
    });
    await runStartupRecoverySweep(harness.deps);
    await sweep();
    expect(waitsOf(threadId)).toEqual(['{"kind":"provisioning"}']);
    expect(completedTurns(harness, threadId)).toEqual(["completed"]);

    await harness.pluginService.reload();
    await expectNoticeTurn(threadId);
  });

  it("H2: stopping a thread with a steer the model had not read shows the steer in the stopped turn, and the next message starts a new turn", async () => {
    const threadId = await working("direct", toolLine("wait", { seconds: 30 }));
    await sendAs(harness, threadId, "steer", "never read in this turn");
    const request = requestOf(
      storedRows(harness, threadId),
      "never read in this turn",
    );
    await waitFor(
      "the agent to have the steer",
      () => readThreadRunState(harness.db, threadId).requests.length === 0,
      SLOW,
    );
    await api(harness, "POST", `/threads/${threadId}/stop`);
    await waitForStatus(harness, threadId, "idle", SLOW);

    const stopped = storedRows(harness, threadId);
    expect(completedTurns(harness, threadId)).toEqual(["interrupted"]);
    const accepted = acceptedAt(stopped, request.data.requestId);
    expect(accepted).toHaveLength(1);
    expect(completedAt(stopped, (item) => item.tool === "wait")).toBeLessThan(
      accepted[0]!,
    );
    expect(accepted[0]).toBeLessThan(
      stopped.findIndex((row) => row.type === "turn/completed"),
    );
    const view = await timeline(harness, threadId);
    expect(view.pendingSteers).toEqual([]);
    expect(userTexts(view)).toEqual([
      toolLine("wait", { seconds: 30 }),
      "never read in this turn",
    ]);
    expect(JSON.stringify(view)).not.toContain("before the agent confirmed");
    expect(JSON.stringify(view)).not.toContain("echo: never read");

    await expect(
      sendAs(harness, threadId, "auto", "and then this"),
    ).resolves.toMatchObject({ delivery: "sent" });
    await waitFor(
      "the next message to be answered",
      () => lastAnswer(harness, threadId) === "echo: and then this",
      SLOW,
    );
    await waitForStatus(harness, threadId, "idle", SLOW);
    expect(completedTurns(harness, threadId)).toEqual([
      "interrupted",
      "completed",
    ]);
    expect(
      acceptedAt(storedRows(harness, threadId), request.data.requestId),
    ).toHaveLength(1);
  });

  it("H2: stopping a thread with messages queued leaves them queued and not sent, until one is sent by hand or a new message starts a turn", async () => {
    const threadId = await working("direct", toolLine("wait", { seconds: 30 }));
    for (const text of ["queued one", "queued two"]) {
      await expect(
        sendAs(harness, threadId, "queue-if-active", text),
      ).resolves.toMatchObject({ delivery: "queued" });
    }
    await api(harness, "POST", `/threads/${threadId}/stop`);
    await waitForStatus(harness, threadId, "idle", SLOW);
    await new Promise((done) => setTimeout(done, 1_500));

    expect(completedTurns(harness, threadId)).toEqual(["interrupted"]);
    const held = await queued(harness, threadId);
    expect(held.map(textOf)).toEqual(["queued one", "queued two"]);
    expect(
      storedRows(harness, threadId).filter(
        (row) => row.type === "client/turn/requested",
      ),
    ).toHaveLength(1);
    expect(
      storedRows(harness, threadId).some(
        (row) =>
          row.type === "system/thread/interrupted" &&
          row.data.reason === "manual-stop",
      ),
    ).toBe(true);

    await expect(
      api(
        harness,
        "POST",
        `/threads/${threadId}/queued-messages/${held[0]!.id}/send`,
        { mode: "auto" },
      ),
    ).resolves.toMatchObject({ delivery: "sent" });
    await waitFor(
      "the rest of the queue to be answered",
      () => lastAnswer(harness, threadId) === "echo: queued two",
      SLOW,
    );
    await waitForStatus(harness, threadId, "idle", SLOW);
    expect(completedTurns(harness, threadId)).toEqual([
      "interrupted",
      "completed",
      "completed",
    ]);
    expect(await queued(harness, threadId)).toEqual([]);
    expect(userTexts(await timeline(harness, threadId))).toEqual([
      toolLine("wait", { seconds: 30 }),
      "queued one",
      "queued two",
    ]);
  });
});
