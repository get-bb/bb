import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { jaUiMessages } from "./ui-messages";

const SRC_ROOT = join(import.meta.dirname, "..");
const DISPLAY_ATTRIBUTE =
  /(placeholder|title|aria-label|aria-description|alt|label|description|tooltip|message|text|hint|header|heading|caption|empty|confirm|cancel|action)$/iu;
const DISPLAY_PROPERTY =
  /(placeholder|title|aria-label|aria-description|alt|label|description|tooltip|hint|heading|caption)$/iu;
const DISPLAY_VARIABLE = /(label|title|heading|placeholder|description)$/iu;
const SKIPPED_ELEMENTS = new Set([
  "code",
  "pre",
  "kbd",
  "samp",
  "script",
  "style",
  "textarea",
]);

const LATIN_ONLY = new Set([
  "Aa",
  "C:\\path\\to\\project",
  "Ctrl",
  "DATABASE_URL=postgres://… SENTRY_DSN=https://…",
  "Discord",
  "Enter",
  "Escape",
  "Git",
  "GitHub",
  "MB",
  "Mac/Linux",
  "Markdown",
  "TestFlight",
  "Web",
  "Windows",
  "^C",
  "^D",
  "bb",
  "bb CLI",
  "https://bb.example.com",
  "https://example.com/marketplace.json",
  "https://github.com/owner/bb-plugin-name",
  "iOS",
  "mermaid",
  "opus",
  "ref",
  "skills.sh",
  "/path/to/project",
]);

function isTestFile(file: string): boolean {
  const normalized = file.split("\\").join("/");
  return (
    /(^|\/)(test|__tests__|__stories__)\//u.test(normalized) ||
    /\.(test|spec|stories|story)\.[jt]sx?$/u.test(normalized) ||
    /harness/u.test(normalized)
  );
}

function tsxFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...tsxFiles(path));
    else if (
      /\.[jt]sx?$/u.test(entry.name) &&
      !entry.name.endsWith(".d.ts") &&
      !entry.name.startsWith("ui-messages.") &&
      !isTestFile(path)
    ) {
      files.push(path);
    }
  }
  return files;
}

function skippedTextPositions(source: ts.SourceFile): Set<number> {
  const skipped = new Set<number>();
  const visit = (node: ts.Node, insideSkipped: boolean): void => {
    const nextInsideSkipped =
      insideSkipped ||
      (ts.isJsxElement(node) &&
        SKIPPED_ELEMENTS.has(node.openingElement.tagName.getText(source))) ||
      (ts.isJsxSelfClosingElement(node) &&
        SKIPPED_ELEMENTS.has(node.tagName.getText(source)));
    if (nextInsideSkipped && ts.isJsxText(node)) skipped.add(node.pos);
    ts.forEachChild(node, (child) => visit(child, nextInsideSkipped));
  };
  visit(source, false);
  return skipped;
}

function collectStrings(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const skipped = skippedTextPositions(source);
  const strings: string[] = [];
  const add = (value: string) => {
    if (/[\u3040-\u30ff\u3400-\u9fff]/u.test(value)) return;
    const key = value.replace(/\s+/gu, " ").trim();
    if (/[A-Za-z]/u.test(key)) strings.push(key);
  };
  const collect = (expression: ts.Expression | undefined): void => {
    if (!expression) return;
    if (ts.isStringLiteral(expression)) {
      add(expression.text);
    } else if (ts.isParenthesizedExpression(expression)) {
      collect(expression.expression);
    } else if (
      ts.isBinaryExpression(expression) &&
      (expression.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
        expression.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    ) {
      collect(expression.left);
      collect(expression.right);
    } else if (ts.isConditionalExpression(expression)) {
      collect(expression.whenTrue);
      collect(expression.whenFalse);
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node) && !skipped.has(node.pos)) add(node.text);
    if (
      ts.isJsxAttribute(node) &&
      DISPLAY_ATTRIBUTE.test(node.name.getText(source))
    ) {
      const initializer = node.initializer;
      if (initializer && ts.isStringLiteral(initializer)) add(initializer.text);
      else if (
        initializer &&
        ts.isJsxExpression(initializer) &&
        initializer.expression &&
        ts.isStringLiteral(initializer.expression)
      ) {
        add(initializer.expression.text);
      }
    }
    if (
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
      DISPLAY_PROPERTY.test(node.name.text)
    ) {
      collect(node.initializer);
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      DISPLAY_VARIABLE.test(node.name.text)
    ) {
      collect(node.initializer);
    }
    if (
      ts.isParameter(node) &&
      ts.isIdentifier(node.name) &&
      DISPLAY_VARIABLE.test(node.name.text)
    ) {
      collect(node.initializer);
    }
    if (ts.isJsxExpression(node) && node.expression) {
      const parent = node.parent;
      if (ts.isJsxElement(parent) || ts.isJsxFragment(parent)) {
        if (ts.isConditionalExpression(node.expression)) {
          if (ts.isStringLiteral(node.expression.whenTrue)) {
            add(node.expression.whenTrue.text);
          }
          if (ts.isStringLiteral(node.expression.whenFalse)) {
            add(node.expression.whenFalse.text);
          }
        } else if (ts.isStringLiteral(node.expression)) {
          add(node.expression.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return strings;
}

describe("Japanese UI catalog", () => {
  it("covers every user-visible JSX string outside tests and stories", () => {
    const missing = new Set<string>();
    for (const file of tsxFiles(SRC_ROOT)) {
      for (const key of collectStrings(file)) {
        if (!(key in jaUiMessages) && !LATIN_ONLY.has(key)) {
          missing.add(`${key} (${relative(SRC_ROOT, file)})`);
        }
      }
    }
    expect([...missing].sort()).toEqual([]);
  });

  it("translates every key that is not a proper noun or example value", () => {
    const untranslated = Object.entries(jaUiMessages)
      .filter(
        ([key, value]) =>
          value === key && /[A-Za-z]/u.test(key) && !LATIN_ONLY.has(key),
      )
      .map(([key]) => key);
    expect(untranslated).toEqual([]);
  });
});
