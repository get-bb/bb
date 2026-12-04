/**
 * The platform's own API, `app.bb.box` (docs/installing-apps.md, step 2): served in the
 * platform's process, found in the catalog like any app's, called through the router and the
 * raw routes with the same checks. The list and the guide are any member's; installing, going
 * back and removing are the owner's. The install route takes an archive of any size as it
 * arrives, and cuts off only one that stops arriving.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { boxCatalog } from "../src/box/api.ts";
import { fillGuide } from "../src/box/box.ts";
import { loadApps } from "../src/apps.ts";
import { appArchive, largeAppArchive } from "./archives.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  frameCall,
  type Running,
  tempDir,
  waitUntil,
  withTwo,
} from "./platform.ts";

afterEach(cleanUp);

const notes = (version: string) =>
  appArchive({
    id: "notes",
    name: "Notes",
    version,
    api: { name: "test.bb.notes", operations: ["hello"] },
  });

/** A frame of the deployer (an app that uses app.bb.box) as this person. */
const box = async (platform: Running, workspace: string, token: string) => ({
  call: (operation: string, input: unknown = {}) =>
    frameCall(
      platform.url,
      token,
      `/api/w/${workspace}/app.bb.box/${operation}`,
      input,
    ),
  raw: async (
    route: string,
    init: { method?: string; body?: Uint8Array } = {},
  ) => {
    const response = await fetch(
      `${platform.url}/api/w/${workspace}/raw/box${route}`,
      {
        method: init.method ?? "GET",
        headers: {
          authorization: `Bearer ${token}`,
          ...(init.body === undefined
            ? {}
            : { "content-type": "application/gzip" }),
        },
        ...(init.body === undefined
          ? {}
          : { body: init.body as Uint8Array<ArrayBuffer> }),
      },
    );
    return response;
  },
});

const start = async () => {
  const two = await withTwo({
    apps: appsDir(fixture("apps", "deployer"), fixture("apps", "loose")),
  });
  return {
    ...two,
    owner: await box(
      two.platform,
      two.workspace,
      await two.ada.frameToken("deployer"),
    ),
    member: await box(
      two.platform,
      two.workspace,
      await two.bea.frameToken("deployer"),
    ),
  };
};

describe("app.bb.box", () => {
  test("is in the catalog, described, under the app id box that no app may take", async () => {
    const { platform, ada, workspace } = await start();
    const catalog = await fetch(
      `${platform.url}/api/w/${workspace}/catalog/app.bb.box`,
      {
        headers: {
          authorization: `Bearer ${await ada.frameToken("deployer")}`,
        },
      },
    );
    expect(catalog.status).toBe(200);
    const served = await catalog.json();
    expect(served).toEqual(JSON.parse(JSON.stringify(boxCatalog)));
    expect(Object.keys(served.operations).sort()).toEqual([
      "apps.installAgain",
      "apps.list",
      "apps.makeLive",
      "apps.remove",
      "guide",
    ]);
    expect(served.raw.map((route: { prefix: string }) => route.prefix)).toEqual(
      ["/install", "/starter.tgz", "/git", "/guide.md"],
    );
    // Every item says what it is.
    for (const item of [
      served,
      ...Object.values(served.permissions),
      ...Object.values(served.operations),
      ...served.raw,
    ])
      expect((item as { description: string }).description).toMatch(/\w/);
    expect(served.permissions.install.grantedTo).toBe("owner");
    expect(served.permissions.read.grantedTo).toBe("member");

    // An app may not serve it.
    const dir = join(tempDir("apps"), "apps", "fake");
    execFileSync("mkdir", ["-p", join(dir, "public")]);
    writeFileSync(join(dir, "public", "index.html"), "<h1>x</h1>");
    writeFileSync(
      join(dir, "app.json"),
      JSON.stringify({
        id: "fake",
        name: "Fake",
        backend: { start: "true" },
        api: "api.json",
      }),
    );
    writeFileSync(
      join(dir, "api.json"),
      JSON.stringify({ name: "app.bb.box", permissions: {}, operations: {} }),
    );
    expect(loadApps(join(dir, "..")).refused).toEqual([
      'apps/fake/api.json: "name": app.bb.box is bb box\'s own API.',
    ]);
    // Nor be removed as an app.
    const removing = await ada.call("DELETE", "/shell/apps/box", { with: [] });
    expect(removing.status).toBe(404);
    expect(removing.body.error.message).toBe(
      "bb box itself cannot be removed.",
    );
  });

  test("the owner installs through the raw route, lists, goes back, removes and installs again", async () => {
    const { owner, ada, platform, workspace } = await start();
    const first = await owner.raw("/install", {
      method: "POST",
      body: notes("1"),
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      app: "notes",
      version: 1,
      message: "Notes version 1 is live.",
    });
    expect(
      (
        await (
          await owner.raw("/install", { method: "POST", body: notes("2") })
        ).json()
      ).version,
    ).toBe(2);
    const listed = await owner.call("apps.list");
    expect(listed.status).toBe(200);
    expect(
      listed.body.apps.map((app: { id: string; live: number }) => [
        app.id,
        app.live,
      ]),
    ).toEqual([
      ["deployer", 1],
      ["loose", 1],
      ["notes", 2],
    ]);
    expect(
      listed.body.apps.find((app: { id: string }) => app.id === "notes"),
    ).toMatchObject({
      comesWithBbBox: false,
      usesEveryApi: false,
      dependents: [],
      versions: [{ n: 2 }, { n: 1 }],
    });
    // The list is the shell's own.
    expect(listed.body.apps).toEqual(
      (await ada.call("GET", "/shell/apps/installed")).body.apps,
    );

    const back = await owner.call("apps.makeLive", {
      app: "notes",
      version: 1,
    });
    expect(back.body).toEqual({
      app: "notes",
      version: 1,
      message: "Notes version 1 is live.",
    });
    const token = await ada.frameToken("notes");
    expect(
      (
        await frameCall(
          platform.url,
          token,
          `/api/w/${workspace}/test.bb.notes/hello`,
        )
      ).body.version,
    ).toBe("1");
    expect(
      (await owner.call("apps.makeLive", { app: "notes", version: 7 })).body
        .error,
    ).toMatchObject({ name: "NotFound", message: "notes has no version 7." });
    // Checked as any operation's input is.
    expect(
      (await owner.call("apps.makeLive", { app: "notes", version: 0 })).body
        .error,
    ).toMatchObject({ name: "InvalidInput" });

    // Removing names exactly what goes with it.
    const wrong = await owner.call("apps.remove", {
      app: "loose",
      with: ["notes"],
    });
    expect(wrong.status).toBe(409);
    expect(wrong.body.error).toEqual({
      name: "Conflict",
      message: "Removing Loose removes no other app: name none.",
      removes: [],
      from: "platform",
    });
    const removed = await owner.call("apps.remove", { app: "loose", with: [] });
    expect(removed.body).toEqual({
      app: "loose",
      version: null,
      removed: ["loose"],
      message: "Loose is removed. Its data is kept.",
    });
    const again = await owner.call("apps.installAgain", { app: "loose" });
    expect(again.body).toEqual({
      app: "loose",
      version: 1,
      message: "Loose version 1 is live.",
    });
  });

  test("the guide and the starter, as served: this box's address in it, and no gap left", async () => {
    const { owner, member, platform, workspace } = await start();
    const guide = await owner.raw("/guide.md");
    expect(guide.status).toBe(200);
    expect(guide.headers.get("content-type")).toBe(
      "text/markdown; charset=utf-8",
    );
    const text = await guide.text();
    expect(text.startsWith(`# Writing an app for ${platform.url}\n`)).toBe(
      true,
    );
    expect(text).not.toContain("{{");
    expect(text).not.toContain("<!--");
    expect(text).toContain(
      `"${platform.url}/api/w/${workspace}/raw/box/starter.tgz"`,
    );
    expect(text).toContain(
      `"${platform.url}/api/w/${workspace}/raw/box/install"`,
    );
    // The same text by the operation, to any member.
    const byOperation = await member.call("guide");
    expect(byOperation.status).toBe(200);
    expect(byOperation.body.guide).toBe(text);
    // What is served is the built guide, filled in.
    const built = readFileSync(
      new URL("../../packages/starter/dist/guide.md", import.meta.url),
      "utf8",
    );
    expect(text).toBe(fillGuide(built, platform.url, workspace));

    const starter = await member.raw("/starter.tgz");
    expect(starter.status).toBe(200);
    expect(starter.headers.get("content-type")).toBe("application/gzip");
    const bytes = new Uint8Array(await starter.arrayBuffer());
    expect(Buffer.from(bytes)).toEqual(
      readFileSync(
        new URL("../../packages/starter/dist/starter.tgz", import.meta.url),
      ),
    );
    // Fetched, not posted to.
    expect((await member.raw("/starter.tgz", { method: "POST" })).status).toBe(
      400,
    );
  });

  test("a member lists and reads the guide; installing, going back and removing are the owner's", async () => {
    const { member, ada, platform, workspace } = await start();
    expect((await member.call("apps.list")).status).toBe(200);
    for (const [operation, input] of [
      ["apps.makeLive", { app: "loose", version: 1 }],
      ["apps.remove", { app: "loose", with: [] }],
      ["apps.installAgain", { app: "loose" }],
    ] as const) {
      const refused = await member.call(operation, input);
      expect(refused.status).toBe(403);
      expect(refused.body.error.message).toBe(
        'You need "Install and remove apps" for this.',
      );
    }
    const install = await member.raw("/install", {
      method: "POST",
      body: notes("1"),
    });
    expect(install.status).toBe(403);
    expect((await install.json()).error.message).toBe(
      'You need "Install and remove apps" for this.',
    );
    expect(readdirSync(join(platform.dataDir, "versions"))).toEqual([]);
    // An app that does not list app.bb.box does not reach it.
    const loose = await ada.frameToken("loose");
    const refused = await frameCall(
      platform.url,
      loose,
      `/api/w/${workspace}/app.bb.box/apps.list`,
    );
    expect(refused.status).toBe(403);
    expect(refused.body.error.message).toBe(
      "Loose does not list app.bb.box among the APIs it uses.",
    );
  });
});

describe("the install route", () => {
  test("takes an archive larger than memory would like as it arrives, holding little of it", async () => {
    const { platform, ada, workspace } = await start();
    const token = await ada.frameToken("deployer");
    const peak = () =>
      Number(
        /VmHWM:\s+(\d+) kB/.exec(
          readFileSync(`/proc/${platform.child.pid}/status`, "utf8"),
        )![1],
      ) * 1024;
    const before = peak();
    const megabytes = 256;
    const answer = await new Promise<{ status: number; body: any }>(
      (resolve, reject) => {
        const request = httpRequest(
          `${platform.url}/api/w/${workspace}/raw/box/install`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/gzip",
            },
          },
          (response) => {
            let text = "";
            response.on("data", (chunk) => (text += chunk));
            response.on("end", () =>
              resolve({ status: response.statusCode!, body: JSON.parse(text) }),
            );
          },
        );
        request.on("error", reject);
        void (async () => {
          for await (const chunk of largeAppArchive("large", megabytes)) {
            if (!request.write(chunk))
              await new Promise((done) => request.once("drain", done));
          }
          request.end();
        })();
      },
    );
    expect(answer.body).toEqual({
      app: "large",
      version: 1,
      message: "large version 1 is live.",
    });
    // The body was larger than the platform grew at its peak: it was never held whole.
    const grew = peak() - before;
    expect(grew).toBeLessThan((megabytes / 2) * 1024 * 1024);
  });

  test("a body that stops arriving is the idle sentence, and nothing is left", async () => {
    // Short deadlines: nothing for 3 seconds.
    const { platform, ada, workspace } = await withTwo({
      shortDeadlines: true,
      apps: appsDir(fixture("apps", "deployer")),
    });
    const token = await ada.frameToken("deployer");
    const archive = notes("1");
    const answer = await new Promise<{ status: number; body: any }>(
      (resolve, reject) => {
        const request = httpRequest(
          `${platform.url}/api/w/${workspace}/raw/box/install`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/gzip",
              "content-length": String(archive.length + 1000),
            },
          },
          (response) => {
            let text = "";
            response.on("data", (chunk) => (text += chunk));
            response.on("end", () =>
              resolve({ status: response.statusCode!, body: JSON.parse(text) }),
            );
          },
        );
        request.on("error", reject);
        // Some of it, slowly at first (each piece within the deadline), then nothing.
        request.write(archive.subarray(0, 100));
        setTimeout(() => request.write(archive.subarray(100, 200)), 2000);
      },
    );
    expect(answer.status).toBe(408);
    expect(answer.body.error).toMatchObject({
      name: "TimedOut",
      message:
        "Nothing more of the archive arrived for 3 seconds. Nothing was installed.",
    });
    await waitUntil(
      () => readdirSync(join(platform.dataDir, "versions")).length === 0,
    );
    expect((await ada.call("GET", "/shell/apps/installed")).body.apps).toEqual([
      expect.objectContaining({ id: "deployer" }),
    ]);
  });
});
