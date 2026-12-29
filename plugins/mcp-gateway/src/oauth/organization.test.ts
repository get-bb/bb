import { afterEach, describe, expect, it } from "vitest";
import { NeedsSignInError, SignInError } from "./errors.js";
import { createFakeAuthServer } from "../testing/fake-auth-server.js";
import {
  AS_CLIENT,
  CLIENT_DOCUMENT_URL,
  IDP_CLIENT,
  IDP_ISSUER,
  REDIRECT_URI,
  createOAuthRig,
} from "../testing/oauth-rig.js";
import type { OAuthRig } from "../testing/oauth-rig.js";

const ORG_NEEDED =
  "Notes needs you to sign in to your organization (idp.localhost): Settings → MCP connections";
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

async function failure(run: Promise<unknown>): Promise<Error> {
  try {
    await run;
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
  throw new Error("the step did not fail");
}

async function enterprise(
  input?: Parameters<typeof createOAuthRig>[0],
): Promise<OAuthRig> {
  const made = rig(input);
  made.useOwnClient();
  await made.signInOrganization();
  return made;
}

function rows(made: OAuthRig, table: string): string {
  return JSON.stringify(made.database.prepare(`SELECT * FROM ${table}`).all());
}

describe("the organization sign-in", () => {
  it("signs in with PKCE, a nonce and the issuer check, and keeps who signed in", async () => {
    const made = rig();
    await made.setUpOrganization();
    const started = await made.organization.begin(REDIRECT_URI);
    const url = new URL(started.authorizationUrl);
    expect(url.origin).toBe(IDP_ISSUER);
    expect(url.searchParams.get("scope")).toBe("openid email offline_access");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("nonce")).toEqual(expect.any(String));
    const query = await made.visit(url);
    expect(query.get("iss")).toBe(IDP_ISSUER);
    const done = await made.organization.finish(query);
    expect(done).toMatchObject({
      configured: true,
      label: "idp.localhost",
      clientId: IDP_CLIENT.id,
      hasSecret: true,
      signedIn: true,
      renews: true,
      email: "ada@acme.example",
      endedAt: null,
    });
    expect(
      made.idp.tokenRequests("authorization_code")[0]?.authorization,
    ).toMatch(/^Basic /u);
    expect(await made.organization.finish(query)).toBeNull();
  });

  it("refuses an ID token with another nonce or audience, and an answer from another issuer", async () => {
    for (const idp of [
      { nonceOverride: "other" },
      { audienceOverride: "someone-else" },
    ]) {
      const made = rig({ idp });
      await made.setUpOrganization();
      const query = await made.visit(
        new URL((await made.organization.begin(REDIRECT_URI)).authorizationUrl),
      );
      const error = await failure(made.organization.finish(query));
      expect(error).toBeInstanceOf(SignInError);
      expect(error.message).toMatch(
        /^idp\.localhost sent an ID token bb cannot use \(wrong (nonce|audience)\)$/u,
      );
      expect(made.organization.ready()).toBe(false);
    }
    const made = rig();
    await made.setUpOrganization();
    const query = await made.visit(
      new URL((await made.organization.begin(REDIRECT_URI)).authorizationUrl),
    );
    query.set("iss", "http://evil.localhost");
    const error = await failure(made.organization.finish(query));
    expect(error.message).toBe(
      "The answer did not come from idp.localhost, so bb ignored it. Start the sign-in again from bb.",
    );
    expect(made.idp.tokenRequests("authorization_code")).toEqual([]);
  });

  it("checks the issuer it is given against the one the provider names", async () => {
    const made = rig();
    made.hosts["http://alias.localhost"] = made.idp.fetch;
    const error = await failure(
      made.organization.configure({
        issuer: "http://alias.localhost",
        clientId: "x",
      }),
    );
    expect(error).toBeInstanceOf(SignInError);
    expect(made.organization.configured()).toBe(false);
  });
});

describe("a connection that signs in through the organization", () => {
  it("exchanges the ID token for a grant for this server and trades it for a token, then calls a tool", async () => {
    const made = await enterprise();
    expect(await made.echo("hi")).toBe("echo(modern): hi");
    expect(made.idp.exchanges).toEqual([
      {
        clientId: IDP_CLIENT.id,
        audience: made.auth.issuer,
        resource: made.server.url,
        scope: null,
      },
    ]);
    const exchange = made.idp.tokenRequests(
      "urn:ietf:params:oauth:grant-type:token-exchange",
    )[0];
    expect(exchange?.params).toMatchObject({
      requested_token_type: "urn:ietf:params:oauth:token-type:id-jag",
      subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
    });
    expect(made.auth.idJagLogins).toEqual([
      { clientId: AS_CLIENT.id, subject: "user-42", scope: expect.any(Array) },
    ]);
    expect(made.manager.summaries().get(made.connection.id)).toMatchObject({
      issuer: made.auth.issuer,
      renews: true,
      organization: true,
    });
    expect(made.store.enterprise(made.connection.id)).toBe(true);
    expect(made.manager.needsSignIn().size).toBe(0);
  });

  it("gets a new grant when the token expires, without renewing the organization sign-in", async () => {
    const made = await enterprise();
    expect(await made.echo("a")).toBe("echo(modern): a");
    made.auth.expireAccessTokens();
    expect(await made.echo("b")).toBe("echo(modern): b");
    expect(made.idp.exchanges).toHaveLength(2);
    expect(made.idp.tokenRequests("refresh_token")).toEqual([]);
    expect(made.auth.tokenRequests("refresh_token")).toEqual([]);
  });

  it("renews the organization sign-in once when several calls find the ID token expired", async () => {
    const made = await enterprise();
    expect(await made.echo("a")).toBe("echo(modern): a");
    made.clock.now += 2 * 3_600_000;
    const answers = await Promise.all(
      ["b", "c", "d"].map((text) => made.echo(text)),
    );
    expect(answers).toEqual([
      "echo(modern): b",
      "echo(modern): c",
      "echo(modern): d",
    ]);
    expect(made.idp.tokenRequests("refresh_token")).toHaveLength(1);
    expect(made.idp.exchanges).toHaveLength(2);
  });

  it("renews an organization sign-in at Google, which sends the refresh token once", async () => {
    const made = await enterprise({
      idp: { issuer: "https://accounts.google.com", refresh: "google" },
    });
    expect(made.organization.status()).toMatchObject({ renews: true });
    for (const text of ["a", "b"]) {
      made.clock.now += 2 * 3_600_000;
      expect(await made.echo(text)).toBe(`echo(modern): ${text}`);
    }
    expect(made.idp.tokenRequests("refresh_token")).toHaveLength(2);
    expect(made.organizationEnded).toEqual([]);
  });

  it("ends the organization sign-in when the provider refuses to renew it, and asks for it, not for the server", async () => {
    const made = await enterprise();
    expect(await made.echo("a")).toBe("echo(modern): a");
    made.idp.endSessions();
    made.clock.now += 2 * 3_600_000;
    expect(await made.echo("b")).toBe(ORG_NEEDED);
    expect(made.organizationEnded).toHaveLength(1);
    expect(made.organization.status()).toMatchObject({
      signedIn: false,
      endedAt: made.clock.now,
    });
    expect(made.lapsed).toEqual(["notes"]);
    expect(await made.echo("c")).toBe(ORG_NEEDED);
    expect(made.organizationEnded).toHaveLength(1);
    expect(made.idp.tokenRequests("refresh_token")).toHaveLength(1);
    expect(rows(made, "oauth_tokens")).toBe("[]");
  });

  it("signs the connection back in with one organization sign-in", async () => {
    const made = await enterprise({ idp: { refresh: "none" } });
    expect(await made.echo("a")).toBe("echo(modern): a");
    made.clock.now += 2 * 3_600_000;
    expect(await made.echo("b")).toBe(ORG_NEEDED);
    await made.signInOrganization();
    await made.gateway.forget(made.connection.id);
    expect(await made.echo("c")).toBe("echo(modern): c");
    expect(made.manager.needsSignIn().size).toBe(0);
  });

  it("says the organization refused this server, and keeps the organization sign-in", async () => {
    const made = await enterprise();
    made.idp.deny((exchange) =>
      exchange.resource === made.server.url ? "access_denied" : null,
    );
    const said = await made.echo("a");
    expect(said).toContain(
      'Your organization (idp.localhost) did not allow bb to use Notes: "access_denied": your organization does not allow this',
    );
    expect(made.organization.ready()).toBe(true);
    expect(made.organizationEnded).toEqual([]);
    expect(made.lapsed).toEqual([]);
    expect(made.manager.machines().size).toBe(0);
    made.idp.deny(null);
    await made.gateway.forget(made.connection.id);
    expect(await made.echo("b")).toBe("echo(modern): b");
  });

  it("asks the person to choose when two servers are listed, and sends the grant only for the chosen one", async () => {
    const OTHER = "http://other-auth.localhost";
    const made = rig();
    const other = createFakeAuthServer({
      issuer: OTHER,
      resource: made.server.url,
      now: () => made.clock.now,
    });
    made.hosts[OTHER] = other.fetch;
    made.server.trust(other);
    made.server.pointAt([OTHER, made.auth.issuer]);
    made.useOwnClient();
    await made.signInOrganization();
    expect(await made.echo("a")).toBe(NEEDS_SIGN_IN);
    expect(made.idp.exchanges).toEqual([]);
    const options = await made.manager.serverOptions(made.connection);
    expect(options.options).toEqual([
      { url: OTHER, label: OTHER },
      { url: made.auth.issuer, label: made.auth.issuer, organization: true },
    ]);
    expect(
      await made.manager.signInThroughOrganization(made.connection, {
        authorizationServer: OTHER,
      }),
    ).toBe("not_supported");
    expect(
      await made.manager.signInThroughOrganization(made.connection, {
        authorizationServer: made.auth.issuer,
      }),
    ).toBe("signed_in");
    expect(made.idp.exchanges.map((exchange) => exchange.audience)).toEqual([
      made.auth.issuer,
    ]);
    await made.gateway.forget(made.connection.id);
    expect(await made.echo("b")).toBe("echo(modern): b");
    expect(
      other.requests.filter((request) => request.path === "/token"),
    ).toEqual([]);
  });

  it("uses machine credentials before the organization", async () => {
    const made = rig({
      auth: {
        machines: [
          { clientId: "bb-machine", clientSecret: "machine-secret-1234" },
        ],
      },
    });
    made.useOwnClient();
    await made.signInOrganization();
    made.manager.setMachine(made.connection, {
      clientId: "bb-machine",
      secret: "machine-secret-1234",
    });
    expect(await made.echo("a")).toBe("echo(modern): a");
    expect(made.auth.machineLogins).toHaveLength(1);
    expect(made.idp.exchanges).toEqual([]);
    expect(made.manager.organizationUse(made.connection.id)).toBe(false);
  });

  it("never switches a connection signed in in a browser, until the person asks", async () => {
    const made = rig();
    await made.signIn();
    await made.signInOrganization();
    expect(made.manager.organizationUse(made.connection.id)).toBe(false);
    expect(await made.echo("a")).toBe("echo(modern): a");
    made.auth.expireAccessTokens();
    expect(await made.echo("b")).toBe("echo(modern): b");
    expect(made.idp.exchanges).toEqual([]);

    made.useOwnClient();
    made.manager.useOrganization(made.connection, true);
    await made.gateway.forget(made.connection.id);
    expect(await made.echo("c")).toBe("echo(modern): c");
    expect(made.idp.exchanges).toHaveLength(1);
    expect(made.manager.summaries().get(made.connection.id)?.organization).toBe(
      true,
    );

    await made.finish(await made.visit(await made.begin()));
    expect(made.store.enterprise(made.connection.id)).toBe(false);
    expect(made.manager.summaries().get(made.connection.id)?.organization).toBe(
      false,
    );
  });

  it("falls back to a browser sign-in where the server takes no organization grants", async () => {
    const made = rig({ idJag: false });
    made.useOwnClient();
    await made.signInOrganization();
    expect(await made.echo("a")).toBe(NEEDS_SIGN_IN);
    expect(made.idp.exchanges).toEqual([]);
    expect(
      await made.manager.signInThroughOrganization(made.connection, {}),
    ).toBe("not_supported");
    expect((await made.begin()).origin).toBe(made.auth.issuer);
  });

  it("finds the ID-JAG support from the grant type alone", async () => {
    const made = await enterprise({ idJag: "grant" });
    expect(await made.echo("a")).toBe("echo(modern): a");
    expect(made.auth.idJagLogins).toHaveLength(1);
  });

  it("asks for bb's client at the server when none is set and the server reads no client documents", async () => {
    const made = rig();
    await made.signInOrganization();
    expect(await made.echo("a")).toBe(NEEDS_SIGN_IN);
    const error = await failure(
      made.manager.signInThroughOrganization(made.connection, {}),
    );
    expect(error).toBeInstanceOf(SignInError);
    expect(error.message).toBe(
      "Notes signs in through your organization (idp.localhost), but bb has no client at auth.localhost. Give bb the client ID your organization set up for auth.localhost.",
    );
    expect(
      await made.manager.signInThroughOrganization(made.connection, {
        client: { id: AS_CLIENT.id, secret: AS_CLIENT.secret },
      }),
    ).toBe("signed_in");
    expect(
      made.store.client(made.connection.id, made.auth.issuer)?.source,
    ).toBe("preregistered");
  });

  it("is bb's client document at a server that reads them, when nothing else is set", async () => {
    const made = rig({
      auth: { advertise: { clientDocuments: true } },
      idp: { clientAt: { "http://auth.localhost": CLIENT_DOCUMENT_URL } },
      clientDocument: CLIENT_DOCUMENT_URL,
    });
    await made.signInOrganization();
    expect(await made.echo("a")).toBe("echo(modern): a");
    expect(made.auth.idJagLogins[0]?.clientId).toBe(CLIENT_DOCUMENT_URL);
  });

  it("asks for the organization sign-in when a call needs it and nobody signed in yet", async () => {
    const made = rig();
    made.useOwnClient();
    await made.setUpOrganization();
    const error = await failure(
      made.gateway.probe(made.target).then((probe) => {
        if (!probe.ok) throw new Error(probe.error);
      }),
    );
    expect(error.message).toBe(ORG_NEEDED);
    expect(made.store.enterprise(made.connection.id)).toBeNull();
    expect(made.lapsed).toEqual([]);
    const thrown = await failure(
      made.manager.signInThroughOrganization(made.connection, {}),
    );
    expect(thrown).toBeInstanceOf(NeedsSignInError);
  });

  it("renews ahead in the background and ends every connection once when the organization sign-in ends", async () => {
    const made = await enterprise();
    expect(await made.echo("a")).toBe("echo(modern): a");
    const plan = { aheadMs: 120_000, renews: () => true };
    made.clock.now += 3_600_000 - 60_000;
    expect(await made.manager.renewDue([made.connection], plan)).toEqual([]);
    expect(made.idp.exchanges).toHaveLength(2);
    made.idp.endSessions();
    made.clock.now += 3_600_000;
    expect(await made.manager.renewDue([made.connection], plan)).toEqual([
      made.connection,
    ]);
    expect(made.organizationEnded).toHaveLength(1);
    expect(await made.manager.renewDue([made.connection], plan)).toEqual([]);
  });

  it("sends the ID token only to the provider, the grant only to the server, and each secret only to its owner", async () => {
    const made = await enterprise();
    expect(await made.echo("a")).toBe("echo(modern): a");
    const idTokens = made.idp
      .issuedSecrets()
      .filter((value) => value.split(".").length === 3);
    const toIdp = made.sent.filter(
      (request) => new URL(request.url).origin === IDP_ISSUER,
    );
    const toAuth = made.sent.filter(
      (request) => new URL(request.url).origin === made.auth.issuer,
    );
    const elsewhere = made.sent.filter(
      (request) => !toIdp.includes(request) && !toAuth.includes(request),
    );
    const text = (requests: typeof made.sent) => JSON.stringify(requests);
    const grants = made.auth
      .tokenRequests("urn:ietf:params:oauth:grant-type:jwt-bearer")
      .map((request) => request.params.assertion ?? "");
    expect(grants).toHaveLength(1);
    for (const token of idTokens.filter((value) => !grants.includes(value))) {
      expect(text(toAuth)).not.toContain(token);
      expect(text(elsewhere)).not.toContain(token);
    }
    expect(idTokens.length).toBeGreaterThan(grants.length);
    for (const token of idTokens.filter((value) => !grants.includes(value)))
      expect(text(toIdp)).toContain(token);
    for (const grant of grants) {
      expect(text(toAuth)).toContain(grant);
      expect(text(toIdp)).not.toContain(grant);
      expect(text(elsewhere)).not.toContain(grant);
    }
    const basic = (id: string, secret: string) => btoa(`${id}:${secret}`);
    expect(text(toIdp)).toContain(basic(IDP_CLIENT.id, IDP_CLIENT.secret));
    expect(text(toAuth)).not.toContain(basic(IDP_CLIENT.id, IDP_CLIENT.secret));
    expect(text(toAuth)).not.toContain(IDP_CLIENT.secret);
    expect(text(toIdp)).not.toContain(AS_CLIENT.secret);
    expect(text(toIdp)).not.toContain(basic(AS_CLIENT.id, AS_CLIENT.secret));
    expect(text(elsewhere)).not.toContain(IDP_CLIENT.secret);
    expect(text(elsewhere)).not.toContain(
      basic(AS_CLIENT.id, AS_CLIENT.secret),
    );
  });

  it("puts no ID token, refresh token, grant or secret in a log line, a summary, an error, the outbound log or a stored row", async () => {
    const made = await enterprise();
    expect(await made.echo("a")).toBe("echo(modern): a");
    made.clock.now += 2 * 3_600_000;
    expect(await made.echo("b")).toBe("echo(modern): b");
    made.idp.deny(() => "access_denied");
    made.auth.expireAccessTokens();
    const denied = await made.echo("c");
    made.idp.deny(null);
    made.idp.endSessions();
    made.clock.now += 2 * 3_600_000;
    const ended = await made.echo("d");
    const shown = JSON.stringify({
      events: made.events,
      summaries: [...made.manager.summaries()],
      status: made.organization.status(),
      outbound: made.outbound,
      said: [denied, ended],
    });
    const stored = [
      "oauth_idp",
      "oauth_idp_pending",
      "oauth_tokens",
      "oauth_clients",
      "oauth_enterprise",
    ]
      .map((table) => rows(made, table))
      .join("");
    const secrets = [
      ...made.idp.issuedSecrets(),
      ...made.auth.issuedSecrets(),
      IDP_CLIENT.secret,
      AS_CLIENT.secret,
    ];
    expect(secrets.length).toBeGreaterThan(8);
    for (const value of secrets) {
      expect(shown).not.toContain(value);
      expect(stored).not.toContain(value);
    }
  });

  it("forgets the organization, and a connection's choice to use it when the connection goes", async () => {
    const made = await enterprise();
    expect(await made.echo("a")).toBe("echo(modern): a");
    made.manager.forget(made.connection.id);
    expect(rows(made, "oauth_enterprise")).toBe("[]");
    made.organization.signOut();
    expect(made.organization.status()).toMatchObject({
      configured: true,
      signedIn: false,
      endedAt: null,
    });
    made.organization.forget();
    expect(rows(made, "oauth_idp")).toBe("[]");
    expect(rows(made, "oauth_idp_pending")).toBe("[]");
  });
});
