import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { environments, events, getThread as readThread, hosts } from "@bb/db";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { textInput } from "../helpers/prompt-input.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const PLUGIN_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../fixtures/plugins/bb-plugin-echo-server",
);
const PROVIDER_ID = "echo-server-agent";

interface BridgeLogEntry {
  call: string;
  threadId: string;
  detail?: unknown;
}

interface ThreadBody {
  id: string;
  status: string;
  environmentId: string | null;
  projectId: string;
  providerId: string;
}

interface StoredRow {
  type: string;
  turnId: string | null;
  data: Record<string, unknown>;
}

function bridgeLog(): BridgeLogEntry[] {
  const globals = globalThis as { __echoServerBridgeLog?: BridgeLogEntry[] };
  globals.__echoServerBridgeLog ??= [];
  return globals.__echoServerBridgeLog;
}

function bridgeCalls(threadId: string): string[] {
  return bridgeLog()
    .filter((entry) => entry.threadId === threadId)
    .map((entry) => entry.call);
}

function storedRows(harness: TestAppHarness, threadId: string): StoredRow[] {
  return harness.db
    .select({ type: events.type, turnId: events.turnId, data: events.data })
    .from(events)
    .where(eq(events.threadId, threadId))
    .orderBy(events.sequence)
    .all()
    .map((row) => ({
      type: row.type,
      turnId: row.turnId,
      data: JSON.parse(row.data) as Record<string, unknown>,
    }));
}

function storedTypes(harness: TestAppHarness, threadId: string): string[] {
  return storedRows(harness, threadId).map((row) => row.type);
}

async function waitFor<T>(
  what: string,
  read: () =>
    | T
    | null
    | undefined
    | false
    | Promise<T | null | undefined | false>,
  timeoutMs = 5_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== null && value !== undefined && value !== false) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((done) => setTimeout(done, 10));
  }
}

async function api<T>(
  harness: TestAppHarness,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await harness.app.request(`/api/v1${path}`, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${method} ${path} -> ${response.status}: ${text}`);
  }
  return JSON.parse(text) as T;
}

function getThread(harness: TestAppHarness, threadId: string) {
  return api<ThreadBody>(harness, "GET", `/threads/${threadId}`);
}

async function timelineText(
  harness: TestAppHarness,
  threadId: string,
): Promise<string> {
  return JSON.stringify(
    await api<unknown>(harness, "GET", `/threads/${threadId}/timeline`),
  );
}

function createThread(harness: TestAppHarness, prompt: string) {
  return api<ThreadBody>(harness, "POST", "/threads", {
    origin: "app",
    projectId: PERSONAL_PROJECT_ID,
    providerId: PROVIDER_ID,
    input: textInput(prompt),
    environment: { type: "project-default" },
  });
}

function send(harness: TestAppHarness, threadId: string, prompt: string) {
  return api<{ delivery: string }>(
    harness,
    "POST",
    `/threads/${threadId}/send`,
    {
      input: textInput(prompt),
      mode: "auto",
    },
  );
}

function waitForStatus(
  harness: TestAppHarness,
  threadId: string,
  status: string,
) {
  return waitFor(`thread ${threadId} to be ${status}`, async () => {
    const thread = await getThread(harness, threadId);
    return thread.status === status ? thread : null;
  });
}

function waitForTimeline(
  harness: TestAppHarness,
  threadId: string,
  text: string,
) {
  return waitFor(`"${text}" in the timeline`, async () =>
    (await timelineText(harness, threadId)).includes(text),
  );
}

function completedTurns(harness: TestAppHarness, threadId: string): string[] {
  return storedRows(harness, threadId)
    .filter((row) => row.type === "turn/completed")
    .map((row) => String(row.data.status));
}

async function installEchoServer(harness: TestAppHarness): Promise<void> {
  const entry = await harness.pluginService.installPath(PLUGIN_ROOT);
  expect(entry.statusDetail ?? entry.status).toBe("running");
  const registration = harness.deps.providerRegistry.get(PROVIDER_ID);
  expect(registration?.placement).toBe("server");
  expect(registration?.serverBridge).not.toBeNull();
}

describe("a provider placed in the bb server", () => {
  let harness: TestAppHarness;

  beforeEach(async () => {
    bridgeLog().length = 0;
    harness = await createTestAppHarness({ seedFirstPartyProviders: false });
    await installEchoServer(harness);
  });

  afterEach(async () => {
    await harness.cleanup();
    expect(harness.db.select().from(hosts).all()).toEqual([]);
    expect(harness.db.select().from(environments).all()).toEqual([]);
  });

  it("A1+A2: a thread with no environment streams a reply and takes a second turn", async () => {
    const thread = await createThread(harness, "hello server");
    expect(thread).toMatchObject({
      environmentId: null,
      projectId: PERSONAL_PROJECT_ID,
      providerId: PROVIDER_ID,
    });

    await waitForTimeline(harness, thread.id, "echo: hello server");
    await waitForStatus(harness, thread.id, "idle");
    const firstTurnTypes = storedTypes(harness, thread.id);
    expect(firstTurnTypes).toEqual(
      expect.arrayContaining([
        "client/turn/requested",
        "thread/identity",
        "turn/input/accepted",
        "turn/started",
        "item/started",
        "item/agentMessage/delta",
        "item/completed",
        "turn/completed",
      ]),
    );
    expect(
      firstTurnTypes.filter((type) => type === "item/agentMessage/delta")
        .length,
    ).toBeGreaterThanOrEqual(2);
    expect(completedTurns(harness, thread.id)).toEqual(["completed"]);
    expect(bridgeCalls(thread.id)).toEqual(["threadStart", "turnStart"]);

    await expect(
      send(harness, thread.id, "second message"),
    ).resolves.toMatchObject({ delivery: "sent" });
    await waitForTimeline(harness, thread.id, "echo: second message");
    await waitForStatus(harness, thread.id, "idle");
    expect(completedTurns(harness, thread.id)).toEqual([
      "completed",
      "completed",
    ]);
    expect(bridgeCalls(thread.id)).toEqual([
      "threadStart",
      "turnStart",
      "turnStart",
    ]);
    expect(await getThread(harness, thread.id)).toMatchObject({
      environmentId: null,
      status: "idle",
    });
  });

  it("A3: stopping a running turn settles it interrupted and the thread goes idle", async () => {
    const thread = await createThread(harness, "slow walk");
    await waitForTimeline(harness, thread.id, "working on: slow walk");
    expect(await getThread(harness, thread.id)).toMatchObject({
      status: "active",
    });

    await api(harness, "POST", `/threads/${thread.id}/stop`);
    await waitForStatus(harness, thread.id, "idle");
    expect(completedTurns(harness, thread.id)).toEqual(["interrupted"]);
    expect(storedTypes(harness, thread.id)).toContain(
      "system/thread/interrupted",
    );
    expect(bridgeCalls(thread.id)).toEqual([
      "threadStart",
      "turnStart",
      "threadStop",
    ]);

    await send(harness, thread.id, "after the stop");
    await waitForTimeline(harness, thread.id, "echo: after the stop");
    await waitForStatus(harness, thread.id, "idle");
    expect(completedTurns(harness, thread.id)).toEqual([
      "interrupted",
      "completed",
    ]);
    expect(bridgeCalls(thread.id).slice(3)).toEqual([
      "threadResume",
      "turnStart",
    ]);
  });

  it("A4: the bridge opens a turn by itself with no user message", async () => {
    const thread = await createThread(harness, "wake me later");
    await waitForTimeline(harness, thread.id, "echo: wake me later");
    await waitForStatus(harness, thread.id, "idle");
    const requestsBeforeWake = storedTypes(harness, thread.id).filter(
      (type) => type === "client/turn/requested",
    ).length;
    const statuses: string[] = [];
    const unsubscribe = harness.hub.onChangedMessage(() => {
      const status = readThread(harness.db, thread.id)?.status;
      if (status !== undefined && statuses.at(-1) !== status) {
        statuses.push(status);
      }
    });

    await waitFor("the bridge to wake the thread", () =>
      bridgeCalls(thread.id).includes("wake"),
    );
    await waitForTimeline(
      harness,
      thread.id,
      "woke by itself after: wake me later",
    );
    await waitForStatus(harness, thread.id, "idle");
    unsubscribe();

    const rows = storedRows(harness, thread.id);
    const started = rows.filter((row) => row.type === "turn/started");
    expect(started).toHaveLength(2);
    expect(completedTurns(harness, thread.id)).toEqual([
      "completed",
      "completed",
    ]);
    expect(
      rows.filter((row) => row.type === "client/turn/requested"),
    ).toHaveLength(requestsBeforeWake);
    expect(statuses).toEqual(["idle", "active", "idle"]);
    expect(bridgeCalls(thread.id)).toEqual([
      "threadStart",
      "turnStart",
      "wake",
    ]);
  });

  it("A5: a question raised by the bridge is answered through the API", async () => {
    const thread = await createThread(harness, "ask me first");
    const pending = await waitFor("a pending interaction", async () => {
      const list = await api<
        { id: string; status: string; payload: { kind: string } }[]
      >(harness, "GET", `/threads/${thread.id}/interactions`);
      return list.find((interaction) => interaction.status === "pending");
    });
    expect(pending.payload.kind).toBe("user_question");
    expect(await getThread(harness, thread.id)).toMatchObject({
      status: "active",
    });

    await api(
      harness,
      "POST",
      `/threads/${thread.id}/interactions/${pending.id}/resolve`,
      { kind: "user_answer", answers: { flavor: { selected: ["loud"] } } },
    );
    await waitForTimeline(harness, thread.id, "answered: loud");
    await waitForStatus(harness, thread.id, "idle");
    expect(
      bridgeLog().find(
        (entry) =>
          entry.threadId === thread.id && entry.call === "interaction.resolved",
      )?.detail,
    ).toEqual({
      kind: "user_answer",
      answers: { flavor: { selected: ["loud"] } },
    });
    const settled = await api<{ status: string }>(
      harness,
      "GET",
      `/threads/${thread.id}/interactions/${pending.id}`,
    );
    expect(settled.status).toBe("resolved");
  });

  it("A6: after a restart a running turn is settled and a new message works", async () => {
    const finished = await createThread(harness, "before restart");
    await waitForTimeline(harness, finished.id, "echo: before restart");
    await waitForStatus(harness, finished.id, "idle");
    const running = await createThread(harness, "slow at shutdown");
    await waitForTimeline(harness, running.id, "working on: slow at shutdown");
    expect(await getThread(harness, running.id)).toMatchObject({
      status: "active",
    });

    await harness.shutdown();
    const first = harness;
    harness = await createTestAppHarness({
      seedFirstPartyProviders: false,
      restartOn: { dataDir: first.config.dataDir, db: first.db },
    });
    bridgeLog().length = 0;
    expect(harness.deps.providerRegistry.get(PROVIDER_ID)).toBeNull();
    await harness.pluginService.reload();
    expect(harness.deps.providerRegistry.get(PROVIDER_ID)?.placement).toBe(
      "server",
    );

    const settled = await waitForStatus(harness, running.id, "error");
    expect(settled.environmentId).toBeNull();
    expect(completedTurns(harness, running.id)).toEqual(["interrupted"]);
    expect(storedTypes(harness, running.id)).toContain(
      "system/thread/interrupted",
    );
    expect(await getThread(harness, finished.id)).toMatchObject({
      status: "idle",
    });

    await send(harness, finished.id, "after restart");
    await waitForTimeline(harness, finished.id, "echo: after restart");
    await waitForStatus(harness, finished.id, "idle");
    expect(bridgeCalls(finished.id)).toEqual(["threadResume", "turnStart"]);

    await send(harness, running.id, "pick up again");
    await waitForTimeline(harness, running.id, "echo: pick up again");
    await waitForStatus(harness, running.id, "idle");
    expect(bridgeCalls(running.id)).toEqual(["threadResume", "turnStart"]);
    expect(completedTurns(harness, running.id)).toEqual([
      "interrupted",
      "completed",
    ]);
  });

  it("runs a plugin tool the bridge calls and settles a turn the bridge refuses", async () => {
    const thread = await createThread(harness, "stamp this");
    await waitForTimeline(harness, thread.id, "stamped: stamp this");
    await waitForStatus(harness, thread.id, "idle");
    expect(
      bridgeLog().find(
        (entry) => entry.threadId === thread.id && entry.call === "tool.result",
      )?.detail,
    ).toMatchObject({ success: true });

    await send(harness, thread.id, "refuse this");
    await waitFor("the refused turn to settle", async () => {
      const current = await getThread(harness, thread.id);
      return current.status !== "active" ? current : null;
    });
    expect(storedTypes(harness, thread.id)).toContain("client/turn/rejected");
    expect(await getThread(harness, thread.id)).toMatchObject({
      status: "error",
    });

    await send(harness, thread.id, "once more");
    await waitForTimeline(harness, thread.id, "echo: once more");
    await waitForStatus(harness, thread.id, "idle");
  });

  it("refuses an environment for a server-placed provider", async () => {
    await expect(
      api(harness, "POST", "/threads", {
        origin: "app",
        projectId: PERSONAL_PROJECT_ID,
        providerId: PROVIDER_ID,
        input: textInput("hello"),
        environment: { type: "reuse", environmentId: "env_missing" },
      }),
    ).rejects.toThrow(/takes no environment/u);
  });
});
