import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { WebSocket } from "ws";
import { z } from "zod";

const fields = z.record(z.string(), z.unknown());
type Fields = z.infer<typeof fields>;
const command = z.object({
  id: z.number().int(),
  sessionId: z.string().min(1).optional(),
  method: z.string(),
  params: fields.default({}),
});
const message = z.object({
  id: z.number().int().optional(),
  sessionId: z.string().optional(),
  method: z.string().optional(),
  params: fields.optional(),
  result: fields.optional(),
  error: z.unknown().optional(),
});
const browser = {
  targetId: "browser",
  type: "browser",
  attached: true,
  url: "",
  title: "",
};

function scopedBrowser(ws: WebSocket, send: (frame: Fields) => void) {
  let nextId = 0;
  const pending = new Map<
    number,
    { resolve: (result: Fields) => void; reject: () => void }
  >();
  const pages = new Set<string>();
  const sessions = new Map<string, string>();
  const browserSessions = new Set<string>();

  function call(method: string, params: Fields, sessionId?: string) {
    return new Promise<Fields>((resolve, reject) => {
      if (ws.readyState !== WebSocket.OPEN)
        return reject(new Error("Disconnected"));
      const id = ++nextId;
      pending.set(id, {
        resolve,
        reject: () => reject(new Error("Chrome command failed")),
      });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
  ws.once("close", () => {
    for (const request of pending.values()) request.reject();
    pending.clear();
  });

  function receive(frame: z.infer<typeof message>) {
    const { id, method, params = {}, sessionId } = frame;
    if (id !== undefined) {
      const request = pending.get(id);
      pending.delete(id);
      if (frame.result && !frame.error) request?.resolve(frame.result);
      else request?.reject();
      return;
    }
    if (sessionId !== undefined && !sessions.has(sessionId)) return;
    if (method === "Target.attachedToTarget") {
      const info = fields.parse(params.targetInfo);
      const target = z.string().parse(info.targetId);
      if (sessionId === undefined) {
        if (!pages.has(target) || info.type !== "page") return;
        send({ method: "Target.targetCreated", params: { targetInfo: info } });
      } else if (info.type !== "iframe" && info.type !== "worker") return;
      sessions.set(z.string().parse(params.sessionId), target);
    } else if (method === "Target.detachedFromTarget") {
      const child = z.string().parse(params.sessionId);
      const target = sessions.get(child);
      if (!target) return;
      sessions.delete(child);
      if (pages.delete(target))
        send({
          method: "Target.targetDestroyed",
          params: { targetId: target },
        });
    } else if (!sessionId || method?.startsWith("Target.")) return;
    send({ method, params, sessionId });
  }

  async function dispatch({
    method,
    sessionId,
    params,
  }: z.infer<typeof command>): Promise<Fields> {
    if (sessionId !== undefined && !browserSessions.has(sessionId)) {
      if (!sessions.has(sessionId)) throw new Error("Unknown session");
      if (method === "Page.navigate") {
        const url = new URL(z.string().parse(params.url));
        if (
          !["http:", "https:", "data:"].includes(url.protocol) &&
          url.href !== "about:blank"
        )
          throw new Error("Unsupported navigation");
      }
      if (method === "Target.setAutoAttach")
        return call(
          method,
          {
            autoAttach: params.autoAttach === true,
            flatten: true,
            waitForDebuggerOnStart: true,
            filter: [{ type: "iframe" }, { type: "worker" }],
          },
          sessionId,
        );
      if (
        method === "Audits.enable" ||
        /^(Accessibility|CSS|DOM|DOMSnapshot|Emulation|Input|Log|Performance|Runtime)\./.test(
          method,
        ) ||
        /^Network\.(enable|disable|getResponseBody|getRequestPostData|setExtraHTTPHeaders|setCacheDisabled|setUserAgentOverride)$/.test(
          method,
        ) ||
        (method.startsWith("Page.") &&
          !["Page.close", "Page.crash", "Page.setDownloadBehavior"].includes(
            method,
          ))
      )
        return call(method, params, sessionId);
      throw new Error("Unsupported page command");
    }
    switch (method) {
      case "Browser.getVersion":
        return call(method, {});
      case "Target.getBrowserContexts":
        return { browserContextIds: [] };
      case "Target.setDiscoverTargets":
        if (params.discover)
          send({
            method: "Target.targetCreated",
            params: { targetInfo: browser },
          });
        return {};
      case "Target.setAutoAttach":
        return {};
      case "Target.createTarget": {
        const { targetId } = await call(method, {
          url: "about:blank",
          background: true,
          newWindow: true,
        });
        const target = z.string().min(1).parse(targetId);
        pages.add(target);
        await call("Target.attachToTarget", {
          targetId: target,
          flatten: true,
        });
        return { targetId: target };
      }
      case "Target.attachToTarget": {
        if (params.targetId !== browser.targetId) break;
        const child = randomUUID();
        browserSessions.add(child);
        send({
          method: "Target.attachedToTarget",
          params: {
            targetInfo: browser,
            sessionId: child,
            waitingForDebugger: false,
          },
        });
        return { sessionId: child };
      }
      case "Target.detachFromTarget":
        if (
          typeof params.sessionId !== "string" ||
          !browserSessions.delete(params.sessionId)
        )
          break;
        send({
          method: "Target.detachedFromTarget",
          params: { sessionId: params.sessionId },
        });
        return {};
      case "Target.getTargets":
        return {
          targetInfos: await Promise.all(
            [...pages].map(
              async (targetId) =>
                (await call("Target.getTargetInfo", { targetId })).targetInfo,
            ),
          ),
        };
    }
    throw new Error("Unsupported browser command");
  }

  return {
    receive,
    async handle(line: string) {
      const input = command.parse(JSON.parse(line));
      const { id, sessionId } = input;
      try {
        send({ id, sessionId, result: await dispatch(input) });
      } catch {
        send({
          id,
          sessionId,
          error: {
            code: -32000,
            message: "Command failed or unavailable for approved Chrome pages",
          },
        });
      }
    },
  };
}

export async function connectChrome(
  home: string,
  port: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/devtools/browser`, {
    followRedirects: false,
    agent: false,
    handshakeTimeout: 60_000,
  });
  return serveChrome(home, ws, signal);
}

export async function serveChrome(
  home: string,
  ws: WebSocket,
  signal: AbortSignal,
) {
  const disconnected = new AbortController();
  const path = join(home, "cdp.sock");
  const server = createServer();
  let client: Socket | undefined;
  function close() {
    disconnected.abort();
    if (server.listening) server.close();
    client?.destroy();
    if (ws.readyState < WebSocket.CLOSING) ws.terminate();
  }

  const scope = scopedBrowser(ws, (frame) =>
    client?.write(JSON.stringify(frame) + "\n"),
  );
  ws.on("message", (data) => {
    try {
      scope.receive(message.parse(JSON.parse(data.toString())));
    } catch {
      close();
    }
  });
  ws.on("error", close);
  ws.on("close", close);
  server.on("error", close);
  server.once("connection", (socket) => {
    client = socket;
    server.close();
    socket.on("error", close);
    socket.once("close", close);
    const lines = createInterface({ input: socket });
    lines.on("error", close);
    lines.on("line", (line) => void scope.handle(line).catch(close));
  });

  try {
    await once(ws, "open", { signal });
    server.listen(path);
    await once(server, "listening", { signal });
    if (ws.readyState !== WebSocket.OPEN) throw new Error("Disconnected");
    return {
      url: "unix:" + path,
      disconnected: disconnected.signal,
      close,
    };
  } catch {
    close();
    signal.throwIfAborted();
    throw new Error(
      "Could not connect to Chrome. Check chrome://inspect/#remote-debugging on the selected machine, confirm its port and click Allow within 60 seconds.",
    );
  }
}
