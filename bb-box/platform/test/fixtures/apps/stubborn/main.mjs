// A backend that never stops on its own: it is given the usual three seconds, then killed.
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

writeFileSync(join(process.env.BB_DATA_DIR, "pid"), String(process.pid));
createServer((request, response) => {
  response.writeHead(request.url === "/bb/health" ? 200 : 404).end();
}).listen(Number(process.env.PORT), "127.0.0.1");
process.on("SIGTERM", () => console.log("not stopping"));
