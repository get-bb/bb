import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { removeTree } from "../src/remove-tree.js";

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) await removeTree(root);
});

async function createRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "remove-tree-"));
  roots.push(root);
  return root;
}

const permissions = async (target: string) =>
  ((await fs.stat(target)).mode & 0o777).toString(8);

it("retries a transient ENOTEMPTY, then removes the tree", async () => {
  const root = await createRoot();
  vi.useFakeTimers();
  const rm = vi
    .spyOn(fs, "rm")
    .mockRejectedValueOnce(
      Object.assign(new Error("directory not empty"), { code: "ENOTEMPTY" }),
    );
  try {
    const removal = removeTree(root);
    await vi.runAllTimersAsync();
    await removal;
    expect(rm).toHaveBeenCalledTimes(2);
    await expect(fs.lstat(root)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    rm.mockRestore();
    vi.useRealTimers();
  }
});

it("propagates a persistent EBUSY after five retries", async () => {
  const busy = Object.assign(new Error("busy"), { code: "EBUSY" });
  vi.useFakeTimers();
  const rm = vi.spyOn(fs, "rm").mockRejectedValue(busy);
  try {
    const removal = removeTree("busy-tree");
    const settled = expect(removal).rejects.toBe(busy);
    await vi.runAllTimersAsync();
    await settled;
    expect(rm).toHaveBeenCalledTimes(6);
  } finally {
    rm.mockRestore();
    vi.useRealTimers();
  }
});

it("resets transient retries after permission repair when ENOTEMPTY precedes EACCES", async () => {
  const root = await createRoot();
  const notEmpty = Object.assign(new Error("directory not empty"), {
    code: "ENOTEMPTY",
  });
  const eacces = Object.assign(new Error("permission denied"), {
    code: "EACCES",
  });
  vi.useFakeTimers();
  const rm = vi
    .spyOn(fs, "rm")
    .mockRejectedValueOnce(notEmpty)
    .mockRejectedValueOnce(notEmpty)
    .mockRejectedValueOnce(notEmpty)
    .mockRejectedValueOnce(notEmpty)
    .mockRejectedValueOnce(notEmpty)
    .mockRejectedValueOnce(eacces)
    .mockRejectedValueOnce(notEmpty);
  try {
    const removal = removeTree(root);
    await vi.runAllTimersAsync();
    await removal;
    expect(rm).toHaveBeenCalledTimes(8);
    await expect(fs.lstat(root)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    rm.mockRestore();
    vi.useRealTimers();
  }
});

it("ignores ENOENT if a path disappears during permission repair", async () => {
  const root = await createRoot();
  const eacces = Object.assign(new Error("permission denied"), {
    code: "EACCES",
  });
  const missing = Object.assign(new Error("no such file"), { code: "ENOENT" });
  const rm = vi.spyOn(fs, "rm").mockRejectedValueOnce(eacces);
  const lstat = vi.spyOn(fs, "lstat").mockRejectedValueOnce(missing);
  try {
    await removeTree(root);
    expect(rm).toHaveBeenCalledTimes(2);
    await expect(fs.lstat(root)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    lstat.mockRestore();
    rm.mockRestore();
  }
});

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

  it("unlinks a root symlink without changing the target directory permissions", async () => {
    const root = await createRoot();
    const target = path.join(root, "target");
    const link = path.join(root, "link");
    await fs.mkdir(target, { recursive: true });
    await fs.chmod(target, 0o555);
    await fs.symlink(target, link);

    await removeTree(link);

    await expect(fs.lstat(link)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await permissions(target)).toBe("555");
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
