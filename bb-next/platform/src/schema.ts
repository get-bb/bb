/**
 * The schema language of docs/protocol/1-manifest.md: a fixed subset of JSON Schema 2020-12.
 * `checkSchema` refuses anything outside it when an app is loaded; `validate` checks an input
 * against it for the router. Unknown properties in a value are always allowed.
 */

export type JsonSchema = Record<string, unknown>;
type Defs = Record<string, unknown>;

const keywords = new Set([
  "type",
  "properties",
  "required",
  "items",
  "enum",
  "const",
  "oneOf",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "$ref",
]);
const types = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A sentence naming what is wrong at `at`, or undefined when the schema is in the language. */
export const checkSchema = (schema: unknown, at: string, defs: Defs): string | undefined => {
  if (!isObject(schema)) return `${at} must be a schema (an object).`;
  for (const [key, value] of Object.entries(schema)) {
    if (!keywords.has(key)) return `${at} has "${key}", which the schema language does not have.`;
    const problem = checkKeyword(key, value, `${at}.${key}`, defs);
    if (problem !== undefined) return problem;
  }
  return undefined;
};

const checkKeyword = (key: string, value: unknown, at: string, defs: Defs) => {
  switch (key) {
    case "type": {
      const list = Array.isArray(value) ? value : [value];
      if (list.length === 0 || !list.every((t) => typeof t === "string" && types.has(t))) {
        return `${at} must be one of ${[...types].join(", ")}, or a list of them.`;
      }
      return undefined;
    }
    case "properties":
      if (!isObject(value)) return `${at} must be an object of schemas.`;
      for (const [name, sub] of Object.entries(value)) {
        const problem = checkSchema(sub, `${at}.${name}`, defs);
        if (problem !== undefined) return problem;
      }
      return undefined;
    case "required":
      return Array.isArray(value) && value.every((v) => typeof v === "string")
        ? undefined
        : `${at} must be a list of property names.`;
    case "items":
      return checkSchema(value, at, defs);
    case "enum":
      return Array.isArray(value) && value.length > 0
        ? undefined
        : `${at} must be a list of values.`;
    case "const":
      return undefined;
    case "oneOf":
      if (!Array.isArray(value) || value.length === 0) return `${at} must be a list of schemas.`;
      for (const [i, sub] of value.entries()) {
        const problem = checkSchema(sub, `${at}[${i}]`, defs);
        if (problem !== undefined) return problem;
      }
      return undefined;
    case "minimum":
    case "maximum":
      return typeof value === "number" ? undefined : `${at} must be a number.`;
    case "minLength":
    case "maxLength":
      return Number.isInteger(value) && (value as number) >= 0
        ? undefined
        : `${at} must be a whole number.`;
    case "$ref": {
      const match = typeof value === "string" ? /^#\/\$defs\/([^/]+)$/.exec(value) : null;
      if (match === null) return `${at} must point into the catalog's $defs, like "#/$defs/name".`;
      return match[1]! in defs
        ? undefined
        : `${at} points to "${value}", which $defs does not have.`;
    }
  }
  return undefined;
};

const typeOf = (value: unknown) =>
  value === null
    ? "null"
    : Array.isArray(value)
      ? "array"
      : typeof value === "number" && Number.isInteger(value)
        ? "integer"
        : typeof value;

const fits = (type: string, value: unknown) => {
  const actual = typeOf(value);
  return type === actual || (type === "number" && actual === "integer");
};

const name = (at: string) => (at === "" ? "The input" : `\`${at}\``);
const join = (at: string, key: string | number) =>
  typeof key === "number" ? `${at}[${key}]` : at === "" ? key : `${at}.${key}`;

/** A sentence naming the first field of `value` that does not fit, or undefined. */
export const validate = (
  schema: JsonSchema,
  value: unknown,
  defs: Defs,
  at = "",
): string | undefined => {
  if (typeof schema["$ref"] === "string") {
    const target = defs[schema["$ref"].slice("#/$defs/".length)] as JsonSchema;
    const problem = validate(target, value, defs, at);
    if (problem !== undefined) return problem;
  }
  if (schema["type"] !== undefined) {
    const list = (Array.isArray(schema["type"]) ? schema["type"] : [schema["type"]]) as string[];
    if (!list.some((type) => fits(type, value))) {
      return `${name(at)} must be ${list.map((t) => (t === "integer" ? "a whole number" : `${/^[aeiou]/.test(t) ? "an" : "a"} ${t}`)).join(" or ")}.`;
    }
  }
  if ("const" in schema && JSON.stringify(schema["const"]) !== JSON.stringify(value)) {
    return `${name(at)} must be ${JSON.stringify(schema["const"])}.`;
  }
  if (Array.isArray(schema["enum"])) {
    const options = schema["enum"].map((v) => JSON.stringify(v));
    if (!options.includes(JSON.stringify(value))) {
      return `${name(at)} must be one of ${options.join(", ")}.`;
    }
  }
  if (typeof value === "string") {
    if (typeof schema["minLength"] === "number" && value.length < schema["minLength"]) {
      return `${name(at)} must be at least ${schema["minLength"]} characters.`;
    }
    if (typeof schema["maxLength"] === "number" && value.length > schema["maxLength"]) {
      return `${name(at)} must be at most ${schema["maxLength"]} characters.`;
    }
  }
  if (typeof value === "number") {
    if (typeof schema["minimum"] === "number" && value < schema["minimum"]) {
      return `${name(at)} must be at least ${schema["minimum"]}.`;
    }
    if (typeof schema["maximum"] === "number" && value > schema["maximum"]) {
      return `${name(at)} must be at most ${schema["maximum"]}.`;
    }
  }
  if (isObject(value)) {
    for (const key of (schema["required"] as string[] | undefined) ?? []) {
      if (!(key in value)) return `${name(join(at, key))} is required.`;
    }
    const properties = (schema["properties"] ?? {}) as Record<string, JsonSchema>;
    for (const [key, sub] of Object.entries(properties)) {
      if (!(key in value)) continue;
      const problem = validate(sub, value[key], defs, join(at, key));
      if (problem !== undefined) return problem;
    }
  }
  if (Array.isArray(value) && isObject(schema["items"])) {
    for (const [i, item] of value.entries()) {
      const problem = validate(schema["items"], item, defs, join(at, i));
      if (problem !== undefined) return problem;
    }
  }
  if (Array.isArray(schema["oneOf"])) {
    const matches = schema["oneOf"].filter(
      (sub) => validate(sub as JsonSchema, value, defs, at) === undefined,
    );
    if (matches.length !== 1) return `${name(at)} must match exactly one of its allowed shapes.`;
  }
  return undefined;
};
