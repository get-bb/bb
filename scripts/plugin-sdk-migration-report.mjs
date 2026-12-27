import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import { SURFACE_GROUPS } from "../plugins/plugin-api-docs/src/surfaces.ts";

const root = resolve(import.meta.dirname, "..");
const runtimes = ["server", "app", "host"];
const entries = [];

function importOf(source, name, from) {
  for (const item of source.statements) {
    const names =
      ts.isImportDeclaration(item) && item.importClause?.namedBindings;
    if (!names || !ts.isNamedImports(names)) continue;
    const spec = names.elements.find((spec) => spec.name.text === name);
    if (spec && from(item.moduleSpecifier.text))
      return {
        module: item.moduleSpecifier.text,
        name: (spec.propertyName ?? spec.name).text,
      };
  }
}

function returnsPlugin(path, source, name) {
  const moved = importOf(source, name, (module) => module.startsWith("."));
  if (moved) {
    const base = join(dirname(path), moved.module.replace(/\.js$/u, ""));
    const file = [base + ".ts", base + ".tsx"].find((file) => existsSync(file));
    if (!file) return false;
    const next = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
    );
    return returnsPlugin(file, next, moved.name);
  }
  const factory = source.statements.find(
    (item) => ts.isFunctionDeclaration(item) && item.name?.text === name,
  );
  return (
    factory?.body?.statements.some(
      (item) =>
        ts.isReturnStatement(item) &&
        item.expression &&
        ts.isCallExpression(item.expression) &&
        ts.isIdentifier(item.expression.expression) &&
        importOf(source, item.expression.expression.text, (module) =>
          module.startsWith("@get-bb/plugin/"),
        )?.name === "definePlugin",
    ) ?? false
  );
}

function inspectEntry(path, runtime) {
  const helper = "definePlugin";
  const source = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
  );
  const imports = new Map();
  const constants = new Map();
  let pluginApi;
  const namespaces = new Set();
  for (const item of source.statements) {
    if (
      ts.isVariableStatement(item) &&
      item.declarationList.flags & ts.NodeFlags.Const
    ) {
      for (const decl of item.declarationList.declarations) {
        if (ts.isIdentifier(decl.name))
          constants.set(decl.name.text, decl.initializer);
      }
    }
    if (
      ts.isImportDeclaration(item) &&
      item.moduleSpecifier.text === "@get-bb/plugin/" + runtime
    ) {
      const names = item.importClause?.namedBindings;
      if (names && ts.isNamedImports(names))
        pluginApi ??= names.elements.find(
          (spec) => (spec.propertyName ?? spec.name).text === helper,
        )?.name.text;
    }
    if (
      !ts.isImportDeclaration(item) ||
      ![
        "@get-bb/plugin-sdk/next",
        "@get-bb/plugin-sdk/next/app",
        "@get-bb/plugin-sdk/next/realtime",
        "@get-bb/plugin-sdk/next/system",
      ].includes(item.moduleSpecifier.text) ||
      item.importClause?.isTypeOnly
    )
      continue;
    const bindings = item.importClause?.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
    else
      for (const spec of bindings.elements) {
        if (!spec.isTypeOnly)
          imports.set(spec.name.text, (spec.propertyName ?? spec.name).text);
      }
  }
  function resolveLocal(node) {
    const seen = new Set();
    while (node && !seen.has(node)) {
      seen.add(node);
      if (
        ts.isAsExpression(node) ||
        ts.isSatisfiesExpression(node) ||
        ts.isParenthesizedExpression(node)
      )
        node = node.expression;
      else if (ts.isIdentifier(node) && constants.has(node.text))
        node = constants.get(node.text);
      else return node;
    }
  }
  function symbol(node) {
    if (!node) return;
    if (ts.isIdentifier(node)) return imports.get(node.text);
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      namespaces.has(node.expression.text)
    )
      return node.name.text;
  }
  let entry = resolveLocal(
    source.statements.find(
      (stmt) => ts.isExportAssignment(stmt) && !stmt.isExportEquals,
    )?.expression,
  );
  if (
    pluginApi &&
    entry &&
    ts.isCallExpression(entry) &&
    ts.isIdentifier(entry.expression) &&
    entry.expression.text === pluginApi
  )
    return { kind: "plugin.1" };
  if (
    entry &&
    ts.isCallExpression(entry) &&
    ts.isIdentifier(entry.expression) &&
    returnsPlugin(path, source, entry.expression.text)
  )
    return { kind: "plugin.1" };
  if (
    entry &&
    ts.isCallExpression(entry) &&
    ts.isIdentifier(entry.expression) &&
    !symbol(entry.expression)
  ) {
    const name = entry.expression.text;
    const factory = source.statements.find(
      (stmt) => ts.isFunctionDeclaration(stmt) && stmt.name?.text === name,
    );
    const first = factory?.body?.statements[0];
    if (
      first &&
      ts.isReturnStatement(first) &&
      first.expression &&
      ts.isCallExpression(first.expression) &&
      ts.isIdentifier(first.expression.expression) &&
      symbol(first.expression.expression) === helper &&
      factory.parameters.every(
        (p) =>
          ts.isIdentifier(p.name) &&
          !imports.has(p.name.text) &&
          !constants.has(p.name.text),
      )
    ) {
      entry = first.expression;
    }
  }
  if (
    !entry ||
    !ts.isCallExpression(entry) ||
    symbol(entry.expression) !== helper
  ) {
    return [...imports.values()].includes(helper) || namespaces.size
      ? { kind: "review", usesLegacy: null }
      : { kind: "legacy" };
  }
  const capabilities = new Set();
  let review = false;
  function properties(node, visit) {
    node = resolveLocal(node);
    if (!node || !ts.isObjectLiteralExpression(node)) {
      review = true;
      return;
    }
    for (const prop of node.properties) {
      if (!prop.name || ts.isComputedPropertyName(prop.name)) {
        review = true;
        continue;
      }
      visit(
        prop.name.text,
        ts.isShorthandPropertyAssignment(prop) ? prop.name : prop.initializer,
      );
    }
  }
  let target = "server";
  properties(entry.arguments[0], (name, value) => {
    if (name === "runtime") {
      const mode = resolveLocal(value);
      target = mode && ts.isStringLiteral(mode) ? mode.text : null;
    }
    if (name !== "inject") return;
    const list = resolveLocal(value);
    if (list && ts.isArrayLiteralExpression(list)) {
      for (const item of list.elements) {
        const token = resolveLocal(item);
        if (token && ts.isStringLiteral(token))
          capabilities.add("@bb/" + token.text);
        else if (!token || ts.isSpreadElement(token)) review = true;
      }
      return;
    }
    properties(value, (_alias, token) => {
      const resolved = resolveLocal(token);
      if (resolved && ts.isStringLiteral(resolved)) {
        if (resolved.text.startsWith("@bb/")) capabilities.add(resolved.text);
        return;
      }
      const id = symbol(resolved);
      if (
        id &&
        [
          "cli",
          "background",
          "threads",
          "hosts",
          "projects",
          "providers",
          "navigate",
          "composer",
          "workspace",
          "sidebar",
          "dialogs",
          "interactions",
          "mentions",
          "files",
          "terminals",
          "system",
          "preferences",
          "systemSettings",
          "platform",
          "aiServices",
          "machineEnvironment",
          "realtime",
          "agents",
          "environments",
          "logger",
          "settings",
          "storage",
          "legacy",
          "slots",
          "paths",
        ].includes(id)
      )
        capabilities.add("@bb/" + id);
      else if (
        !resolved ||
        !ts.isCallExpression(resolved) ||
        symbol(resolved.expression) !== "defineService"
      )
        review = true;
    });
  });
  if (target !== runtime) return { kind: "review", usesLegacy: null };
  return {
    kind: "context-preview.1",
    capabilities: [...capabilities].sort(),
    usesLegacy: capabilities.has("@bb/legacy") ? true : review ? null : false,
  };
}

for (const dir of readdirSync(join(root, "plugins"), {
  withFileTypes: true,
}).sort((a, b) => a.name.localeCompare(b.name))) {
  if (!dir.isDirectory() || dir.name.startsWith(".bundled-stage-")) continue;
  const manifest = join("plugins", dir.name, "package.json");
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(join(root, manifest), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") continue;
    throw error;
  }
  for (const runtime of runtimes) {
    if (!pkg.bb?.[runtime]) continue;
    const path = join("plugins", dir.name, pkg.bb[runtime]);
    entries.push({
      package: pkg.name,
      runtime,
      path: path.replaceAll("\\", "/"),
      ...inspectEntry(join(root, path), runtime),
      sdk: pkg.engines?.bbPluginSdk ?? null,
    });
  }
}
const surfaces = SURFACE_GROUPS.flatMap((group) =>
  group.surfaces.map(({ id, title, apiSymbols, firstParty, experimental }) => ({
    group: group.id,
    id,
    title,
    apiSymbols,
    experimental: experimental ?? false,
    examples: firstParty ?? [],
  })),
);
if (process.argv.includes("--legacy")) {
  const matches = entries.filter(
    (entry) => entry.kind !== "legacy" && entry.usesLegacy !== false,
  );
  if (process.argv.includes("--json"))
    console.log(JSON.stringify(matches, null, 2));
  else
    for (const entry of matches)
      console.log(
        entry.runtime +
          " " +
          entry.path +
          " " +
          (entry.usesLegacy ? "@bb/legacy" : "review"),
      );
} else if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ entries, surfaces }, null, 2));
} else {
  for (const runtime of runtimes) {
    const rows = entries.filter((e) => e.runtime === runtime);
    console.log(
      runtime +
        ": " +
        rows.filter((e) => e.kind === "context-preview.1").length +
        " / " +
        rows.length +
        " recognized Context entries, " +
        rows.filter((e) => e.kind === "plugin.1").length +
        " on @get-bb/plugin",
    );
    for (const entry of rows.filter((e) => e.kind !== "legacy"))
      console.log(
        "  " +
          entry.kind +
          (entry.usesLegacy
            ? " + legacy"
            : entry.usesLegacy === null
              ? " (review dependencies)"
              : "") +
          "  " +
          entry.path,
      );
  }
  console.log(
    surfaces.length +
      " Plugin Guide surfaces; " +
      new Set(surfaces.flatMap((s) => s.apiSymbols)).size +
      " distinct documented symbol references.",
  );
  console.log(
    "Use --json for all entries and surfaces. Counts describe entry syntax, not legacy-free implementations.",
  );
}
