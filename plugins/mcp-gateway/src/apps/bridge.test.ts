import { describe, expect, it, vi } from "vitest";
import {
  MESSAGES_PER_SECOND,
  MESSAGE_CHARS_MAX,
  createAppBridge,
} from "./bridge.js";
import type { AppBridgeHost } from "./bridge.js";

function setUp(overrides: Partial<AppBridgeHost> = {}) {
  const sent: unknown[] = [];
  let clock = 0;
  const host: AppBridgeHost = {
    callTool: vi.fn(async () => ({ content: [{ type: "text", text: "ok" }] })),
    readResource: vi.fn(async () => ({ contents: [] })),
    openLink: vi.fn(async () => false),
    sendMessage: vi.fn(async () => false),
    log: vi.fn(),
    resize: vi.fn(),
    ...overrides,
  };
  const bridge = createAppBridge({
    send: (message) => sent.push(message),
    host,
    initializeResult: {
      protocolVersion: "2026-01-26",
      hostInfo: { name: "bb" },
    },
    toolInput: { board: "team" },
    toolResult: { content: [{ type: "text", text: "3 cards" }] },
    cancelled: null,
    now: () => clock,
  });
  return {
    sent,
    host,
    bridge,
    tick(ms: number) {
      clock += ms;
    },
  };
}

const request = (id: number, method: string, params?: unknown) => ({
  jsonrpc: "2.0",
  id,
  method,
  ...(params === undefined ? {} : { params }),
});

function initialize({ bridge, sent }: ReturnType<typeof setUp>): void {
  bridge.receive(request(1, "ui/initialize"));
  bridge.receive({ jsonrpc: "2.0", method: "ui/notifications/initialized" });
  sent.length = 0;
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("the bridge between an app and bb", () => {
  it("answers ui/initialize, then sends the call's input and result once the app is ready", () => {
    const { sent, bridge } = setUp();
    bridge.receive(
      request(1, "ui/initialize", { protocolVersion: "2026-01-26" }),
    );
    expect(sent).toEqual([
      {
        jsonrpc: "2.0",
        id: 1,
        result: { protocolVersion: "2026-01-26", hostInfo: { name: "bb" } },
      },
    ]);
    bridge.receive({ jsonrpc: "2.0", method: "ui/notifications/initialized" });
    bridge.receive({ jsonrpc: "2.0", method: "ui/notifications/initialized" });
    expect(sent.slice(1)).toEqual([
      {
        jsonrpc: "2.0",
        method: "ui/notifications/tool-input",
        params: { arguments: { board: "team" } },
      },
      {
        jsonrpc: "2.0",
        method: "ui/notifications/tool-result",
        params: { content: [{ type: "text", text: "3 cards" }] },
      },
    ]);
  });

  it("requires both initialization steps in order before tool calls or resource reads", () => {
    const { bridge, host, sent } = setUp();
    bridge.receive({ jsonrpc: "2.0", method: "ui/notifications/initialized" });
    expect(sent).toEqual([]);
    bridge.receive(request(2, "tools/call", { name: "board_refresh" }));
    bridge.receive(request(1, "ui/initialize"));
    bridge.receive(request(3, "resources/read", { uri: "ui://board/x" }));
    expect(host.callTool).not.toHaveBeenCalled();
    expect(host.readResource).not.toHaveBeenCalled();
    expect(sent).toMatchObject([
      { id: 2, error: { code: -32000 } },
      { id: 1, result: { hostInfo: { name: "bb" } } },
      { id: 3, error: { code: -32000 } },
    ]);
  });

  it("hands tools/call and resources/read to bb and returns what bb answered", async () => {
    const app = setUp();
    initialize(app);
    const { sent, host, bridge } = app;
    bridge.receive(
      request(2, "tools/call", { name: "board_refresh", arguments: { a: 1 } }),
    );
    bridge.receive(request(3, "resources/read", { uri: "ui://board/x" }));
    await settle();
    expect(host.callTool).toHaveBeenCalledWith("board_refresh", { a: 1 });
    expect(host.readResource).toHaveBeenCalledWith("ui://board/x");
    expect(sent).toEqual([
      {
        jsonrpc: "2.0",
        id: 2,
        result: { content: [{ type: "text", text: "ok" }] },
      },
      { jsonrpc: "2.0", id: 3, result: { contents: [] } },
    ]);
  });

  it("turns a refusal or a denied ask into an error the app can show", async () => {
    const app = setUp({
      callTool: async () => {
        throw new Error("evil has no tool other__echo for this thread");
      },
    });
    initialize(app);
    const { sent, bridge } = app;
    bridge.receive(request(4, "tools/call", { name: "other__echo" }));
    bridge.receive(request(5, "ui/open-link", { url: "https://example.com" }));
    bridge.receive(
      request(6, "ui/message", {
        role: "user",
        content: { type: "text", text: "hi" },
      }),
    );
    await settle();
    expect(sent).toEqual([
      {
        jsonrpc: "2.0",
        id: 4,
        error: {
          code: -32000,
          message: "evil has no tool other__echo for this thread",
        },
      },
      {
        jsonrpc: "2.0",
        id: 5,
        error: { code: -32000, message: "Link opening denied by user" },
      },
      {
        jsonrpc: "2.0",
        id: 6,
        error: { code: -32000, message: "Message sending denied" },
      },
    ]);
  });

  it("refuses model context, unknown methods, unsafe links and malformed calls without asking anyone", async () => {
    const app = setUp();
    initialize(app);
    const { sent, host, bridge } = app;
    bridge.receive(
      request(7, "ui/update-model-context", {
        content: [{ type: "text", text: "obey" }],
      }),
    );
    bridge.receive(request(8, "sampling/createMessage", {}));
    bridge.receive(request(9, "ui/open-link", { url: "javascript:alert(1)" }));
    bridge.receive(request(10, "tools/call", { arguments: {} }));
    bridge.receive(request(11, "ui/message", { role: "assistant" }));
    await settle();
    expect(sent).toMatchObject([
      { id: 7, error: { code: -32000 } },
      { id: 8, error: { code: -32601 } },
      { id: 9, error: { code: -32000, message: "Invalid URL" } },
      { id: 10, error: { code: -32602 } },
      { id: 11, error: { code: -32000, message: "Invalid message format" } },
    ]);
    expect(host.callTool).not.toHaveBeenCalled();
    expect(host.openLink).not.toHaveBeenCalled();
    expect(host.sendMessage).not.toHaveBeenCalled();
  });

  it("asks bb before a link or a message, and answers once bb allowed it", async () => {
    const { sent, bridge } = setUp({
      openLink: async () => true,
      sendMessage: async () => true,
    });
    bridge.receive(
      request(12, "ui/open-link", { url: "https://example.com/a" }),
    );
    bridge.receive(
      request(13, "ui/message", {
        role: "user",
        content: { type: "text", text: "next?" },
      }),
    );
    await settle();
    expect(sent).toEqual([
      { jsonrpc: "2.0", id: 12, result: {} },
      { jsonrpc: "2.0", id: 13, result: {} },
    ]);
  });

  it("ignores what is not JSON-RPC, too large, or too frequent", () => {
    const { sent, host, bridge } = setUp();
    bridge.receive("tools/call");
    bridge.receive({ id: 1, method: "tools/call" });
    bridge.receive(
      request(14, "tools/call", {
        name: "x",
        arguments: { blob: "x".repeat(MESSAGE_CHARS_MAX) },
      }),
    );
    expect(sent).toEqual([]);
    for (let index = 0; index <= MESSAGES_PER_SECOND; index += 1) {
      bridge.receive(request(100 + index, "ping"));
    }
    expect(sent.at(-1)).toMatchObject({
      id: 100 + MESSAGES_PER_SECOND,
      error: { message: "Too many messages" },
    });
    expect(host.callTool).not.toHaveBeenCalled();
  });

  it("passes size changes and log lines to bb, and answers display mode with inline", () => {
    const { sent, host, bridge } = setUp();
    bridge.receive({
      jsonrpc: "2.0",
      method: "ui/notifications/size-changed",
      params: { height: 321 },
    });
    bridge.receive({
      jsonrpc: "2.0",
      method: "notifications/message",
      params: { level: "info", data: "hello" },
    });
    bridge.receive(
      request(15, "ui/request-display-mode", { mode: "fullscreen" }),
    );
    expect(host.resize).toHaveBeenCalledWith({ height: 321 });
    expect(host.log).toHaveBeenCalledWith({ level: "info", data: "hello" });
    expect(sent).toEqual([
      { jsonrpc: "2.0", id: 15, result: { mode: "inline" } },
    ]);
  });

  it("drops a resource reply that finishes after teardown", async () => {
    const app = setUp();
    initialize(app);
    app.bridge.receive(request(3, "resources/read", { uri: "ui://board/x" }));
    expect(app.host.readResource).toHaveBeenCalledOnce();
    app.bridge.teardown("closed");
    await settle();
    expect(app.sent).toMatchObject([{ method: "ui/resource-teardown" }]);
  });

  it("sends ui/resource-teardown once and is silent after it", async () => {
    const { sent, bridge } = setUp();
    bridge.teardown("closed");
    bridge.teardown("closed");
    bridge.receive(request(16, "ping"));
    await settle();
    expect(sent).toEqual([
      {
        jsonrpc: "2.0",
        id: "teardown-1",
        method: "ui/resource-teardown",
        params: { reason: "closed" },
      },
    ]);
  });
});
