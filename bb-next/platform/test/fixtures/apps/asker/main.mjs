/**
 * A backend in plain Node, without app-kit, for the test of a refusal that never ends: asked
 * whether a member may subscribe, it answers 403 and then sends its body for ever.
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
  response.writeHead(404).end();
}).listen(Number(process.env["PORT"]), "127.0.0.1", () => console.log("ready"));
