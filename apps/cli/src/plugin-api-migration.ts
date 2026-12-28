import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { coreEvents } from "@get-bb/plugin/internal/core-services";
import {
  plainName,
  v1Api,
  v1AppExports,
  v1Entries,
  v1HostExports,
  v1Hooks,
  v1RootExports,
  v1ServerExports,
  v1UiExports,
  type V1Replacement,
} from "@get-bb/plugin/internal/v1-api";
import { readPluginSourceFiles } from "@bb/templates/plugin-scaffold";

export interface ImportEdit {
  readonly from: string;
  readonly to: string;
  readonly module: string;
}

export interface ManualStep {
  readonly file: string;
  readonly line: number;
  readonly from: string;
  readonly to: string;
  readonly note?: string;
}

export interface ApiMigration {
  readonly files: readonly {
    readonly file: string;
    readonly imports: readonly ImportEdit[];
  }[];
  readonly steps: readonly ManualStep[];
}

const sdk = "@get-bb/plugin-sdk";
const statements =
  /\b(import|export)\s+(type\s+)?\{([^}]*)\}\s*from\s*(["'])(@(?:get-)?bb\/plugin-sdk[^"']*)\4/gu;
const mocks = /\b(?:vi|jest)\.(?:do)?[mM]ock\(\s*["']([^"']+)["']/gu;
const chains = /[A-Za-z_$][\w$]*(?:\s*\??\.\s*[A-Za-z_$][\w$]*)+/gu;

const moved = new Map<string, ImportEdit>(
  Object.entries(v1UiExports).flatMap(([module, names]) =>
    names.map((entry): [string, ImportEdit] => {
      const [from = entry, to = from] = entry.split(" as ");
      return [from, { from, to, module }];
    }),
  ),
);
/** Where an export of a V1 module is now, when only its module and name changed. */
function movedTo(module: string, name: string): ImportEdit | undefined {
  if (name in v1RootExports)
    return {
      from: name,
      to: v1RootExports[name as keyof typeof v1RootExports],
      module: "@get-bb/plugin",
    };
  if (module === `${sdk}/app`) return moved.get(name);
  const entry = Object.entries(v1Entries).find(([from]) => from === module);
  return entry === undefined || name in v1HostExports
    ? undefined
    : { from: name, to: plainName(name), module: entry[1] };
}
const calls = new Map<string, V1Replacement>(
  Object.entries(v1Api).map(([name, replacement]) => [
    name.slice(name.indexOf(".") + 1),
    replacement,
  ]),
);
const events = new Map<string, string>([
  ...Object.entries(coreEvents).flatMap(([id, name]): [string, string][] =>
    typeof name === "string" ? [[name, id]] : [],
  ),
  ...Object.entries(v1Hooks),
]);
const rewritten = new Map<string, string>(
  Object.entries({
    ...v1AppExports,
    ...v1ServerExports,
    ...v1HostExports,
    BbPluginApi: "the ctx argument of apply",
    PluginAppBuilder: "the ctx argument of apply",
  }),
);

export async function planApiMigration(
  rootDir: string,
): Promise<ApiMigration & { apply(): Promise<void> }> {
  const files: { file: string; imports: ImportEdit[] }[] = [];
  const steps: ManualStep[] = [];
  const edited = new Map<string, string>();
  for (const { path, content } of await readPluginSourceFiles(rootDir)) {
    const { text, imports } = moveImports(content);
    if (imports.length > 0) {
      files.push({ file: path, imports });
      edited.set(path, text);
    }
    steps.push(...findSteps(path, text));
  }
  return {
    files,
    steps,
    async apply() {
      for (const [path, text] of edited)
        await writeFile(join(rootDir, path), text);
    },
  };
}

function moveImports(source: string): { text: string; imports: ImportEdit[] } {
  const imports: ImportEdit[] = [];
  const renames: ImportEdit[] = [];
  let text = source.replace(
    statements,
    (
      whole,
      keyword: string,
      type: string | undefined,
      list: string,
      _quote,
      specifier: string,
    ) => {
      if (list.includes("//")) return whole;
      const from = specifier.replace(/^@bb\//u, "@get-bb/");
      const kept: string[] = [];
      const byModule = new Map<string, string[]>();
      for (const item of list.split(",").map((part) => part.trim())) {
        if (item === "") continue;
        const [, inlineType = "", name = "", alias] =
          /^(type\s+)?(\S+)(?:\s+as\s+(\S+))?$/u.exec(item) ?? [];
        const edit = movedTo(from, name);
        if (edit === undefined) {
          kept.push(item);
          continue;
        }
        imports.push(edit);
        const free = !new RegExp(`(?<![\\w$])${edit.to}(?![\\w$])`, "u").test(
          source,
        );
        let local = alias ?? name;
        if (keyword === "import" && alias === undefined && free) {
          local = edit.to;
          if (edit.to !== name) renames.push(edit);
        }
        const names = byModule.get(edit.module) ?? [];
        names.push(
          `${inlineType}${edit.to}${local === edit.to ? "" : ` as ${local}`}`,
        );
        byModule.set(edit.module, names);
      }
      if (byModule.size === 0) return whole;
      if (kept.length > 0) byModule.set(from, kept);
      return [...byModule]
        .map(
          ([module, names]) =>
            `${keyword} ${type === undefined ? "" : "type "}{ ${names.join(", ")} } from "${module}"`,
        )
        .join(";\n");
    },
  );
  for (const { from, to } of renames)
    text = text.replace(new RegExp(`(?<![\\w$.])${from}(?![\\w$])`, "gu"), to);
  return { text, imports };
}

function findSteps(file: string, source: string): ManualStep[] {
  const text = withoutComments(source);
  const found: (ManualStep & { index: number })[] = [];
  const add = (index: number, from: string, to: string, note?: string) =>
    found.push({
      index,
      file,
      line: text.slice(0, index).split("\n").length,
      from,
      to,
      ...(note === undefined ? {} : { note }),
    });

  for (const match of text.matchAll(statements)) {
    const [whole, , , list = "", , specifier = ""] = match;
    if (/\/plugin-sdk\/next(?:\/|$)/u.test(specifier)) {
      add(
        match.index,
        specifier,
        "@get-bb/plugin",
        "Preview API. Services now start with a capital letter: threads is Threads.",
      );
      continue;
    }
    for (const item of list.split(",")) {
      const name =
        item
          .trim()
          .replace(/^type\s+/u, "")
          .split(/\s/u)[0] ?? "";
      const to = rewritten.get(name);
      if (to !== undefined) add(match.index + whole.indexOf(name), name, to);
    }
  }

  for (const match of text.matchAll(mocks)) {
    const module = Object.entries(v1Entries).find(
      ([from]) => from === match[1],
    )?.[1];
    if (module !== undefined)
      add(
        match.index,
        `mock of ${match[1]}`,
        `mock of ${module}`,
        "Drop `experimental_` from the names in it too.",
      );
  }

  const roots = apiNames(text);
  const appSdk = /\buseSdk\b/u.test(text);
  const code = text.replace(
    /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/gu,
    (token) => " ".repeat(token.length),
  );
  for (const match of code.matchAll(chains)) {
    const names = match[0].split(/\s*\??\.\s*/u);
    const start = names[0] === "sdk" && !appSdk ? 0 : 1;
    if (names[0] === "ctx") continue;
    const hit = longestCall(names, start, roots);
    if (hit === undefined) continue;
    const { name, replacement } = hit;
    const event = /^\s*\(\s*["']([^"']+)["']/u.exec(
      text.slice(match.index + match[0].length),
    )?.[1];
    if (/^(?:events|experimental_hooks)\.on$/u.test(name)) {
      const id = event === undefined ? undefined : events.get(event);
      add(
        match.index,
        event === undefined ? name : `${name}("${event}")`,
        id === undefined ? "ctx.on(…)" : `ctx.on("${id}", …)`,
      );
      continue;
    }
    add(match.index, name, `ctx.${replacement.to}`, replacement.note);
  }
  return found
    .sort((a, b) => a.index - b.index)
    .map(({ index: _index, ...step }) => step);
}

function longestCall(
  names: readonly string[],
  start: number,
  roots: ReadonlySet<string>,
): { name: string; replacement: V1Replacement } | undefined {
  for (let from = start; from < names.length; from += 1)
    for (let to = names.length; to > from; to -= 1) {
      const name = names.slice(from, to).join(".");
      const replacement = calls.get(name);
      if (
        replacement !== undefined &&
        (to - from > 1 ||
          name.startsWith("experimental_") ||
          roots.has(names[from - 1] ?? ""))
      )
        return { name, replacement };
    }
  return undefined;
}

function apiNames(text: string): Set<string> {
  const names = new Set(["bb"]);
  for (const [, name = ""] of text.matchAll(
    /([A-Za-z_$][\w$]*)\s*:\s*(?:BbPluginApi|PluginAppBuilder)\b/gu,
  ))
    names.add(name);
  for (const [, name = ""] of text.matchAll(
    /\bdefinePluginApp\(\s*(?:async\s*)?\(?\s*([A-Za-z_$][\w$]*)/gu,
  ))
    names.add(name);
  return names;
}

function withoutComments(source: string): string {
  return source.replace(
    /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu,
    (token) => (token.startsWith("/") ? token.replace(/[^\n]/gu, " ") : token),
  );
}
