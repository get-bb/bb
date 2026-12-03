import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  preferOutOfMemoryKill,
  workloadOomScoreAdj,
} from "../src/oom-score.js";

function readOwnOomScoreAdj(): number {
  return Number(readFileSync("/proc/self/oom_score_adj", "utf8"));
}

describe("workloadOomScoreAdj", () => {
  it.each([
    [-1_000, -500],
    [0, 500],
    [200, 700],
    [499, 999],
  ])("raises a bb at %i to %i", (ownScore, expected) => {
    expect(workloadOomScoreAdj(ownScore)).toBe(expected);
  });

  it.each([500, 700, 1_000])(
    "keeps a bb already ranked as a workload at %i instead of stacking another raise",
    (ownScore) => {
      expect(workloadOomScoreAdj(ownScore)).toBe(ownScore);
    },
  );
});

describe.runIf(process.platform === "linux")("preferOutOfMemoryKill", () => {
  it("ranks the child ahead of its parent for the out-of-memory killer", async () => {
    const child = spawn(
      process.execPath,
      [
        "-e",
        'process.stdin.once("data", () => process.stdout.write(require("node:fs").readFileSync("/proc/self/oom_score_adj", "utf8")));',
      ],
      { stdio: ["pipe", "pipe", "ignore"] },
    );
    onTestFinished(() => {
      child.kill("SIGKILL");
    });
    if (child.pid === undefined) throw new Error("child did not start");
    const reported = once(child.stdout, "data");

    preferOutOfMemoryKill(child.pid);
    child.stdin.write("report\n");

    expect(Number(String((await reported)[0]))).toBe(
      workloadOomScoreAdj(readOwnOomScoreAdj()),
    );
  });

  it("ignores a child that has already exited", async () => {
    const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    const pid = child.pid;
    await once(child, "exit");

    expect(() => preferOutOfMemoryKill(pid)).not.toThrow();
  });
});
