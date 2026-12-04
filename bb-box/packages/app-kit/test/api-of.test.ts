/** `apiOf` reads a catalog written as JSON back into the shape `serve` takes. */
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { apiOf, catalogOf } from "../src/index.ts";

const catalog = (app: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../apps/${app}/api.json`, import.meta.url),
      "utf8",
    ),
  );

test("every catalog in the repository comes back as it was written", () => {
  for (const app of ["hello", "machines", "do-code"]) {
    expect(catalogOf(apiOf(catalog(app)))).toEqual(catalog(app));
  }
});

test("operations, topics and raw routes are in the shape app-kit takes", () => {
  const api = apiOf(catalog("hello"));
  expect(api.operations["greet"]).toMatchObject({
    kind: "mutation",
    permission: "admin",
    errors: ["TooRude"],
    input: { json: { type: "object" } },
  });
  expect(api.topics?.["counter"]?.events["count"]?.json).toEqual({
    type: "object",
    properties: { value: { type: "integer" } },
    required: ["value"],
  });
  expect(api.raw).toEqual({
    "/echo": { visibility: "private", permission: "read" },
  });
});

test("a catalog with no topics or raw routes has none", () => {
  const api = apiOf({
    name: "app.local.notes",
    permissions: { use: { title: "Use notes", grantedTo: "member" } },
    operations: {},
  });
  expect(api.topics).toEqual({});
  expect(api.raw).toEqual({});
});

test("what it cannot read is said in a sentence", () => {
  expect(() => apiOf({})).toThrow(
    'the catalog: it needs a "name", like "app.local.notes".',
  );
  expect(() => apiOf({ name: "app.local.notes", operations: {} })).toThrow(
    'app.local.notes: "permissions" must be an object of named bundles.',
  );
  expect(() =>
    apiOf({
      name: "app.local.notes",
      permissions: {},
      topics: { changed: { event: { type: "object" } } },
    }),
  ).toThrow('app.local.notes: topic changed: "event" must be a oneOf');
});
