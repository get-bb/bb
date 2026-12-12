import { testFactory } from "@get-bb/plugin-sdk/next";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk/testing";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { approvalPayloadSchema, secretPayloadSchema } from "../cards.js";
import entry, { EXPERIMENT_KEY } from "../server.js";
const plugin = testFactory(entry);
import {
  createFakeAuthServer,
  protectServer,
} from "../testing/fake-auth-server.js";
import type {
  FakeAuthServer,
  FakeAuthServerOptions,
} from "../testing/fake-auth-server.js";
import { createFakeServer } from "../testing/fake-server.js";
import { listen } from "../testing/listen.js";

const BB = "http://127.0.0.1:4000";
const BASE = "/api/v1/plugins/bb--mcp-gateway/http";
const CALLBACK = `${BB}${BASE}/oauth/callback`;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const startSchema = z.object({
  status: z.literal("open"),
  authorizationUrl: z.string(),
  expiresAt: z.number(),
});
const ON_MACHINE = makePluginAgentConfigurationContext({
  thread: { id: "thr_used" },
  project: { id: "proj_a" },
});
const IN_BB_HARNESS = makePluginAgentConfigurationContext({
  thread: { id: "thr_used" },
  project: { id: "proj_a" },
  environment: null,
  host: null,
});
const SIGN_IN_SENTENCE =
  "A connection that needs a sign-in shows no tools until the person signs in; bb_mcp_sign_in asks them.";

const listSchema = z.object({
  connections: z.array(
    z.object({
      id: z.string(),
      slug: z.string(),
      signIn: z.object({ issuer: z.string(), renews: z.boolean() }).nullable(),
    }),
  ),
});

async function world(
  options: Partial<FakeAuthServerOptions> = {},
  hostOptions: { appUrl?: string } = {},
  servers: { second?: boolean; resourceName?: string } = {},
) {
  const [mcpSocket, authSocket, otherSocket] = await Promise.all([
    listen(),
    listen(),
    listen(),
  ]);
  const fake = createFakeServer({ mode: "modern", name: "notes" });
  const url = `${mcpSocket.origin}/mcp`;
  const auth: FakeAuthServer = createFakeAuthServer({
    issuer: authSocket.origin,
    resource: url,
    ...options,
  });
  const server = protectServer(
    { url, fetch: fake.fetch },
    auth,
    servers.resourceName === undefined
      ? {}
      : { resourceName: servers.resourceName },
  );
  const other: FakeAuthServer = createFakeAuthServer({
    issuer: otherSocket.origin,
    resource: url,
  });
  if (servers.second === true) {
    server.trust(other);
    server.pointAt([auth.issuer, other.issuer]);
  }
  mcpSocket.handle(server.fetch);
  authSocket.handle(auth.fetch);
  otherSocket.handle(other.fetch);
  const host = createFakePluginHost({
    pluginId: "bb--mcp-gateway",
    loopbackBaseUrl: BB,
    experiments: [EXPERIMENT_KEY],
    agentSkillIds: ["mcp-gateway"],
    ...hostOptions,
  });
  cleanups.push(async () => {
    await host.harness.lifecycle.dispose();
    await fake.close();
    await mcpSocket.close();
    await authSocket.close();
    await otherSocket.close();
  });
  host.harness.sdk.stub("projects.list", () => []);
  await plugin(host.bb);

  const shown: string[] = [];
  const cli = async (...argv: string[]) => {
    const result = await host.harness.behavior.runCli(argv);
    shown.push(result.stdout ?? "", result.stderr ?? "");
    return result;
  };
  const rpc = async (method: string, input: unknown): Promise<unknown> => {
    const result = await host.harness.behavior.callRpc(method, input);
    shown.push(JSON.stringify(result));
    return result;
  };
  const callback = async (query: string) => {
    const response = await host.harness.behavior.fetchHttp(
      "GET",
      `/oauth/callback?${query}`,
    );
    const body = await response.text();
    shown.push(body);
    return { response, body };
  };
  const approve = async (authorizationUrl: string): Promise<string> => {
    const response = await fetch(authorizationUrl, { redirect: "manual" });
    const location = response.headers.get("location") ?? "";
    if (!location.startsWith(`${CALLBACK}?`))
      throw new Error(`the browser was sent to "${location}"`);
    return location;
  };
  const everythingShown = (): string =>
    [
      ...shown,
      ...host.harness.inspection.logEntries.map((entry) => entry.message),
      JSON.stringify(host.harness.inspection.realtimeSignals),
    ].join("\n");
  return {
    host,
    auth,
    other,
    url,
    cli,
    rpc,
    callback,
    approve,
    shown,
    everythingShown,
  };
}

describe("signing in through the plugin", () => {
  it("signs in from the CLI, calls a tool, and signs out, showing no token anywhere", async () => {
    const made = await world();
    const added = await made.cli("add", made.url, "--name", "Notes");
    expect(added.stdout).toContain("needs you to sign in");
    expect((await made.cli("test", "notes")).exitCode).toBe(1);
    expect((await made.cli("call", "notes__echo")).stdout).toBe(
      "Notes needs you to sign in: Settings → MCP connections",
    );

    const started = await made.cli("sign-in", "notes");
    expect(started.exitCode).toBe(0);
    const address = (started.stdout ?? "")
      .split("\n")
      .find((line) => line.startsWith("http"));
    if (address === undefined) throw new Error("no address was printed");
    expect(new URL(address).searchParams.get("redirect_uri")).toBe(CALLBACK);

    const location = await made.approve(address);
    const { response, body } = await made.callback(
      new URL(location).search.slice(1),
    );
    expect(response.status).toBe(200);
    expect(body).toContain("Signed in to Notes");
    expect(response.headers.get("content-security-policy")).toContain(
      "default-src 'none'",
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(body).not.toContain("<script");
    expect(made.host.harness.inspection.realtimeSignals).toContainEqual({
      channel: "sign-in",
      payload: {
        connectionId: expect.any(String),
        outcome: "signed_in",
        message: null,
      },
    });

    expect((await made.cli("test", "notes")).exitCode).toBe(0);
    expect(
      (await made.cli("call", "notes__echo", "--args", '{"text":"hi"}')).stdout,
    ).toBe("echo(modern): hi");
    expect((await made.cli("list")).stdout).toContain("signed in");
    const listed = listSchema.parse(await made.rpc("connections.list", null));
    expect(listed.connections[0]?.signIn).toEqual({
      issuer: made.auth.issuer,
      renews: true,
    });
    await made.cli("list", "--json");

    const out = await made.cli("sign-out", "notes");
    expect(out.stdout).toContain("withdrew the token");
    expect((await made.cli("test", "notes")).exitCode).toBe(1);
    expect((await made.cli("sign-out", "notes")).stdout).toContain(
      "was not signed in",
    );
    expect((await made.cli("sign-out", "nope")).exitCode).not.toBe(0);

    const everything = made.everythingShown();
    const secrets = made.auth.issuedSecrets();
    expect(secrets.length).toBeGreaterThanOrEqual(3);
    for (const secret of secrets) expect(everything).not.toContain(secret);
    expect(everything).not.toMatch(/Bearer [\w-]{8,}/u);
  });

  it("signs in over RPC from the address the person is using, and refuses any other", async () => {
    const made = await world();
    await made.cli("add", made.url, "--name", "Notes");
    await expect(
      made.rpc("connections.signIn", {
        connection: "notes",
        origin: "https://evil.example",
      }),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      made.rpc("connections.signIn", { connection: "nope" }),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      made.rpc("connections.signIn", { connection: "notes", token: "x" }),
    ).rejects.toThrow();
    expect(made.auth.requests.some((r) => r.path === "/register")).toBe(false);

    const started = startSchema.parse(
      await made.rpc("connections.signIn", {
        connection: "notes",
        origin: "http://localhost:5173",
      }),
    );
    expect(
      new URL(started.authorizationUrl).searchParams.get("redirect_uri"),
    ).toBe(`http://localhost:5173${BASE}/oauth/callback`);
  });

  it("finishes from a pasted address when the browser could not reach bb", async () => {
    const made = await world();
    await made.cli("add", made.url, "--name", "Notes");
    const started = startSchema.parse(
      await made.rpc("connections.signIn", { connection: "notes" }),
    );
    const location = await made.approve(started.authorizationUrl);
    expect((await made.cli("finish-sign-in", "nonsense")).exitCode).not.toBe(0);
    const finished = await made.cli("finish-sign-in", location);
    expect(finished.stdout).toBe("Signed in to Notes.");
    const again = await made.cli("finish-sign-in", location);
    expect(again.exitCode).not.toBe(0);
    await expect(
      made.rpc("connections.finishSignIn", { callbackUrl: location }),
    ).rejects.toMatchObject({ code: "invalid" });
    expect((await made.cli("test", "notes")).exitCode).toBe(0);
  });

  it("answers a forged or foreign callback with a plain page and tells the app why", async () => {
    const made = await world({ issOnRedirect: "http://evil.example" });
    await made.cli("add", made.url, "--name", "Notes");

    const forged = await made.callback(
      `state=${"f".repeat(43)}&code=x&error=%3Cscript%3Ealert(1)%3C%2Fscript%3E`,
    );
    expect(forged.response.status).toBe(400);
    expect(forged.body).toContain("The sign-in did not finish");
    expect(forged.body).not.toContain("<script");
    expect(
      made.host.harness.inspection.realtimeSignals.filter(
        (signal) => signal.channel === "sign-in",
      ),
    ).toEqual([]);

    const started = startSchema.parse(
      await made.rpc("connections.signIn", { connection: "notes" }),
    );
    const location = await made.approve(started.authorizationUrl);
    const mixedUp = await made.callback(new URL(location).search.slice(1));
    expect(mixedUp.response.status).toBe(400);
    expect(mixedUp.body).toContain("did not come from Notes");
    expect(made.auth.tokenRequests("authorization_code")).toEqual([]);
    expect(made.host.harness.inspection.realtimeSignals).toContainEqual({
      channel: "sign-in",
      payload: {
        connectionId: expect.any(String),
        outcome: "failed",
        message: expect.stringContaining("did not come from Notes"),
      },
    });
    expect((await made.cli("test", "notes")).exitCode).toBe(1);
  });

  it("asks for an OAuth app where it cannot register, and never shows its secret", async () => {
    const made = await world({
      advertise: { registration: false },
      clients: [
        {
          clientId: "my-app",
          clientSecret: "my-app-secret",
          redirectUris: [CALLBACK],
        },
      ],
    });
    await made.cli("add", made.url, "--name", "Notes");
    const asked = await made.cli("sign-in", "notes");
    expect(asked.exitCode).toBe(1);
    expect(asked.stdout).toContain(CALLBACK);
    expect(asked.stdout).toContain("--client-id");

    expect(
      (await made.cli("sign-in", "notes", "--client-secret", "my-app-secret"))
        .exitCode,
    ).not.toBe(0);
    const started = await made.cli(
      "sign-in",
      "notes",
      "--client-id",
      "my-app",
      "--client-secret",
      "my-app-secret",
      "--json",
    );
    const { authorizationUrl } = startSchema.parse(
      JSON.parse(started.stdout ?? ""),
    );
    const location = await made.approve(authorizationUrl);
    await made.callback(new URL(location).search.slice(1));
    expect((await made.cli("test", "notes")).exitCode).toBe(0);
    expect(made.everythingShown().split("my-app-secret")).toHaveLength(1);
  });

  it("forgets the sign-in when the connection is removed or moved", async () => {
    const made = await world();
    await made.cli("add", made.url, "--name", "Notes");
    const started = startSchema.parse(
      await made.rpc("connections.signIn", { connection: "notes" }),
    );
    await made.callback(
      new URL(await made.approve(started.authorizationUrl)).search.slice(1),
    );
    expect((await made.cli("list")).stdout).toContain("signed in");
    await made.cli("update", "notes", "--url", `${made.url}?moved=1`);
    expect((await made.cli("list")).stdout).not.toContain("signed in");
  });

  it("signs in on a local LAN server without bb connect using loopback and finishSignIn", async () => {
    const made = await world({}, { appUrl: "http://10.0.0.11:38886" });
    await made.cli("add", made.url, "--name", "Notes");
    await expect(
      made.rpc("connections.signIn", {
        connection: "notes",
        origin: "http://10.0.0.11:38886",
      }),
    ).rejects.toMatchObject({ code: "invalid" });

    const started = startSchema.parse(
      await made.rpc("connections.signIn", { connection: "notes" }),
    );
    expect(
      new URL(started.authorizationUrl).searchParams.get("redirect_uri"),
    ).toBe(CALLBACK);

    const location = await made.approve(started.authorizationUrl);
    await made.rpc("connections.finishSignIn", { callbackUrl: location });
    expect((await made.cli("test", "notes")).exitCode).toBe(0);
    expect(
      (await made.cli("call", "notes__echo", "--args", '{"text":"lan"}'))
        .stdout,
    ).toBe("echo(modern): lan");
  });

  it("serves bb's client document only at an address bb answers at", async () => {
    const made = await world({}, { appUrl: "https://bb.example" });
    const known = await made.host.harness.behavior.fetchHttp(
      "GET",
      "/oauth/client.json",
      { headers: { host: "bb.example" } },
    );
    expect(known.status).toBe(200);
    expect(await known.json()).toMatchObject({
      client_id: `https://bb.example${BASE}/oauth/client.json`,
      redirect_uris: [`https://bb.example${BASE}/oauth/callback`],
      token_endpoint_auth_method: "none",
      token_endpoint_auth_methods_supported: ["none"],
    });
    expect(known.headers.get("content-type")).toContain("application/json");
    const unknown = await made.host.harness.behavior.fetchHttp(
      "GET",
      "/oauth/client.json",
      { headers: { host: "evil.example" } },
    );
    expect(unknown.status).toBe(404);
  });
});

describe("a sign-in that ends in the background", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("tells the threads that used it, once, and shows it in Settings", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const made = await world({ accessTokenTtlSeconds: 100 });
    await made.cli("add", made.url, "--name", "Notes");
    const instructions = async (): Promise<string | null> =>
      (await made.host.harness.behavior.resolveAgentConfiguration(ON_MACHINE))
        .instructions;
    const asked = await instructions();
    expect(asked).toContain(
      "bb is connected to these MCP servers: notes (Notes).",
    );
    expect(asked).toContain(SIGN_IN_SENTENCE);
    const started = startSchema.parse(
      await made.rpc("connections.signIn", { connection: "notes" }),
    );
    await made.callback(
      new URL(await made.approve(started.authorizationUrl)).search.slice(1),
    );
    const archived = new Set<string>();
    made.host.harness.sdk.stub("threads.get", (input: unknown) => {
      const { threadId } = z.object({ threadId: z.string() }).parse(input);
      return {
        id: threadId,
        projectId: "proj_a",
        archivedAt: archived.has(threadId) ? 1 : null,
      };
    });
    for (const threadId of ["thr_used", "thr_off", "thr_archived"]) {
      const used = await made.host.harness.behavior.callAgentTool(
        "bb_mcp_call_tool",
        { name: "notes__echo", arguments: { text: "hi" } },
        { threadId, projectId: "proj_a" },
      );
      expect(JSON.stringify(used)).toContain("echo(modern): hi");
    }
    await made.rpc("access.setThread", {
      threadId: "thr_off",
      connection: "notes",
      override: "off",
    });
    archived.add("thr_archived");
    expect(await instructions()).toBe(asked);

    made.auth.expireRefreshTokens();
    await vi.advanceTimersByTimeAsync(60_000);
    const cards = async () => {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const found = made.host.harness.inspection.pendingInteractions.filter(
          (request) => request.rendererId === "sign-in",
        );
        if (found.length > 0) return found;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return [];
    };
    const shown = await cards();
    expect(shown.map((card) => card.threadId)).toEqual(["thr_used"]);
    expect(JSON.stringify(shown[0]?.payload)).toContain(
      "The sign-in to Notes ended and bb could not renew it.",
    );
    expect(made.host.harness.inspection.realtimeSignals).toContainEqual({
      channel: "sign-in",
      payload: {
        connectionId: expect.any(String),
        outcome: "ended",
        message: null,
      },
    });
    const listed = z
      .object({
        connections: z.array(
          z.object({
            needsSignIn: z.boolean(),
            signInEndedAt: z.number().nullable(),
          }),
        ),
      })
      .parse(await made.rpc("connections.list", null));
    expect(listed.connections).toEqual([
      { needsSignIn: true, signInEndedAt: expect.any(Number) },
    ]);
    expect(await instructions()).toBe(asked);

    await vi.advanceTimersByTimeAsync(60_000);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      made.host.harness.inspection.pendingInteractions.filter(
        (request) => request.rendererId === "sign-in",
      ),
    ).toHaveLength(1);
  });
});

describe("the thread instructions while a connection's sign-in changes", () => {
  it("stay byte-identical from needs sign-in to signed in to credentials refused, on a machine and in bb harness", async () => {
    const SECRET = "cc-secret-Hn42kLp0sQ7wX9eR";
    const made = await world({
      machines: [{ clientId: "bb-machine", clientSecret: SECRET }],
    });
    await made.cli("add", made.url, "--name", "Notes");
    const behavior = made.host.harness.behavior;
    const seen = async () => ({
      machine: (await behavior.resolveAgentConfiguration(ON_MACHINE))
        .instructions,
      harness: (await behavior.resolveAgentConfiguration(IN_BB_HARNESS))
        .instructions,
      namespaces: (await behavior.experimental_resolveToolSource(IN_BB_HARNESS))
        .namespaces,
    });
    const state = async () =>
      z
        .object({
          connections: z.array(
            z.object({
              needsSignIn: z.boolean(),
              machine: z
                .object({ refusedAt: z.number().nullable() })
                .nullable(),
            }),
          ),
        })
        .parse(await made.rpc("connections.list", null)).connections[0];
    const listed = async () =>
      JSON.stringify(
        await behavior.callAgentTool(
          "bb_mcp_list_connections",
          {},
          { threadId: "thr_used", projectId: "proj_a" },
        ),
      );

    expect(await state()).toEqual({ needsSignIn: true, machine: null });
    expect(await listed()).toContain("needs sign-in");
    const first = await seen();
    expect(first.machine).toContain(
      "bb is connected to these MCP servers: notes (Notes).",
    );
    expect(first.machine).toContain(SIGN_IN_SENTENCE);
    expect(first.harness).toBeNull();
    expect(first.namespaces).toEqual([
      { name: "notes", description: "Tools of the MCP connection Notes." },
    ]);

    await made.rpc("connections.setClientCredentials", {
      connection: "notes",
      clientId: "bb-machine",
      secret: SECRET,
    });
    expect(
      (await made.cli("call", "notes__echo", "--args", '{"text":"hi"}')).stdout,
    ).toBe("echo(modern): hi");
    expect(await state()).toEqual({
      needsSignIn: false,
      machine: { refusedAt: null },
    });
    expect(await listed()).not.toContain("signIn");
    expect(await seen()).toEqual(first);

    made.auth.refuseMachines();
    made.auth.expireAccessTokens();
    expect((await made.cli("call", "notes__echo")).stdout).toBe(
      "Notes refused bb's client credentials: update them in Settings → MCP connections",
    );
    expect((await state())?.machine?.refusedAt).toEqual(expect.any(Number));
    expect(await listed()).toContain("credentials refused");
    expect(await seen()).toEqual(first);
  });
});

describe("signing in as a machine", () => {
  it("signs in with client credentials from Settings, the CLI and a thread card, and leaves no secret, key, assertion or token anywhere", async () => {
    const SECRET = "cc-secret-Zq81vNwq0rT5yL3m";
    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = pair.privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString();
    const made = await world({
      machines: [
        { clientId: "bb-machine", clientSecret: SECRET },
        { clientId: "bb-key", publicKey: pair.publicKey },
      ],
    });
    made.host.harness.sdk.stub("threads.get", (input: unknown) => {
      const { threadId } = z.object({ threadId: z.string() }).parse(input);
      return { id: threadId, projectId: "proj_a", archivedAt: null };
    });
    await made.cli("add", made.url, "--name", "Notes");

    const fromThread = await made.host.harness.behavior.runCli(
      [
        "client-credentials",
        "notes",
        "--client-id",
        "bb-machine",
        "--client-secret",
        SECRET,
      ],
      { threadId: "thr_a", projectId: "proj_a" },
    );
    expect(fromThread.exitCode).not.toBe(0);
    expect(fromThread.stderr).toContain(
      "client credentials are entered by the person, not in a thread",
    );
    expect(made.auth.machineLogins).toEqual([]);

    made.auth.moveTokenEndpoint("http://127.0.0.1:9/token");
    const unreachable = await made.cli(
      "client-credentials",
      "notes",
      "--client-id",
      "bb-machine",
      "--client-secret",
      SECRET,
    );
    expect(unreachable.exitCode).not.toBe(0);
    expect(unreachable.stdout).toMatch(
      /^Stored, but bb couldn't reach the sign-in server http:\/\/127\.0\.0\.1:9 to get a token: connect ECONNREFUSED 127\.0\.0\.1:9\. bb will try again on the next call\.$/u,
    );
    expect(unreachable.stdout).not.toContain("did not accept");
    const listed = (await made.cli("list")).stdout;
    expect(listed).toContain(
      "machine sign-in set up, no token yet (client bb-machine)",
    );
    expect(listed).not.toContain("signed in as a machine");
    made.auth.moveTokenEndpoint(null);

    expect(
      await made.rpc("connections.setClientCredentials", {
        connection: "notes",
        clientId: "bb-machine",
        secret: SECRET,
      }),
    ).toEqual({
      connection: expect.any(String),
      ok: true,
      state: "signed_in",
      error: null,
    });
    expect((await made.cli("list")).stdout).toContain(
      "signed in as a machine (client bb-machine)",
    );
    expect(
      (await made.cli("call", "notes__echo", "--args", '{"text":"hi"}')).stdout,
    ).toBe("echo(modern): hi");
    const machineOf = async () =>
      z
        .object({
          connections: z.array(
            z.object({
              needsSignIn: z.boolean(),
              machine: z
                .object({
                  clientId: z.string(),
                  kind: z.string(),
                  refusedAt: z.number().nullable(),
                })
                .nullable(),
            }),
          ),
        })
        .parse(await made.rpc("connections.list", null)).connections[0];
    expect(await machineOf()).toEqual({
      needsSignIn: false,
      machine: { clientId: "bb-machine", kind: "secret", refusedAt: null },
    });

    const byKey = await made.cli(
      "client-credentials",
      "notes",
      "--client-id",
      "bb-key",
      "--private-key",
      pem,
      "--json",
    );
    expect(byKey.exitCode).toBe(0);
    expect(made.auth.machineLogins.map((login) => login.method)).toEqual([
      "client_secret_basic",
      "private_key_jwt",
    ]);
    const before = made.auth.tokenRequests("client_credentials").length;

    made.auth.refuseMachines();
    made.auth.expireAccessTokens();
    expect((await made.cli("call", "notes__echo")).stdout).toBe(
      "Notes refused bb's client credentials: update them in Settings → MCP connections",
    );
    expect(made.auth.tokenRequests("client_credentials")).toHaveLength(
      before + 1,
    );
    expect((await made.cli("call", "notes__echo")).exitCode).not.toBe(0);
    expect(made.auth.tokenRequests("client_credentials")).toHaveLength(
      before + 1,
    );
    expect((await machineOf())?.machine?.refusedAt).toEqual(expect.any(Number));
    expect((await machineOf())?.needsSignIn).toBe(false);
    expect((await made.cli("list")).stdout).toContain(
      "credentials refused (client bb-key)",
    );
    const instructions =
      (await made.host.harness.behavior.resolveAgentConfiguration(ON_MACHINE))
        .instructions ?? "";
    expect(instructions).toContain("notes (Notes).");
    expect(instructions).not.toContain("refused");
    expect(
      made.host.harness.inspection.pendingInteractions.filter(
        (request) => request.rendererId === "sign-in",
      ),
    ).toEqual([]);

    made.auth.acceptMachines();
    const asked = made.host.harness.behavior.callAgentTool(
      "bb_mcp_update_connection",
      { connection: "notes", clientCredentials: "secret" },
      { threadId: "thr_a", projectId: "proj_a" },
    );
    const card = async (rendererId: string) => {
      for (let attempt = 0; attempt < 300; attempt += 1) {
        const found = made.host.harness.inspection.pendingInteractions.find(
          (request) => request.rendererId === rendererId,
        );
        if (found !== undefined) return found;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`no ${rendererId} card`);
    };
    const approval = approvalPayloadSchema.parse(
      (await card("approval")).payload,
    );
    expect(approval.rows).toContainEqual(
      expect.objectContaining({
        label: "Sign-in",
        value: "A client ID and secret (machine sign-in), which you enter next",
      }),
    );
    made.host.harness.behavior.submitInteraction((await card("approval")).id, {
      decision: "approve",
      proposalId: approval.proposalId,
      digest: approval.digest,
    });
    const secretCard = await card("secret");
    const secretPayload = secretPayloadSchema.parse(secretCard.payload);
    expect(secretPayload.title).toBe("Client credentials for Notes");
    expect(
      secretPayload.fields.map((field) => [field.name, field.display]),
    ).toEqual([
      ["Client ID", "plain"],
      ["Client secret", "masked"],
    ]);
    const answer = {
      proposalId: secretPayload.proposalId,
      digest: secretPayload.digest,
      values: { "Client ID": "bb-machine", "Client secret": SECRET },
    };
    const described = await secretCard.describeSubmission?.(answer);
    made.shown.push(JSON.stringify(described));
    made.host.harness.behavior.submitInteraction(secretCard.id, answer);
    const result = JSON.stringify(await asked);
    made.shown.push(result);
    expect(result).toContain("bb signed in to Notes as a machine.");
    expect((await machineOf())?.machine?.refusedAt).toBeNull();
    expect(
      (await made.cli("call", "notes__echo", "--args", '{"text":"again"}'))
        .stdout,
    ).toBe("echo(modern): again");
    await made.cli("list", "--json");
    await made.rpc("access.thread", { threadId: "thr_a" });

    const stored = (directory: string): string =>
      readdirSync(directory, { withFileTypes: true, recursive: true })
        .filter((entry) => entry.isFile())
        .map((entry) =>
          readFileSync(join(entry.parentPath, entry.name)).toString("latin1"),
        )
        .join("\n");
    made.host.bb.storage.database().pragma("wal_checkpoint(FULL)");
    const everything = [
      made.everythingShown(),
      JSON.stringify(made.host.harness.inspection.pendingInteractions),
      stored(dirname(made.host.bb.storage.experimental_directory())),
    ].join("\n");
    const assertions = made.auth
      .tokenRequests("client_credentials")
      .flatMap((request) =>
        request.params.client_assertion === undefined
          ? []
          : [request.params.client_assertion],
      );
    expect(assertions).toHaveLength(2);
    const pemBody = pem
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("-----"));
    for (const secret of [
      SECRET,
      Buffer.from(`bb-machine:${SECRET}`).toString("base64"),
      ...pemBody,
      ...assertions,
      ...made.auth.issuedSecrets(),
    ]) {
      expect(everything).not.toContain(secret);
    }
    expect(everything).toContain("bb-machine");
  });
});

describe("choosing between authorization servers", () => {
  it("lets the person choose in Settings or a terminal, never an agent, and signs in only there", async () => {
    const made = await world(
      {},
      {},
      { second: true, resourceName: "Notes API" },
    );
    made.host.harness.sdk.stub("threads.get", (input: unknown) => {
      const { threadId } = z.object({ threadId: z.string() }).parse(input);
      return { id: threadId, projectId: "proj_a", archivedAt: null };
    });
    await made.cli("add", made.url, "--name", "Notes");
    const options = [
      { url: made.auth.issuer, label: made.auth.issuer },
      { url: made.other.issuer, label: made.other.issuer },
    ];
    expect(
      await made.rpc("connections.signIn", { connection: "notes" }),
    ).toEqual({
      status: "choose_server",
      message: "Notes lists 2 authorization servers. Choose where to sign in.",
      options,
      current: null,
      previous: null,
      resourceName: "Notes API",
    });
    expect(
      await made.rpc("connections.authorizationServers", {
        connection: "notes",
      }),
    ).toEqual({
      options,
      current: null,
      previous: null,
      resourceName: "Notes API",
    });

    const listed = await made.cli("sign-in", "notes");
    expect(listed.exitCode).toBe(1);
    expect(listed.stdout).toContain(`  ${made.auth.issuer}`);
    expect(listed.stdout).toContain(`  ${made.other.issuer}`);
    expect(listed.stdout).toContain("--authorization-server");

    const inThread = await made.host.harness.behavior.runCli(
      ["sign-in", "notes", "--authorization-server", made.other.issuer],
      { threadId: "thr_a", projectId: "proj_a" },
    );
    expect(inThread.exitCode).not.toBe(0);
    expect(inThread.stderr).toContain(
      "the authorization server is chosen by the person, not in a thread",
    );
    await expect(
      made.host.harness.behavior.callAgentTool(
        "bb_mcp_sign_in",
        { connection: "notes", authorizationServer: made.other.issuer },
        { threadId: "thr_a", projectId: "proj_a" },
      ),
    ).rejects.toThrow();
    expect(made.other.requests).toEqual([]);
    expect(made.auth.requests).toEqual([]);

    const started = startSchema.parse(
      await made.rpc("connections.signIn", {
        connection: "notes",
        authorizationServer: made.other.issuer,
      }),
    );
    expect(new URL(started.authorizationUrl).origin).toBe(made.other.issuer);
    const location = await made.approve(started.authorizationUrl);
    await made.callback(new URL(location).search.slice(1));
    expect(
      (await made.cli("call", "notes__echo", "--args", '{"text":"hi"}')).stdout,
    ).toBe("echo(modern): hi");
    expect((await made.cli("list")).stdout).toContain(
      `signed in at ${made.other.issuer}`,
    );
    expect(
      z
        .object({
          connections: z.array(
            z.object({
              signIn: z.object({ issuer: z.string() }).nullable(),
              authorizationServer: z
                .object({ authorizationServer: z.string(), listed: z.number() })
                .nullable(),
            }),
          ),
        })
        .parse(await made.rpc("connections.list", null)).connections[0],
    ).toEqual({
      signIn: { issuer: made.other.issuer },
      authorizationServer: {
        authorizationServer: made.other.issuer,
        listed: 2,
      },
    });
    expect(made.auth.requests).toEqual([]);

    const everything = made.everythingShown();
    const secrets = made.other.issuedSecrets();
    expect(secrets.length).toBeGreaterThanOrEqual(2);
    for (const secret of secrets) expect(everything).not.toContain(secret);
    expect(everything).not.toMatch(/Bearer [\w-]{8,}/u);
  });
});
