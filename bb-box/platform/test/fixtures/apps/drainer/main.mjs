// A backend that takes four seconds to stop, as one draining its work does (docs/protocol/
// 1-manifest.md, backend.stopSeconds). It writes its process id at start and "drained" once done.
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const dir = process.env.BB_DATA_DIR;
writeFileSync(join(dir, "pid"), String(process.pid));
const server = createServer((request, response) => {
  response.writeHead(request.url === "/bb/health" ? 200 : 404).end();
});
server.listen(Number(process.env.PORT), "127.0.0.1");
process.on("SIGTERM", () => {
  console.log("draining");
  setTimeout(() => {
    writeFileSync(join(dir, "drained"), "yes");
    process.exit(0);
  }, 4000);
});
