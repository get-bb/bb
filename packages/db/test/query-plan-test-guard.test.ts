import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const reproduction = `
import { readFileSync } from "node:fs";
const { createMigratedConnection } = await import("./src/testing.ts");
const { getThread } = await import("./src/data/threads.ts");
const { installTestQueryPlanGuard } = await import("./src/query-plan-test-guard.ts");
const db = createMigratedConnection();
const executedFunctionsPath = process.argv[1];
const guard = installTestQueryPlanGuard({ reportPath: null, executedFunctionsPath });
getThread(db, "thr_absent");
const violations = guard.takeViolations();
db.$client.close();
console.log(JSON.stringify({ violations, executed: readFileSync(executedFunctionsPath, "utf8") }));
`;

it.skipIf(process.platform === "win32")(
  "records executed query functions when function reporting is on",
  () => {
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
          join(directory, "executed.jsonl"),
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
      expect(observed.executed).toContain(
        "packages/db/src/data/threads.ts#getThread",
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
