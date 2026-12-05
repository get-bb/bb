/**
 * Installing apps while the platform runs (docs/installing-apps.md, step 1): an app installed,
 * called and listed; replaced and taken back; a version that does not start leaving the old one
 * serving; the checks against the workspace; removal with dependents; a restart finding the
 * same set; and only the owner changing it.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { appArchive, appFolder, packFolder, tgz } from "./archives.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  frameCall,
  Person,
  type Running,
  startPlatform,
  tempDir,
  waitUntil,
  withTwo,
} from "./platform.ts";

afterEach(cleanUp);

const notes = (
  version: string,
  more: Partial<Parameters<typeof appArchive>[0]> = {},
) =>
  appArchive({
    id: "notes",
    name: "Notes",
    version,
    api: { name: "test.bb.notes", operations: ["hello"], topics: ["tick"] },
    ...more,
  });

const install = (person: Person, archive: Uint8Array) =>
  person.call("POST", "/shell/apps", archive);

/** Calls `hello` of the notes API from a frame of notes, and answers the version it says. */
const hello = async (
  platform: Running,
  person: Person,
  workspace: string,
  api = "test.bb.notes",
  from = "notes",
) => {
  const token = await person.frameToken(from);
  return frameCall(platform.url, token, `/api/w/${workspace}/${api}/hello`);
};

/** The page of an app, as its frame would load it. */
const page = async (platform: Running, id: string) =>
  (await fetch(`${platform.url}/apps/${id}/`)).text();

describe("installing into a running platform", () => {
  test("an app installed is called through the router and listed for the shell; the list's wait ends when it changes", async () => {
    const { platform, ada, workspace } = await withTwo({
      apps: appsDir(fixture("apps", "drawn")),
    });
    const before = (await ada.call("GET", "/shell/apps")).body;
    expect(before.apps.map((app: { id: string }) => app.id)).toEqual(["drawn"]);
    // A page waiting on the list hears of the install.
    const waiting = ada.call(
      "GET",
      `/shell/apps?after=${encodeURIComponent(before.version)}&wait=20`,
    );
    const installed = await install(ada, notes("1"));
    expect(installed.status).toBe(200);
    expect(installed.body).toEqual({
      app: "notes",
      version: 1,
      message: "Notes version 1 is live.",
    });
    const after = (await waiting).body;
    expect(after.version).not.toBe(before.version);
    expect(after.apps).toEqual([
      { id: "drawn", name: "Drawn", icon: "/icons/drawn", version: 1 },
      { id: "notes", name: "Notes", version: 1 },
    ]);
    const call = await hello(platform, ada, workspace);
    expect(call.status).toBe(200);
    expect(call.body).toEqual({ version: "1", operation: "hello" });
    expect(await page(platform, "notes")).toContain("<h1>Notes 1</h1>");
    // Its data folder is made as at any start.
    expect(
      readFileSync(join(platform.dataDir, "apps/notes/starts.txt"), "utf8"),
    ).toBe("1\n");
  });

  test("a replacement serves the new files and the new backend; the same files are already live; going back runs the old one", async () => {
    const { platform, ada, workspace } = await withTwo();
    expect((await install(ada, notes("1"))).body.version).toBe(1);
    const second = await install(ada, notes("2"));
    expect(second.body).toEqual({
      app: "notes",
      version: 2,
      message: "Notes version 2 is live.",
    });
    expect((await hello(platform, ada, workspace)).body.version).toBe("2");
    expect(await page(platform, "notes")).toContain("<h1>Notes 2</h1>");
    // The old backend was stopped before the new one started: one data folder, one owner.
    expect(
      readFileSync(join(platform.dataDir, "apps/notes/starts.txt"), "utf8"),
    ).toBe("1\n2\n");

    const again = await install(ada, notes("2"));
    expect(again.body).toEqual({
      app: "notes",
      version: 2,
      message: "Notes version 2 is already live with these files.",
    });

    const back = await ada.call("POST", "/shell/apps/notes/live", {
      version: 1,
    });
    expect(back.body).toEqual({
      app: "notes",
      version: 1,
      message: "Notes version 1 is live.",
    });
    expect((await hello(platform, ada, workspace)).body.version).toBe("1");
    expect(await page(platform, "notes")).toContain("<h1>Notes 1</h1>");
    const listed = (await ada.call("GET", "/shell/apps/installed")).body.apps;
    expect(listed).toMatchObject([
      {
        id: "notes",
        name: "Notes",
        live: 1,
        comesWithBbBox: false,
        dependents: [],
        versions: [
          { n: 2, source: "upload", state: "ready" },
          { n: 1, source: "upload", state: "ready" },
        ],
      },
    ]);
    expect(
      (await ada.call("POST", "/shell/apps/notes/live", { version: 9 })).body
        .error.message,
    ).toBe("notes has no version 9.");
  });

  test("the live version and the four newest others are kept; older files are deleted", async () => {
    const { platform, ada } = await withTwo();
    for (const version of ["1", "2", "3", "4", "5", "6", "7"]) {
      expect((await install(ada, notes(version))).status).toBe(200);
    }
    const versions = (await ada.call("GET", "/shell/apps/installed")).body
      .apps[0].versions;
    expect(
      versions.map((v: { n: number; state: string }) => `${v.n} ${v.state}`),
    ).toEqual([
      "7 ready",
      "6 ready",
      "5 ready",
      "4 ready",
      "3 ready",
      "2 gone",
      "1 gone",
    ]);
    expect(existsSync(join(platform.dataDir, "versions/notes/2"))).toBe(false);
    expect(existsSync(join(platform.dataDir, "versions/notes/3"))).toBe(true);
    expect(
      (await ada.call("POST", "/shell/apps/notes/live", { version: 1 })).body
        .error.message,
    ).toBe("Version 1 of notes is gone: its files are deleted.");
  });

  test("an archive or a manifest that is refused is answered with its sentence, and nothing changes", async () => {
    const { platform, ada } = await withTwo();
    const link = await install(
      ada,
      tgz([
        { name: "package/app.json", data: "{}" },
        { name: "package/x", type: "2", link: "/etc/passwd" },
      ]),
    );
    expect(link.status).toBe(400);
    expect(link.body.error.message).toBe(
      '"package/x" in the archive is a link: an app\'s folder may hold only files and folders.',
    );
    const dir = appFolder({ id: "notes", api: { name: "test.bb.notes" } });
    writeFileSync(join(dir, "app.json"), JSON.stringify({ id: "notes" }));
    expect((await install(ada, packFolder(dir))).body.error.message).toBe(
      'app.json: "name" must be a name to show.',
    );
    expect(
      (await install(ada, tgz([{ name: "README.md", data: "hi" }]))).body.error
        .message,
    ).toBe("The archive has no app.json at its top.");
    expect((await ada.call("GET", "/shell/apps/installed")).body.apps).toEqual(
      [],
    );
    // Nothing is left of what was unpacked.
    expect(readdirSync(join(platform.dataDir, "versions"))).toEqual([]);
  });

  test("the checks against the workspace, each by its sentence", async () => {
    const { ada } = await withTwo();
    expect((await install(ada, notes("1"))).status).toBe(200);
    const refusal = async (archive: Uint8Array) => {
      const answer = await install(ada, archive);
      expect(answer.status).toBe(400);
      return answer.body.error.message;
    };
    // Its API's name is served by another app.
    expect(
      await refusal(appArchive({ id: "copy", api: { name: "test.bb.notes" } })),
    ).toBe(
      'api.json: the API "test.bb.notes" is already served by Notes (notes).',
    );
    // Every API it uses is served by an installed app, or by itself.
    expect(
      await refusal(appArchive({ id: "lonely", uses: ["test.bb.missing"] })),
    ).toBe(
      'app.json: it uses "test.bb.missing", which no installed app serves.',
    );
    expect(
      (
        await install(
          ada,
          appArchive({
            id: "selfish",
            api: { name: "test.bb.selfish" },
            uses: ["test.bb.selfish", "test.bb.notes"],
          }),
        )
      ).status,
    ).toBe(200);
    // A replacement keeps every API another app uses, with its public operations and topics.
    expect(
      await refusal(
        notes("2", { api: { name: "test.bb.notes2", topics: ["tick"] } }),
      ),
    ).toBe(
      'api.json: this version does not serve "test.bb.notes", and selfish uses it.',
    );
    expect(
      await refusal(
        notes("2", {
          api: {
            name: "test.bb.notes",
            operations: ["other"],
            topics: ["tick"],
          },
        }),
      ),
    ).toBe(
      'api.json: the public operation "hello" of "test.bb.notes" is gone, and selfish uses it.',
    );
    expect(
      await refusal(
        notes("2", { api: { name: "test.bb.notes", operations: ["hello"] } }),
      ),
    ).toBe(
      'api.json: the public topic "tick" of "test.bb.notes" is gone, and selfish uses it.',
    );
    // An API that grows is fine.
    expect(
      (
        await install(
          ada,
          notes("2", {
            api: {
              name: "test.bb.notes",
              operations: ["hello", "more"],
              topics: ["tick", "tock"],
            },
          }),
        )
      ).status,
    ).toBe(200);
  });
});

describe("a version that does not start", () => {
  test("leaves the old version serving, and the refusal carries what it printed", async () => {
    const { platform, ada, workspace } = await withTwo({
      shortDeadlines: true,
    });
    expect((await install(ada, notes("1"))).status).toBe(200);
    const silent = await install(ada, notes("2", { backend: "silent" }));
    expect(silent.status).toBe(422);
    expect(silent.body.error.name).toBe("NotLive");
    expect(silent.body.error.message).toBe(
      "Notes version 2 did not go live: It did not answer GET /bb/health within 10 s. " +
        "Version 1 is live again. It printed:\n" +
        "silent: starting\nsilent: the database is not where it should be",
    );
    expect((await hello(platform, ada, workspace)).body.version).toBe("1");
    expect(await page(platform, "notes")).toContain("<h1>Notes 1</h1>");
    const versions = (await ada.call("GET", "/shell/apps/installed")).body
      .apps[0].versions;
    expect(versions[0]).toMatchObject({
      n: 2,
      state: "refused",
      output: silent.body.error.message,
    });
    expect(existsSync(join(platform.dataDir, "versions/notes/2"))).toBe(false);
    // A first version that does not start leaves nothing installed.
    const first = await install(
      ada,
      appArchive({
        id: "mute",
        api: { name: "test.bb.mute" },
        backend: "silent",
      }),
    );
    expect(first.body.error.message).toMatch(
      /^mute version 1 did not go live: It did not answer GET \/bb\/health within 10 s\. mute is not installed\. It printed:\n/,
    );
    expect(
      (await ada.call("GET", "/shell/apps")).body.apps.map(
        (app: { id: string }) => app.id,
      ),
    ).toEqual(["notes"]);
  });
});

describe("an upload that stops arriving", () => {
  test("is cut off once nothing has arrived for a while, with a sentence, and nothing is left", async () => {
    // Short deadlines: nothing for 3 seconds.
    const { platform, ada } = await withTwo({ shortDeadlines: true });
    const archive = notes("1");
    const answer = await new Promise<{ status: number; body: any }>(
      (resolve, reject) => {
        const request = httpRequest(
          `${platform.url}/shell/apps`,
          {
            method: "POST",
            headers: {
              origin: platform.url,
              cookie: ada.cookieHeader(),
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
    expect(answer.body.error.message).toBe(
      "Nothing more of the archive arrived for 3 seconds. Nothing was installed.",
    );
    await waitUntil(
      () => readdirSync(join(platform.dataDir, "versions")).length === 0,
    );
    expect((await ada.call("GET", "/shell/apps/installed")).body.apps).toEqual(
      [],
    );
  });
});

describe("removing", () => {
  test("takes its dependents, transitively, only when they are named; keeps the data, deletes the versions", async () => {
    const { platform, ada, workspace } = await withTwo();
    expect((await install(ada, notes("1"))).status).toBe(200);
    expect(
      (
        await install(
          ada,
          appArchive({
            id: "board",
            api: { name: "test.bb.board" },
            uses: ["test.bb.notes"],
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (await install(ada, appArchive({ id: "wall", uses: ["test.bb.board"] })))
        .status,
    ).toBe(200);
    expect((await install(ada, appArchive({ id: "alone" }))).status).toBe(200);
    const listed = (await ada.call("GET", "/shell/apps/installed")).body.apps;
    expect(
      Object.fromEntries(
        listed.map((app: { id: string; dependents: string[] }) => [
          app.id,
          app.dependents,
        ]),
      ),
    ).toEqual({
      alone: [],
      board: ["wall"],
      notes: ["board", "wall"],
      wall: [],
    });

    const refused = await ada.call("DELETE", "/shell/apps/notes", {
      with: ["board"],
    });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toEqual({
      name: "Conflict",
      message: "Removing Notes also removes board, wall: name exactly those.",
      removes: ["board", "wall"],
      from: "platform",
    });
    expect((await hello(platform, ada, workspace)).status).toBe(200);

    const removed = await ada.call("DELETE", "/shell/apps/notes", {
      with: ["wall", "board"],
    });
    expect(removed.body).toEqual({
      app: "notes",
      version: null,
      removed: ["notes", "board", "wall"],
      message: "Notes is removed, and with it board, wall. Their data is kept.",
    });
    expect(
      (await ada.call("GET", "/shell/apps")).body.apps.map(
        (app: { id: string }) => app.id,
      ),
    ).toEqual(["alone"]);
    // Out of the router: no app serves the API, and a frame of it is refused.
    const token = await ada.frameToken("alone");
    expect(
      (
        await frameCall(
          platform.url,
          token,
          `/api/w/${workspace}/test.bb.notes/hello`,
        )
      ).status,
    ).toBe(404);
    expect(
      (await ada.call("POST", "/shell/token", { app: "notes" })).status,
    ).toBe(404);
    // Its data is kept; its versions' files are deleted.
    expect(existsSync(join(platform.dataDir, "apps/notes/starts.txt"))).toBe(
      true,
    );
    expect(existsSync(join(platform.dataDir, "versions/notes"))).toBe(false);
    expect(existsSync(join(platform.dataDir, "versions/board"))).toBe(false);

    // Installed again, it finds its data, and numbers its version after the last.
    const again = await install(ada, notes("1"));
    expect(again.body.version).toBe(2);
    expect(
      readFileSync(join(platform.dataDir, "apps/notes/starts.txt"), "utf8"),
    ).toBe("1\n1\n");
    expect(
      (await ada.call("DELETE", "/shell/apps/alone", { with: [] })).body
        .message,
    ).toBe("alone is removed. Its data is kept.");
    expect(
      (await ada.call("DELETE", "/shell/apps/alone", { with: [] })).body.error
        .message,
    ).toBe("There is no app alone installed here.");
  });
});

describe("after a restart", () => {
  test("the same set and the same live versions; a removed app that comes with bb box stays removed and can be installed again; an owner's version over one survives", async () => {
    const dataDir = tempDir("restart");
    const apps = appsDir(fixture("apps", "drawn"), fixture("apps", "loose"));
    const { platform, ada, workspace } = await withTwo({ dataDir, apps });
    // A fresh data folder: every app of the apps folder, installed, version 1, live.
    expect((await ada.call("GET", "/shell/apps/installed")).body.apps).toEqual([
      {
        id: "drawn",
        name: "Drawn",
        live: 1,
        comesWithBbBox: true,
        usesEveryApi: false,
        dependents: [],
        versions: [
          {
            n: 1,
            source: "bb-box",
            installedBy: null,
            installedAt: expect.any(Number),
            state: "ready",
          },
        ],
        dataKept: false,
        repository: false,
      },
      {
        id: "loose",
        name: "Loose",
        live: 1,
        comesWithBbBox: true,
        usesEveryApi: false,
        dependents: [],
        versions: [expect.objectContaining({ n: 1, source: "bb-box" })],
        dataKept: false,
        repository: false,
      },
    ]);
    expect((await install(ada, notes("1"))).status).toBe(200);
    expect((await install(ada, notes("2"))).status).toBe(200);
    expect(
      (await ada.call("POST", "/shell/apps/notes/live", { version: 1 })).status,
    ).toBe(200);
    expect(
      (
        await install(
          ada,
          appArchive({ id: "drawn", name: "Drawn by Ada", version: "2" }),
        )
      ).body.version,
    ).toBe(2);
    expect(
      (await ada.call("DELETE", "/shell/apps/loose", { with: [] })).status,
    ).toBe(200);
    const shown = async (person: Person) =>
      (await person.call("GET", "/shell/apps")).body.apps.map(
        (app: { id: string; name: string; version: number }) =>
          `${app.id} ${app.name} ${app.version}`,
      );
    const before = await shown(ada);
    expect(before).toEqual(["drawn Drawn by Ada 2", "notes Notes 1"]);

    await platform.stop();
    const again = await startPlatform({ dataDir, apps });
    // Version 1 of notes, started again from its folder in the data folder.
    await again.waitFor(/\[notes\] ready on/, 60_000);
    const ada2 = new Person(again.url);
    await ada2.signIn("ada@example.com");
    expect(await shown(ada2)).toEqual(before);
    expect((await hello(again, ada2, workspace)).body.version).toBe("1");
    expect(await page(again, "drawn")).toContain("<h1>Drawn by Ada 2</h1>");
    const loose = (
      await ada2.call("GET", "/shell/apps/installed")
    ).body.apps.find((app: { id: string }) => app.id === "loose");
    expect(loose).toMatchObject({ live: null, comesWithBbBox: true });

    const installedAgain = await ada2.call("POST", "/shell/apps/loose/again");
    expect(installedAgain.body).toEqual({
      app: "loose",
      version: 1,
      message: "Loose version 1 is live.",
    });
    // Back to the version that came with bb box.
    expect(
      (await ada2.call("POST", "/shell/apps/drawn/live", { version: 1 }))
        .status,
    ).toBe(200);
    expect(await shown(ada2)).toEqual([
      "drawn Drawn 1",
      "loose Loose 1",
      "notes Notes 1",
    ]);
    await again.stop();

    // The apps folder no longer has loose: its version is gone, and the app with it.
    const third = await startPlatform({
      dataDir,
      apps: appsDir(fixture("apps", "drawn")),
    });
    const ada3 = new Person(third.url);
    await ada3.signIn("ada@example.com");
    expect(await shown(ada3)).toEqual(["drawn Drawn 1", "notes Notes 1"]);
    // The line can reach this test after the page already shows the app gone.
    await third.waitFor(/removed loose: the apps folder no longer has loose\./);
    expect(
      (await ada3.call("POST", "/shell/apps/loose/again")).body.error.message,
    ).toBe(
      "loose does not come with this bb box, and has no repository here with a main.",
    );
  });
});

describe("only the owner", () => {
  test("a member is refused on every changing route, and on the list of versions; sees the apps", async () => {
    const { ada, bea } = await withTwo({
      apps: appsDir(fixture("apps", "loose")),
    });
    expect((await install(ada, notes("1"))).status).toBe(200);
    const refused = [
      await install(bea, notes("2")),
      await bea.call("POST", "/shell/apps/notes/live", { version: 1 }),
      await bea.call("POST", "/shell/apps/loose/again"),
      await bea.call("DELETE", "/shell/apps/notes", { with: [] }),
      await bea.call("GET", "/shell/apps/installed"),
    ];
    for (const answer of refused) {
      expect(answer.status).toBe(403);
      expect(answer.body.error.message).toBe("Only the owner can do this.");
    }
    expect(
      (await bea.call("GET", "/shell/apps")).body.apps.map(
        (app: { id: string }) => app.id,
      ),
    ).toEqual(["loose", "notes"]);
    // A page of another origin cannot act as the owner's shell.
    expect((await install(ada.from("null"), notes("2"))).status).toBe(403);
    expect(
      (await ada.call("GET", "/shell/apps/installed")).body.apps.find(
        (app: { id: string }) => app.id === "notes",
      ).live,
    ).toBe(1);
  });
});
