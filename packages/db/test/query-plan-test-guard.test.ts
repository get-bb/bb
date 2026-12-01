import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const reproduction = `
import { existsSync, readFileSync } from "node:fs";
const { createMigratedConnection } = await import("./src/testing.ts");
const { getThread } = await import("./src/data/threads.ts");
const { isThreadQueueAutoSendPaused } = await import("./src/data/queued-thread-messages.ts");
const { installTestQueryPlanGuard } = await import("./src/query-plan-test-guard.ts");
const [mode, path] = process.argv.slice(1);
const db = createMigratedConnection();
const guard = installTestQueryPlanGuard({
  reportPath: mode === "report" ? path : null,
  executedFunctionsPath: mode === "executed" ? path : null,
});
getThread(db, "thr_absent");
isThreadQueueAutoSendPaused(db, "thr_absent");
isThreadQueueAutoSendPaused(db, "thr_absent");
const violations = guard.takeViolations();
db.$client.close();
const rows = mode === "lazy" || !existsSync(path)
  ? []
  : readFileSync(path, "utf8").split("\\n").filter(Boolean).map((line) => JSON.parse(line));
console.log(JSON.stringify({ violations, rows }));
`;

type GuardMode = "lazy" | "executed" | "report";

interface GuardRun {
  violations: Array<{ caller: string }>;
  rows: Array<
    | { kind: "finding"; caller: string; allowed: boolean }
    | { kind: "executed"; functions: string[] }
  >;
}

const QUEUED = "packages/db/src/data/queued-thread-messages.ts";

function runGuard(mode: GuardMode): GuardRun {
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
        mode,
        join(directory, "guard.jsonl"),
      ],
      {
        cwd: fileURLToPath(new URL("../", import.meta.url)),
        encoding: "utf8",
        timeout: 15_000,
      },
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    return JSON.parse(result.stdout) as GuardRun;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform === "win32")("test query plan guard", () => {
  it("names the function that runs a cached statement in every mode", () => {
    const lazy = runGuard("lazy");
    const executed = runGuard("executed");
    const report = runGuard("report");

    expect(lazy.violations).toEqual([]);
    expect(executed.violations).toEqual([]);
    const findings = report.rows.filter((row) => row.kind === "finding");
    expect(findings.length).toBeGreaterThan(0);
    expect(
      new Set(findings.map((row) => `${row.caller} allowed=${row.allowed}`)),
    ).toEqual(new Set([`${QUEUED}#isThreadQueueAutoSendPaused allowed=true`]));
    expect(
      executed.rows.flatMap((row) =>
        row.kind === "executed" ? row.functions : [],
      ),
    ).toEqual(
      expect.arrayContaining([
        "packages/db/src/data/threads.ts#getThread",
        `${QUEUED}#isThreadQueueAutoSendPaused`,
      ]),
    );
  });
});
