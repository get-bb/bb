import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { readPublicEntries } from "./api-index.mjs";

const hidden = /^(internal_DO_NOT_USE_|InternalDoNotUse|__@)/u;
const packageName = "@get-bb/plugin-sdk";
const probe = `
import type {Context, AppContext, HostContext, HostCall, ServerInjection, AppInjection, paths} from "@get-bb/plugin-sdk/next";
type Core<I> = {[K in Exclude<Extract<I, \`@bb/\${string}\`>, "@bb/legacy"> as K extends \`@bb/\${infer T}\` ? T : never]: K};
type Server = Context<Core<ServerInjection>>;
type App = AppContext<Core<AppInjection>>;
type Worker = HostContext<{paths:typeof paths}>;
type Call = HostCall;
`;

function pluginFiles(root) {
  const plugins = path.join(root, "plugins");
  const entries = [];
  for (const dir of readdirSync(plugins, { withFileTypes: true })) {
    if (dir.name.startsWith(".bundled-stage-")) continue;
    const manifest = path.join(plugins, dir.name, "package.json");
    if (!dir.isDirectory() || !existsSync(manifest)) continue;
    const { bb } = JSON.parse(readFileSync(manifest, "utf8"));
    for (const runtime of ["server", "app", "host"]) {
      if (typeof bb?.[runtime] === "string")
        entries.push(path.resolve(plugins, dir.name, bb[runtime]));
    }
  }
  return entries;
}

function compile(entries, sdk, consumers) {
  const paths = Object.fromEntries(
    entries.map(({ subpath, types }) => [
      packageName + subpath.slice(1),
      [types],
    ]),
  );
  const options = {
    types: [],
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    allowJs: true,
    jsx: ts.JsxEmit.Preserve,
    paths,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ESNext,
  };
  const host = ts.createCompilerHost(options);
  const file = path.join(sdk, "parity-probe.ts").replaceAll("\\", "/");
  const read = host.readFile.bind(host);
  host.readFile = (name) => (name === file ? probe : read(name));
  if (consumers.length) {
    const plugins =
      path.resolve(sdk, "../../plugins").replaceAll("\\", "/") + "/";
    host.resolveModuleNameLiterals = (literals, from) =>
      literals.map((literal) => {
        const spec = literal.text;
        if (from.startsWith(plugins) && !paths[spec] && !spec.startsWith("."))
          return { resolvedModule: undefined };
        const resolved = ts.resolveModuleName(spec, from, options, host);
        if (
          from.startsWith(plugins) &&
          !paths[spec] &&
          !resolved.resolvedModule?.resolvedFileName.startsWith(plugins)
        )
          return { resolvedModule: undefined };
        return resolved;
      });
  }
  const rootNames = [file, ...entries.map((e) => e.types), ...consumers];
  const program = ts.createProgram({ rootNames, options, host });
  const source = program.getSourceFile(file);
  if (!source) throw new Error("Could not load Context probe");
  const errors = [
    ...program.getSyntacticDiagnostics(source),
    ...program.getSemanticDiagnostics(source),
  ];
  if (errors.length)
    throw new Error(
      errors
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, " "))
        .join("\n"),
    );
  return { program, source };
}

export function inspectSdk(sdk, { adoption = false, dispatch = false } = {}) {
  const entries = readPublicEntries(sdk);
  for (const entry of entries)
    if (!existsSync(entry.types))
      throw new Error(
        "Missing " +
          entry.types +
          ". Run pnpm exec turbo run build:types --filter=@get-bb/plugin-sdk",
      );
  const root = path.resolve(sdk, "../..");
  const { program, source } = compile(
    entries,
    sdk,
    adoption ? pluginFiles(root) : [],
  );
  const checker = program.getTypeChecker();
  const files = new Set([
    source,
    ...entries.map((e) => program.getSourceFile(e.types)),
  ]);
  const surface = new Map();
  const byDeclaration = new Map();
  const candidates = new Set();
  const runtimeOrigins = new Map();
  const handleTypes = new Map();
  function record(kind, name, symbol, preview, receiver) {
    const key = kind + " " + name;
    const row = surface.get(key) ?? {
      key,
      name,
      kind,
      preview,
      consumers: new Set(),
      ambiguousConsumers: new Set(),
    };
    surface.set(key, row);
    if (
      adoption &&
      receiver &&
      (name.includes(".byId().") ||
        name.includes(".workspace.thread().") ||
        name.includes(".files.onHost()."))
    ) {
      const types = handleTypes.get(row) ?? new Set();
      types.add(receiver);
      handleTypes.set(row, types);
    }
    candidates.add(symbol.name);
    candidates.add(name.split(/[.#]/u).at(-1));
    if (adoption)
      for (const d of declarations(symbol)) {
        const rows = byDeclaration.get(d) ?? new Set();
        rows.add(row);
        byDeclaration.set(d, rows);
      }
  }
  const target = (s) =>
    s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
  const declarations = (s) =>
    s.declarations ??
    checker.getRootSymbols(s).flatMap((x) => x.declarations ?? []);
  const typeOf = (s) =>
    checker.getNonNullableType(
      checker.getTypeOfSymbolAtLocation(s, s.valueDeclaration ?? source),
    );
  function members(type) {
    const variants = type.isUnion() ? type.types : [type];
    return variants.flatMap((t) =>
      t.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)
        ? t
            .getProperties()
            .filter(
              (s) =>
                !hidden.test(s.name) &&
                declarations(s).some(
                  (d) =>
                    files.has(d.getSourceFile()) &&
                    !ts.isPrivateIdentifier(d.name ?? d) &&
                    !(
                      ts.getCombinedModifierFlags(d) &
                      (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)
                    ),
                ),
            )
        : [],
    );
  }
  function visit(type, prefix, preview, stack = new Set()) {
    if (stack.has(type)) return;
    stack.add(type);
    const fields =
      prefix === "ctx" || prefix === "appCtx"
        ? type.getProperties()
        : members(type);
    for (const child of fields) {
      if (adoption && stack.size === 1) {
        for (const d of declarations(child)) runtimeOrigins.set(d, preview);
      }
      const field = typeOf(child);
      const name = prefix + "." + child.name;
      const callable = field.getCallSignatures().length > 0;
      if (callable) record("method", name, child, preview, type);
      if (
        dispatch &&
        (name === "ctx.remote.host" || name === "ctx.settings.define")
      ) {
        for (const signature of field.getCallSignatures()) {
          const result = signature.getReturnType();
          for (const method of result.getProperties()) {
            if (
              /^on[A-Z]/u.test(method.name) &&
              typeOf(method).getCallSignatures().length
            )
              record(
                "handle",
                name + "()." + method.name,
                method,
                true,
                result,
              );
          }
        }
      }
      if (
        preview &&
        /^(ctx|appCtx)\.((threads|hosts|environments|projects|providers|terminals)\.byId|workspace\.thread|files\.onHost)$/u.test(
          name,
        )
      ) {
        for (const signature of field.getCallSignatures())
          visit(signature.getReturnType(), name + "()", true, stack);
      }
      if (members(field).length && !stack.has(field))
        visit(field, name, preview, stack);
      else if (!callable) record("property", name, child, preview, type);
    }
    stack.delete(type);
  }
  const roots = new Map([
    ["BbPluginApi", "bb"],
    ["PluginAppBuilder", "app"],
    ["ExperimentalHostRpcContext", "host"],
  ]);
  for (const { subpath, types } of entries) {
    const file = program.getSourceFile(types);
    const preview = subpath === "./next" || subpath.startsWith("./next/");
    for (const exported of checker.getExportsOfModule(
      checker.getSymbolAtLocation(file),
    )) {
      if (hidden.test(exported.name)) continue;
      const symbol = target(exported);
      const name = subpath + "#" + exported.name;
      const value =
        !!(symbol.flags & ts.SymbolFlags.Value) &&
        !checker.getTypeOnlyAliasDeclaration(exported);
      record(value ? "value" : "type", name, symbol, preview);
      const type = checker.getDeclaredTypeOfSymbol(symbol);
      if (subpath === "./app" && exported.name === "PluginAppBuilder")
        visit(type, "app", false);
      if (
        subpath === "./host" &&
        exported.name === "ExperimentalHostRpcContext"
      )
        visit(type, "host", false);
      if (subpath === "." && roots.has(exported.name)) {
        visit(type, roots.get(exported.name), false);
        roots.delete(exported.name);
      }
      for (const t of value ? [type, typeOf(symbol)] : [type]) {
        for (const child of members(t)) {
          if (typeOf(child).getCallSignatures().length)
            record("member", name + "." + child.name, child, preview);
        }
      }
    }
  }
  if (roots.size)
    throw new Error("Missing runtime contracts: " + [...roots].join(", "));
  const next = { Server: "ctx", App: "appCtx", Worker: "worker", Call: "call" };
  for (const stmt of source.statements) {
    if (ts.isTypeAliasDeclaration(stmt) && Object.hasOwn(next, stmt.name.text))
      visit(checker.getTypeAtLocation(stmt), next[stmt.name.text], true);
  }
  if (adoption) {
    const dir = path.join(root, "plugins").replaceAll("\\", "/") + "/";
    function origin(node) {
      let access = node.parent;
      while (
        ts.isPropertyAccessExpression(access) ||
        ts.isElementAccessExpression(access)
      ) {
        const receiver = checker.getTypeAtLocation(access.expression);
        for (const member of receiver.getProperties()) {
          for (const declaration of declarations(member)) {
            if (runtimeOrigins.has(declaration))
              return runtimeOrigins.get(declaration);
          }
        }
        access = access.expression;
      }
      return undefined;
    }
    function reference(node, rows, plugin) {
      if (!rows) return;
      const runtime = [...rows].filter(
        (row) => row.kind === "method" || row.kind === "property",
      );
      const shared =
        runtime.some((row) => row.preview) &&
        runtime.some((row) => !row.preview);
      const preview = shared ? origin(node) : undefined;
      const handles = runtime.filter((row) => handleTypes.has(row));
      const access = node.parent;
      const receiver =
        handles.length > 1 &&
        (ts.isPropertyAccessExpression(access) ||
          ts.isElementAccessExpression(access))
          ? checker.getNonNullableType(
              checker.getTypeAtLocation(access.expression),
            )
          : undefined;
      const matches = handles.filter((row) =>
        handleTypes.get(row).has(receiver),
      );
      for (const row of rows) {
        if (handles.length > 1 && handleTypes.has(row)) {
          if (matches.length !== 1) {
            row.ambiguousConsumers.add(plugin);
            continue;
          }
          if (row !== matches[0]) continue;
        }
        if (shared && runtime.includes(row)) {
          if (preview === undefined) {
            row.ambiguousConsumers.add(plugin);
            continue;
          }
          if (row.preview !== preview) continue;
        }
        row.consumers.add(plugin);
      }
    }
    for (const file of program.getSourceFiles()) {
      if (
        file.isDeclarationFile ||
        !file.fileName.startsWith(dir) ||
        file.fileName.includes("/node_modules/")
      )
        continue;
      const plugin = file.fileName.slice(dir.length).split("/")[0];
      function collect(node) {
        if (
          (ts.isIdentifier(node) ||
            (ts.isStringLiteralLike(node) &&
              ts.isElementAccessExpression(node.parent))) &&
          candidates.has(node.text)
        ) {
          const symbol = checker.getSymbolAtLocation(node);
          if (symbol)
            for (const d of declarations(target(symbol))) {
              reference(node, byDeclaration.get(d), plugin);
            }
        }
        ts.forEachChild(node, collect);
      }
      collect(file);
    }
  }
  return [...surface.values()]
    .map((row) => ({
      ...row,
      consumers: [...row.consumers].sort(),
      ambiguousConsumers: [...row.ambiguousConsumers].sort(),
    }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
