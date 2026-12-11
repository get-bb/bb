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

function clientOf(authorizationUrl: string): string | null {
  return new URL(authorizationUrl).searchParams.get("client_id");
}

it("when the authorization server forgot bb's registration, a new sign-in registers again and works, and a refresh refused for an unknown client asks for a sign-in that registers again too", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const auth = await protectedNotes(rig, onTestFinished);
  const registrations = () =>
    auth.requests.filter((request) => request.path === "/register").length;
  const signIn = async () =>
    z.object({ status: z.literal("open"), authorizationUrl: z.string() }).parse(
      await rig.rpc("connections.signIn", {
        connection: "notes",
        origin: rig.server.baseUrl,
      }),
    ).authorizationUrl;

  const first = await signIn();
  expect(registrations()).toBe(1);
  expect(await (await fetch(first)).text()).toContain("Signed in to Notes");
  const agent = await readyAgent(rig);
  expect(await echo(agent, "one")).toContain("echo(modern): one");

  auth.forgetRegistrations();
  const second = await signIn();
  expect(registrations()).toBe(2);
  expect(clientOf(second)).not.toBe(clientOf(first));
  const page = await fetch(second);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("Signed in to Notes");
  expect(await echo(agent, "two")).toContain("echo(modern): two");

  auth.forgetRegistrations();
  auth.expireAccessTokens();
  const waiting = agent.request("tools/call", {
    name: "notes__echo",
    arguments: { text: "three" },
  });
  const [card] = await waitFor(
    "the sign-in card after the refused refresh",
    async () => {
      const pending = await cards(rig, agent.threadId);
      return pending.length > 0 ? pending : null;
    },
    30000,
  );
  const third = await signIn();
  expect(registrations()).toBe(3);
  expect(clientOf(third)).not.toBe(clientOf(second));
  expect(await (await fetch(third)).text()).toContain("Signed in to Notes");
  const answered = await fetch(
    new URL(
      `/api/v1/threads/${agent.threadId}/interactions/${card!.id}/respond`,
      rig.server.baseUrl,
    ),
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: rig.server.localAuthorization,
        "x-bb-app-surface": "web",
      },
      body: JSON.stringify({ value: { signedIn: true } }),
    },
  );
  expect(answered.status, await answered.text()).toBe(200);
  expect(JSON.stringify(await waiting)).toContain("echo(modern): three");
}, 180000);
