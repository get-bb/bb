import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  claudeJsonDirectory,
  cleanupClaudeJsonTempFiles,
  isProcessAlive,
  spawnClaudeProbeProcess,
} from "../claude-json-temp-cleanup.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bb-claude-probe-tmp-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe("claudeJsonDirectory", () => {
  it("resolves CLAUDE_CONFIG_DIR against cwd when set", () => {
    const cwd = path.resolve("/tmp/workspace");
    expect(
      claudeJsonDirectory({ CLAUDE_CONFIG_DIR: "/custom/claude" }, cwd),
    ).toBe(path.resolve("/custom/claude"));
    expect(claudeJsonDirectory({ CLAUDE_CONFIG_DIR: "profile" }, cwd)).toBe(
      path.resolve(cwd, "profile"),
    );
  });

  it("ignores blank CLAUDE_CONFIG_DIR and falls back to HOME or os.homedir", () => {
    const cwd = path.resolve("/tmp/workspace");
    expect(
      claudeJsonDirectory(
        { CLAUDE_CONFIG_DIR: "   ", HOME: "/tmp/alt-home" },
        cwd,
      ),
    ).toBe(path.resolve("/tmp/alt-home"));
    expect(claudeJsonDirectory({}, cwd)).toBe(os.homedir());
  });
});

describe("cleanupClaudeJsonTempFiles", () => {
  it("removes fresh temp files belonging to the exited probe pid while preserving real config files", async () => {
    const dir = await makeTempDir();
    const exitedPid = 502197;
    const now = Date.now();
    await fs.writeFile(path.join(dir, ".claude.json"), "{}");
    await fs.writeFile(path.join(dir, ".claude.json.backup"), "{}");
    await fs.writeFile(
      path.join(dir, `.claude.json.tmp.${exitedPid}.aa124898f08e`),
      "{}",
    );
    await fs.writeFile(
      path.join(dir, ".claude.json.tmp.502198.d2b2edba5a11"),
      "{}",
    );

    const removed = await cleanupClaudeJsonTempFiles({
      directory: dir,
      exitedPid,
      now,
      isPidAlive: () => false,
    });

    expect(removed).toBe(1);
    expect((await fs.readdir(dir)).sort()).toEqual([
      ".claude.json",
      ".claude.json.backup",
      ".claude.json.tmp.502198.d2b2edba5a11",
    ]);
  });

  it("removes stale dead-pid temp files and keeps live-pid files even when old", async () => {
    const dir = await makeTempDir();
    const now = Date.now();
    const oldTime = new Date(now - 10 * 60 * 1_000);
    const deadStale = path.join(dir, ".claude.json.tmp.999999.deadbeefcafe");
    const liveOld = path.join(
      dir,
      `.claude.json.tmp.${process.pid}.112233445566`,
    );
    await fs.writeFile(deadStale, "{}");
    await fs.writeFile(liveOld, "{}");
    await fs.utimes(deadStale, oldTime, oldTime);
    await fs.utimes(liveOld, oldTime, oldTime);

    const removed = await cleanupClaudeJsonTempFiles({
      directory: dir,
      now,
      isPidAlive: (pid) => (pid === process.pid ? isProcessAlive(pid) : false),
    });

    expect(removed).toBe(1);
    expect(await fs.readdir(dir)).toEqual([
      `.claude.json.tmp.${process.pid}.112233445566`,
    ]);
  });

  it("never deletes symlinks or fails on missing directories", async () => {
    const dir = await makeTempDir();
    const target = path.join(dir, "keep.txt");
    const link = path.join(dir, ".claude.json.tmp.502197.aa124898f08e");
    await fs.writeFile(target, "keep");
    await fs.symlink(target, link);

    const removed = await cleanupClaudeJsonTempFiles({
      directory: dir,
      exitedPid: 502197,
      isPidAlive: () => false,
    });

    expect(removed).toBe(0);
    expect((await fs.readdir(dir)).sort()).toEqual([
      ".claude.json.tmp.502197.aa124898f08e",
      "keep.txt",
    ]);
    expect(
      await cleanupClaudeJsonTempFiles({
        directory: path.join(dir, "missing"),
        exitedPid: 502197,
      }),
    ).toBe(0);
  });
});

describe("spawnClaudeProbeProcess", () => {
  it.each(["CLAUDE_CONFIG_DIR", "HOME"] as const)(
    "removes a probe child's leaked .claude.json.tmp file after exit when resolved via %s",
    async (envKey) => {
      const dir = await makeTempDir();
      const script = [
        'const fs = require("node:fs");',
        'const path = require("node:path");',
        `const dir = process.env.${envKey};`,
        'fs.writeFileSync(path.join(dir, ".claude.json"), "{}");',
        'fs.writeFileSync(path.join(dir, `.claude.json.tmp.${process.pid}.aa124898f08e`), "{}");',
      ].join("\n");

      let cleanupPromise: Promise<number> | undefined;
      const exited = new Promise<void>((resolve, reject) => {
        const child = spawnClaudeProbeProcess({
          fallbackCwd: dir,
          spawnOptions: {
            command: process.execPath,
            args: ["-e", script],
            cwd: dir,
            env: {
              ...process.env,
              CLAUDE_CONFIG_DIR: envKey === "CLAUDE_CONFIG_DIR" ? dir : "",
              HOME: dir,
              USERPROFILE: dir,
            },
            signal: new AbortController().signal,
          },
          onCleanup: (promise) => {
            cleanupPromise = promise;
          },
        });
        child.once("error", reject);
        child.once("exit", () => resolve());
      });

      await exited;
      expect(cleanupPromise).toBeDefined();
      expect(await cleanupPromise).toBe(1);
      expect(await fs.readdir(dir)).toEqual([".claude.json"]);
    },
  );
});
