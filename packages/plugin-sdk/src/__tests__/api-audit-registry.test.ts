import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const DOC_PATH = fileURLToPath(
  new URL("../../../../docs/api_to_audit.md", import.meta.url),
);
const STABLE_PATH = fileURLToPath(
  new URL("./stable-public-api.json", import.meta.url),
);
const APP_DECLARATIONS = fileURLToPath(
  new URL("../../bundled-types/bb-plugin-sdk-app.d.ts", import.meta.url),
);
const ROOT_DECLARATIONS = fileURLToPath(
  new URL("../../bundled-types/bb-plugin-sdk.d.ts", import.meta.url),
);
const SURFACES_PATH = fileURLToPath(
  new URL(
    "../../../../plugins/plugin-api-docs/src/surfaces.ts",
    import.meta.url,
  ),
);
const GUIDE_EXEMPT_EXPORTS = new Set(["definePluginApp"]);
const PREFIXED = /^(experimental_|internal_DO_NOT_USE_)/u;
const RETIRED_SECTION = /^(Retired |Compatibility windows|Scheduled removals)/u;

interface PublicSurface {
  appExports: string[];
  appSlots: string[];
  pluginApi: string[];
}

function sortedUnique(names: Iterable<string>): string[] {
  return [...new Set(names)].sort();
}

function findInterface(
  file: ts.SourceFile,
  name: string,
): ts.InterfaceDeclaration | undefined {
  let found: ts.InterfaceDeclaration | undefined;
  file.forEachChild((node) => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === name) {
      found = node;
    }
  });
  return found;
}

function propertyNamesOf(
  checker: ts.TypeChecker,
  declaration: ts.InterfaceDeclaration,
): string[] {
  const type = checker.getTypeAtLocation(declaration.name);
  return checker.getPropertiesOfType(type).map((symbol) => symbol.name);
}

function publicSurface(): PublicSurface {
  const program = ts.createProgram([APP_DECLARATIONS, ROOT_DECLARATIONS], {
    noEmit: true,
    skipLibCheck: true,
    types: [],
  });
  const checker = program.getTypeChecker();
  const appFile = program.getSourceFile(APP_DECLARATIONS);
  const rootFile = program.getSourceFile(ROOT_DECLARATIONS);
  if (appFile === undefined || rootFile === undefined) {
    throw new Error(
      "Build the bundled declarations first: pnpm exec turbo run build:types --filter=@get-bb/plugin-sdk",
    );
  }
  const appModule = checker.getSymbolAtLocation(appFile);
  if (appModule === undefined)
    throw new Error("app declarations have no module symbol");
  const slots = findInterface(appFile, "PluginAppSlots");
  const pluginApi = findInterface(rootFile, "BbPluginApi");
  if (slots === undefined || pluginApi === undefined) {
    throw new Error(
      "PluginAppSlots or BbPluginApi is missing from the bundled declarations",
    );
  }
  return {
    appExports: sortedUnique(
      checker
        .getExportsOfModule(appModule)
        .filter((symbol) => {
          const target =
            symbol.flags & ts.SymbolFlags.Alias
              ? checker.getAliasedSymbol(symbol)
              : symbol;
          return (target.flags & ts.SymbolFlags.Value) !== 0;
        })
        .map((symbol) => symbol.name),
    ),
    appSlots: sortedUnique(propertyNamesOf(checker, slots)),
    pluginApi: sortedUnique(propertyNamesOf(checker, pluginApi)),
  };
}

function unprefixed(surface: PublicSurface): PublicSurface {
  return {
    appExports: surface.appExports.filter((name) => !PREFIXED.test(name)),
    appSlots: surface.appSlots.filter((name) => !PREFIXED.test(name)),
    pluginApi: surface.pluginApi.filter((name) => !PREFIXED.test(name)),
  };
}

function registrySections(doc: string): { heading: string; body: string }[] {
  const sections: { heading: string; body: string }[] = [];
  let inFence = false;
  let current: { heading: string; body: string } | undefined;
  for (const line of doc.split("\n")) {
    if (line.startsWith("```")) inFence = !inFence;
    if (!inFence && line.startsWith("## ")) {
      current = { heading: line.slice(3), body: "" };
      sections.push(current);
    } else if (current !== undefined) {
      current.body += `${line}\n`;
    }
  }
  return sections;
}

function backtickedPrefixedNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const code of text.matchAll(/`([^`]+)`/gu)) {
    for (const name of code[1].matchAll(
      /\b(?:experimental_|internal_DO_NOT_USE_)[A-Za-z0-9_]+/gu,
    )) {
      names.add(name[0]);
    }
  }
  return names;
}

const surface = publicSurface();
const doc = readFileSync(DOC_PATH, "utf8");
const liveSections = registrySections(doc).filter(
  (section) => !RETIRED_SECTION.test(section.heading.replace(/^`/u, "")),
);
const registered = backtickedPrefixedNames(
  liveSections
    .map((section) => `${section.heading}\n${section.body}`)
    .join("\n"),
);

describe("plugin API audit registry", () => {
  it("gives every new public plugin API member an experimental_ or internal_DO_NOT_USE_ prefix", () => {
    const live = unprefixed(surface);
    if (process.env.UPDATE_STABLE_PUBLIC_API === "1") {
      writeFileSync(STABLE_PATH, `${JSON.stringify(live, null, 2)}\n`);
    }
    const stable = JSON.parse(
      readFileSync(STABLE_PATH, "utf8"),
    ) as PublicSurface;
    const added = {
      appExports: live.appExports.filter(
        (name) => !stable.appExports.includes(name),
      ),
      appSlots: live.appSlots.filter((name) => !stable.appSlots.includes(name)),
      pluginApi: live.pluginApi.filter(
        (name) => !stable.pluginApi.includes(name),
      ),
    };
    expect(
      added,
      "New public plugin API members (@get-bb/plugin-sdk/app value exports, app.slots methods, BbPluginApi properties) ship as experimental_<name> with an entry in docs/api_to_audit.md describing behavior, stabilization criteria and the core callers that use the same path. Plumbing only first-party plugins may call uses internal_DO_NOT_USE_<name>, with an entry naming its only callers. Stabilizing (dropping the prefix) is a reviewed audit: rerun with UPDATE_STABLE_PUBLIC_API=1 and delete the entry.",
    ).toEqual({ appExports: [], appSlots: [], pluginApi: [] });
  });

  it("documents every prefixed member in docs/api_to_audit.md", () => {
    const prefixed = sortedUnique(
      [...surface.appExports, ...surface.appSlots, ...surface.pluginApi].filter(
        (name) => PREFIXED.test(name),
      ),
    );
    expect(
      prefixed.filter((name) => !registered.has(name)),
      "Add an entry to docs/api_to_audit.md for each of these members: behavior, stabilization criteria, and the core callers that use the same path (for internal_DO_NOT_USE_, its only callers).",
    ).toEqual([]);
  });

  it("lists every @get-bb/plugin-sdk/app value export on a Plugin Guide surface", () => {
    const surfaces = readFileSync(SURFACES_PATH, "utf8");
    const symbols = new Set<string>();
    for (const list of surfaces.matchAll(/apiSymbols:\s*\[([^\]]*)\]/gu)) {
      for (const symbol of list[1].matchAll(/"([^"]+)"/gu))
        symbols.add(symbol[1]);
    }
    expect(
      surface.appExports.filter(
        (name) => !symbols.has(name) && !GUIDE_EXEMPT_EXPORTS.has(name),
      ),
      "The Plugin Guide is the only plugin API documentation: add these exports to a surface's apiSymbols in plugins/plugin-api-docs/src/surfaces.ts.",
    ).toEqual([]);
  });
});
