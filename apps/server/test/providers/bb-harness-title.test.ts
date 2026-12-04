import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { environments, hosts } from "@bb/db";
import {
  installBbHarness,
  listen,
  BB_HARNESS_PLUGIN_ID,
  BB_HARNESS_PROVIDER_ID,
} from "../helpers/bb-harness.js";
import {
  api,
  createServerPlacedThread,
  send,
  waitFor,
  waitForStatus,
  waitForTimeline,
} from "../helpers/server-placed.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const SLOW = 30_000;
const TASK = "please summarize the quarterly sales numbers for the board";

interface TitledThread {
  id: string;
  title: string | null;
  titleFallback: string | null;
}

describe("a generated title for a thread of bb harness", () => {
  let harness: TestAppHarness;
  let stopListening: () => Promise<void>;

  beforeEach(async () => {
    process.env.BB_HARNESS_ECHO = "1";
    harness = await createTestAppHarness({ seedFirstPartyProviders: false });
    stopListening = await listen(harness);
    await installBbHarness(harness, "direct");
  }, 60_000);

  afterEach(async () => {
    process.env.BB_HARNESS_ECHO = "1";
    await stopListening();
    await harness.cleanup();
    expect(harness.db.select().from(environments).all()).toEqual([]);
  });

  function titled(threadId: string) {
    return api<TitledThread>(harness, "GET", `/threads/${threadId}`);
  }

  function service() {
    return harness.deps.aiServices
      .list()
      .find(
        (entry) =>
          entry.pluginId === BB_HARNESS_PLUGIN_ID &&
          entry.id === BB_HARNESS_PROVIDER_ID,
      );
  }

  it("I4: with no machine and no other AI service, bb's own title generation names the thread through the model bb harness is signed in to", async () => {
    expect(harness.db.select().from(hosts).all()).toEqual([]);
    expect(service()).toMatchObject({ displayName: "bb harness" });
    expect(
      harness.deps.aiServices
        .list()
        .map((entry) => `${entry.pluginId}/${entry.id}`),
    ).toEqual([`${BB_HARNESS_PLUGIN_ID}/${BB_HARNESS_PROVIDER_ID}`]);
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      TASK,
    );
    const named = await waitFor(
      "a generated title",
      async () => {
        const current = await titled(thread.id);
        return current.title === null ? null : current;
      },
      SLOW,
    );
    expect(named.title).toBe(
      "Echo title: please summarize the quarterly sales",
    );
    expect(named.titleFallback).toBe(TASK);
    await waitForStatus(harness, thread.id, "idle", SLOW);
    await send(harness, thread.id, "now chart the regional split as well");
    await waitForTimeline(
      harness,
      thread.id,
      "now chart the regional split as well",
      SLOW,
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    const renamed = await api<TitledThread>(
      harness,
      "POST",
      `/threads/${thread.id}/title/regenerate`,
    );
    expect(renamed.title).toBe(
      "Echo title: now chart the regional split as well",
    );
    expect(harness.db.select().from(hosts).all()).toEqual([]);
  }, 60_000);

  it("I4: with nothing signed in the service says so, and the thread keeps its fallback title", async () => {
    process.env.BB_HARNESS_ECHO = "0";
    await expect(
      harness.deps.aiServices.status({
        pluginId: BB_HARNESS_PLUGIN_ID,
        serviceId: BB_HARNESS_PROVIDER_ID,
      }),
    ).resolves.toMatchObject({
      ready: false,
      message:
        "No model is signed in. Sign in under Settings, Plugins, bb harness.",
    });
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      TASK,
      { model: "echo-1" },
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    await new Promise((settled) => setTimeout(settled, 500));
    expect(await titled(thread.id)).toMatchObject({
      title: null,
      titleFallback: TASK,
    });
  }, 60_000);

  it("I4: a title given when the thread is made is kept", async () => {
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      TASK,
      { title: "Board numbers" },
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    await new Promise((settled) => setTimeout(settled, 500));
    expect((await titled(thread.id)).title).toBe("Board numbers");
  }, 60_000);
});
