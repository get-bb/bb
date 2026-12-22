import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initRepo } from "@bb/test-helpers";
import { listWorkspacePaths } from "./file-list.js";
import { listHostPaths } from "./host-files.js";
import { runGit } from "bb-environment-provider-host/workspace-git";

const roots: string[] = [];

async function createRoot() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bb-workspace-paths-"));
  roots.push(root);
  return root;
}

async function write(root: string, file: string, content = "fixture") {
  await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await fs.writeFile(path.join(root, file), content);
}

function listingArgs(root: string) {
  return {
    root,
    includeFiles: true,
    includeDirectories: true,
    includeHidden: true,
    respectGitIgnore: true,
    excludeNames: [],
  };
}

function failDirectoryRead(directory: string, code: string) {
  const readDirectory = fs.readdir;
  return vi.spyOn(fs, "readdir").mockImplementation(async (...args) => {
    if (args[0] === directory) {
      throw Object.assign(new Error("read failed"), { code });
    }
    return readDirectory(...args);
  });
}

async function paths(root: string) {
  return (await listWorkspacePaths(listingArgs(root)))
    .map((entry) => entry.path)
    .sort();
}

afterEach(async () => {
  await Promise.all(
    roots
      .splice(0)
      .map((root) => fs.rm(root, { recursive: true, force: true })),
  );
});

describe("workspace path discovery", () => {
  it.each(["EPERM", "EACCES"])(
    "keeps searchable siblings when reading a subdirectory fails with %s",
    async (code) => {
      const root = await fs.realpath(await createRoot());
      await write(root, "blocked/target.txt");
      await write(root, "readable/target.txt");
      const readdir = failDirectoryRead(path.join(root, "blocked"), code);
      try {
        const result = await listHostPaths(
          {
            type: "host.list_paths",
            rootPaths: [root],
            followRootSymlink: false,
            includeFiles: true,
            includeDirectories: false,
            includeHidden: true,
            respectGitIgnore: false,
            excludeNames: [],
            query: "target.txt",
            limit: 10,
          },
          new AbortController().signal,
        );
        expect(result.paths.map((entry) => entry.path)).toEqual([
          "readable/target.txt",
        ]);
      } finally {
        readdir.mockRestore();
      }
    },
  );

  it.each([
    ["", "EACCES"],
    ["nested", "EIO"],
  ])("propagates errors reading %j with %s", async (directory, code) => {
    const root = await createRoot();
    await write(root, "nested/file.txt");
    const readdir = failDirectoryRead(path.join(root, directory), code);
    try {
      await expect(paths(root)).rejects.toMatchObject({ code });
    } finally {
      readdir.mockRestore();
    }
  });

  it("includes tracked and non-ignored untracked files while pruning Git-ignored trees", async () => {
    const fileNameBreak = process.platform === "win32" ? " " : "\n";
    const root = await createRoot();
    await initRepo(root, { commit: false });
    await write(root, ".github/workflows/ci.yml");
    await write(root, ".generated/tracked.txt");
    await runGit(["add", "."], { cwd: root });
    await write(
      root,
      ".gitignore",
      ".generated/\ncustom-cache/\n.state/*\n!.state/keep.txt\n",
    );
    await write(root, ".git/info/exclude", "local-output/\n");
    await write(root, ".generated/deep/ignored.txt");
    await write(root, "custom-cache/arbitrary-tool/ignored.txt");
    await write(root, "local-output/ignored.txt");
    await write(root, ".state/drop.txt");
    await write(root, ".state/keep.txt");
    await write(root, `src/new${fileNameBreak}file.ts`);
    await write(root, `src/ignored${fileNameBreak}file.log`);
    await write(root, "src/.gitignore", "*.log\n");
    await fs.mkdir(path.join(root, "empty"));
    await fs.symlink(
      `src/new${fileNameBreak}file.ts`,
      path.join(root, "link.ts"),
    );

    expect(await paths(root)).toEqual([
      ".generated",
      ".generated/tracked.txt",
      ".github",
      ".github/workflows",
      ".github/workflows/ci.yml",
      ".gitignore",
      ".state",
      ".state/keep.txt",
      "empty",
      "src",
      "src/.gitignore",
      `src/new${fileNameBreak}file.ts`,
    ]);
  });

  it("resolves ignore rules relative to a subdirectory and a linked worktree", async () => {
    const root = await createRoot();
    await initRepo(root, { commit: false });
    await write(root, ".gitignore", "/.sandboxes/\n*.log\n");
    await write(root, "src/README.md");
    await runGit(["add", "."], { cwd: root });
    await runGit(
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.test",
        "commit",
        "-m",
        "fixture",
      ],
      { cwd: root },
    );
    const worktree = path.join(root, ".sandboxes", "worker");
    await runGit(["worktree", "add", "--detach", worktree], { cwd: root });
    await write(worktree, "src/trace.log");
    await write(worktree, "src/new.ts");

    expect(await paths(root)).not.toContain(".sandboxes");
    expect(await paths(path.join(worktree, "src"))).toEqual([
      "README.md",
      "new.ts",
    ]);
    expect(await paths(worktree)).toContain("src/new.ts");
  });

  it("preserves filesystem listings without Git and when ignore filtering is disabled", async () => {
    const root = await createRoot();
    await write(root, ".gitignore", "output/\n");
    await write(root, "output/result.txt");
    await write(root, ".claude/settings.json");
    await write(root, ".claude/worktrees/worker/README.md");
    await write(root, "src/worktrees/index.ts");
    const args = { ...listingArgs(root), excludeNames: [".claude/worktrees"] };
    expect((await listWorkspacePaths(args)).map((entry) => entry.path)).toEqual(
      [
        ".claude",
        ".claude/settings.json",
        ".gitignore",
        "output",
        "output/result.txt",
        "src",
        "src/worktrees",
        "src/worktrees/index.ts",
      ],
    );
    await initRepo(root, { commit: false });
    expect(await paths(root)).not.toContain("output/result.txt");
    expect(
      (await listWorkspacePaths({ ...args, respectGitIgnore: false })).map(
        (entry) => entry.path,
      ),
    ).toContain("output/result.txt");
    expect(
      (await listWorkspacePaths({ ...args, includeHidden: false })).map(
        (entry) => entry.path,
      ),
    ).toEqual(["src", "src/worktrees", "src/worktrees/index.ts"]);
  });

  it("shares pending discovery but refreshes completed results and ignore rules", async () => {
    const root = await createRoot();
    await initRepo(root, { commit: false });
    await write(root, "first.txt");
    const args = listingArgs(root);
    const first = listWorkspacePaths(args);
    const second = listWorkspacePaths({ ...args, excludeNames: [] });
    expect(second).toBe(first);
    await first;
    await write(root, "second.txt");
    await write(root, ".gitignore", "first.txt\n");
    expect(await paths(root)).toEqual([".gitignore", "second.txt"]);

    const hidden = listWorkspacePaths(args);
    const visible = listWorkspacePaths({ ...args, includeHidden: false });
    expect((await hidden).map((entry) => entry.path)).toContain(".gitignore");
    expect((await visible).map((entry) => entry.path)).not.toContain(
      ".gitignore",
    );
  });

  it("reuses a slow listing and refreshes it in the background", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const root = await createRoot();
      await write(root, "first.txt");
      const slowListing = paths(root);
      vi.setSystemTime(Date.now() + 1_000);
      expect(await slowListing).toEqual(["first.txt"]);

      await write(root, "second.txt");
      expect(await paths(root)).toEqual(["first.txt"]);

      vi.setSystemTime(Date.now() + 2_000);
      expect(await paths(root)).toEqual(["first.txt"]);
      await vi.waitFor(async () => {
        expect(await paths(root)).toEqual(["first.txt", "second.txt"]);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("walks again once a cached slow listing expires", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const root = await createRoot();
      await write(root, "first.txt");
      const slowListing = paths(root);
      vi.setSystemTime(Date.now() + 1_000);
      expect(await slowListing).toEqual(["first.txt"]);

      await write(root, "second.txt");
      vi.setSystemTime(Date.now() + 30_000);
      expect(await paths(root)).toEqual(["first.txt", "second.txt"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retain failed discovery", async () => {
    const root = path.join(await createRoot(), "missing");
    await expect(listWorkspacePaths(listingArgs(root))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await write(root, "recovered.txt");
    expect(await paths(root)).toEqual(["recovered.txt"]);
  });

  it("ranks concurrent queries independently over the shared listing", async () => {
    const root = await createRoot();
    await initRepo(root, { commit: false });
    await write(root, "alpha.md");
    await write(root, "beta.md");
    const command = {
      type: "host.list_paths" as const,
      rootPaths: [root],
      followRootSymlink: false,
      includeFiles: true,
      includeDirectories: false,
      includeHidden: true,
      respectGitIgnore: true,
      excludeNames: [],
      limit: 1,
    };
    const signal = new AbortController().signal;
    const [alpha, beta] = await Promise.all([
      listHostPaths({ ...command, query: "alpha" }, signal),
      listHostPaths({ ...command, query: "beta" }, signal),
    ]);
    expect(alpha.paths.map((entry) => entry.path)).toEqual(["alpha.md"]);
    expect(beta.paths.map((entry) => entry.path)).toEqual(["beta.md"]);
  });

  it("ranks every root together under one limit and names each result's root", async () => {
    const main = await createRoot();
    const extra = await createRoot();
    await write(main, "docs/readme-notes.md");
    await write(main, "src/index.ts");
    await write(extra, "readme.md");
    await write(extra, "lib/readme.txt");
    const missing = path.join(extra, "does-not-exist");
    const result = await listHostPaths(
      {
        type: "host.list_paths",
        rootPaths: [main, missing, extra],
        followRootSymlink: false,
        query: "readme",
        includeFiles: true,
        includeDirectories: false,
        includeHidden: true,
        respectGitIgnore: false,
        excludeNames: [],
        limit: 2,
      },
      new AbortController().signal,
    );
    expect(result.truncated).toBe(true);
    expect(
      result.paths.map(({ path: entryPath, rootPath }) => ({
        path: entryPath,
        rootPath,
      })),
    ).toEqual([
      { path: "readme.md", rootPath: extra },
      { path: "lib/readme.txt", rootPath: extra },
    ]);
  });

  it("returns a file from every root that has it at the same relative path", async () => {
    const roots = [await createRoot(), await createRoot(), await createRoot()];
    for (const root of roots) await write(root, "README.md");
    const command = {
      type: "host.list_paths" as const,
      rootPaths: roots,
      followRootSymlink: false,
      includeFiles: true,
      includeDirectories: false,
      includeHidden: true,
      respectGitIgnore: false,
      excludeNames: [],
      limit: 10,
    };
    for (const query of ["readme", undefined]) {
      const result = await listHostPaths(
        { ...command, ...(query ? { query } : {}) },
        new AbortController().signal,
      );
      expect(
        result.paths.map(({ path: entryPath, rootPath }) => ({
          path: entryPath,
          rootPath,
        })),
      ).toEqual(roots.map((rootPath) => ({ path: "README.md", rootPath })));
    }
  });

  it("searches a symlinked root only when asked to follow it", async () => {
    const main = await createRoot();
    const target = await createRoot();
    await write(main, "notes.md");
    await write(target, "linked-notes.md");
    const link = path.join(await createRoot(), "linked");
    await fs.symlink(target, link);
    const command = {
      type: "host.list_paths" as const,
      rootPaths: [main, link],
      query: "notes",
      includeFiles: true,
      includeDirectories: false,
      includeHidden: true,
      respectGitIgnore: false,
      excludeNames: [],
      limit: 10,
    };

    const followed = await listHostPaths(
      { ...command, followRootSymlink: true },
      new AbortController().signal,
    );
    expect(
      followed.paths
        .map(({ path: entryPath, rootPath }) => ({ path: entryPath, rootPath }))
        .sort((left, right) => left.path.localeCompare(right.path)),
    ).toEqual([
      { path: "linked-notes.md", rootPath: link },
      { path: "notes.md", rootPath: main },
    ]);
    await expect(
      listHostPaths(
        { ...command, followRootSymlink: false },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "invalid_path" });
  });

  it("stops an unqueried listing after the limit with the same entries as a full walk", async () => {
    const root = await createRoot();
    for (const dir of ["a", "b", "c", "d"]) {
      await write(root, `${dir}/one.txt`);
      await write(root, `${dir}/nested/two.txt`);
    }
    const command = {
      type: "host.list_paths" as const,
      rootPaths: [root],
      followRootSymlink: false,
      includeFiles: true,
      includeDirectories: true,
      includeHidden: true,
      respectGitIgnore: false,
      excludeNames: [],
      limit: 5,
    };
    const signal = new AbortController().signal;
    const fullWalk = await listWorkspacePaths(listingArgs(root));
    const readdir = vi.spyOn(fs, "readdir");
    try {
      const result = await listHostPaths(command, signal);
      expect(result.truncated).toBe(true);
      expect(
        result.paths.map(({ kind, name, path }) => ({ kind, name, path })),
      ).toEqual(fullWalk.slice(0, 5));
      expect(readdir.mock.calls.length).toBeLessThan(5);
    } finally {
      readdir.mockRestore();
    }

    const exact = await listHostPaths(
      { ...command, limit: fullWalk.length },
      signal,
    );
    expect(exact.truncated).toBe(false);
    expect(exact.paths).toHaveLength(fullWalk.length);
  });

  it("skips excluded names at any depth and never lists .git", async () => {
    const root = await createRoot();
    await write(root, ".git/HEAD");
    await write(root, "node_modules/pkg/index.js");
    await write(root, "apps/web/.turbo/log");
    await write(root, "apps/web/.DS_Store");
    await write(root, "apps/web/index.ts");
    const listPaths = async (excludeNames: string[]) =>
      (
        await listWorkspacePaths({
          ...listingArgs(root),
          respectGitIgnore: false,
          excludeNames,
        })
      )
        .map((entry) => entry.path)
        .sort();

    expect(await listPaths(["node_modules", ".turbo", ".DS_Store"])).toEqual([
      "apps",
      "apps/web",
      "apps/web/index.ts",
    ]);
    expect(await listPaths([])).toEqual([
      "apps",
      "apps/web",
      "apps/web/.DS_Store",
      "apps/web/.turbo",
      "apps/web/.turbo/log",
      "apps/web/index.ts",
      "node_modules",
      "node_modules/pkg",
      "node_modules/pkg/index.js",
    ]);
  });

  it("keeps exclusions root-relative when nested directories share names", async () => {
    const root = await createRoot();
    await write(root, "app/src/ui/button.ts");
    await write(root, "other/src/ui/button.ts");
    await write(root, "other/src/ui/skip.ts");

    const paths = await listWorkspacePaths({
      ...listingArgs(root),
      respectGitIgnore: false,
      includeDirectories: false,
      excludeNames: ["app/src/ui", "other/src/ui/skip.ts"],
    });

    expect(paths).toEqual([
      { kind: "file", path: "other/src/ui/button.ts", name: "button.ts" },
    ]);
  });

  it("does not overflow the call stack merging a large subdirectory", async () => {
    const root = await createRoot();
    const nested = path.join(root, "many");
    await write(root, "many/seed.txt", "");
    const fileCount = 150_000;
    const readDirectory = fs.readdir;
    const readdir = vi
      .spyOn(fs, "readdir")
      .mockImplementation(async (...args) => {
        const entries = await readDirectory(...args);
        if (args[0] !== nested) return entries;
        const [seed] = entries;
        return Array.from(
          { length: fileCount },
          (_, index) =>
            new Proxy(seed, {
              get(target, property, receiver) {
                if (property === "name") return `f${index}.txt`;
                return Reflect.get(target, property, receiver);
              },
            }),
        );
      });
    try {
      const result = await listWorkspacePaths({
        ...listingArgs(root),
        includeDirectories: false,
        includeHidden: false,
        respectGitIgnore: false,
      });

      expect(result).toHaveLength(fileCount);
      expect(new Set(result.map((entry) => entry.path)).size).toBe(fileCount);
      expect(result[0]).toEqual({
        kind: "file",
        name: "f0.txt",
        path: "many/f0.txt",
      });
      expect(result.at(-1)).toEqual({
        kind: "file",
        name: "f149999.txt",
        path: "many/f149999.txt",
      });
    } finally {
      readdir.mockRestore();
    }
  });
});
