/**
 * The catalog the platform reads is the one Agents' contracts make, and the platform takes it:
 * every schema in its language, and what the lowering loosens never stricter than TypeBox.
 */
import { readFileSync } from "node:fs";
import {
  MAX_APP_SETTINGS_BYTES,
  MAX_KEPT_VALUE_BYTES,
} from "@bb-box/agents-plugin";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";
import { checkSchema, validate } from "../../../platform/src/schema.ts";
import { catalogOperationName } from "@bb-box/agents-protocol";
import { API_NAME, SERVED, servedOperations } from "../src/api.ts";
import { catalogOf, lower } from "../src/catalog.ts";

const onDisk = JSON.parse(
  readFileSync(new URL("../api.json", import.meta.url), "utf8"),
);

describe("Agents' catalog", () => {
  it("is what the contracts make now: `pnpm build` writes it", () => {
    expect(onDisk).toEqual(catalogOf(API_NAME, servedOperations()));
  });

  it("serves the operations it lists, privately, each with Agents' errors", () => {
    expect(Object.keys(onDisk.operations).sort()).toEqual(
      ["items.list", ...SERVED.map(catalogOperationName)].sort(),
    );
    // A name with a "-" is not one a catalog takes: Agents' is written in camel case there.
    expect(onDisk.operations["modelAccess.completeSignIn"]).toMatchObject({
      kind: "mutation",
      permission: "write",
    });
    expect(onDisk.operations["model-access.completeSignIn"]).toBeUndefined();
    for (const [name, op] of Object.entries<{
      visibility: string;
      errors: string[];
    }>(onDisk.operations)) {
      expect(op.visibility, name).toBe(
        name === "items.list" ? "public" : "private",
      );
      expect(op.errors, name).toEqual(
        expect.arrayContaining(["NotFound", "Denied", "Invalid"]),
      );
    }
    // What everyone shares is changed by the owner alone.
    expect(onDisk.operations["server.setSettings"].permission).toBe("admin");
    expect(onDisk.operations["workspaces.list"]).toBeUndefined();
    expect(onDisk.permissions.admin.grantedTo).toBe("owner");
    expect(onDisk.operations["threads.send"]).toMatchObject({
      kind: "mutation",
      permission: "write",
      maxInputBytes: 2 * 1024 * 1024,
    });
    expect(onDisk.operations["threads.state"]).toMatchObject({
      kind: "query",
      permission: "read",
    });
    // Settings as large as the handler keeps, in bytes, get past the platform to it.
    expect(
      onDisk.operations["users.saveAppSettings"].maxInputBytes,
    ).toBeGreaterThan(MAX_APP_SETTINGS_BYTES);
    // And what a page keeps, however JSON writes it (a control character as six).
    expect(onDisk.operations["users.keep"].maxInputBytes).toBeGreaterThan(
      6 * MAX_KEPT_VALUE_BYTES,
    );
    // A thread's topic is asked about; a member's is theirs alone.
    expect(onDisk.topics.thread).toMatchObject({ keyed: true, keys: "ask" });
    expect(onDisk.topics.member).toMatchObject({ keyed: true, keys: "own" });
  });

  it("is in the platform's schema language throughout", () => {
    for (const [name, op] of Object.entries<{
      input: unknown;
      output: unknown;
    }>(onDisk.operations)) {
      expect(checkSchema(op.input, `${name}.input`, {}), name).toBeUndefined();
      expect(
        checkSchema(op.output, `${name}.output`, {}),
        name,
      ).toBeUndefined();
    }
    for (const [name, topic] of Object.entries<{ event: unknown }>(
      onDisk.topics,
    )) {
      expect(
        checkSchema(topic.event, `${name}.event`, {}),
        name,
      ).toBeUndefined();
    }
  });
});

describe("lowering a TypeBox schema", () => {
  const takes = (schema: ReturnType<typeof Type.Object>, value: unknown) => ({
    typebox: Value.Check(schema, value),
    platform:
      validate(lower(JSON.parse(JSON.stringify(schema))), value, {}) ===
      undefined,
  });

  it("keeps what the platform can check, and drops what it cannot", () => {
    const schema = Type.Object({
      id: Type.String({ minLength: 1, maxLength: 8, pattern: "^[a-z]+$" }),
      count: Type.Optional(Type.Integer({ minimum: 0, exclusiveMaximum: 10 })),
      tags: Type.Array(Type.String(), { maxItems: 2 }),
      kind: Type.Union([Type.Literal("a"), Type.Literal("b")]),
      by: Type.Record(Type.String(), Type.Number()),
    });
    expect(lower(JSON.parse(JSON.stringify(schema)))).toEqual({
      type: "object",
      properties: {
        id: { type: "string", minLength: 1, maxLength: 8 },
        count: { type: "integer", minimum: 0 },
        tags: { type: "array", items: { type: "string" } },
        kind: { enum: ["a", "b"] },
        by: { type: "object" },
      },
      required: ["id", "tags", "kind", "by"],
    });
    // What it dropped, the kernel still refuses; the platform lets it through to be refused.
    expect(takes(schema, { id: "ABC", tags: [], kind: "a", by: {} })).toEqual({
      typebox: false,
      platform: true,
    });
    expect(takes(schema, { id: "abc", tags: [], kind: "c", by: {} })).toEqual({
      typebox: false,
      platform: false,
    });
  });

  it("makes a union a oneOf only where no value can match two of its branches", () => {
    expect(lower({ anyOf: [{ type: "string" }, { type: "null" }] })).toEqual({
      oneOf: [{ type: "string" }, { type: "null" }],
    });
    const tagged = {
      anyOf: [
        {
          type: "object",
          properties: { type: { const: "a" } },
          required: ["type"],
        },
        {
          type: "object",
          properties: { type: { const: "b" } },
          required: ["type"],
        },
      ],
    };
    expect(lower(tagged)).toHaveProperty("oneOf");
    // Two objects told apart by nothing: either could match the same value, so the union is
    // loosened to its type.
    expect(
      lower({
        anyOf: [
          { type: "object", properties: { a: { type: "string" } } },
          { type: "object", properties: { b: { type: "string" } } },
        ],
      }),
    ).toEqual({ type: ["object"] });
    expect(lower({ anyOf: [{ type: "number" }, { type: "integer" }] })).toEqual(
      {
        type: ["number"],
      },
    );
    // Anything at all, where a branch is anything.
    expect(lower({ anyOf: [{}, { type: "string" }] })).toEqual({});
  });
});
