import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { environments, hosts, listStoredEventRows } from "@bb/db";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { textInput } from "../helpers/prompt-input.js";
import {
  api,
  completedTurns,
  contextClears,
  createServerPlacedThread,
  getThread,
  send,
  sendClearCommand,
  storedRows,
  storedTypes,
  timelineText,
  waitFor,
  waitForStatus,
  waitForTimeline,
  type StoredRow,
} from "../helpers/server-placed.js";
import {
  installBbHarnessPlugin,
  setToolMode,
  turnOnBbHarness,
} from "../helpers/bb-harness.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const PROVIDER_ID = "bb-harness";
const SLOW = 20_000;

function createThread(harness: TestAppHarness, prompt: string) {
  return createServerPlacedThread(harness, PROVIDER_ID, prompt);
}

async function installBbHarness(harness: TestAppHarness): Promise<void> {
  turnOnBbHarness(harness);
  const entry = await installBbHarnessPlugin(harness);
  expect(entry.statusDetail ?? entry.status).toBe("running");
  await setToolMode(harness, "direct");
  const registration = harness.deps.providerRegistry.get(PROVIDER_ID);
  expect(registration?.placement).toBe("server");
  expect(registration?.serverBridge).not.toBeNull();
}

async function bridgeProblems(harness: TestAppHarness): Promise<string[]> {
  const lines =
    (await harness.pluginService.readLogTail("bb--harness", 1_000)) ?? [];
  return lines.filter((line) => line.includes("server bridge"));
}

function itemRows(rows: StoredRow[], itemType: string): StoredRow[] {
  return rows.filter(
    (row) =>
      (row.type === "item/started" || row.type === "item/completed") &&
      (row.data.item as { type?: string } | undefined)?.type === itemType,
  );
}

function completedItems(
  rows: StoredRow[],
  itemType: string,
): Record<string, unknown>[] {
  return rows
    .filter((row) => row.type === "item/completed")
    .map((row) => row.data.item as Record<string, unknown>)
    .filter((item) => item.type === itemType);
}

async function askForContent(
  harness: TestAppHarness,
  threadId: string,
): Promise<string> {
  const before = completedItems(
    storedRows(harness, threadId),
    "agentMessage",
  ).length;
  await send(harness, threadId, "/content");
  const reply = await waitFor(
    "the reply to /content",
    () =>
      completedItems(storedRows(harness, threadId), "agentMessage").at(before),
    SLOW,
  );
  await waitForStatus(harness, threadId, "idle", SLOW);
  return String(reply.text);
}

function conversationIds(harness: TestAppHarness, threadId: string): string[] {
  return storedRows(harness, threadId)
    .filter((row) => row.type === "thread/identity")
    .map((row) => String(row.data.providerThreadId));
}

function forkThread(
  harness: TestAppHarness,
  sourceThreadId: string,
  body: Record<string, unknown> = {},
): Promise<{ id: string; status: string; title: string | null }> {
  return api(harness, "POST", "/threads/fork", { sourceThreadId, ...body });
}

function turnEnds(harness: TestAppHarness, threadId: string): number[] {
  return listStoredEventRows(harness.db, { threadId, afterSequence: 0 })
    .filter((row) => row.type === "turn/completed")
    .map((row) => row.sequence);
}

function streamedText(rows: StoredRow[], itemId: string): string {
  return rows
    .filter(
      (row) => row.type === "item/agentMessage/delta" && row.itemId === itemId,
    )
    .map((row) => String(row.data.delta))
    .join("");
}

describe("bb harness: a pi-durable harness as a server-placed provider", () => {
  let harness: TestAppHarness;

  beforeEach(async () => {
    harness = await createTestAppHarness({ seedFirstPartyProviders: false });
    await installBbHarness(harness);
  }, 60_000);

  afterEach(async () => {
    await harness.cleanup();
    expect(harness.db.select().from(hosts).all()).toEqual([]);
    expect(harness.db.select().from(environments).all()).toEqual([]);
  });

  it("B1: a message runs a pi-durable turn whose text streams into the timeline, and a second turn follows", async () => {
    const thread = await createThread(harness, "/long 60");
    expect(thread).toMatchObject({
      environmentId: null,
      projectId: PERSONAL_PROJECT_ID,
      providerId: PROVIDER_ID,
    });

    await waitForTimeline(harness, thread.id, "word1 word2", SLOW);
    expect(await getThread(harness, thread.id)).toMatchObject({
      status: "active",
    });
    await waitForTimeline(harness, thread.id, "end of the long reply", SLOW);
    await waitForStatus(harness, thread.id, "idle", SLOW);

    const rows = storedRows(harness, thread.id);
    expect(rows.map((row) => row.type)).toEqual(
      expect.arrayContaining([
        "client/turn/requested",
        "thread/identity",
        "turn/input/accepted",
        "turn/started",
        "item/started",
        "item/agentMessage/delta",
        "item/completed",
        "thread/tokenUsage/updated",
        "turn/completed",
      ]),
    );
    const [message] = completedItems(rows, "agentMessage");
    expect(completedItems(rows, "agentMessage")).toHaveLength(1);
    expect(String(message?.text)).toMatch(
      /^word1 word2 .*end of the long reply$/su,
    );
    const deltas = rows.filter((row) => row.type === "item/agentMessage/delta");
    expect(deltas.length).toBeGreaterThanOrEqual(3);
    expect(streamedText(rows, String(message?.id))).toBe(message?.text);
    expect(completedTurns(harness, thread.id)).toEqual(["completed"]);

    await expect(
      send(harness, thread.id, "second message"),
    ).resolves.toMatchObject({ delivery: "sent" });
    await waitForTimeline(harness, thread.id, "echo: second message", SLOW);
    await waitForStatus(harness, thread.id, "idle", SLOW);
    expect(completedTurns(harness, thread.id)).toEqual([
      "completed",
      "completed",
    ]);
    expect(
      storedTypes(harness, thread.id).filter((type) => type === "turn/started"),
    ).toHaveLength(2);
    expect(await getThread(harness, thread.id)).toMatchObject({
      environmentId: null,
      status: "idle",
    });
  }, 60_000);

  it("edits an earlier message in both the timeline and the model's history without a host", async () => {
    const { id } = await createThread(harness, "keep the apple");
    await waitForStatus(harness, id, "idle", SLOW);
    expect(await getThread(harness, id)).toMatchObject({
      canEditMessages: true,
    });
    expect(harness.deps.providerRegistry.supportsFork(PROVIDER_ID)).toBe(true);
    await send(harness, id, "replace the pear");
    await waitForStatus(harness, id, "idle", SLOW);
    const requests = listStoredEventRows(harness.db, {
      threadId: id,
      afterSequence: 0,
    }).filter((row) => row.type === "client/turn/requested");
    await send(harness, id, "discard the banana");
    await waitForStatus(harness, id, "idle", SLOW);
    const edit = (
      operationId: string,
      expectedRequestSequence: number,
      text: string,
    ) =>
      api<{ requestSequence: number }>(
        harness,
        "POST",
        `/threads/${id}/edit-message`,
        {
          operationId,
          expectedRequestSequence,
          input: textInput(text),
        },
      );
    const replace = () =>
      edit("replace", requests[1]!.sequence, "now an orange");
    const result = await replace();
    await waitForTimeline(harness, id, "echo: now an orange", SLOW);
    await waitForStatus(harness, id, "idle", SLOW);
    expect(await replace()).toEqual(result);
    expect(await timelineText(harness, id)).not.toMatch(/pear|banana/);
    const context = await askForContent(harness, id);
    expect(context).toContain("keep the apple");
    expect(context).toContain("now an orange");
    expect(context).not.toMatch(/pear|banana/);

    await edit("again", result.requestSequence, "now a lemon");
    await waitForTimeline(harness, id, "echo: now a lemon", SLOW);
    await waitForStatus(harness, id, "idle", SLOW);
    const again = await askForContent(harness, id);
    expect(again).toContain("keep the apple");
    expect(again).toContain("now a lemon");
    expect(again).not.toMatch(/pear|banana|orange/);

    await edit("first", requests[0]!.sequence, "start with a plum");
    await waitForTimeline(harness, id, "echo: start with a plum", SLOW);
    await waitForStatus(harness, id, "idle", SLOW);
    const fresh = await askForContent(harness, id);
    expect(fresh).toContain("start with a plum");
    expect(fresh).not.toMatch(/apple|orange|lemon/);
    expect(await bridgeProblems(harness)).toEqual([]);
  }, 60_000);

  it("forks at the end or after an earlier message, and each copy goes its own way", async () => {
    const { id } = await createThread(harness, "keep the apple");
    await waitForStatus(harness, id, "idle", SLOW);
    await send(harness, id, "and the pear");
    await waitForStatus(harness, id, "idle", SLOW);

    const tip = await forkThread(harness, id);
    const early = await forkThread(harness, id, {
      sourceSeqEnd: turnEnds(harness, id)[0],
    });
    for (const fork of [tip, early]) {
      expect(await getThread(harness, fork.id)).toMatchObject({
        environmentId: null,
        originKind: "fork",
        sourceThreadId: id,
        status: "idle",
        title: "(1) keep the apple",
      });
    }
    expect(await timelineText(harness, tip.id)).toMatch(/apple[^]*pear/);
    expect(await timelineText(harness, early.id)).toContain("apple");
    expect(await timelineText(harness, early.id)).not.toContain("pear");

    await send(harness, early.id, "with a plum");
    await waitForTimeline(harness, early.id, "echo: with a plum", SLOW);
    await waitForStatus(harness, early.id, "idle", SLOW);
    const earlyContext = await askForContent(harness, early.id);
    expect(earlyContext).toMatch(/apple[^]*plum/);
    expect(earlyContext).not.toContain("pear");
    const tipContext = await askForContent(harness, tip.id);
    expect(tipContext).toMatch(/apple[^]*pear/);
    expect(tipContext).not.toContain("plum");
    expect(await askForContent(harness, id)).not.toContain("plum");

    const plum = listStoredEventRows(harness.db, {
      threadId: early.id,
      afterSequence: 0,
    }).find(
      (row) =>
        row.type === "client/turn/requested" && row.data.includes("a plum"),
    );
    await api(harness, "POST", `/threads/${early.id}/edit-message`, {
      operationId: "edit-in-fork",
      expectedRequestSequence: plum!.sequence,
      input: textInput("with a fig"),
    });
    await waitForTimeline(harness, early.id, "echo: with a fig", SLOW);
    await waitForStatus(harness, early.id, "idle", SLOW);
    const edited = await askForContent(harness, early.id);
    expect(edited).toMatch(/apple[^]*fig/);
    expect(edited).not.toContain("plum");

    await api(harness, "DELETE", `/threads/${id}`, {
      childThreadsConfirmed: true,
    });
    expect(await askForContent(harness, tip.id)).toContain("apple");
    expect(await bridgeProblems(harness)).toEqual([]);
  }, 60_000);

  it("forks a working thread without its unfinished turn, and starts on the fork's own prompt", async () => {
    const { id } = await createThread(harness, "keep the apple");
    await waitForStatus(harness, id, "idle", SLOW);
    await send(harness, id, "/long 400");
    await waitForTimeline(harness, id, "word1 word2", SLOW);

    const fork = await forkThread(harness, id, {
      input: textInput("/content"),
    });
    await waitForStatus(harness, fork.id, "idle", SLOW);
    const context = String(
      completedItems(storedRows(harness, fork.id), "agentMessage").at(-1)?.text,
    );
    expect(context).toContain("keep the apple");
    expect(context).not.toMatch(/long 400|word1/);
    expect(await getThread(harness, id)).toMatchObject({ status: "active" });

    const first = await createThread(harness, "/long 400");
    await waitForTimeline(harness, first.id, "word1 word2", SLOW);
    const empty = await forkThread(harness, first.id);
    expect(await askForContent(harness, empty.id)).not.toMatch(
      /long 400|word1/,
    );
    for (const threadId of [id, first.id]) {
      await api(harness, "POST", `/threads/${threadId}/stop`);
      await waitForStatus(harness, threadId, "idle", SLOW);
    }
    expect(await askForContent(harness, id)).toContain("long 400");
    expect(await bridgeProblems(harness)).toEqual([]);
  }, 60_000);

  it("gives a side chat's quote to the model with its first message, and only once", async () => {
    const { id } = await createThread(harness, "keep the apple");
    await waitForStatus(harness, id, "idle", SLOW);
    const seed = "Replying to this earlier message: the quince";
    const chat = await forkThread(harness, id, {
      agentContextSeed: [
        { type: "text", text: seed, mentions: [], visibility: "agent-only" },
      ],
      lifecycleOwnerThreadId: id,
      sourceSeqEnd: turnEnds(harness, id)[0],
      visibility: "hidden",
    });
    expect(await getThread(harness, chat.id)).toMatchObject({
      status: "idle",
      visibility: "hidden",
    });
    expect(storedTypes(harness, chat.id)).not.toContain("turn/started");
    expect(await timelineText(harness, chat.id)).not.toContain("quince");

    await send(harness, chat.id, "tell me more");
    await waitForStatus(harness, chat.id, "idle", SLOW);
    await send(harness, chat.id, "and more");
    await waitForStatus(harness, chat.id, "idle", SLOW);
    const context = await askForContent(harness, chat.id);
    expect(context).toMatch(/apple[^]*the quince(?:\\+n){2}tell me more/);
    expect(context.split("the quince")).toHaveLength(2);
    expect(await askForContent(harness, id)).not.toContain("quince");
  }, 60_000);

  it("stops a running harness turn before editing it", async () => {
    const { id } = await createThread(harness, "/long 400");
    await waitForTimeline(harness, id, "word1 word2", SLOW);
    await api(harness, "POST", `/threads/${id}/edit-message`, {
      operationId: "running",
      input: textInput("short instead"),
    });
    await waitForTimeline(harness, id, "echo: short instead", SLOW);
    await waitForStatus(harness, id, "idle", SLOW);
    expect(completedTurns(harness, id)).toEqual(["completed"]);
    expect(await timelineText(harness, id)).not.toContain("word1 word2");
  }, 60_000);

  it("B1: reasoning and usage reach bb", async () => {
    const thread = await createThread(harness, "/think the answer");
    await waitForTimeline(harness, thread.id, "echo: the answer", SLOW);
    await waitForStatus(harness, thread.id, "idle", SLOW);
    const rows = storedRows(harness, thread.id);
    expect(completedItems(rows, "reasoning")).toEqual([
      expect.objectContaining({
        content: ["Thinking about: the answer"],
      }),
    ]);
    expect(itemRows(rows, "reasoning")).toHaveLength(2);
    const usage = rows.find((row) => row.type === "thread/tokenUsage/updated");
    expect(usage?.data).toMatchObject({
      tokenUsage: {
        modelContextWindow: 128_000,
        last: { outputTokens: expect.any(Number) },
      },
    });
    expect(
      (usage?.data.tokenUsage as { last: { outputTokens: number } }).last
        .outputTokens,
    ).toBeGreaterThan(0);
  }, 60_000);

  it("B1: stopping a running turn aborts the pi run and the thread goes idle", async () => {
    const thread = await createThread(harness, "/long 400");
    await waitForTimeline(harness, thread.id, "word1 word2", SLOW);
    expect(await getThread(harness, thread.id)).toMatchObject({
      status: "active",
    });

    await api(harness, "POST", `/threads/${thread.id}/stop`);
    await waitForStatus(harness, thread.id, "idle", SLOW);
    expect(completedTurns(harness, thread.id)).toEqual(["interrupted"]);
    expect(storedTypes(harness, thread.id)).toContain(
      "system/thread/interrupted",
    );
    expect(await timelineText(harness, thread.id)).not.toContain(
      "end of the long reply",
    );

    await send(harness, thread.id, "after the stop");
    await waitForTimeline(harness, thread.id, "echo: after the stop", SLOW);
    await waitForStatus(harness, thread.id, "idle", SLOW);
    expect(completedTurns(harness, thread.id)).toEqual([
      "interrupted",
      "completed",
    ]);
  }, 60_000);

  it("B1: clearing the context, by the route or by /clear, gives the model a new conversation with nothing from before", async () => {
    const thread = await createThread(harness, "remember the apple");
    await waitForTimeline(harness, thread.id, "echo: remember the apple", SLOW);
    await waitForStatus(harness, thread.id, "idle", SLOW);
    expect(await askForContent(harness, thread.id)).toContain(
      "remember the apple",
    );

    await api(harness, "POST", `/threads/${thread.id}/context/clear`);
    expect(contextClears(harness, thread.id)).toBe(1);
    const afterRoute = await askForContent(harness, thread.id);
    expect(afterRoute).toContain("/content");
    expect(afterRoute).not.toContain("remember the apple");

    await send(harness, thread.id, "remember the pear");
    await waitForTimeline(harness, thread.id, "echo: remember the pear", SLOW);
    await waitForStatus(harness, thread.id, "idle", SLOW);
    await sendClearCommand(harness, thread.id);
    expect(contextClears(harness, thread.id)).toBe(2);
    const afterCommand = await askForContent(harness, thread.id);
    expect(afterCommand).not.toContain("remember the pear");
    expect(afterCommand).not.toContain("remember the apple");

    const identities = conversationIds(harness, thread.id);
    expect(identities).toHaveLength(3);
    expect(new Set(identities).size).toBe(3);
    expect(
      completedItems(storedRows(harness, thread.id), "agentMessage").map(
        (item) => item.text,
      ),
    ).toContain("echo: remember the apple");
    expect(await getThread(harness, thread.id)).toMatchObject({
      environmentId: null,
      status: "idle",
    });
  }, 60_000);

  it("B1: a turn the model fails ends in a readable error and the next message works", async () => {
    const thread = await createThread(
      harness,
      "/fail the echo model was told to fail",
    );
    await waitFor(
      "the failed turn to settle",
      async () => {
        const current = await getThread(harness, thread.id);
        return current.status !== "active" && current.status !== "starting"
          ? current
          : null;
      },
      SLOW,
    );
    expect(completedTurns(harness, thread.id)).toEqual(["failed"]);
    expect(await timelineText(harness, thread.id)).toContain(
      "the echo model was told to fail",
    );

    await send(harness, thread.id, "once more");
    await waitForTimeline(harness, thread.id, "echo: once more", SLOW);
    await waitForStatus(harness, thread.id, "idle", SLOW);
  }, 60_000);
});

type RestartKind = "a clean stop" | "a crash";

interface FlightCase {
  during: string;
  prompt: string;
  inFlight: (rows: StoredRow[]) => boolean;
  finalText: string;
}

const LONG_WORDS = 240;

function longReply(words: number): string {
  const lines: string[] = [];
  for (let at = 0; at < words; at += 10) {
    lines.push(
      Array.from(
        { length: Math.min(10, words - at) },
        (_, index) => `word${at + index + 1}`,
      ).join(" "),
    );
  }
  return `${lines.join("\n")}\nend of the long reply`;
}

const FLIGHT_CASES: FlightCase[] = [
  {
    during: "a sleeping tool",
    prompt: '/tool wait {"seconds":4}',
    inFlight: (rows) =>
      rows.some(
        (row) =>
          row.type === "item/toolCall/progress" &&
          row.data.message === "waited 1s of 4s",
      ),
    finalText: "The tool returned:\n\nWaited 4 seconds.",
  },
  {
    during: "streaming text",
    prompt: `/long ${LONG_WORDS}`,
    inFlight: (rows) =>
      rows
        .filter((row) => row.type === "item/agentMessage/delta")
        .map((row) => String(row.data.delta))
        .join("")
        .includes("word31 "),
    finalText: longReply(LONG_WORDS),
  },
];

function setCrashOnClose(crash: boolean): void {
  (globalThis as Record<string, unknown>).__bbHarnessTestSeam = {
    crashOnClose: crash,
  };
}

function itemEventCounts(
  rows: StoredRow[],
): Map<string, { started: number; completed: number }> {
  const counts = new Map<string, { started: number; completed: number }>();
  for (const row of rows) {
    if (row.type !== "item/started" && row.type !== "item/completed") {
      continue;
    }
    const id = String((row.data.item as { id?: string }).id);
    const count = counts.get(id) ?? { started: 0, completed: 0 };
    if (row.type === "item/started") {
      count.started += 1;
    } else {
      count.completed += 1;
    }
    counts.set(id, count);
  }
  return counts;
}

describe("bb harness across a server restart", () => {
  let harness: TestAppHarness;

  beforeEach(async () => {
    setCrashOnClose(false);
    harness = await createTestAppHarness({ seedFirstPartyProviders: false });
    await installBbHarness(harness);
  }, 60_000);

  afterEach(async () => {
    setCrashOnClose(false);
    await harness.cleanup();
    expect(harness.db.select().from(hosts).all()).toEqual([]);
    expect(harness.db.select().from(environments).all()).toEqual([]);
  });

  async function restart(kind: RestartKind): Promise<void> {
    setCrashOnClose(kind === "a crash");
    await harness.shutdown();
    setCrashOnClose(false);
    const first = harness;
    harness = await createTestAppHarness({
      seedFirstPartyProviders: false,
      restartOn: { dataDir: first.config.dataDir, db: first.db },
    });
    expect(harness.deps.providerRegistry.get(PROVIDER_ID)).toBeNull();
    await harness.pluginService.reload();
    expect(harness.deps.providerRegistry.get(PROVIDER_ID)?.placement).toBe(
      "server",
    );
  }

  for (const kind of ["a clean stop", "a crash"] satisfies RestartKind[]) {
    for (const flight of FLIGHT_CASES) {
      it(`B2: a turn in flight during ${flight.during} carries on after ${kind} and finishes`, async () => {
        const thread = await createThread(harness, flight.prompt);
        await waitFor(
          "the turn to be in flight",
          () => flight.inFlight(storedRows(harness, thread.id)),
          SLOW,
        );
        const before = storedRows(harness, thread.id);
        expect(before.map((row) => row.type)).not.toContain("turn/completed");
        expect(await getThread(harness, thread.id)).toMatchObject({
          status: "active",
        });

        await restart(kind);

        expect(await getThread(harness, thread.id)).toMatchObject({
          environmentId: null,
          status: "active",
        });
        await waitForStatus(harness, thread.id, "idle", 40_000);

        const rows = storedRows(harness, thread.id);
        const types = rows.map((row) => row.type);
        expect(rows.length).toBeGreaterThan(before.length);
        expect(types.filter((type) => type === "turn/started")).toHaveLength(1);
        expect(
          types.filter((type) => type === "turn/input/accepted"),
        ).toHaveLength(1);
        expect(
          types.filter((type) => type === "client/turn/requested"),
        ).toHaveLength(1);
        expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
        expect(types.indexOf("turn/completed")).toBeGreaterThanOrEqual(
          before.length,
        );
        expect(types).not.toContain("system/thread/interrupted");
        expect(types).not.toContain("system/error");

        const counts = itemEventCounts(rows);
        expect(counts.size).toBeGreaterThan(0);
        for (const [itemId, count] of counts) {
          expect({ itemId, ...count }).toEqual({
            itemId,
            started: 1,
            completed: 1,
          });
        }
        const messages = completedItems(rows, "agentMessage");
        for (const message of messages) {
          expect(streamedText(rows, String(message.id))).toBe(message.text);
        }
        expect(messages.at(-1)?.text).toBe(flight.finalText);
        const progress = rows
          .filter((row) => row.type === "item/toolCall/progress")
          .map((row) => String(row.data.message));
        expect(new Set(progress).size).toBe(progress.length);

        const timeline = await timelineText(harness, thread.id);
        expect(timeline).toContain(
          JSON.stringify(flight.finalText).slice(1, -1),
        );
        expect(timeline.toLowerCase()).not.toContain("daemon");
        expect(JSON.stringify(rows).toLowerCase()).not.toContain("daemon");

        expect(await bridgeProblems(harness)).toEqual([]);

        await send(harness, thread.id, "after the restart");
        await waitForTimeline(
          harness,
          thread.id,
          "echo: after the restart",
          SLOW,
        );
        await waitForStatus(harness, thread.id, "idle", SLOW);
        expect(completedTurns(harness, thread.id)).toEqual([
          "completed",
          "completed",
        ]);
      }, 90_000);
    }
  }

  it("starts a fork that nobody wrote to before the restart", async () => {
    const { id } = await createThread(harness, "keep the apple");
    await waitForStatus(harness, id, "idle", SLOW);
    const fork = await forkThread(harness, id);
    await restart("a crash");
    expect(await askForContent(harness, fork.id)).toContain("keep the apple");
    expect(await bridgeProblems(harness)).toEqual([]);
  }, 60_000);

  it("B2: work the bridge no longer has ends as interrupted by the restart, with no word of a daemon", async () => {
    const thread = await createThread(harness, '/tool wait {"seconds":30}');
    await waitFor(
      "the tool to be running",
      () =>
        storedRows(harness, thread.id).some(
          (row) => row.type === "item/toolCall/progress",
        ),
      SLOW,
    );
    setCrashOnClose(true);
    await harness.shutdown();
    const storage = join(
      harness.config.dataDir,
      "plugins",
      "bb--harness",
      "files",
    );
    for (const suffix of ["", "-wal", "-shm"]) {
      await rm(join(storage, `harness.sqlite${suffix}`), { force: true });
    }
    await restart("a clean stop");

    await waitForStatus(harness, thread.id, "error", SLOW);
    expect(completedTurns(harness, thread.id)).toEqual(["interrupted"]);
    const rows = storedRows(harness, thread.id);
    expect(
      rows.find((row) => row.type === "system/thread/interrupted")?.data,
    ).toMatchObject({ reason: "server-restarted" });
    expect(rows.find((row) => row.type === "system/error")?.data).toMatchObject(
      {
        message: "Thread interrupted because the bb server restarted",
      },
    );
    const timeline = await timelineText(harness, thread.id);
    expect(timeline).toContain("bb server restarted");
    expect(timeline.toLowerCase()).not.toContain("daemon");
    expect(JSON.stringify(rows).toLowerCase()).not.toContain("daemon");
  }, 90_000);
});
