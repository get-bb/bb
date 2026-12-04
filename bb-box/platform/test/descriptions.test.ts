/**
 * Descriptions in the catalog (docs/protocol/1-manifest.md): the API, a permission, an operation,
 * a topic, a raw route and a schema may each say in words what they are. They are accepted, kept
 * as written, and served; a description is never checked against a value.
 */
import {
  apiOf,
  catalogOf,
  defineApi,
  mutation,
  query,
  s,
  topic,
} from "@bb-box/app-kit";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { loadApps } from "../src/apps.ts";
import { validate } from "../src/schema.ts";
import { cleanUp, fixture, frameCall, tempDir, withTwo } from "./platform.ts";

afterEach(cleanUp);

/** A catalog with a description at every place one may go, written with app-kit. */
const described = defineApi({
  name: "test.bb.words",
  description: "Notes kept for the workspace.",
  permissions: {
    read: {
      title: "Read notes",
      grantedTo: "member",
      description: "Everyone in the workspace reads the notes.",
    },
  },
  operations: {
    list: query({
      description: "Every note, newest first.",
      permission: "read",
      input: s.object(
        {
          limit: s.optional(
            s.integer({ minimum: 1, description: "At most this many." }),
          ),
          kind: s.optional(
            s.describe(
              s.oneOf(s.literal("short"), s.literal("long")),
              "Which notes.",
            ),
          ),
        },
        { description: "What to list." },
      ),
      output: s.object({
        notes: s.array(s.string({ description: "A note's text." }), {
          description: "The notes.",
        }),
        done: s.boolean({ description: "Whether there are no more." }),
        nothing: s.optional(s.null({ description: "Always null." })),
        order: s.enum(["new", "old"], { description: "Their order." }),
        weight: s.number({ description: "A number." }),
      }),
    }),
    add: mutation({
      description: "Adds a note.",
      permission: "read",
      input: s.object({ text: s.string({ maxLength: 10 }) }),
      output: s.object({}),
    }),
  },
  topics: {
    changed: topic({
      description: "A note was added.",
      permission: "read",
      keyed: false,
      events: {
        added: s.object(
          { text: s.string() },
          { description: "The note that was added." },
        ),
      },
    }),
  },
  raw: {
    "/files": {
      description: "The notes' attachments, by name.",
      permission: "read",
    },
  },
});

/** An app's folder in an apps folder, serving `catalog` with the plain fixture backend. */
const appWith = (catalog: unknown) => {
  const apps = join(tempDir("apps"), "apps");
  const dir = join(apps, "words");
  mkdirSync(join(dir, "public"), { recursive: true });
  copyFileSync(fixture("installs", "backend.mjs"), join(dir, "main.mjs"));
  writeFileSync(join(dir, "version.txt"), "1\n");
  writeFileSync(join(dir, "public", "index.html"), "<h1>Words</h1>\n");
  writeFileSync(
    join(dir, "app.json"),
    JSON.stringify({
      id: "words",
      name: "Words",
      backend: { start: "node main.mjs" },
      frontend: { dir: "public" },
      api: "api.json",
    }),
  );
  writeFileSync(join(dir, "api.json"), JSON.stringify(catalog));
  return apps;
};

describe("descriptions", () => {
  test("are accepted at every place, kept as written, and app-kit writes and reads them back", () => {
    const catalog = catalogOf(described);
    expect(catalog.description).toBe("Notes kept for the workspace.");
    expect(catalog.operations.list).toMatchObject({
      description: "Every note, newest first.",
      input: {
        description: "What to list.",
        properties: {
          limit: { description: "At most this many." },
          kind: { description: "Which notes." },
        },
      },
    });
    expect(catalog.topics.changed).toMatchObject({
      description: "A note was added.",
      event: { oneOf: [{ description: "The note that was added." }] },
    });
    expect(catalog.raw).toEqual([
      {
        prefix: "/files",
        description: "The notes' attachments, by name.",
        visibility: "public",
        permission: "read",
      },
    ]);
    // The round trip: api.json read back by apiOf is written again as it was.
    const json = JSON.parse(JSON.stringify(catalog));
    expect(catalogOf(apiOf(json))).toEqual(json);

    const { apps, refused } = loadApps(appWith(json));
    expect(refused).toEqual([]);
    const api = apps[0]!.api!;
    expect(api.description).toBe("Notes kept for the workspace.");
    expect(api.permissions["read"]!.description).toBe(
      "Everyone in the workspace reads the notes.",
    );
    expect(api.operations["list"]!.description).toBe(
      "Every note, newest first.",
    );
    expect(api.topics["changed"]!.description).toBe("A note was added.");
    expect(api.raw[0]!.description).toBe("The notes' attachments, by name.");
    expect(api.json).toEqual(json);
  });

  test("a description is never checked against a value", () => {
    const schema = catalogOf(described).operations["list"]!.input;
    expect(validate(schema, { limit: 2, kind: "short" }, {})).toBeUndefined();
    expect(validate(schema, { limit: 0 }, {})).toBe(
      "`limit` must be at least 1.",
    );
  });

  test("one that is not a string is refused, naming where it is", () => {
    const base = JSON.parse(JSON.stringify(catalogOf(described)));
    const refusedWith = (change: (catalog: any) => void) => {
      const catalog = structuredClone(base);
      change(catalog);
      return loadApps(appWith(catalog)).refused;
    };
    expect(refusedWith((c) => (c.description = 1))).toEqual([
      'apps/words/api.json: "description" must be a string.',
    ]);
    expect(refusedWith((c) => (c.permissions.read.description = []))).toEqual([
      "apps/words/api.json: permissions.read.description must be a string.",
    ]);
    expect(refusedWith((c) => (c.operations.list.description = null))).toEqual([
      "apps/words/api.json: operations.list.description must be a string.",
    ]);
    expect(refusedWith((c) => (c.topics.changed.description = {}))).toEqual([
      "apps/words/api.json: topics.changed.description must be a string.",
    ]);
    expect(refusedWith((c) => (c.raw[0].description = true))).toEqual([
      "apps/words/api.json: raw[0].description must be a string.",
    ]);
    expect(
      refusedWith(
        (c) => (c.operations.add.input.properties.text.description = 3),
      ),
    ).toEqual([
      "apps/words/api.json: operations.add.input.properties.text.description must be a string.",
    ]);
  });

  test("are served with the catalog", async () => {
    const json = JSON.parse(JSON.stringify(catalogOf(described)));
    const { platform, ada, workspace } = await withTwo({ apps: appWith(json) });
    const token = await ada.frameToken("words");
    const served = await fetch(
      `${platform.url}/api/w/${workspace}/catalog/test.bb.words`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(served.status).toBe(200);
    expect(await served.json()).toEqual(json);
    // And the operation is called as any other, once its backend answers.
    await platform.waitFor(/\[words\] ready on/);
    const called = await frameCall(
      platform.url,
      token,
      `/api/w/${workspace}/test.bb.words/list`,
      { limit: 3 },
    );
    expect(called.status).toBe(200);
  });
});
