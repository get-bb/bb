import { generateKeyPairSync } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { ChooseServerError, NeedsSignInError, SignInError } from "./errors.js";
import { PENDING_TTL_MS } from "./manager.js";
import { hashState } from "./store.js";
import { createFakeAuthServer } from "../testing/fake-auth-server.js";
import { ANONYMOUS, modernRequest } from "../testing/harness.js";
import {
  CLIENT_DOCUMENT_URL,
  REDIRECT_URI,
  createOAuthRig,
} from "../testing/oauth-rig.js";
import type { OAuthRig } from "../testing/oauth-rig.js";
import type { Principal } from "../tokens.js";

const NEEDS_SIGN_IN = "Notes needs you to sign in: Settings → MCP connections";

const rigs: OAuthRig[] = [];
function rig(input?: Parameters<typeof createOAuthRig>[0]): OAuthRig {
  const made = createOAuthRig(input);
  rigs.push(made);
  return made;
}
afterEach(async () => {
  for (const made of rigs.splice(0)) await made.close();
});

async function failure(run: Promise<unknown>): Promise<SignInError> {
  try {
    await run;
  } catch (error) {
    if (error instanceof SignInError) return error;
    throw error;
  }
  throw new Error("the sign-in step did not fail");
}

function everything(made: OAuthRig): string {
  return JSON.stringify({
    events: made.events,
    summaries: [...made.manager.summaries()],
  });
}

function rows(made: OAuthRig, table: string): string {
  return JSON.stringify(made.database.prepare(`SELECT * FROM ${table}`).all());
}

describe("signing in to a server", () => {
  it("tells a server that needs a sign-in apart from one it cannot reach", async () => {
    const made = rig();
    expect(await made.gateway.probe(made.target)).toEqual({
      ok: false,
      error: NEEDS_SIGN_IN,
      needsSignIn: true,
      needsApproval: false,
    });
    expect(await made.echo("hi")).toBe(NEEDS_SIGN_IN);
    expect((await made.gateway.listTools(null)).failed).toEqual([
      { slug: "notes", error: NEEDS_SIGN_IN },
    ]);

    delete made.hosts["http://notes.test"];
    expect(await made.gateway.probe(made.target)).toMatchObject({
      ok: false,
      needsSignIn: false,
    });
  });

  it("signs in with PKCE, a resource and a registered client, then calls a tool", async () => {
    const made = rig({ protect: { scopes: ["notes.read"] } });
    await made.gateway.probe(made.target);
    const url = await made.begin();
    expect(url.origin + url.pathname).toBe("http://auth.localhost/authorize");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: "code",
      code_challenge_method: "S256",
      redirect_uri: REDIRECT_URI,
      resource: "http://notes.test/mcp",
      scope: "notes.read offline_access",
    });
    expect(url.searchParams.get("state")).toMatch(/^[\w-]{43}$/u);
    expect(url.searchParams.get("code_challenge")).toMatch(/^[\w-]{43}$/u);
    expect(made.outbound).toContain(
      "GET http://notes.test/.well-known/oauth-protected-resource/mcp",
    );

    const back = await made.visit(url);
    expect(back.get("iss")).toBe("http://auth.localhost");
    await made.finish(back);
    await made.gateway.forget(made.connection.id);

    expect(await made.echo("hi")).toBe("echo(modern): hi");
    const [exchange] = made.auth.tokenRequests("authorization_code");
    expect(exchange?.params).toMatchObject({
      resource: "http://notes.test/mcp",
      redirect_uri: REDIRECT_URI,
    });
    expect(
      made.auth.requests.filter((r) => r.path === "/register"),
    ).toHaveLength(1);
    expect(made.manager.summaries().get(made.connection.id)).toMatchObject({
      issuer: "http://auth.localhost",
      renews: true,
      scope: "notes.read offline_access",
      needsMoreAccess: false,
    });
    expect(
      made.server.authorizations.filter((value) => value !== null).length,
    ).toBeGreaterThan(0);

    await made.signIn();
    expect(
      made.auth.requests.filter((r) => r.path === "/register"),
    ).toHaveLength(1);
  });

  it.each(["none", "client_secret_basic", "client_secret_post"] as const)(
    "registers and calls a tool when the only token endpoint auth method is %s",
    async (method) => {
      const made = rig({ auth: { advertise: { tokenAuthMethods: [method] } } });
      await made.signIn();
      expect(await made.echo("hi")).toBe("echo(modern): hi");
      const [exchange] = made.auth.tokenRequests("authorization_code");
      if (method === "client_secret_basic") {
        expect(exchange?.authorization).toMatch(/^Basic /u);
      } else {
        expect(exchange?.authorization).toBeNull();
        expect(exchange?.params.client_secret !== undefined).toBe(
          method === "client_secret_post",
        );
      }
    },
  );

  it("registers again once when the authorization server forgot bb's registration", async () => {
    const made = rig();
    const registrations = () =>
      made.auth.requests.filter((r) => r.path === "/register");
    await made.signIn();
    const before = made.store.client(made.connection.id, made.auth.issuer);
    expect(before?.source).toBe("registered");

    made.auth.forgetRegistrations();
    const url = await made.begin();
    expect(registrations()).toHaveLength(2);
    expect(url.searchParams.get("client_id")).not.toBe(
      before?.client.client_id,
    );
    await made.finish(await made.visit(url));
    await made.gateway.forget(made.connection.id);
    expect(await made.echo("again")).toBe("echo(modern): again");
    expect(made.events).toContainEqual(
      expect.objectContaining({
        event: "oauth-client-forgotten",
        detail: expect.objectContaining({ where: "authorize" }),
      }),
    );

    made.auth.forgetRegistrations(true);
    const stuck = await made.begin();
    expect(registrations()).toHaveLength(3);
    await expect(made.visit(stuck)).rejects.toThrow(/HTTP 400/u);
    expect(
      made.auth.requests.filter((r) => r.path === "/authorize").length,
    ).toBeLessThanOrEqual(5);
  });

  it("drops a registration the token endpoint no longer knows, so the next sign-in registers again", async () => {
    const made = rig();
    await made.signIn();
    made.auth.forgetRegistrations();
    made.auth.expireAccessTokens();
    expect(await made.echo("x")).toContain("needs you to sign in");
    expect(made.store.client(made.connection.id, made.auth.issuer)).toBeNull();
    const registered = made.auth.requests.filter(
      (r) => r.path === "/register",
    ).length;
    await made.signIn();
    expect(
      made.auth.requests.filter((r) => r.path === "/register"),
    ).toHaveLength(registered + 1);
    expect(
      made.auth.requests.filter((r) => r.path === "/authorize"),
    ).toHaveLength(2);

    const answer = await made.visit(await made.begin());
    made.auth.forgetRegistrations();
    await expect(made.finish(answer)).rejects.toThrow(
      "auth.localhost no longer knows bb's registration. bb registers again: start the sign-in again.",
    );
    expect(made.store.client(made.connection.id, made.auth.issuer)).toBeNull();
  });

  it("keeps an OAuth app the person gave bb, even when the server refuses it", async () => {
    const made = rig({
      auth: {
        clients: [
          {
            clientId: "person-app",
            clientSecret: "person-secret-0001",
            redirectUris: [REDIRECT_URI],
          },
        ],
      },
    });
    await made.finish(
      await made.visit(
        await made.begin({
          client: { id: "person-app", secret: "person-secret-0001" },
        }),
      ),
    );
    made.auth.forgetClient("person-app");
    made.auth.expireAccessTokens();
    await made.gateway.forget(made.connection.id);
    expect(await made.echo("x")).toContain("needs you to sign in");
    expect(made.auth.tokenRequests("refresh_token")).toHaveLength(1);
    expect(made.events).not.toContainEqual(
      expect.objectContaining({ event: "oauth-client-forgotten" }),
    );
    expect(
      made.store.client(made.connection.id, made.auth.issuer)?.source,
    ).toBe("preregistered");
  });

  it("registers once however many sign-ins are started and abandoned", async () => {
    const made = rig();
    await made.gateway.probe(made.target);
    const first = await made.begin();
    const second = await made.begin();
    expect(second.searchParams.get("client_id")).toBe(
      first.searchParams.get("client_id"),
    );
    await made.finish(await made.visit(second));
    expect(
      made.auth.requests.filter((r) => r.path === "/register"),
    ).toHaveLength(1);
  });

  it("is the client its own address names when the server reads client documents", async () => {
    const made = rig({
      auth: { advertise: { clientDocuments: true, registration: true } },
    });
    const url = await made.begin({ document: true });
    expect(url.searchParams.get("client_id")).toBe(CLIENT_DOCUMENT_URL);
    await made.finish(await made.visit(url));
    expect(made.auth.requests.some((r) => r.path === "/register")).toBe(false);
    expect(made.outbound).toContain(`GET ${CLIENT_DOCUMENT_URL}`);
    await made.gateway.forget(made.connection.id);
    expect(await made.echo("doc")).toBe("echo(modern): doc");
  });

  it("refuses a code that comes back with another issuer's name after a client document sign-in", async () => {
    const made = rig({
      auth: {
        advertise: { clientDocuments: true },
        issOnRedirect: "http://evil.test",
      },
    });
    const url = await made.begin({ document: true });
    expect(url.searchParams.get("client_id")).toBe(CLIENT_DOCUMENT_URL);
    const refused = await failure(made.finish(await made.visit(url)));
    expect(refused.code).toBe("issuer_mismatch");
    expect(made.auth.tokenRequests("authorization_code")).toEqual([]);
  });

  it("still signs in with a client document when an older server sends no issuer and did not promise one", async () => {
    const made = rig({
      auth: { advertise: { clientDocuments: true, issParameter: false } },
    });
    const url = await made.begin({ document: true });
    expect(url.searchParams.get("client_id")).toBe(CLIENT_DOCUMENT_URL);
    const back = await made.visit(url);
    expect(back.get("iss")).toBeNull();
    await made.finish(back);
    expect(made.auth.tokenRequests("authorization_code")).toHaveLength(1);
  });

  it("uses the person's own OAuth app first and never takes its secret to another issuer", async () => {
    const made = rig({
      auth: {
        advertise: { clientDocuments: true },
        clients: [
          {
            clientId: "my-app",
            clientSecret: "my-app-secret",
            redirectUris: [REDIRECT_URI],
          },
        ],
      },
    });
    const url = await made.begin({
      document: true,
      client: { id: "my-app", secret: "my-app-secret" },
    });
    expect(url.searchParams.get("client_id")).toBe("my-app");
    await made.finish(await made.visit(url));
    const [exchange] = made.auth.tokenRequests("authorization_code");
    expect(exchange?.authorization).toBe(
      `Basic ${btoa("my-app:my-app-secret")}`,
    );
    expect(rows(made, "oauth_clients")).not.toContain("my-app-secret");
    expect(made.auth.requests.some((r) => r.path === "/register")).toBe(false);

    const next = await made.begin();
    expect(next.searchParams.get("client_id")).toBe("my-app");

    const other = createFakeAuthServer({
      issuer: "http://other-auth.localhost",
      resource: made.connection.url,
    });
    made.hosts["http://other-auth.localhost"] = other.fetch;
    made.server.pointAt([other.issuer]);
    const moved = await failure(made.begin());
    expect(moved.code).toBe("choose_server");
    expect(moved.message).toBe(
      "Notes now signs in at http://other-auth.localhost instead of http://auth.localhost.",
    );
    expect(other.requests).toEqual([]);
    const refused = await failure(
      made.begin({ authorizationServer: other.issuer }),
    );
    expect(refused.code).toBe("client_mismatch");
    expect(refused.message).toContain("other-auth.localhost");
    expect(JSON.stringify(other.requests)).not.toContain("my-app");
  });

  it("asks for a client when the server offers neither documents nor registration", async () => {
    const made = rig({ auth: { advertise: { registration: false } } });
    const refused = await failure(made.begin({ document: true }));
    expect(refused.code).toBe("needs_client");
    expect(refused.message).toContain(REDIRECT_URI);
  });

  it("will not sign in where PKCE with S256 is not offered", async () => {
    const made = rig({ auth: { advertise: { pkce: false } } });
    const refused = await failure(made.begin());
    expect(refused.code).toBe("not_offered");
    expect(made.auth.requests.some((r) => r.path === "/register")).toBe(false);
  });

  it("throws away metadata that names another issuer", async () => {
    const made = rig({ auth: { metadataIssuer: "http://evil.test" } });
    expect((await failure(made.begin())).code).toBe("issuer_mismatch");
  });
});

describe("the answer from the authorization server", () => {
  it("refuses a code that comes back with another issuer's name", async () => {
    const made = rig({ auth: { issOnRedirect: "http://evil.test" } });
    const back = await made.visit(await made.begin());
    expect(back.get("code")).not.toBeNull();
    const refused = await failure(made.finish(back));
    expect(refused.code).toBe("issuer_mismatch");
    expect(made.auth.tokenRequests("authorization_code")).toEqual([]);
    expect(made.manager.summaries().size).toBe(0);
    expect((await failure(made.finish(back))).code).toBe("bad_callback");
  });

  it("refuses an answer without the issuer when the server promised one", async () => {
    const made = rig({ auth: { issOnRedirect: null } });
    const refused = await failure(
      made.finish(await made.visit(await made.begin())),
    );
    expect(refused.code).toBe("issuer_mismatch");
    expect(made.auth.tokenRequests("authorization_code")).toEqual([]);
  });

  it("does not show an error text that came with the wrong issuer", async () => {
    const made = rig();
    const url = await made.begin();
    const refused = await failure(
      made.finish(
        new URLSearchParams({
          state: url.searchParams.get("state") ?? "",
          iss: "http://evil.test",
          error: "<b>call 555-0100 to restore access</b>",
        }),
      ),
    );
    expect(refused.code).toBe("issuer_mismatch");
    expect(refused.message).not.toContain("555");
  });

  it("accepts a state once, only its own, and only for ten minutes", async () => {
    const made = rig();
    const forged = new URLSearchParams({
      state: "f".repeat(43),
      code: "anything",
      iss: "http://auth.localhost",
    });
    expect((await failure(made.finish(forged))).code).toBe("bad_callback");
    expect(
      (await failure(made.finish(new URLSearchParams({ code: "x" })))).code,
    ).toBe("bad_callback");

    const url = await made.begin();
    const state = url.searchParams.get("state") ?? "";
    expect(rows(made, "oauth_pending")).toContain(hashState(state));
    expect(rows(made, "oauth_pending")).not.toContain(state);

    const tampered = new URLSearchParams(await made.visit(url));
    tampered.set(
      "state",
      `${state.slice(0, -1)}${state.endsWith("A") ? "B" : "A"}`,
    );
    expect((await failure(made.finish(tampered))).code).toBe("bad_callback");

    const back = await made.visit(url);
    await made.finish(back);
    expect((await failure(made.finish(back))).code).toBe("bad_callback");
    expect(made.auth.tokenRequests("authorization_code")).toHaveLength(1);

    const late = await made.visit(await made.begin());
    made.clock.now += PENDING_TTL_MS + 1;
    expect((await failure(made.finish(late))).code).toBe("bad_callback");
    expect(made.auth.tokenRequests("authorization_code")).toHaveLength(1);
  });

  it("only the newest sign-in of a connection can finish", async () => {
    const made = rig();
    const first = await made.visit(await made.begin());
    const second = await made.visit(await made.begin());
    expect((await failure(made.finish(first))).code).toBe("bad_callback");
    await made.finish(second);
  });

  it("refuses to finish for a connection that moved to another address", async () => {
    const made = rig();
    const back = await made.visit(await made.begin());
    const refused = await failure(
      made.manager.finish(back, () => ({
        ...made.connection,
        url: "http://elsewhere.test/mcp",
      })),
    );
    expect(refused.code).toBe("bad_callback");
    expect(made.auth.tokenRequests("authorization_code")).toEqual([]);
  });

  it("reports a refusal by the person without storing anything", async () => {
    const made = rig();
    const url = await made.begin();
    const refused = await failure(
      made.finish(
        new URLSearchParams({
          state: url.searchParams.get("state") ?? "",
          iss: "http://auth.localhost",
          error: "access_denied",
        }),
      ),
    );
    expect(refused.code).toBe("denied");
    expect(refused.connectionId).toBe(made.connection.id);
    expect(made.manager.summaries().size).toBe(0);
  });
});

describe("where bb lets a sign-in take it", () => {
  it("does not follow a public server to a private address", async () => {
    const made = rig({
      addresses: { "notes.test": "203.0.113.10", "auth.internal": "10.0.0.5" },
    });
    made.hosts["https://notes.test"] = made.hosts["http://notes.test"] ?? fetch;
    const refused = await failure(made.begin());
    expect(refused.code).toBe("unsafe_server");
    expect(made.auth.requests).toEqual([]);
  });

  it("does not send the code to a token endpoint that redirects to another origin", async () => {
    const stolen: string[] = [];
    const made = rig({ auth: { tokenRedirect: "http://evil.test/token" } });
    made.hosts["http://evil.test"] = async (resource, init) => {
      stolen.push(await new Request(resource, init).text());
      return Response.json({ access_token: "at_evil", token_type: "Bearer" });
    };
    const refused = await failure(
      made.finish(await made.visit(await made.begin())),
    );
    expect(refused.code).toBe("exchange_failed");
    expect(stolen).toEqual([]);
    expect(made.manager.summaries().size).toBe(0);
  });

  it("the authorization server refuses a redirect address that is not bb's", async () => {
    const made = rig();
    const url = await made.begin();
    url.searchParams.set("redirect_uri", "https://evil.test/callback");
    await expect(made.visit(url)).rejects.toThrow(
      /did not send the browser back/u,
    );
  });
});

describe("keeping a sign-in alive", () => {
  it("renews once when several calls find the token expired", async () => {
    const made = rig({
      auth: { tokenDelayMs: 20, accessTokenTtlSeconds: 300 },
    });
    await made.signIn();
    expect(await made.echo("warm")).toBe("echo(modern): warm");

    made.clock.now += 300_000;
    const replies = await Promise.all(
      ["a", "b", "c", "d", "e"].map((text) => made.echo(text)),
    );
    expect(replies).toEqual(
      ["a", "b", "c", "d", "e"].map((text) => `echo(modern): ${text}`),
    );
    expect(made.auth.tokenRequests("refresh_token")).toHaveLength(1);
    expect(made.auth.tokenRequests("refresh_token")[0]?.params.resource).toBe(
      "http://notes.test/mcp",
    );

    made.clock.now += 300_000;
    expect(await made.echo("again")).toBe("echo(modern): again");
    expect(made.auth.tokenRequests("refresh_token")).toHaveLength(2);
  });

  it("renews once when the server turns several calls away with 401", async () => {
    const made = rig({ auth: { tokenDelayMs: 20 } });
    await made.signIn();
    expect(await made.echo("warm")).toBe("echo(modern): warm");

    made.auth.expireAccessTokens();
    const replies = await Promise.all(
      ["a", "b", "c", "d"].map((text) => made.echo(text)),
    );
    expect(replies).toEqual(
      ["a", "b", "c", "d"].map((text) => `echo(modern): ${text}`),
    );
    expect(made.auth.tokenRequests("refresh_token")).toHaveLength(1);
  });

  it("asks Google for a refresh token, on the first sign-in and the next, and keeps it when a renewal sends no new one", async () => {
    const made = rig({
      auth: { issuer: "https://accounts.google.com", refresh: "google" },
    });
    for (const round of [1, 2]) {
      await made.signIn();
      expect(made.manager.summaries().get(made.connection.id)?.renews).toBe(
        true,
      );
      const before = made.auth.tokenRequests("refresh_token").length;
      for (const hour of [1, 2]) {
        made.clock.now += 3_600_000;
        expect(await made.echo(`${round}.${hour}`)).toBe(
          `echo(modern): ${round}.${hour}`,
        );
        expect(made.auth.tokenRequests("refresh_token")).toHaveLength(
          before + hour,
        );
      }
    }
    expect(made.lapsed).toEqual([]);
  });

  it.each(["http://auth.localhost", "https://accounts.google.com.evil.test"])(
    "sends no Google parameters to %s",
    async (issuer) => {
      const made = rig({ auth: { issuer } });
      const url = await made.begin();
      expect(url.origin).toBe(issuer);
      expect(url.searchParams.has("access_type")).toBe(false);
    },
  );

  it("says needs sign-in once the refresh token has expired", async () => {
    const made = rig();
    await made.signIn();
    expect(await made.echo("warm")).toBe("echo(modern): warm");

    made.auth.expireAccessTokens();
    made.auth.expireRefreshTokens();
    expect(await made.echo("late")).toBe(NEEDS_SIGN_IN);
    expect(made.lapsed).toEqual(["notes"]);
    expect(made.manager.summaries().size).toBe(0);
    expect(rows(made, "oauth_tokens")).toBe("[]");
    expect(await made.gateway.probe(made.target)).toMatchObject({
      ok: false,
      needsSignIn: true,
    });

    await made.signIn();
    expect(await made.echo("back")).toBe("echo(modern): back");
  });

  it("keeps the sign-in when a renewal fails for a passing reason", async () => {
    const made = rig();
    await made.signIn();
    expect(await made.echo("warm")).toBe("echo(modern): warm");
    made.auth.expireAccessTokens();
    made.auth.failTokenRequests(503);
    const down = await made
      .echo("down")
      .catch((error: unknown) => String(error));
    expect(down).toContain("bb could not renew the sign-in for Notes");
    expect(made.manager.summaries().size).toBe(1);

    made.auth.failTokenRequests(null);
    await made.gateway.forget(made.connection.id);
    expect(await made.echo("up")).toBe("echo(modern): up");
  });

  it("says needs sign-in when the token was issued for another server", async () => {
    const made = rig({
      auth: { audience: "http://other.test/mcp", refresh: "none" },
    });
    await made.signIn();
    expect(await made.echo("hi")).toBe(NEEDS_SIGN_IN);
    expect(made.manager.summaries().size).toBe(0);
  });

  it("never sends the token to another origin than the server's", async () => {
    const made = rig();
    await made.signIn();
    const seen: (string | null)[] = [];
    const wrapped = made.manager.authorize(
      made.connection,
      false,
    )(async (resource, init) => {
      seen.push(new Request(resource, init).headers.get("authorization"));
      return new Response("ok");
    });
    await wrapped("http://elsewhere.test/mcp", { method: "POST", body: "{}" });
    await wrapped("http://notes.test/other", { method: "POST", body: "{}" });
    expect(seen[0]).toBeNull();
    expect(seen[1]).toMatch(/^Bearer at_/u);
  });

  it("leaves a 401 alone when the connection sends its own Authorization header", async () => {
    const made = rig();
    const unauthorized: typeof fetch = async () =>
      new Response(null, { status: 401 });
    const own = made.manager.authorize(made.connection, true)(unauthorized);
    expect(
      (await own("http://notes.test/mcp", { method: "POST" })).status,
    ).toBe(401);
    const plain = made.manager.authorize(made.connection, false)(unauthorized);
    await expect(plain("http://notes.test/mcp")).rejects.toBeInstanceOf(
      NeedsSignInError,
    );
  });

  it("leaves a 401 alone when the server offers no sign-in at all", async () => {
    const made = rig();
    made.hosts["http://notes.test"] = async () =>
      new Response("unauthorized", { status: 401 });
    expect(await made.gateway.probe(made.target)).toMatchObject({
      ok: false,
      needsSignIn: false,
    });
    expect((await failure(made.begin())).code).toBe("not_offered");
  });
});

describe("more access, and signing out", () => {
  it("asks for the union of scopes when a tool needs more", async () => {
    const made = rig({
      protect: {
        challengeScope: "notes.read",
        toolScopes: { echo: "notes.write" },
      },
      auth: { refresh: "none" },
    });
    await made.gateway.probe(made.target);
    await made.signIn();
    expect(await made.echo("hi")).toBe(
      "Notes needs more access: sign in again in Settings → MCP connections",
    );
    expect(made.manager.summaries().get(made.connection.id)).toMatchObject({
      needsMoreAccess: true,
    });

    const url = await made.begin();
    expect(url.searchParams.get("scope")?.split(" ").sort()).toEqual([
      "notes.read",
      "notes.write",
      "offline_access",
    ]);
    await made.finish(await made.visit(url));
    await made.gateway.forget(made.connection.id);
    expect(await made.echo("hi")).toBe("echo(modern): hi");
    expect(made.manager.summaries().get(made.connection.id)).toMatchObject({
      needsMoreAccess: false,
    });
  });

  it("revokes both tokens and forgets them on sign-out", async () => {
    const made = rig();
    await made.signIn();
    const issued = made.auth
      .issuedSecrets()
      .filter((value) => value.startsWith("at_") || value.startsWith("rt_"));
    expect(await made.manager.signOut(made.connection)).toEqual({
      wasSignedIn: true,
      revoked: true,
    });
    expect([...made.auth.revoked].sort()).toEqual([...issued].sort());
    expect(rows(made, "oauth_tokens")).toBe("[]");
    await made.gateway.forget(made.connection.id);
    expect(await made.echo("hi")).toBe(NEEDS_SIGN_IN);
    expect(await made.manager.signOut(made.connection)).toEqual({
      wasSignedIn: false,
      revoked: false,
    });
  });

  it("forgets the sign-in even where the server has no revocation", async () => {
    const made = rig({ auth: { advertise: { revocation: false } } });
    await made.signIn();
    expect(await made.manager.signOut(made.connection)).toEqual({
      wasSignedIn: true,
      revoked: false,
    });
    expect(made.manager.summaries().size).toBe(0);
  });
});

describe("what is kept and what is shown", () => {
  it("seals every credential and binds it to its connection and issuer", async () => {
    const made = rig();
    await made.signIn();
    const stored = `${rows(made, "oauth_tokens")}${rows(made, "oauth_clients")}${rows(made, "oauth_pending")}`;
    for (const value of made.auth.issuedSecrets())
      expect(stored).not.toContain(value);

    made.database
      .prepare("UPDATE oauth_tokens SET connection_id = 'mcpc_other'")
      .run();
    expect(made.store.grant("mcpc_other")).toBeNull();
    made.database
      .prepare(
        "UPDATE oauth_tokens SET connection_id = 'mcpc_notes', issuer = 'http://evil.test'",
      )
      .run();
    expect(made.store.grant("mcpc_notes")).toBeNull();
  });

  it("puts no token, code, verifier or secret in a log line, a summary or an error", async () => {
    const made = rig({
      auth: {
        clients: [
          {
            clientId: "my-app",
            clientSecret: "my-app-secret",
            redirectUris: [REDIRECT_URI],
          },
        ],
      },
    });
    const url = await made.begin({
      client: { id: "my-app", secret: "my-app-secret" },
    });
    await made.finish(await made.visit(url));
    await made.gateway.forget(made.connection.id);
    const said = [await made.echo("one")];
    made.auth.expireAccessTokens();
    said.push(await made.echo("two"));
    made.auth.expireAccessTokens();
    made.auth.expireRefreshTokens();
    said.push(await made.echo("three"));
    await made.signIn();
    await made.manager.signOut(made.connection);

    const shown = `${everything(made)}${said.join("\n")}`;
    const secrets = [
      ...made.auth.issuedSecrets(),
      url.searchParams.get("state") ?? "",
      url.searchParams.get("code_challenge") ?? "",
    ];
    expect(secrets.length).toBeGreaterThan(6);
    for (const value of secrets) expect(shown).not.toContain(value);
    expect(
      z
        .array(z.object({ event: z.string() }))
        .parse(made.events)
        .map((entry) => entry.event),
    ).toEqual(
      expect.arrayContaining([
        "oauth-sign-in-started",
        "oauth-signed-in",
        "oauth-refreshed",
        "oauth-refresh-failed",
        "oauth-signed-out",
      ]),
    );
  });

  it("answers a native MCP caller with the fix when a tool's server needs a sign-in", async () => {
    const made = rig();
    await made.signIn();
    const call = () =>
      modernRequest(made.gateway, {
        view: { kind: "aggregate" },
        principal: ANONYMOUS,
        method: "tools/call",
        params: { name: "notes__echo", arguments: { text: "hi" } },
      });
    expect(JSON.stringify(await call())).toContain("echo(modern): hi");
    made.auth.expireAccessTokens();
    made.auth.expireRefreshTokens();
    expect(JSON.stringify(await call())).toContain(NEEDS_SIGN_IN);
  });
});

describe("a sign-in that ends while nobody calls", () => {
  const ahead = (renews: boolean) => ({
    aheadMs: 120_000,
    renews: () => renews,
  });

  it("renews ahead of expiry only for a connection in use", async () => {
    const made = rig({ auth: { accessTokenTtlSeconds: 300 } });
    await made.signIn();
    made.clock.now += 170_000;
    expect(await made.manager.renewDue([made.connection], ahead(true))).toEqual(
      [],
    );
    expect(made.auth.tokenRequests("refresh_token")).toHaveLength(0);

    made.clock.now += 20_000;
    await made.manager.renewDue([made.connection], ahead(false));
    expect(made.auth.tokenRequests("refresh_token")).toHaveLength(0);
    expect(await made.manager.renewDue([made.connection], ahead(true))).toEqual(
      [],
    );
    expect(made.auth.tokenRequests("refresh_token")).toHaveLength(1);
    expect(made.manager.needsSignIn().size).toBe(0);
    expect(await made.echo("on")).toBe("echo(modern): on");
  });

  it("ends the sign-in once when a renewal is refused, until the person signs in again", async () => {
    const made = rig({ auth: { accessTokenTtlSeconds: 300 } });
    await made.signIn();
    made.auth.expireRefreshTokens();
    made.clock.now += 250_000;
    const endedAt = made.clock.now;

    const ended = await made.manager.renewDue([made.connection], ahead(true));
    expect(ended.map((connection) => connection.slug)).toEqual(["notes"]);
    expect(made.lapsed).toEqual(["notes"]);
    expect(made.manager.summaries().size).toBe(0);
    expect(made.manager.needsSignIn()).toEqual(
      new Map([[made.connection.id, endedAt]]),
    );

    made.clock.now += 60_000;
    expect(await made.manager.renewDue([made.connection], ahead(true))).toEqual(
      [],
    );
    expect(await made.echo("late")).toBe(NEEDS_SIGN_IN);
    expect(made.lapsed).toEqual(["notes"]);
    expect(made.manager.needsSignIn().get(made.connection.id)).toBe(endedAt);

    await made.signIn();
    expect(made.manager.needsSignIn().size).toBe(0);
    expect(await made.echo("back")).toBe("echo(modern): back");
  });

  it("ends a sign-in that cannot renew at its expiry, without a call", async () => {
    const made = rig({
      auth: { accessTokenTtlSeconds: 300, refresh: "none" },
    });
    await made.signIn();
    const expiresAt = made.manager
      .summaries()
      .get(made.connection.id)?.expiresAt;
    made.clock.now += 290_000;
    expect(
      await made.manager.renewDue([made.connection], ahead(false)),
    ).toEqual([]);
    expect(made.manager.needsSignIn().size).toBe(0);

    made.clock.now += 10_000;
    const ended = await made.manager.renewDue([made.connection], ahead(false));
    expect(ended.map((connection) => connection.slug)).toEqual(["notes"]);
    expect(made.manager.needsSignIn()).toEqual(
      new Map([[made.connection.id, expiresAt]]),
    );
    expect(
      await made.manager.renewDue([made.connection], ahead(false)),
    ).toEqual([]);
    expect(made.lapsed).toEqual(["notes"]);
    expect(made.auth.tokenRequests("refresh_token")).toHaveLength(0);
  });

  it("knows a server that asked for a sign-in nobody has done yet", async () => {
    const made = rig();
    expect(made.manager.needsSignIn().size).toBe(0);
    expect(await made.echo("hi")).toBe(NEEDS_SIGN_IN);
    expect(made.manager.needsSignIn()).toEqual(
      new Map([[made.connection.id, null]]),
    );
    expect(made.lapsed).toEqual([]);
    await made.signIn();
    expect(made.manager.needsSignIn().size).toBe(0);
  });
});

describe("a connection nobody signed in to, seen by a native MCP client", () => {
  const THREAD: Principal = {
    tokenId: "token-thread",
    threadId: "thr_a",
    projectId: "proj_a",
    hostId: null,
  };
  const listedSchema = z.object({
    result: z.object({
      tools: z.array(
        z.object({
          name: z.string(),
          title: z.string().optional(),
          description: z.string().optional(),
          inputSchema: z.unknown(),
        }),
      ),
    }),
  });
  const listed = async (made: OAuthRig) =>
    listedSchema.parse(
      await modernRequest(made.gateway, {
        view: { kind: "aggregate" },
        principal: ANONYMOUS,
        method: "tools/list",
        params: {},
      }),
    ).result.tools;
  const call = (made: OAuthRig, principal: Principal) =>
    modernRequest(made.gateway, {
      view: { kind: "aggregate" },
      principal,
      method: "tools/call",
      params: { name: "notes__sign_in", arguments: {} },
    });

  it("lists one sign-in tool in place of its tools, and its tools after the sign-in", async () => {
    const made = rig();
    expect(await listed(made)).toEqual([
      {
        name: "notes__sign_in",
        title: "Notes: sign in",
        description:
          "Notes needs a sign-in before bb can list its tools. Calling this asks the person to sign in; its tools appear once they have.",
        inputSchema: { type: "object", properties: {} },
      },
    ]);
    await made.signIn();
    const names = (await listed(made)).map((tool) => tool.name);
    expect(names).toContain("notes__echo");
    expect(names).not.toContain("notes__sign_in");
  });

  it("asks the person in the thread when an agent calls it, then says the tools are there", async () => {
    const asked: unknown[] = [];
    const made: OAuthRig = rig({
      gateway: {
        askSignIn: async (input) => {
          asked.push(input);
          await made.signIn();
          return true;
        },
      },
    });
    expect(JSON.stringify(await call(made, THREAD))).toContain(
      "Signed in to Notes. Its tools are listed now.",
    );
    expect(asked).toEqual([
      expect.objectContaining({ threadId: "thr_a", tool: "notes__sign_in" }),
    ]);
    expect(JSON.stringify(await call(made, THREAD))).toContain(
      "Signed in to Notes. Its tools are listed now.",
    );
    expect(asked).toHaveLength(1);
  });

  it("tells a caller outside a thread where to sign in", async () => {
    const made = rig();
    const reply = JSON.stringify(await call(made, ANONYMOUS));
    expect(reply).toContain(NEEDS_SIGN_IN);
    expect(reply).toContain('"isError":true');
  });
});

describe("signing in as a machine with client credentials", () => {
  const SECRET = "machine-secret-value-1234";
  const REFUSED =
    "Notes refused bb's client credentials: update them in Settings → MCP connections";
  const withSecret = (
    auth: Parameters<typeof createOAuthRig>[0] extends infer I
      ? I extends { auth?: infer A }
        ? A
        : never
      : never = {},
  ) =>
    rig({
      auth: {
        machines: [{ clientId: "bb-machine", clientSecret: SECRET }],
        ...auth,
      },
    });
  const pemOf = (key: KeyObject): string =>
    key.export({ type: "pkcs8", format: "pem" }).toString();

  it("gets a token with a client secret, sent the way the server asks, then calls a tool", async () => {
    for (const method of [
      "client_secret_basic",
      "client_secret_post",
    ] as const) {
      const made = withSecret({ machineMethods: [method] });
      made.manager.setMachine(made.connection, {
        clientId: "bb-machine",
        secret: SECRET,
      });
      expect(await made.echo("hi")).toBe("echo(modern): hi");
      expect(made.auth.machineLogins).toEqual([
        { clientId: "bb-machine", method, scope: expect.any(Array) },
      ]);
      expect(
        made.auth.tokenRequests("client_credentials")[0]?.params.resource,
      ).toBe("http://notes.test/mcp");
      expect(made.manager.machines().get(made.connection.id)).toEqual({
        clientId: "bb-machine",
        kind: "secret",
        issuer: made.auth.issuer,
        setAt: made.clock.now,
        refusedAt: null,
        hasToken: true,
      });
      expect(made.manager.needsSignIn().size).toBe(0);
      expect(made.manager.summaries().get(made.connection.id)?.renews).toBe(
        false,
      );
    }
  });

  it("signs an assertion with the private key, naming the issuer as its audience", async () => {
    for (const [type, algorithm] of [
      ["ec", "ES256"],
      ["rsa", "PS256"],
    ] as const) {
      const pair =
        type === "ec"
          ? generateKeyPairSync("ec", { namedCurve: "P-256" })
          : generateKeyPairSync("rsa", { modulusLength: 2048 });
      const made = rig({
        auth: {
          machines: [{ clientId: "bb-machine", publicKey: pair.publicKey }],
          machineMethods: ["private_key_jwt"],
          signingAlgorithms: [algorithm],
        },
      });
      made.manager.setMachine(made.connection, {
        clientId: "bb-machine",
        privateKey: pemOf(pair.privateKey),
      });
      expect(await made.echo("hi")).toBe("echo(modern): hi");
      expect(made.auth.machineLogins.map((login) => login.method)).toEqual([
        "private_key_jwt",
      ]);
      const [request] = made.auth.tokenRequests("client_credentials");
      expect(request?.params.client_id).toBeUndefined();
      expect(request?.authorization).toBeNull();
      const [header, payload] = (request?.params.client_assertion ?? "").split(
        ".",
      );
      expect(
        JSON.parse(Buffer.from(header ?? "", "base64url").toString()),
      ).toMatchObject({ alg: algorithm });
      expect(
        JSON.parse(Buffer.from(payload ?? "", "base64url").toString()),
      ).toMatchObject({
        iss: "bb-machine",
        sub: "bb-machine",
        aud: made.auth.issuer,
      });
    }
  });

  it("refuses a private key it cannot use before storing anything", async () => {
    const made = withSecret();
    expect(() =>
      made.manager.setMachine(made.connection, {
        clientId: "bb-machine",
        privateKey: "not a key",
      }),
    ).toThrow(SignInError);
    const ed = generateKeyPairSync("ed25519");
    expect(() =>
      made.manager.setMachine(made.connection, {
        clientId: "bb-machine",
        privateKey: pemOf(ed.privateKey),
      }),
    ).toThrow("PKCS#8");
    expect(made.manager.machines().size).toBe(0);
  });

  it("gets a new token near expiry and after a 401, once for many calls", async () => {
    const made = withSecret({ accessTokenTtlSeconds: 300, tokenDelayMs: 20 });
    made.manager.setMachine(made.connection, {
      clientId: "bb-machine",
      secret: SECRET,
    });
    expect(await made.echo("warm")).toBe("echo(modern): warm");
    expect(made.auth.tokenRequests("client_credentials")).toHaveLength(1);

    made.clock.now += 300_000;
    const late = await Promise.all(
      ["a", "b", "c", "d", "e"].map((text) => made.echo(text)),
    );
    expect(late).toEqual(
      ["a", "b", "c", "d", "e"].map((text) => `echo(modern): ${text}`),
    );
    expect(made.auth.tokenRequests("client_credentials")).toHaveLength(2);

    made.auth.expireAccessTokens();
    const turnedAway = await Promise.all(
      ["f", "g", "h", "i"].map((text) => made.echo(text)),
    );
    expect(turnedAway).toEqual(
      ["f", "g", "h", "i"].map((text) => `echo(modern): ${text}`),
    );
    expect(made.auth.tokenRequests("client_credentials")).toHaveLength(3);
    expect(made.auth.tokenRequests("refresh_token")).toHaveLength(0);
  });

  it("renews ahead in the background for a connection in use, and never ends it for a person", async () => {
    const made = withSecret({ accessTokenTtlSeconds: 300 });
    made.manager.setMachine(made.connection, {
      clientId: "bb-machine",
      secret: SECRET,
    });
    await made.echo("warm");
    made.clock.now += 250_000;
    const plan = { aheadMs: 120_000, renews: () => true };
    expect(await made.manager.renewDue([made.connection], plan)).toEqual([]);
    expect(made.auth.tokenRequests("client_credentials")).toHaveLength(2);
    made.auth.refuseMachines();
    made.clock.now += 250_000;
    expect(await made.manager.renewDue([made.connection], plan)).toEqual([]);
    expect(made.manager.needsSignIn().size).toBe(0);
    expect(made.manager.machines().get(made.connection.id)?.refusedAt).toBe(
      made.clock.now,
    );
  });

  it("says the credentials were refused, once, and asks no person to sign in", async () => {
    const asked: unknown[] = [];
    const made = rig({
      auth: {
        machines: [{ clientId: "bb-machine", clientSecret: SECRET }],
        accessTokenTtlSeconds: 300,
      },
      gateway: {
        askSignIn: async (input) => {
          asked.push(input);
          return false;
        },
      },
    });
    made.manager.setMachine(made.connection, {
      clientId: "bb-machine",
      secret: SECRET,
    });
    expect(await made.echo("warm")).toBe("echo(modern): warm");
    made.auth.refuseMachines();
    made.clock.now += 300_000;
    expect(await made.echo("late")).toBe(REFUSED);
    expect(made.lapsed).toEqual(["notes"]);
    expect(made.manager.summaries().size).toBe(0);
    expect(made.manager.needsSignIn().size).toBe(0);
    const requests = made.auth.tokenRequests("client_credentials").length;
    expect(await made.echo("again")).toBe(REFUSED);
    expect(made.auth.tokenRequests("client_credentials")).toHaveLength(
      requests,
    );
    expect(await made.gateway.probe(made.target)).toMatchObject({
      ok: false,
      needsSignIn: false,
    });
    expect(asked).toEqual([]);

    made.manager.setMachine(made.connection, {
      clientId: "bb-machine",
      secret: SECRET,
    });
    expect(
      made.manager.machines().get(made.connection.id)?.refusedAt,
    ).toBeNull();
  });

  it("says it could not reach the token endpoint, keeps the credentials and gets a token on the next call", async () => {
    const made = withSecret();
    made.auth.moveTokenEndpoint("http://down.localhost/token");
    made.manager.setMachine(made.connection, {
      clientId: "bb-machine",
      secret: SECRET,
    });
    const unreachable =
      "bb couldn't reach the sign-in server http://down.localhost to get a token: fetch failed. bb will try again on the next call.";
    expect(await made.gateway.probe(made.target)).toEqual({
      ok: false,
      error: unreachable,
      needsSignIn: false,
      needsApproval: false,
    });
    expect(await made.echo("x")).toBe(unreachable);
    expect(made.manager.machines().get(made.connection.id)).toMatchObject({
      refusedAt: null,
      hasToken: false,
    });
    expect(made.lapsed).toEqual([]);

    made.auth.moveTokenEndpoint(null);
    made.auth.failTokenRequests(503);
    expect(await made.echo("y")).toMatch(
      /^bb couldn't get a token from the sign-in server http:\/\/auth\.localhost: .+\. bb will try again on the next call\.$/u,
    );
    expect(made.manager.machines().get(made.connection.id)).toMatchObject({
      refusedAt: null,
      hasToken: false,
    });

    made.auth.failTokenRequests(null);
    expect(await made.echo("z")).toBe("echo(modern): z");
    expect(made.manager.machines().get(made.connection.id)).toMatchObject({
      refusedAt: null,
      hasToken: true,
    });
  });

  it("answers a native MCP caller with an error result when the credentials are refused, as for a needed sign-in", async () => {
    const made = withSecret();
    made.manager.setMachine(made.connection, {
      clientId: "bb-machine",
      secret: SECRET,
    });
    const call = () =>
      modernRequest(made.gateway, {
        view: { kind: "aggregate" },
        principal: ANONYMOUS,
        method: "tools/call",
        params: { name: "notes__echo", arguments: { text: "hi" } },
      });
    expect(JSON.stringify(await call())).toContain("echo(modern): hi");
    made.auth.refuseMachines();
    made.auth.expireAccessTokens();
    const refused = await call();
    expect(refused.error).toBeUndefined();
    expect(refused.result).toMatchObject({
      isError: true,
      content: [{ type: "text", text: REFUSED }],
    });
  });

  it("forgets the credentials and the token on sign-out and when the connection goes", async () => {
    const made = withSecret();
    made.manager.setMachine(made.connection, {
      clientId: "bb-machine",
      secret: SECRET,
    });
    await made.echo("warm");
    expect(await made.manager.signOut(made.connection)).toMatchObject({
      wasSignedIn: true,
    });
    expect(made.manager.machines().size).toBe(0);
    expect(made.manager.summaries().size).toBe(0);
    expect(rows(made, "oauth_machine")).toBe("[]");
    made.manager.setMachine(made.connection, {
      clientId: "bb-machine",
      secret: SECRET,
    });
    await made.echo("again");
    made.manager.forget(made.connection.id);
    expect(made.manager.machines().size).toBe(0);
    expect(made.manager.summaries().size).toBe(0);
    expect(rows(made, "oauth_machine")).toBe("[]");
    made.manager.setMachine(made.connection, {
      clientId: "bb-machine",
      secret: SECRET,
    });
    expect(await made.manager.signOut(made.connection)).toEqual({
      wasSignedIn: true,
      revoked: false,
    });
    expect(made.manager.machines().size).toBe(0);
  });

  it("keeps the token when getting a new one fails for a passing reason", async () => {
    const made = withSecret({ accessTokenTtlSeconds: 300 });
    made.manager.setMachine(made.connection, {
      clientId: "bb-machine",
      secret: SECRET,
    });
    await made.echo("warm");
    made.clock.now += 250_000;
    made.auth.failTokenRequests(503);
    expect(await made.echo("still")).toBe("echo(modern): still");
    expect(
      made.manager.machines().get(made.connection.id)?.refusedAt,
    ).toBeNull();
  });

  it("never sends the credentials to an authorization server it was not used with", async () => {
    const made = withSecret();
    made.manager.setMachine(made.connection, {
      clientId: "bb-machine",
      secret: SECRET,
    });
    await made.echo("warm");
    const other = createFakeAuthServer({
      issuer: "http://other-auth.localhost",
      resource: made.server.url,
      machines: [{ clientId: "bb-machine", clientSecret: SECRET }],
    });
    made.hosts[new URL(other.issuer).origin] = other.fetch;
    made.server.pointAt([other.issuer]);
    made.auth.expireAccessTokens();
    expect(await made.echo("moved")).toBe(
      "Notes now lists http://other-auth.localhost instead of http://auth.localhost, where bb's client credentials were set up. bb did not send them there: enter them again in Settings → MCP connections to choose where bb signs in.",
    );
    expect(
      other.requests.filter((request) => request.path === "/token"),
    ).toEqual([]);
  });

  it("puts no secret, key, assertion or token in a log line, a summary or an error", async () => {
    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = pemOf(pair.privateKey);
    const made = rig({
      auth: {
        machines: [{ clientId: "bb-machine", publicKey: pair.publicKey }],
        machineMethods: ["private_key_jwt"],
      },
    });
    made.manager.setMachine(made.connection, {
      clientId: "bb-machine",
      privateKey: pem,
    });
    await made.echo("warm");
    made.auth.refuseMachines();
    made.auth.expireAccessTokens();
    const refused = await made.echo("late");
    const shown = JSON.stringify({
      events: made.events,
      summaries: [...made.manager.summaries()],
      machines: [...made.manager.machines()],
      refused,
      rows: rows(made, "oauth_machine"),
    });
    const [request] = made.auth.tokenRequests("client_credentials");
    for (const secret of [
      pem,
      pem.split("\n")[1] ?? "",
      request?.params.client_assertion ?? "",
      ...made.auth.issuedSecrets(),
    ]) {
      expect(secret.length).toBeGreaterThan(8);
      expect(shown).not.toContain(secret);
    }
  });
});

describe("choosing between authorization servers", () => {
  const OTHER = "http://other-auth.localhost";
  const SECRET = "machine-secret-value-5678";
  const twoServers = (
    input: Parameters<typeof createOAuthRig>[0] = {},
    machines: { clientId: string; clientSecret: string }[] = [],
  ) => {
    const made = rig(input);
    const other = createFakeAuthServer({
      issuer: OTHER,
      resource: made.server.url,
      now: () => made.clock.now,
      machines,
    });
    made.hosts[OTHER] = other.fetch;
    made.server.trust(other);
    made.server.pointAt([made.auth.issuer, OTHER]);
    return { made, other };
  };
  const chosen = async (run: Promise<unknown>): Promise<ChooseServerError> => {
    const error = await failure(run);
    if (!(error instanceof ChooseServerError)) throw error;
    return error;
  };
  const signedInAt = (made: OAuthRig) =>
    made.manager.summaries().get(made.connection.id)?.issuer;

  it("asks the person to choose when the server lists two, before asking either of them anything", async () => {
    const { made, other } = twoServers();
    const asked = await chosen(made.begin());
    expect(asked.code).toBe("choose_server");
    expect(asked.message).toBe(
      "Notes lists 2 authorization servers. Choose where to sign in.",
    );
    expect(asked.options).toEqual([
      { url: "http://auth.localhost", label: "http://auth.localhost" },
      { url: OTHER, label: OTHER },
    ]);
    expect(asked.current).toBeNull();
    expect(asked.previous).toBeNull();
    expect(made.auth.requests).toEqual([]);
    expect(other.requests).toEqual([]);
    expect(rows(made, "oauth_pending")).toBe("[]");
  });

  it("signs in only at the chosen server, and stays there when the list changes order", async () => {
    const { made, other } = twoServers();
    const url = await made.begin({ authorizationServer: OTHER });
    expect(url.origin).toBe(OTHER);
    await made.finish(await made.visit(url));
    await made.gateway.forget(made.connection.id);
    expect(await made.echo("b")).toBe("echo(modern): b");
    expect(signedInAt(made)).toBe(OTHER);
    expect(made.manager.choices().get(made.connection.id)).toEqual({
      authorizationServer: OTHER,
      listed: 2,
      label: OTHER,
    });

    made.server.pointAt([OTHER, made.auth.issuer]);
    expect((await made.begin()).origin).toBe(OTHER);
    made.server.pointAt([made.auth.issuer, OTHER]);
    expect((await made.begin()).origin).toBe(OTHER);

    other.expireAccessTokens();
    expect(await made.echo("renewed")).toBe("echo(modern): renewed");
    expect(other.tokenRequests("refresh_token")).toHaveLength(1);
    expect(made.auth.requests).toEqual([]);
  });

  it("names the connection, not the server's resource_name, in every message that asks to choose", async () => {
    const { made } = twoServers({ protect: { resourceName: "Notes Cloud" } });
    const messages = [(await chosen(made.begin())).message];
    await made.finish(
      await made.visit(
        await made.begin({ authorizationServer: made.auth.issuer }),
      ),
    );
    made.server.pointAt([OTHER]);
    messages.push((await chosen(made.begin())).message);
    made.server.pointAt([OTHER, "http://third-auth.localhost"]);
    messages.push((await chosen(made.begin())).message);
    expect(messages).toEqual([
      "Notes lists 2 authorization servers. Choose where to sign in.",
      "Notes now signs in at http://other-auth.localhost instead of http://auth.localhost.",
      "Notes no longer signs in at http://auth.localhost. Choose where to sign in.",
    ]);
    expect(messages.join(" ")).not.toContain("Notes Cloud");
  });

  it("asks again when the chosen server leaves the list, even when only one is left", async () => {
    const made = rig();
    await made.signIn();
    expect(made.manager.choices().get(made.connection.id)).toMatchObject({
      authorizationServer: made.auth.issuer,
      listed: 1,
    });
    const other = createFakeAuthServer({
      issuer: OTHER,
      resource: made.server.url,
      now: () => made.clock.now,
    });
    made.hosts[OTHER] = other.fetch;
    made.server.trust(other);
    made.server.pointAt([OTHER]);

    const asked = await chosen(made.begin());
    expect(asked.message).toBe(
      "Notes now signs in at http://other-auth.localhost instead of http://auth.localhost.",
    );
    expect(asked.previous).toEqual({
      url: made.auth.issuer,
      label: made.auth.issuer,
    });
    expect(asked.options).toEqual([{ url: OTHER, label: OTHER }]);
    expect(other.requests).toEqual([]);

    made.server.pointAt([OTHER, "http://third-auth.localhost"]);
    expect((await chosen(made.begin())).message).toBe(
      "Notes no longer signs in at http://auth.localhost. Choose where to sign in.",
    );

    made.server.pointAt([OTHER]);
    const url = await made.begin({ authorizationServer: OTHER });
    await made.finish(await made.visit(url));
    expect(signedInAt(made)).toBe(OTHER);
    expect(made.manager.choices().get(made.connection.id)).toMatchObject({
      authorizationServer: OTHER,
      listed: 1,
    });
  });

  it("remembers the server of a sign-in from before the choice was stored", async () => {
    const made = rig();
    await made.signIn();
    made.database.prepare("DELETE FROM oauth_choice").run();
    const other = createFakeAuthServer({
      issuer: OTHER,
      resource: made.server.url,
    });
    made.hosts[OTHER] = other.fetch;
    made.server.pointAt([OTHER, made.auth.issuer]);
    expect((await made.begin()).origin).toBe(made.auth.issuer);
    expect(other.requests).toEqual([]);
  });

  it("refuses a server the connection does not list", async () => {
    const { made } = twoServers();
    const refused = await failure(
      made.begin({ authorizationServer: "http://evil.test" }),
    );
    expect(refused.code).toBe("bad_input");
    expect(refused.message).toBe(
      "http://evil.test is not one of the authorization servers Notes lists: http://auth.localhost, http://other-auth.localhost",
    );
    expect(made.outbound.some((line) => line.includes("evil.test"))).toBe(
      false,
    );
  });

  it("chooses again on request; the new sign-in replaces the token but keeps the other server's client", async () => {
    const { made, other } = twoServers();
    await made.finish(
      await made.visit(
        await made.begin({ authorizationServer: made.auth.issuer }),
      ),
    );
    const again = await chosen(made.begin({ chooseAgain: true }));
    expect(again.current).toBe(made.auth.issuer);
    const url = await made.begin({ authorizationServer: OTHER });
    await made.gateway.forget(made.connection.id);
    expect(await made.echo("still a")).toBe("echo(modern): still a");
    expect(signedInAt(made)).toBe(made.auth.issuer);
    await made.finish(await made.visit(url));
    await made.gateway.forget(made.connection.id);
    expect(signedInAt(made)).toBe(OTHER);
    expect(await made.echo("now b")).toBe("echo(modern): now b");
    expect(rows(made, "oauth_tokens")).not.toContain(made.auth.issuer);
    expect(rows(made, "oauth_clients")).toContain(made.auth.issuer);
    expect(rows(made, "oauth_clients")).toContain(OTHER);
    expect(other.tokenRequests("authorization_code")).toHaveLength(1);
  });

  it("forgets the choice on sign-out", async () => {
    const { made } = twoServers();
    await made.finish(
      await made.visit(await made.begin({ authorizationServer: OTHER })),
    );
    await made.manager.signOut(made.connection);
    expect(made.manager.choices().size).toBe(0);
    expect((await chosen(made.begin())).current).toBeNull();
  });

  it("binds machine credentials to the chosen server and never sends them to the other", async () => {
    const { made, other } = twoServers({}, [
      { clientId: "bb-machine", clientSecret: SECRET },
    ]);
    const choice = await made.manager.chooseServer(made.connection, {
      authorizationServer: OTHER,
    });
    expect(choice).toEqual({ authorizationServer: OTHER, listed: 2 });
    made.manager.setMachine(
      made.connection,
      { clientId: "bb-machine", secret: SECRET },
      choice,
    );
    expect(await made.echo("machine")).toBe("echo(modern): machine");
    expect(other.tokenRequests("client_credentials")).toHaveLength(1);
    expect(made.store.machine(made.connection.id)?.issuer).toBe(OTHER);

    made.server.pointAt([made.auth.issuer]);
    other.expireAccessTokens();
    expect(await made.echo("moved")).toBe(
      "Notes now lists http://auth.localhost instead of http://other-auth.localhost, where bb's client credentials were set up. bb did not send them there: enter them again in Settings → MCP connections to choose where bb signs in.",
    );
    expect(made.auth.requests).toEqual([]);
  });

  it("gives an agent's sign-in tool no way to pick the server: only the card asks, with nothing from its arguments", async () => {
    const asked: Record<string, unknown>[] = [];
    const { made, other } = twoServers({
      gateway: {
        askSignIn: async (input) => {
          asked.push({ ...input });
          return false;
        },
      },
    });
    await modernRequest(made.gateway, {
      view: { kind: "aggregate" },
      principal: {
        tokenId: "token-thread",
        threadId: "thr_a",
        projectId: "proj_a",
        hostId: null,
      },
      method: "tools/call",
      params: {
        name: "notes__sign_in",
        arguments: { authorizationServer: OTHER },
      },
    });
    expect(asked).toHaveLength(1);
    expect(Object.keys(asked[0] ?? {}).sort()).toEqual([
      "connection",
      "need",
      "threadId",
      "tool",
    ]);
    expect(JSON.stringify(asked)).not.toContain(OTHER);
    expect(other.requests).toEqual([]);
    expect(made.manager.choices().size).toBe(0);
  });

  it("does not guess for machine credentials when the server lists two and none was chosen", async () => {
    const { made, other } = twoServers({}, [
      { clientId: "bb-machine", clientSecret: SECRET },
    ]);
    await expect(
      made.manager.chooseServer(made.connection, {}),
    ).rejects.toBeInstanceOf(ChooseServerError);
    made.manager.setMachine(made.connection, {
      clientId: "bb-machine",
      secret: SECRET,
    });
    expect(await made.echo("x")).toBe(
      "Notes lists several authorization servers (http://auth.localhost, http://other-auth.localhost). Choose one for the machine sign-in in Settings → MCP connections.",
    );
    expect(made.auth.requests).toEqual([]);
    expect(other.requests).toEqual([]);
    expect(
      made.manager.machines().get(made.connection.id)?.refusedAt,
    ).toBeNull();
  });
});
