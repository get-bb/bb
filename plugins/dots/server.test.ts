import { afterEach, it, vi, expect } from "vitest";
import {
  mkdtempSync,
  rmSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import type {
  ServerBridgeHost,
  ServerBridgeTurnStartParams,
} from "@get-bb/plugin";
import {
  createFakeHost,
  fakeService,
  makeThreadResponse,
  startPlugin,
} from "@get-bb/plugin/testing";
import { Threads } from "@get-bb/plugin";
import { Mcp } from "@get-bb/plugins/mcp";
import { Connect } from "@get-bb/plugins/connect";
import { createCalls } from "./src/calls";
import { audioSdp } from "./contract";
import { client } from "./src/api";
import type { Session } from "./src/auth";
import { createAuth } from "./src/auth";
import { createBridge, defaultModel } from "./src/bridge";
import { store } from "./src/store";
import plugin from "./server";
import { Dots } from "./contract";

const room = "bd0bbec7-ce3e-4c73-848d-16821f7648e0";
const session: Session = {
  account: "ac",
  user: "me",
  access: "mock",
  signal: new AbortController().signal,
};
const personal = { id: "ac", structure: "personal" };
const dot = {
  id: "leaf",
  name: "Leaf",
  primary: true,
  paused: false,
  shared: false,
};
const profile = {
  id: dot.id,
  display_name: dot.name,
  is_primary: true,
  messaging_room_id: room,
};
const binding = { dot, user: "me", member: "leaf-member", account: "ac", room };
const membership = {
  id: room,
  aeon_id: dot.id,
  membership_status: "active",
  members: [
    { account_user_id: "me" },
    { account_user_id: "leaf-member", aeon_id: "leaf" },
  ],
};
const msg = (id: string, sender = "leaf-member") => ({
  id,
  role: "user",
  account_user_id: sender,
  created_at: "2026-11-01T12:00:00Z",
  content: { text: "Hi" },
});
function fixture(respond: (path: string, body: any) => unknown) {
  const send = vi.fn(
    async (url: string | URL | Request, init?: RequestInit) => {
      expect(init?.redirect).toBe("error");
      const u = new URL(String(url));
      expect(u.origin).toBe("https://chatgpt.com");
      const value = respond(
        u.pathname.slice("/backend-api/".length) + u.search,
        init?.body ? JSON.parse(String(init.body)) : null,
      );
      if (value instanceof Response) return value;
      return Response.json(value);
    },
  );
  return { send, api: client(session, new AbortController().signal, send) };
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
it("does not provide a service with the experiment off", async () => {
  const bb = await startPlugin(plugin);
  try {
    expect(() => bb.service(Dots)).toThrow("does not provide");
  } finally {
    await bb.stop();
  }
});
it("accepts owner setup, rechecks room membership before registration and never messages the Dot", async () => {
  const host = createFakeHost({ pluginId: "bb--dots", experiments: ["dots"] });
  try {
    writeFileSync(
      join(host.storage.directory(), "dots-login.json"),
      JSON.stringify({ ...credentials(), expires: Date.now() + 600000 }),
    );
    const rooms = store(host.storage.sqlite());
    const id = "thr_leaf";
    rooms.add(id, host.behavior.people.owner.id, binding, null);
    rooms.advance(id, "latest");
    let changed = false;
    let switchOnGrantCheck = true;
    const posted: string[] = [];
    const { send } = fixture((path, body) => {
      if (path === "wham/accounts/check") return { accounts: [personal] };
      if (path === "tbo/leaf") return profile;
      if (path.endsWith("/" + room))
        return changed ? { ...membership, members: [] } : membership;
      if (path === "ps/plugins/list?scope=USER&limit=200")
        return { plugins: [], pagination: {} };
      if (path === "aip/connectors/mcp/oauth_config")
        return {
          oauth_config: {
            type: "OAUTH",
            authorization_url: "https://getbb.app/oauth/authorize",
            token_url: "https://getbb.app/oauth/token",
            authorization_server_base: "https://getbb.app",
            resource: url + "/mcp",
            pkce_required: true,
            pkce_methods: ["S256"],
            client_id_metadata_document_supported: true,
            scopes_supported: ["bb"],
            default_scopes: ["bb"],
          },
        };
      if (path === "aip/connectors/mcp") {
        posted.push(body.mcp_url);
        return { connector: { id: "bb" } };
      }
      if (path === "aip/connectors/links/oauth")
        return new Response(null, { status: 403 });
      if (path.endsWith("/messages") && body) {
        posted.push(body.content.text);
        return { ...msg("ack", "me"), request_id: body.request_id };
      }
      throw Error(path);
    });
    vi.stubGlobal("fetch", send);
    const url = "https://test.getbb.app";
    const started = await startPlugin(plugin, {
      host,
      services: [
        fakeService(Threads, {
          get: async () => makeThreadResponse({ id, providerId: "bb--dots" }),
        }),
        fakeService(Connect, {
          status: () => ({
            state: "connected",
            url,
            paired: true,
            enabled: true,
            handle: "test",
            dashboardUrl: url,
            lastError: null,
            nextRetryAt: null,
            since: 1,
            remoteClients: 0,
            lastRemoteActivityAt: null,
            shares: [],
          }),
        }),
        fakeService(Mcp, {
          connection: () => {
            changed = switchOnGrantCheck;
            return { authorized: false, remoteUrl: url + "/mcp" };
          },
        }),
      ],
    });
    try {
      await expect(started.service(Dots, "other").setupBb(id)).rejects.toThrow(
        /Info panel/,
      );
      expect(send).not.toHaveBeenCalled();
      const dots = started.service(Dots, "bb");
      await expect(dots.setupBb(id)).rejects.toThrow(/membership/);
      expect(posted).toEqual([]);
      changed = false;
      switchOnGrantCheck = false;
      expect(await dots.setupBb(id)).toEqual({
        status: "pending",
        url: url + "/mcp",
        step: "review",
      });
      expect(posted).toEqual([url + "/mcp"]);
      expect(
        send.mock.calls.some(([u]) => String(u).endsWith("/messages")),
      ).toBe(false);
    } finally {
      await started.stop();
    }
  } finally {
    vi.unstubAllGlobals();
    await host.dispose();
  }
});

it("accepts tilde-separated Dot IDs through discovery, selection and room verification", async () => {
  const id = "dot-123~member-456";
  const { api } = fixture((path) => {
    if (path === "wham/accounts/check") return { accounts: [personal] };
    if (path.startsWith("tbo?")) return { items: [{ ...profile, id }] };
    if (path === "tbo/" + id) return { ...profile, id };
    return {
      ...membership,
      aeon_id: id,
      members: [
        { account_user_id: "me" },
        { account_user_id: "leaf-member", aeon_id: id },
      ],
    };
  });
  const dots = await api.list();
  expect((await api.open(dots[0])).dot.id).toBe(id);
});
it("imports every page in order, suppressing overlap and detecting cursor loops", async () => {
  const { api } = fixture((path) =>
    path.includes("before=")
      ? { items: [msg("first", "me"), msg("second")] }
      : { items: [msg("second"), msg("third")], prev_cursor: "older" },
  );
  const history = await api.archive(binding);
  expect(history.items.map((m) => m.id)).toEqual(["first", "second", "third"]);
  expect(history.cursor).toBe("third");
  const stuck = fixture(() => ({ items: [], prev_cursor: "repeat" }));
  await expect(stuck.api.archive(binding)).rejects.toThrow("repeated");
});
it("fails closed when account access is disabled", async () => {
  const { api, send } = fixture(() => ({
    accounts: [{ ...personal, can_access_with_session: false }],
  }));
  await expect(api.list()).rejects.toThrow("personal ChatGPT");
  expect(send).toHaveBeenCalledTimes(1);
});
it("does not repeat cursors or automatically open shared rooms", async () => {
  const { api, send } = fixture((path) =>
    path === "wham/accounts/check"
      ? { accounts: [personal] }
      : { items: [{ ...profile, scope: "shared" }], cursor: "same" },
  );
  await expect(api.list()).rejects.toThrow("list");
  expect(send).toHaveBeenCalledTimes(3);
  expect(send.mock.calls.every(([, i]) => i?.method === "GET")).toBe(true);
});
it("opens a shared DM only on selection and does not fetch tasks without permission", async () => {
  const { api, send } = fixture((path) =>
    path === "tbo/leaf"
      ? { ...profile, scope: "shared" }
      : path.endsWith("/dm")
        ? { id: room }
        : membership,
  );
  const b = await api.open({ ...dot, shared: true });
  expect(b.room).toBe(room);
  expect(await api.activity(b)).toBeNull();
  expect(
    send.mock.calls.some(([path]) => String(path).includes("automations")),
  ).toBe(false);
});
it("blocks switched accounts and mismatched rooms", async () => {
  const { api, send } = fixture(() => ({
    ...membership,
    members: [...membership.members, { account_user_id: "other" }],
  }));
  await expect(api.check({ ...binding, user: "other" })).rejects.toThrow(
    "another account",
  );
  expect(send).not.toHaveBeenCalled();
  await expect(api.check(binding)).rejects.toThrow("membership");
});
it("rejects mismatched sends and hides error bodies", async () => {
  await expect(
    fixture(() => ({ ...msg("other", "me"), request_id: "wrong" })).api.send(
      binding,
      "hello",
      "request",
    ),
  ).rejects.toThrow("confirm delivery");
  await expect(
    fixture(() => new Response("secret body", { status: 403 })).api.list(),
  ).rejects.toThrow("denied");
});
it("reports unexpected ChatGPT response formats without surfacing their contents", async () => {
  const { api } = fixture(() => new Response("<html>private text</html>"));
  await expect(api.history(binding)).rejects.toThrow(
    /^Unexpected Dots room response\.$/,
  );
});
it("rejects malformed room identifiers before requesting history", async () => {
  const { api, send } = fixture(() => ({
    ...profile,
    messaging_room_id: "x".repeat(32),
  }));
  await expect(api.open(dot)).rejects.toThrow("no valid messaging room");
  expect(send).toHaveBeenCalledTimes(1);
});
it.each([room, room.replaceAll("-", "")])(
  "preserves room %s across startup, resume, sending and idle delivery",
  async (room) => {
    vi.useFakeTimers();
    const db = new Database(":memory:");
    const rooms = store(db);
    const emit = vi.fn();
    let reactions: Record<string, string> = {};
    const feedback = vi.fn();
    const host = { emit } as unknown as ServerBridgeHost;
    const { api, send } = fixture((path, body) => {
      if (path === "wham/accounts/check") return { accounts: [personal] };
      if (path.startsWith("tbo?")) return { items: [profile] };
      if (path === "tbo/leaf") return { ...profile, messaging_room_id: room };
      if (path === "messaging/rooms/" + room)
        return { ...membership, id: room };
      if (body) return { ...msg("sent", "me"), request_id: body.request_id };
      if (path.endsWith("after=first"))
        return {
          items: [
            msg("sent", "me"),
            msg("unknown", "stranger"),
            { ...msg("removed"), deleted_at: "now" },
            msg("reply"),
          ],
        };
      if (path.endsWith("after=reply")) return { items: [] };
      return { items: [{ ...msg("first"), reactions }] };
    });
    const { bridge, poll, wake } = createBridge(host, {
      rooms,
      access: async () => ({ owner: "o", idle: true }),
      api: async () => api,
      claim: async (thread, owner) => {
        if (thread === "t")
          rooms.add(thread, owner, { ...binding, room }, null);
      },
      report: vi.fn(),
      refresh: vi.fn(),
      feedback,
      delivered: vi.fn(),
      replied: vi.fn(),
      original: async () => ({ text: "Hi", request: "r" }),
    });
    const p = {
      threadId: "t",
      providerThreadId: room,
      clientRequestId: "r",
      options: { model: defaultModel.id },
      input: [{ type: "text", text: "private context" }],
    } as unknown as ServerBridgeTurnStartParams;
    await expect(
      bridge.threadStart({
        ...p,
        threadId: "unlinked",
        instructionMode: "append",
      } as Parameters<typeof bridge.threadStart>[0]),
    ).rejects.toThrow("Choose a Dot in Settings");
    expect(send).not.toHaveBeenCalled();
    expect(
      await bridge.threadStart({
        ...p,
        instructionMode: "append",
      } as Parameters<typeof bridge.threadStart>[0]),
    ).toEqual({ providerThreadId: room });
    expect(
      await bridge.threadResume({
        ...p,
        instructionMode: "append",
        providerThreadPrompted: false,
      }),
    ).toEqual({ providerThreadId: room });
    await expect(
      bridge.threadResume({
        ...p,
        providerThreadId: "b".repeat(32),
        instructionMode: "append",
        providerThreadPrompted: false,
      }),
    ).rejects.toThrow("different Dot");
    expect(send).not.toHaveBeenCalled();
    await poll("t");
    expect(rooms.get("t", "o")?.syncing).toBe(false);
    expect(emit).toHaveBeenCalledTimes(1);
    emit.mockClear();
    expect(() => rooms.add("other", "o", binding, null)).toThrow(
      "Already connected",
    );
    await expect(
      bridge.turnStart({ ...p, options: { ...p.options, model: "dot-wrong" } }),
    ).rejects.toThrow("different Dot");
    await bridge.turnStart({
      ...p,
      options: { ...p.options, model: defaultModel.id },
    });
    const post = send.mock.calls.find(([, init]) => init?.method === "POST");
    expect(String(post?.[0])).toContain(
      "/messaging/rooms/" + room + "/messages",
    );
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({
      content: { text: "Hi", attachments: [] },
      request_id: rooms.token("t", "r"),
      idempotency_token: rooms.token("t", "r"),
    });
    await Promise.all([poll("t"), poll("t")]);
    vi.advanceTimersByTime(5000);
    await poll("t");
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit.mock.calls[1][1]).toMatchObject([
      { kind: "turn.open" },
      { kind: "item.open", key: { providerItemId: "dot:reply" } },
      { kind: "item.textClose", text: "Hi" },
      { kind: "turn.boundary", status: "completed" },
    ]);
    expect(rooms.get("t", "o")?.cursor).toBe("reply");
    expect(rooms.index("t", rooms.unindexed("t"), [1, 2, 3])).toBe(true);
    reactions = { me: "❤️", "leaf-member": "😎", unknown: "🙀" };
    wake("t");
    await poll("t");
    expect(rooms.reactions("t")).toEqual({ 1: ["❤️", "😎"] });
    reactions = {};
    wake("t");
    await poll("t");
    expect(rooms.reactions("t")).toEqual({});
    expect(feedback).toHaveBeenCalledTimes(2);
    expect(emit).toHaveBeenCalledTimes(2);
    await bridge.dispose?.();
    db.close();
  },
);
function credentials() {
  const access =
    "header." +
    Buffer.from(
      JSON.stringify({
        "https://api.openai.com/auth": {
          chatgpt_account_id: "ac",
          chatgpt_user_id: "me",
        },
      }),
    ).toString("base64url") +
    ".mock";
  return {
    type: "oauth" as const,
    access,
    refresh: "mock",
    expires: 0,
    accountId: "ac",
  };
}

it("keeps sign-in server-side, serializes refresh and invalidates active clients on disconnect", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dots-auth-"));
  const saved = credentials();
  const refresh = vi.fn(async () => ({
    ...saved,
    expires: Date.now() + 600000,
  }));
  const auth = createAuth(dir, vi.fn(), {
    name: "Test",
    async login(i) {
      i.notify({
        type: "device_code",
        userCode: "ABCD",
        verificationUri: "https://auth.openai.com/codex/device",
        expiresInSeconds: 900,
        intervalSeconds: 5,
      });
      return saved;
    },
    refresh,
    async toAuth() {
      return { apiKey: "mock" };
    },
  });
  try {
    expect(await auth.connect()).toEqual({
      code: "ABCD",
      url: "https://auth.openai.com/codex/device",
    });
    await vi.waitFor(() => expect(auth.status().waiting).toBe(false));
    expect(auth.status()).toEqual({
      connected: true,
      waiting: false,
      error: null,
    });
    expect(readdirSync(dir)).toEqual(["dots-login.json"]);
    if (process.platform !== "win32")
      expect(statSync(join(dir, "dots-login.json")).mode & 0o777).toBe(0o600);
    const [s] = await Promise.all([auth.read(), auth.read()]);
    expect(refresh).toHaveBeenCalledTimes(1);
    auth.disconnect();
    expect(s.signal.aborted).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
  } finally {
    auth.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

const audio =
  "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";
const createPath = "tbo/leaf/voice/calls";
const allocation = (owner = "client", root = "selected", answer = audio) =>
  new Response(answer, {
    headers: {
      Location: "/voice/rtc_sample?unused=true",
      "OpenAI-Root-Thread-ID": root,
      "OpenAI-Voice-Attachment-Owner": owner,
    },
  });
it.each(["client", "voice-backend"])(
  "binds %s calls to the Dot and only attaches once if needed",
  async (owner) => {
    const paths: string[] = [];
    const { api } = fixture((path, body) => {
      if (path === "tbo/leaf")
        return { ...profile, active_root_thread_id: "selected" };
      paths.push(path);
      if (path === createPath) {
        expect(body).toEqual({ sdp: audio });
        return allocation(owner);
      }
      return new Response(null, { status: 204 });
    });
    expect(audioSdp.safeParse(audio + "m=video 9 dummy").success).toBe(false);
    const call = await api.voice(binding, audio, async () => {});
    expect(call.answer).toBe(audio);
    await call.attach();
    await call.stop();
    expect(paths).toEqual([
      createPath,
      ...(owner === "client" ? [createPath + "/rtc_sample/attach"] : []),
      createPath + "/rtc_sample/stop",
    ]);
  },
);
it("releases a misdirected allocation and does not reveal a rejected response", async () => {
  const paths: string[] = [];
  let denied = false;
  const { api } = fixture((path) => {
    paths.push(path);
    if (path === "tbo/leaf")
      return { ...profile, active_root_thread_id: "selected" };
    if (path === createPath)
      return denied
        ? new Response("private", { status: 403 })
        : allocation("client", "other");
    return new Response(null, { status: 204 });
  });
  await expect(api.voice(binding, audio, async () => {})).rejects.toThrow(
    "unexpected call destination",
  );
  expect(paths.at(-1)).toBe(createPath + "/rtc_sample/stop");
  denied = true;
  await expect(api.voice(binding, audio, async () => {})).rejects.toThrow(
    /^ChatGPT did not allow voice calls for this Dot or sign-in\.$/,
  );
});
it("cleans up late allocations, prevents overlap, checks permissions and expires abandoned calls", async () => {
  vi.useFakeTimers();
  const ready = Promise.withResolvers<void>();
  const late = Promise.withResolvers<Response>();
  let delayed = true;
  const stops = vi.fn();
  const mock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/accounts/check"))
      return Response.json({ accounts: [personal] });
    if (path.endsWith("/" + room)) return Response.json(membership);
    if (path.endsWith("/tbo/leaf")) return Response.json(profile);
    if (path.endsWith("/calls")) {
      ready.resolve();
      return delayed ? late.promise : allocation();
    }
    if (path.endsWith("/stop")) stops();
    return new Response(null, { status: 204 });
  });
  const target = vi.fn(async () => true);
  const calls = createCalls(
    async () => ({ session, b: binding }),
    target,
    session.signal,
    vi.fn(),
  );
  const key = { thread: "thread", handle: crypto.randomUUID() };
  const start = { ...key, action: "start", offer: audio } as const;
  const pending = calls.run(start);
  await ready.promise;
  await expect(calls.run(start)).rejects.toThrow("other Dot call");
  await calls.run({ ...key, action: "stop" });
  late.resolve(allocation());
  await expect(pending).rejects.toThrow("ended");
  expect(stops).toHaveBeenCalledOnce();
  delayed = false;
  await calls.run(start);
  await expect(
    calls.run({ ...key, action: "attach", handle: crypto.randomUUID() }),
  ).rejects.toThrow("no longer active");
  await calls.run({ ...key, action: "attach" });
  await vi.advanceTimersByTimeAsync(46000);
  expect(stops).toHaveBeenCalledTimes(2);
  target.mockRejectedValueOnce(new Error("no access"));
  mock.mockClear();
  await expect(calls.run(start)).rejects.toThrow("no access");
  expect(mock.mock.calls.some(([url]) => String(url).endsWith("/calls"))).toBe(
    false,
  );
});

function summaryMessage(
  id: string,
  duration_ms: number,
  text: string,
  pending = false,
) {
  return {
    ...msg(id, "me"),
    generation: { status: pending ? "in_progress" : "complete" },
    content: {
      text,
      attachments: [
        { type: "call", outcome: "ended", duration_ms, call_id: "rtc_example" },
      ],
    },
    reactions: { "leaf-member": "❤️" },
  };
}
it("imports resolved posts as data, not executable content or arbitrary remote images", async () => {
  const thumb = "https://images.openai.com/static-rsc-4/abc123?purpose=inline";
  const component = (componentName: string, state: object) => ({
    componentName,
    state,
    status: "resolved",
  });
  const post = {
    type: "post",
    url: "https://chatgpt.com/s/t_demo",
    messages: [
      {
        metadata: {
          model_dil_v2: {
            code: "untrusted script",
            fallbackMarkdown: [
              "## Coffee",
              "```svg",
              "<svg/>",
              "```",
              "\ue200genui\ue202" +
                JSON.stringify({
                  charts_widget_v2: {
                    content: {
                      chartType: "bar",
                      xKey: "item",
                      series: [{ dataKey: "cups" }],
                      data: [{ item: "Tea", cups: 3 }],
                    },
                  },
                }) +
                "\ue201",
              "```javascript",
              "const a = 1;",
              "```",
              "\ue200genui\ue202invalid\ue201",
              "<img src='/pixel'> ![image](/pixel) \ue200url\ue202Website\ue202javascript:bad\ue201",
            ].join("\n"),
            appData: {
              opGenui: {
                componentResults: {
                  drinks: component("DotCarousel", {
                    items: [
                      { title: "Tea", description: "Hot" },
                      { title: "Coffee" },
                    ],
                    images: [
                      { images: [{ thumbnail_url: thumb }] },
                      {
                        images: [
                          {
                            content_url:
                              "https://images.openai.com.example.com/pixel",
                          },
                        ],
                      },
                    ],
                  }),
                  supplies: component("DotList", {
                    items: [
                      { title: "Milk", subtitle: "1 carton", emoji: "🥛" },
                    ],
                    images: [null],
                  }),
                  preview: component("ArticlePreview", {
                    title: "Menu",
                    subtitle: "Explore",
                    image: { content_url: thumb },
                  }),
                  ignored: component("Unknown", { title: "hidden" }),
                },
              },
            },
          },
        },
      },
    ],
  };
  const { api } = fixture(() => ({
    items: [
      { ...msg("cards"), content: { attachments: [post] } },
      {
        ...msg("other"),
        content: {
          text: "See also",
          attachments: [
            { type: "post", url: "javascript:alert(1)", title: "Unavailable" },
            { type: "mystery" },
          ],
        },
      },
    ],
  }));
  const { items } = await api.history(binding);
  expect(items[0].text).toBe(
    "Tea — Hot\nCoffee\nMilk — 1 carton\nMenu\nExplore",
  );
  expect(items[0].attachments?.posts).toMatchObject([
    {
      kind: "carousel",
      items: [
        { title: "Tea", image: thumb },
        { title: "Coffee", image: null },
      ],
    },
    {
      kind: "list",
      items: [{ title: "Milk", emoji: "🥛", detail: "1 carton" }],
    },
    {
      kind: "article",
      title: "Menu",
      url: post.url,
      image: thumb,
      blocks: [
        { kind: "markdown", text: "## Coffee" },
        { kind: "illustration", svg: "<svg/>" },
        { kind: "bars", label: "cups", rows: [{ name: "Tea", value: 3 }] },
        { kind: "markdown", text: "```javascript\nconst a = 1;\n```" },
        { kind: "markdown", text: expect.stringContaining("Open in ChatGPT") },
        {
          kind: "markdown",
          text: "&lt;img src='/pixel'> &#33;[image](/pixel) Website",
        },
      ],
    },
  ]);
  expect(items[1].text).toContain("[Attachment]");
  expect(items[1].attachments?.posts).toMatchObject([
    { kind: "article", url: null },
  ]);
  expect(JSON.stringify(items)).not.toMatch(
    /hidden|untrusted|javascript:|example.com/,
  );
});

it("keeps an existing picker selection of zero, ignoring selection echoes and malformed pickers", async () => {
  const { api } = fixture(() => ({
    items: [
      {
        ...msg("question"),
        message_metadata: {
          option_picker: { options: ["Hot", "Cold"], selected: 0 },
        },
      },
      {
        ...msg("mine", "me"),
        message_metadata: { option_picker: { selection: 0 } },
      },
      {
        ...msg("invalid"),
        message_metadata: { option_picker: { options: ["Hot"], selected: 4 } },
      },
    ],
  }));
  const { items } = await api.history(binding);
  expect(items.map((m) => m.attachments?.picker)).toEqual([
    { options: ["Hot", "Cold"], selected: 0 },
    undefined,
    undefined,
  ]);
  const db = new Database(":memory:");
  const rooms = store(db);
  rooms.record("t", ["question"]);
  rooms.updateMetadata("t", items);
  expect(() => rooms.option("t", "question", 1)).toThrow(/no longer available/);
  db.close();
});

it("keeps file-only messages and drops private download links from metadata", async () => {
  const { api } = fixture(() => ({
    items: [
      {
        ...msg("photo"),
        content: {
          attachments: [
            {
              type: "file",
              file_id: "pic",
              file: {
                mime_type: "image/png",
                name: "Photo.png",
                download_url: "secret",
              },
            },
            {
              type: "file",
              file_id: "doc",
              file: { mime_type: "application/pdf", name: "Notes.pdf" },
            },
          ],
        },
      },
    ],
  }));
  const { items } = await api.history(binding);
  expect(items[0].attachments).toEqual({
    messageId: "photo",
    caption: "",
    files: [
      { id: "pic", name: "Photo.png", preview: true },
      { id: "doc", name: "Notes.pdf", preview: false },
    ],
  });
  expect(JSON.stringify(items)).not.toContain("secret");
});

it.each([
  "https://chatgpt.com/backend-api/other",
  "https://files.oaiusercontent.com.example.org/path",
  "http://files.oaiusercontent.com/image",
  "https://localhost/image",
])("rejects an unsafe file location %s", async (download_url) => {
  const { api, send } = fixture(() => ({
    id: "file",
    mime_type: "image/png",
    download_url,
  }));
  await expect(api.file(binding, "file")).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
});

it("only previews raster files and rejects oversized or mismatched downloads", async () => {
  let id = "file";
  let length = 6;
  const { api, send } = fixture((path) => {
    if (path === "estuary/content?id=test")
      return new Response("<html>", {
        headers: { "content-length": String(length) },
      });
    return {
      id,
      mime_type: "image/svg+xml",
      download_url: "/backend-api/estuary/content?id=test",
    };
  });
  const response = await api.file(binding, "file");
  expect(response.headers.get("Content-Disposition")).toBe("attachment");
  expect(response.headers.get("Content-Type")).toBe("application/octet-stream");
  length = 21 * 1024 * 1024;
  await expect(api.file(binding, "file")).rejects.toThrow();
  id = "different";
  await expect(api.file(binding, "file")).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(5);
});

it("formats call outcomes without exposing raw metadata or consuming other attachments", async () => {
  const { api } = fixture(() => ({
    items: [
      summaryMessage("one", 22999, "Done"),
      {
        ...msg("two", "me"),
        content: {
          text: "",
          attachments: [
            { type: "call", outcome: "not_connected" },
            { type: "call", outcome: "failed" },
            { type: "call", outcome: "interrupted", duration_ms: 65999 },
            { type: "file" },
          ],
        },
      },
      {
        ...msg("three", "me"),
        content: {
          text: "Summarizing your call…",
          attachments: [{ type: "file" }],
        },
      },
    ],
  }));
  const { items } = await api.history(binding);
  expect(items.map((x) => x.text)).toEqual([
    "Call ended · 0:22\nDone",
    "Call didn’t connect\nCall failed\nCall interrupted · 1:05\n[Attachment]",
    "Summarizing your call…\n[Attachment]",
  ]);
  expect(items[2].call).toBeNull();
  expect(JSON.stringify(items)).not.toContain("rtc_example");
});
it("updates pending summaries without rescanning history, reimporting or simulating a reply", async () => {
  vi.useFakeTimers();
  const db = new Database(":memory:");
  const rooms = store(db);
  rooms.add("t", "o", binding, "old");
  rooms.advance("t", "old");
  const emit = vi.fn(),
    delivered = vi.fn(),
    feedback = vi.fn();
  let arrived = false,
    finished = false;
  const { api, send } = fixture((path) => {
    if (path === "wham/accounts/check") return { accounts: [personal] };
    if (path === "messaging/rooms/" + room) return membership;
    const items = arrived
      ? ["second", "third"].map((id) =>
          summaryMessage(
            id,
            11000,
            finished ? id + " recap" : "Summarizing your call…",
            !finished,
          ),
        )
      : [];
    if (path.includes("&after="))
      return { items: path.endsWith("after=old") ? items : [] };
    return { items, prev_cursor: "earlier" };
  });
  const { bridge, poll, wake } = createBridge(
    { emit } as unknown as ServerBridgeHost,
    {
      rooms,
      access: async () => ({ owner: "o", idle: true }),
      api: async () => api,
      claim: vi.fn(),
      report: vi.fn(),
      refresh: vi.fn(),
      feedback,
      delivered,
      replied: vi.fn(),
      original: vi.fn(),
    },
  );
  try {
    wake("t", true);
    await poll("t");
    expect(rooms.callHistory("t")).toEqual({});
    expect(emit).not.toHaveBeenCalled();
    arrived = true;
    vi.advanceTimersByTime(3100);
    await poll("t");
    expect(emit).toHaveBeenCalledOnce();
    expect(emit.mock.calls[0][1].slice(1, 3)).toEqual(
      Array(2).fill({ kind: "input.provider", text: "Call ended · 0:11" }),
    );
    rooms.index("t", rooms.unindexed("t"), [10, 11]);
    expect(rooms.callHistory("t")[10]).toMatchObject({
      pending: true,
      summary: "",
    });
    finished = true;
    vi.advanceTimersByTime(3100);
    await poll("t");
    expect(rooms.callHistory("t")).toMatchObject({
      10: { pending: false, summary: "second recap" },
      11: { pending: false, summary: "third recap" },
    });
    expect(rooms.reactions("t")[10]).toEqual(["❤️"]);
    wake("t");
    await poll("t");
    expect(emit).toHaveBeenCalledOnce();
    expect(feedback).toHaveBeenCalledTimes(2);
    expect(
      send.mock.calls.some(([url]) => String(url).includes("before=")),
    ).toBe(false);
    expect(delivered).not.toHaveBeenCalled();
    expect(send.mock.calls.every(([, init]) => init?.method === "GET")).toBe(
      true,
    );
  } finally {
    await bridge.dispose?.();
    db.close();
  }
});
