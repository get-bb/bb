import ts from "typescript";
import type { Plugin } from "vite";

const TRANSLATE_FUNCTION = "__bbTr";
const TRANSLATE_MODULE = "@/lib/ui-i18n";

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

function isDisplayAttribute(
  name: ts.JsxAttributeName,
  source: ts.SourceFile,
): boolean {
  return DISPLAY_ATTRIBUTE.test(name.getText(source));
}

function isDisplayPropertyName(name: ts.PropertyName): boolean {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) {
    return DISPLAY_PROPERTY.test(name.text);
  }
  return false;
}

function collectSkippedTextNodes(source: ts.SourceFile): Set<number> {
  const skipped = new Set<number>();
  const visit = (node: ts.Node, insideSkipped: boolean): void => {
    const nextInsideSkipped =
      insideSkipped ||
      (ts.isJsxElement(node) &&
        SKIPPED_ELEMENTS.has(node.openingElement.tagName.getText(source))) ||
      (ts.isJsxSelfClosingElement(node) &&
        SKIPPED_ELEMENTS.has(node.tagName.getText(source)));
    if (nextInsideSkipped && ts.isJsxText(node)) {
      skipped.add(node.pos);
    }
    ts.forEachChild(node, (child) => visit(child, nextInsideSkipped));
  };
  visit(source, false);
  return skipped;
}

function translateCall(text: string): ts.Expression {
  return ts.factory.createCallExpression(
    ts.factory.createIdentifier(TRANSLATE_FUNCTION),
    undefined,
    [ts.factory.createStringLiteral(text)],
  );
}

function translateExpression(expression: ts.Expression): ts.Expression | null {
  if (ts.isStringLiteral(expression)) {
    if (/[\u3040-\u30ff\u3400-\u9fff]/u.test(expression.text)) return null;
    return expression.text.length === 0 ? null : translateCall(expression.text);
  }
  if (ts.isParenthesizedExpression(expression)) {
    const nested = translateExpression(expression.expression);
    return nested
      ? ts.factory.updateParenthesizedExpression(expression, nested)
      : null;
  }
  if (ts.isBinaryExpression(expression)) {
    const operator = expression.operatorToken.kind;
    if (
      operator === ts.SyntaxKind.QuestionQuestionToken ||
      operator === ts.SyntaxKind.BarBarToken
    ) {
      const left = translateExpression(expression.left);
      const right = translateExpression(expression.right);
      if (left || right) {
        return ts.factory.updateBinaryExpression(
          expression,
          left ?? expression.left,
          expression.operatorToken,
          right ?? expression.right,
        );
      }
    }
  }
  if (ts.isConditionalExpression(expression)) {
    const whenTrue = translateExpression(expression.whenTrue);
    const whenFalse = translateExpression(expression.whenFalse);
    if (!whenTrue && !whenFalse) return null;
    return ts.factory.updateConditionalExpression(
      expression,
      expression.condition,
      expression.questionToken,
      whenTrue ?? expression.whenTrue,
      expression.colonToken,
      whenFalse ?? expression.whenFalse,
    );
  }
  return null;
}

export function transformUiSource(
  fileName: string,
  code: string,
): { code: string; changed: boolean } {
  const source = ts.createSourceFile(
    fileName,
    code,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const skippedTextNodes = collectSkippedTextNodes(source);
  let changed = false;

  const transformer: ts.TransformerFactory<ts.SourceFile> =
    (context) => (root) => {
      const visit = (node: ts.Node): ts.Node => {
        if (ts.isJsxText(node)) {
          if (skippedTextNodes.has(node.pos)) return node;
          if (node.text.trim().length === 0) return node;
          if (/[\u3040-\u30ff\u3400-\u9fff]/u.test(node.text)) return node;
          changed = true;
          return ts.factory.createJsxExpression(
            undefined,
            translateCall(node.text),
          );
        }
        if (ts.isPropertyAssignment(node) && isDisplayPropertyName(node.name)) {
          const translated = translateExpression(node.initializer);
          if (translated) {
            changed = true;
            return ts.factory.updatePropertyAssignment(
              node,
              node.name,
              translated,
            );
          }
        }
        if (
          ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          DISPLAY_VARIABLE.test(node.name.text) &&
          node.initializer
        ) {
          const translated = translateExpression(node.initializer);
          if (translated) {
            changed = true;
            return ts.factory.updateVariableDeclaration(
              node,
              node.name,
              node.exclamationToken,
              node.type,
              translated,
            );
          }
        }
        if (
          ts.isParameter(node) &&
          ts.isIdentifier(node.name) &&
          DISPLAY_VARIABLE.test(node.name.text) &&
          node.initializer
        ) {
          const translated = translateExpression(node.initializer);
          if (translated) {
            changed = true;
            return ts.factory.updateParameterDeclaration(
              node,
              node.modifiers,
              node.dotDotDotToken,
              node.name,
              node.questionToken,
              node.type,
              translated,
            );
          }
        }
        if (ts.isJsxExpression(node) && node.expression) {
          const parent = node.parent;
          const isChild = ts.isJsxElement(parent) || ts.isJsxFragment(parent);
          if (!isChild) {
            return ts.visitEachChild(node, visit, context);
          }
          if (ts.isConditionalExpression(node.expression)) {
            const whenTrue = translateExpression(node.expression.whenTrue);
            const whenFalse = translateExpression(node.expression.whenFalse);
            if (whenTrue || whenFalse) {
              changed = true;
              return ts.factory.updateJsxExpression(
                node,
                ts.factory.updateConditionalExpression(
                  node.expression,
                  node.expression.condition,
                  node.expression.questionToken,
                  whenTrue ?? node.expression.whenTrue,
                  node.expression.colonToken,
                  whenFalse ?? node.expression.whenFalse,
                ),
              );
            }
          } else {
            const translated = translateExpression(node.expression);
            if (translated) {
              changed = true;
              return ts.factory.updateJsxExpression(node, translated);
            }
          }
        }
        if (ts.isJsxAttribute(node) && isDisplayAttribute(node.name, source)) {
          const initializer = node.initializer;
          if (initializer && ts.isStringLiteral(initializer)) {
            const translated = translateExpression(initializer);
            if (translated) {
              changed = true;
              return ts.factory.updateJsxAttribute(
                node,
                node.name,
                ts.factory.createJsxExpression(undefined, translated),
              );
            }
          }
          if (
            initializer &&
            ts.isJsxExpression(initializer) &&
            initializer.expression
          ) {
            const translated = translateExpression(initializer.expression);
            if (translated) {
              changed = true;
              return ts.factory.updateJsxAttribute(
                node,
                node.name,
                ts.factory.createJsxExpression(undefined, translated),
              );
            }
          }
        }
        return ts.visitEachChild(node, visit, context);
      };
      return ts.visitNode(root, visit) as ts.SourceFile;
    };

  const result = ts.transform(source, [transformer]);
  try {
    if (!changed) return { code, changed: false };
    const importStatement = ts.factory.createImportDeclaration(
      undefined,
      ts.factory.createImportClause(
        false,
        undefined,
        ts.factory.createNamedImports([
          ts.factory.createImportSpecifier(
            false,
            ts.factory.createIdentifier("tr"),
            ts.factory.createIdentifier(TRANSLATE_FUNCTION),
          ),
        ]),
      ),
      ts.factory.createStringLiteral(TRANSLATE_MODULE),
    );
    const withImport = ts.factory.updateSourceFile(result.transformed[0], [
      importStatement,
      ...result.transformed[0].statements,
    ]);
    const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
    return {
      code: printer.printFile(withImport),
      changed: true,
    };
  } finally {
    result.dispose();
  }
}

export function uiI18n(): Plugin {
  return {
    name: "bb-ui-i18n",
    enforce: "pre",
    transform(code, id) {
      if (
        id.includes("/node_modules/") ||
        id.includes("/lib/ui-messages.") ||
        !/\.[jt]sx?$/u.test(id) ||
        id.endsWith(".d.ts")
      ) {
        return null;
      }
      const file = id.split("?")[0];
      const result = transformUiSource(file, code);
      if (!result.changed) return null;
      return { code: result.code, map: null };
    },
  };
}
