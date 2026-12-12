import { testFactory } from "@get-bb/plugin-sdk/next";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import entry, { EXPERIMENT_KEY } from "../server.js";
const plugin = testFactory(entry);
import {
  createFakeAuthServer,
  protectServer,
} from "../testing/fake-auth-server.js";
import { createFakeIdp } from "../testing/fake-idp.js";
import { createFakeServer } from "../testing/fake-server.js";
import { listen } from "../testing/listen.js";

const BB = "http://127.0.0.1:4000";
const CALLBACK = `${BB}/api/v1/plugins/bb--mcp-gateway/http/oauth/callback`;
const THREAD = "thr_org";
const IDP_SECRET = "idp-client-secret-plugin-1111";
const AS_SECRET = "notes-client-secret-plugin-2222";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const statusSchema = z.object({
  configured: z.boolean(),
  label: z.string().nullable(),
  signedIn: z.boolean(),
  renews: z.boolean(),
  email: z.string().nullable(),
  endedAt: z.number().nullable(),
  redirectUri: z.string(),
  connections: z.number(),
});
const openSchema = z.object({
  status: z.literal("open"),
  authorizationUrl: z.string(),
  organization: z.literal(true),
});
const listSchema = z.object({
  connections: z.array(
    z.object({
      id: z.string(),
      signIn: z
        .object({ renews: z.boolean(), organization: z.boolean() })
        .nullable(),
      organization: z
        .object({ use: z.boolean(), label: z.string() })
        .nullable(),
    }),
  ),
});

async function world() {
  const [mcpSocket, authSocket, idpSocket] = await Promise.all([
    listen(),
    listen(),
    listen(),
  ]);
  const fake = createFakeServer({ mode: "modern", name: "notes" });
  const url = `${mcpSocket.origin}/mcp`;
  const idp = createFakeIdp({
    issuer: idpSocket.origin,
    clients: [
      {
        clientId: "bb-at-idp",
        clientSecret: IDP_SECRET,
        redirectUris: [CALLBACK],
      },
    ],
    clientAt: { [authSocket.origin]: "bb-at-notes" },
  });
  const auth = createFakeAuthServer({
    issuer: authSocket.origin,
    resource: url,
    idJag: { issuer: idp.issuer, publicKey: idp.publicKey },
    clients: [
      {
        clientId: "bb-at-notes",
        clientSecret: AS_SECRET,
        redirectUris: [CALLBACK],
      },
    ],
  });
  mcpSocket.handle(protectServer({ url, fetch: fake.fetch }, auth).fetch);
  authSocket.handle(auth.fetch);
  idpSocket.handle(idp.fetch);
  const host = createFakePluginHost({
    pluginId: "bb--mcp-gateway",
    loopbackBaseUrl: BB,
    experiments: [EXPERIMENT_KEY],
  });
  cleanups.push(async () => {
    await host.harness.lifecycle.dispose();
    await fake.close();
    await mcpSocket.close();
    await authSocket.close();
    await idpSocket.close();
  });
  host.harness.sdk.stub("projects.list", () => []);
  host.harness.sdk.stub("threads.get", () => ({
    id: THREAD,
    projectId: "proj_1",
    archivedAt: null,
  }));
  await plugin(host.bb);
  await host.harness.behavior.runCli(["add", url, "--name", "Notes"]);

  const shown: string[] = [];
  const rpc = async (method: string, input: unknown): Promise<unknown> => {
    const result = await host.harness.behavior.callRpc(method, input);
    shown.push(JSON.stringify(result));
    return result;
  };
  const cli = async (argv: string[], threadId?: string) => {
    const result = await host.harness.behavior.runCli(
      argv,
      threadId === undefined ? {} : { threadId },
    );
    shown.push(result.stdout ?? "", result.stderr ?? "");
    return result;
  };
  const browse = async (authorizationUrl: string) => {
    const approved = await fetch(authorizationUrl, { redirect: "manual" });
    const location = approved.headers.get("location") ?? "";
    if (!location.startsWith(`${CALLBACK}?`))
      throw new Error(`the browser was sent to "${location}"`);
    const finished = await host.harness.behavior.fetchHttp(
      "GET",
      `/oauth/callback?${new URL(location).search.slice(1)}`,
    );
    const body = await finished.text();
    shown.push(body);
    return body;
  };
  const cards = () =>
    host.harness.inspection.pendingInteractions.filter(
      (interaction) => interaction.rendererId === "sign-in",
    );
  const callFromThread = async (text: string, threadId = THREAD) => {
    const result = await host.harness.behavior.callAgentTool(
      "bb_mcp_call_tool",
      { name: "notes__echo", arguments: { text } },
      { threadId, projectId: "proj_1" },
    );
    shown.push(JSON.stringify(result));
    return result;
  };
  const everythingShown = (): string =>
    [
      ...shown,
      ...host.harness.inspection.logEntries.map((entry) => entry.message),
      JSON.stringify(host.harness.inspection.logEntries),
      JSON.stringify(host.harness.inspection.realtimeSignals),
      JSON.stringify(host.harness.inspection.pendingInteractions),
    ].join("\n");
  return {
    host,
    idp,
    auth,
    idpOrigin: idpSocket.origin,
    rpc,
    cli,
    browse,
    cards,
    callFromThread,
    everythingShown,
  };
}

describe("signing in through the organization, end to end", () => {
  it("sets it up in Settings, asks a thread once, and gets every token through it, showing no secret anywhere", async () => {
    const made = await world();
    const label = new URL(made.idpOrigin).host;
    const set = statusSchema.parse(
      await made.rpc("organization.set", {
        issuer: made.idpOrigin,
        clientId: "bb-at-idp",
        clientSecret: IDP_SECRET,
        origin: BB,
      }),
    );
    expect(set).toMatchObject({
      configured: true,
      label,
      signedIn: false,
      redirectUri: CALLBACK,
    });

    const started = openSchema.parse(
      await made.rpc("connections.signIn", {
        connection: "notes",
        origin: BB,
        clientId: "bb-at-notes",
        clientSecret: AS_SECRET,
      }),
    );
    expect(new URL(started.authorizationUrl).origin).toBe(made.idpOrigin);

    const call = made.callFromThread("one");
    await expect.poll(() => made.cards().length).toBe(1);
    const [card] = made.cards();
    expect(card).toMatchObject({
      threadId: THREAD,
      title: `Sign in to your organization (${label})`,
      payload: {
        need: "organization",
        organization: { label, covers: 1 },
      },
    });

    expect(await made.browse(started.authorizationUrl)).toContain(
      `Signed in to your organization (${label})`,
    );
    made.host.harness.behavior.submitInteraction(card?.id ?? "", {
      signedIn: true,
    });
    expect(await call).toEqual({
      content: [{ type: "text", text: "echo(modern): one" }],
    });
    expect(await made.callFromThread("two", "thr_other")).toEqual({
      content: [{ type: "text", text: "echo(modern): two" }],
    });
    expect(made.cards()).toEqual([]);
    expect(made.idp.exchanges).toHaveLength(1);
    expect(made.auth.idJagLogins).toEqual([
      { clientId: "bb-at-notes", subject: "user-42", scope: expect.any(Array) },
    ]);

    const listed = listSchema.parse(await made.rpc("connections.list", null));
    expect(listed.connections[0]).toMatchObject({
      signIn: { renews: true, organization: true },
      organization: { use: true, label },
    });
    const status = await made.cli(["org", "status"]);
    expect(status.stdout).toContain(
      `Signed in as ada@acme.example at ${label} · renews by itself`,
    );
    expect(status.stdout).toContain("Connections that sign in through it: 1");
    expect(
      made.host.harness.inspection.realtimeSignals.some((signal) =>
        JSON.stringify(signal).includes("@organization"),
      ),
    ).toBe(true);

    const secrets = [
      IDP_SECRET,
      AS_SECRET,
      ...made.idp.issuedSecrets(),
      ...made.auth.issuedSecrets(),
    ];
    const everything = made.everythingShown();
    for (const value of secrets) expect(everything).not.toContain(value);
  });

  it("asks for the organization again when its sign-in ends, and keeps a refusal to one server", async () => {
    const made = await world();
    await made.rpc("organization.set", {
      issuer: made.idpOrigin,
      clientId: "bb-at-idp",
      clientSecret: IDP_SECRET,
    });
    const started = openSchema.parse(
      await made.rpc("connections.signIn", {
        connection: "notes",
        origin: BB,
        clientId: "bb-at-notes",
        clientSecret: AS_SECRET,
      }),
    );
    await made.browse(started.authorizationUrl);
    expect(await made.callFromThread("a")).toEqual({
      content: [{ type: "text", text: "echo(modern): a" }],
    });

    made.idp.deny(() => "access_denied");
    made.auth.expireAccessTokens();
    const denied = await made.callFromThread("b");
    expect(JSON.stringify(denied)).toContain("did not allow bb to use Notes");
    expect(made.cards()).toEqual([]);

    made.idp.deny(null);
    made.idp.expireIdTokens();
    const asked = made.callFromThread("c");
    await expect.poll(() => made.cards().length).toBe(1);
    expect(made.cards()[0]?.payload).toMatchObject({ need: "organization" });
    const ended = statusSchema.parse(await made.rpc("organization.status", {}));
    expect(ended.signedIn).toBe(false);
    expect(ended.endedAt).not.toBeNull();
    const again = z
      .object({ authorizationUrl: z.string() })
      .parse(await made.rpc("organization.signIn", { origin: BB }));
    await made.browse(again.authorizationUrl);
    made.host.harness.behavior.submitInteraction(made.cards()[0]?.id ?? "", {
      signedIn: true,
    });
    expect(await asked).toEqual({
      content: [{ type: "text", text: "echo(modern): c" }],
    });
  });

  it("lets only the person set it up, sign in or forget it", async () => {
    const made = await world();
    for (const argv of [
      ["org", "set", "--issuer", made.idpOrigin, "--client-id", "x"],
      ["org", "sign-in"],
      ["org", "status"],
      ["org", "sign-out"],
      ["org", "forget"],
    ]) {
      const result = await made.cli(argv, THREAD);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("set up by the person, not in a thread");
    }
    const set = await made.cli([
      "org",
      "set",
      "--issuer",
      made.idpOrigin,
      "--client-id",
      "bb-at-idp",
      "--client-secret",
      IDP_SECRET,
    ]);
    expect(set.exitCode).toBe(0);
    expect(set.stdout).toContain("Not signed in.");
    const signIn = await made.cli(["org", "sign-in"]);
    expect(signIn.stdout).toContain(made.idpOrigin);
    const forgot = await made.cli(["org", "forget"]);
    expect(forgot.stdout).toBe("bb forgot the organization sign-in.");
    expect((await made.cli(["org", "status"])).stdout).toContain(
      "No organization sign-in is set up.",
    );
    expect(made.everythingShown()).not.toContain(IDP_SECRET.slice(4));
  });

  it("lets the person choose a browser or the organization from the CLI, never an agent", async () => {
    const made = await world();
    await made.rpc("organization.set", {
      issuer: made.idpOrigin,
      clientId: "bb-at-idp",
      clientSecret: IDP_SECRET,
      origin: BB,
    });
    const org = z
      .object({ authorizationUrl: z.string() })
      .parse(await made.rpc("organization.signIn", { origin: BB }));
    await made.browse(org.authorizationUrl);
    const client = [
      "--origin",
      BB,
      "--client-id",
      "bb-at-notes",
      "--client-secret",
      AS_SECRET,
    ];

    const both = await made.cli([
      "sign-in",
      "notes",
      "--browser",
      "--organization",
      ...client,
    ]);
    expect(both.exitCode).not.toBe(0);
    expect(both.stderr).toContain("choose --browser or --organization");
    const fromThread = await made.cli(
      ["sign-in", "notes", "--organization", ...client],
      THREAD,
    );
    expect(fromThread.exitCode).not.toBe(0);
    expect(fromThread.stderr).toContain(
      "chosen by the person, not in a thread",
    );
    expect(made.idp.exchanges).toHaveLength(0);

    const browser = await made.cli([
      "sign-in",
      "notes",
      "--browser",
      ...client,
    ]);
    expect(browser.exitCode).toBe(0);
    const address = browser.stdout
      .split("\n")
      .find((line) => line.startsWith("http"));
    expect(new URL(address ?? "http://none").origin).toBe(made.auth.issuer);
    expect(made.idp.exchanges).toHaveLength(0);

    const through = await made.cli([
      "sign-in",
      "notes",
      "--organization",
      ...client,
    ]);
    expect(through.exitCode).toBe(0);
    expect(through.stdout).toContain("Signed in through your organization.");
    expect(made.idp.exchanges).toHaveLength(1);
    expect(made.everythingShown()).not.toContain(AS_SECRET);
  });
});
