import {
  chmod,
  mkdir,
  mkdtemp,
  opendir,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discoverRepos } from "./discover-repos.js";

const DAY_MS = 86_400_000;

describe("discoverRepos", () => {
  let home: string;

  const makeRepo = async (
    relativePath: string,
    options: { headAgeDays?: number; origin?: string } = {},
  ) => {
    const gitDir = join(home, relativePath, ".git");
    await mkdir(gitDir, { recursive: true });
    const headPath = join(gitDir, "HEAD");
    await writeFile(headPath, "ref: refs/heads/main\n");
    if (options.headAgeDays !== undefined) {
      const at = new Date(Date.now() - options.headAgeDays * DAY_MS);
      await utimes(headPath, at, at);
    }
    if (options.origin !== undefined) {
      await writeFile(
        join(gitDir, "config"),
        `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${options.origin}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch "main"]\n\tremote = origin\n`,
      );
    }
  };

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "bb-discover-"));
  });

  afterEach(async () => {
    await chmod(join(home, "Documents"), 0o755).catch(() => {});
    await rm(home, { recursive: true, force: true });
  });

  const run = (overrides: { sinceDays?: number; limit?: number } = {}) =>
    discoverRepos({
      maxDepth: 5,
      sinceDays: overrides.sinceDays ?? 3650,
      limit: overrides.limit ?? 50,
      home,
    });

  it("stops descending at a repo root so nested checkouts are not listed", async () => {
    await makeRepo("projects/app");
    await makeRepo("projects/app/vendor/inner");

    const { repos, truncated } = await run();

    expect(truncated).toBe(false);
    expect(repos.map((repo) => repo.path)).toEqual([
      join(home, "projects/app"),
    ]);
  });

  it("skips dot-directories, build directories, and scratch directories on the way down", async () => {
    await makeRepo("projects/app");
    await makeRepo(".nvm/versions/thing");
    await makeRepo("code/node_modules/pkg");
    await makeRepo("tmp/clone");
    await makeRepo("tmp-review/clone");
    await makeRepo("Downloads/sample");

    const { repos } = await run();

    expect(repos.map((repo) => repo.name)).toEqual(["app"]);
  });

  it("skips linked worktrees and submodules, whose .git is a file", async () => {
    await makeRepo("projects/app");
    await mkdir(join(home, "projects/linked"), { recursive: true });
    await writeFile(
      join(home, "projects/linked/.git"),
      "gitdir: /home/user/projects/app/.git/worktrees/linked\n",
    );

    const { repos } = await run();

    expect(repos.map((repo) => repo.name)).toEqual(["app"]);
  });

  it("keeps looking below a home folder that is itself a git repo", async () => {
    await mkdir(join(home, ".git"), { recursive: true });
    await writeFile(join(home, ".git", "HEAD"), "ref: refs/heads/main\n");
    await makeRepo("projects/app");
    await makeRepo("code/site");

    const { repos } = await run();

    expect(repos.map((repo) => repo.name).sort()).toEqual(["app", "site"]);
  });

  it("finds every repo in a directory wider than the open-directory limit", async () => {
    const names = Array.from({ length: 70 }, (_, index) => `repo-${index}`);
    await Promise.all(names.map((name) => makeRepo(`projects/${name}`)));

    const { repos, truncated } = await run({ limit: 200 });

    expect(truncated).toBe(false);
    expect(repos.map((repo) => repo.name).sort()).toEqual([...names].sort());
  });

  it("does not list repos deeper than maxDepth", async () => {
    await makeRepo("a/b/c/d/e/too-deep");
    await makeRepo("a/b/c/d/reachable");

    const { repos } = await run();

    expect(repos.map((repo) => repo.name)).toEqual(["reachable"]);
  });

  it("drops repos outside the recency window and orders the rest newest first", async () => {
    await makeRepo("projects/stale", { headAgeDays: 90 });
    await makeRepo("projects/older", { headAgeDays: 10 });
    await makeRepo("projects/newest", { headAgeDays: 1 });

    const { repos } = await run({ sinceDays: 30 });

    expect(repos.map((repo) => repo.name)).toEqual(["newest", "older"]);
  });

  it("uses the most recent of HEAD, index, and the HEAD reflog as activity", async () => {
    await makeRepo("projects/committed", { headAgeDays: 90 });
    await mkdir(join(home, "projects/committed/.git/logs"), {
      recursive: true,
    });
    await writeFile(join(home, "projects/committed/.git/logs/HEAD"), "");

    const { repos } = await run({ sinceDays: 30 });

    expect(repos.map((repo) => repo.name)).toEqual(["committed"]);
  });

  it("keeps only the newest repos when more than the limit are found", async () => {
    await makeRepo("projects/one", { headAgeDays: 3 });
    await makeRepo("projects/two", { headAgeDays: 2 });
    await makeRepo("projects/three", { headAgeDays: 1 });

    const { repos } = await run({ limit: 2 });

    expect(repos.map((repo) => repo.name)).toEqual(["three", "two"]);
  });

  it("reads the origin remote and reports null when there is none", async () => {
    await makeRepo("projects/with-remote", {
      headAgeDays: 1,
      origin: "git@github.com:example/with-remote.git",
    });
    await makeRepo("projects/local-only", { headAgeDays: 2 });

    const { repos } = await run();

    expect(repos.map((repo) => [repo.name, repo.originUrl])).toEqual([
      ["with-remote", "git@github.com:example/with-remote.git"],
      ["local-only", null],
    ]);
  });

  it("opens no folder for a scan that is already cancelled", async () => {
    await makeRepo("projects/app");
    const opened: string[] = [];

    await expect(
      discoverRepos({
        maxDepth: 5,
        sinceDays: 3650,
        limit: 50,
        home,
        openDirectory: async (path) => {
          opened.push(path);
          return opendir(path);
        },
        signal: AbortSignal.abort(),
      }),
    ).rejects.toMatchObject({ code: "cancelled" });
    expect(opened).toEqual([]);
  });

  it("reports truncated when the walk budget is already spent", async () => {
    await makeRepo("projects/app");

    const result = await discoverRepos({
      maxDepth: 5,
      sinceDays: 3650,
      limit: 50,
      home,
      walkBudgetMs: -1,
    });

    expect(result).toEqual({ repos: [], truncated: true, unreadableCount: 0 });
  });

  describe("while macOS is asking for access to Desktop or Documents", () => {
    const WALK_BUDGET_MS = 1_000;
    const PROMPT_ANSWER_MS = 1_500;

    const scan = (
      platform: NodeJS.Platform,
      delays: Record<string, number>,
    ) =>
      discoverRepos({
        maxDepth: 5,
        sinceDays: 3650,
        limit: 50,
        home,
        platform,
        walkBudgetMs: WALK_BUDGET_MS,
        openDirectory: async (path) => {
          const delay = delays[path];
          if (delay !== undefined) {
            await new Promise((resolve) => setTimeout(resolve, delay));
          }
          return opendir(path);
        },
      });

    const scanWithPendingPrompt = (platform: NodeJS.Platform) =>
      scan(platform, { [join(home, "Documents")]: PROMPT_ANSWER_MS });

    it("waits for the answer and scans the folder on macOS", async () => {
      await makeRepo("projects/app");
      await makeRepo("Documents/code/site");

      const { repos, truncated } = await scanWithPendingPrompt("darwin");

      expect(truncated).toBe(false);
      expect(repos.map((repo) => repo.name).sort()).toEqual(["app", "site"]);
    });

    it("counts the folder as unreadable when access is denied", async () => {
      await makeRepo("projects/app");
      await makeRepo("Documents/code/site");

      const result = await discoverRepos({
        maxDepth: 5,
        sinceDays: 3650,
        limit: 50,
        home,
        platform: "darwin",
        walkBudgetMs: WALK_BUDGET_MS,
        openDirectory: async (path) => {
          if (path === join(home, "Documents")) {
            await new Promise((resolve) =>
              setTimeout(resolve, PROMPT_ANSWER_MS),
            );
            throw Object.assign(new Error("denied"), { code: "EPERM" });
          }
          return opendir(path);
        },
      });

      expect(result.truncated).toBe(false);
      expect(result.unreadableCount).toBe(1);
      expect(result.repos.map((repo) => repo.name)).toEqual(["app"]);
    });

    it("stops waiting for the answer when its scan is cancelled", async () => {
      await makeRepo("Documents/code/site");
      const documents = join(home, "Documents");
      let documentOpens = 0;
      let showPrompt = () => {};
      const promptShown = new Promise<void>((resolve) => {
        showPrompt = resolve;
      });
      const openDirectory = async (path: string) => {
        if (path === documents && documentOpens++ === 0) {
          showPrompt();
          await new Promise((resolve) => setTimeout(resolve, PROMPT_ANSWER_MS));
        }
        return opendir(path);
      };
      const scanWith = (signal?: AbortSignal) =>
        discoverRepos({
          maxDepth: 5,
          sinceDays: 3650,
          limit: 50,
          home,
          platform: "darwin",
          walkBudgetMs: WALK_BUDGET_MS,
          openDirectory,
          ...(signal === undefined ? {} : { signal }),
        });
      const controller = new AbortController();
      const cancelled = scanWith(controller.signal);
      const waiting = scanWith();

      await promptShown;
      const cancelledAt = Date.now();
      controller.abort();

      await expect(cancelled).rejects.toMatchObject({ code: "cancelled" });
      expect(Date.now() - cancelledAt).toBeLessThan(PROMPT_ANSWER_MS / 2);
      const { repos } = await waiting;
      expect(repos.map((repo) => repo.name)).toEqual(["site"]);
    });

    it("opens the folder once while several scans wait for the answer", async () => {
      await makeRepo("Documents/code/site");
      const documents = join(home, "Documents");
      let pendingOpens = 0;
      let mostPendingOpens = 0;
      const scanOnce = () =>
        discoverRepos({
          maxDepth: 5,
          sinceDays: 3650,
          limit: 50,
          home,
          platform: "darwin",
          walkBudgetMs: WALK_BUDGET_MS,
          openDirectory: async (path) => {
            if (path !== documents) return opendir(path);
            pendingOpens += 1;
            mostPendingOpens = Math.max(mostPendingOpens, pendingOpens);
            await new Promise((resolve) =>
              setTimeout(resolve, PROMPT_ANSWER_MS),
            );
            pendingOpens -= 1;
            return opendir(path);
          },
        });

      const results = await Promise.all([scanOnce(), scanOnce()]);

      expect(mostPendingOpens).toBe(1);
      expect(
        results.map((result) => result.repos.map((repo) => repo.name)),
      ).toEqual([["site"], ["site"]]);
    });

    it("keeps the short budget for the same folder elsewhere", async () => {
      await makeRepo("projects/app");
      await makeRepo("Documents/code/site");

      const { repos, truncated } = await scanWithPendingPrompt("linux");

      expect(truncated).toBe(true);
      expect(repos.map((repo) => repo.name)).toEqual(["app"]);
    });

    it("gives the folder's contents only the normal budget once it opens", async () => {
      await makeRepo("projects/app");
      await makeRepo("Documents/code/site");

      const { repos, truncated } = await scan("darwin", {
        [join(home, "Documents", "code")]: PROMPT_ANSWER_MS,
      });

      expect(truncated).toBe(true);
      expect(repos.map((repo) => repo.name)).toEqual(["app"]);
    });
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "counts folders it is not allowed to read and keeps scanning the rest",
    async () => {
      await makeRepo("projects/app");
      await makeRepo("Documents/hidden");
      await chmod(join(home, "Documents"), 0o000);

      const { repos, truncated, unreadableCount } = await run();

      expect(truncated).toBe(false);
      expect(repos.map((repo) => repo.name)).toEqual(["app"]);
      expect(unreadableCount).toBe(1);
    },
  );
});
