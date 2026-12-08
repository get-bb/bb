/** These calls observe the same owner and member. The one invitation created is never
 * consumed. Destructive membership, session, sign-up and lockout tests keep fresh fixtures. */
import { afterAll, beforeAll, expect, test } from "vitest";
import { cleanUp, Person, raw, withTwo } from "./platform.ts";
let two: Awaited<ReturnType<typeof withTwo>>;
beforeAll(async () => {
  two = await withTwo();
});
afterAll(cleanUp);
test("every member sees who is in the workspace and their role", async () => {
  const { ada, bea } = two;
  for (const person of [ada, bea]) {
    const { body } = await person.call("GET", "/shell/members");
    expect(
      body.members.map((m: { name: string; role: string }) => [m.name, m.role]),
    ).toEqual([
      ["Ada", "owner"],
      ["Bea", "member"],
    ]);
  }
});

test("only the owner can invite and remove", async () => {
  const { ada, bea } = two;
  const adaId = (await ada.call("GET", "/shell/me")).body.me.id;
  const beaId = (await bea.call("GET", "/shell/me")).body.me.id;
  expect((await bea.call("POST", "/shell/invitations")).status).toBe(403);
  expect((await bea.call("DELETE", `/shell/members/${adaId}`)).status).toBe(
    403,
  );
  expect((await bea.call("DELETE", `/shell/members/${beaId}`)).status).toBe(
    403,
  );
  expect((await ada.call("DELETE", `/shell/members/${adaId}`)).status).toBe(
    400,
  );
  expect((await ada.call("DELETE", "/shell/members/mem_nobody")).status).toBe(
    404,
  );
  expect(
    (await new Person(ada.url).call("POST", "/shell/invitations")).status,
  ).toBe(401);
});

test("a request that changes something must carry the shell's exact origin", async () => {
  const { platform, ada } = two;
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
    expect(invite.body.error.message).toBe(
      "Requests from other origins are refused.",
    );
    expect((await other.call("POST", "/shell/auth/sign-out", {})).status).toBe(
      403,
    );
    expect(
      (await other.call("POST", "/shell/token", { app: "x" })).status,
    ).toBe(403);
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
  const { platform, ada } = two;
  const evil = { origin: "http://evil.example", cookie: ada.cookieHeader() };
  expect(
    (await raw(platform.port, "POST", "/shell/invitations", evil)).status,
  ).toBe(403);
  for (const path of ["/SHELL/invitations", "/Shell/invitations"]) {
    // The router matches case-sensitively: these are no route at all.
    expect((await raw(platform.port, "POST", path, evil)).status, path).toBe(
      404,
    );
  }
  // Under /shell/, an unknown route is still a shell route, origin check and all.
  expect(
    (await raw(platform.port, "POST", "/shell/Invitations", evil)).status,
  ).toBe(403);
  for (const path of [
    "/%73hell/invitations",
    "/shell/%69nvitations",
    "/shell/auth/sign%2Dout",
  ]) {
    // An escape of a character that needs none is refused before any route.
    expect((await raw(platform.port, "POST", path, evil)).status, path).toBe(
      400,
    );
  }
  // The shell's own answers are never cached, on the route itself.
  expect(
    (
      await raw(platform.port, "GET", "/shell/me", {
        cookie: ada.cookieHeader(),
      })
    ).headers["cache-control"],
  ).toBe("no-store");
  const { body } = await ada.call("GET", "/shell/members");
  expect(body.members).toHaveLength(2);
});

test("every address of an app in the shell is the shell's page", async () => {
  const { platform } = two;
  for (const path of [
    "/a/hello/report",
    "/a/hello/report.v2",
    "/a/hello/x.svg",
  ]) {
    const page = await raw(platform.port, "GET", path, { accept: "text/html" });
    expect(page.status, path).toBe(200);
    expect(page.body.text).toContain('<div id="root">');
    expect(page.headers["content-security-policy"]).toBe(
      "frame-src 'self'; frame-ancestors 'none'",
    );
    expect(page.headers["cross-origin-opener-policy"]).toBe("same-origin");
  }
});

test("bodies over 64 KB are refused, and shell answers are never cached", async () => {
  const { ada } = two;
  const big = JSON.stringify({
    email: "ada@example.com",
    password: "x".repeat(70 * 1024),
  });
  const tooBig = await ada.call("POST", "/shell/auth/sign-in/email", big);
  expect(tooBig.status).toBe(400);
  expect((await ada.call("POST", "/shell/token", big)).status).toBe(400);
  const me = await ada.call("GET", "/shell/me");
  expect(me.response.headers.get("cache-control")).toBe("no-store");
});
