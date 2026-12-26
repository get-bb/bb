import { build } from "esbuild";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import type { DbConnection } from "../src/connection.js";
import {
  createQueryPlanAuditor,
  type QueryPlanFindingReport,
} from "../src/query-plan-guard.js";
import { createMigratedConnection } from "../src/testing.js";

type LatestEventOfTypes = (db: DbConnection, threadId: string) => unknown;

const requireOutsideVitest = createRequire(import.meta.url);

async function bundleLatestEventQuery(
  root: string,
): Promise<LatestEventOfTypes> {
  const sourceDir = join(root, "apps/demo/src");
  mkdirSync(sourceDir, { recursive: true });
  writeFileSync(
    join(sourceDir, "latest-event.ts"),
    `export function latestEventOfTypes(db, threadId) {
  return db.$client
    .prepare("select id from events where thread_id = ? and type in (?, ?) order by sequence desc limit 1")
    .get(threadId, "turn/completed", "turn/failed");
}
`,
  );
  const outfile = join(root, "apps/demo/dist/index.cjs");
  await build({
    absWorkingDir: join(root, "apps/demo"),
    bundle: true,
    entryPoints: [join(sourceDir, "latest-event.ts")],
    format: "cjs",
    outfile,
    platform: "node",
  });
  const bundle: { latestEventOfTypes: LatestEventOfTypes } =
    requireOutsideVitest(outfile);
  return bundle.latestEventOfTypes;
}

describe("query plan auditor", () => {
  it("caches plans by bound partial-index values without capturing clean callers", () => {
    const auditDatabase = createMigratedConnection().$client;
    const findings: QueryPlanFindingReport[] = [];
    const auditor = createQueryPlanAuditor({
      auditDatabase,
      bundle: null,
      onFinding: (finding) => findings.push(finding),
      onQueued: () => {
        throw new Error("Lazy audits must be synchronous");
      },
    });
    const prepare = vi.spyOn(auditDatabase, "prepare");
    const capture = vi.fn(
      () => "packages/db/src/data/events.ts#unallowedQuery",
    );
    const sql =
      "select id from events where type = ? and provider_thread_id = ? limit 1";
    try {
      auditor.observeLazy(sql, ["thread/identity", "provider_a"], capture);
      const prepared = prepare.mock.calls.length;
      auditor.observeLazy(sql, ["thread/identity", "provider_b"], capture);
      expect(prepare.mock.calls).toHaveLength(prepared);
      expect(capture).not.toHaveBeenCalled();
      expect(findings).toEqual([]);
      auditor.observeLazy(sql, ["turn/started", "provider_a"], capture);
      expect(findings).toEqual([
        expect.objectContaining({ rule: "full-scan", allowed: false }),
      ]);
      const dirtyPrepared = prepare.mock.calls.length;
      auditor.observeLazy(sql, ["turn/started", "provider_b"], capture);
      expect(prepare.mock.calls).toHaveLength(dirtyPrepared);
      expect(findings).toHaveLength(1);
    } finally {
      prepare.mockRestore();
      auditDatabase.close();
    }
  });

  it("keeps cached dirty plans scoped to each caller's allowlist entry", () => {
    const auditDatabase = createMigratedConnection().$client;
    const findings: QueryPlanFindingReport[] = [];
    const auditor = createQueryPlanAuditor({
      auditDatabase,
      bundle: null,
      onFinding: (finding) => findings.push(finding),
      onQueued: () => {
        throw new Error("Lazy audits must be synchronous");
      },
    });
    const sql =
      "select id from events where thread_id = ? and type in (?, ?) order by sequence desc limit 1";
    const params = ["thr_1", "turn/completed", "turn/failed"];
    try {
      auditor.observeLazy(sql, params, () => null);
      auditor.observeLazy(
        sql,
        params,
        () => "packages/db/src/data/events.ts#isStoredTurnMainRunIdle",
      );
      auditor.observeLazy(
        sql,
        params,
        () => "packages/db/src/data/events.ts#unallowedQuery",
      );
      auditor.observeLazy(
        sql,
        params,
        () => "packages/db/src/data/events.ts#unallowedQuery",
      );
      expect(findings).toEqual([
        expect.objectContaining({ rule: "weaker-index", allowed: true }),
        expect.objectContaining({ rule: "weaker-index", allowed: false }),
      ]);
    } finally {
      auditDatabase.close();
    }
  });

  it.skipIf(process.platform === "win32")(
    "attributes a method's query in a plugin without a src folder",
    () => {
      const root = realpathSync(
        mkdtempSync(join(tmpdir(), "bb-query-plan-guard-")),
      );
      const file = join(root, "plugins/demo/store.cjs");
      mkdirSync(join(root, "plugins/demo"), { recursive: true });
      writeFileSync(
        file,
        `exports.Store = class Store {
  constructor(db) { this.db = db; }
  all() { return this.db.$client.prepare("select id from events").all(); }
};
`,
      );
      const auditDatabase = createMigratedConnection().$client;
      const findings: QueryPlanFindingReport[] = [];
      const auditor = createQueryPlanAuditor({
        auditDatabase,
        bundle: null,
        onFinding: (finding) => findings.push(finding),
        onQueued: () => {},
      });
      const db = createMigratedConnection({ queryPlanObserver: () => auditor });
      try {
        const { Store } = requireOutsideVitest(file);
        new Store(db).all();
        auditor.flush();
        expect(findings).toEqual([
          expect.objectContaining({
            rule: "full-scan",
            table: "events",
            caller: "plugins/demo/store.cjs#all",
          }),
        ]);
      } finally {
        db.$client.close();
        auditDatabase.close();
        rmSync(root, { force: true, recursive: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "audits a bundled query after it returns and attributes it to its source module",
    async () => {
      const root = realpathSync(
        mkdtempSync(join(tmpdir(), "bb-query-plan-guard-")),
      );
      const auditDatabase = createMigratedConnection().$client;
      const findings: QueryPlanFindingReport[] = [];
      let queued = 0;
      const auditor = createQueryPlanAuditor({
        auditDatabase,
        bundle: {
          directory: join(root, "apps/demo/dist"),
          packagePath: "apps/demo",
        },
        onFinding: (finding) => findings.push(finding),
        onQueued: () => {
          queued += 1;
        },
      });
      const db = createMigratedConnection({ queryPlanObserver: () => auditor });
      try {
        const latestEventOfTypes = await bundleLatestEventQuery(root);

        latestEventOfTypes(db, "thr_1");
        latestEventOfTypes(db, "thr_2");
        expect(queued).toBe(1);
        expect(findings).toEqual([]);

        auditor.flush();
        expect(findings).toEqual([
          expect.objectContaining({
            rule: "weaker-index",
            table: "events",
            caller: "apps/demo/src/latest-event.ts#latestEventOfTypes",
            allowed: false,
          }),
        ]);
      } finally {
        db.$client.close();
        auditDatabase.close();
        rmSync(root, { force: true, recursive: true });
      }
    },
  );
});
