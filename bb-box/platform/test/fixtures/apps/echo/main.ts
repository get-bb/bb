/**
 * A backend for the raw-route tests. It never hands the browser its caller token: it answers
 * the caller app-kit verified, and drops `BB-Caller` from the headers it reports.
 */
import { serve } from "@bb-box/app-kit";
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { echoApi } from "./api.ts";

/** At most this much of a body is read; more is refused. */
const maxBody = 64 * 1024;
/** Bytes that arrived on a refused handshake's connection after its request (should be none). */
let afterRefusal = 0;

const server = serve(
  echoApi,
  {},
  {
    raw: {
      "/echo": {
        http: async (request, response, caller, path) => {
          if (path === "/after-refusal") {
            response.writeHead(200, { "content-type": "application/json" });
            return void response.end(JSON.stringify({ bytes: afterRefusal }));
          }
          if (path === "/hop") {
            response.writeHead(200, {
              connection: "x-hop",
              "x-hop": "dropped",
              "x-kept": "kept",
              "set-cookie": "taken=1",
              // Each would change how the browser treats the platform's whole address.
              "clear-site-data": '"cookies"',
              "strict-transport-security": "max-age=31536000",
              "alt-svc": 'h3=":4433"',
              "service-worker-allowed": "/",
              "content-type": "application/json",
            });
            return void response.end("{}");
          }
          if (path !== "/request") {
            response.writeHead(404, { "content-type": "application/json" });
            return void response.end(
              '{"error":{"name":"NotFound","message":"Nothing here."}}',
            );
          }
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of request as AsyncIterable<Buffer>) {
            size += chunk.length;
            if (size > maxBody) {
              response.writeHead(413, { "content-type": "application/json" });
              response.end(
                '{"error":{"name":"TooLarge","message":"At most 64 KB."}}',
              );
              return void request.destroy();
            }
            chunks.push(chunk);
          }
          const url = new URL(request.url ?? "/", "http://backend");
          const { "bb-caller": token, ...headers } = request.headers;
          response.writeHead(200, {
            "content-type": "application/json",
            "x-echo": "yes",
          });
          response.end(
            JSON.stringify({
              method: request.method,
              path: url.pathname,
              query: url.search,
              headers,
              callerTokenArrived: typeof token === "string",
              body: Buffer.concat(chunks).toString("utf8"),
              caller,
            }),
          );
        },
        websocket: (socket) => {
          socket.on("message", (data, binary) => socket.send(data, { binary }));
        },
      },
    },
  },
);

/** Handshakes the tests need a backend to get wrong (or right, with a cookie). */
const odd = (request: IncomingMessage, socket: Duplex) => {
  socket.on("error", () => undefined);
  const path = new URL(request.url ?? "/", "http://backend").pathname;
  const accept = createHash("sha1")
    .update(
      `${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`,
    )
    .digest("base64");
  const head = (status: string, lines: string[]) =>
    socket.write([`HTTP/1.1 ${status}`, ...lines].join("\r\n") + "\r\n\r\n");
  if (path === "/bb/raw/odd/cookie") {
    head("101 Switching Protocols", [
      "Upgrade: websocket",
      "Connection: Upgrade, x-hop",
      `Sec-WebSocket-Accept: ${accept}`,
      "Sec-WebSocket-Protocol: bb.v1",
      "Set-Cookie: taken=1",
      "X-Hop: dropped",
      "X-Kept: kept",
    ]);
    // Echo whatever arrives, unframed: enough to see bytes pass both ways.
    socket.on("data", (data) => socket.write(data));
  } else if (path === "/bb/raw/odd/protocol") {
    head("101 Switching Protocols", [
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "Sec-WebSocket-Protocol: other",
    ]);
  } else if (path === "/bb/raw/odd/keep") {
    // Not an upgrade, and the connection kept open: whatever comes next would reach this
    // backend unchecked, were it passed on.
    head("200 OK", [
      "Content-Type: text/plain",
      "Content-Length: 5",
      "Connection: keep-alive",
    ]);
    socket.write("hello");
    socket.on("data", (data) => (afterRefusal += data.length));
  } else {
    head("200 OK", [
      "Content-Type: text/plain",
      "Content-Length: 5",
      "Set-Cookie: taken=1",
    ]);
    socket.end("hello");
  }
};

const emit = server.emit.bind(server) as (
  event: string,
  ...args: unknown[]
) => boolean;
server.emit = ((event: string, ...args: unknown[]) => {
  const request = args[0] as IncomingMessage;
  if (event === "upgrade" && (request.url ?? "").startsWith("/bb/raw/odd/")) {
    odd(request, args[1] as Duplex);
    return true;
  }
  return emit(event, ...args);
}) as typeof server.emit;
