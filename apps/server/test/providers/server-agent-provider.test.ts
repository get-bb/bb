import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { environments, hosts } from "@bb/db";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import {
  api,
  completedTurns,
  createServerPlacedThread,
  getThread,
  send,
  storedRows,
  storedTypes,
  timelineText,
  waitFor,
  waitForStatus,
  waitForTimeline,
  type StoredRow,
} from "../helpers/server-placed.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const PLUGIN_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../plugins/provider-pi-durable",
);
const PROVIDER_ID = "server-agent";
const SLOW = 20_000;

function createThread(harness: TestAppHarness, prompt: string) {
  return createServerPlacedThread(harness, PROVIDER_ID, prompt);
}

async function installServerAgent(harness: TestAppHarness): Promise<void> {
  const entry = await harness.pluginService.installPath(PLUGIN_ROOT);
  expect(entry.statusDetail ?? entry.status).toBe("running");
  const registration = harness.deps.providerRegistry.get(PROVIDER_ID);
  expect(registration?.placement).toBe("server");
  expect(registration?.serverBridge).not.toBeNull();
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

function streamedText(rows: StoredRow[], itemId: string): string {
  return rows
    .filter(
      (row) => row.type === "item/agentMessage/delta" && row.itemId === itemId,
    )
    .map((row) => String(row.data.delta))
    .join("");
}

describe("the server agent: a pi-durable harness as a server-placed provider", () => {
  let harness: TestAppHarness;

  beforeEach(async () => {
    harness = await createTestAppHarness({ seedFirstPartyProviders: false });
    await installServerAgent(harness);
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
