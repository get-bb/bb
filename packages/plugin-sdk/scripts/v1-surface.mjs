import { existsSync } from "node:fs";
import ts from "typescript";
import { readPublicEntries } from "./api-index.mjs";

const hidden = /^(internal_DO_NOT_USE_|InternalDoNotUse|__@)/u;
/** The three objects a V1 plugin gets, and the name each one goes by here. */
const receivers = new Map([
  [".#BbPluginApi", "bb"],
  ["./app#PluginAppBuilder", "app"],
  ["./host#ExperimentalHostRpcContext", "host"],
]);

/** Every value a V1 plugin can import, and every call it can make on its API objects. */
export function v1Surface(sdk) {
  const entries = readPublicEntries(sdk);
  for (const { types } of entries)
    if (!existsSync(types))
      throw new Error(
        "Missing " +
          types +
          ". Run pnpm exec turbo run build:types --filter=@get-bb/plugin-sdk",
      );
  const program = ts.createProgram({
    rootNames: entries.map(({ types }) => types),
    options: {
      types: [],
      strict: true,
      skipLibCheck: true,
      noEmit: true,
      jsx: ts.JsxEmit.Preserve,
      paths: Object.fromEntries(
        entries.map(({ subpath, types }) => [
          "@get-bb/plugin-sdk" + subpath.slice(1),
          [types],
        ]),
      ),
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ESNext,
    },
  });
  const checker = program.getTypeChecker();
  const files = new Set(entries.map((e) => program.getSourceFile(e.types)));
  const rows = new Map();
  const record = (kind, name) => rows.set(kind + " " + name, { kind, name });
  const declarations = (symbol) =>
    symbol.declarations ??
    checker.getRootSymbols(symbol).flatMap((root) => root.declarations ?? []);
  const typeOf = (symbol) =>
    checker.getNonNullableType(
      checker.getTypeOfSymbolAtLocation(
        symbol,
        symbol.valueDeclaration ?? program.getSourceFile(entries[0].types),
      ),
    );
  function members(type) {
    return (type.isUnion() ? type.types : [type]).flatMap((variant) =>
      variant.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)
        ? variant
            .getProperties()
            .filter(
              (symbol) =>
                !hidden.test(symbol.name) &&
                declarations(symbol).some((d) => files.has(d.getSourceFile())),
            )
        : [],
    );
  }
  function visit(type, prefix, stack = new Set()) {
    if (stack.has(type)) return;
    stack.add(type);
    for (const child of members(type)) {
      const field = typeOf(child);
      const name = prefix + "." + child.name;
      const callable = field.getCallSignatures().length > 0;
      if (callable) record("method", name);
      if (members(field).length && !stack.has(field)) visit(field, name, stack);
      else if (!callable) record("property", name);
    }
    stack.delete(type);
  }
  const missing = new Set(receivers.keys());
  for (const { subpath, types } of entries)
    for (const exported of checker.getExportsOfModule(
      checker.getSymbolAtLocation(program.getSourceFile(types)),
    )) {
      if (hidden.test(exported.name)) continue;
      const symbol =
        exported.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(exported)
          : exported;
      const name = subpath + "#" + exported.name;
      if (
        symbol.flags & ts.SymbolFlags.Value &&
        !checker.getTypeOnlyAliasDeclaration(exported)
      )
        record("value", name);
      const receiver = receivers.get(name);
      if (receiver === undefined) continue;
      missing.delete(name);
      visit(checker.getDeclaredTypeOfSymbol(symbol), receiver);
    }
  if (missing.size)
    throw new Error("Missing runtime contracts: " + [...missing].join(", "));
  return [...rows.values()];
}
