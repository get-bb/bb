import { sendMessageResponseSchema } from "@bb/server-contract";
import { seedThreadFixture } from "../helpers/seed.js";
import { addPerson, agentOf, give } from "../helpers/people.js";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it, expect, vi } from "vitest";
import { listConfiguredSystemProviderInfos } from "../../src/services/system/execution-options.js";
import { pluginDirectory } from "../../src/services/plugins/plugin-directory.js";
import {
  api,
  send,
  waitForTimeline,
  waitForStatus,
  timelineText,
  storedRows,
} from "../helpers/server-placed.js";
import { startTestServer } from "../helpers/test-app.js";

it("links a Dot only through the experiment and syncs both sides without sending hidden turns", async () => {
  const harness = await startTestServer({
    seedFirstPartyProviders: false,
  });
  harness.pluginService.bindSdk({ baseUrl: harness.baseUrl });
  const loopback = globalThis.fetch;
  const pluginId = "bb--dots";
  const room = "a".repeat(32);
  let avatar: unknown;
  const profile = {
    id: "leaf",
    display_name: "Leaf",
    is_primary: true,
    messaging_room_id: room,
  };
  const message = (text: string, mine = false) => ({
    id: text,
    role: "user",
    account_user_id: mine ? "me" : "member",
    created_at: "2026-01-01T12:00:00Z",
    content: { text },
    reactions:
      text === "oldQuestion" ||
      text === "otherDevice" ||
      text === "local" ||
      text === "fromAgent"
        ? { member: "😎" }
        : text === "nextReply"
          ? { me: "❤️" }
          : {},
  });
  const voiceSteps: string[] = [];
  const offer = "v=0\r\nm=audio 9 test\r\nm=application 9 test\r\n";
  const answer = offer + "a=mock\r\n";
  const posts: string[] = [];
  let optionReply: unknown;
  const attempts: string[] = [];
  let resumed = false;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.origin === "http://127.0.0.1:" + harness.config.serverPort)
      return loopback(input, init);
    if (url.hostname === "files.oaiusercontent.com") {
      expect(init?.redirect).toBe("error");
      expect(init?.credentials).toBe("omit");
      expect(init?.headers).toBeUndefined();
      return new Response("image bytes");
    }
    const path = url.pathname;
    if (url.origin !== "https://chatgpt.com")
      throw new Error("Unexpected origin");
    if (path.startsWith("/backend-api/tbo/leaf/voice/calls")) {
      expect(init?.method).toBe("POST");
      voiceSteps.push(path.split("/voice/")[1]);
      if (path.endsWith("/calls")) {
        expect(JSON.parse(String(init?.body))).toEqual({ sdp: offer });
        return new Response(answer, {
          headers: { location: "/voice/live_test" },
        });
      }
      return new Response(null, { status: 204 });
    }
    if (path.endsWith("/celsius/ws/user"))
      return Response.json({ websocket_url: "wss://example.invalid/" });
    if (path.endsWith("/accounts/check"))
      return Response.json({
        accounts: [{ id: "personal", structure: "personal" }],
      });
    if (path.endsWith("/tbo"))
      return Response.json({
        items: [{ ...profile, avatar_manifest: avatar }],
      });
    if (path.endsWith("/tbo/leaf")) return Response.json(profile);
    if (path.endsWith("/" + room))
      return Response.json({
        id: room,
        aeon_id: "leaf",
        membership_status: "active",
        members: [
          { account_user_id: "me" },
          { account_user_id: "member", aeon_id: "leaf" },
        ],
      });
    if (path.endsWith("/" + room + "/files/file-test"))
      return Response.json({
        id: "file-test",
        mime_type: "image/png",
        download_url:
          "https://files.oaiusercontent.com/private?signature=secret",
      });
    if (path.endsWith("/messages")) {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        attempts.push(body.request_id);
        if (attempts.length === 1) return new Response(null, { status: 503 });
        posts.push(body.content.text);
        if (body.content.text === "Cold brew") optionReply = body;
        return Response.json({
          ...message(
            ["local", "fromAgent", "fromGuest", "selection"][posts.length - 1]!,
            true,
          ),
          request_id: body.request_id,
        });
      }
      const before = url.searchParams.get("before");
      if (before === "older" || before === "mid0") {
        const prefix = before === "older" ? "mid" : "early";
        return Response.json({
          items: Array.from({ length: 20 }, (_, i) =>
            message(prefix + i, i % 2 === 0),
          ),
        });
      }
      if (before === "early0")
        return Response.json({
          items: [
            message("oldQuestion", true),
            {
              ...message("oldReply"),
              content: {
                text: "oldReply",
                attachments: [
                  {
                    type: "file",
                    file_id: "file-test",
                    file: {
                      name: "test.png",
                      mime_type: "image/png",
                      download_url: "private",
                    },
                  },
                ],
              },
            },
            {
              ...message("historyCall", true),
              content: {
                text: "Recap",
                attachments: [
                  { type: "call", outcome: "ended", duration_ms: 22960 },
                ],
              },
            },
          ],
        });
      if (url.searchParams.get("after") === "whileAway")
        return Response.json({
          items:
            posts.length === 2
              ? [
                  message("fromAgent", true),
                  {
                    ...message("agentReply"),
                    message_metadata: {
                      option_picker: { options: ["Espresso", "Cold brew"] },
                    },
                  },
                ]
              : [],
        });
      if (url.searchParams.get("after") === "agentReply")
        return Response.json({
          items:
            posts.length === 3
              ? [message("fromGuest", true), message("guestReply")]
              : [],
        });
      if (url.searchParams.get("after") === "guestReply")
        return Response.json({ items: [] });
      if (url.searchParams.get("after") === "laterReply")
        return Response.json({ items: resumed ? [message("whileAway")] : [] });
      if (url.searchParams.has("after"))
        return Response.json({
          items: [
            message("local", true),
            message("otherDevice", true),
            message("laterReply"),
          ],
        });
      return Response.json({
        items: [message("nextQuestion", true), message("nextReply")],
        prev_cursor: "older",
      });
    }
    throw new Error("Unexpected path");
  });
  const enable = async (dots: boolean) => {
    const result = await harness.app.request("/api/v1/settings/experiments", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dots }),
    });
    expect(result.status).toBe(200);
  };
  const call = async <T>(member: string, id?: string) =>
    (
      await api<{ result: T }>(harness, "POST", "/plugins/services/call", {
        service: pluginId,
        member,
        id,
      })
    ).result;
  try {
    const plugin = await harness.pluginService.install("builtin:dots", {
      kind: "root",
    });
    expect(plugin.statusDetail ?? plugin.status).toBe("running");
    expect(harness.deps.providerRegistry.get(pluginId)).toBeFalsy();
    const dir = pluginDirectory(harness.config.dataDir, pluginId, "files");
    await mkdir(dir, { recursive: true });
    const claims = {
      "https://api.openai.com/auth": {
        chatgpt_account_id: "personal",
        chatgpt_user_id: "me",
      },
    };
    await writeFile(
      join(dir, "dots-login.json"),
      JSON.stringify({
        type: "oauth",
        access:
          "fake." +
          Buffer.from(JSON.stringify(claims)).toString("base64url") +
          ".fake",
        refresh: "fake",
        expires: Date.now() + 600000,
        accountId: "personal",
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
    expect(await call("status")).toMatchObject({ connected: true });
    const { threadId } = await call<{ threadId: string }>("add", "leaf");
    expect(await call("add", "leaf")).toEqual({ threadId });
    await waitForStatus(harness, threadId, "idle");
    await waitForTimeline(harness, threadId, "nextReply", 9000);
    expect(await call("profile", threadId)).not.toHaveProperty("portrait");
    avatar = {
      schema_version: 1,
      appearance: {
        schemaVersion: 1,
        shape: "circle",
        color: "blue",
        eyes: "oval",
        eyewear: "none",
        accessories: ["beret"],
        depth: 0.5,
      },
    };
    const [updated] = await call<{ portrait: string }[]>("list");
    expect(Buffer.from(updated.portrait, "base64").includes("beret")).toBe(
      true,
    );
    expect(await call("profile", threadId)).toMatchObject({
      portrait: updated.portrait,
    });
    expect(posts).toHaveLength(0);
    const messages = async () => {
      const timeline = await api<{
        rows: {
          kind: string;
          role: string;
          text: string;
          initiator?: string;
          turnRequest?: { kind: string };
          messageSeq: number;
        }[];
      }>(harness, "GET", "/threads/" + threadId + "/timeline?segmentLimit=100");
      for (const row of timeline.rows)
        if (row.kind === "conversation" && row.role === "user")
          expect(row).toMatchObject({
            initiator: "user",
            senderUserId: expect.any(String),
            turnRequest: { kind: "message" },
          });
      const historyCall = timeline.rows.find(
        (row) => row.text === "Call ended · 0:22\nRecap",
      );
      expect(historyCall).toBeDefined();
      expect(await call("callHistory", threadId)).toEqual({
        [historyCall!.messageSeq]: {
          calls: [{ label: "Call ended", duration: "0:22" }],
          pending: false,
          summary: "Recap",
        },
      });
      const photo = timeline.rows.find((row) => row.text === "oldReply");
      expect(await call("attachments", threadId)).toEqual({
        [photo!.messageSeq]: {
          messageId: "oldReply",
          caption: "oldReply",
          files: [{ id: "file-test", name: "test.png", preview: true }],
        },
      });
      const badges = await call<Record<string, string[]>>(
        "reactions",
        threadId,
      );
      for (const row of timeline.rows) {
        if (["oldQuestion", "otherDevice", "fromBB"].includes(row.text))
          expect(badges[row.messageSeq], row.text).toEqual(["😎"]);
        if (row.text === "nextReply")
          expect(badges[row.messageSeq]).toEqual(["❤️"]);
      }
      return timeline.rows
        .filter((r) => r.kind === "conversation")
        .map((r) => [r.role, r.text]);
    };
    const imported = await messages();
    const filePath = (message: string) =>
      "/plugins/bb--dots/http/attachment?thread=" +
      threadId +
      "&file=file-test&message=" +
      message;
    const attachment = (message: string) =>
      harness.app.request("/api/v1" + filePath(message));
    expect((await attachment("oldQuestion")).status).toBe(404);
    const image = await attachment("oldReply");
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(await image.text()).toBe("image bytes");
    expect(imported).toEqual([
      ["user", "oldQuestion"],
      ["assistant", "oldReply"],
      ["user", "Call ended · 0:22\nRecap"],
      ...["early", "mid"].flatMap((prefix) =>
        Array.from({ length: 20 }, (_, i) => [
          i % 2 === 0 ? "user" : "assistant",
          prefix + i,
        ]),
      ),
      ["user", "nextQuestion"],
      ["assistant", "nextReply"],
    ]);
    expect(attempts).toEqual([]);
    expect(posts).toEqual([]);
    await send(harness, threadId, "fromBB").catch(() => null);
    await waitForStatus(harness, threadId, "error");
    await api(harness, "POST", "/threads/" + threadId + "/retry", {});
    await waitForStatus(harness, threadId, "idle");
    expect(attempts).toEqual([expect.any(String), attempts[0]]);
    expect(await call("typing", threadId)).toMatchObject({ emoji: "🤔" });
    await waitForTimeline(harness, threadId, "laterReply", 9000);
    expect(await timelineText(harness, threadId)).toContain("otherDevice");
    expect(await call("typing", threadId)).toBeNull();
    expect(posts).toEqual(["fromBB"]);
    const { thread: sender } = seedThreadFixture(harness);
    const agent = agentOf(harness, sender.id);
    const service = (
      caller: typeof agent,
      member: string,
      id?: string,
      input?: unknown,
    ) =>
      caller.call("POST", "/plugins/services/call", {
        service: pluginId,
        member,
        id,
        input,
      });
    expect(JSON.stringify((await service(agent, "connect")).body)).toContain(
      "Disconnect or cancel the previous sign-in",
    );
    expect(await service(agent, "watch", threadId)).toMatchObject({
      status: 200,
      body: { result: true },
    });
    const handle = crypto.randomUUID();
    const voice = async (action: string) =>
      (
        await service(agent, "voice", undefined, {
          thread: threadId,
          handle,
          action,
          ...(action === "start" ? { offer } : {}),
        })
      ).body.result;
    expect(voiceSteps).toEqual([]);
    expect(await voice("start")).toEqual({ answer });
    expect(await voice("attach")).toEqual({});
    expect(await voice("keep")).toEqual({});
    expect(voiceSteps).toEqual(["calls", "calls/live_test/attach"]);
    expect(JSON.stringify(storedRows(harness, threadId))).not.toContain(
      "m=audio",
    );
    await api(harness, "POST", "/threads/" + threadId + "/archive-all");
    await vi.waitFor(() =>
      expect(voiceSteps.at(-1)).toBe("calls/live_test/stop"),
    );
    expect((await attachment("oldReply")).ok).toBe(false);
    expect(await voice("start")).toHaveProperty("error");
    expect(voiceSteps).toHaveLength(3);
    expect(await call("links")).toMatchObject({
      leaf: { threadId, archived: true },
    });
    expect(await service(agent, "add", "leaf")).toMatchObject({
      status: 200,
      body: { result: { threadId } },
    });
    expect(await call("links")).toMatchObject({
      leaf: { threadId, archived: false },
    });
    await enable(false);
    expect(harness.deps.providerRegistry.get(pluginId)).toBeFalsy();
    expect(JSON.stringify(storedRows(harness, threadId))).toContain(
      "oldQuestion",
    );
    resumed = true;
    await enable(true);
    await waitForTimeline(harness, threadId, "whileAway", 9000);
    expect(await messages()).toEqual([
      ...imported,
      ["user", "fromBB"],
      ["user", "otherDevice"],
      ["assistant", "laterReply"],
      ["assistant", "whileAway"],
    ]);
    expect(posts).toEqual(["fromBB"]);
    await harness.pluginService.install("builtin:connect", { kind: "root" });
    await harness.pluginService.setEnabled("connect", false);
    expect(await call("bbConnection", threadId)).toEqual({
      status: "disconnected",
    });
    expect(
      harness.pluginService.list().find((p) => p.id === "connect")?.enabled,
    ).toBe(false);
    expect(
      JSON.stringify((await service(agent, "setupBb", threadId)).body),
    ).toContain("Sign in to your bb account");
    expect(
      harness.pluginService.list().find((p) => p.id === "connect")?.enabled,
    ).toBe(true);
    expect(posts).toEqual(["fromBB"]);

    const response = await agent.call("POST", `/threads/${threadId}/send`, {
      mode: "steer-if-supported",
      senderThreadId: sender.id,
      input: [
        { type: "text", text: "Build passed" },
        { type: "text", text: "private context", visibility: "agent-only" },
      ],
    });
    expect(response.status).toBe(200);
    const sent = sendMessageResponseSchema.parse(response.body);
    if (sent.delivery !== "sent" || sent.messageSequence === null)
      throw new Error("Expected an agent message in the Dot thread");
    await waitForStatus(harness, threadId, "idle");
    expect(posts).toEqual([
      "fromBB",
      `[bb message from thread:${sender.id}]\n\nBuild passed`,
    ]);
    await waitForTimeline(harness, threadId, "agentReply", 9000);
    expect(await call("reactions", threadId)).toMatchObject({
      [sent.messageSequence]: ["😎"],
    });

    const guest = addPerson(harness, "Guest");
    expect((await service(guest, "profile", threadId)).status).not.toBe(200);
    expect((await service(guest, "attachments", threadId)).status).not.toBe(
      200,
    );
    expect((await guest.call("GET", filePath("oldReply"))).status).toBe(404);
    give(harness.db, guest.id, "thread", threadId, "viewer");
    expect((await service(guest, "attachments", threadId)).status).toBe(200);
    expect(await guest.call("GET", filePath("oldReply"))).toMatchObject({
      status: 200,
      body: "image bytes",
    });
    expect(await service(guest, "profile", threadId)).toMatchObject({
      status: 200,
      body: { result: { id: "leaf" } },
    });
    expect(await service(guest, "reactions", threadId)).toMatchObject({
      status: 200,
      body: { result: { [sent.messageSequence]: ["😎"] } },
    });
    const sendAsGuest = () =>
      guest.call("POST", `/threads/${threadId}/send`, {
        mode: "auto",
        input: [{ type: "text", text: "Shared update" }],
      });
    const pick = () =>
      service(guest, "choose", threadId, {
        messageId: "agentReply",
        selection: 1,
      });
    expect((await pick()).status).toBe(403);
    expect((await sendAsGuest()).status).toBe(403);
    give(harness.db, guest.id, "thread", threadId, "editor");
    expect((await service(guest, "disconnect")).status).toBe(403);
    expect((await sendAsGuest()).status).toBe(200);
    await vi.waitFor(() => expect(posts.at(-1)).toBe("Shared update"));
    await vi.waitFor(
      async () => {
        const timeline = await guest.call(
          "GET",
          `/threads/${threadId}/timeline`,
        );
        expect(JSON.stringify(timeline.body)).toContain("guestReply");
      },
      { timeout: 9000, interval: 200 },
    );
    expect(await pick()).toMatchObject({ status: 200, body: { result: true } });
    await vi.waitFor(
      () =>
        expect(optionReply).toMatchObject({
          content: { text: "Cold brew", attachments: [] },
          reply_to: { message_id: "agentReply" },
          message_metadata: { option_picker: { selection: 1 } },
        }),
      { timeout: 3000 },
    );
    expect(await service(agent, "disconnect")).toMatchObject({
      status: 200,
      body: { result: true },
    });
  } finally {
    vi.restoreAllMocks();
    await harness.close();
  }
}, 45000);
