import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { removeTree } from "../src/remove-tree.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await removeTree(root);
});

async function createRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "remove-tree-"));
  roots.push(root);
  return root;
}

const permissions = async (target: string) =>
  ((await fs.stat(target)).mode & 0o777).toString(8);

describe.skipIf(process.platform === "win32")("removeTree", () => {
  it("removes a tree with read-only directories and files, like a Go module cache", async () => {
    const root = await createRoot();
    const tree = path.join(root, "workspace");
    const module = path.join(tree, ".module-cache", "pkg", "mod", "x@v1.0.0");
    await fs.mkdir(module, { recursive: true });
    await fs.writeFile(path.join(module, "go.mod"), "module x\n");
    await fs.chmod(path.join(module, "go.mod"), 0o444);
    await fs.chmod(module, 0o555);
    await fs.chmod(path.dirname(module), 0o555);

    await removeTree(tree);

    await expect(fs.lstat(tree)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("leaves permissions outside the tree unchanged through symbolic and hard links", async () => {
    const root = await createRoot();
    const outside = path.join(root, "outside");
    const outsideDirectory = path.join(outside, "directory");
    const symlinkedFile = path.join(outside, "symlinked.txt");
    const hardLinkedFile = path.join(outside, "hard-linked.txt");
    await fs.mkdir(outsideDirectory, { recursive: true });
    await fs.writeFile(symlinkedFile, "s");
    await fs.writeFile(hardLinkedFile, "h");
    await fs.chmod(symlinkedFile, 0o444);
    await fs.chmod(hardLinkedFile, 0o444);
    await fs.chmod(outsideDirectory, 0o555);
    const tree = path.join(root, "workspace");
    const locked = path.join(tree, "node_modules", "pkg");
    await fs.mkdir(locked, { recursive: true });
    await fs.symlink(outsideDirectory, path.join(locked, "directory-link"));
    await fs.symlink(symlinkedFile, path.join(locked, "file-link"));
    await fs.link(hardLinkedFile, path.join(locked, "index.js"));
    await fs.chmod(locked, 0o555);

    await removeTree(tree);

    await expect(fs.lstat(tree)).rejects.toMatchObject({ code: "ENOENT" });
    expect({
      directory: await permissions(outsideDirectory),
      symlinked: await permissions(symlinkedFile),
      hardLinked: await permissions(hardLinkedFile),
    }).toEqual({ directory: "555", symlinked: "444", hardLinked: "444" });
  });
});
