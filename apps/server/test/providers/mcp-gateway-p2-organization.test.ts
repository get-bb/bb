import {
  createFakeAuthServer,
  protectServer,
} from "bb-plugin-bb--mcp-gateway/src/testing/fake-auth-server.js";
import { createFakeIdp } from "bb-plugin-bb--mcp-gateway/src/testing/fake-idp.js";
import { createFakeServer } from "bb-plugin-bb--mcp-gateway/src/testing/fake-server.js";
import { listen } from "bb-plugin-bb--mcp-gateway/src/testing/listen.js";
import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";
import { waitFor } from "../helpers/server-placed.js";

type Rig = Awaited<ReturnType<typeof startGatewayRig>>;

const IDP_SECRET = "idp-client-secret-e2e-3333";
const NOTES_SECRET = "notes-client-secret-e2e-4444";

const Tools = z.object({
  tools: z.array(z.object({ name: z.string() }).loose()),
});
const Card = z
  .object({
    id: z.string(),
    status: z.string(),
    payload: z.unknown(),
  })
  .loose();
const Listed = z.object({
  connections: z.array(
    z
      .object({
        slug: z.string(),
        signIn: z.object({ organization: z.boolean() }).loose().nullable(),
        organization: z
          .object({ use: z.boolean(), label: z.string() })
          .nullable(),
      })
      .loose(),
  ),
});
const Status = z
  .object({
    configured: z.boolean(),
    signedIn: z.boolean(),
    endedAt: z.number().nullable(),
    connections: z.number(),
  })
  .loose();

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

async function answer(rig: Rig, threadId: string, cardId: string) {
  const response = await fetch(
    new URL(
      `/api/v1/threads/${threadId}/interactions/${cardId}/respond`,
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
  expect(response.status, await response.text()).toBe(200);
}

async function listed(rig: Rig, slug: string) {
  return Listed.parse(await rig.rpc("connections.list", null)).connections.find(
    (connection) => connection.slug === slug,
  );
}

it("a native agent calls a connection signed in through the organization; when the organization session ends its thread gets the organization card and Settings says so; a connection signed in in a browser is never switched", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const callback = new URL(
    "/api/v1/plugins/bb--mcp-gateway/http/oauth/callback",
    rig.server.baseUrl,
  ).href;
  const [idpSocket, notesAuthSocket, notesSocket, docsAuthSocket, docsSocket] =
    await Promise.all([listen(), listen(), listen(), listen(), listen()]);
  for (const socket of [
    idpSocket,
    notesAuthSocket,
    notesSocket,
    docsAuthSocket,
    docsSocket,
  ])
    onTestFinished(() => socket.close());
  const notesUpstream = createFakeServer({ mode: "modern", name: "notes" });
  const docsUpstream = createFakeServer({ mode: "modern", name: "docs" });
  onTestFinished(() => notesUpstream.close());
  onTestFinished(() => docsUpstream.close());
  const notesUrl = notesSocket.origin + "/mcp";
  const docsUrl = docsSocket.origin + "/mcp";
  const idp = createFakeIdp({
    issuer: idpSocket.origin,
    clients: [
      {
        clientId: "bb-at-idp",
        clientSecret: IDP_SECRET,
        redirectUris: [callback],
      },
    ],
    clientAt: {
      [notesAuthSocket.origin]: "bb-at-notes",
      [docsAuthSocket.origin]: "bb-at-docs",
    },
  });
  const notesAuth = createFakeAuthServer({
    issuer: notesAuthSocket.origin,
    resource: notesUrl,
    idJag: { issuer: idp.issuer, publicKey: idp.publicKey },
    clients: [
      {
        clientId: "bb-at-notes",
        clientSecret: NOTES_SECRET,
        redirectUris: [callback],
      },
    ],
  });
  const docsAuth = createFakeAuthServer({
    issuer: docsAuthSocket.origin,
    resource: docsUrl,
    accessTokenTtlSeconds: 3600,
    refresh: "rotate",
    idJag: { issuer: idp.issuer, publicKey: idp.publicKey },
  });
  idpSocket.handle(idp.fetch);
  notesAuthSocket.handle(notesAuth.fetch);
  docsAuthSocket.handle(docsAuth.fetch);
  notesSocket.handle(
    protectServer({ url: notesUrl, fetch: notesUpstream.fetch }, notesAuth)
      .fetch,
  );
  docsSocket.handle(
    protectServer({ url: docsUrl, fetch: docsUpstream.fetch }, docsAuth).fetch,
  );
  const label = new URL(idp.issuer).host;

  await rig.rpc("connections.add", { name: "Docs", url: docsUrl });
  const docsStarted = z
    .object({ status: z.literal("open"), authorizationUrl: z.string() })
    .parse(
      await rig.rpc("connections.signIn", {
        connection: "docs",
        origin: rig.server.baseUrl,
      }),
    );
  expect(new URL(docsStarted.authorizationUrl).origin).toBe(docsAuth.issuer);
  expect(await (await fetch(docsStarted.authorizationUrl)).text()).toContain(
    "Signed in to Docs",
  );

  expect(
    Status.parse(
      await rig.rpc("organization.set", {
        issuer: idp.issuer,
        clientId: "bb-at-idp",
        clientSecret: IDP_SECRET,
        origin: rig.server.baseUrl,
      }),
    ),
  ).toMatchObject({ configured: true, signedIn: false });
  expect(await listed(rig, "docs")).toMatchObject({
    signIn: { organization: false },
    organization: { use: false, label },
  });

  await rig.rpc("connections.add", { name: "Notes", url: notesUrl });
  const notesStarted = z
    .object({
      status: z.literal("open"),
      authorizationUrl: z.string(),
      organization: z.literal(true),
    })
    .parse(
      await rig.rpc("connections.signIn", {
        connection: "notes",
        origin: rig.server.baseUrl,
        clientId: "bb-at-notes",
        clientSecret: NOTES_SECRET,
      }),
    );
  expect(new URL(notesStarted.authorizationUrl).origin).toBe(idp.issuer);
  expect(await (await fetch(notesStarted.authorizationUrl)).text()).toContain(
    `Signed in to your organization (${label})`,
  );
  expect(await listed(rig, "notes")).toMatchObject({
    organization: { use: true, label },
  });

  const agent = await rig.startNativeAgent();
  await expect
    .poll(
      async () =>
        Tools.parse(await agent.result("tools/list")).tools.map(
          (tool) => tool.name,
        ),
      { timeout: 20000 },
    )
    .toEqual(expect.arrayContaining(["notes__echo", "docs__echo"]));
  expect(
    JSON.stringify(
      await agent.result("tools/call", {
        name: "notes__echo",
        arguments: { text: "through the organization" },
      }),
    ),
  ).toContain("echo(modern): through the organization");
  expect(
    JSON.stringify(
      await agent.result("tools/call", {
        name: "docs__echo",
        arguments: { text: "through a browser" },
      }),
    ),
  ).toContain("echo(modern): through a browser");
  expect(idp.exchanges).toHaveLength(1);
  expect(notesAuth.idJagLogins).toHaveLength(1);
  expect(await listed(rig, "notes")).toMatchObject({
    signIn: { organization: true },
    organization: { use: true, label },
  });
  expect(docsAuth.idJagLogins).toEqual([]);

  idp.endSessions();
  notesAuth.expireAccessTokens();
  docsAuth.expireAccessTokens();
  const waiting = agent.request("tools/call", {
    name: "notes__echo",
    arguments: { text: "after the organization came back" },
  });
  const [card] = await waitFor(
    "the organization card in the agent's thread",
    async () => {
      const pending = await cards(rig, agent.threadId);
      return pending.length > 0 ? pending : null;
    },
    30000,
  );
  expect(card).toMatchObject({
    origin: { pluginId: "bb--mcp-gateway", rendererId: "sign-in" },
    payload: {
      title: `Sign in to your organization (${label})`,
      data: {
        name: "Notes",
        need: "organization",
        organization: { label, covers: 1 },
      },
    },
  });
  const ended = Status.parse(await rig.rpc("organization.status", {}));
  expect(ended).toMatchObject({ configured: true, signedIn: false });
  expect(ended.endedAt).not.toBeNull();

  const docsRefreshes = docsAuth.tokenRequests("refresh_token").length;
  expect(
    JSON.stringify(
      await agent.result("tools/call", {
        name: "docs__echo",
        arguments: { text: "still in the browser" },
      }),
    ),
  ).toContain("echo(modern): still in the browser");
  expect(docsAuth.tokenRequests("refresh_token").length).toBe(
    docsRefreshes + 1,
  );
  expect(docsAuth.idJagLogins).toEqual([]);
  expect(idp.exchanges).toHaveLength(1);

  const again = z
    .object({ authorizationUrl: z.string() })
    .parse(
      await rig.rpc("organization.signIn", { origin: rig.server.baseUrl }),
    );
  expect(await (await fetch(again.authorizationUrl)).text()).toContain(
    `Signed in to your organization (${label})`,
  );
  await answer(rig, agent.threadId, card!.id);
  expect(JSON.stringify(await waiting)).toContain(
    "echo(modern): after the organization came back",
  );
  expect(idp.exchanges).toHaveLength(2);
  expect(Status.parse(await rig.rpc("organization.status", {}))).toMatchObject({
    signedIn: true,
    endedAt: null,
  });
  expect(await cards(rig, agent.threadId)).toEqual([]);
  expect(await listed(rig, "docs")).toMatchObject({
    signIn: { organization: false },
    organization: { use: false },
  });
  expect(docsAuth.idJagLogins).toEqual([]);
}, 240000);
