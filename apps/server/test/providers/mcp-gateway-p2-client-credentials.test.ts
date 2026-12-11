import { generateKeyPairSync } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createFakeAuthServer,
  protectServer,
} from "bb-plugin-bb--mcp-gateway/src/testing/fake-auth-server.js";
import { createFakeServer } from "bb-plugin-bb--mcp-gateway/src/testing/fake-server.js";
import { listen } from "bb-plugin-bb--mcp-gateway/src/testing/listen.js";
import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";

type Rig = Awaited<ReturnType<typeof startGatewayRig>>;

const SECRET = "cc-e2e-secret-Hq73LmZp0vX9";

const CliResult = z.object({
  exitCode: z.number(),
  stdout: z.string(),
  stderr: z.string().optional(),
});
const Tools = z.object({
  tools: z.array(z.object({ name: z.string() }).loose()),
});
const Listed = z.object({
  connections: z.array(
    z
      .object({
        slug: z.string(),
        needsSignIn: z.boolean(),
        machine: z
          .object({
            clientId: z.string(),
            kind: z.string(),
            refusedAt: z.number().nullable(),
          })
          .loose()
          .nullable(),
      })
      .loose(),
  ),
});

async function cli(rig: Rig, argv: string[], threadId?: string) {
  const reply = await fetch(
    new URL("/api/v1/plugins/bb--mcp-gateway/cli", rig.server.baseUrl),
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: rig.server.localAuthorization,
      },
      body: JSON.stringify(
        threadId === undefined ? { argv } : { argv, threadId },
      ),
    },
  );
  const text = await reply.text();
  return CliResult.parse(JSON.parse(text.trim().split("\n").at(-1) ?? "{}"));
}

async function notes(rig: Rig) {
  return Listed.parse(await rig.rpc("connections.list", null)).connections.find(
    (connection) => connection.slug === "notes",
  );
}

async function cards(rig: Rig, threadId: string): Promise<unknown[]> {
  const response = await fetch(
    new URL(
      "/api/v1/threads/" + threadId + "/interactions",
      rig.server.baseUrl,
    ),
    { headers: { authorization: rig.server.localAuthorization } },
  );
  return z.array(z.unknown()).parse(await response.json());
}

function filesUnder(directory: string): string {
  return readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      try {
        return readFileSync(join(entry.parentPath, entry.name)).toString(
          "latin1",
        );
      } catch {
        return "";
      }
    })
    .join("\n");
}

it("a machine sign-in set from a terminal serves a native agent and bb harness, a refusal shows and errors without a sign-in card, and no secret, key, assertion or token is stored", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pem = pair.privateKey
    .export({ type: "pkcs8", format: "pem" })
    .toString();

  const authSocket = await listen();
  onTestFinished(() => authSocket.close());
  const mcpSocket = await listen();
  onTestFinished(() => mcpSocket.close());
  const upstream = createFakeServer({ mode: "modern", name: "notes" });
  onTestFinished(() => upstream.close());
  const url = mcpSocket.origin + "/mcp";
  const auth = createFakeAuthServer({
    issuer: authSocket.origin,
    resource: url,
    machines: [
      { clientId: "bb-machine", clientSecret: SECRET },
      { clientId: "bb-key", publicKey: pair.publicKey },
    ],
  });
  mcpSocket.handle(protectServer({ url, fetch: upstream.fetch }, auth).fetch);
  authSocket.handle(auth.fetch);
  expect(
    await rig.rpc("connections.add", { name: "Notes", url }),
  ).toMatchObject({
    probe: { ok: false, reason: "needs_sign_in" },
  });

  const harnessFirst = await rig.runHarnessScript('return "ready";');
  const fromThread = await cli(
    rig,
    [
      "client-credentials",
      "notes",
      "--client-id",
      "bb-machine",
      "--client-secret",
      SECRET,
    ],
    harnessFirst.threadId,
  );
  expect(fromThread.exitCode).not.toBe(0);
  expect(JSON.stringify(fromThread)).toContain(
    "client credentials are entered by the person, not in a thread",
  );
  expect(auth.machineLogins).toEqual([]);

  const fromTerminal = await cli(rig, [
    "client-credentials",
    "notes",
    "--client-id",
    "bb-machine",
    "--client-secret",
    SECRET,
  ]);
  expect(fromTerminal).toMatchObject({ exitCode: 0 });
  expect(fromTerminal.stdout).not.toContain(SECRET);
  expect(await notes(rig)).toMatchObject({
    needsSignIn: false,
    machine: { clientId: "bb-machine", kind: "secret", refusedAt: null },
  });

  const agent = await rig.startNativeAgent();
  const toolNames = async (): Promise<string[]> =>
    Tools.parse(await agent.result("tools/list")).tools.map(
      (tool) => tool.name,
    );
  await expect
    .poll(toolNames, { timeout: 20000, interval: 200 })
    .toContain("notes__echo");
  const listed = await toolNames();
  expect(listed).not.toContain("notes__sign_in");
  expect(
    JSON.stringify(
      await agent.result("tools/call", {
        name: "notes__echo",
        arguments: { text: "native" },
      }),
    ),
  ).toContain("echo(modern): native");

  const harnessCall = await rig.runHarnessScript(
    'return await tools.bb_mcp_call_tool({ name: "notes__echo", arguments: { text: "harness" } });',
    harnessFirst.threadId,
  );
  expect(harnessCall.answer).toContain("echo(modern): harness");

  const byKey = await cli(rig, [
    "client-credentials",
    "notes",
    "--client-id",
    "bb-key",
    "--private-key",
    pem,
    "--json",
  ]);
  expect(byKey.exitCode).toBe(0);
  expect(auth.machineLogins.map((login) => login.method)).toEqual([
    "client_secret_basic",
    "private_key_jwt",
  ]);
  expect(
    JSON.stringify(
      await agent.result("tools/call", {
        name: "notes__echo",
        arguments: { text: "by key" },
      }),
    ),
  ).toContain("echo(modern): by key");

  auth.refuseMachines();
  auth.expireAccessTokens();
  const refusedNative = await agent.result("tools/call", {
    name: "notes__echo",
    arguments: { text: "no" },
  });
  expect(refusedNative).toMatchObject({ isError: true });
  expect(JSON.stringify(refusedNative)).toContain(
    "Notes refused bb's client credentials",
  );
  const refusedHarness = await rig.runHarnessScript(
    'return await tools.bb_mcp_call_tool({ name: "notes__echo", arguments: { text: "no" } });',
    harnessFirst.threadId,
  );
  expect(refusedHarness.answer).toContain("refused bb's client credentials");
  expect(refusedHarness.answer).not.toContain("echo(modern): no");
  expect(await notes(rig)).toMatchObject({
    needsSignIn: false,
    machine: { clientId: "bb-key", refusedAt: expect.any(Number) },
  });
  expect((await cli(rig, ["list"])).stdout).toContain(
    "credentials refused (client bb-key)",
  );
  const afterRefusal = Tools.parse(await agent.result("tools/list")).tools.map(
    (tool) => tool.name,
  );
  expect(afterRefusal).not.toContain("notes__sign_in");

  expect(await cards(rig, agent.threadId)).toEqual([]);
  expect(await cards(rig, harnessFirst.threadId)).toEqual([]);

  const assertions = auth
    .tokenRequests("client_credentials")
    .flatMap((request) =>
      request.params.client_assertion === undefined
        ? []
        : [request.params.client_assertion],
    );
  expect(assertions.length).toBeGreaterThan(0);
  const pemBody = pem
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("-----"));
  const stored = filesUnder(rig.server.config.dataDir);
  expect(stored).toContain("bb-machine");
  for (const secret of [
    SECRET,
    Buffer.from("bb-machine:" + SECRET).toString("base64"),
    ...pemBody,
    ...assertions,
    ...auth.issuedSecrets(),
  ]) {
    expect(stored).not.toContain(secret);
  }
  expect(stored).not.toContain("BEGIN PRIVATE KEY");

  const downAuthSocket = await listen();
  const downMcpSocket = await listen();
  onTestFinished(() => downMcpSocket.close());
  const downUpstream = createFakeServer({ mode: "modern", name: "offline" });
  onTestFinished(() => downUpstream.close());
  const downUrl = downMcpSocket.origin + "/mcp";
  const downAuth = createFakeAuthServer({
    issuer: downAuthSocket.origin,
    resource: downUrl,
    machines: [{ clientId: "bb-machine", clientSecret: SECRET }],
  });
  downMcpSocket.handle(
    protectServer({ url: downUrl, fetch: downUpstream.fetch }, downAuth).fetch,
  );
  downAuthSocket.handle(downAuth.fetch);
  await rig.rpc("connections.add", { name: "Offline", url: downUrl });
  await downAuthSocket.close();
  const unreachable = await cli(rig, [
    "client-credentials",
    "offline",
    "--client-id",
    "bb-machine",
    "--client-secret",
    SECRET,
  ]);
  expect(unreachable.stdout).toContain("Stored, but bb couldn't reach");
  expect(unreachable.stdout).toContain("bb will try again on the next call.");
  expect(unreachable.stdout).not.toContain("did not accept them");
  expect(unreachable.stdout).not.toContain(SECRET);
  const listedOffline = (await cli(rig, ["list"])).stdout;
  expect(listedOffline).toContain("no token yet (client bb-machine)");
}, 180000);
