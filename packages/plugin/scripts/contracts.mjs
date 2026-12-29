import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";
import ts from "typescript";

const plainFields = "the fields have no experimental_ in their names";
const oneSnapshot =
  "every value that can be followed has the shape of Snapshot";

const root = fileURLToPath(new URL("..", import.meta.url));
const sdkRoot = join(root, "..", "plugin-sdk");
const pluginsRoot = join(root, "..", "plugins");
const entries = ["index", "server", "app", "host"];
const slashes = (path) => path.replaceAll("\\", "/");

const api = {
  name: "@get-bb/plugin",
  archives: join(root, "contracts"),
  workspace: sdkRoot,
  current: currentDeclarations,
  entries: () => entries,
  services: ["index"],
  compared: entries.filter((name) => name !== "experimental"),
  types: (scope) => `${scope}/plugin/dist/contract`,
  // What changed on purpose after a preview. A released 1.0 gets no exceptions.
  accepted: {
    "app.Shell":
      "a tab's action gets its own input, and bb's services from ctx",
    "@get-bb/plugin/server: matchFileName": "it is in @get-bb/plugin",
    "@get-bb/plugin/server: sliceUtf16Head": "it is in @get-bb/plugin",
    "@get-bb/plugin/server: threadDisplayTitle": "it is in @get-bb/plugin",
    "@get-bb/plugin/host: sliceUtf16Head": "it is in @get-bb/plugin",
    "@get-bb/plugin/host: sliceUtf16Tail": "it is in @get-bb/plugin",
    "app.Shell.newThreadPanelAction": "shell.tab does the same",
    "app.ThreadsView": "threadsView.contextItem took the place of three slots",
    "app.ThreadsView.contextSegment": "threadsView.contextItem does the same",
    "app.ThreadsView.contextCardRow": "threadsView.contextItem does the same",
    "app.ThreadsView.contextCardSection":
      "threadsView.contextItem does the same",
    "server.Providers.states": plainFields,
    "server.Providers.state": plainFields,
    "server.Threads.timeline.list": plainFields,
    "server.Threads.timeline.turnSummary": plainFields,
    "app.Providers.state": plainFields,
    "app.Providers.state().getSnapshot": plainFields,
    "app.Providers.states": plainFields,
    "app.Threads": plainFields,
    "app.ThreadsView.messageAction.add": plainFields,
    "app.ThreadsView.rowMetadata.add": plainFields,
    "@get-bb/plugin/index: StreamSnapshot": "it is called Snapshot",
    "app.Environments": oneSnapshot,
    "app.Environments.observe().getSnapshot": oneSnapshot,
    "app.Hosts": oneSnapshot,
    "app.Hosts.observe().getSnapshot": oneSnapshot,
    "app.Preferences": oneSnapshot,
    "app.Preferences.observe().getSnapshot": oneSnapshot,
    "app.Projects": oneSnapshot,
    "app.Projects.observe().getSnapshot": oneSnapshot,
    "app.Providers.models": oneSnapshot,
    "app.Providers.models().getSnapshot": oneSnapshot,
    "app.Providers.usage": oneSnapshot,
    "app.Providers.usage().getSnapshot": oneSnapshot,
    "app.Providers.observe().getSnapshot": oneSnapshot,
    "app.System": oneSnapshot,
    "app.System.observe().getSnapshot": oneSnapshot,
    "app.Terminals": oneSnapshot,
    "app.Terminals.observe().getSnapshot": oneSnapshot,
    "app.Threads.observe().getSnapshot": oneSnapshot,
    "app.Workspace.thread": oneSnapshot,
    "app.Workspace.thread().tabs.observe().getSnapshot": oneSnapshot,
  },
};
/** The services of bb's own plugins. */
export const plugins = {
  name: "@get-bb/plugins",
  archives: join(pluginsRoot, "contracts"),
  workspace: pluginsRoot,
  current: currentPluginDeclarations,
  entries: (files) =>
    Object.keys(JSON.parse(files["plugins/package.json"]).exports).map((key) =>
      key.slice("./".length),
    ),
  types: () =>
    slashes(join(pluginsRoot, "node_modules/@get-bb/plugin/dist/contract")),
  accepted: {},
};

export const unexpected = (version, problems, kit = api) =>
  version.includes("-")
    ? problems.filter(
        (problem) =>
          !Object.keys(kit.accepted).some((path) =>
            problem.startsWith(`${path} `),
          ),
      )
    : problems;

export async function currentDeclarations() {
  const files = {};
  const pending = entries.map((name) => ({
    from: root,
    to: "plugin",
    path: `dist/${name}.d.ts`,
  }));
  const sdk = JSON.parse(await readFile(join(sdkRoot, "package.json"), "utf8"));
  for (const { from, to, path } of pending) {
    const name = posix.join(to, path);
    if (files[name] !== undefined) continue;
    const text = withoutComments(await readFile(join(from, path), "utf8"));
    files[name] = text;
    for (const { fileName: specifier } of ts.preProcessFile(text)
      .importedFiles) {
      if (specifier.startsWith("."))
        pending.push({
          from,
          to,
          path: posix
            .join(posix.dirname(path), specifier)
            .replace(/\.js$/u, ".d.ts"),
        });
      else if (specifier.startsWith("@get-bb/plugin-sdk"))
        pending.push({
          from: sdkRoot,
          to: "plugin-sdk",
          path: sdk.exports[`.${specifier.slice("@get-bb/plugin-sdk".length)}`]
            .types,
        });
    }
  }
  for (const [name, from] of [
    ["plugin", root],
    ["plugin-sdk", sdkRoot],
  ]) {
    const manifest = JSON.parse(
      await readFile(join(from, "package.json"), "utf8"),
    );
    files[`${name}/package.json`] = JSON.stringify({
      name: manifest.name,
      version: manifest.version,
      type: "module",
      exports: Object.fromEntries(
        Object.entries(manifest.exports).flatMap(([key, value]) =>
          value.types === undefined ? [] : [[key, { types: value.types }]],
        ),
      ),
    });
  }
  return files;
}

export async function currentPluginDeclarations() {
  const files = {};
  const dist = join(pluginsRoot, "dist");
  for (const name of (await readdir(dist)).sort())
    if (name.endsWith(".d.ts"))
      files[`plugins/dist/${name}`] = withoutComments(
        await readFile(join(dist, name), "utf8"),
      );
  const manifest = JSON.parse(
    await readFile(join(pluginsRoot, "package.json"), "utf8"),
  );
  files["plugins/package.json"] = JSON.stringify({
    name: manifest.name,
    version: manifest.version,
    type: "module",
    exports: Object.fromEntries(
      Object.entries(manifest.exports).map(([key, { types }]) => [
        key,
        { types },
      ]),
    ),
  });
  return files;
}

function withoutComments(text) {
  return ts
    .createPrinter({ removeComments: true })
    .printFile(
      ts.createSourceFile("contract.d.ts", text, ts.ScriptTarget.ES2023),
    );
}

export async function releasedVersions(major, kit = api) {
  return (await readdir(kit.archives))
    .filter((name) => name.endsWith(".json.br"))
    .map((name) => name.slice(0, -".json.br".length))
    .filter((name) => name.split(".")[0] === major);
}

export async function readArchive(version, kit = api) {
  return JSON.parse(
    brotliDecompressSync(
      await readFile(join(kit.archives, `${version}.json.br`)),
    ).toString(),
  );
}

function distinct(text, side) {
  const manifest = JSON.parse(text);
  return JSON.stringify({ ...manifest, name: `${manifest.name}-${side}` });
}

export async function compareDeclarations(before, after, kit = api) {
  const dir = await mkdtemp(
    join(kit.workspace, "node_modules", ".bb-plugin-contracts-"),
  );
  const names = { before: kit.entries(before), after: kit.entries(after) };
  try {
    for (const [side, files] of Object.entries({ before, after })) {
      const scope = join(dir, side, "node_modules", "@get-bb");
      for (const [name, text] of Object.entries(files)) {
        await mkdir(dirname(join(scope, name)), { recursive: true });
        await writeFile(
          join(scope, name),
          name.endsWith("package.json") ? distinct(text, side) : text,
        );
      }
    }
    const base = slashes(dir);
    const scope = (side) => `${base}/${side}/node_modules/@get-bb`;
    const file = (side, entry) =>
      `${scope(side)}/${kit.name.slice("@get-bb/".length)}/dist/${entry}.d.ts`;
    const probe = (side) => `${base}/${side}/probe.ts`;
    for (const side of ["before", "after"])
      await writeFile(
        probe(side),
        `${(kit.services ?? names[side]).map((entry, index) => `import type * as contracts${index} from "${file(side, entry)}";`).join("\n")}
import type { Client, Event, EventTable, Hook, NativeEvent, NativeHook, Service } from "${kit.types(scope(side))}.d.ts";
type Contracts = ${(kit.services ?? names[side]).map((_, index) => `typeof contracts${index}`).join(" & ")};
type Named = { [K in keyof Contracts as Contracts[K] extends Service ? K : never]: Contracts[K] };
export type Server = { [K in keyof Named]: Named[K] extends Service<string, infer _M, "server"> ? Client<Named[K]> : {} };
export type App = { [K in keyof Named]: Client<Named[K], "app"> };
type In<S> = S extends { readonly "~standard": { readonly types?: infer T } } ? NonNullable<T> extends { readonly input: infer I } ? I : never : never;
type Out<S> = S extends { readonly "~standard": { readonly types?: infer T } } ? NonNullable<T> extends { readonly output: infer O } ? O : never : never;
type Handler<E> = E extends { member: infer M } ? M extends NativeEvent<infer F> | NativeHook<infer F> ? F : M extends Event<infer P> ? (payload: Out<P>) => void : M extends Hook<infer I, infer O> ? (input: Out<I>) => In<O> : never : never;
export type Events = { [K in keyof Named]: Named[K] extends Service
  ? { [E in keyof EventTable<readonly [Named[K]]>]: Handler<EventTable<readonly [Named[K]]>[E]> } : {} };
`,
      );
    const options = {
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      preserveSymlinks: true,
      target: ts.ScriptTarget.ES2023,
      lib: ["lib.es2023.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      types: ["node"],
      jsx: ts.JsxEmit.ReactJSX,
    };
    const program = ts.createProgram(
      ["before", "after"].flatMap((side) => [
        probe(side),
        ...names[side].map((entry) => file(side, entry)),
      ]),
      options,
    );
    const unresolved = program
      .getSourceFiles()
      .filter(({ fileName }) => fileName.startsWith(base))
      .flatMap(({ fileName, text }) =>
        ts
          .preProcessFile(text)
          .importedFiles.filter(
            ({ fileName: specifier }) =>
              !specifier.startsWith("node:") &&
              !ts.resolveModuleName(specifier, fileName, options, ts.sys)
                .resolvedModule,
          )
          .map(
            ({ fileName: specifier }) =>
              `${fileName.slice(base.length + 1)} imports ${specifier}, which was not found`,
          ),
      );
    if (unresolved.length > 0) throw new Error(unresolved.join("\n"));
    const broken = ["before", "after"].flatMap((side) =>
      program.getSemanticDiagnostics(program.getSourceFile(probe(side))),
    );
    if (broken.length > 0)
      throw new Error(
        broken
          .map(({ messageText }) =>
            ts.flattenDiagnosticMessageText(messageText, "\n"),
          )
          .join("\n"),
      );
    const comparison = new Comparison(program, file, probe);
    for (const entry of kit.compared ?? names.before)
      if (names.after.includes(entry)) comparison.exports(kit.name, entry);
      else comparison.problems.push(`${kit.name}/${entry} was removed`);
    return comparison.run();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

class Comparison {
  problems = [];
  seen = new Set();

  constructor(program, file, probe) {
    this.program = program;
    this.checker = program.getTypeChecker();
    this.file = file;
    this.probe = probe;
  }

  exports(name, entry) {
    const after = new Set(
      this.exportsOf(this.file("after", entry)).map((symbol) => symbol.name),
    );
    for (const symbol of this.exportsOf(this.file("before", entry)))
      if (!after.has(symbol.name))
        this.problems.push(`${name}/${entry}: ${symbol.name} was removed`);
  }

  run() {
    for (const view of ["Server", "App"])
      this.members(view.toLowerCase(), ...this.views(view));
    this.events(...this.views("Events"));
    return this.problems;
  }

  views(name) {
    return ["before", "after"].map((side) =>
      this.checker.getDeclaredTypeOfSymbol(
        this.exportsOf(this.probe(side)).find((view) => view.name === name),
      ),
    );
  }

  events(before, after) {
    for (const service of this.checker.getPropertiesOfType(before)) {
      const next = this.checker.getPropertyOfType(after, service.name);
      if (next === undefined) continue;
      const events = this.typeOf(next);
      for (const old of this.checker.getPropertiesOfType(
        this.typeOf(service),
      )) {
        const event = this.checker.getPropertyOfType(events, old.name);
        if (event === undefined) {
          this.problems.push(`${old.name} was removed`);
          continue;
        }
        const was = this.typeOf(old);
        if (!this.checker.isTypeAssignableTo(was, this.typeOf(event)))
          this.problems.push(
            `ctx.on("${old.name}") no longer calls ${this.print(was)}`,
          );
      }
    }
  }

  exportsOf(path) {
    const source = this.program.getSourceFile(path);
    return this.checker.getExportsOfModule(
      this.checker.getSymbolAtLocation(source),
    );
  }

  members(path, before, after) {
    if (before === after) return;
    const key = `${before.id}:${after.id}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    for (const old of this.checker.getPropertiesOfType(before)) {
      const next = this.checker.getPropertyOfType(after, old.name);
      const where = `${path}.${old.name}`;
      if (old.name.startsWith("__@")) {
        this.data(path, after, before);
        continue;
      }
      if (next === undefined) {
        this.problems.push(`${where} was removed`);
        continue;
      }
      this.value(where, this.typeOf(old), this.typeOf(next));
    }
  }

  typeOf(symbol) {
    return this.checker.getNonNullableType(
      this.checker.getTypeOfSymbol(symbol),
    );
  }

  value(where, before, after) {
    const calls = before.getCallSignatures();
    if (calls.length === 0) {
      if (this.hasCalls(before)) this.members(where, before, after);
      else this.data(where, after, before);
      return;
    }
    if (calls.some((call) => call.typeParameters?.length)) {
      this.data(where, after, before);
      return;
    }
    const next = after.getCallSignatures();
    for (const call of calls) {
      const attempts = next.map((candidate) =>
        this.call(where, call, candidate),
      );
      if (!attempts.some((problems) => problems.length === 0))
        this.problems.push(
          ...(attempts[0] ?? [`${where} is not a function any more`]),
        );
    }
  }

  call(where, before, after) {
    const problems = [];
    const parameters = [before, after].map((call) =>
      call.parameters.map((symbol) => this.checker.getTypeOfSymbol(symbol)),
    );
    if (after.minArgumentCount > before.minArgumentCount)
      problems.push(`${where} needs more arguments`);
    parameters[0].forEach((type, index) => {
      const next = parameters[1][index];
      if (next === undefined)
        problems.push(`${where} no longer takes argument ${index + 1}`);
      else if (!this.checker.isTypeAssignableTo(type, next))
        problems.push(
          `${where} no longer accepts argument ${index + 1}: ${this.print(type)}`,
        );
    });
    if (problems.length > 0) return problems;
    const [old, now] = [before, after].map((call) =>
      this.checker.getReturnTypeOfSignature(call),
    );
    if (this.hasCalls(old) && !this.isAwaitable(old))
      this.members(`${where}()`, old, now);
    else if (!this.checker.isTypeAssignableTo(now, old))
      problems.push(`${where} no longer returns ${this.print(old)}`);
    return problems;
  }

  data(where, from, to) {
    if (!this.checker.isTypeAssignableTo(from, to))
      this.problems.push(`${where} is no longer ${this.print(to)}`);
  }

  isAwaitable(type) {
    return this.checker.getPropertyOfType(type, "then") !== undefined;
  }

  hasCalls(type) {
    return (
      (type.flags & ts.TypeFlags.Object) !== 0 &&
      !this.checker.isArrayType(type) &&
      this.checker
        .getPropertiesOfType(type)
        .some((symbol) => this.typeOf(symbol).getCallSignatures().length > 0)
    );
  }

  print(type) {
    return this.checker.typeToString(type).slice(0, 160);
  }
}

async function main(args) {
  const kit = args.includes("--plugins") ? plugins : api;
  const files = await kit.current();
  const { version } = JSON.parse(
    files[`${kit.name.slice("@get-bb/".length)}/package.json`],
  );
  if (args.includes("--archive")) {
    await mkdir(kit.archives, { recursive: true });
    await writeFile(
      join(kit.archives, `${version}.json.br`),
      brotliCompressSync(JSON.stringify(files), {
        params: {
          [constants.BROTLI_PARAM_LGWIN]: constants.BROTLI_MAX_WINDOW_BITS,
        },
      }),
    );
    console.log(`Archived the contracts of ${kit.name} ${version}.`);
    return;
  }
  const released = await releasedVersions(version.split(".")[0], kit);
  if (released.length === 0)
    throw new Error(`No archived contracts for ${version}`);
  let failed = false;
  for (const name of released) {
    const problems = unexpected(
      name,
      await compareDeclarations(await readArchive(name, kit), files, kit),
      kit,
    );
    if (problems.length === 0) {
      console.log(`${kit.name} ${name}: compatible`);
      continue;
    }
    failed = true;
    console.error(
      `A plugin written for ${kit.name} ${name} would break:\n${problems.map((problem) => `  ${problem}`).join("\n")}`,
    );
  }
  if (failed) {
    console.error(
      "Keep the old call working next to the new one, or release a new major version.",
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  await main(process.argv.slice(2));
