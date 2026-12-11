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

const Option = z.object({ url: z.string(), label: z.string() });
const Started = z.discriminatedUnion("status", [
  z.object({ status: z.literal("open"), authorizationUrl: z.string() }).loose(),
  z
    .object({
      status: z.literal("choose_server"),
      message: z.string(),
      options: z.array(Option),
      current: z.string().nullable(),
      previous: Option.nullable(),
    })
    .loose(),
  z.object({ status: z.literal("needs_client") }).loose(),
]);
const Listed = z.object({
  connections: z.array(
    z
      .object({
        slug: z.string(),
        needsSignIn: z.boolean(),
        authorizationServer: z
          .object({ label: z.string(), listed: z.number() })
          .loose()
          .nullable(),
      })
      .loose(),
  ),
});
const Cli = z
  .object({
    exitCode: z.number(),
    stdout: z.string().optional(),
  })
  .loose();

async function twoServers(
  rig: Rig,
  onTestFinished: Parameters<typeof startGatewayRig>[0],
) {
  const sockets = await Promise.all([listen(), listen(), listen()]);
  for (const socket of sockets) onTestFinished(() => socket.close());
  const [aSocket, bSocket, mcpSocket] = sockets;
  const upstream = createFakeServer({ mode: "modern", name: "notes" });
  onTestFinished(() => upstream.close());
  const url = mcpSocket.origin + "/mcp";
  const a = createFakeAuthServer({ issuer: aSocket.origin, resource: url });
  const b = createFakeAuthServer({ issuer: bSocket.origin, resource: url });
  aSocket.handle(a.fetch);
  bSocket.handle(b.fetch);
  const guarded = protectServer({ url, fetch: upstream.fetch }, a, {
    resourceName: "Notes Cloud",
  });
  guarded.trust(b);
  guarded.pointAt([a.issuer, b.issuer]);
  mcpSocket.handle(guarded.fetch);
  expect(
    await rig.rpc("connections.add", { name: "Notes", url }),
  ).toMatchObject({ probe: { ok: false, reason: "needs_sign_in" } });
  return { a, b, guarded, url };
}

async function start(rig: Rig, extra: Record<string, unknown> = {}) {
  return Started.parse(
    await rig.rpc("connections.signIn", {
      connection: "notes",
      origin: rig.server.baseUrl,
      ...extra,
    }),
  );
}

async function notes(rig: Rig) {
  const listed = Listed.parse(await rig.rpc("connections.list", null));
  const found = listed.connections.find((each) => each.slug === "notes");
  if (found === undefined) throw new Error("notes is not listed");
  return found;
}

async function cliInThread(rig: Rig, threadId: string, argv: string[]) {
  const response = await fetch(
    new URL("/api/v1/plugins/bb--mcp-gateway/cli", rig.server.baseUrl),
    {
      method: "POST",
      headers: {
        authorization: rig.server.localAuthorization,
        "content-type": "application/json",
      },
      body: JSON.stringify({ argv, threadId }),
    },
  );
  return { status: response.status, text: await response.text() };
}

it("the person chooses among two authorization servers; a reorder asks nothing, a dropped server asks again, and agents cannot choose", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const { a, b, guarded } = await twoServers(rig, onTestFinished);

  const asked = await start(rig);
  if (asked.status !== "choose_server") throw new Error(asked.status);
  expect(asked.message).toBe(
    "Notes Cloud lists 2 authorization servers. Choose where to sign in.",
  );
  expect(asked.options.map((option) => option.url)).toEqual([
    a.issuer,
    b.issuer,
  ]);
  expect(asked.current).toBeNull();
  expect(a.requests).toEqual([]);
  expect(b.requests).toEqual([]);

  const cliAsked = Cli.parse(await rig.cli(["sign-in", "notes"]));
  expect(cliAsked.exitCode).toBe(1);
  expect(cliAsked.stdout).toContain("--authorization-server");
  expect(cliAsked.stdout).toContain(b.issuer);

  const harness = await rig.runHarnessScript(
    `return await tools.bb_mcp_sign_in({ connection: "notes", authorizationServer: "${b.issuer}" });`,
  );
  expect(harness.answer).toMatch(/authorizationServer|Unrecognized key/u);
  const inThread = await cliInThread(rig, harness.threadId, [
    "sign-in",
    "notes",
    "--authorization-server",
    b.issuer,
  ]);
  expect(inThread.text).toContain('"exitCode":1');
  expect(inThread.text).toContain(
    "the authorization server is chosen by the person, not in a thread",
  );
  expect(a.requests).toEqual([]);
  expect(b.requests).toEqual([]);

  const opened = await start(rig, { authorizationServer: b.issuer });
  if (opened.status !== "open") throw new Error(opened.status);
  expect(new URL(opened.authorizationUrl).origin).toBe(b.issuer);
  expect(await (await fetch(opened.authorizationUrl)).text()).toContain(
    "Signed in to Notes",
  );
  expect(b.tokenRequests("authorization_code")).toHaveLength(1);
  expect(a.requests).toEqual([]);
  const signedIn = await notes(rig);
  expect(signedIn.needsSignIn).toBe(false);
  expect(signedIn.authorizationServer).toMatchObject({
    label: b.issuer,
    listed: 2,
  });
  expect(JSON.stringify(await rig.cli(["list"]))).toContain(
    "signed in at " + b.issuer,
  );

  const agent = await rig.startNativeAgent();
  expect(
    JSON.stringify(
      await agent.result("tools/call", {
        name: "notes__echo",
        arguments: { text: "at b" },
      }),
    ),
  ).toContain("at b");
  expect(
    guarded.authorizations.filter((value) => value !== null).length,
  ).toBeGreaterThan(0);

  guarded.pointAt([b.issuer, a.issuer]);
  const reordered = await start(rig);
  expect(reordered.status).toBe("open");
  if (reordered.status === "open")
    expect(new URL(reordered.authorizationUrl).origin).toBe(b.issuer);

  const again = await start(rig, { chooseAgain: true });
  if (again.status !== "choose_server") throw new Error(again.status);
  expect(again.current).toBe(b.issuer);
  expect(again.options.map((option) => option.url)).toEqual([
    b.issuer,
    a.issuer,
  ]);

  guarded.pointAt([a.issuer]);
  const moved = await start(rig);
  if (moved.status !== "choose_server") throw new Error(moved.status);
  expect(moved.message).toBe(
    "Notes now signs in at " + a.issuer + " instead of " + b.issuer + ".",
  );
  expect(moved.options.map((option) => option.url)).toEqual([a.issuer]);
  expect(moved.previous?.url).toBe(b.issuer);
  expect(a.requests).toEqual([]);
}, 180000);
