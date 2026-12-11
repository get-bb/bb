import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";

const FIXTURE = fileURLToPath(
  new URL(
    "../../../../plugins/mcp-gateway/src/testing/registry/servers.json",
    import.meta.url,
  ),
);

const Settings = z.object({
  address: z.string(),
  host: z.string(),
  official: z.boolean(),
  agentsCanSearch: z.boolean(),
});

const Search = z.object({
  host: z.string(),
  official: z.boolean(),
  entries: z.array(z.object({ name: z.string(), status: z.string() }).loose()),
  packageOnly: z.number(),
  nextCursor: z.string().nullable(),
});

interface Seen {
  path: string;
  search: string | null;
  limit: string | null;
  version: string | null;
  authorization: string | undefined;
  cookie: string | undefined;
}

async function startRegistry(
  onTestFinished: (fn: () => Promise<void>) => void,
) {
  const dir = await mkdtemp(join(tmpdir(), "bb-registry-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      join(dir, "key.pem"),
      "-out",
      join(dir, "cert.pem"),
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  const page = await readFile(FIXTURE, "utf8");
  const seen: Seen[] = [];
  const server = createServer(
    {
      key: await readFile(join(dir, "key.pem")),
      cert: await readFile(join(dir, "cert.pem")),
    },
    (request, response) => {
      const url = new URL(request.url ?? "/", "https://127.0.0.1");
      seen.push({
        path: url.pathname,
        search: url.searchParams.get("search"),
        limit: url.searchParams.get("limit"),
        version: url.searchParams.get("version"),
        authorization: request.headers.authorization,
        cookie: request.headers.cookie,
      });
      if (url.pathname === "/v0.1/servers") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(page);
        return;
      }
      response.writeHead(404);
      response.end();
    },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(
    () => new Promise<void>((resolve) => server.close(() => resolve())),
  );
  const { port } = server.address() as AddressInfo;
  return { address: "https://127.0.0.1:" + String(port), seen };
}

it("a registry set in Settings is searched over https without credentials and listed without package-only or deleted entries; an agent's search is refused until the person allows it and then reaches the registry only with a name query", async ({
  onTestFinished,
}) => {
  const relaxed = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  onTestFinished(async () => {
    if (relaxed === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = relaxed;
  });
  const rig = await startGatewayRig(onTestFinished);
  const registry = await startRegistry(onTestFinished);

  expect(Settings.parse(await rig.rpc("registry.settings", null))).toEqual({
    address: "https://registry.modelcontextprotocol.io",
    host: "registry.modelcontextprotocol.io",
    official: true,
    agentsCanSearch: false,
  });
  expect(
    JSON.stringify(
      await rig
        .rpc("registry.setSettings", {
          address: registry.address.replace("https:", "http:"),
        })
        .catch((error: unknown) => String(error)),
    ),
  ).toContain("https");
  expect(
    Settings.parse(
      await rig.rpc("registry.setSettings", { address: registry.address }),
    ),
  ).toMatchObject({
    address: registry.address,
    official: false,
    agentsCanSearch: false,
  });

  const page = Search.parse(
    await rig.rpc("registry.search", { query: "notes", cursor: null }),
  );
  expect(page.official).toBe(false);
  const names = page.entries.map((entry) => entry.name);
  expect(names).toContain("ac.compare/air-conditioners");
  expect(names).toContain("ai.agentgates/mcp");
  expect(names).not.toContain("ai.axad/removed-example");
  expect(names).not.toContain("agency.extremely/agency");
  expect(page.packageOnly).toBe(1);
  expect(page.nextCursor).not.toBeNull();
  expect(
    page.entries.find((entry) => entry.name === "ai.agentgates/mcp")?.status,
  ).toBe("deprecated");
  expect(registry.seen).toHaveLength(1);
  expect(registry.seen[0]).toMatchObject({
    path: "/v0.1/servers",
    search: "notes",
    limit: "30",
    version: "latest",
  });
  expect(registry.seen[0]?.authorization).toBeUndefined();
  expect(registry.seen[0]?.cookie).toBeUndefined();

  const refused = await rig.runHarnessScript(
    'return await tools.bb_mcp_search_registry({ query: "compare" });',
  );
  expect(refused.answer).toContain("has not let agents search");
  expect(registry.seen).toHaveLength(1);

  await rig.rpc("registry.setSettings", { agentsCanSearch: true });
  const found = await rig.runHarnessScript(
    'return await tools.bb_mcp_search_registry({ query: "compare" });',
    refused.threadId,
  );
  expect(found.answer).toContain("ac.compare/air-conditioners");
  expect(found.answer).not.toContain("checked that the publisher");
  expect(registry.seen.map((entry) => entry.search)).toEqual([
    "notes",
    "compare",
  ]);

  const odd = await rig.runHarnessScript(
    'try { return await tools.bb_mcp_search_registry({ query: "a b; rm -rf" }); } catch (error) { return "refused: " + String(error); }',
    refused.threadId,
  );
  expect(odd.answer).not.toContain("ac.compare/air-conditioners");
  expect(registry.seen).toHaveLength(2);
}, 120000);
