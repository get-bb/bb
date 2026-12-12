import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { SURFACE_GROUPS } from "../plugins/plugin-api-docs/src/surfaces.ts";

const root = resolve(import.meta.dirname, "..");
const runtimes = ["server", "app", "host"];
const entries = [];

function inspectEntry(path, runtime) {
  const helper = {
    server: "definePlugin",
    host: "defineHostPlugin",
    app: "defineAppPlugin",
  }[runtime];
  const source = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
  );
  const aliases = new Set();
  for (const item of source.statements) {
    if (
      !ts.isImportDeclaration(item) ||
      item.moduleSpecifier.text !== "@get-bb/plugin-sdk/next"
    )
      continue;
    const bindings = item.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const spec of bindings.elements) {
      if ((spec.propertyName ?? spec.name).text === helper)
        aliases.add(spec.name.text);
    }
  }
  if (!aliases.size) return { kind: "legacy" };
  let usesLegacy = false;
  function visit(node) {
    if (ts.isPropertyAccessExpression(node) && node.name.text === "legacy")
      usesLegacy = true;
    ts.forEachChild(node, visit);
  }
  visit(source);
  const direct = source.statements.some(
    (stmt) =>
      ts.isExportAssignment(stmt) &&
      ts.isCallExpression(stmt.expression) &&
      ts.isIdentifier(stmt.expression.expression) &&
      aliases.has(stmt.expression.expression.text),
  );
  return { kind: direct ? "context-preview.1" : "review", usesLegacy };
}

for (const dir of readdirSync(join(root, "plugins"), {
  withFileTypes: true,
}).sort((a, b) => a.name.localeCompare(b.name))) {
  if (!dir.isDirectory()) continue;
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
if (process.argv.includes("--json")) {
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
        " direct Context entries",
    );
    for (const entry of rows.filter((e) => e.kind !== "legacy"))
      console.log(
        "  " +
          entry.kind +
          (entry.usesLegacy ? " + legacy" : "") +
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
