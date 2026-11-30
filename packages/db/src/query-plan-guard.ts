import Database from "better-sqlite3";
import { getCallSites } from "node:util";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import type { QueryPlanExecutionObserver } from "./connection.js";
import { registerHostPathSqlFunctions } from "./data/host-path-sql.js";
import {
  auditQueryPlan,
  isExplainableStatement,
  type QueryPlanParameter,
  type QueryPlanRule,
} from "./query-plan-audit.js";
import { QUERY_PLAN_ALLOWLIST } from "./query-plan-allowlist.js";

export interface QueryPlanAllowlistEntry {
  rule: QueryPlanRule;
  table: string;
  caller: string;
  reason: string;
}

export interface QueryPlanViolation {
  rule: QueryPlanRule;
  table: string;
  caller: string;
  detail: string;
  sql: string;
  plan: string[];
}

export interface QueryPlanFindingReport extends QueryPlanViolation {
  allowed: boolean;
}

export interface SourceFrame {
  path: string;
  file: string;
  functionName: string;
}

export interface QueryCallSite {
  caller: string | null;
  frames: SourceFrame[];
}

export interface QueryPlanBundle {
  directory: string;
  packagePath: string;
}

export interface QueryCallSiteScope {
  root: string;
  bundle: QueryPlanBundle | null;
}

export interface QueryPlanAuditorOptions {
  auditDatabase: Database.Database;
  bundle: QueryPlanBundle | null;
  onFinding: (finding: QueryPlanFindingReport) => void;
  onQueued: () => void;
}

export interface QueryPlanAuditor extends QueryPlanExecutionObserver {
  observe(source: string, params: readonly unknown[], caller: string): void;
  observeLazy(
    source: string,
    params: readonly unknown[],
    caller: () => string | null,
  ): void;
  flush(): void;
}

interface QueuedAudit {
  sql: string;
  caller: () => string | null;
  params: readonly unknown[];
}

const LARGE_TABLES: ReadonlySet<string> = new Set([
  "events",
  "thread_search_segments",
  "prompt_history_entries",
  "terminal_sessions",
]);
const BOUNDED_KEY_COLUMNS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["events", new Set(["turn_id", "item_id", "parent_tool_call_id"])],
]);
const GUARDED_RULES: ReadonlySet<QueryPlanRule> = new Set([
  "full-scan",
  "weaker-index",
  "automatic-index",
  "correlated-subquery",
  "nested-loop",
]);
const PASS_THROUGH_FILES: ReadonlySet<string> = new Set([
  "packages/db/src/connection.ts",
  "packages/db/src/query-plan-audit.ts",
  "packages/db/src/query-plan-guard.ts",
  "packages/db/src/query-plan-test-guard.ts",
]);
const UNGUARDED_FILES: ReadonlySet<string> = new Set([
  "packages/db/src/migrate.ts",
]);
const FIRST_EXECUTION_STACK_DEPTH = 30;
const STACK_FRAME =
  /^at (?:(.+?) \()?((?:file:\/\/)?\/[^():]+):(\d+):(\d+)\)?$/;
const SOURCE_PATH = /\/((?:apps|packages|plugins)\/[^/]+\/src\/.+)$/;
const BUNDLE_PATH = /\.[cm]?js$/;
const TEST_FILE = /\.test\.tsx?$/;

type FrameLocation =
  | { kind: "source"; frame: SourceFrame }
  | { kind: "dependency" }
  | { kind: "other" };

const BUNDLE_MODULE_MARKER = /^\/\/ (\S+\.[cm]?[jt]sx?)$/;
const bundleModules = new Map<string, BundleModule[]>();

interface BundleModule {
  line: number;
  path: string;
}

function bundleModulesOf(path: string): BundleModule[] {
  const known = bundleModules.get(path);
  if (known !== undefined) return known;
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch {
    text = "";
  }
  const modules = text.split("\n").flatMap((content, index) => {
    const marker = BUNDLE_MODULE_MARKER.exec(content);
    return marker === null ? [] : [{ line: index + 1, path: marker[1] }];
  });
  bundleModules.set(path, modules);
  return modules;
}

function bundledModulePath(
  path: string,
  line: number,
  bundle: QueryPlanBundle,
): string | null {
  const modules = bundleModulesOf(path);
  let low = 0;
  let high = modules.length - 1;
  let found: BundleModule | null = null;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const candidate = modules[middle];
    if (candidate.line <= line) {
      found = candidate;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  if (found === null) return null;
  return `/${posix.normalize(posix.join(bundle.packagePath, found.path))}`;
}

function originalPath(
  path: string,
  line: number,
  bundle: QueryPlanBundle | null,
): string | null {
  if (
    bundle === null ||
    !BUNDLE_PATH.test(path) ||
    !path.startsWith(`${bundle.directory}/`)
  ) {
    return path;
  }
  return bundledModulePath(path, line, bundle);
}

function functionNameOf(raw: string | undefined): string {
  if (raw === undefined) return "<anonymous>";
  return raw
    .replace(/^async /, "")
    .replace(/^new /, "")
    .replace(/ \[as [^\]]+\]$/, "")
    .replace(/^(?:Object|Function)\./, "");
}

function locateFrame(
  line: string,
  bundle: QueryPlanBundle | null,
): FrameLocation | null {
  const match = STACK_FRAME.exec(line.trim());
  if (match === null) return null;
  return locateSourceFrame(
    match[2],
    Number(match[3]),
    match[1] ?? "<anonymous>",
    bundle,
  );
}

type FrameLocationCache = Map<
  string,
  Map<number, Map<string, FrameLocation | null>>
>;

const unbundledFrameLocations: FrameLocationCache = new Map();
const bundledFrameLocations = new WeakMap<
  QueryPlanBundle,
  FrameLocationCache
>();

function frameLocationsFor(bundle: QueryPlanBundle | null): FrameLocationCache {
  if (bundle === null) return unbundledFrameLocations;
  const known = bundledFrameLocations.get(bundle);
  if (known !== undefined) return known;
  const created: FrameLocationCache = new Map();
  bundledFrameLocations.set(bundle, created);
  return created;
}

function locateSourceFrame(
  scriptName: string,
  lineNumber: number,
  functionName: string,
  bundle: QueryPlanBundle | null,
): FrameLocation | null {
  const scripts = frameLocationsFor(bundle);
  let lines = scripts.get(scriptName);
  if (lines === undefined) {
    lines = new Map();
    scripts.set(scriptName, lines);
  }
  let names = lines.get(lineNumber);
  if (names === undefined) {
    names = new Map();
    lines.set(lineNumber, names);
  }
  const known = names.get(functionName);
  if (known !== undefined) return known;
  const location = resolveSourceFrame(
    scriptName,
    lineNumber,
    functionName,
    bundle,
  );
  names.set(functionName, location);
  return location;
}

function resolveSourceFrame(
  scriptName: string,
  lineNumber: number,
  functionName: string | undefined,
  bundle: QueryPlanBundle | null,
): FrameLocation | null {
  if (!scriptName.startsWith("/") && !scriptName.startsWith("file:///")) {
    return null;
  }
  const framePath = scriptName.startsWith("file://")
    ? fileURLToPath(scriptName)
    : scriptName;
  const path = originalPath(framePath, lineNumber, bundle);
  if (path === null || path.includes("/node_modules/")) {
    return { kind: "dependency" };
  }
  const source = SOURCE_PATH.exec(path);
  if (source === null || TEST_FILE.test(source[1])) return { kind: "other" };
  return {
    kind: "source",
    frame: {
      path,
      file: source[1],
      functionName: functionNameOf(functionName),
    },
  };
}

function captureStack(stackDepth: number): string {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = stackDepth;
  try {
    return new Error().stack ?? "";
  } finally {
    Error.stackTraceLimit = limit;
  }
}

function captureTestFrames(
  stackDepth: number,
  bundle: QueryPlanBundle | null,
): (FrameLocation | null)[] {
  return getCallSites(stackDepth, { sourceMap: false }).map((frame) =>
    locateSourceFrame(
      frame.scriptName,
      frame.lineNumber,
      frame.functionName || "<anonymous>",
      bundle,
    ),
  );
}

export function captureQueryCallSite(
  stackDepth: number,
  scope: QueryCallSiteScope,
): QueryCallSite {
  return collectSourceFrames(
    captureTestFrames(stackDepth, scope.bundle),
    scope,
  );
}

function sourceFrames(stack: string, scope: QueryCallSiteScope): QueryCallSite {
  return collectSourceFrames(
    stack
      .split("\n")
      .slice(1)
      .map((line) => locateFrame(line, scope.bundle)),
    scope,
  );
}

function collectSourceFrames(
  locations: readonly (FrameLocation | null)[],
  scope: QueryCallSiteScope,
): QueryCallSite {
  const frames: SourceFrame[] = [];
  let caller: string | null | undefined;
  for (const location of locations) {
    if (location === null || location.kind === "dependency") continue;
    if (
      location.kind === "other" ||
      !location.frame.path.startsWith(scope.root)
    ) {
      caller ??= null;
      continue;
    }
    const { file, functionName } = location.frame;
    if (PASS_THROUGH_FILES.has(file)) continue;
    frames.push(location.frame);
    if (caller === undefined) {
      caller = UNGUARDED_FILES.has(file) ? null : `${file}#${functionName}`;
    }
  }
  return { caller: caller ?? null, frames };
}

export function openQueryPlanAuditDatabase(path: string): Database.Database {
  const sqlite = new Database(path, { readonly: true, fileMustExist: true });
  registerHostPathSqlFunctions(sqlite);
  return sqlite;
}

export function allowlistKey(entry: {
  rule: QueryPlanRule;
  table: string;
  caller: string;
}): string {
  return `${entry.rule}\u0000${entry.table}\u0000${entry.caller}`;
}

function partialIndexLiterals(sqlite: Database.Database): Set<string> {
  const rows = sqlite
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE type = 'index' AND sql LIKE '% WHERE %'",
    )
    .all() as Array<{ sql: string }>;
  const literals = new Set<string>();
  for (const row of rows) {
    const predicate = row.sql.slice(row.sql.search(/ WHERE /i));
    for (const match of predicate.matchAll(/'((?:''|[^'])*)'/g)) {
      literals.add(match[1].replaceAll("''", "'"));
    }
  }
  return literals;
}

function planSignature(
  params: readonly unknown[],
  literals: ReadonlySet<string>,
): string {
  return params
    .map((param) =>
      typeof param === "string" && literals.has(param)
        ? `'${param}'`
        : typeof param,
    )
    .join(",");
}

function isParameterList(
  params: readonly unknown[],
): params is readonly QueryPlanParameter[] {
  return params.every(
    (param) =>
      param === null ||
      typeof param === "string" ||
      typeof param === "number" ||
      typeof param === "bigint" ||
      Buffer.isBuffer(param),
  );
}

export function createQueryPlanAuditor(
  options: QueryPlanAuditorOptions,
): QueryPlanAuditor {
  const allowed = new Set(QUERY_PLAN_ALLOWLIST.map(allowlistKey));
  const literals = partialIndexLiterals(options.auditDatabase);
  const audited = new Map<string, Map<string, Set<string>>>();
  const plans = new Map<
    string,
    Map<string, Omit<QueryPlanFindingReport, "caller" | "allowed">[]>
  >();
  function firstAudit(
    caller: string,
    source: string,
    params: readonly unknown[],
  ): boolean {
    let sources = audited.get(caller);
    if (sources === undefined) {
      sources = new Map();
      audited.set(caller, sources);
    }
    let signatures = sources.get(source);
    if (signatures === undefined) {
      signatures = new Set();
      sources.set(source, signatures);
    }
    const signature = planSignature(params, literals);
    if (signatures.has(signature)) return false;
    signatures.add(signature);
    return true;
  }

  function findings(sql: string, params: readonly unknown[]) {
    const result = auditQueryPlan(options.auditDatabase, sql, {
      largeTables: LARGE_TABLES,
      boundedKeyColumns: BOUNDED_KEY_COLUMNS,
      ...(isParameterList(params) ? { params } : {}),
    });
    if (result.status !== "audited") return [];
    return result.findings
      .filter((finding) => GUARDED_RULES.has(finding.rule))
      .map((finding) => ({
        ...finding,
        sql,
        plan: result.plan.map((step) => step.detail),
      }));
  }

  function report(
    results: Omit<QueryPlanFindingReport, "caller" | "allowed">[],
    caller: string,
  ) {
    for (const finding of results) {
      options.onFinding({
        ...finding,
        caller,
        allowed: allowed.has(
          allowlistKey({ rule: finding.rule, table: finding.table, caller }),
        ),
      });
    }
  }

  let queue: QueuedAudit[] = [];
  function enqueue(
    sql: string,
    caller: () => string | null,
    params: readonly unknown[],
  ) {
    queue.push({ sql, caller, params: [...params] });
    if (queue.length === 1) options.onQueued();
  }

  return {
    observe(source, params, caller) {
      if (!isExplainableStatement(source)) return;
      if (!firstAudit(caller, source, params)) return;
      enqueue(source, () => caller, params);
    },
    observeLazy(source, params, captureCaller) {
      if (!isExplainableStatement(source)) return;
      let signatures = plans.get(source);
      if (signatures === undefined) {
        signatures = new Map();
        plans.set(source, signatures);
      }
      const signature = planSignature(params, literals);
      let results = signatures.get(signature);
      if (results === undefined) {
        results = findings(source, params);
        signatures.set(signature, results);
      }
      if (results.length === 0) return;
      const caller = captureCaller();
      if (caller !== null && firstAudit(caller, source, params)) {
        report(results, caller);
      }
    },
    observeFirstExecution(source, params) {
      if (!isExplainableStatement(source)) return;
      if (!firstAudit("", source, params)) return;
      const stack = captureStack(FIRST_EXECUTION_STACK_DEPTH);
      enqueue(
        source,
        () => sourceFrames(stack, { root: "/", bundle: options.bundle }).caller,
        params,
      );
    },
    flush() {
      const pending = queue;
      queue = [];
      for (const entry of pending) {
        const caller = entry.caller();
        if (caller !== null) report(findings(entry.sql, entry.params), caller);
      }
    },
  };
}
