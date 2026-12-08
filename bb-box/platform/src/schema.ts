/**
 * The schema language of docs/protocol/1-manifest.md: a fixed subset of JSON Schema 2020-12.
 * `checkSchema` refuses anything outside it when an app is loaded; `validate` checks an input
 * against it for the router. Unknown properties in a value are always allowed. `description`
 * is words for a reader, kept and served, never checked against a value.
 *
 * Limits, so a schema or an input cannot make the platform work without end: a schema nests at
 * most 32 deep, a `$ref` cannot lead back to itself without passing a property or an item, and
 * an input is checked at most 64 deep and in at most 500,000 steps, counted across every branch
 * of every `oneOf` (past either is `InvalidInput`).
 */

export type JsonSchema = Record<string, unknown>;
type Defs = Record<string, unknown>;

export const maxSchemaDepth = 32;
export const maxInputDepth = 64;
/** Steps (a value against a schema) one input may take to check, all branches together. */
export const maxValidationSteps = 500_000;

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
  // Words for whoever reads the schema (a person, an agent): never checked against a value.
  "description",
]);
const types = new Set([
  "object",
  "array",
  "string",
  "number",
  "integer",
  "boolean",
  "null",
]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const refName = (value: unknown) =>
  typeof value === "string"
    ? /^#\/\$defs\/([^/]+)$/.exec(value)?.[1]
    : undefined;

/** A sentence naming what is wrong at `at`, or undefined when the schema is in the language. */
export const checkSchema = (
  schema: unknown,
  at: string,
  defs: Defs,
  depth = 0,
): string | undefined => {
  if (depth > maxSchemaDepth)
    return `${at} nests deeper than ${maxSchemaDepth}.`;
  if (!isObject(schema)) return `${at} must be a schema (an object).`;
  for (const [key, value] of Object.entries(schema)) {
    if (!keywords.has(key))
      return `${at} has "${key}", which the schema language does not have.`;
    const problem = checkKeyword(key, value, `${at}.${key}`, defs, depth);
    if (problem !== undefined) return problem;
  }
  return undefined;
};

const checkKeyword = (
  key: string,
  value: unknown,
  at: string,
  defs: Defs,
  depth: number,
) => {
  switch (key) {
    case "type": {
      const list = Array.isArray(value) ? value : [value];
      if (
        list.length === 0 ||
        !list.every((t) => typeof t === "string" && types.has(t))
      ) {
        return `${at} must be one of ${[...types].join(", ")}, or a list of them.`;
      }
      return undefined;
    }
    case "properties":
      if (!isObject(value)) return `${at} must be an object of schemas.`;
      for (const [name, sub] of Object.entries(value)) {
        const problem = checkSchema(sub, `${at}.${name}`, defs, depth + 1);
        if (problem !== undefined) return problem;
      }
      return undefined;
    case "required":
      return Array.isArray(value) && value.every((v) => typeof v === "string")
        ? undefined
        : `${at} must be a list of property names.`;
    case "items":
      return checkSchema(value, at, defs, depth + 1);
    case "enum":
      return Array.isArray(value) && value.length > 0
        ? undefined
        : `${at} must be a list of values.`;
    case "const":
      return undefined;
    case "oneOf":
      if (!Array.isArray(value) || value.length === 0)
        return `${at} must be a list of schemas.`;
      for (const [i, sub] of value.entries()) {
        const problem = checkSchema(sub, `${at}[${i}]`, defs, depth + 1);
        if (problem !== undefined) return problem;
      }
      return undefined;
    case "minimum":
    case "maximum":
      return typeof value === "number" && Number.isFinite(value)
        ? undefined
        : `${at} must be a number.`;
    case "minLength":
    case "maxLength":
      return Number.isSafeInteger(value) && (value as number) >= 0
        ? undefined
        : `${at} must be a whole number.`;
    case "description":
      return typeof value === "string" ? undefined : `${at} must be a string.`;
    case "$ref": {
      const name = refName(value);
      if (name === undefined) {
        return `${at} must point into the catalog's $defs, like "#/$defs/name".`;
      }
      return Object.hasOwn(defs, name)
        ? undefined
        : `${at} points to "${value}", which $defs does not have.`;
    }
  }
  return undefined;
};

/**
 * The name of a `$defs` entry that leads back to itself through `$ref` and `oneOf` alone,
 * without consuming any of the input (which `properties` and `items` do), or undefined.
 */
export const refCycle = (defs: Defs): string | undefined => {
  // Depth-first, each definition walked once: "visiting" while its own walk is under way (meeting
  // it again then is the cycle), "done" after, so a definition reached many ways costs once.
  const state = new Map<string, "visiting" | "done">();
  const walk = (schema: unknown): string | undefined => {
    if (!isObject(schema)) return undefined;
    const name = refName(schema["$ref"]);
    if (name !== undefined && Object.hasOwn(defs, name)) {
      const found = visit(name);
      if (found !== undefined) return found;
    }
    for (const sub of Array.isArray(schema["oneOf"]) ? schema["oneOf"] : []) {
      const found = walk(sub);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const visit = (name: string): string | undefined => {
    const now = state.get(name);
    if (now === "visiting") return name;
    if (now === "done") return undefined;
    state.set(name, "visiting");
    const found = walk(defs[name]);
    state.set(name, "done");
    return found;
  };
  for (const name of Object.keys(defs)) {
    const found = visit(name);
    if (found !== undefined) return found;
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

/** Equal as JSON values: by structure, whatever the order of an object's keys. */
const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((x, i) => same(x, b[i]))
    );
  }
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]))
  );
};

const name = (at: string) => (at === "" ? "The input" : `\`${at}\``);
const join = (at: string, key: string | number) =>
  typeof key === "number" ? `${at}[${key}]` : at === "" ? key : `${at}.${key}`;

/** A sentence naming the first field of `value` that does not fit, or undefined. */
export const validate = (
  schema: JsonSchema,
  value: unknown,
  defs: Defs,
): string | undefined => {
  const budget = { left: maxValidationSteps };
  const problem = check(schema, value, defs, "", 0, budget);
  return budget.left < 0 ? "The input takes too much work to check." : problem;
};

const check = (
  schema: JsonSchema,
  value: unknown,
  defs: Defs,
  at: string,
  depth: number,
  budget: { left: number },
): string | undefined => {
  // One budget for the whole input, shared by every branch: a $ref reached again and again
  // through oneOf costs each time, and the check stops when the budget is spent.
  if (--budget.left < 0) return "out of budget";
  if (depth > maxInputDepth) return `${name(at)} is nested too deeply.`;
  const ref = refName(schema["$ref"]);
  if (ref !== undefined && Object.hasOwn(defs, ref)) {
    const problem = check(
      defs[ref] as JsonSchema,
      value,
      defs,
      at,
      depth + 1,
      budget,
    );
    if (problem !== undefined) return problem;
  }
  if (schema["type"] !== undefined) {
    const list = (
      Array.isArray(schema["type"]) ? schema["type"] : [schema["type"]]
    ) as string[];
    if (!list.some((type) => fits(type, value))) {
      return `${name(at)} must be ${list.map((t) => (t === "integer" ? "a whole number" : `${/^[aeiou]/.test(t) ? "an" : "a"} ${t}`)).join(" or ")}.`;
    }
    // A whole number past 2^53 would change value on its way through.
    if (
      list.includes("integer") &&
      typeof value === "number" &&
      !Number.isSafeInteger(value) &&
      Number.isInteger(value)
    ) {
      return `${name(at)} is too large a whole number.`;
    }
  }
  if (Object.hasOwn(schema, "const") && !same(schema["const"], value)) {
    return `${name(at)} must be ${JSON.stringify(schema["const"])}.`;
  }
  if (
    Array.isArray(schema["enum"]) &&
    !schema["enum"].some((option) => same(option, value))
  ) {
    return `${name(at)} must be one of ${schema["enum"].map((v) => JSON.stringify(v)).join(", ")}.`;
  }
  if (typeof value === "string") {
    // Lengths count characters (code points), not UTF-16 units.
    const length = [...value].length;
    if (
      typeof schema["minLength"] === "number" &&
      length < schema["minLength"]
    ) {
      return `${name(at)} must be at least ${schema["minLength"]} characters.`;
    }
    if (
      typeof schema["maxLength"] === "number" &&
      length > schema["maxLength"]
    ) {
      return `${name(at)} must be at most ${schema["maxLength"]} characters.`;
    }
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return `${name(at)} must be a finite number.`;
    if (typeof schema["minimum"] === "number" && value < schema["minimum"]) {
      return `${name(at)} must be at least ${schema["minimum"]}.`;
    }
    if (typeof schema["maximum"] === "number" && value > schema["maximum"]) {
      return `${name(at)} must be at most ${schema["maximum"]}.`;
    }
  }
  if (isObject(value)) {
    for (const key of (schema["required"] as string[] | undefined) ?? []) {
      if (!Object.hasOwn(value, key))
        return `${name(join(at, key))} is required.`;
    }
    const properties = (
      isObject(schema["properties"]) ? schema["properties"] : {}
    ) as Record<string, JsonSchema>;
    for (const [key, sub] of Object.entries(properties)) {
      if (!Object.hasOwn(value, key)) continue;
      const problem = check(
        sub,
        value[key],
        defs,
        join(at, key),
        depth + 1,
        budget,
      );
      if (problem !== undefined) return problem;
    }
  }
  if (Array.isArray(value) && isObject(schema["items"])) {
    for (const [i, item] of value.entries()) {
      const problem = check(
        schema["items"],
        item,
        defs,
        join(at, i),
        depth + 1,
        budget,
      );
      if (problem !== undefined) return problem;
    }
  }
  if (Array.isArray(schema["oneOf"])) {
    let matches = 0;
    for (const sub of schema["oneOf"]) {
      if (
        check(sub as JsonSchema, value, defs, at, depth + 1, budget) ===
        undefined
      )
        matches++;
      if (budget.left < 0) return "out of budget";
      if (matches > 1) break;
    }
    if (matches !== 1)
      return `${name(at)} must match exactly one of its allowed shapes.`;
  }
  return undefined;
};
