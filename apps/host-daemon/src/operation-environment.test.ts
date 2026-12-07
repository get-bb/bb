import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { operationEnvironment } from "./operation-environment.js";

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("operation environment", () => {
  it("resolves server-relative values without mutating the daemon environment", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "bb-op-env-"));
    tempDirs.push(dataDir);
    const base = { BB_SERVER_URL: "https://server.example" };
    expect(
      operationEnvironment(
        [
          {
            name: "GH_TOKEN",
            value: "secret",
            source: { core: "machine-git" },
            reason: "Git",
            recordValue: false,
          },
          {
            name: "PROXY",
            value: { serverPath: "/proxy" },
            source: { core: "machine-git" },
            reason: "Proxy",
            recordValue: false,
          },
        ],
        base,
        { dataDir },
      ),
    ).toEqual({
      ...base,
      GH_TOKEN: "secret",
      PROXY: "https://server.example/proxy",
    });
    expect(base).not.toHaveProperty("GH_TOKEN");
  });

  it("materializes gitSystemConfig as a fallback that preserves system, global, and repo config", () => {
    const root = mkdtempSync(join(tmpdir(), "bb-git-sys-cfg-"));
    tempDirs.push(root);
    const dataDir = join(root, "data");
    const home = join(root, "home");
    const repoUnconfigured = join(root, "repo-unconfigured");
    const repoLocal = join(root, "repo-local");
    const repoGlobal = join(root, "repo-global");
    const repoPartial = join(root, "repo-partial");
    const baseSystem = join(root, "base-system.gitconfig");
    const globalConfig = join(home, "gitconfig");
    writeFileSync(baseSystem, "[core]\n\tautocrlf = input\n");

    const entries = [
      {
        name: "GIT_CONFIG_SYSTEM",
        value: {
          gitSystemConfig: {
            userName: "fallback-user",
            userEmail: "fallback@example.invalid",
          },
        },
        source: { core: "machine-git" as const },
        reason: "Fallback Git commit identity",
        recordValue: false,
      },
    ];
    const baseEnv = {
      ...process.env,
      HOME: home,
      GIT_CONFIG_SYSTEM: baseSystem,
      GIT_CONFIG_GLOBAL: globalConfig,
    };
    const env = operationEnvironment(entries, baseEnv, { dataDir });

    const commitAndReadIdent = (repoPath: string): string => {
      writeFileSync(join(repoPath, "file.txt"), "x\n");
      execFileSync("git", ["add", "."], { cwd: repoPath, env });
      execFileSync("git", ["commit", "-q", "-m", "test"], {
        cwd: repoPath,
        env,
      });
      return execFileSync(
        "git",
        ["log", "-1", "--format=%an <%ae> / %cn <%ce>"],
        { cwd: repoPath, env, encoding: "utf8" },
      ).trim();
    };

    execFileSync("git", ["init", "-q", repoUnconfigured], { env });
    expect(
      execFileSync("git", ["config", "--get", "core.autocrlf"], {
        cwd: repoUnconfigured,
        env,
        encoding: "utf8",
      }).trim(),
    ).toBe("input");
    expect(commitAndReadIdent(repoUnconfigured)).toBe(
      "fallback-user <fallback@example.invalid> / fallback-user <fallback@example.invalid>",
    );

    execFileSync("git", ["init", "-q", repoLocal], { env });
    execFileSync("git", ["config", "user.name", "Repo Bot"], {
      cwd: repoLocal,
      env,
    });
    execFileSync("git", ["config", "user.email", "bot@example.invalid"], {
      cwd: repoLocal,
      env,
    });
    expect(commitAndReadIdent(repoLocal)).toBe(
      "Repo Bot <bot@example.invalid> / Repo Bot <bot@example.invalid>",
    );

    execFileSync("git", ["init", "-q", repoPartial], { env });
    execFileSync("git", ["config", "user.name", "Only Name"], {
      cwd: repoPartial,
      env,
    });
    expect(commitAndReadIdent(repoPartial)).toBe(
      "Only Name <fallback@example.invalid> / Only Name <fallback@example.invalid>",
    );

    mkdirSync(home, { recursive: true });
    writeFileSync(
      globalConfig,
      "[user]\n\tname = Global User\n\temail = global@example.invalid\n",
    );
    execFileSync("git", ["init", "-q", repoGlobal], { env });
    expect(commitAndReadIdent(repoGlobal)).toBe(
      "Global User <global@example.invalid> / Global User <global@example.invalid>",
    );

    writeFileSync(
      baseSystem,
      "[core]\n\tautocrlf = input\n[user]\n\tname = System Name\n",
    );
    const envWithSystemUser = operationEnvironment(
      entries,
      { ...baseEnv, GIT_CONFIG_GLOBAL: join(root, "no-global") },
      { dataDir },
    );
    expect(
      execFileSync("git", ["var", "GIT_AUTHOR_IDENT"], {
        cwd: repoUnconfigured,
        env: envWithSystemUser,
        encoding: "utf8",
      }),
    ).toMatch(/^System Name <fallback@example\.invalid> /u);

    const chainedEnv = operationEnvironment(
      entries,
      { ...baseEnv, GIT_CONFIG_SYSTEM: env.GIT_CONFIG_SYSTEM },
      { dataDir },
    );
    expect(readFileSync(chainedEnv.GIT_CONFIG_SYSTEM!, "utf8")).not.toContain(
      env.GIT_CONFIG_SYSTEM!,
    );
    expect(
      execFileSync("git", ["var", "GIT_AUTHOR_IDENT"], {
        cwd: repoUnconfigured,
        env: { ...chainedEnv, GIT_CONFIG_GLOBAL: join(root, "no-global") },
        encoding: "utf8",
      }),
    ).toMatch(/^fallback-user <fallback@example\.invalid> /u);
  });
});
