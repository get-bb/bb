/**
 * A backend that follows the members' removals and joins from its start and takes a moment to
 * stop, as an app finishing its work does: what app-kit says about following while the
 * platform stops is in the platform's output.
 */
import { createServer } from "node:http";
import { followJoins, followRemovals } from "@bb-box/app-kit";

followRemovals({ onRemoved: () => undefined });
followJoins({ onJoined: () => undefined });
createServer((request, response) => {
  response.writeHead(request.url === "/bb/health" ? 200 : 404).end();
}).listen(Number(process.env["PORT"]), "127.0.0.1");
// Longer than app-kit's first wait before it asks again (1 s).
process.on("SIGTERM", () => setTimeout(() => process.exit(0), 1500));
