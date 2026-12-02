// The client runs in the page (DESIGN.md, "The seam"). What it needs of the server
// is the gateway, through the page's host (src/page/host.ts), so no file of it may name
// @do-code/server, not even for a type (the web app is checked and built without it), nor run
// Node's own modules.
import { readdirSync, readFileSync } from "node:fs"
import { builtinModules } from "node:module"
import { join, relative, resolve } from "node:path"
import ts from "typescript"
import { describe, expect, it } from "vitest"

const SRC = resolve(import.meta.dirname, "../src")

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(dir, entry.name))
      : entry.name.endsWith(".ts")
        ? [join(dir, entry.name)]
        : [],
  )

/** What a file imports: every module it names, and whether it is for types alone. */
function imports(path: string): { name: string; typeOnly: boolean }[] {
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true)
  const found: { name: string; typeOnly: boolean }[] = []
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause
      const typeOnly =
        clause !== undefined &&
        (clause.isTypeOnly ||
          (clause.name === undefined &&
            clause.namedBindings !== undefined &&
            ts.isNamedImports(clause.namedBindings) &&
            clause.namedBindings.elements.length > 0 &&
            clause.namedBindings.elements.every((element) => element.isTypeOnly)))
      found.push({ name: node.moduleSpecifier.text, typeOnly })
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const typeOnly =
        node.isTypeOnly ||
        (node.exportClause !== undefined &&
          ts.isNamedExports(node.exportClause) &&
          node.exportClause.elements.every((element) => element.isTypeOnly))
      found.push({ name: node.moduleSpecifier.text, typeOnly })
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      found.push({ name: node.arguments[0].text, typeOnly: false })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

describe("the client", () => {
  const core = files(SRC)

  it("is every file of it", () => {
    expect(core.length).toBeGreaterThan(30)
    expect(core.map((path) => relative(SRC, path))).toContain("page/index.ts")
  })

  it("names nothing of @do-code/server, and runs nothing of Node", () => {
    const wrong: string[] = []
    for (const path of core) {
      for (const { name, typeOnly } of imports(path)) {
        if (
          name === "@do-code/server" ||
          name.startsWith("@do-code/server/") ||
          (!typeOnly && (name.startsWith("node:") || builtinModules.includes(name)))
        ) {
          wrong.push(`${relative(SRC, path)} imports ${name}`)
        }
      }
    }
    expect(wrong).toEqual([])
  })
})
