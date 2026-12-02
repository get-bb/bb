/** Loading apps and the schema language (docs/protocol/1-manifest.md). */
import { catalogOf } from "@bb-next/app-kit";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { helloApi } from "../../apps/hello/src/api.ts";
import { loadApps } from "../src/apps.ts";
import { checkSchema, refCycle, validate } from "../src/schema.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  helloApp,
  Person,
  raw,
  startPlatform,
  tempDir,
} from "./platform.ts";

afterEach(cleanUp);

/** An apps directory with one app made of these files. */
const oneApp = (files: Record<string, unknown>) => {
  const dir = join(tempDir("app"), "apps");
  mkdirSync(join(dir, "x"), { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(
      join(dir, "x", name),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  }
  return loadApps(dir);
};

const catalog = (operation: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  "app.json": { id: "x", name: "X", backend: { start: "true" }, api: "api.json" },
  "api.json": {
    name: "test.bb.x",
    permissions: { read: { title: "Read", grantedTo: "member" } },
    operations: {
      go: {
        kind: "query",
        visibility: "public",
        permission: "read",
        input: { type: "object" },
        output: { type: "object" },
        errors: [],
        ...operation,
      },
    },
    ...extra,
  },
});

describe("loading", () => {
  test("a bad manifest and a bad schema are refused with a sentence; the others load", () => {
    const { apps, refused } = loadApps(fixture("bad-apps"));
    expect(apps.map((app) => app.id)).toEqual(["fine"]);
    expect(refused).toEqual([
      'bad-apps/bad-manifest/app.json: "id" must be lowercase letters, digits and "-".',
      'bad-apps/bad-schema/api.json: operations.send.input.properties.email has "format", which the schema language does not have.',
    ]);
  });

  test("more ways a catalog is refused", () => {
    const refusedFor = (files: Record<string, unknown>) => oneApp(files).refused[0];
    expect(refusedFor(catalog({ permission: "write" }))).toBe(
      "apps/x/api.json: operations.go.permission must name one of the catalog's permissions.",
    );
    expect(refusedFor(catalog({ input: { $ref: "#/$defs/missing" } }))).toBe(
      'apps/x/api.json: operations.go.input.$ref points to "#/$defs/missing", which $defs does not have.',
    );
    expect(refusedFor(catalog({ kind: "action" }))).toBe(
      'apps/x/api.json: operations.go.kind must be "query" or "mutation".',
    );
    expect(refusedFor(catalog({ input: { type: "date" } }))).toMatch(
      /operations\.go\.input\.type must be one of/,
    );
    expect(refusedFor({ ...catalog({}), "api.json": "{ not json" })).toMatch(
      /^apps\/x\/api\.json: it is not valid JSON/,
    );
    expect(refusedFor({ "app.json": { id: "x", name: "X" } })).toBe(
      "apps/x/app.json: an app needs a backend, a frontend, or both.",
    );
    expect(refusedFor({ "app.json": { id: "x", name: "X", frontend: { dir: "dist" } } })).toBe(
      'apps/x/app.json: "frontend.dir" (dist) has no index.html. Build the frontend first.',
    );
    expect(refusedFor({ "app.json": { id: "x", name: "X", frontend: { dir: "../.." } } })).toBe(
      'apps/x/app.json: "frontend.dir" must be a folder inside the app\'s folder.',
    );
    expect(
      oneApp(
        catalog({ input: { $ref: "#/$defs/thing" } }, { $defs: { thing: { type: "object" } } }),
      ).refused,
    ).toEqual([]);
  });

  test("a backend's env names variables, and none the platform sets itself", () => {
    const withEnv = (env: unknown) =>
      oneApp({ "app.json": { id: "x", name: "X", backend: { start: "true", env } } });
    expect(withEnv(["ANTHROPIC_API_KEY", "DOCODE_*"]).apps[0]?.backend?.env).toEqual([
      "ANTHROPIC_API_KEY",
      "DOCODE_*",
    ]);
    for (const [env, problem] of [
      ["ANTHROPIC_API_KEY", "must be a list of variable names"],
      [["*"], "must be a list of variable names"],
      [["A-B"], "must be a list of variable names"],
      [["BB_APP_TOKEN"], "names BB_APP_TOKEN, but the platform sets BB_APP_TOKEN itself."],
      [["BB_*"], "names BB_*, but the platform sets BB_APP itself."],
      [["PORT"], "names PORT, but the platform sets PORT itself."],
    ] as const) {
      expect(withEnv(env).refused[0], JSON.stringify(env)).toContain(problem);
    }
  });

  test("a backend's open routes are path prefixes, each once", () => {
    const withOpen = (open: unknown) =>
      oneApp({ "app.json": { id: "x", name: "X", backend: { start: "true", open } } });
    expect(withOpen(["/computers", "/pages/files"]).apps[0]?.backend?.open).toEqual([
      "/computers",
      "/pages/files",
    ]);
    for (const open of ["/computers", ["computers"], ["/a/"], ["/a/.."], ["/a", "/a"], [""]]) {
      expect(withOpen(open).refused[0], JSON.stringify(open)).toBe(
        'apps/x/app.json: "backend.open" must be a list of different path prefixes like "/computers".',
      );
    }
  });

  test("a backend may ask for up to 60 seconds to stop; 3 unless it asks", () => {
    const withStop = (stopSeconds: unknown) =>
      oneApp({ "app.json": { id: "x", name: "X", backend: { start: "true", stopSeconds } } });
    expect(withStop(undefined).apps[0]?.backend?.stopSeconds).toBe(3);
    expect(withStop(25).apps[0]?.backend?.stopSeconds).toBe(25);
    for (const stopSeconds of [0, 61, 2.5, "25"]) {
      expect(withStop(stopSeconds).refused[0], String(stopSeconds)).toBe(
        'apps/x/app.json: "backend.stopSeconds" must be a whole number of seconds from 1 to 60.',
      );
    }
  });

  test("an operation may declare its own input limit, up to 2 MB", () => {
    const refusedFor = (files: Record<string, unknown>) => oneApp(files).refused[0];
    expect(refusedFor(catalog({ maxInputBytes: 2 * 1024 * 1024 }))).toBeUndefined();
    expect(refusedFor(catalog({ maxInputBytes: 1000 }))).toBeUndefined();
    for (const limit of [0, 2 * 1024 * 1024 + 1, 1.5, "1MB"]) {
      expect(refusedFor(catalog({ maxInputBytes: limit })), String(limit)).toBe(
        "apps/x/api.json: operations.go.maxInputBytes must be a whole number of bytes from 1 to 2097152.",
      );
    }
  });

  test("names inherited from Object are not permissions, defs or names", () => {
    const refusedFor = (files: Record<string, unknown>) => oneApp(files).refused[0];
    expect(refusedFor(catalog({ permission: "constructor" }))).toBe(
      "apps/x/api.json: operations.go.permission must name one of the catalog's permissions.",
    );
    expect(refusedFor(catalog({ input: { $ref: "#/$defs/toString" } }))).toMatch(
      /which \$defs does not have/,
    );
  });

  test("operation and topic names have parts that start with a letter; raw prefixes no dots", () => {
    for (const name of [".", "..", "a..b", "1a", "a.", ".a"]) {
      const files = catalog({});
      const api = files["api.json"] as Record<string, any>;
      api["operations"] = { [name]: api["operations"]["go"] };
      expect(oneApp(files).refused[0], name).toMatch(/an operation's name/);
    }
    for (const prefix of ["/a/../b", "/.", "/a/", "//a", "a"]) {
      expect(
        oneApp(catalog({}, { raw: [{ prefix, visibility: "public", permission: "read" }] }))
          .refused[0],
        prefix,
      ).toMatch(/prefix must be a path/);
    }
  });

  test("schemas are bounded: nesting, and $ref cycles that consume nothing", () => {
    let deep: Record<string, unknown> = { type: "string" };
    for (let i = 0; i < 40; i++) deep = { type: "array", items: deep };
    expect(oneApp(catalog({ input: deep })).refused[0]).toMatch(/nests deeper than 32/);
    const cycle = catalog(
      { input: { $ref: "#/$defs/a" } },
      { $defs: { a: { oneOf: [{ $ref: "#/$defs/b" }] }, b: { $ref: "#/$defs/a" } } },
    );
    expect(oneApp(cycle).refused[0]).toMatch(/leads back to itself/);
    const tree = catalog(
      { input: { $ref: "#/$defs/n" } },
      { $defs: { n: { type: "object", properties: { child: { $ref: "#/$defs/n" } } } } },
    );
    expect(oneApp(tree).refused).toEqual([]);
  });

  test("links are followed only within the app's folder", () => {
    const dir = join(tempDir("links"), "apps");
    const make = (name: string, files: Record<string, string>, links: Record<string, string>) => {
      mkdirSync(join(dir, name, "public"), { recursive: true });
      for (const [file, content] of Object.entries(files))
        writeFileSync(join(dir, name, file), content);
      for (const [file, target] of Object.entries(links))
        symlinkSync(target, join(dir, name, file));
    };
    make(
      "leaky",
      {
        "app.json": JSON.stringify({ id: "leaky", name: "L", frontend: { dir: "public" } }),
        "public/index.html": "<p>ok</p>",
      },
      { "public/link.txt": "/etc/hostname" },
    );
    make(
      "outside",
      { "app.json": JSON.stringify({ id: "outside", name: "O", frontend: { dir: "public" } }) },
      { "public/index.html": "/etc/hostname" },
    );
    make(
      "catalog",
      {
        "app.json": JSON.stringify({
          id: "catalog",
          name: "C",
          backend: { start: "true" },
          api: "api.json",
        }),
      },
      { "api.json": join(helloApp, "api.json") },
    );
    symlinkSync(join(dir, "nowhere"), join(dir, "broken"));
    const { apps, refused } = loadApps(dir);
    expect(apps.map((app) => app.id)).toEqual(["leaky"]);
    expect(refused).toEqual([
      "apps/broken: the folder cannot be read (a broken link?).",
      "apps/catalog/api.json: it leads outside the app's folder.",
      'apps/outside/app.json: "frontend.dir" (public) has no index.html. Build the frontend first.',
    ]);
  });

  test("a link out of the app's folder is not served", async () => {
    const dir = join(tempDir("served"), "apps");
    mkdirSync(join(dir, "leaky", "public"), { recursive: true });
    writeFileSync(
      join(dir, "leaky", "app.json"),
      JSON.stringify({ id: "leaky", name: "L", frontend: { dir: "public" } }),
    );
    writeFileSync(join(dir, "leaky", "public", "index.html"), "<p>the app</p>");
    symlinkSync("/etc/hostname", join(dir, "leaky", "public", "link.txt"));
    const platform = await startPlatform({ apps: dir });
    const answer = await raw(platform.port, "GET", "/apps/leaky/link.txt", {
      "sec-fetch-dest": "iframe",
    });
    expect(answer.body.text).toBe("<p>the app</p>");
  });

  test("the platform logs refused apps and serves the rest", async () => {
    const platform = await startPlatform({ apps: fixture("bad-apps") });
    expect(platform.output()).toContain(
      'refused bad-apps/bad-schema/api.json: operations.send.input.properties.email has "format"',
    );
    const ada = new Person(platform.url);
    await ada.signUp("Ada", "ada@example.com", { setup: platform.setupToken! });
    expect((await ada.call("GET", "/shell/apps")).body.apps).toEqual([
      { id: "fine", name: "Fine" },
    ]);
  });

  test("an app's icon is an SVG file in its folder; anything else is refused", () => {
    const backend = { id: "x", name: "X", backend: { start: "true" } };
    const drawn = oneApp({ "app.json": { ...backend, icon: "icon.svg" }, "icon.svg": "<svg/>" });
    expect(drawn.refused).toEqual([]);
    expect(drawn.apps[0]!.icon).toMatch(/\/x\/icon\.svg$/);
    expect(oneApp({ "app.json": backend }).apps[0]!.icon).toBeUndefined();
    const refusal =
      'apps/x/app.json: "icon" must be the path of an SVG file inside the app\'s folder.';
    for (const [icon, files] of [
      ["icon.png", { "icon.png": "png" }],
      ["missing.svg", {}],
      ["../x.svg", {}],
      [3, {}],
    ] as const) {
      expect(oneApp({ "app.json": { ...backend, icon }, ...files }).refused, String(icon)).toEqual([
        refusal,
      ]);
    }
    // A link out of the app's folder is not an icon either.
    const dir = join(tempDir("icon-link"), "apps");
    mkdirSync(join(dir, "x"), { recursive: true });
    writeFileSync(join(dir, "x", "app.json"), JSON.stringify({ ...backend, icon: "icon.svg" }));
    symlinkSync(join(fixture("apps", "drawn"), "icon.svg"), join(dir, "x", "icon.svg"));
    expect(loadApps(dir).refused).toEqual([refusal]);
  });

  test("an app's rail entries: a few, each a label, an SVG icon in its folder and a path", () => {
    const frontend = { id: "x", name: "X", frontend: { dir: "public" } };
    const files = { "public/index.html": "<p>x</p>", "a.svg": "<svg/>" };
    const app = (rail: unknown) => {
      const dir = join(tempDir("rail"), "apps");
      mkdirSync(join(dir, "x", "public"), { recursive: true });
      writeFileSync(join(dir, "x", "app.json"), JSON.stringify({ ...frontend, rail }));
      for (const [name, content] of Object.entries(files))
        writeFileSync(join(dir, "x", name), content);
      return loadApps(dir);
    };
    const entry = { label: "Settings", icon: "a.svg", path: "/settings" };
    const fine = app([entry, { ...entry, label: "Search", path: "/?search=1" }]);
    expect(fine.refused).toEqual([]);
    expect(fine.apps[0]!.rail.map(({ label, path }) => [label, path])).toEqual([
      ["Settings", "/settings"],
      ["Search", "/?search=1"],
    ]);
    expect(app(undefined).apps[0]!.rail).toEqual([]);
    expect(app(Array(5).fill(entry)).refused).toEqual([
      'apps/x/app.json: "rail" may list at most 4 entries.',
    ]);
    expect(app({}).refused).toEqual([
      'apps/x/app.json: "rail" must be a list of entries, and needs a frontend.',
    ]);
    const bad = (n: number) =>
      `apps/x/app.json: rail[${n}] must be { "label": "<a name, 40 characters at most>", "icon": "<an SVG file inside the app's folder>", "path": "/<a path in the app, and a query if it needs one>" }.`;
    for (const wrong of [
      { ...entry, label: "" },
      { ...entry, label: "x".repeat(41) },
      { ...entry, path: "settings" },
      { ...entry, path: "//elsewhere" },
      { ...entry, path: "/settings#top" },
      { ...entry, path: "/a/../settings" },
      { ...entry, icon: "missing.svg" },
      { ...entry, icon: "public/index.html" },
      { label: "Settings", path: "/settings" },
      "Settings",
    ]) {
      expect(app([entry, wrong]).refused, JSON.stringify(wrong)).toEqual([bad(1)]);
    }
    const backendOnly = oneApp({
      "app.json": { id: "x", name: "X", backend: { start: "true" }, rail: [entry] },
      "a.svg": "<svg/>",
    });
    expect(backendOnly.refused).toEqual([
      'apps/x/app.json: "rail" must be a list of entries, and needs a frontend.',
    ]);
  });

  test("an app's icons are served under /icons/<app-id> as its files are, and listed for the shell", async () => {
    const platform = await startPlatform({ apps: appsDir(fixture("apps", "drawn")) });
    const icon = await raw(platform.port, "GET", "/icons/drawn", { "sec-fetch-dest": "image" });
    expect(icon.status).toBe(200);
    expect(icon.body.text).toBe(readFileSync(fixture("apps", "drawn", "icon.svg"), "utf8"));
    expect(icon.headers["content-type"]).toBe("image/svg+xml");
    // The headers of every file of the app's: its frontend's page has the same.
    const page = await raw(platform.port, "GET", "/apps/drawn/", { "sec-fetch-dest": "iframe" });
    expect(icon.headers["content-security-policy"]).toBe(page.headers["content-security-policy"]);
    expect(icon.headers["content-security-policy"]).toMatch(/^sandbox allow-scripts/);
    expect(icon.headers["x-content-type-options"]).toBe("nosniff");
    expect(icon.headers["access-control-allow-origin"]).toBe("*");
    expect((await raw(platform.port, "GET", "/icons/nope", {})).status).toBe(404);
    // Its rail entries' icons, by their place in the list, with the same headers.
    const settings = await raw(platform.port, "GET", "/icons/drawn/1", {});
    expect(settings.body.text).toBe(
      readFileSync(fixture("apps", "drawn", "rail", "settings.svg"), "utf8"),
    );
    expect(settings.headers["content-security-policy"]).toBe(
      icon.headers["content-security-policy"],
    );
    expect(settings.headers["content-type"]).toBe("image/svg+xml");
    for (const path of ["/icons/drawn/2", "/icons/drawn/01", "/icons/drawn/x"]) {
      expect((await raw(platform.port, "GET", path, {})).status, path).toBe(404);
    }
    const ada = new Person(platform.url);
    await ada.signUp("Ada", "ada@example.com", { setup: platform.setupToken! });
    expect((await ada.call("GET", "/shell/apps")).body.apps).toEqual([
      {
        id: "drawn",
        name: "Drawn",
        icon: "/icons/drawn",
        rail: [
          { label: "Search", icon: "/icons/drawn/0", path: "/?search=1" },
          { label: "Settings", icon: "/icons/drawn/1", path: "/settings" },
        ],
      },
    ]);
  });

  test("hello's api.json is the catalog of its declaration", () => {
    const written = JSON.parse(readFileSync(join(helloApp, "api.json"), "utf8"));
    expect(written).toEqual(JSON.parse(JSON.stringify(catalogOf(helloApi))));
    expect(loadApps(appsDir(helloApp)).refused).toEqual([]);
  });
});

describe("the schema language", () => {
  const schema = {
    type: "object",
    properties: {
      name: { type: "string", minLength: 1, maxLength: 5 },
      age: { type: "integer", minimum: 0 },
      tags: { type: "array", items: { enum: ["a", "b"] } },
      kind: { const: "person" },
      note: { type: ["string", "null"] },
      where: { const: { a: 1, b: 2 } },
    },
    required: ["name"],
  };
  const cases: Array<[unknown, string | undefined]> = [
    [{ name: "Ada" }, undefined],
    [{ name: "Ada", unknown: 1 }, undefined],
    [{ name: "Ada", note: null }, undefined],
    [{}, "`name` is required."],
    [{ name: "" }, "`name` must be at least 1 characters."],
    [{ name: "Adelaide" }, "`name` must be at most 5 characters."],
    [{ name: "Ada", age: 1.5 }, "`age` must be a whole number."],
    [{ name: "Ada", age: -1 }, "`age` must be at least 0."],
    [{ name: "Ada", tags: ["a", "c"] }, '`tags[1]` must be one of "a", "b".'],
    [{ name: "Ada", kind: "robot" }, '`kind` must be "person".'],
    [{ name: "Ada", note: 3 }, "`note` must be a string or a null."],
    [{ name: "😀😀😀😀😀" }, undefined],
    [{ name: "😀😀😀😀😀😀" }, "`name` must be at most 5 characters."],
    [{ name: "Ada", age: 2 ** 60 }, "`age` is too large a whole number."],
    [{ name: "Ada", age: Infinity }, "`age` must be a whole number."],
    [{ name: "Ada", where: { b: 2, a: 1 } }, undefined],
    [{ name: "Ada", where: { a: 1 } }, '`where` must be {"a":1,"b":2}.'],
    ["Ada", "The input must be an object."],
  ];
  for (const [value, message] of cases) {
    test(`${JSON.stringify(value)}: ${message ?? "fits"}`, () => {
      expect(validate(schema, value, {})).toBe(message);
    });
  }

  test("a $ref reached many ways costs once at load, and an input's checking has one budget", () => {
    // Each level offers the next one twice: 2^24 ways down without the budget.
    const defs: Record<string, unknown> = {};
    for (let i = 0; i < 24; i++) {
      defs[`a${i}`] =
        i === 23
          ? { type: "string", minLength: 5 }
          : { oneOf: [{ $ref: `#/$defs/a${i + 1}` }, { $ref: `#/$defs/a${i + 1}` }] };
    }
    let started = performance.now();
    expect(refCycle(defs)).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(100);
    started = performance.now();
    expect(validate({ $ref: "#/$defs/a0" }, "x", defs)).toBe(
      "The input takes too much work to check.",
    );
    expect(performance.now() - started).toBeLessThan(500);
    // An ordinary large input fits within it.
    const items = {
      type: "array",
      items: {
        oneOf: [
          { type: "object", properties: { t: { const: "a" } }, required: ["t"] },
          { type: "integer" },
        ],
      },
    };
    expect(
      validate(
        items,
        Array.from({ length: 25_000 }, (_, i) => (i % 2 ? { t: "a" } : 1)),
        {},
      ),
    ).toBeUndefined();
  });

  test("anything outside the subset is refused", () => {
    expect(checkSchema(schema, "input", {})).toBeUndefined();
    expect(checkSchema({ type: "object", additionalProperties: false }, "input", {})).toBe(
      'input has "additionalProperties", which the schema language does not have.',
    );
    expect(checkSchema({ type: "string", pattern: "^a" }, "input", {})).toMatch(/"pattern"/);
  });
});
