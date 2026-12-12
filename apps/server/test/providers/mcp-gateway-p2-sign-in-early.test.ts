import { WATCH_INTERVAL_MS } from "bb-plugin-bb--mcp-gateway/src/oauth/watch.js";
import {
  createFakeAuthServer,
  protectServer,
} from "bb-plugin-bb--mcp-gateway/src/testing/fake-auth-server.js";
import { createFakeServer } from "bb-plugin-bb--mcp-gateway/src/testing/fake-server.js";
import { listen } from "bb-plugin-bb--mcp-gateway/src/testing/listen.js";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";
import { waitFor } from "../helpers/server-placed.js";

type Rig = Awaited<ReturnType<typeof startGatewayRig>>;

const Tools = z.object({
  tools: z.array(z.object({ name: z.string() }).loose()),
});
const Listed = z.object({
  connections: z.array(
    z
      .object({
        slug: z.string(),
        needsSignIn: z.boolean(),
        signInEndedAt: z.number().nullable(),
      })
      .loose(),
  ),
});

async function protectedUpstream(
  rig: Rig,
  onTestFinished: Parameters<typeof startGatewayRig>[0],
  tokenTtlSeconds?: number,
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
    ...(tokenTtlSeconds === undefined
      ? {}
      : { accessTokenTtlSeconds: tokenTtlSeconds, refresh: "rotate" as const }),
  });
  mcpSocket.handle(protectServer({ url, fetch: upstream.fetch }, auth).fetch);
  authSocket.handle(auth.fetch);
  expect(
    await rig.rpc("connections.add", { name: "Notes", url }),
  ).toMatchObject({
    probe: { ok: false, reason: "needs_sign_in" },
  });
  return { auth, url };
}

async function signIn(rig: Rig): Promise<void> {
  const { authorizationUrl } = z
    .object({ status: z.literal("open"), authorizationUrl: z.string() })
    .parse(
      await rig.rpc("connections.signIn", {
        connection: "notes",
        origin: rig.server.baseUrl,
      }),
    );
  const callback = await fetch(authorizationUrl);
  expect(await callback.text()).toContain("Signed in to Notes");
}

async function pendingCards(rig: Rig, threadId: string): Promise<unknown[]> {
  const response = await fetch(
    new URL(`/api/v1/threads/${threadId}/interactions`, rig.server.baseUrl),
    { headers: { authorization: rig.server.localAuthorization } },
  );
  return z
    .array(z.object({ status: z.string() }).loose())
    .parse(await response.json())
    .filter((card) => card.status === "pending");
}

async function toolNames(agent: { result(method: string): Promise<unknown> }) {
  return Tools.parse(await agent.result("tools/list")).tools.map(
    (tool) => tool.name,
  );
}

it("a native client sees notes__sign_in before any sign-in; calling it shows the card, and after the sign-in the real tools are listed", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await protectedUpstream(rig, onTestFinished);
  const agent = await rig.startNativeAgent();

  const before = await toolNames(agent);
  expect(before).toContain("notes__sign_in");
  expect(before).not.toContain("notes__echo");

  const calling = agent.request("tools/call", {
    name: "notes__sign_in",
    arguments: {},
  });
  await waitFor(
    "the sign-in card",
    async () =>
      (await pendingCards(rig, agent.threadId)).length === 1 ? true : null,
    20000,
  );
  await signIn(rig);
  const [card] = z
    .array(z.object({ id: z.string() }).loose())
    .parse(await pendingCards(rig, agent.threadId));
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
  expect(JSON.stringify(await calling)).not.toContain('"isError":true');

  await expect
    .poll(() => toolNames(agent), { timeout: 20000 })
    .toContain("notes__echo");
  expect(await toolNames(agent)).not.toContain("notes__sign_in");
  expect(
    JSON.stringify(
      await agent.result("tools/call", {
        name: "notes__echo",
        arguments: { text: "signed" },
      }),
    ),
  ).toContain("signed");
}, 180000);

it("a refused refresh in the background marks the connection as needing a sign-in and asks only the thread that used it", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const rig = await startGatewayRig(onTestFinished);
  const { auth } = await protectedUpstream(rig, onTestFinished, 90);
  await signIn(rig);
  const user = await rig.startNativeAgent();
  const other = await rig.startNativeAgent();
  await expect
    .poll(() => toolNames(user), { timeout: 20000 })
    .toContain("notes__echo");
  expect(
    JSON.stringify(
      await user.result("tools/call", {
        name: "notes__echo",
        arguments: { text: "used" },
      }),
    ),
  ).toContain("used");

  const refreshes = auth.tokenRequests("refresh_token").length;
  auth.expireRefreshTokens();
  await vi.advanceTimersByTimeAsync(WATCH_INTERVAL_MS);
  await waitFor(
    "the card in the thread that used it",
    async () =>
      (await pendingCards(rig, user.threadId)).length > 0 ? true : null,
    20000,
  );
  const { connections } = Listed.parse(await rig.rpc("connections.list", null));
  expect(
    connections.find((connection) => connection.slug === "notes"),
  ).toMatchObject({
    needsSignIn: true,
    signInEndedAt: expect.any(Number),
  });

  await vi.advanceTimersByTimeAsync(WATCH_INTERVAL_MS);
  expect(auth.tokenRequests("refresh_token")).toHaveLength(refreshes + 1);
  expect(await pendingCards(rig, user.threadId)).toHaveLength(1);
  expect(await pendingCards(rig, other.threadId)).toHaveLength(0);
}, 240000);
