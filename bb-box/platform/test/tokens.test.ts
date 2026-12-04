/**
 * A token that acts as a person (docs/protocol/2-calls.md, "A token that acts as a person"): a
 * backend asks the platform for one for a member it serves, on the loopback address, and hands it
 * to an agent. It works from anywhere on the API and raw routes, as the member, through the app
 * that asked; never on the shell's routes or the backends'. It ends after its hour, when the app
 * revokes its label, when its member is removed, and when the app is removed. The backend that
 * serves a call made with it is told it came by an agent.
 */
import { afterEach, describe, expect, test } from "vitest";
import { isOpen, openEvents } from "./events.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  frameCall,
  type Person,
  type Running,
  withTwo,
} from "./platform.ts";

afterEach(cleanUp);

/** A token for `person`, asked for by the minter's backend with this label. */
const tokenFrom = async (
  platform: Running,
  person: Person,
  workspace: string,
  label: unknown,
  more: { member?: string; app?: string } = {},
) => {
  const app = more.app ?? "minter";
  const asked = await frameCall(
    platform.url,
    await person.frameToken(app),
    `/api/w/${workspace}/test.bb.${app}/token`,
    { label, ...(more.member === undefined ? {} : { member: more.member }) },
  );
  return asked;
};
const tokenFor = async (
  platform: Running,
  person: Person,
  workspace: string,
  label = "thread th_1",
) => {
  const asked = await tokenFrom(platform, person, workspace, label);
  if (asked.status !== 200) throw new Error(JSON.stringify(asked.body));
  return asked.body.token as string;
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
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const text = await response.text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Plain text: a raw route's.
  }
  return { status: response.status, body };
};

const claimsOf = (token: string) =>
  JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString());

const start = async (env: Record<string, string> = {}) => {
  const two = await withTwo({ apps: appsDir(fixture("apps", "minter")), env });
  await two.platform.waitFor(/\[minter\] ready on/);
  return two;
};

const ended =
  "This token has ended: it was revoked, its hour is up, or the app or the member it was for is gone.";

describe("a token that acts as a person", () => {
  test("is asked for by a backend, and calls the API and raw routes as the member, from anywhere, through that app", async () => {
    const { platform, ada, workspace } = await start();
    const me = (await ada.call("GET", "/shell/me")).body.me;
    const asked = await tokenFrom(platform, ada, workspace, "thread th_1");
    expect(asked.status).toBe(200);
    const { token, expiresAt } = asked.body;
    const claims = claimsOf(token);
    expect(claims).toMatchObject({
      iss: platform.url,
      aud: "bb-platform",
      sub: me.id,
      app: "minter",
      ws: workspace,
      via: "agent",
      label: "thread th_1",
    });
    // One hour.
    expect(claims.exp - claims.iat).toBe(3600);
    expect(expiresAt).toBe(claims.exp);

    // The platform's own API, the app's own public operation and raw route, the catalog.
    const listed = await withToken(
      platform,
      token,
      `/api/w/${workspace}/app.bb.box/apps.list`,
      { body: {} },
    );
    expect(listed.status).toBe(200);
    expect(listed.body.apps.map((app: { id: string }) => app.id)).toEqual([
      "minter",
    ]);
    // The backend is told the call came by an agent, for the member, through the app.
    const whoami = await withToken(
      platform,
      token,
      `/api/w/${workspace}/test.bb.minter/whoami`,
      { body: {} },
    );
    expect(whoami).toEqual({
      status: 200,
      body: {
        id: me.id,
        name: "Ada",
        role: "owner",
        via: "agent",
        app: "minter",
      },
    });
    const echo = await withToken(
      platform,
      token,
      `/api/w/${workspace}/raw/minter/echo`,
      { method: "GET" },
    );
    expect(echo).toEqual({ status: 200, body: `agent ${me.id} minter` });
    const starter = await withToken(
      platform,
      token,
      `/api/w/${workspace}/raw/box/starter.tgz`,
      { method: "GET" },
    );
    expect(starter.status).toBe(200);
    expect(
      (
        await withToken(
          platform,
          token,
          `/api/w/${workspace}/catalog/app.bb.box`,
          { method: "GET" },
        )
      ).status,
    ).toBe(200);

    // Never a private operation, topic or raw route: not even the app's own.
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
    // Its event connection: a public topic, never a private one.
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

    // Never the shell's own routes, which take only the shell's cookie...
    for (const [method, path] of [
      ["GET", "/shell/me"],
      ["GET", "/shell/apps/installed"],
      ["POST", "/shell/token"],
    ] as const) {
      const response = await fetch(platform.url + path, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          origin: platform.url,
          "content-type": "application/json",
        },
        ...(method === "POST"
          ? { body: JSON.stringify({ app: "minter" }) }
          : {}),
      });
      expect(response.status, path).toBe(401);
    }
    // ...nor the backends' routes, which take only a backend's own token, on loopback.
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
  });

  test("a backend's asking is checked: a label, and a member of the workspace", async () => {
    const { platform, ada, workspace } = await start();
    for (const label of ["", "a".repeat(201), "line\nbreak", 7, undefined]) {
      const asked = await tokenFrom(platform, ada, workspace, label);
      expect(asked.status, String(label)).toBe(422);
      expect(JSON.parse(asked.body.error.message).error.message).toBe(
        "label must be a string of 1 to 200 characters, with no control character: what the token is for.",
      );
    }
    const nobody = await tokenFrom(platform, ada, workspace, "x", {
      member: "mem_nobody",
    });
    expect(JSON.parse(nobody.body.error.message).error).toMatchObject({
      name: "UnknownMember",
      message: "There is no member mem_nobody in this workspace.",
    });
    // Only a backend, with its own token, on the address backends are given.
    const without = await fetch(`${platform.url}/bb/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ member: "x", label: "x" }),
    });
    expect(without.status).toBe(401);
    expect((await without.json()).error.message).toBe(
      "Ask for a token with this backend's BB_APP_TOKEN.",
    );
  });

  test("a member's token lists and reads the guide; installing is refused with the owner sentence", async () => {
    const { platform, bea, workspace } = await start();
    const token = await tokenFor(platform, bea, workspace);
    expect(
      (
        await withToken(
          platform,
          token,
          `/api/w/${workspace}/app.bb.box/apps.list`,
          {
            body: {},
          },
        )
      ).status,
    ).toBe(200);
    const guide = await withToken(
      platform,
      token,
      `/api/w/${workspace}/raw/box/guide.md`,
      { method: "GET" },
    );
    expect(guide.status).toBe(200);
    expect(guide.body).toContain("# Writing an app for");
    const owner =
      'Only the owner has "Install and remove apps", and Bea is not the owner.';
    const install = await fetch(
      `${platform.url}/api/w/${workspace}/raw/box/install`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/gzip",
        },
        body: new Uint8Array([1, 2, 3]),
      },
    );
    expect(install.status).toBe(403);
    expect((await install.json()).error.message).toBe(owner);
    const back = await withToken(
      platform,
      token,
      `/api/w/${workspace}/app.bb.box/apps.makeLive`,
      { body: { app: "minter", version: 1 } },
    );
    expect(back.status).toBe(403);
    expect(back.body.error.message).toBe(owner);
  });
});

describe("a token ends", () => {
  test("after its life", async () => {
    const { platform, ada, workspace } = await start({
      BB_BOX_AGENT_TOKEN_SECONDS: "2",
    });
    const token = await tokenFor(platform, ada, workspace);
    expect(claimsOf(token).exp - claimsOf(token).iat).toBe(2);
    const whoami = () =>
      withToken(platform, token, `/api/w/${workspace}/test.bb.minter/whoami`, {
        body: {},
      });
    expect((await whoami()).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const after = await whoami();
    expect(after.status).toBe(401);
  });

  test("when its app revokes its label, and what it holds open closes", async () => {
    const { platform, ada, workspace } = await start();
    const first = await tokenFor(platform, ada, workspace, "thread th_1");
    const second = await tokenFor(platform, ada, workspace, "thread th_1");
    const other = await tokenFor(platform, ada, workspace, "thread th_2");
    const events = await openEvents(platform.port, workspace, first);
    if (!isOpen(events)) throw new Error(JSON.stringify(events));
    const revoked = await frameCall(
      platform.url,
      await ada.frameToken("minter"),
      `/api/w/${workspace}/test.bb.minter/revoke`,
      { label: "thread th_1" },
    );
    expect(revoked.body).toEqual({ revoked: 2 });
    await events.whenEnded;
    const whoami = (token: string) =>
      withToken(platform, token, `/api/w/${workspace}/test.bb.minter/whoami`, {
        body: {},
      });
    for (const token of [first, second]) {
      const refused = await whoami(token);
      expect(refused.status).toBe(401);
      expect(refused.body.error.message).toBe(ended);
    }
    expect((await whoami(other)).status).toBe(200);
  });

  test("when its member is removed", async () => {
    const { platform, ada, bea, workspace } = await start();
    const token = await tokenFor(platform, bea, workspace);
    const path = `/api/w/${workspace}/test.bb.minter/whoami`;
    expect((await withToken(platform, token, path, { body: {} })).status).toBe(
      200,
    );
    const beaId = (await bea.call("GET", "/shell/me")).body.me.id;
    expect((await ada.call("DELETE", `/shell/members/${beaId}`)).status).toBe(
      200,
    );
    const after = await withToken(platform, token, path, { body: {} });
    expect(after.status).toBe(401);
  });

  test("when its app is removed, even once it is installed again", async () => {
    const { platform, ada, workspace } = await start();
    const token = await tokenFor(platform, ada, workspace);
    const list = () =>
      withToken(platform, token, `/api/w/${workspace}/app.bb.box/apps.list`, {
        body: {},
      });
    expect((await list()).status).toBe(200);
    expect(
      (await ada.call("DELETE", "/shell/apps/minter", { with: [] })).status,
    ).toBe(200);
    expect((await list()).body.error.message).toBe(ended);
    expect((await ada.call("POST", "/shell/apps/minter/again")).status).toBe(
      200,
    );
    expect((await list()).status).toBe(401);
  });
});
