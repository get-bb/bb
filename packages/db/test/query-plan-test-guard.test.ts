import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const reproduction = `
import { createRequire, syncBuiltinESMExports } from "node:module";
import { readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const util = require("node:util");
const originalGetCallSites = util.getCallSites;
let captures = 0;
util.getCallSites = (...args) => {
  captures += 1;
  return originalGetCallSites(...args);
};
syncBuiltinESMExports();
const { createMigratedConnection } = await import("./src/testing.ts");
const { getThread } = await import("./src/data/threads.ts");
const { installTestQueryPlanGuard } = await import("./src/query-plan-test-guard.ts");
const db = createMigratedConnection();
const executedFunctionsPath = process.argv[1] === "off" ? null : process.argv[1];
const guard = installTestQueryPlanGuard({ reportPath: null, executedFunctionsPath });
captures = 0;
for (let index = 0; index < 32; index += 1) {
  db.$client.prepare("PRAGMA user_version").get();
}
const nonExplainableCaptures = captures;
captures = 0;
for (let index = 0; index < 32; index += 1) {
  getThread(db, "thr_absent");
}
const cleanCaptures = captures;
const violations = guard.takeViolations();
const executed = executedFunctionsPath === null ? "" : readFileSync(executedFunctionsPath, "utf8");
db.$client.close();
console.log(JSON.stringify({ nonExplainableCaptures, cleanCaptures, violations, executed }));
`;

it.skipIf(process.platform === "win32").each([false, true])(
  "avoids unnecessary call stacks while preserving query-function reporting (reporting: %s)",
  (reporting) => {
    const directory = mkdtempSync(join(tmpdir(), "bb-query-guard-"));
    try {
      const result = spawnSync(
        process.execPath,
        [
          "--conditions=source",
          "--import",
          "tsx",
          "--input-type=module",
          "-e",
          reproduction,
          reporting ? join(directory, "executed.jsonl") : "off",
        ],
        {
          cwd: fileURLToPath(new URL("../", import.meta.url)),
          encoding: "utf8",
          timeout: 15_000,
        },
      );
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      const observed = JSON.parse(result.stdout);
      expect(observed.violations).toEqual([]);
      if (reporting) {
        expect(observed.executed).toContain(
          "packages/db/src/data/threads.ts#getThread",
        );
        expect(observed.cleanCaptures).toBeGreaterThan(0);
      } else {
        expect(observed).toMatchObject({
          nonExplainableCaptures: 0,
          cleanCaptures: 0,
          executed: "",
        });
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
