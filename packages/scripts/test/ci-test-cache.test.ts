import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const turbo = createRequire(import.meta.url).resolve("turbo/bin/turbo");

function testHashes(
  cwd: string,
  workers: string,
  shard: string,
): Map<string, string> {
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
      cwd,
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
  // Other Turbo tasks can create files between dry runs in the live workspace.
  // Only package discovery and task configuration matter for this comparison.
  const workspace = mkdtempSync(join(tmpdir(), "bb-test-hashes-"));
  onTestFinished(() => rmSync(workspace, { recursive: true, force: true }));
  const files = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      "package.json",
      "*/package.json",
      "turbo.json",
      "*/turbo.json",
      "pnpm-workspace.yaml",
      "pnpm-lock.yaml",
      ".gitattributes",
    ],
    { cwd: repoRoot, encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);
  for (const file of files) {
    const target = join(workspace, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(repoRoot, file), target);
  }
  const baseline = testHashes(workspace, "1", "1/2");
  expect(baseline.get("@bb/app#test")).toEqual(expect.any(String));
  expect(testHashes(workspace, "3", "1/2")).toEqual(baseline);
  expect(testHashes(workspace, "1", "2/2").get("@bb/app#test")).not.toBe(
    baseline.get("@bb/app#test"),
  );
}, 45_000);
