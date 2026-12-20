import { describe, expect, it } from "vitest";
import {
  absoluteTreePath,
  buildTree,
  filterTree,
  treeRelativePath,
} from "./file-tree.js";

describe("buildTree", () => {
  it("nests flat paths and sorts directories before files", () => {
    const tree = buildTree([
      { path: "readme.md", kind: "file" },
      { path: "src", kind: "directory" },
      { path: "src/index.ts", kind: "file" },
      { path: "src/lib", kind: "directory" },
      { path: "src/lib/util.ts", kind: "file" },
    ]);

    expect(tree.map((node) => node.name)).toEqual(["src", "readme.md"]);
    const src = tree[0]!;
    expect(src.children.map((node) => node.name)).toEqual(["lib", "index.ts"]);
    expect(src.children[0]!.children[0]!.path).toBe("src/lib/util.ts");
  });

  it("preserves listing order for equivalent names within a directory", () => {
    const files = ["readme", "README", "Readme"];
    expect(
      buildTree(files.map((path) => ({ path, kind: "file" }))).map(
        (entry) => entry.name,
      ),
    ).toEqual(files);
  });

  it("synthesises directories that the listing omitted", () => {
    const tree = buildTree([{ path: "a/b/c.ts", kind: "file" }]);

    expect(tree).toHaveLength(1);
    expect(tree[0]!.kind).toBe("directory");
    expect(tree[0]!.children[0]!.path).toBe("a/b");
    expect(tree[0]!.children[0]!.children[0]!.path).toBe("a/b/c.ts");
  });
});

describe("filterTree", () => {
  const tree = buildTree([
    { path: "src/index.ts", kind: "file" },
    { path: "src/ui/button.tsx", kind: "file" },
    { path: "docs/guide.md", kind: "file" },
  ]);

  it("keeps matches with the directories leading to them, and says which to open", () => {
    const filtered = filterTree(tree, "button");

    expect(filtered.nodes.map((node) => node.name)).toEqual(["src"]);
    expect([...filtered.expand].sort()).toEqual(["src", "src/ui"]);
  });

  it("matches on the whole relative path, not just the file name", () => {
    const filtered = filterTree(tree, "src/ui");

    expect(filtered.nodes.map((node) => node.name)).toEqual(["src"]);
    expect(filtered.nodes[0]!.children.map((node) => node.path)).toEqual([
      "src/ui",
    ]);
  });
});

describe("tree paths", () => {
  it.each([
    { root: "/repo/src", absolute: "/repo/src/lib/util.ts" },
    { root: "/", absolute: "/util.ts" },
    { root: "C:\\repo", absolute: "C:\\repo\\lib\\util.ts" },
    { root: "C:\\", absolute: "C:\\util.ts" },
  ])("round-trips entries under $root", ({ root, absolute }) => {
    const entry = treeRelativePath(root, absolute);
    expect(entry).not.toBeNull();
    expect(entry).not.toContain("\\");
    expect(absoluteTreePath(root, entry!)).toBe(absolute);
  });

  it("does not map a sibling folder that shares the root's prefix", () => {
    expect(treeRelativePath("/repo/src", "/repo/src-old/util.ts")).toBeNull();
  });
});
