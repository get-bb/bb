import { realpath } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { parse } from "@babel/parser";
import { traverseFast, type Node } from "@babel/types";
import type { PluginPackageJson } from "@bb/domain";
import { readPluginSourceFile } from "@bb/plugin-build";

type Runtime = "server" | "app" | "host";
const advice = {
  runtime:
    "Review shared or dynamic runtime declarations. Split app, server and host bindings before migrating.",
  grants:
    "Review every injected service as a whole grant. Do not carry legacy authority or enable user calls implicitly.",
  provider:
    "Provide a versioned contract. Preserve existing wire callers on their original entry; a method is not a retry path.",
  registry:
    "Use an explicit domain registry for discovery. Review provider selection and withdrawal.",
  settings:
    "Review required values and restart behavior. Bind live settings where safe; keep V1 setup reporting on V1.",
  state:
    "Choose observable state and exact ID refresh paths versus scoped events. Do not translate tags or channels automatically.",
  lifetime:
    "Bind callbacks, effects and cleanup to activation. Keep emit, hook dispatch and refresh with the owner.",
  local: "Review local-only method signatures separately from wire schemas.",
  opaque:
    "Inspect unsupported syntax, dynamic bindings or non-relative imports manually. No code was executed.",
  missing:
    "Source unavailable or outside the plugin. Review the original source before migrating.",
  compiled:
    "Keep the compiled artifact on its original reader. Run this report on the source package instead.",
  alias:
    "Confirm the contract ID and member shape manually. Keep any old aliases on the compatibility path.",
  host: "Keep host ID first, preserve the worker ABI and test cancellation, disconnect and replacement.",
};
type Review = keyof typeof advice;
type Location = { file: string; line: number };
type Suggestion = Location & {
  kind: "import" | "contract" | "wire";
  from: string;
  to: string;
};
type Report = {
  runtime: Runtime;
  entry: string;
  target: string;
  files: string[];
  suggestions: Suggestion[];
  reviews: (Location & { code: Review; message: string })[];
};

function replacement(
  path: string,
  name: string,
  runtime: Runtime,
): [string, string] | undefined {
  const root = "@get-bb/plugin";
  if (path === "/next") {
    if (["defineService", "local", "state", "remote"].includes(name))
      return [root, name === "remote" ? "method" : name];
    if (
      name === "definePlugin" ||
      (runtime === "host" && name === "defineHostPlugin") ||
      (runtime === "app" && name === "defineAppPlugin")
    )
      return [root + "/" + runtime, "definePlugin"];
  }
  if (runtime === "app") {
    if (path === "/next/react" && name === "useObserve")
      return [root + "/app", name];
    if (path === "/app" && name === "definePluginApp")
      return [root + "/app", "definePlugin"];
  }
}

function propertyName(node: Node) {
  if (node.type === "Identifier") return node.name;
  if (node.type === "StringLiteral") return node.value;
}

function stringField(value: Node | undefined, name: string, fallback: string) {
  if (value?.type !== "ObjectExpression") return;
  let field: string | undefined;
  for (const property of value.properties) {
    if (property.type === "SpreadElement" || property.computed) return;
    if (propertyName(property.key) !== name) continue;
    if (
      field !== undefined ||
      property.type !== "ObjectProperty" ||
      property.value.type !== "StringLiteral"
    )
      return;
    field = property.value.value;
  }
  return field ?? fallback;
}

type Flag = (code: Review, node?: Node) => void;
type Suggest = (
  node: Node,
  kind: Suggestion["kind"],
  from: string,
  to: string,
) => void;

function inspectDeclaration(
  node: Node,
  helpers: ReadonlyMap<string, string>,
  flag: Flag,
  suggest: Suggest,
) {
  if (node.type !== "CallExpression" || node.callee.type !== "Identifier")
    return;
  const helper = helpers.get(node.callee.name);
  if (helper !== "defineService" && helper !== "defineRpcContract") return;
  flag("provider", node);
  const [first, second] = node.arguments;
  const legacy = helper === "defineRpcContract";
  const shape = legacy ? first : second;
  const key = first?.type === "StringLiteral" ? first.value : undefined;
  if (shape?.type !== "ObjectExpression" || (!legacy && !key)) {
    flag("alias", node);
    return;
  }
  if (key && !key.includes(":")) flag("registry", node);
  else if (
    key &&
    key.length <= 128 &&
    /^[a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)*:[a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)*$/u.test(
      key,
    )
  )
    suggest(node, "contract", key, key.replace(":", "/"));
  else flag("alias", node);
  for (const member of shape.properties) {
    if (member.type !== "ObjectProperty" || member.computed) {
      flag("alias", member);
      continue;
    }
    const name = propertyName(member.key);
    if (!name) {
      flag("alias", member);
      continue;
    }
    if (legacy) {
      suggest(member, "wire", name, "review method or state for " + name);
      continue;
    }
    const call = member.value;
    if (call.type !== "CallExpression" || call.callee.type !== "Identifier") {
      flag("alias", member);
      continue;
    }
    const kind = helpers.get(call.callee.name);
    if (kind === "local") continue;
    const options = call.arguments[0];
    if (
      (kind !== "remote" && kind !== "state") ||
      options?.type !== "ObjectExpression" ||
      !/^[a-z][a-zA-Z0-9]*$/u.test(name) ||
      name === "then" ||
      Object.hasOwn(Object.prototype, name) ||
      !key
    ) {
      flag("alias", member);
      continue;
    }
    const wire = stringField(
      options,
      "method",
      key.slice(key.indexOf(":") + 1) + "." + name,
    );
    if (!wire) {
      flag("alias", member);
      continue;
    }
    suggest(
      member,
      "wire",
      wire,
      (kind === "remote" ? "method" : "state") + " " + name,
    );
  }
}

function scan(source: string, file: string, report: Report) {
  const locations = new Set<Review>();
  const at = (node?: Node) => ({ file, line: node?.loc?.start.line ?? 1 });
  const flag: Flag = (code, node) => {
    if (locations.has(code)) return;
    locations.add(code);
    report.reviews.push({ ...at(node), code, message: advice[code] });
  };
  const suggest: Suggest = (node, kind, from, to) =>
    report.suggestions.push({ ...at(node), kind, from, to });

  const imports = new Set<string>();
  const helpers = new Map<string, string>();
  const collect = (specifier: string) => {
    if (specifier.startsWith("./") || specifier.startsWith("../"))
      imports.add(specifier);
    else if (specifier.startsWith("@/") || specifier.startsWith("#"))
      flag("opaque");
  };
  let program;
  try {
    program = parse(source, {
      sourceType: "unambiguous",
      plugins: [
        "typescript",
        ...(/\.[jt]sx$/u.test(file) ? ["jsx" as const] : []),
      ],
    }).program;
  } catch {
    flag("opaque");
    return imports;
  }
  const entryHelpers = new Map<string, { node: Node; path: string }>();
  for (const item of program.body) {
    if (
      item.type === "ExportAllDeclaration" ||
      item.type === "ExportNamedDeclaration"
    ) {
      if (item.source && item.exportKind !== "type") collect(item.source.value);
    }
    if (item.type !== "ImportDeclaration" || item.importKind === "type")
      continue;
    const path = item.source.value;
    if (
      item.specifiers.length &&
      item.specifiers.every(
        (s) => s.type === "ImportSpecifier" && s.importKind === "type",
      )
    )
      continue;
    collect(path);
    const match = /^@(?:get-)?bb\/plugin-sdk(\/.*)?$/u.exec(path);
    if (!match) continue;
    flag("grants", item);
    const subpath = match[1] ?? "";
    for (const spec of item.specifiers) {
      if (spec.type !== "ImportSpecifier") {
        flag("opaque", spec);
        continue;
      }
      if (spec.importKind === "type") continue;
      const name = propertyName(spec.imported);
      if (!name) continue;
      const local = spec.local.name;
      if (subpath === "/next" || (!subpath && name === "defineRpcContract"))
        helpers.set(local, name);
      const target = replacement(subpath, name, report.runtime);
      if (subpath === "/next" && name === "definePlugin")
        entryHelpers.set(local, { node: spec, path });
      else if (target) {
        const [module, member] = target;
        const alias = member === local ? member : member + " as " + local;
        suggest(
          spec,
          "import",
          path + "#" + name,
          "import { " + alias + " } from " + JSON.stringify(module) + ";",
        );
      }
      if (["defineRpcContract", "useRpc", "remote"].includes(name))
        flag("provider", spec);
      if (
        [
          "defineChannel",
          "useRealtime",
          "observable",
          "state",
          "stream",
          "useObserve",
        ].includes(name)
      )
        flag("state", spec);
      if (name === "local") flag("local", spec);
      if (!target) flag("opaque", spec);
    }
  }

  for (const item of program.body) {
    const declaration =
      item.type === "ExportNamedDeclaration" ? item.declaration : item;
    if (declaration?.type === "VariableDeclaration")
      for (const d of declaration.declarations)
        if (d.init) inspectDeclaration(d.init, helpers, flag, suggest);
    if (item.type === "ExportDefaultDeclaration")
      inspectDeclaration(item.declaration, helpers, flag, suggest);
  }

  const entries = new Set<string>();
  traverseFast(program, (node) => {
    if (
      node.type === "CallExpression" &&
      node.callee.type === "Identifier" &&
      entryHelpers.has(node.callee.name)
    ) {
      const local = node.callee.name;
      if (
        stringField(node.arguments[0], "runtime", "server") !== report.runtime
      ) {
        entryHelpers.delete(local);
        flag("runtime", node);
      } else entries.add(local);
    }
    if (
      node.type === "MemberExpression" ||
      node.type === "OptionalMemberExpression"
    ) {
      const name = propertyName(node.property);
      if (!name || (node.computed && node.property.type !== "StringLiteral"))
        return;
      if (["discover", "experimental_discoverRpc"].includes(name))
        flag("registry", node);
      if (["settings", "needsConfiguration"].includes(name))
        flag("settings", node);
      if (
        [
          "invalidate",
          "experimental_invalidate",
          "realtime",
          "publish",
          "refresh",
        ].includes(name)
      )
        flag("state", node);
      if (["rpc", "provide", "callRpc", "remote"].includes(name))
        flag("provider", node);
      if (["on", "effect", "onDispose"].includes(name)) flag("lifetime", node);
      if (["inject", "legacy"].includes(name)) flag("grants", node);
    }
    if (
      node.type === "CallExpression" &&
      (node.callee.type === "Import" ||
        (node.callee.type === "Identifier" && node.callee.name === "require"))
    ) {
      flag("opaque", node);
      const first = node.arguments[0];
      if (first?.type === "StringLiteral") collect(first.value);
    }
  });
  for (const [name, { node, path }] of entryHelpers) {
    if (!entries.has(name)) {
      flag("runtime", node);
      continue;
    }
    const binding = name === "definePlugin" ? name : "definePlugin as " + name;
    suggest(
      node,
      "import",
      path + "#definePlugin",
      "import { " + binding + " } from " + JSON.stringify(report.target) + ";",
    );
  }
  return imports;
}

export async function planServiceMigration(
  rootDir: string,
  manifest: PluginPackageJson,
) {
  const root = await realpath(rootDir);
  const entries: Report[] = [];
  for (const runtime of ["server", "app", "host"] as const) {
    const entry = manifest.bb[runtime];
    if (!entry) continue;
    const report: Report = {
      runtime,
      entry,
      target: "@get-bb/plugin/" + runtime,
      files: [],
      suggestions: [],
      reviews: [],
    };
    entries.push(report);
    const review = (file: string, code: Review) =>
      report.reviews.push({ file, line: 1, code, message: advice[code] });
    if (runtime === "host") review(entry, "host");
    const pending = new Set([resolve(root, entry)]);
    const visited = new Set<string>();
    for (const path of pending) {
      const source = await readPluginSourceFile(root, path);
      if (!source) {
        review(relative(root, path).split(sep).join("/"), "missing");
        continue;
      }
      if (visited.has(source.path)) continue;
      visited.add(source.path);
      const file = relative(root, source.path).split(sep).join("/");
      if (/^(?:dist|node_modules)\//u.test(file)) {
        review(file, "compiled");
        continue;
      }
      report.files.push(file);
      for (const specifier of scan(source.source, file, report))
        pending.add(resolve(dirname(source.path), specifier));
    }
  }
  return { dryRun: true, changed: false, entries };
}

export function printServicePlan(
  plan: Awaited<ReturnType<typeof planServiceMigration>>,
) {
  console.log(
    "Services preview: dry run only. No files changed. Suggestions require review.",
  );
  for (const entry of plan.entries) {
    console.log(entry.runtime + ": " + entry.entry + " → " + entry.target);
    for (const item of entry.suggestions)
      console.log(
        "  " +
          item.file +
          ":" +
          item.line +
          " " +
          item.kind +
          ": " +
          item.from +
          " → " +
          item.to,
      );
    const seen = new Set<Review>();
    for (const item of entry.reviews) {
      if (seen.has(item.code)) continue;
      seen.add(item.code);
      console.log(
        "  " +
          item.file +
          ":" +
          item.line +
          " review " +
          item.code +
          ": " +
          item.message,
      );
    }
  }
}
