import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { listArchiveCascadeThreadIds } from "../../src/services/threads/thread-archive.js";
import {
  createPerson,
  getThread as row,
  searchThreadsWithPendingInteractionState as search,
  hosts,
  environments,
  getProject,
  events,
  projectSources,
} from "@bb/db";
import type {
  experimental_PluginServerBridgeFactory as Factory,
  experimental_PluginServerBridgeHost as Host,
  experimental_ExternalSessionHost as Remote,
} from "@get-bb/plugin-sdk";
import { eq } from "drizzle-orm";
import { sidebarBootstrapResponseSchema } from "@bb/server-contract";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";
import {
  api,
  createServerPlacedThread,
  getThread,
  send,
  sendClearCommand,
  storedRows,
  timelineText,
  waitFor,
  waitForStatus,
  waitForTimeline,
} from "../helpers/server-placed.js";

const path = fileURLToPath(
  new URL("../fixtures/plugins/bb-plugin-echo-server", import.meta.url),
);
const providerId = "echo-server-placed";
const session = {
  providerThreadId: "remote-1",
  title: "A real remote task",
  createdAt: 1650000000000,
  archived: false,
};
const one = {
  role: "user",
  text: "quartz example",
  id: "one",
  author: "Teammate",
  createdAt: 1650000000001,
} as const;
const two = {
  role: "assistant",
  text: "cobalt reply",
  id: "two",
  createdAt: 1650000000002,
} as const;
describe("server provider with external sessions", () => {
  let harness: TestAppHarness, host: Host, remote: Remote, projectId: string;
  const calls: string[] = [];
  const bridge: Factory = (h) => {
    host = h;
    if (!h.externalSessions) throw new Error("missing session host");
    remote = h.externalSessions;
    return {
      externalSessions: {
        async prepare(input) {
          calls.push("prepare");
          remote.bind({
            ...session,
            threadId: input.threadId,
            projectId: input.projectId,
          });
        },
        checkSend() {},
        async archive(input) {
          calls.push("archive");
          remote.reflect({ ...input, archived: true });
          return {
            operationId: "archive1",
            notice: "Sleeping in 10s",
            deadline: Date.now() + 10000,
          };
        },
        async unarchive(input) {
          calls.push("reopen");
          remote.reflect({ ...input, archived: false });
        },
      },
      async threadStart() {
        throw new Error("Should never start a second session");
      },
      async threadResume(input) {
        calls.push("resume " + input.providerThreadId);
        return { providerThreadId: input.providerThreadId };
      },
      async turnStart(input) {
        calls.push("send " + input.providerThreadId);
        if (input.providerThreadId === "missing-receipt")
          throw new Error("Lost the delivery receipt");
        h.emit(input.threadId, [
          { kind: "input.accepted", clientRequestId: input.clientRequestId },
          { kind: "turn.open" },
          {
            kind: "item.open",
            key: { providerItemId: "live" },
            item: { type: "agentMessage", text: "" },
          },
          {
            kind: "item.textClose",
            key: { providerItemId: "live" },
            channel: "agentMessage",
            text: "a live answer",
          },
          { kind: "turn.boundary", status: "completed" },
        ]);
      },
      async threadStop(input) {
        calls.push("stop " + input.providerThreadId);
        h.emit(input.threadId, [
          { kind: "turn.boundary", status: "interrupted" },
        ]);
        return {};
      },
    };
  };
  beforeEach(async () => {
    calls.length = 0;
    vi.stubGlobal("__echoExternalTest", bridge);
    harness = await createTestAppHarness({ seedFirstPartyProviders: false });
    const plugin = await harness.pluginService.installPath(path);
    expect(plugin.statusDetail ?? plugin.status).toBe("running");
    projectId = remote.project({ name: "Remote" });
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await harness.cleanup();
  });
  const external = () => ({
    threadId: remote.bind({ ...session, projectId }),
    providerThreadId: session.providerThreadId,
  });
  it("binds once without a prompt, indexes both roles and preserves time, order and read state", async () => {
    const ref = external();
    expect(external()).toEqual(ref);
    expect(remote.project({ projectId, name: "Renamed" })).toBe(projectId);
    expect(getProject(harness.db, projectId)?.isPrivate).toBe(true);
    expect(harness.db.select().from(projectSources).all()).toEqual([]);
    const start = row(harness.db, ref.threadId);
    expect(start).toMatchObject({
      projectId,
      createdAt: session.createdAt,
      isPrivate: true,
      status: "idle",
      environmentId: null,
    });
    expect(remote.replay({ ...ref, entries: [two, one, one] })).toBe(2);
    expect(remote.replay({ ...ref, entries: [one, two] })).toBe(0);
    expect(calls).toEqual([]);
    expect(storedRows(harness, ref.threadId).map((r) => r.type)).toEqual([
      "thread/identity",
      "turn/started",
      "item/completed",
      "item/completed",
      "turn/completed",
    ]);
    const timeline = await timelineText(harness, ref.threadId);
    expect(timeline).toContain("Teammate");
    expect(timeline.indexOf("quartz")).toBeLessThan(timeline.indexOf("cobalt"));
    const data = harness.db
      .select({ createdAt: events.createdAt })
      .from(events)
      .where(eq(events.threadId, ref.threadId))
      .orderBy(events.sequence)
      .all();
    expect(data.slice(2, 4)).toEqual([
      { createdAt: one.createdAt },
      { createdAt: two.createdAt },
    ]);
    for (const query of ["quartz", "cobalt"])
      expect(search(harness.db, { query, limitPerGroup: 5 }).active.total).toBe(
        1,
      );
    expect(row(harness.db, ref.threadId)?.latestAttentionAt).toBe(
      start?.latestAttentionAt,
    );
    expect(harness.db.select().from(hosts).all()).toEqual([]);
    expect(harness.db.select().from(environments).all()).toEqual([]);
  });
  it("does not offer or schedule a resend when a bound session lost the receipt", async () => {
    const id = remote.bind({
      ...session,
      projectId,
      providerThreadId: "missing-receipt",
    });
    await send(harness, id, "Check the result");
    await waitForStatus(harness, id, "error");
    const result = await api<{ failedTurn: unknown }>(
      harness,
      "GET",
      "/threads/" + id,
    );
    expect(result.failedTurn).toBeNull();
    for (const sendAt of [null, Date.now() + 60_000]) {
      const response = await harness.app.request(
        "/api/v1/threads/" + id + "/retry",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sendAt }),
        },
      );
      expect(response.status).toBe(409);
      expect(await response.text()).toContain("Verify delivery");
    }
    expect(calls.filter((call) => call.startsWith("send "))).toEqual([
      "send missing-receipt",
    ]);
  });
  it("exposes unarchived imports on the native sidebar without pending or unread history", async () => {
    const threadIds = new Set<string>();
    for (let i = 0; i < 39; i++) {
      const providerThreadId = "job-" + i;
      const archived = i >= 14;
      const threadId = remote.bind({
        ...session,
        providerThreadId,
        projectId,
        archived,
      });
      remote.replay({ threadId, providerThreadId, entries: [one, two] });
      if (!archived) threadIds.add(threadId);
    }
    const first = sidebarBootstrapResponseSchema.parse(
      await api(
        harness,
        "GET",
        "/sidebar-bootstrap?view=compact&attention=ids",
      ),
    );
    const imported = first.projects.find((p) => p.id === projectId)?.threads;
    expect(new Set(imported?.map((t) => t.id))).toEqual(threadIds);
    expect(first.page).toMatchObject({
      hasUnread: false,
      pendingCount: 0,
      attention: { unreadThreadIds: [], pendingThreadIds: [] },
    });
    const result = search(harness.db, { query: "quartz", limitPerGroup: 50 });
    expect(result.active.total).toBe(14);
    expect(result.archived.total).toBe(25);
    expect(calls).toEqual([]);
  });
  it("stops accepting live content and sends if a personal server becomes shared", async () => {
    const ref = external();
    host.emit(ref.threadId, [{ kind: "turn.open" }]);
    await waitForStatus(harness, ref.threadId, "active");
    createPerson(harness.db, { displayName: "Member" });
    expect(() => remote.assertOwner()).toThrow(/single-owner/);
    expect(() => remote.replay({ ...ref, entries: [one] })).toThrow(
      /single-owner/,
    );
    await expect(send(harness, ref.threadId, "new prompt")).rejects.toThrow(
      /single-owner/,
    );
    await expect(
      api(harness, "POST", "/threads/" + ref.threadId + "/archive-all"),
    ).rejects.toThrow(/single-owner/);
    host.emit(ref.threadId, [{ kind: "turn.boundary", status: "completed" }]);
    expect((await getThread(harness, ref.threadId)).status).toBe("active");
    expect(calls).toEqual([]);
  });
  it("preserves a BB origin across discovery, denies a replacement or context reset", async () => {
    const thread = await createServerPlacedThread(
      harness,
      providerId,
      "from bb",
    );
    await waitForTimeline(harness, thread.id, "a live answer");
    expect(external().threadId).toBe(thread.id);
    expect((await getThread(harness, thread.id)).projectId).toBe(
      PERSONAL_PROJECT_ID,
    );
    expect(calls).toEqual(["prepare", "resume remote-1", "send remote-1"]);
    await expect(sendClearCommand(harness, thread.id)).rejects.toThrow(
      /external session/,
    );
    expect(() =>
      remote.bind({
        ...session,
        threadId: thread.id,
        projectId: PERSONAL_PROJECT_ID,
        providerThreadId: "other",
      }),
    ).toThrow();
    expect(
      remote.replay({ ...external(), entries: [{ ...two, id: "live" }] }),
    ).toBe(0);
  });
  it("sends an imported follow-up to the original session and revokes history on confirmed access loss", async () => {
    const ref = external();
    remote.replay({ ...ref, entries: [one, two] });
    await send(harness, ref.threadId, "follow-up");
    await waitForTimeline(harness, ref.threadId, "a live answer");
    await waitForStatus(harness, ref.threadId, "idle");
    expect(calls).toEqual(["resume remote-1", "send remote-1"]);
    expect(() =>
      remote.revoke({ ...ref, providerThreadId: "wrong" }),
    ).toThrow();
    remote.revoke(ref);
    await expect(getThread(harness, ref.threadId)).rejects.toThrow();
    expect(
      search(harness.db, { query: "quartz", limitPerGroup: 5 }).active.total,
    ).toBe(0);
  });
  it("mirrors archives without writing and keeps explicit Stop separate from Settle", async () => {
    const ref = external();
    const { threadId } = ref;
    remote.reflect({ ...ref, archived: true });
    expect(row(harness.db, threadId)?.archivedAt).toBeTruthy();
    remote.reflect({ ...ref, archived: false });
    host.emit(threadId, [{ kind: "turn.open" }]);
    await waitForStatus(harness, threadId, "active");
    const receipt = await api(
      harness,
      "POST",
      "/threads/" + threadId + "/archive-all",
    );
    expect(receipt).toMatchObject({
      pendingArchive: { operationId: "archive1" },
    });
    expect(calls).toEqual(["archive"]);
    await api(harness, "POST", "/threads/" + threadId + "/unarchive");
    await api(harness, "POST", "/threads/" + threadId + "/stop");
    await waitForStatus(harness, threadId, "idle");
    expect(calls).toEqual(["archive", "reopen", "stop remote-1"]);
  });
  it("refuses cross-user access, lifecycle coupling and remote operations without a connected provider", async () => {
    expect(() => remote.assertOwner("different-person")).toThrow();
    const { threadId } = external();
    await expect(
      createServerPlacedThread(harness, providerId, "another", {
        lifecycleOwnerThreadId: threadId,
      }),
    ).rejects.toThrow(/lifecycle/);
    const thread = row(harness.db, threadId);
    if (!thread) throw new Error("No imported thread");
    expect(listArchiveCascadeThreadIds(harness.db, thread)).toEqual([]);
    await harness.pluginService.setEnabled("echo-server", false);
    expect(() =>
      remote.replay({ ...session, threadId, entries: [one] }),
    ).toThrow();
    await expect(
      api(harness, "POST", "/threads/" + threadId + "/archive-all"),
    ).rejects.toThrow(/Reconnect/);
    expect(row(harness.db, threadId)?.archivedAt).toBeNull();
  });
  it("withdraws only a resolved request, retaining a second live one", async () => {
    const { threadId } = external();
    host.emit(threadId, [{ kind: "turn.open" }]);
    await waitForStatus(harness, threadId, "active");
    const ask = (signal: AbortSignal) =>
      host
        .requestInteraction({
          threadId,
          providerTurnId: null,
          signal,
          payload: {
            kind: "user_question",
            questions: [
              {
                id: "q",
                prompt: "Color?",
                multiSelect: false,
                allowFreeText: true,
                required: true,
              },
            ],
          },
        })
        .catch(() => null);
    const first = new AbortController(),
      second = new AbortController();
    const a = ask(first.signal),
      b = ask(second.signal);
    const pending = async () =>
      (
        await api<{ status: string }[]>(
          harness,
          "GET",
          "/threads/" + threadId + "/interactions",
        )
      ).filter((r) => r.status === "pending");
    await waitFor("both questions", async () => (await pending()).length === 2);
    first.abort();
    expect(await a).toBeNull();
    expect(await pending()).toHaveLength(1);
    expect((await getThread(harness, threadId)).status).toBe("active");
    second.abort();
    await b;
    expect(await pending()).toHaveLength(0);
  });
});
