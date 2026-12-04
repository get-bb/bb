/**
 * The API a catalog written as JSON declares (`api.json`, docs/protocol/1-manifest.md), in the
 * shape `serve`, `publish` and `call` take: the inverse of `catalogOf`. For a backend in plain
 * JavaScript whose `api.json` is where the API is written:
 *
 *   const api = apiOf(JSON.parse(readFileSync(new URL("./api.json", import.meta.url), "utf8")))
 *   serve(api, { list: () => ({ notes }) })
 *
 * It reads only what app-kit needs and says what is missing; the platform checks the whole
 * catalog when it loads the app. `$defs` are the platform's to resolve: a schema keeps its
 * `$ref`s as they are.
 */
import type { Api, Operation, Permission, RawRoute, Topic } from "./api.ts";
import type { JsonSchema, Schema } from "./schema.ts";

type Json = { readonly [key: string]: unknown };

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A topic's events, by type, from its `event` (a `oneOf` of objects with a constant `type`). */
const eventsOf = (name: string, event: unknown, bad: (s: string) => Error) => {
  const shapes = isObject(event) ? event["oneOf"] : undefined;
  if (!Array.isArray(shapes))
    throw bad(`topic ${name}: "event" must be a oneOf of event shapes.`);
  return Object.fromEntries(
    shapes.map((shape: unknown): [string, Schema<object>] => {
      const properties = isObject(shape) ? shape["properties"] : undefined;
      const type = isObject(properties) ? properties["type"] : undefined;
      if (!isObject(properties) || !isObject(type) || !("const" in type)) {
        throw bad(
          `topic ${name}: each event shape needs a property "type" with a "const".`,
        );
      }
      const { type: _type, ...fields } = properties;
      const required = (shape as Json)["required"];
      return [
        String(type["const"]),
        {
          json: {
            ...(typeof (shape as Json)["description"] === "string"
              ? { description: (shape as Json)["description"] }
              : {}),
            type: "object",
            properties: fields,
            required: Array.isArray(required)
              ? required.filter((field) => field !== "type")
              : [],
          },
        },
      ];
    }),
  );
};

export const apiOf = (catalog: unknown): Api => {
  const name =
    isObject(catalog) && typeof catalog["name"] === "string"
      ? catalog["name"]
      : "the catalog";
  const bad = (problem: string) => new Error(`${name}: ${problem}`);
  if (!isObject(catalog) || typeof catalog["name"] !== "string")
    throw bad(`it needs a "name", like "app.local.notes".`);
  const operations = catalog["operations"] ?? {};
  const topics = catalog["topics"] ?? {};
  const raw = catalog["raw"] ?? [];
  if (!isObject(catalog["permissions"]))
    throw bad(`"permissions" must be an object of named bundles.`);
  if (!isObject(operations)) throw bad(`"operations" must be an object.`);
  if (!isObject(topics)) throw bad(`"topics" must be an object.`);
  if (!Array.isArray(raw)) throw bad(`"raw" must be a list of routes.`);
  return {
    name: catalog["name"],
    ...(typeof catalog["description"] === "string"
      ? { description: catalog["description"] }
      : {}),
    permissions: catalog["permissions"] as Record<string, Permission>,
    operations: Object.fromEntries(
      Object.entries(operations).map(([op, declared]) => {
        if (!isObject(declared))
          throw bad(`operation ${op} must be an object.`);
        return [
          op,
          {
            ...declared,
            input: { json: declared["input"] as JsonSchema },
            output: { json: declared["output"] as JsonSchema },
            errors: (declared["errors"] ?? []) as string[],
          } as unknown as Operation,
        ];
      }),
    ),
    topics: Object.fromEntries(
      Object.entries(topics).map(([topic, declared]) => {
        if (!isObject(declared)) throw bad(`topic ${topic} must be an object.`);
        const { event, ...rest } = declared;
        return [
          topic,
          { ...rest, events: eventsOf(topic, event, bad) } as Topic,
        ];
      }),
    ),
    raw: Object.fromEntries(
      raw.map((route: unknown) => {
        if (!isObject(route) || typeof route["prefix"] !== "string")
          throw bad(`each raw route needs a "prefix", like "/files".`);
        const { prefix, ...rest } = route;
        return [prefix, rest as unknown as RawRoute];
      }),
    ),
  };
};
