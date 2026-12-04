/**
 * A person's own token (docs/protocol/2-calls.md, "A token that acts as a person"; made in
 * Settings, Tokens): made with the shell's cookie for oneself, it acts as that person from
 * anywhere, on the API, on `/mcp` and on `/git`, through the same checks as a thread's token, and
 * reaches every public API. The backend is told `via: "personal"`. It is shown once, kept only
 * as a hash, and ends at its time, when ended in Settings, and when its member is removed.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { appendFileSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { isOpen, openEvents } from "./events.ts";
import { checkoutStarter, gitClient, starterApp } from "./git.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  Person,
  type Running,
  startPlatform,
  tempDir,
  withTwo,
} from "./platform.ts";

const clients: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  await cleanUp();
});

const minterApps = () => appsDir(fixture("apps", "minter"));

const start = async (env: Record<string, string> = {}) => {
  const two = await withTwo({ apps: minterApps(), env });
  await two.platform.waitFor(/\[minter\] ready on/);
  return two;
};

/** Makes a token in Settings, as the page does. */
const make = async (person: Person, name = "laptop", days?: number) => {
  const made = await person.call("POST", "/shell/tokens", {
    name,
    ...(days === undefined ? {} : { days }),
  });
  if (made.status !== 200) throw new Error(JSON.stringify(made.body));
  return made.body as {
    token: string;
    id: string;
    name: string;
    member: { id: string; name: string };
    madeAt: number;
    lastUsedAt: number | null;
    expiresAt: number;
  };
};

/** A call with a token, from another machine (through a proxy, as tailscale serve is). */
const withToken = async (
  platform: Running,
  token: string,
  path: string,
  init: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
) => {
  const response = await fetch(platform.url + path, {
    method: init.method ?? "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "x-forwarded-for": "100.64.0.7",
      ...(init.body === undefined
        ? {}
        : { "content-type": "application/json" }),
      ...init.headers,
    },
    ...(init.body === undefined
      ? {}
      : {
          body:
            init.body instanceof Uint8Array
              ? (init.body as Uint8Array<ArrayBuffer>)
              : JSON.stringify(init.body),
        }),
  });
  const text = await response.text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Plain text: a raw route's.
  }
  return { status: response.status, body, text };
};

/** The official MCP SDK's client, with the token. */
const mcpClient = async (platform: Running, token: string) => {
  const client = new Client({ name: "bb-box-test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${platform.url}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  clients.push(client);
  return client;
};
const tool = async (
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
) =>
  (await client.callTool({ name, arguments: args })) as {
    content: Array<{ type: string; text: string }>;
    structuredContent: any;
    isError?: boolean;
  };

const ended =
  "This token has ended: it was ended in Settings, its time is up, or the person it was for is no longer in the workspace.";

describe("a person's own token", () => {
  test("is made in Settings, and lists the APIs, calls, reads raw routes and follows topics as the person, from anywhere; never what is private, the shell's routes or the backends'", async () => {
    const { platform, ada, workspace } = await start();
    const me = (await ada.call("GET", "/shell/me")).body.me;
    const before = Date.now();
    const made = await make(ada, "laptop", 30);
    expect(made.token).toMatch(/^bbx_[A-Za-z0-9]{40}$/);
    expect(made).toMatchObject({
      name: "laptop",
      member: { id: me.id, name: "Ada" },
      lastUsedAt: null,
    });
    expect(made.id).toMatch(/^pt_[0-9a-f]{16}$/);
    const day = 24 * 60 * 60 * 1000;
    expect(made.expiresAt - made.madeAt).toBe(30 * day);
    expect(made.madeAt).toBeGreaterThanOrEqual(before);
    const { token } = made;

    // What it may use: every public API, as the person, through no app.
    const apis = await withToken(platform, token, `/api/w/${workspace}/apis`, {
      method: "GET",
    });
    expect(apis.status).toBe(200);
    expect(apis.body.caller).toEqual({
      via: "personal",
      app: "box",
      member: { id: me.id, name: "Ada", role: "owner" },
    });
    expect(apis.body.apis.map((api: { name: string }) => api.name)).toEqual([
      "app.bb.box",
      "test.bb.minter",
    ]);
    const minter = apis.body.apis.find(
      (api: { name: string }) => api.name === "test.bb.minter",
    );
    // Never a private item, even listed.
    expect(minter.operations.map((op: { name: string }) => op.name)).toEqual([
      "whoami",
      "reset",
    ]);
    expect(minter.operations.every((op: { holds: boolean }) => op.holds)).toBe(
      true,
    );

    // The backend is told the member, and that the call came with a person's own token.
    const whoami = await withToken(
      platform,
      token,
      `/api/w/${workspace}/test.bb.minter/whoami`,
      { body: {} },
    );
    expect(whoami).toMatchObject({
      status: 200,
      body: {
        id: me.id,
        name: "Ada",
        role: "owner",
        via: "personal",
        app: "box",
      },
    });
    const echo = await withToken(
      platform,
      token,
      `/api/w/${workspace}/raw/minter/echo`,
      { method: "GET" },
    );
    expect(echo).toMatchObject({ status: 200, body: `personal ${me.id} box` });
    expect(
      (
        await withToken(platform, token, `/api/w/${workspace}/members`, {
          method: "GET",
        })
      ).status,
    ).toBe(200);

    // Never a private operation, raw route or topic.
    const secret = await withToken(
      platform,
      token,
      `/api/w/${workspace}/test.bb.minter/token`,
      { body: { label: "x" } },
    );
    expect(secret.status).toBe(403);
    expect(secret.body.error.message).toBe(
      "test.bb.minter/token is private to Minter: a token reaches only what is public.",
    );
    const hidden = await withToken(
      platform,
      token,
      `/api/w/${workspace}/raw/minter/hidden`,
      { method: "GET" },
    );
    expect(hidden.status).toBe(403);
    expect(hidden.body.error.message).toBe(
      "minter raw /hidden is private to Minter: a token reaches only what is public.",
    );
    const events = await openEvents(platform.port, workspace, token);
    if (!isOpen(events)) throw new Error(JSON.stringify(events));
    const subscribe = (topic: string) =>
      withToken(platform, token, `/api/w/${workspace}/subscribe`, {
        body: { connection: events.connection, topic },
      });
    expect((await subscribe("test.bb.minter/ticks")).status).toBe(200);
    expect((await subscribe("test.bb.minter/secrets")).body.error.message).toBe(
      "test.bb.minter/secrets is private to Minter: a token reaches only what is public.",
    );
    events.close();

    // Never the shell's own routes (a token cannot make a token), nor the backends'.
    for (const [method, path] of [
      ["GET", "/shell/me"],
      ["GET", "/shell/tokens"],
      ["POST", "/shell/tokens"],
      ["DELETE", `/shell/tokens/${made.id}`],
      ["POST", "/shell/token"],
      ["GET", "/shell/apps/installed"],
    ] as const) {
      const response = await fetch(platform.url + path, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          origin: platform.url,
          "content-type": "application/json",
        },
        ...(method === "GET"
          ? {}
          : { body: JSON.stringify({ name: "more", app: "minter" }) }),
      });
      expect(response.status, path).toBe(401);
    }
    for (const [method, path] of [
      ["GET", "/bb/members"],
      ["POST", "/bb/token"],
      ["POST", "/bb/token/revoke"],
      ["POST", "/bb/publish"],
    ] as const) {
      const response = await fetch(platform.url + path, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        ...(method === "POST"
          ? { body: JSON.stringify({ member: me.id, label: "x" }) }
          : {}),
      });
      expect(response.status, path).toBe(401);
    }
    // Still one token, and it still works.
    expect((await ada.call("GET", "/shell/tokens")).body.tokens).toHaveLength(
      1,
    );
    expect(
      (
        await withToken(
          platform,
          token,
          `/api/w/${workspace}/test.bb.minter/whoami`,
          { body: {} },
        )
      ).status,
    ).toBe(200);
    // A token of this shape that the box did not make.
    const made2 = await withToken(
      platform,
      `bbx_${"A".repeat(40)}`,
      `/api/w/${workspace}/apis`,
      { method: "GET" },
    );
    expect(made2.status).toBe(401);
    expect(made2.body.error.message).toBe(
      "This is not a token of this bb box: make one in Settings, Tokens.",
    );
  });

  test("the owner's installs the starter by the raw route, pushes it by git (as the password and as a bearer header), clones it, and is taken by /mcp with a real client", async () => {
    const { platform, ada, workspace } = await start();
    const { token } = await make(ada, "deploys");
    const me = (await ada.call("GET", "/shell/me")).body.me;

    // The raw route: the starter, as it is fetched, installed.
    const starter = await fetch(
      `${platform.url}/api/w/${workspace}/raw/box/starter.tgz`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(starter.status).toBe(200);
    const installed = await withToken(
      platform,
      token,
      `/api/w/${workspace}/raw/box/install`,
      {
        body: new Uint8Array(await starter.arrayBuffer()),
        headers: { "content-type": "application/gzip" },
      },
    );
    expect(installed.body).toMatchObject({
      app: "notes",
      version: 1,
      message: "Notes version 1 is live.",
    });
    const versions = (
      await ada.call("GET", "/shell/apps/installed")
    ).body.apps.find((app: { id: string }) => app.id === "notes").versions;
    expect(versions[0]).toMatchObject({ source: "upload", installedBy: me.id });

    // git: the token as the password, with any user name.
    const git = gitClient();
    const dir = starterApp(checkoutStarter, "jot", "Jot");
    await git.ok(dir, ["init", "-q"]);
    await git.ok(dir, ["add", "-A"]);
    await git.ok(dir, ["commit", "-q", "-m", "Jot"]);
    const address = `${platform.url}/git/jot.git`;
    const withPassword = new URL(address);
    withPassword.username = "anyone";
    withPassword.password = token;
    const pushed = await git.run(dir, ["push", withPassword.href, "HEAD:main"]);
    expect(pushed.output).toContain("remote: Jot version 1 is live.");
    expect(pushed.code).toBe(0);
    // And as a bearer header, as the guide shows.
    appendFileSync(join(dir, "public", "app.js"), "\n// two\n");
    await git.ok(dir, ["commit", "-q", "-am", "Two"]);
    const again = await git.run(dir, [
      ...git.auth(token),
      "push",
      address,
      "HEAD:main",
    ]);
    expect(again.output).toContain("remote: Jot version 2 is live.");
    expect(again.code).toBe(0);
    const clone = join(dir, "..", "clone");
    await git.ok(join(dir, ".."), [
      ...git.auth(token),
      "clone",
      "-q",
      address,
      clone,
    ]);
    expect(readFileSync(join(clone, "app.json"), "utf8")).toContain('"jot"');

    // /mcp, with the SDK's client: the same list as GET /apis, and a call as the person.
    const client = await mcpClient(platform, token);
    const listed = await tool(client, "list_apis");
    expect(listed.isError).toBeFalsy();
    expect(listed.structuredContent.caller).toEqual({
      via: "personal",
      app: "box",
      member: { id: me.id, name: "Ada", role: "owner" },
    });
    expect(
      listed.structuredContent.apis.map((api: { name: string }) => api.name),
    ).toEqual([
      "app.bb.box",
      "app.local.jot",
      "app.local.notes",
      "test.bb.minter",
    ]);
    const called = await tool(client, "call_operation", {
      api: "test.bb.minter",
      operation: "whoami",
      input: {},
    });
    expect(called.isError).toBeFalsy();
    expect(called.structuredContent).toMatchObject({
      id: me.id,
      via: "personal",
      app: "box",
    });
    const added = await tool(client, "call_operation", {
      api: "app.local.jot",
      operation: "add",
      input: { text: "from an MCP client" },
    });
    expect(added.isError).toBeFalsy();
  });

  test("a member's is refused the owner's operation with the owner sentence, over HTTP, raw routes, git and /mcp", async () => {
    const { platform, bea, workspace } = await start();
    const { token } = await make(bea, "scripts");
    const owner = (title: string) =>
      `Only the owner has "${title}", and Bea is not the owner.`;
    const reset = await withToken(
      platform,
      token,
      `/api/w/${workspace}/test.bb.minter/reset`,
      { body: {} },
    );
    expect(reset.status).toBe(403);
    expect(reset.body.error.message).toBe(owner("Run it"));
    const install = await withToken(
      platform,
      token,
      `/api/w/${workspace}/raw/box/install`,
      {
        body: new Uint8Array([1, 2, 3]),
        headers: { "content-type": "application/gzip" },
      },
    );
    expect(install.status).toBe(403);
    expect(install.body.error.message).toBe(owner("Install and remove apps"));
    // What it may call says so before it calls.
    const apis = await withToken(platform, token, `/api/w/${workspace}/apis`, {
      method: "GET",
    });
    const makeLive = apis.body.apis
      .find((api: { name: string }) => api.name === "app.bb.box")
      .operations.find((op: { name: string }) => op.name === "apps.makeLive");
    expect(makeLive).toMatchObject({
      holds: false,
      refusal: owner("Install and remove apps"),
    });
    // But what a member may do, it does.
    expect(
      (
        await withToken(
          platform,
          token,
          `/api/w/${workspace}/test.bb.minter/whoami`,
          {
            body: {},
          },
        )
      ).body,
    ).toMatchObject({ name: "Bea", role: "member", via: "personal" });

    const git = gitClient();
    const dir = starterApp(checkoutStarter, "jot", "Jot");
    await git.ok(dir, ["init", "-q"]);
    await git.ok(dir, ["add", "-A"]);
    await git.ok(dir, ["commit", "-q", "-m", "Jot"]);
    const pushed = await git.run(dir, [
      ...git.auth(token),
      "push",
      `${platform.url}/git/jot.git`,
      "HEAD:main",
    ]);
    expect(pushed.code).not.toBe(0);
    expect(pushed.output).toContain(
      `remote: ${owner("Install and remove apps")}`,
    );

    const client = await mcpClient(platform, token);
    const refused = await tool(client, "call_operation", {
      api: "app.bb.box",
      operation: "apps.makeLive",
      input: { app: "minter", version: 1 },
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain(
      owner("Install and remove apps"),
    );
  });
});

describe("making, listing and ending", () => {
  test("only with the shell's cookie, from its own origin; a member sees and ends their own, the owner everyone's", async () => {
    const { platform, ada, bea, workspace } = await start();
    const adas = await make(ada, "Ada's laptop");
    const beas = await make(bea, "Bea's script", 7);
    expect(beas.expiresAt - beas.madeAt).toBe(7 * 24 * 60 * 60 * 1000);

    // Ninety days unless told; a name and one of the lives.
    const plain = await make(ada, "plain");
    expect(plain.expiresAt - plain.madeAt).toBe(90 * 24 * 60 * 60 * 1000);
    for (const name of ["", "   ", "a".repeat(101), "line\nbreak", 7]) {
      const refused = await ada.call("POST", "/shell/tokens", { name });
      expect(refused.status, String(name)).toBe(400);
      expect(refused.body.error.message).toBe(
        "name must be 1 to 100 characters, with no control character: what the token is for.",
      );
    }
    for (const days of [0, 1, 400, "90", null, 90.5]) {
      const refused = await ada.call("POST", "/shell/tokens", {
        name: "x",
        days,
      });
      expect(refused.status, String(days)).toBe(400);
      expect(refused.body.error.message).toBe(
        "days must be one of 7, 30, 90 or 365: how long the token lasts.",
      );
    }

    // The lists: never a token in them.
    const adaList = (await ada.call("GET", "/shell/tokens")).body.tokens;
    expect(adaList.map((one: { name: string }) => one.name)).toEqual([
      "plain",
      "Bea's script",
      "Ada's laptop",
    ]);
    expect(adaList[1]).toEqual({
      id: beas.id,
      name: "Bea's script",
      member: beas.member,
      madeAt: beas.madeAt,
      lastUsedAt: null,
      expiresAt: beas.expiresAt,
    });
    const beaList = (await bea.call("GET", "/shell/tokens")).body.tokens;
    expect(beaList.map((one: { id: string }) => one.id)).toEqual([beas.id]);
    for (const list of [adaList, beaList]) {
      const text = JSON.stringify(list);
      for (const made of [adas, beas, plain])
        expect(text).not.toContain(made.token);
    }

    // From another origin, or with no cookie: refused, reading included.
    for (const origin of [
      "http://evil.example",
      "null",
      `http://localhost:1`,
    ]) {
      const other = ada.from(origin);
      for (const [method, path] of [
        ["GET", "/shell/tokens"],
        ["POST", "/shell/tokens"],
        ["DELETE", `/shell/tokens/${beas.id}`],
      ] as const) {
        const refused = await other.call(
          method,
          path,
          method === "POST" ? { name: "x" } : undefined,
        );
        expect(refused.status, `${origin} ${method}`).toBe(403);
        expect(refused.body.error.message).toBe(
          "Requests from other origins are refused.",
        );
      }
    }
    // A page of the box itself sends no Origin on a GET: that reads. A change needs it.
    expect((await ada.from(null).call("GET", "/shell/tokens")).status).toBe(
      200,
    );
    expect(
      (await ada.from(null).call("POST", "/shell/tokens", { name: "x" }))
        .status,
    ).toBe(403);
    const nobody = ada.from(platform.url);
    nobody.cookies = new Map();
    expect((await nobody.call("GET", "/shell/tokens")).status).toBe(401);
    expect(
      (await nobody.call("POST", "/shell/tokens", { name: "x" })).status,
    ).toBe(401);
    expect((await ada.call("GET", "/shell/tokens")).body.tokens).toHaveLength(
      3,
    );

    // A member cannot end another's: it is not there for them.
    const notHers = await bea.call("DELETE", `/shell/tokens/${adas.id}`);
    expect(notHers.status).toBe(404);
    expect(notHers.body.error.message).toBe("There is no such token.");
    const works = async (token: string) =>
      (
        await withToken(platform, token, `/api/w/${workspace}/apis`, {
          method: "GET",
        })
      ).status;
    expect(await works(adas.token)).toBe(200);
    // She ends her own; the owner ends hers too.
    expect((await bea.call("DELETE", `/shell/tokens/${beas.id}`)).status).toBe(
      200,
    );
    expect(await works(beas.token)).toBe(401);
    const beas2 = await make(bea, "another");
    expect((await ada.call("DELETE", `/shell/tokens/${beas2.id}`)).status).toBe(
      200,
    );
    expect(await works(beas2.token)).toBe(401);
    // Ended is ended: not ended twice, and gone from the lists.
    expect((await ada.call("DELETE", `/shell/tokens/${beas2.id}`)).status).toBe(
      404,
    );
    expect((await bea.call("GET", "/shell/tokens")).body.tokens).toEqual([]);
  });

  test("the token is in no answer but the one that made it, nowhere in the database or the data folder, and nowhere in what the platform prints", async () => {
    const { platform, ada, workspace } = await start();
    const made = await make(ada, "secret keeper");
    const { token } = made;
    // Used in every way, refused in some, listed, so that anything that could print it has had
    // the chance.
    await withToken(platform, token, `/api/w/${workspace}/apis`, {
      method: "GET",
    });
    await withToken(
      platform,
      token,
      `/api/w/${workspace}/test.bb.minter/whoami`,
      {
        body: {},
      },
    );
    await withToken(
      platform,
      token,
      `/api/w/${workspace}/test.bb.minter/token`,
      {
        body: { label: "x" },
      },
    );
    await withToken(platform, token, `/api/w/${workspace}/raw/minter/echo`, {
      method: "GET",
    });
    const git = gitClient();
    const ls = await git.run(platform.dataDir, [
      ...git.auth(token),
      "ls-remote",
      `${platform.url}/git/nothing.git`,
    ]);
    expect(ls.output).not.toContain(token);
    const list = await ada.call("GET", "/shell/tokens");
    expect(JSON.stringify(list.body)).not.toContain(token);
    expect(JSON.stringify(list.body)).not.toContain(token.slice(4, 20));

    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        const stat = statSync(path);
        if (stat.isDirectory()) walk(path);
        else if (stat.isFile()) files.push(path);
      }
    };
    walk(platform.dataDir);
    expect(files.some((file) => file.endsWith("platform.sqlite"))).toBe(true);
    const secret = Buffer.from(token.slice(4));
    for (const file of files)
      expect(readFileSync(file).includes(secret), file).toBe(false);
    expect(platform.output()).not.toContain(token.slice(4));
  });

  test("last used is written now and then, not on every call", async () => {
    const { platform, ada, workspace } = await start();
    const made = await make(ada);
    const row = async () =>
      (await ada.call("GET", "/shell/tokens")).body.tokens[0];
    expect((await row()).lastUsedAt).toBeNull();
    const before = Date.now();
    const apis = () =>
      withToken(platform, made.token, `/api/w/${workspace}/apis`, {
        method: "GET",
      });
    await apis();
    const first = (await row()).lastUsedAt;
    expect(first).toBeGreaterThanOrEqual(before);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await apis();
    await apis();
    // Within the hour: not written again.
    expect((await row()).lastUsedAt).toBe(first);
  });
});

describe("a person's own token ends", () => {
  test("at its time", async () => {
    const { platform, ada, workspace } = await start({
      BB_BOX_PERSONAL_TOKEN_SECONDS: "2",
    });
    const made = await make(ada);
    expect(made.expiresAt - made.madeAt).toBe(2000);
    const apis = () =>
      withToken(platform, made.token, `/api/w/${workspace}/apis`, {
        method: "GET",
      });
    expect((await apis()).status).toBe(200);
    const events = await openEvents(platform.port, workspace, made.token);
    if (!isOpen(events)) throw new Error(JSON.stringify(events));
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const after = await apis();
    expect(after.status).toBe(401);
    expect(after.body.error.message).toBe(ended);
    expect((await ada.call("GET", "/shell/tokens")).body.tokens).toEqual([]);
    // What it held open closes by the sweep, within a few seconds.
    await events.whenEnded;
  });

  test("when ended in Settings, and what it holds open closes at once", async () => {
    const { platform, ada, workspace } = await start();
    const made = await make(ada);
    const other = await make(ada, "other");
    const events = await openEvents(platform.port, workspace, made.token);
    if (!isOpen(events)) throw new Error(JSON.stringify(events));
    const at = Date.now();
    expect((await ada.call("DELETE", `/shell/tokens/${made.id}`)).status).toBe(
      200,
    );
    await events.whenEnded;
    // At once, not by the sweep (every five seconds).
    expect(Date.now() - at).toBeLessThan(2000);
    for (const path of [
      `/api/w/${workspace}/apis`,
      `/api/w/${workspace}/members`,
    ]) {
      const refused = await withToken(platform, made.token, path, {
        method: "GET",
      });
      expect(refused.status).toBe(401);
      expect(refused.body.error.message).toBe(ended);
    }
    const client = new Client({ name: "bb-box-test", version: "1" });
    await expect(
      client.connect(
        new StreamableHTTPClientTransport(new URL(`${platform.url}/mcp`), {
          requestInit: { headers: { authorization: `Bearer ${made.token}` } },
        }),
      ),
    ).rejects.toThrow();
    const git = await fetch(
      `${platform.url}/git/jot.git/info/refs?service=git-upload-pack`,
      { headers: { authorization: `Bearer ${made.token}` } },
    );
    expect(git.status).toBe(401);
    expect(await git.text()).toBe(`${ended}\n`);
    // Another token of the same person goes on.
    expect(
      (
        await withToken(platform, other.token, `/api/w/${workspace}/apis`, {
          method: "GET",
        })
      ).status,
    ).toBe(200);
  });

  test("when its member is removed, at once, closing what it holds open", async () => {
    const { platform, ada, bea, workspace } = await start();
    const made = await make(bea);
    const events = await openEvents(platform.port, workspace, made.token);
    if (!isOpen(events)) throw new Error(JSON.stringify(events));
    const beaId = (await bea.call("GET", "/shell/me")).body.me.id;
    expect((await ada.call("GET", "/shell/tokens")).body.tokens).toHaveLength(
      1,
    );
    expect((await ada.call("DELETE", `/shell/members/${beaId}`)).status).toBe(
      200,
    );
    await events.whenEnded;
    const after = await withToken(
      platform,
      made.token,
      `/api/w/${workspace}/apis`,
      {
        method: "GET",
      },
    );
    expect(after.status).toBe(401);
    expect((await ada.call("GET", "/shell/tokens")).body.tokens).toEqual([]);
  });

  test("never by a restart: a token holds across one, and an ended one stays ended", async () => {
    const dataDir = tempDir("data");
    const apps = minterApps();
    const two = await withTwo({ apps, dataDir });
    const { ada, workspace } = two;
    const kept = await make(ada, "kept");
    const gone = await make(ada, "gone");
    await ada.call("DELETE", `/shell/tokens/${gone.id}`);
    await withToken(two.platform, kept.token, `/api/w/${workspace}/apis`, {
      method: "GET",
    });
    const before = (await ada.call("GET", "/shell/tokens")).body.tokens;
    await two.platform.stop();

    const again = await startPlatform({ apps, dataDir });
    await again.waitFor(/\[minter\] ready on/);
    const ok = await withToken(
      again,
      kept.token,
      `/api/w/${workspace}/test.bb.minter/whoami`,
      {
        body: {},
      },
    );
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ name: "Ada", via: "personal" });
    const refused = await withToken(
      again,
      gone.token,
      `/api/w/${workspace}/apis`,
      {
        method: "GET",
      },
    );
    expect(refused.body.error.message).toBe(ended);
    // The same browser, at the address the platform came back on.
    const moved = new Person(again.url);
    moved.cookies = ada.cookies;
    expect((await moved.call("GET", "/shell/tokens")).body.tokens).toEqual(
      before,
    );
  });
});
