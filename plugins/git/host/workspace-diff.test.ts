import { tmpdir } from "node:os";
import fs from "node:fs/promises";
import path from "node:path";
import { initRepo } from "@bb/test-helpers";
import { describe, expect, it, vi, type TestContext } from "vitest";
import { WorkspaceReads } from "./workspace-reads.js";
import type { RawDiffFileStat, WorkspaceDiffTarget } from "../contract.js";
import { runGit } from "bb-environment-provider-host/workspace-git";

const UNLIMITED_DIFF = {
  maxDiffBytes: 64 * 1024 * 1024,
  maxFileListBytes: 64 * 1024 * 1024,
  maxUntrackedFiles: 100_000,
};

let freshReads = 0;
function fresh() {
  freshReads += 1;
  return { work: `work-${freshReads}`, refs: `refs-${freshReads}` };
}

async function makeTempDir(
  onTestFinished: TestContext["onTestFinished"],
  prefix: string,
): Promise<string> {
  const directory = await fs.mkdtemp(path.join(tmpdir(), prefix));
  onTestFinished(() =>
    fs.rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    }),
  );
  return directory;
}

async function write(
  repoPath: string,
  relativePath: string,
  contents: string,
): Promise<void> {
  const full = path.join(repoPath, relativePath);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, contents, "utf8");
}

async function writeBytes(
  repoPath: string,
  relativePath: string,
  bytes: Buffer,
): Promise<void> {
  const full = path.join(repoPath, relativePath);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, bytes);
}

async function commitAll(repoPath: string, message: string): Promise<void> {
  await runGit(["add", "-A"], { cwd: repoPath });
  await runGit(["commit", "-m", message], { cwd: repoPath });
}

async function removeFileAfterTemporaryPathspecWrite<T>(
  repoPath: string,
  relativePath: string,
  work: () => Promise<T>,
): Promise<T> {
  const originalWriteFile = fs.writeFile.bind(fs);
  let removed = false;
  const writeFile = vi
    .spyOn(fs, "writeFile")
    .mockImplementation(async (...args) => {
      const result = await originalWriteFile(...args);
      if (!removed && path.basename(String(args[0])) === "pathspec") {
        removed = true;
        await fs.rm(path.join(repoPath, relativePath));
      }
      return result;
    });
  try {
    return await work();
  } finally {
    writeFile.mockRestore();
  }
}

function findFile(
  files: RawDiffFileStat[],
  filePath: string,
): RawDiffFileStat | undefined {
  return files.find((file) => file.path === filePath);
}

const UNCOMMITTED: WorkspaceDiffTarget = { type: "uncommitted" };

async function fullDiffSectionFor(
  workspace: WorkspaceReads,
  target: WorkspaceDiffTarget,
  newPath: string,
): Promise<string> {
  const full = await workspace.getDiff({
    ...UNLIMITED_DIFF,
    freshness: fresh(),
    target,
  });
  const sections = splitFullDiff(full.diff);
  return sections.get(newPath) ?? "";
}

function splitFullDiff(combinedDiff: string): Map<string, string> {
  const byPath = new Map<string, string>();
  const lines = combinedDiff.split("\n");
  let currentPath: string | null = null;
  let currentLines: string[] = [];
  const flush = (): void => {
    if (currentPath !== null) {
      byPath.set(currentPath, formatDiffSection(currentLines));
    }
  };
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      flush();
      const body = line.slice("diff --git ".length);
      const separator = body.lastIndexOf(" b/");
      currentPath = separator === -1 ? null : body.slice(separator + 3);
      currentLines = [line];
      continue;
    }
    if (currentPath !== null) {
      currentLines.push(line);
    }
  }
  flush();
  return byPath;
}

function formatDiffSection(lines: string[]): string {
  let end = lines.length;
  while (end > 0 && lines[end - 1] === "") {
    end -= 1;
  }
  if (end === 0) {
    return "";
  }
  return `${lines.slice(0, end).join("\n")}\n`;
}

describe("Workspace.diffFiles", () => {
  it.concurrent("reports staged and untracked files before the initial commit", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "staged.txt", "staged pending\n");
    await runGit(["add", "staged.txt"], { cwd: repoPath });
    await write(repoPath, "untracked.txt", "untracked pending\n");
    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const statusBefore = await runGit(["status", "--porcelain=v1"], {
      cwd: repoPath,
    });

    const diff = await workspace.getDiff({
      ...UNLIMITED_DIFF,
      freshness: fresh(),
      target: UNCOMMITTED,
    });
    const files = await workspace.diffFiles({
      freshness: fresh(),
      target: UNCOMMITTED,
      maxFiles: 5000,
      ignoreWhitespace: false,
    });
    const patches = await workspace.diffPatch({
      freshness: fresh(),
      target: UNCOMMITTED,
      paths: ["staged.txt", "untracked.txt"],
      maxBytesPerFile: 64 * 1024,
      ignoreWhitespace: false,
    });

    expect(diff.files).toContain("staged.txt");
    expect(diff.files).toContain("untracked.txt");
    expect(diff.shortstat).toContain("2 files changed");
    expect(files.files).toEqual([
      expect.objectContaining({
        path: "staged.txt",
        additions: 1,
        origin: "tracked",
        statusLetter: "A",
      }),
      expect.objectContaining({
        path: "untracked.txt",
        additions: 1,
        origin: "untracked",
        statusLetter: "A",
      }),
    ]);
    expect(patches).toEqual([
      expect.objectContaining({
        path: "staged.txt",
        patch: expect.stringContaining("staged pending"),
      }),
      expect.objectContaining({
        path: "untracked.txt",
        patch: expect.stringContaining("untracked pending"),
      }),
    ]);
    const statusAfter = await runGit(["status", "--porcelain=v1"], {
      cwd: repoPath,
    });
    expect(statusAfter.stdout).toBe(statusBefore.stdout);
  });

  it.concurrent("reports additions, modifications, and deletions with numstat counts", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "keep.txt", "a\nb\nc\n");
    await write(repoPath, "remove.txt", "x\ny\n");
    await commitAll(repoPath, "base");

    await write(repoPath, "keep.txt", "a\nB\nc\nd\n");
    await write(repoPath, "added.txt", "new\nfile\n");
    await fs.rm(path.join(repoPath, "remove.txt"));
    await runGit(["add", "added.txt"], { cwd: repoPath });

    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const result = await workspace.diffFiles({
      freshness: fresh(),
      target: UNCOMMITTED,
      maxFiles: 5000,
      ignoreWhitespace: false,
    });

    const added = findFile(result.files, "added.txt");
    expect(added).toEqual({
      path: "added.txt",
      previousPath: null,
      statusLetter: "A",
      additions: 2,
      deletions: 0,
      binary: false,
      origin: "tracked",
      revision: expect.stringMatching(/^000000:0+:100644:[0-9a-f]+$/u),
    });

    const modified = findFile(result.files, "keep.txt");
    expect(modified?.statusLetter).toBe("M");
    expect(modified?.additions).toBe(2);
    expect(modified?.deletions).toBe(1);

    const deleted = findFile(result.files, "remove.txt");
    expect(deleted?.statusLetter).toBe("D");
    expect(deleted?.additions).toBe(0);
    expect(deleted?.deletions).toBe(2);

    expect(result.shortstat).toContain("changed");
    expect(result.mergeBaseRef).toBeNull();
  });

  it.concurrent("detects renames with previousPath and copies", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "original.txt", "line1\nline2\nline3\nline4\n");
    await commitAll(repoPath, "base");

    await runGit(["mv", "original.txt", "renamed.txt"], { cwd: repoPath });
    await commitAll(repoPath, "rename");

    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const result = await workspace.diffFiles({
      freshness: fresh(),
      target: { type: "commit", sha: "HEAD" },
      maxFiles: 5000,
      ignoreWhitespace: false,
    });

    const renamed = findFile(result.files, "renamed.txt");
    expect(renamed?.statusLetter).toBe("R");
    expect(renamed?.previousPath).toBe("original.txt");
  });

  it.concurrent("detects a type change (file to symlink) as statusLetter T", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "target.txt", "hello\n");
    await write(repoPath, "thing", "i am a regular file\n");
    await commitAll(repoPath, "base");

    await fs.rm(path.join(repoPath, "thing"));
    await fs.symlink("target.txt", path.join(repoPath, "thing"));

    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const result = await workspace.diffFiles({
      freshness: fresh(),
      target: UNCOMMITTED,
      maxFiles: 5000,
      ignoreWhitespace: false,
    });

    const typeChanged = findFile(result.files, "thing");
    expect(typeChanged?.statusLetter).toBe("T");
  });

  it.concurrent("marks binary files with binary:true and zero counts", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "readme.txt", "text\n");
    await commitAll(repoPath, "base");

    await writeBytes(
      repoPath,
      "image.bin",
      Buffer.from([0, 1, 2, 0, 255, 254, 0, 10, 0]),
    );

    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const result = await workspace.diffFiles({
      freshness: fresh(),
      target: UNCOMMITTED,
      maxFiles: 5000,
      ignoreWhitespace: false,
    });

    const binary = findFile(result.files, "image.bin");
    expect(binary?.binary).toBe(true);
    expect(binary?.additions).toBe(0);
    expect(binary?.deletions).toBe(0);
    expect(binary?.origin).toBe("untracked");
  });

  it.concurrent("includes untracked files tagged origin:untracked for uncommitted target", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "tracked.txt", "one\n");
    await commitAll(repoPath, "base");

    await write(repoPath, "tracked.txt", "one\ntwo\n");
    await write(repoPath, "untracked.txt", "fresh\ncontent\n");

    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const result = await workspace.diffFiles({
      freshness: fresh(),
      target: UNCOMMITTED,
      maxFiles: 5000,
      ignoreWhitespace: false,
    });

    const tracked = findFile(result.files, "tracked.txt");
    expect(tracked?.origin).toBe("tracked");

    const untracked = findFile(result.files, "untracked.txt");
    expect(untracked).toEqual({
      path: "untracked.txt",
      previousPath: null,
      statusLetter: "A",
      additions: 2,
      deletions: 0,
      binary: false,
      origin: "untracked",
      revision: expect.stringMatching(/^000000:0+:100644:[0-9a-f]+$/u),
    });
  });

  it.concurrent("supports untracked files outside a sparse-checkout cone", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "inside/base.txt", "base\n");
    await commitAll(repoPath, "base");
    await runGit(["sparse-checkout", "init", "--cone"], { cwd: repoPath });
    await runGit(["sparse-checkout", "set", "inside"], { cwd: repoPath });
    await write(repoPath, "outside/new.txt", "outside\ncone\n");
    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const statusBefore = await runGit(["status", "--porcelain=v1"], {
      cwd: repoPath,
    });

    const [diff, files, patches] = await Promise.all([
      workspace.getDiff({
        ...UNLIMITED_DIFF,
        freshness: fresh(),
        target: UNCOMMITTED,
        maxUntrackedFiles: 500,
      }),
      workspace.diffFiles({
        freshness: fresh(),
        target: UNCOMMITTED,
        maxFiles: 500,
        ignoreWhitespace: false,
      }),
      workspace.diffPatch({
        freshness: fresh(),
        target: UNCOMMITTED,
        paths: ["outside/new.txt"],
        maxBytesPerFile: 64 * 1024,
        ignoreWhitespace: false,
      }),
    ]);

    expect(diff.diff).toContain("+outside");
    expect(findFile(files.files, "outside/new.txt")).toEqual(
      expect.objectContaining({ additions: 2, origin: "untracked" }),
    );
    expect(patches[0]?.patch).toContain("+outside");
    const statusAfter = await runGit(["status", "--porcelain=v1"], {
      cwd: repoPath,
    });
    expect(statusAfter.stdout).toBe(statusBefore.stdout);
  });

  it(
    "returns placeholders instead of rejecting when an untracked file disappears during indexing",
    { concurrent: false },
    async ({ onTestFinished }) => {
      const repoPath = await initRepo(
        await makeTempDir(onTestFinished, "bb-diff-repo-"),
        {
          commit: false,
        },
      );
      await write(repoPath, "base.txt", "base\n");
      await commitAll(repoPath, "base");
      await write(repoPath, "gone.txt", "gone\n");
      await write(repoPath, "keep.txt", "keep\nstill here\n");

      const result = await removeFileAfterTemporaryPathspecWrite(
        repoPath,
        "gone.txt",
        () =>
          new WorkspaceReads(repoPath, tmpdir()).diffFiles({
            freshness: fresh(),
            target: UNCOMMITTED,
            maxFiles: 500,
            ignoreWhitespace: false,
          }),
      );

      expect(findFile(result.files, "keep.txt")).toEqual(
        expect.objectContaining({ additions: 2, origin: "untracked" }),
      );
      expect(findFile(result.files, "gone.txt")).toEqual(
        expect.objectContaining({
          additions: 0,
          deletions: 0,
          origin: "untracked",
        }),
      );
    },
  );

  it.concurrent("returns an exact truncated untracked slice at the file cap", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await Promise.all([
      write(repoPath, "one.txt", "one\n"),
      write(repoPath, "two.txt", "two\n"),
      write(repoPath, "three.txt", "three\n"),
    ]);

    const result = await new WorkspaceReads(repoPath, tmpdir()).diffFiles({
      freshness: fresh(),
      target: UNCOMMITTED,
      maxFiles: 2,
      ignoreWhitespace: false,
    });

    expect(result.files).toHaveLength(2);
    expect(result.files.every((file) => file.origin === "untracked")).toBe(
      true,
    );
    expect(result.files.every((file) => file.additions === 1)).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.shortstat).toContain("2 files changed");
  });

  it.concurrent("returns an exact truncated tracked slice after bounded enumeration", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    for (let index = 0; index < 5; index += 1) {
      await write(repoPath, `tracked-${index}.txt`, `base ${index}\n`);
    }
    await commitAll(repoPath, "base");
    for (let index = 0; index < 5; index += 1) {
      await write(repoPath, `tracked-${index}.txt`, `changed ${index}\n`);
    }

    const result = await new WorkspaceReads(repoPath, tmpdir()).diffFiles({
      freshness: fresh(),
      target: UNCOMMITTED,
      maxFiles: 2,
      ignoreWhitespace: false,
    });

    expect(result.files).toHaveLength(2);
    expect(result.files.every((file) => file.origin === "tracked")).toBe(true);
    expect(result.files).toEqual([
      expect.objectContaining({ additions: 1, deletions: 1 }),
      expect.objectContaining({ additions: 1, deletions: 1 }),
    ]);
    expect(result.truncated).toBe(true);
    expect(result.shortstat).toContain("2 files changed");
  });

  it.concurrent("keeps rename stats exact in a truncated tracked slice", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "a-before.txt", "one\ntwo\nthree\nfour\nfive\n");
    await write(repoPath, "b.txt", "before\n");
    await write(repoPath, "c.txt", "before\n");
    await commitAll(repoPath, "base");

    await runGit(["mv", "a-before.txt", "a-after.txt"], { cwd: repoPath });
    await write(repoPath, "a-after.txt", "one\ntwo\nthree\nfour\nfive\nsix\n");
    await write(repoPath, "b.txt", "after\n");
    await write(repoPath, "c.txt", "after\n");

    const result = await new WorkspaceReads(repoPath, tmpdir()).diffFiles({
      freshness: fresh(),
      target: UNCOMMITTED,
      maxFiles: 2,
      ignoreWhitespace: false,
    });

    expect(result.truncated).toBe(true);
    expect(result.files).toContainEqual(
      expect.objectContaining({
        path: "a-after.txt",
        previousPath: "a-before.txt",
        statusLetter: "R",
        additions: 1,
        deletions: 0,
      }),
    );
  });

  it.concurrent("keeps full-diff add/delete classification when a truncated slice is below the rename limit", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await fs.appendFile(
      path.join(repoPath, ".git", "config"),
      "[diff]\n\trenameLimit = 15\n",
    );

    const snapshot = (ref: string, side: "a" | "b") =>
      [
        `commit ${ref}`,
        "committer BB Tests <bb@example.com> 0 +0000",
        "data 0",
        ...Array.from({ length: 20 }, (_, index) => {
          const pair = String(index).padStart(2, "0");
          const original = `identity ${index}\n${"shared\n".repeat(40)}`;
          const contents =
            side === "a" ? original : `${original}changed ${index}\n`;
          return `M 100644 inline pair-${pair}-${side}.txt\ndata ${Buffer.byteLength(contents)}\n${contents}`;
        }),
        "",
      ].join("\n");
    await runGit(["-c", "fastimport.unpackLimit=0", "fast-import", "--quiet"], {
      cwd: repoPath,
      input: [
        snapshot("refs/heads/main", "a"),
        snapshot("refs/test/staged", "b"),
      ].join("\n"),
    });
    await runGit(["read-tree", "--reset", "-u", "refs/test/staged"], {
      cwd: repoPath,
    });

    const result = await new WorkspaceReads(repoPath, tmpdir()).diffFiles({
      freshness: fresh(),
      target: UNCOMMITTED,
      maxFiles: 10,
      ignoreWhitespace: false,
    });

    expect(result.truncated).toBe(true);
    expect(result.files).toHaveLength(10);
    for (const file of result.files) {
      if (file.statusLetter === "D") {
        expect(file).toMatchObject({ additions: 0, deletions: 41 });
      } else {
        expect(file).toMatchObject({
          statusLetter: "A",
          additions: 42,
          deletions: 0,
        });
      }
    }
    expect(result.shortstat).toContain("10 files changed");
    expect(result.shortstat).toContain("210 insertions(+)");
    expect(result.shortstat).toContain("205 deletions(-)");
  });

  it.concurrent("does not include untracked files for a commit target", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "a.txt", "a\n");
    await commitAll(repoPath, "base");
    await write(repoPath, "b.txt", "b\n");
    await commitAll(repoPath, "second");
    await write(repoPath, "untracked.txt", "loose\n");

    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const result = await workspace.diffFiles({
      freshness: fresh(),
      target: { type: "commit", sha: "HEAD" },
      maxFiles: 5000,
      ignoreWhitespace: false,
    });

    expect(findFile(result.files, "b.txt")).toBeDefined();
    expect(findFile(result.files, "untracked.txt")).toBeUndefined();
  });
});

describe("Workspace.diffPatch", () => {
  const BIG_BUDGET = 10_000_000;

  it.concurrent("returns a tracked file patch matching the full-diff slice byte-for-byte", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "alpha.txt", "1\n2\n3\n");
    await write(repoPath, "beta.txt", "x\ny\n");
    await commitAll(repoPath, "base");

    await write(repoPath, "alpha.txt", "1\nTWO\n3\n4\n");
    await write(repoPath, "beta.txt", "x\nY\n");

    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const expected = await fullDiffSectionFor(
      workspace,
      UNCOMMITTED,
      "alpha.txt",
    );
    const patches = await workspace.diffPatch({
      freshness: fresh(),
      target: UNCOMMITTED,
      paths: ["alpha.txt"],
      maxBytesPerFile: BIG_BUDGET,
      ignoreWhitespace: false,
    });

    expect(patches).toHaveLength(1);
    expect(patches[0]?.path).toBe("alpha.txt");
    expect(patches[0]?.truncated).toBe(false);
    expect(patches[0]?.patch).toBe(expected);
    expect(patches[0]?.patch).not.toContain("beta.txt");
  });

  it.concurrent("treats a tracked route as a literal path, not a pattern matching another file", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      { commit: false },
    );
    const route = "app/[id]/page.ts";
    const sibling = "app/i/page.ts";
    await write(repoPath, route, "original\n");
    await write(repoPath, sibling, "original\n");
    await commitAll(repoPath, "base");
    await write(repoPath, route, "selected\n");
    await write(repoPath, sibling, "unrelated\n");

    const workspace = new WorkspaceReads(repoPath, tmpdir());
    onTestFinished(() => workspace.dispose());
    const [result] = await workspace.diffPatch({
      freshness: fresh(),
      target: UNCOMMITTED,
      paths: [route],
      maxBytesPerFile: BIG_BUDGET,
      ignoreWhitespace: false,
    });

    expect(result?.patch).toContain("+selected");
    expect(result?.patch).toBe(
      await fullDiffSectionFor(workspace, UNCOMMITTED, route),
    );
  });

  it.concurrent("reads a commit page with a rename and a repo-root edit from a subfolder", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      { commit: false },
    );
    await write(repoPath, "app/[id].ts", "route\n");
    await write(repoPath, "edit.txt", "root\n");
    await write(repoPath, "app/edit.txt", "nested\n");
    await commitAll(repoPath, "base");
    await runGit(["mv", "app/[id].ts", "app/[slug].ts"], { cwd: repoPath });
    await write(repoPath, "edit.txt", "selected\n");
    await write(repoPath, "app/edit.txt", "unrelated\n");
    await commitAll(repoPath, "rename and edit");

    const workspace = new WorkspaceReads(path.join(repoPath, "app"), tmpdir());
    onTestFinished(() => workspace.dispose());
    const target: WorkspaceDiffTarget = { type: "commit", sha: "HEAD" };
    const [rename, edit] = await workspace.diffPatch({
      freshness: fresh(),
      target,
      paths: ["app/[slug].ts", "edit.txt"],
      maxBytesPerFile: BIG_BUDGET,
      ignoreWhitespace: false,
    });

    expect(rename?.patch).toContain("rename from app/[id].ts");
    expect(rename?.patch).toContain("rename to app/[slug].ts");
    expect(edit?.patch).toContain("+selected");
    expect(edit?.patch).not.toContain("unrelated");
  });

  it.concurrent("returns a tracked binary patch byte-equal to git diff --binary in a multi-file page", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await writeBytes(
      repoPath,
      "logo.png",
      Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]),
    );
    await write(repoPath, "alpha.txt", "1\n2\n3\n");
    await commitAll(repoPath, "base");

    await writeBytes(
      repoPath,
      "logo.png",
      Buffer.from([9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 11, 12, 13]),
    );
    await write(repoPath, "alpha.txt", "1\nTWO\n3\n");

    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const perFileBinary = await runGit(
      ["diff", "--no-ext-diff", "--binary", "-M", "HEAD", "--", "logo.png"],
      { cwd: repoPath },
    );
    const patches = await workspace.diffPatch({
      freshness: fresh(),
      target: UNCOMMITTED,
      paths: ["logo.png", "alpha.txt"],
      maxBytesPerFile: BIG_BUDGET,
      ignoreWhitespace: false,
    });

    const binary = patches.find((patch) => patch.path === "logo.png");
    expect(binary?.patch).toContain("GIT binary patch");
    expect(binary?.patch).toBe(perFileBinary.stdout);
    expect(binary?.patch.endsWith("\n\n")).toBe(true);
    expect(binary?.patch).not.toContain("alpha.txt");
  });

  it.concurrent("selects one literal untracked file via the alternate-index path", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "tracked.txt", "base\n");
    await commitAll(repoPath, "base");
    const untrackedPath = "odd [name] file.txt";
    await write(repoPath, untrackedPath, "new\nfile\nhere\n");

    await write(repoPath, "odd n file.txt", "unrelated\n");
    const workspace = new WorkspaceReads(repoPath, tmpdir());
    onTestFinished(() => workspace.dispose());
    const freshness = fresh();
    await workspace.diffFiles({
      freshness,
      target: UNCOMMITTED,
      maxFiles: 10,
      ignoreWhitespace: false,
    });
    const patches = await workspace.diffPatch({
      freshness,
      target: UNCOMMITTED,
      paths: [untrackedPath],
      maxBytesPerFile: BIG_BUDGET,
      ignoreWhitespace: false,
    });

    expect(patches).toHaveLength(1);
    expect(patches[0]?.path).toBe(untrackedPath);
    expect(patches[0]?.patch).toContain("+new");
    expect(patches[0]?.patch).toContain("+file");
    expect(patches[0]?.patch).toContain("+here");
    expect(patches[0]?.patch).not.toContain("unrelated");
    expect(patches[0]?.patch.length).toBeGreaterThan(0);
  });

  it(
    "keeps surviving patches when another untracked file disappears during indexing",
    { concurrent: false },
    async ({ onTestFinished }) => {
      const repoPath = await initRepo(
        await makeTempDir(onTestFinished, "bb-diff-repo-"),
        {
          commit: false,
        },
      );
      await write(repoPath, "base.txt", "base\n");
      await commitAll(repoPath, "base");
      await write(repoPath, "gone.txt", "gone\n");
      await write(repoPath, "keep.txt", "keep\n");

      const patches = await removeFileAfterTemporaryPathspecWrite(
        repoPath,
        "gone.txt",
        () =>
          new WorkspaceReads(repoPath, tmpdir()).diffPatch({
            freshness: fresh(),
            target: UNCOMMITTED,
            paths: ["gone.txt", "keep.txt"],
            maxBytesPerFile: BIG_BUDGET,
            ignoreWhitespace: false,
          }),
      );

      expect(patches.map((entry) => entry.path)).toEqual([
        "gone.txt",
        "keep.txt",
      ]);
      expect(patches[0]?.patch).toBe("");
      expect(patches[1]?.patch).toContain("+keep");
    },
  );

  it.concurrent("matches the full-diff slice for an untracked file", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "tracked.txt", "base\n");
    await commitAll(repoPath, "base");
    await write(repoPath, "untracked.txt", "alpha\nbeta\n");

    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const expected = await fullDiffSectionFor(
      workspace,
      UNCOMMITTED,
      "untracked.txt",
    );
    const patches = await workspace.diffPatch({
      freshness: fresh(),
      target: UNCOMMITTED,
      paths: ["untracked.txt"],
      maxBytesPerFile: BIG_BUDGET,
      ignoreWhitespace: false,
    });

    expect(patches[0]?.patch).toBe(expected);
  });

  it.concurrent("returns patches for a mixed tracked + untracked subset", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "tracked.txt", "1\n2\n");
    await commitAll(repoPath, "base");
    await write(repoPath, "tracked.txt", "1\n2\n3\n");
    await write(repoPath, "untracked.txt", "loose\n");

    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const patches = await workspace.diffPatch({
      freshness: fresh(),
      target: UNCOMMITTED,
      paths: ["untracked.txt", "tracked.txt"],
      maxBytesPerFile: BIG_BUDGET,
      ignoreWhitespace: false,
    });

    expect(patches.map((entry) => entry.path)).toEqual([
      "untracked.txt",
      "tracked.txt",
    ]);
    expect(patches[0]?.patch).toContain("+loose");
    expect(patches[1]?.patch).toContain("+3");
  });

  it.concurrent("bounds a single tracked file whose raw patch exceeds the per-file budget without throwing", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "huge.txt", "seed\n");
    await commitAll(repoPath, "base");

    const longLine = "x".repeat(400 * 1024);
    await write(repoPath, "huge.txt", `${longLine}\n`);

    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const budget = 16 * 1024;
    const patches = await workspace.diffPatch({
      freshness: fresh(),
      target: UNCOMMITTED,
      paths: ["huge.txt"],
      maxBytesPerFile: budget,
      ignoreWhitespace: false,
    });

    expect(patches).toHaveLength(1);
    expect(patches[0]?.path).toBe("huge.txt");
    expect(patches[0]?.truncated).toBe(true);
    expect(patches[0]?.patch.length).toBeGreaterThan(0);
    expect(
      Buffer.byteLength(patches[0]?.patch ?? "", "utf8"),
    ).toBeLessThanOrEqual(budget);
  });

  it.concurrent("bounds every entry of a page whose raw combined diff exceeds the 16 MB default buffer", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    const fileCount = 6;
    for (let index = 0; index < fileCount; index += 1) {
      await write(repoPath, `big-${index}.txt`, "seed\n");
    }
    await commitAll(repoPath, "base");

    const longLine = "z".repeat(5 * 1024 * 1024);
    const paths: string[] = [];
    for (let index = 0; index < fileCount; index += 1) {
      const relativePath = `big-${index}.txt`;
      await write(repoPath, relativePath, `${longLine}-${index}\n`);
      paths.push(relativePath);
    }

    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const budget = 64 * 1024;
    const patches = await workspace.diffPatch({
      freshness: fresh(),
      target: UNCOMMITTED,
      paths,
      maxBytesPerFile: budget,
      ignoreWhitespace: false,
    });

    expect(patches.map((entry) => entry.path)).toEqual(paths);
    for (const entry of patches) {
      expect(entry.truncated).toBe(true);
      expect(entry.patch.length).toBeGreaterThan(0);
      expect(Buffer.byteLength(entry.patch, "utf8")).toBeLessThanOrEqual(
        budget,
      );
    }
  });

  it.concurrent("matches the full-diff slice for a branch_committed rename target", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "mod.txt", "stable\n");
    await write(repoPath, "before.txt", "one\ntwo\nthree\nfour\n");
    await commitAll(repoPath, "base");
    await runGit(["checkout", "-b", "feature"], { cwd: repoPath });
    await runGit(["mv", "before.txt", "after.txt"], { cwd: repoPath });
    await write(repoPath, "mod.txt", "stable\nmore\n");
    await commitAll(repoPath, "feature work");

    const target: WorkspaceDiffTarget = {
      type: "branch_committed",
      mergeBaseBranch: "main",
    };
    const workspace = new WorkspaceReads(repoPath, tmpdir());

    const expectedRename = await fullDiffSectionFor(
      workspace,
      target,
      "after.txt",
    );
    const expectedMod = await fullDiffSectionFor(workspace, target, "mod.txt");

    const patches = await workspace.diffPatch({
      freshness: fresh(),
      target,
      paths: ["after.txt", "mod.txt"],
      maxBytesPerFile: BIG_BUDGET,
      ignoreWhitespace: false,
    });

    expect(patches.find((p) => p.path === "after.txt")?.patch).toBe(
      expectedRename,
    );
    expect(patches.find((p) => p.path === "mod.txt")?.patch).toBe(expectedMod);
  });

  it.concurrent("ignores requested paths that are not in the target's changes", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "real.txt", "a\n");
    await commitAll(repoPath, "base");
    await write(repoPath, "real.txt", "a\nb\n");

    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const patches = await workspace.diffPatch({
      freshness: fresh(),
      target: UNCOMMITTED,
      paths: ["real.txt", "does-not-exist.txt"],
      maxBytesPerFile: 10_000_000,
      ignoreWhitespace: false,
    });

    expect(patches.map((p) => p.path)).toEqual([
      "real.txt",
      "does-not-exist.txt",
    ]);
    expect(patches.find((p) => p.path === "real.txt")?.patch).toContain("+b");
    expect(patches.find((p) => p.path === "does-not-exist.txt")?.patch).toBe(
      "",
    );
  });

  it.concurrent("preserves rename framing when a renamed side's path contains a space", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(
      repoPath,
      "old name.txt",
      "alpha\nbeta\ngamma\ndelta\nepsilon\n",
    );
    await commitAll(repoPath, "base");

    await runGit(["mv", "old name.txt", "new name.txt"], { cwd: repoPath });
    await write(
      repoPath,
      "new name.txt",
      "alpha\nbeta\ngamma\ndelta\nepsilon\nzeta\n",
    );
    await commitAll(repoPath, "rename with edit");

    const target: WorkspaceDiffTarget = { type: "commit", sha: "HEAD" };
    const workspace = new WorkspaceReads(repoPath, tmpdir());

    const expected = await fullDiffSectionFor(
      workspace,
      target,
      "new name.txt",
    );
    const patches = await workspace.diffPatch({
      freshness: fresh(),
      target,
      paths: ["new name.txt"],
      maxBytesPerFile: BIG_BUDGET,
      ignoreWhitespace: false,
    });

    expect(patches).toHaveLength(1);
    expect(patches[0]?.path).toBe("new name.txt");
    expect(patches[0]?.patch).toBe(expected);
    expect(expected.length).toBeGreaterThan(0);
    expect(patches[0]?.patch).toMatch(/rename from /);
    expect(patches[0]?.patch).toMatch(/rename to /);
  });

  it.concurrent("splits a multi-file page including a space-in-path file from one combined diff", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "my file.txt", "alpha\nbeta\ngamma\n");
    await write(repoPath, "normal.txt", "one\ntwo\nthree\n");
    await write(repoPath, "untouched.txt", "stable\n");
    await commitAll(repoPath, "base");

    await write(repoPath, "my file.txt", "alpha\nBETA\ngamma\ndelta\n");
    await write(repoPath, "normal.txt", "one\nTWO\nthree\nfour\n");

    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const expectedSpace = await fullDiffSectionFor(
      workspace,
      UNCOMMITTED,
      "my file.txt",
    );
    const expectedNormal = await fullDiffSectionFor(
      workspace,
      UNCOMMITTED,
      "normal.txt",
    );

    const patches = await workspace.diffPatch({
      freshness: fresh(),
      target: UNCOMMITTED,
      paths: ["my file.txt", "normal.txt"],
      maxBytesPerFile: BIG_BUDGET,
      ignoreWhitespace: false,
    });

    expect(patches.map((entry) => entry.path)).toEqual([
      "my file.txt",
      "normal.txt",
    ]);
    expect(patches.find((p) => p.path === "my file.txt")?.patch).toBe(
      expectedSpace,
    );
    expect(patches.find((p) => p.path === "normal.txt")?.patch).toBe(
      expectedNormal,
    );
    expect(expectedSpace.length).toBeGreaterThan(0);
    expect(expectedNormal.length).toBeGreaterThan(0);
    expect(patches.find((p) => p.path === "my file.txt")?.patch).not.toContain(
      "normal.txt",
    );
    expect(patches.find((p) => p.path === "normal.txt")?.patch).not.toContain(
      "my file.txt",
    );
  });

  it.concurrent("splits a multi-file page containing a rename alongside a plain edit", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "before.txt", "alpha\nbeta\ngamma\ndelta\nepsilon\n");
    await write(repoPath, "edit.txt", "keep\n");
    await commitAll(repoPath, "base");

    await runGit(["mv", "before.txt", "after.txt"], { cwd: repoPath });
    await write(
      repoPath,
      "after.txt",
      "alpha\nbeta\ngamma\ndelta\nepsilon\nzeta\n",
    );
    await write(repoPath, "edit.txt", "keep\nmore\n");
    await commitAll(repoPath, "rename with edit plus a plain edit");

    const target: WorkspaceDiffTarget = { type: "commit", sha: "HEAD" };
    const workspace = new WorkspaceReads(repoPath, tmpdir());

    const expectedRename = await fullDiffSectionFor(
      workspace,
      target,
      "after.txt",
    );
    const expectedEdit = await fullDiffSectionFor(
      workspace,
      target,
      "edit.txt",
    );

    const patches = await workspace.diffPatch({
      freshness: fresh(),
      target,
      paths: ["after.txt", "edit.txt"],
      maxBytesPerFile: BIG_BUDGET,
      ignoreWhitespace: false,
    });

    expect(patches.find((p) => p.path === "after.txt")?.patch).toBe(
      expectedRename,
    );
    expect(patches.find((p) => p.path === "edit.txt")?.patch).toBe(
      expectedEdit,
    );
    expect(patches.find((p) => p.path === "after.txt")?.patch).toMatch(
      /rename from before\.txt/,
    );
    expect(patches.find((p) => p.path === "after.txt")?.patch).toMatch(
      /rename to after\.txt/,
    );
  });

  it.concurrent("returns a non-empty patch for a path with non-ASCII characters", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "café.txt", "un\ndeux\ntrois\n");
    await write(repoPath, "plain.txt", "stable\n");
    await commitAll(repoPath, "base");

    await write(repoPath, "café.txt", "un\nDEUX\ntrois\nquatre\n");

    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const patches = await workspace.diffPatch({
      freshness: fresh(),
      target: UNCOMMITTED,
      paths: ["café.txt"],
      maxBytesPerFile: BIG_BUDGET,
      ignoreWhitespace: false,
    });

    expect(patches).toHaveLength(1);
    expect(patches[0]?.path).toBe("café.txt");
    expect(patches[0]?.patch.length).toBeGreaterThan(0);
    expect(patches[0]?.patch).toContain("+DEUX");
    expect(patches[0]?.patch).toContain("+quatre");
    expect(patches[0]?.patch).not.toContain("plain.txt");
  });

  it.concurrent("truncates on a UTF-8 boundary without emitting U+FFFD or overshooting", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-repo-"),
      {
        commit: false,
      },
    );
    await write(repoPath, "seed.txt", "seed\n");
    await commitAll(repoPath, "base");

    const multibyteBody = `${"中".repeat(200)}\n`;
    await write(repoPath, "multibyte.txt", multibyteBody);

    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const [full] = await workspace.diffPatch({
      freshness: fresh(),
      target: UNCOMMITTED,
      paths: ["multibyte.txt"],
      maxBytesPerFile: BIG_BUDGET,
      ignoreWhitespace: false,
    });
    const fullPatch = full?.patch ?? "";
    const fullBytes = Buffer.from(fullPatch, "utf8");
    const leadOffset = fullBytes.indexOf(0xe4);
    expect(leadOffset).toBeGreaterThan(0);

    for (const maxBytes of [leadOffset, leadOffset + 1, leadOffset + 2]) {
      const [entry] = await workspace.diffPatch({
        freshness: fresh(),
        target: UNCOMMITTED,
        paths: ["multibyte.txt"],
        maxBytesPerFile: maxBytes,
        ignoreWhitespace: false,
      });

      expect(entry?.truncated).toBe(true);
      expect(entry?.patch).not.toContain("�");
      expect(Buffer.byteLength(entry?.patch ?? "", "utf8")).toBeLessThanOrEqual(
        maxBytes,
      );
      expect(
        fullBytes
          .subarray(0, Buffer.byteLength(entry?.patch ?? "", "utf8"))
          .toString("utf8"),
      ).toBe(entry?.patch);
    }
  });
});

describe("Workspace diff ignoreWhitespace", () => {
  it.concurrent("keeps whitespace-only files listed and maps later patches to their own paths", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-ws-"),
    );
    await write(repoPath, "a.txt", "alpha  beta\n");
    await write(repoPath, "b.txt", "one\n");
    await write(repoPath, "c.txt", "two\n");
    await commitAll(repoPath, "base");
    await write(repoPath, "a.txt", "alpha beta\n");
    await write(repoPath, "b.txt", "one changed\n");
    await write(repoPath, "c.txt", "two changed\n");
    await write(repoPath, "new.txt", "fresh\n");
    const workspace = new WorkspaceReads(repoPath, tmpdir());

    const listed = await workspace.diffFiles({
      freshness: fresh(),
      target: UNCOMMITTED,
      maxFiles: 50,
      ignoreWhitespace: true,
    });
    expect(findFile(listed.files, "a.txt")).toMatchObject({
      additions: 0,
      deletions: 0,
    });
    expect(findFile(listed.files, "b.txt")).toMatchObject({
      additions: 1,
      deletions: 1,
    });

    const patches = await workspace.diffPatch({
      freshness: fresh(),
      target: UNCOMMITTED,
      paths: ["a.txt", "b.txt", "c.txt", "new.txt"],
      maxBytesPerFile: 64 * 1024,
      ignoreWhitespace: true,
    });
    const byPath = new Map(patches.map((entry) => [entry.path, entry.patch]));
    expect(byPath.get("a.txt")).toBe("");
    expect(byPath.get("b.txt")).toContain("+one changed");
    expect(byPath.get("b.txt")).not.toContain("two");
    expect(byPath.get("c.txt")).toContain("+two changed");
    expect(byPath.get("new.txt")).toContain("+fresh");

    const unfiltered = await workspace.diffPatch({
      freshness: fresh(),
      target: UNCOMMITTED,
      paths: ["a.txt"],
      maxBytesPerFile: 64 * 1024,
      ignoreWhitespace: false,
    });
    expect(unfiltered[0]?.patch).toContain("+alpha beta");
  });

  it.concurrent("filters whitespace for committed targets", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-ws-commit-"),
    );
    await write(repoPath, "a.txt", "x  y\n");
    await write(repoPath, "b.txt", "one\n");
    await commitAll(repoPath, "base");
    await write(repoPath, "a.txt", "x y\n");
    await write(repoPath, "b.txt", "uno\n");
    await commitAll(repoPath, "edit");
    const sha = (
      await runGit(["rev-parse", "HEAD"], { cwd: repoPath })
    ).stdout.trim();
    const workspace = new WorkspaceReads(repoPath, tmpdir());

    const patches = await workspace.diffPatch({
      freshness: fresh(),
      target: { type: "commit", sha },
      paths: ["a.txt", "b.txt"],
      maxBytesPerFile: 64 * 1024,
      ignoreWhitespace: true,
    });
    expect(patches.find((entry) => entry.path === "a.txt")?.patch).toBe("");
    expect(patches.find((entry) => entry.path === "b.txt")?.patch).toContain(
      "+uno",
    );
  });
});

describe("Workspace diff revisions", () => {
  async function revisionOf(
    workspace: WorkspaceReads,
    filePath: string,
    target: WorkspaceDiffTarget = UNCOMMITTED,
  ): Promise<string | undefined> {
    const listed = await workspace.diffFiles({
      freshness: fresh(),
      target,
      maxFiles: 50,
      ignoreWhitespace: false,
    });
    return findFile(listed.files, filePath)?.revision;
  }

  async function blobOf(repoPath: string, spec: string): Promise<string> {
    return (await runGit(["rev-parse", spec], { cwd: repoPath })).stdout.trim();
  }

  it.concurrent("recomputes revisions after same-size replacements and Git clean-filter changes", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-revision-fresh-"),
    );
    await write(repoPath, "a.txt", "base\n");
    await commitAll(repoPath, "base");
    await write(repoPath, "a.txt", "one!\n");
    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const original = await revisionOf(workspace, "a.txt");
    const stat = await fs.stat(path.join(repoPath, "a.txt"));
    await write(repoPath, "replacement", "two!\n");
    await fs.utimes(path.join(repoPath, "replacement"), stat.atime, stat.mtime);
    await fs.rename(
      path.join(repoPath, "replacement"),
      path.join(repoPath, "a.txt"),
    );
    const replaced = await revisionOf(workspace, "a.txt");
    expect(replaced).toBeDefined();
    expect(replaced).not.toBe(original);
    await runGit(["config", "filter.review.clean", "sed s/two/NEW/"], {
      cwd: repoPath,
    });
    await write(repoPath, ".gitattributes", "*.txt filter=review\n");
    const filtered = await revisionOf(workspace, "a.txt");
    expect(filtered).not.toBe(replaced);
    await runGit(["config", "filter.review.clean", "cat"], { cwd: repoPath });
    expect(await revisionOf(workspace, "a.txt")).toBe(replaced);
  });

  it.concurrent("identifies worktree content by its git blob and ignores staging", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-rev-"),
    );
    await write(repoPath, "a.txt", "one\n");
    await commitAll(repoPath, "base");
    const baseBlob = await blobOf(repoPath, "HEAD:a.txt");
    await write(repoPath, "a.txt", "two\n");
    const workspace = new WorkspaceReads(repoPath, tmpdir());

    const unstaged = await revisionOf(workspace, "a.txt");
    const worktreeBlob = (
      await runGit(["hash-object", "a.txt"], { cwd: repoPath })
    ).stdout.trim();
    expect(unstaged).toBe(`100644:${baseBlob}:100644:${worktreeBlob}`);

    await runGit(["add", "a.txt"], { cwd: repoPath });
    expect(await revisionOf(workspace, "a.txt")).toBe(unstaged);

    await write(repoPath, "a.txt", "two \n");
    const whitespaceEdit = await revisionOf(workspace, "a.txt");
    expect(whitespaceEdit).not.toBe(unstaged);

    await fs.chmod(path.join(repoPath, "a.txt"), 0o755);
    const modeEdit = await revisionOf(workspace, "a.txt");
    if (process.platform === "win32") {
      expect(modeEdit).toBe(whitespaceEdit);
    } else {
      expect(modeEdit).toMatch(/^100644:[0-9a-f]+:100755:/u);
      expect(modeEdit).not.toBe(whitespaceEdit);
    }
  });

  it.concurrent("covers untracked files, symlinks, deletions and commits", async ({
    onTestFinished,
  }) => {
    const repoPath = await initRepo(
      await makeTempDir(onTestFinished, "bb-diff-rev-kinds-"),
    );
    await write(repoPath, "gone.txt", "bye\n");
    await commitAll(repoPath, "base");
    await fs.rm(path.join(repoPath, "gone.txt"));
    await write(repoPath, "fresh.txt", "hello\n");
    await fs.symlink("fresh.txt", path.join(repoPath, "link"));
    const workspace = new WorkspaceReads(repoPath, tmpdir());
    const listed = await workspace.diffFiles({
      freshness: fresh(),
      target: UNCOMMITTED,
      maxFiles: 50,
      ignoreWhitespace: false,
    });

    const freshBlob = (
      await runGit(["hash-object", "fresh.txt"], { cwd: repoPath })
    ).stdout.trim();
    expect(findFile(listed.files, "fresh.txt")?.revision).toMatch(
      new RegExp(`^000000:0+:100644:${freshBlob}$`, "u"),
    );
    const linkBlob = (
      await runGit(["hash-object", "--stdin"], {
        cwd: repoPath,
        input: "fresh.txt",
      })
    ).stdout.trim();
    expect(findFile(listed.files, "link")?.revision).toMatch(
      new RegExp(`:120000:${linkBlob}$`, "u"),
    );
    expect(findFile(listed.files, "gone.txt")?.revision).toMatch(
      /^100644:[0-9a-f]+:000000:0+$/u,
    );

    await commitAll(repoPath, "next");
    const sha = await blobOf(repoPath, "HEAD");
    expect(
      await revisionOf(workspace, "fresh.txt", { type: "commit", sha }),
    ).toMatch(new RegExp(`^000000:0+:100644:${freshBlob}$`, "u"));
  });
});
