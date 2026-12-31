import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getThread } from "@bb/db";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { pluginDirectory } from "../../src/services/plugins/plugin-directory.js";
import { listConfiguredSystemProviderInfos } from "../../src/services/system/execution-options.js";
import { addPerson, give } from "../helpers/people.js";
import {
  api,
  send,
  waitForStatus,
  waitForTimeline,
} from "../helpers/server-placed.js";
import { startTestServer } from "../helpers/test-app.js";

const pluginId = "bb--grok-bot";
const approvalRow = z.looseObject({
  approval: z.looseObject({ status: z.string() }),
});
type Row = { seq: number; updatedSeq: number; body: object };

function backend() {
  let clock = 0;
  const rows: Row[] = [];
  const sent: { text: string; messageId: string }[] = [];
  const state = { failNextSend: false, answered: "", approved: "" };
  const add = (body: object) => {
    clock++;
    rows.push({ seq: clock, updatedSeq: clock, body });
  };
  const user = (id: string, clientNonce?: string) =>
    add({
      id,
      kind: "message",
      role: "user",
      content: id,
      isStreaming: false,
      timestampMs: Date.now(),
      clientNonce,
    });
  const reply = (id: string, message: object = { type: "text", content: id }) =>
    add({ id, kind: "send-message", timestampMs: Date.now(), message });
  const edit = (id: string, change: object) => {
    const row = rows.find((r) => "id" in r.body && r.body.id === id);
    if (!row) throw new Error("No row " + id);
    row.body = { ...row.body, ...change };
    row.updatedSeq = ++clock;
  };
  const bot = {
    agentId: "leaf",
    name: "Leaf",
    viewerSessionId: "s1",
    description: "Finds tables",
    avatarColor: "magenta",
    avatarShape: "leaf",
  };
  const handlers: Record<string, (input: Record<string, never>) => object> = {
    ListGrokBotAgents: () => ({
      agents: [
        bot,
        { agentId: "room", name: "Room", kind: "GROK_BOT_AGENT_KIND_ROOM" },
      ],
    }),
    ListGrokBotTranscriptEntries(input) {
      expect(input).toMatchObject({ agentId: "leaf", sessionId: "s1" });
      const { afterUpdatedSeq, beforeSeq, limit } = input;
      const found = rows
        .filter((r) =>
          afterUpdatedSeq === undefined
            ? r.seq < Number(beforeSeq ?? Infinity)
            : r.updatedSeq > Number(afterUpdatedSeq),
        )
        .slice(-limit);
      return {
        generation: 1,
        entries: found.map((r) => ({
          seq: String(r.seq),
          updatedSeq: String(r.updatedSeq),
          body: Buffer.from(JSON.stringify(r.body)).toString("base64"),
        })),
      };
    },
    SendGrokBotUserMessage({ text, messageId }) {
      if (state.failNextSend) {
        state.failNextSend = false;
        throw new Error("offline");
      }
      sent.push({ text, messageId });
      user(text, messageId);
      return { dispatched: true };
    },
    GetGrokBotSendStatus: () => ({ status: "GROK_BOT_SEND_STATUS_NOT_FOUND" }),
    RespondGrokBotWidget({ entryId, value }) {
      state.answered = value;
      edit(entryId, { respondedValue: value });
      return { accepted: true };
    },
    ResolveGrokBotAutoReviewApproval({ requestId, resolution }) {
      state.approved = requestId + ":" + resolution;
      const ask = rows.find((r) => "id" in r.body && r.body.id === "approve");
      const { message } = z.object({ message: approvalRow }).parse(ask?.body);
      message.approval.status = "denied";
      edit("approve", { message });
      return { dispatched: true };
    },
    ResolveGrokBotAttachmentReads: () => ({
      reads: [
        {
          path: "/box/photo.png",
          url: "https://files.s3.amazonaws.com/x?signature=secret",
        },
      ],
    }),
  };
  return { bot, rows, sent, state, user, reply, edit, add, handlers };
}

it("links a bot through the experiment and syncs both sides once", async () => {
  const harness = await startTestServer({ seedFirstPartyProviders: false });
  harness.pluginService.bindSdk({ baseUrl: harness.baseUrl });
  const loopback = globalThis.fetch;
  const remote = backend();
  for (let i = 0; i < 130; i++)
    if (i % 2) remote.reply("old" + i);
    else remote.user("old" + i);
  remote.add({ id: "tool", kind: "tool-call", name: "shell", status: "done" });
  remote.reply("photo", {
    type: "attachment",
    url: "/box/photo.png",
    file_name: "photo.png",
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.origin === "http://127.0.0.1:" + harness.config.serverPort)
      return loopback(input, init);
    if (url.hostname === "files.s3.amazonaws.com") {
      expect(init?.headers).toBeUndefined();
      expect(init?.credentials).toBe("omit");
      return new Response("image bytes", {
        headers: { "content-type": "image/png" },
      });
    }
    expect(url.origin).toBe("https://api2.cursor.sh");
    const method = url.pathname.split("/").at(-1)!;
    if (method === "WatchGrokBotTranscripts")
      return new Response(null, { status: 503 });
    const handler = remote.handlers[method];
    if (!handler) throw new Error("Unexpected method " + method);
    return Response.json(handler(JSON.parse(String(init?.body))));
  });
  const enable = async (grokBot: boolean) => {
    const result = await harness.app.request("/api/v1/settings/experiments", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ grokBot }),
    });
    expect(result.status).toBe(200);
  };
  const call = async <T>(member: string, id?: string, input?: object) =>
    (
      await api<{ result: T }>(harness, "POST", "/plugins/services/call", {
        service: pluginId,
        member,
        id,
        input,
      })
    ).result;
  try {
    const plugin = await harness.pluginService.install("builtin:grok-bot", {
      kind: "root",
    });
    expect(plugin.statusDetail ?? plugin.status).toBe("running");
    expect(harness.deps.providerRegistry.get(pluginId)).toBeFalsy();
    const dir = pluginDirectory(harness.config.dataDir, pluginId, "files");
    await mkdir(dir, { recursive: true });
    const claims = { sub: "me", exp: Math.floor(Date.now() / 1000) + 3600 };
    await writeFile(
      join(dir, "grok-bot-login.json"),
      JSON.stringify({
        access:
          "x." +
          Buffer.from(JSON.stringify(claims)).toString("base64url") +
          ".x",
        refresh: "r",
        team: null,
      }),
    );
    await enable(true);
    expect(harness.deps.providerRegistry.get(pluginId)?.visibility).toBe(
      "linked",
    );
    expect(
      listConfiguredSystemProviderInfos(harness.deps).some(
        (p) => p.id === pluginId,
      ),
    ).toBe(false);
    expect(await call("list")).toEqual([
      {
        id: "leaf",
        name: "Leaf",
        detail: "Finds tables",
        shape: "leaf",
        color: "#ff5eb1",
      },
    ]);

    const { threadId } = await call<{ threadId: string }>("add", "leaf");
    expect(await call("add", "leaf")).toEqual({ threadId });
    await waitForStatus(harness, threadId, "idle");
    await waitForTimeline(harness, threadId, "photo.png", 9000);
    const messages = async () =>
      (
        await api<{
          rows: {
            kind: string;
            role: string;
            text: string;
            messageSeq: number;
          }[];
        }>(
          harness,
          "GET",
          "/threads/" + threadId + "/timeline?segmentLimit=100",
        )
      ).rows.filter((r) => r.kind === "conversation");
    const texts = async () => (await messages()).map((r) => [r.role, r.text]);
    const imported = await texts();
    expect(imported).toHaveLength(131);
    expect(imported.slice(0, 2)).toEqual([
      ["user", "old0"],
      ["assistant", "old1"],
    ]);
    expect(imported.at(-1)).toEqual(["assistant", "photo.png"]);
    expect(remote.sent).toEqual([]);

    const file = (message: string) =>
      harness.app.request(
        "/api/v1/plugins/bb--grok-bot/http/attachment?file=0&thread=" +
          threadId +
          "&message=" +
          message,
      );
    expect(JSON.stringify(await call("attachments", threadId))).not.toContain(
      "/box/",
    );
    expect((await file("old1")).status).toBe(404);
    const image = await file("photo");
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(await image.text()).toBe("image bytes");

    await send(harness, threadId, "fromBB");
    await waitForStatus(harness, threadId, "idle");
    remote.edit("fromBB", { reactions: [{ by: "leaf", emoji: "👍" }] });
    remote.reply("ask", {
      type: "widget",
      widget: {
        prompt: "Which one?",
        options: [{ label: "Tea", value: "t" }, { label: "Coffee" }],
      },
    });
    await waitForTimeline(harness, threadId, "Which one?", 9000);
    const rows = await messages();
    expect(rows.slice(-2).map((r) => r.text)).toEqual([
      "fromBB",
      "Which one?\n- Tea\n- Coffee",
    ]);
    const mine = rows.at(-2)!;
    expect(await call("reactions", threadId)).toEqual({
      [mine.messageSeq]: ["👍"],
    });

    await call("choose", threadId, { messageId: "ask", selection: 0 });
    expect(remote.state.answered).toBe("t");
    await vi.waitFor(
      async () =>
        expect(await call("attachments", threadId)).toMatchObject({
          [rows.at(-1)!.messageSeq]: { picker: { answer: "Tea", open: false } },
        }),
      9000,
    );
    await expect(
      call("choose", threadId, { messageId: "ask", selection: 1 }),
    ).rejects.toThrow();

    remote.reply("approve", {
      type: "auto-review-approval",
      approval: {
        requestId: "r1",
        surface: "box_shell",
        summary: "Delete a folder",
        status: "pending",
        fullRequest: "rm -r /box/old",
      },
    });
    await waitForTimeline(harness, threadId, "Delete a folder", 90_000);
    const answer = { messageId: "approve", allow: false };
    await expect(
      call("answerApproval", threadId, { ...answer, messageId: "ask" }),
    ).rejects.toThrow();
    await call("answerApproval", threadId, answer);
    expect(remote.state.approved).toBe("r1:2");
    await vi.waitFor(
      async () =>
        expect(
          Object.values(
            await call<Record<string, object>>("attachments", threadId),
          ).at(-1),
        ).toMatchObject({ approval: { status: "denied" } }),
      9000,
    );
    await expect(call("answerApproval", threadId, answer)).rejects.toThrow();

    Object.assign(remote.bot, {
      name: "Fern",
      avatarColor: "green",
      avatarShape: "new",
    });
    await call("list");
    expect(await call("profile", threadId)).toMatchObject({
      name: "Fern",
      shape: "blob",
      color: "#00c972",
    });
    expect(getThread(harness.db, threadId)?.title).toBe("Fern");

    remote.state.failNextSend = true;
    await send(harness, threadId, "uncertain");
    await waitForStatus(harness, threadId, "error");
    expect(remote.sent.map((m) => m.text)).toEqual(["fromBB"]);

    const guest = addPerson(harness, "Guest");
    give(harness.db, guest.id, "thread", threadId, "viewer");
    const asGuest = async (member: string, id?: string, input?: object) =>
      (
        await guest.call("POST", "/plugins/services/call", {
          service: pluginId,
          member,
          id,
          input,
        })
      ).status;
    expect(await asGuest("attachments", threadId)).toBe(200);
    for (const [member, id, input] of [
      ["choose", threadId, { messageId: "ask", selection: 0 }],
      ["answerApproval", threadId, { messageId: "approve", allow: true }],
      ["list"],
      ["links"],
      ["status"],
      ["add", "leaf"],
      ["disconnect"],
      ["bbAccess"],
      ["setupBb"],
      ["removeBb"],
    ] as const)
      expect(await asGuest(member, id, input), member).toBeGreaterThanOrEqual(
        400,
      );
    expect(await call("status")).toMatchObject({ connected: true });

    await enable(false);
    expect(harness.deps.providerRegistry.get(pluginId)).toBeFalsy();
    expect(await texts()).toContainEqual(["user", "fromBB"]);
  } finally {
    vi.restoreAllMocks();
    await harness.cleanup();
  }
}, 150_000);
