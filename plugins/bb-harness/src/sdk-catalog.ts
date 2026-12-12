import snapshot from "./generated/sdk-catalog.snapshot.json" with { type: "json" };

export type SdkSchema =
  | { kind: "string" | "number" | "boolean" | "null" | "unknown" }
  | { kind: "literal"; value: string | number | boolean }
  | { kind: "enum"; values: readonly (string | number | boolean | null)[] }
  | { kind: "array"; items: SdkSchema }
  | {
      kind: "object";
      properties: Readonly<Record<string, SdkProperty>>;
      open?: boolean;
      values?: SdkSchema;
    }
  | { kind: "union"; anyOf: readonly SdkSchema[] }
  | { kind: "ref"; name: string };

export interface SdkProperty {
  optional: boolean;
  schema: SdkSchema;
}

export interface SdkParam {
  name: string;
  optional: boolean;
  schema: SdkSchema;
  typeText: string;
}

export type SdkBlockedKind = "stream" | "subscribe" | "callback" | "binary";

export interface SdkMethod {
  name: string;
  area: string;
  doc: string;
  experimental: boolean;
  params: readonly SdkParam[];
  returns: string;
  takesSignal: boolean;
  blocked?: { kind: SdkBlockedKind; reason: string };
}

export interface SdkCatalog {
  methods: readonly SdkMethod[];
  types: Readonly<Record<string, SdkSchema>>;
}

export const SDK_CATALOG = snapshot as unknown as SdkCatalog;

const DESCRIPTION_LIMIT = 600;
const PROBLEM_LIMIT = 8;

export function findSdkMethod(
  catalog: SdkCatalog,
  name: string,
): SdkMethod | undefined {
  return catalog.methods.find((method) => method.name === name);
}

function distance(left: string, right: string): number {
  const row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    let previous = row[0] ?? 0;
    row[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const kept = row[j] ?? 0;
      row[j] = Math.min(
        kept + 1,
        (row[j - 1] ?? 0) + 1,
        previous + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
      previous = kept;
    }
  }
  return row[right.length] ?? 0;
}

function nearest(wanted: string, names: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestDistance = Math.max(2, Math.floor(wanted.length / 3)) + 1;
  for (const name of names) {
    const found = distance(wanted.toLowerCase(), name.toLowerCase());
    if (found < bestDistance) {
      best = name;
      bestDistance = found;
    }
  }
  return best;
}

export function suggestSdkMethods(
  catalog: SdkCatalog,
  name: string,
  limit = 5,
): string[] {
  const wanted = name.toLowerCase();
  const parts = wanted.split(".");
  const leaf = parts.at(-1) ?? wanted;
  const area = parts.length > 1 ? parts[0] : undefined;
  return catalog.methods
    .map((method) => {
      const candidate = method.name.toLowerCase();
      const candidateLeaf = candidate.split(".").at(-1) ?? candidate;
      const cost =
        Math.min(
          distance(wanted, candidate),
          distance(leaf, candidateLeaf) + 2,
        ) -
        (candidate.split(".")[0] === area ? 3 : 0) -
        (candidate.includes(leaf) ? 2 : 0);
      return { name: method.name, cost };
    })
    .sort(
      (left, right) =>
        left.cost - right.cost || left.name.localeCompare(right.name),
    )
    .slice(0, limit)
    .map((entry) => entry.name);
}

function show(value: unknown): string {
  if (value === undefined) {
    return "nothing";
  }
  const text = JSON.stringify(value) ?? typeof value;
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

function kindOf(value: unknown): string {
  if (value === null) {
    return "null";
  }
  return Array.isArray(value) ? "an array" : `a ${typeof value}`;
}

function check(
  catalog: SdkCatalog,
  schema: SdkSchema,
  value: unknown,
  path: string,
  problems: string[],
): void {
  switch (schema.kind) {
    case "unknown":
      return;
    case "ref": {
      const target = catalog.types[schema.name];
      if (target !== undefined) {
        check(catalog, target, value, path, problems);
      }
      return;
    }
    case "string":
    case "number":
    case "boolean":
      if (typeof value !== schema.kind) {
        problems.push(`${path}: expected a ${schema.kind}, got ${show(value)}`);
      }
      return;
    case "null":
      if (value !== null) {
        problems.push(`${path}: expected null, got ${show(value)}`);
      }
      return;
    case "literal":
      if (value !== schema.value) {
        problems.push(
          `${path}: expected ${JSON.stringify(schema.value)}, got ${show(value)}`,
        );
      }
      return;
    case "enum":
      if (!schema.values.includes(value as string)) {
        problems.push(
          `${path}: expected one of ${schema.values.map((entry) => JSON.stringify(entry)).join(", ")}, got ${show(value)}`,
        );
      }
      return;
    case "array":
      if (!Array.isArray(value)) {
        problems.push(`${path}: expected an array, got ${kindOf(value)}`);
        return;
      }
      value.forEach((item, index) => {
        check(catalog, schema.items, item, `${path}[${index}]`, problems);
      });
      return;
    case "union": {
      let closest: string[] | undefined;
      for (const member of schema.anyOf) {
        const found: string[] = [];
        check(catalog, member, value, path, found);
        if (found.length === 0) {
          return;
        }
        if (closest === undefined || found.length < closest.length) {
          closest = found;
        }
      }
      problems.push(...(closest ?? []));
      return;
    }
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        problems.push(`${path}: expected an object, got ${kindOf(value)}`);
        return;
      }
      const given = value as Record<string, unknown>;
      const known = Object.keys(schema.properties);
      for (const name of known) {
        const property = schema.properties[name];
        if (property === undefined) {
          continue;
        }
        if (given[name] === undefined) {
          if (!property.optional) {
            problems.push(`${path}.${name}: missing`);
          }
          continue;
        }
        check(
          catalog,
          property.schema,
          given[name],
          `${path}.${name}`,
          problems,
        );
      }
      for (const name of Object.keys(given)) {
        if (name in schema.properties) {
          continue;
        }
        if (schema.open === true) {
          if (schema.values !== undefined && given[name] !== undefined) {
            check(
              catalog,
              schema.values,
              given[name],
              `${path}.${name}`,
              problems,
            );
          }
          continue;
        }
        if (name === "signal") {
          problems.push(
            `${path}.signal: leave it out; the tool supplies it so that stopping the thread stops the call`,
          );
          continue;
        }
        const guess = nearest(name, known);
        problems.push(
          `${path}.${name}: not a known field${guess === undefined ? "" : `; did you mean ${guess}?`}`,
        );
      }
    }
  }
}

export function validateSdkCall(
  catalog: SdkCatalog,
  method: SdkMethod,
  args: readonly unknown[],
): string[] {
  const problems: string[] = [];
  if (args.length > method.params.length) {
    problems.push(
      method.params.length === 0
        ? `${method.name} takes no arguments`
        : `${method.name} takes ${method.params.length === 1 ? "one argument" : `${method.params.length} arguments`}, got ${args.length}`,
    );
    return problems;
  }
  method.params.forEach((param, index) => {
    const value = args[index];
    if (value === undefined) {
      if (!param.optional) {
        problems.push(`${param.name}: missing`);
      }
      return;
    }
    check(catalog, param.schema, value, param.name, problems);
  });
  return problems.length > PROBLEM_LIMIT
    ? [
        ...problems.slice(0, PROBLEM_LIMIT),
        `and ${problems.length - PROBLEM_LIMIT} more`,
      ]
    : problems;
}

function brief(catalog: SdkCatalog, schema: SdkSchema, depth: number): string {
  switch (schema.kind) {
    case "literal":
      return JSON.stringify(schema.value);
    case "enum":
      return schema.values.map((entry) => JSON.stringify(entry)).join(" | ");
    case "array": {
      const inner = brief(catalog, schema.items, depth);
      return schema.items.kind === "union" || schema.items.kind === "enum"
        ? `(${inner})[]`
        : `${inner}[]`;
    }
    case "union":
      return schema.anyOf
        .map((member) => brief(catalog, member, depth))
        .join(" | ");
    case "ref": {
      const target = catalog.types[schema.name];
      return target === undefined || depth > 0
        ? schema.name.replace(/#\d+$/u, "")
        : brief(catalog, target, depth);
    }
    case "object": {
      const names = Object.keys(schema.properties);
      if (names.length === 0) {
        return schema.open === true
          ? `{ [key: string]: ${schema.values === undefined ? "unknown" : brief(catalog, schema.values, depth + 1)} }`
          : "{}";
      }
      if (depth > 0) {
        return "{…}";
      }
      return `{ ${names
        .map((name) => {
          const property = schema.properties[name];
          return property === undefined
            ? name
            : `${name}${property.optional ? "?" : ""}: ${brief(catalog, property.schema, depth + 1)}`;
        })
        .join(", ")} }`;
    }
    default:
      return schema.kind;
  }
}

export function describeSdkMethod(
  catalog: SdkCatalog,
  method: SdkMethod,
): string {
  const params = method.params
    .map(
      (param) =>
        `${param.name}${param.optional ? "?" : ""}: ${brief(catalog, param.schema, 0)}`,
    )
    .join(", ");
  const text = `${method.name}(${params})`;
  return text.length > DESCRIPTION_LIMIT
    ? `${text.slice(0, DESCRIPTION_LIMIT - 1)}…`
    : text;
}

export function sdkPageOf(catalog: SdkCatalog, method: SdkMethod): string {
  const inArea = catalog.methods.filter(
    (entry) => entry.area === method.area,
  ).length;
  const parts = method.name.split(".");
  return `references/${inArea > 40 && parts.length > 2 ? parts.slice(0, 2).join(".") : method.area}.md`;
}

const AREA_LINE_LIMIT = 200;

function plainName(name: string): string {
  return name.replace(/#\d+$/u, "");
}

function whole(
  catalog: SdkCatalog,
  schema: SdkSchema,
  indent: number,
  expand: boolean,
): string {
  switch (schema.kind) {
    case "literal":
      return JSON.stringify(schema.value);
    case "enum":
      return schema.values.map((entry) => JSON.stringify(entry)).join(" | ");
    case "array": {
      const inner = whole(catalog, schema.items, indent, expand);
      return schema.items.kind === "union" || schema.items.kind === "enum"
        ? `(${inner})[]`
        : `${inner}[]`;
    }
    case "union":
      return schema.anyOf
        .map((member) => whole(catalog, member, indent, expand))
        .join(" | ");
    case "ref": {
      const target = catalog.types[schema.name];
      return expand && target !== undefined
        ? whole(catalog, target, indent, false)
        : plainName(schema.name);
    }
    case "object": {
      const properties = Object.entries(schema.properties);
      const values =
        schema.values === undefined
          ? "unknown"
          : whole(catalog, schema.values, indent + 1, false);
      if (properties.length === 0) {
        return schema.open === true ? `{ [key: string]: ${values} }` : "{}";
      }
      const pad = "  ".repeat(indent);
      const lines = properties.map(
        ([name, property]) =>
          `${pad}  ${name}${property.optional ? "?" : ""}: ${whole(catalog, property.schema, indent + 1, false)};`,
      );
      if (schema.open === true) {
        lines.push(`${pad}  [key: string]: ${values};`);
      }
      return `{\n${lines.join("\n")}\n${pad}}`;
    }
    default:
      return schema.kind;
  }
}

function namesIn(
  catalog: SdkCatalog,
  schema: SdkSchema,
  expand: boolean,
  into: Set<string>,
): void {
  switch (schema.kind) {
    case "ref": {
      const target = catalog.types[schema.name];
      if (expand && target !== undefined) {
        namesIn(catalog, target, false, into);
      } else {
        into.add(schema.name);
      }
      return;
    }
    case "array":
      namesIn(catalog, schema.items, expand, into);
      return;
    case "union":
      for (const member of schema.anyOf) {
        namesIn(catalog, member, expand, into);
      }
      return;
    case "object":
      for (const property of Object.values(schema.properties)) {
        namesIn(catalog, property.schema, false, into);
      }
      return;
    default:
  }
}

function namedTypes(catalog: SdkCatalog, method: SdkMethod): string[] {
  const queue = new Set<string>();
  for (const param of method.params) {
    namesIn(catalog, param.schema, true, queue);
  }
  const listed: string[] = [];
  for (const name of queue) {
    const target = catalog.types[name];
    if (target === undefined) {
      continue;
    }
    listed.push(name);
    namesIn(catalog, target, false, queue);
  }
  return listed
    .sort()
    .map(
      (name) =>
        `${plainName(name)} = ${whole(catalog, catalog.types[name] ?? { kind: "unknown" }, 0, false)}`,
    );
}

export function describeSdkMethodInFull(
  catalog: SdkCatalog,
  method: SdkMethod,
): string {
  const lines = [
    `${method.name}(${method.params.map((param) => `${param.name}${param.optional ? "?" : ""}`).join(", ")})`,
  ];
  if (method.blocked !== undefined) {
    lines.push(`Cannot be called from a script. ${method.blocked.reason}`);
  }
  if (method.doc.length > 0) {
    lines.push(method.doc);
  }
  if (method.params.length === 0) {
    lines.push("Takes no arguments.");
  }
  if (method.params.length > 1) {
    lines.push("Pass `args` as the array of them, in this order.");
  }
  for (const param of method.params) {
    lines.push(
      "",
      `${param.name}${param.optional ? " (optional)" : ""}:`,
      whole(catalog, param.schema, 0, true),
    );
  }
  const named = namedTypes(catalog, method);
  if (named.length > 0) {
    lines.push("", "Types named above:", ...named);
  }
  lines.push(
    "",
    `Returns: ${method.returns}${method.returns.endsWith("…") ? " (cut short here: print a result to see the rest)" : ""}`,
  );
  return lines.join("\n");
}

function fieldsOf(catalog: SdkCatalog, schema: SdkSchema): string {
  switch (schema.kind) {
    case "ref": {
      const target = catalog.types[schema.name];
      return target === undefined
        ? plainName(schema.name)
        : fieldsOf(catalog, target);
    }
    case "union":
      return schema.anyOf
        .map((member) => fieldsOf(catalog, member))
        .join(" | ");
    case "object": {
      const properties = Object.entries(schema.properties);
      return properties.length === 0
        ? brief(catalog, schema, 1)
        : `{ ${properties.map(([name, property]) => `${name}${property.optional ? "?" : ""}`).join(", ")} }`;
    }
    default:
      return brief(catalog, schema, 1);
  }
}

function lineOf(catalog: SdkCatalog, method: SdkMethod): string {
  const params = method.params
    .map(
      (param) =>
        `${param.name}${param.optional ? "?" : ""}: ${fieldsOf(catalog, param.schema)}`,
    )
    .join(", ");
  const text = `${method.name}(${params})`;
  const line =
    text.length > AREA_LINE_LIMIT
      ? `${text.slice(0, AREA_LINE_LIMIT - 1)}…`
      : text;
  return method.blocked === undefined
    ? line
    : `${line} (cannot be called from a script)`;
}

export function listSdkMethods(
  catalog: SdkCatalog,
  area: string,
): string | undefined {
  const methods = catalog.methods.filter(
    (method) => method.area === area || method.name.startsWith(`${area}.`),
  );
  if (methods.length === 0) {
    return undefined;
  }
  return [
    `${methods.length} methods of ${area}, with the fields each takes:`,
    ...methods.map((method) => lineOf(catalog, method)),
  ].join("\n");
}

export function listSdkAreas(catalog: SdkCatalog): string {
  const counts = new Map<string, number>();
  for (const method of catalog.methods) {
    counts.set(method.area, (counts.get(method.area) ?? 0) + 1);
  }
  return [...counts].map(([area, count]) => `${area} (${count})`).join(", ");
}
