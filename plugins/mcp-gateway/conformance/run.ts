import { experimental_spawnHostProcess as spawn } from "@get-bb/plugin-sdk/process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { startGatewayServer } from "../../../apps/server/test/helpers/mcp-gateway.js";
import app from "./upstream/everything-server.js";

async function suite(leg: "server" | "client", args: string[], output: string) {
  const cli = fileURLToPath(
    import.meta.resolve("@modelcontextprotocol/conformance/dist/index.js"),
  );
  const child = spawn(
    process.execPath,
    [
      ...(leg === "client" ? ["--import", "./conformance/loopback.mjs"] : []),
      cli,
      leg,
      ...args,
      "--requirements",
      "2026-07-28",
      "--expected-failures",
      "conformance/expected-failures.yaml",
      "--output-dir",
      join(output, leg),
    ],
    { stdio: "inherit" },
  );
  const [code, signal] = await once(child, "exit");
  if (code !== 0)
    throw new Error(`${leg} conformance failed: ${signal ?? code}`);
}

async function listening(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing loopback port");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    async [Symbol.asyncDispose]() {
      server.closeAllConnections();
      await server[Symbol.asyncDispose]();
    },
  };
}

async function serverLeg(output: string) {
  await using upstream = await listening(createServer(app));
  const { server, cli, rpc } = await startGatewayServer(false);
  try {
    await rpc("connections.add", {
      name: "Everything",
      slug: "everything",
      era: "modern",
      url: upstream.origin + "/mcp",
    });
    const result = z
      .object({ exitCode: z.literal(0), stdout: z.string() })
      .parse(await cli(["token", "--json"]));
    const { token, header, url } = z
      .object({ token: z.string(), header: z.string(), url: z.url() })
      .parse(JSON.parse(result.stdout));
    const target = new URL(url);
    target.searchParams.set("connection", "everything");
    await using proxy = await listening(
      createServer((req, res) => {
        if (req.url !== "/mcp") {
          res.writeHead(404).end();
          return;
        }
        const headers = { ...req.headers, [header]: token };
        if (headers.host === new URL(proxy.origin).host)
          headers.host = target.host;
        if (headers.origin === proxy.origin) headers.origin = target.origin;
        if (req.method === "DELETE")
          headers["content-type"] ??= "application/json";
        const forward = request(
          target,
          { method: req.method, headers },
          (reply) => {
            res.writeHead(reply.statusCode ?? 502, reply.headers);
            reply.pipe(res);
          },
        );
        forward.on("error", () => {
          if (!res.headersSent) res.writeHead(502);
          res.end();
        });
        res.on("close", () => forward.destroy());
        req.pipe(forward);
      }),
    );
    await suite("server", ["--url", proxy.origin + "/mcp"], output);
  } finally {
    await server.close();
  }
}

const output = await mkdtemp(join(tmpdir(), "bb-mcp-conformance-"));
try {
  await serverLeg(output);
  await suite(
    "client",
    [
      "--command",
      "node --import tsx src/testing/conformance-client.ts",
      "--timeout",
      "120000",
    ],
    output,
  );
} finally {
  await rm(output, { recursive: true, force: true });
}
