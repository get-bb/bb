import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { callThroughGateway } from "../agent-tools.js";
import { APP_EXTENSIONS, UI_EXTENSION } from "../engine/apps.js";
import { AppRefusedError } from "../engine/gateway.js";
import { exposedUri } from "../engine/names.js";
import { BOARD_APP_HTML } from "../testing/fake-apps.js";
import { FAKE_APP_URI } from "../testing/fake-server.js";
import { createTestRig } from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";
import type { Principal } from "../tokens.js";
import { AppNotFoundError, createAppsService } from "./service.js";
import type { AppsService } from "./service.js";
import { APP_MIGRATIONS, createAppSnapshotStore } from "./store.js";

const THREAD = { threadId: "thr_1", projectId: "proj_1" };
const PRINCIPAL: Principal = {
  tokenId: "thread:thr_1",
  threadId: "thr_1",
  projectId: "proj_1",
  hostId: null,
};

let rig: TestRig | null = null;
afterEach(async () => {
  await rig?.close();
  rig = null;
});

function setUp(): {
  rig: TestRig;
  apps: AppsService;
  sent: { threadId: string; text: string }[];
  call(
    name: string,
    callId: string | undefined,
    args?: Record<string, unknown>,
  ): Promise<unknown>;
} {
  const created = createTestRig({
    servers: { board: "modern", other: "modern" },
    apps: { board: { csp: { connectDomains: ["https://api.example.com"] } } },
    gateway: { clientExtensions: APP_EXTENSIONS },
  });
  rig = created;
  const db = new Database(":memory:");
  for (const statement of APP_MIGRATIONS) db.exec(statement);
  const sent: { threadId: string; text: string }[] = [];
  const apps = createAppsService({
    gateway: created.gateway,
    store: createAppSnapshotStore(db),
    send: async (threadId, text) => {
      sent.push({ threadId, text });
    },
    log: (event, detail) => {
      created.events.push(detail === undefined ? { event } : { event, detail });
    },
  });
  return {
    rig: created,
    apps,
    sent,
    call: (name, callId, args = {}) =>
      callThroughGateway(
        created.gateway,
        { name, arguments: args },
        {
          ...THREAD,
          ...(callId === undefined ? {} : { callId }),
          signal: new AbortController().signal,
        },
        apps,
      ),
  };
}

function appIdOf(apps: AppsService, callId: string): string {
  const found = apps.find("thr_1", callId);
  if (found === null) throw new Error(`no app for ${callId}`);
  return found.id;
}

describe("the snapshot an app row renders", () => {
  it("keeps the exact page bb read when the call ran, whatever the server serves later", async () => {
    const { rig, apps, call } = setUp();
    await call("board__show_board", "call_1", { board: "team" });
    const first = apps.find("thr_1", "call_1");
    expect(first).toMatchObject({
      threadId: "thr_1",
      callId: "call_1",
      connection: { slug: "board", name: "board server" },
      tool: { name: "show_board" },
      resourceUri: FAKE_APP_URI,
      html: BOARD_APP_HTML,
      ui: {
        csp: { connectDomains: ["https://api.example.com"] },
        prefersBorder: true,
      },
      input: { board: "team" },
      result: { structuredContent: { items: expect.any(Array) } },
    });
    expect(first?.digest).toMatch(/^[0-9a-f]{64}$/u);

    rig.servers.board?.setAppPage("<p>a different page</p>");
    expect(apps.find("thr_1", "call_1")?.html).toBe(BOARD_APP_HTML);
    expect(apps.find("thr_1", "call_1")?.digest).toBe(first?.digest);

    await call("board__show_board", "call_2");
    const second = apps.find("thr_1", "call_2");
    expect(second?.html).toBe("<p>a different page</p>");
    expect(second?.digest).not.toBe(first?.digest);
    expect(rig.events.map((entry) => entry.event)).toContain("app-snapshot");
  });

  it("takes none without a call id, for a tool without a page, or for a page over 2 MB", async () => {
    const { rig, apps, call } = setUp();
    await call("board__show_board", undefined);
    await call("board__echo", "call_3", { text: "hi" });
    expect(apps.find("thr_1", "call_3")).toBeNull();
    rig.servers.board?.setAppPage("x".repeat(2 * 1024 * 1024 + 1));
    await call("board__show_board", "call_4");
    expect(apps.find("thr_1", "call_4")).toBeNull();
    expect(rig.events).toContainEqual({
      event: "app-page-refused",
      detail: expect.objectContaining({ reason: "larger than 2 MB" }),
    });
  });

  it("is forgotten with its thread", async () => {
    const { apps, call } = setUp();
    await call("board__show_board", "call_5");
    expect(apps.find("thr_1", "call_5")).not.toBeNull();
    apps.forgetThread("thr_1");
    expect(apps.find("thr_1", "call_5")).toBeNull();
  });
});

describe("what the model sees of an app's tools", () => {
  it("lists neither app-only tools nor lets the agent call them, on every path", async () => {
    const { rig, call } = setUp();
    const listed = (await rig.gateway.listTools(THREAD)).tools.map(
      (entry) => entry.name,
    );
    expect(listed).toEqual(
      expect.arrayContaining(["board__show_board", "board__board_secret"]),
    );
    for (const hidden of [
      "board__board_refresh",
      "board__board_move",
      "board__report",
    ]) {
      expect(listed).not.toContain(hidden);
    }
    const everything = (
      await rig.gateway.listTools(THREAD, { includeAppOnly: true })
    ).tools.map((entry) => entry.name);
    expect(everything).toContain("board__board_move");

    const native = await rig.connect({
      era: "modern",
      view: { kind: "aggregate" },
      principal: PRINCIPAL,
    });
    const nativeTools = (await native.listTools()).tools;
    expect(nativeTools.map((tool) => tool.name)).not.toContain(
      "board__board_move",
    );
    const shown = nativeTools.find((tool) => tool.name === "board__show_board");
    expect(shown?._meta).toMatchObject({
      ui: { resourceUri: exposedUri("board", FAKE_APP_URI) },
    });
    await expect(
      native.callTool({
        name: "board__board_move",
        arguments: { card: "a", to: "b" },
      }),
    ).rejects.toThrow(/Unknown tool/u);

    expect(
      await call("board__board_move", "call_6", { card: "a", to: "b" }),
    ).toEqual({
      content: [{ type: "text", text: "Unknown tool: board__board_move" }],
      isError: true,
    });
    expect(rig.servers.board?.appToolCalls).not.toContain("board_move");
  });

  it("declares the MCP Apps extension to the server", async () => {
    const { rig } = setUp();
    await rig.gateway.listTools(THREAD);
    expect(JSON.stringify(rig.servers.board?.received)).toContain(UI_EXTENSION);
  });
});

describe("an app's own calls", () => {
  it("runs a read-only app tool at once and asks before anything else", async () => {
    const { rig, apps, call } = setUp();
    await call("board__show_board", "call_7");
    const appId = appIdOf(apps, "call_7");
    const signal = new AbortController().signal;
    expect(
      await apps.callTool({
        appId,
        name: "board_refresh",
        arguments: {},
        confirmed: false,
        signal,
      }),
    ).toMatchObject({
      status: "done",
      result: { structuredContent: { items: expect.any(Array) } },
    });

    const move = {
      appId,
      name: "board_move",
      arguments: { card: "Draft spec", to: "Done" },
      signal,
    };
    expect(await apps.callTool({ ...move, confirmed: false })).toMatchObject({
      status: "ask",
      tool: { name: "board_move" },
    });
    expect(rig.servers.board?.appToolCalls).not.toContain("board_move");
    expect(await apps.callTool({ ...move, confirmed: true })).toMatchObject({
      status: "done",
      result: {
        content: [{ type: "text", text: "Moved Draft spec to Done." }],
      },
    });
    expect(rig.events).toContainEqual({
      event: "app-tool-call",
      detail: {
        appId,
        threadId: "thr_1",
        connection: "board",
        tool: "board_move",
        confirmed: true,
        status: "done",
      },
    });
  });

  it("refuses tools hidden from apps, other connections' tools and bb's own tools", async () => {
    const { rig, apps, call } = setUp();
    await call("board__show_board", "call_8");
    const appId = appIdOf(apps, "call_8");
    const signal = new AbortController().signal;
    for (const name of [
      "board_secret",
      "other__echo",
      "bb_mcp_add_connection",
    ]) {
      await expect(
        apps.callTool({ appId, name, arguments: {}, confirmed: true, signal }),
      ).rejects.toBeInstanceOf(AppRefusedError);
    }
    expect(rig.servers.board?.appToolCalls).not.toContain("board_secret");
    expect(
      rig.servers.other?.received.some(
        (entry) => entry.rpcMethod === "tools/call",
      ),
    ).toBe(false);
    await expect(
      apps.callTool({
        appId: "nope",
        name: "board_refresh",
        arguments: {},
        confirmed: true,
        signal,
      }),
    ).rejects.toBeInstanceOf(AppNotFoundError);
  });

  it("reads resources only from its own connection", async () => {
    const { apps, call } = setUp();
    await call("board__show_board", "call_9");
    const appId = appIdOf(apps, "call_9");
    const signal = new AbortController().signal;
    const own = await apps.readResource({
      appId,
      uri: "fixture://greeting",
      signal,
    });
    expect(own.contents[0]).toMatchObject({ text: "hello from board" });
    await expect(
      apps.readResource({
        appId,
        uri: exposedUri("other", "fixture://greeting"),
        signal,
      }),
    ).rejects.toThrow();
  });

  it("sends a message to the app's thread, marked as from the app", async () => {
    const { apps, sent, call } = setUp();
    await call("board__show_board", "call_10");
    await apps.sendMessage({
      appId: appIdOf(apps, "call_10"),
      text: "Next card?",
    });
    expect(sent).toEqual([
      { threadId: "thr_1", text: "From the board server app:\n\nNext card?" },
    ]);
  });
});
