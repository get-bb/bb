import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { WebSocketServer } from "ws";
import { describe, expect, it } from "vitest";
import { connectChrome } from "./chrome.js";

const posix = process.platform === "win32" ? describe.skip : describe;

posix("Chrome user approval", () => {
  it.each([403, 302])(
    "never follows redirects or falls back on HTTP %i",
    async (status) => {
      const requests: string[] = [];
      const server = createServer((req, res) => {
        requests.push(req.url ?? "");
        res
          .writeHead(status, { location: "/other?token=secret" })
          .end("secret");
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      try {
        const addr = server.address();
        if (!addr || typeof addr === "string") throw new Error("Missing port");
        const attempt = connectChrome(
          tmpdir(),
          addr.port,
          AbortSignal.timeout(2000),
        );
        await expect(attempt).rejects.toThrow("click Allow");
        await expect(attempt).rejects.not.toThrow(/secret|127\.0\.0\.1|ws:/);
        expect(requests).toEqual(["/devtools/browser"]);
      } finally {
        server.close();
      }
    },
  );

  it("cancels a pending approval without retrying", async () => {
    const server = createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("Missing port");
      const ctrl = new AbortController();
      const requested = once(server, "request");
      const attempt = connectChrome(tmpdir(), addr.port, ctrl.signal);
      const [req] = await requested;
      const closed = once(req.socket, "close");
      ctrl.abort();
      await expect(attempt).rejects.toThrow(/abort/i);
      await closed;
    } finally {
      server.close();
    }
  });

  it("never discovers, attaches to, lists or controls unrelated targets across the private socket", async () => {
    const home = await mkdtemp(join(tmpdir(), "ba-"));
    const server = new WebSocketServer({
      host: "127.0.0.1",
      port: 0,
      path: "/devtools/browser",
    });
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Missing port");
    const connection = once(server, "connection");
    const bridge = await connectChrome(
      home,
      addr.port,
      AbortSignal.timeout(2000),
    );
    const [ws] = await connection;
    const client = connect(bridge.url.slice("unix:".length));
    const lines = createInterface({ input: client })[Symbol.asyncIterator]();
    const upstream: string[] = [];
    const seen: string[] = [];
    let nextId = 0;
    async function request(
      method: string,
      params: object = {},
      sessionId?: string,
    ) {
      const id = ++nextId;
      client.write(JSON.stringify({ id, method, params, sessionId }) + "\n");
      for (;;) {
        const line = await lines.next();
        if (line.done) throw new Error("Unexpected disconnect");
        seen.push(line.value);
        const frame = JSON.parse(line.value);
        if (frame.id === id) return frame;
      }
    }
    const own = {
      targetId: "new",
      type: "page",
      url: "about:blank",
      title: "",
    };
    ws.on("message", (raw: Buffer) => {
      const { id, method, params } = JSON.parse(raw.toString());
      upstream.push(method);
      if (method === "Target.attachToTarget") {
        expect(params).toEqual({ targetId: "new", flatten: true });
        ws.send(
          JSON.stringify({
            method: "Target.attachedToTarget",
            params: { sessionId: "mine", targetInfo: own },
          }),
        );
      }
      if (method === "Target.getTargetInfo")
        expect(params).toEqual({ targetId: "new" });
      ws.send(
        JSON.stringify({ id, result: { targetId: "new", targetInfo: own } }),
      );
    });
    try {
      await request("Target.setDiscoverTargets", { discover: true });
      await request("Target.setAutoAttach", { autoAttach: true });
      await request("Target.createTarget", { url: "about:blank" });
      ws.send(
        JSON.stringify({
          method: "Target.targetCreated",
          params: { targetInfo: { ...own, targetId: "foreign" } },
        }),
      );
      ws.send(
        JSON.stringify({
          method: "Runtime.consoleAPICalled",
          sessionId: "foreign",
          params: { value: "private" },
        }),
      );
      expect((await request("Target.getTargets")).result.targetInfos).toEqual([
        own,
      ]);
      expect(seen.join("")).not.toMatch(/foreign|private/);
      for (const method of [
        "Browser.close",
        "Target.closeTarget",
        "Target.attachToTarget",
        "Target.getTargetInfo",
        "Storage.getCookies",
      ]) {
        expect(
          (await request(method, { targetId: "foreign" })).error,
        ).toBeDefined();
      }
      for (const method of [
        "Browser.close",
        "Network.getAllCookies",
        "Network.clearBrowserCookies",
        "Target.getTargets",
        "Page.close",
      ]) {
        expect((await request(method, {}, "mine")).error).toBeDefined();
      }
      expect(
        (await request("Runtime.evaluate", {}, "foreign")).error,
      ).toBeDefined();
      expect(
        (await request("Page.navigate", { url: "chrome://history" }, "mine"))
          .error,
      ).toBeDefined();
      expect(upstream).toEqual([
        "Target.createTarget",
        "Target.attachToTarget",
        "Target.getTargetInfo",
      ]);
      const disconnected = once(client, "close");
      ws.close();
      await disconnected;
      expect(bridge.disconnected.aborted).toBe(true);
    } finally {
      client.destroy();
      bridge.close();
      server.close();
      await rm(home, { recursive: true, force: true });
    }
  });
});
