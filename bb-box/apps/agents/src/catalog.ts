/**
 * Agents' catalog (docs/protocol/1-manifest.md), made from its contracts: each operation a page
 * may call is one bb box operation of the same name, its TypeBox schemas lowered to the
 * platform's schema language. The kernel still checks every input against the whole TypeBox
 * schema, so what the lowering leaves out is not checked less, only checked once.
 *
 * What the lowering does, keyword by keyword:
 * - kept: `type`, `properties`, `required`, `items`, `enum`, `const`, `minimum`, `maximum`,
 *   `minLength`, `maxLength`;
 * - dropped (the platform's language does not have them): `pattern`, `format`,
 *   `patternProperties` (a record is an object of any properties), `additionalProperties`,
 *   `minItems`, `maxItems`, `uniqueItems`, `exclusiveMinimum`, `exclusiveMaximum`, `default`,
 *   `description` and the rest;
 * - a union of constants is an `enum`; a union whose branches cannot both match one value (each
 *   a type the others are not, or objects told apart by a constant property) is a `oneOf`; any
 *   other union is loosened to the list of its branches' types, or to anything, since a `oneOf`
 *   must match exactly once;
 * - an intersection of objects is one object with all their properties; any other is anything.
 */
import {
  MAX_APP_SETTINGS_BYTES,
  MAX_KEPT_VALUE_BYTES,
  type Op,
} from "@bb-box/agents-plugin";

import { workspaceItems } from "@bb-box/app-kit";

type Json = Record<string, unknown>;

/** The bundles a grant refers to: reading and writing are any member's, `admin` the owner's. */
export const PERMISSIONS = {
  read: { title: "Read and follow threads", grantedTo: "member" },
  write: { title: "Start threads and work in them", grantedTo: "member" },
  admin: {
    title: "Owner only: change what everyone shares",
    grantedTo: "owner",
  },
} as const;

/**
 * The errors every operation may answer with: Agents' own failures (`OpError`), by name. A
 * failure of another kind is the backend's (`BackendFailed`).
 */
export const ERRORS = {
  not_found: "NotFound",
  conflict: "Conflict",
  invalid: "Invalid",
  invalid_input: "Invalid",
  unavailable: "Unavailable",
  forbidden: "Denied",
  denied: "Denied",
  unimplemented: "Unimplemented",
} as const;
const ERROR_NAMES = [...new Set(Object.values(ERRORS))];

/** The longest input an operation takes, where it is more than the platform's 256 KB. */
const LARGE_INPUTS: Readonly<Record<string, number>> = {
  // 200,000 characters of text, up to 800 KB in UTF-8; pictures inline as well, until they go
  // by upload (bb box's slice 2). The platform takes at most 2 MB.
  "threads.send": 2 * 1024 * 1024,
  "threads.create": 2 * 1024 * 1024,
  // The settings the handler keeps, in bytes of JSON, and `{"settings":}` around them.
  "users.saveAppSettings": MAX_APP_SETTINGS_BYTES + 1024,
  // A queued message's words: as long as a message's.
  "threads.queueEdit": 1024 * 1024,
  // One value a page keeps, with its key around it, however JSON writes it: a control character
  // is six (`\u0001`).
  "users.keep": 6 * MAX_KEPT_VALUE_BYTES + 1024,
};

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The JSON types a lowered schema can match, or undefined when it may match anything. */
const typesOf = (schema: Json): Set<string> | undefined => {
  if ("const" in schema) return new Set([jsonType(schema["const"])]);
  if (Array.isArray(schema["enum"]))
    return new Set(schema["enum"].map(jsonType));
  const type = schema["type"];
  if (typeof type === "string")
    return new Set(type === "integer" ? ["number"] : [type]);
  if (Array.isArray(type)) {
    return new Set(
      type.map((one) => (one === "integer" ? "number" : String(one))),
    );
  }
  if (Array.isArray(schema["oneOf"])) {
    const all = new Set<string>();
    for (const branch of schema["oneOf"]) {
      const some = typesOf(branch as Json);
      if (some === undefined) return undefined;
      for (const one of some) all.add(one);
    }
    return all;
  }
  return undefined;
};

const jsonType = (value: unknown): string =>
  value === null
    ? "null"
    : Array.isArray(value)
      ? "array"
      : typeof value === "object"
        ? "object"
        : typeof value === "bigint"
          ? "number"
          : typeof value;

/**
 * The property that tells a union's object branches apart: one every branch requires, with a
 * constant of its own in each. Undefined when there is none.
 */
const discriminator = (branches: readonly Json[]): string | undefined => {
  if (
    !branches.every(
      (branch) => branch["type"] === "object" && isObject(branch["properties"]),
    )
  ) {
    return undefined;
  }
  const first = branches[0]!;
  for (const name of Object.keys(first["properties"] as Json)) {
    const values = branches.map((branch) => {
      const property = (branch["properties"] as Json)[name];
      const required =
        Array.isArray(branch["required"]) && branch["required"].includes(name);
      return required && isObject(property) && "const" in property
        ? JSON.stringify(property["const"])
        : undefined;
    });
    if (
      values.every((value) => value !== undefined) &&
      new Set(values).size === values.length
    ) {
      return name;
    }
  }
  return undefined;
};

/** A union, lowered: an `enum`, a `oneOf` that matches once, or something looser. */
const lowerUnion = (branches: readonly Json[]): Json => {
  if (branches.length === 0) return {};
  if (branches.length === 1) return branches[0]!;
  if (branches.every((branch) => "const" in branch)) {
    return { enum: branches.map((branch) => branch["const"]) };
  }
  const types = branches.map(typesOf);
  if (types.every((one) => one !== undefined)) {
    const seen = new Set<string>();
    let disjoint = true;
    for (const one of types) {
      for (const type of one!) {
        if (seen.has(type)) disjoint = false;
        seen.add(type);
      }
    }
    if (disjoint) return { oneOf: [...branches] };
    if (discriminator(branches) !== undefined) return { oneOf: [...branches] };
    // Two branches could match one value: as wide as their types, and no wider.
    return { type: [...seen] };
  }
  return {};
};

/** One TypeBox schema, as JSON, in the platform's schema language. */
export const lower = (schema: unknown): Json => {
  if (!isObject(schema)) return {};
  if (Array.isArray(schema["anyOf"]))
    return lowerUnion(schema["anyOf"].map(lower));
  if (Array.isArray(schema["oneOf"]))
    return lowerUnion(schema["oneOf"].map(lower));
  if (Array.isArray(schema["allOf"])) {
    const parts = schema["allOf"].map(lower);
    if (!parts.every((part) => part["type"] === "object")) return {};
    return {
      type: "object",
      properties: Object.assign(
        {},
        ...parts.map((part) => part["properties"] ?? {}),
      ),
      required: [
        ...new Set(
          parts.flatMap((part) => (part["required"] as string[]) ?? []),
        ),
      ],
    };
  }
  const out: Json = {};
  if ("const" in schema) return { const: schema["const"] };
  if (Array.isArray(schema["enum"]) && schema["enum"].length > 0)
    out["enum"] = schema["enum"];
  const type = schema["type"];
  if (typeof type === "string" || Array.isArray(type)) out["type"] = type;
  if (isObject(schema["properties"])) {
    out["properties"] = Object.fromEntries(
      Object.entries(schema["properties"]).map(([name, sub]) => [
        name,
        lower(sub),
      ]),
    );
    if (Array.isArray(schema["required"]) && schema["required"].length > 0) {
      out["required"] = schema["required"];
    }
  }
  if (schema["items"] !== undefined) out["items"] = lower(schema["items"]);
  for (const key of ["minimum", "maximum", "minLength", "maxLength"]) {
    if (typeof schema[key] === "number") out[key] = schema[key];
  }
  return out;
};

/** The parts of an operation the catalog needs. */
export type CatalogOp = Pick<
  Op,
  "name" | "kind" | "allow" | "input" | "output"
>;

/**
 * The topics a page follows, and the types of their events. A thread's are numbered by the
 * backend (`marked`): each carries `at: { generation, seq }` beside its `type`
 * (`ThreadTopicItem`).
 */
export const TOPICS = {
  /** A thread's events, keyed by the thread's id. Who may follow one is Agents' to say. */
  thread: {
    keys: "ask" as const,
    marked: true,
    events: [
      "reread",
      "snapshot",
      "message",
      "delta",
      "part",
      "tool",
      "busy",
      "queued",
      "usage",
      "info",
      "status",
      "resources",
      "requests",
      "plans",
      "panels",
    ],
  },
  /** What one member's open pages are told about the server, keyed by their own id. */
  member: {
    keys: "own" as const,
    marked: false,
    events: [
      "presence",
      "thread",
      "thread.viewer",
      "thread.deleted",
      "changed",
      "live",
      "event",
      "reread",
    ],
  },
};

/** Where a thread's event stands (`ThreadMark`). */
const MARK = {
  type: "object",
  properties: { generation: { type: "string" }, seq: { type: "integer" } },
  required: ["generation", "seq"],
};

/** Any of these events: an object whose `type` is one of them, and where it stands if `marked`. */
const eventOf = (events: readonly string[], marked: boolean) => ({
  oneOf: events.map((type) => ({
    type: "object",
    properties: { type: { const: type }, ...(marked ? { at: MARK } : {}) },
    required: marked ? ["type", "at"] : ["type"],
  })),
});

/** The catalog of `name`, from these operations. */
export const catalogOf = (name: string, ops: readonly CatalogOp[]) => ({
  name,
  description: "A coding agent on the server. Work in threads with your team.",
  permissions: PERMISSIONS,
  operations: {
    "items.list": {
      kind: "query",
      visibility: "public",
      permission: "read",
      input: { type: "object", properties: {} },
      output: workspaceItems.json,
      errors: ERROR_NAMES,
    },
    ...Object.fromEntries(
      [...ops]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((op) => [
          op.name,
          {
            kind: op.kind === "write" ? "mutation" : "query",
            // Shaped for this one page, which is served from the same app: an API only grows, and
            // these are not one to keep.
            visibility: "private",
            permission:
              op.allow === "owner"
                ? "admin"
                : op.kind === "write"
                  ? "write"
                  : "read",
            input: lower(JSON.parse(JSON.stringify(op.input))),
            output: lower(JSON.parse(JSON.stringify(op.output))),
            errors: ERROR_NAMES,
            ...(LARGE_INPUTS[op.name] === undefined
              ? {}
              : { maxInputBytes: LARGE_INPUTS[op.name] }),
          },
        ]),
    ),
  },
  topics: Object.fromEntries(
    Object.entries(TOPICS).map(([topic, { keys, marked, events }]) => [
      topic,
      {
        visibility: "private",
        permission: "read",
        keyed: true,
        keys,
        event: eventOf(events, marked),
      },
    ]),
  ),
  raw: [],
});
