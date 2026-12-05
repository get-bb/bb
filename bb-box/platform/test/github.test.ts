/**
 * Signing in with GitHub, against the real platform and a stand-in for GitHub (github.ts): who
 * may make an account that way (the same rules as with a password), who a person is (their
 * GitHub user id, never their email), connecting and disconnecting GitHub, and the trip's state.
 */
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { refusalFor } from "../src/gate.ts";
import { refusals } from "../src/refusals.ts";
import { readSettings } from "../src/settings.ts";
import { type GitHubUser, type StandIn, standInGitHub } from "./github.ts";
import { cleanUp, Person, type Running, startPlatform } from "./platform.ts";

let github: StandIn;
beforeAll(async () => {
  github = await standInGitHub();
});
afterAll(async () => {
  await github.close();
});
afterEach(cleanUp);

let nextId = 5000;
/** A GitHub account with one verified, primary email, unless given others. */
const account = (
  login: string,
  emails: GitHubUser["emails"] = [
    { email: `${login}@users.example`, primary: true, verified: true },
  ],
  name: string | null = null,
) => {
  const user = { id: nextId++, login, name, emails };
  github.add(user);
  return user;
};

/** A platform that offers GitHub, with Ada (by password) as its owner when `owner`. */
const start = async (owner = true) => {
  const platform = await startPlatform({ github });
  const ada = new Person(platform.url);
  if (owner) {
    const made = await ada.signUp("Ada", "ada@example.com", {
      setup: platform.setupToken!,
    });
    expect(made.status).toBe(200);
  }
  return { platform, ada };
};

const invite = async (owner: Person) =>
  (await owner.call("POST", "/shell/invitations")).body.token as string;

type Kind = "sign-in" | "link";

/** Starts a trip to GitHub as `person`: GitHub's address to send the browser to. */
const begin = async (
  person: Person,
  kind: Kind = "sign-in",
  link: { setup?: string; invitation?: string } = {},
) => {
  const started = await person.call(
    "POST",
    `/shell/auth/${kind}/github`,
    undefined,
    {
      ...(link.setup === undefined ? {} : { "bb-setup": link.setup }),
      ...(link.invitation === undefined
        ? {}
        : { "bb-invitation": link.invitation }),
    },
  );
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  return started.body.url as string;
};

/** The browser's return from GitHub to `address`: where the platform sends it on to. */
const back = async (person: Person, address: string) => {
  const response = await fetch(address, {
    redirect: "manual",
    headers: person.cookies.size > 0 ? { cookie: person.cookieHeader() } : {},
  });
  person.keep(response);
  expect(response.status).toBe(302);
  return {
    location: response.headers.get("location"),
    setCookies: response.headers.getSetCookie(),
  };
};

/** The whole trip, signed in to GitHub as `login` and pressing Authorize there. */
const trip = async (
  person: Person,
  login: string,
  kind: Kind = "sign-in",
  link: { setup?: string; invitation?: string } = {},
) => {
  github.as(login);
  const url = await begin(person, kind, link);
  return back(person, github.approve(url));
};

const rows = (platform: Running) => {
  const db = new DatabaseSync(join(platform.dataDir, "platform.sqlite"), {
    readOnly: true,
  });
  try {
    const count = (table: string) =>
      (
        db.prepare(`select count(*) as n from "${table}"`).get() as {
          n: number;
        }
      ).n;
    return {
      users: count("user"),
      accounts: count("account"),
      sessions: count("session"),
      github: db
        .prepare(
          `select userId, accountId, login from account where providerId = 'github' order by userId`,
        )
        .all() as Array<{ userId: string; accountId: string; login: string }>,
      verifications: (
        db.prepare("select value from verification").all() as Array<{
          value: string;
        }>
      ).map((row) => row.value),
    };
  } finally {
    db.close();
  }
};

const unusedInvitations = (platform: Running) => {
  const db = new DatabaseSync(join(platform.dataDir, "platform.sqlite"), {
    readOnly: true,
  });
  try {
    return (
      db
        .prepare("select count(*) as n from invitation where used_at is null")
        .get() as { n: number }
    ).n;
  } finally {
    db.close();
  }
};

const me = async (person: Person) => {
  const answer = await person.call("GET", "/shell/me");
  return answer.status === 200 ? answer.body.me : undefined;
};

describe("settings", () => {
  test("the client id and secret come both or neither, and neither leaves GitHub off", () => {
    expect(() =>
      readSettings([], { BB_BOX_GITHUB_CLIENT_ID: "Iv1.abc" }),
    ).toThrow(
      "Sign-in with GitHub needs both BB_BOX_GITHUB_CLIENT_ID and BB_BOX_GITHUB_CLIENT_SECRET, from the same GitHub OAuth app; only the client id is set.",
    );
    expect(() =>
      readSettings([], { BB_BOX_GITHUB_CLIENT_SECRET: "secret" }),
    ).toThrow("only the secret is set.");
    expect(readSettings([], {}).github).toBeUndefined();
    expect(
      readSettings([], {
        BB_BOX_GITHUB_CLIENT_ID: "Iv1.abc",
        BB_BOX_GITHUB_CLIENT_SECRET: "secret",
      }).github,
    ).toEqual({ clientId: "Iv1.abc", clientSecret: "secret" });
  });

  test("one alone is refused at start, with the sentence and nothing else", async () => {
    await expect(
      startPlatform({ env: { BB_BOX_GITHUB_CLIENT_SECRET: "secret" } }),
    ).rejects.toThrow(
      /Sign-in with GitHub needs both BB_BOX_GITHUB_CLIENT_ID and BB_BOX_GITHUB_CLIENT_SECRET.*only the secret is set\.\n/,
    );
  });

  test("the start prints the callback address to register on GitHub; without GitHub, its routes are not there and the card offers nothing", async () => {
    const { platform, ada } = await start(false);
    expect(platform.output()).toContain(
      `Sign-in with GitHub is on: its OAuth app's callback address must be ${platform.url}/shell/auth/callback/github\n`,
    );
    expect((await ada.call("GET", "/shell/sign-up")).body).toEqual({
      signUp: "needs-setup",
      github: true,
    });

    const plain = await startPlatform();
    expect(plain.output()).not.toContain("GitHub");
    const someone = new Person(plain.url);
    expect((await someone.call("GET", "/shell/sign-up")).body).toEqual({
      signUp: "needs-setup",
      github: false,
    });
    for (const [method, path] of [
      ["POST", "/shell/auth/sign-in/github"],
      ["POST", "/shell/auth/link/github"],
      ["GET", "/shell/auth/callback/github?code=x&state=y"],
      // Better Auth's own, never reachable.
      ["POST", "/shell/auth/sign-in/social"],
      ["POST", "/shell/auth/link-social"],
      ["POST", "/shell/auth/unlink-account"],
      ["GET", "/shell/auth/list-accounts"],
    ] as const) {
      expect((await someone.call(method, path)).status, path).toBe(404);
    }
  });
});

test("a data folder from before GitHub takes it at the next start: the column it needs is added, and the owner signs in with a password and connects GitHub", async () => {
  const platform = await startPlatform({ hold: true });
  const ada = new Person(platform.url);
  await ada.signUp("Ada", "ada@example.com", { setup: platform.setupToken! });
  await platform.stop();
  // As it was before: no column for the GitHub login.
  const db = new DatabaseSync(join(platform.dataDir, "platform.sqlite"));
  db.exec("alter table account drop column login");
  db.close();
  const again = await startPlatform({
    github,
    dataDir: platform.dataDir,
    port: platform.port,
  });
  const back = new Person(again.url);
  expect((await back.signIn("ada@example.com")).status).toBe(200);
  account("ada-later");
  expect((await trip(back, "ada-later", "link")).location).toBe(
    `${again.url}/settings/sign-in`,
  );
  expect((await back.call("GET", "/shell/ways-in")).body).toMatchObject({
    password: true,
    github: { login: "ada-later" },
  });
});

describe("who gets in", () => {
  test("with the setup link, the first person through GitHub becomes the owner, by their GitHub user id", async () => {
    const { platform, ada: person } = await start(false);
    const octo = account(
      "octo-ada",
      [
        { email: "old@users.example", primary: false, verified: true },
        { email: "ada@users.example", primary: true, verified: true },
      ],
      "Ada Lovelace",
    );
    const setup = platform.setupToken!;
    const { location, setCookies } = await trip(person, "octo-ada", "sign-in", {
      setup,
    });
    expect(location).toBe(`${platform.url}/`);
    // The session cookie is as a password's: HttpOnly, SameSite=Lax, not Secure on http.
    const session = setCookies.find((line) =>
      line.startsWith("bb-box.session_token="),
    )!;
    expect(session).toMatch(/HttpOnly/);
    expect(session).toMatch(/SameSite=Lax/);
    expect(session).not.toMatch(/Secure/);
    expect(await me(person)).toMatchObject({
      name: "Ada Lovelace",
      email: "ada@users.example",
      role: "owner",
    });
    const id = (await me(person)).id;
    expect(rows(platform).github).toEqual([
      { userId: id, accountId: String(octo.id), login: "octo-ada" },
    ]);
    expect((await person.call("GET", "/shell/ways-in")).body).toEqual({
      password: false,
      github: { login: "octo-ada" },
      githubOffered: true,
    });
    // The setup link is spent, by GitHub as by a password.
    expect(
      (
        await new Person(platform.url).call(
          "GET",
          `/shell/sign-up?setup=${setup}`,
        )
      ).body.signUp,
    ).toBe("closed");
    expect(
      (
        await new Person(platform.url).signUp("Eve", "eve@example.com", {
          setup,
        })
      ).status,
    ).toBe(403);
  });

  test("with an invitation link, a member; the invitation works once", async () => {
    const { platform, ada } = await start();
    account("bea-gh", undefined, "Bea");
    account("cal-gh");
    const invitation = await invite(ada);
    const bea = new Person(platform.url);
    expect(
      (await trip(bea, "bea-gh", "sign-in", { invitation })).location,
    ).toBe(`${platform.url}/`);
    expect(await me(bea)).toMatchObject({
      name: "Bea",
      email: "bea-gh@users.example",
      role: "member",
    });
    expect(unusedInvitations(platform)).toBe(0);
    // The same link again, by GitHub or by password: used.
    const before = rows(platform);
    const cal = new Person(platform.url);
    expect(
      (await trip(cal, "cal-gh", "sign-in", { invitation })).location,
    ).toBe(`${platform.url}/?github=invitation_used`);
    expect(await me(cal)).toBeUndefined();
    expect(
      (await cal.signUp("Cal", "cal@example.com", { invitation })).status,
    ).toBe(403);
    expect(rows(platform).users).toBe(before.users);
  });

  test("with neither, a GitHub account nobody here has is refused with a sign-up's sentence, and leaves no account, half-account or session", async () => {
    const { platform, ada } = await start(false);
    account("early");
    // No owner yet, and no setup link.
    const early = new Person(platform.url);
    const before = rows(platform);
    expect((await trip(early, "early")).location).toBe(
      `${platform.url}/?github=needs_setup`,
    );
    expect(refusals.needs_setup).toBe(refusalFor(false, undefined));
    // A setup token that is not the one: the same.
    expect(
      (await trip(early, "early", "sign-in", { setup: "guess" })).location,
    ).toBe(`${platform.url}/?github=needs_setup`);
    expect(rows(platform)).toMatchObject({
      users: before.users,
      accounts: before.accounts,
      sessions: before.sessions,
    });

    await ada.signUp("Ada", "ada@example.com", { setup: platform.setupToken! });
    account("stranger");
    const stranger = new Person(platform.url);
    const after = rows(platform);
    const { location, setCookies } = await trip(stranger, "stranger");
    expect(location).toBe(`${platform.url}/?github=needs_invitation`);
    expect(refusals.needs_invitation).toBe(refusalFor(true, undefined));
    expect(
      setCookies.some(
        (line) => line.includes("session_token=") && !/Max-Age=0/.test(line),
      ),
    ).toBe(false);
    expect(await me(stranger)).toBeUndefined();
    expect(rows(platform)).toMatchObject({
      users: after.users,
      accounts: after.accounts,
      sessions: after.sessions,
      github: [],
    });
  });

  test("a returning person is signed in, by their GitHub user id, whatever their login, name and email have become", async () => {
    const { platform, ada } = await start();
    const bea = account("bea-gh");
    const invitation = await invite(ada);
    const first = new Person(platform.url);
    await trip(first, "bea-gh", "sign-in", { invitation });
    const { id } = await me(first);

    // Signed out, then back with no link.
    await first.call("POST", "/shell/auth/sign-out", {});
    expect(await me(first)).toBeUndefined();
    expect((await trip(first, "bea-gh")).location).toBe(`${platform.url}/`);
    expect((await me(first)).id).toBe(id);

    // Renamed on GitHub, with another email: the same person here.
    github.add({
      id: bea.id,
      login: "bea-renamed",
      emails: [
        { email: "bea@elsewhere.example", primary: true, verified: true },
      ],
    });
    const later = new Person(platform.url);
    expect((await trip(later, "bea-renamed")).location).toBe(
      `${platform.url}/`,
    );
    expect(await me(later)).toMatchObject({ id, role: "member" });
    // Another GitHub account with Bea's old email is not Bea.
    account("bea-impostor", [
      { email: "bea-gh@users.example", primary: true, verified: true },
    ]);
    const impostor = new Person(platform.url);
    expect(
      (
        await trip(impostor, "bea-impostor", "sign-in", {
          invitation: await invite(ada),
        })
      ).location,
    ).toBe(`${platform.url}/?github=email_taken`);
    expect(await me(impostor)).toBeUndefined();
  });
});

describe("who a person is", () => {
  test("a GitHub account whose email is a password account's is refused, never joined to it, and spends no invitation", async () => {
    const { platform, ada } = await start();
    // Someone made a password account with this address first.
    const invitation = await invite(ada);
    const squatter = new Person(platform.url);
    await squatter.signUp("Not Dee", "dee@example.com", { invitation });
    account("dee-gh", [
      { email: "Dee@Example.com", primary: true, verified: true },
    ]);
    const second = await invite(ada);
    const dee = new Person(platform.url);
    const before = rows(platform);
    expect(
      (await trip(dee, "dee-gh", "sign-in", { invitation: second })).location,
    ).toBe(`${platform.url}/?github=email_taken`);
    expect(refusals.email_taken).toBe(
      "An account here already has the email of this GitHub account. Sign in with its password, then connect GitHub in Settings.",
    );
    expect(await me(dee)).toBeUndefined();
    expect(rows(platform)).toMatchObject({
      users: before.users,
      accounts: before.accounts,
      sessions: before.sessions,
      github: [],
    });
    expect(unusedInvitations(platform)).toBe(1);
    // Ada's own address, likewise: Ada's account is not handed to whoever has it on GitHub.
    account("not-ada", [
      { email: "ada@example.com", primary: true, verified: true },
    ]);
    expect(
      (
        await trip(new Person(platform.url), "not-ada", "sign-in", {
          invitation: second,
        })
      ).location,
    ).toBe(`${platform.url}/?github=email_taken`);
  });

  test("with no verified email on GitHub, no account is made (the link is not spent), but GitHub can be connected to an account and then signs in to it", async () => {
    const { platform, ada } = await start();
    account("unverified", [
      { email: "maybe@users.example", primary: true, verified: false },
    ]);
    const invitation = await invite(ada);
    const someone = new Person(platform.url);
    const before = rows(platform);
    expect(
      (await trip(someone, "unverified", "sign-in", { invitation })).location,
    ).toBe(`${platform.url}/?github=no_verified_email`);
    expect(rows(platform).users).toBe(before.users);
    expect(unusedInvitations(platform)).toBe(1);

    // A password account connects it in Settings, and signs in with it after.
    const eli = new Person(platform.url);
    await eli.signUp("Eli", "eli@example.com", { invitation });
    expect((await trip(eli, "unverified", "link")).location).toBe(
      `${platform.url}/settings/sign-in`,
    );
    const elsewhere = new Person(platform.url);
    expect((await trip(elsewhere, "unverified")).location).toBe(
      `${platform.url}/`,
    );
    expect(await me(elsewhere)).toMatchObject({
      name: "Eli",
      email: "eli@example.com",
    });
  });
});

describe("Settings", () => {
  test("a person connects GitHub, signs in with it, and disconnects it while a password is left; it cannot be connected to a second person", async () => {
    const { platform, ada } = await start();
    account("ada-gh");
    expect((await ada.call("GET", "/shell/ways-in")).body).toEqual({
      password: true,
      github: null,
      githubOffered: true,
    });
    // Connecting needs a session.
    expect(
      (await new Person(platform.url).call("POST", "/shell/auth/link/github"))
        .status,
    ).toBe(401);
    expect((await trip(ada, "ada-gh", "link")).location).toBe(
      `${platform.url}/settings/sign-in`,
    );
    expect((await ada.call("GET", "/shell/ways-in")).body).toMatchObject({
      password: true,
      github: { login: "ada-gh" },
    });
    // Ada's email did not change, and GitHub signs her in.
    const elsewhere = new Person(platform.url);
    await trip(elsewhere, "ada-gh");
    expect(await me(elsewhere)).toMatchObject({
      email: "ada@example.com",
      role: "owner",
    });

    // Bea cannot connect Ada's GitHub to her own account.
    const invitation = await invite(ada);
    const bea = new Person(platform.url);
    await bea.signUp("Bea", "bea@example.com", { invitation });
    expect((await trip(bea, "ada-gh", "link")).location).toBe(
      `${platform.url}/settings/sign-in?github=github_taken`,
    );
    expect((await bea.call("GET", "/shell/ways-in")).body.github).toBeNull();

    // Disconnected: a password is left. From then on that GitHub account is nobody's here.
    const gone = await ada.call("DELETE", "/shell/ways-in/github");
    expect(gone.status).toBe(200);
    expect(gone.body).toEqual({ password: true, github: null });
    expect(
      (await ada.call("DELETE", "/shell/ways-in/github")).body.error.message,
    ).toBe("No GitHub account is connected.");
    expect((await trip(new Person(platform.url), "ada-gh")).location).toBe(
      `${platform.url}/?github=needs_invitation`,
    );
  });

  test("GitHub is not disconnected when it is the only way in", async () => {
    const { platform, ada } = await start();
    account("only-gh");
    const invitation = await invite(ada);
    const fay = new Person(platform.url);
    await trip(fay, "only-gh", "sign-in", { invitation });
    const refused = await fay.call("DELETE", "/shell/ways-in/github");
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toBe(
      "GitHub is the only way you sign in here, so it stays connected.",
    );
    expect((await fay.call("GET", "/shell/ways-in")).body).toMatchObject({
      password: false,
      github: { login: "only-gh" },
    });
  });
});

describe("what must still hold", () => {
  test("a removed member cannot come back through GitHub", async () => {
    const { platform, ada } = await start();
    account("gone-gh");
    const invitation = await invite(ada);
    const gus = new Person(platform.url);
    await trip(gus, "gone-gh", "sign-in", { invitation });
    const { id } = await me(gus);
    expect((await ada.call("DELETE", `/shell/members/${id}`)).status).toBe(200);
    expect(rows(platform).github).toEqual([]);
    const again = new Person(platform.url);
    expect((await trip(again, "gone-gh")).location).toBe(
      `${platform.url}/?github=needs_invitation`,
    );
    // The invitation he used, again: used.
    expect(
      (await trip(again, "gone-gh", "sign-in", { invitation })).location,
    ).toBe(`${platform.url}/?github=invitation_used`);
    expect(await me(again)).toBeUndefined();
  });

  test("the setup token and invitation ride the state on the server, by hash: in no address, and not to be forged by the browser", async () => {
    const { platform, ada } = await start(false);
    const setup = platform.setupToken!;
    account("hal-gh");
    github.as("hal-gh");
    const url = await begin(ada, "sign-in", { setup });
    expect(url).not.toContain(setup);
    const returned = github.approve(url);
    expect(returned).not.toContain(setup);
    // Kept as its hash, in the trip's state, until the trip ends.
    const kept = rows(platform).verifications.join("\n");
    expect(kept).not.toContain(setup);
    expect(kept).toContain((await import("../src/gate.ts")).hash(setup));
    const { location } = await back(ada, returned);
    expect(location).toBe(`${platform.url}/`);
    expect(rows(platform).verifications).toEqual([]);

    // A browser that sends its own data along, or an id token, gets nothing for it.
    const { platform: other } = await start(false);
    const forger = new Person(other.url);
    const forged = await forger.call("POST", "/shell/auth/sign-in/github", {
      provider: "github",
      additionalData: {
        setup: (await import("../src/gate.ts")).hash(other.setupToken!),
      },
      idToken: { token: "made.up.token" },
      callbackURL: "https://evil.example/",
    });
    expect(forged.status).toBe(200);
    expect(forged.body.url).toMatch(
      /^https:\/\/github\.com\/login\/oauth\/authorize\?/,
    );
    expect((await back(forger, github.approve(forged.body.url))).location).toBe(
      `${other.url}/?github=needs_setup`,
    );
  });

  test("a return with a state nobody started, one used twice, or one from another browser is refused with a page, not an error", async () => {
    const { platform, ada } = await start();
    account("ivy-gh");
    const invitation = await invite(ada);
    const ivy = new Person(platform.url);
    const exchangedBefore = github.exchanged();

    // A state nobody started.
    const made = `${platform.url}/shell/auth/callback/github?code=abc&state=${"x".repeat(32)}`;
    expect((await back(ivy, made)).location).toBe(
      `${platform.url}/?github=not_started_here`,
    );
    // No state at all.
    expect(
      (await back(ivy, `${platform.url}/shell/auth/callback/github?code=abc`))
        .location,
    ).toBe(`${platform.url}/?github=not_started_here`);

    // Started in one browser, brought back in another (CSRF): refused, and the code is not used.
    github.as("ivy-gh");
    const url = await begin(ivy, "sign-in", { invitation });
    const returned = github.approve(url);
    const mallory = new Person(platform.url);
    expect((await back(mallory, returned)).location).toBe(
      `${platform.url}/?github=not_started_here`,
    );
    expect(github.exchanged()).toBe(exchangedBefore);
    expect(await me(mallory)).toBeUndefined();

    // Brought back where it started: in. The same return again: refused.
    const cookies = new Map(ivy.cookies);
    expect((await back(ivy, returned)).location).toBe(`${platform.url}/`);
    const replay = new Person(platform.url);
    replay.cookies = cookies;
    expect((await back(replay, returned)).location).toBe(
      `${platform.url}/?github=not_started_here`,
    );

    // Cancelled on GitHub.
    const someone = new Person(platform.url);
    const cancelled = github.approve(await begin(someone), true);
    expect((await back(someone, cancelled)).location).toBe(
      `${platform.url}/?github=cancelled`,
    );

    // The shell is what those addresses show.
    const page = await fetch(`${platform.url}/?github=not_started_here`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toMatch(/text\/html/);
  });

  test("sign-in through GitHub is limited per address, and only started from the public address", async () => {
    const { platform } = await start();
    const person = new Person(platform.url);
    for (let i = 0; i < 10; i++)
      expect(
        (await person.call("POST", "/shell/auth/sign-in/github")).status,
      ).toBe(200);
    const refused = await person.call("POST", "/shell/auth/sign-in/github");
    expect(refused.status).toBe(429);
    expect(refused.body.error.message).toBe(refusals.too_many);

    const { platform: other } = await start();
    const local = `http://localhost:${other.port}`;
    const there = await fetch(`${local}/shell/auth/sign-in/github`, {
      method: "POST",
      headers: { origin: local },
    });
    expect(there.status).toBe(403);
    expect((await there.json()).error.message).toBe(
      `Sign in with GitHub at ${other.url}: GitHub sends you back there, and only there.`,
    );
  });
});
