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

const root = fileURLToPath(new URL("..", import.meta.url));
const sdkRoot = join(root, "..", "plugin-sdk");
const archives = join(root, "contracts");
const entries = ["index", "server", "app", "host", "experimental"];

// What changed on purpose after a preview. A released 1.0 gets no exceptions.
const accepted = {
  "1.0.0-rc.1": {
    "app.Shell":
      "a tab's action gets its own input, and bb's services from ctx",
  },
};
export const unexpected = (version, problems) =>
  problems.filter(
    (problem) =>
      !Object.keys(accepted[version] ?? {}).some((path) =>
        problem.startsWith(`${path} `),
      ),
  );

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

function withoutComments(text) {
  return ts
    .createPrinter({ removeComments: true })
    .printFile(
      ts.createSourceFile("contract.d.ts", text, ts.ScriptTarget.ES2023),
    );
}

export async function releasedVersions(major) {
  return (await readdir(archives))
    .filter((name) => name.endsWith(".json.br"))
    .map((name) => name.slice(0, -".json.br".length))
    .filter((name) => name.split(".")[0] === major);
}

export async function readArchive(version) {
  return JSON.parse(
    brotliDecompressSync(
      await readFile(join(archives, `${version}.json.br`)),
    ).toString(),
  );
}

function distinct(text, side) {
  const manifest = JSON.parse(text);
  return JSON.stringify({ ...manifest, name: `${manifest.name}-${side}` });
}

export async function compareDeclarations(before, after) {
  const dir = await mkdtemp(
    join(sdkRoot, "node_modules", ".bb-plugin-contracts-"),
  );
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
    const base = dir.replaceAll("\\", "/");
    const file = (side, entry) =>
      `${base}/${side}/node_modules/@get-bb/plugin/dist/${entry}.d.ts`;
    const probe = (side) => `${base}/${side}/probe.ts`;
    for (const side of ["before", "after"])
      await writeFile(
        probe(side),
        `import type * as contracts from "${file(side, "index")}";
import type { Client, EventTable, NativeEvent, NativeHook, Service } from "${file(side, "contract")}";
type Contracts = typeof contracts;
type Named = { [K in keyof Contracts as Contracts[K] extends Service ? K : never]: Contracts[K] };
export type Server = { [K in keyof Named]: Named[K] extends Service<string, infer _M, "server"> ? Client<Named[K]> : {} };
export type App = { [K in keyof Named]: Client<Named[K], "app"> };
type Handler<E> = E extends { member: infer M } ? M extends NativeEvent<infer F> | NativeHook<infer F> ? F : never : never;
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
        ...entries.map((entry) => file(side, entry)),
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
    return new Comparison(program, file, probe).run();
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

  run() {
    for (const entry of entries.filter((name) => name !== "experimental")) {
      const after = new Set(
        this.exportsOf(this.file("after", entry)).map(({ name }) => name),
      );
      for (const { name } of this.exportsOf(this.file("before", entry)))
        if (!after.has(name))
          this.problems.push(`@get-bb/plugin/${entry}: ${name} was removed`);
    }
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
  const files = await currentDeclarations();
  const { version } = JSON.parse(files["plugin/package.json"]);
  if (args.includes("--archive")) {
    await mkdir(archives, { recursive: true });
    await writeFile(
      join(archives, `${version}.json.br`),
      brotliCompressSync(JSON.stringify(files), {
        params: {
          [constants.BROTLI_PARAM_LGWIN]: constants.BROTLI_MAX_WINDOW_BITS,
        },
      }),
    );
    console.log(`Archived the contracts of @get-bb/plugin ${version}.`);
    return;
  }
  const released = await releasedVersions(version.split(".")[0]);
  if (released.length === 0)
    throw new Error(`No archived contracts for ${version}`);
  let failed = false;
  for (const name of released) {
    const problems = unexpected(
      name,
      await compareDeclarations(await readArchive(name), files),
    );
    if (problems.length === 0) {
      console.log(`@get-bb/plugin ${name}: compatible`);
      continue;
    }
    failed = true;
    console.error(
      `A plugin written for @get-bb/plugin ${name} would break:\n${problems.map((problem) => `  ${problem}`).join("\n")}`,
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
