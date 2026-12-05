// The client runs in the page (DESIGN.md, "The seam"). What it needs of the server
// is the gateway, through the page's host (src/page/host.ts), so no file of it may name
// @bb-box/agents-server, not even for a type (the web app is checked and built without it), nor run
// Node's own modules.
import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = resolve(import.meta.dirname, "../src");

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(dir, entry.name))
      : entry.name.endsWith(".ts")
        ? [join(dir, entry.name)]
        : [],
  );

/**
 * What a file imports: every module it names, and whether it is for types alone. Read from the
 * text (TypeScript 7, bb box's, has no parser in JavaScript): static imports and re-exports at
 * the start of a line, and `import("...")`.
 */
function imports(path: string): { name: string; typeOnly: boolean }[] {
  const text = readFileSync(path, "utf8");
  const found: { name: string; typeOnly: boolean }[] = [];
  const statement =
    /^(?:import|export)\s+(type\s+)?([^;]*?)\s*from\s*["']([^"']+)["']/gm;
  for (const [, type, clause = "", name = ""] of text.matchAll(statement)) {
    const named = /^\{([^}]*)\}$/.exec(clause.trim())?.[1];
    const elements = (named ?? "")
      .split(",")
      .map((element) => element.trim())
      .filter(Boolean);
    const typeOnly =
      type !== undefined ||
      (named !== undefined &&
        elements.length > 0 &&
        elements.every((element) => element.startsWith("type ")));
    found.push({ name, typeOnly });
  }
  for (const [, name = ""] of text.matchAll(/^import\s*["']([^"']+)["']/gm)) {
    found.push({ name, typeOnly: false });
  }
  for (const [, name = ""] of text.matchAll(
    /\bimport\(\s*["']([^"']+)["']\s*\)/g,
  )) {
    found.push({ name, typeOnly: false });
  }
  return found;
}

describe("the client", () => {
  const core = files(SRC);

  it("is every file of it", () => {
    expect(core.length).toBeGreaterThan(30);
    expect(core.map((path) => relative(SRC, path))).toContain("page/index.ts");
  });

  it("names nothing of @bb-box/agents-server, and runs nothing of Node", () => {
    const wrong: string[] = [];
    for (const path of core) {
      for (const { name, typeOnly } of imports(path)) {
        if (
          name === "@bb-box/agents-server" ||
          name.startsWith("@bb-box/agents-server/") ||
          (!typeOnly &&
            (name.startsWith("node:") || builtinModules.includes(name)))
        ) {
          wrong.push(`${relative(SRC, path)} imports ${name}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});
