/** Sign-in, members, invitations and the guard, against the real platform. */
import { chmodSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, test } from "vitest";
import { cleanUp, Person, raw, startPlatform, tempDir, withTwo } from "./platform.ts";

afterEach(cleanUp);

const json = { "content-type": "application/json" };
const sessionsOf = (dataDir: string, userId: string) => {
  const db = new DatabaseSync(join(dataDir, "platform.sqlite"), { readOnly: true });
  try {
    return (
      db.prepare(`select count(*) as n from session where userId = ?`).get(userId) as { n: number }
    ).n;
  } finally {
    db.close();
  }
};

describe("sign-up", () => {
  test("the first account needs the setup link, and becomes the owner", async () => {
    const platform = await startPlatform();
    const setup = platform.setupToken!;
    expect(platform.output()).toContain(`${platform.url}/setup/${setup}`);
    const ada = new Person(platform.url);
    expect((await ada.call("GET", "/shell/sign-up")).body).toEqual({ signUp: "needs-setup" });
    expect((await ada.call("GET", `/shell/sign-up?setup=${setup}`)).body).toEqual({
      signUp: "setup",
    });
    expect((await ada.signUp("Ada", "ada@example.com")).status).toBe(403);
    expect((await ada.signUp("Ada", "ada@example.com", { setup: "guess" })).status).toBe(403);

    const signUp = await ada.signUp("Ada", "ada@example.com", { setup });
    expect(signUp.status).toBe(200);
    expect(signUp.body.token).toBeUndefined();
    const cookie = signUp.response.headers.getSetCookie().join("\n");
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).not.toMatch(/Secure/);

    const me = await ada.call("GET", "/shell/me");
    expect(me.body.me).toMatchObject({ name: "Ada", email: "ada@example.com", role: "owner" });
    expect(me.body.me.id).toMatch(/^mem_/);
    expect(me.body.workspace).toMatchObject({ name: "Ada's workspace" });
    expect(me.body.workspace.id).toMatch(/^ws_/);

    // The setup token is spent.
    const eve = new Person(platform.url);
    expect((await eve.call("GET", `/shell/sign-up?setup=${setup}`)).body).toEqual({
      signUp: "closed",
    });
    expect((await eve.signUp("Eve", "eve@example.com", { setup })).status).toBe(403);
  });

  test("after that, sign-up needs an invitation", async () => {
    const { platform } = await withTwo();
    const eve = new Person(platform.url);
    expect((await eve.call("GET", "/shell/sign-up")).body).toEqual({ signUp: "closed" });
    const refused = await eve.signUp("Eve", "eve@example.com");
    expect(refused.status).toBe(403);
    expect(refused.body.error.name).toBe("Forbidden");
    expect((await eve.signIn("eve@example.com")).status).toBe(401);
    expect((await eve.signUp("Eve", "eve@example.com", { invitation: "made-up" })).status).toBe(
      403,
    );
  });

  test("of three sign-ups with the setup link at once, exactly one is made owner", async () => {
    const platform = await startPlatform();
    const results = await Promise.all(
      ["a", "b", "c"].map((name) =>
        new Person(platform.url).signUp(name, `${name}@example.com`, {
          setup: platform.setupToken!,
        }),
      ),
    );
    expect(results.map((result) => result.status).sort()).toEqual([200, 403, 403]);
    const owner = new Person(platform.url);
    const winner = ["a", "b", "c"][results.findIndex((r) => r.status === 200)]!;
    await owner.signIn(`${winner}@example.com`);
    expect((await owner.call("GET", "/shell/members")).body.members).toHaveLength(1);
  });

  test("a path that is not in plain form never reaches Better Auth", async () => {
    const { platform, bea } = await withTwo();
    const cookie = { cookie: bea.cookieHeader(), origin: platform.url, ...json };
    const body = JSON.stringify({
      name: "Mallory",
      email: "mal@example.com",
      password: "correct horse",
    });
    for (const path of [
      "/shell/auth/sign-out;/../sign-up/email",
      "/shell/auth/sign-in/email;/../update-user",
      "/shell/auth/sign-out;/../revoke-sessions",
      "/shell/auth/sign-out;",
      "/shell/auth/sign-out/../sign-up/email",
      "/shell/auth/sign-out/%2e%2e/sign-up/email",
      "/shell/auth//sign-up/email",
      "/shell/auth/sign-up\\email",
    ]) {
      const answer = await raw(platform.port, "POST", path, cookie, body);
      expect(answer.status, path).toBe(400);
      expect(answer.body.error.name, path).toBe("InvalidInput");
    }
    // Better Auth's other routes are not reachable in plain form either.
    for (const path of [
      "/shell/auth/update-user",
      "/shell/auth/revoke-sessions",
      "/shell/auth/get-session",
    ]) {
      expect((await raw(platform.port, "POST", path, cookie, body)).status, path).toBe(404);
    }
    const { body: list } = await bea.call("GET", "/shell/members");
    expect(list.members.map((m: { name: string }) => m.name)).toEqual(["Ada", "Bea"]);
  });
});

describe("invitations and members", () => {
  test("an invitation link works once, even for three people at once", async () => {
    const { platform, ada } = await withTwo();
    const { body: invitation } = await ada.call("POST", "/shell/invitations");
    expect(invitation.path).toBe(`/join/${invitation.token}`);
    const state = await new Person(platform.url).call(
      "GET",
      `/shell/sign-up?invitation=${invitation.token}`,
    );
    expect(state.body).toEqual({ signUp: "invitation", workspace: "Ada's workspace" });
    const results = await Promise.all(
      ["cy", "di", "ed"].map((name) =>
        new Person(platform.url).signUp(name, `${name}@example.com`, {
          invitation: invitation.token,
        }),
      ),
    );
    expect(results.map((result) => result.status).sort()).toEqual([200, 403, 403]);
    expect((await ada.call("GET", "/shell/members")).body.members).toHaveLength(3);
    const again = await new Person(platform.url).call(
      "GET",
      `/shell/sign-up?invitation=${invitation.token}`,
    );
    expect(again.body).toEqual({ signUp: "closed" });
  });

  test("every member sees who is in the workspace and their role", async () => {
    const { ada, bea } = await withTwo();
    for (const person of [ada, bea]) {
      const { body } = await person.call("GET", "/shell/members");
      expect(body.members.map((m: { name: string; role: string }) => [m.name, m.role])).toEqual([
        ["Ada", "owner"],
        ["Bea", "member"],
      ]);
    }
  });

  test("only the owner can invite and remove", async () => {
    const { ada, bea } = await withTwo();
    const adaId = (await ada.call("GET", "/shell/me")).body.me.id;
    const beaId = (await bea.call("GET", "/shell/me")).body.me.id;
    expect((await bea.call("POST", "/shell/invitations")).status).toBe(403);
    expect((await bea.call("DELETE", `/shell/members/${adaId}`)).status).toBe(403);
    expect((await bea.call("DELETE", `/shell/members/${beaId}`)).status).toBe(403);
    expect((await ada.call("DELETE", `/shell/members/${adaId}`)).status).toBe(400);
    expect((await ada.call("DELETE", "/shell/members/mem_nobody")).status).toBe(404);
    expect((await new Person(ada.url).call("POST", "/shell/invitations")).status).toBe(401);
  });

  test("removing a member ends all of their sessions and deletes the account", async () => {
    const { platform, ada, bea } = await withTwo();
    const second = await bea.another("bea@example.com");
    const beaId = (await bea.call("GET", "/shell/me")).body.me.id;
    expect(sessionsOf(platform.dataDir, beaId)).toBe(2);
    expect((await second.call("GET", "/shell/me")).status).toBe(200);

    expect((await ada.call("DELETE", `/shell/members/${beaId}`)).status).toBe(200);
    for (const browser of [bea, second]) {
      // Each of her sessions is told why, once; after that it is simply signed out.
      const next = await browser.call("GET", "/shell/members");
      expect(next.status).toBe(401);
      expect(next.body.error).toMatchObject({
        name: "Removed",
        message: "You were removed from Ada's workspace.",
      });
      const after = await browser.call("GET", "/shell/members");
      expect(after.status).toBe(401);
      expect(after.body.error.name).toBe("Unauthenticated");
    }
    expect(sessionsOf(platform.dataDir, beaId)).toBe(0);
    expect((await new Person(platform.url).signIn("bea@example.com")).status).toBe(401);
    const { body } = await ada.call("GET", "/shell/members");
    expect(body.members.map((m: { name: string }) => m.name)).toEqual(["Ada"]);
  });

  test("a restart keeps sessions, members and invitations", async () => {
    const { platform, ada } = await withTwo();
    const before = (await ada.call("GET", "/shell/members")).body;
    const { body: unused } = await ada.call("POST", "/shell/invitations");
    const { body: used } = await ada.call("POST", "/shell/invitations");
    expect(
      (await new Person(platform.url).signUp("Cy", "cy@example.com", { invitation: used.token }))
        .status,
    ).toBe(200);
    const withCy = (await ada.call("GET", "/shell/members")).body;
    expect(withCy.members).toHaveLength(before.members.length + 1);
    await platform.stop();

    const again = await startPlatform({ dataDir: platform.dataDir });
    expect(again.setupToken).toBeUndefined();
    const ada2 = new Person(again.url);
    ada2.cookies = ada.cookies; // the cookie from before the restart
    expect((await ada2.call("GET", "/shell/me")).body.me.role).toBe("owner");
    expect((await ada2.call("GET", "/shell/members")).body).toEqual(withCy);
    expect(
      (await new Person(again.url).signUp("Di", "di@example.com", { invitation: used.token }))
        .status,
    ).toBe(403);
    expect(
      (await new Person(again.url).signUp("Ed", "ed@example.com", { invitation: unused.token }))
        .status,
    ).toBe(200);
    expect((await new Person(again.url).signIn("bea@example.com")).status).toBe(200);
  });
});

describe("the guard", () => {
  test("a request that changes something must carry the shell's exact origin", async () => {
    const { platform, ada } = await withTwo();
    for (const origin of [
      null,
      "null",
      "http://evil.example",
      "http://127.0.0.1:1",
      `https://127.0.0.1:${platform.port}`,
      `http://localhost:${platform.port}`,
    ]) {
      const other = ada.from(origin);
      const invite = await other.call("POST", "/shell/invitations");
      expect(invite.status, String(origin)).toBe(403);
      expect(invite.body.error.message).toBe("Requests from other origins are refused.");
      expect((await other.call("POST", "/shell/auth/sign-out", {})).status).toBe(403);
      expect((await other.call("POST", "/shell/token", { app: "x" })).status).toBe(403);
      expect((await other.call("GET", "/shell/me")).status).toBe(200);
    }
    // On the localhost name, its own origin is the one that works.
    const viaLocalhost = await raw(platform.port, "POST", "/shell/invitations", {
      host: `localhost:${platform.port}`,
      origin: `http://localhost:${platform.port}`,
      cookie: ada.cookieHeader(),
    });
    expect(viaLocalhost.status).toBe(200);
  });

  test("another spelling of a shell route is not a way around the origin check", async () => {
    const { platform, ada } = await withTwo();
    const evil = { origin: "http://evil.example", cookie: ada.cookieHeader() };
    expect((await raw(platform.port, "POST", "/shell/invitations", evil)).status).toBe(403);
    for (const path of ["/SHELL/invitations", "/Shell/invitations"]) {
      // The router matches case-sensitively: these are no route at all.
      expect((await raw(platform.port, "POST", path, evil)).status, path).toBe(404);
    }
    // Under /shell/, an unknown route is still a shell route, origin check and all.
    expect((await raw(platform.port, "POST", "/shell/Invitations", evil)).status).toBe(403);
    for (const path of ["/%73hell/invitations", "/shell/%69nvitations", "/shell/auth/sign%2Dout"]) {
      // An escape of a character that needs none is refused before any route.
      expect((await raw(platform.port, "POST", path, evil)).status, path).toBe(400);
    }
    // The shell's own answers are never cached, on the route itself.
    expect(
      (await raw(platform.port, "GET", "/shell/me", { cookie: ada.cookieHeader() })).headers[
        "cache-control"
      ],
    ).toBe("no-store");
    const { body } = await ada.call("GET", "/shell/members");
    expect(body.members).toHaveLength(2);
  });

  test("every address of an app in the shell is the shell's page", async () => {
    const { platform } = await withTwo();
    for (const path of ["/a/hello/report", "/a/hello/report.v2", "/a/hello/x.svg"]) {
      const page = await raw(platform.port, "GET", path, { accept: "text/html" });
      expect(page.status, path).toBe(200);
      expect(page.body.text).toContain('<div id="root">');
      expect(page.headers["content-security-policy"]).toBe(
        "frame-src 'self'; frame-ancestors 'none'",
      );
      expect(page.headers["cross-origin-opener-policy"]).toBe("same-origin");
    }
  });

  test("a refused sign-up says nothing about which emails have accounts", async () => {
    const { platform } = await withTwo();
    const known = await new Person(platform.url).signUp("X", "bea@example.com");
    const unknown = await new Person(platform.url).signUp("X", "nobody@example.com");
    expect(known.status).toBe(403);
    expect(known.body).toEqual(unknown.body);
    const badLink = await new Person(platform.url).signUp("X", "bea@example.com", {
      invitation: "made-up",
    });
    const badLink2 = await new Person(platform.url).signUp("X", "nobody@example.com", {
      invitation: "made-up",
    });
    expect(badLink.body).toEqual(badLink2.body);
  });

  test("one person's wrong passwords do not lock another out", async () => {
    const { platform } = await withTwo();
    for (let i = 0; i < 11; i++)
      await new Person(platform.url).signIn("ada@example.com", `wrong ${i}`);
    expect((await new Person(platform.url).signIn("ada@example.com")).status).toBe(429);
    expect((await new Person(platform.url).signIn("bea@example.com")).status).toBe(200);
  });

  test("only the loopback names, BB_BOX_URL's host and BB_BOX_HOSTS are answered", async () => {
    const platform = await startPlatform({
      env: { BB_BOX_URL: "https://bb.example", BB_BOX_HOSTS: "bee.tailnet.example" },
    });
    const at = (host: string, path = "/shell/sign-up") => raw(platform.port, "GET", path, { host });
    expect((await at(`evil.example:${platform.port}`)).status).toBe(403);
    expect((await at(`evil.example:${platform.port}`, "/")).status).toBe(403);
    expect((await at(`127.0.0.1:${platform.port}`)).status).toBe(200);
    expect((await at(`localhost:${platform.port}`)).status).toBe(200);
    expect((await at("bb.example")).status).toBe(200);
    expect((await at("bee.tailnet.example")).status).toBe(200);
    // There, the shell's origin is https, as BB_BOX_URL says.
    const signUp = (origin: string) =>
      raw(
        platform.port,
        "POST",
        "/shell/auth/sign-up/email",
        { host: "bb.example", origin, "bb-setup": platform.setupToken!, ...json },
        JSON.stringify({ name: "Ada", email: "ada@example.com", password: "correct horse" }),
      );
    expect((await signUp("http://bb.example")).status).toBe(403);
    const ok = await signUp("https://bb.example");
    expect(ok.status).toBe(200);
    // And the cookie is Secure, because the public address is https.
    expect(String(ok.headers["set-cookie"])).toMatch(/Secure/);
  });

  test("password guessing is limited by the socket's address, not X-Forwarded-For", async () => {
    const { platform } = await withTwo();
    const statuses: number[] = [];
    for (let i = 0; i < 14; i++) {
      const answer = await raw(
        platform.port,
        "POST",
        "/shell/auth/sign-in/email",
        { origin: platform.url, "x-forwarded-for": `10.0.0.${i}`, ...json },
        JSON.stringify({ email: "ada@example.com", password: `wrong ${i}` }),
      );
      statuses.push(answer.status);
    }
    expect(statuses).toContain(429);
    expect(statuses.filter((status) => status === 401).length).toBeLessThanOrEqual(10);
  });

  test("behind a proxy the platform is told to trust, sign-ins count the address it saw", async () => {
    const { platform } = await withTwo({ env: { BB_BOX_TRUST_PROXY: "1" } });
    const signIn = (from: string, password: string) =>
      raw(
        platform.port,
        "POST",
        "/shell/auth/sign-in/email",
        { origin: platform.url, "x-forwarded-for": from, ...json },
        JSON.stringify({ email: "ada@example.com", password }),
      );
    for (let i = 0; i < 10; i++) expect((await signIn("192.0.2.7", `wrong ${i}`)).status).toBe(401);
    expect((await signIn("192.0.2.7", "correct horse")).status).toBe(429);
    // Someone else behind the same proxy, for the same email, still has their own allowance.
    expect((await signIn("198.51.100.9", "correct horse")).status).toBe(200);
  });

  test("bodies over 64 KB are refused, and shell answers are never cached", async () => {
    const { ada } = await withTwo();
    const big = JSON.stringify({ email: "ada@example.com", password: "x".repeat(70 * 1024) });
    const tooBig = await ada.call("POST", "/shell/auth/sign-in/email", big);
    expect(tooBig.status).toBe(400);
    expect((await ada.call("POST", "/shell/token", big)).status).toBe(400);
    const me = await ada.call("GET", "/shell/me");
    expect(me.response.headers.get("cache-control")).toBe("no-store");
  });

  test("a session Better Auth extends sends its new cookie back", async () => {
    const { platform, ada } = await withTwo();
    const adaId = (await ada.call("GET", "/shell/me")).body.me.id;
    expect((await ada.call("GET", "/shell/me")).response.headers.getSetCookie()).toEqual([]);
    // Make the session old enough for Better Auth to extend it (it does so after a day).
    const db = new DatabaseSync(join(platform.dataDir, "platform.sqlite"), { timeout: 5000 });
    const soon = new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString();
    db.prepare(`update session set expiresAt = ? where userId = ?`).run(soon, adaId);
    db.close();
    const me = await ada.call("GET", "/shell/me");
    expect(me.status).toBe(200);
    expect(me.response.headers.getSetCookie().join("\n")).toMatch(
      /bb-box\.session_token=.*Max-Age=604800/,
    );
  });
});

describe("the data directory", () => {
  test("files are private even when the directory was there before", async () => {
    const dataDir = join(tempDir("perm"), "data");
    mkdirSync(dataDir, { mode: 0o755 });
    chmodSync(dataDir, 0o755);
    const platform = await startPlatform({ dataDir });
    await new Person(platform.url).signUp("Ada", "ada@example.com", {
      setup: platform.setupToken!,
    });
    expect(statSync(dataDir).mode & 0o777).toBe(0o700);
    for (const file of ["platform.sqlite", "auth-secret", "signing-key.json"]) {
      expect(statSync(join(dataDir, file)).mode & 0o777, file).toBe(0o600);
    }
  });

  test("an empty auth-secret stops the platform with a reason", async () => {
    const dataDir = tempDir("secret");
    writeFileSync(join(dataDir, "auth-secret"), "");
    await expect(startPlatform({ dataDir })).rejects.toThrow(/auth-secret holds no usable secret/);
  });
});
