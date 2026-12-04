// A backend in plain Node, with nothing to import, for the tests of installing apps: an installed
// version is a copy in the data folder, where no package resolves. It says which version it is
// (version.txt, beside it) to every operation, and keeps a line in its data folder per start.
import { appendFileSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const version = readFileSync(
  new URL("./version.txt", import.meta.url),
  "utf8",
).trim();
appendFileSync(join(process.env["BB_DATA_DIR"], "starts.txt"), `${version}\n`);
console.log(`version ${version} starting`);

createServer((request, response) => {
  if (request.url === "/bb/health") return void response.end("ok");
  if (request.method === "POST" && request.url?.startsWith("/bb/op/")) {
    request.resume();
    response.writeHead(200, { "content-type": "application/json" });
    return void response.end(
      JSON.stringify({ version, operation: request.url.slice(7) }),
    );
  }
  response.writeHead(404).end();
}).listen(Number(process.env["PORT"]), "127.0.0.1");
process.on("SIGTERM", () => process.exit(0));
