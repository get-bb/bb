/** Loading apps and the schema language (docs/protocol/1-manifest.md). */
import { catalogOf } from "@bb-next/app-kit";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { helloApi } from "../../apps/hello/src/api.ts";
import { loadApps } from "../src/apps.ts";
import { checkSchema, validate } from "../src/schema.ts";
import { appsDir, cleanUp, fixture, helloApp, Person, startPlatform, tempDir } from "./platform.ts";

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
    ["Ada", "The input must be an object."],
  ];
  for (const [value, message] of cases) {
    test(`${JSON.stringify(value)}: ${message ?? "fits"}`, () => {
      expect(validate(schema, value, {})).toBe(message);
    });
  }

  test("anything outside the subset is refused", () => {
    expect(checkSchema(schema, "input", {})).toBeUndefined();
    expect(checkSchema({ type: "object", additionalProperties: false }, "input", {})).toBe(
      'input has "additionalProperties", which the schema language does not have.',
    );
    expect(checkSchema({ type: "string", pattern: "^a" }, "input", {})).toMatch(/"pattern"/);
  });
});
