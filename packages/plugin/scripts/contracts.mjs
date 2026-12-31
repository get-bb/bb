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
const serviceMembers = "a service can also have components and hooks";
/** What `@get-bb/plugin/ui` had before bb's services had components and hooks. */
const nowInServices = `BranchPicker CollapsibleStackCard ComposerRoot DetailRow Diff FailedVoiceRecordings FileLink FilePreview FollowUpComposer Icon ImageLightbox InfoList InfoListRow InfoSection Markdown NewThreadComposer PanelTabIcon PermissionModePicker PluginIcon PromptMentionIcon ProviderIcon ProviderModelPicker ShortcutHint SidebarNavigationIcon SourceCode ThreadActionsContextMenu ThreadActionsMenu ThreadChat ThreadContextCardRow ThreadInfo ThreadInfoEnvironmentRows ThreadRowMetadata ThreadStatusGlyph ThreadTitle ThreadTitleText UrlLink VoiceInputButton VoiceInputTextarea VoiceRecordingBar WideBlock copyToClipboard getApplicationLinkApprovals hasServers revokeApplicationLinkApproval saveFile showErrorToast useActiveComposer useAppPanel useArchiveEnvironmentThreads useBbContext useBranches useCanOpenFileExternally useCheckoutState useCodeTheme useCommandShortcut useComposer useComposerCommandSearch useComposerContributions useComposerMentionSearch useComposerRenderer useComposers useConversationOutline useEnvironment useEnvironmentProviders useExperiment useFixedTabTarget usePanelTabs usePluginId useProviderIconLabel useQuestionFormHost useRealtimeConnectionState useServers useSettings useSidebarNavigation useSidebarNavigationSplit useSidebarSplitLayout useSidebarThreadDraft useSidebarThreadDraftIds useSidebarThreadRowStatus useSidebarThreadRowStatuses useSidebarThreadShortcut useSidebarThreadSplit useSidebarThreads useTabVisible useThreadActionRegistrations useThreadActions useThreadExtensionState useThreadStorageFiles useThreadTitleDisplayText useTimelineViewport`;
const accessProblems =
  "problem can also say that sharing is off or that the person was removed";
const oneSnapshot =
  "every value that can be followed has the shape of Snapshot";

const root = fileURLToPath(new URL("..", import.meta.url));
const sdkRoot = join(root, "..", "plugin-sdk");
const pluginsRoot = join(root, "..", "plugins");
const slashes = (path) => path.replaceAll("\\", "/");
// What a plugin runs with. Test helpers and the parts for bb's own plugins are not a promise.
const promised = (key) =>
  !/^\.\/(?:bb-only|internal|testing)(?:\/|$)/u.test(key);

const api = {
  name: "@get-bb/plugin",
  archives: join(root, "contracts"),
  workspace: sdkRoot,
  current: currentDeclarations,
  services: ["."],
  usage: join(root, "src/__tests__/contract-usage.tsx"),
  types: (scope) => `${scope}/plugin/dist/contract`,
  // What changed on purpose after a preview. A released 1.0 gets no exceptions.
  accepted: {
    ...Object.fromEntries(
      nowInServices
        .split(" ")
        .map((name) => [
          `@get-bb/plugin/ui: ${name}`,
          "one of bb's services has it, such as Ui",
        ]),
    ),
    "app.Shell":
      "a tab's action gets its own input, and bb's services from ctx",
    "@get-bb/plugin/server: matchFileName": "it is in @get-bb/plugin",
    "@get-bb/plugin/server: sliceUtf16Head": "it is in @get-bb/plugin",
    "@get-bb/plugin/server: threadDisplayTitle": "it is in @get-bb/plugin",
    "@get-bb/plugin/host: sliceUtf16Head": "it is in @get-bb/plugin",
    "@get-bb/plugin/host: sliceUtf16Tail": "it is in @get-bb/plugin",
    "@get-bb/plugin/ui: ImportedMessageProps":
      "agentPresentation.message receives AgentMessageProps for both roles",
    "app.Shell.agentPresentation.add":
      "message now receives Original and messageSeq instead of a separate importedContent renderer",
    "app.Shell.newThreadPanelAction": "shell.tab does the same",
    "app.ThreadsView": "threadsView.contextItem took the place of three slots",
    "app.ThreadsView.contextSegment": "threadsView.contextItem does the same",
    "app.ThreadsView.contextCardRow": "threadsView.contextItem does the same",
    "app.ThreadsView.contextCardSection":
      "threadsView.contextItem does the same",
    "@get-bb/plugin/experimental": "it is called @get-bb/plugin/bb-only",
    "@get-bb/plugin/app: AppPlugin": "it does not show the old app definition",
    "@get-bb/plugin/server: MentionSearchContext": plainFields,
    "@get-bb/plugin/server: DispatchContext": plainFields,
    "server.Access.session": accessProblems,
    "app.Access.session": accessProblems,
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
    "server.Plugins.listServices": serviceMembers,
    "server.Plugins.chooseService": serviceMembers,
    "app.Plugins.listServices": serviceMembers,
    "app.Plugins.chooseService": serviceMembers,
    "@get-bb/plugin: StreamSnapshot": "it is called Snapshot",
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
  const { exports } = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  );
  const pending = Object.entries(exports)
    .filter(([key]) => promised(key))
    .map(([, { types }]) => ({
      from: root,
      to: "plugin",
      path: posix.normalize(types),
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

const folder = (kit) => kit.name.slice("@get-bb/".length);
/** Each import that the archive has the types of. An archive from before 1.0.0-rc.4 has only some. */
function entriesOf(files, kit) {
  const { exports } = JSON.parse(files[`${folder(kit)}/package.json`]);
  return new Map(
    Object.entries(exports).flatMap(([key, { types }]) => {
      const path = posix.join(folder(kit), types);
      return promised(key) && files[path] !== undefined ? [[key, path]] : [];
    }),
  );
}
/** Two copies of a unique symbol are different types. With a name for each, the copies compare. */
function comparable(text) {
  const brands = [...text.matchAll(/const ([\w$]+): unique symbol/gu)];
  return brands.reduce(
    (result, [, name]) =>
      result.replaceAll(
        `[${name}]`,
        JSON.stringify(`~${name.replace(/\$\d+$/u, "")}`),
      ),
    text,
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
  const names = {
    before: entriesOf(before, kit),
    after: entriesOf(after, kit),
  };
  try {
    for (const [side, files] of Object.entries({ before, after })) {
      const scope = join(dir, side, "node_modules", "@get-bb");
      for (const [name, text] of Object.entries(files)) {
        await mkdir(dirname(join(scope, name)), { recursive: true });
        await writeFile(
          join(scope, name),
          name.endsWith("package.json")
            ? distinct(text, side)
            : comparable(text),
        );
      }
    }
    const base = slashes(dir);
    const scope = (side) => `${base}/${side}/node_modules/@get-bb`;
    const file = (side, entry) => `${scope(side)}/${names[side].get(entry)}`;
    const services = (side) => kit.services ?? [...names[side].keys()];
    const probe = (side) => `${base}/${side}/probe.ts`;
    const usage = (side) => `${base}/${side}/usage.tsx`;
    const used = kit.usage && (await readFile(kit.usage, "utf8"));
    if (used)
      for (const side of ["before", "after"])
        await writeFile(usage(side), used);
    for (const side of ["before", "after"])
      await writeFile(
        probe(side),
        `${services(side)
          .map(
            (entry, index) =>
              `import type * as contracts${index} from "${file(side, entry)}";`,
          )
          .join("\n")}
import type { Client, Event, EventTable, Hook, NativeEvent, NativeHook, Service } from "${kit.types(scope(side))}.d.ts";
type Contracts = ${services(side)
          .map((_, index) => `typeof contracts${index}`)
          .join(" & ")};
type Named = { [K in keyof Contracts as Contracts[K] extends Service ? K : never]: Contracts[K] };
export type Server = { [K in keyof Named]: Named[K] extends Service<string, infer _M, "server"> ? Client<Named[K]> : {} };
export type App = { [K in keyof Named]: Client<Named[K], "app"> };
export type Parts = { [K in keyof Named]: { [P in keyof Named[K] as Named[K][P] extends (...args: never[]) => unknown ? P : never]: Named[K][P] } };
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
        ...(used ? [usage(side)] : []),
        ...[...names[side].keys()].map((entry) => file(side, entry)),
      ]),
      options,
    );
    const unresolved = program
      .getSourceFiles()
      .filter(
        ({ fileName }) =>
          fileName.startsWith(base) &&
          fileName !== usage("before") &&
          fileName !== usage("after"),
      )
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
    const comparison = new Comparison(program, file, probe, used ?? "");
    if (used) comparison.usage(usage);
    for (const entry of names.before.keys()) {
      const label = kit.name + entry.slice(".".length);
      if (names.after.has(entry)) comparison.exports(label, entry);
      else comparison.problems.push(`${label} was removed`);
    }
    return comparison.run();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

class Comparison {
  problems = [];
  seen = new Set();

  constructor(program, file, probe, used) {
    this.program = program;
    this.checker = program.getTypeChecker();
    this.file = file;
    this.probe = probe;
    this.used = used;
  }

  /** What compiled against the old version has to compile against the new one. */
  usage(path) {
    const [before, after] = ["before", "after"].map((side) => {
      const source = this.program.getSourceFile(path(side));
      return new Map(
        this.program
          .getSemanticDiagnostics(source)
          .map(({ start, messageText }) => [
            source.getLineAndCharacterOfPosition(start).line,
            ts.flattenDiagnosticMessageText(messageText, " "),
          ]),
      );
    });
    const lines = this.used.split("\n");
    for (const [line, message] of after)
      if (!before.has(line))
        this.problems.push(
          `"${lines[line].trim()}" no longer compiles: ${message.slice(0, 200)}`,
        );
  }

  exports(name, entry) {
    const after = new Map(
      this.exportsOf(this.file("after", entry)).map((symbol) => [
        symbol.name,
        this.target(symbol),
      ]),
    );
    for (const symbol of this.exportsOf(this.file("before", entry))) {
      const where = `${name}: ${symbol.name}`;
      const old = this.target(symbol);
      const next = after.get(symbol.name);
      if (next === undefined) this.problems.push(`${where} was removed`);
      else if (old.flags & ts.SymbolFlags.Value)
        this.exported(where, old, next);
      else this.named(where, old, next);
    }
  }

  target(symbol) {
    return symbol.flags & ts.SymbolFlags.Alias
      ? this.checker.getAliasedSymbol(symbol)
      : symbol;
  }

  exported(where, old, next) {
    const [before, after] = [old, next].map((symbol) => this.typeOf(symbol));
    // The views below compare a service by what a plugin gets from it.
    if (this.checker.getPropertyOfType(before, "members")) return;
    if (this.checker.getPropertyOfType(before, "~standard"))
      this.schema(where, before, after);
    else if (this.isGeneric(before) && this.isUsed(where)) return;
    else this.value(where, before, after);
  }

  isGeneric(type) {
    return type.getCallSignatures().some((call) => call.typeParameters?.length);
  }

  isUsed(where) {
    const [entry, name] = where.split(": ");
    const module = new RegExp(`import \\* as (\\w+) from "${entry}"`, "u");
    const namespace = module.exec(this.used)?.[1];
    return (
      namespace !== undefined &&
      new RegExp(`\\b${namespace}\\.${name}\\b`, "u").test(this.used)
    );
  }

  /** What a schema takes and gives. Its own methods come from another package. */
  schema(where, before, after) {
    const [old, next] = [before, after].map((type) =>
      ["_input", "_output"].map((name) => {
        const symbol = this.checker.getPropertyOfType(type, name);
        return symbol && this.checker.getTypeOfSymbol(symbol);
      }),
    );
    if (next.includes(undefined)) {
      this.problems.push(`${where} is not a schema any more`);
      return;
    }
    this.data(`${where} input`, old[0], next[0]);
    this.data(`${where} output`, next[1], old[1]);
  }

  /** A type that has a new field fits one way. A type that lost or renamed one fits neither way. */
  named(where, old, next) {
    const generic = (symbol) =>
      symbol.declarations?.some((node) => node.typeParameters?.length);
    if (generic(old) || generic(next)) return;
    const [before, after] = [old, next].map((symbol) =>
      this.checker.getDeclaredTypeOfSymbol(symbol),
    );
    if (
      !this.checker.isTypeAssignableTo(before, after) &&
      !this.checker.isTypeAssignableTo(after, before)
    )
      this.problems.push(`${where} is no longer ${this.print(before)}`);
  }

  run() {
    this.members("server", ...this.views("Server"));
    this.members("app", ...this.views("App"));
    this.members("app", ...this.views("Parts"));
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
    if (this.isGeneric(before)) {
      const [, part] = where.split(/^app\./u);
      if (part && this.used.includes(`Bb.${part}`)) return;
      this.data(where, after, before);
      return;
    }
    const next = after.getCallSignatures();
    for (const call of calls) {
      const attempts = next.map((candidate) =>
        this.call(where, call, candidate),
      );
      if (attempts.some((problems) => problems.length === 0)) continue;
      const closest = next.findIndex(
        ({ parameters }) => parameters.length === call.parameters.length,
      );
      this.problems.push(
        ...(attempts[Math.max(closest, 0)] ?? [
          `${where} is not a function any more`,
        ]),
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
    if (this.checker.isTypeAssignableTo(now, old)) return problems;
    if (this.hasCalls(old) && !this.isAwaitable(old)) {
      // Another overload can still fit, so these are not final yet.
      const found = this.problems;
      this.problems = problems;
      this.members(`${where}()`, old, now);
      this.problems = found;
    } else problems.push(`${where} no longer returns ${this.print(old)}`);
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
