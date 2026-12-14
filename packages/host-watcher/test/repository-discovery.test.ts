import { initRepo, makeTempDir } from "@bb/test-helpers";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { resolveWorkspaceRootIgnores } from "../src/workspace-root-ignores.js";

it.each([
  { parent: "plain", marker: "root" },
  { parent: "plain", marker: "file" },
  { parent: "git", marker: "directory" },
  { parent: "plain", marker: "head-only" },
  { parent: "git", marker: "file" },
])(
  "discovers a child repository past a leftover Git marker ($parent / $marker)",
  async ({ parent, marker }) => {
    const root = await makeTempDir();
    if (parent === "git") await initRepo(root);
    const prefix = marker === "root" ? "" : "archive/";
    const child = path.join(root, prefix, "lib");
    await fs.mkdir(path.join(child, "generated"), { recursive: true });
    await initRepo(child);
    await fs.writeFile(path.join(child, ".gitignore"), "generated/\n");
    await fs.writeFile(path.join(child, "generated", "data"), "test");

    const dotGit = path.join(root, prefix, ".git");
    if (marker === "file") {
      await fs.writeFile(dotGit, "gitdir: ../removed-admin\n");
    } else {
      await fs.mkdir(path.join(dotGit, "logs"), { recursive: true });
      if (marker === "head-only") {
        await fs.writeFile(path.join(dotGit, "HEAD"), "ref: refs/heads/main\n");
      }
    }
    const { failures, ignore } = await resolveWorkspaceRootIgnores({
      cwd: root,
      rootPath: root,
      gitWorkTreePrefix: parent === "git" ? "" : null,
    });
    expect.soft(failures).toEqual([]);
    expect(ignore).toContain(prefix + "lib/generated");
  },
);

it.each(["root pointer", "nested index"])(
  "reports a broken %s",
  async (kind) => {
    const root = await makeTempDir();
    if (kind === "root pointer") {
      await fs.writeFile(path.join(root, ".git"), "gitdir: removed-admin\n");
    } else {
      const repo = path.join(root, "lib");
      await fs.mkdir(repo);
      await initRepo(repo);
      await fs.writeFile(path.join(repo, ".git", "index"), "broken");
    }
    const result = await resolveWorkspaceRootIgnores({
      cwd: root,
      rootPath: root,
      gitWorkTreePrefix: null,
    });
    expect(result.failures).toHaveLength(1);
  },
);

it("discovers ignores in a nested linked worktree", async () => {
  const root = await makeTempDir();
  const source = await initRepo(await makeTempDir());
  const checkout = path.join(root, "checkout");
  await promisify(execFile)("git", ["worktree", "add", "--detach", checkout], {
    cwd: source,
  });
  await fs.writeFile(path.join(checkout, ".gitignore"), "generated/\n");
  await fs.mkdir(path.join(checkout, "generated"));
  await fs.writeFile(path.join(checkout, "generated", "data"), "test");

  const result = await resolveWorkspaceRootIgnores({
    cwd: root,
    rootPath: root,
    gitWorkTreePrefix: null,
  });
  expect(result.failures).toEqual([]);
  expect(result.ignore).toContain("checkout/generated");
});
