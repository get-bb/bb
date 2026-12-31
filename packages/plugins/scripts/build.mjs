import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { rollup } from "rollup";
import { dts } from "rollup-plugin-dts";
import ts from "typescript";
import packageJson from "../package.json" with { type: "json" };

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const external = [
  ...Object.keys(packageJson.peerDependencies),
  "@get-bb/plugin-sdk",
  "@get-bb/plugin/ui",
  "react",
];
const entries = Object.values(packageJson.exports).map(({ source }) =>
  path.join(root, source),
);

/** Lets esbuild drop each top-level value that no published contract needs. */
function droppable(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  return source.statements
    .filter(ts.isVariableStatement)
    .flatMap(({ declarationList }) => [...declarationList.declarations])
    .reverse()
    .reduce((code, { initializer }) => {
      if (initializer === undefined || ts.isFunctionLike(initializer))
        return code;
      const [start, end] = [initializer.getStart(), initializer.end];
      return `${code.slice(0, start)}/* @__PURE__ */ (() => (${code.slice(start, end)}))()${code.slice(end)}`;
    }, text);
}

await rm(path.join(root, "dist"), { recursive: true, force: true });
await build({
  absWorkingDir: root,
  bundle: true,
  entryPoints: entries,
  format: "esm",
  legalComments: "none",
  outdir: "dist",
  platform: "neutral",
  plugins: [
    {
      name: "only-what-is-published",
      setup({ onLoad, onResolve }) {
        onResolve({ filter: /^[^.]/ }, ({ path }) =>
          external.includes(path)
            ? { path, external: true, sideEffects: false }
            : undefined,
        );
        onLoad({ filter: /\.ts$/ }, async ({ path: file }) => ({
          contents: droppable(file, await readFile(file, "utf8")),
          loader: "ts",
        }));
      },
    },
  ],
  target: "es2022",
});
// One compiler run for all contracts. rollup-plugin-dts would start one for each plugin.
const repository = path.join(root, "..", "..");
const emitted = await mkdtemp(path.join(tmpdir(), "bb-plugins-types-"));
const options = {
  declaration: true,
  emitDeclarationOnly: true,
  jsx: ts.JsxEmit.ReactJSX,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  outDir: emitted,
  rootDir: repository,
  skipLibCheck: true,
  strict: true,
  target: ts.ScriptTarget.ES2022,
  types: [],
};
const resolutions = ts.createModuleResolutionCache(root, (file) => file);
/** A plugin of this workspace is source, although it is found in node_modules. */
function resolveModule(specifier, importer) {
  const { resolvedModule, ...rest } = ts.resolveModuleName(
    specifier,
    importer,
    options,
    ts.sys,
    resolutions,
  );
  return {
    ...rest,
    resolvedModule: resolvedModule && {
      ...resolvedModule,
      isExternalLibraryImport: resolvedModule.extension === ts.Extension.Dts,
    },
  };
}
const declarationOf = (file) =>
  path.join(
    emitted,
    path.relative(repository, file).replace(/\.tsx?$/u, ".d.ts"),
  );
try {
  const host = ts.createCompilerHost(options);
  host.resolveModuleNameLiterals = (literals, importer) =>
    literals.map(({ text }) => resolveModule(text, importer));
  const program = ts.createProgram(entries, options, host);
  const sources = new Map(
    program
      .getSourceFiles()
      .filter(({ isDeclarationFile }) => !isDeclarationFile)
      .map(({ fileName }) => [declarationOf(fileName), fileName]),
  );
  const { diagnostics } = program.emit();
  if (diagnostics.length > 0)
    throw new Error(
      ts.formatDiagnostics(diagnostics, {
        getCanonicalFileName: (file) => file,
        getCurrentDirectory: () => root,
        getNewLine: () => "\n",
      }),
    );
  const types = await rollup({
    input: entries.map(declarationOf),
    external,
    plugins: [
      {
        name: "contracts-of-plugins",
        resolveId(specifier, importer) {
          const source = importer && sources.get(path.normalize(importer));
          if (source === undefined) return null;
          const { resolvedModule } = resolveModule(specifier, source);
          const file =
            resolvedModule && declarationOf(resolvedModule.resolvedFileName);
          return sources.has(file) ? file : null;
        },
      },
      dts(),
    ],
    treeshake: { moduleSideEffects: false },
    onwarn(warning) {
      throw new Error(warning.message);
    },
  });
  await types.write({
    dir: path.join(root, "dist"),
    entryFileNames: ({ name }) => `${path.basename(name, ".d")}.d.ts`,
    format: "es",
  });
  await types.close();
} finally {
  await rm(emitted, { recursive: true, force: true });
}
