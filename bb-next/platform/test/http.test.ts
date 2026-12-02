import { afterEach, describe, expect, test } from "vitest";
import { Person, type Running, startPlatform } from "./platform.ts";

let running: Array<Running> = [];
const start = async (dataDir?: string) => {
  const platform = await startPlatform(dataDir);
  running.push(platform);
  return platform;
};
afterEach(async () => {
  await Promise.all(running.map((platform) => platform.stop()));
  running = [];
});

/** A platform with an owner (Ada) and a member (Bea) who joined by a link. */
const withTwo = async () => {
  const platform = await start();
  const ada = new Person(platform.url);
  expect((await ada.signUp("Ada", "ada@example.com")).status).toBe(200);
  const { body: invitation } = await ada.call("POST", "/shell/invitations");
  const bea = new Person(platform.url);
  expect((await bea.signUp("Bea", "bea@example.com", invitation.token)).status).toBe(200);
  return { platform, ada, bea };
};

describe("sign-up", () => {
  test("the first person to sign up becomes the owner of a new workspace", async () => {
    const platform = await start();
    const ada = new Person(platform.url);
    expect((await ada.call("GET", "/shell/sign-up")).body).toEqual({ signUp: "first-run" });
    expect((await ada.call("GET", "/shell/me")).status).toBe(401);

    const signUp = await ada.signUp("Ada", "ada@example.com");
    expect(signUp.status).toBe(200);
    expect(signUp.body.token).toBeUndefined();
    const cookie = signUp.response.headers.getSetCookie().join("\n");
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);

    const me = await ada.call("GET", "/shell/me");
    expect(me.status).toBe(200);
    expect(me.body.me).toMatchObject({ name: "Ada", email: "ada@example.com", role: "owner" });
    expect(me.body.me.id).toMatch(/^mem_/);
    expect(me.body.workspace.id).toMatch(/^ws_/);
    expect(me.body.workspace.name).toBe("Ada's workspace");
  });

  test("after that, sign-up without an invitation is refused", async () => {
    const platform = await start();
    await new Person(platform.url).signUp("Ada", "ada@example.com");
    const eve = new Person(platform.url);
    expect((await eve.call("GET", "/shell/sign-up")).body).toEqual({ signUp: "closed" });
    const refused = await eve.signUp("Eve", "eve@example.com");
    expect(refused.status).toBe(403);
    expect(refused.body.error.name).toBe("Forbidden");
    expect((await eve.signIn("eve@example.com")).status).toBe(401);
    expect((await eve.signUp("Eve", "eve@example.com", "made-up")).status).toBe(403);
  });

  test("two first sign-ups at once make one owner", async () => {
    const platform = await start();
    const results = await Promise.all(
      ["a", "b", "c"].map((name) => new Person(platform.url).signUp(name, `${name}@example.com`)),
    );
    expect(results.map((result) => result.status).sort()).toEqual([200, 403, 403]);
  });
});

describe("invitations and members", () => {
  test("an invitation link works once", async () => {
    const platform = await start();
    const ada = new Person(platform.url);
    await ada.signUp("Ada", "ada@example.com");
    const { status, body: invitation } = await ada.call("POST", "/shell/invitations");
    expect(status).toBe(200);
    expect(invitation.path).toBe(`/join/${invitation.token}`);

    const bea = new Person(platform.url);
    const state = await bea.call("GET", `/shell/sign-up?invitation=${invitation.token}`);
    expect(state.body).toEqual({ signUp: "invitation", workspace: "Ada's workspace" });
    expect((await bea.signUp("Bea", "bea@example.com", invitation.token)).status).toBe(200);
    expect((await bea.call("GET", "/shell/me")).body.me.role).toBe("member");

    const cy = new Person(platform.url);
    const again = await cy.call("GET", `/shell/sign-up?invitation=${invitation.token}`);
    expect(again.body).toEqual({ signUp: "closed" });
    expect((await cy.signUp("Cy", "cy@example.com", invitation.token)).status).toBe(403);
  });

  test("every member sees who is in the workspace and their role", async () => {
    const { ada, bea } = await withTwo();
    for (const person of [ada, bea]) {
      const { status, body } = await person.call("GET", "/shell/members");
      expect(status).toBe(200);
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

  test("a removed member's next request is refused", async () => {
    const { ada, bea } = await withTwo();
    const beaId = (await bea.call("GET", "/shell/me")).body.me.id;
    expect((await ada.call("DELETE", `/shell/members/${beaId}`)).status).toBe(200);

    const next = await bea.call("GET", "/shell/members");
    expect(next.status).toBe(401);
    expect(next.body.error.name).toBe("Unauthenticated");
    expect((await bea.call("GET", "/shell/me")).status).toBe(401);
    expect((await bea.signIn("bea@example.com")).status).toBe(401);
    const { body } = await ada.call("GET", "/shell/members");
    expect(body.members.map((m: { name: string }) => m.name)).toEqual(["Ada"]);
  });
});

describe("the platform", () => {
  test("a restart on the same data directory keeps everything", async () => {
    const { platform, ada } = await withTwo();
    const before = (await ada.call("GET", "/shell/members")).body;
    await platform.stop();

    const again = await start(platform.dataDir);
    const ada2 = new Person(again.url);
    expect((await ada2.signIn("ada@example.com")).status).toBe(200);
    expect((await ada2.call("GET", "/shell/me")).body.me.role).toBe("owner");
    expect((await ada2.call("GET", "/shell/members")).body).toEqual(before);
    expect((await ada2.call("GET", "/shell/sign-up")).body).toEqual({ signUp: "closed" });
    const bea2 = new Person(again.url);
    expect((await bea2.signIn("bea@example.com")).status).toBe(200);
    expect((await bea2.call("GET", "/shell/me")).body.me.role).toBe("member");
  });

  test("requests that change something must come from the platform's own origin", async () => {
    const platform = await start();
    const ada = new Person(platform.url);
    await ada.signUp("Ada", "ada@example.com");
    for (const origin of [null, "null", "http://evil.example", "http://127.0.0.1:1"]) {
      const other = ada.from(origin);
      const invite = await other.call("POST", "/shell/invitations");
      expect(invite.status).toBe(403);
      expect(invite.body.error.message).toBe("Requests from other origins are refused.");
      expect((await other.call("POST", "/shell/auth/sign-out", {})).status).toBe(403);
      // Reading is not refused by origin; the cookie alone decides.
      expect((await other.call("GET", "/shell/me")).status).toBe(200);
    }
    expect((await ada.call("POST", "/shell/invitations")).status).toBe(200);
  });

  test("anything else under /shell is a JSON 404, and other paths are the shell's page", async () => {
    const platform = await start();
    const person = new Person(platform.url);
    expect((await person.call("GET", "/shell/auth/list-sessions")).status).toBe(404);
    expect((await person.call("POST", "/shell/auth/update-user", {})).status).toBe(404);
    for (const path of ["/", "/join/abc"]) {
      const page = await fetch(platform.url + path, { headers: { accept: "text/html" } });
      expect(page.status).toBe(200);
      expect(await page.text()).toContain('<div id="root">');
    }
    expect((await fetch(`${platform.url}/assets/missing.js`)).status).toBe(404);
  });
});
