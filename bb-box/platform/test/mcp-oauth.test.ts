/**
 * Sign-in for MCP clients outside the box (src/oauth.ts; docs/protocol/2-calls.md, "Signing in an
 * MCP client"), over HTTP: what a client does, and what the person's page does with the shell's
 * cookie. The passes and each refusal the rules name: discovery, registration, the authorization
 * request, the person's answer (and only theirs), the code, refresh and its rotation, where a
 * grant's token is taken, ending one, a removed member, the limits, and clients known by their
 * document. The official SDK's client, with a browser, is mcp-oauth-browser.test.ts.
 */
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  clientIdProblem,
  fetchClientMetadata,
  isPublicAddress,
} from "../src/client-metadata.ts";
import { grantEnded, limits, maxClients } from "../src/oauth.ts";
import {
  answer,
  askId,
  authorize,
  authorizeUrl,
  connect,
  exchange,
  mcp,
  refresh,
  register,
  send,
  standInDocuments,
} from "./oauth.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  packageDir,
  Person,
  raw,
  type Running,
  startPlatform,
  withTwo,
} from "./platform.ts";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close().catch(() => {});
  await cleanUp();
});

const start = async (env: Record<string, string> = {}) => {
  const two = await withTwo({ apps: appsDir(fixture("apps", "minter")), env });
  await two.platform.waitFor(/\[minter\] ready on/);
  return two;
};

/** `call_operation` of minter's `whoami` over `/mcp`: who the backend was told is calling. */
const whoami = async (platform: Running, token: string) => {
  const called = await mcp(platform, token, "tools/call", {
    name: "call_operation",
    arguments: { api: "test.bb.minter", operation: "whoami" },
  });
  return { status: called.status, result: called.body.result };
};

const challengeOf = (response: Response) =>
  response.headers.get("www-authenticate");

describe("discovery", () => {
  test("/mcp refuses with where to sign in; the documents name the public address only, whatever the Host; any other /.well-known/ address is 404", async () => {
    const platform = await startPlatform({
      apps: appsDir(),
      env: { BB_BOX_URL: "https://box.example.test" },
    });
    const pub = "https://box.example.test";
    const refused = await mcp(platform, undefined, "tools/list");
    expect(refused.status).toBe(401);
    expect(challengeOf(refused.response)).toBe(
      `Bearer resource_metadata="${pub}/.well-known/oauth-protected-resource/mcp"`,
    );
    // A browser client may read it.
    expect(
      refused.response.headers.get("access-control-expose-headers"),
    ).toContain("www-authenticate");

    // Asked for on a name the platform answers to, other than the public one: the same.
    for (const host of [
      `127.0.0.1:${platform.port}`,
      `localhost:${platform.port}`,
    ]) {
      const resource = await raw(
        platform.port,
        "GET",
        "/.well-known/oauth-protected-resource/mcp",
        { host },
      );
      expect(resource.status).toBe(200);
      expect(resource.body).toEqual({
        resource: `${pub}/mcp`,
        authorization_servers: [pub],
        bearer_methods_supported: ["header"],
        resource_name: "bb box",
      });
      const server = await raw(
        platform.port,
        "GET",
        "/.well-known/oauth-authorization-server",
        { host },
      );
      expect(server.body).toEqual({
        issuer: pub,
        authorization_endpoint: `${pub}/oauth/authorize`,
        token_endpoint: `${pub}/oauth/token`,
        registration_endpoint: `${pub}/oauth/register`,
        revocation_endpoint: `${pub}/oauth/revoke`,
        response_types_supported: ["code"],
        response_modes_supported: ["query"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        revocation_endpoint_auth_methods_supported: ["none"],
        client_id_metadata_document_supported: true,
        authorization_response_iss_parameter_supported: true,
      });
      expect(server.headers["access-control-allow-origin"]).toBe("*");
    }
    // The root's, where a client looks second, is the same document.
    expect(
      (await send(`${platform.url}/.well-known/oauth-protected-resource`)).body
        .resource,
    ).toBe(`${pub}/mcp`);
    for (const path of [
      "/.well-known/openid-configuration",
      "/.well-known/oauth-authorization-server/mcp",
      "/.well-known/anything",
    ]) {
      const missing = await send(platform.url + path);
      expect(missing.status, path).toBe(404);
      expect(missing.body.error).toBe("not_found");
    }
    // A Host the platform does not answer to gets nothing at all.
    expect(
      (
        await raw(
          platform.port,
          "GET",
          "/.well-known/oauth-authorization-server",
          { host: "evil.example" },
        )
      ).status,
    ).toBe(403);
  });
});

describe("registration", () => {
  test("takes https, a loopback address on any port and an app's scheme; refuses the rest with the RFC's error; gives no secret", async () => {
    const platform = await startPlatform({ apps: appsDir() });
    const at = `${platform.url}/oauth/register`;
    const made = await send(at, {
      json: {
        client_name: "Claude\u202e edoC",
        redirect_uris: [
          "https://claude.ai/api/mcp/auth_callback",
          "http://localhost/callback",
          "http://127.0.0.1:8787/callback",
          "http://[::1]/cb",
          "cursor://anysphere.cursor-mcp/oauth/callback",
        ],
        token_endpoint_auth_method: "client_secret_post",
      },
    });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({
      client_id: expect.stringMatching(/^oc_[0-9a-f]{32}$/),
      // The turning-around character is taken out: it cannot show as another name.
      client_name: "Claude edoC",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    expect(made.body.client_secret).toBeUndefined();
    expect(made.response.headers.get("cache-control")).toBe("no-store");

    const refused = async (body: unknown, error: string, says: string) => {
      const answer = await send(at, { json: body });
      expect(answer.status, JSON.stringify(body)).toBe(400);
      expect(answer.body.error).toBe(error);
      expect(answer.body.error_description).toContain(says);
    };
    await refused(
      { redirect_uris: ["http://claude.ai/cb"] },
      "invalid_redirect_uri",
      "plain http on a host that is not the person's own computer",
    );
    await refused(
      { redirect_uris: ["javascript:alert(1)"] },
      "invalid_redirect_uri",
      "uses javascript:",
    );
    await refused(
      { redirect_uris: ["data:text/html,hi"] },
      "invalid_redirect_uri",
      "uses data:",
    );
    await refused(
      { redirect_uris: ["https://claude.ai/cb#frag"] },
      "invalid_redirect_uri",
      "has a fragment",
    );
    await refused(
      { redirect_uris: ["https://user:pw@claude.ai/cb"] },
      "invalid_redirect_uri",
      "user or password",
    );
    await refused(
      {},
      "invalid_redirect_uri",
      "redirect_uris must list 1 to 10",
    );
    await refused(
      {
        redirect_uris: Array.from(
          { length: 11 },
          (_, i) => `https://a.example/${i}`,
        ),
      },
      "invalid_redirect_uri",
      "1 to 10",
    );
    await refused(
      { redirect_uris: ["https://a.example/cb"], grant_types: ["implicit"] },
      "invalid_client_metadata",
      "authorization_code",
    );
    await refused(
      { redirect_uris: ["https://a.example/cb"], response_types: ["token"] },
      "invalid_client_metadata",
      "response_types must include code",
    );
    const notJson = await send(at, {
      method: "POST",
      headers: { "content-type": "application/json" },
    });
    expect(notJson.status).toBe(400);
    expect(notJson.body.error).toBe("invalid_client_metadata");
  });
});

describe("the whole trip by hand", () => {
  test("a code for an approval, tokens for the code, /mcp as the person, a refresh that rotates, and a refresh token turned in twice ends the grant", async () => {
    // No grace for a second use: what it is given within one is the next test's.
    const { platform, ada } = await start({
      BB_BOX_MCP_REFRESH_GRACE_SECONDS: "0",
    });
    const clientId = await register(platform, ["http://127.0.0.1/callback"]);
    // On any port, as a native client picks one as it starts.
    const redirectUri = "http://127.0.0.1:51234/callback";
    const { url, asked } = authorizeUrl(platform, clientId, redirectUri);
    const page = await authorize(url);
    expect(page).toMatch(
      new RegExp(`^${platform.url}/approve/[A-Za-z0-9_-]{43}$`),
    );
    // The page itself is the shell's, and cannot be framed.
    const html = await fetch(page, { headers: { accept: "text/html" } });
    expect(html.headers.get("content-type")).toContain("text/html");
    expect(html.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
    // What the page shows: the name it gave, said to be its own word, and where it goes back.
    const question = await ada.call("GET", `/shell/approvals/${askId(page)}`);
    expect(question.status).toBe(200);
    expect(question.body).toMatchObject({
      client: { name: "Test client" },
      redirect: { uri: redirectUri, kind: "loopback", host: "127.0.0.1" },
    });
    const back = new URL(await answer(ada, page));
    expect(back.origin + back.pathname).toBe(redirectUri);
    expect(back.searchParams.get("state")).toBe(asked.state);
    expect(back.searchParams.get("iss")).toBe(platform.url);
    const code = back.searchParams.get("code")!;

    const made = await exchange(platform, asked, code);
    expect(made.status).toBe(200);
    expect(made.response.headers.get("cache-control")).toBe("no-store");
    expect(made.body).toEqual({
      access_token: expect.stringMatching(/^bbma_[A-Za-z0-9_-]{43}$/),
      token_type: "Bearer",
      expires_in: 3600,
      refresh_token: expect.stringMatching(/^bbmr_[A-Za-z0-9_-]{43}$/),
    });
    const first = made.body;

    // As Ada, through the platform's own app, as a person's own token is.
    expect((await mcp(platform, first.access_token, "tools/list")).status).toBe(
      200,
    );
    const me = await whoami(platform, first.access_token);
    expect(me.result.structuredContent).toMatchObject({
      name: "Ada",
      via: "personal",
      app: "box",
    });

    // Refreshed: a new pair; the old refresh token is spent.
    const second = await refresh(platform, clientId, first.refresh_token);
    expect(second.status).toBe(200);
    expect(second.body.access_token).not.toBe(first.access_token);
    expect(second.body.refresh_token).not.toBe(first.refresh_token);
    expect((await whoami(platform, second.body.access_token)).status).toBe(200);

    // The spent one again: someone else has a copy, so the grant ends, for both copies.
    const again = await refresh(platform, clientId, first.refresh_token);
    expect(again.status).toBe(400);
    expect(again.body).toEqual({
      error: "invalid_grant",
      error_description:
        "This refresh token was turned in before, so its approval has ended to be safe. Connect the client again and approve it.",
    });
    const after = await mcp(platform, second.body.access_token, "tools/list");
    expect(after.status).toBe(401);
    expect(after.body.error.message).toBe(grantEnded);
    expect(challengeOf(after.response)).toContain('error="invalid_token"');
    const latest = await refresh(platform, clientId, second.body.refresh_token);
    expect(latest.body.error).toBe("invalid_grant");
    expect((await ada.call("GET", "/shell/clients")).body.clients).toEqual([]);
  });

  test("a refresh token turned in again within the grace is given a pair again; after it, the grant ends", async () => {
    const { platform, ada } = await start({
      BB_BOX_MCP_REFRESH_GRACE_SECONDS: "1",
    });
    const { clientId, tokens } = await connect(platform, ada);
    const one = await refresh(platform, clientId, tokens.refresh_token);
    expect(one.status).toBe(200);
    // The client's answer was lost, or another of its processes asks: the same token, at once.
    const two = await refresh(platform, clientId, tokens.refresh_token);
    expect(two.status).toBe(200);
    expect(two.body.refresh_token).not.toBe(one.body.refresh_token);
    for (const pair of [one.body, two.body])
      expect(
        (await mcp(platform, pair.access_token, "tools/list")).status,
      ).toBe(200);
    // Each pair goes on by itself.
    const next = await refresh(platform, clientId, two.body.refresh_token);
    expect(next.status).toBe(200);
    expect((await ada.call("GET", "/shell/clients")).body.clients).toHaveLength(
      1,
    );

    // Past the grace, the same token once more is someone else's copy: every pair ends.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const late = await refresh(platform, clientId, tokens.refresh_token);
    expect(late.status).toBe(400);
    expect(late.body.error).toBe("invalid_grant");
    expect(late.body.error_description).toContain("turned in before");
    for (const pair of [one.body, next.body]) {
      const after = await mcp(platform, pair.access_token, "tools/list");
      expect(after.status).toBe(401);
      expect(after.body.error.message).toBe(grantEnded);
    }
    expect(
      (await refresh(platform, clientId, next.body.refresh_token)).body.error,
    ).toBe("invalid_grant");
    expect((await ada.call("GET", "/shell/clients")).body.clients).toEqual([]);
  });

  test("approval is asked every time: a client approved before still sends the person to the page", async () => {
    const { platform, ada } = await start();
    const { clientId } = await connect(platform, ada);
    const { url } = authorizeUrl(
      platform,
      clientId,
      "http://127.0.0.1:1/callback",
    );
    expect(await authorize(url)).toMatch(/\/approve\/[A-Za-z0-9_-]{43}$/);
  });
});

describe("refusals at the authorization endpoint", () => {
  test("a client or a way back it cannot trust is told on the page, never by a redirect; anything else goes back to the client with the error, the state and iss", async () => {
    const { platform, ada } = await start();
    const clientId = await register(platform, [
      "http://127.0.0.1/callback",
      "https://client.example/cb?x=1",
    ]);
    const pageSays = async (url: string, says: string) => {
      const location = await authorize(url);
      // The shell's page, saying why, to anyone: nowhere near the client's address.
      expect(location.startsWith(`${platform.url}/approve/`)).toBe(true);
      const shown = await new Person(platform.url).call(
        "GET",
        `/shell/approvals/${askId(location)}`,
      );
      expect(shown.status).toBe(400);
      expect(shown.body.error.message).toContain(says);
      // Nothing to answer.
      expect(
        (
          await ada.call("POST", `/shell/approvals/${askId(location)}`, {
            approve: true,
          })
        ).status,
      ).toBe(404);
    };
    await pageSays(
      authorizeUrl(
        platform,
        "oc_00000000000000000000000000000000",
        "http://127.0.0.1/callback",
      ).url,
      "not registered here",
    );
    await pageSays(
      authorizeUrl(platform, "someone", "http://127.0.0.1/callback").url,
      "neither registered here",
    );
    await pageSays(
      authorizeUrl(platform, clientId, "https://evil.example/cb").url,
      "https://evil.example/cb, which is not an address it registered",
    );
    // Loopback: the port may differ, the path may not; a site's address is matched exactly.
    await pageSays(
      authorizeUrl(platform, clientId, "http://127.0.0.1:9/other").url,
      "not an address it registered",
    );
    await pageSays(
      authorizeUrl(platform, clientId, "http://localhost:9/callback").url,
      "not an address it registered",
    );
    await pageSays(
      authorizeUrl(platform, clientId, "https://client.example/cb").url,
      "not an address it registered",
    );
    await pageSays(
      authorizeUrl(platform, clientId, "http://127.0.0.1/callback", {
        redirect_uri: undefined,
      }).url,
      "sent no redirect_uri",
    );
    await pageSays(
      `${authorizeUrl(platform, clientId, "http://127.0.0.1/callback").url}&client_id=${clientId}`,
      "client_id more than once",
    );

    const toClient = async (
      more: Record<string, string | undefined>,
      error: string,
      says: string,
    ) => {
      const { url, asked } = authorizeUrl(
        platform,
        clientId,
        "https://client.example/cb?x=1",
        more,
      );
      const back = new URL(await authorize(url));
      expect(back.origin + back.pathname).toBe("https://client.example/cb");
      // The client's own query is kept.
      expect(back.searchParams.get("x")).toBe("1");
      expect(back.searchParams.get("error")).toBe(error);
      expect(back.searchParams.get("error_description")).toContain(says);
      expect(back.searchParams.get("state")).toBe(asked.state);
      expect(back.searchParams.get("iss")).toBe(platform.url);
      expect(back.searchParams.get("code")).toBeNull();
    };
    await toClient(
      { response_type: "token" },
      "unsupported_response_type",
      "codes only",
    );
    await toClient(
      { code_challenge: undefined, code_challenge_method: undefined },
      "invalid_request",
      "PKCE is required",
    );
    await toClient(
      { code_challenge_method: "plain" },
      "invalid_request",
      "S256",
    );
    await toClient(
      { code_challenge: "short" },
      "invalid_request",
      "43 characters",
    );
    await toClient(
      { resource: "https://other.example/mcp" },
      "invalid_target",
      `for ${platform.url}/mcp only`,
    );
    // The box's own address names its MCP server too; any other path does not.
    await toClient(
      { resource: `${platform.url}/api` },
      "invalid_target",
      "only",
    );
    const { url } = authorizeUrl(
      platform,
      clientId,
      "http://127.0.0.1/callback",
      {
        resource: platform.url,
      },
    );
    expect(await authorize(url)).toContain("/approve/");
  });
});

describe("refusals at the token endpoint", () => {
  test("a code works once, within its minute, for its client, its way back and its verifier; a second use ends what it gave", async () => {
    const { platform, ada } = await start();
    const clientId = await register(platform, ["http://127.0.0.1/callback"]);
    const other = await register(platform, ["http://127.0.0.1/callback"]);
    const approved = async () => {
      const { url, asked } = authorizeUrl(
        platform,
        clientId,
        "http://127.0.0.1/callback",
      );
      const back = new URL(await answer(ada, await authorize(url)));
      return { asked, code: back.searchParams.get("code")! };
    };
    const refused = async (
      made: Awaited<ReturnType<typeof exchange>>,
      status: number,
      error: string,
      says: string,
    ) => {
      expect(made.status).toBe(status);
      expect(made.body.error).toBe(error);
      expect(made.body.error_description).toContain(says);
    };

    // Used twice: the second is refused, and the tokens of the first stop working.
    {
      const { asked, code } = await approved();
      const first = await exchange(platform, asked, code);
      expect(first.status).toBe(200);
      await refused(
        await exchange(platform, asked, code),
        400,
        "invalid_grant",
        "turned in already",
      );
      expect(
        (await mcp(platform, first.body.access_token, "tools/list")).status,
      ).toBe(401);
      expect(
        (await refresh(platform, clientId, first.body.refresh_token)).body
          .error,
      ).toBe("invalid_grant");
    }
    // A wrong verifier: refused, and the code is spent.
    {
      const { asked, code } = await approved();
      await refused(
        await exchange(platform, asked, code, {
          code_verifier: "x".repeat(43),
        }),
        400,
        "invalid_grant",
        "code_verifier does not match",
      );
      await refused(
        await exchange(platform, asked, code),
        400,
        "invalid_grant",
        "turned in already",
      );
    }
    {
      const { asked, code } = await approved();
      await refused(
        await exchange(platform, asked, code, { code_verifier: "short" }),
        400,
        "invalid_request",
        "43 to 128",
      );
    }
    {
      const { asked, code } = await approved();
      await refused(
        await exchange(platform, asked, code, { client_id: other }),
        400,
        "invalid_grant",
        "given to another client",
      );
    }
    {
      const { asked, code } = await approved();
      await refused(
        await exchange(platform, asked, code, {
          redirect_uri: "http://127.0.0.1:2/callback",
        }),
        400,
        "invalid_grant",
        "redirect_uri is not the one",
      );
    }
    {
      const { asked, code } = await approved();
      await refused(
        await exchange(platform, asked, code, {
          resource: "https://other.example/mcp",
        }),
        400,
        "invalid_target",
        "only",
      );
      // A refusal before the code was looked at leaves it whole.
      expect((await exchange(platform, asked, code)).status).toBe(200);
    }
    const { asked, code } = await approved();
    await refused(
      await exchange(platform, asked, "not-a-code"),
      400,
      "invalid_grant",
      "not one this server gave",
    );
    await refused(
      await exchange(platform, asked, code, { client_secret: "hunter2" }),
      401,
      "invalid_client",
      "no secret",
    );
    await refused(
      await exchange(
        platform,
        asked,
        code,
        {},
        {
          authorization: `Basic ${Buffer.from(`${clientId}:x`).toString("base64")}`,
        },
      ),
      401,
      "invalid_client",
      "no secret",
    );
    await refused(
      await exchange(platform, asked, code, {
        client_id: "oc_00000000000000000000000000000000",
      }),
      401,
      "invalid_client",
      "not registered here",
    );
    await refused(
      await exchange(platform, asked, code, { grant_type: "password" }),
      400,
      "unsupported_grant_type",
      "authorization_code or refresh_token",
    );
    const json = await send(`${platform.url}/oauth/token`, {
      json: { grant_type: "authorization_code", code },
    });
    await refused(json, 400, "invalid_request", "as a form");
    // Every refusal left the code whole: it still works.
    expect((await exchange(platform, asked, code)).status).toBe(200);
  });

  test("a code past its time is refused", async () => {
    const { platform, ada } = await start({ BB_BOX_MCP_CODE_SECONDS: "1" });
    const clientId = await register(platform);
    const { url, asked } = authorizeUrl(
      platform,
      clientId,
      "http://127.0.0.1/callback",
    );
    const code = new URL(
      await answer(ada, await authorize(url)),
    ).searchParams.get("code")!;
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const late = await exchange(platform, asked, code);
    expect(late.body).toEqual({
      error: "invalid_grant",
      error_description:
        "This code is not one this server gave, or its minute is up. Connect again.",
    });
  });

  test("a refresh token works for its own client only, and not once its grant has ended", async () => {
    const { platform, ada } = await start();
    const { clientId, tokens } = await connect(platform, ada);
    const other = await register(platform);
    const wrong = await refresh(platform, other, tokens.refresh_token);
    expect(wrong.body).toEqual({
      error: "invalid_grant",
      error_description: "This refresh token was given to another client.",
    });
    const unknown = await refresh(platform, clientId, "bbmr_nothing");
    expect(unknown.body.error).toBe("invalid_grant");
    // The refusals did not spend it.
    expect(
      (await refresh(platform, clientId, tokens.refresh_token)).status,
    ).toBe(200);
  });
});

describe("the person's answer", () => {
  test("Deny sends the client access_denied; a question is answered once; only the page answers it: not another origin, not a frame, not without signing in", async () => {
    const { platform, ada, bea } = await start();
    const clientId = await register(platform, ["https://client.example/cb"]);
    const ask = async () => {
      const { url, asked } = authorizeUrl(
        platform,
        clientId,
        "https://client.example/cb",
      );
      return { location: await authorize(url), asked };
    };

    const denied = await ask();
    const back = new URL(await answer(bea, denied.location, false));
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("error_description")).toBe(
      "Bea did not approve it.",
    );
    expect(back.searchParams.get("state")).toBe(denied.asked.state);
    expect(back.searchParams.get("iss")).toBe(platform.url);
    // Answered: it cannot be answered again, either way.
    const twice = await bea.call(
      "POST",
      `/shell/approvals/${askId(denied.location)}`,
      { approve: true },
    );
    expect(twice.status).toBe(404);
    expect(twice.body.error.message).toContain("answered already");

    const { location } = await ask();
    const id = askId(location);
    // Another page, with Ada's cookie: refused by its origin, to read or to answer.
    for (const origin of ["https://evil.example", "null"]) {
      const from = ada.from(origin);
      expect((await from.call("GET", `/shell/approvals/${id}`)).status).toBe(
        403,
      );
      expect(
        (await from.call("POST", `/shell/approvals/${id}`, { approve: true }))
          .status,
      ).toBe(403);
    }
    // No cookie: the person signs in first.
    const nobody = new Person(platform.url);
    expect((await nobody.call("GET", `/shell/approvals/${id}`)).status).toBe(
      401,
    );
    expect(
      (await nobody.call("POST", `/shell/approvals/${id}`, { approve: true }))
        .status,
    ).toBe(401);
    // A frame's token, or a backend's, is not a sign-in: the shell's routes take the cookie only.
    const frame = await ada.frameToken("minter");
    const asFrame = await send(`${platform.url}/shell/approvals/${id}`, {
      json: { approve: true },
      headers: { authorization: `Bearer ${frame}`, origin: platform.url },
    });
    expect(asFrame.status).toBe(401);
    // Not a yes or a no.
    expect(
      (await ada.call("POST", `/shell/approvals/${id}`, { approve: "yes" }))
        .status,
    ).toBe(400);
    // None of that answered it: Ada still can.
    expect(
      new URL(await answer(ada, location)).searchParams.get("code"),
    ).not.toBeNull();
  });
});

describe("what a grant reaches", () => {
  test("/mcp as its person, and nothing else: refused on the API, raw routes, git and the shell; a personal token still works on /mcp; a token for something else is refused on /mcp", async () => {
    const { platform, ada, bea, workspace } = await start();
    const { tokens } = await connect(platform, bea);
    // Bea's reach, not more: the owner's operation is refused as it is to her.
    const reset = await mcp(platform, tokens.access_token, "tools/call", {
      name: "call_operation",
      arguments: { api: "test.bb.minter", operation: "reset" },
    });
    expect(reset.body.result.isError).toBe(true);
    expect(reset.body.result.structuredContent.error.message).toBe(
      'Only the owner has "Run it", and Bea is not the owner.',
    );
    for (const token of [tokens.access_token, tokens.refresh_token]) {
      const auth = { authorization: `Bearer ${token}` };
      const apis = await send(`${platform.url}/api/w/${workspace}/apis`, {
        headers: auth,
      });
      expect(apis.status).toBe(401);
      expect(apis.body.error.message).toBe(
        "This token was given to an MCP client, and is taken on /mcp only: for anything else, make a token in Settings, Tokens.",
      );
      const call = await send(
        `${platform.url}/api/w/${workspace}/test.bb.minter/whoami`,
        { json: {}, headers: auth },
      );
      expect(call.status).toBe(401);
      expect(
        (
          await send(`${platform.url}/api/w/${workspace}/raw/x/y`, {
            headers: auth,
          })
        ).status,
      ).toBe(401);
      const git = await send(
        `${platform.url}/git/minter.git/info/refs?service=git-upload-pack`,
        { headers: auth },
      );
      expect(git.status).toBe(401);
      expect(
        (await send(`${platform.url}/shell/me`, { headers: auth })).status,
      ).toBe(401);
    }
    // A refresh token on /mcp says what it is for.
    const asRefresh = await mcp(platform, tokens.refresh_token, "tools/list");
    expect(asRefresh.status).toBe(401);
    expect(asRefresh.body.error.message).toContain("This is a refresh token");

    // A person's own token, as before.
    const personal = (await ada.call("POST", "/shell/tokens", { name: "cli" }))
      .body.token;
    expect(
      (await whoami(platform, personal)).result.structuredContent,
    ).toMatchObject({
      name: "Ada",
      via: "personal",
    });
    // A token for another resource: the frame's (for the API), an access token of no grant
    // here (another box's), anything else.
    for (const other of [
      await ada.frameToken("minter"),
      "bbma_AnAccessTokenOfAnotherBoxAnAccessTokenOfAn",
      "abc.def.ghi",
    ]) {
      const refused = await mcp(platform, other, "tools/list");
      expect(refused.status, other).toBe(401);
      expect(challengeOf(refused.response)).toMatch(
        /^Bearer resource_metadata="[^"]+\/\.well-known\/oauth-protected-resource\/mcp", error="invalid_token", error_description="[^"\\]+"$/,
      );
    }
  });

  test("an access token lives its time, then the client refreshes", async () => {
    const { platform, ada } = await start({ BB_BOX_MCP_ACCESS_SECONDS: "1" });
    const { clientId, tokens } = await connect(platform, ada);
    expect(tokens.expires_in).toBe(1);
    expect(
      (await mcp(platform, tokens.access_token, "tools/list")).status,
    ).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const expired = await mcp(platform, tokens.access_token, "tools/list");
    expect(expired.status).toBe(401);
    expect(expired.body.error.message).toContain("its hour is up");
    const next = await refresh(platform, clientId, tokens.refresh_token);
    expect(
      (await mcp(platform, next.body.access_token, "tools/list")).status,
    ).toBe(200);
  });
});

describe("ending a grant", () => {
  test("Settings lists what a person approved and ends it at once; a member sees and ends only her own, the owner anyone's; the client may end it too", async () => {
    const { platform, ada, bea } = await start();
    const adas = await connect(platform, ada);
    const beas = await connect(platform, bea);
    const listed = (await ada.call("GET", "/shell/clients")).body;
    expect(listed.mcp).toBe(`${platform.url}/mcp`);
    expect(listed.clients).toHaveLength(2);
    expect(listed.clients[1]).toMatchObject({
      id: expect.stringMatching(/^og_/),
      client: { name: "Test client" },
      redirect: { kind: "loopback", host: "127.0.0.1" },
      member: { name: "Ada" },
      approvedAt: expect.any(Number),
      // Used once, to turn the code in? No: "last used" is a use on /mcp.
      lastUsedAt: null,
    });
    await mcp(platform, adas.tokens.access_token, "tools/list");
    const hers = (await bea.call("GET", "/shell/clients")).body.clients;
    expect(hers).toHaveLength(1);
    expect(hers[0].member.name).toBe("Bea");
    const adaGrant = listed.clients.find(
      (grant: { member: { name: string } }) => grant.member.name === "Ada",
    );
    expect(
      (await ada.call("GET", "/shell/clients")).body.clients.find(
        (grant: { id: string }) => grant.id === adaGrant.id,
      ).lastUsedAt,
    ).toEqual(expect.any(Number));
    // Bea cannot end Ada's: the same answer as none.
    const notHers = await bea.call("DELETE", `/shell/clients/${adaGrant.id}`);
    expect(notHers.status).toBe(404);
    expect(notHers.body.error.message).toBe("There is no such client.");
    // From another origin, not at all.
    expect(
      (await ada.from("https://evil.example").call("GET", "/shell/clients"))
        .status,
    ).toBe(403);
    // Ada ends hers: refused at once, its refresh token too.
    expect(
      (await ada.call("DELETE", `/shell/clients/${adaGrant.id}`)).status,
    ).toBe(200);
    const after = await mcp(platform, adas.tokens.access_token, "tools/list");
    expect(after.status).toBe(401);
    expect(after.body.error.message).toBe(grantEnded);
    expect(
      (await refresh(platform, adas.clientId, adas.tokens.refresh_token)).body,
    ).toEqual({ error: "invalid_grant", error_description: grantEnded });
    // The owner ends Bea's.
    const beaGrant = hers[0].id;
    expect(
      (await ada.call("DELETE", `/shell/clients/${beaGrant}`)).status,
    ).toBe(200);
    expect(
      (await mcp(platform, beas.tokens.access_token, "tools/list")).status,
    ).toBe(401);
    expect((await ada.call("GET", "/shell/clients")).body.clients).toEqual([]);

    // The client ends its own (RFC 7009), by either token.
    for (const which of ["access_token", "refresh_token"] as const) {
      const again = await connect(platform, bea);
      const revoked = await send(`${platform.url}/oauth/revoke`, {
        form: { token: again.tokens[which], client_id: again.clientId },
      });
      expect(revoked.status).toBe(200);
      expect(
        (await mcp(platform, again.tokens.access_token, "tools/list")).status,
      ).toBe(401);
    }
    // A token it does not know is answered the same, and ends nothing.
    expect(
      (
        await send(`${platform.url}/oauth/revoke`, {
          form: { token: "bbma_whatever" },
        })
      ).status,
    ).toBe(200);
  });

  test("a removed member's grants end at once: the access token, the refresh token and the list", async () => {
    const { platform, ada, bea } = await start();
    const { clientId, tokens } = await connect(platform, bea);
    expect(
      (await mcp(platform, tokens.access_token, "tools/list")).status,
    ).toBe(200);
    const beaId = (await bea.call("GET", "/shell/me")).body.me.id;
    expect((await ada.call("DELETE", `/shell/members/${beaId}`)).status).toBe(
      200,
    );
    const after = await mcp(platform, tokens.access_token, "tools/list");
    expect(after.status).toBe(401);
    expect(after.body.error.message).toBe(grantEnded);
    expect(
      (await refresh(platform, clientId, tokens.refresh_token)).body.error,
    ).toBe("invalid_grant");
    expect((await ada.call("GET", "/shell/clients")).body.clients).toEqual([]);
  });

  test("a member removed between approving and the code being turned in gets no grant", async () => {
    const { platform, ada, bea } = await start();
    const clientId = await register(platform);
    const { url, asked } = authorizeUrl(
      platform,
      clientId,
      "http://127.0.0.1/callback",
    );
    const code = new URL(
      await answer(bea, await authorize(url)),
    ).searchParams.get("code")!;
    const beaId = (await bea.call("GET", "/shell/me")).body.me.id;
    await ada.call("DELETE", `/shell/members/${beaId}`);
    const made = await exchange(platform, asked, code);
    expect(made.body).toEqual({
      error: "invalid_grant",
      error_description:
        "The person who approved this is no longer in the workspace.",
    });
  });
});

describe("limits", () => {
  test("registration and the token endpoint are limited per address (behind a trusted proxy, the caller's); another address is not held up", async () => {
    const { platform } = await start({ BB_BOX_TRUST_PROXY: "1" });
    const from = (address: string) => ({ "x-forwarded-for": address });
    for (let i = 0; i < limits.register.max; i++)
      await register(platform, undefined, "c", from("100.64.0.1"));
    const over = await send(`${platform.url}/oauth/register`, {
      json: { redirect_uris: ["http://127.0.0.1/cb"] },
      headers: from("100.64.0.1"),
    });
    expect(over.status).toBe(429);
    expect(over.body.error).toBe("temporarily_unavailable");
    expect(over.body.error_description).toContain("Wait an hour");
    expect(over.response.headers.get("retry-after")).toBe("3600");
    await register(platform, undefined, "c", from("100.64.0.2"));

    const clientId = await register(
      platform,
      undefined,
      "c",
      from("100.64.0.3"),
    );
    const ask = (address: string) =>
      send(`${platform.url}/oauth/token`, {
        form: {
          grant_type: "refresh_token",
          refresh_token: "x",
          client_id: clientId,
        },
        headers: from(address),
      });
    for (let i = 0; i < limits.token.max; i++)
      expect((await ask("100.64.0.4")).status).toBe(400);
    const tooMany = await ask("100.64.0.4");
    expect(tooMany.status).toBe(429);
    expect(tooMany.body.error_description).toContain("Wait a minute");
    expect(tooMany.response.headers.get("retry-after")).toBe("60");
    expect((await ask("100.64.0.5")).status).toBe(400);
  });

  test("the authorization endpoint is limited per address, and a request over the limit is held for no page", async () => {
    const { platform } = await start({ BB_BOX_TRUST_PROXY: "1" });
    const from = (address: string) => ({ "x-forwarded-for": address });
    const clientId = await register(
      platform,
      undefined,
      "c",
      from("100.64.2.1"),
    );
    const { url } = authorizeUrl(
      platform,
      clientId,
      "http://127.0.0.1:1/callback",
    );
    const ask = (address: string) =>
      fetch(url, { redirect: "manual", headers: from(address) });
    for (let i = 0; i < limits.authorize.max; i++) {
      const asked = await ask("100.64.2.2");
      expect(asked.status).toBe(302);
      await asked.arrayBuffer();
    }
    const over = await ask("100.64.2.2");
    expect(over.status).toBe(429);
    expect(over.headers.get("location")).toBeNull();
    expect(over.headers.get("retry-after")).toBe("60");
    expect(await over.json()).toEqual({
      error: "temporarily_unavailable",
      error_description:
        "Too many requests to connect from your address. Wait a minute and try again.",
    });
    expect((await ask("100.64.2.3")).status).toBe(302);
  });

  test(`at most ${maxClients} clients are kept: the oldest never approved makes room, one approved is kept; one never approved is forgotten after a day`, async () => {
    const { platform, ada } = await start({ BB_BOX_TRUST_PROXY: "1" });
    const kept = await connect(platform, ada);
    const first = await register(platform, undefined, "first", {
      "x-forwarded-for": "100.64.1.1",
    });
    // Each from an address of its own, so that the limit per address is not what stops them.
    for (let i = 0; i < maxClients; i++) {
      await register(platform, undefined, "c", {
        "x-forwarded-for": `100.65.${i >> 8}.${i & 255}`,
      });
    }
    const db = new DatabaseSync(join(platform.dataDir, "platform.sqlite"));
    closers.push(async () => db.close());
    const count = () =>
      (
        db.prepare("select count(*) as n from oauth_clients").get() as {
          n: number;
        }
      ).n;
    expect(count()).toBe(maxClients);
    const known = (id: string) =>
      db.prepare("select 1 from oauth_clients where id = ?").get(id) !==
      undefined;
    expect(known(first)).toBe(false);
    expect(known(kept.clientId)).toBe(true);
    // The approved client still works.
    expect(
      (await refresh(platform, kept.clientId, kept.tokens.refresh_token))
        .status,
    ).toBe(200);

    // A day later, every client nobody approved is forgotten at the next registration.
    db.prepare("update oauth_clients set made_at = made_at - ?").run(
      25 * 60 * 60 * 1000,
    );
    await register(platform, undefined, "c", {
      "x-forwarded-for": "100.66.0.1",
    });
    expect(count()).toBe(2);
    expect(known(kept.clientId)).toBe(true);
  });
});

describe.skipIf(packageDir !== undefined)(
  "a client known by its document",
  () => {
    const documentFor = (id: string, more: Record<string, unknown> = {}) => ({
      client_id: id,
      client_name: "Claude Code",
      client_uri: "https://claude.ai",
      redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      ...more,
    });

    test("the document at its https id says who it is and where it goes back; the page says where it is described; the code and the refresh work with that id", async () => {
      const documents = await standInDocuments();
      closers.push(documents.close);
      const id = "https://claude.ai/oauth/claude-code-client-metadata";
      documents.publish(id, documentFor(id), {
        headers: { "cache-control": "public, max-age=300" },
      });
      const two = await withTwo({
        apps: appsDir(),
        clientMetadata: documents.url,
      });
      const { platform, ada } = two;
      const { url, asked } = authorizeUrl(
        platform,
        id,
        "http://localhost:3118/callback",
      );
      const location = await authorize(url);
      const question = await ada.call(
        "GET",
        `/shell/approvals/${askId(location)}`,
      );
      expect(question.body).toMatchObject({
        client: { name: "Claude Code", documentHost: "claude.ai" },
        redirect: { kind: "loopback", host: "localhost" },
      });
      const code = new URL(await answer(ada, location)).searchParams.get(
        "code",
      )!;
      const made = await exchange(platform, asked, code);
      expect(made.status).toBe(200);
      expect(
        (await refresh(platform, id, made.body.refresh_token)).status,
      ).toBe(200);
      const listed = (await ada.call("GET", "/shell/clients")).body.clients;
      expect(listed[0]).toMatchObject({
        client: { name: "Claude Code", documentHost: "claude.ai" },
      });
      // Kept as its Cache-Control says: asked again, not fetched again.
      const fetched = documents.fetches();
      await authorize(
        authorizeUrl(platform, id, "http://127.0.0.1:1/callback").url,
      );
      expect(documents.fetches()).toBe(fetched);

      // ChatGPT's: it prefers a signed assertion, and lists "none" among what it can do.
      const chatgpt = "https://chatgpt.com/oauth/client.json";
      documents.publish(chatgpt, {
        client_id: chatgpt,
        client_name: "ChatGPT",
        redirect_uris: [
          "https://chatgpt.com/connector_platform_oauth_redirect",
        ],
        token_endpoint_auth_method: "private_key_jwt",
        token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
        jwks_uri: "https://chatgpt.com/oauth/jwks.json",
      });
      expect(
        await authorize(
          authorizeUrl(
            platform,
            chatgpt,
            "https://chatgpt.com/connector_platform_oauth_redirect",
          ).url,
        ),
      ).toContain("/approve/");
    });

    test("a document that is wrong, too large, a redirect, or not there is refused on the page with why; an id that cannot be one is refused before any fetch", async () => {
      const documents = await standInDocuments();
      closers.push(documents.close);
      const { platform } = await withTwo({
        apps: appsDir(),
        clientMetadata: documents.url,
      });
      const says = async (id: string, redirect: string, text: string) => {
        const location = await authorize(
          authorizeUrl(platform, id, redirect).url,
        );
        const shown = await new Person(platform.url).call(
          "GET",
          `/shell/approvals/${askId(location)}`,
        );
        expect(shown.status, id).toBe(400);
        expect(shown.body.error.message).toContain(text);
      };
      const at = (name: string) => `https://client.example/${name}.json`;
      documents.publish(at("other"), documentFor(at("someone-else")));
      await says(
        at("other"),
        "http://localhost/callback",
        "names another client_id",
      );
      documents.publish(at("ok"), documentFor(at("ok")));
      await says(
        at("ok"),
        "https://evil.example/cb",
        "not an address it lists in its document",
      );
      documents.publish(
        at("keyed"),
        documentFor(at("keyed"), {
          token_endpoint_auth_method: "private_key_jwt",
        }),
      );
      await says(
        at("keyed"),
        "http://localhost/callback",
        'authenticate with nothing ("none")',
      );
      documents.publish(
        at("secret"),
        documentFor(at("secret"), { client_secret: "x" }),
      );
      await says(
        at("secret"),
        "http://localhost/callback",
        "has a client_secret",
      );
      documents.publish(
        at("http"),
        documentFor(at("http"), { redirect_uris: ["http://claude.ai/cb"] }),
      );
      await says(
        at("http"),
        "http://claude.ai/cb",
        "cannot send a person back to",
      );
      documents.publish(
        at("large"),
        documentFor(at("large"), { padding: "x".repeat(6000) }),
      );
      await says(at("large"), "http://localhost/callback", "larger than 5 KB");
      documents.publish(at("moved"), "", {
        status: 302,
        headers: { location: at("ok") },
      });
      await says(
        at("moved"),
        "http://localhost/callback",
        "redirect, which is not followed",
      );
      documents.publish(at("text"), "not json");
      await says(at("text"), "http://localhost/callback", "is not JSON");
      await says(at("missing"), "http://localhost/callback", "answered 404");
      const before = documents.fetches();
      await says(
        "http://client.example/doc.json",
        "http://localhost/callback",
        "neither registered",
      );
      await says(
        "https://client.example/",
        "http://localhost/callback",
        "has no path",
      );
      await says(
        "https://client.example:8443/doc",
        "http://localhost/callback",
        "names a port",
      );
      await says(
        "https://127.0.0.1/doc",
        "http://localhost/callback",
        "not a public address",
      );
      await says(
        "https://localhost/doc",
        "http://localhost/callback",
        "not a public address",
      );
      await says(
        "https://client.example/a/../doc",
        "http://localhost/callback",
        ". or .. segment",
      );
      expect(documents.fetches()).toBe(before);
    });

    test("fetching: only public addresses, whatever a name resolves to", async () => {
      expect(isPublicAddress("8.8.8.8")).toBe(true);
      expect(isPublicAddress("2606:4700::1111")).toBe(true);
      for (const address of [
        "127.0.0.1",
        "10.1.2.3",
        "172.16.0.1",
        "192.168.1.1",
        "169.254.169.254",
        "100.64.0.1",
        "0.0.0.0",
        "::1",
        "::ffff:127.0.0.1",
        "fd00::1",
        "fe80::1",
        "64:ff9b::7f00:1",
        "2002:7f00:1::",
      ])
        expect(isPublicAddress(address), address).toBe(false);
      expect(
        clientIdProblem("https://claude.ai/oauth/claude-code-client-metadata"),
      ).toBe(undefined);
      expect(clientIdProblem("https://10.0.0.1/doc")).toBe(
        "is not a public address",
      );
      // A name that resolves to this computer (localhost does, from the hosts file): the
      // connection's own lookup drops the address, and nothing is fetched.
      await expect(
        fetchClientMetadata(new URL("https://localhost/doc")),
      ).rejects.toThrow("is not on a public address");
    });
  },
);
