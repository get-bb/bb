import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const turbo = createRequire(import.meta.url).resolve("turbo/bin/turbo");

function testHashes(workers: string, shard: string): Map<string, string> {
  const output = execFileSync(
    process.execPath,
    [
      turbo,
      "run",
      "test",
      "--only",
      "--dry=json",
      "--cache=local:r",
      "--env-mode=strict",
    ],
    {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        BB_CI_TEST_SHARD: shard,
        VITEST_MAX_WORKERS: workers,
      },
      timeout: 15_000,
    },
  );
  const plan: { tasks: Array<{ taskId: string; hash: string }> } =
    JSON.parse(output);
  return new Map(plan.tasks.map((task) => [task.taskId, task.hash]));
}

it("shares every test cache key across worker limits but not app test keys across shards", () => {
  const baseline = testHashes("1", "1/2");
  expect(baseline.get("@bb/app#test")).toEqual(expect.any(String));
  expect(testHashes("3", "1/2")).toEqual(baseline);
  expect(testHashes("1", "2/2").get("@bb/app#test")).not.toBe(
    baseline.get("@bb/app#test"),
  );
}, 45_000);
