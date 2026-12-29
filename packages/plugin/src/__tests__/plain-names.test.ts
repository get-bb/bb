import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));
const preview = /^(?:experimental_|internal_DO_NOT_USE|unstable_)/iu;
const listed = new Set([
  "AsyncIterable",
  "ComponentClass",
  "FunctionComponent",
  "Map",
  "Promise",
  "ReadonlyMap",
  "ReadonlySet",
  "Set",
]);
const description =
  "A name that starts with experimental_ says that it can change in any release. " +
  "1.0 promises that nothing here does, so every exported type is followed down to " +
  "the last field. Test helpers and bb-only parts are not part of that promise.";

it("shows no preview names to plugins", { timeout: 60_000 }, async () => {
  const { exports } = JSON.parse(
    await readFile(root + "package.json", "utf8"),
  ) as { exports: Record<string, { types: string }> };
  const entries = Object.entries(exports)
    .filter(([name]) => !/internal|bb-only|testing/u.test(name))
    .map(([name, { types }]) => ({ name, path: root + types }));
  const program = ts.createProgram(
    entries.map(({ path }) => path),
    {
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      target: ts.ScriptTarget.ES2023,
      jsx: ts.JsxEmit.ReactJSX,
      skipLibCheck: true,
      strict: true,
      types: ["node"],
    },
  );
  const checker = program.getTypeChecker();
  const found: string[] = [];
  const seen = new Set<ts.Type>();
  const fromElsewhere = (symbol: ts.Symbol) => {
    const file = symbol.declarations?.[0]?.getSourceFile();
    return (
      file !== undefined &&
      (program.isSourceFileDefaultLibrary(file) ||
        (file.fileName.includes("/node_modules/") &&
          !file.fileName.includes("/@get-bb/")))
    );
  };
  const typesInside = (type: ts.Type): readonly ts.Type[] =>
    checker.isArrayType(type) ||
    checker.isTupleType(type) ||
    listed.has(type.symbol?.name)
      ? checker.getTypeArguments(type as ts.TypeReference)
      : [];
  function walk(type: ts.Type, path: string) {
    if (seen.has(type)) return;
    seen.add(type);
    if (type.isUnionOrIntersection())
      for (const part of type.types) walk(part, path);
    for (const call of [
      ...type.getCallSignatures(),
      ...type.getConstructSignatures(),
    ]) {
      for (const input of call.parameters)
        walk(checker.getTypeOfSymbol(input), path + "(" + input.name + ")");
      walk(call.getReturnType(), path + "()");
    }
    for (const inside of typesInside(type)) walk(inside, path);
    for (const { type: value } of checker.getIndexInfosOfType(type))
      walk(value, path + "[]");
    for (const field of checker.getPropertiesOfType(type)) {
      if (fromElsewhere(field)) continue;
      const name = path + "." + field.name;
      if (preview.test(field.name)) found.push(name);
      walk(checker.getTypeOfSymbol(field), name);
    }
  }
  for (const { name, path } of entries) {
    const module = checker.getSymbolAtLocation(program.getSourceFile(path)!)!;
    for (const exported of checker.getExportsOfModule(module)) {
      const label = name + " " + exported.name;
      if (
        preview.test(exported.name) ||
        exported.name.startsWith("Experimental")
      )
        found.push(label);
      const symbol =
        exported.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(exported)
          : exported;
      if (symbol.flags & ts.SymbolFlags.Value)
        walk(checker.getTypeOfSymbol(symbol), label);
      if (symbol.flags & ts.SymbolFlags.Type)
        walk(checker.getDeclaredTypeOfSymbol(symbol), label);
    }
  }
  expect(seen.size).toBeGreaterThan(1000);
  expect(found, description).toEqual([]);
});
