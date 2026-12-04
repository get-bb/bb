/**
 * A backend in plain Node, for the tests of a backend's life (life.test.ts). As it starts, before
 * the platform has asked for its health, it publishes `{ type: "started" }` on `said`, and says
 * when the answer came. It answers `GET /bb/health` 503 while the file `LIFE_HOLD` names is
 * there, and 200 once it is gone. `exit` answers, then ends the process with code 1. Once that
 * publish is sent, it writes its token and its process id to `start.json` in its data folder, for
 * a test to publish as this start (after its "started", which is then held first) or to end it
 * before it is routed.
 */
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer, request as httpRequest } from "node:http";

const hold = process.env["LIFE_HOLD"];
const token = process.env["BB_APP_TOKEN"];

createServer((request, response) => {
  if (request.url === "/bb/health") {
    response
      .writeHead(hold !== undefined && existsSync(hold) ? 503 : 200)
      .end();
    return;
  }
  request.resume();
  if (request.method === "POST" && request.url === "/bb/op/exit") {
    response.writeHead(200, { "content-type": "application/json" }).end("{}");
    response.on("finish", () => setTimeout(() => process.exit(1), 50));
    return;
  }
  response.writeHead(404).end();
}).listen(Number(process.env["PORT"]), "127.0.0.1", () => {
  console.log("life: publishing");
  const publish = httpRequest(
    `${process.env["BB_PLATFORM_URL"]}/bb/publish`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
    },
    (answer) => {
      answer.resume();
      console.log(`life: published ${answer.statusCode}`);
    },
  );
  publish.on("error", (error) => console.log(`life: published ${error}`));
  // Sent: a test's publish as this start comes after it.
  publish.on("finish", () => {
    const target = join(process.env["BB_DATA_DIR"], "start.json");
    const writing = `${target}.${process.pid}`;
    writeFileSync(writing, JSON.stringify({ token, pid: process.pid }));
    renameSync(writing, target);
  });
  publish.end(JSON.stringify({ topic: "said", event: { type: "started" } }));
});
