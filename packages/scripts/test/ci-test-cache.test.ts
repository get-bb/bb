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
      "--filter=@bb/app",
      "--filter=@bb/tunnel-contract",
      "--only",
      "--dry=json",
      "--cache=local:r",
      "--env-mode=strict",
    ],
    {
      cwd: repoRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        BB_CI_TEST_SHARD: shard,
        VITEST_MAX_WORKERS: workers,
      },
      timeout: 15_000,
    },
  );
  const plan: unknown = JSON.parse(output);
  if (
    !plan ||
    typeof plan !== "object" ||
    !("tasks" in plan) ||
    !Array.isArray(plan.tasks)
  ) {
    throw new Error("Turbo dry run did not return a task plan");
  }

  const hashes = new Map<string, string>();
  for (const task of plan.tasks as unknown[]) {
    if (
      !task ||
      typeof task !== "object" ||
      !("taskId" in task) ||
      typeof task.taskId !== "string" ||
      !("hash" in task) ||
      typeof task.hash !== "string"
    ) {
      throw new Error("Turbo dry run returned a task without a hash");
    }
    hashes.set(task.taskId, task.hash);
  }
  return hashes;
}

it("shares test cache keys across worker limits but not across app shards", () => {
  const baseline = testHashes("1", "1/2");
  expect(baseline.get("@bb/tunnel-contract#test")).toEqual(expect.any(String));
  expect(baseline.get("@bb/app#test")).toEqual(expect.any(String));
  expect(testHashes("3", "1/2")).toEqual(baseline);
  expect(testHashes("1", "2/2").get("@bb/app#test")).not.toBe(
    baseline.get("@bb/app#test"),
  );
}, 45_000);
