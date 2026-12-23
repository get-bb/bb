import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createDeferredPromise } from "@bb/test-helpers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findGitRepos } from "./find-git-repos.js";

let root: string;

function initRepo(repoPath: string): void {
  mkdirSync(repoPath, { recursive: true });
  execFileSync("git", ["init", "-q", repoPath]);
}

function found(...repoPaths: string[]) {
  return repoPaths.map((repoPath) => ({ path: repoPath, gitRoot: repoPath }));
}

function find(folderPaths: string[], maxDepth = 2, maxRepos = 64) {
  return findGitRepos({
    type: "host.find_git_repos",
    folderPaths,
    maxDepth,
    maxRepos,
  });
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "bb-find-git-repos-")));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("findGitRepos", () => {
  it("returns partial results without starting more reads of a stalled directory", async () => {
    const repo = path.join(root, "api");
    const blocked = path.join(root, "group");
    initRepo(repo);
    initRepo(path.join(blocked, "web"));
    const resume = createDeferredPromise<void>();
    const read = fs.readdir;
    let starts = 0;
    const spy = vi
      .spyOn(fs, "readdir")
      .mockImplementation(async (dir, options) => {
        if (dir === blocked) {
          starts++;
          await resume.promise;
        }
        return read(dir, options);
      });
    const scans = Promise.all(Array.from({ length: 4 }, () => find([root])));
    try {
      const result = await Promise.race([
        scans,
        delay(5000, null, { ref: false }),
      ]);
      expect(starts).toBe(1);
      expect(result).not.toBeNull();
      for (const scan of result ?? []) {
        expect(scan.folders[0]).toMatchObject({
          repos: found(repo),
          truncated: true,
        });
      }
      expect((await find([root])).folders[0]?.truncated).toBe(true);
      expect(starts).toBe(1);
    } finally {
      resume.resolve();
      await scans;
      spy.mockRestore();
    }
    await vi.waitFor(async () => {
      expect((await find([root])).folders[0]).toMatchObject({
        repos: found(repo, path.join(blocked, "web")),
        truncated: false,
      });
    });
  });

  it("leaves workers free across different folders without dropping queued listings", async () => {
    const folders = ["one", "two", "three", "four"].map((name) =>
      path.join(root, name),
    );
    for (const folder of folders) initRepo(path.join(folder, "api"));
    const read = fs.readdir;
    let active = 0;
    let peak = 0;
    const spy = vi
      .spyOn(fs, "readdir")
      .mockImplementation(async (dir, options) => {
        active++;
        peak = Math.max(peak, active);
        try {
          await delay(100);
          return await read(dir, options);
        } finally {
          active--;
        }
      });
    try {
      const result = await find(folders);
      expect(peak).toBeLessThan(4);
      expect(result.folders.map((folder) => folder.repos)).toEqual(
        folders.map((folder) => found(path.join(folder, "api"))),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("finds repos inside a plain folder, stops at each repo and skips hidden and dependency folders", async () => {
    initRepo(path.join(root, "api"));
    initRepo(path.join(root, "api", "packages", "nested"));
    initRepo(path.join(root, "group", "web"));
    initRepo(path.join(root, "deep", "a", "b"));
    initRepo(path.join(root, "node_modules", "dep"));
    initRepo(path.join(root, ".cache", "hidden"));
    symlinkSync(path.join(root, "api"), path.join(root, "api-link"));

    const { folders } = await find([root]);

    expect(folders).toEqual([
      {
        path: root,
        exists: true,
        gitRoot: null,
        repos: found(path.join(root, "api"), path.join(root, "group", "web")),
        truncated: false,
      },
    ]);
  });

  it("reports the repo top level for a folder inside a repo and does not look inside it", async () => {
    initRepo(path.join(root, "mono"));
    initRepo(path.join(root, "mono", "packages", "app", "vendored"));
    const subfolder = path.join(root, "mono", "packages", "app");

    const { folders } = await find([subfolder, path.join(root, "missing")]);

    expect(folders).toEqual([
      {
        path: subfolder,
        exists: true,
        gitRoot: path.join(root, "mono"),
        repos: [],
        truncated: false,
      },
      {
        path: path.join(root, "missing"),
        exists: false,
        gitRoot: null,
        repos: [],
        truncated: false,
      },
    ]);
  });

  it("counts linked worktrees as repos and stops at maxRepos", async () => {
    const main = path.join(root, "main");
    initRepo(main);
    execFileSync("git", [
      "-C",
      main,
      "-c",
      "user.email=a@b",
      "-c",
      "user.name=t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "init",
    ]);
    const workspace = path.join(root, "workspace");
    mkdirSync(workspace);
    execFileSync("git", [
      "-C",
      main,
      "worktree",
      "add",
      "-q",
      path.join(workspace, "one"),
    ]);
    execFileSync("git", [
      "-C",
      main,
      "worktree",
      "add",
      "-q",
      path.join(workspace, "two"),
    ]);

    expect((await find([workspace])).folders[0]).toMatchObject({
      repos: found(path.join(workspace, "one"), path.join(workspace, "two")),
      truncated: false,
    });
    expect((await find([workspace], 2, 1)).folders[0]).toMatchObject({
      repos: found(path.join(workspace, "one")),
      truncated: true,
    });
  });

  it("reports a repo found through a symlinked folder at the same git root as the repo itself", async () => {
    const realFolder = path.join(root, "real");
    initRepo(path.join(realFolder, "api"));
    const linkedFolder = path.join(root, "linked");
    symlinkSync(realFolder, linkedFolder);

    const { folders } = await find([
      linkedFolder,
      path.join(linkedFolder, "api"),
    ]);

    expect(folders.map(({ repos, gitRoot }) => ({ repos, gitRoot }))).toEqual([
      {
        repos: [
          {
            path: path.join(linkedFolder, "api"),
            gitRoot: path.join(realFolder, "api"),
          },
        ],
        gitRoot: null,
      },
      { repos: [], gitRoot: path.join(realFolder, "api") },
    ]);
  });
});
