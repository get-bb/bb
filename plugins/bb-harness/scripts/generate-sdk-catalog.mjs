import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const PLUGIN_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const REPO_ROOT = path.resolve(PLUGIN_ROOT, "../..");
const SDK_ROOT = path.join(REPO_ROOT, "packages/sdk");
const SDK_ENTRY = path.join(SDK_ROOT, "src/core.ts");
const CATALOG_FILE = "src/generated/sdk-catalog.snapshot.json";
const FORMATTER = path.join(REPO_ROOT, "node_modules/.bin/oxfmt");
const SKILL_DIR = "skills/bb-sdk";
const HIDDEN_NAME = /^(?:InternalDoNotUse|internal_DO_NOT_USE_)/u;
const MAX_DEPTH = 14;
const PAGE_DEPTH = 2;
const BIG_AREA = 40;
const TYPE_TEXT_LIMIT = 200;
const RETURN_TEXT_LIMIT = 300;

const BINARY_TYPES = new Set([
  "Blob",
  "File",
  "ReadableStream",
  "ArrayBuffer",
  "SharedArrayBuffer",
  "Uint8Array",
  "Buffer",
  "FormData",
  "Response",
  "Request",
]);
const STREAM_TYPES = new Set([
  "AsyncIterable",
  "AsyncIterableIterator",
  "AsyncGenerator",
  "AsyncIterator",
]);
const OPAQUE_TYPES = new Set(["Date", "URL", "RegExp", "Promise", "Error"]);

const SUPPLIED = {
  "plugins.callRpc": ["outputSchema"],
};

const AREA_NOTES = {
  environments: "the working copies threads run in, and their git state",
  experimental_access: "who and what may sign in to this bb",
  experimental_desktopBrowsers: "the browser panes of the desktop app",
  experimental_promptHistory: "the prompts a person sent before",
  experimental_server: "this server's own address, sharing and updates",
  files: "files attached to threads and projects",
  guide: "bb's own guide text",
  hosts: "machines: list them, read their directories, manage them",
  plugins: "installed plugins, their settings and commands",
  projects: "projects, their sources, settings and automations",
  providers: "agent providers, their models and sign-in",
  skills: "skills: list, read, install and change them",
  status: "status items shown in the app",
  system: "the server's settings, version and health",
  terminals:
    "terminal sessions, driven by create, input (base64) and output; for one command the bash tool is simpler",
  realtime: "live events over a websocket",
  theme: "the app's theme",
  threadSections: "the sections threads are filed under",
  threads: "threads: read, start, send to, stop, organise",
};

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function createProgram() {
  const configPath = path.join(SDK_ROOT, "tsconfig.json");
  const parsed = ts.getParsedCommandLineOfConfigFile(
    configPath,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        fail(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
      },
    },
  );
  if (parsed === undefined) fail(`cannot read ${configPath}`);
  return ts.createProgram([SDK_ENTRY], { ...parsed.options, noEmit: true });
}

function cut(text, limit) {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1)}…`;
}

function createConverter(checker) {
  const types = new Map();
  const identities = new Map();
  const unions = new Set();
  const recursive = new Set();

  function nameOf(type) {
    const alias = type.aliasSymbol;
    if (alias !== undefined && (type.aliasTypeArguments ?? []).length === 0) {
      return alias.name;
    }
    const symbol = type.getSymbol();
    if (symbol === undefined) return undefined;
    if (symbol.name.startsWith("__")) return undefined;
    if ((checker.getTypeArguments?.(type) ?? []).length > 0) return undefined;
    if ((type.aliasTypeArguments ?? []).length > 0) return undefined;
    return symbol.name;
  }

  function symbolName(type) {
    return type.getSymbol()?.name ?? type.aliasSymbol?.name;
  }

  function isFunction(type) {
    return type.getCallSignatures().length > 0;
  }

  function literal(type) {
    if (type.flags & ts.TypeFlags.StringLiteral) return { value: type.value };
    if (type.flags & ts.TypeFlags.NumberLiteral) return { value: type.value };
    if (type.flags & ts.TypeFlags.BooleanLiteral) {
      return { value: checker.typeToString(type) === "true" };
    }
    if (type.flags & ts.TypeFlags.Null) return { value: null };
    return undefined;
  }

  function unionSchema(type, depth, seen) {
    const members = type.types.filter(
      (member) =>
        !(member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)),
    );
    const literals = members.map(literal);
    const booleans = literals.filter(
      (entry) => entry !== undefined && typeof entry.value === "boolean",
    );
    const booleanAmongOthers = booleans.length === 2 && members.length > 2;
    if (!booleanAmongOthers && literals.every((entry) => entry !== undefined)) {
      const values = literals.map((entry) => entry.value);
      if (values.length === 2 && booleans.length === 2) {
        return { kind: "boolean" };
      }
      if (values.length === 1) {
        return values[0] === null
          ? { kind: "null" }
          : { kind: "literal", value: values[0] };
      }
      return { kind: "enum", values: sortValues(values) };
    }
    const rest = [];
    const enumValues = [];
    for (const [index, member] of members.entries()) {
      const entry = literals[index];
      if (entry === undefined) rest.push(convert(member, depth, seen));
      else enumValues.push(entry.value);
    }
    const anyOf = [...rest];
    const withoutBooleans = enumValues.filter(
      (value) => typeof value !== "boolean",
    );
    if (booleans.length === 2) anyOf.push({ kind: "boolean" });
    else withoutBooleans.push(...booleans.map((entry) => entry.value));
    if (withoutBooleans.length === 1) {
      anyOf.push(
        withoutBooleans[0] === null
          ? { kind: "null" }
          : { kind: "literal", value: withoutBooleans[0] },
      );
    } else if (withoutBooleans.length > 1) {
      anyOf.push({ kind: "enum", values: sortValues(withoutBooleans) });
    }
    if (anyOf.some((schema) => schema.kind === "unknown")) {
      return { kind: "unknown" };
    }
    const unique = dedupe(anyOf);
    return unique.length === 1 ? unique[0] : { kind: "union", anyOf: unique };
  }

  function sortValues(values) {
    return [...new Set(values)].sort((left, right) =>
      String(left).localeCompare(String(right)),
    );
  }

  function dedupe(schemas) {
    const seen = new Set();
    return schemas.filter((schema) => {
      const key = JSON.stringify(schema);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function objectSchema(type, depth, seen) {
    const properties = {};
    const names = [];
    for (const symbol of checker.getPropertiesOfType(type)) {
      if (HIDDEN_NAME.test(symbol.name)) continue;
      if (symbol.name.startsWith("__@")) continue;
      const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
      const propertyType =
        declaration === undefined
          ? checker.getTypeOfSymbol(symbol)
          : checker.getTypeOfSymbolAtLocation(symbol, declaration);
      if (symbol.name === "signal") continue;
      if (checker.getNonNullableType(propertyType).flags & ts.TypeFlags.Never) {
        continue;
      }
      if (
        symbol.flags & ts.SymbolFlags.Optional &&
        isFunction(checker.getNonNullableType(propertyType))
      ) {
        continue;
      }
      names.push(symbol.name);
      properties[symbol.name] = {
        optional: Boolean(symbol.flags & ts.SymbolFlags.Optional),
        schema: convert(propertyType, depth + 1, seen),
      };
    }
    const sorted = {};
    for (const name of names.sort()) sorted[name] = properties[name];
    const index =
      checker.getIndexInfoOfType(type, ts.IndexKind.String) ??
      checker.getIndexInfoOfType(type, ts.IndexKind.Number);
    if (index === undefined) return { kind: "object", properties: sorted };
    const values = convert(index.type, depth + 1, seen);
    return values.kind === "unknown"
      ? { kind: "object", properties: sorted, open: true }
      : { kind: "object", properties: sorted, open: true, values };
  }

  function register(name, type, depth, seen) {
    let key = name;
    let counter = 1;
    while (identities.has(key) && identities.get(key) !== type) {
      counter += 1;
      key = `${name}#${counter}`;
    }
    if (!identities.has(key)) {
      identities.set(key, type);
      types.set(key, { kind: "unknown" });
      types.set(key, objectSchema(type, 0, new Set([...seen, type])));
    }
    return { kind: "ref", name: key };
  }

  function convert(type, depth, seen) {
    if (depth > MAX_DEPTH) return { kind: "unknown" };
    if (type.isUnion()) {
      if (recursive.has(type)) return { kind: "unknown" };
      if (unions.has(type)) {
        recursive.add(type);
        return { kind: "unknown" };
      }
      unions.add(type);
      const schema = unionSchema(type, depth + 1, seen);
      unions.delete(type);
      return recursive.has(type) ? { kind: "unknown" } : schema;
    }
    const flags = type.flags;
    if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) {
      return { kind: "unknown" };
    }
    if (flags & ts.TypeFlags.TypeParameter) return { kind: "unknown" };
    if (flags & ts.TypeFlags.StringLike) {
      const entry = literal(type);
      return entry === undefined
        ? { kind: "string" }
        : { kind: "literal", value: entry.value };
    }
    if (flags & ts.TypeFlags.NumberLike) {
      const entry = literal(type);
      return entry === undefined
        ? { kind: "number" }
        : { kind: "literal", value: entry.value };
    }
    if (flags & ts.TypeFlags.BooleanLike) {
      const entry = literal(type);
      return entry === undefined
        ? { kind: "boolean" }
        : { kind: "literal", value: entry.value };
    }
    if (flags & ts.TypeFlags.Null) return { kind: "null" };
    if (flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) {
      return { kind: "unknown" };
    }
    if (checker.isArrayType(type) || checker.isTupleType(type)) {
      const items = checker.getTypeArguments(type);
      if (items.length === 0)
        return { kind: "array", items: { kind: "unknown" } };
      const converted = dedupe(
        items.map((item) => convert(item, depth + 1, seen)),
      );
      return {
        kind: "array",
        items:
          converted.length === 1
            ? converted[0]
            : { kind: "union", anyOf: converted },
      };
    }
    if (!(flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) {
      return { kind: "unknown" };
    }
    const symbol = symbolName(type);
    if (
      symbol !== undefined &&
      (BINARY_TYPES.has(symbol) ||
        STREAM_TYPES.has(symbol) ||
        OPAQUE_TYPES.has(symbol) ||
        symbol === "AbortSignal")
    ) {
      return { kind: "unknown" };
    }
    if (isFunction(type)) return { kind: "unknown" };
    if (seen.has(type) || depth > MAX_DEPTH) {
      const known = nameOf(type);
      return known !== undefined && identities.get(known) === type
        ? { kind: "ref", name: known }
        : { kind: "unknown" };
    }
    const name = nameOf(type);
    if (name !== undefined && checker.getPropertiesOfType(type).length > 0) {
      return register(name, type, depth, seen);
    }
    return objectSchema(type, depth, new Set([...seen, type]));
  }

  function scan(type, found, depth, seen, skip = []) {
    if (depth > MAX_DEPTH || seen.has(type)) return;
    seen.add(type);
    if (type.isUnion() || type.isIntersection()) {
      for (const member of type.types) scan(member, found, depth, seen, skip);
      return;
    }
    const symbol = symbolName(type);
    if (symbol !== undefined && BINARY_TYPES.has(symbol)) {
      found.binary ??= symbol;
      return;
    }
    if (symbol !== undefined && STREAM_TYPES.has(symbol)) {
      found.stream ??= symbol;
      return;
    }
    if (symbol === "AbortSignal" || OPAQUE_TYPES.has(symbol ?? "")) return;
    if (!(type.flags & ts.TypeFlags.Object)) return;
    if (isFunction(type)) {
      found.callback = true;
      return;
    }
    if (checker.isArrayType(type) || checker.isTupleType(type)) {
      for (const item of checker.getTypeArguments(type)) {
        scan(item, found, depth + 1, seen);
      }
      return;
    }
    for (const property of checker.getPropertiesOfType(type)) {
      if (skip.includes(property.name)) continue;
      const declaration =
        property.valueDeclaration ?? property.declarations?.[0];
      const propertyType =
        declaration === undefined
          ? checker.getTypeOfSymbol(property)
          : checker.getTypeOfSymbolAtLocation(property, declaration);
      if (
        property.flags & ts.SymbolFlags.Optional &&
        isFunction(checker.getNonNullableType(propertyType))
      ) {
        continue;
      }
      const inner = { ...found };
      scan(propertyType, inner, depth + 1, seen);
      if (inner.callback && !found.callback) {
        found.callback = true;
        found.callbackName ??= property.name;
      }
      found.binary ??= inner.binary;
      found.stream ??= inner.stream;
    }
  }

  function hasSignal(type) {
    const property = checker.getPropertyOfType(
      checker.getNonNullableType(type),
      "signal",
    );
    return property !== undefined;
  }

  return {
    types,
    schemaOf: (type) => convert(checker.getNonNullableType(type), 0, new Set()),
    scan: (type, skip = []) => {
      const found = {};
      scan(type, found, 0, new Set(), skip);
      return found;
    },
    hasSignal,
  };
}

function blockedFor(name, params, returns) {
  if (returns.stream !== undefined) {
    return {
      kind: "stream",
      reason: `It returns a live stream (${returns.stream}) that a script cannot read. Use the method that returns a page or a snapshot instead.`,
    };
  }
  if (params.binary !== undefined) {
    return {
      kind: "binary",
      reason: `It takes file bytes (${params.binary}), and a script can only pass JSON. Write the file on a machine with the write tool, or run a command there.`,
    };
  }
  const leaf = name.split(".").at(-1) ?? name;
  if (
    (params.callback || returns.callback) &&
    /^(?:on|subscribe|watch)/u.test(leaf)
  ) {
    return {
      kind: "subscribe",
      reason:
        "It subscribes a callback to live events over a websocket, and a script cannot pass a function. Read the current state with a get or list method, and call again later.",
    };
  }
  if (params.callback) {
    return {
      kind: "callback",
      reason: `It needs a function${params.callbackName === undefined ? "" : ` (${params.callbackName})`} as an argument, and a script can only pass JSON.`,
    };
  }
  if (returns.callback) {
    return {
      kind: "subscribe",
      reason:
        "It returns a live handle with functions on it, which cannot cross into a script. Read the current state with a get or list method instead.",
    };
  }
  if (returns.binary !== undefined) {
    return {
      kind: "binary",
      reason: `It returns raw bytes (${returns.binary}), which cannot cross into a script as JSON. Read the file on a machine with the read tool instead.`,
    };
  }
  return undefined;
}

function without(schema, types, names) {
  if (names.length === 0) return schema;
  const target = schema.kind === "ref" ? types.get(schema.name) : schema;
  if (target === undefined || target.kind !== "object") return schema;
  const properties = {};
  for (const [name, property] of Object.entries(target.properties)) {
    if (!names.includes(name)) properties[name] = property;
  }
  return { ...target, properties };
}

function collect() {
  const program = createProgram();
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(SDK_ENTRY);
  if (source === undefined) fail(`cannot read ${SDK_ENTRY}`);
  const declaration = source.statements.find(
    (statement) =>
      ts.isInterfaceDeclaration(statement) && statement.name.text === "BbSdk",
  );
  if (declaration === undefined) fail("BbSdk is not declared in core.ts");
  const converter = createConverter(checker);
  const methods = [];

  function typeOf(symbol) {
    const at = symbol.valueDeclaration ?? symbol.declarations?.[0];
    return at === undefined
      ? checker.getTypeOfSymbol(symbol)
      : checker.getTypeOfSymbolAtLocation(symbol, at);
  }

  function walk(type, prefix) {
    for (const symbol of checker.getPropertiesOfType(type)) {
      if (HIDDEN_NAME.test(symbol.name)) continue;
      const memberType = checker.getNonNullableType(typeOf(symbol));
      const name = [...prefix, symbol.name].join(".");
      const signatures = memberType.getCallSignatures();
      if (signatures.length === 0) {
        if (checker.getPropertiesOfType(memberType).length > 0) {
          walk(memberType, [...prefix, symbol.name]);
        }
        continue;
      }
      const signature = signatures.at(-1);
      const paramFlags = {};
      let takesSignal = false;
      const params = signature.getParameters().map((parameter) => {
        const parameterType = typeOf(parameter);
        const found = converter.scan(parameterType, SUPPLIED[name] ?? []);
        paramFlags.callback ||= found.callback;
        paramFlags.callbackName ??= found.callbackName;
        paramFlags.binary ??= found.binary;
        paramFlags.stream ??= found.stream;
        takesSignal ||= converter.hasSignal(parameterType);
        const at = parameter.valueDeclaration;
        const optional =
          at !== undefined &&
          ts.isParameter(at) &&
          (at.questionToken !== undefined || at.initializer !== undefined);
        return {
          name: parameter.name,
          optional,
          schema: without(
            converter.schemaOf(parameterType),
            converter.types,
            SUPPLIED[name] ?? [],
          ),
          typeText: cut(
            checker.typeToString(
              parameterType,
              undefined,
              ts.TypeFormatFlags.NoTruncation,
            ),
            TYPE_TEXT_LIMIT,
          ),
        };
      });
      const returned = signature.getReturnType();
      const awaited = checker.getAwaitedType(returned) ?? returned;
      const blocked = blockedFor(name, paramFlags, converter.scan(awaited));
      methods.push({
        name,
        area: prefix[0] ?? "realtime",
        doc: ts
          .displayPartsToString(symbol.getDocumentationComment(checker))
          .replace(/\s*\n\s*/gu, " ")
          .trim(),
        experimental: name
          .split(".")
          .some((part) => part.startsWith("experimental_")),
        params,
        returns: cut(
          checker.typeToString(
            awaited,
            undefined,
            ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias,
          ),
          RETURN_TEXT_LIMIT,
        ),
        takesSignal,
        ...(blocked === undefined ? {} : { blocked }),
      });
    }
  }

  walk(checker.getTypeAtLocation(declaration), []);
  methods.sort((left, right) => left.name.localeCompare(right.name));
  const types = {};
  for (const name of [...converter.types.keys()].sort()) {
    types[name] = converter.types.get(name);
  }
  return { methods, types };
}

function shape(schema, types, indent, expand, limit, cutOff) {
  const pad = "  ".repeat(indent);
  switch (schema.kind) {
    case "string":
    case "number":
    case "boolean":
    case "null":
    case "unknown":
      return schema.kind;
    case "literal":
      return JSON.stringify(schema.value);
    case "enum":
      return schema.values.map((value) => JSON.stringify(value)).join(" | ");
    case "array": {
      const inner = shape(schema.items, types, indent, expand, limit, cutOff);
      return schema.items.kind === "union" || schema.items.kind === "enum"
        ? `(${inner})[]`
        : `${inner}[]`;
    }
    case "union":
      return schema.anyOf
        .map((member) => shape(member, types, indent, expand, limit, cutOff))
        .join(" | ");
    case "ref":
      return expand && types[schema.name] !== undefined
        ? shape(types[schema.name], types, indent, false, limit, cutOff)
        : schema.name.replace(/#\d+$/u, "");
    case "object": {
      const names = Object.keys(schema.properties);
      const values =
        schema.values === undefined
          ? "unknown"
          : shape(schema.values, types, indent, false, limit, cutOff);
      if (names.length === 0) {
        return schema.open ? `{ [key: string]: ${values} }` : "{}";
      }
      if (indent >= limit) {
        cutOff.happened = true;
        return `{ ${names.map((name) => `${name}${schema.properties[name].optional ? "?" : ""}`).join(", ")} }`;
      }
      const lines = names.map((name) => {
        const property = schema.properties[name];
        return `${pad}  ${name}${property.optional ? "?" : ""}: ${shape(property.schema, types, indent + 1, false, limit, cutOff)};`;
      });
      if (schema.open) lines.push(`${pad}  [key: string]: ${values};`);
      return `{\n${lines.join("\n")}\n${pad}}`;
    }
    default:
      return "unknown";
  }
}

function refsIn(schema, into) {
  switch (schema.kind) {
    case "ref":
      into.add(schema.name);
      return;
    case "array":
      refsIn(schema.items, into);
      return;
    case "union":
      for (const member of schema.anyOf) refsIn(member, into);
      return;
    case "object":
      for (const property of Object.values(schema.properties)) {
        refsIn(property.schema, into);
      }
      return;
    default:
  }
}

function firstSentence(doc) {
  const flat = doc.replace(/\s+/gu, " ").trim();
  if (flat.length === 0) return "";
  const end = flat.search(/[.:;](?:\s|$)/u);
  return cut(end === -1 ? flat : flat.slice(0, end), 90);
}

function areaFile(area) {
  return `references/${area}.md`;
}

function methodFile(name) {
  return `references/full/${name}.md`;
}

function renderMethod(method, types) {
  const lines = [`# ${method.name}`, ""];
  if (method.doc.length > 0) lines.push(method.doc, "");
  lines.push("The whole shape of its arguments.", "");
  for (const param of method.params) {
    lines.push(
      `\`${param.name}\`${param.optional ? " (optional)" : ""}:`,
      "",
      "```ts",
      shape(param.schema, types, 0, true, MAX_DEPTH * 2, {}),
      "```",
      "",
    );
  }
  const used = new Set();
  for (const param of method.params) refsIn(param.schema, used);
  lines.push(...typeSection(used, types, MAX_DEPTH * 2, {}));
  lines.push(`Returns: \`${method.returns.replaceAll("`", "'")}\``, "");
  return `${lines.join("\n").trimEnd()}\n`;
}

function typeSection(used, types, limit, cutOff) {
  const queue = [...used];
  const listed = new Set();
  while (queue.length > 0) {
    const name = queue.shift();
    if (listed.has(name) || types[name] === undefined) continue;
    listed.add(name);
    const inner = new Set();
    refsIn(types[name], inner);
    queue.push(...inner);
  }
  const lines = [];
  for (const name of [...listed].sort()) {
    lines.push(
      `### ${name.replace(/#\d+$/u, "")}`,
      "",
      "```ts",
      shape(types[name], types, 0, false, limit, cutOff),
      "```",
      "",
    );
  }
  return lines.length === 0 ? [] : ["## Types named above", "", ...lines];
}

function pagesOf(area, methods) {
  if (methods.length <= BIG_AREA) {
    return [{ name: area, methods, typesIn: null }];
  }
  const groups = new Map();
  for (const method of methods) {
    const parts = method.name.split(".");
    const name = parts.length > 2 ? parts.slice(0, 2).join(".") : area;
    groups.set(name, [...(groups.get(name) ?? []), method]);
  }
  return [...groups.keys()].sort().map((name) => ({
    name,
    methods: groups.get(name),
    typesIn: `${area}.types`,
  }));
}

function renderTypes(area, methods, types) {
  const used = new Set();
  for (const method of methods) {
    for (const param of method.params) refsIn(param.schema, used);
  }
  const lines = [
    `# bb SDK: types named in the pages of ${area}`,
    "",
    ...typeSection(used, types, PAGE_DEPTH, {}).slice(2),
  ];
  return `${lines.join("\n").trimEnd()}\n`;
}

function renderArea(page, area, types, full) {
  const { methods } = page;
  const lines = [
    `# bb SDK: ${page.name}`,
    "",
    `${methods.length} methods of \`${page.name}\`: ${AREA_NOTES[area] ?? area}.`,
    "Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.",
    "Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.",
    "",
  ];
  const used = new Set();
  for (const method of methods) {
    lines.push(`## ${method.name}`, "");
    if (method.blocked !== undefined) {
      lines.push(
        `**Cannot be called from a script (${method.blocked.kind}).** ${method.blocked.reason}`,
        "",
      );
    }
    if (method.doc.length > 0) lines.push(method.doc, "");
    if (method.params.length === 0) {
      lines.push("Takes no arguments.", "");
    }
    const cutOff = { happened: false };
    for (const param of method.params) {
      refsIn(param.schema, used);
      lines.push(
        `\`${param.name}\`${param.optional ? " (optional)" : ""}:`,
        "",
        "```ts",
        shape(param.schema, types, 0, true, PAGE_DEPTH, cutOff),
        "```",
        "",
      );
    }
    if (cutOff.happened && method.blocked === undefined) {
      full.add(method.name);
      lines.push(
        `Deeper fields are named only. The whole shape: \`${methodFile(method.name)}\`.`,
        "",
      );
    }
    lines.push(`Returns: \`${method.returns.replaceAll("`", "'")}\``, "");
  }
  if (page.typesIn === null) {
    lines.push(...typeSection(used, types, PAGE_DEPTH, {}));
  } else if (used.size > 0) {
    lines.push(
      `The types named above are in \`${areaFile(page.typesIn)}\`.`,
      "",
    );
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function renderIndex(areas, methods) {
  const blocked = methods.filter((method) => method.blocked !== undefined);
  const kinds = new Map();
  for (const method of blocked) {
    const list = kinds.get(method.blocked.kind) ?? [];
    list.push(method.name);
    kinds.set(method.blocked.kind, list);
  }
  const KIND_TEXT = {
    stream: "return a live stream",
    subscribe: "subscribe to live events",
    callback: "need a function as an argument",
    binary: "take or return file bytes",
  };
  const lines = [
    "---",
    "name: bb-sdk",
    "description: Call any bb SDK method from a script with tools.bb, to read and change threads, projects, machines, environments, plugins, skills and settings of this bb. Use when a task needs bb itself rather than a machine's files or shell.",
    "---",
    "",
    "# The bb SDK from a script",
    "",
    "`tools.bb` calls one method of bb's SDK by name. It exists only inside a script.",
    "",
    "```js",
    'const me = await tools.bb({ method: "self" });',
    'const threads = await tools.bb({ method: "threads.list", args: { projectId: me.projectId } });',
    "```",
    "",
    "- `method` is the dotted name below. `args` is the method's one argument, nearly always an object; leave it out when the method takes none. For the one method with two parameters, `args` is the array of them.",
    "- The result is plain JSON, the same as the SDK returns.",
    "- A failed call rejects with a message: a wrong name lists the nearest names, wrong arguments name each field, and a refusal by the server carries its status and message.",
    '- `tools.bb({ method: "self" })` returns `{ threadId, projectId }` of the thread this script runs in.',
    '- `threads.send` from a script is marked as sent by this thread unless `senderThreadId` is given. Left out, its `mode` is `"auto"`, and `prompt: "..."` is taken as an `input` of one text item.',
    "- `threads.spawn` from a script starts the thread in this thread's project unless `projectId` is given. For a thread of this thread's provider, which a thread under this one is unless `providerId` says otherwise, `environment` may be left out and is `{ type: \"project-default\" }`; a thread of another provider needs one.",
    "- `threads.list` and `environments.list` from a script return 100 at most unless `limit` is given; a list that long may go on, from `offset: 100`. For the state of many threads in one call, `threads.list` takes `threadIds`, up to 200.",
    '- A thread paused on a question, an approval or a provider request cannot take a message: `threads.send` queues it behind the interaction, reports that as `experimental_blockedBy`, and delivers it as a new turn only after the interaction is answered. `threads.get` shows the interaction as `experimental_pendingInteraction`, and bb tells a parent its id when a child is stuck. Answer a question with `threads.interactions.resolve({ threadId, interactionId, resolution: { kind: "user_answer", answers: { [questionId]: { selected: [optionValue], freeText } } } })`; `selected` takes option values, not labels, and `threads.interactions.get` lists them. Ask the user before approving or denying for them.',
    "- The calls have the reach of bb's owner, the same as the `bb` command on the server's own machine. Nothing asks before a delete.",
    "- Never pass `signal`; the tool supplies it.",
    "",
    'This page lists the names only. Before calling a method whose arguments you do not know, ask the tool for them: `await tools.bb({ method: "help", args: "threads.spawn" })` returns the whole of that one method\'s arguments and what it returns, and with the name of an area, such as `"threads"`, the methods of the area with the fields each takes. The same is in each area\'s page, to read with the skill tool, for example `references/threads.md` of this skill. An area\'s page names a further page for the few methods whose arguments nest deeply.',
    "",
    "## What a script cannot call",
    "",
    `${blocked.length} of the ${methods.length} methods cannot work from a script. Calling one fails with the reason and what to use instead.`,
    "",
  ];
  for (const kind of Object.keys(KIND_TEXT)) {
    const names = kinds.get(kind);
    if (names === undefined) continue;
    lines.push(
      `- They ${KIND_TEXT[kind]}: ${names.map((name) => `\`${name}\``).join(", ")}.`,
    );
  }
  lines.push("");
  for (const area of areas) {
    const own = methods.filter((method) => method.area === area);
    lines.push(`## ${area}`, "", `${AREA_NOTES[area] ?? area}.`, "");
    for (const page of pagesOf(area, own)) {
      const names = page.methods
        .map((method) => {
          const short = method.name.startsWith(`${area}.`)
            ? method.name.slice(area.length + 1)
            : method.name;
          return method.blocked === undefined
            ? `\`${short}\``
            : `~~\`${short}\`~~`;
        })
        .join(", ");
      lines.push(`Detail in \`${areaFile(page.name)}\`: ${names}`, "");
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function formatted(relative, content) {
  const result = spawnSync(
    FORMATTER,
    ["--stdin-filepath", path.join(PLUGIN_ROOT, relative)],
    { cwd: REPO_ROOT, input: content, encoding: "utf8" },
  );
  if (result.status !== 0) {
    fail(`oxfmt failed on ${relative}: ${result.stderr || result.error}`);
  }
  return result.stdout;
}

function outputs() {
  const { methods, types } = collect();
  const areas = [...new Set(methods.map((method) => method.area))].sort();
  const files = new Map();
  files.set(CATALOG_FILE, `${JSON.stringify({ methods, types })}\n`);
  files.set(
    `${SKILL_DIR}/SKILL.md`,
    formatted(`${SKILL_DIR}/SKILL.md`, renderIndex(areas, methods)),
  );
  const full = new Set();
  for (const area of areas) {
    const own = methods.filter((method) => method.area === area);
    const pages = pagesOf(area, own);
    for (const page of pages) {
      files.set(
        `${SKILL_DIR}/${areaFile(page.name)}`,
        formatted(
          `${SKILL_DIR}/${areaFile(page.name)}`,
          renderArea(page, area, types, full),
        ),
      );
    }
    if (pages.some((page) => page.typesIn !== null)) {
      files.set(
        `${SKILL_DIR}/${areaFile(`${area}.types`)}`,
        formatted(
          `${SKILL_DIR}/${areaFile(`${area}.types`)}`,
          renderTypes(area, own, types),
        ),
      );
    }
  }
  for (const method of methods) {
    if (!full.has(method.name)) continue;
    files.set(
      `${SKILL_DIR}/${methodFile(method.name)}`,
      formatted(
        `${SKILL_DIR}/${methodFile(method.name)}`,
        renderMethod(method, types),
      ),
    );
  }
  return { files, methods, types, areas };
}

function existingSkillFiles() {
  const found = [];
  for (const directory of ["references", "references/full"]) {
    const absolute = path.join(PLUGIN_ROOT, SKILL_DIR, directory);
    if (!existsSync(absolute)) continue;
    for (const entry of readdirSync(absolute, { withFileTypes: true })) {
      if (entry.isFile()) found.push(`${SKILL_DIR}/${directory}/${entry.name}`);
    }
  }
  return found;
}

function main() {
  const check = process.argv.includes("--check");
  const { files, methods, types, areas } = outputs();
  const stale = [];
  for (const [relative, content] of files) {
    const target = path.join(PLUGIN_ROOT, relative);
    const current = existsSync(target) ? readFileSync(target, "utf8") : null;
    if (current === content) continue;
    stale.push(relative);
    if (check) continue;
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  for (const relative of existingSkillFiles()) {
    if (files.has(relative)) continue;
    stale.push(relative);
    if (!check) rmSync(path.join(PLUGIN_ROOT, relative));
  }
  if (check && stale.length > 0) {
    fail(
      `The bb SDK changed and these generated files are stale: ${stale.join(", ")}. Run \`pnpm --filter bb-plugin-bb--harness generate:sdk\`.`,
    );
  }
  if (process.argv.includes("--summary")) {
    const blocked = methods.filter((method) => method.blocked !== undefined);
    process.stdout.write(
      `${JSON.stringify(
        {
          areas: areas.length,
          methods: methods.length,
          types: Object.keys(types).length,
          blocked: blocked.map(
            (method) => `${method.blocked.kind} ${method.name}`,
          ),
        },
        null,
        2,
      )}\n`,
    );
  }
  process.stdout.write(
    check
      ? `sdk catalog is current (${methods.length} methods)\n`
      : `wrote ${stale.length} files (${methods.length} methods in ${areas.length} areas)\n`,
  );
}

main();
