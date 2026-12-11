import { experimental_spawnHostProcess as spawn } from "@get-bb/plugin-sdk/process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { startGatewayServer } from "../../../apps/server/test/helpers/mcp-gateway.js";
import { getRequestListener } from "@hono/node-server";
import { createTasksFixture } from "../src/testing/tasks-fixture.js";

const fixture = z
  .object({ default: z.custom<Parameters<typeof createServer>[1]>() })
  .parse(
    await import(
      process.env.MCP_CONFORMANCE_FIXTURE ?? "./upstream/everything-server.js"
    ),
  );
const app = fixture.default;
const twin = z
  .object({ default: z.custom<Parameters<typeof createServer>[1]>() })
  .parse(await import("./upstream/era-twin.js")).default;

const TASK_SCENARIOS = [
  "tasks-lifecycle",
  "tasks-capability-negotiation",
  "tasks-wire-fields",
  "tasks-request-state-removal",
  "tasks-mrtr-input",
  "tasks-request-headers",
  "tasks-dispatch-and-envelope",
  "tasks-status-notifications",
  "tasks-required-task-error",
  "tasks-mrtr-composition",
];

async function unscored(url: string, scenario: string, output: string) {
  const cli = fileURLToPath(
    import.meta.resolve("@modelcontextprotocol/conformance/dist/index.js"),
  );
  const child = spawn(
    process.execPath,
    [
      cli,
      "server",
      "--url",
      url,
      "--scenario",
      scenario,
      "--output-dir",
      join(output, "tasks", scenario),
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  let stdout = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  await once(child, "exit");
  const summary = /Passed: (\d+)\/(\d+), (\d+) failed/u.exec(stdout);
  return summary === null
    ? { scenario, passed: 0, total: 0, failed: 0, note: "no summary" }
    : {
        scenario,
        passed: Number(summary[1]),
        total: Number(summary[2]),
        failed: Number(summary[3]),
        note: "",
      };
}

async function tasksLeg(url: string, output: string) {
  const results = [];
  for (const scenario of TASK_SCENARIOS)
    results.push(await unscored(url, scenario, output));
  console.log("\nRun F, Tasks extension (not scored, never fails the job):");
  console.table(results);
}

async function suite(
  leg: "server" | "client",
  args: string[],
  output: string,
  revision: "2026-07-28" | "2025-11-25" = "2026-07-28",
  run: "plain" | "run-c" = "plain",
) {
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
      revision,
      "--expected-failures",
      run === "run-c"
        ? `conformance/expected-failures-run-c-${revision}.yaml`
        : revision === "2026-07-28"
          ? "conformance/expected-failures.yaml"
          : `conformance/expected-failures-${revision}.yaml`,
      "--output-dir",
      join(output, run === "run-c" ? "run-c" : leg, revision),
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
  await using twinUpstream = await listening(createServer(twin));
  const tasksFixture = createTasksFixture();
  const tasksListener = getRequestListener((request) =>
    tasksFixture.fetch(request),
  );
  await using tasksSocket = await listening(
    createServer((req, res) => void tasksListener(req, res)),
  );
  const { server, cli, rpc } = await startGatewayServer(false);
  try {
    await rpc("connections.add", {
      name: "Everything",
      slug: "everything",
      era: "modern",
      url: upstream.origin + "/mcp",
    });
    await rpc("connections.add", {
      name: "Everything, 2025-11-25",
      slug: "legacy",
      era: "legacy",
      url: upstream.origin + "/mcp",
    });
    await rpc("connections.add", {
      name: "Era twin, 2025-11-25",
      slug: "twin_legacy",
      era: "legacy",
      url: twinUpstream.origin + "/twin/mcp",
    });
    await rpc("connections.add", {
      name: "Era twin, 2026-07-28",
      slug: "twin_modern",
      era: "modern",
      url: twinUpstream.origin + "/twin/mcp",
    });
    await rpc("connections.add", {
      name: "Tasks",
      slug: "tasks",
      era: "modern",
      url: tasksSocket.origin + "/mcp",
    });
    // The reference servers expose diagnostic hooks such as
    // test_trigger_tool_change that they never list, and they add tools while
    // a scenario runs. The suite checks bb as a transparent relay, so review
    // of tool changes (BB-83), which refuses unlisted names and hides new
    // tools until a person approves them, is switched off here, as a person
    // would for a server they control.
    for (const slug of [
      "everything",
      "legacy",
      "twin_legacy",
      "twin_modern",
      "tasks",
    ]) {
      await rpc("connections.setToolReview", {
        connection: slug,
        reviewing: false,
      });
    }
    const result = z
      .object({ exitCode: z.literal(0), stdout: z.string() })
      .parse(await cli(["token", "--json"]));
    const { token, header, url } = z
      .object({ token: z.string(), header: z.string(), url: z.url() })
      .parse(JSON.parse(result.stdout));
    const targets = new Map(
      ["everything", "legacy", "twin_legacy", "twin_modern", "tasks"].map(
        (slug) => {
          const target = new URL(url);
          target.searchParams.set("connection", slug);
          return ["/" + slug + "/mcp", target] as const;
        },
      ),
    );
    await using proxy = await listening(
      createServer((req, res) => {
        const target = targets.get(
          req.url === "/mcp" ? "/everything/mcp" : (req.url ?? ""),
        );
        if (target === undefined) {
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
    await suite(
      "server",
      ["--url", proxy.origin + "/legacy/mcp"],
      output,
      "2025-11-25",
    );
    await suite(
      "server",
      ["--url", proxy.origin + "/twin_legacy/mcp"],
      output,
      "2026-07-28",
      "run-c",
    );
    await suite(
      "server",
      ["--url", proxy.origin + "/twin_modern/mcp"],
      output,
      "2025-11-25",
      "run-c",
    );
    await tasksLeg(proxy.origin + "/tasks/mcp", output);
  } finally {
    await server.close();
    await tasksFixture.close();
  }
}

const output = await mkdtemp(join(tmpdir(), "bb-mcp-conformance-"));
const clientArgs = [
  "--command",
  "node --import tsx src/testing/conformance-client.ts",
  "--timeout",
  "120000",
];
try {
  await serverLeg(output);
  await suite("client", clientArgs, output);
  await suite("client", clientArgs, output, "2025-11-25");
} finally {
  await rm(output, { recursive: true, force: true });
}
