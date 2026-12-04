/**
 * A backend in plain Node, without app-kit, for the tests of what an open route passes back
 * when a backend's answer names headers in `Connection`: those are for the hop to the platform
 * only, and go no further.
 */
import { createHash } from "node:crypto";
import { createServer } from "node:http";

const server = createServer((request, response) => {
  if (request.url === "/bb/health") return void response.end("ok");
  if (request.url === "/bb/open/raw/csp") {
    response.writeHead(200, {
      "content-type": "text/plain",
      connection: "content-security-policy",
      "content-security-policy": "img-src https://elsewhere.example",
    });
    return void response.end("csp");
  }
  response.writeHead(404).end();
});
server.on("upgrade", (request, socket) => {
  const accept = createHash("sha1")
    .update(
      `${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`,
    )
    .digest("base64");
  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade, Sec-WebSocket-Extensions",
      `Sec-WebSocket-Accept: ${accept}`,
      "Sec-WebSocket-Extensions: x-hop-only",
      "",
      "",
    ].join("\r\n"),
  );
  socket.on("error", () => undefined);
});
server.listen(Number(process.env["PORT"]), "127.0.0.1", () =>
  console.log("ready"),
);
