/**
 * What a caller may use (docs/protocol/2-calls.md, "What a caller may use"):
 * `GET /api/w/<workspace>/apis`, for a token that acts as a person (an owner's, a member's), a
 * frame and a backend; and the catalog route, which gives private items only to the serving app's
 * own frame and backend.
 */
import { afterEach, describe, expect, test } from "vitest";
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

const start = async () => {
  const two = await withTwo({
    apps: appsDir(fixture("apps", "minter"), fixture("apps", "everywhere")),
  });
  await two.platform.waitFor(/\[minter\] ready on/);
  await two.platform.waitFor(/\[everywhere\] ready on/);
  return two;
};

const tokenFor = async (
  platform: Running,
  person: Person,
  workspace: string,
  app = "minter",
) => {
  const asked = await frameCall(
    platform.url,
    await person.frameToken(app),
    `/api/w/${workspace}/test.bb.${app}/token`,
    { label: "thread th_1" },
  );
  if (asked.status !== 200) throw new Error(JSON.stringify(asked.body));
  return asked.body.token as string;
};

const get = async (platform: Running, path: string, token?: string) => {
  const response = await fetch(platform.url + path, {
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
  });
  return { status: response.status, body: (await response.json()) as any };
};

type Listed = {
  name: string;
  operations: Array<{ name: string; holds: boolean; refusal?: string }>;
  topics: Array<{ name: string }>;
  raw: Array<{ prefix: string }>;
};
const api = (body: { apis: Listed[] }, name: string) =>
  body.apis.find((listed) => listed.name === name)!;
const names = (items: Array<{ name?: string; prefix?: string }>) =>
  items.map((item) => item.name ?? item.prefix).sort();
const op = (listed: Listed, name: string) =>
  listed.operations.find((item) => item.name === name)!;

describe("GET /api/w/<workspace>/apis", () => {
  test("an owner's token: the APIs its app uses, public items only, each with what it is and whether the owner holds it", async () => {
    const { platform, ada, workspace } = await start();
    const me = (await ada.call("GET", "/shell/me")).body.me;
    const token = await tokenFor(platform, ada, workspace);
    const { status, body } = await get(
      platform,
      `/api/w/${workspace}/apis`,
      token,
    );
    expect(status).toBe(200);
    expect(body.workspace).toBe(workspace);
    expect(body.caller).toEqual({
      via: "agent",
      app: "minter",
      member: { id: me.id, name: "Ada", role: "owner" },
    });
    // Minter uses app.bb.box, and serves its own; not test.bb.everywhere.
    expect(body.apis.map((listed: Listed) => listed.name)).toEqual([
      "app.bb.box",
      "test.bb.minter",
    ]);
    const box = api(body, "app.bb.box");
    expect(box).toMatchObject({
      app: "box",
      appName: "bb box",
      catalog: `/api/w/${workspace}/catalog/app.bb.box`,
    });
    expect((box as any).description).toContain("bb box itself");
    expect(op(box, "apps.makeLive")).toMatchObject({
      kind: "mutation",
      visibility: "public",
      permission: "install",
      permissionTitle: "Install and remove apps",
      holds: true,
      path: `/api/w/${workspace}/app.bb.box/apps.makeLive`,
    });
    expect((op(box, "apps.makeLive") as any).description).toContain(
      "Makes a version",
    );
    expect(box.raw.find((route) => route.prefix === "/install")).toMatchObject({
      permission: "install",
      holds: true,
      path: `/api/w/${workspace}/raw/box/install`,
    });
    // A token never sees a private item, not even its own app's.
    const minter = api(body, "test.bb.minter");
    expect(names(minter.operations)).toEqual(["reset", "whoami"]);
    expect(names(minter.topics)).toEqual(["ticks"]);
    expect(names(minter.raw)).toEqual(["/echo"]);
    expect(op(minter, "reset")).toMatchObject({
      permissionTitle: "Run it",
      holds: true,
    });
    expect(op(minter, "reset").refusal).toBeUndefined();
    expect(minter.raw[0]).toMatchObject({
      description: "Answers who called, as plain text.",
      path: `/api/w/${workspace}/raw/minter/echo`,
    });
  });

  test("a member's token: the same items, with what the member does not hold and why", async () => {
    const { platform, bea, workspace } = await start();
    const token = await tokenFor(platform, bea, workspace);
    const { body } = await get(platform, `/api/w/${workspace}/apis`, token);
    expect(body.caller.member).toMatchObject({ name: "Bea", role: "member" });
    const box = api(body, "app.bb.box");
    expect(op(box, "apps.list").holds).toBe(true);
    expect(op(box, "apps.makeLive")).toMatchObject({
      holds: false,
      refusal:
        'Only the owner has "Install and remove apps", and Bea is not the owner.',
    });
    expect(box.raw.find((route) => route.prefix === "/install")).toMatchObject({
      holds: false,
    });
    expect(box.raw.find((route) => route.prefix === "/guide.md")).toMatchObject(
      { holds: true },
    );
    const minter = api(body, "test.bb.minter");
    expect(op(minter, "reset")).toMatchObject({
      holds: false,
      refusal: 'Only the owner has "Run it", and Bea is not the owner.',
    });
    expect(op(minter, "whoami").holds).toBe(true);
  });

  test("a token from an app that uses every API lists every API, one installed a moment ago included", async () => {
    const { platform, ada, workspace } = await start();
    const token = await tokenFor(platform, ada, workspace, "everywhere");
    // The address the guide gives.
    const guide = await (
      await fetch(`${platform.url}/api/w/${workspace}/raw/box/guide.md`, {
        headers: { authorization: `Bearer ${token}` },
      })
    ).text();
    expect(guide).toContain(`"${platform.url}/api/w/${workspace}/apis"`);
    const { body } = await get(platform, `/api/w/${workspace}/apis`, token);
    expect(body.apis.map((listed: Listed) => listed.name)).toEqual([
      "app.bb.box",
      "test.bb.everywhere",
      "test.bb.minter",
    ]);
    expect(names(api(body, "test.bb.minter").operations)).toEqual([
      "reset",
      "whoami",
    ]);
  });

  test("a frame: its own API's private items too, no other's", async () => {
    const { platform, bea, workspace } = await start();
    const own = await get(
      platform,
      `/api/w/${workspace}/apis`,
      await bea.frameToken("minter"),
    );
    expect(own.body.caller).toMatchObject({ via: "browser", app: "minter" });
    const minter = api(own.body, "test.bb.minter");
    expect(names(minter.operations)).toEqual([
      "apis",
      "relay",
      "reset",
      "revoke",
      "token",
      "whoami",
    ]);
    expect(names(minter.topics)).toEqual(["secrets", "ticks"]);
    expect(names(minter.raw)).toEqual(["/echo", "/hidden"]);
    expect(op(minter, "token")).toMatchObject({
      visibility: "private",
      holds: true,
    });
    // A frame's refusal is said to the person in it.
    expect(op(minter, "reset").refusal).toBe('You need "Run it" for this.');
    const other = await get(
      platform,
      `/api/w/${workspace}/apis`,
      await bea.frameToken("everywhere"),
    );
    expect(names(api(other.body, "test.bb.minter").operations)).toEqual([
      "reset",
      "whoami",
    ]);
    expect(names(api(other.body, "test.bb.everywhere").operations)).toContain(
      "token",
    );
  });

  test("a backend: as itself, and for a member it names", async () => {
    const { platform, ada, workspace } = await start();
    const frame = await ada.frameToken("minter");
    const asked = (asMember: boolean) =>
      frameCall(
        platform.url,
        frame,
        `/api/w/${workspace}/test.bb.minter/apis`,
        { asMember },
      );
    const itself = (await asked(false)).body;
    expect(itself.status).toBe(200);
    expect(itself.body.caller).toEqual({
      via: "app",
      app: "minter",
      member: null,
    });
    const minter = api(itself.body, "test.bb.minter");
    // Its own private items; with no member, only what is granted to apps too.
    expect(names(minter.operations)).toContain("token");
    expect(op(minter, "whoami")).toMatchObject({
      holds: false,
      refusal:
        'Minter calls with no member, and "Use it" is not granted to apps.',
    });
    const forAda = (await asked(true)).body;
    expect(forAda.body.caller).toMatchObject({
      via: "app",
      member: { name: "Ada", role: "owner" },
    });
    expect(op(api(forAda.body, "test.bb.minter"), "whoami").holds).toBe(true);
    expect(op(api(forAda.body, "app.bb.box"), "apps.remove").holds).toBe(true);
  });

  test("is refused without a token, and to any method but GET", async () => {
    const { platform, workspace } = await start();
    const none = await get(platform, `/api/w/${workspace}/apis`);
    expect(none.status).toBe(401);
    const posted = await fetch(`${platform.url}/api/w/${workspace}/apis`, {
      method: "POST",
    });
    expect(posted.status).toBe(404);
  });
});

describe("the catalog route", () => {
  test("gives private items only to the serving app's own frame and backend", async () => {
    const { platform, ada, workspace } = await start();
    const path = `/api/w/${workspace}/catalog/test.bb.minter`;
    const own = (await get(platform, path, await ada.frameToken("minter")))
      .body;
    expect(Object.keys(own.operations).sort()).toEqual([
      "apis",
      "relay",
      "reset",
      "revoke",
      "token",
      "whoami",
    ]);
    expect(own.raw).toHaveLength(2);
    const byToken = (
      await get(platform, path, await tokenFor(platform, ada, workspace))
    ).body;
    const byOther = (
      await get(platform, path, await ada.frameToken("everywhere"))
    ).body;
    for (const seen of [byToken, byOther]) {
      expect(Object.keys(seen.operations).sort()).toEqual(["reset", "whoami"]);
      expect(Object.keys(seen.topics)).toEqual(["ticks"]);
      expect(seen.raw.map((route: { prefix: string }) => route.prefix)).toEqual(
        ["/echo"],
      );
      // The rest as written: the name, the permissions, the schemas.
      expect(seen.name).toBe("test.bb.minter");
      expect(Object.keys(seen.permissions).sort()).toEqual(["admin", "use"]);
    }
  });
});
