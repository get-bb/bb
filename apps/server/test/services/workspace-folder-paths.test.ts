import { describe, expect, it } from "vitest";
import { mergeWorkspaceFolderPaths } from "../../src/services/projects/workspace-folder-paths.js";

describe("mergeWorkspaceFolderPaths", () => {
  it("replaces project folders only and retains the first spelling in each group", () => {
    expect(
      mergeWorkspaceFolderPaths({
        mainPath: "C:\\Main",
        projectFolderPaths: [
          "c:/main",
          "C:\\Code",
          "c:/code/",
          "D:\\Old",
          "/a",
          "/A",
        ],
        additionalPaths: [
          { path: "d:/New", replaces: "d:/old" },
          { path: "C:/CODE", replaces: null },
          { path: "D:\\Old", replaces: null },
          { path: "/a/../A", replaces: null },
        ],
      }),
    ).toEqual(["C:\\Code", "/a", "/A", "d:/New", "D:\\Old"]);
  });

  it("does not collapse paths without comparison keys", () => {
    expect(
      mergeWorkspaceFolderPaths({
        mainPath: "/main",
        projectFolderPaths: ["relative", "another"],
        additionalPaths: [{ path: "relative", replaces: "another" }],
      }),
    ).toEqual(["relative", "another", "relative"]);
  });
});
