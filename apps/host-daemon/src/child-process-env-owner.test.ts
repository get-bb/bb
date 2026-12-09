import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC_ROOT = fileURLToPath(new URL(".", import.meta.url));

const LAUNCHERS = new Map([
  [
    "node:child_process",
    [
      "spawn",
      "spawnSync",
      "fork",
      "exec",
      "execSync",
      "execFile",
      "execFileSync",
    ],
  ],
  ["node-pty", ["spawn"]],
  [
    "@bb/process-utils",
    [
      "spawnHostProcess",
      "spawnHostProcessSync",
      "forkHostProcess",
      "execHostFile",
      "execHostFileCallback",
      "execHostFileBuffer",
      "prepareHostPtyCommand",
      "execPortableFile",
      "spawnPortableProcess",
      "spawnPortablePipedProcess",
      "spawnPortableOutputProcess",
      "spawnManagedProcess",
    ],
  ],
]);

const ALLOWED_RAW_ENV = new Map([
  [
    "app.ts: process.env,",
    "MachineEnvironment writes machine-wide env entries into the daemon's own process.env and launches nothing",
  ],
  [
    "command-handlers/environment-hook.ts: env: { ...process.env, ...options.runtimeManager.getShellEnv() },",
    "runSetupScript and runTeardownScript pass it to operationEnvironment(..., true), which sanitizes it",
  ],
  [
    "host-platform.ts: env: NodeJS.ProcessEnv = process.env,",
    "reads only the WSL marker variables and launches nothing",
  ],
  [
    "plugin-host-worker.ts: const acquireEnvironment = createOperationEnvironmentScope(process.env);",
    "the plugin worker (forked with a sanitized env) scopes operation env entries into its own process.env",
  ],
  [
    "runtime-shell-env.ts: const env = options.env ?? process.env;",
    "Windows reg.exe query of the PowerShell execution policy, an OS tool that reads no BB_* or NODE_ENV",
  ],
  [
    "server-move/service-manager.ts: env: process.env,",
    "systemctl controls bb's own service unit, which takes its env from the unit file, not from this caller",
  ],
  [
    "server-move/service.ts: env: process.env,",
    "server-move reads its BB_* settings from it and passes it raw only to launchctl for bb's own service; its npm and server launches sanitize at the call",
  ],
  [
    "terminals/terminal-manager.ts: env: process.env,",
    "resolveWindowsTerminalShell only resolves the shell path and launches nothing",
  ],
  [
    "terminals/terminal-manager.ts: return resolveUserShell(process.env);",
    "resolveUserShell only resolves the shell path and launches nothing",
  ],
  [
    'workspace-processes.ts: env: { ...process.env, LC_ALL: "C" },',
    "Darwin ps and lsof inspection with LC_ALL=C; OS tools that read no BB_* or NODE_ENV",
  ],
]);

const ALLOWED_UNNAMED_ENV = new Map([
  [
    "protocol-self-update.ts: await execFileAsync(command, args, options);",
    "forwards SelfUpdateProcessRunner options, whose env field is required",
  ],
]);

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
  });
}

function isWholeProcessEnv(node: ts.Node): node is ts.PropertyAccessExpression {
  if (
    !ts.isPropertyAccessExpression(node) ||
    node.expression.getText() !== "process" ||
    node.name.text !== "env"
  ) {
    return false;
  }
  const parent = node.parent;
  return !(
    (ts.isPropertyAccessExpression(parent) ||
      ts.isElementAccessExpression(parent)) &&
    parent.expression === node
  );
}

function passesThrough(node: ts.Node, parent: ts.Node): boolean {
  if (
    ts.isParenthesizedExpression(parent) ||
    ts.isSpreadAssignment(parent) ||
    ts.isObjectLiteralExpression(parent) ||
    ts.isAsExpression(parent) ||
    ts.isSatisfiesExpression(parent)
  ) {
    return true;
  }
  if (ts.isPropertyAssignment(parent)) return parent.initializer === node;
  if (ts.isConditionalExpression(parent)) return parent.condition !== node;
  return (
    ts.isBinaryExpression(parent) &&
    (parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      parent.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  );
}

function reachesSanitizer(node: ts.Node): boolean {
  let current = node;
  while (passesThrough(current, current.parent)) current = current.parent;
  const call = current.parent;
  if (
    !ts.isCallExpression(call) ||
    !call.arguments.some((argument) => argument === current)
  ) {
    return false;
  }
  const callee = call.expression.getText();
  if (callee === "sanitizeInheritedChildProcessEnv") return true;
  return (
    callee === "operationEnvironment" &&
    call.arguments[2]?.kind === ts.SyntaxKind.TrueKeyword
  );
}

function launcherNames(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      continue;
    }
    const exported = LAUNCHERS.get(statement.moduleSpecifier.text);
    const clause = statement.importClause;
    if (exported === undefined || clause === undefined) continue;
    const bindings = clause.namedBindings;
    const namespace =
      bindings !== undefined && ts.isNamespaceImport(bindings)
        ? bindings.name
        : clause.name;
    if (namespace !== undefined) {
      for (const name of exported) names.add(`${namespace.text}.${name}`);
    }
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      const name = (element.propertyName ?? element.name).text;
      if (exported.includes(name)) names.add(element.name.text);
    }
  }
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined
    ) {
      const target =
        ts.isCallExpression(node.initializer) &&
        node.initializer.expression.getText() === "promisify"
          ? node.initializer.arguments[0]
          : node.initializer;
      if (target !== undefined && names.has(target.getText())) {
        names.add(node.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

function namesEnv(call: ts.CallExpression): boolean {
  return call.arguments.some(
    (argument) =>
      ts.isObjectLiteralExpression(argument) &&
      argument.properties.some(
        (property) =>
          (ts.isPropertyAssignment(property) ||
            ts.isShorthandPropertyAssignment(property)) &&
          property.name.getText() === "env",
      ),
  );
}

interface Findings {
  rawEnv: string[];
  unnamedEnv: string[];
}

function findViolations(file: string): Findings {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const lines = source.getFullText().split("\n");
  const launchers = launcherNames(source);
  const findings: Findings = { rawEnv: [], unnamedEnv: [] };
  const key = (node: ts.Node) => {
    const line = source.getLineAndCharacterOfPosition(node.getStart()).line;
    const path = relative(SRC_ROOT, file).split(sep).join("/");
    return `${path}: ${lines[line]?.trim() ?? ""}`;
  };
  const visit = (node: ts.Node) => {
    if (isWholeProcessEnv(node) && !reachesSanitizer(node)) {
      findings.rawEnv.push(key(node));
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText();
      const launches =
        callee === "hostToolchain.command" || launchers.has(callee);
      if (launches && !namesEnv(node)) findings.unnamedEnv.push(key(node));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

describe("host daemon child process env", () => {
  const findings = sourceFiles(SRC_ROOT).map(findViolations);

  it("reads the whole process.env only through sanitizeInheritedChildProcessEnv", () => {
    expect(findings.flatMap((finding) => finding.rawEnv).sort()).toEqual(
      [...ALLOWED_RAW_ENV.keys()].sort(),
    );
  });

  it("names an env at every child process launch", () => {
    expect(findings.flatMap((finding) => finding.unnamedEnv).sort()).toEqual(
      [...ALLOWED_UNNAMED_ENV.keys()].sort(),
    );
  });
});
