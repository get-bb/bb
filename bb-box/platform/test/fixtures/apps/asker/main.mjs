/**
 * A backend in plain Node, without app-kit, for the tests of answers that never end: asked
 * whether a member may subscribe to `endless`, it answers 403 and then sends its body for ever;
 * to `stalled`, 403 and the start of a body, then nothing; to `forever`, yes, with a body that
 * never comes.
 */
import { createServer } from "node:http";

createServer((request, response) => {
  if (request.url === "/bb/health") return void response.end("ok");
  if (request.method === "POST" && request.url === "/bb/subscribe/endless") {
    request.resume();
    response.writeHead(403, { "content-type": "application/json" });
    response.write('{"error":{"name":"Forbidden","message":"');
    const more = setInterval(() => response.write("x".repeat(64 * 1024)), 5);
    response.on("close", () => clearInterval(more));
    return;
  }
  if (request.method === "POST" && request.url === "/bb/subscribe/stalled") {
    request.resume();
    response.writeHead(403, { "content-type": "application/json" });
    response.write('{"error":{"name":"Forbidden","message":"');
    return;
  }
  if (request.method === "POST" && request.url === "/bb/subscribe/forever") {
    request.resume();
    response.writeHead(200, { "content-type": "application/json" });
    response.flushHeaders();
    return;
  }
  response.writeHead(404).end();
}).listen(Number(process.env["PORT"]), "127.0.0.1", () => console.log("ready"));
