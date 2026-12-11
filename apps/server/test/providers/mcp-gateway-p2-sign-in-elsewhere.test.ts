import {
  createFakeAuthServer,
  protectServer,
} from "bb-plugin-bb--mcp-gateway/src/testing/fake-auth-server.js";
import { createFakeServer } from "bb-plugin-bb--mcp-gateway/src/testing/fake-server.js";
import { listen } from "bb-plugin-bb--mcp-gateway/src/testing/listen.js";
import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";
import { waitFor } from "../helpers/server-placed.js";

type Rig = Awaited<ReturnType<typeof startGatewayRig>>;

const Tools = z.object({
  tools: z.array(z.object({ name: z.string() }).loose()),
});
const Card = z.object({ id: z.string(), status: z.string() }).loose();

async function protectedNotes(
  rig: Rig,
  onTestFinished: Parameters<typeof startGatewayRig>[0],
) {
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
    accessTokenTtlSeconds: 3600,
    refresh: "rotate",
  });
  mcpSocket.handle(protectServer({ url, fetch: upstream.fetch }, auth).fetch);
  authSocket.handle(auth.fetch);
  await rig.rpc("connections.add", { name: "Notes", url });
  return auth;
}

async function cards(rig: Rig, threadId: string) {
  const response = await fetch(
    new URL(`/api/v1/threads/${threadId}/interactions`, rig.server.baseUrl),
    { headers: { authorization: rig.server.localAuthorization } },
  );
  return z
    .array(Card)
    .parse(await response.json())
    .filter((card) => card.status === "pending");
}

async function echo(
  agent: {
    result(method: string, params?: Record<string, unknown>): Promise<unknown>;
  },
  text: string,
) {
  return JSON.stringify(
    await agent.result("tools/call", {
      name: "notes__echo",
      arguments: { text },
    }),
  );
}

async function readyAgent(rig: Rig) {
  const agent = await rig.startNativeAgent();
  await expect
    .poll(
      async () =>
        Tools.parse(await agent.result("tools/list")).tools.map(
          (tool) => tool.name,
        ),
      { timeout: 20000 },
    )
    .toContain("notes__echo");
  return agent;
}

it("a sign-in done from a terminal answers the card an agent's call is waiting on: the call returns at once and the card closes without anyone opening the thread", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const auth = await protectedNotes(rig, onTestFinished);
  const first = z
    .object({ status: z.literal("open"), authorizationUrl: z.string() })
    .parse(
      await rig.rpc("connections.signIn", {
        connection: "notes",
        origin: rig.server.baseUrl,
      }),
    );
  expect(await (await fetch(first.authorizationUrl)).text()).toContain(
    "Signed in to Notes",
  );
  const agent = await readyAgent(rig);
  expect(await echo(agent, "before")).toContain("echo(modern): before");

  auth.expireRefreshTokens();
  auth.expireAccessTokens();
  const waiting = agent.request("tools/call", {
    name: "notes__echo",
    arguments: { text: "after" },
  });
  await waitFor(
    "the sign-in card",
    async () => ((await cards(rig, agent.threadId)).length === 1 ? true : null),
    30000,
  );

  const printed = z
    .object({ exitCode: z.number(), stdout: z.string() })
    .parse(await rig.cli(["sign-in", "notes", "--origin", rig.server.baseUrl]));
  expect(printed.exitCode).toBe(0);
  const address = printed.stdout
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith("http"));
  if (address === undefined) throw new Error(printed.stdout);
  expect(await (await fetch(address)).text()).toContain("Signed in to Notes");

  const started = Date.now();
  expect(JSON.stringify(await waiting)).toContain("echo(modern): after");
  expect(Date.now() - started).toBeLessThan(5000);
  await waitFor(
    "the card to close on its own",
    async () => ((await cards(rig, agent.threadId)).length === 0 ? true : null),
    30000,
  );
  expect(await echo(agent, "again")).toContain("echo(modern): again");
}, 180000);
